//! A report from the shooting booth needs one outstanding contact predicted
//! from that player's actual accepted snowball. A general "shot recently"
//! flag would allow a launcher, a different balloon or replayed contact.
use super::{Flight, Point};
use crate::catalog::GAME;

#[derive(Clone, Default)]
pub(super) struct Gallery {
    pending: Vec<Hit>,
}

#[derive(Clone)]
struct Hit {
    balloon: &'static str,
    launched: i64,
    arrival: i64,
}

impl Gallery {
    pub(super) fn launch(&mut self, player: Point, f: &Flight, at: i64) {
        if let Some(hit) = predict(player, f, at) {
            self.pending
                .retain(|h| at.saturating_sub(h.launched) <= 5500);
            // Generous even for several overlapping throws on slow links.
            if self.pending.len() == 24 {
                self.pending.remove(0);
            }
            self.pending.push(hit);
        }
    }

    pub(super) fn consume(&mut self, id: &str, at: i64) -> bool {
        let Some(index) = self.pending.iter().position(|h| {
            h.balloon == id
                && (0..=5500).contains(&at.saturating_sub(h.launched))
                && at.saturating_add(200) >= h.arrival
        }) else {
            return false;
        };
        self.pending.remove(index);
        true
    }
}

fn predict(player: Point, f: &Flight, at: i64) -> Option<Hit> {
    let p = f.pos;
    let v = f.velocity;
    // Arm's reach, an eye-height start and the front half of the booth.
    // Throw speed is fixed on the client, independent of the avatar model.
    if f.item != "snowball"
        || !p.valid_in(false)
        || !player.valid_in(false)
        || player.range2(p) > 1.75_f64.powi(2)
        || !(0.25..=2.65).contains(&(p.y - player.y))
        || !(16.45..=17.05).contains(&v.distance(Point::default()))
        || p.z < 76.4
        || p.z > 112.0
        || v.z >= 0.0
    {
        return None;
    }
    // Use the same 10.6 m/s² gravity and 10.5 cm radius as src/core/flight.
    // Evaluate the parabola every 2 ms (under 3.5 cm horizontal steps).
    // Client integration steps differ by frame rate, hence vertical slack.
    const R: f64 = 0.105;
    for step in 1..=2750 {
        let t = f64::from(step) * 0.002;
        let x = p.x + v.x * t;
        let z = p.z + v.z * t;
        let y = p.y + v.y * t - 5.3 * t * t;
        if y < R || z < 75.9 {
            break;
        }
        if z > 77.76 {
            continue;
        }
        // Reject passage through the counter, the canopy or the side posts.
        let dx = (x - 76.0).abs();
        let dz = (z - 76.4).abs();
        if dx <= 5.52 && dz <= 1.33 && (3.46..=4.18).contains(&y)
            || dx <= 5.32 && dz <= 0.57 && (y <= 0.896 || dx >= 4.94 && y <= 4.02)
        {
            break;
        }
        for b in &GAME.ridge_balloons {
            let u = ((x - b.x).abs() - b.rx).max(0.0);
            let w = ((z - b.z).abs() - b.rz).max(0.0);
            if u * u + w * w < R * R && (y - b.y).abs() <= b.ry + R + 0.012 + 0.03 * t {
                return Some(Hit {
                    balloon: &b.id,
                    launched: at,
                    arrival: at.saturating_add(i64::from(step) * 2),
                });
            }
        }
    }
    None
}

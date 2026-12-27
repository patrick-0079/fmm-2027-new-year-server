use super::*;

fn actor(id: u16, pos: Point) -> Avatar {
    let suit = crate::catalog::guest_suit();
    let data = Character {
        name: "旅人".into(),
        epoch: 1,
        version: 0,
        first: false,
        dress: Dress::new(id, &suit),
        suits: vec![suit],
        starlight: false,
        collected: Default::default(),
        pack: None,
        last_dress: 0,
        last_large: 0,
        last_fire: 0,
    };
    let mut a = Avatar::new(id, data);
    a.pose = Some(Pose {
        pos,
        yaw: 0.0,
        crouching: false,
        grounded: true,
    });
    a
}

fn spot(s: &Spot) -> Point {
    Point {
        x: s.x,
        y: s.y - 1.0,
        z: s.z,
    }
}

#[test]
fn only_owned_items_can_be_held_and_the_last_shard_expires_the_others() {
    use crate::pack::{Pack, SLOTS};
    let mut player = actor(
        2,
        Point {
            x: 0.,
            y: 0.,
            z: 0.,
        },
    );
    let mut world = World::default();
    let all = GAME.collectibles["journey"].clone();
    for id in GAME.hands.iter().filter(|s| {
        s.starts_with("keepsake")
            || s.starts_with("craft.")
            || matches!(s.as_str(), "parade" | "bookTaken")
    }) {
        let mut command = Command::Held {
            item: Some(id.clone()),
        };
        assert!(player.act(&mut world, &mut command, 100).is_err());
        player.data.collected.insert("journey".into(), all.clone());
        let event = player.act(&mut world, &mut command, 101).unwrap().event;
        assert_eq!(event["item"], id.as_str());
        assert_eq!(player.public()["hand"], id.as_str());
        player.data.collected.clear();
    }
    let mut shard = Command::Held {
        item: Some("ribbon".into()),
    };
    assert!(player.act(&mut world, &mut shard, 102).is_err());
    player
        .data
        .collected
        .entry("pieces".into())
        .or_default()
        .insert("ribbon".into());
    assert!(player.act(&mut world, &mut shard, 103).is_ok());
    let mut pack = Pack {
        slots: vec![None; SLOTS],
        selected: 2,
    };
    pack.slots[2] = Some("ribbon".into());
    player.data.pack = Some(pack);
    assert!(!player.reconcile_bell());
    player
        .data
        .collected
        .insert("pieces".into(), GAME.collectibles["pieces"].clone());
    assert!(player.reconcile_bell());
    assert!(player.public()["hand"].is_null());
    assert!(player.data.pack.as_ref().unwrap().slots[2].is_none());
    assert!(player.act(&mut world, &mut shard, 104).is_err());
    assert!(
        player
            .act(
                &mut world,
                &mut Command::Held {
                    item: Some("moonbell".into())
                },
                105
            )
            .is_ok()
    );
    assert!(player.public().get("pack").is_none());
}

fn interaction(zone: &str, target: &str) -> Command {
    Command::Interact {
        zone: zone.into(),
        target: target.into(),
    }
}

fn impact(target: &str) -> Command {
    Command::Impact {
        zone: "ridge".into(),
        target: target.into(),
    }
}

#[test]
fn meadow_benches_require_the_correct_map_and_a_nearby_pose() {
    #[derive(Deserialize)]
    struct Sample {
        key: String,
        yaw: f64,
        #[serde(flatten)]
        pos: Point,
    }
    let samples: Vec<Sample> = serde_json::from_str(include_str!(
        "../../protocol/fixtures/world/meadow-benches.json"
    ))
    .unwrap();
    assert_eq!(samples.len(), 6);
    let mut world = World::default();
    for Sample { key, yaw, pos } in samples {
        assert!(pos.valid_in(true) && yaw.is_finite());
        let mut player = actor(1, pos);
        player.pose.as_mut().unwrap().yaw = yaw;
        let mut sit = Command::Sit { key: key.clone() };
        assert!(player.act(&mut world, &mut sit, 1).is_err());
        player.meadow = true;
        player.pose.as_mut().unwrap().pos = Point::default();
        assert!(player.act(&mut world, &mut sit, 2).is_err());
        player.pose.as_mut().unwrap().pos = pos;
        player.act(&mut world, &mut sit, 3).unwrap();
        assert_eq!(player.public()["seat"], key);
        player.act(&mut world, &mut Command::Rise, 4).unwrap();
        assert!(player.seat.is_none());
    }
}

#[test]
fn every_ride_key_is_bookable_only_near_its_own_platform() {
    let mut world = World::default();
    let mut player = actor(11, Point::default());
    for (id, capacity) in [
        ("ridgeWheel", 10),
        ("ridgeCoaster", 4),
        ("ridgeFox", 3),
        ("ridgeWhale", 3),
        ("ridgeLamb", 3),
        ("ridgeBumper", 8),
        ("ridgeRaft", 6),
        ("ridgeSled", 1),
        ("ridgeCable", 3),
        ("ridgeCableBack", 3),
        ("ridgeCart", 3),
        ("ridgeCartBack", 3),
        ("ridgeTrain", 5),
        ("ridgeTrainBack", 5),
        ("ridgeLift", 2),
        ("ridgeLiftBack", 2),
        ("hillSki", 4),
        ("skyBoat", 6),
        ("skyShip", 6),
        ("skyGlider", 4),
    ] {
        for index in 0..capacity {
            let key = format!("seatRide{id}/{index}");
            let pos = spot(&GAME.seats[&key]);
            assert!(pos.valid_in(false));
            let mut sit = Command::Sit { key: key.clone() };
            player.pose.as_mut().unwrap().pos = Point::default();
            assert!(player.act(&mut world, &mut sit, 1).is_err());
            player.pose.as_mut().unwrap().pos = pos;
            player.act(&mut world, &mut sit, 2).unwrap();
            assert_eq!(player.seat.as_ref(), Some(&key));
            assert!(player.act(&mut world, &mut sit, 3).is_err());
            // An active traveller sends actual moving poses, not a fixed seat pivot.
            player.pose.as_mut().unwrap().pos = Point {
                x: 117.0,
                y: 33.9,
                z: 171.0,
            };
            assert_eq!(player.public()["seat"], key);
            player.act(&mut world, &mut Command::Rise, 4).unwrap();
            assert!(player.seat.is_none());
        }
        assert!(!GAME.seats.contains_key(&format!("seatRide{id}/{capacity}")));
    }
}

#[test]
fn new_shared_actions_stay_in_their_authorized_district() {
    let mut world = World::default();
    let mut player = actor(1, Point::default());
    for zone in ["ridge", "tide", "hill", "town", "courage", "garden"] {
        for (key, action) in &GAME.zones[zone].actions {
            player.pose.as_mut().unwrap().pos = spot(action);
            assert!(
                player
                    .act(&mut world, &mut interaction("dream", key), 1000)
                    .is_err()
            );
            if zone == "ridge" || zone == "tide" || matches!(key.as_str(), "millBreeze" | "hillSky")
            {
                let event = player
                    .act(&mut world, &mut interaction(zone, key), 1001)
                    .unwrap()
                    .event;
                assert_eq!(event["zone"], zone);
                assert_eq!(event["target"], *key);
                assert_eq!(event["changes"][0]["key"], *key);
            }
        }
    }
    let snapshot = world.scenes.snapshot();
    assert!(snapshot.get("ridge").is_some());
    assert!(snapshot.get("tide").is_some());
    assert_eq!(snapshot["dream"], json!([]));
}

#[test]
fn shared_crystals_trigger_once_per_alignment_and_allow_summit_replay() {
    let mut world = World::default();
    let mut a = actor(1, Point::default());
    let mut b = actor(2, Point::default());
    for (step, id) in [
        "ridgeSummit",
        "ridgePrism1",
        "ridgePrism2",
        "ridgePrism2",
        "ridgePrism3",
        "ridgePrism3",
        "ridgePrism3",
        "ridgeSummit",
        "ridgePrism3",
        "ridgeSummit",
    ]
    .into_iter()
    .enumerate()
    {
        let who = if step % 2 == 0 { &mut a } else { &mut b };
        who.pose.as_mut().unwrap().pos = spot(&GAME.zones["ridge"].actions[id]);
        let result = who
            .act(&mut world, &mut interaction("ridge", id), 100 + step as i64)
            .unwrap()
            .event;
        if step == 6 || step == 7 {
            assert_eq!(result["outcome"], "win");
            assert_eq!(
                result["changes"][1],
                json!({"key":"ridgeIllumination","count":step-5,"at":100+step})
            );
        } else {
            assert_eq!(result["outcome"], "ok");
            assert_eq!(result["changes"].as_array().unwrap().len(), 1);
        }
    }
    let mut forged = interaction("ridge", "ridgeIllumination");
    assert!(a.act(&mut world, &mut forged, 480).is_err());
}

// Solve the same low arc as the camera aiming helper, at the actual hand.
fn shot(index: usize) -> Flight {
    let b = &GAME.ridge_balloons[index];
    let pos = Point {
        x: 76.0,
        y: 1.5,
        z: 81.0,
    };
    let (x, y, z) = (b.x - pos.x, b.y - pos.y, b.z - pos.z);
    let d = x * x + y * y + z * z;
    let k = 16.75_f64.powi(2) - 10.6 * y;
    let t = (2.0 * d / (k + (k * k - 10.6 * 10.6 * d).sqrt())).sqrt();
    Flight {
        item: "snowball".into(),
        pos,
        velocity: Point {
            x: x / t,
            y: y / t + 5.3 * t,
            z: z / t,
        },
        yaw: 0.0,
        seed: 0,
        mount: None,
    }
}

#[test]
fn every_pop_consumes_one_matching_personal_snowball_and_scores_once_per_round() {
    let pos = Point {
        x: 76.0,
        y: 0.0,
        z: 81.0,
    };
    let mut a = actor(1, pos);
    let mut b = actor(2, pos);
    let mut world = World::default();
    let ids = &GAME.ridge_balloons;
    let mut reset = interaction("ridge", "ridgeRange");
    a.act(&mut world, &mut reset, 9000).unwrap();
    let first = &ids[0].id;
    assert!(
        a.act(&mut world, &mut interaction("ridge", first), 9001)
            .is_err()
    );
    for (i, target) in ids.iter().enumerate() {
        let at = 10000 + i as i64 * 1000;
        let mut launch = Command::Launch { flight: shot(i) };
        a.act(&mut world, &mut launch, at).unwrap();
        assert!(
            b.act(&mut world, &mut impact(&target.id), at + 500)
                .is_err()
        );
        assert!(
            a.act(&mut world, &mut impact(&ids[(i + 1) % 5].id), at + 500)
                .is_err()
        );
        let result = a
            .act(&mut world, &mut impact(&target.id), at + 500)
            .unwrap()
            .event;
        assert_eq!(result["outcome"], if i == 4 { "win" } else { "hit" });
        assert!(
            a.act(&mut world, &mut impact(&target.id), at + 501)
                .is_err()
        );
    }
    let mut launch = Command::Launch { flight: shot(0) };
    b.act(&mut world, &mut launch, 16000).unwrap();
    let repeat = b.act(&mut world, &mut impact(first), 16600).unwrap().event;
    assert_eq!(repeat["outcome"], "repeat");
    let out = a.act(&mut world, &mut reset, 18000).unwrap().event;
    assert_eq!(out["changes"].as_array().unwrap().len(), 7);
    assert_eq!(
        out["changes"][6],
        json!({"key":"ridgePerfect","count":null})
    );
    b.act(&mut world, &mut launch, 19500).unwrap();
    assert!(b.act(&mut world, &mut impact(first), 25001).is_err());
    let mut miss = shot(0);
    miss.velocity.z = miss.velocity.z.abs();
    a.act(&mut world, &mut Command::Launch { flight: miss }, 25500)
        .unwrap();
    assert!(a.act(&mut world, &mut impact(first), 25800).is_err());
}

#[test]
fn seven_fable_effects_need_ownership_and_do_not_spend_fireworks_or_expose_a_passport() {
    let mut player = actor(1, Point::default());
    let mut world = World::default();
    let ready = player.fire_ready();
    let mut count = 0;
    for key in &GAME.collectibles["journey"] {
        if !key.starts_with("keepsake") || !key.ends_with('3') {
            continue;
        }
        let v = json!({"type":"fable","id":key,"center":{"x":1.0,"y":7.0,"z":3.0},"pitch":0.19,"yaw":-1.0,"size":4.0});
        let mut command: Command = serde_json::from_value(v.clone()).unwrap();
        let at = 5000 + count * 1800;
        assert!(player.act(&mut world, &mut command, at).is_err());
        player
            .data
            .collected
            .entry("journey".into())
            .or_default()
            .insert(key.clone());
        let out = player.act(&mut world, &mut command, at).unwrap();
        assert_eq!(out.event, v);
        assert!(player.act(&mut world, &mut command, at + 1799).is_err());
        assert_eq!(player.fire_ready(), ready);
        assert!(!player.public().to_string().contains("journey"));
        count += 1;
    }
    assert_eq!(count, 7);
}

#[test]
fn fables_reject_unknown_effects_unsafe_geometry_and_restricted_locations() {
    let mut player = actor(1, Point::default());
    let all = GAME.collectibles["journey"].clone();
    player.data.collected.insert("journey".into(), all);
    let center = Point {
        x: 0.0,
        y: 3.0,
        z: 0.0,
    };
    let id = "keepsakeHare3";
    let at = 9000;
    for key in [
        "keepsakeHare1",
        "bookPage3",
        "ridgeBalloon3",
        "keepsakeHorse3",
    ] {
        assert!(player.fable(key, center, 0.0, 0.0, 2.0, at).is_err());
    }
    for invalid in [
        Point { y: 0.9, ..center },
        Point { y: 72.1, ..center },
        Point { x: 31.0, ..center },
        Point {
            z: f64::NAN,
            ..center
        },
    ] {
        assert!(player.fable(id, invalid, 0.0, 0.0, 2.0, at).is_err());
    }
    assert!(player.fable(id, center, 3.15, 0.0, 2.0, at).is_err());
    assert!(player.fable(id, center, 0.0, -1.58, 2.0, at).is_err());
    assert!(player.fable(id, center, 0.0, 0.0, f64::NAN, at).is_err());
    for size in [0.99, 9.01] {
        assert!(player.fable(id, center, 0.0, 0.0, size, at).is_err());
    }
    player.seat = Some("seatRideskyShip/0".into());
    assert!(player.fable(id, center, 0.0, 0.0, 2.0, at).is_err());
    player.seat = None;
    player.meadow = true;
    assert!(player.fable(id, center, 0.0, 0.0, 2.0, at).is_err());
    player.meadow = false;
    player.pose.as_mut().unwrap().pos.y = -0.58;
    assert!(player.fable(id, center, 0.0, 0.0, 2.0, at).is_err());
    let dream = Point {
        x: -65.0,
        y: 3.0,
        z: 176.0,
    };
    player.pose.as_mut().unwrap().pos = dream;
    assert!(player.fable(id, dream, 0.0, 0.0, 2.0, at).is_err());
    assert_eq!(player.fable_ready, 0);
}

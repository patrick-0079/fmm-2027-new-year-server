//! Private layout intent. A slot is never proof of ownership. The server and
//! the client both fill a player's bag from progress, not from this record.
use crate::catalog::{Collection, GAME};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[cfg(test)]
mod tests;

pub const SLOTS: usize = 99;
const BELT: i64 = 9;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Pack {
    pub slots: Vec<Option<String>>,
    pub selected: i64,
}

impl Pack {
    fn shape(&self) -> bool {
        self.slots.len() == SLOTS && (0..BELT).contains(&self.selected)
    }
    pub fn valid(&self) -> bool {
        let mut seen = BTreeSet::new();
        self.shape()
            && self
                .slots
                .iter()
                .flatten()
                .all(|k| GAME.hands.contains(k) && seen.insert(k))
    }
    pub fn prune(&mut self, collected: &Collection) {
        let mut seen = BTreeSet::new();
        for slot in &mut self.slots {
            if let Some(k) = slot.as_deref()
                && (!owns(collected, k) || !seen.insert(k.to_owned()))
            {
                *slot = None;
            }
        }
    }
    pub fn restore(raw: &str, collected: &Collection) -> Option<Self> {
        let mut pack = serde_json::from_str::<Pack>(raw).ok()?;
        if !pack.shape() {
            return None;
        }
        // Unknown, duplicated and expired entries must not displace a valid neighbour.
        pack.prune(collected);
        Some(pack)
    }
}

type Marks = BTreeSet<String>;
fn has_all(marks: &Marks, required: &[&str]) -> bool {
    required.iter().all(|&s| marks.contains(s))
}
fn enough(marks: &Marks, choices: &[&str], n: usize) -> bool {
    choices
        .iter()
        .filter(|s| marks.contains(**s))
        .take(n)
        .count()
        == n
}

// Mirror the chapter requirements, including the two threshold-based goals.
// A craft stamp can arrive before a challenge on retry; the stamp alone must
// never grant a prize, and the prerequisite order must not matter.
const CHAPTERS: [(&str, &[&str]); 7] = [
    (
        "craft.hare",
        &[
            "keepsakeHare1",
            "keepsakeHare2",
            "keepsakeHare3",
            "pineHare",
            "pineFloat",
            "pineTea",
            "cellarJam",
            "atticBox",
            "roofStar",
        ],
    ),
    (
        "craft.kite",
        &[
            "keepsakeKite1",
            "keepsakeKite2",
            "keepsakeKite3",
            "bayBerry",
            "bayYam",
            "bayLatte",
            "bayCurtain",
            "bayLights",
            "bayEncore",
            "bayWhale",
            "bayToy",
            "bayTicket",
        ],
    ),
    (
        "craft.fish",
        &[
            "keepsakeFish1",
            "keepsakeFish2",
            "keepsakeFish3",
            "gorgeBird",
            "gorgeLantern",
            "gorgeChime",
            "grottoFish",
            "grottoLotus",
            "grottoStars",
        ],
    ),
    (
        "craft.comet",
        &[
            "keepsakeComet1",
            "keepsakeComet2",
            "keepsakeComet3",
            "millBreeze",
            "hillSky",
            "slalom",
        ],
    ),
    (
        "craft.wheel",
        &[
            "keepsakeWheel1",
            "keepsakeWheel2",
            "keepsakeWheel3",
            "constellationMine",
        ],
    ),
    (
        "craft.jelly",
        &[
            "keepsakeJelly1",
            "keepsakeJelly2",
            "keepsakeJelly3",
            "tideLog",
            "tideLens",
            "tideHelm",
            "tideShoal",
            "tidePearl",
            "tideCoral",
            "tideJelly",
            "skyBeacon",
            "skyBell",
            "airTour",
        ],
    ),
    (
        "craft.whale",
        &[
            "keepsakeWhale1",
            "keepsakeWhale2",
            "keepsakeWhale3",
            "paperStairs",
            "treeStar",
            "whaleHome",
        ],
    ),
];
const RIDES: [&str; 5] = [
    "ridgeWheel",
    "ridgeCoaster",
    "carousel",
    "ridgeRaft",
    "ridgeSled",
];
const BALLOONS: [&str; 5] = [
    "ridgeBalloon1",
    "ridgeBalloon2",
    "ridgeBalloon3",
    "ridgeBalloon4",
    "ridgeBalloon5",
];
fn unlocked(marks: &Marks, (prize, goals): &(&str, &[&str])) -> bool {
    marks.contains(*prize)
        && has_all(marks, goals)
        && (*prize != "craft.wheel" || (enough(marks, &RIDES, 2) && enough(marks, &BALLOONS, 3)))
}

pub fn owns(collected: &Collection, id: &str) -> bool {
    if !GAME.hands.contains(id) {
        return false;
    }
    let has = |group: &str, item: &str| {
        collected
            .get(group)
            .is_some_and(|marks| marks.contains(item))
    };
    let bell = || {
        collected
            .get("pieces")
            .is_some_and(|m| GAME.collectibles["pieces"].is_subset(m))
    };
    match id {
        "moonbell" => bell(),
        "ribbon" | "silver" | "stone" => !bell() && has("pieces", id),
        "flowers" | "helium" => has("rewards", id),
        "shell" => has("secrets", "echo"),
        "bookTaken" => collected.get("journey").is_some_and(|marks| {
            [
                "bookTaken",
                "paperStairs",
                "bookPage2",
                "treeStar",
                "bookPage3",
                "whaleHome",
            ]
            .iter()
            .any(|k| marks.contains(*k))
        }),
        "parade" => collected
            .get("journey")
            .is_some_and(|marks| CHAPTERS.iter().all(|rule| unlocked(marks, rule))),
        _ if id.starts_with("craft.") => collected.get("journey").is_some_and(|marks| {
            CHAPTERS
                .iter()
                .any(|rule| rule.0 == id && unlocked(marks, rule))
        }),
        _ if id.starts_with("keepsake") => has("journey", id),
        _ => id == "camera" || GAME.items.contains(id),
    }
}

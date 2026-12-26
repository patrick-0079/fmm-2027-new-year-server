use super::*;

#[test]
fn every_prize_requires_the_full_chapter_and_personal_craft() {
    let all = GAME.collectibles["journey"].clone();
    let gated: Vec<_> = GAME
        .hands
        .iter()
        .filter(|k| {
            k.starts_with("keepsake")
                || k.starts_with("craft.")
                || matches!(k.as_str(), "parade" | "bookTaken")
        })
        .collect();
    assert_eq!(gated.len(), 30);
    assert!(gated.iter().all(|id| !owns(&Collection::new(), id)));
    let mut progress = Collection::from([("journey".into(), all.clone())]);
    assert!(gated.iter().all(|id| owns(&progress, id)));
    let mut used = BTreeSet::new();
    for (prize, goals) in CHAPTERS {
        for mark in goals.iter().copied().chain([prize]) {
            assert!(used.insert(mark.to_owned()));
            assert!(progress.get_mut("journey").unwrap().remove(mark));
            assert!(!owns(&progress, prize), "{mark}");
            assert!(!owns(&progress, "parade"), "{mark}");
            progress.get_mut("journey").unwrap().insert(mark.into());
        }
    }
    used.extend(
        RIDES
            .into_iter()
            .chain(BALLOONS)
            .chain(["bookTaken", "bookPage2", "bookPage3"])
            .map(str::to_owned),
    );
    assert_eq!(used, all);
    for (group, n) in [(RIDES, 2), (BALLOONS, 3)] {
        for (i, k) in group.into_iter().enumerate() {
            progress.get_mut("journey").unwrap().remove(k);
            assert_eq!(owns(&progress, "craft.wheel"), group.len() - i - 1 >= n);
            assert_eq!(owns(&progress, "parade"), group.len() - i - 1 >= n);
        }
        progress.insert("journey".into(), all.clone());
    }
}

#[test]
fn a_bookmark_can_recover_the_book_but_not_fabricate_the_whale_reward() {
    for k in ["bookPage2", "bookPage3", "treeStar", "whaleHome"] {
        let progress = Collection::from([(
            "journey".into(),
            Marks::from([k.into(), "craft.whale".into()]),
        )]);
        assert!(owns(&progress, "bookTaken"));
        assert!(!owns(&progress, "craft.whale"));
        assert!(!owns(&progress, "keepsakeWhale3"));
    }
}

#[test]
fn ordinary_handles_and_replacements_follow_collection_authority() {
    let mut c = Collection::new();
    for item in [
        "camera", "comet", "hare", "snowball", "lantern", "sparkler", "drum",
    ] {
        assert!(owns(&c, item));
    }
    for item in [
        "moonbell", "silver", "ribbon", "stone", "flowers", "helium", "shell", "unknown",
    ] {
        assert!(!owns(&c, item));
    }
    c.insert(
        "pieces".into(),
        Marks::from(["silver".into(), "ribbon".into()]),
    );
    c.insert(
        "rewards".into(),
        Marks::from(["flowers".into(), "helium".into()]),
    );
    c.insert("secrets".into(), Marks::from(["echo".into()]));
    for item in ["silver", "ribbon", "flowers", "helium", "shell"] {
        assert!(owns(&c, item));
    }
    assert!(!owns(&c, "stone") && !owns(&c, "moonbell"));
    c.get_mut("pieces").unwrap().insert("stone".into());
    assert!(owns(&c, "moonbell"));
    assert!(GAME.collectibles["pieces"].iter().all(|id| !owns(&c, id)));
}

#[test]
fn sparse_slots_keep_their_indices_and_invalid_entries_never_confer_authority() {
    let empty = Collection::new();
    let mut p = Pack {
        selected: 8,
        slots: vec![None; SLOTS],
    };
    p.slots[0] = Some("camera".into());
    p.slots[8] = Some("keepsakeHare3".into());
    p.slots[98] = Some("drum".into());
    assert!(p.valid());
    p.slots[1] = p.slots[0].clone();
    assert!(!p.valid());
    p.slots[2] = Some("unknown".into());
    let restored = Pack::restore(&serde_json::to_string(&p).unwrap(), &empty).unwrap();
    assert_eq!(restored.selected, 8);
    assert_eq!(restored.slots[0].as_deref(), Some("camera"));
    assert_eq!(restored.slots[98].as_deref(), Some("drum"));
    assert_eq!(restored.slots.iter().flatten().count(), 2);
    assert!(Pack::restore("{}", &empty).is_none());
    for selected in [-1, 9, 10] {
        let invalid = Pack {
            selected,
            ..restored.clone()
        };
        assert!(!invalid.valid());
        assert!(Pack::restore(&serde_json::to_string(&invalid).unwrap(), &empty).is_none());
    }
    p.slots.pop();
    assert!(Pack::restore(&serde_json::to_string(&p).unwrap(), &empty).is_none());
}

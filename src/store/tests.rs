//! Real transactions and process-level interruption. Test-only hooks are
//! compiled out of the game executable.
use super::*;
use crate::auth;
use std::{
    fs,
    path::Path,
    process::{Command, Stdio},
    sync::OnceLock,
};

fn setup(path: &Path) -> Result<(Database, Stamp)> {
    let mut db = Database::open(path)?;
    let name = "local_fixture";
    let record = auth::register(&db.setup, &auth::identifier(name), &auth::new_password())?;
    db.admin("add", name, Some("星辰"), Some(&record), None)?;
    let identity = db.accounts()?.by_id[&1].id;
    let ch = db.enter(1)?;
    Ok((
        db,
        Stamp {
            user: identity,
            epoch: ch.epoch,
            version: ch.version,
            boot: 91,
            connection: 5,
            seq: 1,
        },
    ))
}
#[test]
fn stale_account_change_rejected_inside_transaction() -> Result<()> {
    let (mut db, _) = setup(Path::new(":memory:"))?;
    let user = "local_fixture";
    db.admin("disable", user, None, None, Some(1))?;
    db.admin("disable", user, None, None, None)?;
    assert!(db.admin("enable", user, None, None, Some(2)).is_err());
    assert!(!db.accounts()?.by_id[&1].enabled);
    db.admin("enable", user, None, None, Some(3))?;
    assert!(db.accounts()?.by_id[&1].enabled);
    Ok(())
}
fn keys(s: Stamp) -> Vec<Discovery> {
    ["fox", "bell", "apple"]
        .iter()
        .map(|k| Discovery {
            id: s.user.id,
            epoch: s.epoch,
            category: "stamps".into(),
            item: (*k).into(),
        })
        .collect()
}
async fn verify(w: &Writer) -> Result<()> {
    w.call(|s| {
        ensure!(s.db.sql.is_autocommit());
        ensure!(
            s.db.sql
                .query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))?
                == "ok"
        );
        ensure!(!s.db.sql.prepare("PRAGMA foreign_key_check")?.exists([])?);
        Ok(())
    })?
    .await?
}

#[tokio::test]
async fn lost_reply_reconciles_once_and_old_generation_cannot_publish_twice() -> Result<()> {
    let (db, stamp) = setup(Path::new(":memory:"))?;
    let (w, _, _) = Writer::start(db)?;
    let mut operation = w.save(stamp, Change::Name("小镇".into()))?;
    operation.done.close();
    assert_eq!(operation.resolve().await.1, Receipt::Committed);
    let again = w.save(stamp, Change::Name("小镇".into()))?;
    let stale = w.save(
        Stamp {
            connection: 9,
            ..stamp
        },
        Change::Name("旧操作".into()),
    )?;
    assert_eq!(again.resolve().await.1, Receipt::Committed);
    assert_eq!(stale.resolve().await.1, Receipt::Stale);
    let loaded = w.load(stamp.user)?.await??;
    assert_eq!(loaded.version, 1);
    assert_eq!(loaded.name, "小镇");
    let second = Stamp {
        connection: 9,
        seq: 2,
        version: 1,
        ..stamp
    };
    let auth = w.save(second, Change::Unlock("pieces".into(), "ribbon".into()))?;
    // A fresh session may finish before the old socket polls its receipt.
    let data = w.load(stamp.user)?.await??;
    assert_eq!(data.version, 2);
    assert!(data.collected["pieces"].contains("ribbon"));
    assert_eq!(auth.resolve().await.1, Receipt::Committed);
    verify(&w).await?;
    w.stop().await
}

#[tokio::test]
async fn journey_is_a_durable_allowlisted_find_private_to_one_profile() -> Result<()> {
    let (mut db, stamp) = setup(Path::new(":memory:"))?;
    let name = "other_fixture";
    let record = auth::register(&db.setup, &auth::identifier(name), &auth::new_password())?;
    let add: crate::admin::Operation = serde_json::from_value(serde_json::json!({
        "action": "add", "account": name, "nickname": "雪花", "record": record
    }))?;
    add.apply(&mut db)?;
    let other = db.accounts()?.by_id[&2].id;
    db.enter(other.id)?;
    let initial = db.enter(stamp.user.id)?;
    let player = crate::game::Avatar::new(stamp.user.id, initial);
    let category = "journey";
    let item = "keepsakeHare3";
    assert_eq!(player.can_collect(category, item), Ok(true));
    assert!(player.can_collect(category, "unknown").is_err());
    assert!(player.can_collect("pieces", item).is_err());
    assert!(db.find(stamp.user.id, category, "unknown").is_err());
    let (w, _, _) = Writer::start(db)?;
    let operation = w.save(stamp, Change::Unlock(category.into(), item.into()))?;
    assert_eq!(operation.resolve().await.1, Receipt::Committed);
    let local = w.load(stamp.user)?.await??;
    let remote = w.load(other)?.await??;
    assert_eq!(
        local.profile()["collection"][category],
        serde_json::json!([item])
    );
    assert!(!remote.collected.contains_key(category));
    let actor = crate::game::Avatar::new(stamp.user.id, local);
    assert_eq!(actor.can_collect(category, item), Ok(false));
    assert!(!actor.public().to_string().contains(category));
    assert!(!actor.public().to_string().contains(item));
    w.stop().await
}

#[tokio::test]
async fn pack_reload_is_private_ordered_and_fenced_by_the_current_epoch() -> Result<()> {
    use crate::pack::{Pack, SLOTS};
    let (db, stamp) = setup(Path::new(":memory:"))?;
    // Read an old save lacking the optional table through the real upgrade path.
    db.sql.execute("DROP TABLE player_packs", [])?;
    db.find(stamp.user.id, "pieces", "ribbon")?;
    assert_eq!(Database::check_profiles(&db.sql)?, (1, 1));
    db.sql.execute_batch(include_str!("../progress.sql"))?;
    let (w, _, fence) = Writer::start(db)?;
    let legacy = w.load(stamp.user)?.await??;
    assert_eq!(legacy.epoch, stamp.epoch);
    assert!(legacy.pack.is_none());
    assert!(legacy.collected["pieces"].contains("ribbon"));
    let mut layout = Pack {
        slots: vec![None; SLOTS],
        selected: 5,
    };
    layout.slots[5] = Some("camera".into());
    layout.slots[SLOTS - 1] = Some("ribbon".into());
    let change = Change::Pack(layout.clone());
    let mut first = w.save(stamp, change)?;
    first.done.close();
    let mut other = layout.clone();
    other.selected = 0;
    let second = w.save(
        Stamp {
            connection: 10,
            ..stamp
        },
        Change::Pack(other.clone()),
    )?;
    // The replacement login can race the original lost receipt.
    let restored = w.load(stamp.user)?.await??;
    assert_eq!(restored.pack.as_ref(), Some(&layout));
    assert_eq!(restored.collected, legacy.collected);
    assert_eq!(restored.version, 1);
    assert_eq!(first.resolve().await.1, Receipt::Committed);
    assert_eq!(second.resolve().await.1, Receipt::Stale);
    assert_eq!(
        w.save(stamp, Change::Pack(layout.clone()))?
            .resolve()
            .await
            .1,
        Receipt::Committed
    );
    let newer = Stamp {
        version: 1,
        connection: 10,
        seq: 2,
        ..stamp
    };
    assert_eq!(
        w.save(newer, Change::Pack(other.clone()))?
            .resolve()
            .await
            .1,
        Receipt::Committed
    );
    assert_eq!(w.load(stamp.user)?.await??.pack, Some(other));
    w.admin(serde_json::from_value(
        serde_json::json!({"action":"clear-progress","account":"local_fixture"}),
    )?)?
    .await??;
    assert!(!fence.valid(stamp.user));
    let fresh = w.refresh().unwrap().by_id[&stamp.user.id].id;
    let reset = w.load(fresh)?.await??;
    assert!(reset.pack.is_none() && reset.collected.values().all(|v| v.is_empty()));
    assert_ne!(reset.epoch, stamp.epoch);
    assert_eq!(
        w.save(
            Stamp {
                version: 2,
                seq: 3,
                ..newer
            },
            Change::Pack(layout)
        )?
        .resolve()
        .await
        .1,
        Receipt::Stale
    );
    w.call(|s| {
        ensure!(!s.db.sql.prepare("SELECT 1 FROM player_packs")?.exists([])?);
        Ok(())
    })?
    .await??;
    verify(&w).await?;
    w.stop().await
}

#[tokio::test]
async fn reset_fences_late_batches_and_old_authority() -> Result<()> {
    let (db, s) = setup(Path::new(":memory:"))?;
    let (w, _, fence) = Writer::start(db)?;
    assert_eq!(w.persist(keys(s))?.await??, 3);
    assert_eq!(w.persist(keys(s))?.await??, 0);
    let clear = serde_json::from_value(
        serde_json::json!({"action":"clear-progress","account":"local_fixture"}),
    )?;
    w.admin(clear)?.await??;
    assert!(!fence.valid(s.user));
    let fresh = w.refresh().unwrap().by_id[&1].id;
    assert!(fence.valid(fresh));
    assert!(w.load(s.user)?.await?.is_err());
    let ch = w.load(fresh)?.await??;
    assert_ne!(ch.epoch, s.epoch);
    assert_eq!(w.persist(keys(s))?.await??, 0);
    assert_eq!(
        w.save(s, Change::Name("旧角色".into()))?.resolve().await.1,
        Receipt::Stale
    );
    let new = w.load(fresh)?.await??;
    assert_eq!(new.name, "星辰");
    assert!(new.collected.values().all(|c| c.is_empty()));
    assert_eq!(
        w.persist(keys(Stamp {
            user: fresh,
            epoch: new.epoch,
            ..s
        }))?
        .await??,
        3
    );
    verify(&w).await?;
    w.stop().await
}

#[tokio::test]
async fn rollback_batch_does_not_publish_success_or_skip_retries() -> Result<()> {
    let (db, s) = setup(Path::new(":memory:"))?;
    db.sql.execute_batch("CREATE TRIGGER block_one AFTER INSERT ON finds WHEN NEW.item='bell' BEGIN SELECT RAISE(ROLLBACK,'test'); END;")?;
    let (w, _, _) = Writer::start(db)?;
    assert!(w.persist(keys(s))?.await?.is_err());
    let ch = w.load(s.user)?.await??;
    assert!(ch.collected.values().all(|c| c.is_empty()));
    w.call(|s|{s.db.sql.execute_batch("DROP TRIGGER block_one; CREATE TRIGGER missed BEFORE INSERT ON finds BEGIN SELECT RAISE(IGNORE); END;")?;Ok(())})?.await??;
    assert!(w.persist(keys(s))?.await?.is_err());
    assert_eq!(
        w.save(s, Change::Unlock("pieces".into(), "stone".into()))?
            .resolve()
            .await
            .1,
        Receipt::Failed
    );
    w.call(|s| {
        s.db.sql.execute_batch("DROP TRIGGER missed")?;
        Ok(())
    })?
    .await??;
    assert_eq!(w.persist(keys(s))?.await??, 3);
    assert_eq!(
        w.save(s, Change::Unlock("pieces".into(), "stone".into()))?
            .resolve()
            .await
            .1,
        Receipt::Committed
    );
    verify(&w).await?;
    w.stop().await
}

#[tokio::test]
async fn saturated_queue_refuses_new_work_and_never_bypasses_auth() -> Result<()> {
    let (db, s) = setup(Path::new(":memory:"))?;
    let (w, _, fence) = Writer::start(db)?;
    let (ready, blocked) = oneshot::channel();
    let (free, hold) = mpsc::channel();
    let barrier = w.call(move |_| {
        let _ = ready.send(());
        hold.recv_timeout(Duration::from_secs(4))?;
        Ok(())
    })?;
    blocked.await?;
    let queue: Vec<_> = (0..CAPACITY)
        .map(|i| w.call(move |_| Ok(i)))
        .collect::<Result<_>>()?;
    assert_eq!(w.depth(), CAPACITY);
    assert_eq!(CAPACITY, 1024);
    assert!(w.save(s, Change::Name("繁忙".into())).is_err());
    w.audit();
    assert!(!fence.valid(s.user));
    assert!(
        fence.uncertain() && fence.confirmed(s.user),
        "transport survives an unknown audit"
    );
    free.send(())?;
    barrier.await??;
    for (i, p) in queue.into_iter().enumerate() {
        assert_eq!(p.await??, i)
    }
    w.audit();
    verify(&w).await?;
    assert!(fence.valid(s.user));
    assert_eq!(w.load(s.user)?.await??.name, "星辰");
    w.stop().await
}

static POINT: OnceLock<(String, Instant)> = OnceLock::new();
pub(super) fn checkpoint(stage: &str) {
    if let Some((stop, first)) = POINT.get()
        && stage == stop
    {
        let dir = std::env::var_os("FMM_TEST_WORK").unwrap();
        fs::write(
            Path::new(&dir).join("marker"),
            format!("{}\n", first.elapsed().as_millis()),
        )
        .unwrap();
        loop {
            thread::park()
        }
    }
}
fn drive_child(dir: &Path, stage: String) -> Result<()> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            let (db, s) = setup(&dir.join("game.sqlite"))?;
            let (w, _, _) = Writer::start(db)?;
            let data = w.load(s.user)?.await??;
            let changes = [
                Change::Name("清风".into()),
                Change::Unlock("pieces".into(), "silver".into()),
                Change::Dress(Box::new(data.dress), 123456),
            ];
            for (i, change) in changes.into_iter().enumerate() {
                let stamp = Stamp {
                    version: i as i64,
                    seq: i as u32 + 1,
                    ..s
                };
                assert_eq!(w.save(stamp, change)?.resolve().await.1, Receipt::Committed);
            }
            let mut earlier = keys(s).swap_remove(0);
            earlier.item = "baker".into();
            assert_eq!(w.persist(vec![earlier])?.await??, 1);
            let batch = keys(s);
            POINT.set((stage, Instant::now())).unwrap();
            tokio::time::sleep(Duration::from_secs(5)).await;
            let _ = w.persist(batch)?.await??;
            anyhow::bail!("missed interruption point")
        })
}

#[test]
#[ignore = "three real process interruptions and 5s writeback intervals"]
fn forced_restart() -> Result<()> {
    if let Ok(stage) = std::env::var("FMM_TEST_INTERRUPT") {
        let dir = std::env::var_os("FMM_TEST_WORK").unwrap();
        return drive_child(Path::new(&dir), stage);
    }
    for stage in ["before", "during", "after"] {
        let dir = std::env::temp_dir().join(format!(
            "fmm-crash-{}-{}",
            std::process::id(),
            rand::random::<u64>()
        ));
        fs::create_dir(&dir)?;
        let mut process = Command::new(std::env::current_exe()?)
            .args(["--exact", "store::tests::forced_restart", "--ignored"])
            .env("FMM_TEST_INTERRUPT", stage)
            .env("FMM_TEST_WORK", &dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .spawn()?;
        let deadline = Instant::now() + Duration::from_secs(35);
        let marker = dir.join("marker");
        let age = loop {
            if let Ok(age) = fs::read_to_string(&marker)
                && let Ok(age) = age.trim().parse::<u64>()
            {
                break age;
            }
            ensure!(
                process.try_wait()?.is_none(),
                "child stopped before {stage}"
            );
            if Instant::now() > deadline {
                process.kill()?;
                process.wait()?;
                anyhow::bail!("fault hook not reached")
            }
            thread::sleep(Duration::from_millis(5));
        };
        process.kill()?;
        let status = process.wait()?;
        assert!(!status.success());
        let mut db = Database::open(&dir.join("game.sqlite"))?;
        assert_eq!(
            db.sql
                .query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))?,
            "ok"
        );
        assert!(!db.sql.prepare("PRAGMA foreign_key_check")?.exists([])?);
        let restored = db.enter(1)?;
        assert_eq!(restored.version, 3);
        assert_eq!(restored.name, "清风");
        assert_eq!(restored.last_dress, 123456);
        assert!(restored.collected["pieces"].contains("silver"));
        let stamps = &restored.collected["stamps"];
        assert!(stamps.contains("baker"));
        let missing = 4 - stamps.len();
        assert_eq!(missing, if stage == "after" { 0 } else { 3 });
        eprintln!(
            "restart={stage} window_ms={age} missing={missing} critical_lost=0 prior_saved_lost=0 integrity=ok"
        );
        drop(db);
        fs::remove_dir_all(dir)?;
    }
    Ok(())
}

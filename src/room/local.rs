//! Owner-only game state access. No network listener, policy scheduler,
//! host management or storage operations. The caller owns SSH, auditing,
//! authorization and scheduling. All game actions use the normal hub barrier.
use super::{Hub, REVOKED, control, invites::Game, protection::Admission};
use crate::http::App;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering::Relaxed},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    time::timeout,
};

#[derive(Default)]
pub(super) struct Traffic {
    pub tx: AtomicU64,
    pub rx: AtomicU64,
    pub compute_us: AtomicU64,
    pub broadcast_us: AtomicU64,
}

// These counters only live as long as the corresponding match. Never
// serialize them into a checkpoint or a client-visible room snapshot.
pub(super) struct Runtime {
    pub traffic: Arc<Traffic>,
    pub pause: Option<i64>,
    pub created: i64,
    pub last_action: i64,
}
impl Default for Runtime {
    fn default() -> Self {
        let created = crate::now();
        Self {
            traffic: Default::default(),
            pause: None,
            created,
            last_action: created,
        }
    }
}
impl Runtime {
    pub fn hold(&mut self, at: i64, paused: bool) -> Option<i64> {
        if paused {
            self.pause.get_or_insert(at);
            None
        } else {
            self.pause
                .take()
                .map(|start| at.saturating_sub(start).max(0))
        }
    }
    // Calendar / resource pauses already shift the game deadlines. Exclude
    // the same duration from a longer operator pause.
    pub fn shift(&mut self, delta: i64) {
        if let Some(mark) = self.pause.as_mut() {
            *mark = mark.saturating_add(delta);
        }
    }
    pub fn clock(&self, now: i64) -> i64 {
        self.pause.unwrap_or(now)
    }
}
pub(super) struct Detail<'a> {
    pub game: Game,
    pub runtime: &'a Runtime,
    pub phase: &'static str,
    pub round: u32,
    pub step: u32,
    pub away: usize,
    pub recovering: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Feature {
    Login,
    Rooms,
    Watch,
    Fireworks,
    Mahjong,
    Doudizhu,
    Property,
    Snow,
}

#[derive(serde::Serialize)]
pub(super) struct Switches {
    pub login: bool,
    rooms: bool,
    watch: bool,
    pub fireworks: bool,
    mahjong: bool,
    doudizhu: bool,
    property: bool,
    snow: bool,
}
impl Switches {
    pub fn new(tables: &super::tables::Tables, snow: &super::snow::Arena) -> Self {
        Self {
            login: true,
            rooms: true,
            watch: true,
            fireworks: true,
            mahjong: tables.enabled(super::Mahjong),
            doudizhu: tables.enabled(super::Doudizhu),
            property: tables.enabled(super::Property),
            snow: snow.enabled,
        }
    }
    fn game(&self, game: Game) -> bool {
        match game {
            Game::Mahjong => self.mahjong,
            Game::Doudizhu => self.doudizhu,
            Game::Property => self.property,
            Game::Snow => self.snow,
        }
    }
    pub fn allows(&self, game: Game, task: Admission) -> bool {
        self.game(game)
            && match task {
                Admission::View => self.watch,
                Admission::Again(_) | Admission::New { .. } => self.rooms,
                _ => true,
            }
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Pause,
    Resume,
    Dismiss,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Players {
        #[serde(default)]
        offset: usize,
        #[serde(default = "page_size")]
        limit: usize,
    },
    Rooms {
        #[serde(default)]
        offset: usize,
        #[serde(default = "page_size")]
        limit: usize,
    },
    Kick {
        id: u16,
        generation: u64,
    },
    Notice {
        id: Option<u16>,
        message: String,
    },
    Room {
        game: Game,
        key: u32,
        action: Action,
    },
    Switch {
        feature: Feature,
        enabled: bool,
    },
    Capacity {
        capacity: usize,
    },
}
fn page_size() -> usize {
    25
}
type Reply = Result<(Value, u64), &'static str>;

impl Hub {
    fn player_page(&self, offset: usize, limit: usize, now: i64) -> Value {
        let items = self.members.iter().skip(offset).take(limit).map(|(&id,m)| {
            let (scene,game) = if let Some(k)=m.snow.key {
                (self.snow.location(k,now).map(|x|x.0).unwrap_or("雪场"),Some(Game::Snow))
            } else if let Some(k)=m.table.key {
                (self.tables.location(k).map(|x|x.0).unwrap_or("牌桌"),self.tables.detail(k).map(|d|d.game))
            } else {
                (if m.avatar.meadow {"花海"} else {"小镇"},None)
            };
            let scores=if m.watch.is_some(){None}else if let Some(k)=m.snow.key {
                self.snow.wins_for(k,id).map(|wins|json!({"snow":wins}))
            } else if let (Some(k),Some(g))=(m.table.key,game) {
                self.tables.points_for(k,id).map(|points|json!({(g.label()):points}))
            } else {None};
            json!({"id":id,"generation":m.generation,"nickname":m.avatar.data.name,"joinedAt":m.joined_at,"scores":scores,
              "latencyMs":m.latency,"scene":scene,"game":game,"key":m.table.key.or(m.snow.key),"watch":m.watch.is_some(),
              "txBytes":m.traffic.tx.load(Relaxed),"rxBytes":m.traffic.rx.load(Relaxed),"resumes":m.resumes,
              "outQueue":m.tx.max_capacity()-m.tx.capacity(),"outBytes":(512*1024usize).saturating_sub(m.outbound.available_permits())})
        }).collect::<Vec<_>>();
        json!({"items":items,"total":self.members.len()})
    }
    pub(super) fn detail(&self, game: Game, key: u32, at: i64) -> Option<Detail<'_>> {
        if game == Game::Snow {
            self.snow.detail(key, at)
        } else {
            self.tables.detail(key).filter(|d| d.game == game)
        }
    }
    fn room_page(&self, offset: usize, limit: usize, at: i64) -> Value {
        let items = self
            .costs()
            .skip(offset)
            .take(limit)
            .filter_map(|c| {
                let d = self.detail(c.game, c.key, at)?;
                let r = d.runtime;
                let players = self
                    .members
                    .iter()
                    .filter_map(|(&id, m)| {
                        let k = if c.game == Game::Snow {
                            m.snow.key
                        } else {
                            m.table.key
                        };
                        (k == Some(c.key) && m.watch.is_none()).then_some(id)
                    })
                    .collect::<Vec<_>>();
                let t = &r.traffic;
                Some(
                    json!({"game":c.game,"key":c.key,"active":c.live,"paused":r.pause.is_some(),
              "globalPause":self.arcade.paused(),"recovering":d.recovering,
              "private":c.private,"players":players,"bots":c.bots,"reserved":c.reserved,
              "away":d.away,"spectators":self.hall.audience(c.game,c.key).count(),
              "revision":c.progress,"phase":d.phase,"round":d.round,"step":d.step,
              "createdAt":r.created,"lastActionAt":r.last_action,
              "computeUs":t.compute_us.load(Relaxed),"broadcastUs":t.broadcast_us.load(Relaxed),
              "txBytes":t.tx.load(Relaxed),"rxBytes":t.rx.load(Relaxed)}),
                )
            })
            .collect::<Vec<_>>();
        json!({"items":items,"total":self.costs().count()})
    }
    fn local_request(&mut self, request: Request, now: i64) -> Reply {
        if self.stopping || self.store.uncertain() {
            return Err("游戏状态暂不可用");
        }
        self.refresh(now);
        let at = self.arcade.clock(now);
        let mut barrier = 0;
        let result = match request {
            Request::Players { limit, .. } | Request::Rooms { limit, .. }
                if !(1..=100).contains(&limit) =>
            {
                return Err("分页大小应为 1 至 100");
            }
            Request::Players { offset, limit } => self.player_page(offset, limit, at),
            Request::Rooms { offset, limit } => self.room_page(offset, limit, at),
            Request::Kick { id, generation } => {
                let m = self
                    .members
                    .get(&id)
                    .filter(|m| m.generation == generation)
                    .ok_or("玩家已离线或会话已更换")?;
                let barrier = self.auth.logout(&m.token).map_err(|_| "注销失败")?;
                self.remove(id, REVOKED);
                return Ok((json!({"id":id,"disconnected":true}), barrier));
            }
            Request::Notice { id, message } => {
                let message = message.trim();
                if message.is_empty()
                    || message.chars().count() > 160
                    || message.chars().any(char::is_control)
                {
                    return Err("消息需为 1 至 160 个可见字符");
                }
                if id.is_some_and(|id| !self.members.contains_key(&id)) {
                    return Err("玩家已离线");
                }
                self.notice_local(id, None, message)
            }
            Request::Switch { feature, enabled } => {
                let available = match feature {
                    Feature::Mahjong => self.tables.enabled(super::Mahjong),
                    Feature::Doudizhu => self.tables.enabled(super::Doudizhu),
                    Feature::Property => self.tables.enabled(super::Property),
                    Feature::Snow => self.snow.enabled,
                    _ => true,
                };
                if enabled && !available {
                    return Err("启动配置已关闭此玩法");
                }
                let s = &mut self.switches;
                let target = match feature {
                    Feature::Login => &mut s.login,
                    Feature::Rooms => &mut s.rooms,
                    Feature::Watch => &mut s.watch,
                    Feature::Fireworks => &mut s.fireworks,
                    Feature::Mahjong => &mut s.mahjong,
                    Feature::Doudizhu => &mut s.doudizhu,
                    Feature::Property => &mut s.property,
                    Feature::Snow => &mut s.snow,
                };
                *target = enabled;
                if !enabled {
                    self.cancel_pending_starts(now);
                }
                json!({"switches":self.switches})
            }
            Request::Capacity { capacity } => {
                if !(1..=100).contains(&capacity) {
                    return Err("人数上限应为 1 至 100");
                }
                if self.members.len() > capacity {
                    return Err("人数上限不能低于当前在线人数");
                }
                self.capacity = capacity;
                json!({"capacity":capacity})
            }
            Request::Room { game, key, action } => {
                let detail = self.detail(game, key, at).ok_or("房间已关闭或类型不符")?;
                if detail.recovering {
                    return Err("房间正在恢复");
                }
                if matches!(action, Action::Dismiss) {
                    self.abort_room(game, key, now, "operator");
                    barrier = crate::archive::barrier(
                        (game != Game::Snow).then_some(key),
                        (game == Game::Snow).then_some(key),
                    );
                    json!({"game":game,"key":key,"dismissed":true})
                } else {
                    let pause = matches!(action, Action::Pause);
                    if detail.runtime.pause.is_some() != pause {
                        if game == Game::Snow {
                            self.hold_rink(key, at, pause);
                        } else {
                            self.hold_table(key, at, pause);
                        }
                        if self.detail(game, key, at).is_none() {
                            return Err("对局已关闭");
                        }
                        barrier = crate::archive::barrier(
                            (game != Game::Snow).then_some(key),
                            (game == Game::Snow).then_some(key),
                        );
                        self.notice_local(
                            None,
                            Some((game, key)),
                            if pause {
                                "管理员已暂停本局"
                            } else {
                                "管理员已解除本局暂停"
                            },
                        );
                    }
                    json!({"game":game,"key":key,"paused":pause})
                }
            }
        };
        Ok((result, barrier))
    }

    fn notice_local(&self, id: Option<u16>, room: Option<(Game, u32)>, message: &str) -> Value {
        let frame = control(&json!({"type":"arcade","op":"notice","message":message}));
        let (mut sent, mut skipped) = (0usize, 0usize);
        for (&user, m) in &self.members {
            if id.is_some_and(|target| target != user)
                || room.is_some_and(|(game, key)| {
                    (if game == Game::Snow {
                        m.snow.key
                    } else {
                        m.table.key
                    }) != Some(key)
                })
            {
                continue;
            }
            // Optional announcements never displace gameplay or evict a slow client.
            if m.tx.capacity() > 4 && m.outbound.available_permits() > 8192 && m.send(&frame) {
                sent += 1
            } else {
                skipped += 1
            }
        }
        json!({"sent":sent,"skipped":skipped})
    }
}

async fn request(app: &App, stream: &mut UnixStream) -> Result<Value, &'static str> {
    let mut input = Vec::new();
    (&mut *stream)
        .take(2049)
        .read_to_end(&mut input)
        .await
        .map_err(|_| "读取失败")?;
    if input.len() > 2048 {
        return Err("指令过长");
    }
    let cmd = serde_json::from_slice::<Request>(&input).map_err(|_| "指令或参数无效")?;
    let (result, barrier) = app.room().await.local_request(cmd, crate::now())?;
    if barrier != 0 {
        crate::archive::committed(barrier)
            .await
            .map_err(|_| "操作结果待核实")?;
    }
    Ok(result)
}
pub(crate) async fn receive(listener: UnixListener, app: App) {
    // Bounded single consumer. Only the small in-memory query/action holds
    // the hub lock. Neither a stalled reader nor a writer can keep it.
    loop {
        let Ok((mut stream, _)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        let answer = match timeout(Duration::from_secs(3), request(&app, &mut stream)).await {
            Ok(Ok(result)) => json!({"ok":true,"result":result}),
            Ok(Err(e)) => json!({"ok":false,"error":e}),
            Err(_) => json!({"ok":false,"error":"操作超时，请核实结果"}),
        };
        if let Ok(bytes) = serde_json::to_vec(&answer) {
            let _ = timeout(Duration::from_secs(1), stream.write_all(&bytes)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overlapping_resource_and_operator_holds_shift_clocks_once() {
        let mut r = Runtime::default();
        assert_eq!(r.hold(20, true), None);
        assert_eq!(r.hold(40, true), None);
        // resource hold from 50 to 90 already moves the deadlines by 40
        r.shift(40);
        assert_eq!(r.clock(100), 60);
        assert_eq!(r.hold(100, false), Some(40));
        assert_eq!(r.hold(101, false), None);
    }
    #[test]
    fn local_protocol_rejects_ambiguous_commands_and_unknown_fields() {
        for bad in [
            r#"{"op":"kick","id":1}"#,
            r#"{"op":"rooms","private":true}"#,
            r#"{"op":"room","game":"snow","action":"reset","key":7}"#,
            r#"{"op":"switch","feature":"debug","enabled":true}"#,
        ] {
            assert!(serde_json::from_str::<Request>(bad).is_err());
        }
    }
}

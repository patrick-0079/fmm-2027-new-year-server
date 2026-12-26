use super::*;
use crate::metrics;
use policy::Controller;
use std::sync::atomic::Ordering::{Acquire, Release};
const LIMIT: u64 = 6000;
fn ages() -> [u64; 3] {
    let now = ms();
    std::array::from_fn(|i| now.saturating_sub(DONE[i].load(Acquire)))
}
fn bad_worker(
    tasks: [u64; 3],
    writer: (bool, u64, u64),
    monitor: u64,
    dead: bool,
) -> Option<&'static str> {
    if dead {
        return Some("task");
    }
    for (age, tag) in tasks.into_iter().zip(["world", "snow", "art"]) {
        if age >= LIMIT {
            return Some(tag);
        }
    }
    if writer.0 {
        return Some("sqlite.exit");
    }
    if writer.1 >= LIMIT || writer.2 >= LIMIT {
        return Some("sqlite.stalled");
    }
    if monitor >= LIMIT {
        return Some("monitor");
    }
    if crate::archive::stalled() {
        return Some("checkpoint");
    }
    None
}
pub fn watch(s: Arc<Runtime>, writer: Writer) -> Result<thread::JoinHandle<()>> {
    Ok(thread::Builder::new()
        .name("fmm-sentry".into())
        .spawn(move || {
            let _exit = TaskGuard(&s, "watchdog");
            let mut last = 0;
            let mut first = None;
            while !s.done.load(Acquire) && !QUIT.load(Acquire) {
                let at = ms();
                if s.ready.load(Acquire) != 0 {
                    let bad = bad_worker(
                        ages(),
                        writer.watch_state(),
                        at.saturating_sub(s.heartbeat.load(Acquire)),
                        DEATH.load(Acquire) != 0,
                    );
                    if let Some(tag) = bad {
                        if first.is_none() {
                            event(
                                "critical",
                                "fault.stalled",
                                json!({"worker":tag,"action":"withhold-watchdog"}),
                            );
                            notify(b"STATUS=Critical worker not advancing");
                            first = Some(at);
                        }
                        // A service manager normally kills us first. Provide a bounded exit
                        // on standalone hosts too. Never restart for CPU % or a paused room.
                        if first.is_some_and(|t| at.saturating_sub(t) >= 15_000)
                            && !QUIT.load(Acquire)
                        {
                            event(
                                "critical",
                                "fault.unrecoverable",
                                json!({"worker":tag,"action":"failed-exit"}),
                            );
                            thread::sleep(Duration::from_millis(60));
                            std::process::exit(70);
                        }
                    } else {
                        if first.take().is_some() {
                            event("info", "safety.resumed", json!({"ok":true}));
                            last = 0
                        }
                        if last == 0 || at.saturating_sub(last) >= 3000 {
                            notify(b"WATCHDOG=1");
                            last = at
                        }
                    }
                }
                thread::park_timeout(Duration::from_millis(200))
            }
        })?)
}
#[derive(Default)]
struct Ring {
    samples: VecDeque<Vec<u8>>,
    size: usize,
    incident: Option<(i64, usize)>,
    last: i64,
}
impl Ring {
    fn push(&mut self, status: &Value, sample: &Value) {
        let Ok(mut bytes) = serde_json::to_vec(&json!({"status":status,"metrics":sample})) else {
            return;
        };
        bytes.push(b'\n');
        let max = settings().max_incident_mib as usize * 1024 * 1024;
        // Limit detailed telemetry while keeping five minutes of summaries.
        if bytes.len() > max / 300 {
            bytes=json!({"ts":status["ts"],"worker":status["worker"],"db":status["db"],"pressure":status["pressure"],"gauges":status["gauges"],"trimmed":true}).to_string().into_bytes();
            bytes.push(b'\n');
        }
        self.size += bytes.len();
        self.samples.push_back(bytes);
        while self.size > max || self.samples.len() > 300 {
            if let Some(item) = self.samples.pop_front() {
                self.size -= item.len()
            }
        }
    }
    fn save(&self, s: &Runtime, phase: &str, at: i64) {
        if disk() >= 5 || host::free(s.db.parent().unwrap()).is_none_or(|b| b < 256 << 20) {
            return;
        }
        let data: Vec<u8> = self.samples.iter().flatten().copied().collect();
        let path = s.db.with_added_extension(format!("{phase}.incident.jsonl"));
        if boot::atomic(&path, &data).is_err() {
            event(
                "error",
                "fault.snapshot",
                json!({"phase":phase,"ts":at,"result":"failed"}),
            )
        }
    }
    fn transition(&mut self, s: &Runtime, severity: &str, previous: &Value, current: &Value) {
        let ts = crate::now();
        let v = json!({"ts":ts,"previous":previous,"current":current,"reason":"thresholds","action":"evaluate","result":"applied"});
        event(
            if severity == "resolved" {
                "info"
            } else {
                "warn"
            },
            "guard.changed",
            v.clone(),
        );
        bounded(&s.events, 128, v);
        if settings().notify {
            let item = json!({"version":VERSION,"at":ts,"category":"service","severity":severity,"condition":current});
            if let Err(_e) = outbox(&s.db, &item) {
                crate::diagnostics::limited("fault.outbox", || json!({"ok":false}))
            }
        }
        if severity != "resolved"
            && self.incident.is_none()
            && (self.last == 0 || ts - self.last >= 60_000)
        {
            self.save(s, "before", ts);
            self.incident = Some((ts, 30));
            self.last = ts;
        }
    }
    fn after(&mut self, s: &Runtime) {
        if let Some((at, left)) = self.incident {
            if left <= 1 {
                self.save(s, "after", at);
                self.incident = None;
            } else {
                self.incident = Some((at, left - 1))
            }
        }
    }
}
fn outbox(db: &Path, msg: &Value) -> Result<()> {
    let dir = db.with_added_extension("notices");
    ensure!(!dir.is_symlink());
    crate::admin::private_dir(&dir)?;
    ensure!(
        fs::read_dir(&dir)?
            .filter(|e| e
                .as_ref()
                .is_ok_and(|v| v.path().extension().is_some_and(|s| s == "json")))
            .take(64)
            .count()
            < 64,
        "outbox full"
    );
    let p = dir.join(format!("{}-{}.json", crate::now(), rand::random::<u32>()));
    boot::atomic(&p, &serde_json::to_vec(msg)?)
}
fn bounded(q: &Mutex<VecDeque<Value>>, limit: usize, v: Value) {
    let mut q = q.lock().unwrap_or_else(|e| e.into_inner());
    if q.len() >= limit {
        q.pop_front();
    }
    q.push_back(v);
}
fn ratio(v: &Value, k: &str, base: &str) -> Option<f64> {
    let n = v[base].as_f64()?;
    if n == 0. {
        return None;
    }
    Some((10000. * v[k].as_f64()? / n).round() / 100.)
}
fn ws(gauges: &Value, sample: &Value) -> Value {
    let c = &sample["count"];
    let mut rtt = sample["us"]["RoundTrip"].clone();
    if rtt.is_object() {
        rtt.as_object_mut().unwrap().remove("bins");
    }
    json!({"rxBytes":c["Inbound"],"txBytes":c["Outbound"],"packedPct":ratio(c,"PackedOutput","PackedInput"),
 "slowPct":ratio(gauges,"slow","online"),"depth":gauges["outQueue"],"pendingBytes":gauges["outBytes"],
 "roundTripUs":rtt,"unexpected":c["UnexpectedClose"],"resume":c["WsResume"],"fullBases":c["PackedAnchors"],
 "explicitReset":c["WsRebaseline"],"dropped":c["SendOverflow"]})
}
// Monotonic counters let a local reader skip samples without losing bursts.
// Only the guard view receives these counters. Nothing extra is logged or
// appended to incident snapshots, and no reader drains another one's sample.
#[derive(Default)]
struct Totals {
    ms: u64,
    ws: [u64; 5],
    net: [u64; 4],
    discarded: u64,
    compression: [u64; 2],
    bins: std::collections::BTreeMap<u64, u64>,
    recent: VecDeque<[u64; 3]>,
    gaps: u64,
    start_net: [u64; 4],
    start_drops: u64,
    start_gaps: u64,
    peaks: [u64; 2],
}
impl Totals {
    fn minute_network(&mut self) -> Value {
        let result = if self.gaps == self.start_gaps {
            json!({"rxNetwork":self.net[0]-self.start_net[0],"txNetwork":self.net[1]-self.start_net[1],
                "retrans":self.net[2]-self.start_net[2],"outSegments":self.net[3]-self.start_net[3],
                "nicDrops":self.discarded-self.start_drops,"rxPeak":self.peaks[0],"txPeak":self.peaks[1]})
        } else {
            Value::Null
        };
        self.start_net = self.net;
        self.start_gaps = self.gaps;
        self.start_drops = self.discarded;
        self.peaks = [0; 2];
        result
    }
    fn add(&mut self, sample: &Value, network: &Value) -> Value {
        let elapsed = sample["ms"].as_u64().unwrap_or_default();
        self.ms += elapsed;
        for (v, k) in self.ws.iter_mut().zip([
            "Inbound",
            "Outbound",
            "UnexpectedClose",
            "WsResume",
            "SendOverflow",
        ]) {
            *v += sample["count"][k].as_u64().unwrap_or_default();
        }
        let device = &network[if network["localOnly"] == true {
            "loopback"
        } else {
            "external"
        }];
        for k in ["rxDrops", "txDrops"] {
            self.discarded += device[k].as_u64().unwrap_or_default();
        }
        for (sum, k) in self
            .compression
            .iter_mut()
            .zip(["PackedOutput", "PackedInput"])
        {
            *sum += sample["count"][k].as_u64().unwrap_or_default();
        }
        if let (Some(rx), Some(tx)) = (device["rxBytes"].as_u64(), device["txBytes"].as_u64()) {
            self.net[0] += rx;
            self.net[1] += tx;
            for (peak, bytes) in self.peaks.iter_mut().zip([rx, tx]) {
                *peak = (*peak).max(bytes.saturating_mul(1000) / elapsed.max(1));
            }
            if self.recent.len() >= 10 {
                self.recent.pop_front();
            }
            self.recent.push_back([elapsed, rx, tx]);
        } else {
            self.gaps += 1;
            self.recent.clear();
        }
        for (v, k) in self.net[2..].iter_mut().zip(["retrans", "outSegments"]) {
            *v += network[k].as_u64().unwrap_or_default();
        }
        if let Some(bins) = sample["us"]["RoundTrip"]["bins"].as_array() {
            for b in bins {
                if let (Some(upper), Some(count)) = (b[0].as_u64(), b[1].as_u64()) {
                    *self.bins.entry(upper).or_default() += count;
                }
            }
        }
        json!({"ms":self.ms,"rxBytes":self.ws[0],"txBytes":self.ws[1],
          "unexpected":self.ws[2],"resume":self.ws[3],"dropped":self.ws[4],
          "rxNetwork":self.net[0],"txNetwork":self.net[1],
          "nicDrops":self.discarded,"packedOut":self.compression[0],"packedIn":self.compression[1],
          "retrans":self.net[2],"outSegments":self.net[3],
          "networkGaps":self.gaps,"networkPeaks":self.recent,
          "roundTripBins":self.bins.iter().collect::<Vec<_>>()})
    }
}
pub fn start(s: Arc<Runtime>, writer: Writer) -> Result<thread::JoinHandle<()>> {
    Ok(thread::Builder::new().name("fmm-guard".into()).spawn(move||{
    let _exit=TaskGuard(&s,"monitor");
    let full=env::var("FMM_METRICS").as_deref()==Ok("seconds");
    let cfg=settings();
    let mut host=host::Host::new(&s.db);
    if cfg.mode!=Mode::Off{let _=host.sample(1);}
    let mut ring=Ring::default();let mut control=Controller::default();
    let mut roll=metrics::Window::default();
    let mut totals=Totals::default();
    let mut previous=Value::Null;
    let mut mark=Instant::now();let mut minute=mark;
    let mut last_status=Value::Null;
    let mut healthy=0;let mut marked=false;
    let mut last_lost=0;
    while !s.done.load(Acquire){
      thread::park_timeout(Duration::from_secs(1).saturating_sub(mark.elapsed()));
      if s.done.load(Acquire){break}
      if mark.elapsed()<Duration::from_millis(995){continue}
      s.heartbeat.store(ms(),Release);
      let elapsed=mark.elapsed();mark=Instant::now();
      let (gauges,age)={let g=s.gauges.lock().unwrap_or_else(|e|e.into_inner());(g.v.clone(),ms().saturating_sub(g.at))};
      let sample=metrics::take(gauges.clone(),elapsed);
      roll.merge(&sample);
      if full{event("info","service.metrics",sample.clone())}
      if cfg.mode!=Mode::Off{
        let sys=host.sample(elapsed.as_millis() as u64);
        let db=writer.health();let log=crate::diagnostics::health();
        let (mut levels,mut missing,pressure)=control.measure(cfg,&sys,&sample,&db);
        if gauges.is_null()||age>2700{missing.push("gauges")}
        if s.ready.load(Acquire)==0{missing.push("startup")}
        let maintenance=s.maintenance.lock().unwrap_or_else(|e|e.into_inner()).clone();
        let archive=s.archive.lock().unwrap_or_else(|e|e.into_inner()).clone();
        let broken=bad_worker(ages(),writer.watch_state(),0,DEATH.load(Acquire)!=0);
        let drops=log["dropped"].as_u64().unwrap_or_default();
        let log_issue=log["fallback"]==true||log["ageMs"].as_u64().is_some_and(|v|v>2500)||drops!=last_lost;
        last_lost=drops;
        let vulnerable=maintenance["certificate"]=="expired"||maintenance["certificate"]=="invalid"||maintenance["certificate"]=="urgent"||maintenance["certificate"]=="renew"||maintenance["backupOk"]==false||maintenance["priorBackupValid"]==false;
        if maintenance["certificate"].is_null(){missing.push("maintenance")}
        if log["ageMs"].is_null(){missing.push("log")}
        if cfg.checkpoint&&archive.is_null(){missing.push("checkpoint")}
        let archive_failed=archive["ok"]==false||crate::archive::blocked();
        let critical=broken.is_some()||db["verified"]==false||archive_failed;
        let clean=missing.is_empty()&&!critical&&!log_issue&&levels.highest()==0&&!vulnerable;
        if clean{healthy+=1}else{healthy=0}
        let request=s.recover.swap(false,Ordering::AcqRel);
        if request{s.check_cert.store(true,Release)}
        if !marked&&healthy>=cfg.health_secs{
          if s.boot.save(false,true).is_ok(){
            marked=true;
            event("info","safety.stable",json!({"ok":true}));
          }else{crate::diagnostics::limited("fault.marker",||json!({}))}
        }
        if healthy>=cfg.health_secs || request&&clean{
          if s.safe.swap(0,Ordering::AcqRel)!=0{event("audit","operator.recovered",json!({"manual":request,"after":healthy}))}
        }else if request{event("warn","safety.deferred",json!({"healthy":healthy}))}
        levels.safe=s.safe.load(Acquire);
        let (level,admission,disk)=s.apply(levels,policy::saturated(levels,&pressure,cfg.high[4]));
        let flags=json!({"observed":levels,"level":level,"admission":admission,"disk":disk,"manual":s.manual.load(Acquire),
         "missing":missing,"log":log_issue,"maintenance":vulnerable,"backup":maintenance["backupOk"]==false||maintenance["priorBackupValid"]==false,
          "renew":matches!(maintenance["certificate"].as_str(),Some("renew"|"urgent"|"expired")),"tls":maintenance["certificate"]=="invalid",
          "worker":broken,"storage":db["verified"]==false,"archive":archive_failed});
        let status=json!({"ts":crate::now(),"version":VERSION,"worker":{"ageMs":ages(),"gaugeAgeMs":age,"fault":broken},
          "host":sys,"pressure":pressure,"service":flags,"gauges":gauges,"ws":ws(&gauges,&sample),
          "db":db,"log":log,"maintenance":maintenance,"archive":archive,"healthySeconds":healthy,"critical":critical});
        ring.push(&status,&sample);
        ring.after(&s);
        if flags!=previous{
          if !previous.is_null()||!clean||levels.safe>0{
            let severity=if critical||level>=4||admission>=4||levels.highest()>=4{"critical"}else if !clean||level>=1{"warning"}else{"resolved"};
            ring.transition(&s,severity,&previous,&flags)
          }
          previous=flags;
        }
        bounded(&s.timeline,300,json!({"ts":status["ts"],"cpu":sys["cpu"]["processPct"],"rss":sys["memory"]["rssKiB"],"level":level,
          "lagUs":[sample["us"]["WorldLate"]["p99"],sample["us"]["SnowLate"]["p99"],sample["us"]["ArtLate"]["p99"]],
          "online":gauges["online"],"db":db["queued"],"tx":sample["count"]["Outbound"],"rx":sample["count"]["Inbound"],"missing":missing}));
        last_status=status.clone();
        let mut current=status;
        current["totals"]=totals.add(&sample,&sys["network"]);
        *s.snapshot.lock().unwrap_or_else(|e|e.into_inner())=current;
      }
      if minute.elapsed()>=Duration::from_secs(60){
        if !full{
          let mut summary=roll.summary(&gauges);summary["status"]=last_status.clone();
          summary["network"]=totals.minute_network();
          event("info","service.metrics",summary);
        }
        roll=metrics::Window::default();minute=Instant::now();
      }
    }
 })?)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cumulative_reads_preserve_missed_samples_and_histogram_weights() {
        let mut t = Totals::default();
        let mut out = Value::Null;
        for i in 1..=12 {
            out = t.add(
                &json!({"ms":998,"count":{"Inbound":i,"UnexpectedClose":1},
              "us":{"RoundTrip":{"bins":[[4,2],[10,i]]}}}),
                &json!({"external":{"rxBytes":i,"txBytes":2},"retrans":i}),
            );
        }
        assert_eq!(out["ms"], 11976);
        assert_eq!(out["rxBytes"], 78);
        assert_eq!(out["txNetwork"], 24);
        assert_eq!(out["unexpected"], 12);
        assert_eq!(out["retrans"], 78);
        assert_eq!(out["roundTripBins"], json!([[4, 24], [10, 78]]));
        assert_eq!(out["networkPeaks"][0], json!([998, 3, 2]));
        let minute = t.minute_network();
        assert_eq!(minute["rxNetwork"], 78);
        assert_eq!(minute["rxPeak"], 12);
        assert_eq!(t.minute_network()["rxNetwork"], 0);
        let out = t.add(&json!({"ms":1000}), &Value::Null);
        assert!(t.minute_network().is_null());
        assert_eq!(out["networkGaps"], 1);
        assert_eq!(out["networkPeaks"], json!([]));
    }
    #[test]
    fn bounded_samples_never_retain_more_than_five_minutes() {
        let mut ring = Ring::default();
        for i in 0..601 {
            ring.push(&json!({"ts":i}), &json!({"healthy":true}));
        }
        assert_eq!(ring.samples.len(), 300);
        assert_eq!(
            serde_json::from_slice::<Value>(&ring.samples[0]).unwrap()["status"]["ts"],
            301
        );
        assert!(ring.size < settings().max_incident_mib as usize * 1024 * 1024);
    }
    #[test]
    fn watchdog_checks_actual_work_and_ignores_idle_db() {
        assert_eq!(bad_worker([5, 20, 5], (false, 0, 0), 40, false), None);
        assert_eq!(
            bad_worker([5, 6200, 5], (false, 0, 0), 40, false),
            Some("snow")
        );
        assert_eq!(
            bad_worker([5, 0, 5], (false, 6500, 0), 40, false),
            Some("sqlite.stalled")
        );
        assert_eq!(
            bad_worker([5, 0, 5], (true, 0, 0), 40, false),
            Some("sqlite.exit")
        );
        assert_eq!(bad_worker([5, 0, 5], (false, 0, 0), 40, true), Some("task"));
    }
}

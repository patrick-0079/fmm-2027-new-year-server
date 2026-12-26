"""Project the existing guard samples. Do not take/reset game counters."""
from .common import GAMES, SWITCHES, now


def section(s, k):
    value = s.get(k)
    return value if isinstance(value, dict) else {}


def percentile(bins, p):
    total = sum(c for _, c in bins)
    if total:
        remaining = (p * total + 99) // 100
        for boundary, count in sorted(bins):
            remaining -= count
            if remaining <= 0:
                return round(boundary / 1000, 2)


def sub(current, prior, key):
    a, b = current.get(key), prior.get(key)
    return a - b if isinstance(a, int) and isinstance(b, int) and a >= b else None


def per_sec(n, ms):
    return round(n * 1000 / ms) if n is not None and ms else None


def policy(flags):
    manual = flags.get("manual")
    return {254: "observe", 255: "auto"}.get(manual, str(manual) if manual is not None else None)


def controls(g):
    return {k: section(g, "switches").get("watch" if k == "spectate" else k) for k in SWITCHES}


def sample(s, previous=None, minute=None, peaks=()):
    """Use cumulative differences or a real minute summary, never extrapolate across gaps."""
    ts = s.get("ts", now())
    g, host, flags, db, ws = (section(s, k) for k in ("gauges", "host", "service", "db", "ws"))
    network = section(host, "network")
    nic = section(network, "loopback" if network.get("localOnly") else "external")
    totals = section(s, "totals")
    prev = section(previous or {}, "totals")
    if (section(previous or {}, "gauges").get("startedAt") != g.get("startedAt")
            or previous and previous.get("state", "healthy") != "healthy"):
        prev = {}
    ms = sub(totals, prev, "ms")
    net_minute = section(minute or {}, "network")
    counts = section(minute or {}, "count")
    rtt = section(section(minute or {}, "us"), "RoundTrip") if minute else section(ws, "roundTripUs")
    bins = []
    if ms and not minute:
        old = dict(prev.get("roundTripBins") or [])
        bins = [(x, n - old.get(x, 0)) for x, n in totals.get("roundTripBins", []) if n > old.get(x, 0)]
    elif minute:
        ms = minute.get("ms")

    def val(k, field, source=ws):
        if k.endswith("Network") and minute:
            return net_minute.get(k)
        if minute:
            return counts.get({"rxBytes": "Inbound", "txBytes": "Outbound", "resume": "WsResume",
                               "unexpected": "UnexpectedClose", "dropped": "SendOverflow"}.get(k))
        return sub(totals, prev, k) if ms else source.get(field)

    def latency(p):
        if bins:
            return percentile(bins, p)
        n = rtt.get("p" + str(p)) if not ms or minute else None
        return round(n / 1000, 2) if n is not None else None

    rooms = section(g, "rooms")
    rows = [v for v in rooms.values() if isinstance(v, dict) and "rooms" in v]
    retrans, sent = sub(totals, prev, "retrans"), sub(totals, prev, "outSegments")
    if minute:
        retrans, sent = net_minute.get("retrans"), net_minute.get("outSegments")
    peak = [v for t, v in peaks if previous and previous.get("ts", 0) < t <= ts]
    state = s.get("state", "healthy")
    missing = list(flags.get("missing") or [])
    if state in ("off", "unavailable", "stopped", "starting", "failed", "stalled"):
        span = sub(s, previous or {}, "ts")
        return {"ts": ts, "state": state, "missing": ["monitor"],
                "ms": span if span and span <= 125000 and previous.get("state") == state else 0,
                "critical": state in ("failed", "unavailable", "stalled")}
    result = dict(ts=ts, ms=ms or 0, state=state, capacity=g.get("capacity"),
                  rooms=sum(i["rooms"] for i in rows) if rows else None,
                  active=sum(i.get("active", 0) for i in rows) if rows else None,
                  cpu=section(host, "cpu").get("processPct"), hostCpu=section(host, "cpu").get("hostPct"),
                  free=section(host, "io").get("free"), p50=latency(50), p95=latency(95), p99=latency(99),
                  retrans=round(100 * retrans / sent, 3) if sent and retrans is not None else (None if ms else network.get("retransPct")),
                  drops=val("dropped", "dropped"), queued=ws.get("depth"), pending=ws.get("pendingBytes"),
                  resume=val("resume", "resume"), unexpected=val("unexpected", "unexpected"),
                  packed=ws.get("packedPct"), db=db.get("queued"),
                  wait=max(db.get("oldestMs") or 0, db.get("inFlightMs") or 0) if db else None,
                  critical=s.get("critical", False), festival=section(s, "maintenance").get("festival"),
                  paused=g.get("arcadePaused"), missing=missing, slow=g.get("slow"))
    rss = section(host, "memory").get("rssKiB")
    result["rss"] = rss * 1024 if rss is not None else None
    result["nicDrops"] = sub(totals, prev, "nicDrops") if ms else (
        nic["rxDrops"] + nic["txDrops"] if nic.get("rxDrops") is not None and nic.get("txDrops") is not None else None)
    if ms:
        packed = counts.get("PackedOutput") if minute else sub(totals, prev, "packedOut")
        raw = counts.get("PackedInput") if minute else sub(totals, prev, "packedIn")
        result["packed"] = round(100 * packed / raw, 2) if raw and packed is not None else None
    result.update({k: g.get(k) for k in ("online", "world", "bots", "viewers")})
    result.update({k: flags.get(k) for k in ("level", "admission", "disk")})
    for k in ("rx", "tx"):
        field = k + "Bytes"
        result[k] = per_sec(val(k + "Network", field, nic), ms or 1000)
        result["ws" + k.capitalize()] = per_sec(val(field, field), ms or 1000)
        result[k + "Peak"] = max((v[k] for v in peak if v.get(k) is not None), default=result[k])
    if minute:
        result.update({k: net_minute.get(k) for k in ("rxPeak", "txPeak", "nicDrops")})
    if (minute and not net_minute) or (not minute and ms and prev.get("networkGaps") != totals.get("networkGaps")):
        result["rx"] = result["tx"] = result["rxPeak"] = result["txPeak"] = result["nicDrops"] = None
        missing.append("hostNetwork")
    if not ms and previous:
        result["ms"] = 0
        missing.append("interval")
    if rows:
        old = section(section(previous or {}, "gauges"), "rooms") if prev and ms else {}
        if (minute and previous and abs(ts - previous.get("ts", 0) - ms) < 2500
                and section(previous, "gauges").get("startedAt") == g.get("startedAt")):
            old = section(section(previous, "gauges"), "rooms")
        completed = [sub(section(rooms, k), section(old, k), "settled") for k in GAMES]
        result["settled"] = sum(completed) if None not in completed else None
        for k, v in zip(GAMES, completed):
            result[k + "Done"] = v
            result[k + "Playing"] = section(rooms, k).get("active")
    if not minute:
        # Changes to configuration, backups and room membership travel only when they occur.
        m = section(s, "maintenance")
        result.update(startedAt=g.get("startedAt"), mode=policy(flags), controls=controls(g),
                      observed=flags.get("observed"), pressure=s.get("pressure"),
                      backupOk=m.get("backupOk"), lastBackup=m.get("lastBackup"),
                      certificate=m.get("certificate"), archiveOk=section(s, "archive").get("ok"),
                      verified=db.get("verified"), dirty=g.get("dirty"), recovery=rooms.get("recovery"))
        if rows:
            result["distribution"] = {k: [section(rooms, k).get(v) for v in
                                          ("rooms", "active", "players", "bots", "spectators")] for k in GAMES}
    return result


def public(s, role, units, restarts):
    g = section(s, "gauges")
    output = {k: s.get(k) for k in ("version", "state", "service", "host", "pressure", "archive",
                                    "db", "maintenance", "gauges", "ws", "worker", "log")}
    if g.get("startedAt"):
        output["uptime"] = max(0, (s["ts"] - g["startedAt"]) // 1000)
    return dict(output, role=role, capacity=g.get("capacity"), sample=sample(s), controls=controls(g),
                mode="off" if s.get("monitoring") is False else policy(section(s, "service")), units=units, restarts=restarts)


class Stream:
    def __init__(self):
        self.previous = self.last = None
        self.next = self.interval = 0
        self.alert = None

    def push(self, s, peaks, clock):
        flags = section(s, "service")
        state = s["state"]
        issues = []
        if state != "healthy":
            issues.append({"stopped": "已停服", "starting": "启动中", "off": "监控已关闭",
                           "stalled": "采样停滞", "failed": "进程异常", "unavailable": "游戏不可达"}.get(state, state))
        for key, label in [("worker", "工作线程"), ("storage", "存档权限"), ("archive", "对局检查点"),
                           ("backup", "备份"), ("renew", "证书续期"), ("tls", "证书异常"),
                           ("missing", "指标缺失"), ("log", "日志")]:
            if flags.get(key):
                issues.append(label)
        for key, label in [("cpu", "CPU"), ("network", "带宽"), ("memory", "内存"),
                           ("disk", "磁盘"), ("database", "存档队列"), ("fd", "文件句柄")]:
            if section(flags, "observed").get(key):
                issues.append(label)
        level = max(flags.get("level") or 0, flags.get("admission") or 0, flags.get("disk") or 0)
        if level:
            issues.append("保护 L" + str(level))
        if (section(s, "ws").get("unexpected") or 0) >= 3:
            issues.append("集中掉线")
        if issues != self.alert and (issues or self.alert):
            severity = "critical" if s.get("critical") or level >= 4 or state in ("stalled", "failed", "unavailable") else "warning"
            yield {"event": "alert", "data": {"ts": now(), "level": severity if issues else "resolved",
                                             "message": "、".join(issues) if issues else "告警已恢复"}}
        self.alert = issues
        if clock < self.next and self.last and self.last.get("state") == state:
            return
        if self.previous and self.previous.get("ts") == s.get("ts") and self.previous["state"] == state:
            return
        point = sample(s, self.previous, peaks=peaks)
        full = not self.last or self.last.get("state") != state or "interval" in point["missing"]
        diff = point if full else {k: v for k, v in point.items() if v != self.last.get(k) or k == "ts"}
        yield {"event": "sample" if full else "delta", "data": diff}
        self.last = point
        self.previous = s
        self.next = clock + self.interval - 0.1


def log_records(folder, history=False):
    """Newest first, seek from the tail. Never scan an unbounded archive."""
    if folder.is_symlink():
        return
    if history:
        paths = sorted(folder.glob("metrics-*.jsonl"), key=lambda f: f.stat().st_mtime_ns, reverse=True)[:3]
    else:
        paths = [folder / ("events.jsonl" + (("." + str(i)) if i else "")) for i in range(6)]
    remaining = 4 * 1024 * 1024
    import json
    for path in paths:
        if not remaining or not path.is_file() or path.is_symlink():
            continue
        with path.open("rb") as f:
            pos = f.seek(0, 2)
            rest = b""
            while pos and remaining:
                size = min(65536, pos, remaining)
                pos -= size
                remaining -= size
                f.seek(pos)
                lines = (f.read(size) + rest).split(b"\n")
                rest = lines.pop(0) if pos else b""
                if len(rest) > 262144:
                    rest = b""
                for line in reversed(lines):
                    if line and len(line) <= 262144:
                        try:
                            row = json.loads(line)
                            if isinstance(row, dict) and type(row.get("ts")) is int:
                                yield row
                        except (UnicodeError, ValueError):
                            pass

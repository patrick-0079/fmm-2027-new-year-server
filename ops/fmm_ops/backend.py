"""Bounded read models for one game instance. No host paths or mail credentials in the public views."""
from collections import deque
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import time

from .actions import Actions, GRANTS
from .common import (DB, GAME, GAMES, Denied, exchange, listed, now, number, pack, private_open, require)
from .storage import Storage
from .telemetry import log_records, per_sec, public, sample, section

# Only fixed application labels may be returned as strings in a log summary.
# A pattern such as "a word with no spaces" would also match names or secrets.
LOG_LABELS = frozenset({
    *GAMES, "account", "login", "logout", "add", "reset", "disable", "enable",
    "grant", "revoke", "clear-progress", "join", "leave", "watch", "open", "close",
    "read", "write", "save", "load", "commit", "committed", "retry", "failed", "ok",
    "started", "finished", "recovered", "timeout", "expired", "invalid", "rejected",
    "auto", "observe", "protect", "backup", "recover", "check-barrier", "retain",
    "watchdog", "withhold-watchdog", "failed-exit", "thresholds", "evaluate", "applied",
    "storage", "archive", "restore", "world", "worker", "db", "tls", "renew", "urgent",
})


def seconds_since(stamp):
    return max(0, (now() - stamp) // 1000) if type(stamp) is int else None


class Backend(Storage, Actions):
    def __init__(self, config):
        self.db = Path(config.get("db", DB))
        self.game = Path(config.get("game", GAME))
        self.state = Path(config.get("state", "/var/lib/fmm-ops"))
        self.logs = Path(config.get("logs", self.db.parent / "logs/game"))
        require(all(path.is_absolute() for path in (self.db, self.game, self.state, self.logs)))
        self.peers = config.get("peers")
        require(isinstance(self.peers, dict) and 0 < len(self.peers) <= 100)
        for uid, role in self.peers.items():
            require(re.fullmatch(r"(0|[1-9][0-9]{0,9})", uid) and role in GRANTS)
        self.rate = number(config.get("bytesPerSecond", 65536), 49152, 524288)
        self.allow_restore = config.get("allowRestore") is True
        self.use_systemd = config.get("systemd", True) is True
        self.state.mkdir(mode=0o700, exist_ok=True)
        st = self.state.stat()
        require(not self.state.is_symlink() and st.st_uid == os.geteuid() and not st.st_mode & 0o077)
        file = self.state / "jobs.json"
        self.jobs = private_open(file) if file.exists() else {}
        self.validate_jobs()
        self.write_lock = threading.Lock()
        self.transfer = threading.Lock()
        self.next_chunk = 0
        self.checked = {}
        self.peaks = deque(maxlen=150)
        self.latest = {}
        self.last_units = None
        self.update_time = 0.0
        self.metrics_lock = threading.Lock()

    def units(self, cached=False):
        if cached and self.last_units and time.monotonic() < self.last_units[0] + 15:
            return self.last_units[1:]
        units = dict(game="unknown", watch="unknown", ops="unknown")
        restarts = None
        if self.use_systemd:
            try:
                run = subprocess.run(["/usr/bin/systemctl", "show", "-p", "Id,ActiveState,NRestarts",
                                      "fmm-game.service", "fmm-watch.service", "fmm-ops.service"],
                                     timeout=1, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
                for record in run.stdout.split("\n\n"):
                    props = dict(line.split("=", 1) for line in record.splitlines() if "=" in line)
                    key = {"fmm-game.service": "game", "fmm-watch.service": "watch",
                           "fmm-ops.service": "ops"}.get(props.get("Id"))
                    if key:
                        units[key] = props.get("ActiveState", "unknown")
                        if key == "game" and props.get("NRestarts", "").isdigit():
                            restarts = int(props["NRestarts"])
            except (OSError, subprocess.TimeoutExpired):
                pass
        self.last_units = (time.monotonic(), units, restarts)
        return units, restarts

    def guard(self, query):
        return exchange(str(self.db) + ".guard.sock", query.encode("ascii"), .65)

    def primitive(self, **request):
        return exchange(str(self.db) + ".ops.sock", pack(request), 4)

    def poll(self, force=False):
        with self.metrics_lock:
            if not force and time.monotonic() - self.update_time < .85:
                return self.latest
            try:
                s = self.guard("status")
                if s.get("starting"):
                    state = "starting"
                elif s.get("monitoring") is False:
                    state = "off"
                elif abs(now() - s.get("ts", 0)) > 5000 or section(s, "worker").get("fault"):
                    state = "stalled"
                elif s.get("critical"):
                    state = "failed"
                else:
                    state = "healthy"
            except (OSError, ValueError, Denied, AttributeError):
                s = {}
                state = {"inactive": "stopped", "failed": "failed", "activating": "starting",
                         "active": "stalled"}.get(self.units(cached=True)[0]["game"], "unavailable")
            s["state"] = state
            s.setdefault("ts", now())
            if state == "stalled":
                s["lastSample"] = s["ts"]
                s["ts"] = now()
            if section(self.latest, "gauges").get("startedAt") != section(s, "gauges").get("startedAt"):
                self.peaks.clear()
            cursor = s["ts"]
            points = []
            for duration, rx, tx in reversed(section(s, "totals").get("networkPeaks", [])):
                if self.peaks and cursor <= self.peaks[-1][0] + 50:
                    break
                points.append((cursor, {"rx": per_sec(rx, duration), "tx": per_sec(tx, duration)}))
                cursor -= duration
            self.peaks.extend(reversed(points))
            self.latest = s
            self.update_time = time.monotonic()
            return s

    def ready(self):
        s = self.poll(force=True)
        require(s["state"] == "healthy", "游戏未就绪、监控已关闭或关键依赖异常")
        return s

    def roster(self, op, a):
        result = self.primitive(op=op, offset=number(a.get("offset", 0), 0, 768),
                                limit=number(a.get("limit", 100), 1, 100))
        items = []
        for row in result["items"]:
            if op == "players":
                item = dict(id=row["id"], generation=row["generation"], name=row["nickname"],
                            onlineSec=seconds_since(row.get("joinedAt")), scene=row.get("scene"),
                            ping=row.get("latencyMs"), game=row.get("game"), room=row.get("key"),
                            watch=row.get("watch"), queued=row.get("outQueue"), pending=row.get("outBytes"),
                            resumes=row.get("resumes"), scores=row.get("scores"))
            else:
                item = dict(id=row["key"], game=row["game"], members=row["players"], players=len(row["players"]),
                            viewers=row.get("spectators"), bots=row.get("bots"), active=row.get("active"),
                            paused=row.get("paused"), private=row.get("private"), phase=row.get("phase"),
                            waiting=row.get("reserved"), seconds=seconds_since(row.get("createdAt")),
                            idleSec=seconds_since(row.get("lastActionAt")), computeUs=row.get("computeUs"),
                            broadcastUs=row.get("broadcastUs"), round=row.get("round"), step=row.get("step"),
                            away=row.get("away"), recovering=row.get("recovering"), globalPause=row.get("globalPause"))
            items.append(dict(item, rx=row.get("rxBytes"), tx=row.get("txBytes")))
        return listed(items, total=result["total"])

    def log_view(self, op, a):
        limit = number(a.get("limit", 100), 1, 200)
        minutes = number(a.get("minutes", 60 if op == "history" else 1440), 1, 120 if op == "history" else 44640)
        cutoff = now() - minutes * 60000
        result = []
        for row in log_records(self.logs, op == "history"):
            if row["ts"] < cutoff - (63000 if op == "history" else 0):
                break
            event, level = row.get("event", ""), row.get("severity", "")
            if not isinstance(event, str) or not re.fullmatch(r"[a-z][a-z0-9_.-]{0,63}", event):
                continue
            data = section(row, "data")
            if op == "history":
                if event == "service.metrics" and isinstance(data.get("status"), dict) and data.get("ms"):
                    result.append(data)
            elif (not a.get("level") or a["level"] == level) and (not a.get("category") or a["category"] == row.get("category")):
                if level not in ("TRACE", "DEBUG", "INFO", "WARN", "ERROR", "CRITICAL", "AUDIT"):
                    continue
                if a.get("event") and not event.startswith(a["event"]):
                    continue
                if any(a.get(k) is not None and a[k] != data.get(k) for k in ("room", "player")):
                    continue
                # No user text, files, request payload, address, secret or private game state.
                values = []
                for k in ("game", "player", "room", "conn", "ok", "op", "code", "reason", "result", "ms",
                          "mode", "step", "count", "bytes", "task", "action", "role", "requested", "level",
                          "recovered", "duration_ms", "last_rtt_ms", "frames_in", "bytes_in"):
                    v = data.get(k)
                    if type(v) in (float, int, bool) or isinstance(v, str) and v in LOG_LABELS:
                        values.append(f"{k}={v}")
                result.append(dict(ts=row["ts"], level=level, event=event, message=" · ".join(values)))
            if len(result) >= (121 if op == "history" else limit):
                break
        if op == "history":
            points, previous = [], None
            for data in reversed(result):
                current = data["status"]
                if current.get("ts", 0) >= cutoff:
                    points.append(sample(current, previous, minute=data))
                previous = current
            return listed(points[-120:])
        return listed(result)

    def read(self, role, op, a):
        if op == "overview":
            return public(self.poll(), role, *self.units(cached=True))
        if op == "events":
            items = []
            for row in reversed(self.guard("events")):
                flags = row["current"]
                parts = ["L" + str(flags.get("level")), "准入 L" + str(flags.get("admission")),
                         "磁盘 L" + str(flags.get("disk"))]
                parts += [f"{k} L{v}" for k, v in section(flags, "observed").items() if v]
                parts += [k for k in ("backup", "renew", "tls", "worker", "storage", "archive", "log", "missing")
                          if flags.get(k)]
                items.append(dict(ts=row["ts"], level="WARN" if flags.get("level") or len(parts) > 3 else "INFO",
                                  event="guard.changed", message=" · ".join(parts)))
            return listed(items)
        if op in ("history", "logs"):
            return self.log_view(op, a)
        if op in ("players", "rooms"):
            return self.roster(op, a)
        if op == "player":
            player = number(a.get("id"))
            item = next((v for v in self.roster("players", {})["items"] if v["id"] == player), None)
            require(item, "玩家已离线")
            return dict(item, **self.detail(player))
        if op == "accounts":
            return self.accounts(a)
        if op == "jobs":
            return listed([dict(id=k, ts=j["ts"], action=j["action"], text=j.get("text", ""), player=j.get("player"))
                           for k, j in sorted(self.jobs.items(), key=lambda p: p[1]["ts"])])
        if op == "audit":
            path = self.state / "audit.jsonl"
            if not path.exists():
                return listed([])
            require(not path.is_symlink() and path.stat().st_size < 2 * 1024 * 1024)
            with path.open("rb") as f:
                return listed([json.loads(line) for line in reversed(deque(f, maxlen=100))])
        if op == "backups":
            return self.backups()
        if op == "backup.read":
            return self.chunk(a)
        if op == "check":
            return self.check(a.get("name"))
        if op == "versions":
            return self.host("versions")
        raise Denied("未提供该查询")

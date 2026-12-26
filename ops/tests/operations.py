"""Offline operations acceptance. Only synthetic files in a network-isolated Linux container."""
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ops"))
from fmm_ops import host
from fmm_ops.backend import Backend
from fmm_ops.common import Denied, GAMES, now, pack, private_open, save
from fmm_ops.telemetry import Stream, sample


def status(t=1000):
    return dict(ts=t, state="healthy", critical=False, host={"network": {}},
                service={"manual": 255, "level": 0, "admission": 0, "disk": 0},
                maintenance={"backupOk": True, "lastBackup": now() - 10000},
                gauges=dict(online=0, newYearMs=9000000, dirty=0, pending=0, startedAt=10,
                            switches=dict(login=False, rooms=False),
                            rooms={**{g: dict(rooms=0, active=0, settled=1) for g in GAMES},
                                   "recovery": {"eligible": 0, "pendingRooms": 0}}),
                db=dict(verified=True, queued=0, inFlightMs=0),
                totals=dict(ms=t, rxBytes=2*t, txBytes=t, rxNetwork=4*t, txNetwork=2*t,
                            unexpected=t//1000, networkGaps=0, nicDrops=2, packedIn=2*t, packedOut=t,
                            roundTripBins=[[1000, 3], [23000, 1]]))


class Operations(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="ops-local-")
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.bin = ROOT / "target/release/fmm-game"
        self.cfg = dict(state=str(self.folder / "state"), db=str(self.folder / "db.sqlite"), systemd=False,
                        peers={"1": "viewer", "2": "operator", "3": "accounts", "4": "admin"}, game=str(self.bin))
        self.backend = Backend(self.cfg)

    def test_peers_and_confirmations(self):
        b = self.backend
        with self.assertRaises(Denied):
            Backend({**self.cfg, "peers": {}})
        with self.assertRaises(Denied):
            Backend({**self.cfg, "peers": {"abc": "admin"}})
        for role, op in [("viewer", "accounts"), ("operator", "restore"), ("operator", "service"),
                         ("operator", "backup.read"), ("viewer", "players"), ("accounts", "broadcast"),
                         ("accounts", "room"), ("accounts", "account"), ("viewer", "protect"),
                         ("admin", "shell")]:
            with self.assertRaises(Denied):
                b.dispatch("uid-1", role, op, {"role": "admin", "confirm": True, "action": "clear-progress"})
        for bad in (1, "yes", False, None):
            with self.assertRaises(Denied):
                b.dispatch("uid-4", "admin", "backup", {"confirm": bad})
        with patch.object(b, "primitive", return_value={"sent": 1}) as request:
            b.dispatch("uid-2", "operator", "broadcast", {"confirm": True, "text": "private content"})
            request.assert_called_once_with(op="notice", message="private content")
        self.assertNotIn("private content", (b.state / "audit.jsonl").read_text())
        self.assertEqual(b.dispatch("uid-1", "viewer", "overview", {"role": "admin"})["role"], "viewer")
        f = self.folder / "config.json"
        save(f, self.cfg)
        link = self.folder / "link"
        link.symlink_to(f)
        with self.assertRaises(OSError):
            private_open(link)
        f.chmod(0o666)
        with self.assertRaises(Denied):
            private_open(f)

    def test_scheduling_authority_expiry_and_restart(self):
        b = self.backend
        b.schedule("broadcast", now()-300, who="uid-2", text="scheduled")
        b = Backend(self.cfg)
        with patch.object(b, "notice") as send:
            b.due()
            b.due()
            self.assertEqual(send.call_count, 1)
            self.assertFalse(Backend(self.cfg).jobs)
            b.schedule("broadcast", now()-61000, who="uid-2", text="late")
            b.due()
            b.schedule("broadcast", now()-50, who="uid-2", text="revoked")
            b.peers["2"] = "viewer"
            b.due()
            self.assertEqual(send.call_count, 1)
        with patch.object(b, "primitive") as control:
            b.schedule("maintenance", now()-500, who="uid-4", text="maintenance")
            b.due()
            self.assertEqual([x.kwargs["feature"] for x in control.call_args_list], ["login", "rooms"])
        with patch.object(b, "identity", return_value=dict(account="fixture", enabled=False, revision=4)), \
                patch.object(b, "account") as update:
            for revision, armed in ((3, True), (4, False), (4, True)):
                b.schedule("unban", now()-1000, player=1, revision=revision, armed=armed)
                b.latest = {"state": "unavailable"}
                b.due()
                self.assertTrue(b.jobs)
                b.latest = {"state": "healthy"}
                b.due()
                self.assertFalse(b.jobs)
            update.assert_called_once_with({"action": "enable", "account": "fixture"}, expected_revision=4)
        save(b.state / "jobs.json", {"malformed": {}})
        with self.assertRaises(Denied):
            Backend(self.cfg)

    def test_metrics_deltas_missing_intervals_and_alerts(self):
        a, b = status(), status(11000)
        b["totals"]["roundTripBins"] = [[1000, 53], [23000, 51]]
        b["gauges"]["rooms"]["snow"]["settled"] += 3
        p = sample(b, a, peaks=[(4000, {"rx": 18000, "tx": 5000})])
        self.assertEqual((p["rx"], p["rxPeak"], p["packed"], p["p95"]), (4000, 18000, 50, 23))
        self.assertEqual((p["settled"], p["snowDone"], p["unexpected"]), (3, 3, 10))
        b["totals"]["networkGaps"] = 1
        self.assertIsNone(sample(b, a)["rx"])
        b["gauges"]["startedAt"] = 20
        self.assertEqual(sample(b, a)["ms"], 0)
        self.assertIsNone(sample(b, a)["settled"])
        stream = Stream()
        stream.interval = 60
        self.assertEqual([e["event"] for e in stream.push(a, (), 1)], ["sample"])
        self.assertEqual(list(stream.push(b, (), 5)), [])
        b["service"]["level"] = 2
        self.assertEqual([e["event"] for e in stream.push(b, (), 6)], ["alert"])
        self.assertEqual(list(stream.push(b, (), 7)), [])
        down = dict(b, ts=12000, state="stalled")
        alerts = list(stream.push(down, (), 8))
        self.assertEqual([e["event"] for e in alerts], ["alert", "sample"])
        self.assertNotIn("rx", alerts[-1]["data"])
        self.assertEqual(sample(dict(down, ts=72000), down)["ms"], 60000)
        self.assertEqual(list(stream.push(status(75000), (), 71))[0]["data"]["level"], "resolved")

    def test_recent_logs_and_minute_totals(self):
        b = self.backend
        b.logs.mkdir(parents=True)
        t = now() - 1000
        records = [dict(ts=t, event="ws.close", severity="INFO", category="game",
                        data=dict(player=i, code=1000, password="sensitive", address="unknown",
                                  message="sensitive", reason="SyntheticSecret", role="测试昵称",
                                  requested="192.0.2.9")) for i in (1, 2)]
        (b.logs / "events.jsonl").write_bytes(b"broken\n"+b"\n".join(map(pack, records))+b"\n")
        response = b.log_view("logs", {"player": 2, "event": "ws.", "category": "game", "level": "INFO"})
        self.assertEqual(response["items"][0]["message"], "player=2 · code=1000")
        self.assertEqual(len(response["items"]), 1)
        window = dict(status=status(t), ms=60000, count={"Inbound": 120000, "Outbound": 6000},
                      network=dict(rxNetwork=6000, txNetwork=12000, rxPeak=1000, txPeak=500, nicDrops=3))
        (b.logs / "metrics-1.jsonl").write_bytes(pack(dict(ts=t, event="service.metrics", data=window))+b"\n")
        point = b.log_view("history", {})["items"][0]
        self.assertEqual((point["wsRx"], point["rx"], point["rxPeak"], point["nicDrops"]), (2000, 100, 1000, 3))

    def test_stop_guards(self):
        b = self.backend
        for path, value in [("gauges.online", 1), ("gauges.snow", 1), ("gauges.switches.login", True),
                            ("gauges.switches.rooms", True), ("gauges.dirty", 1), ("db.queued", 3),
                            ("gauges.rooms.recovery.eligible", 1), ("gauges.rooms.recovery.pendingRooms", 1),
                            ("db.verified", False), ("critical", True), ("maintenance.backupOk", False),
                            ("maintenance.lastBackup", now()-3700000), ("gauges.newYearMs", 6000)]:
            s = status()
            parent = s
            for k in path.split(".")[:-1]:
                parent = parent[k]
            parent[path.split(".")[-1]] = value
            with patch.object(b, "ready", return_value=s), patch.object(b, "primitive", return_value={"total": 0}), \
                    patch.object(b, "host") as invoke:
                with self.assertRaises(Denied):
                    b.dispatch("uid-4", "admin", "service", dict(action="restart", confirm=True))
                invoke.assert_not_called()
        with patch.object(b, "ready", return_value=status()), patch.object(b, "primitive", return_value={"total": 0}), \
                patch.object(b, "host", return_value={}) as invoke:
            b.dispatch("uid-4", "admin", "service", dict(action="stop", confirm=True))
            invoke.assert_called_once_with("stop")

    def test_offline_restore_and_switch_archive(self):
        b = self.backend
        safety = Path(str(b.db) + ".safety")
        env = dict(FMM_DB=str(b.db), FMM_BACKUPS=str(safety), PATH="/usr/bin:/bin")
        def game(*args):
            subprocess.run([self.bin, *args], env=env, stdin=subprocess.DEVNULL,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15, check=True)
        game("account", "add", "fixture1", "本机甲")
        game("backup")
        name = b.backups()["items"][0]["name"]
        game("account", "add", "fixture2", "本机乙")
        self.assertEqual(b.accounts({})["total"], 2)
        with self.assertRaises(Denied):
            b.restore(name)
        b.allow_restore = True
        side = Path(str(b.db) + ".generation")
        side.write_text("synthetic-marker")
        with patch.object(b, "units", return_value=({"game": "inactive"}, 0)):
            with self.assertRaises(Denied):
                b.restore(name)
            self.assertTrue(b.check(name)["verified"])
            with patch.object(b, "host", side_effect=[dict(actions=["deploy"], items=[
                    dict(name="rust-"+"1"*16, current=True, verified=True),
                    dict(name="rust-"+"2"*16, current=False, verified=True)]), {"message": "ok"}]) as invoke:
                real_cli = b.cli
                def local_cli(*args, **kwargs):
                    if "binary" in kwargs:
                        self.assertEqual(kwargs.pop("binary").parent.name, "rust-"+"2"*16)
                    return real_cli(*args, **kwargs)
                with patch.object(b, "cli", side_effect=local_cli):
                    b.switch_release("deploy", "rust-"+"2"*16)
                self.assertEqual(invoke.call_count, 2)
            snapshot = next(b.state.glob("before-release-*"))
            self.assertEqual((snapshot / side.name).read_text(), "synthetic-marker")
            self.assertEqual(private_open(snapshot / "status")["phase"], "prepared")
            b.restore(name)
        self.assertEqual(b.accounts({})["total"], 1)
        self.assertFalse(side.exists())
        folder = next(self.folder.glob("before-restore-*"))
        self.assertEqual((folder / side.name).read_text(), "synthetic-marker")
        with closing(sqlite3.connect(folder / b.db.name)) as old:
            self.assertEqual(old.execute("SELECT count(*) FROM accounts").fetchone()[0], 2)

    @unittest.skipUnless(os.geteuid() == 0, "requires disposable container root")
    def test_host_allowlist_digest_and_rollback(self):
        root = self.folder / "staging"
        hold = self.folder / "hold"
        policy = {"releases": {}, "allowed": ["deploy", "rollback", "start"]}
        for body in (b"old fixture", b"new fixture"):
            digest = hashlib.sha256(body).hexdigest()
            name = "rust-" + digest[:16]
            policy["releases"][name] = digest
            folder = root / "releases" / name
            folder.mkdir(parents=True)
            (folder / "fmm-game").write_bytes(body)
            (folder / "fmm-game").chmod(0o755)
        old, new = policy["releases"]
        current = root / "current"
        current.symlink_to(root / "releases" / old)
        with patch.object(host, "ROOT", root), patch.object(host, "HOLD", hold), \
                patch.object(host, "system", return_value=subprocess.CompletedProcess([], 0, b"inactive\n")) as system:
            invoke = lambda action, **extra: host.execute(dict(action=action, **extra), policy)
            self.assertTrue(invoke("versions")["items"][0]["current"])
            self.assertFalse(any(v["previous"] for v in invoke("versions")["items"]))
            self.assertNotIn("stop", invoke("versions")["actions"])
            with self.assertRaises(Denied):
                invoke("stop")
            hold.touch()
            self.assertEqual(invoke("versions")["actions"], [])
            with self.assertRaises(Denied):
                invoke("start")
            hold.unlink()
            system.assert_not_called()
            invoke("deploy", name=new)
            self.assertEqual(current.resolve().name, new)
            self.assertEqual([v["name"] for v in invoke("versions")["items"] if v["previous"]], [old])
            # A failed switch after the marker write still leaves the prior rollback choice valid.
            replace = os.replace
            def fail_current(src, dst):
                if dst == current:
                    raise OSError("synthetic switch failure")
                replace(src, dst)
            with patch.object(host.os, "replace", side_effect=fail_current):
                with self.assertRaises(OSError):
                    invoke("rollback", name=old)
            self.assertEqual(current.resolve().name, new)
            self.assertEqual([v["name"] for v in invoke("versions")["items"] if v["previous"]], [old])
            invoke("rollback", name=old)
            self.assertEqual(current.resolve().name, old)
            self.assertEqual([v["name"] for v in invoke("versions")["items"] if v["previous"]], [new])
            (root / "releases" / new / "fmm-game").write_bytes(b"changed")
            self.assertFalse(invoke("versions")["items"][1]["verified"])
            with self.assertRaises(Denied):
                invoke("deploy", name=new)
            self.assertEqual(current.resolve().name, old)
            self.assertTrue(all(x.args == ("is-active",) for x in system.call_args_list))


if __name__ == "__main__":
    if set(os.listdir("/sys/class/net")) != {"lo"}:
        sys.exit("run only inside an isolated Linux container with --network=none")
    os.umask(0o077)
    unittest.main()

"""Authorization, operator intents, job lifecycle and sanitized audit."""
import os
import secrets

from .common import (GAMES, HOST_SOCKET, RELEASE, SWITCHES, Denied, choice, exchange, listed, match,
                     now, number, ok, pack, require, save)
from .telemetry import section

READ = {"overview", "events", "history", "subscribe"}
OPS_READ = {"players", "player", "rooms", "logs", "audit", "backups", "check", "versions", "jobs"}
OPS_WRITE = {"protect", "backup", "recover", "kick", "room", "controls", "broadcast", "maintenance", "cancel"}
ACC_WRITE = {"account", "ban", "unban"}
ADMIN_WRITE = {"service", "release", "restore"}
WRITES = OPS_WRITE | ACC_WRITE | ADMIN_WRITE
GRANTS = {"viewer": READ, "operator": READ | OPS_READ | OPS_WRITE,
          "accounts": READ | {"accounts", "audit"} | ACC_WRITE,
          "admin": READ | OPS_READ | WRITES | {"accounts", "backup.read"}}


def validate_text(text):
    require(isinstance(text, str) and text.isprintable() and 1 <= len(text.strip()) <= 160)
    return text.strip()


class Actions:
    def audit(self, who, op, a, result):
        row = {"ts": now(), "event": op, "level": "AUDIT", "message": who + " · " + result}
        for key in ("player", "id"):
            if type(a.get(key)) is int and 0 < a[key] < 2**53:
                row["message"] += " · #" + str(a[key])
        if a.get("action") in ("add", "reset", "enable", "disable", "clear-progress", "grant", "revoke",
                               "pause", "resume", "void", "dissolve", "start", "stop", "restart", "reload",
                               "deploy", "rollback"):
            row["message"] += " · " + a["action"]
        if op == "controls":
            for name in (*SWITCHES, "capacity"):
                if type(a.get(name)) in (bool, int):
                    row["message"] += f" · {name}={a[name]}"
        if op == "protect" and str(a.get("mode")) in ("auto", "observe", "0", "1", "2", "3", "4", "5"):
            row["message"] += " · " + str(a["mode"])
        if op == "room" and a.get("game") in GAMES:
            row["message"] += " · " + a["game"]
        file = self.state / "audit.jsonl"
        if file.exists() and file.stat().st_size > 1024 * 1024:
            os.replace(file, self.state / "previous.jsonl")
        with os.fdopen(os.open(file, os.O_CREAT | os.O_APPEND | os.O_WRONLY | os.O_NOFOLLOW, 0o600), "ab") as f:
            f.write(pack(row) + b"\n")

    def dispatch(self, who, role, op, a):
        require(isinstance(op, str) and op in GRANTS.get(role, ()), "此身份无操作权限")
        require(isinstance(a, dict))
        if op not in WRITES:
            return self.read(role, op, a)
        require(a.get("confirm") is True, "操作需要明确确认")
        require(op != "account" or a.get("action") != "clear-progress" or role == "admin", "仅管理员可清档")
        require(self.write_lock.acquire(blocking=False), "另一管理任务进行中，请稍后核对")
        try:
            self.audit(who, op, a, "请求")
            try:
                result = self.change(op, a, who)
            except Exception:
                self.audit(who, op, a, "未确认")
                raise
            self.audit(who, op, a, "已受理" if result.get("accepted") else "已确认")
            return result
        finally:
            self.write_lock.release()

    def update_jobs(self, jobs):
        save(self.state / "jobs.json", jobs)
        self.jobs = jobs

    def prune_unbans(self):
        """Discard superseded timed bans under the write lock, without enabling anyone."""
        if not any(j["action"] == "unban" for j in self.jobs.values()):
            return
        with self.reader() as db:
            disabled = {(row["id"], row["revision"]) for row in
                        db.execute("SELECT id,revision FROM accounts WHERE enabled=0")}
        remaining = {k: j for k, j in self.jobs.items() if j["action"] != "unban"
                     or j["armed"] and (j["player"], j["revision"]) in disabled}
        if len(remaining) != len(self.jobs):
            self.update_jobs(remaining)

    def validate_jobs(self):
        require(isinstance(self.jobs, dict) and len(self.jobs) <= 64)
        for key, job in self.jobs.items():
            match(key, r"[a-f0-9]{16}")
            require(isinstance(job, dict))
            number(job.get("ts"), 1, 2**53-1)
            action = choice(job.get("action"), ("unban", "broadcast", "maintenance"))
            if action == "unban":
                number(job.get("player"))
                number(job.get("revision"), 1, 2**63-1)
                require(type(job.get("armed")) is bool)
            else:
                match(job.get("who"), r"uid-[0-9]{1,10}")
                validate_text(job.get("text"))
                if job.get("player") is not None:
                    number(job["player"])

    def schedule(self, action, at, **params):
        require(len(self.jobs) < 64, "待办已满")
        job = secrets.token_hex(8)
        self.update_jobs({**self.jobs, job: dict(action=action, ts=at, **params)})
        return ok("已在运维进程排期", id=job, accepted=True)

    def due(self):
        if not self.jobs or not self.write_lock.acquire(blocking=False):
            return
        try:
            for key, job in self.jobs.items():
                if job["ts"] > now():
                    continue
                action = job["action"]
                if action == "unban" and self.latest.get("state") != "healthy":
                    continue
                # Persist removal before issuing non-idempotent commands. Never replay on restart.
                try:
                    self.update_jobs({k: v for k, v in self.jobs.items() if k != key})
                    if action == "unban":
                        require(job["armed"], "停用操作未获确认")
                        row = self.identity(job["player"])
                        require(not row["enabled"] and row["revision"] == job["revision"], "权限已变化")
                        self.account({"action": "enable", "account": row["account"]}, expected_revision=job["revision"])
                    else:
                        require(action in GRANTS.get(self.peers.get(job["who"][4:]), ()), "计划创建者权限已变化")
                        require(now() - job["ts"] < 60000, "任务已过期")
                        if action == "maintenance":
                            self.change("controls", {"login": False, "rooms": False})
                        else:
                            self.notice(job)
                    self.audit("scheduler", action, job, "已执行")
                except Exception:
                    self.audit("scheduler", action, job, "未执行或结果未知，请人工核对")
                break
        finally:
            self.write_lock.release()

    def notice(self, a):
        request = {"op": "notice", "message": validate_text(a.get("text"))}
        if a.get("player") is not None:
            request["id"] = number(a["player"])
        r = self.primitive(**request)
        return ok("已发送 %d，跳过 %d" % (r.get("sent", 0), r.get("skipped", 0)))

    def host(self, action, **extra):
        try:
            return exchange(HOST_SOCKET, pack(dict(action=action, **extra)), 70 if action != "versions" else 8)
        except (OSError, ValueError, Denied):
            raise Denied("主机维护未获授权或执行未确认，请核对主机策略和服务状态")

    def change(self, op, a, who=None):
        if op == "account":
            result = self.account(a)
            if a.get("action") != "add":
                try:
                    self.prune_unbans()
                except Exception:
                    # Never swallow a newly generated password when pruning fails.
                    result["message"] = "账号操作已确认，请复核定时解封任务"
            return result
        if op in ("ban", "unban"):
            player = number(a.get("id"))
            original = self.identity(player)
            if op == "unban":
                key = match(a.get("job"), r"[a-f0-9]{16}")
                job = self.jobs.get(key)
                require(job and job["action"] == "unban" and job["player"] == player and job["armed"]
                        and job["revision"] == original["revision"] and not original["enabled"],
                        "临时封禁已变化，请刷新；长期停用需单独启用")
                self.account({"action": "enable", "account": original["account"]}, expected_revision=original["revision"])
                self.update_jobs({k: v for k, v in self.jobs.items()
                                  if not (v["action"] == "unban" and v["player"] == player)})
                return ok("已解除封禁")
            require(original["enabled"], "账号已经停用")
            at = now() + number(a.get("minutes"), 1, 43200) * 60000
            # A crash before the successful disable must never undo an unrelated suspension.
            key = self.schedule("unban", at, player=player, revision=original["revision"] + 1, armed=False)["id"]
            try:
                self.account({"action": "disable", "account": original["account"]}, expected_revision=original["revision"])
                self.update_jobs({**self.jobs, key: dict(self.jobs[key], armed=True)})
            except Exception:
                self.update_jobs({k: v for k, v in self.jobs.items() if k != key})
                raise
            return ok("已临时停用，期满且权限版本未变化时自动启用", job=key, until=at)
        if op in ("protect", "backup", "recover"):
            cmd = op
            if op == "protect":
                mode = choice(str(a.get("mode")), ("auto", "observe", "0", "1", "2", "3", "4", "5"))
                cmd = "protect " + mode
            else:
                self.ready()
            response = self.guard(cmd)
            require(response.get("accepted") is True)
            return ok("已受理，请在监控采样中核对结果", accepted=True)
        if op == "kick":
            self.primitive(op="kick", id=number(a.get("id")), generation=number(a.get("generation"), 1, 2**53-1))
            return ok("已断开指定会话")
        if op == "room":
            action = choice(a.get("action"), ("pause", "resume", "dissolve", "void"))
            self.primitive(op="room", game=choice(a.get("game"), GAMES), key=number(a.get("id"), 1, 2**32-1),
                           action="dismiss" if action in ("dissolve", "void") else action)
            return ok("房间指令已执行")
        if op == "broadcast":
            at = number(a.get("at") or 0, 0, now() + 31 * 86400000)
            if at:
                require(at > now(), "发送时间已过")
                return self.schedule("broadcast", at, who=who, text=validate_text(a.get("text")),
                                     player=number(a["player"]) if a.get("player") is not None else None)
            return self.notice(a)
        if op == "maintenance":
            minutes = number(a.get("minutes"), 1, 1440)
            text = f"服务器将在 {minutes} 分钟后暂停新入场和新开房。请完成当前对局后退出。"
            self.ready()
            scheduled = self.schedule("maintenance", now() + minutes * 60000, who=who, text=text)
            try:
                self.notice({"text": text})
            except Exception:
                self.update_jobs({k: v for k, v in self.jobs.items() if k != scheduled["id"]})
                raise
            return scheduled
        if op == "cancel":
            key = match(a.get("id"), r"[a-f0-9]{16}")
            require(key in self.jobs and self.jobs[key]["action"] != "unban", "请通过解封操作处理临时封禁")
            self.update_jobs({k: v for k, v in self.jobs.items() if k != key})
            return ok("排期已取消")
        if op == "controls":
            updates = {k: v for k, v in a.items() if k != "confirm"}
            require(updates and all(k in SWITCHES and type(v) is bool or
                                    k == "capacity" and number(v, 1, 100) for k, v in updates.items()))
            for k, v in updates.items():
                if k == "capacity":
                    self.primitive(op="capacity", capacity=v)
                else:
                    self.primitive(op="switch", feature="watch" if k == "spectate" else k, enabled=v)
            return ok("已调整本次运行的准入规则")
        if op == "restore":
            return self.restore(a.get("name"))
        if op == "release":
            return self.switch_release(choice(a.get("action"), ("deploy", "rollback")), match(a.get("name"), RELEASE))
        if op == "service":
            action = choice(a.get("action"), ("start", "stop", "restart", "reload"))
            if action == "start":
                require(self.units()[0]["game"] in ("inactive", "failed"), "服务尚未停稳")
            if action in ("stop", "restart"):
                self.preflight()
            try:
                return self.host(action)
            finally:
                self.last_units = None
        raise Denied("未知管理操作")

    def preflight(self):
        s = self.ready()
        g = s["gauges"]
        sw = g["switches"]
        recovery = section(section(g, "rooms"), "recovery")
        require(sw.get("login") is False and sw.get("rooms") is False, "请先关闭新入场和新开房")
        require(g["online"] == 0 and not recovery.get("pendingRooms") and not recovery.get("eligible")
                and not any(g.get(k) for k in GAMES) and not self.primitive(op="rooms", limit=1)["total"],
                "仍有玩家、房间或待恢复席位")
        require(not (g.get("dirty") or g.get("pending") or s["db"]["queued"] or s["db"]["inFlightMs"])
                and s["db"]["verified"] and not s["critical"], "存档尚未排空或状态异常")
        require(s["maintenance"].get("backupOk") and 0 <= now() - s["maintenance"]["lastBackup"] < 3600000,
                "请先完成最近一小时内的有效备份")
        require(not -180000 < g["newYearMs"] < 900000, "跨年保护时段禁止停服")

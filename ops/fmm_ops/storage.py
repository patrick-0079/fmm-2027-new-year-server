"""Bounded read-only projections. All online changes go through the game's validated CLI."""
from contextlib import contextmanager, closing
import fcntl
import os
from pathlib import Path
import re
import subprocess

from .common import BACKUP, RELEASE, Denied, choice, listed, match, number, now, ok, require, save


SIDECARS = ("-wal", "-shm", "-journal", ".recovery.sqlite-wal", ".recovery.sqlite-shm",
            ".recovery.sqlite-journal", ".recovery.sqlite", ".recovery.key", ".generation")


class Storage:
    @contextmanager
    def reader(self):
        import sqlite3
        require(not self.db.is_symlink() and self.db.is_file(), "存档不可用")
        with closing(sqlite3.connect(self.db.as_uri() + "?mode=ro", uri=True, timeout=.2)) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("PRAGMA query_only=ON")
            yield db

    def accounts(self, a):
        query = a.get("query", "")
        require(isinstance(query, str) and len(query) <= 32)
        limit = number(a.get("limit", 25), 1, 100)
        offset = number(a.get("offset", 0), 0, 768)
        where = """ FROM accounts a LEFT JOIN players p ON p.id=a.id
            WHERE instr(a.account,lower(?1)) OR instr(lower(coalesce(p.nickname,a.nickname)),lower(?1))
               OR cast(a.id as text)=?1 """
        with self.reader() as db:
            total = db.execute("SELECT count(*)" + where, (query,)).fetchone()[0]
            rows = db.execute("""SELECT a.id, a.account, coalesce(p.nickname,a.nickname) AS name, a.enabled, a.revision,
                    (SELECT group_concat(perk) FROM account_perks WHERE player=a.id) AS perks"""
                              + where + "ORDER BY a.id LIMIT ?2 OFFSET ?3", (query, limit, offset))
            banned = {(job["player"], job["revision"]): dict(banId=k, bannedUntil=job["ts"]) for k, job in self.jobs.items()
                      if job["action"] == "unban" and job["armed"]}
            items = [dict(id=r["id"], account=r["account"], name=r["name"], enabled=bool(r["enabled"]),
                          perks=r["perks"].split(",") if r["perks"] else [],
                          **banned.get((r["id"], r["revision"]), dict(banId=None, bannedUntil=None))) for r in rows]
        return listed(items, total=total)

    def detail(self, player):
        with self.reader() as db:
            profile = db.execute("SELECT dress FROM players WHERE id=?", (player,)).fetchone()
            perks = [r[0] for r in db.execute("SELECT perk FROM account_perks WHERE player=?", (player,))]
            progress = dict(db.execute("SELECT category,count(*) FROM finds WHERE player=? GROUP BY category", (player,)))
        return dict(outfit=profile[0] if profile else None, perks=perks, progress=progress)

    def identity(self, player):
        with self.reader() as db:
            row = db.execute("SELECT account,revision,enabled FROM accounts WHERE id=?", (player,)).fetchone()
            require(row is not None, "找不到该角色")
            return row

    def cli(self, *args, db=None, timeout=8, expected_revision=None, binary=None):
        env = {"FMM_DB": str(db or self.db), "FMM_ONLINE_ONLY": "1", "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}
        if expected_revision is not None:
            env["FMM_EXPECT_REVISION"] = str(number(expected_revision, 1, 2**63-1))
        try:
            run = subprocess.run([binary or self.game, *args], env=env, timeout=timeout, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            raise Denied("操作超时，结果未知，请核对状态后再决定是否操作")
        require(run.returncode == 0, "未确认操作成功，请核对游戏状态、目标及输入，勿重复提交")
        return run.stdout.decode()

    def account(self, a, *, expected_revision=None):
        action = choice(a.get("action"), ("add", "reset", "disable", "enable", "grant", "revoke", "clear-progress"))
        account = match(a.get("account"), r"[A-Za-z0-9_]{3,24}").lower()
        args = [action, account]
        if action == "add":
            args.append(match(a.get("name"), r"[\u3400-\u9fffA-Za-z0-9]{1,12}"))
        elif action in ("grant", "revoke"):
            args.append(choice(a.get("perk"), ("cow", "starlight")))
        self.ready()
        reply = self.cli("account", *args, expected_revision=expected_revision)
        if action in ("add", "reset"):
            result = re.search(r"登录密码 ([^\s]+)", reply)
            require(result, "操作已提交，未取得密码，请人工核对")
            return ok("操作已确认，密码只显示一次", password=result[1])
        return ok("账号操作已确认")

    def snapshot(self, name):
        match(name, BACKUP)
        folder = Path(str(self.db) + ".safety")
        path = folder / name
        require(not folder.is_symlink() and not path.is_symlink() and path.is_file(), "备份不存在")
        st = path.stat()
        require(st.st_uid == os.geteuid() and not st.st_mode & 0o077 and st.st_nlink == 1, "备份权限异常")
        return path, (st.st_ino, st.st_mtime_ns, st.st_size)

    def backups(self):
        folder = Path(str(self.db) + ".safety")
        require(not folder.is_symlink())
        files = []
        for p in sorted(folder.glob("garden-*.sqlite"), reverse=True)[:32]:
            m = re.fullmatch(BACKUP, p.name)
            if m:
                _, key = self.snapshot(p.name)
                files.append(dict(name=p.name, ts=int(m[1]), size=key[-1], verified=self.checked.get(key)))
        return listed(files)

    def check(self, name):
        path, key = self.snapshot(name)
        try:
            self.cli("check", db=path, timeout=25)
            require(self.snapshot(name)[1] == key)
        except Denied:
            self.checked[key] = False
            raise
        if len(self.checked) >= 64:
            self.checked.clear()
        self.checked[key] = True
        return ok("备份完整性及角色数据校验通过", verified=True)

    def chunk(self, a):
        import base64
        import hashlib
        import time
        status = self.poll()
        require(status.get("state") == "healthy" and
                max(status["service"].get(k, 0) for k in ("level", "disk", "admission")) < 2 and
                (status["pressure"].get("network") or 0) < 65, "当前压力较高或采样不可用，已暂停下载")
        path, key = self.snapshot(a.get("name"))
        offset = number(a.get("offset", 0), 0, key[2])
        size = number(a.get("limit", 49152), 1, 49152)
        with self.transfer:
            delay = self.next_chunk - time.monotonic()
            if delay > 0:
                time.sleep(min(delay, 1))
            with path.open("rb") as f:
                info = os.fstat(f.fileno())
                require((info.st_ino, info.st_mtime_ns, info.st_size) == key)
                digest = hashlib.file_digest(f, "sha256").hexdigest() if offset == 0 else None
                f.seek(offset)
                content = f.read(size)
            self.next_chunk = time.monotonic() + len(content) / self.rate
        return dict(data=base64.b64encode(content).decode(), size=key[2], offset=offset,
                    eof=offset + len(content) == key[2], sha256=digest)

    def switch_release(self, action, name):
        """Preserve the entire stopped generation, then ask the privileged helper for an atomic switch."""
        import shutil
        import tempfile
        match(name, RELEASE)
        require(self.units()[0]["game"] == "inactive", "请先完成优雅停服")
        self.prune_unbans()
        require(not self.jobs, "请先处理未完成的定时任务")
        policy = self.host("versions")
        require(action in policy.get("actions", ()), "主机未授权此操作")
        versions = policy["items"]
        current = next((v["name"] for v in versions if v["current"] and v["verified"]), None)
        require(current and name != current and any(v["name"] == name and v["verified"] for v in versions),
                "当前版本和目标版本均需提前核验")
        if action == "rollback":
            require(any(v["name"] == name and v.get("previous") for v in versions), "仅可回退到记录中的上一版")
        backups = self.backups()["items"]
        require(backups and 0 <= now() - backups[0]["ts"] < 3600000, "需要最近一小时内的备份")
        self.check(backups[0]["name"])
        with os.fdopen(os.open(str(self.db) + ".lock", os.O_RDONLY | os.O_NOFOLLOW), "rb") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            require(self.units()[0]["game"] == "inactive")
            files = [Path(str(self.db) + ext) for ext in ("", *SIDECARS)]
            require(self.db.is_file() and all(not p.is_symlink() and (not p.exists() or p.is_file()) for p in files))
            files = [p for p in files if p.exists()]
            require(shutil.disk_usage(self.state).free > (512 << 20) + sum(p.stat().st_size for p in files),
                    "存储空间不足，已取消切换")
            folder = Path(tempfile.mkdtemp(dir=self.state, prefix="before-release-"))
            for src in files:
                with src.open("rb") as source, (folder / src.name).open("xb") as target:
                    shutil.copyfileobj(source, target)
                    target.flush()
                    os.fsync(target.fileno())
            # Check the staged binary's database reader before switching. No automatic migration or startup.
            binary = Path("/opt/fmm/releases") / name / "fmm-game"
            self.cli("check", db=folder / self.db.name, timeout=25, binary=binary)
            save(folder / "status", {"ts": now(), "source": current, "candidate": name, "phase": "prepared"})
            require(self.units()[0]["game"] == "inactive")
            return self.host(action, name=name)

    def restore(self, name):
        """Offline only. Keep a complete matching set, including recovery sidecars."""
        import shutil
        import tempfile
        require(self.allow_restore and self.units()[0]["game"] == "inactive", "需授权且完全停服后才能恢复")
        self.prune_unbans()
        require(not self.jobs, "请先处理未完成的定时任务")
        path, key = self.snapshot(name)
        require(self.checked.get(key) is True, "请先在本次运行期间校验所选备份")
        require(self.db.is_file() and not self.db.is_symlink())
        fd = os.open(str(self.db) + ".lock", os.O_RDWR | os.O_NOFOLLOW)
        with os.fdopen(fd, "rb+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            require(self.units()[0]["game"] == "inactive")
            folder = Path(tempfile.mkdtemp(dir=self.db.parent, prefix="before-restore-"))
            temp = folder / "candidate"
            with path.open("rb") as src, temp.open("xb") as dst:
                shutil.copyfileobj(src, dst)
                dst.flush()
                os.fsync(dst.fileno())
            require(self.snapshot(name)[1] == key)
            self.cli("check", db=temp, timeout=25)
            moved = []
            require(all(not Path(str(self.db) + k).is_symlink() for k in SIDECARS))
            save(folder / "status", {"ts": now(), "phase": "prepared"})
            # The main file is never absent. Hold the game's exclusive instance lock throughout.
            os.link(self.db, folder / self.db.name)
            try:
                for ext in SIDECARS:
                    old = Path(str(self.db) + ext)
                    if old.is_file():
                        old.rename(folder / old.name)
                        moved.append(old)
                os.replace(temp, self.db)
            except Exception:
                for old in reversed(moved):
                    (folder / old.name).rename(old)
                raise
            save(folder / "status", {"ts": now(), "phase": "restored"})
            return ok("已离线恢复。原库和关联文件已保留，服务仍处于停止状态")

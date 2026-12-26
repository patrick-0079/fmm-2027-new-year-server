"""Optional, socket-activated host actions. No uploader, shell, environment or arbitrary service names."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import secrets
import socket
import struct
import subprocess

from .common import RELEASE, Denied, choice, listed, match, ok, pack, private_open, require, save

ROOT = Path("/opt/fmm")
POLICY = Path("/etc/fmm/ops-host.json")
HOLD = Path("/etc/fmm/operator-stop")


def immutable(path):
    st = path.lstat()
    require(st.st_uid == 0 and not path.is_symlink() and not st.st_mode & 0o022)


def release(name, allowed):
    match(name, RELEASE)
    require(name in allowed)
    directory = ROOT / "releases" / name
    for entry in [ROOT, directory.parent, directory, directory / "fmm-game"]:
        immutable(entry)
    require((directory / "fmm-game").is_file() and os.access(directory / "fmm-game", os.X_OK))
    with (directory / "fmm-game").open("rb") as binary:
        digest = hashlib.file_digest(binary, "sha256").hexdigest()
    require(name == "rust-" + digest[:16] and digest == allowed[name])
    return directory


def system(action):
    return subprocess.run(["/usr/bin/systemctl", action, "fmm-game.service"], timeout=65,
                          capture_output=True, env={"PATH": "/usr/bin:/bin"})


def previous_release(current, marker):
    if not marker.exists():
        return None
    record = private_open(marker)
    require(isinstance(record, dict))
    active = current.resolve().name
    if record.get("target", active) == active:
        return record.get("name")
    # The marker is durable before current is replaced. An interruption between
    # those two commits must preserve the old rollback choice.
    return record.get("fallback") if record.get("name") == active else None


def execute(command, policy):
    action = choice(command["action"], ("versions", "start", "stop", "restart", "reload", "deploy", "rollback"))
    allowed = policy.get("releases", {})
    require(isinstance(allowed, dict) and len(allowed) <= 16)
    require(isinstance(policy.get("allowed"), list))
    current = ROOT / "current"
    marker = ROOT / "previous-release.json"
    if action == "versions":
        items = []
        previous = previous_release(current, marker)
        for name in allowed:
            match(name, RELEASE)
            selected = ROOT / "releases" / name
            try:
                release(name, allowed)
                verified = True
            except (OSError, Denied):
                verified = False
            items.append(dict(name=name, current=current.resolve() == selected, verified=verified, previous=previous == name))
        actions = [] if HOLD.exists() or HOLD.is_symlink() else [
            k for k in ("start", "stop", "restart", "reload", "deploy", "rollback") if k in policy["allowed"]
        ]
        return listed(items, actions=actions)
    require(action in policy["allowed"] and not HOLD.exists() and not HOLD.is_symlink())
    if action in ("deploy", "rollback"):
        require(system("is-active").stdout.strip() == b"inactive")
        selected = release(command["name"], allowed)
        prior = current.resolve(strict=True)
        require(prior == release(prior.name, allowed) and selected != prior)
        previous = previous_release(current, marker)
        if action == "rollback":
            require(previous == selected.name)
        temp = ROOT / ("next-ops-" + secrets.token_hex(8))
        try:
            temp.symlink_to(selected)
            save(marker, {"name": prior.name, "target": selected.name, "fallback": previous})
            os.replace(temp, current)
        finally:
            temp.unlink(missing_ok=True)
        fd = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        return ok("已切换到经核验的程序，仍保持停服。请核对数据兼容性后单独启动")
    require(system(action).returncode == 0)
    return ok("服务管理器已完成命令，请复核服务状态")


def run_host():
    """One connection per invocation, stdin/stdout from systemd Accept=yes."""
    with socket.socket(fileno=0) as sock:
        sock.settimeout(3)
        try:
            peer = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
            require(os.geteuid() == 0 and struct.unpack("3i", peer)[1] == pwd.getpwnam("fmm-game").pw_uid)
            immutable(POLICY)
            with POLICY.open("rb") as lock:
                fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                with sock.makefile("rb") as inp:
                    data = inp.read(513)
                require(len(data) <= 512)
                result = execute(json.loads(data), private_open(POLICY))
                response = {"ok": True, "result": result}
        except Exception:
            response = {"ok": False}
        sock.sendall(pack(response))

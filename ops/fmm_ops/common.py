"""Shared local transport and bounded, private file operations."""
from contextlib import closing
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import time

SOCKET = "/run/fmm-ops/console.sock"
HOST_SOCKET = "/run/fmm-ops-host.sock"
DB = "/var/lib/fmm/game-v4.sqlite"
GAME = "/opt/fmm/current/fmm-game"
GAMES = ("mahjong", "doudizhu", "property", "snow")
SWITCHES = ("login", "rooms", "spectate", "fireworks", *GAMES)
BACKUP = r"garden-(\d{10,16})-[0-9a-f]{8}\.sqlite"
RELEASE = r"rust-[0-9a-f]{16}"


class Denied(Exception):
    """Only these messages can be displayed to the SSH client."""


def require(condition, message="参数无效"):
    if not condition:
        raise Denied(message)


def number(n, minimum=1, maximum=768):
    require(type(n) is int and minimum <= n <= maximum)
    return n


def choice(s, choices):
    require(type(s) is str and s in choices)
    return s


def match(s, pattern):
    require(type(s) is str and re.fullmatch(pattern, s))
    return s


def now():
    return int(time.time() * 1000)


def pack(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


def private_open(path):
    with closing(os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb")) as f:
        st = os.fstat(f.fileno())
        require(stat.S_ISREG(st.st_mode) and st.st_uid in (0, os.geteuid()) and not st.st_mode & 0o022)
        require(st.st_size <= 131072)
        return json.loads(f.read(131073))


def save(path, value):
    tmp = path.with_name(".write-" + secrets.token_hex(12))
    try:
        with open(tmp, "xb") as f:
            f.write(pack(value))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        d = os.open(path.parent, os.O_DIRECTORY | os.O_RDONLY)
        try:
            os.fsync(d)
        finally:
            os.close(d)
    finally:
        tmp.unlink(missing_ok=True)


def exchange(path, message, timeout, cap=512 * 1024):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as channel:
        channel.settimeout(timeout)
        channel.connect(str(path))
        channel.sendall(message)
        channel.shutdown(socket.SHUT_WR)
        with channel.makefile("rb") as f:
            raw = f.read(cap + 1)
        require(len(raw) <= cap, "本机接口超过响应上限")
        reply = json.loads(raw)
    require(isinstance(reply, dict) and reply.get("ok") is True, "本机接口拒绝操作，请核对服务状态与操作目标")
    return reply["result"]


def ok(message, **more):
    return {"message": message, **more}


def listed(items, **more):
    return {"items": items, **more}

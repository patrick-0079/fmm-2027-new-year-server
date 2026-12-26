"""One local operations endpoint. Role is bound to SO_PEERCRED, never supplied by a panel."""
from collections import deque
import fcntl
import json
import os
from pathlib import Path
import select
import signal
import socket
import stat
import struct
import threading
import time

from .backend import Backend
from .common import SOCKET, Denied, number, pack, private_open, require
from .telemetry import Stream


def send(conn, record):
    data = pack(record)
    require(len(data) <= 512 * 1024)
    conn.sendall(data + b"\n")


def session(backend, conn, uid, role, stopping):
    conn.settimeout(3)
    data = bytearray()
    stream = Stream()
    times = deque()
    last = 0
    next_tick = 0
    while not stopping():
        current = time.monotonic()
        if stream.interval and current >= next_tick:
            status = backend.poll()
            with backend.metrics_lock:
                peaks = tuple(backend.peaks)
            for record in stream.push(status, peaks, current):
                send(conn, record)
            next_tick = current + 1
        if b"\n" not in data:
            if not select.select([conn], [], [], max(.05, next_tick - time.monotonic()) if stream.interval else 30)[0]:
                if not stream.interval:
                    return
                continue
            chunk = conn.recv(4096)
            if not chunk:
                return
            data.extend(chunk)
            require(len(data) <= 12288)
            if b"\n" not in data:
                continue
        line, _, data = data.partition(b"\n")
        require(len(line) <= 8192)
        request = json.loads(line)
        require(isinstance(request, dict))
        rid = number(request.get("id"), last + 1, 2**53-1)
        last = rid
        op = request.get("op")
        args = request.get("args", {})
        while times and current - times[0] >= 1:
            times.popleft()
        try:
            if stopping():
                return
            require(len(times) < 24, "请求频率过高")
            times.append(current)
            require(isinstance(args, dict))
            if op == "subscribe":
                interval = number(args.get("interval"), 2, 120)
                require(interval in (2, 10, 60, 120))
                stream.interval = interval
                # Do not force another large sample just because the window was minimized.
                stream.next = min(stream.next, current + interval)
                next_tick = 0
                result = {"interval": interval}
            else:
                result = backend.dispatch("uid-" + uid, role, op, args)
            reply = {"id": rid, "ok": True, "result": result}
        except Denied as exc:
            reply = {"id": rid, "ok": False, "error": str(exc)}
        except Exception:
            # Never include traceback, input or subprocess output in a reply.
            reply = {"id": rid, "ok": False, "error": "本机接口不可用或结果未确认，请核对后再操作"}
        send(conn, reply)


class Server:
    def __init__(self, file):
        self.stop_requested = False
        cfg = private_open(file)
        self.backend = Backend(cfg)
        self.slots = threading.BoundedSemaphore(6)
        self.path = Path(SOCKET)
        try:
            self.path.parent.mkdir(mode=0o700)
        except FileExistsError:
            pass
        else:
            self.path.parent.chmod(0o711)
        folder = self.path.parent.stat()
        require(not self.path.parent.is_symlink() and folder.st_uid == os.geteuid() and not folder.st_mode & 0o022)
        self.lock = os.open(self.path.parent / ".lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if self.path.exists():
            require(stat.S_ISSOCK(self.path.lstat().st_mode))
            self.path.unlink()
        self.listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.listener.bind(str(self.path))
        # No world-readable files. SO_PEERCRED admission occurs before reading any input.
        self.path.chmod(0o622)
        self.listener.listen(8)
        self.listener.settimeout(1)

    def stop(self, *_):
        self.stop_requested = True

    def handle(self, stream, uid):
        try:
            with stream:
                session(self.backend, stream, uid, self.backend.peers[uid], lambda: self.stop_requested)
        except (OSError, ValueError, TypeError, RecursionError, Denied):
            pass
        finally:
            self.slots.release()

    def run(self):
        if threading.current_thread() is threading.main_thread():
            signal.signal(signal.SIGTERM, self.stop)
        try:
            while not self.stop_requested:
                if self.backend.jobs:
                    if any(job["action"] == "unban" and job["ts"] <= time.time() * 1000
                           for job in self.backend.jobs.values()):
                        self.backend.poll()
                    self.backend.due()
                try:
                    conn, _ = self.listener.accept()
                except socket.timeout:
                    continue
                if self.stop_requested:
                    conn.close()
                    break
                uid = str(struct.unpack("3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1])
                if uid not in self.backend.peers or not self.slots.acquire(blocking=False):
                    conn.close()
                    continue
                threading.Thread(target=self.handle, args=(conn, uid), daemon=True).start()
        finally:
            self.listener.close()
            self.path.unlink(missing_ok=True)
            # Let in-flight state transitions reach their normal audit/commit boundary.
            if self.backend.write_lock.acquire(timeout=120):
                self.backend.write_lock.release()
            os.close(self.lock)

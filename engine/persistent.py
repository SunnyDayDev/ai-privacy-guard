"""Private host-side model transport. Only the CLI starts or stops this service."""
import json
import os
from pathlib import Path
import socket
import stat

from bridge import WIRE_LIMIT
from protocol import decoded

REPLY_LIMIT = 16 * WIRE_LIMIT
SOCKET = Path.home() / ".config/ai-privacy-guard/run/guard.sock"
CLIENT = str(Path(__file__).resolve())

# Keep a single docker exec alive. The existing networkless container needs no
# changes. Its in-container worker still expects one Unix connection per batch.
STREAM = """
import sys
from bridge import exchange, WIRE_LIMIT
if exchange(b'ping') != b'ready':
    sys.exit(1)
print('ready', flush=True)
while True:
    line = sys.stdin.buffer.readline(WIRE_LIMIT + 2)
    if not line or len(line) > WIRE_LIMIT + 1 or not line.endswith(b'\\n'):
        break
    response = exchange(line[:-1]).strip()
    if not response or b'\\n' in response:
        break
    sys.stdout.buffer.write(response + b'\\n')
    sys.stdout.buffer.flush()
    del line, response
"""


def shared_request(payload, container):
    """Use a running daemon for v1 callers of this same client and container."""
    try:
        for path, kind in [(SOCKET.parent, stat.S_ISDIR), (SOCKET, stat.S_ISSOCK)]:
            info = path.lstat()
            if info.st_uid != os.geteuid() or info.st_mode & 0o077 or not kind(info.st_mode):
                raise OSError()
    except FileNotFoundError:
        return None
    with socket.socket(socket.AF_UNIX) as channel:
        channel.settimeout(1)
        try:
            channel.connect(str(SOCKET))
        except (FileNotFoundError, ConnectionRefusedError):
            return None
        with channel.makefile("rb") as stream:
            hello = dict(op="open", client=CLIENT, container=container)
            channel.sendall(json.dumps(hello).encode() + b"\n")
            state = decoded(stream.readline(4096))["state"]
            if state == "different":
                return None
            if state != "ready":
                raise OSError()
            channel.settimeout(155)
            channel.sendall(payload + b"\n")
            answer = stream.readline(REPLY_LIMIT + 2)
            if not answer.endswith(b"\n") or len(answer) > REPLY_LIMIT + 1:
                raise OSError()
            return answer


def serve(worker, container, target):
    import asyncio
    import fcntl
    from service import run
    os.setsid()
    os.umask(0o077)
    SOCKET.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = SOCKET.parent.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        return 1
    lock = os.open(SOCKET.with_suffix(".lock"), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return 0
        if SOCKET.is_symlink() or (SOCKET.exists() and not SOCKET.is_socket()):
            return 1
        SOCKET.unlink(missing_ok=True)
        try:
            asyncio.run(run(worker, container, target))
        finally:
            SOCKET.unlink(missing_ok=True)
        return 0
    finally:
        os.close(lock)

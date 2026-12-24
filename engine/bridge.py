#!/usr/bin/env python3
"""Small docker exec client. No payload in process arguments or Docker logs."""
import socket
import sys

SOCKET = "/tmp/filter.sock"
WIRE_LIMIT = 4 * 1024 * 1024


def exchange(data, path=SOCKET):
    with socket.socket(socket.AF_UNIX) as conn:
        conn.settimeout(150)
        conn.connect(str(path))
        conn.sendall(data)
        conn.shutdown(socket.SHUT_WR)
        with conn.makefile("rb") as stream:
            reply = stream.read(16 * WIRE_LIMIT + 1)
            if len(reply) > 16 * WIRE_LIMIT:
                raise OverflowError()
            return reply


if __name__ == "__main__":
    try:
        if sys.argv[1:2] == ["ping"]:
            path = sys.argv[2] if len(sys.argv) == 3 else SOCKET
            sys.exit(0 if exchange(b"ping", path) == b"ready" else 1)
        if sys.argv[1:] == ["--stream"]:
            if exchange(b"ping") != b"ready":
                sys.exit(1)
            print("ready", flush=True)
            while line := sys.stdin.buffer.readline(WIRE_LIMIT + 2):
                if not line.endswith(b"\n") or len(line) > WIRE_LIMIT + 1:
                    sys.exit(1)
                answer = exchange(line[:-1])
                if not answer or b"\n" in answer:
                    sys.exit(1)
                sys.stdout.buffer.write(answer + b"\n")
                sys.stdout.buffer.flush()
                del line, answer
            sys.exit(0)
        data = sys.stdin.buffer.read(WIRE_LIMIT + 1)
        if len(data) > WIRE_LIMIT:
            sys.exit(1)
        sys.stdout.buffer.write(exchange(data))
    except Exception:
        sys.exit(1)

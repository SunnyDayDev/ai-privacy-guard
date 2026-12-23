"""Small docker exec client. No payload in process arguments or Docker logs."""
import socket
import sys

SOCKET = "/tmp/filter.sock"
WIRE_LIMIT = 4 * 1024 * 1024


def exchange(data):
    with socket.socket(socket.AF_UNIX) as conn:
        conn.settimeout(150)
        conn.connect(SOCKET)
        conn.sendall(data)
        conn.shutdown(socket.SHUT_WR)
        with conn.makefile("rb") as stream:
            return stream.read(16 * WIRE_LIMIT)


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["ping"]:
            sys.exit(0 if exchange(b"ping") == b"ready" else 1)
        data = sys.stdin.buffer.read(WIRE_LIMIT + 1)
        if len(data) > WIRE_LIMIT:
            sys.exit(1)
        sys.stdout.buffer.write(exchange(data))
    except Exception:
        sys.exit(1)

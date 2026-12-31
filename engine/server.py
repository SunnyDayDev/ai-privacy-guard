"""One bounded JSON request per local Unix socket connection."""
from pathlib import Path
import socketserver

from bridge import WIRE_LIMIT
from protocol import decoded, encoded, failure


def reply(data, dispatch):
    try:
        if len(data) > WIRE_LIMIT:
            raise OverflowError()
        response = encoded(dispatch(decoded(data)))
        if len(response) > 16 * WIRE_LIMIT:
            raise OverflowError()
        return response, 0
    except OverflowError:
        return encoded(failure("limit")), 1
    except Exception:
        return encoded(failure("processing")), 1


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(10)
        data = self.rfile.read(WIRE_LIMIT + 1)
        if data == b"ping":
            self.wfile.write(b"ready")
            return
        response, _ = reply(data, self.server.dispatch)
        self.wfile.write(response)


class Server(socketserver.UnixStreamServer):
    def handle_error(self, request, client_address):
        pass  # never dump exception strings or inputs


def listen(path, dispatch):
    Path(path).unlink(missing_ok=True)
    with Server(str(path), Handler) as server:
        server.dispatch = dispatch
        server.serve_forever()

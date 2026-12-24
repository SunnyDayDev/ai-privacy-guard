"""One bounded JSON request per local Unix socket connection."""
import json
from pathlib import Path
import socketserver

from bridge import WIRE_LIMIT
from protocol import encoded, failure


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(10)
        data = self.rfile.read(WIRE_LIMIT + 1)
        if data == b"ping":
            self.wfile.write(b"ready")
            return
        try:
            if len(data) > WIRE_LIMIT:
                raise OverflowError()
            response = encoded(self.server.dispatch(json.loads(data.decode())))
            if len(response) > 16 * WIRE_LIMIT:
                raise OverflowError()
        except OverflowError:
            response = encoded(failure("limit"))
        except Exception:
            response = encoded(failure("processing"))
        self.wfile.write(response)


class Server(socketserver.UnixStreamServer):
    def handle_error(self, request, client_address):
        pass  # never dump exception strings or inputs


def listen(path, dispatch):
    Path(path).unlink(missing_ok=True)
    with Server(str(path), Handler) as server:
        server.dispatch = dispatch
        server.serve_forever()

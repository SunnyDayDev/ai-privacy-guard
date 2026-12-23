"""One resident CPU model. Single request at a time inside a networkless container."""
import json
from pathlib import Path
import socketserver

from bridge import SOCKET, WIRE_LIMIT
from detect import process
from model import Model
from protocol import failure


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
            response = process(json.loads(data), self.server.model)
        except OverflowError:
            response = failure("limit")
        except Exception:
            response = failure("processing")
        self.wfile.write(json.dumps(response, ensure_ascii=False).encode())


class Server(socketserver.UnixStreamServer):
    def handle_error(self, request, client_address):
        pass  # never dump exception strings or inputs


if __name__ == "__main__":
    Path(SOCKET).unlink(missing_ok=True)
    with Server(SOCKET, Handler) as server:
        server.model = Model()
        server.serve_forever()

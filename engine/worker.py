"""The reference worker can use a mounted model socket or an inline adapter."""
from adapters import ModelAdapter
from bridge import SOCKET
from detect import process
from server import listen


def serve(model: ModelAdapter | None = None):
    listen(SOCKET, lambda req: process(req, model))


if __name__ == "__main__":
    serve()

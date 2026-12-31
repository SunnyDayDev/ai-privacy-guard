"""One bounded POSIX pipe exchange, also used by provider contract checks."""
import os
from selectors import DefaultSelector, EVENT_READ, EVENT_WRITE
import signal
import subprocess
from time import monotonic

from bridge import WIRE_LIMIT


class Rejected(Exception):
    """The program explicitly exited unsuccessfully."""


def exchange(program, data, *, timeout=5):
    if not os.path.isabs(program):
        raise ValueError()
    if len(data) > WIRE_LIMIT:
        raise OverflowError()
    deadline = monotonic() + timeout
    env = {key: os.environ[key] for key in ("HOME", "PATH") if key in os.environ}
    with subprocess.Popen(
        [program], cwd="/", env=env, start_new_session=True,
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
    ) as child:
        try:
            response = _transfer(child, data, deadline)
            try:
                status = child.wait(timeout=max(0, deadline - monotonic()))
            except subprocess.TimeoutExpired:
                raise TimeoutError() from None
            if monotonic() > deadline:
                raise TimeoutError()
            if status < 0:
                raise OSError()
            if status:
                raise Rejected()
            return response
        finally:
            if child.returncode is None:
                # A descendant can hold a pipe open after the bridge exits.
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass


def _transfer(child, data, deadline):
    # Drain output while delivering input. communicate() would buffer unbounded stdout.
    output = bytearray()
    pending = memoryview(data)
    with DefaultSelector() as pipes:
        for pipe, event in ((child.stdin, EVENT_WRITE), (child.stdout, EVENT_READ)):
            os.set_blocking(pipe.fileno(), False)
            pipes.register(pipe, event)
        while pipes.get_map():
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise TimeoutError()
            for key, event in pipes.select(remaining):
                if event == EVENT_WRITE:
                    pending = pending[os.write(key.fd, pending):]
                    if pending:
                        continue
                else:
                    chunk = os.read(key.fd, min(65536, WIRE_LIMIT + 1 - len(output)))
                    if chunk:
                        output.extend(chunk)
                        if len(output) > WIRE_LIMIT:
                            raise OverflowError()
                        continue
                pipes.unregister(key.fd)
                key.fileobj.close()
    return bytes(output)

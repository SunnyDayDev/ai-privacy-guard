"""One serial stream, with bounded admission and priority for interactive requests."""
import asyncio
from contextlib import suppress
from itertools import count
import json
import os

from persistent import CLIENT, REPLY_LIMIT, SOCKET, STREAM, WIRE_LIMIT
from protocol import failure, payload, target, validate, verify


class Connection:
    def __init__(self, target):
        self.target = target
        self.proc = None
        self.container = None

    @property
    def connected(self):
        return self.proc is not None and self.proc.returncode is None

    async def close(self):
        proc, self.proc = self.proc, None
        if proc is not None:
            proc.stdin.close()
            try:
                await asyncio.wait_for(proc.wait(), 0.4)
            except asyncio.TimeoutError:
                with suppress(ProcessLookupError):
                    proc.kill()
                await proc.wait()

    async def connect(self, container):
        command, env = await asyncio.to_thread(self.target, container)
        self.container = container
        entry = ["privacy-worker", "--stream"] if container else ["python", "-u", "-c", STREAM]
        self.proc = await asyncio.create_subprocess_exec(
            *command, *entry, env=env,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, limit=REPLY_LIMIT + 1)
        if await self.proc.stdout.readline() != b"ready\n":
            raise OSError()

    async def exchange(self, req):
        container = target(req)
        if not self.connected or self.container != container:
            await self.close()
            await self.connect(container)
        data = payload(req)
        if len(data) > WIRE_LIMIT:
            raise OverflowError()
        self.proc.stdin.write(data + b"\n")
        await self.proc.stdin.drain()
        line = await self.proc.stdout.readline()
        if not line.endswith(b"\n") or len(line) > REPLY_LIMIT + 1:
            raise OSError()
        answer = json.loads(line)
        if answer.get("status") == "error":
            return failure("processing")
        verify(req, answer)
        return answer


class Service:
    def __init__(self, worker, container, connection):
        # A wrapper may set a different container from the caller's environment.
        self.cli = dict(op="open", worker=worker,
                        container=os.environ.pop("AI_PRIVACY_LAUNCH_CONTAINER", None))
        self.client = dict(op="open", client=CLIENT, container=container)
        self.connection = connection
        self.queue = asyncio.PriorityQueue(maxsize=16)
        self.serial = count()
        self.stopping = asyncio.Event()
        self.stopped = asyncio.Event()
        self.clients = 0

    async def process(self):
        while True:
            # Release the completed request before waiting for another client.
            await self.process_one(await self.queue.get())

    async def process_one(self, entry):
        _, _, req, result = entry
        if result.cancelled():
            return
        try:
            reply = await asyncio.wait_for(self.connection.exchange(req), 155)
        except Exception:
            await self.connection.close()
            reply = failure("unavailable")
        if not result.done():
            result.set_result(reply)

    async def submit(self, req):
        validate(req, host=True)
        future = asyncio.get_running_loop().create_future()
        priority = {"context": 0, "mask": 0, "mail": 1, "git": 2}[req["profile"]]
        self.queue.put_nowait((priority, next(self.serial), req, future))
        return await asyncio.wait_for(future, 160 if priority else 6)

    async def handle(self, reader, writer):
        self.clients += 1
        try:
            if self.clients > 24:
                return
            line = await asyncio.wait_for(reader.readline(), 2)
            if len(line) > 4096:
                return
            hello = json.loads(line)
            if hello == {"op": "status"}:
                answer = dict(state="running" if self.connection.connected else "disconnected")
            elif hello == {"op": "stop"}:
                self.stopping.set()
                await self.stopped.wait()
                answer = dict(state="stopped")
            elif hello in (self.cli, self.client):
                writer.write(b'{"state":"ready"}\n')
                await writer.drain()
                line = await asyncio.wait_for(reader.readline(), 2)
                if not line:
                    return
                if len(line) > WIRE_LIMIT + 1 or not line.endswith(b"\n"):
                    raise ValueError()
                answer = await self.submit(json.loads(line))
            else:
                answer = dict(state="different")
            writer.write(json.dumps(answer, ensure_ascii=False).encode() + b"\n")
            await writer.drain()
        except Exception:
            writer.write(json.dumps(failure("unavailable")).encode() + b"\n")
        finally:
            writer.close()
            self.clients -= 1


async def run(worker, container, target):
    connection = Connection(target)
    service = Service(worker, container, connection)
    try:
        initial = os.environ.pop("AI_PRIVACY_INITIAL_CONTAINER", "") or None
        await asyncio.wait_for(connection.connect(initial), 4)
        server = await asyncio.start_unix_server(service.handle, path=str(SOCKET),
                                                 limit=WIRE_LIMIT + 1)
        task = asyncio.create_task(service.process())
        await service.stopping.wait()
        server.close()
        SOCKET.unlink(missing_ok=True)
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task
    finally:
        await connection.close()
        service.stopped.set()
        await asyncio.sleep(0)

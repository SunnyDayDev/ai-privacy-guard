"""Synthetic Reader API v1 checks. Supply an installed CLI and optionally a client test adapter."""
import argparse
import asyncio
from base64 import b64decode, b64encode
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from uuid import UUID, uuid4

LIMIT = 4 * 1024 * 1024


def require(ok):
    if not ok:
        raise ValueError()


def encode(obj):
    return json.dumps(obj, separators=(",", ":"), allow_nan=False).encode()


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs))
    return result


def decode(raw):
    require(len(raw) <= LIMIT)
    return json.loads(raw.decode("utf-8"), object_pairs_hook=unique)


def identifier(value):
    parsed = UUID(value)
    require(parsed.int and str(parsed) == value)
    return value


def binary(value, size):
    data = b64decode(value, validate=True)
    require(len(data) == size and b64encode(data).decode() == value)
    return data


def send(exchange, request):
    raw = encode(request)
    require(len(raw) <= LIMIT)
    reply = decode(exchange(raw))
    require(reply.keys() == {"version", "id", "revision", "outcome", "result"})
    require(type(reply["version"]) is int and reply["version"] == 1)
    require(reply["id"] == request["id"] and reply["outcome"] == "ok")
    require(type(reply["revision"]) is int and 0 < reply["revision"] < 2**64)
    return reply


def challenge(reply, approving=False):
    result = reply["result"]
    require(result.keys() == {"challenge", "generation", "sealed", "approval"})
    identifier(result["generation"])
    identifier(result["challenge"])
    binary(result["sealed"], 113)
    require((result["approval"] is not None) == approving)
    return result


def probe(exchange, vault, public):
    """Begin with a fresh test public point, then abandon the challenge. No key access."""
    require(len(public) == 65 and public[0] == 4)
    params = dict(vault=identifier(vault), public=b64encode(public).decode(),
                  intent={"action": "enroll"})
    request = dict(version=1, id=str(uuid4()), op="begin", params=params)
    return challenge(send(exchange, request))["challenge"]


class Host:
    """Only public commands. The CLI owns all file keys in a disposable HOME."""

    def __init__(self, cli, home):
        self.cli = cli
        self.home = Path(home)
        self.marker = uuid4().hex
        self.owner = self.keys("owner")
        self.vault = self.command("init", "--public-key", "owner.pub", "--confirm", self.owner)["id"]
        self.target = self.keys("target")

    def target_point(self):
        # The CLI's generated P-256 SPKI ends with the uncompressed public point.
        pem = (self.home / "target.pub").read_bytes().splitlines()
        point = b64decode(b"".join(pem[1:-1]), validate=True)[-65:]
        require(hashlib.sha256(point).hexdigest() == self.target)
        return point

    def run(self, *args, data=b"", code=0):
        proc = subprocess.run(
            [self.cli, *args], input=data, capture_output=True, timeout=20,
            env={"HOME": str(self.home), "PATH": "/usr/bin:/bin"}, cwd=self.home,
        )
        require(proc.returncode == code and len(proc.stdout) <= LIMIT)
        require(self.marker.encode() not in proc.stdout + proc.stderr)
        if code == 2:
            require(not proc.stdout and 0 < len(proc.stderr) <= 1024)
        else:
            require(not proc.stderr)
        return proc.stdout

    def command(self, *args):
        return decode(self.run("vault", *args))

    def keys(self, name):
        return self.command("keygen", "--private-key", name + ".key",
                            "--public-key", name + ".pub")["fingerprint"]

    def exchange(self, raw):
        return self.run("vault", "reader", data=raw)

    def enroll(self, name):
        return self.command("enroll", "--vault", self.vault, "--private-key", name + ".key")

    def approve(self, pending, key="owner"):
        return self.command("approve", pending["request"], "--vault", self.vault,
                            "--confirm", pending["fingerprint"], "--private-key", key + ".key")

    def capture(self):
        self.run("scan", "--record", data=b"token=" + self.marker.encode(), code=1)
        row, = self.command("list")["records"]
        require(row["evidence"] is True)
        return identifier(row["id"])


def check_host(host):
    point = host.target_point()
    finding = host.capture()
    before = host.command("status")
    public = b64encode(point).decode()
    params = dict(vault=host.vault, public=public, intent=dict(action="enroll"))
    begin = dict(version=1, id=str(uuid4()), op="begin", params=params)
    raw = encode(begin)
    for invalid in (
        raw[:-1], raw + raw, b"\xff", raw.ljust(LIMIT + 1),
        encode(dict(begin, version=2)), encode(dict(begin, id=str(UUID(int=0)))),
        encode(dict(begin, extra=True)), encode(dict(begin, params=dict(params, vault=str(uuid4())))),
        encode(dict(begin, params=dict(params, intent=dict(action="reveal", id=finding)))),
        *(encode(dict(begin, op=op, params={})) for op in ("clear", "status", "list", "bb.stage")),
    ):
        host.run("vault", "reader", data=invalid, code=2)
    require(host.command("status") == before)

    # Replace the byte transport to exercise the exact inclusive frame limit.
    pending = probe(lambda data: host.exchange(data.ljust(LIMIT)), host.vault, point)
    bad = dict(vault=host.vault, challenge=pending, proof=b64encode(bytes(32)).decode())
    finish = dict(version=1, id=str(uuid4()), op="finish", params=bad)
    host.run("vault", "reader", data=encode(finish), code=2)
    require(host.command("status")["recipients"] == before["recipients"])

    request = host.enroll("target")
    require(request["fingerprint"] == host.target)
    host.run("vault", "approve", request["request"], "--confirm", host.owner,
             "--private-key", "owner.key", code=2)
    require(host.command("status")["recipients"] == before["recipients"])
    require(host.approve(request)["approved"] == host.target)
    host.run("vault", "approve", request["request"], "--confirm", host.target,
             "--private-key", "owner.key", code=2)
    host.run("vault", "reveal", finding, "--vault", host.vault,
             "--private-key", "target.key", code=2)


def check_delivery(host, finding, generation, outcome):
    require(outcome.keys() == {"slot", "record", "aad", "blob"})
    binary(outcome["slot"], 113)
    require(outcome["record"]["id"] == finding and outcome["record"]["evidence"] is True)
    aad = decode(b64decode(outcome["aad"], validate=True))
    require(aad == [1, host.vault, generation, outcome["record"]])
    blob = b64decode(outcome["blob"], validate=True)
    require(len(blob) > 113 + 12 + 16)
    return blob


async def session(client, host, fault):
    """Proxy six single-frame exchanges. Only the test adapter uses line framing."""
    finding = host.capture()
    pending = host.enroll("target")
    setup = dict(vault=host.vault, finding=finding, expected=host.marker,
                 request=pending["request"], confirm=host.target)
    seen = set()

    async def receive(op):
        raw = await client.stdout.readline()
        require(raw.endswith(b"\n") and host.marker.encode() not in raw)
        frame = decode(raw[:-1])
        require(frame.keys() == {"version", "id", "op", "params"})
        require(type(frame["version"]) is int and frame["version"] == 1 and frame["op"] == op)
        require(identifier(frame["id"]) not in seen)
        seen.add(frame["id"])
        require(frame["params"]["vault"] == host.vault)
        return frame

    async def deliver(frame):
        client.stdin.write(encode(frame) + b"\n")
        await client.stdin.drain()

    await deliver(setup)
    intents = (
        dict(action="enroll"),
        dict(action="approve", request=pending["request"], confirm=host.target),
        dict(action="reveal", id=finding),
    )
    fingerprint = None
    for intent in intents:
        action = intent["action"]
        begin = await receive("begin")
        params = begin["params"]
        require(params.keys() == {"vault", "public", "intent"} and params["intent"] == intent)
        point = binary(params["public"], 65)
        actual = hashlib.sha256(point).hexdigest()
        if action == "enroll":
            fingerprint = actual
        require(point[0] == 4 and actual == fingerprint)
        reply = send(host.exchange, begin)
        result = challenge(reply, action == "approve")
        if action == "enroll" and fault == "disconnect":
            break
        if action == "enroll" and fault in ("version", "id", "generation"):
            if fault == "generation":
                result["generation"] = str(uuid4())
            else:
                reply[fault] = 2 if fault == "version" else str(uuid4())
            await deliver(reply)
            break
        if action == "approve":
            approval = result["approval"]
            require(approval.keys() == {"master", "target", "slot"})
            require(binary(approval["target"], 65) == host.target_point())
            binary(approval["slot"], 113)
            binary(approval["master"], 65)
            if fault in ("target", "master"):
                approval[fault] = b64encode(point).decode()
                await deliver(reply)
                break
        await deliver(reply)
        finish = await receive("finish")
        params = finish["params"]
        require(params.keys() - {"wrapped"} == {"vault", "challenge", "proof"})
        require(params["challenge"] == result["challenge"])
        binary(params["proof"], 32)
        if action == "approve":
            binary(params["wrapped"], 113)
        else:
            require(params.get("wrapped") is None)
        response = send(host.exchange, finish)
        outcome = response["result"]
        require(response["revision"] > reply["revision"])
        if action == "enroll":
            require(outcome["request"] == result["challenge"] and outcome["fingerprint"] == fingerprint)
            require(type(outcome["expires"]) is int and outcome["expires"] > 0)
            require(host.approve(outcome)["approved"] == fingerprint)
        elif action == "approve":
            require(outcome == host.command("status") and outcome["id"] == host.vault)
            require(outcome["revision"] == response["revision"])
            require(dict(fingerprint=host.target, verified=True) in outcome["recipients"])
        else:
            blob = check_delivery(host, finding, result["generation"], outcome)
            if fault == "blob":
                outcome["blob"] = b64encode(blob[:-1] + bytes([blob[-1] ^ 1])).decode()
            replay = dict(finish, id=str(uuid4()))
            host.run("vault", "reader", data=encode(replay), code=2)
        await deliver(response)

    client.stdin.close()
    require(not await client.stdout.read(1))
    require(await client.wait() == (2 if fault else 0))
    if not fault:
        # The host accepts an opaque slot. Prove the new file reader can actually use it.
        other = host.keys("other")
        require(host.approve(host.enroll("other"), key="target")["approved"] == other)


async def check_client(cli, adapter):
    for fault in ("disconnect", "version", "id", "generation", "target", "master", "blob", None):
        with tempfile.TemporaryDirectory() as home, tempfile.TemporaryDirectory() as local:
            host = Host(cli, home)
            proc = await asyncio.create_subprocess_exec(
                adapter, cwd=local, env={"HOME": local, "PATH": "/usr/bin:/bin"},
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                limit=LIMIT,
            )
            try:
                await asyncio.wait_for(session(proc, host, fault), timeout=20)
            finally:
                if proc.returncode is None:
                    proc.kill()
                    await proc.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cli", required=True, type=Path)
    parser.add_argument("--client", type=Path, help="Reader test adapter executable")
    args = parser.parse_args()
    try:
        cli = args.cli.resolve(strict=True)
        with tempfile.TemporaryDirectory() as home:
            check_host(Host(cli, home))
        if args.client:
            asyncio.run(check_client(cli, args.client.resolve(strict=True)))
    except Exception:
        sys.exit("Reader API v1 check failed")
    print("Reader API v1 file and transport checks passed" +
          (" including client checks" if args.client else ""))


if __name__ == "__main__":
    main()

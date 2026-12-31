"""Check an installed Configuration API v1 program using synthetic requests."""
import argparse
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import tempfile
import time

LIMIT = 262144


def unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError()
    return result


def exchange(program, env, request, success):
    deadline = time.monotonic() + 2
    with subprocess.Popen([program], cwd="/", env=env, start_new_session=True,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, bufsize=0) as child:
        try:
            # Even the over-limit probe fits in the initial pipe buffer.
            if child.stdin.write(request) != len(request):
                raise ValueError()
            child.stdin.close()
            reply = bytearray()
            while True:
                left = deadline - time.monotonic()
                if left <= 0 or not select.select([child.stdout], [], [], left)[0]:
                    raise TimeoutError()
                part = child.stdout.read(min(8192, LIMIT + 1 - len(reply)))
                if not part:
                    break
                reply.extend(part)
                if len(reply) > LIMIT:
                    raise ValueError()
            status = child.wait(timeout=max(0, deadline - time.monotonic()))
            if status < 0 or (status == 0) != success or time.monotonic() > deadline:
                raise ValueError()
        finally:
            if child.returncode is None:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
    if not success:
        if reply:
            raise ValueError()
        return
    obj = json.loads(reply.decode("utf-8"), object_pairs_hook=unique)
    if (obj.keys() != {"version", "settings"} or type(obj["version"]) is not int
            or obj["version"] != 1 or not isinstance(obj["settings"], dict)):
        raise ValueError()


def check(cli, program, home):
    env = {"HOME": str(home), "PATH": "/usr/bin:/bin"}
    directory = home / ".config/ai-privacy-guard"
    directory.mkdir(parents=True)
    # A legacy CLI that ignores modules must not pass on its own defaults.
    (directory / "config.toml").write_text("unknown_setting = true\n")
    (directory / "modules.toml").write_text(
        '[configuration]\nprovider="program"\nprogram=' + json.dumps(str(program), ensure_ascii=False),
        encoding="utf-8")

    valid = b'{"version":1,"operation":"load"}'
    exchange(program, env, valid.ljust(1024), True)
    exchange(program, env, b'{ "operation": "load", "version": 1 }\n', True)
    for bad in (valid.ljust(1025), valid + valid, b"", b"\xff", b"[]", b"{}",
                b'{"version":true,"operation":"load"}', b'{"version":1.0,"operation":"load"}',
                b'{"version":2,"operation":"load"}', b'{"version":1,"operation":"save"}',
                b'{"version":1,"operation":"load","operation":"load"}',
                b'{"version":1,"operation":"load","extra":true}'):
        exchange(program, env, bad, False)

    # Exercise recovery and the CLI's actual settings validator. This operation
    # never submits text, executes selected detectors or starts a daemon.
    result = subprocess.run([cli, "daemon", "status"], cwd=home, env=env,
                            stdin=subprocess.DEVNULL, capture_output=True, timeout=5, check=True)
    if type(json.loads(result.stdout)["autostart"]) is not bool:
        raise ValueError()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--program", required=True, type=Path)
    parser.add_argument("--cli", required=True, type=Path)
    args = parser.parse_args()
    try:
        if not args.program.is_absolute() or not args.cli.is_absolute():
            raise ValueError()
        with tempfile.TemporaryDirectory() as tmp:
            check(args.cli, args.program, Path(tmp).resolve())
    except Exception:
        sys.exit("Configuration API v1 check failed")
    print("Configuration API v1 checks passed")


if __name__ == "__main__":
    main()

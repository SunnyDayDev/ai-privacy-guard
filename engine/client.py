"""Client boundary. Never relay Docker stderr, arbitrary worker fields or raw input."""
import json
import os
import subprocess
import sys

from bridge import WIRE_LIMIT
from protocol import CONTAINER, decoded, failure, payload, target, validate, verify

DEFAULT = os.environ.get("AI_PRIVACY_CONTAINER", "ai-privacy-guard-filter")


def isolated_target(container):
    container = DEFAULT if container is None else container
    if not CONTAINER.fullmatch(container):
        raise ValueError()
    env = {k: v for k, v in os.environ.items() if not k.startswith("DOCKER_")}

    def docker(*args):
        result = subprocess.run(["docker", *args], input=b"", capture_output=True,
                                env=env, timeout=8, check=True)
        return result.stdout

    endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}").decode().strip()
    if not endpoint.startswith("unix:///"):
        raise OSError()
    target = ("--host", endpoint)
    state = docker(*target, "inspect", "--format",
                   "{{.Id}} {{.HostConfig.NetworkMode}} {{.HostConfig.LogConfig.Type}}",
                   container).decode().split()
    if state[1:] != ["none", "none"]:
        raise OSError()
    return ["docker", *target, "exec", "-i", state[0]], env


def request(req):
    validate(req, host=True)
    data = json.dumps(req, ensure_ascii=False).encode()
    if len(data) > WIRE_LIMIT:
        raise OverflowError()
    from persistent import shared_request
    response = shared_request(data, DEFAULT)
    if response is None:
        name = target(req)
        command, env = isolated_target(name)
        entry = ["privacy-worker"] if name else ["python", "bridge.py"]
        response = subprocess.run([*command, *entry], input=payload(req), env=env,
                                  capture_output=True, timeout=155, check=True).stdout
    answer = decoded(response)
    if answer.get("status") == "error" and answer.get("reason") == "limit":
        raise OverflowError()
    verify(req, answer)
    return answer


def safe_request(req):
    try:
        return request(req)
    except OverflowError:
        return failure("limit")
    except subprocess.TimeoutExpired:
        return failure("timeout")
    except (OSError, subprocess.SubprocessError):
        return failure("unavailable")
    except Exception:
        return failure("invalid")


def main():
    if worker := os.environ.pop("AI_PRIVACY_SERVE_WORKER", None):
        from persistent import serve
        return serve(worker, DEFAULT, isolated_target)
    try:
        data = sys.stdin.buffer.read(WIRE_LIMIT + 1)
        result = safe_request(decoded(data)) if len(data) <= WIRE_LIMIT else failure("limit")
    except Exception:
        result = failure("invalid")
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result["status"] == "complete" else 1


if __name__ == "__main__":
    sys.exit(main())

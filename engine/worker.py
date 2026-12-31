"""Reference assembly for the Worker API v1 socket and one-shot program."""
from functools import partial
import os
import stat
import sys

from adapters import ModelAdapter
import bridge
from detect import detect
from model_api import Remote, check_name, predictions
import program
from protocol import VERSION, decoded, encoded, failure, policy, render, validate
from server import listen, reply

DEFAULT = "privacy-guard-openai"
RULE_PREFIXES = {DEFAULT: "opf"}
ROUTE_LIMIT = 16384


def load_routes(path):
    """Read only the file selected by the owner at worker startup."""
    if not os.path.isabs(path):
        raise ValueError()
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError()
        data = stream.read(ROUTE_LIMIT + 1)
    if len(data) > ROUTE_LIMIT:
        raise OverflowError()
    config = decoded(data)
    if (not isinstance(config, dict) or set(config) != {"version", "models"}
            or type(config["version"]) is not int or config["version"] != 1
            or not isinstance(config["models"], dict) or not config["models"]):
        raise ValueError()
    routes = {}
    for name, route in config["models"].items():
        if not isinstance(route, dict) or set(route) not in ({"socket"}, {"program"}):
            raise ValueError()
        target, = route.values()
        if not isinstance(target, str) or not os.path.isabs(target) or b"\0" in target.encode():
            raise ValueError()
        if "program" in route:
            transport = partial(program.exchange, target)
        else:
            transport = partial(bridge.exchange, path=target)
        routes[name] = Remote(name, transport)
    return routes


def process(req, model: ModelAdapter | None = None, *, routes=None):
    validate(req)
    options = req.get("options", {}).copy()
    name = options.pop("model", DEFAULT if model is None else model.engine)
    check_name(name)
    if model is None:
        model = Remote(name) if routes is None else routes.get(name)
    elif routes is not None:
        raise ValueError()
    if model is None or model.engine != name:
        raise ValueError()
    prefix = RULE_PREFIXES.get(name, name)
    settings, revision = policy()
    profile = req["profile"]
    enabled = {} if profile == "mask" else settings[profile]
    inference = "context" if profile == "mask" else profile
    output = []
    for item in req["items"]:
        text = item["text"]
        spans = predictions(model, text, options, profile=inference)
        hits = detect(text, spans, enabled, profile, prefix)
        row = dict(id=item["id"], status="complete", findings=hits)
        if req["mode"] == "redact":
            row["redacted_text"] = render(text, hits, profile=profile)
        output.append(row)
    answer = dict(version=1, engine_version=VERSION, policy_version=revision, status="complete", items=output)
    if "options" in req:
        answer["options"] = req["options"]
    return answer


def serve(model: ModelAdapter | None = None, *, routes=None):
    listen(bridge.SOCKET, partial(process, model=model, routes=routes))


def main(args):
    stdio = args[:1] == ["--stdio"]
    if stdio:
        args = args[1:]
    try:
        if args and (len(args) != 2 or args[0] != "--routes"):
            raise ValueError()
        routes = load_routes(args[1]) if args else None
        if not stdio:
            serve(routes=routes)
            return 0
        data = sys.stdin.buffer.read(bridge.WIRE_LIMIT + 1)
        response, status = reply(data, partial(process, routes=routes))
    except Exception:
        response, status = encoded(failure("processing")), 1
    if stdio:
        sys.stdout.buffer.write(response)
    return status


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

"""Model API v1. One text per request, byte ranges only on the wire."""
from bisect import bisect_left
import json
from pathlib import Path
import re
import sys

from adapters import ModelAdapter, load_model
from bridge import WIRE_LIMIT, exchange
from protocol import MAX_BYTES, OPTIONAL, MANDATORY, check_options, encoded
from server import listen

NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,39}")
ROOT = Path("/models")


def endpoint(name):
    if not isinstance(name, str) or not NAME.fullmatch(name):
        raise ValueError()
    return ROOT / name / "model.sock"


def offsets(text):
    starts = [0]
    for char in text:
        starts.append(starts[-1] + len(char.encode()))
    return starts


def infer(query, adapter: ModelAdapter):
    if (set(query) != {"version", "model", "profile", "options", "text"}
            or type(query["version"]) is not int or query["version"] != 1
            or query["model"] != adapter.engine
            or query["profile"] not in ("context", "git", "mail")
            or len(query["text"].encode()) > MAX_BYTES):
        raise ValueError()
    options = query["options"]
    check_options(options)
    text = query["text"]
    starts = offsets(text)
    spans = []
    for a, b, label in adapter.spans(text, options, profile=query["profile"]):
        if (type(a) is not int or type(b) is not int or not 0 <= a < b <= len(text)
                or label not in MANDATORY | OPTIONAL or len(spans) >= 16000):
            raise ValueError()
        spans.append([starts[a], starts[b], label])
    return dict(version=1, status="complete", model=adapter.engine, options=options, spans=spans)


def call(name, query):
    data = encoded(query)
    if len(data) > WIRE_LIMIT:
        raise OverflowError()
    return json.loads(exchange(data, endpoint(name)).decode())


class Remote:
    def __init__(self, name):
        endpoint(name)
        self.engine = name

    def spans(self, text, options, *, profile):
        query = dict(version=1, model=self.engine, profile=profile, options=options, text=text)
        reply = call(self.engine, query)
        if (set(reply) != {"version", "status", "model", "options", "spans"}
                or type(reply["version"]) is not int or reply["version"] != 1
                or reply["model"] != self.engine or reply["status"] != "complete"
                or encoded(reply["options"]) != encoded(options)
                or not isinstance(reply["spans"], list) or len(reply["spans"]) > 16000):
            raise ValueError()
        starts = offsets(text)
        for span in reply["spans"]:
            if not isinstance(span, list) or len(span) != 3:
                raise ValueError()
            a, b, label = span
            if (type(a) is not int or type(b) is not int or not 0 <= a < b <= starts[-1]
                    or label not in MANDATORY | OPTIONAL):
                raise ValueError()
            i, j = bisect_left(starts, a), bisect_left(starts, b)
            if starts[i] != a or starts[j] != b:
                raise ValueError()
            yield i, j, label


def serve(adapter: ModelAdapter):
    listen(endpoint(adapter.engine), lambda query: infer(query, adapter))


if __name__ == "__main__":
    serve(load_model(sys.argv[1]))

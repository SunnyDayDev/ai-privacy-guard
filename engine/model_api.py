"""Model API v1. One text per request, byte ranges only on the wire."""
from bisect import bisect_left
from collections.abc import Callable
from copy import deepcopy
from functools import partial
from pathlib import Path
import re
import sys

from adapters import ModelAdapter, load_model
from bridge import WIRE_LIMIT, exchange
from protocol import MAX_BYTES, check_options, decoded, encoded, offsets, validate_span
from server import listen

NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,39}")
ROOT = Path("/models")
MAX_SPANS = 16000


def check_name(name):
    if not isinstance(name, str) or not NAME.fullmatch(name):
        raise ValueError()


def endpoint(name):
    check_name(name)
    return ROOT / name / "model.sock"


def predictions(adapter: ModelAdapter, text, options, *, profile):
    """Validate both inline and remote adapters before filtering or merging."""
    check_name(adapter.engine)
    if (profile not in ("context", "git", "mail") or not isinstance(text, str)
            or len(text.encode()) > MAX_BYTES):
        raise ValueError()
    check_options(options)
    spans = []
    for a, b, label in adapter.spans(text, deepcopy(options), profile=profile):
        if len(spans) >= MAX_SPANS:
            raise ValueError()
        validate_span(a, b, label, len(text))
        spans.append((a, b, label))
    return spans


def infer(query, adapter: ModelAdapter):
    if (set(query) != {"version", "model", "profile", "options", "text"}
            or type(query["version"]) is not int or query["version"] != 1
            or query["model"] != adapter.engine):
        raise ValueError()
    options = query["options"]
    text = query["text"]
    spans = predictions(adapter, text, options, profile=query["profile"])
    starts = offsets(text)
    return dict(version=1, status="complete", model=adapter.engine, options=options,
                spans=[[starts[a], starts[b], label] for a, b, label in spans])


def call(name, query, transport=None):
    data = encoded(query)
    if len(data) > WIRE_LIMIT:
        raise OverflowError()
    return decoded(exchange(data, endpoint(name)) if transport is None else transport(data))


class Remote:
    def __init__(self, name, transport: Callable[[bytes], bytes] | None = None):
        check_name(name)
        self.engine = name
        self._call = call if transport is None else partial(call, transport=transport)

    def spans(self, text, options, *, profile):
        query = dict(version=1, model=self.engine, profile=profile, options=options, text=text)
        reply = self._call(self.engine, query)
        if (not isinstance(reply, dict) or set(reply) != {"version", "status", "model", "options", "spans"}
                or type(reply["version"]) is not int or reply["version"] != 1
                or reply["model"] != self.engine or reply["status"] != "complete"
                or encoded(reply["options"]) != encoded(options)
                or not isinstance(reply["spans"], list) or len(reply["spans"]) > MAX_SPANS):
            raise ValueError()
        starts = offsets(text)
        for span in reply["spans"]:
            if not isinstance(span, list) or len(span) != 3:
                raise ValueError()
            a, b, label = span
            validate_span(a, b, label, starts[-1])
            i, j = bisect_left(starts, a), bisect_left(starts, b)
            if starts[i] != a or starts[j] != b:
                raise ValueError()
            yield i, j, label


def serve(adapter: ModelAdapter):
    listen(endpoint(adapter.engine), lambda query: infer(query, adapter))


if __name__ == "__main__":
    serve(load_model(sys.argv[1]))

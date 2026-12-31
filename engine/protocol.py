"""Shared v1 framing, limits, and UTF-8 masking for the worker and local CLI."""
import hashlib
import json
from pathlib import Path
import re


VERSION = "1.0.0"
MAX_BYTES = 512 * 1024
MAX_ITEMS = 512
# Shared with the Rust CLI. Earlier categories win in the mask profile.
_categories = json.loads(Path(__file__).with_name("categories.json").read_bytes())
OPTIONAL = frozenset(_categories["optional"])
MANDATORY = frozenset(_categories["mandatory"])
MASK_ORDER = _categories["mandatory"] + _categories["optional"]
CONTAINER = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}")
SAFE_ID = re.compile(r"[a-zA-Z0-9_.-]{1,64}")


def policy():
    raw = Path(__file__).with_name("policy.json").read_bytes()
    settings = json.loads(raw)
    if set(settings) != {"mail", "git", "context"}:
        raise ValueError()
    for profile in settings.values():
        if set(profile) != OPTIONAL or any(type(v) is not bool for v in profile.values()):
            raise ValueError()
    return settings, hashlib.sha256(raw).hexdigest()[:16]


def encoded(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True,
                      separators=(",", ":")).encode()


def decoded(data):
    """Reject ambiguous JSON envelopes and option objects before dispatch."""
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError()
        return result

    def invalid(_):
        raise ValueError()

    return json.loads(data.decode("utf-8"), object_pairs_hook=unique, parse_constant=invalid)


def check_options(options):
    if not isinstance(options, dict) or len(encoded(options)) > 16384:
        raise ValueError()


def read_options(stream):
    data = stream.read(16385)
    if len(data) > 16384:
        raise OverflowError()
    options = decoded(data)
    check_options(options)
    return options


def target(req):
    # The routing field is consumed on the host. Only options cross the wire.
    if "container" not in req:
        return None
    name = req["container"]
    if not isinstance(name, str) or not CONTAINER.fullmatch(name) or "options" not in req:
        raise ValueError()
    return name


def payload(req):
    return encoded({k: v for k, v in req.items() if k != "container"})


def validate(req, *, host=False):
    fields = {"version", "profile", "mode", "items"}
    if host and target(req) is not None:
        fields.add("container")
    if "options" in req:
        fields.add("options")
        check_options(req["options"])
    if (set(req) != fields or type(req["version"]) is not int
            or req["version"] != 1 or req["mode"] not in ("scan", "redact")
            or req["profile"] not in ("mail", "git", "context", "mask") or not isinstance(req["items"], list)):
        raise ValueError()
    size = 0
    ids = set()
    for item in req["items"]:
        if (set(item) != {"id", "text"} or not SAFE_ID.fullmatch(item["id"])
                or item["id"] in ids):
            raise ValueError()
        ids.add(item["id"])
        size += len(item["text"].encode())
        if size > MAX_BYTES or len(ids) > MAX_ITEMS:
            raise OverflowError()


def failure(reason):
    return dict(version=1, engine_version=VERSION, policy_version="unknown",
                status="error", reason=reason, items=[])


def offsets(text):
    starts = [0]
    for char in text:
        starts.append(starts[-1] + len(char.encode()))
    return starts


def validate_span(start, end, label, limit):
    """Use one unit throughout a span. Wire callers also check UTF-8 boundaries."""
    if (type(start) is not int or type(end) is not int or not 0 <= start < end <= limit
            or label not in MANDATORY | OPTIONAL):
        raise ValueError()


def render(text, findings, *, profile=None):
    data = text.encode()
    merged = []
    for hit in sorted(findings, key=lambda x: (x["start"], -x["end"], x["source"] != "rule")):
        a, b, label = hit["start"], hit["end"], hit["category"]
        validate_span(a, b, label, len(data))
        if (hit["source"] not in ("rule", "model")
                or not SAFE_ID.fullmatch(hit["rule_id"])):
            raise ValueError()
        if data[a] & 192 == 128 or (b < len(data) and data[b] & 192 == 128):
            raise ValueError()
        if merged and a < merged[-1][1]:
            merged[-1][1] = max(b, merged[-1][1])
            if profile == "mask":
                merged[-1][2] = min(label, merged[-1][2], key=MASK_ORDER.index)
            elif label in MANDATORY and (merged[-1][2] in OPTIONAL or hit["source"] == "rule"):
                merged[-1][2] = label
        else:
            merged.append([a, b, label])
    result = bytearray()
    last = 0
    for a, b, label in merged:
        result.extend(data[last:a])
        result.extend(f"[{label}]".encode())
        last = b
    result.extend(data[last:])
    return result.decode()


def verify(req, answer):
    _, revision = policy()
    verify_batch(req, answer, revision)


def verify_batch(req, answer, revision):
    if not re.fullmatch(r"[a-fA-F0-9]{16}", revision):
        raise ValueError()
    expected = {"status", "version", "engine_version", "policy_version", "items"}
    if "options" in req:
        expected.add("options")
        if encoded(answer.get("options")) != encoded(req["options"]):
            raise ValueError()
    if (set(answer) != expected
            or answer["status"] != "complete" or type(answer["version"]) is not int or answer["version"] != 1
            or not isinstance(answer["items"], list)
            or answer["engine_version"] != VERSION or answer["policy_version"] != revision
            or len(answer["items"]) != len(req["items"])):
        raise ValueError()
    fields = {"id", "status", "findings"}
    if req["mode"] == "redact":
        fields.add("redacted_text")
    for item, result in zip(req["items"], answer["items"]):
        if (set(result) != fields or result["id"] != item["id"] or result["status"] != "complete"
                or not isinstance(result["findings"], list)
                or any(set(h) != {"start","end","rule_id","source","category"} for h in result["findings"])):
            raise ValueError()
        masked = render(item["text"], result["findings"], profile=req["profile"])
        if req["mode"] == "redact":
            if masked != result["redacted_text"]:
                raise ValueError()

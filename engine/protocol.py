"""Shared v1 framing, limits, and UTF-8 masking for the worker and local CLI."""
import hashlib
import json
from pathlib import Path
import re

VERSION = "1.0.0"
MAX_BYTES = 512 * 1024
MAX_ITEMS = 512
OPTIONAL = {"PERSON", "EMAIL", "PHONE", "ADDRESS", "PRIVATE_DATE"}
MANDATORY = {"PASSWORD", "OTP", "LICENSE_KEY", "TOKEN", "SECURE_URL", "ACCOUNT_NUMBER",
             "DOCUMENT_ID", "SECRET"}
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


def validate(req):
    if (set(req) != {"version", "profile", "mode", "items"} or type(req["version"]) is not int
            or req["version"] != 1 or req["mode"] not in ("scan", "redact")
            or req["profile"] not in ("mail", "git", "context") or not isinstance(req["items"], list)):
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


def render(text, findings):
    data = text.encode()
    merged = []
    for hit in sorted(findings, key=lambda x: (x["start"], -x["end"], x["source"] != "rule")):
        a, b, label = hit["start"], hit["end"], hit["category"]
        if (type(a) is not int or type(b) is not int or not 0 <= a < b <= len(data)
                or label not in MANDATORY | OPTIONAL or hit["source"] not in ("rule", "model")
                or not SAFE_ID.fullmatch(hit["rule_id"])):
            raise ValueError()
        if data[a] & 192 == 128 or (b < len(data) and data[b] & 192 == 128):
            raise ValueError()
        if merged and a < merged[-1][1]:
            merged[-1][1] = max(b, merged[-1][1])
            if label in MANDATORY and (merged[-1][2] in OPTIONAL or hit["source"] == "rule"):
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
    if (set(answer) != {"status", "version", "engine_version", "policy_version", "items"}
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
        masked = render(item["text"], result["findings"])
        if req["mode"] == "redact":
            if masked != result["redacted_text"]:
                raise ValueError()

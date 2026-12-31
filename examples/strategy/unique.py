#!/usr/bin/env python3
"""Strategy v1 example. Keep the first review at each exact byte range."""
import json
import sys

LIMIT = 4 * 1024 * 1024
MODES = {
    "configured": {"configured"},
    "rules": {"rules"},
    "model": {"model", "rules_fallback"},
    "confirm": {"rules", "rules_model", "rules_fallback"},
    "reverse": {"model", "model_rules", "rules_fallback"},
    "both": {"rules_model", "rules_fallback"},
    "screen": {"model_rules", "rules_fallback"},
}
CATEGORIES = {
    "authorization", "credential", "license_key", "model_secret", "otp",
    "password", "private_key", "provider_token", "signed_url", "token",
    "url_credentials",
}


def unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError()
    return result


def select(request):
    if (set(request) != {"version", "mode", "keepStrong", "coverage", "findings"}
            or type(request["version"]) is not int or request["version"] != 1
            or request["coverage"] not in MODES[request["mode"]]
            or type(request["keepStrong"]) is not bool
            or type(request["findings"]) is not list or len(request["findings"]) > 20096):
        raise ValueError()
    seen = set()
    indexes = []
    for i, hit in enumerate(request["findings"]):
        if (set(hit) != {"category", "decision", "start", "end", "prediction"}
                or hit["category"] not in CATEGORIES or hit["decision"] not in ("block", "review")
                or type(hit["prediction"]) is not bool
                or type(hit["start"]) is not int or type(hit["end"]) is not int
                or not 0 <= hit["start"] < hit["end"] <= 524288):
            raise ValueError()
        span = hit["start"], hit["end"]
        if hit["decision"] == "block" or request["coverage"] == "rules_fallback":
            indexes.append(i)
        elif span not in seen:
            indexes.append(i)
            seen.add(span)
    return indexes


if __name__ == "__main__":
    try:
        raw = sys.stdin.buffer.read(LIMIT + 1)
        if len(raw) > LIMIT or len(sys.argv) != 1:
            raise ValueError()
        request = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)
        print(json.dumps(dict(version=1, indexes=select(request)), separators=(",", ":")))
    except Exception:
        sys.exit(1)

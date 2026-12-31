#!/usr/bin/env python3
"""Independent Model API v1 program. Synthetic local substitute for a remote call."""
import json
import re
import sys

MODEL = "local-demo"


def predict(text, case_sensitive):
    flags = 0 if case_sensitive else re.IGNORECASE
    spans = []
    previous = end = 0
    for match in re.finditer(r"\bDEMO_VALUE\b", text, flags):
        if len(spans) == 16000:
            raise ValueError()
        start = end + len(text[previous:match.start()].encode())
        end = start + len(match[0].encode())
        previous = match.end()
        spans.append([start, end, "SECRET"])
    return spans


def unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError()
    return result


def main():
    limit = 4 * 1024 * 1024
    raw = sys.stdin.buffer.read(limit + 1)
    if len(raw) > limit or len(sys.argv) != 1:
        raise ValueError()
    query = json.loads(raw.decode("utf-8"), object_pairs_hook=unique)
    if (not isinstance(query, dict) or set(query) != {"version", "model", "text", "profile", "options"}
            or type(query["version"]) is not int or query["version"] != 1
            or query["model"] != MODEL or query["profile"] not in ("context", "mail", "git")
            or not isinstance(query["text"], str) or len(query["text"].encode()) > 512 * 1024):
        raise ValueError()
    options = query["options"]
    if (not isinstance(options, dict) or options.keys() - {"case_sensitive"}
            or type(options.get("case_sensitive", True)) is not bool):
        raise ValueError()
    spans = predict(query["text"], options.get("case_sensitive", True))
    print(json.dumps(dict(version=1, model=MODEL, status="complete", options=options, spans=spans)))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(1)

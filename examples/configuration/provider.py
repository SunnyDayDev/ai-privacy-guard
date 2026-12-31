#!/usr/bin/env python3
"""Read-only Configuration API v1 example with synthetic settings."""
import json
import sys

__version__ = "1.0.0"


def unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError()
    return obj


def main():
    raw = sys.stdin.buffer.read(1025)
    if len(raw) > 1024 or len(sys.argv) != 1:
        return 1
    request = json.loads(raw.decode("utf-8"), object_pairs_hook=unique)
    if (request != {"version": 1, "operation": "load"}
            or type(request["version"]) is not int):
        return 1
    # Replace these synthetic values with your own trusted settings source.
    settings = {"daemon": True, "ignore": {"presets": ["placeholder"]}, "git": {"weak": "block"}}
    reply = json.dumps({"version": 1, "settings": settings}, allow_nan=False).encode("utf-8")
    if len(reply) > 262144:
        return 1
    sys.stdout.buffer.write(reply)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, RecursionError):
        sys.exit(1)

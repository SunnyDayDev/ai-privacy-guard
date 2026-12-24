#!/usr/bin/env python3
"""Synthetic marker demo. Replace the lookup with trusted local inference."""
import json
from pathlib import Path
import re
import sys

if __name__ == "__main__" and not sys.argv[1:]:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))

from bridge import WIRE_LIMIT
from detect import process
from model_api import serve
from protocol import encoded, failure


class Demo:
    engine = "local-demo"

    def spans(self, text, options, *, profile):
        if options.keys() - {"case_sensitive"} or type(options.get("case_sensitive", True)) is not bool:
            raise ValueError()
        flags = 0 if options.get("case_sensitive", True) else re.IGNORECASE
        for match in re.finditer(r"\bDEMO_VALUE\b", text, flags):
            yield match.start(), match.end(), "SECRET"


def main():
    if sys.argv[1:] == ["--serve"]:
        serve(Demo())
        return 0
    try:
        data = sys.stdin.buffer.read(WIRE_LIMIT + 1)
        if len(data) > WIRE_LIMIT:
            raise OverflowError()
        response = process(json.loads(data.decode()), Demo())
        sys.stdout.buffer.write(encoded(response))
        return 0
    except Exception:
        sys.stdout.buffer.write(encoded(failure("processing")))
        return 1


if __name__ == "__main__":
    sys.exit(main())

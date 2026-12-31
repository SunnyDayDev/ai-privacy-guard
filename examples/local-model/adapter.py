#!/usr/bin/env python3
"""Synthetic marker demo. Replace the lookup with trusted local inference."""
from pathlib import Path
import re
import sys

if __name__ == "__main__" and not sys.argv[1:]:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))

from bridge import WIRE_LIMIT
from model_api import serve
from server import reply
from worker import process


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
    data = sys.stdin.buffer.read(WIRE_LIMIT + 1)
    response, status = reply(data, lambda req: process(req, Demo()))
    sys.stdout.buffer.write(response)
    return status


if __name__ == "__main__":
    sys.exit(main())

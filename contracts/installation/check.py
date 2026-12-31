#!/usr/bin/env python3
"""Check Component Manifest v1 files offline. Requires only Python 3.11+."""
import json
import os
import re
import stat
import sys


LIMIT = 16 * 1024
ID = re.compile(r"[a-z][a-z0-9-]{0,62}")
NUMBER = r"(?:0|[1-9][0-9]*)"
PRE = rf"(?:{NUMBER}|[0-9]*[A-Za-z-][A-Za-z0-9-]*)"
SEMVER = re.compile(
    rf"{NUMBER}\.{NUMBER}\.{NUMBER}(?:-{PRE}(?:\.{PRE})*)?"
    r"(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?"
)


def unique(pairs):
    if len(dict(pairs)) != len(pairs):
        raise ValueError()
    return dict(pairs)


def parse(raw):
    if len(raw) > LIMIT:
        raise ValueError()
    data = json.loads(raw.decode("utf-8"), object_pairs_hook=unique)
    if (type(data) is not dict
            or set(data) != {"schema", "component", "version", "provides", "requires", "optional"}
            or type(data["schema"]) is not int or data["schema"] != 1
            or not ID.fullmatch(data["component"])
            or len(data["version"]) > 100 or not SEMVER.fullmatch(data["version"])):
        raise ValueError()
    for field in ("provides", "requires", "optional"):
        if type(data[field]) is not dict or any(
            not ID.fullmatch(key) or type(value) is not int or not 1 <= value <= 65535
            for key, value in data[field].items()
        ):
            raise ValueError()
    if data["requires"].keys() & data["optional"].keys():
        raise ValueError()
    return data


def read(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError()
        return parse(stream.read(LIMIT + 1))


def compatible(components):
    if len({c["component"] for c in components}) != len(components):
        return False
    offered = {}
    for component in components:
        for name, generation in component["provides"].items():
            if offered.setdefault(name, generation) != generation:
                return False
    for component in components:
        if not component["requires"].items() <= offered.items():
            return False
        for name, generation in component["optional"].items():
            if name in offered and offered[name] != generation:
                return False
    return True


if __name__ == "__main__":
    if not 1 <= len(sys.argv) - 1 <= 64:
        sys.exit("Supply 1 to 64 component manifests.")
    try:
        if not compatible([read(path) for path in sys.argv[1:]]):
            sys.exit("Incompatible component contracts.")
    except (OSError, ValueError, TypeError, RecursionError):
        sys.exit("Invalid component manifest.")
    print("Compatible component contracts.")

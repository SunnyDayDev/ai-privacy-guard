"""Run synthetic Worker API v1 checks against an independently installed program."""
import argparse
from functools import partial
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
import program
from protocol import MAX_BYTES, MAX_ITEMS, decoded, encoded, read_options, validate, verify_batch


def check(exchange, profile, options):
    request = dict(version=1, mode="scan", profile=profile, items=[])
    if options is not None:
        request["options"] = options
    revision = None

    def success(req):
        nonlocal revision
        validate(req)
        answer = decoded(exchange(encoded(req)))
        if revision is None:
            revision = answer["policy_version"]
        verify_batch(req, answer, revision)
        for item in answer["items"]:
            hits = item["findings"]
            if len(hits) > 16000 or sum(h["end"] - h["start"] for h in hits) > 4 * 1024 * 1024:
                raise ValueError()

    success(request)
    items = [dict(id="z", text="Я 🎟 DEMO_VALUE\r\nDEMO_VALUE"), dict(id="a", text="")]
    success(dict(request, items=items))
    for change in (dict(version=True), dict(version=2), dict(extra=True), dict(profile="unknown"),
                   dict(mode="unknown"), dict(options=[]), dict(options={"x": "a" * 16384}),
                   dict(items=items * 2), dict(items=[dict(id="!", text="")]),
                   dict(items=[dict(id=str(n), text="") for n in range(MAX_ITEMS + 1)]),
                   dict(items=[dict(id="1", text="Я" * (MAX_BYTES // 2 + 1))])):
        try:
            error = decoded(exchange(encoded(dict(request, **change))))
        except program.Rejected:
            continue
        if error.get("status") != "error" or error.get("items", []):
            raise ValueError()
    success(dict(request, items=items, mode="redact"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--program", required=True)
    parser.add_argument("--profile", default="context", choices=("context", "mask", "mail", "git"))
    parser.add_argument("--options-stdin", action="store_true")
    args = parser.parse_args()
    try:
        options = read_options(sys.stdin.buffer) if args.options_stdin else None
        check(partial(program.exchange, args.program), args.profile, options)
    except Exception:
        sys.exit("Worker API v1 check failed")
    print("Worker API v1 checks passed")


if __name__ == "__main__":
    main()

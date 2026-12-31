"""Run synthetic Model API v1 checks against an independently installed provider."""
import argparse
from functools import partial
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
import bridge
import program
from model_api import Remote, predictions
from protocol import MAX_BYTES, decoded, encoded, read_options


def check(exchange, name, profile, options):
    model = Remote(name, exchange)
    for text in ("", "Я 🎟 DEMO_VALUE\r\nDEMO_VALUE"):
        predictions(model, text, options, profile=profile)
    query = dict(version=1, model=name, profile=profile, options=options, text="synthetic")
    other = "other" if name != "other" else "different"
    for change in (dict(version=True), dict(version=2), dict(extra=True), dict(model=other),
                   dict(profile="mask"), dict(options=[]), dict(options={"x": "a" * 16384}),
                   dict(text="Я" * (MAX_BYTES // 2 + 1))):
        try:
            error = decoded(exchange(encoded(dict(query, **change))))
        except program.Rejected:
            continue
        if error.get("status") != "error" or "spans" in error:
            raise ValueError()
    # A rejected request must not poison the next independent exchange.
    predictions(model, "synthetic", options, profile=profile)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--program")
    target.add_argument("--socket")
    parser.add_argument("--profile", default="context", choices=("context", "mail", "git"))
    parser.add_argument("--options-stdin", action="store_true")
    args = parser.parse_args()
    try:
        if args.program is not None:
            exchange = partial(program.exchange, args.program)
        else:
            if not Path(args.socket).is_absolute():
                raise ValueError()
            exchange = partial(bridge.exchange, path=args.socket)
        options = read_options(sys.stdin.buffer) if args.options_stdin else {}
        check(exchange, args.model, args.profile, options)
    except Exception:
        sys.exit("Model API v1 check failed")
    print("Model API v1 checks passed")


if __name__ == "__main__":
    main()

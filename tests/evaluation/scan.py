"""Score a trusted local stdin scanner on synthetic examples without storing predictions."""
from argparse import ArgumentParser, REMAINDER
import json
from pathlib import Path
import statistics
import subprocess
import sys
import time

from score import evaluate, require, unique_keys


def predict(command, data):
    result = subprocess.run(command, input=data, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, timeout=30)
    require(result.returncode in (0, 1) and len(result.stdout) <= 4 * 1024 * 1024)
    answer = json.loads(result.stdout.decode(), object_pairs_hook=unique_keys)
    require(answer["status"] == "complete" and isinstance(answer["findings"], list))
    require(result.returncode == 0 or answer["findings"])
    return [dict(start=hit["start"], end=hit["end"]) for hit in answer["findings"]]


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("gold", type=Path)
    parser.add_argument("command", nargs=REMAINDER)
    args = parser.parse_args()
    times = []
    try:
        require(args.command)
        with args.gold.open("rb") as gold:
            def scan(text):
                start = time.perf_counter()
                hits = predict(args.command, text)
                times.append(1000 * (time.perf_counter() - start))
                return hits

            report = evaluate(gold, predict=scan)
        report["median_ms"] = round(statistics.median(times), 2)
        report["p95_ms"] = round(sorted(times)[(95 * len(times) - 1) // 100], 2)
        print(json.dumps(report))
    except (OSError, ValueError, RecursionError, TypeError, KeyError, subprocess.SubprocessError):
        sys.exit("Invalid or incomplete inspection. No scores reported.")


if __name__ == "__main__":
    main()

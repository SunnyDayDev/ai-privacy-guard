"""Score ordered UTF-8 JSONL streams without printing examples or identifiers."""
from argparse import ArgumentParser
import json
from pathlib import Path
import re
import sys


def require(condition):
    if not condition:
        raise ValueError("Invalid evaluation data")


def unique_keys(pairs):
    result = dict(pairs)
    require(len(pairs) == len(result))
    return result


def records(stream):
    limit = 4 * 1024 * 1024
    while line := stream.readline(limit + 1):
        require(len(line) <= limit)
        record = json.loads(line.decode("utf-8"), object_pairs_hook=unique_keys)
        require(isinstance(record, dict))
        yield record


def interval(data, bounds):
    require(isinstance(bounds, list) and len(bounds) == 2)
    a, b = bounds
    require(type(a) is int and type(b) is int and 0 <= a < b <= len(data))
    for pos in (a, b):
        require(pos == len(data) or data[pos] & 192 != 128)
    return a, b


def percent(numerator, denominator):
    return round(100 * numerator / denominator, 4) if denominator else None


def evaluate(gold, predictions=None, *, predict=None):
    require((predictions is None) != (predict is None))
    answers = records(predictions) if predictions is not None else iter(())
    seen = set()
    values = covered = exact = partial = unrelated = benign = alarms = 0
    for case in records(gold):
        require(set(case) == {"id", "text", "expected"})
        name = case["id"]
        require(isinstance(name, str) and re.fullmatch(r"[a-zA-Z0-9_.-]{1,64}", name))
        require(name not in seen and len(seen) < 100_000)
        seen.add(name)
        require(isinstance(case["text"], str))
        data = case["text"].encode()
        require(len(data) <= 512 * 1024)
        require(isinstance(case["expected"], list) and len(case["expected"]) <= 512)
        targets = sorted(interval(data, span) for span in case["expected"])
        require(all(a[1] <= b[0] for a, b in zip(targets, targets[1:])))
        if predict is not None:
            result = dict(id=name, status="complete", findings=predict(data))
        else:
            result = next(answers, None)
            require(result is not None)
        require(set(result) == {"id", "status", "findings"})
        require(result["id"] == name and result["status"] == "complete")
        require(isinstance(result["findings"], list) and len(result["findings"]) <= 16000)
        hits = set()
        for hit in result["findings"]:
            require(isinstance(hit, dict) and set(hit) == {"start", "end"})
            hits.add(interval(data, [hit["start"], hit["end"]]))
        if not targets:
            benign += 1
            alarms += bool(hits)
            continue
        values += len(targets)
        for start, end in targets:
            exact += (start, end) in hits
            if any(a <= start and end <= b for a, b in hits):
                covered += 1
            elif any(a < end and start < b for a, b in hits):
                partial += 1
        unrelated += sum(not any(a < end and start < b for start, end in targets)
                         for a, b in hits)
    require(seen and next(answers, None) is None)
    return dict(messages=len(seen), benign=benign, values=values, covered=covered,
                exact=exact, partial=partial, missed=values - covered - partial,
                unrelated=unrelated, false_alarms=alarms,
                coverage_pct=percent(covered, values), exact_pct=percent(exact, values),
                false_alarm_pct=percent(alarms, benign))


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("gold", type=Path)
    parser.add_argument("predictions", type=Path)
    args = parser.parse_args()
    try:
        with args.gold.open("rb") as gold, args.predictions.open("rb") as predictions:
            print(json.dumps(evaluate(gold, predictions)))
    except (OSError, ValueError, RecursionError):
        sys.exit("Invalid or incomplete evaluation. No scores reported.")


if __name__ == "__main__":
    main()

import io
import json
import unittest

from .score import evaluate


def rows(*items):
    return io.BytesIO(b"".join(json.dumps(item).encode() + b"\n" for item in items))


def prediction(name, *spans):
    return dict(id=name, status="complete", findings=[dict(start=a, end=b) for a, b in spans])


class Evaluation(unittest.TestCase):
    def setUp(self):
        self.case = dict(id="a", text="é abc def", expected=[[3, 6], [7, 10]])
        self.clean = dict(id="b", text="empty", expected=[])

    def test_complete_value_and_false_alarm_are_different_units(self):
        totals = evaluate(rows(self.case, self.clean),
                          rows(prediction("a", (0, 6), (7, 8), (8, 10)),
                               prediction("b", (0, 1), (2, 3))))
        self.assertEqual(totals["coverage_pct"], 50)
        self.assertEqual(totals["exact"], 0)
        self.assertEqual(totals["partial"], 1)
        self.assertEqual(totals["false_alarms"], 1)
        self.assertEqual(totals["false_alarm_pct"], 100)

    def test_extra_hits_and_undefined_rates(self):
        totals = evaluate(rows(self.case), rows(prediction("a", (0, 2), (3, 6), (3, 6))))
        self.assertEqual(totals["exact"], 1)
        self.assertEqual(totals["missed"], 1)
        self.assertEqual(totals["unrelated"], 1)
        self.assertIsNone(totals["false_alarm_pct"])
        self.assertIsNone(evaluate(rows(self.clean), rows(prediction("b")))["coverage_pct"])

    def test_reject_incomplete_or_corrupt_runs(self):
        for result in ([], [prediction("other")], [prediction("a")] * 2,
                       [dict(prediction("a"), status="error")],
                       [prediction("a", (1, 3))], [prediction("a", (0, 11))],
                       [prediction("a", (False, 3))], [prediction("a", (3, 3))]):
            with self.assertRaises(ValueError):
                evaluate(rows(self.case), rows(*result))
        for cases in ([], [self.case] * 2, [dict(self.case, expected=[[3, 5], [4, 6]])]):
            with self.assertRaises(ValueError):
                evaluate(rows(*cases), rows(*(prediction("a") for _ in cases)))

    def test_examples_are_reproducible_contrast_pairs(self):
        from .examples import examples
        cases = list(examples())
        self.assertEqual(list(examples()), cases)
        self.assertEqual(len({case["text"] for case in cases}), len(cases))
        for positive, negative in zip(cases[::2], cases[1::2], strict=True):
            (a, b), = positive["expected"]
            self.assertIn(positive["text"].encode()[a:b].decode(), negative["text"])
            self.assertEqual(negative["expected"], [])
        totals = evaluate(rows(*cases), rows(*(prediction(c["id"]) for c in cases)))
        self.assertEqual(totals["benign"], totals["values"])

    def test_scanner_gets_text_only_and_errors_stay_visible(self):
        from pathlib import Path
        import subprocess
        import sys
        import tempfile

        program = Path(__file__).with_name("scan.py")
        with tempfile.TemporaryDirectory() as tmp:
            gold = Path(tmp) / "gold.jsonl"
            gold.write_bytes(rows(self.case).getvalue())
            for status, code in (("complete", 0), ("error", 1)):
                script = ("import sys, json; data = sys.stdin.buffer.read(); "
                          "sys.stderr.buffer.write(data); "
                          "assert len(data)==10 and len(sys.argv)==1; "
                          f"print(json.dumps(dict(status='{status}', findings=[])))")
                run = subprocess.run([sys.executable, program, gold, "--", sys.executable,
                                      "-c", script], capture_output=True, timeout=5)
                self.assertEqual(run.returncode, code)
                self.assertNotIn(self.case["text"].encode(), run.stderr + run.stdout)
                if code:
                    self.assertFalse(run.stdout)
                else:
                    self.assertEqual(json.loads(run.stdout)["missed"], 2)

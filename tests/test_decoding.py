"""Synthetic BIOES logits. No model files or runtime dependencies."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
from decoding import segments, viterbi


def row(*scores):
    values = [0.0] + [-100.0] * 32
    for label, score in scores:
        values[label] = score
    return values


class Decoding(unittest.TestCase):
    def test_illegal_start_end_and_cross_category(self):
        for label in (29, 30, 31):
            self.assertEqual(viterbi([row((label, 10))], "balanced"), [0])
        scores = [row((29, 6)), row((2, 8), (30, -1)), row((31, 5))]
        self.assertEqual(viterbi(scores, "balanced"), [29, 30, 31])
        self.assertEqual(viterbi([], "balanced"), [])

    def test_span_entry_cost_applies_once_even_at_start(self):
        for offset in ([], [row()], [row((4, 10))]):
            scores = offset + [row((32, 0.25))]
            self.assertEqual(viterbi(scores, "balanced")[-1], 32)
            self.assertEqual(viterbi(scores, "precise")[-1], 0)
            scores[-1] = row((32, -0.25))
            self.assertEqual(viterbi(scores, "balanced")[-1], 0)
            self.assertEqual(viterbi(scores, "sensitive")[-1], 32)
        with self.assertRaises(ValueError):
            viterbi([row()], "unknown")

    def test_precise_favors_background_over_long_ambiguous_spans(self):
        rows = [row((29, 2)), row((30, 2)), row((31, 2))]
        self.assertEqual(viterbi(rows, "balanced"), [29, 30, 31])
        self.assertEqual(viterbi(rows, "precise"), [0, 0, 0])
        rows[1] = row((30, 10))
        self.assertEqual(viterbi(rows, "precise"), [29, 30, 31])

    def test_sensitive_favors_weak_contiguous_evidence(self):
        rows = [row((29, -1)), row((30, -1)), row((31, -1))]
        self.assertEqual(viterbi(rows, "balanced"), [0, 0, 0])
        self.assertEqual(viterbi(rows, "sensitive"), [29, 30, 31])

    def test_adjacent_spans_and_legacy_grouping(self):
        labels = [29, 31, 32, 0, 4]
        self.assertEqual(list(segments(labels, constrained=True)),
                         [(0, 2, 7), (2, 3, 7), (4, 5, 0)])
        self.assertEqual(list(segments(labels, constrained=False)),
                         [(0, 3, 7), (4, 5, 0)])


class AdapterSettings(unittest.TestCase):
    def test_defaults_and_invalid_settings(self):
        from decoding import sensitivity

        self.assertIsNone(sensitivity({}, default="argmax", allow_argmax=True))
        self.assertEqual(sensitivity({}, default="viterbi", allow_argmax=False), "balanced")
        self.assertEqual(sensitivity({"sensitivity": "precise"}, default="argmax", allow_argmax=True),
                         "precise")
        for invalid in ({"decoder":"argmax"}, {"decoder":"unknown"}, {"sensitivity":"maximum"},
                        {"threshold":0.5}):
            with self.assertRaises(ValueError):
                sensitivity(invalid, default="viterbi", allow_argmax=False)

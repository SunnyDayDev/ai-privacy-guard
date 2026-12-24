"""Contract checks without installing either inference backend."""
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
from adapters import load_model, windows
from client import isolated_target


class Adapters(unittest.TestCase):
    def test_roundtrip_and_overlap(self):
        tokenizer = Mock()
        text = "abcde"
        tokenizer.encode.return_value = Mock(ids=list(range(5)), offsets=[(i, i+1) for i in range(5)])
        tokenizer.decode.return_value = text
        chunks = list(windows(tokenizer, text, 3, 1))
        self.assertEqual(chunks, [([0, 1, 2], [(0, 1), (1, 2), (2, 3)]),
                                  ([2, 3, 4], [(2, 3), (3, 4), (4, 5)])])
        tokenizer.decode.return_value = "abcd"
        with self.assertRaises(ValueError):
            list(windows(tokenizer, text, 3, 1))

    @patch("client.subprocess.run")
    def test_routes_only_to_isolated_worker(self, run):
        for name in ("first", "second"):
            run.side_effect = [Mock(stdout=b"unix:///local"), Mock(stdout=b"pinned none none")]
            command, _ = isolated_target(name)
            self.assertEqual(command[-1], "pinned")
            self.assertEqual(run.call_args.args[0][-1], name)
            run.side_effect = [Mock(stdout=b"unix:///local"), Mock(stdout=b"pinned bridge none")]
            with self.assertRaises(OSError):
                isolated_target(name)
        with self.assertRaises(ValueError):
            load_model("other")

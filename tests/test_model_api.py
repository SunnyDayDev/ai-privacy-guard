"""Model socket and in-process contract without model dependencies."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
from model_api import Remote, infer
from detect import process
from protocol import verify


class Demo:
    engine = "demo"

    def spans(self, text, options, *, profile):
        if options != {"threshold": 0.4}:
            raise ValueError()
        yield 2, 6, "SECRET"


def batch():
    return dict(version=1, mode="redact", profile="context",
                options=dict(model="demo", threshold=0.4), items=[dict(id="1", text="Я demo")])


class Models(unittest.TestCase):
    def test_remote_and_inline_agree(self):
        req = batch()
        with patch("model_api.call", side_effect=lambda name, query: infer(query, Demo())) as call:
            remote = process(req, Remote("demo"))
            self.assertEqual(call.call_args.args[0], "demo")
        self.assertEqual(remote, process(req, Demo()))
        verify(req, remote)
        self.assertEqual(remote["items"][0]["redacted_text"], "Я [SECRET]")
        self.assertEqual(remote["items"][0]["findings"][0]["start"], 3)
        remote["options"] = {}
        with self.assertRaises(ValueError):
            verify(req, remote)

    def test_mask_keeps_all_categories_across_model_services(self):
        for name, spans, expected in [
            ("privacy-guard-openai", [[0, 3, "PERSON"], [4, 7, "PRIVATE_DATE"],
                                       [14, 20, "ACCOUNT_NUMBER"]], "[PERSON] [PRIVATE_DATE] order [ACCOUNT_NUMBER]"),
            ("privacy-guard-kordon", [[1, 2, "SECRET"]], "[SECRET] def order 123456"),
        ]:
            req = dict(batch(), profile="mask", options=dict(model=name),
                       items=[dict(id="1", text="abc def order 123456")])
            reply = dict(version=1, model=name, status="complete", options={}, spans=spans)
            with patch("model_api.call", return_value=reply) as call:
                answer = process(req)
            verify(req, answer)
            call.assert_called_once()
            self.assertEqual(call.call_args.args[1]["profile"], "context")
            self.assertEqual(answer["items"][0]["redacted_text"], expected)

    def test_invalid_predictions_and_names_fail(self):
        for name in ("../x", "/tmp/x", "-flag", "", "a"*80):
            with self.assertRaises(ValueError):
                Remote(name)
        for change in (dict(version=True), dict(status="error"), dict(model="other"),
                       dict(options={}), dict(spans=[[1, 3, "SECRET"]]),
                       dict(spans=[[0, 3, "UNKNOWN"]]), dict(spans=[[0, 9, "SECRET"]])):
            with patch("model_api.call", side_effect=lambda n, q: dict(infer(q, Demo()), **change)):
                with self.assertRaises(ValueError):
                    process(batch(), Remote("demo"))

    def test_socket_error_does_not_return_independent_rules_only(self):
        req = batch()
        req["items"][0]["text"] = "Password: SyntheticCanary"
        with patch("model_api.call", side_effect=OSError()):
            with self.assertRaises(OSError):
                process(req)

    def test_options_are_preserved_across_both_boundaries(self):
        req = batch()
        settings = {"threshold": 0.4, "nested": {"enabled": True, "languages": ["ru", "en"]}}
        req["options"].update(settings)
        with patch("model_api.call", return_value=dict(
                version=1, model="demo", status="complete", options=settings, spans=[])) as call:
            answer = process(req)
        self.assertEqual(call.call_args.args[1]["options"], settings)
        self.assertEqual(answer["options"], dict(model="demo", **settings))

    def test_service_rejects_incompatible_requests(self):
        query = dict(version=1, model="demo", profile="context",
                     text="Я demo", options={"threshold": 0.4})
        self.assertEqual(infer(query, Demo())["spans"], [[3, 7, "SECRET"]])
        for change in (dict(version=True), dict(model="other"), dict(extra=True),
                       dict(profile="mask"), dict(text="Я" * 262145),
                       dict(options={"nested": ["Я" * 8192]})):
            with self.subTest(field=next(iter(change))), patch.object(Demo, "spans") as spans:
                with self.assertRaises((ValueError, OverflowError)):
                    infer(dict(query, **change), Demo())
                spans.assert_not_called()

    def test_invalid_span_rejects_entire_prediction_set(self):
        query = dict(version=1, model="demo", profile="git", text="demo", options={})
        valid = (0, 4, "SECRET")
        for invalid in [(True, 4, "SECRET"), (0, 2.5, "SECRET"), (1, 1, "SECRET"),
                        (3, 2, "SECRET"), (-1, 1, "SECRET"), (0, 5, "SECRET"),
                        (0, 1, "UNKNOWN")]:
            with self.subTest(span=invalid), patch.object(Demo, "spans", return_value=[valid, invalid]):
                with self.assertRaises(ValueError):
                    infer(query, Demo())
                with self.assertRaises(ValueError):
                    process(dict(batch(), items=[dict(id="1", text="demo")]), Demo())
        with patch.object(Demo, "spans", return_value=[valid] * 16001):
            with self.assertRaises(ValueError):
                infer(query, Demo())
            with self.assertRaises(ValueError):
                process(dict(batch(), items=[dict(id="1", text="demo")]), Demo())
        with patch.object(Demo, "spans", return_value=[valid] * 16000):
            self.assertEqual(len(infer(query, Demo())["spans"]), 16000)
            answer = process(dict(batch(), items=[dict(id="1", text="demo")]), Demo())
            self.assertEqual(len(answer["items"][0]["findings"]), 1)

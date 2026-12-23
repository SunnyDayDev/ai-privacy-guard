import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
import json
import subprocess
import unittest
from unittest.mock import patch

from client import safe_request
from detect import process
from protocol import MAX_BYTES, verify, render


class EmptyModel:
    def spans(self, text):
        return []


def request(*texts, mode="redact", profile="mail"):
    return dict(version=1, mode=mode, profile=profile,
                items=[dict(id=str(n), text=s) for n, s in enumerate(texts)])


class Contract(unittest.TestCase):
    def run_request(self, *texts, **kwargs):
        req = request(*texts, **kwargs)
        answer = process(req, EmptyModel())
        verify(req, answer)
        return answer["items"]

    def test_offsets_and_no_echo(self):
        value = "synthetic-only-917"
        text = f"Иван 🎟\r\nPassword: {value}\r\nPassword: {value}"
        rows = self.run_request("", text, mode="scan", profile="git")
        self.assertNotIn(value, json.dumps(rows))
        self.assertEqual(len([h for h in rows[1]["findings"] if h["rule_id"] == "password"]), 2)
        for hit in rows[1]["findings"]:
            self.assertEqual(text.encode()[hit["start"]:hit["end"]].decode(), value)
        self.assertEqual(self.run_request(), [])
        self.assertEqual(self.run_request(text)[0]["redacted_text"],
                         "Иван 🎟\r\nPassword: [PASSWORD]\r\nPassword: [PASSWORD]")

    def test_overlap(self):
        hits = [dict(start=i, end=i+5, rule_id="test", category="OTP", source="rule") for i in [3,0]]
        self.assertEqual(render("01234567!", hits), "[OTP]!")
        with self.assertRaises(ValueError):
            render("🧑01234567", hits)

    @patch("persistent.shared_request", return_value=None)
    def test_faults(self, _shared_request):
        req = request("never-echo")
        with patch("client.subprocess.run", side_effect=OSError("never-echo")):
            self.assertEqual(safe_request(req)["reason"], "unavailable")
            self.assertNotIn("never-echo", str(safe_request(req)))
        with patch("client.subprocess.run", side_effect=subprocess.TimeoutExpired("never-echo", 1)):
            self.assertEqual(safe_request(req)["reason"], "timeout")
        self.assertEqual(safe_request(request("я" * MAX_BYTES))["reason"], "limit")
        answer = process(req, EmptyModel())
        for change in (dict(items=[]), dict(status="partial"), dict(version=2)):
            with self.assertRaises(ValueError):
                verify(req, dict(answer, **change))
        req["items"] *= 2
        self.assertEqual(safe_request(req)["status"], "error")

    def test_rules(self):
        pairs = [
            ("Код подтверждения: ", "173 194"), ("Your verification code is ", "312749"),
            ("Код для входа: ", "ABCDEF"), ("Test key: ", "123test"),
            ("Код из СМС: ", "45\u200b8721"), ("Пароль: ", "зелёная лиса"),
            ("Лицензионный ключ: ", "ZAUA-BBBB-CCCC-DDDD"),
            ("API_KEY=", "helloExampleXX"), ("Authorization: Bearer ", "dummy_key"),
            ("Перейдите по ссылке ", "https://example.org/recover?q=example"),
            ("Номер карты: ", "4111 1111 1111 1111"), ("СНИЛС: ", "111-222-333 44"),
            ("От Иван Петров ", "a@example.org"), ("Телефон ", "+7 999 111-22-33"),
            ("token: ", "sampleTestCredentials"), ("", "sk-" + "syntheticValue123456"),
        ]
        for (prefix, value), row in zip(pairs, self.run_request(*(p+v for p,v in pairs))):
            self.assertNotIn(value, row["redacted_text"])
        for text in ["Заказ № 123456", "2026-12-23", "Иван Петров", "Order #12345"]:
            self.assertEqual(self.run_request(text)[0]["redacted_text"], text)

    def test_policy(self):
        class Person:
            def spans(self, text):
                yield 0, len(text), "PERSON"
        req = request("Иван")
        self.assertEqual(process(req, Person())["items"][0]["redacted_text"], "Иван")
        with patch("detect.policy", return_value=({"mail":{"PERSON":True}}, "v")):
            self.assertEqual(process(req, Person())["items"][0]["redacted_text"], "[PERSON]")


if __name__ == "__main__":
    unittest.main()

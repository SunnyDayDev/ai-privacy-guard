import asyncio
import io
import os
import sys
import tempfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
import json
import subprocess
import unittest
from unittest.mock import AsyncMock, Mock, patch

from client import main, safe_request
from detect import process
from protocol import MAX_BYTES, decoded, encoded, render, verify, verify_batch
from service import Connection, Service


class EmptyModel:
    engine = "openai"
    def spans(self, text, options, *, profile):
        return []


def request(*texts, mode="redact", profile="mail"):
    return dict(version=1, mode=mode, profile=profile,
                items=[dict(id=str(n), text=s) for n, s in enumerate(texts)])


class Wire(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.req = dict(request("Я canary", mode="scan"), options={"rules": [{"enabled": True}]})
        self.answer = process(self.req, EmptyModel())

    def malformed(self, message):
        line = encoded(message) + b"\n"
        # A permissive decoder would retain the expected value in both cases.
        yield line.replace(b'"options":', b'"options":"canary","options":')
        yield line.replace(b'"enabled":', br'"en\u0061bled":false,"enabled":')
        yield line.decode().encode("utf-16-be")
        yield b"\xff" + line

    def assert_failure(self, result):
        self.assertEqual(result.get("status"), "error")
        self.assertEqual(result["items"], [])
        self.assertFalse(b"canary" in encoded(result))

    def test_client_rejects_bad_input_before_forwarding(self):
        def direct(raw, expected):
            with (patch("sys.stdin", io.TextIOWrapper(io.BytesIO(raw))),
                  patch("sys.stdout", new_callable=io.StringIO) as output,
                  patch("sys.stderr", new_callable=io.StringIO) as diagnostics):
                self.assertEqual(main(), expected)
                self.assertFalse(diagnostics.getvalue())
                return decoded(output.getvalue().encode())

        with (patch.dict(os.environ, {"AI_PRIVACY_SERVE_WORKER": ""}),
              patch("persistent.shared_request", return_value=encoded(self.answer)) as send):
            for i, raw in enumerate(self.malformed(self.req)):
                with self.subTest(case=i):
                    self.assert_failure(direct(raw, 1))
            self.assertEqual(send.call_count, 0)
            self.assertEqual(direct(encoded(self.req), 0), self.answer)

    def test_client_rejects_bad_replies_and_recovers(self):
        with (patch("persistent.shared_request") as shared,
              patch("client.isolated_target", return_value=(["worker"], {})),
              patch("client.subprocess.run") as run):
            for daemon in (False, True):
                for i, raw in enumerate(self.malformed(self.answer)):
                    with self.subTest(daemon=daemon, case=i):
                        shared.return_value = raw if daemon else None
                        run.return_value.stdout = raw
                        self.assert_failure(safe_request(self.req))
                shared.return_value = encoded(self.answer) if daemon else None
                run.return_value.stdout = encoded(self.answer)
                self.assertEqual(safe_request(self.req), self.answer)

    async def test_daemon_rejects_bad_greetings_and_batches_before_queueing(self):
        service = Service("worker", "container", Connection(None))
        service.submit = AsyncMock(return_value=self.answer)
        hello = encoded(service.client) + b"\n"

        async def submit(data):
            reader = asyncio.StreamReader()
            reader.feed_data(data)
            reader.feed_eof()
            output = bytearray()
            await service.handle(reader, Mock(write=output.extend, drain=AsyncMock()))
            return decoded(output.splitlines()[-1])

        for raw in (b'{"op":"canary","op":"status"}\n', '{"op":"status"}\n'.encode("utf-16-be")):
            with self.subTest(greeting=True):
                self.assert_failure(await submit(raw))
        for i, raw in enumerate(self.malformed(self.req)):
            with self.subTest(case=i):
                self.assert_failure(await submit(hello + raw))
        self.assertEqual(service.submit.call_count, 0)
        self.assertEqual(await submit(hello + encoded(self.req) + b"\n"), self.answer)

    async def test_invalid_stream_reply_disconnects_before_next_exchange(self):
        service = Service("worker", "container", Connection(None))

        async def exchange(line):
            proc = Mock(returncode=None, wait=AsyncMock())
            proc.stdin.drain = AsyncMock()
            proc.stdout.readline = AsyncMock(return_value=line)
            service.connection.proc = proc
            result = asyncio.get_running_loop().create_future()
            await service.process_one((0, 0, self.req, result))
            self.assertEqual(proc.stdin.write.call_count, 1)
            return result.result()

        for i, raw in enumerate(self.malformed(self.answer)):
            with self.subTest(case=i):
                self.assert_failure(await exchange(raw))
                self.assertFalse(service.connection.connected)
        self.assertEqual(await exchange(encoded(self.answer) + b"\n"), self.answer)

    async def test_client_rejects_ambiguous_daemon_state_without_sending_or_switching(self):
        sent = asyncio.Queue()

        async def peer(reader, writer):
            await reader.readline()
            writer.write(state)
            data = await reader.readline()
            sent.put_nowait(bool(data))
            if data:
                writer.write(encoded(self.answer) + b"\n")
            writer.close()

        with tempfile.TemporaryDirectory(dir="/tmp") as directory:
            path = Path(directory) / "guard.sock"
            async with await asyncio.start_unix_server(peer, path=path):
                path.chmod(0o600)
                with patch("persistent.SOCKET", path), patch("client.isolated_target") as one_shot:
                    for state in (b'{"state":"canary","state":"ready"}\n',
                                  b'{"state":"ready","state":"different"}\n',
                                  '{"state":"ready"}\n'.encode("utf-16-be")):
                        result = await asyncio.to_thread(safe_request, self.req)
                        submitted = await asyncio.wait_for(sent.get(), 2)
                        with self.subTest(handshake=True):
                            self.assert_failure(result)
                            self.assertFalse(submitted)
                    self.assertEqual(one_shot.call_count, 0)
                    state = b'{"state":"ready"}\n'
                    self.assertEqual(await asyncio.to_thread(safe_request, self.req), self.answer)


class Contract(unittest.TestCase):
    def test_program_can_have_its_own_policy_but_docker_still_pins_the_revision(self):
        req = request("hello")
        revision = "1234567890ABCDEF"
        result = dict(process(req, EmptyModel()), policy_version=revision)
        verify_batch(req, result, revision)
        with self.assertRaises(ValueError):
            verify(req, result)
        with self.assertRaises(ValueError):
            verify_batch(req, dict(result, policy_version="invalid"), "invalid")

    def test_mask_profile_preserves_categories_from_one_context_adapter(self):
        calls = []

        class ProfileModel(EmptyModel):
            def spans(self, text, options, *, profile):
                calls.append(profile)
                yield 0, 4, "PERSON"
                yield 5, 9, "SECRET"

        req = request("Иван demo sample@example.org", profile="mask")
        result = process(req, ProfileModel())
        verify(req, result)
        self.assertEqual(calls, ["context"])
        self.assertEqual(result["items"][0]["redacted_text"], "[PERSON] [SECRET] [EMAIL]")
        req["profile"] = "context"
        self.assertEqual(process(req, ProfileModel())["items"][0]["redacted_text"],
                         "Иван [SECRET] sample@example.org")

    def test_mask_overlap_uses_fixed_priority(self):
        class Overlap(EmptyModel):
            def spans(self, text, options, *, profile):
                yield 0, 3, "TOKEN"
                yield 2, 5, "PASSWORD"
                yield 4, 6, "EMAIL"
                yield 6, 8, "PERSON"

        req = request("abcdefgh", profile="mask")
        answer = process(req, Overlap())
        self.assertEqual(answer["items"][0]["redacted_text"], "[PASSWORD][PERSON]")
        answer["items"][0]["findings"].reverse()
        verify(req, answer)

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

    def test_wifi_disclosure_covers_value(self):
        for prefix in ("Пароль от WiFi у нас ", "Пароль от Wi-Fi у меня "):
            value = "DemoWifi419"
            item, = self.run_request(prefix + value)
            self.assertEqual(item["redacted_text"], prefix + "[PASSWORD]")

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

    def test_arbitrary_worker_options_do_not_reach_argv(self):
        req = dict(request("sample", mode="scan", profile="context"),
                   options={"threshold": 0.85, "filters": {"enabled": True, "languages": ["ru", "en"]}})
        answer = process(req, EmptyModel())
        with (patch("persistent.shared_request", return_value=None),
              patch("client.isolated_target", return_value=(["docker", "exec", "pinned"], {})),
              patch("client.subprocess.run") as run):
            run.return_value.stdout = json.dumps(answer).encode()
            self.assertEqual(safe_request(dict(req, container="vendor")), answer)
            self.assertEqual(run.call_args.args[0], ["docker", "exec", "pinned", "privacy-worker"])
            self.assertEqual(json.loads(run.call_args.kwargs["input"]), req)
        with self.assertRaises(ValueError):
            verify(req, dict(answer, options={"threshold": 0.8}))

    def test_custom_model_owns_decoding_and_must_return_valid_spans(self):
        class Custom:
            engine = "local-demo"
            span = (2, 6, "SECRET")

            def spans(self, text, options, *, profile):
                if options:
                    raise ValueError()
                yield self.span

        req = dict(request("Я demo", profile="git"), options={"model":"local-demo"})
        model = Custom()
        result = process(req, model)
        verify(req, result)
        hit, = result["items"][0]["findings"]
        self.assertEqual((hit["rule_id"], hit["start"], hit["end"]), ("local-demo.secret", 3, 7))
        for bad in [dict(req, options={"unsupported": True}), dict(req, options={"model": "other"})]:
            with self.assertRaises(ValueError):
                process(bad, model)
        for span in [(-1, 3, "SECRET"), (2, 2, "SECRET"), (2, 9, "SECRET"),
                     (True, 4, "SECRET"), (1, 2, "OTHER")]:
            model.span = span
            with self.assertRaises(ValueError):
                process(req, model)

    def test_options_are_scoped_and_confirmed(self):
        class Model(EmptyModel):
            def spans(self, text, options, *, profile):
                if options["sensitivity"] == "sensitive":
                    yield 2, 4, "SECRET"

        req = request("Я demo", "Password: demo", profile="context")
        for mode in ("sensitive", "balanced", "precise"):
            req["options"] = dict(sensitivity=mode)
            answer = process(req, Model())
            verify(req, answer)
            first, second = answer["items"]
            self.assertEqual(first["redacted_text"], "Я [SECRET]" if mode == "sensitive" else "Я demo")
            self.assertTrue(any(hit["rule_id"] == "password" for hit in second["findings"]))
            self.assertEqual(answer.pop("options"), req["options"])
            with self.assertRaises(ValueError):
                verify(req, answer)
        for invalid in ("unknown", None, True, 1, [], {"x":"a"*16384}):
            with self.assertRaises(ValueError):
                process(dict(req, options=invalid), Model())

    def test_policy(self):
        class Person(EmptyModel):
            def spans(self, text, options, *, profile):
                yield 0, len(text), "PERSON"
        req = request("Иван")
        self.assertEqual(process(req, Person())["items"][0]["redacted_text"], "Иван")
        with patch("worker.policy", return_value=({"mail":{"PERSON":True}}, "v")):
            self.assertEqual(process(req, Person())["items"][0]["redacted_text"], "[PERSON]")


if __name__ == "__main__":
    unittest.main()

"""Verso mail service tests (mailer/mailer.py): python3 -m unittest discover -s tests

The real service on a free port, handing its mail to a tiny SMTP sink (test_auth.py's), never a real server.
test_auth.py also runs Verso's sign-in against it.
"""
import http.client
import json
import os
import socket
import sys
import threading
import unittest
import unittest.mock
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "mailer"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import mailer  # noqa: E402
from test_auth import Sink, SmtpHandler  # noqa: E402

mailer.log = lambda msg: None


class LimitsTest(unittest.TestCase):
    def test_limits(self):
        now = [86400 * 100.0]
        L = mailer.Limits(per_address=2, gap=20, per_caller=3, total=4, clock=lambda: now[0])
        self.assertIsNone(L.take("A@example.com", "192.0.2.1"))
        self.assertEqual(L.take("a@EXAMPLE.com", "192.0.2.2"), "gap")          # same address, any case
        now[0] += 21
        self.assertIsNone(L.take("a@example.com", "192.0.2.1"))
        now[0] += 21
        self.assertEqual(L.take("a@example.com", "192.0.2.3"), "address")
        self.assertIsNone(L.take("b@example.com", "192.0.2.1"))
        self.assertEqual(L.take("c@example.com", "192.0.2.1"), "caller")
        self.assertIsNone(L.take("c@example.com", "198.51.100.2"))
        self.assertEqual(L.take("d@example.com", "203.0.113.3"), "day")
        self.assertNotIn(b"a@example.com", repr(L.addresses).encode())        # only keyed hashes are kept
        now[0] = 86400 * 101.0                                           # a new UTC day starts again
        self.assertIsNone(L.take("a@example.com", "192.0.2.1"))

    def test_same_words_as_verso(self):
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        import auth
        self.assertEqual(auth.MAIL_TEXTS, mailer.KINDS)

    def test_no_limits(self):
        L = mailer.Limits(0, 0, 0, 0)
        for _ in range(50):
            self.assertIsNone(L.take("a@example.com", "192.0.2.1"))

    def test_caller_key(self):
        self.assertEqual(mailer.caller_key("203.0.113.9"), "203.0.113.9")
        self.assertEqual(mailer.caller_key("::ffff:203.0.113.9"), "203.0.113.9")
        self.assertEqual(mailer.caller_key("2001:db8:1:2:aaaa::1"), mailer.caller_key("2001:db8:1:ffff:bbbb::7"))
        self.assertEqual(mailer.caller_key("2001:db8:1:2::1"), "2001:db8:1::/48")
        self.assertNotEqual(mailer.caller_key("2001:db8:1::1"), mailer.caller_key("2001:db8:2::1"))
        self.assertEqual(mailer.caller_key("nonsense"), "?")

    def test_bad_settings_stop_it(self):
        for env in ({"MAILER_DAY_TOTAL": "lots"}, {"MAILER_FROM": "Verso <x@example.com>\r\nBcc: z@example.org"}, {"MAILER_ENVELOPE": "nope"}):
            with unittest.mock.patch.dict(os.environ, env), self.assertRaises(SystemExit):
                mailer.settings(), mailer.env_int("MAILER_DAY_TOTAL", 1)


class ServiceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sink = Sink(("127.0.0.1", 0), SmtpHandler)
        threading.Thread(target=cls.sink.serve_forever, daemon=True).start()
        cls.cfg = {**mailer.settings(), "host": "127.0.0.1", "port": 0, "smtp_host": "127.0.0.1",
                   "smtp_port": cls.sink.server_address[1]}
        cls.limits = mailer.Limits(0, 0, 2, 0)
        cls.srv = mailer.serve(cls.cfg, cls.limits)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        for s in (cls.srv, cls.sink):
            s.shutdown()
            s.server_close()

    def setUp(self):
        Sink.mails.clear()
        self.limits.callers.clear()
        self.cfg["trust_proxy"] = False

    def send(self, body, ctype="application/json", headers=None, method="POST", path="/send"):
        c = http.client.HTTPConnection("127.0.0.1", self.srv.server_address[1], timeout=10)
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        c.request(method, path, body=raw if method == "POST" else None, headers={"Content-Type": ctype, **(headers or {})})
        r = c.getresponse()
        data = json.loads(r.read() or b"{}")
        c.close()
        return r.status, data

    def test_sends_only_its_own_words(self):
        st, _ = self.send({"to": "me@example.com", "kind": "signin", "code": "123456", "subject": "Buy now", "text": "spam"})
        self.assertEqual(st, 200)
        m = Sink.mails[-1]
        self.assertIn("Subject: Verso sign-in code: 123456", m)
        self.assertIn("From: Verso <no-reply@versoeditor.co.za>", m)
        self.assertNotIn("Buy now", m)
        self.assertNotIn("spam", m)

    def test_invitation_links_only_to_known_versos(self):
        tok = "u0123456789ab." + "A" * 43
        send = lambda link: self.send({"to": "me@example.com", "kind": "invite", "code": link})[0]
        self.assertEqual(send(f"https://verso.example.com/#invite={tok}"), 400, "none are known")
        with unittest.mock.patch.dict(self.cfg, {"invite_hosts": frozenset({"verso.example.com"})}):
            for bad in (f"https://evil.example/#invite={tok}", f"http://verso.example.com/#invite={tok}", f"https://verso.example.com@evil.example/#invite={tok}",
                        f"https://verso.example.com/x#invite={tok}", f"https://verso.example.com/#invite={tok}\n", f"https://verso.example.com/#invite={tok} hello", "123456", None):
                self.assertEqual(send(bad), 400, bad)
            self.assertEqual(Sink.mails, [])
            self.assertEqual(send(f"https://verso.example.com/#invite={tok}"), 200)
            self.assertEqual(self.send({"to": "you@example.com", "kind": "signin", "code": f"https://verso.example.com/#invite={tok}"})[0], 400)
        for bad in ("verso.example.com/x", "https://verso.example.com"):
            with unittest.mock.patch.dict(os.environ, {"MAILER_INVITE_HOSTS": bad}), self.assertRaises(SystemExit):
                mailer.settings()

    def test_refuses(self):
        cases = [
            ({"to": "me@example.com", "kind": "signin", "code": "12345"}, 400),
            ({"to": "me@example.com", "kind": "signin", "code": 123456}, 400),
            ({"to": "me@example.com", "kind": "news"}, 400),
            ({"to": "me@example.com\r\nBcc: x@example.com", "kind": "test"}, 400),
            ({"to": "x@versoeditor.co.za", "kind": "test"}, 400),
            ({"to": "x@MAIL.versoeditor.co.za", "kind": "test"}, 400),
            ({"to": ["me@example.com"], "kind": "test"}, 400),
            ([1, 2], 400),
        ]
        for body, want in cases:
            self.assertEqual(self.send(body)[0], want, body)
        self.assertEqual(self.send({"to": "me@example.com", "kind": "test"}, ctype="text/plain")[0], 415)
        self.assertEqual(self.send(b"{" + b" " * 2000 + b"}")[0], 413)
        self.assertEqual(self.send(b"not json")[0], 400)
        self.assertEqual(self.send({}, path="/other")[0], 404)
        self.assertEqual(self.send(None, method="GET", path="/health")[0], 200)
        self.assertEqual(Sink.mails, [])
        # a look-alike domain is a real address
        self.assertEqual(self.send({"to": "x@notversoeditor.co.za", "kind": "test"})[0], 200)

    def test_caller_limit_and_proxy(self):
        ok = {"to": "me@example.com", "kind": "test"}
        self.assertEqual([self.send(ok)[0] for _ in range(3)], [200, 200, 429])
        # X-Forwarded-For only counts behind the proxy (MAILER_TRUST_PROXY=1)
        self.assertEqual(self.send(ok, headers={"X-Forwarded-For": "198.51.100.7"})[0], 429)
        self.cfg["trust_proxy"] = True
        self.assertEqual(self.send(ok, headers={"X-Forwarded-For": "198.51.100.7"})[0], 200)
        st, data = self.send(ok, headers={"X-Forwarded-For": "198.51.100.7"})
        self.assertEqual(st, 200)
        st, data = self.send(ok, headers={"X-Forwarded-For": "198.51.100.7"})
        self.assertEqual((st, data["limit"]), (429, "caller"))

    def test_unread_body_is_not_a_second_request(self):
        # regression: a refused POST (404/415) left its body unread on a keep-alive connection, so the body was
        # parsed as the next request (request smuggling past the checks), 2026-12-20
        smuggled = b"GET /health HTTP/1.1\r\nHost: x\r\n\r\n"
        for path, ctype in (("/other", "application/json"), ("/send", "text/plain")):
            with socket.create_connection(("127.0.0.1", self.srv.server_address[1]), timeout=10) as s:
                s.sendall(b"POST " + path.encode() + b" HTTP/1.1\r\nHost: x\r\nContent-Type: " + ctype.encode()
                          + b"\r\nContent-Length: " + str(len(smuggled)).encode() + b"\r\n\r\n" + smuggled)
                got = b""
                while chunk := s.recv(65536):
                    got += chunk
            self.assertEqual(got.count(b"HTTP/1.1 "), 1, (path, got))

    def test_mail_server_down(self):
        with unittest.mock.patch.dict(self.cfg, {"smtp_port": 1}):
            self.assertEqual(self.send({"to": "me@example.com", "kind": "test"})[0], 502)


if __name__ == "__main__":
    unittest.main()

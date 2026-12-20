"""The AI helper (ai/helper.py) and its read-only MCP server (ai/verso_mcp.py).

The helper runs as a real process on a free port, with a temporary library and
settings folder and a fake `claude` that records how it was started and prints
canned stream-json. No test talks to a real model.
"""
import http.client
import json
import os
import socket
import stat
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
AI = ROOT / "ai"

FAKE = textwrap.dedent("""\
    #!{py}
    import json, os, sys
    if sys.argv[1:3] == ["auth", "status"]:
        print(json.dumps({{"loggedIn": True, "subscriptionType": "pro", "email": "x@example.com"}})); sys.exit(0)
    argv = sys.argv[1:]
    mcp = None
    if "--mcp-config" in argv:
        mcp = json.load(open(argv[argv.index("--mcp-config") + 1]))
    json.dump({{"argv": argv, "stdin": sys.stdin.read(), "mcp": mcp,
               "key": os.environ.get("ANTHROPIC_API_KEY")}}, open(os.environ["FAKE_LOG"], "w"))
    af = os.environ["FAKE_ANSWER_FILE"]
    answer = open(af).read() if os.path.exists(af) else "note: hi"
    for ev in ({{"type": "stream_event", "event": {{"delta": {{"type": "text_delta", "text": answer}}}}}},
               {{"type": "rate_limit_event", "rate_limit_info": {{"unifiedWindows": {{"five_hour": {{"utilization": 0.5}}}}}}}},
               {{"type": "result", "is_error": False, "result": answer}}):
        print(json.dumps(ev), flush=True)
""")


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Helper(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        t = Path(cls.tmp.name)
        cls.data, cls.lib = t / "ai-data", t / "library"
        (cls.lib / "docs").mkdir(parents=True)
        (cls.lib / "docs" / "Home.verso").write_text("title: Home\nSee [[Caddy notes]].\n")
        (cls.lib / "docs" / "Caddy notes.verso").write_text("# Caddy\nReverse proxy on CT 105.\n")
        cls.fake = t / ("claude.py" if os.name == "nt" else "claude")    # Windows runs no #! scripts
        cls.fake.write_text(FAKE.format(py=sys.executable))
        cls.fake.chmod(0o755)
        cls.log = t / "call.json"
        cls.answer = t / "answer.txt"
        cls.port = free_port()
        env = dict(os.environ, VERSO_AI_DATA=str(cls.data), VERSO_DATA=str(cls.lib), VERSO_AI_PORT=str(cls.port),
                   FAKE_LOG=str(cls.log), FAKE_ANSWER_FILE=str(cls.answer), ANTHROPIC_API_KEY="sk-must-not-be-used")
        cls.proc = subprocess.Popen([sys.executable, str(AI / "helper.py")], env=env, stdout=subprocess.PIPE,
                                    stderr=subprocess.DEVNULL, text=True)
        cls.proc.stdout.readline()                    # "verso-ai on http://..." = ready

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        cls.proc.wait(10)
        cls.proc.stdout.close()
        cls.tmp.cleanup()

    def req(self, method, path, body=None, host=None, origin="http://localhost:8470", header=True):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        headers = {"Host": host or f"127.0.0.1:{self.port}", "Content-Type": "application/json"}
        if origin:
            headers["Origin"] = origin
        if header:
            headers["X-Verso-AI"] = "1"
        conn.request(method, path, json.dumps(body) if body is not None else None, headers)
        r = conn.getresponse()
        raw = r.read()
        conn.close()
        return r.status, dict(r.getheaders()), (json.loads(raw) if raw else None)

    def enable(self, **extra):
        cfg = {"enabled": True, "claude_path": str(self.fake), "engine": "claude", **extra}
        status, _, data = self.req("PUT", "/settings", cfg)
        self.assertEqual(status, 200)
        return data

    def call(self):
        return json.loads(self.log.read_text())

    def test_guards(self):
        self.assertEqual(self.req("GET", "/status", host="evil.example:8472")[0], 421)
        self.assertEqual(self.req("GET", "/status", origin="https://evil.example")[0], 403)
        self.assertEqual(self.req("GET", "/status", header=False)[0], 403)
        status, headers, _ = self.req("GET", "/status", origin="verso://app")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "verso://app")

    def test_preflight_only_for_verso(self):
        status, headers, _ = self.req("OPTIONS", "/rewrite", header=False)
        self.assertEqual(status, 204)
        self.assertEqual(headers["Access-Control-Allow-Origin"], "http://localhost:8470")
        self.assertIn("X-Verso-AI", headers["Access-Control-Allow-Headers"])
        self.assertEqual(self.req("OPTIONS", "/rewrite", origin="https://evil.example", header=False)[0], 403)

    def test_off_until_enabled_and_per_feature(self):
        self.req("PUT", "/settings", {"enabled": False})
        status, _, data = self.req("POST", "/rewrite", {"text": "hello"})
        self.assertEqual(status, 409)
        self.enable(features={"diagram": False})
        self.assertEqual(self.req("POST", "/diagram", {"description": "a -> b"})[0], 409)
        self.enable(features={"diagram": True})
        if os.name != "nt":     # Windows has no mode bits; %APPDATA% is private to the user by ACL
            mode = stat.S_IMODE((self.data / "settings.json").stat().st_mode)
            self.assertEqual(mode, 0o600)

    def test_rewrite_is_locked_down_and_unfenced(self):
        self.enable()
        self.answer.write_text("```verso\nnote: hi\n```")
        try:
            status, _, data = self.req("POST", "/rewrite", {"text": "helo wrld", "how": "grammar"})
        finally:
            self.answer.unlink()
        self.assertEqual(status, 200, data)
        self.assertEqual(data["text"], "note: hi", "the code fence is stripped")
        call = self.call()
        argv = call["argv"]
        self.assertEqual(argv[argv.index("--tools") + 1], "")
        self.assertIn("--strict-mcp-config", argv)
        self.assertNotIn("--mcp-config", argv, "only Ask gets the library tools")
        self.assertNotIn("--bare", argv)
        system = argv[argv.index("--system-prompt") + 1]
        self.assertIn("The Verso guide", system, "the language guide is in the instructions")
        self.assertIn("<text>\nhelo wrld\n</text>", call["stdin"])
        self.assertIsNone(call["key"], "API billing must not be used")
        self.assertEqual(data["usage_pct"], 50.0)

    def test_write_makes_new_text_from_a_request(self):
        self.enable()
        status, _, data = self.req("POST", "/write", {"request": "a guide on how to upgrade an Ubuntu server"})
        self.assertEqual(status, 200, data)
        call = self.call()
        argv = call["argv"]
        self.assertEqual(argv[argv.index("--tools") + 1], "")
        self.assertNotIn("--mcp-config", argv, "only Ask gets the library tools")
        self.assertIn("<request>\na guide on how to upgrade an Ubuntu server\n</request>", call["stdin"])
        self.assertEqual(self.req("POST", "/write", {"request": "   "})[0], 400)
        status, _, data = self.req("POST", "/write", {"request": "w" * 1001})
        self.assertEqual(status, 400)
        self.assertIn("1000 characters", data["error"])
        self.enable(features={"write": False})
        self.assertEqual(self.req("POST", "/write", {"request": "a guide"})[0], 409)

    def test_ask_gets_only_the_read_only_library_server(self):
        self.enable()
        status, _, data = self.req("POST", "/ask", {"question": "where is caddy?"})
        self.assertEqual(status, 200, data)
        call = self.call()
        argv = call["argv"]
        self.assertEqual(argv[argv.index("--allowedTools") + 1], "mcp__verso")
        servers = call["mcp"]["mcpServers"]
        self.assertEqual(list(servers), ["verso"])
        self.assertTrue(servers["verso"]["args"][-1].endswith("verso_mcp.py"))
        self.assertEqual(servers["verso"]["env"]["VERSO_DATA"], str(self.lib))

    def test_typed_text_has_a_limit(self):
        self.enable()
        status, _, data = self.req("POST", "/ask", {"question": "q" * 101})
        self.assertEqual(status, 400)
        self.assertIn("100 characters", data["error"])
        self.assertEqual(self.req("POST", "/ask", {"question": "q" * 100})[0], 200)
        status, _, data = self.req("POST", "/rewrite", {"text": "hello", "how": "h" * 1001})
        self.assertEqual(status, 400)
        self.assertIn("1000 characters", data["error"])
        self.assertEqual(self.req("POST", "/rewrite", {"text": "hello", "how": "h" * 1000})[0], 200)

    def test_ask_needs_claude_code(self):
        self.enable(engine="local")
        self.assertEqual(self.req("POST", "/ask", {"question": "x"})[0], 409)
        self.enable(engine="claude")

    def test_status_hides_personal_fields(self):
        self.enable()
        _, _, data = self.req("GET", "/status")
        self.assertTrue(data["signIn"]["loggedIn"])
        self.assertNotIn("email", json.dumps(data))


class Mcp(unittest.TestCase):
    def run_mcp(self, lib, *msgs):
        lines = "".join(json.dumps(m) + "\n" for m in msgs)
        out = subprocess.run([sys.executable, "-I", str(AI / "verso_mcp.py")], input=lines, capture_output=True,
                             text=True, env=dict(os.environ, VERSO_DATA=str(lib)), timeout=30).stdout
        return [json.loads(x) for x in out.splitlines()]

    def tool(self, n, tool_name, **args):
        return {"jsonrpc": "2.0", "id": n, "method": "tools/call", "params": {"name": tool_name, "arguments": args}}

    def test_tools_are_read_only_and_confined(self):
        with tempfile.TemporaryDirectory() as d:
            lib = Path(d)
            (lib / "docs").mkdir()
            (lib / "docs" / "Home.verso").write_text("See [[Caddy notes]] for the proxy.\n")
            (lib / "docs" / "Caddy notes.verso").write_text("# Caddy\nReverse proxy on CT 105.\n")
            (lib / "secret.txt").write_text("outside the library")
            before = {p: p.stat().st_mtime_ns for p in lib.rglob("*")}
            r = self.run_mcp(lib,
                             {"jsonrpc": "2.0", "id": 0, "method": "tools/list"},
                             self.tool(1, "search_pages", query="reverse proxy"),
                             self.tool(2, "read_page", name="Caddy notes"),
                             self.tool(3, "backlinks", name="caddy notes"),
                             self.tool(4, "read_page", name="../secret"),
                             self.tool(5, "write_page", name="Home", text="x"),
                             self.tool(6, "list_pages"))
            after = {p: p.stat().st_mtime_ns for p in lib.rglob("*")}
        names = {t["name"] for t in r[0]["result"]["tools"]}
        self.assertEqual(names, {"list_pages", "search_pages", "read_page", "backlinks"})
        self.assertEqual(json.loads(r[1]["result"]["content"][0]["text"])[0]["name"], "Caddy notes")
        self.assertIn("CT 105", r[2]["result"]["content"][0]["text"])
        self.assertEqual(json.loads(r[3]["result"]["content"][0]["text"])[0]["name"], "Home")
        self.assertTrue(r[4]["result"]["isError"])
        self.assertNotIn("outside the library", json.dumps(r[4]))
        self.assertEqual(r[5]["error"]["code"], -32602)
        self.assertEqual(len(json.loads(r[6]["result"]["content"][0]["text"])), 2)
        self.assertEqual(before, after, "nothing in the library was touched")


class Prompts(unittest.TestCase):
    def test_clean_and_guide(self):
        sys.path.insert(0, str(AI))
        import prompts
        self.assertEqual(prompts.clean("```verso\nnote: x\n```\n"), "note: x")
        self.assertEqual(prompts.clean("note: x\n\n"), "note: x")
        self.assertEqual(prompts.clean("a ``` inside\nstays"), "a ``` inside\nstays")
        system, user = prompts.rewrite("t", "Make it rhyme")
        self.assertIn("Make it rhyme", system)
        self.assertIn("The Verso guide", system)
        self.assertEqual(user, "<text>\nt\n</text>")
        system, user = prompts.write("  a checklist  ")
        self.assertIn("The Verso guide", system)
        self.assertEqual(user, "<request>\na checklist\n</request>")


class Cancel(unittest.TestCase):
    """Cancel works on every OS (Windows has no process groups), and also before the process starts."""

    def engine(self, d):
        sys.path.insert(0, str(AI))
        from engine import ClaudeCodeEngine
        fake = Path(d) / ("claude.py" if os.name == "nt" else "claude")
        fake.write_text(f"#!{sys.executable}\nimport sys, time\nsys.stdin.read()\ntime.sleep(60)\n")
        fake.chmod(0o755)
        return ClaudeCodeEngine(str(fake))

    def test_cancel_while_running(self):
        import threading
        with tempfile.TemporaryDirectory() as d:
            eng, out = self.engine(d), {}
            t = threading.Thread(target=lambda: out.update(r=eng.run("s", "p")))
            t.start()
            for _ in range(100):
                if eng._proc:
                    break
                time.sleep(0.05)
            start = time.monotonic()
            eng.cancel()
            t.join(20)
            self.assertFalse(t.is_alive())
            self.assertEqual(out["r"].error, "Cancelled.")
            self.assertLess(time.monotonic() - start, 10)

    def test_cancel_before_start_is_not_lost(self):
        with tempfile.TemporaryDirectory() as d:
            eng = self.engine(d)
            eng.cancel()
            start = time.monotonic()
            self.assertEqual(eng.run("s", "p").error, "Cancelled.")
            self.assertLess(time.monotonic() - start, 10)

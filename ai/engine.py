"""Run one prompt through an AI engine and stream the answer back (copy of vigil_ai/engine.py).

Two engines, same interface (`run(system, prompt, ...) -> Result`):

* ClaudeCodeEngine - the `claude` command (Claude Code) with the user's own login,
  so a Claude subscription pays for it instead of per-token API billing. It is
  started locked down: no built-in tools (no shell, no file access, no web), only
  MCP servers we pass in (and none of the user's own), no user/project settings or
  hooks, our own system prompt, an empty temporary working directory, and no
  saved session. The data goes in on stdin: argv is readable by every local user.
* LocalEngine - any OpenAI-compatible server (Ollama, llama.cpp, LM Studio) at a URL.

Standard library only, like server.py.
"""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable, List, Optional, Sequence

TextSink = Optional[Callable[[str], None]]

# Where installers put `claude` when it is not on PATH (a desktop-launched GUI often
# has a shorter PATH than a terminal).
IS_WIN = os.name == "nt"
CLAUDE_CANDIDATES = (("~/.local/bin/claude.exe", "~/.claude/local/claude.exe", "~/AppData/Roaming/npm/claude.cmd")
                     if IS_WIN else
                     ("~/.local/bin/claude", "~/.claude/local/claude", "/usr/local/bin/claude", "/usr/bin/claude"))
# On Windows: start children without a console window (the helper runs windowless, under
# pythonw) and in their own process group, so a cancel can stop the whole tree.
POPEN_FLAGS = ({"creationflags": subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP}
               if IS_WIN else {"start_new_session": True})

# Credentials that would switch Claude Code from the subscription login to API billing.
API_BILLING_VARS = ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN")


@dataclass
class Result:
    text: str = ""
    error: str = ""
    usage_pct: Optional[float] = None      # share of the 5-hour subscription allowance in use (0-100)
    resets_at: Optional[int] = None        # when that window resets (unix time)

    @property
    def ok(self) -> bool:
        return not self.error


def find_claude(configured: str = "") -> Optional[str]:
    """The claude executable: the configured path, else PATH, else the usual install places."""
    if configured:
        p = Path(configured).expanduser()
        return str(p) if p.is_file() and os.access(p, os.X_OK) else None
    found = shutil.which("claude")
    if found:
        return found
    for cand in CLAUDE_CANDIDATES:
        p = Path(cand).expanduser()
        if p.is_file() and os.access(p, os.X_OK):
            return str(p)
    return None


def launcher(exe: str) -> List[str]:
    """The argv that starts `exe`. Windows cannot run scripts directly, so a .py wrapper runs
    under this Python, and npm's claude.cmd shim is resolved to `node cli.js`: through cmd.exe
    the system prompt (newlines, quotes, < > &) would be cut or reinterpreted."""
    low = exe.lower()
    if IS_WIN and low.endswith(".py"):
        return [sys.executable, exe]
    if IS_WIN and low.endswith((".cmd", ".bat")):
        cli = Path(exe).parent / "node_modules" / "@anthropic-ai" / "claude-code" / "cli.js"
        node = shutil.which("node")
        if cli.is_file() and node:
            return [node, str(cli)]
        raise OSError(f"{exe} is a batch file, which cannot be given the prompt safely. Install the "
                      "native Claude Code (claude.exe), or set its path in AI settings.")
    return [exe]


# Claude Code puts a file into the prompt when the text says @/path, whatever the tool settings. The text is data (a page,
# or what a web app sent), so that is switched off, and the @ goes in as its wide twin in case a version ignores the switch.
NO_ATTACH = {"CLAUDE_CODE_DISABLE_ATTACHMENTS": "1"}
WIDE_AT = ("\uff20", "\ufe6b")


def stand_in(prompt: str) -> str:
    """The @ twin to use for this prompt: one its text does not have itself, so the way back is exact."""
    return next((c for c in WIDE_AT if c not in prompt), WIDE_AT[0])


def parse_stream(lines: Iterable[str], on_text: TextSink = None) -> Result:
    """Read Claude Code's stream-json output: text deltas go to on_text as they arrive,
    the closing `result` event carries the full answer or the error."""
    res, parts, final = Result(), [], None
    for line in lines:
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        kind = ev.get("type")
        if kind == "stream_event":
            delta = (ev.get("event") or {}).get("delta") or {}
            if delta.get("type") == "text_delta" and delta.get("text"):
                parts.append(delta["text"])
                if on_text:
                    on_text(delta["text"])
        elif kind == "rate_limit_event":
            info = ev.get("rate_limit_info") or {}
            window = ((info.get("unifiedWindows") or {}).get("five_hour")) or {}
            if isinstance(window.get("utilization"), (int, float)):
                res.usage_pct = round(window["utilization"] * 100, 1)
            res.resets_at = window.get("resetsAt") or info.get("resetsAt")
        elif kind == "result":
            final = ev
    if final is None:
        res.text = "".join(parts)
        res.error = "Claude Code ended without an answer."
    elif final.get("is_error"):
        res.text = "".join(parts)
        res.error = str(final.get("result") or final.get("api_error_status") or "Claude Code reported an error.")
    else:
        res.text = final.get("result") or "".join(parts)
    return res


class ClaudeCodeEngine:
    name = "claude"
    supports_tools = True

    def __init__(self, path: str = "", model: str = "", profile_dir: Optional[Path] = None,
                 timeout: int = 180) -> None:
        self.path, self.model, self.profile_dir, self.timeout = path, model, profile_dir, timeout
        self._proc: Optional[subprocess.Popen] = None
        self._cancelled = False

    def env(self) -> dict:
        env = {**{k: v for k, v in os.environ.items() if k not in API_BILLING_VARS}, **NO_ATTACH}
        if self.profile_dir:
            env["CLAUDE_CONFIG_DIR"] = str(self.profile_dir)
        return env

    def command(self, exe: str, system: str, mcp_config: Optional[Path] = None,
                allowed_tools: Sequence[str] = ()) -> List[str]:
        cmd = [*launcher(exe), "-p", "--output-format", "stream-json", "--include-partial-messages", "--verbose",
               "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence"]
        if mcp_config:
            cmd += ["--mcp-config", str(mcp_config)]
            if allowed_tools:
                cmd += ["--allowedTools", ",".join(allowed_tools)]
        if self.model:
            cmd += ["--model", self.model]
        return cmd + ["--system-prompt", system]

    def run(self, system: str, prompt: str, *, mcp_config: Optional[Path] = None,
            allowed_tools: Sequence[str] = (), on_text: TextSink = None) -> Result:
        exe = find_claude(self.path)
        if not exe:
            return Result(error="Claude Code (the `claude` command) was not found. Install it, or set "
                                "its path in AI settings.")
        wide = stand_in(prompt)
        # No reset of _cancelled here: the helper makes one engine per request, and a cancel that
        # arrives before the process starts must still count.
        with tempfile.TemporaryDirectory(prefix="verso-ai.") as cwd, \
                tempfile.TemporaryFile(mode="w+", encoding="utf-8") as errf:
            try:
                cmd = self.command(exe, system, mcp_config, allowed_tools)
                proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errf,
                                        cwd=cwd, env=self.env(), text=True, encoding="utf-8",
                                        errors="replace", **POPEN_FLAGS)
            except OSError as exc:
                return Result(error=f"Could not start Claude Code: {exc}")
            self._proc = proc
            if self._cancelled:          # cancelled while starting
                self._kill()

            def feed() -> None:          # in a thread: a big prompt must not block reading the answer
                try:
                    proc.stdin.write(prompt.replace("@", wide))
                    proc.stdin.close()
                except (BrokenPipeError, OSError):
                    pass

            threading.Thread(target=feed, daemon=True).start()
            timer = threading.Timer(self.timeout, self._kill)
            timer.start()
            try:
                res = parse_stream(proc.stdout, on_text and (lambda t: on_text(t.replace(wide, "@"))))
                res.text = res.text.replace(wide, "@")
                proc.wait()
            finally:
                timer.cancel()
                self._proc = None
                proc.stdout.close()
            if self._cancelled:
                res.error = "Cancelled."
            elif res.error and proc.returncode not in (0, None):
                errf.seek(0)
                tail = errf.read()[-600:].strip()
                if tail:
                    res.error += f"\n{tail}"
            return res

    def _kill(self) -> None:
        proc = self._proc
        if proc and proc.poll() is None:
            try:
                if IS_WIN:      # no process groups to signal: end the tree (claude and its MCP server)
                    subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True,
                                   timeout=15, creationflags=subprocess.CREATE_NO_WINDOW)
                else:
                    os.killpg(proc.pid, signal.SIGTERM)
            except (ProcessLookupError, PermissionError, OSError, subprocess.TimeoutExpired):
                pass

    def cancel(self) -> None:
        self._cancelled = True
        self._kill()

    def status(self) -> dict:
        """`claude auth status` as a dict ({"loggedIn": bool, ...}), or {"error": text}."""
        exe = find_claude(self.path)
        if not exe:
            return {"error": "claude not found"}
        try:
            out = subprocess.run([*launcher(exe), "auth", "status"], capture_output=True, text=True, timeout=30,
                                 encoding="utf-8", errors="replace", env=self.env(), stdin=subprocess.DEVNULL,
                                 **({"creationflags": subprocess.CREATE_NO_WINDOW} if IS_WIN else {}))
            return json.loads(out.stdout)
        except (OSError, subprocess.TimeoutExpired, ValueError) as exc:
            return {"error": str(exc)}


class LocalEngine:
    """An OpenAI-compatible chat server on your own hardware. No tools: text in, text out."""

    name = "local"
    supports_tools = False

    def __init__(self, url: str, model: str, timeout: int = 300) -> None:
        self.url, self.model, self.timeout = url.rstrip("/"), model, timeout
        self._cancelled = False

    def run(self, system: str, prompt: str, *, mcp_config: Optional[Path] = None,
            allowed_tools: Sequence[str] = (), on_text: TextSink = None) -> Result:
        if not self.url or not self.model:
            return Result(error="Set the local server URL and model name in AI settings.")
        if self._cancelled:              # cancelled before it started (one engine per request)
            return Result(error="Cancelled.")
        body = json.dumps({"model": self.model, "stream": False,
                           "messages": [{"role": "system", "content": system},
                                        {"role": "user", "content": prompt}]}).encode()
        req = urllib.request.Request(self.url + "/chat/completions", data=body, method="POST",
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                data = json.load(resp)
            text = data["choices"][0]["message"]["content"] or ""
        except (urllib.error.URLError, OSError, ValueError, KeyError, IndexError, TypeError) as exc:
            return Result(error=f"Local model at {self.url} failed: {exc}")
        if self._cancelled:
            return Result(error="Cancelled.")
        if on_text and text:
            on_text(text)
        return Result(text=text)

    def cancel(self) -> None:
        self._cancelled = True       # the request finishes in the background; its answer is dropped

    def status(self) -> dict:
        try:
            with urllib.request.urlopen(self.url + "/models", timeout=5) as resp:
                ids = [m.get("id") for m in json.load(resp).get("data", [])]
            return {"loggedIn": True, "models": ids}
        except (urllib.error.URLError, OSError, ValueError, AttributeError) as exc:
            return {"error": str(exc)}

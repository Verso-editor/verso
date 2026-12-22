#!/usr/bin/env python3
"""MCP server (stdio): read-only access to the Verso library, for "Ask your notes".

Tools: list_pages, search_pages, read_page, backlinks. There is no tool that writes,
renames, moves or deletes. Pages are read from $VERSO_DATA/docs (default
~/Appdata/verso/docs); names follow server.py's rules and must resolve inside that
folder. Also usable from a normal Claude Code session:

  claude mcp add --scope user verso -- python3 ~/Applications/verso-ai/verso_mcp.py

stdlib only. Newline-delimited JSON-RPC 2.0 on stdin/stdout.
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

DOCS = Path(os.environ.get("VERSO_DATA") or (       # Windows: Documents\Verso, as the desktop app
    Path.home() / "Documents" / "Verso" if os.name == "nt" else Path.home() / "Appdata" / "verso")) / "docs"
SERVER = {"name": "verso", "version": "1.0.0"}
DEFAULT_PROTOCOL = "2025-06-18"
MAX_READ = 60_000
NAME_RE = re.compile(r"^[\w][\w .,()&'+-]{0,99}$")       # same rule as server.py valid_name
DOCLINK_RE = re.compile(r"\[\[([^\]\n]*)\]\]")
# a handwritten note: its strokes are only numbers, and the names of pictures under them say nothing (static/verso.js ink)
INK_RE = re.compile(r"handwriting:\s+[\u2800-\u28ff]+(?:\n[ \t]+image:[^\n]*)*(?:\s+[\u2800-\u28ff]+)*")

TOOLS = [
    {"name": "list_pages", "description": "List every page in the Verso library (name and folder).",
     "inputSchema": {"type": "object", "properties": {}}},
    {"name": "search_pages",
     "description": "Find pages whose name or text contains every word of the query (any case). "
                    "Returns page names with up to 3 matching lines each, best matches first.",
     "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]}},
    {"name": "read_page", "description": "Read one page's full Verso text by its exact name.",
     "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}}, "required": ["name"]}},
    {"name": "backlinks", "description": "List pages that link to the given page with [[name]].",
     "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}}, "required": ["name"]}},
]


class UnknownTool(Exception):
    pass


def valid_name(name: str) -> bool:
    return bool(NAME_RE.match(name)) and not name.endswith((" ", ".")) and ".." not in name


def page_path(name: str) -> Path:
    """The page's file, refusing anything that is not a plain page name inside DOCS."""
    if not isinstance(name, str) or not valid_name(name):
        raise ValueError(f"not a valid page name: {name!r}")
    p = (DOCS / f"{name}.verso").resolve()
    if p.parent != DOCS.resolve():
        raise ValueError("outside the library")
    return p


def pages():
    return sorted(DOCS.glob("*.verso"), key=lambda p: p.stem.lower()) if DOCS.is_dir() else []


def read(p: Path) -> str:
    with open(p, "r", encoding="utf-8", errors="replace") as fh:     # read-only, always
        return fh.read()


def groups() -> dict:
    try:
        return json.loads(read(DOCS.parent / "groups.json")).get("docs", {})
    except (OSError, ValueError, AttributeError):
        return {}


def snippet(line: str, at: int, width: int = 90) -> str:
    start = max(0, at - width // 3)
    s = line[start:start + width].strip()
    return ("…" if start > 0 else "") + s + ("…" if start + width < len(line) else "")


def plain_at(s: str) -> str:
    """engine.py gives Claude the text with a wide twin for each @, so it asks with that one."""
    return s.replace("\uff20", "@").replace("\ufe6b", "@")


def search(query: str) -> list:
    words = [w for w in plain_at(query.lower()).split() if w][:10]
    out = []
    for p in pages():
        text = read(p)
        low, name_low = plain_at(text.lower()), plain_at(p.stem.lower())
        if not words or not all(w in low or w in name_low for w in words):
            continue
        lines = []
        for no, line in enumerate(text.split("\n"), 1):
            ll = plain_at(line.lower())
            at = min((ll.find(w) for w in words if w in ll), default=-1)
            if at >= 0:
                lines.append({"line": no, "text": snippet(line, at)})
                if len(lines) == 3:
                    break
        out.append({"name": p.stem, "inName": all(w in name_low for w in words),
                    "count": sum(low.count(w) for w in words), "lines": lines})
    out.sort(key=lambda r: (not r["inName"], -r["count"], r["name"].lower()))
    return out[:30]


def call_tool(name: str, a: dict) -> tuple:
    if name == "list_pages":
        g = groups()
        return json.dumps([{"name": p.stem, "folder": g.get(p.stem, "")} for p in pages()]), False
    if name == "search_pages":
        return json.dumps(search(str(a["query"]))), False
    if name == "read_page":
        p = page_path(a["name"])
        if not p.is_file():
            return f"no page named {a['name']!r}", True
        text = INK_RE.sub("(handwriting: can't be read here)", read(p))
        return (text if len(text) <= MAX_READ else text[:MAX_READ] + "\n[... page cut here ...]"), False
    if name == "backlinks":
        want = page_path(a["name"]).stem.casefold()
        hits = []
        for p in pages():
            if p.stem.casefold() == want:
                continue
            for no, line in enumerate(read(p).split("\n"), 1):
                if any(m.group(1).split("|", 1)[0].strip().casefold() == want for m in DOCLINK_RE.finditer(line)):
                    hits.append({"name": p.stem, "line": no, "text": snippet(line, 0)})
                    break
        return json.dumps(hits), False
    raise UnknownTool(name)


def handle(msg: dict):
    method, mid = msg.get("method"), msg.get("id")
    if mid is None:
        return None
    if method == "initialize":
        version = (msg.get("params") or {}).get("protocolVersion") or DEFAULT_PROTOCOL
        result = {"protocolVersion": version, "capabilities": {"tools": {}}, "serverInfo": SERVER}
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": TOOLS}
    elif method == "tools/call":
        params = msg.get("params") or {}
        try:
            text, is_error = call_tool(params.get("name", ""), params.get("arguments") or {})
        except UnknownTool:
            return {"jsonrpc": "2.0", "id": mid,
                    "error": {"code": -32602, "message": f"unknown tool {params.get('name')!r}"}}
        except (KeyError, TypeError, ValueError, OSError) as err:
            text, is_error = f"error: {err}", True
        result = {"content": [{"type": "text", "text": text}], "isError": is_error}
    else:
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}}
    return {"jsonrpc": "2.0", "id": mid, "result": result}


def main() -> int:
    # MCP is UTF-8 with \n line ends; Windows pipes default to the ANSI code page and \r\n.
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            reply = handle(json.loads(line))
        except json.JSONDecodeError:
            reply = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}}
        if reply is not None:
            sys.stdout.write(json.dumps(reply) + "\n")
            sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())

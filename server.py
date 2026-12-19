#!/usr/bin/env python3
"""Verso - local server for the Verso document editor (Python stdlib only).

Data lives in $VERSO_DATA (default ~/Appdata/verso):
  docs/<name>.verso          documents
  media/<file>               pasted / dropped images and videos
  trash/<name> (<stamp>).verso   deleted documents (the bin; restore or delete forever from the app)
  trash/media/<file>         uploads moved to the bin by "clean up unused uploads"
  trash/index.json           where each binned item came from (name, folder, time)
  history/<name>/<ns>-<why>.verso   earlier versions of each document
  groups.json                sidebar folders
  pins.json                  pages pinned to the top of the sidebar
  extensions.json            which Store add-ons are installed (the add-ons themselves are in extensions/)
  auth.json                  the sign-in account, when the "signin" add-on is in use (see auth.py)
"""
import io
import json
import mimetypes
import os
import re
import shutil
import signal
import sys
import tempfile
import threading
import time
import zipfile
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

import auth

mimetypes.add_type("font/woff2", ".woff2")  # older Pythons lack it

HERE = Path(__file__).resolve().parent
STATIC = HERE / "static"
# The Store's catalog: one folder per add-on with a manifest.json (looks, tools). Shipped with Verso.
EXTENSIONS = Path(os.environ.get("VERSO_EXTENSIONS") or HERE / "extensions")
DATA = Path(os.environ.get("VERSO_DATA") or Path.home() / "Appdata" / "verso")
HOST = os.environ.get("VERSO_HOST", "127.0.0.1")
PORT = int(os.environ.get("VERSO_PORT", "8470"))
# Host headers we answer to (blocks DNS-rebinding); add a proxy name via VERSO_HOSTS.
ALLOWED_HOSTS = {"localhost", "127.0.0.1", "[::1]"} | {
    h.strip().lower() for h in os.environ.get("VERSO_HOSTS", "").split(",") if h.strip()}

NAME_RE = re.compile(r"^[\w][\w .,()&'+-]{0,99}$")
MEDIA_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif", ".mp4", ".webm", ".ogg", ".mp3"}
MAX_DOC = 5 * 1024 * 1024
MAX_MEDIA = 50 * 1024 * 1024
MEDIA_FILE_RE = re.compile(r"^[\w-]{1,100}\.[A-Za-z0-9]{2,5}$")   # a media file name a backup may bring back
MAX_RESTORE = 8 * 1024 * 1024 * 1024    # everything in it, unpacked (zip bombs)
MAX_TODOS = 2000
# connect-src: the editor may also call the local AI helper (ai/helper.py), which checks Origin itself.
APP_CSP = ("default-src 'self'; img-src * data: blob:; media-src * blob:; frame-src *; "
           "connect-src 'self' http://127.0.0.1:8472; "
           "style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
LOGIN_CSP = ("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; "
             "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
MEDIA_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'"

# History: a page's previous text is kept when an editing session starts (no version in the last
# SNAP_GAP seconds), before a restore or a replace-in-all-pages, and whenever a save is refused as a
# conflict (the refused text), so nothing typed is ever thrown away. Newest MAX_VERSIONS are kept.
SNAP_GAP = 10 * 60
MAX_VERSIONS = 200
VERSION_RE = re.compile(r"^(\d{1,20})-([a-z]+)$")
REASONS = {"auto", "restore", "replace", "conflict", "overwrite", "ai", "backup"}   # ai: text from before an accepted AI edit; backup: a backup's text (restore)
MEDIA_GRACE = 60          # uploads younger than this are never called unused (the page may not be saved yet)
DOCLINK_RE = re.compile(r"\[\[([^\]\n]*)\]\]")

# One lock for every change to docs/, trash/, history/, media/ and groups.json. Requests are few and
# fast, so serialising writes costs nothing and keeps check-then-write steps (409, restore) honest.
LOCK = threading.Lock()
AUTH = auth.Auth(DATA)


# Verso was called Plume until 2026-12-16: its library lived in ~/Appdata/plume with *.plume files.
LEGACY = "plume"


def migrate_legacy():
    """Carry an old library over once: move ~/Appdata/plume to the new place (only when the data
    dir is the default and doesn't exist yet), then rename stored *.plume files to *.verso."""
    old = Path.home() / "Appdata" / LEGACY
    if not os.environ.get("VERSO_DATA") and not DATA.exists() and old.is_dir():
        old.rename(DATA)
    for pattern in ("docs/*", "trash/*", "history/*/*"):
        for p in DATA.glob(f"{pattern}.{LEGACY}"):
            new = p.with_suffix(".verso")
            if not new.exists():
                p.rename(new)


def dirs():
    for d in ("docs", "media", "trash", "trash/media", "history"):
        (DATA / d).mkdir(parents=True, exist_ok=True)


# Names Windows keeps for devices ("con.verso" cannot be a file there): refused everywhere, so a
# library stays usable by the Windows desktop app.
RESERVED_RE = re.compile(r"^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$", re.I)


def valid_name(name):
    return (bool(NAME_RE.match(name)) and not name.endswith((" ", ".")) and ".." not in name
            and not RESERVED_RE.match(name))


def doc_path(name):
    return DATA / "docs" / f"{name}.verso"


def version_of(p):
    """A page's version: its mtime in ns. Saves carry the version they were based on (see do_PUT)."""
    return str(p.stat().st_mtime_ns)


def write_atomic(p, data):
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, p)


def live_docs():
    return sorted((DATA / "docs").glob("*.verso"), key=lambda p: p.stem.lower())


# ------------------------------------------------------------------ groups
# Groups ("folders" in the sidebar) live in groups.json: {"groups": [paths], "docs": {doc: path}}.
# Folders nest: a path is "Work/Projects" (every part a valid name), and a folder's parents are always listed
# too. Documents keep their names and files, so [[links]] and exports never change when pages move.
MAX_FOLDER_DEPTH = 8


def valid_group(path):
    parts = path.split("/") if isinstance(path, str) else []
    return 0 < len(parts) <= MAX_FOLDER_DEPTH and all(valid_name(p) for p in parts)


def add_group(g, path):
    """Add folder `path` and every folder above it; folders that exist (any case) keep their spelling.
    Returns the stored path."""
    out = ""
    for part in path.split("/"):
        want = f"{out}/{part}" if out else part
        have = find_group(g, want)
        if not have:
            g["groups"].append(want)
            have = want
        out = have
    return out


def tidy_groups(groups, docs):
    """Valid folders with their parents, no case duplicates; pages only in folders that exist."""
    g = {"groups": [], "docs": {}}
    for x in groups:
        if valid_group(x):
            add_group(g, x)
    for k, v in docs.items():
        have = find_group(g, v) if isinstance(v, str) else None
        if have:
            g["docs"][k] = have
    return g


def load_groups():
    try:
        g = json.loads((DATA / "groups.json").read_text("utf-8"))
        groups, docs = g.get("groups", []), g.get("docs", {})
        return tidy_groups(groups if isinstance(groups, list) else [], docs if isinstance(docs, dict) else {})
    except (OSError, ValueError, AttributeError):
        return {"groups": [], "docs": {}}


def under(path, folder):
    """True for `folder` itself and every folder inside it."""
    return path == folder or path.startswith(folder + "/")


def save_groups(g):
    g["docs"] = {k: v for k, v in g["docs"].items() if v in g["groups"] and doc_path(k).exists()}
    tmp = DATA / "groups.json.tmp"
    tmp.write_text(json.dumps(g, indent=1, ensure_ascii=False), "utf-8")
    os.replace(tmp, DATA / "groups.json")


def find_group(g, name):
    """Existing group with this name, ignoring case (or None)."""
    return next((x for x in g["groups"] if x.lower() == name.lower()), None)


# --------------------------------------------------------------- pins, tags, to-dos
# Pinned pages (pins.json {"pinned": [names]}) sit at the top of the sidebar. Tags are a `tags:` line in
# the page ("tags: work, lab"). Open to-dos are the unticked [ ] lines of every page.
TAGS_RE = re.compile(r"^tags:[ \t]*(.*)$", re.M)
TODO_RE = re.compile(r"^\s*(?:[-*+]\s+)?\[ \]\s+(\S.*)$")
RAW_BLOCK_RE = re.compile(r"^(\s*)(?:code|html|css|diagram)(?::|\s*$)")
FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})")
MAX_TAGS, MAX_TAG_LEN = 20, 40


def load_pins():
    try:
        pins = json.loads((DATA / "pins.json").read_text("utf-8")).get("pinned", [])
        return [n for n in pins if isinstance(n, str) and valid_name(n)] if isinstance(pins, list) else []
    except (OSError, ValueError, AttributeError):
        return []


def save_pins(pins):
    pins = [n for n in dict.fromkeys(pins) if doc_path(n).exists()]
    tmp = DATA / "pins.json.tmp"
    tmp.write_text(json.dumps({"pinned": pins}, indent=1, ensure_ascii=False), "utf-8")
    os.replace(tmp, DATA / "pins.json")


def page_tags(text):
    """The tags of a page: every `tags:` line at the start of a line. Commas separate tags; without a
    comma, spaces do. A leading # is dropped. Unique (any case), at most MAX_TAGS."""
    out, seen = [], set()
    for m in TAGS_RE.finditer(text):
        raw = m.group(1)
        for t in (raw.split(",") if "," in raw else raw.split()):
            t = " ".join(t.strip().lstrip("#").split())[:MAX_TAG_LEN].strip()
            if t and t.casefold() not in seen:
                seen.add(t.casefold())
                out.append(t)
    return out[:MAX_TAGS]


def head_text(p, limit=65536):
    with open(p, "rb") as f:
        return f.read(limit).decode("utf-8", "replace")


def open_todos(text):
    """[(line number, text)] of the unticked to-dos, skipping code and raw blocks."""
    out, fence, raw_ind = [], None, None
    for no, line in enumerate(text.split("\n"), 1):
        f = FENCE_RE.match(line)
        if fence:
            if f and f.group(1)[0] == fence[0] and len(f.group(1)) >= len(fence):
                fence = None
            continue
        if f:
            fence = f.group(1)
            continue
        ind = len(line) - len(line.lstrip())
        if raw_ind is not None:
            if not line.strip() or ind > raw_ind:
                continue
            raw_ind = None
        m = RAW_BLOCK_RE.match(line)
        if m:
            raw_ind = len(m.group(1))
            continue
        m = TODO_RE.match(line)
        if m:
            out.append((no, m.group(1).strip()[:300]))
    return out


# ----------------------------------------------------------------- history
def hist_dir(name):
    return DATA / "history" / name


def list_versions(name):
    out = []
    d = hist_dir(name)
    if d.is_dir():
        for p in d.glob("*.verso"):
            m = VERSION_RE.match(p.stem)
            if m:
                out.append({"id": p.stem, "time": int(m.group(1)) / 1e9, "reason": m.group(2), "size": p.stat().st_size})
    out.sort(key=lambda v: -v["time"])
    return out


def snapshot(name, data, reason):
    """Keep `data` as a version of `name` (skipped when it equals the newest version). Returns the id."""
    d = hist_dir(name)
    d.mkdir(parents=True, exist_ok=True)
    versions = list_versions(name)
    if versions and (d / f"{versions[0]['id']}.verso").read_bytes() == data:
        return versions[0]["id"]
    ns = time.time_ns()
    if versions:  # ids must sort after the newest even if the clock stepped back
        ns = max(ns, int(versions[0]["time"] * 1e9) + 1)
    vid = f"{ns}-{reason}"
    write_atomic(d / f"{vid}.verso", data)
    for old in versions[MAX_VERSIONS - 1:]:
        (d / f"{old['id']}.verso").unlink(missing_ok=True)
    return vid


def snapshot_before_write(name, old, force_reason=None):
    """Called before a page's text `old` is replaced."""
    if force_reason:
        return snapshot(name, old, force_reason)
    versions = list_versions(name)
    if not versions or time.time() - versions[0]["time"] >= SNAP_GAP:
        return snapshot(name, old, "auto")
    return None


def move_history(old, new):
    src = hist_dir(old)
    if not src.is_dir() or old == new:
        return
    dst = hist_dir(new)
    if old.lower() == new.lower() and (not dst.exists() or os.path.samefile(src, dst)):
        # Only the case changed. On case-insensitive disks src and dst are the same folder:
        # moving file by file and removing src would delete the history, so go via a temporary name.
        tmp = dst.with_name(dst.name + ".renaming")
        os.replace(src, tmp)
        os.replace(tmp, dst)
        return
    dst.mkdir(parents=True, exist_ok=True)
    for p in src.glob("*.verso"):
        os.replace(p, dst / p.name)
    shutil.rmtree(src, ignore_errors=True)


# --------------------------------------------------------------------- bin
TRASH_DOC_RE = re.compile(r"^(.*) \((\d{8}-\d{6})(?:-\d+)?\)\.verso$")


def load_trash_index():
    try:
        idx = json.loads((DATA / "trash" / "index.json").read_text("utf-8"))
        return idx if isinstance(idx, dict) else {}
    except (OSError, ValueError):
        return {}


def save_trash_index(idx):
    # forget entries whose file is gone (deleted by hand, or purged)
    idx = {k: v for k, v in idx.items() if (DATA / "trash" / k).exists()}
    tmp = DATA / "trash" / "index.json.tmp"
    tmp.write_text(json.dumps(idx, indent=1, ensure_ascii=False), "utf-8")
    os.replace(tmp, DATA / "trash" / "index.json")


def trash_items():
    """Everything in the bin, newest first. id = path inside trash/ ("x.verso" or "media/x.png")."""
    idx, out = load_trash_index(), []
    for p in (DATA / "trash").glob("*.verso"):
        meta = idx.get(p.name, {})
        m = TRASH_DOC_RE.match(p.name)
        name = meta.get("name") or (m.group(1) if m else p.stem)
        deleted = meta.get("deleted") or p.stat().st_mtime
        out.append({"id": p.name, "kind": "page", "name": name, "group": meta.get("group", ""),
                    "deleted": deleted, "size": p.stat().st_size})
    for p in (DATA / "trash" / "media").iterdir():
        if p.is_file():
            meta = idx.get("media/" + p.name, {})
            out.append({"id": "media/" + p.name, "kind": "file", "name": meta.get("name") or p.name,
                        "deleted": meta.get("deleted") or p.stat().st_mtime, "size": p.stat().st_size})
    out.sort(key=lambda x: -x["deleted"])
    return out


def trash_doc(name):
    """Move a page to the bin, remembering its folder. Call with LOCK held."""
    stamp, k = time.strftime("%Y%m%d-%H%M%S"), 1
    dest = DATA / "trash" / f"{name} ({stamp}).verso"
    while dest.exists():
        k += 1
        dest = DATA / "trash" / f"{name} ({stamp}-{k}).verso"
    g = load_groups()
    group = g["docs"].pop(name, None)
    os.replace(doc_path(name), dest)
    if group is not None:
        save_groups(g)
    idx = load_trash_index()
    idx[dest.name] = {"name": name, "group": group or "", "deleted": time.time()}
    save_trash_index(idx)


def free_name(base, taken, tag):
    """`base`, or "base (tag)", "base (tag 2)"... whichever is not in `taken` (lower-cased names)."""
    if base.lower() not in taken:
        return base
    base, k = base[:85].rstrip(" ."), 1
    new = f"{base} ({tag})"
    while new.lower() in taken:
        k += 1
        new = f"{base} ({tag} {k})"
    return new


# -------------------------------------------------------------------- media
def safe_media_name(raw):
    stem, ext = os.path.splitext(os.path.basename(raw or "file"))
    ext = ext.lower()
    if ext == ".jpeg":
        ext = ".jpg"
    if ext not in MEDIA_EXT:
        return None
    stem = re.sub(r"[^\w-]+", "-", stem).strip("-_")[:60] or "image"
    name, n = f"{stem}{ext}", 2
    while (DATA / "media" / name).exists():
        name, n = f"{stem}-{n}{ext}", n + 1
    return name


def media_ref_re(fname):
    # a reference is the file name not glued to more name characters on either side
    # ("pic.png" is not used by "my-pic.png"); a full stop after it is fine (end of a sentence)
    return re.compile(r"(?<![\w.-])" + re.escape(fname) + r"(?![\w-])")


def unused_media():
    """Uploads no current page mentions. `old` = only a binned page or an earlier version still does."""
    live = [p.read_text("utf-8", "replace") for p in live_docs()]
    old = None
    out = []
    now = time.time()
    for p in sorted((DATA / "media").iterdir()):
        if not p.is_file() or now - p.stat().st_mtime < MEDIA_GRACE:
            continue
        rx = media_ref_re(p.name)
        if any(rx.search(t) for t in live):
            continue
        if old is None:
            old = [q.read_text("utf-8", "replace") for q in (DATA / "trash").glob("*.verso")]
            old += [q.read_text("utf-8", "replace") for q in (DATA / "history").glob("*/*.verso")]
        out.append({"name": p.name, "size": p.stat().st_size, "modified": p.stat().st_mtime,
                    "old": any(rx.search(t) for t in old)})
    return out


# ------------------------------------------------------------ text helpers
def find_pattern(find, case, word):
    pat = re.escape(find)
    if word:
        pat = r"(?<!\w)" + pat + r"(?!\w)"
    return re.compile(pat, 0 if case else re.IGNORECASE)


def snippet(line, at, width=90):
    """A short piece of `line` around position `at`."""
    start = max(0, at - width // 3)
    s = line[start:start + width].strip()
    return ("…" if start > 0 else "") + s + ("…" if start + width < len(line) else "")


def link_target(body):
    return body.split("|", 1)[0].strip()


# ---------------------------------------------------------------- Store add-ons
# An add-on is a folder extensions/<id>/ with a manifest.json; "installed" is a list in
# DATA/extensions.json, so the web app and the desktop app (and later, sync) share it. Only an
# installed add-on's files are served (/ext/<id>/...) and linked into the page (index_html).
EXT_ID_RE = re.compile(r"^[a-z][a-z0-9-]{0,39}$")
EXT_FILE_RE = re.compile(r"^[\w-]+(/[\w-]+)*\.(css|js)$")
EXT_KINDS = {"look", "tool"}
PLATFORM = "web"            # a manifest's "platforms" (default both) says where an add-on works; the desktop app is "desktop"
EXT_HEAD = "<!-- verso:extensions -->"            # index.html: data + stylesheets, before theme-boot.js
EXT_BODY = "<!-- verso:extension-scripts -->"     # index.html: scripts, after app.js


def read_manifest(folder):
    """The add-on in `folder`, or None if its manifest is missing or malformed."""
    try:
        m = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(m, dict) or m.get("id") != folder.name or m.get("kind") not in EXT_KINDS:
        return None
    if PLATFORM not in (m["platforms"] if isinstance(m.get("platforms"), list) else ["web", "desktop"]):
        return None
    files = list(m.get("editorCss") or []) + list(m.get("scripts") or [])
    files += [m[k] for k in ("documentCss", "fontsCss") if m.get(k)]
    if not all(isinstance(f, str) and EXT_FILE_RE.match(f) for f in files):
        return None
    if m["kind"] == "look":
        faces = m.get("typefaces")
        if not (isinstance(faces, list) and faces and all(
                isinstance(t, dict) and EXT_ID_RE.match(str(t.get("id", ""))) and t.get("families") for t in faces)):
            return None
    return m


def catalog():
    """Every add-on the Store offers, by id."""
    out = {}
    if EXTENSIONS.is_dir():
        for d in sorted(EXTENSIONS.iterdir()):
            if d.is_dir() and EXT_ID_RE.match(d.name):
                m = read_manifest(d)
                if m:
                    out[d.name] = m
    return out


def load_installed():
    try:
        x = json.loads((DATA / "extensions.json").read_text())
        if isinstance(x.get("installed"), dict):
            return x
    except (OSError, ValueError, AttributeError):
        pass
    return {"installed": {}}


def save_installed(x):
    write_atomic(DATA / "extensions.json", json.dumps(x, indent=1, sort_keys=True).encode())


def installed_extensions():
    """Manifests of the installed add-ons that are still in the catalog, sorted by id."""
    cat, inst = catalog(), load_installed()["installed"]
    return [cat[i] for i in sorted(inst) if i in cat]


def extension_list():
    inst = load_installed()["installed"]
    return [{**m, "installed": i in inst, "installedVersion": (inst.get(i) or {}).get("version")}
            for i, m in catalog().items()]


def index_html():
    """static/index.html with the installed add-ons: their manifests as JSON (read by theme-boot.js
    and app.js), their stylesheets in <head>, their scripts after app.js."""
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    exts = installed_extensions()
    data = json.dumps(exts, ensure_ascii=False).replace("<", "\\u003c")
    head = [f'<script type="application/json" id="versoExtensions">{data}</script>']
    body = []
    for m in exts:
        base = f"/ext/{m['id']}/"
        for f in ([m["fontsCss"]] if m.get("fontsCss") else []) + list(m.get("editorCss") or []):
            head.append(f'<link rel="stylesheet" href="{base}{f}" data-ext="{m["id"]}">')
        body += [f'<script src="{base}{f}" data-ext="{m["id"]}"></script>' for f in m.get("scripts") or []]
    return html.replace(EXT_HEAD, "\n".join(head), 1).replace(EXT_BODY, "\n".join(body), 1)


def signin_installed():
    # Only the installed list counts, not the catalog: if the add-on's folder went missing, the lock stays on
    return auth.EXT_ID in load_installed()["installed"]


def signin_on():
    """Sign-in is enforced: the add-on is installed and its account has been made."""
    return signin_installed() and AUTH.has_account()


def uninstall_signin():
    x = load_installed()
    x["installed"].pop(auth.EXT_ID, None)
    save_installed(x)


def login_html():
    """The sign-in page (extensions/signin/login.html) in the looks the editor uses: their manifests and
    stylesheets, so theme-boot.js shows the saved look. No other add-on's scripts."""
    html = (EXTENSIONS / auth.EXT_ID / "login.html").read_text(encoding="utf-8")
    looks = [m for m in installed_extensions() if m["kind"] == "look"]
    data = json.dumps(looks, ensure_ascii=False).replace("<", "\\u003c")
    head = [f'<script type="application/json" id="versoExtensions">{data}</script>']
    for m in looks:
        for f in ([m["fontsCss"]] if m.get("fontsCss") else []) + list(m.get("editorCss") or []):
            head.append(f'<link rel="stylesheet" href="/ext/{m["id"]}/{f}" data-ext="{m["id"]}">')
    return html.replace(EXT_HEAD, "\n".join(head), 1)


# While sign-in is on, a browser without a session gets only these: the sign-in page and what it loads.
PUBLIC_GET_PREFIXES = ("/static/", "/ext/")
PUBLIC_GETS = {"/", "/favicon.ico", "/api/auth/state"}   # "/" (and /static/index.html) = the sign-in page


class Handler(auth.AuthRoutes, BaseHTTPRequestHandler):
    server_version = "Verso"
    protocol_version = "HTTP/1.1"
    AUTH = AUTH
    signin_installed = staticmethod(signin_installed)
    uninstall_signin = staticmethod(uninstall_signin)

    def log_message(self, fmt, *args):
        if os.environ.get("VERSO_QUIET") != "1":
            sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    # ---------------------------------------------------------------- helpers
    def send(self, code, body=b"", ctype="application/json", headers=None):
        if isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-cache")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, code, obj):
        self.send(code, json.dumps(obj))

    def error(self, code, msg, **extra):
        # An unread request body would be parsed as the next request on this
        # keep-alive connection: drain small ones, drop the connection otherwise.
        if not self._read:
            n = int(self.headers.get("Content-Length") or 0)
            if 0 < n <= 1024 * 1024:
                self.rfile.read(n)
            elif n:
                self.close_connection = True
            self._read = True
        self.json(code, {"error": msg, **extra})

    def body(self, limit):
        n = int(self.headers.get("Content-Length") or 0)
        self._read = True
        if n > limit:
            self.close_connection = True
            raise ValueError("too large")
        return self.rfile.read(n)

    def body_to(self, f, limit):
        """Copy the request body into file f in pieces. False (connection dropped) when it is over limit or cut short."""
        n = int(self.headers.get("Content-Length") or 0)
        self._read = True
        if n > limit:
            self.close_connection = True
            return False
        while n > 0:
            chunk = self.rfile.read(min(n, 1 << 20))
            if not chunk:
                self.close_connection = True
                return False
            f.write(chunk)
            n -= len(chunk)
        f.seek(0)
        return True

    def json_body(self, limit=200_000):
        """The request's JSON object, or None after answering 400."""
        try:
            req = json.loads(self.body(limit) or b"{}")
            if isinstance(req, dict):
                return req
        except ValueError:
            pass
        self.error(400, "bad json")
        return None

    def host_ok(self):
        host = (self.headers.get("Host") or "").lower()
        host = host.rsplit(":", 1)[0] if not host.endswith("]") else host
        return host in ALLOWED_HOSTS

    def guard(self, write):
        """Reject foreign Host headers; writes also need our custom header, which a
        cross-site form or simple fetch cannot send without a CORS preflight we never grant."""
        self._read = False
        if not self.host_ok():
            self.error(421, "unknown host")
            return False
        if write and self.headers.get("X-Verso") != "1":
            self.error(403, "missing X-Verso header")
            return False
        # Sign-in (auth.py): without a session only the sign-in page and its files are answered.
        self.sess, self.locked = None, False
        if signin_on():
            self.sess = AUTH.session(self.cookie_token())
            if not self.sess:
                path = unquote(urlsplit(self.path).path)
                if self.command in ("GET", "HEAD"):
                    public = path in PUBLIC_GETS or path.startswith(PUBLIC_GET_PREFIXES)
                else:
                    public = self.command == "POST" and path in auth.PUBLIC_POSTS
                if not public:
                    self.error(401, "Sign in first.", signin=True)
                    return False
                self.locked = True
        return True

    def route(self):
        parts = urlsplit(self.path)
        self.query = parse_qs(parts.query)
        return unquote(parts.path)

    # ----------------------------------------------------------------- routes
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self.guard(False):
            return
        path = self.route()
        if path in ("/", "/static/index.html") and self.locked:
            return self.send(200, login_html(), "text/html; charset=utf-8", {"Content-Security-Policy": LOGIN_CSP})
        if path in ("/", "/static/index.html"):
            return self.send(200, index_html(), "text/html; charset=utf-8", {"Content-Security-Policy": APP_CSP})
        if path.startswith("/api/auth/"):
            return self.auth_get(path)
        if path == "/api/extensions":
            return self.json(200, {"extensions": extension_list()})
        if path.startswith("/ext/"):
            ext, _, rel = path[len("/ext/"):].partition("/")
            if not EXT_ID_RE.match(ext) or ext not in load_installed()["installed"]:
                return self.error(404, "not installed")
            return self.file(EXTENSIONS / ext, rel, {})
        if path == "/api/docs":
            docs, groups, pins = [], load_groups()["docs"], set(load_pins())
            for p in (DATA / "docs").glob("*.verso"):
                st = p.stat()
                docs.append({"name": p.stem, "modified": st.st_mtime, "size": st.st_size, "group": groups.get(p.stem, ""),
                             "tags": page_tags(head_text(p)), "pinned": p.stem in pins})
            docs.sort(key=lambda d: -d["modified"])
            return self.json(200, docs)
        if path == "/api/groups":
            return self.json(200, {"groups": sorted(load_groups()["groups"], key=str.lower)})
        if path.startswith("/api/docs/"):
            name = path[len("/api/docs/"):]
            if not valid_name(name):
                return self.error(400, "bad name")
            p = doc_path(name)
            if not p.exists():
                return self.error(404, "no such document")
            return self.send(200, p.read_bytes(), "text/plain; charset=utf-8",
                             {"X-Modified": str(p.stat().st_mtime), "X-Version": version_of(p)})
        if path == "/api/search":
            return self.search((self.query.get("q") or [""])[0])
        if path == "/api/todos":
            return self.todos()
        if path.startswith("/api/backlinks/"):
            return self.backlinks(path[len("/api/backlinks/"):])
        if path.startswith("/api/history/"):
            return self.history_get(path[len("/api/history/"):])
        if path == "/api/trash":
            return self.json(200, {"items": trash_items()})
        if path == "/api/media/unused":
            return self.json(200, {"files": unused_media()})
        if path.startswith("/media/"):
            return self.file(DATA / "media", path[len("/media/"):], {"Content-Security-Policy": MEDIA_CSP})
        if path.startswith("/trash-media/"):   # thumbnails in the bin
            return self.file(DATA / "trash" / "media", path[len("/trash-media/"):], {"Content-Security-Policy": MEDIA_CSP})
        if path.startswith("/static/"):
            extra = {"Content-Security-Policy": APP_CSP} if path.endswith(".html") else {}
            return self.file(STATIC, path[len("/static/"):], extra)
        if path == "/favicon.ico":
            return self.file(STATIC, "favicon.svg", {})
        self.error(404, "not found")

    def file(self, base, rel, headers):
        base = base.resolve()
        p = (base / rel).resolve()
        if base not in p.parents or not p.is_file():
            return self.error(404, "not found")
        # no-cache = the browser asks every time (so a deploy shows at once), but with the ETag an
        # unchanged file is a bodyless 304 instead of the whole file again (fonts, app.js...).
        st = p.stat()
        etag = f'"{st.st_mtime_ns:x}-{st.st_size:x}"'
        if etag in (self.headers.get("If-None-Match") or ""):
            self.send_response(304)   # same security headers as the 200 (the media sandbox CSP...)
            for k, v in {"ETag": etag, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff",
                         "Referrer-Policy": "no-referrer", **headers}.items():
                self.send_header(k, v)
            self.end_headers()
            return
        ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "image/svg+xml"):
            ctype += "; charset=utf-8"
        self.send(200, p.read_bytes(), ctype, {**headers, "ETag": etag})

    def do_PUT(self):
        """Save a page. With X-Base-Version (the version the editor loaded or last saved) the save
        is refused with 409 when the page changed since - another tab, another device, a restore -
        and the refused text is kept as a "conflict" version. X-Base-Version: 0 = must be new.
        Without the header the save always wins (old clients, scripts)."""
        if not self.guard(True):
            return
        path = self.route()
        if not path.startswith("/api/docs/"):
            return self.error(404, "not found")
        name = path[len("/api/docs/"):]
        if not valid_name(name):
            return self.error(400, "bad name")
        try:
            data = self.body(MAX_DOC)
            data.decode("utf-8")
        except (ValueError, UnicodeDecodeError) as e:
            return self.error(413 if "large" in str(e) else 400, str(e))
        base = self.headers.get("X-Base-Version")
        reason = self.headers.get("X-Snapshot")
        p = doc_path(name)
        with LOCK:
            exists = p.exists()
            old = p.read_bytes() if exists else None
            current = version_of(p) if exists else "0"
            if base is not None and base != current:
                if old == data:   # same text: nothing to fight about
                    return self.json(200, {"ok": True, "version": current, "modified": p.stat().st_mtime})
                kept = snapshot(name, data, "conflict") if base != "0" else None
                return self.error(409, "deleted in another window" if not exists else "changed in another window",
                                  version=current, kept=kept)
            if exists:
                if old == data:
                    return self.json(200, {"ok": True, "version": current, "modified": p.stat().st_mtime})
                snapshot_before_write(name, old, reason if reason in REASONS else None)
            write_atomic(p, data)
            return self.json(200, {"ok": True, "version": version_of(p), "modified": p.stat().st_mtime})

    def do_DELETE(self):
        if not self.guard(True):
            return
        path = self.route()
        name = path[len("/api/docs/"):] if path.startswith("/api/docs/") else ""
        with LOCK:
            if not valid_name(name) or not doc_path(name).exists():
                return self.error(404, "no such document")
            trash_doc(name)
        self.json(200, {"ok": True})

    def do_POST(self):
        if not self.guard(True):
            return
        path = self.route()
        if path.startswith("/api/auth/"):
            return self.auth_post(path)
        if path == "/api/media":
            name = safe_media_name(unquote(self.headers.get("X-Filename", "")))
            if not name:
                return self.error(415, "unsupported file type")
            try:
                data = self.body(MAX_MEDIA)
            except ValueError:
                return self.error(413, "file too large")
            with LOCK:
                name = safe_media_name(name)   # again, under the lock: a parallel upload may have taken it
                (DATA / "media" / name).write_bytes(data)
            return self.json(200, {"ok": True, "name": name})
        handlers = {"/api/rename": self.rename, "/api/copy": self.copy_docs, "/api/trash": self.trash_post,
                    "/api/replace": self.replace, "/api/media/clean": self.media_clean,
                    "/api/groups": lambda r: self.groups_post(r, "/api/groups"),
                    "/api/move": lambda r: self.groups_post(r, "/api/move"),
                    "/api/pin": self.pin, "/api/extensions": self.extensions_post}
        if path == "/api/backup/restore":
            with tempfile.TemporaryFile() as tmp:      # on disk, not in memory: a backup with pictures can be GBs
                if not self.body_to(tmp, MAX_RESTORE):
                    return self.error(413, "This backup is too large to restore (over 8 GB).")
                with LOCK:
                    return self.restore(tmp)
        if path not in handlers and path != "/api/backup":
            return self.error(404, "not found")
        req = self.json_body()
        if req is None:
            return
        if path == "/api/backup":
            return self.backup(req)     # takes LOCK itself, only while it reads the library
        with LOCK:
            return handlers[path](req)

    # ------------------------------------------------------------- read APIs
    def search(self, q):
        """GET /api/search?q=words: pages whose name or text has every word (any case).
        Each hit lists up to 3 matching lines; name matches come first, then by number of matches."""
        words = [w for w in q.lower().split() if w][:10]
        if not words:
            return self.json(200, {"results": []})
        groups, out = load_groups()["docs"], []
        for p in live_docs():
            text = p.read_text("utf-8", "replace")
            low, name_low = text.lower(), p.stem.lower()
            in_name = all(w in name_low for w in words)
            if not in_name and not all(w in low or w in name_low for w in words):
                continue
            lines, count = [], sum(low.count(w) for w in words)
            for no, line in enumerate(text.split("\n"), 1):
                ll = line.lower()
                at = min((ll.find(w) for w in words if w in ll), default=-1)
                if at >= 0:
                    lines.append({"line": no, "text": snippet(line, at)})
                    if len(lines) == 3:
                        break
            out.append({"name": p.stem, "group": groups.get(p.stem, ""), "inName": in_name, "count": count, "lines": lines})
        out.sort(key=lambda r: (not r["inName"], -r["count"], r["name"].lower()))
        return self.json(200, {"results": out[:100]})

    def todos(self):
        """GET /api/todos: every unticked [ ] line of every page, page by page (pinned pages first)."""
        groups, pins, out = load_groups()["docs"], load_pins(), []
        order = {n: k for k, n in enumerate(pins)}
        for p in sorted(live_docs(), key=lambda p: (order.get(p.stem, len(order)), p.stem.lower())):
            for no, text in open_todos(p.read_text("utf-8", "replace")):
                out.append({"name": p.stem, "group": groups.get(p.stem, ""), "line": no, "text": text})
                if len(out) >= MAX_TODOS:
                    return self.json(200, {"items": out, "more": True})
        return self.json(200, {"items": out, "more": False})

    def backlinks(self, name):
        """GET /api/backlinks/<name>: pages with a [[link]] to <name> (name compared ignoring case)."""
        if not valid_name(name):
            return self.error(400, "bad name")
        want, out = name.casefold(), []
        for p in live_docs():
            if p.stem == name:
                continue
            for no, line in enumerate(p.read_text("utf-8", "replace").split("\n"), 1):
                m = next((m for m in DOCLINK_RE.finditer(line) if link_target(m.group(1)).casefold() == want), None)
                if m:
                    out.append({"name": p.stem, "line": no, "text": snippet(line, m.start())})
                    break
        return self.json(200, {"links": out})

    def history_get(self, rest):
        """GET /api/history/<name> -> versions, newest first; /api/history/<name>/<id> -> that text."""
        name, _, vid = rest.partition("/")
        if not valid_name(name):
            return self.error(400, "bad name")
        if not vid:
            return self.json(200, {"versions": list_versions(name)})
        p = hist_dir(name) / f"{vid}.verso"
        if not VERSION_RE.match(vid) or not p.is_file():
            return self.error(404, "no such version")
        return self.send(200, p.read_bytes(), "text/plain; charset=utf-8")

    # ------------------------------------------------- write APIs (LOCK held)
    def rename(self, req):
        old, new = str(req.get("from", "")), str(req.get("to", "")).strip()
        if not (valid_name(old) and valid_name(new)):
            return self.error(400, "bad name")
        if not doc_path(old).exists():
            return self.error(404, "no such document")
        if doc_path(new).exists() and old.lower() != new.lower():
            return self.error(409, "a document with that name exists")
        os.replace(doc_path(old), doc_path(new))
        move_history(old, new)
        g = load_groups()
        if old in g["docs"]:
            g["docs"][new] = g["docs"].pop(old)
            save_groups(g)
        pins = load_pins()
        if old in pins:
            save_pins([new if n == old else n for n in pins])
        return self.json(200, {"ok": True, "name": new})

    def pin(self, req):
        """POST /api/pin {names: [...], pinned: true|false}: pin pages to the top of the sidebar, or unpin."""
        names, on = req.get("names"), req.get("pinned")
        if not isinstance(names, list) or not names or len(names) > 500 or not all(isinstance(n, str) and valid_name(n) for n in names) \
                or not isinstance(on, bool):
            return self.error(400, "bad request")
        pins = [n for n in load_pins() if n not in names]
        if on:
            pins += [n for n in names if doc_path(n).exists()]
        save_pins(pins)
        return self.json(200, {"ok": True, "pinned": load_pins()})

    def backup(self, req):
        """POST /api/backup {media: bool, history: bool} -> a .zip of the library: pages, folders, pins and
        the installed add-ons, with pictures/videos and page history when asked. Never the sign-in account."""
        pages = 0
        buf = tempfile.TemporaryFile()           # on disk: with pictures a backup can be GBs
        with buf:
            # The zip is made with LOCK held (a consistent copy) and sent after it is released, so a slow
            # download never stops other tabs from saving.
            # strict_timestamps=False: a file dated before 1980 (copied with its old date) gets 1980, not an error
            with LOCK, zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED, strict_timestamps=False) as z:
                for p in live_docs():
                    z.write(p, f"docs/{p.name}")
                    pages += 1
                for f in ("groups.json", "pins.json", "extensions.json"):
                    if (DATA / f).is_file():
                        z.write(DATA / f, f)
                if req.get("media") is not False:
                    for p in sorted((DATA / "media").iterdir()):
                        if p.is_file() and not p.name.startswith("."):
                            z.write(p, f"media/{p.name}", zipfile.ZIP_STORED)   # pictures are compressed already
                if req.get("history") is True:
                    for d in sorted((DATA / "history").iterdir()):
                        if d.is_dir() and valid_name(d.name):
                            for p in sorted(d.glob("*.verso")):
                                z.write(p, f"history/{d.name}/{p.name}")
                z.writestr("verso-backup.json", json.dumps({"verso_backup": 1, "made": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "pages": pages}))
            size = buf.seek(0, os.SEEK_END)
            buf.seek(0)
            name = f"verso-backup-{time.strftime('%Y-%m-%d')}.zip"
            self.send_response(200)
            for k, v in (("Content-Type", "application/zip"), ("Content-Length", str(size)), ("X-Content-Type-Options", "nosniff"),
                         ("Referrer-Policy", "no-referrer"), ("Cache-Control", "no-cache"),
                         ("Content-Disposition", f'attachment; filename="{name}"')):
                self.send_header(k, v)
            self.end_headers()
            shutil.copyfileobj(buf, self.wfile, 1 << 20)

    def restore(self, data):  # data: a seekable file (or bytes)
        """POST /api/backup/restore (body: a backup .zip). Nothing in the library is overwritten or deleted:
        pages that are missing come back (in their folders, pinned if they were); a page that exists with other
        text keeps its text, and the backup's text goes into its History (reason "backup"); missing pictures and
        videos come back; folders are added. Returns what happened."""
        try:
            z = zipfile.ZipFile(io.BytesIO(data) if isinstance(data, bytes) else data)
            infos = z.infolist()
        except (zipfile.BadZipFile, ValueError, OSError, EOFError):
            return self.error(400, "This is not a Verso backup (.zip) file.")
        names = {i.filename for i in infos}
        if "verso-backup.json" not in names:
            return self.error(400, "This .zip is not a Verso backup: it has no verso-backup.json.")
        if len(infos) > 100_000 or sum(i.file_size for i in infos) > MAX_RESTORE:
            return self.error(400, "This backup is too large to restore here.")
        def read(info, limit):
            """The member's bytes; ValueError when it is too large or damaged (bad CRC, broken data, encrypted)."""
            if info.file_size > limit:
                raise ValueError("too large")
            try:
                with z.open(info) as f:
                    out = f.read(limit + 1)
            except (zipfile.BadZipFile, zlib.error, RuntimeError, EOFError, OSError, NotImplementedError) as e:
                raise ValueError("damaged") from e
            if len(out) > limit:
                raise ValueError("too large")
            return out
        # Names are one page whatever their case (copy, rename and the Bin work that way): "lab notes" in a
        # backup is the library's "Lab notes".
        live = {p.stem.lower(): p.stem for p in live_docs()}
        def json_member(n):
            try:
                v = json.loads(read(z.getinfo(n), 5_000_000)) if n in names else {}
                return v if isinstance(v, dict) else {}
            except (ValueError, KeyError):
                return {}
        added, kept, same, media, skipped = [], [], 0, 0, []
        for info in infos:
            n = info.filename
            if info.is_dir():
                continue
            if n.startswith("docs/") and n.endswith(".verso") and n.count("/") == 1:
                name = n[5:-6]
                if not valid_name(name):
                    skipped.append(n); continue
                try:
                    text = read(info, MAX_DOC)
                    text.decode("utf-8")
                except (ValueError, UnicodeDecodeError):
                    skipped.append(n); continue
                if name.lower() not in live:
                    write_atomic(doc_path(name), text)
                    live[name.lower()] = name
                    added.append(name)
                else:
                    name = live[name.lower()]
                    if doc_path(name).read_bytes() == text:
                        same += 1
                    else:
                        snapshot(name, text, "backup")
                        kept.append(name)
            elif n.startswith("media/") and n.count("/") == 1:
                fname = n[6:]
                if not MEDIA_FILE_RE.match(fname) or os.path.splitext(fname)[1].lower() not in MEDIA_EXT:
                    skipped.append(n); continue
                if (DATA / "media" / fname).exists():
                    continue        # pages point at media by name: an existing file stays as it is
                try:
                    (DATA / "media" / fname).write_bytes(read(info, MAX_MEDIA))
                    media += 1
                except ValueError:
                    skipped.append(n)
            elif n.startswith("history/") or n in ("groups.json", "pins.json", "extensions.json", "verso-backup.json"):
                continue
            else:
                skipped.append(n)
        # page history (only in backups made with "Page history" ticked): earlier versions of every page the library
        # now has. A version id that is already there is left alone; each page keeps at most MAX_VERSIONS.
        history, grew = 0, set()
        for info in infos:
            n = info.filename
            if info.is_dir() or not n.startswith("history/"):
                continue
            parts = n.split("/")
            if len(parts) != 3 or not parts[2].endswith(".verso"):
                skipped.append(n); continue
            name, vid = parts[1], parts[2][:-6]
            if not valid_name(name) or not VERSION_RE.match(vid):
                skipped.append(n); continue
            if name.lower() not in live:
                continue        # history of a page in neither the library nor the backup (e.g. one in the Bin)
            name = live[name.lower()]
            target = hist_dir(name) / f"{vid}.verso"
            if target.exists():
                continue
            try:
                text = read(info, MAX_DOC)
                text.decode("utf-8")
            except (ValueError, UnicodeDecodeError):
                skipped.append(n); continue
            target.parent.mkdir(parents=True, exist_ok=True)
            write_atomic(target, text)
            history += 1
            grew.add(name)
        for name in grew:
            for old in list_versions(name)[MAX_VERSIONS:]:
                (hist_dir(name) / f"{old['id']}.verso").unlink(missing_ok=True)
        # folders: every folder of the backup, and the restored pages back in theirs
        bg = json_member("groups.json")
        g = load_groups()
        for x in bg.get("groups", []) if isinstance(bg.get("groups"), list) else []:
            if valid_group(x):
                add_group(g, x)
        bdocs = bg.get("docs") if isinstance(bg.get("docs"), dict) else {}
        for name in added:
            want = bdocs.get(name)
            if isinstance(want, str) and valid_group(want):
                g["docs"][name] = add_group(g, want)
        save_groups(g)
        bp = json_member("pins.json").get("pinned")
        if isinstance(bp, list):
            save_pins(load_pins() + [n for n in bp if n in added])
        return self.json(200, {"ok": True, "added": added, "kept": kept, "same": same, "media": media,
                                "history": history, "skipped": skipped[:50]})

    def copy_docs(self, req):
        """POST /api/copy {names: [...]}: each page becomes "Name (copy)" (then "(copy 2)"...),
        in the same folder. Returns the new names in order."""
        names = req.get("names")
        if not isinstance(names, list) or not names or len(names) > 500 or not all(isinstance(n, str) and valid_name(n) for n in names):
            return self.error(400, "bad names")
        missing = [n for n in names if not doc_path(n).exists()]
        if missing:
            return self.error(404, "no such document: " + missing[0])
        g = load_groups()
        taken = {p.stem.lower() for p in (DATA / "docs").glob("*.verso")}
        made = []
        for n in names:
            base, k = n[:88].rstrip(" ."), 1
            new = f"{base} (copy)"
            while new.lower() in taken:
                k += 1
                new = f"{base} (copy {k})"
            taken.add(new.lower())
            write_atomic(doc_path(new), doc_path(n).read_bytes())
            if n in g["docs"]:
                g["docs"][new] = g["docs"][n]
            made.append(new)
        save_groups(g)
        return self.json(200, {"ok": True, "names": made})

    def groups_post(self, req, path):
        """POST /api/groups {action: create|rename|delete, name, to} and /api/move {names: [...], group}.
        Names are folder paths ("Work/Projects"). Rename also moves a folder (to = its new path), with
        everything inside it. Removing a folder keeps its pages and folders: they move up one level."""
        g = load_groups()
        if path == "/api/move":
            names, group = req.get("names"), str(req.get("group") or "").strip()
            if not isinstance(names, list) or not names or not all(isinstance(n, str) and valid_name(n) for n in names):
                return self.error(400, "bad names")
            missing = [n for n in names if not doc_path(n).exists()]
            if missing:
                return self.error(404, "no such document: " + missing[0])
            if group:
                if not valid_group(group):
                    return self.error(400, "bad group name")
                group = add_group(g, group)
            for n in names:
                if group:
                    g["docs"][n] = group
                else:
                    g["docs"].pop(n, None)
            save_groups(g)
            return self.json(200, {"ok": True, "group": group})
        action, name = req.get("action"), str(req.get("name") or "").strip()
        if not valid_group(name):
            return self.error(400, "bad group name")
        have = find_group(g, name)
        if action == "create":
            name = add_group(g, name)
        elif action == "rename":
            to = str(req.get("to") or "").strip()
            if not have:
                return self.error(404, "no such group")
            if not valid_group(to):
                return self.error(400, "bad group name")
            if to.lower().startswith(have.lower() + "/"):
                return self.error(400, "a folder cannot go inside itself")
            clash = find_group(g, to)
            if clash and clash != have:
                return self.error(409, "a group with that name exists")
            if len(to.split("/")) + max(x.count("/") - have.count("/") for x in g["groups"] if under(x, have)) > MAX_FOLDER_DEPTH:
                return self.error(400, f"folders go at most {MAX_FOLDER_DEPTH} deep")
            parent = to.rpartition("/")[0]
            if parent:   # the new place's own spelling, so "work/x" lands in the existing "Work"
                to = add_group(g, parent) + "/" + to.rpartition("/")[2]
            moved = lambda x: to + x[len(have):] if under(x, have) else x
            g = tidy_groups([moved(x) for x in g["groups"]], {k: moved(v) for k, v in g["docs"].items()})
            name = to
        elif action == "delete":
            if not have:
                return self.error(404, "no such group")
            parent = have.rpartition("/")[0]
            up = lambda x: x if not under(x, have) else parent if x == have else (parent + "/" if parent else "") + x[len(have) + 1:]
            g = tidy_groups([up(x) for x in g["groups"] if x != have], {k: up(v) for k, v in g["docs"].items()})
            name = parent
        else:
            return self.error(400, "unknown action")
        save_groups(g)
        return self.json(200, {"ok": True, "group": name})

    def extensions_post(self, req):
        """POST /api/extensions {action: install|remove, id}: add or remove a Store add-on.
        Answers with the add-on's manifest (and the whole list), so the editor can load it at once."""
        action, ext = req.get("action"), req.get("id")
        if action not in ("install", "remove") or not isinstance(ext, str) or not EXT_ID_RE.match(ext):
            return self.error(400, "bad request")
        m = catalog().get(ext)
        if ext == auth.EXT_ID and action == "remove" and AUTH.has_account():
            # removing sign-in unlocks everything: only with the password (auth.py a_remove does the rest)
            a = AUTH.load()
            if not self.password_ok(a, req):
                return
            AUTH.reset()
            uninstall_signin()
            auth.log("sign-in removed (from Extensions)")
            return self.send(200, json.dumps({"ok": True, "extension": m, "extensions": extension_list()}), headers=self.cookie(None))
        x = load_installed()          # (do_POST holds LOCK)
        if action == "install":
            if not m:
                return self.error(404, "no such add-on")
            x["installed"][ext] = {"version": m.get("version", ""), "at": int(time.time())}
        else:
            x["installed"].pop(ext, None)
        save_installed(x)
        return self.json(200, {"ok": True, "extension": m, "extensions": extension_list()})

    def trash_post(self, req):
        """POST /api/trash {action: restore|purge, ids: [...]} or {action: empty}.
        Restore puts a page back under its old name (or "Name (restored)" if that is taken) and in its
        old folder (made again if it was removed); a file goes back to media/ under its old name."""
        action = req.get("action")
        items = {it["id"]: it for it in trash_items()}
        if action == "empty":
            ids = list(items)
        else:
            ids = req.get("ids")
            if not isinstance(ids, list) or not ids or not all(isinstance(i, str) for i in ids):
                return self.error(400, "bad ids")
            missing = [i for i in ids if i not in items]
            if missing:
                return self.error(404, "not in the bin: " + missing[0])
        idx = load_trash_index()
        if action == "restore":
            files = [items[i]["name"] for i in ids if items[i]["kind"] == "file"]
            clash = next((f for f in files if (DATA / "media" / f).exists() or files.count(f) > 1), None)
            if clash:   # checked before anything moves, so a refused restore changes nothing
                return self.error(409, f"a file called {clash} already exists")
            g, taken, done = load_groups(), {p.stem.lower() for p in (DATA / "docs").glob("*.verso")}, []
            for i in ids:
                it = items[i]
                if it["kind"] == "file":
                    os.replace(DATA / "trash" / i, DATA / "media" / it["name"])
                    done.append({"kind": "file", "name": it["name"]})
                    continue
                name = free_name(it["name"] if valid_name(it["name"]) else "Restored page", taken, "restored")
                taken.add(name.lower())
                os.replace(DATA / "trash" / i, doc_path(name))
                group = it.get("group") or ""
                if group and valid_group(group):
                    group = add_group(g, group)
                    g["docs"][name] = group
                done.append({"kind": "page", "name": name, "group": group})
            save_groups(g)
            save_trash_index(idx)
            return self.json(200, {"ok": True, "restored": done})
        if action in ("purge", "empty"):
            for i in ids:
                (DATA / "trash" / i).unlink(missing_ok=True)
            # a page's versions go with it, unless a live page or another binned page has its name
            left = {it["name"].casefold() for it in trash_items() if it["kind"] == "page"}
            left |= {p.stem.casefold() for p in (DATA / "docs").glob("*.verso")}
            for i in ids:
                it = items[i]
                if it["kind"] == "page" and it["name"].casefold() not in left and valid_name(it["name"]):
                    shutil.rmtree(hist_dir(it["name"]), ignore_errors=True)
            save_trash_index(idx)
            return self.json(200, {"ok": True, "purged": len(ids)})
        return self.error(400, "unknown action")

    def replace(self, req):
        """POST /api/replace {find, replace, case, word, dry}: replace in every page.
        dry: just count. Otherwise each changed page gets a "replace" version first.
        `names` limits it to those pages; `skip` leaves pages out (the open page, replaced in the editor)."""
        find, repl = req.get("find"), req.get("replace", "")
        if not isinstance(find, str) or not find or not isinstance(repl, str) or len(find) > 1000 or len(repl) > 10000:
            return self.error(400, "bad find / replace")
        rx = find_pattern(find, bool(req.get("case")), bool(req.get("word")))
        only, skip = req.get("names"), set(req.get("skip") or [])
        out = []
        for p in live_docs():
            if (isinstance(only, list) and p.stem not in only) or p.stem in skip:
                continue
            text = p.read_text("utf-8")
            new, n = rx.subn(lambda m: repl, text)
            if not n:
                continue
            item = {"name": p.stem, "count": n}
            if not req.get("dry"):
                snapshot(p.stem, text.encode(), "replace")
                write_atomic(p, new.encode())
                item["version"] = version_of(p)
            out.append(item)
        return self.json(200, {"ok": True, "pages": out, "total": sum(i["count"] for i in out)})

    def media_clean(self, req):
        """POST /api/media/clean {names: [...]}: move these uploads to the bin, if still unused."""
        names = req.get("names")
        if not isinstance(names, list) or not names or not all(isinstance(n, str) for n in names):
            return self.error(400, "bad names")
        unused = {f["name"] for f in unused_media()}
        idx, moved = load_trash_index(), []
        for n in names:
            if n not in unused or "/" in n or n.startswith("."):
                continue
            dest, k = DATA / "trash" / "media" / n, 2
            stem, ext = os.path.splitext(n)
            while dest.exists():
                dest, k = DATA / "trash" / "media" / f"{stem} ({k}){ext}", k + 1
            os.replace(DATA / "media" / n, dest)
            idx["media/" + dest.name] = {"name": n, "deleted": time.time()}
            moved.append(n)
        save_trash_index(idx)
        return self.json(200, {"ok": True, "moved": moved})


def reset_signin():
    """`python3 server.py reset-signin`: forgot the password or lost the phone. Removes the sign-in
    account and the add-on (anyone who can run this can read the files anyway). Pages stay."""
    had = AUTH.has_account()
    AUTH.reset()
    uninstall_signin()
    print("Sign-in removed: Verso opens without a password. Install Sign in again from Extensions to set it up anew."
          if had else "There was no sign-in account. Verso opens without a password.")


def main():
    if sys.argv[1:] == ["reset-signin"]:
        return reset_signin()
    migrate_legacy()
    dirs()
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    shown = 'localhost' if HOST in ('127.0.0.1', '0.0.0.0') else HOST  # nosec B104 - only the log text; the bind is HOST (127.0.0.1 unless VERSO_HOST says otherwise)
    print(f"Verso on http://{shown}:{PORT}  data: {DATA}", flush=True)
    # In the container this is PID 1, which gets no default SIGTERM action: without a handler
    # `podman stop` waits out its timeout and then SIGKILLs, possibly in the middle of a save.
    def on_term(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, on_term)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()

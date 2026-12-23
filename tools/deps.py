#!/usr/bin/env python3
"""Keep everything Verso takes from others up to date: Electron and the installer tools (desktop/), the sign-in
packages (requirements.txt), PDF.js (extensions/draw/vendor/pdfjs) and the images the web app is built on (Containerfile).
Whisper (extensions/voice) has to be built, so it is only looked at: a person hears about it when it gets old.

  tools/deps.py check             what is behind, changes nothing
  tools/deps.py update            write the newer versions into those files; run the tests afterwards
  tools/deps.py release WHAT      after an update that changes nothing else: the next version number (2.9.1 -> 2.9.2) and its changelog
                                  entry; WHAT = the lines `update` printed
  tools/deps.py proof OLD NEW     is NEW (a folder with Verso) exactly OLD with newer libraries, and perhaps such a version? Prints the files
                                  that hold nothing but public library data; exit 1 and the reason when anything else changed
  tools/deps.py electron FOLDER   unpack the Electron that desktop/package-lock.json names (checked), for tests without npm

Rules: only versions that have been out for 3 days (a bad release is usually pulled by then), never a new major version of
Electron, the installer tools or PDF.js (those can change how Verso works: do them by hand), and every download is checked
against the hash its registry gives. What needs a person is printed as a line that starts with "BY HAND". Standard library only.
"""
import base64
import datetime
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIN_AGE = datetime.timedelta(days=3)
MAX_BYTES = 400 * 1024 * 1024
NPM, PYPI, HUB = "https://registry.npmjs.org", "https://pypi.org/pypi", "https://registry-1.docker.io/v2"
PDFJS = "extensions/draw/vendor/pdfjs"
WHISPER, WHISPER_AGE = "extensions/voice/README.txt", datetime.timedelta(days=120)
# where each PDF.js file comes from in the npm package; a folder ends in /
PDFJS_FILES = {
    "LICENSE": "LICENSE", "pdf.min.js": "legacy/build/pdf.min.mjs", "pdf.worker.min.js": "legacy/build/pdf.worker.min.mjs",
    "openjpeg_nowasm_fallback.js": "wasm/openjpeg_nowasm_fallback.js", "jbig2_nowasm_fallback.js": "wasm/jbig2_nowasm_fallback.js",
    "LICENSE_JBIG2": "wasm/LICENSE_JBIG2", "LICENSE_OPENJPEG": "wasm/LICENSE_OPENJPEG",
    "LICENSE_PDFJS_JBIG2": "wasm/LICENSE_PDFJS_JBIG2", "LICENSE_PDFJS_OPENJPEG": "wasm/LICENSE_PDFJS_OPENJPEG",
    "cmaps/": "cmaps/", "fonts/": "standard_fonts/", "icc/": "iccs/",
}


def get(url, headers=None, method="GET"):
    """The body and headers of an https address; tried three times, because one hiccup should not stop the week's update."""
    if not url.startswith("https://"):
        raise SystemExit(f"not an https address: {url}")
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "verso-deps", **(headers or {})}, method=method)
            with urllib.request.urlopen(req, timeout=60) as r:  # nosec B310 (https only, checked above)
                body = r.read(MAX_BYTES + 1)
                if len(body) > MAX_BYTES:
                    raise SystemExit(f"too big: {url}")
                return body, r.headers
        except urllib.error.HTTPError as e:
            if e.code < 500 and e.code != 429 or attempt == 2:
                raise
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            if attempt == 2:
                raise
        time.sleep(3 * (attempt + 1))


def get_json(url, headers=None):
    return json.loads(get(url, headers)[0])


def number(v):
    """'45.8.2' as (45, 8, 2); None for anything with letters in it (alpha, beta, rc)."""
    return tuple(int(x) for x in v.split(".")) if re.fullmatch(r"\d+(\.\d+)*", v) else None


def old_enough(when, now):
    return now - datetime.datetime.fromisoformat(when.replace("Z", "+00:00")) >= MIN_AGE


def newest(have, published, now, same_major=True):
    """The highest version out for MIN_AGE, or `have` when nothing newer is. published: {version: time}."""
    best = number(have)
    for v, when in published.items():
        n = number(v)
        if n and n > best and (not same_major or n[0] == number(have)[0]) and old_enough(when, now):
            best = n
            have = v
    return have


def npm_info(name):
    d = get_json(f"{NPM}/{name}")
    return d, {v: d["time"][v] for v, x in d["versions"].items() if v in d["time"] and not x.get("deprecated")}


def npm_package(name, version, integrity=None):
    """The files of an npm package, checked against its sha512. {path: bytes}"""
    dist = get_json(f"{NPM}/{name}/{version}")["dist"]
    want = integrity or dist["integrity"]
    body = get(dist["tarball"])[0]
    if "sha512-" + base64.b64encode(hashlib.sha512(body).digest()).decode() != want:
        raise SystemExit(f"{name} {version}: the download is not what the registry says it is")
    out = {}
    with tarfile.open(fileobj=io.BytesIO(body), mode="r:gz") as t:
        for m in t:
            if m.isfile():
                out[m.name.partition("/")[2]] = t.extractfile(m).read()
    return out, want


# ------------------------------------------------------------------------------- each kind of dependency
def desktop(root, now, write):
    """Electron, the installer tools and everything they bring along (package-lock.json)."""
    pkg = root / "desktop/package.json"
    text, said = pkg.read_text(), []
    for name in ("electron", "electron-builder"):
        have = json.loads(text)["devDependencies"][name]
        info, published = npm_info(name)
        to = newest(have, published, now)
        latest = number(info["dist-tags"]["latest"])
        if latest and latest[0] - number(have)[0] >= 2:
            said.append(f"BY HAND: {name} {have} gets old, {info['dist-tags']['latest']} is out (a new major version)")
        if to != have:
            said.append(f"{name} {have} -> {to}")
            text = text.replace(f'"{name}": "{have}"', f'"{name}": "{to}"')
    lock = root / "desktop/package-lock.json"
    with tempfile.TemporaryDirectory() as d:          # npm works on a copy, and only on the two files
        d = Path(d)
        (d / "app").mkdir()
        (d / "app/package.json").write_text(text)
        shutil.copy(lock, d / "app/package-lock.json")
        npm = npm_command(d, now)
        env = {**os.environ, "HOME": str(d), "npm_config_cache": str(d / "cache"), "npm_config_update_notifier": "false"}
        quiet = ["--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"]
        before = "--before=" + (now - MIN_AGE).isoformat()
        fresh = lock.read_text()
        for step in ("install", "update"):            # the versions named above; then what they bring along
            r = subprocess.run([*npm, step, *quiet, before], cwd=d / "app", env=env, capture_output=True, text=True, timeout=600)
            if r.returncode:
                raise SystemExit(f"npm {step} failed:\n{(r.stderr or r.stdout)[-2000:]}")
            result = (d / "app/package-lock.json").read_text()
            if step == "update" and went_back(fresh, result):       # a fix taken by hand is younger than 3 days: leave it
                (d / "app/package-lock.json").write_text(fresh)
            else:
                fresh = result
        r = subprocess.run([*npm, "audit", "--json", "--package-lock-only"], cwd=d / "app", env=env, capture_output=True, text=True, timeout=300)
        report = json.loads(r.stdout or "{}")
        if "vulnerabilities" not in report:
            raise SystemExit("npm audit gave no answer")
        for name, v in sorted(report["vulnerabilities"].items()):
            if any(isinstance(x, dict) for x in v["via"]):
                said.append(f"BY HAND: {name} has a known security hole ({v['severity']}) and no newer version fits; see \"overrides\" in desktop/package.json")
    was, new = versions(lock.read_text()), versions(fresh)
    moved = [k for k in new if was.get(k) != new[k] and k not in ("node_modules/electron", "node_modules/electron-builder")]
    if moved:
        said.append(f"{len(moved)} smaller packages of the installer tools")
    if write:
        pkg.write_text(text)
        lock.write_text(fresh)
    return said


def versions(lock):
    return {k: v.get("version") for k, v in json.loads(lock)["packages"].items() if k}


def went_back(was, new):
    """Is any package older in `new` than it was?"""
    a, b = versions(was), versions(new)
    return any(number(b[k] or "") and number(a.get(k) or "") and number(b[k]) < number(a[k]) for k in b)


def npm_command(folder, now):
    """npm: the one that is installed, else a copy for this run (the CI image has only node)."""
    if shutil.which("npm"):
        return ["npm"]
    info, published = npm_info("npm")
    files, _ = npm_package("npm", newest("11.0.0", published, now))
    for name, data in files.items():
        to = (folder / "npm" / name).resolve()
        if not to.is_relative_to(folder.resolve()):
            raise SystemExit(f"npm: a file outside its folder: {name}")
        to.parent.mkdir(parents=True, exist_ok=True)
        to.write_bytes(data)
    return ["node", str(folder / "npm/bin/npm-cli.js")]


def wheel(files):
    """The one file the container installs: for Python 3.13 on 64-bit Intel Linux, or for any Python."""
    for want in (r"-(cp313-cp313|cp3\d+-abi3)-manylinux[\w.]*_x86_64\.whl$", r"-py3-none-any\.whl$"):
        ok = [f for f in files if re.search(want, f["filename"]) and not f["yanked"]]
        if ok:      # several: the one for the newest system libraries the image has (glibc 2.41)
            return max(ok, key=lambda f: [int(x) for x in re.findall(r"manylinux_2_(\d+)", f["filename"]) if int(x) <= 41] or [0])
    return None


def python_packages(root, now, write):
    path, said = root / "requirements.txt", []
    text = path.read_text()
    for name, have, digest in re.findall(r"^([\w-]+)==(\S+) --hash=sha256:([0-9a-f]{64})$", text, re.M):
        releases = get_json(f"{PYPI}/{name}/json")["releases"]
        published = {v: f[0]["upload_time_iso_8601"] for v, f in releases.items() if f and wheel(f)}
        to = newest(have, published, now, same_major=False)
        if to != have:
            said.append(f"{name} {have} -> {to}")
            text = text.replace(f"{name}=={have} --hash=sha256:{digest}", f"{name}=={to} --hash=sha256:{wheel(releases[to])['digests']['sha256']}")
    if said:      # do they fit together? pip refuses a set where one needs a version that is not in the list
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "requirements.txt").write_text(text)
            r = subprocess.run([sys.executable, "-m", "pip", "download", "-q", "--disable-pip-version-check", "--require-hashes", "--only-binary=:all:",
                                "--python-version", "3.13", "--implementation", "cp", "--abi", "cp313", "--abi", "abi3", "--abi", "none",
                                *(x for n in range(41, 16, -1) for x in ("--platform", f"manylinux_2_{n}_x86_64")), "--platform", "manylinux2014_x86_64",
                                "-d", d, "-r", f"{d}/requirements.txt"], capture_output=True, text=True, timeout=300)
            if r.returncode:
                return [f"BY HAND: the newer sign-in packages do not fit together ({', '.join(said)}): {r.stderr.strip()[-300:]}"]
    if write:
        path.write_text(text)
    return said


def pdfjs(root, now, write):
    readme = root / PDFJS / "README.txt"
    text = readme.read_text()
    have, digest = re.search(r"pdfjs-dist (\S+)", text)[1], re.search(r"sha512\s+(\S+)", text)[1]
    to = newest(have, npm_info("pdfjs-dist")[1], now)
    if to == have:
        return []
    files, integrity = npm_package("pdfjs-dist", to)
    new = pdfjs_files(files)
    if not new:
        return [f"BY HAND: PDF.js {to} is out, but its files have other names now"]
    if write:
        folder = root / PDFJS
        for old in [p for p in folder.rglob("*") if p.is_file() and p != readme]:
            old.unlink()
        for name, data in new.items():
            (folder / name).parent.mkdir(exist_ok=True)
            (folder / name).write_bytes(data)
        readme.write_text(text.replace(have, to).replace(digest, integrity.removeprefix("sha512-")))
    return [f"PDF.js {have} -> {to}"]


def pdfjs_files(files):
    """The files Verso keeps, from the whole package; None when one is missing."""
    out = {}
    for to, frm in PDFJS_FILES.items():
        if to.endswith("/"):
            some = {to + n.removeprefix(frm): d for n, d in files.items() if n.startswith(frm) and re.fullmatch(r"[\w.-]+", n.removeprefix(frm))}
            if not some:
                return None
            out.update(some)
        elif frm in files:
            out[to] = files[frm]
        else:
            return None
    return out


def whisper(root, now, _write):
    """Voice's speech engine: Verso builds it from source (tools/voice/build.sh), so a newer one is a person's work, now and then."""
    have, day = re.search(r"whisper\.cpp v([\d.]+) \((\d{4}-\d\d-\d\d)", (root / WHISPER).read_text()).groups()
    if now - datetime.datetime.fromisoformat(day + "T00:00:00+00:00") < WHISPER_AGE:
        return []
    try:
        to = get_json("https://api.github.com/repos/ggml-org/whisper.cpp/releases/latest")["tag_name"].removeprefix("v")
    except (OSError, ValueError, KeyError) as e:        # only a question: it must not hold up the updates of the others
        return [f"BY HAND: could not look for a newer speech engine (whisper.cpp): {e}"]
    if not number(to) or number(to) <= number(have):
        return []
    return [f"BY HAND: Voice's speech engine whisper.cpp {have} gets old, {to} is out (extensions/voice/README.txt says how)"]


def images(root, now, write):
    """The images in Containerfile, pinned by digest: a new digest is the same version with its security fixes."""
    path, said = root / "Containerfile", []
    text = path.read_text()
    for repo, tag, have in re.findall(r"docker\.io/(library/[\w-]+):([\w.-]+)@(sha256:[0-9a-f]{64})", text):
        token = get_json(f"https://auth.docker.io/token?service=registry.docker.io&scope=repository:{repo}:pull")["token"]
        kinds = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json"
        to = get(f"{HUB}/{repo}/manifests/{tag}", {"Authorization": f"Bearer {token}", "Accept": kinds}, "HEAD")[1]["Docker-Content-Digest"]
        if not re.fullmatch(r"sha256:[0-9a-f]{64}", to or ""):
            raise SystemExit(f"{repo}:{tag}: no digest")
        if to != have:
            said.append(f"system image {repo.removeprefix('library/')}:{tag}")
            text = text.replace(have, to)
    if write:
        path.write_text(text)
    return said


# ------------------------------------------------------------------------------- a version with only newer libraries
def release(root, said, today):
    """Raise the last part of the version everywhere it stands, and say in the changelog what is newer. Returns the version."""
    pkg = root / "desktop/package.json"
    have = json.loads(pkg.read_text())["version"]
    major, minor, patch = number(have)
    to = f"{major}.{minor}.{patch + 1}"
    for name, times in (("desktop/package.json", 1), ("desktop/package-lock.json", 2)):
        text = (root / name).read_text()
        (root / name).write_text(text.replace(f'"version": "{have}"', f'"version": "{to}"', times))
    page, log = root / "static/index.html", root / "CHANGELOG.md"
    page.write_text(page.read_text().replace(VERSION_META % have, VERSION_META % to))
    what = "; ".join(x.replace(" -> ", " to ") for x in said if x.strip() and not x.startswith("BY HAND")) or "smaller packages"
    text = log.read_text()
    at = text.index("\n## ") + 1
    log.write_text(f"{text[:at]}## {to} - {today}\n\n- Security and upkeep: newer versions of the libraries Verso is built on ({what}). "
                   f"They passed all of Verso's tests. Verso itself did not change.\n\n{text[at:]}")
    return to


VERSION_META = '<meta name="verso-version" content="%s">'


def proof(old, new):
    """Raises SystemExit unless `new` is `old` with newer libraries, with the same version or the next one. Returns the files made of public library data only."""
    old, new = Path(old), Path(new)
    def files(root):
        return {p.relative_to(root).as_posix(): p for p in root.rglob("*") if p.is_symlink() or not p.is_dir()}
    a, b = files(old), files(new)
    if any(p.is_symlink() for p in (*a.values(), *b.values())):       # Verso has none; one could point at a private file
        raise SystemExit("there is a link among the files")
    changed = {n for n in {*a, *b} if n not in a or n not in b or a[n].read_bytes() != b[n].read_bytes()}
    texts = {n: (a[n].read_text(), b[n].read_text()) for n in changed if n in a and n in b and not n.startswith(PDFJS + "/")}
    was, now = (json.loads((r / "desktop/package.json").read_text())["version"] for r in (old, new))
    if now != was and number(now) != (*number(was)[:2], number(was)[2] + 1):
        raise SystemExit(f"the version goes from {was} to {now}, not one step up")
    proven = []
    for name in sorted(changed):
        if name.startswith(PDFJS + "/"):
            continue
        if name not in texts:
            raise SystemExit(f"{name} is new or gone")
        x, y = texts[name]
        if name == "Containerfile":
            same, public = masked(r"@sha256:[0-9a-f]{64}", x, y), True
        elif name == "requirements.txt":
            same, public = newer(r"(?m)==([0-9][0-9.]*) --hash=sha256:[0-9a-f]{64}$", x, y, same_major=False), True
        elif name == "desktop/package.json":
            same, public = newer(r'(?<="electron": )"([0-9.]+)"|(?<="electron-builder": )"([0-9.]+)"|(?<="version": )"([0-9.]+)"', x, y), False
        elif name == "desktop/package-lock.json":
            same, public = from_npm(x, y, json.loads((new / "desktop/package.json").read_text())), True
        elif name == "static/index.html":
            same, public = x.replace(VERSION_META % was, VERSION_META % now) == y, False
        elif name == "CHANGELOG.md":        # one entry more, nothing else touched
            at = x.index("\n## ") + 1
            same, public = now != was and y.startswith(f"{x[:at]}## {now} - ") and y.endswith("\n\n" + x[at:]) and y[at:len(y) - len(x) + at].count("\n## ") == 0, False
        else:
            raise SystemExit(f"{name} changed, and that is not a library")
        if not same:
            raise SystemExit(f"{name}: more changed in it than library versions")
        if public:
            proven.append(name)
    if any(n.startswith(PDFJS + "/") for n in changed):
        proven += pdfjs_proof(old / PDFJS, new / PDFJS)
    return proven


def masked(pattern, x, y):
    return re.sub(pattern, "*", x) == re.sub(pattern, "*", y)


def newer(pattern, x, y, same_major=True):
    """The same text but for the versions `pattern` finds, and none of those went back or (same_major) to a new major one."""
    if not masked(pattern, x, y):
        return False
    pairs = [[number(next(g for g in m.groups() if g)) for m in pair] for pair in zip(re.finditer(pattern, x), re.finditer(pattern, y))]
    return all(a and b and b >= a and (not same_major or a[0] == b[0]) for a, b in pairs)


LOCK_FIELDS = {"version", "resolved", "integrity", "dev", "optional", "peer", "devOptional", "license", "dependencies", "optionalDependencies",
               "peerDependencies", "peerDependenciesMeta", "engines", "os", "cpu", "libc", "bin", "funding", "deprecated", "hasInstallScript", "workspaces"}


def from_npm(old, new, pkg):
    """A lock file as npm writes it for this package.json: each package at its own address in the public registry, with nothing
    unknown beside it; and each one that is new has the hash the registry gives for it."""
    old, new = json.loads(old), json.loads(new)
    had, has = old.pop("packages"), new.pop("packages")
    root = has.pop("")
    if {**old, "version": pkg["version"]} != new or root != {**had.pop(""), "version": pkg["version"], "devDependencies": pkg["devDependencies"]}:
        return False
    for path, v in has.items():
        name = path.rpartition("node_modules/")[2]
        if v.keys() - LOCK_FIELDS or v.get("resolved") != f"{NPM}/{name}/-/{name.rpartition('/')[2]}-{v['version']}.tgz":
            return False
        if v.get("integrity") != had.get(path, {}).get("integrity") and v.get("integrity") != get_json(f"{NPM}/{name}/{v['version']}")["dist"]["integrity"]:
            return False
    return True


def pdfjs_proof(old, new):
    """Every file of the PDF.js folder is the one in Mozilla's package, whose hash npm gives."""
    said = r"pdfjs-dist (\S+)", r"sha512\s+(\S+)"
    x, y = (old / "README.txt").read_text(), (new / "README.txt").read_text()
    if not masked(r"pdfjs-dist [0-9.]+|sha512\s+\S{88}", x, y) or not newer(r"pdfjs-dist ([0-9.]+)", *(re.sub(r"sha512\s+\S{88}", "", t) for t in (x, y))):
        raise SystemExit("PDF.js: its README says more than a newer version")
    version, digest = (re.search(p, y)[1] for p in said)
    want = pdfjs_files(npm_package("pdfjs-dist", version, "sha512-" + digest)[0]) or {}       # (stops when the hash is another)
    have = {p.relative_to(new).as_posix(): p.read_bytes() for p in new.rglob("*") if p.is_file() and p.name != "README.txt"}
    if have != want:
        raise SystemExit("PDF.js: a file is not the one in Mozilla's package")
    return [f"{PDFJS}/{n}" for n in sorted([*have, "README.txt"])]


def electron(folder):
    """The Electron of package-lock.json: its npm package (sha512 from the lock file) lists the sha256 of the real download."""
    e = json.loads((ROOT / "desktop/package-lock.json").read_text())["packages"]["node_modules/electron"]
    sums = json.loads(npm_package("electron", e["version"], e["integrity"])[0]["checksums.json"])
    name = f"electron-v{e['version']}-linux-x64.zip"
    body = get(f"https://github.com/electron/electron/releases/download/v{e['version']}/{name}")[0]
    if hashlib.sha256(body).hexdigest() != sums[name]:
        raise SystemExit(f"{name}: the download is not what the package says it is")
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(body)) as z:
        for m in z.infolist():
            to = z.extract(m, folder)
            mode = m.external_attr >> 16
            if mode & 0o111 and not m.is_dir():
                os.chmod(to, 0o755)  # nosec B103 (a program everyone may run)
    print(f"Electron {e['version']} is in {folder}")


def main(argv):
    if len(argv) == 2 and argv[0] == "electron":
        return electron(argv[1])
    if len(argv) == 2 and argv[0] == "release":
        print(release(ROOT, argv[1].splitlines(), datetime.date.today().isoformat()))
        return 0
    if len(argv) == 3 and argv[0] == "proof":
        print("\n".join(proof(argv[1], argv[2])))
        return 0
    if argv not in (["check"], ["update"]):
        print(__doc__.strip())
        return 2
    now, said = datetime.datetime.now(datetime.timezone.utc), []
    for part in (desktop, python_packages, pdfjs, whisper, images):
        said += part(ROOT, now, argv == ["update"])
    print("\n".join(said) if said else "everything is up to date")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

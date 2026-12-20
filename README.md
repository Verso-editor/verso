# Verso

A document editor with its own markup language. You write on the left and see the finished page
on the right. Verso is easier to write than Markdown and does more: callouts, columns, cards, tabs,
steps, tables, diagrams, badges, footnotes and variables. Any page exports as one self-contained
HTML file, a PDF or a Word document.

**[Try it in your browser](https://verso-editor.github.io/verso/)**: nothing to install.

![Typing Verso on the left; the finished page appears on the right as you type](docs/screenshots/demo.gif)

```
title: Release notes
tip: Write like you talk.
    Indented lines belong to the box above them.
```

The app opens the full language guide (`static/guide.verso`) as a read-only playground.

> Built with [Claude Code](https://claude.com/claude-code): the code, tests and docs were written
> with AI, directed by the author.

## Features

- Live preview, in three looks with six typefaces, in light and dark
- Folders, tags, pinned pages, search, backlinks, and a to-do list gathered from every page
- Page history, a Bin, and protection against two edits overwriting each other
- Table editing in a grid, and pasting from web pages or Word that keeps the formatting
- Export to HTML, PDF, Word and Markdown (for Obsidian, GitHub and other Markdown apps); back up the whole
  library to one `.zip`
- Type `/` to insert a block, start pages from templates, and a *Today* page for daily notes
- Import from Obsidian, Notion, Evernote and Markdown, with folders, links and pictures
- Lock a page with a password (it is encrypted before it is saved); share a page with a secret link (web app)
- A phone layout for the web app: read first, a pencil to write, pages slide in from the left, and it can
  be added to the home screen like an app
- Optional add-ons: **Sync** between your devices, an **AI helper**, and **sign-in** with two-step verification

![The Verso app: pages and folders on the left, the Verso text in the middle, the finished page on the right](docs/screenshots/editor.png)

| Manuscript look, dark | Letterpress look, Read view |
|---|---|
| ![The Manuscript look in dark mode](docs/screenshots/dark.png) | ![A table, a diagram and cards in the Letterpress look](docs/screenshots/read.png) |

## Get started

**Web app** (Python 3.8+, standard library only, and Node.js 18+):

```bash
python3 server.py          # then open http://localhost:8470
```

On Windows, type `py` (or `python`) wherever this README says `python3`, for example `py server.py`:
there `python3` only opens the Microsoft Store.

Or in a rootless Podman container (`compose.yaml` keeps the pages in `~/Appdata/verso`):

```bash
mkdir -p ~/Appdata/verso && podman compose up -d --build
```

`bundle.sh` does the same and adds a systemd user unit (`verso.service`) to start it at boot.

**Desktop app** (Electron, in `desktop/`), with tabs, quick open, an outline and templates:

- Linux: download the AppImage (runs on most Linux systems), the `.deb` (Debian, Ubuntu, Mint) or the
  `.rpm` (Fedora, openSUSE) from [Releases](https://github.com/Verso-editor/verso/releases). Or run it
  from this folder with `desktop/install.sh`, or build the installers yourself: `desktop/build-linux.sh`
  puts them in `desktop/dist/` (needs Podman or Docker; the build runs in a container, so nothing else
  has to be installed)
- Windows 10/11, x64 or ARM64: download the installer, the portable `.exe` or the `.zip` from
  [Releases](https://github.com/Verso-editor/verso/releases), or build it yourself:

```bash
cd desktop
npm ci
npm run dist:win           # installer, portable .exe and .zip in desktop/dist/
```

Builds you make yourself aren't code-signed, so SmartScreen warns on first run: choose *More info*,
then *Run anyway*. See the [code signing policy](CODE_SIGNING.md) for the release builds.

## Where your pages live

| | Web app, and desktop app on Linux | Desktop app on Windows |
|---|---|---|
| Pages | `~/Appdata/verso` | `Documents\Verso` |
| Desktop app settings | `~/Appdata/verso-desktop` | `%APPDATA%\Verso` |

In the desktop app, *File > Change library folder…* puts your pages somewhere else, for example on
another drive. Pick a folder that already has Verso pages to open it, or an empty one and choose
*Move my notes there* (everything is copied and checked; the old folder keeps it all as a backup,
except that this device's Sync moves along, so the old folder would pair as a new device) or *Start a
new library there*. If the folder is missing or empty when the app starts (a drive that isn't plugged
in), it asks what to do instead of starting an empty library.
*Ask your notes* (AI) reads the library the AI helper was started with: the helper the desktop app
starts itself follows the app, but one installed on its own (`ai/install.sh`) keeps its folder until you
reinstall it with `VERSO_DATA` set to the new one.

Set `VERSO_DATA` to use another folder; it wins over the desktop app's choice. Start both apps with
the same one to share a library. Pages are plain `.verso` text files, so any backup tool or `git`
works on them.

## Updates

The desktop app can tell you when a new version is out: *Help > Check for updates…* asks GitHub for
the newest release and, if it is newer, shows what changed and a *Download* button that opens the
release page. Tick *Help > Check for updates when Verso starts* to have it look once a day; this is
off until you turn it on, because the check contacts GitHub (which sees your internet address). Verso
never downloads or installs anything by itself.

## AI helper (optional)

Rewrite, write new text (even on a blank page), convert, draw diagrams and ask questions about your notes. It uses your own Claude Code
login or a local OpenAI-compatible model, needs no API key, and stays off until you turn it on in
*AI > AI settings*.

- Windows desktop app: included. It needs Python 3.8+ installed.
- Otherwise: `ai/install.sh` (Linux) or `ai\install.ps1` (Windows) installs it on its own.

## Sync (optional)

Install **Sync** from *Extensions* to keep your pages, folders and pins the same on all your devices,
at home or away, like Syncthing. Pair two devices once: on one, open *Sync* and press *Show a code*;
on the other, type that code. From then on they sync whenever both are on.

- Devices reach each other through a relay, encrypted end to end: the relay passes the data on but
  cannot read it. The standard relay is `relay.versoeditor.co.za`; you can run your own
  (`node sync/relay.js`, or `sync/relay.compose.yaml`). See [docs/relay.md](docs/relay.md).
- If a page was changed on two devices at once, the newer text wins and the other one is kept in the
  page's *History*. A page deleted on one device goes to the *Bin* on the others.
- Pictures, *History* and the *Bin* travel too (big pictures in pieces).
- The web app runs sync on its server, which needs Node.js (the container has it).

## Sign in (optional, web app)

Install **Sign in** from *Extensions* and create your account. Until you sign in, the server shows
nothing but the sign-in page. You can add a second step: an authenticator app, a code by email, or a
passkey, with backup codes. Repeated wrong tries lock sign-in for a while; how long is set under
*Lockout*.

Passkeys and QR codes need `pip install -r requirements.txt`. If you're locked out,
`python3 server.py reset-signin` removes the account; your pages are not touched.

## Security

- The server listens on `localhost` only. To run it behind a reverse proxy, set
  `VERSO_HOSTS=your.host.name`.
- The preview runs in a sandboxed frame with scripts turned off.
- An outdated save is refused and kept as a separate version, so nothing is overwritten silently.
- Locked pages are encrypted in the editor (PBKDF2-SHA-256, 600,000 rounds, then AES-256-GCM) before
  they are saved. The password never leaves the editor; a forgotten password can't be recovered.
- A shared page is served on its own, sandboxed (it can't reach the editor or your sign-in), with only
  the pictures it shows. Anyone who has the link can read it: stop sharing to end the link.

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by
[SignPath Foundation](https://signpath.org/). Who builds, reviews and approves the signed Windows
releases, and what the app sends over the network: [CODE_SIGNING.md](CODE_SIGNING.md).

## Tests

```bash
node --test tests/verso.test.js           # the language
node --test tests/core.test.js            # the library core both apps share
python3 -m unittest discover -s tests     # server, sign-in, AI helper
node --test tests/sync.test.js            # sync: a real relay and two libraries
cd desktop && npm test                    # desktop app (the end-to-end test needs Linux)
```

## Fonts

The bundled fonts in `static/fonts/` are under the SIL Open Font License, with their license texts
alongside.

## License

Copyright (c) 2026 Tariq Jenkins

Verso, the web app and the desktop app, is under the
[GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). You can use, change and share it
freely. If you share a changed version, or run one as a service that other people use over a network,
you must make its full source code available under the same license.

Versions up to and including v2.0.0 were released under the MIT License and stay under it.

The app links to its source code (*Source code* under the page list, and *Help* in the desktop app).
If you run a changed version for other people, point that link at your own source: it is set in
`static/index.html` and `desktop/menu.js`.

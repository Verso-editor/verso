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
- Export to HTML, PDF and Word; back up the whole library to one `.zip`
- Optional add-ons: an **AI helper** and **sign-in** with two-step verification

![The Verso app: pages and folders on the left, the Verso text in the middle, the finished page on the right](docs/screenshots/editor.png)

| Manuscript look, dark | Letterpress look, Read view |
|---|---|
| ![The Manuscript look in dark mode](docs/screenshots/dark.png) | ![A table, a diagram and cards in the Letterpress look](docs/screenshots/read.png) |

## Get started

**Web app** (Python 3.8+, standard library only):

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

- Linux: `desktop/install.sh`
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

Set `VERSO_DATA` to use another folder; start both apps with the same one to share a library. Pages are plain `.verso` text files, so any backup tool or
`git` works on them.

## AI helper (optional)

Rewrite, convert, draw diagrams and ask questions about your notes. It uses your own Claude Code
login or a local OpenAI-compatible model, needs no API key, and stays off until you turn it on in
*AI > AI settings*.

- Windows desktop app: included. It needs Python 3.8+ installed.
- Otherwise: `ai/install.sh` (Linux) or `ai\install.ps1` (Windows) installs it on its own.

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

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by
[SignPath Foundation](https://signpath.org/). Who builds, reviews and approves the signed Windows
releases, and what the app sends over the network: [CODE_SIGNING.md](CODE_SIGNING.md).

## Tests

```bash
node --test tests/verso.test.js           # the language
python3 -m unittest discover -s tests     # server, sign-in, AI helper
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

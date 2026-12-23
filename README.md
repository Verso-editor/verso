# Verso

A document editor with its own markup language: easier than Markdown, and it does more. Write on the
left, see the finished page on the right.

**[versoeditor.co.za](https://versoeditor.co.za)** is the website. Or
**[try it in your browser](https://verso-editor.github.io/verso/)**, nothing to install.

![Typing Verso on the left; the finished page appears on the right as you type](docs/screenshots/demo.gif)

```
title: Release notes
tip: Write like you talk.
    Indented lines belong to the box above them.
```

## Features

- **Write**: callouts, columns, cards, tabs, steps, tables, diagrams, footnotes and variables. Type `/` to insert one.
- **Organise**: folders, tags, pins, search, backlinks, templates, daily notes and one list of all your to-dos.
- **Stay safe**: page history, a Bin, password-locked pages and one-file backups.
- **Import** from Obsidian, Notion, Evernote and Markdown. **Export** to HTML, PDF, Word and Markdown.
- **Your style**: three looks, six typefaces, light and dark, and your own keyboard shortcuts.
- **Web app**: sign-in, several people, share links and a phone layout.
- **Optional extensions**: Sync, handwritten notes and drawings (also on a PDF or picture), Voice (you speak, Verso types), and an AI helper.

![The Verso app: pages and folders on the left, the Verso text in the middle, the finished page on the right](docs/screenshots/editor.png)

| Manuscript look, dark | Letterpress look, Read view |
|---|---|
| ![The Manuscript look in dark mode](docs/screenshots/dark.png) | ![A table, a diagram and cards in the Letterpress look](docs/screenshots/read.png) |

![A handwritten note on squared paper: a map with a cabin, a lake and mountains, and the pens, colours and shapes above it](docs/screenshots/handwritten.png)

## Install

### Desktop app

Download it from [Releases](https://github.com/Verso-editor/verso/releases):

- **Windows 10/11**: installer, portable `.exe` or `.zip`, for x64 or ARM64
- **Linux**: AppImage, `.deb` or `.rpm`

If Windows shows a warning the first time, choose *More info*, then *Run anyway*.

### Web app

Needs Python 3.8+ and Node.js 18+. On Windows, type `py` instead of `python3`.

```bash
python3 server.py          # then open http://localhost:8470
```

Or with Podman:

```bash
mkdir -p ~/Appdata/verso && podman compose up -d --build
```

It answers only on `localhost`. Behind a reverse proxy, set `VERSO_HOSTS=your.host.name`.

## Your pages

Pages are plain `.verso` text files, kept in:

- **Linux and the web app**: `~/Appdata/verso`
- **Windows desktop app**: `Documents\Verso`

To use another folder, choose *File > Change library folder…* in the desktop app, or set `VERSO_DATA`.

## Sign-in and people (web app)

Press the round 🔒 button, then *Set up sign-in…*. You can add a second step: an authenticator app, an
email code or a passkey. Passkeys and QR codes need `pip install -r requirements.txt`.

The first account is the owner, who can invite others by email. Everyone gets their own pages and can
share them to read or edit. [How email works](docs/mail.md).

- Whoever runs the server can open the files on its disk. *Lock* a page to encrypt it.
- A forgotten page password can't be recovered.
- *Backup* covers only your own pages. To back up everyone, copy the data folder.
- Owner locked out? Run `python3 server.py reset-password`, or `reset-2fa` for a lost second step.

## Voice (optional)

Talk, and your words are typed into the page. Your voice stays on your device: it is turned into text
there and never sent anywhere. Voice hears which language you speak, and can write it in English.

Install **Voice** from *Extensions*, then choose *New voice note* under **+**. The first time, it asks to
download its speech model (252 MB); after that it needs no internet.

![The Voice window while recording: the time, the sound level and the words so far, with Cancel, Pause and Done](docs/screenshots/voice.png)

## Sync (optional)

Keeps pages the same on your devices. Install **Sync** from *Extensions*, pair two devices with a code,
then choose what to sync. Nothing is sent before you choose.

Data is encrypted end to end and passes through a relay that can't read it. You can
[run your own relay](docs/relay.md). If two devices change the same page, the newer text wins and the
other is kept in *History*.

## AI helper (optional)

Rewrites, writes, converts, draws diagrams and answers questions about your notes. It uses your own
Claude Code login or a local model, with no API key, and is off until you turn it on.

Install **AI** from *Extensions*. The downloaded desktop app includes the helper, but needs Python
3.8+. For the web app, run `ai/install.sh` (Linux) or `ai\install.ps1` (Windows) on the computer you
browse from.

## Development

```bash
desktop/install.sh                        # install the desktop app from source (Linux)
desktop/build-linux.sh                    # build the Linux installers (needs Podman or Docker)
python3 tools/deps.py check               # newer versions of the libraries Verso uses (update = take them)
node tools/screenshots.js                 # take the pictures in docs/screenshots again
cd desktop && npm ci && npm run dist:win  # build the Windows files (on Windows)
```

```bash
for t in tests/*.test.js; do node --test "$t"; done   # language, core and sync
python3 -m unittest discover -s tests                 # server, sign-in and AI helper
cd desktop && npm test                                # desktop app
```

Verso's code, tests and docs are written with [Claude Code](https://claude.com/claude-code), directed
by the author.

## License

Copyright (c) 2026 Tariq Jenkins. [AGPL-3.0-only](LICENSE): use, change and share it freely. If you share
a changed version or run one for others, you must publish its source; set your source link in
`static/index.html` and `desktop/menu.js`.

Versions up to 2.0.0 are under the MIT License. Bundled fonts are under the SIL Open Font License.

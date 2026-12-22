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
- Several people on one web app, each with their own pages, with permissions, groups and shared pages
- A phone layout for the web app: read first, a pencil to write, pages slide in from the left, and it can
  be added to the home screen like an app
- Sign-in for the web app, with two-step verification and *Forgot password?*
- Optional extensions: **Sync** (you choose what goes to which device) and an **AI helper**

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
login or a local OpenAI-compatible model, needs no API key, and stays off until you turn it on: install
*AI* from *Extensions*, press *AI* in the top bar and follow the one button it shows. A web app on another
address (e.g. your own server) asks once to be connected to the AI on the computer you are using. It can then rewrite, write, convert and draw, but not
use *Ask your notes* or change the AI settings: those reach the pages and settings of that computer, so they work only in
Verso on the computer itself.

- Windows desktop app: included. It needs Python 3.8+ installed.
- Otherwise: `ai/install.sh` (Linux) or `ai\install.ps1` (Windows) installs it on its own.

## Sync (optional)

Install **Sync** from *Extensions* to keep pages the same on all your devices, at home or away. Pair two
devices once: on one, open *Sync* and press *Show a code*; on the other, type that code. Then press *Choose…* and
tick the folders and pages that sync with that device, or *Everything*. Nothing is sent before you choose.

- Right-click a page or folder for *Sync with …*. A mark in the page list shows what has arrived (✓) and what is on
  its way. New pages in a synced folder sync too, from both sides.
- Unticking stops the syncing and deletes nothing: both devices keep their copy.
- Devices reach each other through a relay, encrypted end to end: the relay passes the data on but
  cannot read it. The standard relay is `relay.versoeditor.co.za`; you can run your own
  (`node sync/relay.js`, or `sync/relay.compose.yaml`). See [docs/relay.md](docs/relay.md).
- If a page was changed on two devices at once, the newer text wins and the other one is kept in the
  page's *History*. A page deleted on one device goes to the *Bin* on the others.
- Pictures and *History* travel with their page (big pictures in pieces). Pins and the *Bin* sync only between two
  devices that both share everything.
- The web app runs sync on its server, which needs Node.js (the container has it).

## Sign in (web app)

Press the round 🔒 button at the top right, then *Set up sign-in…*, and create your account. From then on, until you sign in, the server shows
nothing but the sign-in page. You can add a second step: an authenticator app, a code by email, or a
passkey, with backup codes. Repeated wrong tries lock sign-in for a while; how long is set under
*Lockout*.

Codes by email need nothing set up: Verso's mail service (`smtp.versoeditor.co.za`) sends them, with
limits so nobody can flood an address. You can use your own mail account instead, or run the service
yourself (`mailer/`). See [docs/mail.md](docs/mail.md).

Passkeys and QR codes need `pip install -r requirements.txt`. If you're locked out,
`python3 server.py reset-signin` removes the account; your pages are not touched.

### Several people

The account you make first is the owner. Under *your name › People and groups* the owner adds people with their
email address; each gets a one-time link by email (7 days), picks a password and has a library of their own in `users/<id>/` in the data
folder. Tick boxes per person or group say who may write, upload, share with others and make public links.
A page is shared with people or groups, to read or to edit, in the *Share* window.

Each person is a **member** or an **admin**. Members manage only their own pages and settings. Admins also manage
people, groups, extensions and the lockout rules. The mail server, Sync, and changing or removing an
admin stay with the owner. An admin can't open someone else's pages.

The links need email to work: your own mail server (Sign-in settings), or Verso's mail service if it knows your
address (see [docs/mail.md](docs/mail.md)). When the email can't go out, Verso shows the link to send yourself.

Verso never shows one person's pages to another, the owner included, unless they are shared. They are plain
files though: whoever runs the server can open them on its disk. For pages that must stay private even then,
use *Lock*, which encrypts a page in the browser. *Backup* covers the pages of the person who makes it; to
back up everyone, copy the whole data folder.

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
node --test tests/sync-choose.test.js     # sync: choosing which pages go to which device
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

# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by
[SignPath Foundation](https://signpath.org/).

## What is signed

The Windows desktop app: `Verso.exe`, the installer (`Verso-Setup-*.exe`) and the portable `.exe`
(`Verso-Portable-*.exe`), for x64 and ARM64, as published on the
[Releases page](https://github.com/Verso-editor/verso/releases). The `.zip` contains the same signed
`Verso.exe`.

Every signed file is built from the source in this repository by GitHub Actions
([`.github/workflows/windows.yml`](.github/workflows/windows.yml)), on GitHub-hosted runners. Nothing
built on a personal computer is signed. The other files in the app folder (Electron's DLLs) are
Electron's own and are not signed by this project.

## Team roles

- Committers and reviewers: [members of the Verso-editor organization](https://github.com/orgs/Verso-editor/people)
- Approvers: [owners of the Verso-editor organization](https://github.com/orgs/Verso-editor/people?query=role%3Aowner)

Changes from anyone outside the team, by pull request, are reviewed by a committer before they are
merged. Each signing request is approved by hand by an approver. Team members use multi-factor
authentication on GitHub and SignPath.

## Privacy

This program will not transfer any information to other networked systems unless specifically
requested by the user or the person installing or operating it.

The optional AI helper is off until you turn it on in *AI > AI settings*. When you use it, the text
you send goes to the engine you chose: your own [Claude Code](https://claude.com/claude-code) login,
under [Anthropic's privacy policy](https://www.anthropic.com/legal/privacy), or a local
OpenAI-compatible model at an address you set.

The optional Sync add-on does nothing until you install it from *Extensions*. Once installed, it
connects to a relay (relay.versoeditor.co.za unless you set your own) so your paired devices can reach
each other. Pages, folders and pins are encrypted end to end between your devices; the relay cannot
read them. It sees your device's internet address, a random device ID and how much is sent, and keeps
no logs of them. How the relay works: [docs/relay.md](docs/relay.md).

## How Verso is written

The code, tests and docs are written with AI ([Claude Code](https://claude.com/claude-code)),
directed and reviewed by the author, and released only through the build and approval steps above.

## Reporting

To report a signed file that seems wrong, open an issue in this repository or write to
support@signpath.io.

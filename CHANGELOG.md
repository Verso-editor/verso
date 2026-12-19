# Changelog

What changed in Verso (called Plume before 2026-12-16), newest first. From 2.1.0 on, entries go by
version and date; older entries go by the date the change was made (those changes are in v2.0.0).

## 2.1.0 - 2026-12-19

New license, new home on GitHub.

- Verso is now under the GNU Affero General Public License v3.0 (AGPL-3.0-only), for the web app and
  the desktop app. Versions up to and including v2.0.0 stay under the MIT License.
- A *Source code (AGPL v3)* link under *How to write in Verso* in the sidebar, and in the desktop app's
  *Help* menu, opens Verso's page on GitHub (github.com/Verso-editor/verso).
- Try Verso in your browser, with nothing to install: https://verso-editor.github.io/verso/
- Windows installers and portable versions (x64 and ARM64) can be downloaded from the GitHub Releases
  page.
- Fixed: the README's container steps again create the pages folder first; without it the container
  would not start.

## 2026-12-18 - Backup fixes
- *Restore* now brings back page history from a backup made with *Page history* ticked. Before, those
  versions were silently left out.
- Downloading a big backup no longer holds up saving in other tabs.
- The desktop app refuses a backup that would unpack to more than 1 GB, instead of running out of memory.

## 2026-12-18 - Table options
- The table grid can line up each column left, centre or right (*Auto* keeps text left and numbers
  right). In the text this is a row of dashes under the first row (`:--`, `:--:`, `--:`), as in
  Markdown. Markdown imports and Word exports keep it.
- *Undo* and *Redo* in the table grid (Ctrl+Z, Ctrl+Y).
- Fixed: saving no longer drops a table's `|---|` row, and a row of only dashes is kept.

## 2026-12-18 - Sign in, lockout, backups, tags and more
- *Sign in* extension for the web app, with an authenticator app, an email code or a passkey as a second
  step, and backup codes.
- *Lockout* settings: how many wrong tries are allowed (3, 5 or 10), how long the lockout lasts
  (automatic, or 1 minute to 1 day) and how long an unused device stays signed in.
- *Backup…*: one .zip of all pages, folders, pins and pictures (page history optional), and *Restore*,
  which never overwrites a page you already have.
- *Smart pasting*: text from web pages, Word and Google Docs keeps its headings, lists, bold, links and
  tables. A web address pasted over selected words makes a link. Ctrl+Shift+V pastes plain text.
- *To-dos* button: every unticked `[ ]` from all pages in one list, and you can tick them off there.
- *Tags* (`tags: work, ideas`) with filter chips in the sidebar, *pinned pages* at the top, and a
  *sort* button.
- Edit tables in a grid (right-click or double-click a table in the preview).
- *Export to Word* (.docx).
- Scroll bars in each look's colours (*View* can hide them), bigger folder arrows, and a lighter, warm
  grey Manuscript dark.
- Hover help on every setting, with examples.
- Faster typing: the page is no longer redrawn on every key (about 3 to 7 times less work per key on
  long pages).
- The guide (*How to write in Verso*) and the README brought up to date.

## 2026-12-18 - Folders and editing
- Folders inside folders, drag and drop for pages and folders, *Change all occurrences*
  (Ctrl+Shift+K), Write and Read panes scroll together, and tick boxes in the Bin.

## 2026-12-17 - Extensions and the View menu
- Manuscript, Letterpress and AI became installable *Extensions*.
- *View* menu: text size, hide any bar, *Hide all* (Ctrl+Shift+H). Right-click menus everywhere.
- All six typefaces in every look, striped tables and box colours in every look, Letterpress in lime
  green, and an old-paper Manuscript.
- A clickable message after exporting, Focus mode keeps Side by side, and limits for the AI helper.
- Windows desktop build (installer and portable).
- First public release on GitLab.

## 2026-12-16 - Renamed Plume to Verso
- New name; files are now `.verso`, and the old library moves over by itself.
- Desktop app with tabs, quick open, an outline, templates, and PDF and website export.
- Icons on callout boxes, and an optional AI helper.

## 2026-12-08 to 2026-12-12 - First versions (as Plume)
- Its own document language and a web editor with a live preview; three looks; folders; Bin, History
  and protection against two edits clashing; search; find and replace; diagrams; Markdown import; start
  at boot.

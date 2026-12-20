# Changelog

What changed in Verso (called Plume before 2026-12-16), newest first. From 2.1.0 on, entries go by
version and date; older entries go by the date the change was made (those changes are in v2.0.0).

## 2.2.1 - 2026-12-20

- **Save automatically, or by hand**: *View › Saving › Save automatically as you type* is on as before;
  turn it off to save only when you choose, with Ctrl+S or the **Save** button next to the page name
  (desktop: *File › Save* and *File › Save automatically*; phone: *Save* in ⋯). Leaving a page, closing
  its tab or closing Verso with changes not saved asks first: *Save*, *Don’t save* or *Cancel*. Searching
  and looking at History don't save behind your back; locking, sharing, exporting and other page actions
  still save the page first.
- Fixed: leaving a page while the bar says it was changed in another window or on another device lost what
  you had typed since. It is now kept in the page's *History*, as *Keep mine* would.

## 2.2.0 - 2026-12-20

Sync between your devices, a phone version, export to Markdown, locked pages, share links, imports
from Obsidian, Notion and Evernote, and installers for Linux.

- **Verso on your phone**: open the web app in a phone's browser and it gets a simple phone layout.
  Pages open ready to read; the pencil at the top switches to writing (and the book switches back).
  Your pages slide in from the left (tap ☰ or swipe right; swipe left or tap beside them to close).
  At the bottom: back, forward, search pages and a new page. While you type, that bar becomes buttons
  above the keyboard: bold, italic, heading, list, tick box, indent and outdent (phones have no Tab
  key), links, note box, table, picture, insert, undo, redo and Done. Everything else is under ⋯:
  find, insert, rename, history, lock, share, look, text size, export, extensions, import and backup.
  The phone's back button closes a menu or the page list first, then goes to the page you were on.
  **Add to home screen** (in ⋯, or the browser's own menu) makes Verso open like an app, without the
  browser bars; this needs the web app on an `https://` address. New pages start in writing mode.
  Computers and the desktop app look exactly as before.
- **Export to Markdown**: *Export › Download Markdown (.md)* (desktop: *Save as Markdown file…*) turns
  the page into Markdown for Obsidian, GitHub, GitLab and other Markdown apps. Headings, bold, italic,
  strikethrough, links, lists, tick boxes, tables (with their alignment), code, quotes and footnotes
  become their Markdown versions; note boxes become GitHub/Obsidian notes, diagrams become Mermaid
  diagrams and collapsible sections stay collapsible. What Markdown has no version of (colours,
  highlights, underline, sizes, badges, columns, cards, tabs) keeps its words and loses its styling.
  Links to your other pages point at their .md files. A page with pictures comes as a .zip: the .md
  file plus a media folder with the pictures.
- Fixed: importing Markdown with an escaped star (`\*`) or a `code` span inside italics or bold could
  end the italics too early and jumble the line.

- **Insert menu while you type**: type `/` at the start of a line (or after a space) and pick what to
  put in: a table, a note box, columns, tabs, a picture… Keep typing to narrow it down (`/tab` → Tabs).
  It has its own tick box under *Suggestions*, and stays quiet inside code blocks and in words like *and/or*.
- **Templates and Today in the web app too**: *From a template…* starts a page from meeting notes, a
  project plan, a weekly review, a how-to, a server or service page or reading notes. Pages in a folder
  called *Templates* show up there as well. *Today* opens (or makes) today's page in the *Daily* folder.
- **Import from Obsidian, Notion and Evernote** (*Import* in the sidebar): a vault folder or .zip, a
  Notion export .zip, or an Evernote .enex file. Folders, links between pages, pictures, tags and to-do
  boxes come along; Notion's long ID numbers are taken off page names and its tables become Verso tables.
  Nothing already in your library is overwritten.
- **Locked pages**: *Lock* beside *History* puts a password on one page. The page is locked in the
  editor before it is saved, so the library folder, backups, History and Sync only ever hold the locked
  form. Search, to-dos and links skip locked pages (they are found by name). If the password is
  forgotten, nobody can open the page, not even with a backup. *Lock now* hides unlocked pages again.
- **Share a page with a link** (web app): *Share* makes a secret link that shows one page, read-only, to
  anyone you send it to, without signing in. Only that page and its own pictures can be seen, and search
  engines are asked not to list it. Renaming the page keeps the link; deleting or locking it ends it.
  *Stop* ends a link at any time.
- **Linux installers** for the desktop app: an AppImage (runs on most Linux systems), a .deb (Debian,
  Ubuntu, Mint) and an .rpm (Fedora, openSUSE).
- The web app and the desktop app now share one copy of everything that reads and writes your library,
  so the two always behave the same. The web app now needs Node.js next to Python (the container image
  already has it). Backups can be up to 4 GB in both apps (the desktop app was limited to 1 GB).
- Locked pages' pictures are marked in *Clean up unused pictures*, because a locked page may use them.
- History can now be cleared for one page (it is offered when you lock a page).
- *Sync* now brings everything across, not just pages, folders and pins:
  - **Pictures and other uploads**, videos too (up to 50 MB each). Big files travel in pieces, a few at
    a time, so a first sync with lots of pictures doesn't slow the computer down.
  - **History**: every page's older versions are on all your devices. When both devices kept the same
    text (after a conflict), you see it once, not twice.
  - **The Bin**: a page deleted on one device is in the Bin on the others, once (not a second copy).
    *Restore*, *Delete forever* and *Empty Bin* on one device do the same on the others, and a restored
    page goes back into its folder there too. Pictures cleaned up on one device go to the Bin on the others.
  - A picture changed on two devices at once: the newer one is kept and the other goes to the Bin.
  - A Bin item or an older version that is different on two devices (say two libraries that each had a
    binned *image.png* before they were paired) is kept twice, the second under a new name, instead of
    one being lost.
  - One odd entry in the Bin (for example an upload called *con.png*) no longer stops the whole Bin list
    from syncing.
  - A page restored from the Bin on one device is no longer reported on the other as *deleted for good*.
- Sync no longer sends what a device already has: after a rename, a restore from the Bin or a moved
  History, the other device copies the file it already holds instead of downloading it again.
- The Sync window shows what is in this library (pages, pictures, History versions, Bin) and how many
  files are still on their way.
- When a device has sent as much as the relay allows in a day, the Sync window now says so on both
  devices and when sync carries on, instead of quietly trying again every minute.
- Running your own relay: every limit is now a setting (speed, data per day, connections per address,
  devices online, links per device), `0` means no limit, and a setting that isn't a number stops the
  relay with a clear message instead of being ignored. Owner device IDs can be pasted with their dashes.
  See docs/relay.md, *Changing the limits*.
- New *AI > Write…*: say what you want, e.g. "a guide on how to upgrade an Ubuntu server", and the
  AI writes it. It works on a blank page too. The new text goes in at the cursor, and as always you
  see it first and nothing is saved until you press *Accept*. It has its own tick box in *AI settings*.
- On a blank page, *AI > Your own instruction…* now opens *Write* (there was nothing to rewrite before,
  so it only said *There is no text to work on*).
- Fixed: if you kept typing while the AI worked on a *Diagram*, *Accept* could put it in the wrong spot,
  even in the middle of a word. New text now finds its place again, and if you switched to another page
  in the meantime, nothing goes in and the AI text is on the clipboard instead.
- To get the new option, run `ai/install.sh` again (the desktop app brings it along on its next update).

### Sync between your devices (first built 2026-12-19)

- New *Sync* add-on (in *Extensions*, for the web app and the desktop app): your pages, folders and
  pins stay the same on all your devices, at home or away, like Syncthing.
- Pair two devices once with a code: *Sync > Show a code* on one, type it on the other. A code works
  once, for 10 minutes.
- Devices meet through a relay on the internet and talk encrypted end to end: the relay passes the data
  on but can't read it. You can run your own relay instead (see docs/relay.md).
- When a page was changed on two devices at once, the newer text is kept and the other is saved in the
  page's *History*. Folders and pins changed on both are merged. A page deleted on one device goes to
  the *Bin* on the others, and a renamed page keeps its *History*.
- The *Sync* button in the top bar shows with a coloured dot whether you're connected, and the dialog
  lists your devices, when they were last in step, and what synced lately.
- *History* now names text replaced by a sync (*Before a change from another device*), and the conflict
  messages mention other devices as well as other windows.
- Fixed: pairing (and syncing) two devices far apart over the internet could fail with *The other
  device did not answer*. The relay now holds what the first device sends until the second one arrives.
  If you run your own relay, update its `relay.js`.

### Also in this version

- Desktop app: *File > Change library folder…* keeps your pages in a folder of your choice, for
  example on another drive. Open a folder that already has Verso pages, or move your notes to an empty
  one (they are copied and checked, and the old folder stays as a backup), or start a new library
  there. If the folder is missing when Verso starts (say, a drive that isn't plugged in), it asks what
  to do instead of starting an empty library. A folder that only looks like a library (say, a project
  with its own *docs* folder) is not mistaken for one, and a move waits until the Verso web app on the
  same computer isn't running Sync for those notes.
- Desktop app: *Help > Check for updates…* tells you when a newer Verso is out, with what's new and a
  link to download it. *Check for updates when Verso starts* does it once a day; it is off until you
  turn it on.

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

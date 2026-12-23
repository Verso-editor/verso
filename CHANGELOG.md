# Changelog

What changed in Verso (called Plume before 2026-12-16), newest first. From 2.1.0 on, entries go by
version and date; older entries go by the date the change was made (those changes are in v2.0.0).

## 2.12.1 - 2026-12-23

- Fixed: in the *Letterpress* and *Manuscript* looks, a box such as `warning: Wet paint` also showed the word **Warning** (or Note, Tip, Info…), which you never typed. So did a box with only text under it, in every look. A box now holds only your own words, in every look; its colour and icon say what kind it is, and a screen reader still says it.
- Security: a link with a hidden character in it could get past the check that stops links from running a script, for example in a page you exported and opened in a browser. Such links now do nothing, also in a page exported as Markdown, and `embed:` no longer takes a page written out as `data:`.

## 2.12.0 - 2026-12-23

- New: **deleting a folder asks what happens to what is in it**. Keep it, and it moves up one level as before, or delete it too: the pages go to the bin. *Undo* in the message brings back the folder, the folders in it and all its pages. The menu now says *Delete folder…*, the same word as for a page.
- New: *About Verso* shows the address of the **website**, versoeditor.co.za.
- Fixed: in the desktop app, renaming a page that was in a tab, but not the open one, could close its tab.
- Fixed: with *Sync*, pages that you deleted shortly before their folder stayed on your other devices, and the folder could come back. The guide also still described the old buttons of a folder.

The last release before this one was 2.9.1. Also new since then (the details are in the entries below): **Voice**, an extension that types what you say, on your own device; **your own keyboard shortcuts**; a page list that works with the keyboard; **Undo** after deleting a page; and sound in a page.

## 2.11.0 - 2026-12-23

- New: **choose your own keyboard shortcuts**. *Preferences > Keyboard > Shortcuts…* (also under *Help*) lists every shortcut. Click one and press the keys you want instead. If they already do something else, Verso says so and asks first. Things that had no shortcut, such as *Search your pages* and *To-dos*, can get one too. *Put back* undoes a choice. Your shortcuts count on that device only.
- New: the **page list works with the keyboard**. The arrows go through it and fold folders, *Enter* opens a page, *Space* or *Shift* with an arrow selects, *Ctrl+A* selects all, *F2* renames and **Del moves to the bin** what you selected or the page you are on. Several pages need a second Del, and *Ctrl+Z* in the list brings back what you deleted last.
- New: **Ctrl+Enter** ticks or unticks the to-do you are on, and **Alt+↑** and **Alt+↓** move a line up or down.
- New: from the search box, *↓* goes to what it found.
- Changed: *Help > Keyboard shortcuts* in the desktop app opens this new list.

## 2.10.4 - 2026-12-23

- Fixed: with writing and preview side by side in a narrow window, the **open page's tab** broke where it reached over the gap between the two halves. The page is now one piece under its tab, wherever the tab is.
- Fixed: in the desktop app, the last tab had a hard corner at its foot instead of the curve the other tabs have.

## 2.10.3 - 2026-12-23

- Changed: **Voice makes far fewer mistakes**. It now uses the precise speech model (252 MB) unless you choose the quick one; in tests with short notes it got 40% fewer words wrong. If you already use Voice, it asks once to download it. Both are under *Preferences > Voice*.
- Changed: a **short note is worked out much sooner** than before with the same speech model, because Voice no longer listens to the silence after it. For a short note it also finds out which language you speak while you are still speaking.
- Fixed: for the first recording, Voice guessed your **language** from only its first two and a half seconds, and could get it wrong. English words were then spelled as if they were another language.

## 2.10.2 - 2026-12-23

- Changed: **deleting a page is one step**: right-click it and choose *Delete*. It goes to the bin at once, and *Undo* in the message brings it back, with the last words you typed in it.
- Changed: in the web app the **menu bar** (File, Edit, View…) is hidden at first, so the top is calmer. Everything in it is also behind the icons or a right-click. To have it back, tick *Menu bar* under *View*.
- Fixed: *Voice* could stop hearing you after **Pause** and *Go on*, while it still looked as if it was recording.

## 2.10.1 - 2026-12-23

A round of making Verso easier for someone who opens it for the first time.

- New: **Undo** after deleting. The message *1 page moved to the bin* now has *Undo*: the page comes back in its folder, pinned and open as it was. (A share link it had stays ended.)
- New: an empty page list has a **New note** button, instead of only saying that there is nothing.
- Changed: a folder has two buttons instead of three: a new note in it, and **⋯** for everything else (rename, move, remove). They are bigger too.
- Changed: the **buttons above your text stay on one row**. What does not fit in a narrow window is under *More…*, as before.
- Changed: small grey text, such as shortcuts and explanations, is **darker in the light looks and lighter in the dark ones**, so you can read it in every look.
- Changed: small things to click, such as tags, folder names and the ticks in the to-do list, are easier to hit. On a phone everything in the page list, the search and the top bar has room for a finger.
- Changed: *History* of a page without earlier versions only says so, without buttons that do nothing.
- Changed: the same word everywhere: *page* (not document) and *bin* (not trash). Icons instead of emoji for a locked page, for files in the bin and for the account button.
- Fixed: on a phone the pages in a folder were not set in, and with *Select* the tick boxes were on top of the names.
- Fixed: if one of several pages could not be deleted, the reason disappeared at once.

## 2.10.0 - 2026-12-23

- New: **Voice**, an extension (get it under *Extensions*). Press *New voice note* under +, or the *Voice* button next to *Picture*, talk, and press *Done*: your words are typed into the page, and Ctrl+Z takes them out again. They appear while you speak, a little later than you say them.
    - It hears by itself which language you speak, and it can write in English what you say in another language. The language and a more precise, slower speech model are in *Preferences*.
    - **Your voice stays on your device.** It is turned into text there, by a part of Verso that can't reach the internet. The first time, Voice asks to download its speech model (78 MB, or 252 MB for the more precise one); after that it needs no internet.
    - The recording is thrown away, unless you tick *Keep the recording too*: then the page gets a player under the text. On a page locked with a password it can't be kept, because it would not be encrypted.
    - It works in the desktop app, in the web app and on a phone. In a browser that can use only one processor core, such as Firefox, the text comes later.
- New: **sound in a page**: `audio: name.mp3` shows a player, and .mp3 and .ogg files can be added like pictures.
- Changed: *Sort* and *Select* above the page list are on the left now, right next to *Search*.
- Changed: in the desktop app a page can use nothing of your computer that Verso doesn't need. Only the clipboard and full screen are allowed, and the microphone while Voice is installed. The camera never is.
- Fixed: video and sound in a page can now play in Safari, and jumping in a long one is quicker.

## 2.9.1 - 2026-12-22

- Security: the desktop app now runs on **Electron 45.8.2**, with the latest fixes in the browser it is built on. The web app's container moved from Node.js 20, which gets no more fixes, to **Node.js 24**. The tools that make the installers are up to date too.
- Changed: newer versions of the libraries Verso uses are now looked for and tested by a script (`tools/deps.py`), so fixes like these reach a new version of Verso sooner.
- Fixed: with *Sync*, **locking a page** cleared its old, readable versions from *History* on the device where you locked it, but one could stay behind on another device if the page had been renamed. Now it goes there too. Update Verso on all your devices for this.
- Fixed: **importing Markdown** now gets bold, italic and crossed-out text right when they are inside each other or inside a word (for example half a word in bold), and `*`, `_`, `~` and `/` that are ordinary characters stay as they are.
- Fixed: a heading that ends in #, such as *Notes on C#*, lost the #.
- Fixed: **yellow ink** in drawings and handwritten notes turned brown in the dark looks. Now it is gold.

The last release before this one was 2.3.0. Also new since then (the details are in the entries below): **handwritten notes and drawings** with a pen, a finger or the mouse, also on a PDF or picture (the *Draw* extension); **icons in the bars** instead of words; one window for **Preferences**; a **Bin that can clear itself**; starting with the computer; and with *Sync*, a new page only syncs when it is in a folder that syncs.

## 2.9.0 - 2026-12-22

- Changed: **icons instead of words** in the bars. Write, Side by side and Read, *Insert*, *AI*, *View*, *Library* and *Export or import* are icons now, and in the desktop app also *Open*, *Today*, *Outline*, *Link map*, *Focus* and *Commands*. Rest the mouse on one, or go to it with Tab, to read what it is and its shortcut.
- Changed: the **page list has more room**. Under it is one row of icons: *+* for everything new (note, handwritten note, folder, from a template, today's note), the to-dos with how many are open, and the buttons of the page you have open: saved or not, rename, *History*, *Lock* and *Share*. While the page list is hidden they are at the end of the row with the page's name. If a page can't be saved, the reason is still written out in red.
- Changed: **search** is a magnifying glass above the list. The box opens when you click it and goes away when you leave it empty or press Esc. *Select* and *Sort* are icons beside it.
- Changed: *New page* is now called **New note** everywhere, and the page for today is *Today's note* everywhere.
- New: **white ink** in handwritten notes and the *Draw* window, to write on a solid shape, a photo or over other ink. In the dark it is black, as black ink is white there.
- New: **About Verso**, under *Help* and *Library* (on a phone in the ⋯ menu): the version, and in the desktop app where your library is.
- New: on a phone the *Bin* is in the ⋯ menu.
- Fixed: in the dark looks you could not read the choices of a **drop-down list**, such as *The button on your pen* in Preferences.
- Fixed: a name you were typing in the page list (renaming a page or folder, or a new folder) was lost if Verso saved at that moment.
- Fixed: with *Save automatically* off, a save that failed did not keep saying why. Now the reason stays until you type or save again.

## 2.8.0 - 2026-12-22

- Changed: **a new page no longer syncs by itself** unless it is in a folder that already syncs. This was so for every device set to *Everything*, also when folders were left out of it. After the update everything that is in your library now stays ticked and keeps syncing, but a new page or folder outside the ticked ones stays on the device until you tick it (right-click it, or *Sync* > *Choose…*). A page you move out of a folder that syncs stops syncing too, unless it has its own tick; both devices keep their copy.
- New: *Sync* > *Choose…* has a tick box for each: *Everything here now*, and *Also new pages and folders outside the ticked ones*. Tick the second one on both devices, with everything ticked, if you want them to be exact copies: then pins and the Bin sync as well, which they no longer do without it.
- New: **solid shapes** in handwritten notes and the *Draw* window. Choose *Shape*, then *Box*, *Circle* or *Triangle*, and press *Solid*. You can write on a solid shape and rub that out again without losing the shape. An older Verso shows a note with a solid shape in it as text and does not change it.
- Fixed: **scrolling a handwritten note**. There is now always empty paper below what you wrote, so also a new note scrolls. *Hand*, next to *Select*, lets you drag the paper with one finger, the pen or the mouse, and it rolls on when you let go of it with a finger. Two fingers still work with every tool. The mouse wheel pressed down drags the paper too, and Page Up, Page Down, Home, End, Space and the arrow keys scroll it.
- Fixed: in a **handwritten note**, clicking on the paper to close a menu made a mark, or the menu stayed open. Now that click only closes the menu. The same goes for the *Draw* window.

## 2.7.0 - 2026-12-22

- New: **Preferences** (under *Library* and *File*, on a phone in the ⋯ menu, or Ctrl+,). One window for what you choose once: saving by itself, scrolling Write and Read together, suggestions while typing, pasting, the button on your pen and the Bin. In the desktop app also starting with the computer, looking for updates and the system title bar. These moved there from the File, View and Help menus and the line under the text; how they were set stays as it was.
- New: the **Bin can clear itself** after 7, 30, 90 or 365 days. Off until you choose it, and it waits one day after you do. The Bin shows how long each thing has left.
- Fixed: **handwritten notes on a phone** could open without any drawing buttons, or with colours and *Undo* out of sight. A note now always opens on its paper, with pens, colours, thickness and Undo on the screen; *Add PDF or picture* and *Paper* are in the ⋯ menu.

## 2.6.0 - 2026-12-22

More for handwritten notes (the *Draw* extension). The tools also work in the *Draw* window, except adding a PDF or picture.

- **Write on a PDF or a picture**: *Add PDF or picture* in a handwritten note, or drop or paste one on the paper. Every page of
  a PDF becomes paper to write on, and in the dark it follows the look. A photo keeps its own colours, and so does what you write
  on it. They are in *Read*, exports, shared pages, backups and Sync. The PDF itself is not kept, and nothing is sent anywhere to
  read it. In a locked note the handwriting is encrypted but a PDF or picture is not: Verso asks before adding one.
- **Select**: draw a loop round something, or tap it. Then drag it, make it bigger or smaller with the dot at its corner, give it
  another colour or thickness, copy, paste (also into another note) or delete it. Tapping a picture or a page takes what is written on it along.
- **Straight lines and shapes**: *Shape* draws a line, arrow, box, circle or triangle. Hold Shift for an even one.
- **Zoom** from 50% to 400%: the buttons, Ctrl and the wheel, Ctrl with + and -, or two fingers.
- **Pen button**: once you use a pen, a button in the bar lets you choose what the button on its side does: erase (as it is at
  first), select or nothing. The other end of a pen always rubs out.
- Plain, lined or squared is now one *Paper* button.

## 2.5.0 - 2026-12-22

- **Handwritten notes** (with the *Draw* extension): *New handwritten note*, above *New page*, opens a page of paper you
  write on with a pen, a finger or the mouse. It saves by itself after every line and gets longer as you write. It is a page
  like any other: it can go in folders, be renamed, locked, shared and synced, and has *History*. *Read* shows the finished page. You
  also find it in the *File* menu and when you right-click a folder. `/draw` still puts a drawing in a typed page.
- **Drawings follow your look.** The paper takes the colour of the page, and in dark mode black ink turns white and the other
  colours get lighter. This also works for drawings you already made, and in exported and shared pages. Printing stays dark ink on white.
- Handwriting goes into Word and Markdown exports as pictures.

## 2.4.0 - 2026-12-22

- **New extension: Draw.** Write and sketch in your pages with a pen, a finger or the mouse. Install it from *Extensions*,
  then press *Draw* next to *Picture*, or type `/draw`. There is a pen, a highlighter and an eraser, seven colours, three
  thicknesses, and plain, lined or squared paper that gets longer as you write. A pen that feels pressure makes thicker
  and thinner lines, and once you use one, a resting hand draws nothing: a finger scrolls instead.
- Double-click a drawing in the preview to carry on with it. The old drawing is kept, so Ctrl+Z and *History* bring it
  back. Drawings are ordinary pictures: they are in exports, backups, shared pages and Sync.
- **Start Verso with the computer** (desktop app): *File › Start Verso with the computer* opens Verso when you sign in. It is
  off until you tick it.
- **Use your phone as a passkey** (web app): *Sign-in settings › Passkey › Use my phone* shows a QR code to scan. After that,
  signing in on this computer asks your phone for your fingerprint, face or PIN. Bluetooth must be on for both.
- Fixed: a device that was still signed in got the sign-in page when Verso was opened from the home screen, a link or
  another app. It opens your notes now.
- Fixed: signing in again on the same device counted as one more device in *Sign-in settings*.
- Word files now show .svg pictures. They used to be left out.
- Fixed: adding a picture while text was selected stuck that text onto the picture's name. It goes after the text now.

## 2.3.0 - 2026-12-22

- **The menus in the desktop app look like the rest of Verso.** *File*, *Edit*, *View* and the others, and the right-click
  menu in the text, were drawn by your system. Now they have the colours and lettering of the look you picked. The
  arrow keys go through them and from one menu to the next, and *Text size* and *Show* open beside their row.
- The one ☰ button of a narrow web app window opens each menu beside its name too.
- Fixed: with text selected, the bar under *Write* could go onto two lines, so it no longer lined up with *Preview*.
- **Sync: you choose what goes to which device.** Pairing two devices only connects them now; nothing is copied until
  you tick folders or pages. A window for that opens right after pairing, and later it is under *Sync › Choose…* or a
  right-click on a page or folder (*Sync with …*). Each device can get something different. *Everything* keeps two
  libraries the same, as before, and devices you paired earlier stay on that. Unticking stops the syncing and deletes
  nothing. Both devices need this version.
- **See what is synced**: a small mark on each page and folder. Green tick = the other device has it, yellow = on its
  way, grey = the other device does not take it. No mark = not synced.
- **A menu bar in the web app**: File, Edit, View, Page, Extensions and Help at the top, like the desktop app. In a
  narrow window it folds into one ☰ button. *View › Show* hides it.
- **To-dos** has its own button above *New page* in the page list, with the number still open.
- **Help is behind an ⓘ now.** Tips no longer pop up when you move over a button or a setting. What has help shows a small
  ⓘ at its side: point at it, click it or tap it. With the keyboard, Tab shows the help as before.
- *View › Colour* no longer shows a look's own colour twice (green in Letterpress, yellow in Notebook, red in Manuscript).
- **Notebook**: no more coloured stripe under titles and big headings, in the app and in exported pages.
- The colours of Manuscript are further apart now (orange, yellow and green looked alike).
- Fixed: hiding the top bar from its own *View* menu left that menu open when the bar came back.
- Fixed: *New folder*, *Move to a folder…* and *Delete…* seemed to do nothing while the page list was hidden. It opens now.
- **Tabs like an index book.** The page's name is now a tab on top of the page itself, in the page's own colour. In
  the desktop app every open page has one, and the ones behind are a shade darker. Double-click the tab (or F2) to
  rename. *Saved*, *Rename*, *History*, *Lock* and *Share* sit at the right end of the same line.
- **Tidier top.** The feather and the word Verso above the page list are gone, and search and tags moved up into that
  space. The button that shows or hides the page list has its own icon now.
- **One round button for you** (web app): the first letter of your name, with a coloured dot for Sync: green = in
  step, grey = your other devices are off, yellow = connecting or paused, red = a problem. No Sync, no dot. Sync,
  sign-in settings, people and signing out are in its menu. On a phone it is in the top bar too. The desktop app,
  which has no accounts, shows a round Sync button with the same dot.
- **Pick a second colour**: *View › Colour* has seven colours besides the look's own. Each look mixes them its own
  way (highlighter in Notebook, ink in Manuscript, solid print in Letterpress) and remembers its own choice.
  Your pages and exports follow.
- **Changing the look keeps your typeface.**
- **Notebook is blue now**: a deep dark blue frame in light mode, almost black midnight blue in dark mode, and blue
  links and keywords instead of teal.
- **Letterpress is white in light mode**: your pages are white on a very light grey frame, so you can see where the page
  ends, and the buttons are a darker grey. Code blocks and table headings are light grey instead of black. The black is
  for dark mode now.
- A long menu scrolls by itself when the window is low, instead of the whole window, and only up and down.
- **The lines line up.** Side by side, the line under *Write* and the one under *Preview* are at the same height now, and
  so are the ones above the two bottom bars. The formatting buttons sit under that line.
- **No folder icon** next to folder names: their colour already sets them apart. The arrow is now a **+** (closed) or **−** (open),
  and *New page* and *New folder* lost their +.
- **No more shadows** around pages, menus, windows, boxes and cards, in any look. Menus and windows are a shade darker
  than the page instead (lighter in dark mode). A picture you mark `shadow` still has one.
- **"Not saved" is easier to see**: a filled red label instead of red text.
- **Extensions** moved: in the desktop app it is in the menu bar (it replaces *Tools*), in the web app under *Library*.
- **Sign-in is part of the web app now**, not an extension. Nothing changes if you already use it. If not, set it up
  with the round 🔒 button at the top right. The button to turn sign-in off again is gone; the server owner can still
  do it with `python3 server.py reset-signin`.
- **AI: from greyed out to one button.** The AI menu now shows the one thing that is still missing, with a button that
  does it: turn AI on, connect, or copy the sign-in command. A web app on its own address could not reach the AI on
  your computer at all and wrongly said it was not running: press *Connect…*, then *Allow*, once. *AI settings* lists
  the connected addresses, with *Disconnect*. A web app on another address can rewrite, write, convert and draw, but it
  can't use *Ask your notes* (that reads the pages on your own computer) or change the AI settings: those work only in
  Verso on the computer itself.
- **Security fix in the AI helper:** a page or a request with a file name written as `@/some/file` in it could make Claude Code
  read that file and send it along. Now the text stays text. Update the AI helper too if you installed it on its own.
- **More than one person** (web app, *Sign in*): add people under *your name › People and groups* with
  their name and email address. Verso emails them a one-time link; they pick their own password with it and have
  their own pages, pictures, History and Bin. Nobody else sees them in Verso, not even the owner. If the email
  can't be sent, Verso says why and shows the link so you can pass it on yourself.
  They also type their own email address: it can reset a forgotten password once it is proven to be theirs.
- **Admin or member**: an admin helps to manage the app (people, groups, extensions, lockout rules); a member
  manages only their own pages and sign-in. Making someone an admin asks for your password. Only the owner can
  change, pause or remove an admin, choose the mail server, or use Sync.
- **What each person may do** is a tick box each: make and change pages, add pictures and files, share
  pages with people here, make public links. **Groups** hold ticks too, and count for everyone in them.
- **Share a page with people** (the *Share* window): choose for each person or group *Can read* or *Can
  edit*. They find it under *Shared with you* in the page list. Earlier versions stay in the owner's History.
- You can pause someone, send a new password link, or remove them. A paused person who signs in with the right
  password is told that their access is paused. Removing never deletes pages: they move to `removed-users/` in
  the data folder. Sync works for the owner's pages only.
- **Look, typeface and light or dark are in the View menu** now. The separate *Theme* button is gone.
- **Desktop: menus in the title bar.** The File, Edit, View… menus and the tool buttons share the top line of the
  window. Alt plus the first letter of a menu still opens it (*Extensions*: Alt+X), and hiding them (*View › Show ›
  Menus and tools*) leaves one ☰ button. Prefer the old look? *View › Use the system title bar* (asks to restart).
- **No more outlines, in every look.** Tabs, pages in the sidebar, menus, windows, buttons and text boxes have no
  coloured edges or lines around them. What is selected is filled in and bold instead. In your pages, boxes, cards,
  tabs and code blocks lose their coloured edges too: cards now have a light tint of their colour. Exported pages
  look the same as the preview. A button you write with `outline` still has one.
- **Library and Export / Import menus in the top bar.** *From a template…*, *Today*, *Bin*
  and *How to write in Verso* moved from the bottom of the sidebar into a new **Library** menu.
  **Export** is now **Export / Import** and also holds *Import notes…* and *Backup and restore…*.
  On the phone they stay in the side drawer.
- **Hide the tag filter**: *View › Tag filter* (or right-click the sidebar) hides the row of #tag chips.
- The "Pages" heading above the page list is gone, which leaves more room for your pages.
- **Forgot password?** (web app, *Sign in*): setting up sign-in now asks for a recovery email, and
  Verso sends a code to it right away to check the address. If you forget the password, the
  *Forgot password?* link on the sign-in page emails a 6-digit code there and you choose a new password
  with it. If an authenticator app, a passkey, or email codes to the same mailbox are on as well, it
  also asks for an app code or a backup code, so your mailbox alone is not enough. Every device is
  signed out afterwards. You can change the recovery email (with your password and a code) or turn
  reset by email off under *Sign-in settings*. Accounts made before this have it off until you turn it
  on there.
- **The server owner can reset sign-in**: `python3 server.py reset-password` sets a new password, and
  `python3 server.py reset-2fa` turns off the second steps (app, email codes, passkeys, backup codes)
  when they are all lost. Both sign every device out.
- **Codes by email with nothing to set up** (web app, *Sign in*): sign-in codes can now be sent by
  Verso's own mail service (`smtp.versoeditor.co.za`) instead of a mail account you set up yourself.
  It is the new standard choice under *Sign-in settings › Code by email › Send codes through*; *My own
  mail server* still works as before, and if you already set one up, Verso keeps using it. The service
  only sends Verso's own fixed emails, keeps no addresses or codes, and has daily limits so nobody can flood
  an address. Details in `docs/mail.md`.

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

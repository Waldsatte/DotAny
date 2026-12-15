# DotAny PDF — Lightweight Offline PDF Editor (Tauri + Rust + PDF.js)

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny PDF opens a PDF, lets you read it, mark it, change its words, rearrange its pages and save the result, and
leaves the file alone until you save. It is a [Tauri 2](https://tauri.app) program: a page in `src/` (plain
JavaScript, built with esbuild, drawing the pages with [PDF.js](https://mozilla.github.io/pdf.js/)) and a Rust program
in `src-tauri/` that writes the files. It runs on Windows (on Microsoft Edge WebView2) and on Macs with Apple silicon.

## What it opens and saves

| Format | Opens | Can be saved as |
|---|---|---|
| PDF, including files that need a password | yes | PDF, Word (`.docx`), and PNG or JPG for the page on screen |
| JPG, PNG | as a page added to an open PDF (from the pages view) | inside the PDF they were added to |

A file with a password asks for it; a wrong one asks again. JPEG 2000 pictures inside a PDF are read with OpenJPEG, in
PDF.js's worker. HTJ2K (JPEG 2000 Part 15) is left out on purpose: `src/jpx-guard.js` refuses such a picture the way a
damaged one is refused, and the rest of the page draws. Scripts in a file never run, a web address in a file is only
offered (it opens in the system's browser when you say so, and only for `http` and `https`), and XFA forms are not drawn.

## What you can do with a PDF

Read it with zoom, a page box, a table of contents and find; Space reads on (a screen at a time through a page taller
than the window) and Shift+Space goes back. Select, copy and look at its details. Fill in its form. Highlight, draw with
a brush, add notes (in the family's font or any font installed on the computer), sign (by drawing, or with a picture of
a signature), black out parts so that nothing under them is left (in black, white or another colour; the last one
chosen is kept), and change a paragraph's words in place. Copy a part of a page as a picture, or save it as a PNG: the
snapshot tool draws the rectangle dragged on a page with the marks on it, at 300 dots to the inch or as sharp as the
screen shows it when zoomed in further. The brush, note and redaction colours have a custom colour after their
swatches, with an eyedropper that takes the colour of a spot on the page. In the pages
view, turn, delete, reorder (by dragging) and extract pages, add blank pages, and add pages from other PDFs and from JPG
and PNG pictures. Edit the bookmarks in the contents panel: add one at the words selected on a page (named after them)
or at the page in view, drag them into another order, rename them, delete them, and with the list focused move the
selected ones a level in or out with Tab and Shift+Tab. Undo and redo cover all of it. Print, through the system's
print window. A file reopens at the page where you left it.

The brush writes like a pen on paper: the line is steadied as it is drawn, so a mouse's or trackpad's shake doesn't show;
its width follows a pen's pressure, or without one the hand's speed (thinner when fast); and its end narrows to a point
where the pen lifts. Each stroke is saved as an ink annotation whose appearance is that same filled outline, with its
centre line in `InkList` for programs that redraw ink themselves. The brush panel's eraser (or a pen's eraser end) takes
away a stroke it passes over, whole, among the strokes drawn since the file was opened; its Clear All Drawings takes every
one away at once, as one step to undo.

A note is saved as a free-text annotation whose appearance draws its words with the font it was written in: a font
picked from the computer's own is embedded with only the characters the note uses (fonts whose licence forbids
embedding are not offered), and the family's fonts cover any character it lacks.

A paragraph opened for editing keeps its width and breaks its lines where they fit. A line on its own (a heading, a
label, a table's cell) grows to the right as it is typed into, up to the page's margin, and only then breaks.

Printing draws each page whole as a picture, as PNG and JPG are (marks, the form's values and changed words in it,
redactions in their colours), at 200 dots to the inch, or 150 when the file only allows a rough print; a file that doesn't allow
printing says so. The paper turns to landscape when most pages are wide.

When saving, the file's size is a choice of its own: the original quality, or the pictures inside written again as
smaller JPEGs (two levels).

A file that limits what may be done (no changes, no copying and so on) turns the matching tools off, and a notice says
so. The file's owner password lifts the limits; the password to open it does not. When copying is not allowed, Word, PNG
and JPG are not offered either.

**Not done:** OCR, certificate signatures, and XFA.

## Building

From this folder, with Node.js and Rust stable (on Windows, the MSVC toolchain):

```powershell
npm ci
npx tauri build --no-bundle
```

This builds the page (`node scripts/build.mjs`, which writes `dist/`) and then the program, `dotany-pdf.exe` in
`release/` under Cargo's target folder (`CARGO_TARGET_DIR` if set, otherwise `src-tauri/target`). The page build is
the family's, `shared/scripts/build.mjs`; this folder's `scripts/build.mjs` adds PDF.js's worker (with the HTJ2K guard
in it), its character maps and its standard fonts, and the licence notices of OpenJPEG, the standard fonts and
Carlito.
`src/icons.js` is written from `lucide-static`, and `src/notices.generated.js`, the licence notices the program shows,
by `shared/scripts/notices.mjs`. The Mac's application and its `Info.plist` and `lproj/` folders are made by
`shared/scripts/mac-release.mjs` and `shared/scripts/mac-plist.mjs`.

## Where things are

**The program** (`src-tauri/src/`):

- `app.rs`: what makes PDF itself (`TOOL`), what each window holds (its open file, the PDFs and pictures added to it,
  the pictures its page drew for a save), and the commands the page calls.
- `save.rs`: writing the PDF with [lopdf](https://crates.io/crates/lopdf) from the plan the page sends.
  `outline.rs`: the bookmarks written as the document's outline.
  `textcut.rs`: taking a changed paragraph's old words out of a page's content. `restyle.rs`: how a paragraph was
  written (its fonts, size, colour, spacing), the fonts a document uses, and where a page's rules are. The fonts
  installed on the computer, and which of them stands for a paragraph's font when the one it was written in isn't
  installed, are `dotany-base`'s (`sysfonts`, `fontnames`). `embed.rs`: new words in that font or the family's, embedded as subsets. `shrink.rs`: the smaller sizes. `docx.rs`: Word. `geom.rs`: PDF's matrices.

**Shared with the rest of DotAny:** `dotany-base` (`../shared/rust`): the window, atomic saves, settings, recent
files, the watcher that notices when another program changes the file, the family's fonts and the computer's, and the
platform layer.

**The page** (`src/`):

- `main.js`: the window, the pages, the tools, find, the contents, the pages view and the plan each save sends, and
  the jobs the `dotany` command starts the program on (reading, page edits, merging, and editing a file through the
  same tools). `bookmarks.js`: the bookmarks as the contents panel edits them (levels, order, renaming, deleting) and
  the tree a save writes from them. `jobs.js`: what those jobs work out without a window. `backend.js`: the calls to the Rust side.
  `paragraphs.js`: how a page's lines are put together into paragraphs. `links.js`: which web addresses may be opened. `pictures.js`: where a page's pictures land, for Word. `region.js`: the snapshot's
  rectangle and sharpness, the eyedropper's spot on a page's canvas, and the colour a redaction is saved with. `ink.js`: a
  brush stroke as handwriting (steadying, width, the narrowing end, the outline) and the eraser's test of which strokes
  it passes over. `jpx-guard.js`: the HTJ2K check. `lang/`: this tool's words in each language, added to the family's.
- From `shared/web` (`@dotany/web/…`): the window's frame and top bar, menus, settings, the Save As card, the notice
  row, the custom colour (`colour-picker.js`), fonts, the text caret, keys, trackpad gestures, sound, and the family's
  words and licences.

## How it works

**PDF.js reads and draws; Rust writes.** The page keeps every mark (highlights, brush strokes, notes, signatures,
redactions, changed paragraphs) in the page's own coordinates, with one undo list for everything that changes the file.
A save sends Rust a plan: which pages in which order (from the open file, from other PDFs, from pictures, or blank), how
each is turned, what was drawn or written on it, the form's values, the size asked for, and the bookmarks when they
were edited. Edited bookmarks replace the file's outline, each leading to its page in the saved file with the
destination it had (a new one: the page's left edge at the top of the selected words); one whose page was deleted is
left out. Bookmarks that weren't edited stay as the file had them.

**What a save writes.** If nothing changed and the original quality is asked for, the original's bytes are the file.
If the pages are the file's own, in its own order, with a sound cross-reference table, the save is an incremental
update: the original bytes come first, untouched, and only the changed objects are appended. Anything else is a new
file, written whole, in which nothing that no page uses is left. A file that was encrypted is encrypted the same way
again.

**Changed paragraphs.** Paragraphs are worked out from where each word sits (same size, overlapping sideways, and no
farther apart than the page's lines of that size usually are, so a little more room between two paragraphs keeps them
apart; a line set in after a short one starts a new paragraph too). A line ends at a gap too wide to be a space, so
two columns side by side stay apart. Paragraphs never cross a rule such as a table's line, so each cell is a paragraph
of its own. An edited paragraph keeps its first-line indent. A changed paragraph's
old words are cut out of the page's content, everything after them on the line staying put, and the new words are
drawn on top with the size, colour, spacing and weight read from the page, in the computer's own font that the
paragraph's font names (or one of the same kind), else in the family's; either way embedded as a subset with a
ToUnicode map so they can be found and copied again. While a paragraph is edited, its page is shown as the save will
write it.

**Redactions.** A page with a redaction is drawn whole as a picture (200 dots to the inch) with the covered part filled
in the redaction's colour (true black for the default ink),
and that picture replaces the page: its content, annotations and fields go, and so does the document's tagged
structure, which can carry the covered words as text.

**Memory.** A drawn page holds width × height × 4 bytes of graphics memory, so only the pages near the view stay drawn
(about 16 million pixels beyond the ones on screen). A page further away gives its canvas back, and PDF.js its pictures
and words, and keeps a small picture of itself for the moment it takes to be drawn sharp again. A page's canvas stops
at 4 device pixels per point; zoomed in further, a second canvas the size of the view is drawn over the part of the
page on screen at the sharpness the screen shows, a moment after scrolling and zooming stop, so its memory follows the
window's size, not the zoom.

**Word.** Each page's paragraphs go in top to bottom with their size, weight and colour, and the pictures among them in
their places: `src/pictures.js` follows the page's operator list to where each picture lands, and each is cut out of
the page as drawn, so it comes out cropped and masked as the page shows it. A page with no words (a scan) goes in whole
as its picture.

## What it is careful about

- **The file stays as it was until you save.** Saving is Save As: a name and a format, and the system's save dialog asks
  before replacing a file. The file is written to a temporary file in the same folder and swapped in, so a failed save
  leaves the old file whole; the edits stay and the window says why. A file that lopdf cannot read can still be saved
  as an untouched copy, and nothing else.
- **A password is kept in memory only**, for the open window.
- **Size is checked before pixels are made.** A PNG added as a page says how big it is in its header, and one
  claiming more than 80 million pixels is refused before anything is decoded. A JPEG is put into the file as it is.
- **Only what a file allows.** The file's permissions turn the matching tools and the Word, PNG and JPG formats off.
- **Web addresses** are offered in a bar over the link; the address is checked again on the Rust side before it is
  handed to the system's browser.

## Windows and the Mac

- **Windows.** Each PDF opens in a program of its own, with one window. The window has no system title bar: the page
  draws the top bar and its buttons. `windows-app-manifest.xml` declares Windows 10 and 11 support, which Windows
  requires before it shows the snap layouts over the maximise button. The computer's own fonts an edited paragraph is written in are
  Windows'; a serif paragraph with none of them is written in Noto Serif SC when Windows has it installed, otherwise in
  Stack Sans and HarmonyOS Sans SC.
- **The Mac.** One program shows each PDF in a window of its own. Two fingers on a trackpad scroll the pages with the
  system's momentum, a pinch zooms about the fingers, and smart zoom (a two-finger double tap) fits the page's width and
  goes back to the earlier zoom. WebKit's canvas has no colour filter, so the page's night colours (when paper dimming
  is on) are worked on the pixels after the page is drawn. The shortcuts use the Mac's keys (⌘↑ and ⌘↓ for the first
  and last page). The computer's own fonts an edited paragraph is written in are the Mac's: Songti SC for a Song face,
  Heiti SC or Hiragino Sans GB for a Hei face, and the Western ones such as Arial from its Supplemental folder. A
  paragraph in Calibri, which the Mac hasn't got, is written in Carlito, an open font with Calibri's widths that the
  program carries (`src-tauri/fonts/`), so its lines break where they did. Kaiti SC
  and STFangsong are used for a Kai or Fang face once Font Book has downloaded them (macOS doesn't install them until
  someone asks); otherwise those paragraphs are written in Songti SC.

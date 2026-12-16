# DotAny Text — Lightweight Word, Markdown, Code & Large Log Editor

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Text opens a text file, a Markdown file, a Word document or a log of any size, lets you read and change it, and
leaves everything it was not asked to change exactly as it found it. It is a [Tauri 2](https://tauri.app) program: a
page in `src/` (plain JavaScript, built with esbuild, with ProseMirror and CodeMirror as the editors) and a Rust
program in `src-tauri/`. It runs on Windows (on Microsoft Edge WebView2) and on Macs with Apple silicon. Each window
holds one document, and one program runs all the windows.

## What it opens and saves

The view a file opens in follows from its name and size; its encoding and line endings follow from its bytes. A file
that holds NUL bytes and is not UTF-16 is not text, and is refused with a notice.

| Format | Opens as | Can be saved as |
|---|---|---|
| Word (`.docx`) | the article view, with A4 pages on request | `.docx`, `.md`, `.txt` |
| Word 97–2003 (`.doc`), RTF, OpenDocument text (`.odt`) | the article view, locked: read only | a new `.docx`, `.md` or `.txt` |
| Markdown (`.md`, `.markdown`) | the article view when the whole file is something it can draw, otherwise the code view | `.md`, `.docx`, `.txt` (as itself when it is in the code view) |
| Plain text (`.txt`) | the article view, one paragraph per line | `.txt`, `.md`, `.docx` |
| Code, data and subtitles: JSON, Python, JavaScript, TypeScript, HTML, CSS, YAML, XML, SVG, TOML, INI, LaTeX, BibTeX, SRT, VTT, and any other text | the code view | the same format |
| `.log`, and any file over 20 MB | the long scroll: read only, any size | a copy of the file's bytes |
| DOS text art: `.nfo`, `.diz`, `.ans` | the art view: read only, in a DOS face; an `.ans` is drawn with its colours | `.txt` (UTF-8, without colours) |

The article view takes a Markdown or plain text file only up to 400,000 characters and 8,000 lines; a longer one goes
to the code view. A text file opens for editing when it is UTF-8 (with or without a byte-order mark), UTF-16 with a
byte-order mark, or GBK, GB18030, Big5, Shift_JIS or EUC-KR and Text is sure of which; a file in any other encoding is
shown read only, and the encoding can be chosen.

## What you can do

- Write and edit in the article view: paragraph styles (headings 1 to 3), bold and italic, lists and tables, pictures
  (in a Markdown file, saved as picture files beside it),
  and for Word also underline, size, colour, alignment and line spacing, and comments (read, add, answer and remove
  them), and for Markdown ticking a task's box and copying a code block. Find and replace across a paragraph's
  formatting, a word count, a contents list of a Markdown or Word file's headings beside the text (a click goes to the
  heading, and the one being read is marked as you scroll), and a page view that lays a Word file out on A4 sheets.
  Saving a Word file as Markdown
  writes its pictures beside the new file.
- Edit code and data in the code view: line numbers, syntax colours, folding, find and replace (a regular expression
  if you want one), go to a line, a choice of indent and of wrapping, rectangular selection, for JSON a format
  command, an outline of the structure and a mark on a syntax error, and for LaTeX an outline of the parts with their
  numbers.
- Read a log in the long scroll: it indexes the file in the background, follows a log that is still growing, filters by
  level (all, warning, error) and finds across the whole file.
- Choose the encoding and the line endings a file is saved with (LF or CRLF), and open the file again in another
  encoding when the first guess was wrong.
- Start a new document of a chosen kind (Word, Markdown, text, a source or data file, subtitles), open several windows,
  keep recent files, print, and turn on saving as you type (off by default).
- Make the whole window larger or smaller with Ctrl and the wheel or Ctrl+= and Ctrl+-, and back to 100% with Ctrl+0
  (⌘ on the Mac). Text keeps the size for its next window.
- Start Text with a file as its argument, with `--new` (the choice of kinds) or with `--new=md` (one kind: `docx`, `md`,
  `txt`, `py`, `js`, `ts`, `html`, `css`, `json`, `yaml`, `toml`, `xml`, `ini`, `srt` or `vtt`).

## Building

From this folder, with Node.js and Rust stable (on Windows, the MSVC toolchain):

```powershell
npm ci
npx tauri build --no-bundle
```

This builds the page (`node scripts/build.mjs`, which writes `dist/`) and then the program, `dotany-text.exe` in
`release/` under Cargo's target folder (`CARGO_TARGET_DIR` if set, otherwise `src-tauri/target`). `npx tauri dev`
builds the page and runs a debug build of the program. Setting `DOTANY_NO_FONTS=1` for the page build
leaves the fonts out. The page build uses the family's options (`shared/scripts/build.mjs`) and copies Text's own fonts
(JetBrains Mono for code, Unscii for text art) from `fonts/`. `src/notices.generated.js`, the licence notices the program shows,
is written by `scripts/notices.mjs` from the crates and packages that are really built in. The Mac's application and
its `Info.plist` and `lproj/` folders are made by `shared/scripts/mac-release.mjs` and `shared/scripts/mac-plist.mjs`.

## Where things are

**The program** (`src-tauri/src/`):

- `app.rs`: what makes Text itself (`TOOL`), its windows and the commands the page calls. Text keeps one document per
  window itself, since it is the one program of the family with several windows in one process; it tells the family only
  what it opened and saved.
- `encoding.rs`: finding a file's encoding, decoding and encoding. `document.rs`: the file in memory, and line endings.
- `long.rs`: the long scroll's index, reading, filter and find. `art.rs`: code page 437 and the end of a DOS file.
- `structures.rs`: a chemical structure handed to DotAny Molecule and back (below).

**Shared with the rest of DotAny:**

- `dotany-base` (`../shared/rust`): the window, atomic saves, settings, recent files, the watcher that notices when
  another program changes the file, fonts and the platform layer. `../shared/README.md` says how Text sits on it.
- `dotany-words` (`../shared/words`), which the hub's converter uses too: in `src/docx/`, `mod.rs` reads Word files,
  `math.rs` reads their equations (into MathML to draw and the one-line form to edit) and checks one the page wrote, `object.rs` writes an embedded ChemDraw object drawn anew, `write.rs` writes them, `package.rs` handles the zip and `xml.rs` keeps exact source positions; `src/import/` reads
  doc (`doc.rs`), RTF (`rtf.rs`) and ODT (`odt.rs`) and builds blocks and the Word document from them (`mod.rs`).

**The page** (`src/`):

- `main.js`: joins the parts and opens the first file. `files.js`: a file's life in a window (which view, the status
  line, saving, notices, printing). `shell.js`: the window's frame from the family's `createShell`, with Text's buttons,
  its format bar and its small menus. `settings`, the Save As card and the new-file panel are the family's, with Text's
  formats in `save-as.js` and `formats.js`.
- The three views: `doc-editor.js` (the article view), `code-mode.js` (the code view, with `latex.js` for LaTeX and
  BibTeX) and `long-scroll.js` (the long scroll), and `art-view.js` with `ansi.js` for text art. `markdown.js`: Markdown and the article view. `docx-view.js`:
  Word blocks and the editor's document. `equation.js`: an equation's one-line writing, read into MathML and Office
  Math; `equations.js`: equations in the article view, their edit card and tools. `notes.js`: links and footnotes in Word documents, their card and the footnote list. `fonts.js`: the font button and its list, for Word documents. `margins.js`: a Word document's header and footer in page view, and their card. `toc.js`: a Word document's table of contents. `table-format.js`: a Word table's borders and shading, in the side panel opened from the table bar. `changes.js`: a Word paragraph's tracked changes, accepted or rejected from the right-click menu; `track.js`: recording edits as tracked changes in a document with Track Changes on, and settling a paragraph's changes. `structures.js`: a Word document's ChemDraw structures, edited and inserted through DotAny Molecule. `doc-find.js`: find and replace in documents. `doc-edit.js`: the steps find, Replace All, a new comment and added Markdown take on the editor's document; `edit-job.js` runs them for the `dotany` command's edit job on a Word document and saves the result. `schema.js`: the editor's
  document shape. `backend.js`: the calls to the Rust side.
- From `shared/web` (`@dotany/web/…`): the window frame, fonts, the text caret, keys, paths, sound, and the family's words
  and licences. `shared/web/family.css` comes first in the built stylesheet; `src/styles.css` only adds to it.
  `src/i18n.js` and `lang/` are Text's own words in each language, added to the family's.

## How it works

**Rust holds the file and the page edits text.** Opening reads the bytes, finds the encoding and the line endings, and
sends the page the text with `\n` endings. The editors work on that text. A save sends the text back; Rust turns it into
bytes with the file's own encoding and line endings and writes them. The bytes that were read stay in memory
(a save replaces them with what it wrote), so another encoding can be tried at any time by decoding them again.

**Which view a file gets** follows from its name and size: `.docx`, `.doc`, `.rtf` and `.odt` go to the Word reader;
`.nfo`, `.diz` and `.ans` to the text art reader; a `.log`, or anything over 20 MB, to the long scroll; a `.md` or `.txt`
of a size the article view takes, to the article view; everything else to the code view, which loads when it is first
needed.

**The long scroll** keeps an index of one byte offset for every 1024 lines, built in the background, so a 500 MB file
with ten million lines needs about 80 KB. Only the lines on screen exist in the page; Rust reads them from the disk as
they are needed. The scroll position is a line number plus how far into that line, because browsers cap an element's
height near 33 million pixels, so the scrollbar is proportional while the wheel moves real pixels.

**Another program changing the file.** A watcher tells the window when the file's size or time changes. If the new bytes
are the same as what was read, nothing is said. A log that grew is read on from where it stopped. Otherwise the window
asks whether to read the new version or to keep its own, and a save over a changed file stops until it is answered.

## What it is careful about

**Encoding.** A file opens for editing only if its encoding is certain and re-encoding the decoded text gives back the
same bytes. Otherwise it opens read only with a notice, and the encoding can be chosen from a menu. "Certain" means a
byte-order mark, valid UTF-8, or a legacy guess (GBK or GB18030, Big5, Shift_JIS, EUC-KR) with at least 40 non-ASCII
bytes, no decoding errors and text that reads as ordinary CJK. If a reading cannot hold all the bytes, editing it is not
offered. Saving in an encoding that cannot write a character stops and names the characters; nothing is substituted.

**Embedded objects.** An object embedded in a Word file (a ChemDraw structure, an equation from the old editor, a chart
from another program) is kept byte for byte and shown by the preview Word stores with it. That preview is a Windows
metafile (EMF or WMF), which no page draws: on Windows `src-tauri/src/metafile.rs` plays it with GDI into a bitmap, on
white and on black so the paper it leaves untouched comes out transparent. Elsewhere it shows as a line of text.

**Chemical structures.** On Windows, with DotAny Molecule installed beside Text, a ChemDraw object (ProgID
`ChemDraw.Document.*`) can be edited from the right-click menu or by a double-click, and a new one inserted from the
right-click menu of the words. Each hand-off gets a new folder in `%TEMP%\DotAny Structures\`: Text writes
`hand-off.json` (`{"from": <the document's name>}`) and the drawing, `结构式.cdx` (the object's `CONTENTS` stream) or
an empty `结构式.cdxml` for a new one, and starts Molecule on the drawing. Molecule puts it back by writing
`结构式-new.cdx`, `结构式-new.png` and `结构式-new.json` (`{"width": points, "height": points}`), then an empty `done`.
Text looks for `done` every 400 ms while the window is open, reads the three files, deletes the folder and shows the
new picture; the block now holds the new drawing (`Block::Object`), and undo brings the file's own object back. Saving
writes ChemDraw's own embedded object: an edited one keeps its storage's other streams and class with the new CDX in
`CONTENTS`, and its shape takes the new PNG preview and size; a new one gets a storage of its own (`object.rs`). A
folder nobody put back is removed a week later.

**Line endings.** The editors work in `\n`. A file with one kind of ending keeps it for every line. With mixed endings,
the new text is compared with the old line by line on saving: an unchanged line keeps its own ending, a replaced line
keeps the ending of the line it replaces, and a new line takes the ending of the line above (at the very top, the
file's most common ending). Only choosing LF or CRLF in the status line rewrites the other lines. A file with no line
break that gains one gets LF.

**Saving.** The file is written to a temporary file in the same folder, flushed to disk, then swapped in, so a failed
save leaves the old file whole. The swap keeps the file's attributes, permissions and creation time. A shortcut or
symbolic link keeps pointing at the real file, which is what is replaced. If the bytes would not change, nothing is
written. If the disk holds something other than what was read, the save stops and says so. Save As in the file's own
format moves the window to the new file; Save As in another format writes a new file and leaves the window on the
original.

**PDF.** A Word, Markdown, doc, RTF or ODT document can be saved as a PDF. It is the page's print layout (the
`@media print` rules in `styles.css`) printed with no panel by the base's `print_pdf`: on Windows WebView2 prints it on
an A4 sheet with the same 25 mm and 20 mm margins as the page's `@page` rule; on the Mac WKWebView prints it on the
paper Print… uses. The printer writes to a temporary file and only a whole PDF reaches the chosen path. A file shown in
the code view prints as Print… prints it, as plain monospaced text. Text never opens a PDF, so it doesn't go on the
recent list.

**Markdown.** Every top-level block remembers the exact text it came from. Saving writes that text back for every block
that is unchanged, and new Markdown only for blocks that were edited, so the bytes of everything else stay as they
were, whatever style the file was written in. The article view draws headings 1 to 6, paragraphs with their line
breaks, bold and italic, inline code, lists and task lists, quotes and GitHub's alerts (`> [!NOTE]` and the other four),
fenced code blocks, simple tables, dividers and pictures alone on a line. Inline links and bare addresses are shown and
edited as the text they are, character for character. Anything else (a code block left open, a quote holding a list or
another quote, reference links, HTML, front matter, line breaks written with two trailing spaces or a backslash and so
on) sends the whole file to the code view. A picture whose path names another computer or a device
(`\\host\share\…`, `//host/…`, `\\?\…`, `\\.\…`) is not read, because merely looking at such a path makes Windows
connect and sign in to that server; it shows as a missing picture. The one exception is a document opened from a
network share: pictures on that same `\\server\share` show as they would on a local disk.

New Markdown is written so that it always opens in the article view again. A heading or list item left with no words
is not written, as an empty paragraph is not; a divider as the file's first block is written `***`, as `---` there
would read as front matter. A picture or table inserted inside a list goes after the list, as the article view reads
no block in a list item but its words and the lists nested in it. A picture inserted in the editor is held in memory
as a data URL; saving writes it beside the file as `<name> 图1.png`… (`keep_pictures`, the same names and links as a
Word file saved as Markdown) and the file links to it, and saving again into the same folder reuses that file while it
is still there. Data URLs that were already in the file stay where they are.

**Pasted pictures.** Words copied from Word or WPS point to their pictures in the temporary folder
(`file:///…/clip_image001.png`), and words copied from a browser to the pictures' web addresses; the page can show
neither, and a Word file can't be saved with them. Once a paste or a drop is in, each such picture is read in as a data
URL, as one inserted from the toolbar is (`paste_picture` for a file on this computer, never one on another computer;
`fetch_picture` for a web address, fetched once over https with the system's own HTTP stack, `dotany_base::net`). A picture that
can't be read is taken out. Picture bytes alone on the clipboard, such as a screenshot, go in as an inserted picture.

**Word.** A paragraph, table or picture the editor can represent is read into a block that remembers its exact XML.
Saving rewrites only the blocks that changed and copies every other part of the package without recompressing it. A
block holding something that cannot be edited (a table of contents field inside a paragraph, a field running over
several paragraphs or holding another field, an endnote reference, a text box) is shown locked: it cannot be deleted or
typed over, and stays byte for byte.

A simple field in a paragraph (a cross-reference `REF` or `PAGEREF`, a caption number `SEQ`, `PAGE`, `NUMPAGES`,
`STYLEREF`) leaves the paragraph editable. The field is one character wide in the paragraph's words, like an equation,
and is drawn as the result the file shows. It cannot be typed into, it is deleted whole, and it is written back exactly
as the file had it, so Word works its result out again when fields are updated. Copied, it pastes as its words.

An equation in a paragraph is part of the paragraph, one character wide wherever its words are counted. The reader
(`math.rs`) gives it three ways: the file's own Office Math, kept to be written back untouched; MathML, which the page
draws; and Word's one-line writing of it (its linear format, as `∑_(i=1)^n▒x_i`), which is what is edited. Selecting an
equation opens a card above the text with that line, and the format bar turns into equation tools; `src/equation.js`
reads the line into MathML as it is typed and, on saving, into Office Math in the equation's own font and size, which
`math.rs` checks before it goes into the file. Alt+= adds a new one. An equation alone in its paragraph is set on a line
of its own, as Word sets it. One the line cannot hold all of (an accent, a box, a bracket on one side only) is drawn and
kept but not offered for editing; in a locked block, an equation is drawn over its words spelled out on one line
(C₆Cl₆, 10^(5.7)), so find and the word count read it. Right-clicking an equation copies it for Word as MathML, which
Word pastes as an equation it can edit.

Links and footnotes are part of their paragraph too. A link is a mark on its words; one left as it was is written back
with its original `w:hyperlink` tag, and a changed or new one gets a relationship of its own (or `w:anchor` for an
address starting with `#`) and Word's Hyperlink style. A footnote is one character in the text, its words listed at the
end of the article; `docx/notes.rs` rewrites only the entries whose words changed, adds entries for new ones, removes
those no longer referred to, and creates the footnotes part when a file has none. A footnote of more than one plain
paragraph is shown and kept but not offered for editing. Clicking a link or a footnote opens the same card as an
equation (`src/notes.js`); Ctrl+K and Ctrl+Alt+F make new ones, as in Word, and the right-click menu offers both.
Ctrl+click opens a web link in the browser, once the family's link card (`shared/web/link-ask.js`) has shown the
address and Open is pressed; the card's own Open button sends it straight there, since the address is in the card.

A run's fonts are read from its `w:rFonts`, a theme font looked up in the theme, and the element stays among the run's
other properties; it is rewritten only where a name changed, and then only the names that did, as Word writes them
(`w:ascii`, `w:hAnsi` and `w:cs` for letters, `w:eastAsia` for Chinese, Japanese and Korean). Words in another font than
the body's are drawn in it; words in the body font are drawn as the rest of the body. The format bar's font button
(`src/fonts.js`) lists the computer's fonts as PDF lists them: a Chinese, Japanese or Korean font sets every character,
any other sets the letters and leaves the East Asian font as it was.

Strikethrough, superscript and subscript, and highlighting are read from `w:strike`, `w:vertAlign` and `w:highlight`
and written back the same way. Strikethrough, superscript and subscript are in the right-click menu over selected
words (Ctrl+= and Ctrl+Shift+= zoom the page, as everywhere in the family), and the highlighter's colours are under the
text colours. The editor turns on the system's spellcheck;
in a Word document Shift and right-click opens the system's menu with its suggestions.

The header and footer (`docx/margins.rs`) are those of the document's last section. One holding a single paragraph of
words, with at most a `PAGE` field among them, can be edited: its words are rewritten around the field, which is kept
as it was. Anything else (pictures, several paragraphs, a different first page or odd and even pages, headers that
change from section to section) is shown and kept. A document with none gets a header or footer part of its own when
one is typed. In page view (`src/margins.js`) they are drawn in each sheet's margins with the page numbers filled in;
clicking one opens the same card as an equation, where the page number is a token the # button puts in or takes out.

A table's borders are read from its `w:tblBorders` and each cell's fill from its `w:shd`; the rule under a header row
is each first-row cell's own bottom border (`w:tcBorders`), as Word keeps it. The table bar's Borders and Shading opens
a side panel (`src/table-format.js`) that sets which edges have a line, one line style, weight and colour for all of
them, a fill for the selected cells or the whole table (both with the family's custom colour after their swatches), and four one-click looks: all borders, outside borders, the
three-line table (1.5 pt above and below, 0.75 pt under the header) and none. Only what changed is written back
(`src/docx-view.js`): a changed edge is rewritten in place among the table's other properties, and a table nobody
touched keeps its `w:tblPr` byte for byte. When the fill or header rule of a cell merged down changes, the cells that
continue it below are written again from it. A table whose borders are Word's plain grid is drawn with the editor's own
light lines; any other is drawn as the file sets it, Word's automatic colour following the theme's text colour.

A table of contents is Word's own: a `Table of Contents` content control, or a `TOC` field over several paragraphs,
read as one block. It is drawn from the headings as they are now, with their pages in page view, and each entry goes to
its heading (`src/toc.js`). While the headings are as they were it is written back as it was; otherwise it is written
as a new `TOC` field whose result is the current entries, which Word can update in turn. The right-click menu inserts
one.

Tracked changes: words put in (`w:ins`) and taken out (`w:del`) are read as marks on a paragraph's words, and a
paragraph's end put in or taken out as a mark on the paragraph (`mark`); what was put in is drawn underlined, what was
taken out struck through, the end as a paragraph sign after the words. Such a paragraph is edited like any other, and
written back with its changes' ids, authors and dates. In a document with Track Changes switched on
(`w:trackRevisions`), editing records changes the way Word does (`src/track.js`): words typed are marked as put in,
words taken out stay struck through, a paragraph split or joined marks the end it made or took out, and words the same
person put in and takes out again simply go; changes are signed with the name set for comments. Changes of look are made
untracked. The right-click menu accepts or rejects a paragraph's changes, or every change in the document. A paragraph
whose changes the editor can't hold as marks (words moved, a change of look to undo, a field or footnote put in) is
shown with them and can't be typed in (`docx/revisions.rs`); accepted or rejected it becomes an ordinary paragraph, and
one whose changes can't be settled as one paragraph is kept as it is.

Pictures in a locked block, a table cell's included, are shown where they stand. Sizes are drawn as the file sets them, 12 pt at the editor's usual 17px and every other size in that
proportion; text that names no size is drawn at the file's body size (its default paragraph style, else its document
default). The size menu lists sizes in points, with their Chinese names (五号, 小四) on a Chinese screen. If the file as a whole cannot be kept exactly
(editing protection, the strict format, an unusual layout) it opens read only and offers
Save As, which copies the bytes. If nothing changed, nothing is written. A picture never goes inside a table cell: it
goes after the table.

**doc, RTF and ODT** are read, never written. A reader turns the file into the editor's blocks, those become a Word
document in memory, and the window shows it locked, with a notice that offers Save As. Save As writes that Word
document, as shown, as a new `.docx` and the window moves to it; Markdown, plain text and PDF are offered too and leave
the window where it is. Which reader is used follows from the file's first bytes: an RTF or a Word 2007+ file named `.doc`
opens too, and is just as read only. A file no reader can take is refused with a notice.

What comes across, in all three: paragraphs and their words; bold, italic, underline, size and colour; alignment, line
spacing as a multiple, spacing before and after, indents; headings 1 to 3; bulleted and numbered lists, nested; tables,
with their column widths and merged cells; PNG, JPEG and GIF pictures; tabs, line breaks, and the words a field shows (a
date, a page reference, a table of contents). A picture inside a line of words stands on a line of its own between them.
In a list whose levels mix bullets and numbers, each kind becomes its own Word list.

What does not come across, and makes the notice say that some content cannot be shown and will not be in the new file:
footnotes and endnotes, comments, text boxes and shapes, embedded objects and equations, pictures in other formats (WMF,
EMF, BMP, TIFF), a picture in a table cell, links (the words stay, the address does not), symbols from symbol fonts,
nested tables (their words stay in the outer cell), tracked changes (the text as it now reads is kept), headers and
footers with words in them, and rows shorter than the others (filled out with empty cells). Left out without a notice,
as formatting: fonts, highlighting, strikethrough, small and all capitals, superscript and subscript, heading levels 4
and below (plain paragraphs), exact line heights, page size, columns and sections. Hidden text is not shown, as in Word.

- **doc**: Word 97–2003, read through the file's piece table, so fast-saved files read too. Word 6 and 95 (an older
  layout), encrypted files and files with a damaged container are refused. The rare one-property form of a piece's own
  properties (Prm0) is not applied. It uses the `cfb` crate for the container.
- **rtf**: Word's list tables and the older `\pn` numbering (WordPad), headings from the style sheet, code pages by each
  font's character set (`\fcharset0` is Windows-1252), `\u` with its fallback skipped, pictures as hex or `\bin`.
- **odt**: `content.xml` with the named styles of `styles.xml`, list styles by level, sections and indexes as their
  words, text hidden by its style left out. Encrypted packages are refused. Repeated rows and columns stop at 200.

**Sizes.** Above 20 MB, and for every `.log`, the file opens in the long scroll. In the long scroll a line longer than
64 KB is shown cut short; the file is not touched. doc, rtf and odt have no size limit.

**DOS text art.** `.nfo`, `.diz` and `.ans` files are written in IBM code page 437, which the encoding library does not
have, so its 256 characters are in `art.rs`. The text stops at DOS's end of file, a Ctrl-Z that ends the file or comes
right before an artist's record (SAUCE, with its comments COMNT); a Ctrl-Z anywhere else is CP437's arrow and is drawn
as one. A file that is already Unicode is read as UTF-8. An `.ans` is drawn on an 80-column screen with its colour and
cursor codes; nothing else in it runs, and the screen cannot grow without bound.

## Windows and the Mac

- **Windows.** Each window is a window of the one program; the window has no system title bar, and the page draws the
  top bar and its buttons. `windows-app-manifest.xml` asks for version 6 of the common controls, which the file dialogs
  use, and declares Windows 10 and 11 support, which Windows requires before it shows the snap layouts over the maximise
  button. Saving swaps the file in with `ReplaceFileW`.
- **The Mac.** One program shows every window, and a new window opens cascaded from the one in front. Files opened in
  Finder, or with the Dock icon, come to the program as they arrive: a file that is already open brings its window
  forward, an empty window takes the file, and any other opens in a window of its own. `Info.plist` lists Markdown, JSONC,
  TOML, INI, JavaScript modules, TypeScript and JSX, subtitles and text art as the types Text is the default for, and plain text,
  logs, Word, RTF, OpenDocument text, JSON, YAML, XML, Python, JavaScript, HTML and CSS as the types it also opens.
  The open dialog is the family's sheet on the window. Find and replace is Option-Command-F, because Command-H hides
  the program. In the long scroll the trackpad's own momentum is used, and Command-Up and Command-Down are Home and End.
  A save is forced to the disk itself before the name changes, and it keeps the old file's extended attributes (Finder
  tags and comments) and creation date.

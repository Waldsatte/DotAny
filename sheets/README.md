# DotAny Sheets — XLSX, CSV, SQLite & DBF Spreadsheet Editor

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Sheets views and edits spreadsheets and database tables locally without modifying the source file until you save.
It is a [Tauri 2](https://tauri.app) app (`src/` plain JavaScript bundled with esbuild + `src-tauri/` Rust backend)
running on Windows (WebView2) and Apple silicon macOS.

## Supported Formats

Formats are identified by file magic bytes rather than extensions alone. A workbook with a password (ECMA-376 Agile or
Standard Encryption, via `dotany-office-lock`) asks for it, opens, and is saved with it again; Save As can change or
remove it. Workbooks encrypted any other way (a certificate, an unknown cipher) and non-spreadsheet files are rejected
with a notice. Tab- or comma-delimited text saved with a `.xls` extension opens as read-only TSV/CSV. A web page of
tables (what many systems export as `.xls`, including Excel's own "Web Page" format with its `_files` folder) or an
Excel 2003 XML Spreadsheet under a `.xls` or `.xlsx` name opens editable, with its formatting, and is saved as XLSX.

| Format | Opens | Saves As |
| :--- | :--- | :--- |
| XLSX | Editable | XLSX, CSV, TSV |
| CSV, TSV | Editable | CSV, TSV, XLSX |
| XLSM | View-only (macros never loaded or executed) | XLSX (macros stripped), CSV, TSV |
| Web page / XML Spreadsheet 2003 named `.xls` or `.xlsx` | Editable | XLSX, CSV, TSV |
| XLS, ODS, XLSB, FODS | View-only | XLSX, CSV, TSV |
| DBF (dBase, FoxPro, shapefile tables) | View-only | XLSX, CSV, TSV |
| SQLite (`.sqlite`, `.sqlite3`, `.db`) | View-only | XLSX, CSV, TSV |

## Features

- **Grid editing & navigation**: Keyboard navigation, corner drag-fill, `Ctrl+Arrow` jumps, fill down/right (`Ctrl+D`,
  `Ctrl+R`) and fill series (numbers, dates, months, weekdays, numbered text; double-click the fill handle to fill as
  far as the column beside it), AutoSum (`Alt+=`), formula reference toggling and repeating the last action (`F4`),
  clipboard copy/paste with external spreadsheets as text and as an Excel-compatible HTML table (values, formulas,
  looks, merged cells, widths) and paste special (`Ctrl+Alt+V`, values only `Ctrl+Shift+V`, formats, formulas,
  transpose, skip blanks), right-click menus for cells, rows, columns and sheet tabs, row/column insert & delete
  (`Ctrl+Plus`, `Ctrl+Minus`), cells inserted or deleted with the rest shifted, copied cells inserted, a selection
  dragged by its border to move it (`Ctrl` to copy), several blocks selected with `Ctrl`, unmerge and fill, remove
  duplicates, text to columns, sheet rename, tab colour, hide and unhide sheets, grid lines on or off, auto-fit and
  manual column widths, multi-sheet tabs, column filtering and sorting (non-destructive view
  filters, with option to export filtered view), find & replace, selection summary (sum, average, count, numerical
  count, max, min, as chosen), undo/redo, persistent zoom (`Ctrl+Scroll`, `Ctrl+=`; also `Ctrl+-`/`0` with no table
  open, since with one they delete cells and hide the column, as in Excel), Save (`Ctrl+S`), Save As (`Ctrl+Shift+S`),
  and printing.
- **Formulas as they are typed**: each reference in its own colour with a box of that colour over its cells, references
  written by clicking or dragging over cells (or with the arrow keys), function names offered while one is typed with a
  card that explains the argument the caret is in, and the bracket pair at the caret lit. Text a spreadsheet would turn
  into something else (`0012`, long ID numbers, `1-2`) stays as typed; where it could be a date, a quiet note beside
  the cell offers the date.
- **Format bar**: number formats (with decimal places and custom format codes), font and size, bold, italic, underline,
  strikethrough, text and fill colours, alignment, indent, wrapping, merged cells, borders, the format painter,
  conditional formats, frozen panes, and Insert (charts, pivot tables, pictures, comments). Also hidden and grouped rows
  and columns, row heights, and print settings (margins, orientation, title rows on every page, fit to one page). Cell
  styles read from XLSX, XLS, web pages and XML Spreadsheet 2003 are shown and kept.
- **Side panels and objects**: a filter panel per column (values with their counts, search, ascending, descending or
  the original order, which moves the rows themselves, repeated values marked in the sheet); conditional formats (data
  bars, colour scales, icon sets, highlighted values) for the selection; comments with replies; a link (`Ctrl+K`) or a
  list of choices for the selected cells; charts inserted from the selection and edited (type, cells read, title,
  legend, colour, data labels, gridlines, rows and columns swapped, on a sheet of their own); pivot tables on a sheet of
  their own (groups in levels with subtotals, a field across, sums, averages, counts, maximum and minimum, filters,
  groups opened and closed), saved as values with their looks; pictures inserted and replaced; pictures, shapes and
  charts picked, moved and sized with their handles. All of it is undone with `Ctrl+Z` and saved into the XLSX.
- **Info panel & encoding switcher**: Shows format, sheet/row/column counts, charts, pivot tables, macros, and CSV/TSV
  delimiter/encoding with one-click re-decoding (UTF-8, GBK, Big5, Shift JIS) and target encoding selection on save.
- **Around the file**: compare the sheet with another version of the file or another sheet of the workbook
  (changed cells, added and removed rows, formula results that followed); quiet notes on cells that look wrong
  (invisible spaces at either end, values outside a cell's list, a total that misses the row above it, one number typed
  into a column of formulas); unsaved work kept a moment after each change and offered when the file is opened again;
  a CSV or TSV of more than 1,000,000 rows opens only for looking or as its first 1,000,000 rows.
- **Headless CLI jobs**: Supports `dotany` CLI `save` and `edit` jobs (`@dotany/web/job.js`) for setting cells/formulas
  and sorting rows without showing a window.

## Building

From this directory, with Node.js and stable Rust (MSVC toolchain on Windows):

```powershell
npm ci
npx tauri build --no-bundle
```

This runs `node scripts/build.mjs` (generating `dist/`, `src/icons.js`, and `src/notices.generated.js`) and builds
`dotany-sheets.exe` in `release/` under `CARGO_TARGET_DIR` (or `src-tauri/target`).

## Code Layout

- **Rust backend (`src-tauri/src/app.rs`)**: `TOOL` metadata, per-window file state, format sniffing (`judge`), and IPC
  commands (`open_file`, `sheet_bytes`, `sheet_model`, `sheet_text`, `sheet_opened`, `sheet_failed`, `sheet_new`,
  `save_xlsx`, `save_text`; `compare_*` hold a second workbook to compare with; `journal_*` keep a copy of unsaved work
  in the program's data folder; `picture_pick` reads a picture chosen to put on a sheet). `src-tauri/src/author.rs`
  gives the signed-in person's name that new comments are signed with (`comment_author`).
- **Shared crates**:
  - `dotany-table` (`../shared/table`): CSV/TSV encoding (`text.rs`), surgical XLSX ZIP patching (`package.rs`),
    XLS/XLSB/ODS/FODS via `calamine` (`legacy.rs`) with XLS formatting read from the BIFF8 records (`biff.rs`,
    `biffchart.rs`), web-page tables (`html.rs`) and XML Spreadsheet 2003 (`xml2003.rs`) read into the same cells and
    layers (`layers.rs`, `style.rs`; helped by `markup.rs`, a forgiving HTML/XML tokenizer, `r1c1.rs` and
    `base64.rs`), custom DBF reader (`dbf.rs`), and read-only SQLite reader (`sqlite.rs`).
  - `dotany-base` (`../shared/rust`): window, atomic saves, settings, recents, watchers, and platform layer.
- **Frontend (`src/`)**:
  - `main.js`: the window around the table: opening and saving, selection, filtering/sorting of the view, find &
    replace, undo, sheet tabs, and CLI job handlers.
  - `grid/`: the table on screen — `draw.js` (only the rows and columns in view are built; frozen panes, merged
    cells, borders, pictures, shapes and charts over the cells), `geometry.js` (row and column offsets), `look.js`
    (a cell's look as CSS), `cf.js` (conditional formats drawn), `chart.js` (charts drawn as SVG).
  - `editor.js`: typing into a cell and the formula well; `typing.js`: what is being typed read as it is typed
    (a formula's pieces and colours, pointing at cells, the function at the caret); `funcs.js`: what each function
    takes, for the list and card shown while a formula is typed; `note.js`: the quiet note beside a cell.
  - `sheet.js`: data model, delimited parser/writer, and formula engine.
  - `xlsx.js`: OOXML workbook reader/patcher; `ooxml.js`: the parts around the cells (theme and indexed colours,
    drawings, charts, comments and threaded comments).
  - `numfmt.js`: Excel number-format codes (sections, conditions, colours, dates, fractions, Chinese numerals).
  - `style.js`: cell styles (lookup cell → row → column, shared new styles, CSS); `layers.js`: what a sheet holds
    besides its cells, kept in place when rows, columns or cells move.
  - `edit.js`: headless CLI edit validation and row sorting.
  - `handling.js`: the cell, row, column and sheet-tab menus, the clipboard and paste special, rows, columns and cells
    put in and taken out, fill series, moving a block by its border, several blocks, `F4`, the selection's figures;
    `clip.js`: the clipboard's HTML table both ways (Excel's, web pages', Google Sheets') and sheet references moved
    or renamed; `series.js`: what a fill carries on with; `restructure.js`: rows and columns put in or taken out of a
    sheet, and a sheet renamed everywhere it is named.
  - `fmtbar.js`: the format bar under the top bar and its menus, hidden and grouped rows and columns, row heights,
    print settings; `fmt-actions.js`: what those do to a sheet (styles, borders, merges, groups, number format codes).
  - `files.js`: what happens around the file: `compare.js` with `diff.js` (row matching), `health.js` with `checks.js`
    (the notes about cells), `recover.js` with `journal.js` (unsaved work kept), and `ask.js` (a question over the window).
  - `panels/`: the side panels and what sits over the sheet, set up by `index.js` — `filter.js` (values with counts,
    sorting that moves the rows, repeated values marked), `cf.js` (conditional formats), `comments.js`, `linecard.js`
    (the one-line card for a link or a list of choices), `chart.js` (inserting and editing charts), `pivot.js` (a pivot
    table on a sheet of its own), `objects.js` (picking, moving and sizing pictures, shapes and charts; inserting
    pictures); `model.js` holds the parts that need no page (lists, chart series from cells, a pivot table worked out
    as cells). They meet the rest through `hooks.js`, an object each part puts its entry points on.
  - `backend.js`, `lang/`, `styles.css`.

## Architecture & Implementation Details

- **Formula engine (`sheet.js`)**: Parses formulas into an AST with short-circuit evaluation (`IF`, `IFERROR`) across
  75 Excel functions (math, statistics, `SUMIF(S)`/`COUNTIF(S)`/`AVERAGEIF(S)`/`MAXIFS`/`MINIFS`,
  `VLOOKUP`/`HLOOKUP`/`INDEX`/`MATCH`/`XLOOKUP`/`CHOOSE`, logical, string, date/time, type checks, cross-sheet refs,
  and defined names). Unknown functions retain their cached Excel values.
- **Surgical XLSX patching**: Only modified sheets regenerate `<sheetData>`; untouched cells keep their original XML
  verbatim (re-addressed if rows/columns shift), new text writes as inline strings (leaving `sharedStrings.xml`
  untouched), and all untouched ZIP parts (charts, pivot tables/caches, drawings, comments, styles, themes) copy raw
  compressed bytes via `raw_copy_file`. A sheet's other layers (styles, column widths, row heights, merges, panes,
  links, validation, conditional formats, notes, pictures, shapes, charts, print settings) are read into the sheet and
  written back only when they changed: new styles are appended to `styles.xml` (existing ones keep their indices),
  items nobody changed keep their own XML, and new pictures are written as binary parts. `calcChain.xml` is removed and `fullCalcOnLoad` is set so Excel recalculates on
  next open.
- **Structural reference shifting**: Inserting or deleting rows/columns updates formulas across all sheets, merged
  cells, conditional formatting, data validation, hyperlinks, filters, views, defined names, chart ranges, pivot cache
  sources, and tables (converting deleted targets to `#REF!`).
- **CSV/TSV fidelity**: Unchanged rows serialize verbatim with original quoting and line endings; changed rows quote
  only modified fields that require quoting. Unencodable characters abort saving with a clear notice.
- **Legacy & database formats**:
  - **XLS / XLSB / ODS / FODS**: Read via `calamine` 0.38. Because `calamine` garbles cross-sheet XLS formulas and
    XLSB shared formulas, untrusted formulas fall back to cached values (`xls_formula_trusted` in `legacy.rs`); ODS
    formulas convert `[.A1:.A3]` to `A1:A3`. An XLS's formatting (fonts, fills, borders, number formats, column
    widths, row heights, merges, frozen panes, hidden sheets, tab colours, links, notes, list validations, value
    conditional formats, page setup, pictures, shapes and charts) is read from its BIFF8 records; anything that can't
    be read leaves the values as they are.
  - **Web pages and XML Spreadsheet 2003 named `.xls`**: Tables (including `colspan`/`rowspan` merges, Excel's `x:num`,
    `x:fmla` and `mso-number-format` attributes, CSS classes and inline styles, links, comments and pictures, and the
    sheets of a workbook saved as a web page) and XML Spreadsheet styles, R1C1 formulas, comments, validations and
    names are read into the same cells and layers as XLSX.
  - **DBF**: Reads header codepage (or auto-detects GBK/CJK), FoxPro types, and `.fpt`/`.dbt` memo files; skips deleted
    records.
  - **SQLite**: Opens `immutable` read-only (copying `-wal`/`-journal` companions to a temp folder when present) with
    triggers, extensions, and untrusted schemas disabled. Caps display at 100,000 rows/table and 2,000,000 cells total
    (minimum 1,000 rows/table); non-text blobs display as hex (`0x...`).
- **Virtualization**: Renders only visible rows/columns so 100,000-row sheets scroll smoothly.
- **Not implemented**: Editing pivot tables already in a file (they are kept as they are; new ones are made as values on
  a sheet of their own); writing XLS/XLSB/ODS/DBF/SQLite; arbitrary SQL queries; whole-column ref shifting (`A:A`);
  evaluating array formulas.

## Platform Notes (Windows & macOS)

- **Windows**: One process per workbook, frameless custom title bar, Windows 10/11 Snap Layouts manifest.
- **macOS**: Single process with one window per workbook (`builder_per_window`), document types and localized names
  generated by `shared/scripts/mac-plist.mjs`.

# DotAny Sheets — XLSX, CSV, SQLite & DBF Spreadsheet Editor

> Part of [DotAny](../README.md) · [Website & Live Demo](https://dotany.app/) · [Download](https://github.com/Waldsatte/DotAny/releases)

DotAny Sheets views and edits spreadsheets and database tables locally without modifying the source file until you save.
It is a [Tauri 2](https://tauri.app) app (`src/` plain JavaScript bundled with esbuild + `src-tauri/` Rust backend)
running on Windows (WebView2) and Apple silicon macOS.

## Supported Formats

Formats are identified by file magic bytes rather than extensions alone. Password-protected workbooks (`EncryptionInfo`)
and non-spreadsheet files are rejected with a notice. Tab- or comma-delimited text saved with a `.xls` extension opens
as read-only TSV/CSV.

| Format | Opens | Saves As |
| :--- | :--- | :--- |
| XLSX | Editable | XLSX, CSV, TSV |
| CSV, TSV | Editable | CSV, TSV, XLSX |
| XLSM | View-only (macros never loaded or executed) | XLSX (macros stripped), CSV, TSV |
| XLS, ODS, XLSB, FODS | View-only | XLSX, CSV, TSV |
| DBF (dBase, FoxPro, shapefile tables) | View-only | XLSX, CSV, TSV |
| SQLite (`.sqlite`, `.sqlite3`, `.db`) | View-only | XLSX, CSV, TSV |

## Features

- **Grid editing & navigation**: Keyboard navigation, corner drag-fill, `Ctrl+Arrow` jumps, fill down/right
  (`Ctrl+D`, `Ctrl+R`), AutoSum (`Alt+=`), formula reference toggling (`F4`), clipboard copy/paste with external
  spreadsheets, row/column insert & delete, auto-fit and manual column widths, multi-sheet tabs, header-row toggle,
  column filtering and sorting (non-destructive view filters, with option to export filtered view), find & replace,
  selection summary (sum/average/count), undo/redo, persistent zoom (`Ctrl+Scroll`, `Ctrl+=`/`-`/`0`), Save (`Ctrl+S`),
  Save As (`Ctrl+Shift+S`), and printing.
- **Info panel & encoding switcher**: Shows format, sheet/row/column counts, charts, pivot tables, macros, and CSV/TSV
  delimiter/encoding with one-click re-decoding (UTF-8, GBK, Big5, Shift JIS) and target encoding selection on save.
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
  `save_xlsx`, `save_text`).
- **Shared crates**:
  - `dotany-table` (`../shared/table`): CSV/TSV encoding (`text.rs`), surgical XLSX ZIP patching (`package.rs`),
    XLS/XLSB/ODS/FODS via `calamine` (`legacy.rs`), custom DBF reader (`dbf.rs`), and read-only SQLite reader
    (`sqlite.rs`).
  - `dotany-base` (`../shared/rust`): window, atomic saves, settings, recents, watchers, and platform layer.
- **Frontend (`src/`)**:
  - `main.js`: virtualized grid, editing, filtering/sorting, UI panels, and CLI job handlers.
  - `sheet.js`: data model, delimited parser/writer, and formula engine.
  - `xlsx.js`: OOXML workbook reader/patcher.
  - `edit.js`: headless CLI edit validation and row sorting.
  - `backend.js`, `lang/`, `styles.css`.

## Architecture & Implementation Details

- **Formula engine (`sheet.js`)**: Parses formulas into an AST with short-circuit evaluation (`IF`, `IFERROR`) across
  ~80 Excel functions (math, statistics, `SUMIF(S)`/`COUNTIF(S)`/`AVERAGEIF(S)`/`MAXIFS`/`MINIFS`,
  `VLOOKUP`/`HLOOKUP`/`INDEX`/`MATCH`/`XLOOKUP`/`CHOOSE`, logical, string, date/time, type checks, cross-sheet refs,
  and defined names). Unknown functions retain their cached Excel values.
- **Surgical XLSX patching**: Only modified sheets regenerate `<sheetData>`; untouched cells keep their original XML
  verbatim (re-addressed if rows/columns shift), new text writes as inline strings (leaving `sharedStrings.xml`
  untouched), and all untouched ZIP parts (charts, pivot tables/caches, drawings, comments, styles, themes) copy raw
  compressed bytes via `raw_copy_file`. `calcChain.xml` is removed and `fullCalcOnLoad` is set so Excel recalculates on
  next open.
- **Structural reference shifting**: Inserting or deleting rows/columns updates formulas across all sheets, merged
  cells, conditional formatting, data validation, hyperlinks, filters, views, defined names, chart ranges, pivot cache
  sources, and tables (converting deleted targets to `#REF!`).
- **CSV/TSV fidelity**: Unchanged rows serialize verbatim with original quoting and line endings; changed rows quote
  only modified fields that require quoting. Unencodable characters abort saving with a clear notice.
- **Legacy & database formats**:
  - **XLS / XLSB / ODS / FODS**: Read via `calamine` 0.38. Because `calamine` garbles cross-sheet XLS formulas and
    XLSB shared formulas, untrusted formulas fall back to cached values (`xls_formula_trusted` in `legacy.rs`); ODS
    formulas convert `[.A1:.A3]` to `A1:A3`.
  - **DBF**: Reads header codepage (or auto-detects GBK/CJK), FoxPro types, and `.fpt`/`.dbt` memo files; skips deleted
    records.
  - **SQLite**: Opens `immutable` read-only (copying `-wal`/`-journal` companions to a temp folder when present) with
    triggers, extensions, and untrusted schemas disabled. Caps display at 100,000 rows/table and 2,000,000 cells total
    (minimum 1,000 rows/table); non-text blobs display as hex (`0x...`).
- **Virtualization**: Renders only visible rows/columns so 100,000-row sheets scroll smoothly.
- **Not implemented**: Editing charts, pivot tables, conditional formatting, or merged cells; writing XLS/XLSB/ODS/DBF/
  SQLite; arbitrary SQL queries; whole-column ref shifting (`A:A`); evaluating array formulas; persisting dragged column
  widths in patched XLSX files.

## Platform Notes (Windows & macOS)

- **Windows**: One process per workbook, frameless custom title bar, Windows 10/11 Snap Layouts manifest.
- **macOS**: Single process with one window per workbook (`builder_per_window`), document types and localized names
  generated by `shared/scripts/mac-plist.mjs`.

//! Every command and option, written once. The command line's parser, `--help` and the MCP server's tool list are all
//! made from these tables, so a name, a parameter or a description is never written twice.

/// What an option takes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Takes {
    /// On or off: `--normalize`.
    Flag,
    /// Text: `--password secret`, `--to pdf`.
    Text,
    /// A whole number: `--width 800`.
    Number,
    /// Numbers and spans: `--pages 1-3,7`.
    Range,
    /// Times in a video or audio file: `--at 0:30,1:15`.
    Times,
    /// Text, given as often as needed: `--find one --find two`. Over MCP, a list of strings.
    List,
}

#[derive(Debug)]
pub struct Opt {
    pub name: &'static str,
    pub takes: Takes,
    /// What the value looks like, in `--help`: `N-M`.
    pub hint: &'static str,
    pub about: &'static str,
}

/// What a command is given besides its options.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Given {
    /// One file.
    File,
    /// One file or more.
    Files,
    /// Words to search for.
    Query,
    /// Nothing.
    Nothing,
}

#[derive(Debug)]
pub struct Verb {
    pub name: &'static str,
    pub given: Given,
    /// One line, said first: what it does.
    pub summary: &'static str,
    /// More, when it helps: what comes back, rules worth knowing.
    pub about: &'static str,
    pub opts: &'static [&'static str],
    /// Real uses: the command, then what it does.
    pub examples: &'static [(&'static str, &'static str)],
    /// Offered as a tool over MCP.
    pub tool: bool,
    /// What an option, or the file, files or words it is given (`file`, `files`, `query`), means for this command when
    /// that differs from the shared description.
    pub notes: &'static [(&'static str, &'static str)],
}

pub const OPTS: &[Opt] = &[
    Opt {
        name: "pages",
        takes: Takes::Range,
        hint: "N-M",
        about: "Pages or slides to include (1-based), e.g. 3, 1-5, 2,4,9-12, 10-.",
    },
    Opt { name: "chapters", takes: Takes::Range, hint: "N-M", about: "Book chapters to include (1-based)." },
    Opt {
        name: "part",
        takes: Takes::Number,
        hint: "N",
        about: "Chunk index for long unpaginated documents (1-based).",
    },
    Opt { name: "sheet", takes: Takes::Text, hint: "NAME", about: "Workbook sheet name to read." },
    Opt { name: "rows", takes: Takes::Range, hint: "N-M", about: "Row range to read per sheet (1-based)." },
    Opt {
        name: "entry",
        takes: Takes::Text,
        hint: "PATH",
        about: "Path of a file inside an archive to read directly.",
    },
    Opt { name: "password", takes: Takes::Text, hint: "TEXT", about: "Password for encrypted files." },
    Opt {
        name: "at",
        takes: Takes::Times,
        hint: "TIMES",
        about: "Video timestamps to capture (e.g. 90, 1:30, 0:01:30.5; comma-separated).",
    },
    Opt {
        name: "to",
        takes: Takes::Text,
        hint: "FORMAT",
        about: "Target format (e.g. pdf, docx, md, png, xlsx, csv, mp3).",
    },
    Opt {
        name: "width",
        takes: Takes::Number,
        hint: "PX",
        about: "Target width in pixels (preserves aspect ratio if height is omitted).",
    },
    Opt {
        name: "height",
        takes: Takes::Number,
        hint: "PX",
        about: "Target height in pixels (preserves aspect ratio if width is omitted).",
    },
    Opt {
        name: "crop",
        takes: Takes::Text,
        hint: "X,Y,W,H",
        about: "Crop rectangle in pixels from the top-left corner.",
    },
    Opt {
        name: "rotate",
        takes: Takes::Number,
        hint: "DEG",
        about: "Rotate clockwise by 90, 180, or 270 degrees (for PDFs, applies to --pages or all pages).",
    },
    Opt {
        name: "keep-pages",
        takes: Takes::Range,
        hint: "N-M",
        about: "Keep only these PDF pages, in the given order.",
    },
    Opt { name: "delete-pages", takes: Takes::Range, hint: "N-M", about: "Remove these pages from a PDF." },
    Opt { name: "trim", takes: Takes::Times, hint: "FROM,TO", about: "Audio time range to keep (e.g. 0:05,1:30)." },
    Opt { name: "fade-in", takes: Takes::Times, hint: "SECONDS", about: "Audio fade-in duration in seconds." },
    Opt { name: "fade-out", takes: Takes::Times, hint: "SECONDS", about: "Audio fade-out duration in seconds." },
    Opt { name: "normalize", takes: Takes::Flag, hint: "", about: "Normalize audio loudness." },
    Opt { name: "title", takes: Takes::Text, hint: "TEXT", about: "Audio title tag." },
    Opt { name: "artist", takes: Takes::Text, hint: "TEXT", about: "Audio artist tag." },
    Opt { name: "album", takes: Takes::Text, hint: "TEXT", about: "Audio album tag." },
    Opt { name: "quality", takes: Takes::Number, hint: "10-100", about: "JPEG and WebP output quality (default: 85)." },
    Opt {
        name: "find",
        takes: Takes::List,
        hint: "TEXT",
        about: "Text to change, every occurrence; each pairs with the --replace in the same place.",
    },
    Opt {
        name: "replace",
        takes: Takes::List,
        hint: "TEXT",
        about: "What the --find in the same place becomes; empty removes it.",
    },
    Opt {
        name: "redact",
        takes: Takes::List,
        hint: "TEXT",
        about: "Text to black out in a PDF, every occurrence in any case; a page with a redaction is saved as a picture, so the words underneath are gone for good.",
    },
    Opt {
        name: "fill",
        takes: Takes::List,
        hint: "NAME=VALUE",
        about: "A PDF form field and its value; a checkbox takes true or false.",
    },
    Opt {
        name: "add-pages",
        takes: Takes::List,
        hint: "FILE",
        about: "JPG or PNG pictures to add to a PDF as pages, in order.",
    },
    Opt {
        name: "after",
        takes: Takes::Number,
        hint: "N",
        about: "The page --add-pages go after; 0 puts them first (default: at the end).",
    },
    Opt {
        name: "shrink",
        takes: Takes::Text,
        hint: "LEVEL",
        about: "Make a PDF smaller, as Save As does: balanced, or compact for smaller still.",
    },
    Opt {
        name: "comment-on",
        takes: Takes::List,
        hint: "TEXT",
        about: "Words in a Word document to comment on (the first occurrence); pairs with --comment.",
    },
    Opt {
        name: "comment",
        takes: Takes::List,
        hint: "TEXT",
        about: "The comment for the --comment-on in the same place.",
    },
    Opt {
        name: "append",
        takes: Takes::Text,
        hint: "MARKDOWN",
        about: "Markdown added at the end of a Word document, in the document's own styles.",
    },
    Opt {
        name: "set",
        takes: Takes::List,
        hint: "CELL=VALUE",
        about: "A cell and its new value, e.g. B3=42; a value starting with = is a formula.",
    },
    Opt {
        name: "sort",
        takes: Takes::Text,
        hint: "COLUMN",
        about: "Sort the sheet's rows by a column, e.g. C or \"C desc\"; a header row and total rows stay where they are.",
    },
    Opt {
        name: "notes",
        takes: Takes::List,
        hint: "N=TEXT",
        about: "A slide's speaker notes, replaced, e.g. 3=Thank the team.",
    },
    Opt {
        name: "adjust",
        takes: Takes::Text,
        hint: "NAME=N,...",
        about: "Colour changes from -100 to 100, as Image's sliders: exposure, contrast, saturation, temperature, highlights, shadows; e.g. exposure=20,contrast=-10.",
    },
    Opt {
        name: "draw",
        takes: Takes::List,
        hint: "MARK",
        about: "A mark drawn on an image, in pixels of the finished picture: \"line X,Y X,Y\", \"arrow X,Y X,Y\", \"box X,Y,W,H\", \"pen X,Y X,Y ...\", each with an optional #rrggbb and width after; or \"text X,Y words\"; or a JSON object (kind, color, width, size, bold).",
    },
    Opt {
        name: "reverb",
        takes: Takes::Text,
        hint: "SPACE",
        about: "Add reverb: room or hall, with a strength from 0 to 100 if wanted, e.g. \"hall 70\" (default 50).",
    },
    Opt { name: "cover", takes: Takes::Text, hint: "FILE", about: "A JPG or PNG picture to use as the cover." },
];

/// What `file`, `files` and `query` mean when a command doesn't say otherwise (its `notes`).
pub const GIVEN: &[(&str, &str)] = &[
    ("file", "Full path to the file."),
    ("files", "Full file paths, in order."),
    ("query", "Title words, author name, or DOI to search."),
];

pub const VERBS: &[Verb] = &[
    Verb {
        name: "read",
        given: Given::File,
        summary: "Extract text as Markdown and tabular data as JSON.",
        about: "Documents preserve headings, lists, and tables. Word files include comments, tracked changes, and \
                links to extracted images. Spreadsheets return cell values alongside formulas and their evaluated \
                values. Videos return subtitle tracks; archives list their entries. Large files are returned in \
                chunks with instructions to continue.",
        opts: &["pages", "chapters", "part", "sheet", "rows", "entry", "password"],
        examples: &[
            ("dotany read report.docx", "Extract the report as Markdown, including comments and tracked changes."),
            ("dotany read paper.pdf --pages 1-3", "Extract text from the first three pages."),
        ],
        tool: true,
        notes: &[],
    },
    Verb {
        name: "info",
        given: Given::File,
        summary: "Return file metadata and structure as JSON.",
        about: "Includes format, size, and type-specific details: PDF pages and outline, workbook sheets, audio \
                duration and tags, video resolution, photo EXIF, 3D model dimensions and volume, protein chains and \
                ligands, or paper sections and references.",
        opts: &["entry", "password"],
        examples: &[
            ("dotany info photo.jpg", "Return dimensions, format, and EXIF metadata as JSON."),
            ("dotany info protein.cif", "Return chains, ligands, and atom counts."),
        ],
        tool: true,
        notes: &[("entry", "Path of a file inside an archive to inspect directly.")],
    },
    Verb {
        name: "look",
        given: Given::File,
        summary: "Render pages, slides, video frames, or 3D views as PNG images.",
        about: "Prints one image path per line (MCP also returns the images directly). Rendered images are cached in \
                DotAny's temporary directory, not alongside the source file.",
        opts: &["pages", "at", "entry", "password"],
        examples: &[
            ("dotany look slides.pptx --pages 2", "Render the second slide as a PNG image."),
            ("dotany look video.mp4 --at 0:30,1:15", "Capture two frames from the video."),
        ],
        tool: true,
        notes: &[
            ("pages", "Pages or slides to render (1-based), e.g. 3, 1-5, 2,4,9-12, 10-."),
            ("entry", "Path of a file inside an archive to render directly."),
        ],
    },
    Verb {
        name: "convert",
        given: Given::Files,
        summary: "Convert files to another format or apply edits, saving alongside originals.",
        about: "Originals are never modified; conflicting output names are numbered automatically (e.g. report \
                (2).pdf). Supports image rotation, cropping, and resizing; PDF page selection, deletion, and \
                rotation; audio trimming, fades, loudness normalization, and tagging; CSV re-encoding to UTF-8; and \
                LaTeX/Typst typesetting to PDF.",
        opts: &[
            "to",
            "pages",
            "password",
            "width",
            "height",
            "crop",
            "rotate",
            "keep-pages",
            "delete-pages",
            "trim",
            "fade-in",
            "fade-out",
            "normalize",
            "title",
            "artist",
            "album",
            "quality",
        ],
        examples: &[
            ("dotany convert notes.md --to pdf", "Save notes.pdf alongside notes.md."),
            ("dotany convert scan.pdf --delete-pages 2,5", "Save a copy of scan.pdf without pages 2 and 5."),
        ],
        tool: true,
        notes: &[],
    },
    Verb {
        name: "edit",
        given: Given::Files,
        summary: "Change files in place, saving each in its own format.",
        about: "The previous version goes to the Recycle Bin (the Trash on macOS), from where it can be put back; \
                nothing is changed on a drive without one. Changes text in PDFs, Word documents and slide decks; \
                redacts, fills forms, adds pages to and shrinks PDFs; comments on and adds to Word documents; sets \
                cells and sorts sheets; sets speaker notes; rotates, crops, resizes, adjusts and marks up images; \
                trims, fades, levels, tags and adds reverb to audio; trims videos at keyframes and changes their \
                title and cover. Text that isn't found is reported, and nothing is saved when nothing changes. Old \
                formats DotAny only reads (.doc, .xls, .pptm…) must be converted first.",
        opts: &[
            "find",
            "replace",
            "pages",
            "redact",
            "fill",
            "add-pages",
            "after",
            "shrink",
            "keep-pages",
            "delete-pages",
            "comment-on",
            "comment",
            "append",
            "sheet",
            "set",
            "sort",
            "notes",
            "rotate",
            "crop",
            "width",
            "height",
            "quality",
            "adjust",
            "draw",
            "trim",
            "fade-in",
            "fade-out",
            "normalize",
            "title",
            "artist",
            "album",
            "reverb",
            "cover",
            "password",
        ],
        examples: &[
            ("dotany edit contract.pdf --find \"Alice\" --replace \"Bob\"", "Change every Alice to Bob in the PDF."),
            ("dotany edit id.pdf --redact \"110101199001011234\"", "Black out the ID number wherever it appears."),
            (
                "dotany edit budget.xlsx --set B3=1200 --set B10==SUM(B2:B9)",
                "Set a value and a formula; styles and charts stay.",
            ),
            (
                "dotany edit talk.mp4 --trim 0:10,2:30",
                "Keep 0:10 to 2:30 of the video, cut at keyframes without re-encoding.",
            ),
        ],
        tool: true,
        notes: &[
            ("files", "Full paths of the files to change, in order; each gets the same changes."),
            ("pages", "Pages or slides --find, --replace and --redact look in (1-based), e.g. 3, 1-5 (default: all)."),
            ("rotate", "Rotate clockwise by 90, 180, or 270 degrees (for PDFs, the pages in --pages, or all)."),
            ("sheet", "The sheet to change (default: the first)."),
            ("trim", "The part of the audio or video to keep, from,to (e.g. 0:05,1:30); a video is cut at keyframes."),
            ("title", "The title tag of an audio file or video."),
        ],
    },
    Verb {
        name: "merge",
        given: Given::Files,
        summary: "Merge PDF files in order into a new file beside the first.",
        about: "",
        opts: &["password"],
        examples: &[("dotany merge cover.pdf body.pdf", "Save merged output as cover (2).pdf alongside cover.pdf.")],
        tool: true,
        notes: &[],
    },
    Verb {
        name: "extract",
        given: Given::File,
        summary: "Extract an archive into a new folder beside it.",
        about: "Extracts all entries by default, or only the path specified by --entry. Existing files are never \
                overwritten.",
        opts: &["entry", "password"],
        examples: &[("dotany extract photos.zip", "Extract into a new folder named photos alongside photos.zip.")],
        tool: true,
        notes: &[
            ("file", "Full path to the archive."),
            ("entry", "Path of a specific entry inside the archive to extract."),
        ],
    },
    Verb {
        name: "compress",
        given: Given::Files,
        summary: "Pack files and folders into an archive beside the first item.",
        about: "",
        opts: &["to", "password"],
        examples: &[("dotany compress report.docx data.xlsx --to zip", "Create report.zip containing both files.")],
        tool: true,
        notes: &[
            ("files", "Full paths of files and folders, in order."),
            ("to", "Archive format to create: zip, 7z, or tar."),
            ("password", "Lock a zip or 7z with AES-256 and this password (a tar can't be locked)."),
        ],
    },
    Verb {
        name: "cite",
        given: Given::Query,
        summary: "Find works in the local Zotero library, or a DOI at doi.org, and return BibTeX entries.",
        about: "Matches title words, authors, or DOIs in Zotero, which must be open. A DOI that isn't in the library, \
                or any DOI when Zotero isn't open, is looked up at doi.org; only the DOI is sent.",
        opts: &[],
        examples: &[
            ("dotany cite \"attention is all you need\"", "Return the BibTeX entry if present in the local library."),
            ("dotany cite 10.1038/nature14539", "Return the BibTeX entry for this DOI, from Zotero or doi.org."),
        ],
        tool: true,
        notes: &[],
    },
    Verb {
        name: "mcp",
        given: Given::Nothing,
        summary: "Run an MCP server over stdio.",
        about: "Configure MCP clients to launch `dotany mcp`.",
        opts: &[],
        examples: &[],
        tool: false,
        notes: &[],
    },
];

/// What `name` (an option, or `file`, `files`, `query`) means for this command.
pub fn about_for(v: &Verb, name: &str) -> &'static str {
    v.notes
        .iter()
        .chain(GIVEN)
        .find(|(n, _)| *n == name)
        .map(|(_, a)| *a)
        .or_else(|| opt(name).map(|o| o.about))
        .unwrap_or("")
}

pub fn verb(name: &str) -> Option<&'static Verb> {
    VERBS.iter().find(|v| v.name == name)
}

pub fn opt(name: &str) -> Option<&'static Opt> {
    OPTS.iter().find(|o| o.name == name)
}

/// What the program as a whole says it is, first in `--help` and in the MCP server's instructions.
pub const ABOUT: &str = "Read, render, and convert files locally with DotAny.";

/// The rules a person can count on, said once in `--help` and to MCP clients.
pub const RULES: &str = "Works on the files named, on this computer. `edit` saves changes over the file itself and moves \
                         the previous version to the Recycle Bin (the Trash on macOS); every other command writes new \
                         files beside the originals and never overwrites a file. Only fetching a LaTeX package and \
                         looking up a DOI at doi.org go online.";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_option_a_command_names_is_written_down() {
        for v in VERBS {
            for o in v.opts {
                assert!(opt(o).is_some(), "{} names --{o}", v.name);
            }
        }
    }

    #[test]
    fn every_option_is_used_and_named_once() {
        for o in OPTS {
            assert!(VERBS.iter().any(|v| v.opts.contains(&o.name)), "--{} is used by no command", o.name);
            assert_eq!(OPTS.iter().filter(|p| p.name == o.name).count(), 1, "--{}", o.name);
        }
    }

    #[test]
    fn every_note_is_about_something_the_command_takes() {
        for v in VERBS {
            for (n, a) in v.notes {
                let given = match v.given {
                    Given::File => "file",
                    Given::Files => "files",
                    Given::Query => "query",
                    Given::Nothing => "",
                };
                assert!(v.opts.contains(n) || *n == given, "{} notes {n}", v.name);
                assert!(a.ends_with('.'), "{} {n}", v.name);
                assert_eq!(about_for(v, n), *a);
            }
        }
    }

    #[test]
    fn summaries_say_what_they_do_in_one_sentence() {
        for v in VERBS {
            assert!(v.summary.ends_with('.') && !v.summary.trim_end_matches('.').contains(". "), "{}", v.name);
        }
        for o in OPTS {
            assert!(o.about.ends_with('.'), "--{}", o.name);
        }
    }
}

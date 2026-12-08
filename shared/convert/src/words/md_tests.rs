//! The port against the page code it was ported from: each Markdown text here goes through DotAny Text's own reading
//! (run with node) and through this one, and both must agree on whether it opens as an article and,
//! where it does, on the article written back as Markdown, as plain text and as Word blocks. The texts are every `.md`
//! in the repository, the cases below, and some thousands put together at random from Markdown's pieces. Where node or
//! Text's folder with its packages is not there, this ends at once.

use super::md::{doc_to_blocks, doc_to_plain, parse_markdown, serialize_markdown};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// Every `.md` the repository holds, outside packages and build output.
fn markdown_files(dir: &Path, out: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let path = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if !matches!(name.as_str(), "node_modules" | "target" | ".git" | "dist") {
                markdown_files(&path, out);
            }
        } else if name.ends_with(".md") {
            match std::fs::read_to_string(&path) {
                Ok(text) if text.len() < 1 << 20 => out.push(text),
                _ => {}
            }
        }
    }
}

/// Lines with each of the ways of writing Markdown this reads, and some it doesn't.
const LINES: &[&str] = &[
    "# 标题",
    "## Two ##",
    "###### six",
    "####### seven",
    "#no space",
    "Words with **bold**, *em*, ***both*** and `code`.",
    "**粗***斜*",
    "a line with two spaces  ",
    "a line ending in a backslash\\",
    "- item",
    "* item",
    "+ item",
    "- [ ] to do",
    "- [x] done",
    "- [X] done too",
    "-  [ ] two spaces",
    "- [ ]",
    "\\[x] not a task",
    "1. one",
    "2. two",
    "3) three",
    "  - nested",
    "   1. nested number",
    "    indented four",
    "\t- tab",
    "-",
    "1.",
    "> a quote",
    "> **bold** in a quote",
    ">no space",
    ">",
    "> [!NOTE]",
    "> [!tip]",
    "> [!IMPORTANT]",
    "> [!WARNING]",
    "> [!CAUTION]",
    "> [!OTHER]",
    "> - a list in a quote",
    "> > a quote in a quote",
    "```",
    "```js",
    "``` rust title",
    "````",
    "~~~",
    "~~~ sh",
    "``` a`b",
    "const a = 1;",
    "---",
    "***",
    "_ _ _",
    "- - -",
    "| a | b |",
    "|---|:-:|",
    "| 1 | 2 |",
    "| x \\| y | `|` |",
    "![a picture](pic.png)",
    "![](a b.png)",
    "words ![inline](p.png) words",
    "[a link](https://example.com)",
    "<https://example.com>",
    "https://example.com/a_b*c",
    "<b>html</b>",
    "a\\*b\\_c",
    "[ref]: https://example.com",
    "~~struck~~",
    "snake_case_words",
    "&amp; &copy;",
    "中文和 English 混排",
    "emoji 😀 *em 😀*",
    "",
    "",
    "",
];

/// Characters the inline reader decides things on.
const CHARS: &[char] = &[
    'a', 'b', ' ', ' ', '*', '*', '_', '`', '[', ']', '(', ')', '\\', '!', '~', '<', '>', '中', '.', ':', '/', 'h',
    '|', '#', '-', '+', '1', '\t', 'é', '😀', '&', ';', '"', '\u{a0}', '。',
];

/// Cases from Text's own tests, and ones found while porting.
const CASES: &[&str] = &[
    "",
    "\n\n",
    "---\ntitle: front matter\n---\n",
    "# 标题\n\n```js\nconst a = 1;\n",
    "> 引用\n续行\n",
    "> [!NOTE]\n> 说明的话\n\n> [!WARNING]\n> 一\n>\n> 二\n",
    "- [ ] a\n- [x] b\n  - [ ] c\n",
    "1. a\n   - b\n2. c\n",
    "```\n```\n",
    "~~~md\n```\n~~~\n",
    "**a*b*c**\n",
    "*a **b** c*\n",
    "***a** b*\n",
    "a\r\nb\n",
    "a\0b\n",
    "| a |\n|---|\n| `x` |\n",
    // an escaped character holds its place: no ~~ around it, no <b after it
    "~`~\n",
    "~\\`~\n",
    "~\\~~\n",
    "x (é😀/(<\\/b\\(\n",
    "\\)b[/!\\_[[.\t|.\n",
    // and one outside the Basic Multilingual Plane leaves half of itself, which is no letter: _ after it is emphasis
    "x\\😀_a\n",
    "x\\😀 _a\n",
];

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as usize
    }
    fn pick<'a, T>(&mut self, of: &'a [T]) -> &'a T {
        &of[self.next() % of.len()]
    }
}

fn cases() -> Vec<String> {
    let mut all: Vec<String> = CASES.iter().map(|s| s.to_string()).collect();
    markdown_files(&repo(), &mut all);
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    for _ in 0..4000 {
        let n = 1 + rng.next() % 6;
        let mut s = (0..n).map(|_| *rng.pick(LINES)).collect::<Vec<_>>().join("\n");
        if rng.next() % 2 == 0 {
            s.push('\n');
        }
        all.push(s);
    }
    // the lines again, with characters dropped into them
    for _ in 0..4000 {
        let n = 1 + rng.next() % 4;
        let mut lines: Vec<Vec<char>> = (0..n).map(|_| rng.pick(LINES).chars().collect()).collect();
        for _ in 0..1 + rng.next() % 3 {
            let k = rng.next() % lines.len();
            let at = rng.next() % (lines[k].len() + 1);
            lines[k].insert(at, *rng.pick(CHARS));
        }
        let mut s = lines.iter().map(|l| l.iter().collect::<String>()).collect::<Vec<_>>().join("\n");
        s.push('\n');
        all.push(s);
    }
    for _ in 0..20000 {
        let n = 1 + rng.next() % 14;
        let mut s: String = (0..n).map(|_| *rng.pick(CHARS)).collect();
        if rng.next() % 3 == 0 {
            s = format!("x{s}");
        }
        s.push('\n');
        all.push(s);
    }
    all
}

#[test]
fn markdown_reads_as_text_reads_it() {
    let Some(text) = [repo().join("text")].into_iter().find(|t| t.join("node_modules/prosemirror-model").is_dir())
    else {
        eprintln!("skipped: no text/ folder with node_modules");
        return;
    };
    let cases = cases();
    let dir = std::env::temp_dir().join(format!("dotany-md-port-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (input, output) = (dir.join("cases.json"), dir.join("out.json"));
    std::fs::write(&input, serde_json::to_vec(&cases).unwrap()).unwrap();
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/md-port.mjs");
    let Ok(st) = std::process::Command::new("node").arg(&script).arg(&text).arg(&input).arg(&output).output() else {
        eprintln!("skipped: no node");
        return;
    };
    assert!(st.status.success(), "{}", String::from_utf8_lossy(&st.stderr));
    let want: Vec<Value> = serde_json::from_slice(&std::fs::read(&output).unwrap()).unwrap();
    std::fs::remove_dir_all(&dir).ok();
    assert_eq!(want.len(), cases.len());
    let (mut articles, mut bad) = (0, Vec::new());
    for (src, want) in cases.iter().zip(&want) {
        let got = match parse_markdown(src) {
            None => Value::Null,
            Some(doc) => json!({
                "md": serialize_markdown(&doc),
                "plain": doc_to_plain(&doc),
                "blocks": serde_json::to_value(doc_to_blocks(&doc, "zh")).unwrap(),
            }),
        };
        if !want.is_null() {
            articles += 1;
        }
        if &got != want {
            bad.push(format!("{src:?}\n  text: {want}\n  ours: {got}"));
        }
    }
    eprintln!("{} texts, {articles} open as articles", cases.len());
    assert!(bad.is_empty(), "{} differ:\n{}", bad.len(), bad.iter().take(12).cloned().collect::<Vec<_>>().join("\n"));
}

/// A table inside a table's cell, as Text's page code writes it (blocksToDoc, then serializeMarkdown, docToPlain and
/// docToBlocks): its words where it stands in the cell, and the cell back with the table in its place.
#[test]
fn a_table_inside_a_cell_comes_out_as_text_writes_it() {
    use super::docx::Block;
    use super::md::blocks_to_doc;
    let blocks: Vec<Block> = serde_json::from_value(json!([{ "type": "table", "id": 3, "rows": [{ "cells": [
        { "paras": [{ "runs": [{ "t": "成员" }] }] },
        { "paras": [{ "runs": [{ "t": "名单" }] }, { "runs": [] }], "tables": [{ "at": 1,
            "tblpr": "<w:tblW w:w=\"0\" w:type=\"auto\"/>",
            "rows": [{ "cells": [{ "paras": [{ "runs": [{ "t": "甲|乙" }] }] }, { "paras": [{ "runs": [{ "t": "学院一" }] }] }] }] }] }
    ] }] }]))
    .unwrap();
    let doc = blocks_to_doc(&blocks, "zh");
    assert_eq!(serialize_markdown(&doc), "| 成员 | 名单<br>甲\\|乙学院一<br> |\n| --- | --- |\n");
    assert_eq!(doc_to_plain(&doc), "成员\t名单甲|乙学院一\n");
    assert_eq!(doc_to_blocks(&doc, "zh"), blocks);
}

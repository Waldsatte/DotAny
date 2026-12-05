//! Markdown written back as Text's page code writes it.

use super::md::{doc_to_blocks, doc_to_plain, serialize_markdown};
use serde_json::json;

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

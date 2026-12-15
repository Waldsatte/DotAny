//! The document's outline (its bookmarks) written from the window's list: a fresh tree of outline items under the
//! catalog's /Outlines (ISO 32000-1, 12.3.3), each leading to a page of the saved file. A save that carries no outline
//! leaves the file's own as it was; an empty one takes it away.

use lopdf::{Dictionary, Document, Object, ObjectId, StringFormat, dictionary, text_string};
use serde::Deserialize;

/// One bookmark, as the page sends it (`bookmarks.js`, treeOf).
#[derive(Deserialize, Clone, Debug)]
pub struct Bookmark {
    pub title: String,
    /// the page it leads to: an index into the saved file's pages, from 0
    #[serde(default)]
    pub page: Option<usize>,
    /// how the page is shown: a destination's kind and its numbers in the page's user space, e.g. ["XYZ", 0, 700, null]
    #[serde(default)]
    pub dest: Vec<serde_json::Value>,
    /// a web address it opens instead of a page
    #[serde(default)]
    pub url: Option<String>,
    /// its children show in a reader's list
    #[serde(default)]
    pub open: bool,
    /// the title's colour, each part from 0 to 1
    #[serde(default)]
    pub color: Option<[f32; 3]>,
    /// 1 italic, 2 bold
    #[serde(default)]
    pub style: u8,
    #[serde(default)]
    pub kids: Vec<Bookmark>,
}

/// The number of numbers each kind of destination takes (ISO 32000-1, table 151).
fn arity(kind: &str) -> Option<usize> {
    Some(match kind {
        "XYZ" => 3,
        "Fit" | "FitB" => 0,
        "FitH" | "FitV" | "FitBH" | "FitBV" => 1,
        "FitR" => 4,
        _ => return None,
    })
}

/// The explicit destination: [page /Kind numbers…]; a kind this doesn't know, or numbers that don't fit it, show the
/// whole page.
fn destination(page: ObjectId, dest: &[serde_json::Value]) -> Object {
    let kind = dest.first().and_then(|k| k.as_str()).unwrap_or("Fit");
    let args = &dest[dest.len().min(1)..];
    let fits =
        arity(kind) == Some(args.len()) && args.iter().all(|a| a.is_null() || a.as_f64().is_some_and(f64::is_finite));
    let mut out = vec![Object::Reference(page)];
    if !fits {
        out.push(Object::Name(b"Fit".to_vec()));
        return Object::Array(out);
    }
    out.push(Object::Name(kind.as_bytes().to_vec()));
    out.extend(args.iter().map(|a| a.as_f64().map(|v| Object::Real(v as f32)).unwrap_or(Object::Null)));
    Object::Array(out)
}

/// The entries that show in a reader's list when this level is listed: each one, and those under the open ones.
fn visible(list: &[Bookmark]) -> i64 {
    list.iter().map(|b| 1 + if b.open { visible(&b.kids) } else { 0 }).sum()
}

/// Writes `list` as the document's outline, its pages being `pages` (the saved file's, in order), and returns the
/// objects it added or changed: the catalog and every new item. An empty list removes the outline. Bookmarks that lead
/// to a page outside `pages` and open no web address are left out, and their children take their place.
pub fn write(doc: &mut Document, list: &[Bookmark], pages: &[ObjectId]) -> Result<Vec<ObjectId>, lopdf::Error> {
    let root_id = doc.trailer.get(b"Root")?.as_reference()?;
    let list = usable(list, pages.len());
    let mut changed = vec![root_id];
    if list.is_empty() {
        doc.get_dictionary_mut(root_id)?.remove(b"Outlines");
        return Ok(changed);
    }
    let top = doc.new_object_id();
    let (first, last) = items(doc, &list, top, pages, &mut changed);
    doc.objects.insert(
        top,
        Object::Dictionary(dictionary! {
            "Type" => "Outlines",
            "First" => Object::Reference(first),
            "Last" => Object::Reference(last),
            "Count" => visible(&list),
        }),
    );
    changed.push(top);
    doc.get_dictionary_mut(root_id)?.set("Outlines", Object::Reference(top));
    Ok(changed)
}

/// The list with what can't be written taken out: a bookmark leading nowhere hands its children to its parent.
fn usable(list: &[Bookmark], count: usize) -> Vec<Bookmark> {
    list.iter()
        .flat_map(|b| {
            let kids = usable(&b.kids, count);
            if b.page.is_some_and(|p| p < count) || b.url.as_deref().is_some_and(|u| !u.is_empty()) {
                vec![Bookmark { kids, ..b.clone() }]
            } else {
                kids
            }
        })
        .collect()
}

/// One level's items under `parent`, linked to each other; answers the first and the last.
fn items(
    doc: &mut Document,
    list: &[Bookmark],
    parent: ObjectId,
    pages: &[ObjectId],
    changed: &mut Vec<ObjectId>,
) -> (ObjectId, ObjectId) {
    let ids: Vec<ObjectId> = list.iter().map(|_| doc.new_object_id()).collect();
    for (i, b) in list.iter().enumerate() {
        let mut d: Dictionary = dictionary! { "Title" => text_string(&b.title), "Parent" => Object::Reference(parent) };
        if i > 0 {
            d.set("Prev", Object::Reference(ids[i - 1]));
        }
        if i + 1 < ids.len() {
            d.set("Next", Object::Reference(ids[i + 1]));
        }
        if let Some(p) = b.page.filter(|p| *p < pages.len()) {
            d.set("Dest", destination(pages[p], &b.dest));
        } else if let Some(u) = &b.url {
            d.set(
                "A",
                dictionary! { "S" => "URI", "URI" => Object::String(u.as_bytes().to_vec(), StringFormat::Literal) },
            );
        }
        if !b.kids.is_empty() {
            let (first, last) = items(doc, &b.kids, ids[i], pages, changed);
            d.set("First", Object::Reference(first));
            d.set("Last", Object::Reference(last));
            // open: how many show under it; closed: minus how many would (ISO 32000-1, table 153)
            let n = visible(&b.kids);
            d.set("Count", if b.open { n } else { -n });
        }
        if let Some(c) = b.color.filter(|c| c.iter().any(|v| *v > 0.0)) {
            d.set("C", c.iter().map(|v| Object::Real(v.clamp(0.0, 1.0))).collect::<Vec<_>>());
        }
        if b.style & 3 != 0 {
            d.set("F", (b.style & 3) as i64);
        }
        doc.objects.insert(ids[i], Object::Dictionary(d));
        changed.push(ids[i]);
    }
    (ids[0], ids[ids.len() - 1])
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::Stream;

    fn three_pages() -> (Document, Vec<ObjectId>) {
        let mut doc = Document::with_version("1.5");
        let tree = doc.new_object_id();
        let pages: Vec<ObjectId> = (0..3)
            .map(|_| {
                let c = doc.add_object(Stream::new(dictionary! {}, Vec::new()));
                doc.add_object(dictionary! {
                    "Type" => "Page", "Parent" => tree, "Contents" => c,
                    "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
                })
            })
            .collect();
        doc.objects.insert(
            tree,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => pages.iter().map(|p| Object::Reference(*p)).collect::<Vec<_>>(),
                "Count" => 3,
            }),
        );
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree });
        doc.trailer.set("Root", cat);
        (doc, pages)
    }

    fn bm(v: serde_json::Value) -> Vec<Bookmark> {
        serde_json::from_value(v).unwrap()
    }

    /// The outline read back from the saved bytes: (depth, title, page number from 1, destination kind), in order.
    fn read_back(bytes: &[u8]) -> Vec<(usize, String, u32, String)> {
        let doc = Document::load_mem(bytes).unwrap();
        let numbers: std::collections::HashMap<ObjectId, u32> =
            doc.get_pages().into_iter().map(|(n, id)| (id, n)).collect();
        let cat = doc.catalog().unwrap();
        let mut out = Vec::new();
        let Ok(top) = cat.get(b"Outlines").and_then(|o| o.as_reference()) else { return out };
        fn walk(
            doc: &Document,
            first: Option<ObjectId>,
            depth: usize,
            numbers: &std::collections::HashMap<ObjectId, u32>,
            out: &mut Vec<(usize, String, u32, String)>,
        ) {
            let mut at = first;
            while let Some(id) = at {
                let d = doc.get_dictionary(id).unwrap();
                let title = lopdf::decode_text_string(d.get(b"Title").unwrap()).unwrap();
                let (page, kind) = match d.get(b"Dest").and_then(|o| o.as_array()) {
                    Ok(a) => (
                        numbers[&a[0].as_reference().unwrap()],
                        String::from_utf8(a[1].as_name().unwrap().to_vec()).unwrap(),
                    ),
                    Err(_) => (0, String::new()),
                };
                out.push((depth, title, page, kind));
                walk(doc, d.get(b"First").and_then(|o| o.as_reference()).ok(), depth + 1, numbers, out);
                at = d.get(b"Next").and_then(|o| o.as_reference()).ok();
            }
        }
        let first = doc.get_dictionary(top).unwrap().get(b"First").and_then(|o| o.as_reference()).ok();
        walk(&doc, first, 0, &numbers, &mut out);
        out
    }

    fn save(doc: &mut Document) -> Vec<u8> {
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn a_file_without_an_outline_gets_one() {
        let (mut doc, pages) = three_pages();
        let list = bm(serde_json::json!([
            { "title": "第一章 总则", "page": 0, "dest": ["XYZ", 0, 700, null], "open": true, "kids": [
                { "title": "1.1 Scope", "page": 1, "dest": ["FitH", 500] },
                { "title": "1.2 Terms", "page": 1, "dest": ["XYZ", null, 300, null], "kids": [
                    { "title": "Deep", "page": 2, "dest": ["Fit"] }
                ] }
            ] },
            { "title": "Appendix (A)", "page": 2, "dest": ["Fit"] }
        ]));
        write(&mut doc, &list, &pages).unwrap();
        let back = read_back(&save(&mut doc));
        assert_eq!(
            back,
            vec![
                (0, "第一章 总则".into(), 1, "XYZ".into()),
                (1, "1.1 Scope".into(), 2, "FitH".into()),
                (1, "1.2 Terms".into(), 2, "XYZ".into()),
                (2, "Deep".into(), 3, "Fit".into()),
                (0, "Appendix (A)".into(), 3, "Fit".into()),
            ]
        );
    }

    #[test]
    fn counts_say_what_shows() {
        let (mut doc, pages) = three_pages();
        let list = bm(serde_json::json!([
            { "title": "Open", "page": 0, "open": true, "kids": [
                { "title": "a", "page": 0 },
                { "title": "Closed", "page": 1, "kids": [ { "title": "b", "page": 1 }, { "title": "c", "page": 2 } ] }
            ] },
            { "title": "Last", "page": 2 }
        ]));
        write(&mut doc, &list, &pages).unwrap();
        let cat = doc.catalog().unwrap().clone();
        let top = doc.get_dictionary(cat.get(b"Outlines").unwrap().as_reference().unwrap()).unwrap().clone();
        // Open, a, Closed, Last: what a reader lists before anything is opened or closed
        assert_eq!(top.get(b"Count").unwrap().as_i64().unwrap(), 4);
        let open = doc.get_dictionary(top.get(b"First").unwrap().as_reference().unwrap()).unwrap().clone();
        assert_eq!(open.get(b"Count").unwrap().as_i64().unwrap(), 2);
        let closed_id = doc
            .get_dictionary(open.get(b"First").unwrap().as_reference().unwrap())
            .unwrap()
            .get(b"Next")
            .unwrap()
            .as_reference()
            .unwrap();
        assert_eq!(doc.get_dictionary(closed_id).unwrap().get(b"Count").unwrap().as_i64().unwrap(), -2);
        assert!(top.get(b"Last").is_ok());
    }

    #[test]
    fn the_numbers_of_a_destination_are_kept_and_a_bad_one_shows_the_page() {
        let page = (7, 0);
        let xyz = destination(
            page,
            &serde_json::from_value::<Vec<serde_json::Value>>(serde_json::json!(["XYZ", 0, 700.5, null])).unwrap(),
        );
        let a = xyz.as_array().unwrap();
        assert_eq!(a.len(), 5);
        assert_eq!(a[2].as_float().unwrap(), 0.0);
        assert_eq!(a[3].as_float().unwrap(), 700.5);
        assert!(matches!(a[4], Object::Null));
        for bad in [
            serde_json::json!(["XYZ", 1]),
            serde_json::json!(["Nope"]),
            serde_json::json!([]),
            serde_json::json!(["FitH", "x"]),
        ] {
            let d = destination(page, &serde_json::from_value::<Vec<serde_json::Value>>(bad).unwrap());
            let a = d.as_array().unwrap();
            assert_eq!(a.len(), 2);
            assert_eq!(a[1].as_name().unwrap(), b"Fit");
        }
    }

    #[test]
    fn a_bookmark_leading_nowhere_hands_its_children_up() {
        let (mut doc, pages) = three_pages();
        let list = bm(serde_json::json!([
            { "title": "Lost", "page": 9, "kids": [ { "title": "Kept", "page": 0 } ] },
            { "title": "Web", "url": "https://example.org/" }
        ]));
        write(&mut doc, &list, &pages).unwrap();
        let bytes = save(&mut doc);
        assert_eq!(read_back(&bytes), vec![(0, "Kept".into(), 1, "Fit".into()), (0, "Web".into(), 0, String::new())]);
        // the web address is the item's action
        let again = Document::load_mem(&bytes).unwrap();
        let uri =
            again.objects.values().filter_map(|o| o.as_dict().ok()).find_map(|d| {
                d.get(b"A").ok().and_then(|a| a.as_dict().ok()).and_then(|a| a.get(b"URI").ok()).cloned()
            });
        assert_eq!(uri.unwrap().as_str().unwrap(), b"https://example.org/");
    }

    #[test]
    fn an_empty_list_takes_the_outline_away() {
        let (mut doc, pages) = three_pages();
        write(&mut doc, &bm(serde_json::json!([{ "title": "x", "page": 0 }])), &pages).unwrap();
        assert!(doc.catalog().unwrap().get(b"Outlines").is_ok());
        write(&mut doc, &[], &pages).unwrap();
        assert!(doc.catalog().unwrap().get(b"Outlines").is_err());
        assert!(read_back(&save(&mut doc)).is_empty());
    }
}

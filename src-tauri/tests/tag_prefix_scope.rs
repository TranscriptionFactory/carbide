use crate::features::search::db::{get_notes_for_tag_prefix, open_search_db_at_path, rebuild_index};
use std::sync::atomic::AtomicBool;
use tempfile::TempDir;

fn tagged(notes: &[(&str, &str)], tag: &str) -> Vec<String> {
    let dir = TempDir::new().expect("tempdir");
    let root = dir.path().join("vault");
    std::fs::create_dir(&root).expect("vault dir");
    for (path, body) in notes {
        std::fs::write(root.join(path), body).expect("note");
    }
    let conn = open_search_db_at_path(&dir.path().join("search.db")).expect("db");
    rebuild_index(None, "v", &conn, &root, &AtomicBool::new(false), &|_, _| {}, &mut || {})
        .expect("index");
    get_notes_for_tag_prefix(&conn, tag).expect("query")
}

#[test]
fn a_tag_with_an_underscore_matches_only_its_own_nested_tags() {
    let notes = [
        ("own.md", "#my_tag\n"),
        ("nested.md", "#my_tag/alpha\n"),
        ("other.md", "#my-tag/alpha\n"),
    ];

    assert_eq!(tagged(&notes, "my_tag"), ["nested.md", "own.md"]);
}

#[test]
fn a_tag_matches_nested_tags_and_no_longer_name() {
    let notes = [
        ("deep.md", "#project/alpha/one\n"),
        ("longer.md", "#projects/alpha\n"),
        ("own.md", "#project\n"),
    ];

    assert_eq!(tagged(&notes, "project"), ["deep.md", "own.md"]);
}

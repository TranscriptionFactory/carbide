use rusqlite::Connection;
use std::sync::atomic::AtomicBool;
use tempfile::TempDir;

use crate::features::search::db::{open_search_db_at_path, rebuild_index};
use crate::features::search::hnsw_index::VectorIndex;
use crate::features::search::hybrid::{fts_search, search_with_embedder};
use crate::features::search::model::SearchScope;
use crate::features::search::service::SearchQueryInput;
use crate::features::search::vector_db::init_vector_schema;

const FILLER: &str = "one two three four five six seven eight nine ten\n";

fn index_of(files: &[(&str, &str)]) -> (TempDir, Connection) {
    let dir = TempDir::new().unwrap();
    let root = dir.path().join("vault");
    std::fs::create_dir(&root).unwrap();
    for (path, text) in files {
        std::fs::write(root.join(path), text).unwrap();
    }
    let conn = open_search_db_at_path(&dir.path().join("search.db")).unwrap();
    init_vector_schema(&conn).unwrap();
    rebuild_index(None, "v", &conn, &root, &AtomicBool::new(false), &|_, _| {}, &mut || {}).unwrap();
    (dir, conn)
}

fn query(text: &str) -> SearchQueryInput {
    SearchQueryInput {
        raw: text.into(),
        text: text.into(),
        scope: SearchScope::All,
        path_filter: None,
    }
}

/// The line from the keyword search and from the search with vectors.
fn lines(conn: &Connection, text: &str) -> [Option<u32>; 2] {
    let by_keyword = fts_search(conn, &query(text), 10, true).unwrap();
    let hybrid = search_with_embedder(
        conn,
        &VectorIndex::new(2),
        || Ok(vec![1., 0.]),
        &query(text),
        10,
        None,
        true,
        None,
    )
    .unwrap();
    assert_eq!((by_keyword.len(), hybrid.len()), (1, 1), "{text}");
    [by_keyword[0].line, hybrid[0].line]
}

#[test]
fn a_hit_gives_the_line_of_its_match() {
    let text = format!("---\nkey: value\n---\n# Title\n{}the <b>quick</b> caf\u{e9} fox\n{FILLER}", FILLER.repeat(40));
    let (_dir, conn) = index_of(&[("a.md", &text)]);

    for word in ["quick", "cafe", "quick fox"] {
        assert_eq!(lines(&conn, word), [Some(44); 2], "{word}");
    }
}

#[test]
fn a_hit_with_windows_line_ends_gives_its_line() {
    let (_dir, conn) = index_of(&[("a.md", "# T\r\n\r\nbody\r\nneedle\r\n")]);

    assert_eq!(lines(&conn, "needle"), [Some(3); 2]);
}

#[test]
fn the_first_line_is_line_zero() {
    let (_dir, conn) = index_of(&[("a.md", "needle\nbody")]);

    assert_eq!(lines(&conn, "needle"), [Some(0); 2]);
}

#[test]
fn a_match_in_the_name_alone_has_no_line() {
    let (_dir, conn) = index_of(&[("needle.md", "body ... text")]);

    assert_eq!(lines(&conn, "needle"), [None; 2]);
}

#[test]
fn a_file_that_is_not_markdown_has_no_line() {
    let (_dir, conn) = index_of(&[("a.txt", "body\nneedle")]);

    assert_eq!(lines(&conn, "needle"), [None; 2]);
}

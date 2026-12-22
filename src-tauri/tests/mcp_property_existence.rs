use rusqlite::{params, Connection};
use tempfile::TempDir;

use crate::features::mcp::tools::graph::{property_query, QueryByPropertyArgs};
use crate::features::search::db::{open_search_db_at_path, query_bases, upsert_note};
use crate::features::search::model::IndexNoteMeta;

fn seed(conn: &Connection, path: &str, size_bytes: i64) {
    let meta = IndexNoteMeta {
        id: path.into(),
        path: path.into(),
        title: path.into(),
        name: path.into(),
        mtime_ms: 1_000,
        ctime_ms: 1_000,
        size_bytes,
        blurb: String::new(),
        file_type: Some("markdown".into()),
        source: None,
    };
    upsert_note(conn, &meta, "body").expect("upsert");
}

fn set_property(conn: &Connection, path: &str, key: &str, value: &str) {
    conn.execute(
        "INSERT INTO note_properties (path, key, value, type) VALUES (?1, ?2, ?3, 'string')",
        params![path, key, value],
    )
    .expect("property");
}

fn add_task(conn: &Connection, path: &str, due_date: Option<&str>) {
    conn.execute(
        "INSERT INTO tasks (id, path, text, status, due_date, line_number) VALUES (?1, ?1, 'task', 'todo', ?2, 1)",
        params![path, due_date],
    )
    .expect("task");
}

fn vault() -> (TempDir, Connection) {
    let tmp = tempfile::tempdir().expect("tempdir");
    let conn = open_search_db_at_path(&tmp.path().join("test.db")).expect("db");
    for path in ["bare.md", "blank.md", "done.md", "draft.md"] {
        seed(&conn, path, 10);
    }
    seed(&conn, "empty.md", 0);
    set_property(&conn, "blank.md", "status", "");
    set_property(&conn, "done.md", "status", "done");
    set_property(&conn, "draft.md", "status", "draft");
    set_property(&conn, "bare.md", "priority", "1");
    conn.execute(
        "INSERT INTO note_inline_tags (path, tag, line, source) VALUES ('draft.md', 'idea', 1, 'inline')",
        [],
    )
    .expect("tag");
    add_task(&conn, "done.md", None);
    add_task(&conn, "draft.md", Some("2026-01-01"));
    (tmp, conn)
}

fn found(conn: &Connection, property: &str, operator: Option<&str>, value: Option<&str>) -> Vec<String> {
    let results = query_bases(
        conn,
        property_query(QueryByPropertyArgs {
            vault_id: "v".into(),
            property: property.into(),
            value: value.map(Into::into),
            operator: operator.map(Into::into),
            limit: None,
        }),
    )
    .expect("query");
    assert_eq!(results.total, results.rows.len());
    results.rows.into_iter().map(|row| row.note.path).collect()
}

#[test]
fn no_value_finds_each_note_that_has_the_property() {
    let (_tmp, conn) = vault();

    assert_eq!(found(&conn, "status", None, None), ["blank.md", "done.md", "draft.md"]);
    assert_eq!(found(&conn, "status", Some("eq"), None), ["blank.md", "done.md", "draft.md"]);
    assert_eq!(found(&conn, "missing", None, None), Vec::<String>::new());
}

#[test]
fn no_value_finds_notes_with_a_pseudo_property() {
    let (_tmp, conn) = vault();
    let every_note = ["bare.md", "blank.md", "done.md", "draft.md", "empty.md"];

    assert_eq!(found(&conn, "tag", None, None), ["draft.md"]);
    assert_eq!(found(&conn, "tags", None, None), ["draft.md"]);
    assert_eq!(found(&conn, "content", None, None), every_note[..4]);
    assert_eq!(found(&conn, "modified", None, None), every_note);
    assert_eq!(found(&conn, "task_count", None, None), ["done.md", "draft.md"]);
    assert_eq!(found(&conn, "next_due_date", None, None), ["draft.md"]);
}

#[test]
fn a_value_still_compares_and_an_empty_value_matches_only_blank_properties() {
    let (_tmp, conn) = vault();

    assert_eq!(found(&conn, "status", None, Some("draft")), ["draft.md"]);
    assert_eq!(found(&conn, "status", None, Some("")), ["blank.md"]);
}

#[test]
fn no_value_for_a_frontmatter_key_with_the_name_of_a_column_finds_only_the_notes_that_have_it() {
    let (_tmp, conn) = vault();
    set_property(&conn, "draft.md", "title", "My draft");
    set_property(&conn, "done.md", "word_count", "12");

    assert_eq!(found(&conn, "title", None, None), ["draft.md"]);
    assert_eq!(found(&conn, "word_count", None, None), ["done.md"]);
    assert_eq!(found(&conn, "path", None, None), Vec::<String>::new());
}

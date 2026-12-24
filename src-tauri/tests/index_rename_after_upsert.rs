use std::sync::atomic::AtomicBool;
use std::sync::mpsc::{channel, sync_channel};

use rusqlite::{params, Connection};
use tempfile::TempDir;

use crate::features::search::db::{
    open_search_db_at_path, rename_folder_paths, rename_note_path, upsert_note_with_links,
};
use crate::features::search::graph_cache::{GraphCache, GraphKind};
use crate::features::search::model::IndexNoteMeta;
use crate::features::search::service::{writer_thread_loop, DbCommand};
use crate::features::search::vector_db;

fn db() -> (TempDir, Connection) {
    let dir = TempDir::new().unwrap();
    let conn = open_search_db_at_path(&dir.path().join("search.db")).unwrap();
    vector_db::init_vector_schema(&conn).unwrap();
    (dir, conn)
}

fn index(conn: &Connection, path: &str, body: &str) {
    let name = path.rsplit('/').next().unwrap().trim_end_matches(".md").to_string();
    let meta = IndexNoteMeta {
        id: path.into(),
        path: path.into(),
        title: name.clone(),
        name,
        mtime_ms: 100,
        ctime_ms: 50,
        size_bytes: body.len() as i64,
        blurb: String::new(),
        file_type: None,
        source: None,
    };
    upsert_note_with_links(conn, &meta, body).unwrap();
}

fn embed(conn: &Connection, path: &str, vector: [f32; 2]) {
    vector_db::upsert_embedding(conn, path, &vector).unwrap();
    vector_db::upsert_block_embeddings(conn, path, "h", &[vector.to_vec()], "hash").unwrap();
}

fn pairs(conn: &Connection, sql: &str) -> Vec<(String, String)> {
    conn.prepare(sql)
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn texts(conn: &Connection) -> Vec<(String, String)> {
    let texts = pairs(conn, "SELECT path, body FROM notes_fts ORDER BY path");
    let rows = pairs(conn, "SELECT path, path FROM notes ORDER BY path");
    assert!(rows.iter().map(|(path, _)| path).eq(texts.iter().map(|(path, _)| path)));
    texts
}

fn rows_with(conn: &Connection, prefix: &str) -> i64 {
    [
        ("notes", "path"),
        ("notes_fts", "path"),
        ("outlinks", "source_path"),
        ("note_links", "source_path"),
        ("note_headings", "note_path"),
        ("note_sections", "path"),
        ("note_inline_tags", "path"),
        ("tasks", "path"),
        ("note_embeddings", "path"),
        ("block_embeddings", "path"),
    ]
    .iter()
    .map(|(table, column)| {
        conn.query_row(
            &format!("SELECT COUNT(*) FROM {table} WHERE {column} LIKE ?1 || '%'"),
            params![prefix],
            |row| row.get::<_, i64>(0),
        )
        .unwrap()
    })
    .sum()
}

fn text(link: &str) -> String {
    format!("# H\n\n- [ ] task #tag\n\n[x]({link})")
}

fn row(path: &str, link: &str) -> (String, String) {
    (path.into(), text(link))
}

#[test]
fn a_note_rename_after_the_new_path_is_indexed_keeps_the_newest_text() {
    let (_dir, conn) = db();
    index(&conn, "notes/b.md", &text("c.md"));
    embed(&conn, "notes/b.md", [1., 0.]);
    index(&conn, "archive/b.md", &text("../notes/c.md"));

    rename_note_path(&conn, "notes/b.md", "archive/b.md").unwrap();

    assert_eq!(texts(&conn), [row("archive/b.md", "../notes/c.md")]);
    assert_eq!(rows_with(&conn, "notes/"), 0);

    index(&conn, "notes/b.md", &text("c.md"));
    rename_note_path(&conn, "archive/b.md", "notes/b.md").unwrap();

    assert_eq!(texts(&conn), [row("notes/b.md", "c.md")]);
    assert_eq!(rows_with(&conn, "archive/"), 0);
}

#[test]
fn a_note_rename_before_the_new_path_is_indexed_keeps_the_newest_text() {
    let (_dir, conn) = db();
    index(&conn, "notes/b.md", &text("c.md"));

    rename_note_path(&conn, "notes/b.md", "archive/b.md").unwrap();
    index(&conn, "archive/b.md", &text("../notes/c.md"));

    assert_eq!(texts(&conn), [row("archive/b.md", "../notes/c.md")]);
    assert_eq!(rows_with(&conn, "notes/"), 0);
}

#[test]
fn a_folder_rename_after_one_new_path_is_indexed_moves_each_note() {
    let (_dir, conn) = db();
    for name in ["a", "b", "c"] {
        index(&conn, &format!("work/{name}.md"), &text("../x.md"));
        embed(&conn, &format!("work/{name}.md"), [1., 0.]);
    }
    index(&conn, "deep/er/work/b.md", &text("../../../x.md"));

    assert_eq!(rename_folder_paths(&conn, "work/", "deep/er/work/").unwrap(), 3);

    assert_eq!(
        texts(&conn),
        [
            row("deep/er/work/a.md", "../x.md"),
            row("deep/er/work/b.md", "../../../x.md"),
            row("deep/er/work/c.md", "../x.md"),
        ]
    );
    assert_eq!(rows_with(&conn, "work/"), 0);
    assert!(vector_db::get_embedding(&conn, "deep/er/work/a.md").is_some());
    assert!(vector_db::get_embedding(&conn, "deep/er/work/b.md").is_none());

    index(&conn, "work/b.md", &text("../x.md"));
    assert_eq!(rename_folder_paths(&conn, "deep/er/work/", "work/").unwrap(), 3);

    assert_eq!(
        texts(&conn),
        ["a", "b", "c"].map(|name| row(&format!("work/{name}.md"), "../x.md"))
    );
    assert_eq!(rows_with(&conn, "deep/"), 0);
}

#[test]
fn a_folder_rename_keeps_a_note_that_links_to_the_old_and_the_new_path() {
    let (_dir, conn) = db();
    index(&conn, "work/a.md", "");
    index(&conn, "links.md", "[old](work/a.md) [new](done/a.md)");
    conn.execute(
        "INSERT OR IGNORE INTO outlinks (source_path, target_path)
         VALUES ('links.md', 'work/a.md'), ('links.md', 'done/a.md')",
        [],
    )
    .unwrap();

    assert_eq!(rename_folder_paths(&conn, "work/", "done/").unwrap(), 1);

    assert_eq!(
        pairs(&conn, "SELECT source_path, target_path FROM outlinks"),
        [("links.md".to_string(), "done/a.md".to_string())]
    );
}

#[test]
fn a_rename_to_the_same_path_keeps_the_note() {
    let (_dir, conn) = db();
    index(&conn, "work/a.md", &text("x.md"));

    rename_note_path(&conn, "work/a.md", "work/a.md").unwrap();
    rename_folder_paths(&conn, "work/", "work/").unwrap();

    assert_eq!(texts(&conn), [row("work/a.md", "x.md")]);
}

#[test]
fn the_vector_of_the_new_path_stays_after_a_rename() {
    for by_folder in [false, true] {
        let (dir, conn) = db();
        vector_db::set_model_version(&conn, "model").unwrap();
        index(&conn, "work/a.md", &text("x.md"));
        embed(&conn, "work/a.md", [1., 0.]);
        index(&conn, "done/a.md", &text("../work/x.md"));
        embed(&conn, "done/a.md", [0., 1.]);
        let cache = GraphCache::new(dir.path().into(), "search".into(), 2);
        let notes = cache.acquire(GraphKind::Notes).unwrap();
        let blocks = cache.acquire(GraphKind::Blocks).unwrap();

        std::thread::scope(|scope| {
            let (tx, rx) = channel();
            let cache = &cache;
            scope.spawn(move || writer_thread_loop(rx, conn, cache, &AtomicBool::new(false)));
            if by_folder {
                let (reply, done) = sync_channel(1);
                tx.send(DbCommand::RenamePaths {
                    old_prefix: "work/".into(),
                    new_prefix: "done/".into(),
                    reply,
                })
                .unwrap();
                assert_eq!(done.recv().unwrap(), Ok(1));
            } else {
                let (reply, done) = sync_channel(1);
                tx.send(DbCommand::RenamePath {
                    old_path: "work/a.md".into(),
                    new_path: "done/a.md".into(),
                    reply,
                })
                .unwrap();
                assert_eq!(done.recv().unwrap(), Ok(()));
            }
            tx.send(DbCommand::Shutdown).unwrap();
        });

        let notes = notes.read().unwrap();
        assert!(notes.get_vector("work/a.md").is_none());
        assert_eq!(notes.get_vector("done/a.md").unwrap(), &vec![0., 1.]);
        let blocks = blocks.read().unwrap();
        assert!(blocks.keys_with_prefix("work/a.md\0").is_empty());
        assert_eq!(blocks.keys_with_prefix("done/a.md\0").len(), 1);
    }
}

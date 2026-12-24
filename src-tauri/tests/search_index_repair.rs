use std::io::{Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use rusqlite::Connection;
use tempfile::TempDir;

use crate::features::search::db::{
    embeddable_sections, is_damaged, open_search_db_at_path, rebuild_index, replace_damaged_db, search,
};
use crate::features::search::model::SearchScope;
use crate::features::search::vector_db::{
    get_model_version, init_vector_schema, upsert_block_embeddings, upsert_embedding,
};

struct Vault {
    dir: TempDir,
    db: PathBuf,
}

impl Vault {
    fn root(&self) -> PathBuf {
        self.dir.path().join("notes")
    }

    fn aside(&self) -> PathBuf {
        self.db.with_file_name("vault.damaged.db")
    }

    /// The app opens an index with these two steps.
    fn open(&self) -> Result<Connection, String> {
        let conn = open_search_db_at_path(&self.db)?;
        init_vector_schema(&conn)?;
        Ok(conn)
    }

    fn rebuild(&self) -> Result<Connection, String> {
        let conn = self.open()?;
        let cancel = AtomicBool::new(false);
        rebuild_index(None, "vault", &conn, &self.root(), &cancel, &|_, _| {}, &mut || {})?;
        Ok(conn)
    }

    /// The steps of "Rebuild index" for a vault with no worker.
    fn repair(&self) -> Result<Connection, String> {
        if is_damaged(&self.db) {
            replace_damaged_db(&self.db)?;
        }
        self.rebuild()
    }
}

fn text_of(n: usize) -> String {
    format!("# Note {n}\n\npump 学习机器 [[{}]]\n\n{}", n + 1, "words in a line\n".repeat(50))
}

fn vault() -> Vault {
    let dir = TempDir::new().unwrap();
    let db = dir.path().join("vault.db");
    let vault = Vault { dir, db };
    std::fs::create_dir(vault.root()).unwrap();
    for n in 0..40 {
        std::fs::write(vault.root().join(format!("{n}.md")), text_of(n)).unwrap();
    }
    let conn = vault.rebuild().unwrap();
    conn.execute("UPDATE embedding_meta SET value = 'model-a'", []).unwrap();
    for n in 0..40 {
        let path = format!("{n}.md");
        upsert_embedding(&conn, &path, &[0.5; 64]).unwrap();
        let section = embeddable_sections(&text_of(n), &format!("Note {n}")).remove(0);
        let vectors = [vec![0.5; 64]];
        upsert_block_embeddings(&conn, &path, &section.heading_id, &vectors, &section.hash).unwrap();
    }
    vault
}

fn make_text_index_older(db: &Path) {
    open_search_db_at_path(db)
        .unwrap()
        .execute_batch(
            "DROP TABLE notes_fts;
             CREATE VIRTUAL TABLE notes_fts USING fts5(
                 title, name, path, body, tokenize='unicode61 remove_diacritics 2'
             );
             INSERT INTO notes_fts SELECT title, title, path, 'pump older' FROM notes;
             PRAGMA user_version = 2;",
        )
        .unwrap();
}

fn overwrite(db: &Path, start: u64, length: usize) {
    let mut file = std::fs::OpenOptions::new().write(true).open(db).unwrap();
    file.seek(SeekFrom::Start(start)).unwrap();
    file.write_all(&vec![0xA5; length]).unwrap();
}

fn damage_first_page_of(db: &Path, table: &str) {
    let conn = Connection::open(db).unwrap();
    let sql = "SELECT rootpage FROM sqlite_master WHERE name = ?1";
    let page: u64 = conn.query_row(sql, [table], |row| row.get(0)).unwrap();
    let size: u64 = conn.query_row("PRAGMA page_size", [], |row| row.get(0)).unwrap();
    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
    drop(conn);
    overwrite(db, (page - 1) * size, size as usize);
}

fn count(conn: &Connection, table: &str) -> i64 {
    conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| row.get(0)).unwrap()
}

fn hits(conn: &Connection, query: &str) -> usize {
    search(conn, query, SearchScope::All, 100, None, true, None).unwrap().len()
}

fn assert_complete(conn: &Connection, case: &str) {
    assert_eq!(count(conn, "notes"), 40, "{case}");
    assert_eq!(hits(conn, "pump"), 40, "{case}");
    assert_eq!(hits(conn, "机器"), 40, "{case}");
}

#[test]
fn an_older_text_index_that_is_damaged_does_not_stop_the_open() {
    let vault = vault();
    make_text_index_older(&vault.db);
    damage_first_page_of(&vault.db, "notes_fts_content");

    let conn = open_search_db_at_path(&vault.db).expect("open");

    assert_eq!(count(&conn, "notes"), 40);
    assert_eq!(count(&conn, "note_embeddings"), 40);
}

#[test]
fn a_rebuild_updates_an_older_text_index() {
    let vault = vault();
    let conn = open_search_db_at_path(&vault.db).unwrap();
    make_text_index_older(&vault.db);
    let cancel = AtomicBool::new(false);

    rebuild_index(None, "vault", &conn, &vault.root(), &cancel, &|_, _| {}, &mut || {}).unwrap();

    assert_complete(&conn, "older text index");
}

#[test]
fn a_rebuild_repairs_each_damaged_part_and_keeps_the_vectors() {
    for table in ["notes_fts_content", "notes_fts_data", "notes", "outlinks"] {
        let vault = vault();
        damage_first_page_of(&vault.db, table);

        let conn = vault.repair().unwrap_or_else(|e| panic!("{table}: {e}"));

        assert_complete(&conn, table);
        assert_eq!(count(&conn, "note_embeddings"), 40, "{table}");
        assert_eq!(count(&conn, "block_embeddings"), 40, "{table}");
        assert_eq!(get_model_version(&conn).as_deref(), Some("model-a"), "{table}");
        assert!(vault.aside().exists(), "{table}");
        assert!(!is_damaged(&vault.db), "{table}");
    }
}

#[test]
fn a_rebuild_repairs_an_older_text_index_that_is_damaged() {
    let vault = vault();
    make_text_index_older(&vault.db);
    damage_first_page_of(&vault.db, "notes_fts_content");

    let conn = vault.repair().expect("repair");

    assert_complete(&conn, "older");
    assert_eq!(count(&conn, "note_embeddings"), 40);
}

#[test]
fn a_rebuild_repairs_a_text_index_with_a_part_that_is_gone() {
    let vault = vault();
    Connection::open(&vault.db).unwrap().execute_batch("DROP TABLE notes_fts_content").unwrap();

    assert_complete(&vault.repair().expect("repair"), "no content table");
}

#[test]
fn a_rebuild_replaces_a_file_that_is_not_a_database() {
    let vault = vault();
    overwrite(&vault.db, 0, 4096);

    let conn = vault.repair().expect("repair");

    assert_complete(&conn, "no database");
}

#[test]
fn vectors_that_can_be_read_are_kept_when_others_cannot() {
    let vault = vault();
    damage_first_page_of(&vault.db, "note_embeddings");

    let conn = vault.repair().expect("repair");

    assert_complete(&conn, "note vectors");
    assert_eq!(count(&conn, "note_embeddings"), 0);
    assert_eq!(count(&conn, "block_embeddings"), 40);
}

#[test]
fn vectors_with_no_readable_model_name_are_not_kept() {
    let vault = vault();
    damage_first_page_of(&vault.db, "embedding_meta");

    let conn = vault.repair().expect("repair");

    assert_complete(&conn, "model name");
    assert_eq!(count(&conn, "block_embeddings"), 0);
    assert_eq!(count(&conn, "note_embeddings"), 0);
}

#[test]
fn a_second_repair_replaces_the_file_of_the_first() {
    let vault = vault();
    std::fs::write(vault.aside(), "first").unwrap();
    std::fs::write(vault.db.with_file_name("vault.damaged.db-wal"), "first").unwrap();
    damage_first_page_of(&vault.db, "notes_fts_data");

    let conn = vault.repair().expect("repair");

    assert_complete(&conn, "second repair");
    assert_eq!(count(&conn, "note_embeddings"), 40);
}

#[test]
fn an_index_that_is_healthy_in_use_or_absent_is_not_damaged() {
    let vault = vault();
    assert!(!is_damaged(&vault.db), "healthy");

    let writer = open_search_db_at_path(&vault.db).unwrap();
    writer.execute_batch("BEGIN IMMEDIATE; DELETE FROM notes_fts").unwrap();
    assert!(!is_damaged(&vault.db), "in use");
    writer.execute_batch("ROLLBACK").unwrap();

    make_text_index_older(&vault.db);
    assert!(!is_damaged(&vault.db), "older");

    let absent = vault.db.with_file_name("absent.db");
    assert!(!is_damaged(&absent));
    assert!(!absent.exists());
}

use crate::features::search::db as search_db;
use crate::features::search::hnsw_index::VectorIndex;
use crate::features::search::hybrid;
use crate::features::search::model::{HybridSearchHit, IndexNoteMeta, SearchScope};
use crate::features::search::service::SearchQueryInput;
use rusqlite::Connection;
use std::sync::{Mutex, Once};
use tempfile::TempDir;

static WARNINGS: Mutex<Vec<String>> = Mutex::new(Vec::new());

struct WarningLog;

impl log::Log for WarningLog {
    fn enabled(&self, _: &log::Metadata) -> bool {
        true
    }
    fn log(&self, record: &log::Record) {
        if record.level() == log::Level::Warn {
            WARNINGS.lock().unwrap().push(record.args().to_string());
        }
    }
    fn flush(&self) {}
}

fn record_warnings() {
    static INSTALL: Once = Once::new();
    INSTALL.call_once(|| {
        log::set_boxed_logger(Box::new(WarningLog)).expect("the only logger of the test binary");
        log::set_max_level(log::LevelFilter::Warn);
    });
}

fn damaged_vault() -> (TempDir, Connection, VectorIndex) {
    let dir = TempDir::new().expect("tempdir");
    let conn = search_db::open_search_db_at_path(&dir.path().join("search.db")).expect("db");
    let meta = IndexNoteMeta {
        id: "near.md".into(),
        path: "near.md".into(),
        title: "Near".into(),
        name: "near".into(),
        mtime_ms: 0,
        ctime_ms: 0,
        size_bytes: 0,
        blurb: String::new(),
        file_type: None,
        source: None,
    };
    search_db::upsert_note(&conn, &meta, "biting flies").expect("upsert");
    let mut index = VectorIndex::new(2);
    index.insert("near.md", vec![1.0, 0.0]);
    conn.execute_batch("DROP TABLE notes_fts").expect("damage the text index");
    (dir, conn, index)
}

fn query(text: &str) -> SearchQueryInput {
    SearchQueryInput {
        raw: text.into(),
        text: text.into(),
        scope: SearchScope::All,
        path_filter: None,
    }
}

type Search = fn(
    &Connection,
    &VectorIndex,
    fn() -> Result<Vec<f32>, String>,
    &SearchQueryInput,
) -> Result<Vec<HybridSearchHit>, String>;

const ASK: Search = |conn, index, embed, query| {
    hybrid::context_search_with_embedder(conn, index, embed, query, 15, None, true, None)
};
const OMNIBAR: Search = |conn, index, embed, query| {
    hybrid::search_with_embedder(conn, index, embed, query, 15, None, true, None)
};

#[test]
fn a_keyword_error_with_no_query_vector_is_returned() {
    let (_dir, conn, index) = damaged_vault();

    let error = ASK(&conn, &index, || Err("model loading".into()), &query("biting flies"))
        .expect_err("no half of the search worked");

    assert!(error.contains("notes_fts"), "{error}");
}

#[test]
fn a_keyword_error_leaves_the_vector_hits_and_logs_the_scope() {
    record_warnings();
    for (search, text) in [(ASK, "askflies"), (OMNIBAR, "omniflies")] {
        let (_dir, conn, index) = damaged_vault();

        let hits = search(&conn, &index, || Ok(vec![1.0, 0.0]), &query(text)).expect("vector hits");

        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].note.path, "near.md");
    }

    let warnings = WARNINGS.lock().unwrap();
    let logged = warnings.iter().filter(|w| w.contains("notes_fts") && w.contains("All")).count();
    assert!(logged >= 2, "{warnings:?}");
    assert!(!warnings.iter().any(|w| w.contains("askflies") || w.contains("omniflies")));
}

use crate::features::search::graph_cache::{GraphCache, GraphKind};
use crate::features::search::hnsw_index::{ReconcileDelta, VectorIndex};
use crate::features::search::vector_db;
use rusqlite::Connection;

const NOTE: &str = "n.md";
const DIMS: usize = 8;

fn conn_with_vector_schema() -> Connection {
    let conn = Connection::open_in_memory().expect("in-memory db");
    vector_db::init_vector_schema(&conn).expect("vector schema");
    conn
}

fn good() -> Vec<f32> {
    let mut v = vec![0.0f32; DIMS];
    v[0] = 1.0;
    v
}

/// The two shapes that must never reach an index: a non-finite row, which
/// poisons neighbour selection for every query, and an all-zero row, which
/// `DistCosine` scores 0.0 — nearest — against every query and so would rank
/// first everywhere. `normalize_rows` emits the latter for a degenerate vector.
fn unusable() -> Vec<(&'static str, Vec<f32>)> {
    vec![
        ("nan", vec![f32::NAN; DIMS]),
        ("inf", vec![f32::INFINITY; DIMS]),
        ("neg_inf", vec![f32::NEG_INFINITY; DIMS]),
        ("zero", vec![0.0; DIMS]),
    ]
}

#[test]
fn upsert_embedding_rejects_unusable_vectors() {
    let conn = conn_with_vector_schema();

    for (label, vector) in unusable() {
        assert!(
            vector_db::upsert_embedding(&conn, NOTE, &vector).is_err(),
            "{label} must be refused"
        );
    }

    assert!(
        vector_db::get_embedded_paths(&conn).is_empty(),
        "no unusable row may be persisted"
    );
    vector_db::upsert_embedding(&conn, NOTE, &good()).expect("a usable vector is stored");
    assert_eq!(vector_db::get_embedded_paths(&conn).len(), 1);
}

#[test]
fn upsert_block_embedding_rejects_unusable_vectors() {
    let conn = conn_with_vector_schema();

    for (label, vector) in unusable() {
        assert!(
            vector_db::upsert_block_embeddings(&conn, NOTE, "h1", std::slice::from_ref(&vector), "hash").is_err(),
            "{label} must be refused"
        );
    }

    assert!(vector_db::get_block_hashes(&conn, NOTE).is_empty());
    vector_db::upsert_block_embeddings(&conn, NOTE, "h1", &[good()], "hash")
        .expect("a usable vector is stored");
    assert_eq!(vector_db::get_block_hashes(&conn, NOTE).len(), 1);
}

#[test]
fn rebuild_skips_unusable_rows_already_on_disk() {
    // Rows written before the guard existed must not be reintroduced by a
    // rebuild, which reads SQLite directly rather than going through `upsert`.
    let conn = conn_with_vector_schema();
    vector_db::upsert_embedding(&conn, "good.md", &good()).expect("seed");
    for (label, vector) in unusable() {
        let bytes: Vec<u8> = vector.iter().flat_map(|f| f.to_le_bytes()).collect();
        conn.execute(
            "INSERT INTO note_embeddings (path, embedding) VALUES (?1, ?2)",
            rusqlite::params![format!("{label}.md"), bytes],
        )
        .expect("seed unusable row");
    }

    let idx = VectorIndex::rebuild_from_sqlite(&conn, "notes", DIMS).unwrap();

    assert_eq!(idx.len(), 1, "only the usable row is indexed");
    assert!(idx.get_vector("good.md").is_some());
    assert!(idx.get_vector("zero.md").is_none());

    let hits = idx.search(&good(), 10);
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].0, "good.md");
}

#[test]
fn reconcile_skips_unusable_rows_already_on_disk() {
    let conn = conn_with_vector_schema();
    vector_db::upsert_embedding(&conn, "good.md", &good()).expect("seed");
    let bytes: Vec<u8> = vec![f32::NAN; DIMS]
        .iter()
        .flat_map(|f| f.to_le_bytes())
        .collect();
    conn.execute(
        "INSERT INTO note_embeddings (path, embedding) VALUES (?1, ?2)",
        rusqlite::params!["nan.md", bytes],
    )
    .expect("seed unusable row");

    let mut idx = VectorIndex::new(DIMS);
    idx.reconcile_from_sqlite(&conn, "notes").unwrap();

    assert_eq!(idx.len(), 1);
    assert!(idx.get_vector("nan.md").is_none());
}

#[test]
fn block_rebuild_skips_unusable_rows_already_on_disk() {
    let conn = conn_with_vector_schema();
    vector_db::upsert_block_embeddings(&conn, NOTE, "live", &[good()], "hash").expect("seed");
    let bytes: Vec<u8> = vec![0.0f32; DIMS]
        .iter()
        .flat_map(|f| f.to_le_bytes())
        .collect();
    conn.execute(
        "INSERT INTO block_embeddings (path, heading_id, window_index, embedding, content_hash) VALUES (?1, ?2, 0, ?3, ?4)",
        rusqlite::params![NOTE, "degenerate", bytes, "hash"],
    )
    .expect("seed unusable row");

    let idx = VectorIndex::rebuild_from_sqlite(&conn, "blocks", DIMS).unwrap();

    assert_eq!(idx.len(), 1);
    assert!(idx.get_vector(&vector_db::block_window_key(NOTE, "live", 0)).is_some());
    assert!(idx.get_vector(&vector_db::block_window_key(NOTE, "degenerate", 0)).is_none());
}

#[test]
fn reconcile_counts_each_delta_and_agrees_with_sqlite_search() {
    let conn = conn_with_vector_schema();
    let mut idx = VectorIndex::new(2);
    for key in ["changed", "unchanged", "removed"] {
        idx.insert(key, vec![0.0, 1.0]);
    }
    for (key, vector) in [("changed", [1.0, 0.0]), ("unchanged", [0.0, 1.0]), ("added", [1.0, 0.0])] {
        vector_db::upsert_embedding(&conn, key, &vector).unwrap();
    }
    assert_eq!(idx.reconcile_from_sqlite(&conn, "notes").unwrap(),
               ReconcileDelta { inserted: 1, changed: 1, removed: 1 });
    let expected = VectorIndex::rebuild_from_sqlite(&conn, "notes", 2).unwrap();
    for query in [[0.0, 1.0], [1.0, 0.0]] {
        assert_eq!(idx.search(&query, 4), expected.search(&query, 4));
    }
    idx.mark_clean();
    assert!(idx.reconcile_from_sqlite(&conn, "notes").unwrap().is_empty());
    assert!(!idx.is_dirty());
}

#[test]
fn replacing_all_keys_can_change_dimension() {
    let conn = conn_with_vector_schema();
    vector_db::upsert_embedding(&conn, "new", &[1.0, 0.0]).unwrap();
    let mut idx = VectorIndex::new(3);
    idx.insert("old", vec![0.0, 1.0, 0.0]);
    assert_eq!(idx.reconcile_from_sqlite(&conn, "notes").unwrap(),
               ReconcileDelta { inserted: 1, changed: 0, removed: 1 });
    assert_eq!(idx.search(&[1.0, 0.0], 1), [("new".into(), 0.0)]);
}

#[test]
fn failed_cold_scan_does_not_publish_a_partial_index_and_can_retry() {
    let tmp = tempfile::tempdir().unwrap();
    let conn = Connection::open(tmp.path().join("vault.db")).unwrap();
    vector_db::init_vector_schema(&conn).unwrap();
    vector_db::upsert_embedding(&conn, "good", &good()).unwrap();
    let version = vector_db::get_model_version(&conn).unwrap();
    VectorIndex::rebuild_from_sqlite(&conn, "notes", DIMS).unwrap()
        .dump(tmp.path(), "vault-notes", &version).unwrap();

    conn.execute("INSERT INTO note_embeddings(path, embedding) VALUES ('bad', 'not a blob')", []).unwrap();
    let cache = GraphCache::new(tmp.path().into(), "vault".into(), DIMS);
    assert!(cache.acquire(GraphKind::Notes).is_err());
    assert!(cache.resident(GraphKind::Notes).is_none());
    vector_db::upsert_embedding(&conn, "bad", &good()).unwrap();
    assert_eq!(cache.acquire(GraphKind::Notes).unwrap().read().unwrap().len(), 2);
}

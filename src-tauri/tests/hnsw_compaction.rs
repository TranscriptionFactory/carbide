use crate::features::search::hnsw_index::VectorIndex;
use std::sync::atomic::AtomicBool;

const DIMS: usize = 8;

fn unit_vec(seed: usize) -> Vec<f32> {
    let raw: Vec<f32> = (0..DIMS)
        .map(|d| ((seed * 31 + d * 17) % 97) as f32 + 1.0)
        .collect();
    let norm = raw.iter().map(|x| x * x).sum::<f32>().sqrt();
    raw.into_iter().map(|x| x / norm).collect()
}

/// 200 inserted, 120 removed: 60% stale, past the 30% rebuild threshold.
fn stale_index() -> VectorIndex {
    let mut idx = VectorIndex::new(DIMS);
    for i in 0..200 {
        idx.insert(&format!("k{i}"), unit_vec(i));
    }
    for i in 0..120 {
        idx.remove(&format!("k{i}"));
    }
    idx.mark_clean();
    idx
}

fn top_hit(idx: &VectorIndex, seed: usize) -> Option<String> {
    idx.search(&unit_vec(seed), 1)
        .into_iter()
        .next()
        .map(|(key, _)| key)
}

#[test]
fn a_raised_cancel_abandons_the_build() {
    let idx = stale_index();
    assert!(idx.build_compacted(&AtomicBool::new(true)).is_none());
}

#[test]
fn an_abandoned_build_leaves_the_index_unchanged() {
    let idx = stale_index();
    let _ = idx.build_compacted(&AtomicBool::new(true));

    assert!(idx.needs_rebuild());
    assert!(!idx.is_dirty());
    assert_eq!(idx.len(), 80);
    assert_eq!(top_hit(&idx, 150).as_deref(), Some("k150"));
}

#[test]
fn applying_a_build_reclaims_stale_nodes_and_keeps_every_live_key() {
    let mut idx = stale_index();
    let compacted = idx
        .build_compacted(&AtomicBool::new(false))
        .expect("uncancelled build completes");
    idx.apply_compacted(compacted);

    assert!(!idx.needs_rebuild());
    assert!(idx.is_dirty());
    assert_eq!(idx.len(), 80);
    for i in 120..200 {
        assert_eq!(
            top_hit(&idx, i),
            Some(format!("k{i}")),
            "lost live key k{i}"
        );
    }
    assert!(idx
        .search(&unit_vec(5), 80)
        .iter()
        .all(|(key, _)| key != "k5"));
}

#[test]
fn a_compacted_index_keeps_accepting_inserts() {
    let mut idx = stale_index();
    idx.compact_from_vectors();
    idx.insert("fresh", unit_vec(500));

    assert_eq!(idx.len(), 81);
    assert_eq!(top_hit(&idx, 500).as_deref(), Some("fresh"));
}

#[test]
fn exact_and_scoped_rankings_survive_compaction_and_reload() {
    let mut idx = VectorIndex::new(2);
    idx.insert("a", vec![1.0, 0.0]);
    idx.insert("b", vec![0.0, 1.0]);
    idx.insert("old", vec![-1.0, 0.0]);
    idx.rename("old", "c");
    idx.insert("c", vec![1.0, 0.0]);
    idx.insert("removed", vec![1.0, 0.0]);
    idx.remove("removed");

    let check = |index: &VectorIndex| {
        let q = [1.0, 0.0];
        assert_eq!(index.search(&q, 4), [("a".into(), 0.0), ("c".into(), 0.0), ("b".into(), 1.0)]);
        assert_eq!(index.search_within(&q, ["removed", "b", "old", "c"].into_iter(), 3),
                   [("c".into(), 0.0), ("b".into(), 1.0)]);
    };
    check(&idx);
    idx.compact_from_vectors();
    check(&idx);
    let dir = tempfile::tempdir().unwrap();
    idx.dump(dir.path(), "test", "model").unwrap();
    check(&VectorIndex::load_from_dump(dir.path(), "test", "model", 2).unwrap());
}

#[test]
fn truncated_vector_payload_falls_back_instead_of_exiting_on_reload() {
    let dir = tempfile::tempdir().unwrap();
    let mut index = VectorIndex::new(DIMS);
    index.insert("note", unit_vec(7));
    index.dump(dir.path(), "test", "model").unwrap();
    let data = std::fs::read_dir(dir.path()).unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.extension().is_some_and(|extension| extension == "data"))
        .unwrap();
    let file = std::fs::OpenOptions::new().write(true).open(data).unwrap();
    file.set_len(file.metadata().unwrap().len() - 1).unwrap();

    assert!(VectorIndex::load_from_dump(dir.path(), "test", "model", DIMS).is_none());
}

#[test]
fn first_query_after_cold_folder_rename_compacts_the_reconciled_dump() {
    use crate::features::search::vector_db;

    let dir = tempfile::tempdir().unwrap();
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    vector_db::init_vector_schema(&conn).unwrap();
    for i in 0..128 {
        vector_db::upsert_block_embeddings(
            &conn,
            &format!("before/{i}.md"),
            "h",
            &[unit_vec(i)],
            "hash",
        )
        .unwrap();
    }
    let original = VectorIndex::rebuild_from_sqlite(&conn, "blocks", DIMS).unwrap();
    original.dump(dir.path(), "vault-blocks", "model").unwrap();
    drop(original);
    vector_db::rename_block_embeddings_by_prefix(&conn, "before/", "after/").unwrap();
    let graph =
        VectorIndex::load_or_rebuild(&conn, "blocks", DIMS, dir.path(), "vault-blocks", "model")
            .unwrap();
    assert_eq!(graph.len(), 128);
    assert!(
        !graph.needs_rebuild(),
        "the first search must not overfetch the entire old folder"
    );
    assert!(graph.keys().all(|key| key.starts_with("after/")));
    assert!(!graph.search(&unit_vec(0), 5).is_empty());
}

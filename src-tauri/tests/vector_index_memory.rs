use crate::features::search::{
    db, embedding_model,
    embeddings::EmbeddingService,
    graph_cache::{GraphCache, GraphKind, BLOCK_IDLE},
    hnsw_index::VectorIndex,
    hybrid,
    model::SearchScope,
    service::{search_blocks_indexed, writer_thread_loop, DbCommand, SearchQueryInput},
    vector_db,
};
use rusqlite::{Connection, OpenFlags};
use std::{
    path::PathBuf,
    sync::{atomic::AtomicBool, mpsc, Arc},
    thread,
    time::{Duration, Instant},
};

/// Run alone with --ignored --nocapture. Send a newline on stdin after sampling.
#[test]
#[ignore = "requires a copied block index and an external heap sampler"]
fn sample_block_dump_load() {
    let db = PathBuf::from(std::env::var_os("CARBIDE_PROBE_DB").expect("path to copied DB"));
    let conn = Connection::open_with_flags(&db, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let version = vector_db::get_model_version(&conn).expect("stored model version");
    let basename = format!("{}-blocks", db.file_stem().unwrap().to_str().unwrap());
    let dims: usize = conn.query_row("SELECT length(embedding)/4 FROM block_embeddings LIMIT 1", [], |r| r.get(0)).unwrap();
    let start = Instant::now();
    let mut index = VectorIndex::load_from_dump(db.parent().unwrap(), &basename, &version, dims)
        .expect("expected a matching block dump, not a rebuild");
    let delta = index.reconcile_from_sqlite(&conn, "blocks").unwrap();
    println!("loaded={} seconds={:.3} delta={delta:?}", index.len(), start.elapsed().as_secs_f64());
    std::io::stdin().read_line(&mut String::new()).unwrap();
    // Fingerprint ordered keys and score bits without logging vault content.
    let mut digest = blake3::Hasher::new();
    let mut keys: Vec<_> = index.keys().collect();
    keys.sort_unstable();
    for key in keys.iter().step_by((keys.len() / 32).max(1)) {
        let query = index.get_vector(key).unwrap();
        for (hit, score) in index.search(query, 20) {
            digest.update(&(hit.len() as u64).to_le_bytes());
            digest.update(hit.as_bytes());
            digest.update(&score.to_bits().to_le_bytes());
        }
    }
    println!("rank_digest={}", digest.finalize());
}

fn sample_phase(label: &str) {
    println!("phase={label}");
    std::io::stdin().read_line(&mut String::new()).unwrap();
}

fn wait_for_writer(tx: &mpsc::Sender<DbCommand>) {
    let (reply, ready) = mpsc::sync_channel(1);
    tx.send(DbCommand::RemoveNotes { note_ids: Vec::new(), reply }).unwrap();
    ready.recv().unwrap().unwrap();
}

/// Run alone; pass a disposable, writable fixture copy and a predownloaded model.
/// At each phase sample this process, then send a newline on stdin.
#[test]
#[ignore = "requires a copied vault index, model cache and external memory sampler"]
fn sample_search_residency() {
    let path = PathBuf::from(std::env::var_os("CARBIDE_PROBE_DB").expect("copied database path"));
    let model_dir = PathBuf::from(std::env::var_os("CARBIDE_MODEL_CACHE").expect("model cache"));
    let query = std::env::var("CARBIDE_PROBE_QUERY").expect("a query with keyword hits");
    let read = db::open_search_db_at_path(&path).unwrap();
    let writer = db::open_search_db_at_path(&path).unwrap();
    let version = vector_db::get_model_version(&writer).expect("fixture model version");
    let (id, _) = version.split_once('@').unwrap();
    assert_eq!(version, embedding_model::model_version_token(id));
    let dims = embedding_model::lookup(id).dims;
    let vault_id = path.file_stem().unwrap().to_str().unwrap();
    let graphs = Arc::new(GraphCache::new(
        path.parent().unwrap().to_owned(),
        vault_id.into(),
        dims,
    ));
    let (tx, rx) = mpsc::channel();
    let worker_graphs = Arc::clone(&graphs);
    let worker = thread::spawn(move || {
        writer_thread_loop(rx, writer, &worker_graphs, &AtomicBool::new(false))
    });
    // Wait for the production writer's note metadata cache, without changing any rows.
    wait_for_writer(&tx);
    sample_phase("open_idle");

    let q = SearchQueryInput {
        raw: query.clone(),
        text: query.clone(),
        scope: SearchScope::All,
        path_filter: None,
    };
    let start = Instant::now();
    let hits = hybrid::fts_search(&read, &q, 20, true).unwrap();
    println!(
        "keyword_ms={:.2} hits={}",
        start.elapsed().as_secs_f64() * 1000.,
        hits.len()
    );
    assert!(!hits.is_empty());
    assert!(graphs.resident(GraphKind::Notes).is_none());
    assert!(graphs.resident(GraphKind::Blocks).is_none());

    let mut start = Instant::now();
    let model = EmbeddingService::new(model_dir, id).unwrap();
    let mut expected = None;
    let cycles = std::env::var("CARBIDE_PROBE_CYCLES").map_or(5, |s| s.parse().unwrap());
    assert!(cycles > 0);
    for cycle in 1..=cycles {
        let query_vec = model.embed_query(&query).unwrap();
        let graph = graphs.acquire(GraphKind::Blocks).unwrap();
        let hits = search_blocks_indexed(&read, &graph.read().unwrap(), &query_vec, 15, None, None, true)
            .unwrap()
            .into_hits(|text| model.split_to_token_budget(text));
        println!(
            "passage_ms={:.2} hits={}",
            start.elapsed().as_secs_f64() * 1000.,
            hits.len()
        );
        assert!(!hits.is_empty());
        let mut digest = blake3::Hasher::new();
        for hit in hits {
            digest.update(hit.note.path.as_bytes());
            digest.update(hit.heading_id.as_bytes());
            digest.update(&hit.distance.to_bits().to_le_bytes());
        }
        let digest = digest.finalize();
        println!("passage_rank_digest={digest}");
        if let Some(expected) = expected {
            assert_eq!(digest, expected);
        }
        expected = Some(digest);
        drop(graph);
        sample_phase("passage_loaded");
        if cycle == cycles && std::env::var_os("CARBIDE_PROBE_WALL_IDLE").is_some() {
            let idle = Instant::now();
            while graphs.resident(GraphKind::Blocks).is_some() {
                assert!(idle.elapsed() < BLOCK_IDLE * 3, "idle writer did not evict");
                thread::sleep(Duration::from_millis(250));
            }
            wait_for_writer(&tx);
            println!("wall_idle_seconds={:.2}", idle.elapsed().as_secs_f64());
        } else {
            assert!(graphs.evict_idle_blocks(&read, Instant::now() + BLOCK_IDLE));
        }
        assert!(graphs.resident(GraphKind::Blocks).is_none());
        assert!(graphs.resident(GraphKind::Notes).is_none());
        sample_phase("evicted_idle");
        start = Instant::now();
    }
    tx.send(DbCommand::Shutdown).unwrap();
    worker.join().unwrap();
    std::hint::black_box(&model);
}

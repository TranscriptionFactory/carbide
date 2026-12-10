use crate::features::search::{hnsw_index::VectorIndex, vector_db};
use rusqlite::{Connection, OpenFlags};
use std::{path::PathBuf, time::Instant};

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
    let delta = index.reconcile_from_sqlite(&conn, "blocks");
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

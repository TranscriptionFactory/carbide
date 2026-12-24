use super::embedding_model;
use super::hnsw_index::{is_usable_vector, VectorIndex};
use rusqlite::{params, Connection};
use std::collections::{HashMap, HashSet};

/// Seeded into fresh databases only (`INSERT OR IGNORE`). Databases written by
/// an earlier encoding keep their old token, so the comparison in the embed
/// pass sees a mismatch and wipes-and-re-embeds without migration code.
pub fn default_model_version() -> String {
    embedding_model::model_version_token(embedding_model::DEFAULT_MODEL_SHORT_ID)
}

pub fn init_vector_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS note_embeddings (
            path TEXT PRIMARY KEY,
            embedding BLOB NOT NULL
        );

        CREATE TABLE IF NOT EXISTS block_embeddings (
            path TEXT NOT NULL,
            heading_id TEXT NOT NULL,
            window_index INTEGER NOT NULL,
            embedding BLOB NOT NULL,
            content_hash TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (path, heading_id, window_index)
        );

        CREATE TABLE IF NOT EXISTS embedding_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

",
    )
    .map_err(|e| e.to_string())?;

    if conn.prepare("SELECT window_index FROM block_embeddings LIMIT 0").is_err() {
        let transaction = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        transaction.execute_batch(
            "DROP TABLE block_embeddings;
             CREATE TABLE block_embeddings (
                 path TEXT NOT NULL,
                 heading_id TEXT NOT NULL,
                 window_index INTEGER NOT NULL,
                 embedding BLOB NOT NULL,
                 content_hash TEXT NOT NULL,
                 PRIMARY KEY (path, heading_id, window_index)
             );
             DELETE FROM note_embeddings;",
        ).map_err(|e| e.to_string())?;
        transaction.commit().map_err(|e| e.to_string())?;
    }

    conn.execute(
        "INSERT OR IGNORE INTO embedding_meta (key, value) VALUES ('model_version', ?1)",
        params![default_model_version()],
    )
    .map_err(|e| e.to_string())?;

    Ok(())
}

/// Read-only probe for databases whose vector schema is already in place, so
/// `open_search_db` can skip `init_vector_schema` on every open. The init's
/// `INSERT OR IGNORE INTO embedding_meta` is a write, and a write per open
/// queues behind concurrent write transactions until `busy_timeout` expires
/// (`Failed to init vector schema: database is locked`); in WAL mode this
/// read never waits for the write lock. Probing the schema (instead of a
/// process-wide set of initialized paths) also re-inits correctly when a db
/// file is deleted and recreated at the same path mid-session.
pub fn vector_schema_initialized(conn: &Connection) -> bool {
    let meta_seeded = conn
        .query_row(
            "SELECT 1 FROM embedding_meta WHERE key = 'model_version'",
            [],
            |_| Ok(()),
        )
        .is_ok();
    // Legacy caches need migration before readers can address individual windows.
    let window_schema_present = conn
        .prepare("SELECT content_hash, window_index FROM block_embeddings LIMIT 0")
        .is_ok();
    meta_seeded && window_schema_present
}

/// SQLite's default `SQLITE_MAX_VARIABLE_NUMBER` is 32766; an unchunked
/// `IN (?,?,…)` over a whole vault silently fails to prepare above it.
const SQL_IN_CHUNK: usize = 900;

pub fn upsert_embedding(conn: &Connection, path: &str, embedding: &[f32]) -> Result<(), String> {
    if !is_usable_vector(embedding) {
        return Err(format!("refusing to store unusable embedding for {path}"));
    }
    let bytes = floats_to_bytes(embedding);
    conn.execute(
        "INSERT OR REPLACE INTO note_embeddings (path, embedding) VALUES (?1, ?2)",
        params![path, bytes],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn remove_embedding(conn: &Connection, path: &str) -> Result<(), String> {
    conn.execute("DELETE FROM note_embeddings WHERE path = ?1", params![path])
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn remove_embeddings_by_prefix(conn: &Connection, prefix: &str) -> Result<(), String> {
    let escaped = prefix
        .replace('\\', r"\\")
        .replace('%', r"\%")
        .replace('_', r"\_");
    let pattern = format!("{escaped}%");
    conn.execute(
        "DELETE FROM note_embeddings WHERE path LIKE ?1 ESCAPE '\\'",
        params![pattern],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn rename_embedding_path(
    conn: &Connection,
    old_path: &str,
    new_path: &str,
) -> Result<(), String> {
    conn.execute(
        "UPDATE note_embeddings SET path = ?1 WHERE path = ?2",
        params![new_path, old_path],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn rename_embeddings_by_prefix(
    conn: &Connection,
    old_prefix: &str,
    new_prefix: &str,
) -> Result<(), String> {
    // SQLite substr() is character-based for TEXT; a byte count would strip
    // extra characters when the prefix contains multi-byte UTF-8.
    let old_len = old_prefix.chars().count() as i64;
    conn.execute(
        "UPDATE note_embeddings SET path = ?1 || substr(path, ?2 + 1) WHERE substr(path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
fn knn_search(
    conn: &Connection,
    query_vec: &[f32],
    limit: usize,
) -> Result<Vec<(String, f32)>, String> {
    let mut stmt = conn
        .prepare("SELECT path, embedding FROM note_embeddings")
        .map_err(|e| e.to_string())?;

    let mut scored: Vec<(String, f32)> = stmt
        .query_map([], |row| {
            let path: String = row.get(0)?;
            let blob: Vec<u8> = row.get(1)?;
            Ok((path, blob))
        })
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .map(|(path, blob)| {
            let vec = bytes_to_floats(&blob);
            let dist = dot_distance(query_vec, &vec);
            (path, dist)
        })
        .collect();

    scored.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    scored.truncate(limit);
    Ok(scored)
}

/// Pairwise semantic edges among a *selected set* of notes (the related-notes
/// graph). Vectors are read from the in-memory index via `get_vector`, so there
/// is no SQLite scan or per-call deserialization.
///
/// This is intentionally exhaustive within `paths` rather than delegating to
/// `VectorIndex::search`: that returns *global* nearest neighbours which, once
/// filtered back down to `paths`, would silently drop in-set edges that fall
/// outside the global top-K. The O(set²) cost is over O(1) in-memory lookups on
/// a user-selected subset, not the whole vault. `distance_threshold` is on the
/// same scale as `VectorIndex` distances (`dot_distance = 1 − dot ≡ DistCosine`
/// for the L2-normalized vectors we store).
pub(crate) fn knn_search_batch_indexed(
    note_index: &VectorIndex,
    paths: &[String],
    limit: usize,
    distance_threshold: f32,
    linked_sets: &HashMap<String, HashSet<String>>,
) -> Vec<(String, String, f32)> {
    let path_set: HashSet<&str> = paths.iter().map(|s| s.as_str()).collect();
    let mut seen = HashSet::new();
    let mut edges = Vec::new();
    let empty_set = HashSet::new();

    for query_path in paths {
        let query_vec = match note_index.get_vector(query_path) {
            Some(v) => v,
            None => continue,
        };

        let linked = linked_sets.get(query_path.as_str()).unwrap_or(&empty_set);

        let mut scored: Vec<(&str, f32)> = paths
            .iter()
            .filter(|p| p.as_str() != query_path.as_str() && !linked.contains(p.as_str()))
            .filter_map(|p| {
                let v = note_index.get_vector(p)?;
                let dist = dot_distance(query_vec, v);
                (dist < distance_threshold).then_some((p.as_str(), dist))
            })
            .collect();

        scored.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
        scored.truncate(limit);

        for (target, distance) in scored {
            if !path_set.contains(target) {
                continue;
            }
            let key = if query_path.as_str() < target {
                format!("{query_path}|{target}")
            } else {
                format!("{target}|{query_path}")
            };
            if seen.contains(&key) {
                continue;
            }
            seen.insert(key);
            edges.push((query_path.clone(), target.to_string(), distance));
        }
    }

    edges
}

// --- Block embeddings (section-level) ---

pub fn block_window_key(path: &str, heading_id: &str, window_index: usize) -> String {
    format!("{path}\0{heading_id}\0{window_index}")
}

pub fn parse_block_window_key(key: &str) -> Option<(&str, &str, usize)> {
    let (path, rest) = key.split_once('\0')?;
    let (heading_id, window) = rest.split_once('\0')?;
    Some((path, heading_id, window.parse().ok()?))
}

/// Score only this candidate's windows and keep the same key tie-break as VectorIndex::search_within.
pub(crate) fn nearest_block_window(
    conn: &Connection,
    path: &str,
    query: &[f32],
) -> rusqlite::Result<Option<(String, usize)>> {
    let mut stmt = conn.prepare_cached(
        "SELECT heading_id, window_index, embedding FROM block_embeddings WHERE path = ?1",
    )?;
    let mut rows = stmt.query([path])?;
    let mut best: Option<(f32, String)> = None;
    while let Some(row) = rows.next()? {
        let embedding = bytes_to_floats(row.get_ref(2)?.as_blob()?);
        if embedding.len() != query.len() || !is_usable_vector(&embedding) {
            continue;
        }
        let distance = dot_distance(query, &embedding);
        let key = block_window_key(path, row.get_ref(0)?.as_str()?, row.get(1)?);
        if best.as_ref().is_none_or(|(best_distance, best_key)| {
            distance.total_cmp(best_distance).then_with(|| key.cmp(best_key)).is_lt()
        }) {
            best = Some((distance, key));
        }
    }
    Ok(best.and_then(|(_, key)| {
        let (_, heading, window) = parse_block_window_key(&key)?;
        Some((heading.to_owned(), window))
    }))
}

pub fn upsert_block_embeddings(
    conn: &Connection,
    path: &str,
    heading_id: &str,
    embeddings: &[Vec<f32>],
    content_hash: &str,
) -> Result<(), String> {
    if embeddings.is_empty() || embeddings.iter().any(|v| !is_usable_vector(v)) {
        return Err(format!("refusing to store unusable embedding for {path}#{heading_id}"));
    }
    conn.execute_batch("SAVEPOINT block_windows").map_err(|e| e.to_string())?;
    let result = (|| -> rusqlite::Result<()> {
        conn.execute(
            "DELETE FROM block_embeddings WHERE path = ?1 AND heading_id = ?2",
            params![path, heading_id],
        )?;
        for (window_index, embedding) in embeddings.iter().enumerate() {
            conn.execute(
                "INSERT INTO block_embeddings (path, heading_id, window_index, embedding, content_hash) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![path, heading_id, window_index, floats_to_bytes(embedding), content_hash],
            )?;
        }
        conn.execute_batch("RELEASE block_windows")
    })();
    if result.is_err() {
        conn.execute_batch("ROLLBACK TO block_windows; RELEASE block_windows")
            .map_err(|e| e.to_string())?;
    }
    result.map_err(|e| e.to_string())
}

pub fn remove_block_embeddings(conn: &Connection, path: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM block_embeddings WHERE path = ?1",
        params![path],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn get_paths_with_block(
    conn: &Connection,
    heading_id: &str,
) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT DISTINCT path FROM block_embeddings WHERE heading_id = ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map(params![heading_id], |row| row.get(0)).map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

pub fn get_block_hashes(conn: &Connection, path: &str) -> HashMap<String, String> {
    let mut stmt = match conn
        .prepare("SELECT DISTINCT heading_id, content_hash FROM block_embeddings WHERE path = ?1")
    {
        Ok(s) => s,
        Err(_) => return HashMap::new(),
    };
    let rows = match stmt.query_map(params![path], |row| {
        let heading_id: String = row.get(0)?;
        let hash: String = row.get(1)?;
        Ok((heading_id, hash))
    }) {
        Ok(r) => r,
        Err(_) => return HashMap::new(),
    };
    rows.filter_map(|r| r.ok()).collect()
}

/// Drops the embeddings made stale by a content change. A block embedding is
/// deleted when its section was removed or its `content_hash` no longer matches
/// the current section text; the note-level embedding is cleared whenever the
/// embeddable section set changed at all, so it is recomposed from fresh blocks.
///
/// `current_hashes` maps `heading_id -> content_hash` for the note's current
/// embeddable sections. The bulk index path (rebuild/sync) only ever *adds*
/// missing embeddings, so without this it would keep serving vectors computed
/// from the old content indefinitely.
pub fn invalidate_changed_block_embeddings(
    conn: &Connection,
    path: &str,
    current_hashes: &HashMap<String, String>,
) -> Result<bool, String> {
    // A text index with no vector tables has nothing to invalidate.
    if !vector_schema_initialized(conn) {
        return Ok(false);
    }
    let stored = get_block_hashes(conn, path);
    if stored == *current_hashes {
        return Ok(false);
    }
    for (heading_id, stored_hash) in &stored {
        if current_hashes.get(heading_id) != Some(stored_hash) {
            conn.execute(
                "DELETE FROM block_embeddings WHERE path = ?1 AND heading_id = ?2",
                params![path, heading_id],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    remove_embedding(conn, path)?;
    Ok(true)
}

pub fn remove_block_embeddings_by_prefix(conn: &Connection, prefix: &str) -> Result<(), String> {
    let escaped = prefix
        .replace('\\', r"\\")
        .replace('%', r"\%")
        .replace('_', r"\_");
    let pattern = format!("{escaped}%");
    conn.execute(
        "DELETE FROM block_embeddings WHERE path LIKE ?1 ESCAPE '\\'",
        params![pattern],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn rename_block_embedding_path(
    conn: &Connection,
    old_path: &str,
    new_path: &str,
) -> Result<(), String> {
    conn.execute(
        "UPDATE block_embeddings SET path = ?1 WHERE path = ?2",
        params![new_path, old_path],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn rename_block_embeddings_by_prefix(
    conn: &Connection,
    old_prefix: &str,
    new_prefix: &str,
) -> Result<(), String> {
    // SQLite substr() is character-based for TEXT; a byte count would strip
    // extra characters when the prefix contains multi-byte UTF-8.
    let old_len = old_prefix.chars().count() as i64;
    conn.execute(
        "UPDATE block_embeddings SET path = ?1 || substr(path, ?2 + 1) WHERE substr(path, 1, ?2) = ?3",
        params![new_prefix, old_len, old_prefix],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn get_block_embeddings_for_note(conn: &Connection, path: &str) -> Vec<(String, Vec<f32>)> {
    let mut stmt =
        match conn.prepare("SELECT heading_id, embedding FROM block_embeddings WHERE path = ?1") {
            Ok(s) => s,
            Err(_) => return vec![],
        };
    let rows = match stmt.query_map(params![path], |row| {
        let heading_id: String = row.get(0)?;
        let blob: Vec<u8> = row.get(1)?;
        Ok((heading_id, blob))
    }) {
        Ok(r) => r,
        Err(_) => return vec![],
    };
    // Same guard as the batch sibling below: a legacy non-finite row would
    // otherwise reach `mean_pool_normalize`, whose norm is then NaN — so the
    // `norm > 0.0` branch does not zero it — and the composed note vector is
    // refused at ingest, leaving the save path with no vector at all while the
    // batch path composes a clean one from the surviving blocks.
    rows.filter_map(|r| r.ok())
        .map(|(heading_id, blob)| (heading_id, bytes_to_floats(&blob)))
        .filter(|(_, vec)| is_usable_vector(vec))
        .collect()
}

pub fn get_block_embeddings_for_notes(
    conn: &Connection,
    paths: &[&str],
) -> HashMap<String, Vec<(String, Vec<f32>)>> {
    let mut map: HashMap<String, Vec<(String, Vec<f32>)>> = HashMap::new();
    // Chunked because an unchunked `IN` list fails to prepare past SQLite's
    // variable limit — and the old code answered that failure with an empty
    // map, so every note in a large vault fell through to the single-note
    // fallback embed, silently and with no log.
    for chunk in paths.chunks(SQL_IN_CHUNK) {
        let placeholders: Vec<&str> = chunk.iter().map(|_| "?").collect();
        let sql = format!(
            "SELECT path, heading_id, embedding FROM block_embeddings WHERE path IN ({})",
            placeholders.join(",")
        );
        let mut stmt = match conn.prepare(&sql) {
            Ok(s) => s,
            Err(e) => {
                log::warn!("get_block_embeddings_for_notes: prepare failed: {e}");
                continue;
            }
        };
        let params: Vec<&dyn rusqlite::types::ToSql> = chunk
            .iter()
            .map(|p| p as &dyn rusqlite::types::ToSql)
            .collect();
        let rows = match stmt.query_map(params.as_slice(), |row| {
            let path: String = row.get(0)?;
            let heading_id: String = row.get(1)?;
            let blob: Vec<u8> = row.get(2)?;
            Ok((path, heading_id, blob))
        }) {
            Ok(r) => r,
            Err(e) => {
                log::warn!("get_block_embeddings_for_notes: query failed: {e}");
                continue;
            }
        };
        for row in rows.flatten() {
            let vec = bytes_to_floats(&row.2);
            if is_usable_vector(&vec) {
                map.entry(row.0).or_default().push((row.1, vec));
            }
        }
    }
    map
}

/// Mean-pools `vecs` and L2-normalizes the result.
/// Returns an empty vec if `vecs` is empty.
/// The returned vector is unit-length, compatible with cosine KNN retrieval. (ref: DL-003)
pub fn mean_pool_normalize(vecs: &[Vec<f32>]) -> Vec<f32> {
    let Some(first) = vecs.first() else {
        return vec![];
    };
    let dim = first.len();
    let mut mean = vec![0.0f32; dim];
    for v in vecs {
        for (m, x) in mean.iter_mut().zip(v.iter()) {
            *m += x;
        }
    }
    let n = vecs.len() as f32;
    mean.iter_mut().for_each(|m| *m /= n);
    let norm: f32 = mean.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        mean.iter_mut().for_each(|m| *m /= norm);
    }
    mean
}

pub fn get_block_embedded_paths(conn: &Connection) -> HashSet<String> {
    let mut stmt = match conn.prepare("SELECT DISTINCT path FROM block_embeddings") {
        Ok(s) => s,
        Err(e) => {
            log::warn!("get_block_embedded_paths: prepare failed: {e}");
            return HashSet::new();
        }
    };
    let rows = match stmt.query_map([], |row| row.get::<_, String>(0)) {
        Ok(r) => r,
        Err(e) => {
            log::warn!("get_block_embedded_paths: query failed: {e}");
            return HashSet::new();
        }
    };
    rows.filter_map(|r| r.ok()).collect()
}

pub fn get_block_embedded_keys(conn: &Connection) -> HashSet<String> {
    let mut stmt = match conn.prepare("SELECT DISTINCT path, heading_id FROM block_embeddings") {
        Ok(s) => s,
        Err(e) => {
            log::warn!("get_block_embedded_keys: prepare failed: {e}");
            return HashSet::new();
        }
    };
    let rows = match stmt.query_map([], |row| {
        let path: String = row.get(0)?;
        let heading_id: String = row.get(1)?;
        Ok(format!("{path}\0{heading_id}"))
    }) {
        Ok(r) => r,
        Err(e) => {
            log::warn!("get_block_embedded_keys: query failed: {e}");
            return HashSet::new();
        }
    };
    rows.filter_map(|r| r.ok()).collect()
}

pub fn get_block_embedding_count(conn: &Connection) -> usize {
    conn.query_row("SELECT COUNT(*) FROM block_embeddings", [], |row| {
        row.get::<_, i64>(0)
    })
    .unwrap_or(0) as usize
}

pub fn clear_all_block_embeddings(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM block_embeddings", [])
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn get_embedding(conn: &Connection, path: &str) -> Option<Vec<f32>> {
    let bytes: Vec<u8> = conn
        .query_row(
            "SELECT embedding FROM note_embeddings WHERE path = ?1",
            params![path],
            |row| row.get(0),
        )
        .ok()?;
    let floats = bytes_to_floats(&bytes);
    is_usable_vector(&floats).then_some(floats)
}

pub fn has_embedding(conn: &Connection, path: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM note_embeddings WHERE path = ?1",
        params![path],
        |_| Ok(()),
    )
    .is_ok()
}

pub fn get_embedded_paths(conn: &Connection) -> HashSet<String> {
    let mut stmt = match conn.prepare("SELECT path FROM note_embeddings") {
        Ok(s) => s,
        Err(e) => {
            log::warn!("get_embedded_paths: prepare failed: {e}");
            return HashSet::new();
        }
    };
    let rows = match stmt.query_map([], |row| row.get::<_, String>(0)) {
        Ok(r) => r,
        Err(e) => {
            log::warn!("get_embedded_paths: query failed: {e}");
            return HashSet::new();
        }
    };
    rows.filter_map(|r| r.ok()).collect()
}

pub fn get_embedding_count(conn: &Connection) -> usize {
    conn.query_row("SELECT COUNT(*) FROM note_embeddings", [], |row| {
        row.get::<_, i64>(0)
    })
    .unwrap_or(0) as usize
}

pub fn get_model_version(conn: &Connection) -> Option<String> {
    conn.query_row(
        "SELECT value FROM embedding_meta WHERE key = 'model_version'",
        [],
        |row| row.get(0),
    )
    .ok()
}

pub fn clear_all_embeddings(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM note_embeddings", [])
        .map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM block_embeddings", [])
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn set_model_version(conn: &Connection, version: &str) -> Result<(), String> {
    conn.execute(
        "INSERT OR REPLACE INTO embedding_meta (key, value) VALUES ('model_version', ?1)",
        params![version],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn dot_distance(a: &[f32], b: &[f32]) -> f32 {
    let mut dot = 0.0f32;
    for (x, y) in a.iter().zip(b.iter()) {
        dot += x * y;
    }
    1.0 - dot
}

fn floats_to_bytes(floats: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(floats.len() * 4);
    for f in floats {
        bytes.extend_from_slice(&f.to_le_bytes());
    }
    bytes
}

pub(crate) fn bytes_to_floats(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn setup() -> Connection {
        let conn = Connection::open_in_memory().expect("in-memory db");
        init_vector_schema(&conn).expect("schema");
        conn
    }

    fn fake_embedding(seed: f32) -> Vec<f32> {
        let mut v: Vec<f32> = (0..384).map(|i| (i as f32 * seed) % 1.0).collect();
        let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        if norm > 0.0 {
            v.iter_mut().for_each(|x| *x /= norm);
        }
        v
    }

    /// The `IN (?,?,…)` list used to be built unchunked, so past SQLite's
    /// variable limit the statement failed to prepare and the function answered
    /// with an empty map — sending every note in a large vault down the
    /// single-note fallback embed, silently and with no log.
    #[test]
    fn block_embeddings_lookup_survives_more_paths_than_sqlite_allows() {
        let conn = setup();
        let paths: Vec<String> = (0..40_000).map(|i| format!("n{i}.md")).collect();
        for path in paths.iter().take(3) {
            upsert_block_embeddings(&conn, path, "h1", &[fake_embedding(0.3)], "hash").unwrap();
        }
        let refs: Vec<&str> = paths.iter().map(String::as_str).collect();

        let found = get_block_embeddings_for_notes(&conn, &refs);

        assert_eq!(found.len(), 3, "every seeded note is found");
        for path in paths.iter().take(3) {
            assert_eq!(found[path].len(), 1);
        }
    }

    #[test]
    fn block_embeddings_table_created() {
        let conn = setup();
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='block_embeddings'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn vector_schema_initialized_false_on_fresh_database() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        assert!(!vector_schema_initialized(&conn));
        init_vector_schema(&conn).expect("schema");
        assert!(vector_schema_initialized(&conn));
    }

    #[test]
    fn vector_schema_initialized_false_without_content_hash_column() {
        let conn = Connection::open_in_memory().expect("in-memory db");
        conn.execute_batch(
            "CREATE TABLE note_embeddings (path TEXT PRIMARY KEY, embedding BLOB NOT NULL);
             CREATE TABLE block_embeddings (path TEXT NOT NULL, heading_id TEXT NOT NULL, embedding BLOB NOT NULL, PRIMARY KEY (path, heading_id));
             CREATE TABLE embedding_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             INSERT INTO embedding_meta (key, value) VALUES ('model_version', 'pre-hash');",
        )
        .expect("legacy schema");
        assert!(
            !vector_schema_initialized(&conn),
            "pre-content_hash db still needs the window schema migration"
        );
        init_vector_schema(&conn).expect("migrate");
        assert!(vector_schema_initialized(&conn));
    }

    #[test]
    fn upsert_and_count_block_embeddings() {
        let conn = setup();
        let emb = fake_embedding(0.1);
        upsert_block_embeddings(&conn, "note.md", "h-1-intro-0", std::slice::from_ref(&emb), "").unwrap();
        upsert_block_embeddings(&conn, "note.md", "h-2-details-0", std::slice::from_ref(&emb), "").unwrap();
        assert_eq!(get_block_embedding_count(&conn), 2);
    }

    #[test]
    fn remove_block_embeddings_by_path() {
        let conn = setup();
        let emb = fake_embedding(0.2);
        upsert_block_embeddings(&conn, "a.md", "h-1-a-0", std::slice::from_ref(&emb), "").unwrap();
        upsert_block_embeddings(&conn, "a.md", "h-2-b-0", std::slice::from_ref(&emb), "").unwrap();
        upsert_block_embeddings(&conn, "b.md", "h-1-c-0", std::slice::from_ref(&emb), "").unwrap();
        remove_block_embeddings(&conn, "a.md").unwrap();
        assert_eq!(get_block_embedding_count(&conn), 1);
    }

    #[test]
    fn rename_block_embedding_path_works() {
        let conn = setup();
        let emb = fake_embedding(0.3);
        upsert_block_embeddings(&conn, "old.md", "h-1-x-0", std::slice::from_ref(&emb), "").unwrap();
        rename_block_embedding_path(&conn, "old.md", "new.md").unwrap();
        let keys = get_block_embedded_keys(&conn);
        assert!(keys.contains("new.md\0h-1-x-0"));
        assert!(!keys.contains("old.md\0h-1-x-0"));
    }

    #[test]
    fn clear_all_embeddings_clears_blocks_too() {
        let conn = setup();
        let emb = fake_embedding(0.5);
        upsert_embedding(&conn, "note.md", &emb).unwrap();
        upsert_block_embeddings(&conn, "note.md", "h-1-x-0", std::slice::from_ref(&emb), "").unwrap();
        clear_all_embeddings(&conn).unwrap();
        assert_eq!(get_embedding_count(&conn), 0);
        assert_eq!(get_block_embedding_count(&conn), 0);
    }

    #[test]
    fn get_block_embeddings_for_note_returns_matching_blocks() {
        let conn = setup();
        let emb_a = fake_embedding(0.1);
        let emb_b = fake_embedding(0.2);
        upsert_block_embeddings(&conn, "note.md", "h-1-intro-0", std::slice::from_ref(&emb_a), "").unwrap();
        upsert_block_embeddings(&conn, "note.md", "h-2-details-0", std::slice::from_ref(&emb_b), "").unwrap();
        upsert_block_embeddings(&conn, "other.md", "h-1-x-0", std::slice::from_ref(&emb_a), "").unwrap();

        let blocks = get_block_embeddings_for_note(&conn, "note.md");
        assert_eq!(blocks.len(), 2);
        let ids: Vec<&str> = blocks.iter().map(|(id, _)| id.as_str()).collect();
        assert!(ids.contains(&"h-1-intro-0"));
        assert!(ids.contains(&"h-2-details-0"));
    }

    #[test]
    fn upsert_block_embedding_overwrite_then_remove() {
        let conn = setup();
        let emb_a = fake_embedding(0.1);
        let emb_c = fake_embedding(0.3);
        upsert_block_embeddings(&conn, "note.md", "h-a", std::slice::from_ref(&emb_a), "").unwrap();
        upsert_block_embeddings(&conn, "note.md", "h-b", std::slice::from_ref(&emb_a), "").unwrap();
        remove_block_embeddings(&conn, "note.md").unwrap();
        upsert_block_embeddings(&conn, "note.md", "h-a", std::slice::from_ref(&emb_a), "").unwrap();
        upsert_block_embeddings(&conn, "note.md", "h-c", std::slice::from_ref(&emb_c), "").unwrap();
        let blocks = get_block_embeddings_for_note(&conn, "note.md");
        assert_eq!(blocks.len(), 2);
        let ids: Vec<&str> = blocks.iter().map(|(id, _)| id.as_str()).collect();
        assert!(ids.contains(&"h-a"));
        assert!(ids.contains(&"h-c"));
        assert!(!ids.contains(&"h-b"));
    }

    #[test]
    fn get_block_embeddings_for_note_returns_empty_for_missing() {
        let conn = setup();
        let blocks = get_block_embeddings_for_note(&conn, "nonexistent.md");
        assert!(blocks.is_empty());
    }

    #[test]
    fn two_tier_block_search_finds_similar() {
        let conn = setup();
        let emb_a = fake_embedding(0.1);
        let emb_b = fake_embedding(0.11);
        let emb_c = fake_embedding(0.9);
        // Note-level embeddings
        upsert_embedding(&conn, "src.md", &emb_a).unwrap();
        upsert_embedding(&conn, "close.md", &emb_b).unwrap();
        upsert_embedding(&conn, "far.md", &emb_c).unwrap();
        // Block-level embeddings
        upsert_block_embeddings(&conn, "src.md", "h-1", std::slice::from_ref(&emb_a), "").unwrap();
        upsert_block_embeddings(&conn, "close.md", "h-1", std::slice::from_ref(&emb_b), "").unwrap();
        upsert_block_embeddings(&conn, "far.md", "h-1", std::slice::from_ref(&emb_c), "").unwrap();
        // Note-level KNN should return close.md as candidate
        let candidates = knn_search(&conn, &emb_a, 50).unwrap();
        let candidate_paths: Vec<&str> = candidates.iter().map(|(p, _)| p.as_str()).collect();
        assert!(candidate_paths.contains(&"close.md"));
        // Block-level pairwise should find close.md more similar
        let close_blocks = get_block_embeddings_for_note(&conn, "close.md");
        let src_blocks = get_block_embeddings_for_note(&conn, "src.md");
        let sim_close = 1.0 - dot_distance(&src_blocks[0].1, &close_blocks[0].1);
        let far_blocks = get_block_embeddings_for_note(&conn, "far.md");
        let sim_far = 1.0 - dot_distance(&src_blocks[0].1, &far_blocks[0].1);
        assert!(sim_close > sim_far, "close should be more similar than far");
    }

    #[test]
    fn two_tier_block_search_excludes_self() {
        let conn = setup();
        let emb = fake_embedding(0.1);
        upsert_embedding(&conn, "self.md", &emb).unwrap();
        upsert_block_embeddings(&conn, "self.md", "h-1", std::slice::from_ref(&emb), "").unwrap();
        let results = knn_search(&conn, &emb, 50).unwrap();
        // Filter as the two-tier algorithm does
        let filtered: Vec<_> = results.iter().filter(|(p, _)| p != "self.md").collect();
        // Self should be in raw results but filtered out
        assert!(results.iter().any(|(p, _)| p == "self.md"));
        assert!(filtered.iter().all(|(p, _)| p != "self.md"));
    }

    #[test]
    fn two_tier_fallback_when_no_note_embedding() {
        let conn = setup();
        let emb_a = fake_embedding(0.1);
        let emb_b = fake_embedding(0.2);
        // Only block embeddings, no note-level embedding for src
        upsert_block_embeddings(&conn, "src.md", "h-1", std::slice::from_ref(&emb_a), "").unwrap();
        upsert_block_embeddings(&conn, "other.md", "h-1", std::slice::from_ref(&emb_b), "").unwrap();
        // get_embedding should return None for src
        assert!(get_embedding(&conn, "src.md").is_none());
        // Fallback: query distinct paths from block_embeddings
        let mut stmt = conn
            .prepare("SELECT DISTINCT path FROM block_embeddings WHERE path != ?1")
            .unwrap();
        let fallback_paths: Vec<String> = stmt
            .query_map(["src.md"], |row| row.get(0))
            .unwrap()
            .filter_map(|r| r.ok())
            .collect();
        assert_eq!(fallback_paths, vec!["other.md"]);
    }

    fn hashes(entries: &[(&str, &str)]) -> HashMap<String, String> {
        entries
            .iter()
            .map(|(h, c)| (h.to_string(), c.to_string()))
            .collect()
    }

    #[test]
    fn invalidate_changed_block_embeddings_only_clears_on_content_change() {
        let conn = setup();
        let emb = fake_embedding(0.3);
        upsert_block_embeddings(&conn, "n.md", "h1", std::slice::from_ref(&emb), "hashA").unwrap();
        upsert_block_embeddings(&conn, "n.md", "h2", std::slice::from_ref(&emb), "hashB").unwrap();
        upsert_embedding(&conn, "n.md", &emb).unwrap();

        // Unchanged: identical hashes -> no-op, embeddings preserved.
        let changed =
            invalidate_changed_block_embeddings(&conn, "n.md", &hashes(&[("h1", "hashA"), ("h2", "hashB")]))
                .unwrap();
        assert!(!changed);
        assert_eq!(get_block_embedding_count(&conn), 2);
        assert!(get_embedding(&conn, "n.md").is_some());

        // h1 content changed, h2 removed, h3 added: stale/removed blocks dropped,
        // note vector cleared so it recomposes; added section left for the gate.
        let changed = invalidate_changed_block_embeddings(
            &conn,
            "n.md",
            &hashes(&[("h1", "hashA2"), ("h3", "hashC")]),
        )
        .unwrap();
        assert!(changed);
        let remaining = get_block_hashes(&conn, "n.md");
        assert!(remaining.is_empty(), "changed h1 and removed h2 must be dropped");
        assert!(get_embedding(&conn, "n.md").is_none(), "note vector must be cleared");
    }

    #[test]
    fn invalidate_leaves_unrelated_notes_untouched() {
        let conn = setup();
        let emb = fake_embedding(0.5);
        upsert_block_embeddings(&conn, "a.md", "h1", std::slice::from_ref(&emb), "hashA").unwrap();
        upsert_block_embeddings(&conn, "b.md", "h1", std::slice::from_ref(&emb), "hashB").unwrap();
        upsert_embedding(&conn, "b.md", &emb).unwrap();

        invalidate_changed_block_embeddings(&conn, "a.md", &hashes(&[("h1", "changed")])).unwrap();

        assert!(get_block_hashes(&conn, "a.md").is_empty());
        assert_eq!(get_block_hashes(&conn, "b.md").get("h1").map(String::as_str), Some("hashB"));
        assert!(get_embedding(&conn, "b.md").is_some());
    }

    #[test]
    fn get_block_embedded_keys_returns_composite_keys() {
        let conn = setup();
        let emb = fake_embedding(0.4);
        upsert_block_embeddings(&conn, "x.md", "h-1-a-0", std::slice::from_ref(&emb), "").unwrap();
        upsert_block_embeddings(&conn, "y.md", "h-2-b-0", std::slice::from_ref(&emb), "").unwrap();
        let keys = get_block_embedded_keys(&conn);
        assert_eq!(keys.len(), 2);
        assert!(keys.contains("x.md\0h-1-a-0"));
        assert!(keys.contains("y.md\0h-2-b-0"));
    }

    #[test]
    fn mean_pool_is_unit_length_after_normalization() {
        let v1 = fake_embedding(0.1);
        let v2 = fake_embedding(0.3);
        let result = mean_pool_normalize(&[v1, v2]);
        let norm: f32 = result.iter().map(|x| x * x).sum::<f32>().sqrt();
        assert!(
            (norm - 1.0).abs() < 1e-5,
            "mean-pooled vector not unit length: {norm}"
        );
    }

    #[test]
    fn composed_note_embedding_is_upserted_for_every_note() {
        let conn = setup();
        let notes = ["a.md", "b.md", "c.md"];
        for (i, note) in notes.iter().enumerate() {
            let v = fake_embedding(0.1 * (i + 1) as f32);
            upsert_block_embeddings(&conn, note, "h-1", std::slice::from_ref(&v), "h").unwrap();
            let block_vecs = get_block_embeddings_for_note(&conn, note);
            let vecs: Vec<Vec<f32>> = block_vecs.into_iter().map(|(_, v)| v).collect();
            let composed = mean_pool_normalize(&vecs);
            upsert_embedding(&conn, note, &composed).unwrap();
        }
        assert_eq!(
            get_embedding_count(&conn),
            3,
            "note_embeddings must have entry for every note"
        );
    }

    #[test]
    fn composed_note_vec_differs_from_any_single_block_vec() {
        let conn = setup();
        let v1 = fake_embedding(0.1);
        let v2 = fake_embedding(0.9);
        upsert_block_embeddings(&conn, "multi.md", "h-1", std::slice::from_ref(&v1), "a").unwrap();
        upsert_block_embeddings(&conn, "multi.md", "h-2", std::slice::from_ref(&v2), "b").unwrap();
        let block_vecs = get_block_embeddings_for_note(&conn, "multi.md");
        let vecs: Vec<Vec<f32>> = block_vecs.into_iter().map(|(_, v)| v).collect();
        let mean = mean_pool_normalize(&vecs);
        let sim_v1: f32 = mean.iter().zip(v1.iter()).map(|(a, b)| a * b).sum();
        let sim_v2: f32 = mean.iter().zip(v2.iter()).map(|(a, b)| a * b).sum();
        assert!(
            sim_v1 < 0.99,
            "composed vec must differ from block-1 alone: {sim_v1}"
        );
        assert!(
            sim_v2 < 0.99,
            "composed vec must differ from block-2 alone: {sim_v2}"
        );
    }

    use super::VectorIndex;

    // Four 2-D unit vectors with hand-verifiable cosine distances:
    //   a·b=0.8 (d=0.2)  a·c=0.6 (d=0.4)  a·d=0   (d=1.0)
    //   b·c=0.96 (d=0.04) b·d=0.6 (d=0.4)  c·d=0.8 (d=0.2)
    fn graph_index() -> VectorIndex {
        let mut idx = VectorIndex::new(2);
        idx.insert("a.md", vec![1.0, 0.0]);
        idx.insert("b.md", vec![0.8, 0.6]);
        idx.insert("c.md", vec![0.6, 0.8]);
        idx.insert("d.md", vec![0.0, 1.0]);
        idx
    }

    fn paths(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    fn undirected(edges: &[(String, String, f32)]) -> HashSet<(String, String)> {
        edges
            .iter()
            .map(|(a, b, _)| {
                if a < b {
                    (a.clone(), b.clone())
                } else {
                    (b.clone(), a.clone())
                }
            })
            .collect()
    }

    fn expect_edges(pairs: &[(&str, &str)]) -> HashSet<(String, String)> {
        pairs
            .iter()
            .map(|(a, b)| {
                let (a, b) = (a.to_string(), b.to_string());
                if a < b {
                    (a, b)
                } else {
                    (b, a)
                }
            })
            .collect()
    }

    fn linked(entries: &[(&str, &[&str])]) -> HashMap<String, HashSet<String>> {
        entries
            .iter()
            .map(|(k, vs)| {
                (
                    k.to_string(),
                    vs.iter().map(|s| s.to_string()).collect::<HashSet<_>>(),
                )
            })
            .collect()
    }

    #[test]
    fn knn_batch_edges_are_symmetric_and_threshold_bounded() {
        let idx = graph_index();
        let edges =
            knn_search_batch_indexed(&idx, &paths(&["a.md", "b.md", "c.md", "d.md"]), 10, 1.0, &HashMap::new());
        // Every pair with distance < 1.0; a–d (d=1.0) is excluded by the strict bound.
        assert_eq!(
            undirected(&edges),
            expect_edges(&[("a.md", "b.md"), ("a.md", "c.md"), ("b.md", "c.md"), ("b.md", "d.md"), ("c.md", "d.md")])
        );
        // b–c is reachable from both b and c, yet appears once: symmetric dedup.
        assert_eq!(edges.len(), undirected(&edges).len(), "edges must be deduped");
        assert!(edges.iter().all(|(s, t, _)| s != t), "no self-edges");
    }

    #[test]
    fn knn_batch_threshold_filters_distant_pairs() {
        let idx = graph_index();
        let edges =
            knn_search_batch_indexed(&idx, &paths(&["a.md", "b.md", "c.md", "d.md"]), 10, 0.3, &HashMap::new());
        assert_eq!(
            undirected(&edges),
            expect_edges(&[("a.md", "b.md"), ("b.md", "c.md"), ("c.md", "d.md")])
        );
    }

    #[test]
    fn knn_batch_excludes_self() {
        let idx = graph_index();
        let edges = knn_search_batch_indexed(&idx, &paths(&["a.md", "b.md"]), 10, 2.0, &HashMap::new());
        // a–a has distance 0 but must never be emitted.
        assert_eq!(undirected(&edges), expect_edges(&[("a.md", "b.md")]));
        assert!(edges.iter().all(|(s, t, _)| s != t));
    }

    #[test]
    fn knn_batch_excludes_linked_pairs() {
        let idx = graph_index();
        let edges = knn_search_batch_indexed(
            &idx,
            &paths(&["a.md", "b.md", "c.md"]),
            10,
            2.0,
            &linked(&[("a.md", &["b.md"]), ("b.md", &["a.md"])]),
        );
        // a–b is suppressed in both directions; the remaining edges survive.
        assert_eq!(undirected(&edges), expect_edges(&[("a.md", "c.md"), ("b.md", "c.md")]));
    }

    #[test]
    fn knn_batch_limit_caps_neighbours_per_node() {
        let idx = graph_index();
        let edges =
            knn_search_batch_indexed(&idx, &paths(&["a.md", "b.md", "c.md", "d.md"]), 1, 2.0, &HashMap::new());
        // Per-node nearest: a→b, b→c, c→b, d→c — three undirected edges after dedup.
        assert_eq!(
            undirected(&edges),
            expect_edges(&[("a.md", "b.md"), ("b.md", "c.md"), ("c.md", "d.md")])
        );
    }

    #[test]
    fn indexed_search_matches_bruteforce_topk() {
        let conn = setup();
        let mut idx = VectorIndex::new(384);
        let notes = ["n0.md", "n1.md", "n2.md", "n3.md", "n4.md"];
        for (i, note) in notes.iter().enumerate() {
            let v = fake_embedding(0.13 + 0.14 * i as f32);
            upsert_embedding(&conn, note, &v).unwrap();
            idx.insert(note, v);
        }
        let query = fake_embedding(0.2);

        let brute: Vec<String> = knn_search(&conn, &query, 3)
            .unwrap()
            .into_iter()
            .map(|(p, _)| p)
            .collect();
        let indexed: Vec<String> = idx.search(&query, 3).into_iter().map(|(p, _)| p).collect();

        assert_eq!(indexed, brute, "HNSW top-K must match brute-force top-K");
    }
}

use crate::features::notes::service as notes_service;
use crate::features::search::db::{self as search_db, AttachmentLink, OrphanLink};
use crate::features::search::embed_scope::{
    embedding_scope_from_editor, note_embed_eligible, EmbeddingScope, NoteEmbedFacts,
};
use crate::features::search::embedding_model;
use crate::features::search::embeddings::{
    self, embed_with_singles_fallback, estimated_chunk_count, is_cancellation,
    usable_query_vector, EmbeddingService, EmbeddingServiceState,
};
use crate::features::search::graph_cache::{
    update_if_resident, GraphCache, GraphKind, GraphSlot, ResidentGraph, BLOCK_IDLE,
};
use crate::features::search::hnsw_index::{SharedVectorIndex, VectorIndex};
use crate::features::search::block_window::BlockCandidates;
use crate::features::search::cross_encoder::{CrossEncoder, RerankerState, RERANKER_ID};
use crate::features::search::model_slot::{LoadableModel, ModelLoadNotify, ModelSlot};
use crate::features::search::link_rewrite::{self, LinkMoves};
use crate::features::search::rerank;
use crate::features::search::model::{
    BatchSemanticEdge, BlockSearchHit, BlockSectionHit, DateRange, EmbeddingStatus,
    HybridSearchResponse, IndexNoteMeta, KeywordOnlyReason, MissingLinkHit, ScopeFilter,
    SearchHit, SearchScope, SemanticSearchHit,
};
use crate::features::search::tag_promotion::{
    is_promoted, promoted_set, promoted_setting_from_value,
};
use crate::features::search::{hybrid, vector_db};
use crate::features::settings::service as settings_service;
use crate::features::vault_settings::service::get_vault_setting_value;
use crate::shared::buffer::read_note_text;
use crate::shared::note_lock::lock_note;
use crate::shared::storage::{self, VaultMode};
use crate::shared::vault_ignore;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::mpsc::{self, Receiver, Sender, SyncSender};
use std::sync::{Arc, Mutex};
#[cfg(test)]
use std::sync::RwLock;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub(crate) fn resolve_embedding_model_id(app: &AppHandle) -> String {
    settings_service::load_settings(app)
        .ok()
        .and_then(|store| store.settings.get("embedding_model_id").cloned())
        .and_then(|v| v.as_str().map(String::from))
        .unwrap_or_else(|| "snowflake-arctic-embed-xs".to_string())
}

// The enable flags are GLOBAL_ONLY on the frontend: they live in the global
// settings store (like embedding_model_id), never in the vault-scoped record.
pub(crate) fn embedding_flags(store: &settings_service::SettingsStore) -> (bool, bool) {
    let flag = |key: &str| {
        store
            .settings
            .get(key)
            .and_then(|v| v.as_bool())
            .unwrap_or(true)
    };
    (
        flag("embedding_note_enabled"),
        flag("embedding_block_enabled"),
    )
}

/// Global-only like the embedding flags. Off by default: it adds ~1 s to each
/// retrieval it applies to (ref: DL-007).
pub(crate) fn rerank_enabled(store: &settings_service::SettingsStore) -> bool {
    settings_service::read_bool(store, "search_rerank_enabled")
}

fn resolve_embedding_scope(app: &AppHandle, vault_id: &str) -> EmbeddingScope {
    embedding_scope_from_editor(
        get_vault_setting_value(app, vault_id, "editor")
            .ok()
            .flatten()
            .as_ref(),
    )
}

/// Drops every note vector whose row is missing or no longer eligible, from
/// the DB and the resident index, then drops index keys with no DB row. That
/// second loop is what closes the gap left by `upsert_plain_content`, which
/// evicts a changed document's DB row without access to the index; a row
/// evicted by a command drained mid-pass is caught by the following pass.
pub(crate) fn sweep_stale_note_vectors(
    conn: &Connection,
    note_index: &dyn ResidentGraph,
    facts: &BTreeMap<String, NoteEmbedFacts>,
    scope: EmbeddingScope,
) -> usize {
    let mut removed = 0usize;
    let stale: Vec<String> = vector_db::get_embedded_paths(conn)
        .into_iter()
        .filter(|path| !facts.get(path).is_some_and(|f| note_embed_eligible(f, scope)))
        .collect();
    for path in &stale {
        if let Err(e) = vector_db::remove_embedding(conn, path) {
            log::warn!("embed_sweep: remove failed for {path}: {e}");
            continue;
        }
        removed += 1;
    }
    let embedded = vector_db::get_embedded_paths(conn);
    update_if_resident(note_index, |ni| {
        for key in ni.keys_with_prefix("") {
            if !embedded.contains(&key) {
                ni.remove(&key);
                if !stale.contains(&key) {
                    removed += 1;
                }
            }
        }
    });
    removed
}

/// Drops every section vector whose note has no `notes` row, from the DB and
/// the resident index. Unlike the note sweep this ignores scope: the block pass
/// selects sections without consulting it, so dropping an out-of-scope note's
/// sections would only have the next pass re-embed them.
pub(crate) fn sweep_orphan_block_vectors(
    conn: &Connection,
    block_index: &dyn ResidentGraph,
    facts: &BTreeMap<String, NoteEmbedFacts>,
) -> usize {
    let mut orphans: BTreeSet<String> = vector_db::get_block_embedded_paths(conn)
        .into_iter()
        .filter(|path| !facts.contains_key(path))
        .collect();
    if let Some(blocks) = block_index.resident() {
        let bi = blocks.read().expect("graph poisoned");
        orphans.extend(
            bi.keys_with_prefix("")
                .into_iter()
                .filter_map(|key| key.split('\0').next().map(str::to_string))
                .filter(|path| !facts.contains_key(path)),
        );
    }
    for path in &orphans {
        if let Err(e) = vector_db::remove_block_embeddings(conn, path) {
            log::warn!("embed_sweep: block remove failed for {path}: {e}");
        }
    }
    update_if_resident(block_index, |bi| {
        for path in &orphans {
            bi.remove_by_prefix(&format!("{path}\0"));
        }
    });
    orphans.len()
}

/// Drops the vectors of plain files that the scope no longer includes. Notes keep
/// their sections in every scope.
pub(crate) fn sweep_out_of_scope_full_texts(
    conn: &Connection,
    block_index: &dyn ResidentGraph,
    facts: &BTreeMap<String, NoteEmbedFacts>,
    scope: EmbeddingScope,
) -> Result<usize, String> {
    let stale: Vec<String> = vector_db::get_paths_with_block(conn, search_db::FULL_TEXT_ID)?
        .into_iter()
        .filter(|path| !facts.get(path).is_some_and(|f| note_embed_eligible(f, scope)))
        .collect();
    for path in &stale {
        vector_db::remove_block_embeddings(conn, path)?;
        update_if_resident(block_index, |bi| bi.remove_by_prefix(&format!("{path}\0")));
    }
    Ok(stale.len())
}

/// Distinct code per `EmbeddingScope`, so a stored attempt scope can be compared
/// with the scope resolved now.
pub(crate) fn embedding_scope_code(scope: EmbeddingScope) -> u8 {
    match scope {
        EmbeddingScope::Markdown => 0,
        EmbeddingScope::Documents => 1,
        EmbeddingScope::All => 2,
    }
}

/// Whether an ended attempt vouches for the scope resolved now. An attempt that
/// ended under a previous scope says nothing about the notes the current scope
/// selected, which may never have been candidates.
pub(crate) fn embed_attempt_completed(
    attempts: u64,
    attempt_scope: u8,
    scope: EmbeddingScope,
) -> bool {
    attempts > 0 && attempt_scope == embedding_scope_code(scope)
}

/// The eligibility-scoped counts: the denominator the embed pass selects against,
/// how much of it is done, and how much of the index the pass skips by
/// construction. A vector whose path has no facts row (deleted note, or one an
/// earlier scope embedded) is in neither count, which is what holds
/// `embedded_eligible <= eligible`.
pub(crate) struct EmbedCoverage {
    pub eligible_notes: usize,
    pub embedded_eligible_notes: usize,
    pub skipped_notes: usize,
}

pub(crate) fn embed_coverage(
    conn: &Connection,
    facts: &BTreeMap<String, NoteEmbedFacts>,
    scope: EmbeddingScope,
    note_embed_enabled: bool,
) -> EmbedCoverage {
    // With notes off the pass selects no note however the scope reads, so the
    // whole index is deliberately skipped work rather than coverage that will
    // never arrive.
    if !note_embed_enabled {
        return EmbedCoverage {
            eligible_notes: 0,
            embedded_eligible_notes: 0,
            skipped_notes: facts.len(),
        };
    }
    let eligible_notes = facts
        .values()
        .filter(|facts| note_embed_eligible(facts, scope))
        .count();
    let embedded_eligible_notes = vector_db::get_embedded_paths(conn)
        .iter()
        .filter(|path| {
            facts
                .get(path.as_str())
                .is_some_and(|facts| note_embed_eligible(facts, scope))
        })
        .count();
    EmbedCoverage {
        eligible_notes,
        embedded_eligible_notes,
        // `note_embed_facts` reads the same `notes` rows `get_note_count`
        // counts, so everything not eligible is a note the pass skips.
        skipped_notes: facts.len() - eligible_notes,
    }
}

/// Whether any embedding work can run at all. Both flags off is the one
/// configuration where no pass has anything to do, so readiness reads it as
/// nothing pending rather than as coverage that will never arrive.
pub(crate) fn embedding_work_enabled(note_enabled: bool, block_enabled: bool) -> bool {
    note_enabled || block_enabled
}

fn resolve_embedding_flags(app: &AppHandle) -> (bool, bool) {
    embedding_flags(&settings_service::load_settings(app).unwrap_or_default())
}

/// Vector width the indices must be built at for the configured model.
fn resolve_embedding_dims(app: &AppHandle) -> usize {
    embedding_model::lookup(&resolve_embedding_model_id(app)).dims
}

/// Wipes every stored vector when the model or the encoding that produced them
/// changed, and records the new token. Runs before the enable-flag and
/// model-load early returns: an offline or fully-disabled machine must not keep
/// serving vectors from an encoding this build no longer produces.
pub(crate) fn reconcile_model_version(
    conn: &Connection,
    short_id: &str,
    note_index: &dyn ResidentGraph,
    block_index: &dyn ResidentGraph,
) {
    let expected = embedding_model::model_version_token(short_id);
    let stored = vector_db::get_model_version(conn);
    if stored.as_deref() == Some(expected.as_str()) {
        return;
    }
    log::info!("embedding encoding changed ({stored:?} -> {expected}), re-embedding all");
    if let Err(e) = vector_db::clear_all_embeddings(conn) {
        log::warn!("embed_batch: clear for model upgrade failed: {e}");
    }
    if let Err(e) = vector_db::set_model_version(conn, &expected) {
        log::warn!("embed_batch: failed to update model version: {e}");
    }
    update_if_resident(note_index, |ni| ni.clear());
    update_if_resident(block_index, |bi| bi.clear());
}

/// Encoder batch width. `BatchLongest` padding means one long text pads all the
/// others, so the worst-case attention tensor is `[B,12,256,256]`; 16 is what
/// that budget allows in f32, which is the only dtype the model can run in.
/// (ref: DL-002)
const EMBED_BATCH_SIZE: usize = if cfg!(debug_assertions) { 5 } else { 16 };

/// Embeds `texts` in forward passes of at most `width`, bounding the peak
/// attention tensor no matter how many texts the caller hands over. Callers
/// buffer on *chunks*, so a batch of long sections arrives as few texts that
/// expand to many; taking the width from the text count instead would run many
/// narrow passes where the caller asked for a few full ones.
fn embed_in_windows(
    model: &EmbeddingService,
    texts: &[&str],
    width: usize,
    cancel: Option<&AtomicBool>,
) -> Result<Vec<Vec<f32>>, String> {
    let mut vectors: Vec<Vec<f32>> = Vec::with_capacity(texts.len());
    for window in texts.chunks(width.max(1)) {
        vectors.extend(model.embed_documents(window, cancel)?);
    }
    Ok(vectors)
}

fn embed_section_texts(
    model: &EmbeddingService,
    texts: &[&str],
    width: usize,
    cancel: Option<&AtomicBool>,
) -> Result<Vec<Vec<Vec<f32>>>, String> {
    let chunked: Vec<Vec<String>> = texts
        .iter()
        .map(|text| model.split_to_token_budget(text))
        .collect();
    let flat: Vec<&str> = chunked.iter().flatten().map(String::as_str).collect();
    let vectors = embed_in_windows(model, &flat, width, cancel)?;
    if vectors.len() != flat.len() {
        return Err(format!(
            "chunked embed returned {} vectors for {} chunks",
            vectors.len(),
            flat.len()
        ));
    }
    let mut vectors = vectors.into_iter();
    Ok(chunked
        .iter()
        .map(|chunks| vectors.by_ref().take(chunks.len()).collect())
        .collect())
}

/// macOS scheduling classes for `pthread_set_qos_class_self_np`: 0x11 utility,
/// 0x09 background.
#[cfg(target_os = "macos")]
const QOS_CLASS_UTILITY: std::os::raw::c_int = 0x11;
#[cfg(target_os = "macos")]
const QOS_CLASS_BACKGROUND: std::os::raw::c_int = 0x09;

#[cfg(target_os = "macos")]
fn set_current_thread_qos(qos_class: std::os::raw::c_int) {
    use std::os::raw::c_int;
    extern "C" {
        fn pthread_set_qos_class_self_np(qos_class: c_int, relative_priority: c_int) -> c_int;
    }
    unsafe {
        pthread_set_qos_class_self_np(qos_class, 0);
    }
}

/// The writer's steady state. Nothing it does is urgent, and the embed pass
/// yields to the foreground explicitly, so the lowest class is the right floor.
fn set_current_thread_to_background_qos() {
    #[cfg(target_os = "macos")]
    set_current_thread_qos(QOS_CLASS_BACKGROUND);
}

/// The startup population runs one class up: a launch's rebuild, first sync and
/// first embed pass are the only work on this thread with a user waiting on it,
/// and background QoS stretches them to minutes on a large vault. The loop drops
/// back to background once that burst finishes. (ref: D7)
fn set_current_thread_to_utility_qos() {
    #[cfg(target_os = "macos")]
    set_current_thread_qos(QOS_CLASS_UTILITY);
}

#[derive(Debug, Deserialize, Type)]
pub struct SearchQueryInput {
    #[allow(dead_code)]
    pub raw: String,
    pub text: String,
    pub scope: SearchScope,
    pub path_filter: Option<String>,
}

#[derive(Clone, Serialize, Type)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum IndexProgressEvent {
    Started {
        vault_id: String,
        total: usize,
    },
    Progress {
        vault_id: String,
        indexed: usize,
        total: usize,
    },
    Completed {
        vault_id: String,
        indexed: usize,
        elapsed_ms: u64,
    },
    Failed {
        vault_id: String,
        error: String,
    },
}

#[derive(Clone, Serialize, Type)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum EmbeddingProgressEvent {
    Started {
        vault_id: String,
        total: usize,
    },
    Progress {
        vault_id: String,
        embedded: usize,
        total: usize,
    },
    Completed {
        vault_id: String,
        embedded: usize,
        elapsed_ms: u64,
    },
    Failed {
        vault_id: String,
        error: String,
    },
    BlockStarted {
        vault_id: String,
        total: usize,
    },
    BlockProgress {
        vault_id: String,
        embedded: usize,
        total: usize,
    },
    BlockCompleted {
        vault_id: String,
        embedded: usize,
    },
}

#[allow(dead_code)]
pub(crate) enum DbCommand {
    UpsertNote {
        vault_root: PathBuf,
        vault_id: String,
        note_id: String,
        app_handle: AppHandle,
        reply: SyncSender<Result<(), String>>,
    },
    UpsertNoteWithContent {
        vault_root: PathBuf,
        vault_id: String,
        note_id: String,
        markdown: String,
        // Save-path writes carry the post-write stat so the indexed
        // (content, mtime) pair is exactly what the save wrote, even if the
        // file changed on disk before this command drains.
        mtime_ms: Option<i64>,
        app_handle: AppHandle,
        reply: SyncSender<Result<(), String>>,
    },
    RemoveNote {
        note_id: String,
        reply: SyncSender<Result<(), String>>,
    },
    RemoveNotes {
        note_ids: Vec<String>,
        reply: SyncSender<Result<(), String>>,
    },
    RemoveNotesByPrefix {
        prefix: String,
        reply: SyncSender<Result<(), String>>,
    },
    Rebuild {
        vault_root: PathBuf,
        cancel: Arc<AtomicBool>,
        app_handle: AppHandle,
        vault_id: String,
    },
    Sync {
        vault_root: PathBuf,
        cancel: Arc<AtomicBool>,
        app_handle: AppHandle,
        vault_id: String,
    },
    SyncPaths {
        vault_root: PathBuf,
        cancel: Arc<AtomicBool>,
        app_handle: AppHandle,
        vault_id: String,
        changed_paths: Vec<String>,
        removed_paths: Vec<String>,
    },
    EmbedBatch {
        vault_root: PathBuf,
        app_handle: AppHandle,
        vault_id: String,
        cancel: Arc<AtomicBool>,
        is_embedding: Arc<AtomicBool>,
        embed_queued: Arc<AtomicBool>,
    },
    RebuildEmbeddings {
        vault_root: PathBuf,
        app_handle: AppHandle,
        vault_id: String,
        cancel: Arc<AtomicBool>,
        is_embedding: Arc<AtomicBool>,
    },
    UpsertLinkedContent {
        source_name: String,
        source_root: String,
        file_path: String,
        title: String,
        body: String,
        page_offsets: Vec<usize>,
        file_type: String,
        modified_at: u64,
        linked_meta: crate::features::search::model::LinkedSourceMeta,
        reply: SyncSender<Result<(), String>>,
    },
    RemoveLinkedContent {
        source_name: String,
        file_path: String,
        reply: SyncSender<Result<(), String>>,
    },
    UpdateLinkedMetadata {
        source_name: String,
        external_file_path: String,
        linked_meta: crate::features::search::model::LinkedSourceMeta,
        reply: SyncSender<Result<bool, String>>,
    },
    RenamePaths {
        old_prefix: String,
        new_prefix: String,
        reply: SyncSender<Result<usize, String>>,
    },
    RenamePath {
        old_path: String,
        new_path: String,
        reply: SyncSender<Result<(), String>>,
    },
    Shutdown,
}

struct VaultWorker {
    write_tx: mpsc::Sender<DbCommand>,
    read_conn: Arc<Mutex<Connection>>,
    // Index (FTS) ops only. Embedding passes carry `embed_cancel` instead: one
    // token for both job families meant every index enqueue killed an in-flight
    // embedding pass, whose remaining sections were then never re-scheduled.
    cancel: Arc<AtomicBool>,
    embed_cancel: Arc<AtomicBool>,
    is_embedding: Arc<AtomicBool>,
    // Set when an EmbedBatch is enqueued, cleared when the worker dequeues it.
    // Closes the window between enqueue and dequeue where is_embedding is still
    // false, so concurrent embed_sync calls don't queue duplicate passes.
    embed_queued: Arc<AtomicBool>,
    // Set when a request arrives while a pass is *running*: that pass already
    // took its work snapshot, so it re-enqueues exactly one more batch when it
    // finishes rather than dropping the request.
    embed_rearm: Arc<AtomicBool>,
    // Ended embedding attempts, and the scope the last one ran under. A
    // cancelled pass is absent: `is_embedding` going false says a pass stopped,
    // not that its work finished. The scope tag keeps an attempt from a previous
    // setting from vouching for the current one.
    embed_attempts: AtomicU64,
    embed_attempt_scope: AtomicU8,
    join_handle: Option<JoinHandle<()>>,
    graphs: Arc<GraphCache>,
}

#[derive(Default)]
pub struct SearchDbState {
    workers: Mutex<HashMap<String, VaultWorker>>,
}

impl SearchDbState {
    /// The map is locked for the full open of an index, so a save must not wait for it.
    fn sender_if_open(&self, vault_id: &str) -> Option<Sender<DbCommand>> {
        let map = self.workers.try_lock().ok()?;
        map.get(vault_id).map(|worker| worker.write_tx.clone())
    }

    /// Stops every vault worker and joins the writer threads so their
    /// post-loop `maybe_dump_indices` persists dirty HNSW graphs. Called from
    /// app exit because `Drop` never runs in the shipped app: tao's macOS loop
    /// calls `process::exit` after `RunEvent::Exit`.
    pub fn shutdown_all(&self) {
        // Drain under the lock, join outside it: a writer finishing an embed
        // pass calls `rearm_embed_pass`, which takes this same lock, and a
        // join that holds it would deadlock until the timeout and lose the
        // dump.
        let workers: Vec<VaultWorker> = match self.workers.lock() {
            Ok(mut map) => map.drain().map(|(_, worker)| worker).collect(),
            Err(e) => {
                log::warn!("SearchDbState::shutdown_all: lock poisoned: {e}");
                return;
            }
        };
        for mut worker in workers {
            shutdown_worker(&mut worker);
        }
    }
}

impl Drop for SearchDbState {
    fn drop(&mut self) {
        self.shutdown_all();
    }
}

fn shutdown_worker(worker: &mut VaultWorker) {
    worker.graphs.shutdown.store(true, Ordering::Release);
    worker.cancel.store(true, Ordering::Relaxed);
    worker.embed_cancel.store(true, Ordering::Relaxed);
    let _ = worker.write_tx.send(DbCommand::Shutdown);
    if let Some(handle) = worker.join_handle.take() {
        let (done_tx, done_rx) = mpsc::sync_channel::<()>(1);
        std::thread::spawn(move || {
            let _ = handle.join();
            let _ = done_tx.send(());
        });
        if done_rx.recv_timeout(Duration::from_secs(5)).is_err() {
            log::warn!(
                "shutdown_worker: timed out joining worker thread — \
                 helper thread and worker thread leaked"
            );
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn tags_list_all(
    app: AppHandle,
    vault_id: String,
) -> Result<Vec<crate::features::search::model::TagInfo>, String> {
    crate::shared::blocking::blocking("tags_list_all", move || tags_list_all_inner(app, vault_id))
        .await
}

pub fn tags_list_all_inner(
    app: AppHandle,
    vault_id: String,
) -> Result<Vec<crate::features::search::model::TagInfo>, String> {
    with_read_conn(&app, &vault_id, |conn| {
        let promoted = resolve_promoted_set(&app, &vault_id, conn)?;
        let tags = search_db::list_all_tags(conn)?
            .into_iter()
            .map(|t| {
                let promoted = is_promoted(&t.tag, &promoted);
                crate::features::search::model::TagInfo { promoted, ..t }
            })
            .collect();
        Ok(tags)
    })
}

pub(crate) fn resolve_promoted_set(
    app: &AppHandle,
    vault_id: &str,
    conn: &Connection,
) -> Result<HashSet<String>, String> {
    let setting = get_vault_setting_value(app, vault_id, "promoted_tags")?;
    let listed = promoted_setting_from_value(setting.as_ref());
    let frontmatter = search_db::list_frontmatter_tags(conn)?;
    Ok(promoted_set(&listed, &frontmatter))
}

#[tauri::command]
#[specta::specta]
pub async fn search_headings(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<crate::features::search::model::HeadingMatch>, String> {
    crate::shared::blocking::blocking("search_headings", move || {
        search_headings_inner(app, vault_id, query, limit)
    })
    .await
}

pub fn search_headings_inner(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<crate::features::search::model::HeadingMatch>, String> {
    let max = limit.unwrap_or(20).clamp(1, 200);
    with_read_conn(&app, &vault_id, |conn| {
        search_db::search_headings(conn, &query, max)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn index_query_sections(
    app: AppHandle,
    vault_id: String,
    filter: crate::features::search::model::SectionFilter,
) -> Result<Vec<crate::features::search::model::SectionHit>, String> {
    crate::shared::blocking::blocking("index_query_sections", move || {
        index_query_sections_inner(app, vault_id, filter)
    })
    .await
}

pub fn index_query_sections_inner(
    app: AppHandle,
    vault_id: String,
    filter: crate::features::search::model::SectionFilter,
) -> Result<Vec<crate::features::search::model::SectionHit>, String> {
    with_read_conn(&app, &vault_id, |conn| search_db::query_sections(conn, filter))
}

#[tauri::command]
#[specta::specta]
pub async fn tags_get_notes_for_tag(
    app: AppHandle,
    vault_id: String,
    tag: String,
) -> Result<Vec<String>, String> {
    crate::shared::blocking::blocking("tags_get_notes_for_tag", move || {
        tags_get_notes_for_tag_inner(app, vault_id, tag)
    })
    .await
}

pub fn tags_get_notes_for_tag_inner(
    app: AppHandle,
    vault_id: String,
    tag: String,
) -> Result<Vec<String>, String> {
    with_read_conn(&app, &vault_id, |conn| {
        search_db::get_notes_for_tag(conn, &tag)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn tags_get_notes_for_tag_prefix(
    app: AppHandle,
    vault_id: String,
    tag: String,
) -> Result<Vec<String>, String> {
    crate::shared::blocking::blocking("tags_get_notes_for_tag_prefix", move || {
        tags_get_notes_for_tag_prefix_inner(app, vault_id, tag)
    })
    .await
}

pub fn tags_get_notes_for_tag_prefix_inner(
    app: AppHandle,
    vault_id: String,
    tag: String,
) -> Result<Vec<String>, String> {
    with_read_conn(&app, &vault_id, |conn| {
        search_db::get_notes_for_tag_prefix(conn, &tag)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn get_indexed_body(
    app: AppHandle,
    vault_id: String,
    note_path: String,
) -> Result<Option<String>, String> {
    crate::shared::blocking::blocking("get_indexed_body", move || {
        get_indexed_body_inner(app, vault_id, note_path)
    })
    .await
}

pub fn get_indexed_body_inner(
    app: AppHandle,
    vault_id: String,
    note_path: String,
) -> Result<Option<String>, String> {
    with_read_conn(&app, &vault_id, |conn| {
        Ok(search_db::get_fts_body(conn, &note_path))
    })
}

pub(crate) fn shutdown_worker_internal(app: &AppHandle, vault_id: &str) -> Result<(), String> {
    let state = app.state::<SearchDbState>();
    // Removed under the lock, joined outside it, for the reason `shutdown_all`
    // gives: the writer takes this lock in `rearm_embed_pass`.
    let worker = state
        .workers
        .lock()
        .map_err(|e| e.to_string())?
        .remove(vault_id);
    if let Some(mut worker) = worker {
        shutdown_worker(&mut worker);
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn shutdown_search_worker(vault_id: String, app: AppHandle) -> Result<(), String> {
    crate::shared::blocking::blocking("shutdown_search_worker", move || {
        shutdown_search_worker_inner(vault_id, app)
    })
    .await
}

pub fn shutdown_search_worker_inner(vault_id: String, app: AppHandle) -> Result<(), String> {
    shutdown_worker_internal(&app, &vault_id)
}

#[derive(Serialize, Type)]
pub struct VaultDbInfo {
    vault_id: String,
    vault_name: String,
    size_bytes: u64,
    is_orphaned: bool,
}

#[derive(Serialize, Type)]
pub struct StorageStats {
    vault_dbs: Vec<VaultDbInfo>,
    total_db_bytes: u64,
    orphaned_count: u32,
    orphaned_bytes: u64,
    embedding_cache_bytes: u64,
}

fn dir_size(path: &std::path::Path) -> u64 {
    walkdir::WalkDir::new(path)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| e.metadata().ok())
        .map(|m| m.len())
        .sum()
}

#[tauri::command]
#[specta::specta]
pub async fn get_storage_stats(app: AppHandle) -> Result<StorageStats, String> {
    crate::shared::blocking::blocking("get_storage_stats", move || get_storage_stats_inner(app))
        .await
}

pub fn get_storage_stats_inner(app: AppHandle) -> Result<StorageStats, String> {
    let cache_dir = search_db::db_cache_dir(&app)?;
    let store = storage::load_store(&app)?;
    let registered_ids: std::collections::HashSet<String> =
        store.vaults.iter().map(|e| e.vault.id.clone()).collect();
    let vault_name_map: std::collections::HashMap<String, String> = store
        .vaults
        .iter()
        .map(|e| (e.vault.id.clone(), e.vault.name.clone()))
        .collect();

    let mut vault_dbs = Vec::new();
    let mut total_db_bytes = 0u64;
    let mut orphaned_count = 0u32;
    let mut orphaned_bytes = 0u64;

    if cache_dir.is_dir() {
        for entry in std::fs::read_dir(&cache_dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("db") {
                continue;
            }
            let vault_id = match path.file_stem().and_then(|s| s.to_str()) {
                Some(s) => s.to_string(),
                None => continue,
            };
            let size_bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            let is_orphaned = !registered_ids.contains(&vault_id);
            let vault_name = if is_orphaned {
                "Unknown".to_string()
            } else {
                vault_name_map.get(&vault_id).cloned().unwrap_or_default()
            };
            total_db_bytes += size_bytes;
            if is_orphaned {
                orphaned_count += 1;
                orphaned_bytes += size_bytes;
            }
            vault_dbs.push(VaultDbInfo {
                vault_id,
                vault_name,
                size_bytes,
                is_orphaned,
            });
        }
    }

    let embedding_cache_bytes = dir_size(&resolve_embedding_cache_dir(&app));

    Ok(StorageStats {
        vault_dbs,
        total_db_bytes,
        orphaned_count,
        orphaned_bytes,
        embedding_cache_bytes,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn cleanup_orphaned_dbs(app: AppHandle) -> Result<u64, String> {
    crate::shared::blocking::blocking("cleanup_orphaned_dbs", move || {
        cleanup_orphaned_dbs_inner(app)
    })
    .await
}

pub fn cleanup_orphaned_dbs_inner(app: AppHandle) -> Result<u64, String> {
    let cache_dir = search_db::db_cache_dir(&app)?;
    let store = storage::load_store(&app)?;
    let registered_ids: std::collections::HashSet<String> =
        store.vaults.iter().map(|e| e.vault.id.clone()).collect();

    let mut freed_bytes = 0u64;

    if !cache_dir.is_dir() {
        return Ok(freed_bytes);
    }

    for entry in std::fs::read_dir(&cache_dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("db") {
            continue;
        }
        let vault_id = match path.file_stem().and_then(|s| s.to_str()) {
            Some(s) => s.to_string(),
            None => continue,
        };
        if registered_ids.contains(&vault_id) {
            continue;
        }
        let size_bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let _ = shutdown_worker_internal(&app, &vault_id);
        if let Err(e) = std::fs::remove_file(&path) {
            return Err(e.to_string());
        }
        freed_bytes += size_bytes;
    }

    Ok(freed_bytes)
}

#[tauri::command]
#[specta::specta]
pub async fn clear_embedding_model_cache(app: AppHandle) -> Result<u64, String> {
    crate::shared::blocking::blocking("clear_embedding_model_cache", move || {
        clear_embedding_model_cache_inner(app)
    })
    .await
}

pub fn clear_embedding_model_cache_inner(app: AppHandle) -> Result<u64, String> {
    let model_dir = resolve_embedding_cache_dir(&app);
    let freed = dir_size(&model_dir);
    if model_dir.exists() {
        std::fs::remove_dir_all(&model_dir).map_err(|e| e.to_string())?;
    }
    std::fs::create_dir_all(&model_dir).map_err(|e| e.to_string())?;
    Ok(freed)
}

pub(crate) fn ensure_worker(app: &AppHandle, vault_id: &str) -> Result<(), String> {
    let state = app.state::<SearchDbState>();
    let mut map = state.workers.lock().map_err(|e| e.to_string())?;
    if map.contains_key(vault_id) {
        return Ok(());
    }

    // Below the fast path: every read goes through here, and the mode check costs
    // a vaults.json read plus parse that only matters when creating the worker.
    if storage::vault_mode_for_id(app, vault_id)? == VaultMode::Browse {
        return Err("search indexing is not available in browse mode".to_string());
    }
    log::info!("ensure_worker phase=creating vault_id={}", vault_id);

    let read_conn = search_db::open_search_db(app, vault_id)?;
    let write_conn = search_db::open_search_db(app, vault_id)?;
    let dump_dir = search_db::db_cache_dir(app)?;

    let dims = resolve_embedding_dims(app);
    let graphs = Arc::new(GraphCache::new(dump_dir, vault_id.to_string(), dims));
    let writer_graphs = graphs.clone();
    let (tx, rx) = mpsc::channel::<DbCommand>();
    let handle = std::thread::spawn(move || {
        set_current_thread_to_utility_qos();
        writer_thread_loop(rx, write_conn, &writer_graphs, &writer_graphs.shutdown);
    });

    let worker = VaultWorker {
        write_tx: tx,
        read_conn: Arc::new(Mutex::new(read_conn)),
        cancel: Arc::new(AtomicBool::new(false)),
        embed_cancel: Arc::new(AtomicBool::new(false)),
        is_embedding: Arc::new(AtomicBool::new(false)),
        embed_queued: Arc::new(AtomicBool::new(false)),
        embed_rearm: Arc::new(AtomicBool::new(false)),
        embed_attempts: AtomicU64::new(0),
        embed_attempt_scope: AtomicU8::new(embedding_scope_code(EmbeddingScope::Markdown)),
        join_handle: Some(handle),
        graphs,
    };
    map.insert(vault_id.to_string(), worker);
    Ok(())
}

pub(crate) fn writer_thread_loop(
    rx: Receiver<DbCommand>,
    conn: Connection,
    graphs: &GraphCache,
    shutdown: &AtomicBool,
) {
    let (note_index, block_index) = (&graphs.notes, &graphs.blocks);
    let mut notes_cache: BTreeMap<String, IndexNoteMeta> =
        match search_db::get_all_notes_from_db(&conn) {
            Ok(map) => map,
            Err(e) => {
                log::warn!("writer thread: failed to load notes cache: {e}");
                BTreeMap::new()
            }
        };

    let mut startup_qos = true;

    loop {
        graphs.evict_idle_blocks(&conn, Instant::now());
        let cmd = match rx.recv_timeout(BLOCK_IDLE) {
            Ok(cmd) => cmd,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };
        // The big "settle" moments; persist the graph once they complete so the
        // dump stays fresh without write-amplifying on every keystroke upsert.
        let is_settle = matches!(
            &cmd,
            DbCommand::EmbedBatch { .. } | DbCommand::RebuildEmbeddings { .. }
        );

        match dispatch_command(&conn, cmd, &mut notes_cache, &rx, note_index, block_index) {
            LoopAction::Continue => {}
            LoopAction::Break => break,
        }

        // Between commands rather than inside them, so the stale nodes that
        // saves and embed passes leave behind are reclaimed before the settle
        // dump persists them.
        compact_indices_if_stale(note_index, block_index, shutdown);

        if is_settle {
            graphs.dump_resident(&conn);
        }

        // Once the initial embed pass settles, return to background priority. (ref: D7)
        if startup_qos && is_settle {
            startup_qos = false;
            set_current_thread_to_background_qos();
        }
    }

    // Shutdown (loop broke) or channel closed: persist any unsaved mutations.
    // The dump is atomic, so a mid-write join timeout never corrupts on-disk
    // state — next start simply falls back to a rebuild.
    graphs.dump_resident(&conn);
}

enum LoopAction {
    Continue,
    Break,
}

fn forget_note(
    note_path: &str,
    notes_cache: &mut BTreeMap<String, IndexNoteMeta>,
    note_index: &dyn ResidentGraph,
    block_index: &dyn ResidentGraph,
) {
    notes_cache.remove(note_path);
    update_if_resident(note_index, |ni| ni.remove(note_path));
    update_if_resident(block_index, |bi| bi.remove_by_prefix(&format!("{note_path}\0")));
}

fn dispatch_command(
    conn: &Connection,
    cmd: DbCommand,
    notes_cache: &mut BTreeMap<String, IndexNoteMeta>,
    rx: &Receiver<DbCommand>,
    note_index: &GraphSlot,
    block_index: &GraphSlot,
) -> LoopAction {
    match cmd {
        DbCommand::UpsertNote {
            vault_root,
            vault_id,
            note_id,
            app_handle,
            reply,
        } => {
            let result = handle_upsert(
                conn,
                &vault_root,
                &vault_id,
                &note_id,
                notes_cache,
                note_index,
                block_index,
                &app_handle,
            );
            if let Err(ref e) = result {
                log::warn!("writer: upsert failed for {note_id}: {e}");
            }
            let _ = reply.send(result);
        }
        DbCommand::UpsertNoteWithContent {
            vault_root,
            vault_id,
            note_id,
            markdown,
            mtime_ms,
            app_handle,
            reply,
        } => {
            let result = handle_upsert_with_content(
                conn,
                &vault_root,
                &vault_id,
                &note_id,
                &markdown,
                mtime_ms,
                notes_cache,
                note_index,
                block_index,
                &app_handle,
            );
            // Emitted post-commit so a listener that queries metadata on the
            // event is guaranteed to see this save's content.
            match &result {
                Ok(()) => notes_service::emit_metadata_changed(
                    &app_handle,
                    notes_service::MetadataChangedEvent::Upsert {
                        vault_id,
                        path: note_id,
                    },
                ),
                Err(e) => log::warn!("writer: upsert_with_content failed for {note_id}: {e}"),
            }
            let _ = reply.send(result);
        }
        DbCommand::RemoveNote { note_id, reply } => {
            let result = search_db::remove_note(conn, &note_id);
            if let Err(ref e) = result {
                log::warn!("writer: remove failed for {note_id}: {e}");
            } else {
                forget_note(&note_id, notes_cache, note_index, block_index);
            }
            let _ = reply.send(result);
        }
        DbCommand::RemoveNotes { note_ids, reply } => {
            let result = search_db::remove_notes(conn, &note_ids);
            if let Err(ref e) = result {
                log::warn!("writer: batch remove failed: {e}");
            } else {
                for id in &note_ids {
                    notes_cache.remove(id);
                }
                update_if_resident(note_index, |ni| {
                    for id in &note_ids {
                        ni.remove(id);
                    }
                });
                update_if_resident(block_index, |bi| {
                    for id in &note_ids {
                        bi.remove_by_prefix(&format!("{id}\0"));
                    }
                });
            }
            let _ = reply.send(result);
        }
        DbCommand::RemoveNotesByPrefix { prefix, reply } => {
            let result = search_db::remove_notes_by_prefix(conn, &prefix);
            if let Err(ref e) = result {
                log::warn!("writer: prefix remove failed for {prefix}: {e}");
            } else {
                let matching_keys: Vec<String> = notes_cache
                    .keys()
                    .filter(|k| k.starts_with(&prefix))
                    .cloned()
                    .collect();
                for key in matching_keys {
                    notes_cache.remove(&key);
                }
                update_if_resident(note_index, |ni| ni.remove_by_prefix(&prefix));
                update_if_resident(block_index, |bi| bi.remove_by_prefix(&prefix));
            }
            let _ = reply.send(result);
        }
        DbCommand::UpsertLinkedContent {
            source_name,
            source_root,
            file_path,
            title,
            body,
            page_offsets,
            file_type,
            modified_at,
            linked_meta,
            reply,
        } => {
            let result = search_db::upsert_linked_content(
                conn,
                &source_name,
                &source_root,
                &file_path,
                &title,
                &body,
                &page_offsets,
                &file_type,
                modified_at,
                &linked_meta,
            );
            match &result {
                Ok((meta, stale_path)) => {
                    if let Some(stale) = stale_path {
                        forget_note(stale, notes_cache, note_index, block_index);
                    }
                    notes_cache.insert(meta.path.clone(), meta.clone());
                    if let Err(e) =
                        prune_note_embedding_indices(conn, &meta.path, note_index, block_index)
                    {
                        log::warn!("writer: vector invalidation failed for {}: {e}", meta.path);
                    }
                }
                Err(e) => {
                    log::warn!("writer: upsert_linked_content failed: {e}");
                }
            }
            let _ = reply.send(result.map(|_| ()));
        }
        DbCommand::RemoveLinkedContent {
            source_name,
            file_path,
            reply,
        } => {
            let result = search_db::remove_linked_content(conn, &source_name, &file_path);
            match &result {
                Ok(note_path) => forget_note(note_path, notes_cache, note_index, block_index),
                Err(e) => log::warn!("writer: remove_linked_content failed for {file_path}: {e}"),
            }
            let _ = reply.send(result.map(|_| ()));
        }
        DbCommand::UpdateLinkedMetadata {
            source_name,
            external_file_path,
            linked_meta,
            reply,
        } => {
            let result =
                match search_db::find_linked_note_path(conn, &source_name, &external_file_path) {
                    Ok(Some(path)) => {
                        search_db::update_linked_metadata(conn, &path, &linked_meta).map(|_| true)
                    }
                    Ok(None) => Ok(false),
                    Err(e) => Err(e),
                };
            let _ = reply.send(result);
        }
        DbCommand::RenamePaths {
            old_prefix,
            new_prefix,
            reply,
        } => {
            let replaced =
                search_db::notes_indexed_at_both_paths(conn, &old_prefix, &new_prefix)
                    .unwrap_or_default();
            let result = search_db::rename_folder_paths(conn, &old_prefix, &new_prefix);
            if let Ok(count) = &result {
                for path in &replaced {
                    forget_note(path, notes_cache, note_index, block_index);
                }
                if *count > 0 {
                    let old_keys: Vec<String> = notes_cache
                        .keys()
                        .filter(|k| k.starts_with(&old_prefix))
                        .cloned()
                        .collect();
                    for old_key in old_keys {
                        if let Some(mut meta) = notes_cache.remove(&old_key) {
                            let new_path =
                                format!("{}{}", new_prefix, &old_key[old_prefix.len()..]);
                            meta.id = new_path.clone();
                            meta.path = new_path;
                            notes_cache.insert(meta.id.clone(), meta);
                        }
                    }
                    update_if_resident(note_index, |ni| ni.rename_by_prefix(&old_prefix, &new_prefix));
                    update_if_resident(block_index, |bi| bi.rename_by_prefix(&old_prefix, &new_prefix));
                }
            }
            let _ = reply.send(result);
        }
        DbCommand::RenamePath {
            old_path,
            new_path,
            reply,
        } => {
            let replaced = search_db::is_indexed_at_both_paths(conn, &old_path, &new_path)
                .unwrap_or_default();
            let result = search_db::rename_note_path(conn, &old_path, &new_path);
            if let Ok(retitled) = result {
                if replaced {
                    forget_note(&old_path, notes_cache, note_index, block_index);
                }
                if let Some(mut meta) = notes_cache.remove(&old_path) {
                    meta.id = new_path.clone();
                    meta.path = new_path.clone();
                    notes_cache.insert(new_path.clone(), meta);
                }
                if retitled {
                    evict_note_from_indices(note_index, block_index, &[old_path.as_str()]);
                } else {
                    update_if_resident(note_index, |ni| ni.rename(&old_path, &new_path));
                    update_if_resident(block_index, |bi| bi.rename_by_prefix(&format!("{old_path}\0"), &format!("{new_path}\0")));
                }
            }
            let _ = reply.send(result.map(|_| ()));
        }
        DbCommand::Rebuild {
            vault_root,
            cancel,
            app_handle,
            vault_id,
        } => {
            return handle_rebuild(
                conn,
                &vault_root,
                &cancel,
                &app_handle,
                &vault_id,
                rx,
                notes_cache,
                note_index,
                block_index,
            );
        }
        DbCommand::Sync {
            vault_root,
            cancel,
            app_handle,
            vault_id,
        } => {
            return handle_sync(
                conn,
                &vault_root,
                &cancel,
                &app_handle,
                &vault_id,
                rx,
                notes_cache,
                note_index,
                block_index,
            );
        }
        DbCommand::SyncPaths {
            vault_root,
            cancel,
            app_handle,
            vault_id,
            changed_paths,
            removed_paths,
        } => {
            return handle_sync_paths(
                conn,
                &vault_root,
                &cancel,
                &app_handle,
                &vault_id,
                rx,
                notes_cache,
                &changed_paths,
                &removed_paths,
                note_index,
                block_index,
            );
        }
        DbCommand::EmbedBatch {
            vault_root,
            app_handle,
            vault_id,
            cancel,
            is_embedding,
            embed_queued,
        } => {
            // is_embedding first: clearing embed_queued before it would leave a
            // window where a concurrent request sees neither flag and queues a
            // duplicate pass.
            is_embedding.store(true, Ordering::Relaxed);
            embed_queued.store(false, Ordering::Relaxed);
            let action = handle_embed_batch(
                conn,
                &vault_root,
                &cancel,
                &app_handle,
                &vault_id,
                notes_cache,
                false,
                note_index,
                block_index,
                rx,
            );
            is_embedding.store(false, Ordering::Relaxed);
            if matches!(action, LoopAction::Break) {
                return LoopAction::Break;
            }
            rearm_embed_pass(&app_handle, &vault_id);
        }
        DbCommand::RebuildEmbeddings {
            vault_root,
            app_handle,
            vault_id,
            cancel,
            is_embedding,
        } => {
            is_embedding.store(true, Ordering::Relaxed);
            let action = handle_embed_batch(
                conn,
                &vault_root,
                &cancel,
                &app_handle,
                &vault_id,
                notes_cache,
                true,
                note_index,
                block_index,
                rx,
            );
            is_embedding.store(false, Ordering::Relaxed);
            if matches!(action, LoopAction::Break) {
                return LoopAction::Break;
            }
            rearm_embed_pass(&app_handle, &vault_id);
        }
        DbCommand::Shutdown => {
            return LoopAction::Break;
        }
    }
    LoopAction::Continue
}

/// Excluded notes are removed rather than skipped: the row may predate the
/// exclusion, and leaving it would let a stale hit outlive the next sync.
fn drop_excluded_note(
    conn: &Connection,
    note_id: &str,
    notes_cache: &mut BTreeMap<String, IndexNoteMeta>,
    note_index: &dyn ResidentGraph,
    block_index: &dyn ResidentGraph,
) {
    let _ = search_db::remove_note(conn, note_id);
    forget_note(note_id, notes_cache, note_index, block_index);
}

/// A failure to load the matcher must not drop the note — indexing it is the
/// recoverable outcome, and the next sync re-applies the exclusion anyway.
fn is_indexable_note(
    app_handle: &AppHandle,
    vault_root: &Path,
    vault_id: &str,
    abs: &Path,
) -> bool {
    match vault_ignore::load_vault_ignore_matcher(app_handle, vault_id, vault_root) {
        Ok(matcher) => search_db::is_indexable_from_stored_root(vault_root, abs, &matcher),
        Err(e) => {
            log::warn!("writer: ignore matcher unavailable, indexing anyway: {e}");
            true
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn handle_upsert(
    conn: &Connection,
    vault_root: &Path,
    vault_id: &str,
    note_id: &str,
    notes_cache: &mut BTreeMap<String, IndexNoteMeta>,
    note_index: &dyn ResidentGraph,
    block_index: &dyn ResidentGraph,
    app_handle: &AppHandle,
) -> Result<(), String> {
    let abs = notes_service::safe_vault_abs(vault_root, note_id)?;
    if !is_indexable_note(app_handle, vault_root, vault_id, &abs) {
        drop_excluded_note(conn, note_id, notes_cache, note_index, block_index);
        return Ok(());
    }
    let markdown = match std::fs::read_to_string(&abs) {
        Ok(content) => content,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let _ = search_db::remove_note(conn, note_id);
            notes_cache.remove(note_id);
            update_if_resident(note_index, |ni| ni.remove(note_id));
            update_if_resident(block_index, |bi| bi.remove_by_prefix(&format!("{note_id}\0")));
            return Ok(());
        }
        Err(e) => return Err(e.to_string()),
    };
    let mut meta = search_db::extract_file_meta(&abs, vault_root)?;
    meta.title = extract_title(&markdown).unwrap_or_else(|| meta.name.clone());
    search_db::upsert_note_with_links(conn, &meta, &markdown)?;
    let title = meta.title.clone();
    notes_cache.insert(meta.path.clone(), meta);

    embed_note_on_save(
        conn, vault_id, note_id, &title, &markdown, note_index, block_index, app_handle,
    );

    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn handle_upsert_with_content(
    conn: &Connection,
    vault_root: &Path,
    vault_id: &str,
    note_id: &str,
    markdown: &str,
    mtime_ms: Option<i64>,
    notes_cache: &mut BTreeMap<String, IndexNoteMeta>,
    note_index: &dyn ResidentGraph,
    block_index: &dyn ResidentGraph,
    app_handle: &AppHandle,
) -> Result<(), String> {
    let abs = notes_service::safe_vault_abs(vault_root, note_id)?;
    if !is_indexable_note(app_handle, vault_root, vault_id, &abs) {
        drop_excluded_note(conn, note_id, notes_cache, note_index, block_index);
        return Ok(());
    }
    let mut meta = search_db::extract_file_meta(&abs, vault_root)?;
    if let Some(mtime_ms) = mtime_ms {
        meta.mtime_ms = mtime_ms;
    }
    meta.title = extract_title(markdown).unwrap_or_else(|| meta.name.clone());
    search_db::upsert_note_with_links(conn, &meta, markdown)?;
    let title = meta.title.clone();
    notes_cache.insert(meta.path.clone(), meta);

    embed_note_on_save(
        conn, vault_id, note_id, &title, markdown, note_index, block_index, app_handle,
    );

    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn embed_note_on_save(
    conn: &Connection,
    vault_id: &str,
    note_id: &str,
    title: &str,
    markdown: &str,
    note_index: &dyn ResidentGraph,
    block_index: &dyn ResidentGraph,
    app_handle: &AppHandle,
) {
    // Flags gate before get_or_init so a disabled setting never loads (or
    // downloads) the model on the save path.
    let (note_embed_enabled, block_embed_enabled) = resolve_embedding_flags(app_handle);
    let model = if note_embed_enabled || block_embed_enabled {
        let embedding_state = app_handle.state::<EmbeddingServiceState>();
        let short_id = resolve_embedding_model_id(app_handle);
        embedding_state.try_get(&short_id).or_else(|| {
            // This runs on the DB writer thread, and `EmbeddingService::new`
            // does a synchronous ~90 MB download under `init_lock` — every
            // queued command would stall behind it. Start the load elsewhere
            // and skip embedding this save: the note's rows are invalidated
            // unconditionally below, so the bulk pass that the
            // `embedding_model_loaded` event triggers re-embeds it.
            let cache_dir = resolve_embedding_cache_dir(app_handle);
            embedding_state.init_in_background(cache_dir, short_id, app_handle);
            None
        })
    } else {
        None
    };
    let embedding = apply_note_embedding_on_save(
        conn,
        note_id,
        title,
        markdown,
        note_index,
        block_index,
        note_embed_enabled,
        block_embed_enabled,
        model.as_deref().map(|m| m as &dyn SaveEncoder),
    );
    if embedding == SaveEmbedding::Deferred {
        if let Err(e) = embed_sync_inner(app_handle.clone(), vault_id.to_string()) {
            log::warn!("embed_on_save: no background pass for {note_id}: {e}");
        }
    }
}

/// The most windows that one save encodes, about one second of work: a full window
/// takes 0.15 s on a desktop CPU in an optimized build. The save runs on the writer
/// thread, where every other write waits for it. The background pass, which lets other
/// writes run between its batches, embeds the sections of a larger save.
pub(crate) const MAX_SAVE_WINDOWS: usize = 6;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SaveEmbedding {
    Done,
    Deferred,
}

/// The two encode calls the save path makes. A seam, not an abstraction for its
/// own sake: an `EmbeddingService` needs a real BERT model behind it, so a
/// failing encoder — the case the composition ordering below gets wrong — is
/// otherwise impossible to exercise.
pub(crate) trait SaveEncoder {
    fn encode_sections(&self, texts: &[&str]) -> Result<Vec<Vec<Vec<f32>>>, String>;
    fn encode_note(&self, text: &str) -> Result<Vec<f32>, String>;
}

impl SaveEncoder for EmbeddingService {
    fn encode_sections(&self, texts: &[&str]) -> Result<Vec<Vec<Vec<f32>>>, String> {
        embed_section_texts(self, texts, EMBED_BATCH_SIZE, None)
    }

    fn encode_note(&self, text: &str) -> Result<Vec<f32>, String> {
        self.embed_documents(&[text], None)?
            .pop()
            .ok_or_else(|| "encoder returned no vector".to_string())
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn apply_note_embedding_on_save(
    conn: &Connection,
    note_id: &str,
    title: &str,
    markdown: &str,
    note_index: &dyn ResidentGraph,
    block_index: &dyn ResidentGraph,
    note_embed_enabled: bool,
    block_embed_enabled: bool,
    model: Option<&dyn SaveEncoder>,
) -> SaveEmbedding {
    let old_hashes = vector_db::get_block_hashes(conn, note_id);
    let candidates = search_db::embeddable_units(conn, note_id, markdown, title);
    let current_hashes: HashMap<String, String> = candidates
        .iter()
        .map(|c| (c.heading_id.clone(), c.hash.clone()))
        .collect();

    // Stale-row cleanup is cheap SQL and runs unconditionally — even when
    // embedding is disabled or the model failed to load — so rows for changed
    // or removed sections (plus the composed note vector) never survive a
    // content change. The presence-based bulk passes would otherwise treat
    // them as already embedded.
    let invalidated =
        vector_db::invalidate_changed_block_embeddings(conn, note_id, &current_hashes)
            .unwrap_or(false);
    // The note *row* is gone the moment the section set changes, but nothing
    // was dropping the note *key*. On any path that does not go on to recompose
    // — embedding disabled, model still loading — the pre-edit vector stayed
    // live in `note_index` and kept being returned by semantic and hybrid
    // search, self-healing only on the next restart's `reconcile_from_sqlite`.
    // Dropping it here pairs the two deletions; the recompose below re-inserts.
    if invalidated {
        update_if_resident(note_index, |ni| ni.remove(note_id));
    }
    update_if_resident(block_index, |bi| {
        let prefix = format!("{note_id}\0");
        let orphaned_keys: Vec<String> = bi
            .keys_with_prefix(&prefix)
            .into_iter()
            .filter(|k| vector_db::parse_block_window_key(k).is_none_or(|(_, heading, _)| {
                !current_hashes.contains_key(heading)
                    || old_hashes.get(heading).is_some_and(|old| current_hashes.get(heading) != Some(old))
            }))
            .collect();
        for key in orphaned_keys {
            bi.remove(&key);
        }
    });

    let to_embed: Vec<&search_db::EmbeddableSection> = candidates
        .iter()
        .filter(|c| block_embed_enabled && old_hashes.get(&c.heading_id) != Some(&c.hash))
        .collect();
    let windows: usize = to_embed.iter().map(|c| estimated_chunk_count(&c.text)).sum();
    let is_deferred = model.is_some() && windows > MAX_SAVE_WINDOWS;

    let Some(model) = model.filter(|_| !is_deferred) else {
        // This save cannot recompose the note vector, so anything stale has to be
        // cleared for the bulk pass to pick the note back up — it skips whatever
        // is already in `note_embeddings`.
        //
        // Invalidation alone is not enough. It compares block hashes, so it
        // says nothing about a note with no embeddable sections: `{} == {}`
        // leaves the row in place, and that note's vector is derived from the
        // body, which just changed. Those are exactly the short, headingless
        // notes, and every save of one during the model download would keep its
        // pre-edit vector indefinitely. A note whose sections are unchanged
        // keeps its vector, which is composed from those blocks and still valid.
        if note_embed_enabled && (invalidated || current_hashes.is_empty()) {
            if let Err(e) = vector_db::remove_embedding(conn, note_id) {
                log::warn!("embed_on_save: clearing {note_id} failed: {e}");
            }
            update_if_resident(note_index, |ni| ni.remove(note_id));
        }
        return if is_deferred { SaveEmbedding::Deferred } else { SaveEmbedding::Done };
    };

    // Block embeddings first; the note-level vector is composed from them below. (ref: DL-003)
    let mut blocks_encoded = true;
    if !to_embed.is_empty() {
        let texts: Vec<&str> = to_embed.iter().map(|c| c.text.as_str()).collect();
        match model.encode_sections(&texts) {
            Ok(embeddings) => {
                for (search_db::EmbeddableSection { heading_id, hash, .. }, embedding) in
                    to_embed.iter().copied().zip(embeddings.iter())
                {
                    if let Err(e) = vector_db::upsert_block_embeddings(
                        conn, note_id, heading_id, embedding, hash,
                    ) {
                        blocks_encoded = false;
                        log::warn!("embed_on_save: block storage failed for {note_id}: {e}");
                        continue;
                    }
                    update_if_resident(block_index, |bi| publish_section_windows(bi, note_id, heading_id, embedding));
                }
            }
            Err(e) => {
                blocks_encoded = false;
                log::warn!("embed_on_save: block embed failed for {note_id}: {e}");
            }
        }
    }

    // Compose the note-level vector from its block vectors, matching the batch
    // composition path; fall back to a direct embed when the note has no
    // qualifying sections. (ref: DL-003, DL-005)
    //
    // Skipped entirely when the block encode failed: the changed sections' rows
    // were already deleted, so composing from the survivors would store a
    // partial vector *and* mark the note embedded — which the presence-based
    // bulk pass then skips forever. Leaving the row absent is what gets the note
    // re-picked.
    if note_embed_enabled && blocks_encoded {
        let block_vecs = vector_db::get_block_embeddings_for_note(conn, note_id);
        let note_vec = if block_vecs.is_empty() {
            embed_text_for_note(conn, note_id).and_then(|text| model.encode_note(&text).ok())
        } else {
            let vecs: Vec<Vec<f32>> = block_vecs.into_iter().map(|(_, v)| v).collect();
            Some(vector_db::mean_pool_normalize(&vecs))
        };
        if let Some(embedding) = note_vec {
            if let Err(e) = vector_db::upsert_embedding(conn, note_id, &embedding) {
                log::warn!("embed_on_save: note upsert failed for {note_id}: {e}");
                return SaveEmbedding::Done;
            }
            update_if_resident(note_index, |ni| ni.insert(note_id, embedding));
        }
    }
    SaveEmbedding::Done
}

/// Reclaims accumulated stale HNSW nodes once they exceed the rebuild threshold.
/// Every re-embed overwrites a key, leaving a dead node `hnsw_rs` cannot delete;
/// without this, the graph grows unbounded across edits until the next restart.
fn compact_indices_if_stale(
    note_index: &GraphSlot,
    block_index: &GraphSlot,
    shutdown: &AtomicBool,
) {
    compact_index_if_stale("note_index", note_index, shutdown);
    compact_index_if_stale("block_index", block_index, shutdown);
}

/// Builds under the read lock so searches keep answering from the old graph,
/// then swaps under the write lock. Nothing can mutate the index in between:
/// the writer thread, which runs this, is its only mutator.
fn compact_index_if_stale(name: &str, index: &GraphSlot, shutdown: &AtomicBool) {
    let Some(index) = index.current() else { return };
    let compacted = match index.read() {
        Ok(idx) if idx.needs_rebuild() => idx.build_compacted(shutdown),
        _ => return,
    };
    let Some(compacted) = compacted else {
        log::info!("{name} compaction abandoned for shutdown; stale nodes kept");
        return;
    };
    if let Ok(mut idx) = index.write() {
        idx.apply_compacted(compacted);
        log::info!("{name} compacted: stale nodes reclaimed");
    };
}

pub(crate) fn publish_section_windows(
    index: &mut VectorIndex,
    path: &str,
    heading_id: &str,
    windows: &[Vec<f32>],
) {
    for key in index.keys_with_prefix(&format!("{path}\0{heading_id}\0")) {
        if !vector_db::parse_block_window_key(&key).is_some_and(|(_, _, n)| n < windows.len()) {
            index.remove(&key);
        }
    }
    for (window, vector) in windows.iter().enumerate() {
        index.insert(&vector_db::block_window_key(path, heading_id, window), vector.clone());
    }
}

pub(crate) fn prune_note_embedding_indices(
    conn: &Connection,
    path: &str,
    note_index: &dyn ResidentGraph,
    block_index: &dyn ResidentGraph,
) -> Result<(), String> {
    if !vector_db::has_embedding(conn, path) {
        update_if_resident(note_index, |idx| idx.remove(path));
    }
    let Some(blocks) = block_index.resident() else { return Ok(()) };
    let mut stmt = conn.prepare(
        "SELECT heading_id, window_index FROM block_embeddings WHERE path = ?1",
    ).map_err(|e| e.to_string())?;
    let keys: HashSet<String> = stmt.query_map([path], |row| {
        let heading: String = row.get(0)?;
        let window: usize = row.get(1)?;
        Ok(vector_db::block_window_key(path, &heading, window))
    }).map_err(|e| e.to_string())?
        .collect::<Result<_, _>>().map_err(|e| e.to_string())?;
    let mut index = blocks.write().map_err(|e| e.to_string())?;
    for key in index.keys_with_prefix(&format!("{path}\0")) {
        if !keys.contains(&key) {
            index.remove(&key);
        }
    }
    Ok(())
}

/// Drops deleted notes' vectors from both in-memory HNSW indices by note prefix.
fn evict_note_from_indices(
    note_index: &dyn ResidentGraph,
    block_index: &dyn ResidentGraph,
    paths: &[&str],
) {
    if paths.is_empty() {
        return;
    }
    update_if_resident(note_index, |ni| {
        for path in paths {
            ni.remove(path);
        }
    });
    update_if_resident(block_index, |bi| {
        for path in paths {
            bi.remove_by_prefix(&format!("{path}\0"));
        }
    });
}

/// CPU yield between embedding batches. The worker runs at background QoS, so a
/// small slice of the batch time keeps the UI responsive; the cap stops a few
/// slow batches from stalling the whole pass on proportional idle sleep.
fn yield_sleep_ms(batch_elapsed: std::time::Duration) -> u64 {
    (batch_elapsed.as_millis() as u64 / 4).min(50)
}

fn extract_title(markdown: &str) -> Option<String> {
    let mut in_frontmatter = false;
    let mut seen_frontmatter_start = false;
    for line in markdown.lines() {
        let trimmed = line.trim();
        if trimmed == "---" {
            if !seen_frontmatter_start {
                in_frontmatter = true;
                seen_frontmatter_start = true;
                continue;
            } else if in_frontmatter {
                in_frontmatter = false;
                continue;
            }
        }
        if in_frontmatter {
            continue;
        }
        if trimmed.is_empty() {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("# ") {
            let t = rest.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
        break;
    }
    None
}

type IndexFn = fn(
    Option<&AppHandle>,
    &str,
    &Connection,
    &Path,
    &AtomicBool,
    &dyn Fn(usize, usize),
    &mut dyn FnMut(),
) -> Result<search_db::IndexResult, String>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DbCommandKind {
    /// Re-enters the index or embed pipeline, so it cannot run inside one.
    Reentrant,
    Shutdown,
    /// A save. It writes the authoritative row for its own note.
    ContentUpsert,
    /// Adds, removes or renames paths, so the running scan's plan is stale.
    StructuralMutation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DrainAction {
    Defer,
    Apply,
    ApplyAndResync,
}

/// What a command drained mid-scan does to the scan.
///
/// A save used to cancel the in-flight sync and requeue a full one, `scan_vault`
/// included — so autosave every 2 s meant the index restarted at 0 forever and
/// never finished. It does not need the restart: the save already wrote its own
/// authoritative row, and the scan's plan does not cover a file that appeared
/// after it was computed. A structural mutation still restarts the scan, because
/// that plan is now wrong about which paths exist.
pub(crate) fn drain_action(kind: DbCommandKind) -> DrainAction {
    match kind {
        DbCommandKind::Reentrant | DbCommandKind::Shutdown => DrainAction::Defer,
        DbCommandKind::ContentUpsert => DrainAction::Apply,
        DbCommandKind::StructuralMutation => DrainAction::ApplyAndResync,
    }
}

/// The same policy for a path-scoped sync, minus the resync.
///
/// SyncPaths works from a caller-supplied path list rather than a scan plan, so
/// a structural mutation has no stale plan to invalidate — and applying a rename
/// mid-pass would leave the pass indexing paths that no longer exist. Deferring
/// it keeps the current ordering; the point of the split is only that a save
/// (`ContentUpsert`) is applied now rather than waiting for the whole pass.
pub(crate) fn sync_paths_drain_action(kind: DbCommandKind) -> DrainAction {
    match drain_action(kind) {
        DrainAction::ApplyAndResync => DrainAction::Defer,
        action => action,
    }
}

pub(crate) fn command_kind(cmd: &DbCommand) -> DbCommandKind {
    match cmd {
        DbCommand::Rebuild { .. }
        | DbCommand::Sync { .. }
        | DbCommand::SyncPaths { .. }
        | DbCommand::EmbedBatch { .. }
        | DbCommand::RebuildEmbeddings { .. } => DbCommandKind::Reentrant,
        DbCommand::Shutdown => DbCommandKind::Shutdown,
        DbCommand::UpsertNote { .. } | DbCommand::UpsertNoteWithContent { .. } => {
            DbCommandKind::ContentUpsert
        }
        DbCommand::RemoveNote { .. }
        | DbCommand::RemoveNotes { .. }
        | DbCommand::RemoveNotesByPrefix { .. }
        | DbCommand::UpsertLinkedContent { .. }
        | DbCommand::RemoveLinkedContent { .. }
        | DbCommand::UpdateLinkedMetadata { .. }
        | DbCommand::RenamePaths { .. }
        | DbCommand::RenamePath { .. } => DbCommandKind::StructuralMutation,
    }
}

fn run_index_op(
    conn: &Connection,
    vault_root: &Path,
    cancel: &Arc<AtomicBool>,
    app_handle: &AppHandle,
    vault_id: &str,
    rx: &Receiver<DbCommand>,
    notes_cache: &mut BTreeMap<String, IndexNoteMeta>,
    label: &str,
    index_fn: IndexFn,
    note_index: &GraphSlot,
    block_index: &GraphSlot,
) -> LoopAction {
    let start = Instant::now();
    let vid = vault_id.to_string();
    let app = app_handle.clone();
    let deferred: RefCell<Vec<DbCommand>> = RefCell::new(Vec::new());
    let started_emitted: RefCell<bool> = RefCell::new(false);
    let mut queued_sync_from_mutation = false;

    let result = {
        let mut drain_pending = || {
            while let Ok(cmd) = rx.try_recv() {
                match drain_action(command_kind(&cmd)) {
                    DrainAction::Defer => {
                        if matches!(cmd, DbCommand::Shutdown) {
                            log::warn!("writer: deferring shutdown during {label}");
                        }
                        deferred.borrow_mut().push(cmd);
                    }
                    DrainAction::Apply => {
                        dispatch_command(conn, cmd, notes_cache, rx, note_index, block_index);
                    }
                    DrainAction::ApplyAndResync => {
                        cancel.store(true, Ordering::Relaxed);
                        dispatch_command(conn, cmd, notes_cache, rx, note_index, block_index);

                        if queued_sync_from_mutation {
                            continue;
                        }

                        match create_next_sync_cancel_token(app_handle, vault_id) {
                            Ok(next_cancel) => {
                                deferred.borrow_mut().push(DbCommand::Sync {
                                    vault_root: vault_root.to_path_buf(),
                                    cancel: next_cancel,
                                    app_handle: app_handle.clone(),
                                    vault_id: vault_id.to_string(),
                                });
                                queued_sync_from_mutation = true;
                            }
                            Err(error) => {
                                log::warn!(
                                    "writer: failed to queue deferred sync after mutation: {error}"
                                );
                            }
                        }
                    }
                }
            }
        };

        index_fn(
            Some(&app),
            &vid,
            conn,
            vault_root,
            cancel,
            &|indexed, total| {
                if !*started_emitted.borrow() {
                    *started_emitted.borrow_mut() = true;
                    let _ = app.emit(
                        "index_progress",
                        IndexProgressEvent::Started {
                            vault_id: vid.clone(),
                            total,
                        },
                    );
                } else {
                    let _ = app.emit(
                        "index_progress",
                        IndexProgressEvent::Progress {
                            vault_id: vid.clone(),
                            indexed,
                            total,
                        },
                    );
                }
            },
            &mut drain_pending,
        )
    };

    let reconcile_vectors = label != "sync" || result.as_ref().map_or(true, |res| res.indexed > 0);
    match result {
        Ok(res) => {
            if res.indexed > 0 {
                if let Err(e) = search_db::rebuild_property_registry(conn) {
                    log::warn!("{label}: property registry rebuild failed: {e}");
                }
            }
            if let Some(stats) = &res.vault_stats {
                let _ = app_handle.emit(
                    "vault_scan_stats",
                    serde_json::json!({
                        "vault_id": vid,
                        "note_count": stats.note_count,
                        "folder_count": stats.folder_count,
                    }),
                );
            }
            let elapsed_ms = start.elapsed().as_millis() as u64;
            if res.cancelled {
                // A cancel means a superseding index op is already queued and
                // will emit its own Started/Completed. Reporting this partial
                // run as finished is what masks an interrupted index.
                log::info!("{label} cancelled after {} files in {elapsed_ms}ms", res.indexed);
            } else {
                // The pass's wall time is the number a slow-vault report needs:
                // "scanned N disk files" says the walk ran, not what it cost.
                log::info!("{label}: indexed {} files in {elapsed_ms}ms", res.indexed);
                let _ = app_handle.emit(
                    "index_progress",
                    IndexProgressEvent::Completed {
                        vault_id: vid.clone(),
                        indexed: res.indexed,
                        elapsed_ms,
                    },
                );
            }
        }
        Err(e) => {
            log::error!("{label} failed: {e}");
            let _ = app_handle.emit(
                "index_progress",
                IndexProgressEvent::Failed {
                    vault_id: vid.clone(),
                    error: e,
                },
            );
        }
    }

    if reconcile_vectors {
        for (slot, kind) in [(note_index, GraphKind::Notes), (block_index, GraphKind::Blocks)] {
            if let Err(e) = slot.reconcile(conn, kind) {
                log::warn!("{label}: {e}");
            }
        }
    }

    match search_db::get_all_notes_from_db(conn) {
        Ok(map) => *notes_cache = map,
        Err(e) => log::warn!("writer: failed to reload notes cache after {label}: {e}"),
    }

    for cmd in deferred.into_inner() {
        if matches!(
            dispatch_command(conn, cmd, notes_cache, rx, note_index, block_index),
            LoopAction::Break
        ) {
            return LoopAction::Break;
        }
    }
    LoopAction::Continue
}

fn create_next_sync_cancel_token(
    app_handle: &AppHandle,
    vault_id: &str,
) -> Result<Arc<AtomicBool>, String> {
    let next_cancel = Arc::new(AtomicBool::new(false));
    let state = app_handle.state::<SearchDbState>();
    let mut map = state.workers.lock().map_err(|e| e.to_string())?;
    let Some(worker) = map.get_mut(vault_id) else {
        return Err(format!("vault worker not found: {vault_id}"));
    };
    worker.cancel = Arc::clone(&next_cancel);
    Ok(next_cancel)
}

fn handle_rebuild(
    conn: &Connection,
    vault_root: &Path,
    cancel: &Arc<AtomicBool>,
    app_handle: &AppHandle,
    vault_id: &str,
    rx: &Receiver<DbCommand>,
    notes_cache: &mut BTreeMap<String, IndexNoteMeta>,
    note_index: &GraphSlot,
    block_index: &GraphSlot,
) -> LoopAction {
    run_index_op(
        conn,
        vault_root,
        cancel,
        app_handle,
        vault_id,
        rx,
        notes_cache,
        "rebuild",
        search_db::rebuild_index,
        note_index,
        block_index,
    )
}

fn handle_sync(
    conn: &Connection,
    vault_root: &Path,
    cancel: &Arc<AtomicBool>,
    app_handle: &AppHandle,
    vault_id: &str,
    rx: &Receiver<DbCommand>,
    notes_cache: &mut BTreeMap<String, IndexNoteMeta>,
    note_index: &GraphSlot,
    block_index: &GraphSlot,
) -> LoopAction {
    run_index_op(
        conn,
        vault_root,
        cancel,
        app_handle,
        vault_id,
        rx,
        notes_cache,
        "sync",
        search_db::sync_index,
        note_index,
        block_index,
    )
}

fn handle_sync_paths(
    conn: &Connection,
    vault_root: &Path,
    cancel: &Arc<AtomicBool>,
    app_handle: &AppHandle,
    vault_id: &str,
    rx: &Receiver<DbCommand>,
    notes_cache: &mut BTreeMap<String, IndexNoteMeta>,
    changed_paths: &[String],
    removed_paths: &[String],
    note_index: &GraphSlot,
    block_index: &GraphSlot,
) -> LoopAction {
    let start = Instant::now();
    let deferred: RefCell<Vec<DbCommand>> = RefCell::new(Vec::new());

    // Scoped so the closure's mutable borrow of notes_cache ends before the
    // cache maintenance below, exactly as run_index_op scopes its own.
    let result = {
        let mut drain_pending = || {
            while let Ok(cmd) = rx.try_recv() {
                match sync_paths_drain_action(command_kind(&cmd)) {
                    DrainAction::Apply => {
                        dispatch_command(conn, cmd, notes_cache, rx, note_index, block_index);
                    }
                    _ => {
                        if matches!(cmd, DbCommand::Shutdown) {
                            log::warn!("writer: deferring shutdown during sync_paths");
                        }
                        deferred.borrow_mut().push(cmd);
                    }
                }
            }
        };

        search_db::sync_index_paths(
            Some(app_handle),
            vault_id,
            conn,
            vault_root,
            cancel,
            &|_indexed, _total| {},
            &mut drain_pending,
            changed_paths,
            removed_paths,
        )
    };

    match result {
        Ok(res) => {
            if res.indexed > 0 {
                if let Err(e) = search_db::rebuild_property_registry(conn) {
                    log::warn!("sync_paths: property registry rebuild failed: {e}");
                }
            }
            let elapsed_ms = start.elapsed().as_millis() as u64;
            if res.cancelled {
                log::info!("sync_paths: cancelled after {} in {}ms", res.indexed, elapsed_ms);
            } else {
                log::info!("sync_paths: indexed {} in {}ms", res.indexed, elapsed_ms);
            }
        }
        Err(e) => {
            log::error!("sync_paths failed: {e}");
        }
    }

    let mut evicted: Vec<&str> = removed_paths.iter().map(String::as_str).collect();
    for path in removed_paths {
        notes_cache.remove(path);
    }
    for rel_path in changed_paths {
        let abs = vault_root.join(rel_path);
        if abs.exists() {
            if let Ok(meta) = search_db::extract_file_meta(&abs, vault_root) {
                notes_cache.insert(meta.path.clone(), meta);
            }
        } else {
            notes_cache.remove(rel_path);
            evicted.push(rel_path.as_str());
        }
    }

    // Sync invalidates persisted embeddings; mirror those removals in any warm graph.
    evict_note_from_indices(note_index, block_index, &evicted);
    for path in changed_paths {
        if let Err(e) = prune_note_embedding_indices(conn, path, note_index, block_index) {
            log::warn!("sync_paths: vector invalidation failed for {path}: {e}");
        }
    }

    for cmd in deferred.into_inner() {
        if matches!(
            dispatch_command(conn, cmd, notes_cache, rx, note_index, block_index),
            LoopAction::Break
        ) {
            return LoopAction::Break;
        }
    }
    LoopAction::Continue
}

/// Text for the whole-note fallback embed, or `None` when the body is missing
/// or blank — a note is never embedded from its name alone, though the title
/// leads the text once there is a body.
/// Pre-truncated: this is the only embed path fed an unbounded body, and the
/// encoder discards everything past its token budget anyway — without the
/// cut, a 50 KB note is WordPiece-tokenized in full to keep 256 tokens of it,
/// which at batch width 32 is the dominant cost of the fallback pass.
pub(crate) fn embed_text_for_note(conn: &Connection, path: &str) -> Option<String> {
    let body = search_db::get_fts_body(conn, path)?;
    let title = search_db::get_note_title(conn, path).unwrap_or_default();
    note_embed_text(&title, &body)
}

pub(crate) fn note_embed_text(title: &str, body: &str) -> Option<String> {
    (!body.trim().is_empty())
        .then(|| embedding_model::embed_input(title, &[], embeddings::pretruncate(body)))
}

/// Drains commands that queued up while an embedding pass held the writer
/// thread. Anything that would re-enter the pass is deferred to the end of it;
/// everything else is applied now, so a save made mid-pass is not delayed by
/// the rest of the vault.
fn drain_pending_commands(
    conn: &Connection,
    rx: &Receiver<DbCommand>,
    notes_cache: &mut BTreeMap<String, IndexNoteMeta>,
    note_index: &GraphSlot,
    block_index: &GraphSlot,
    deferred: &mut Vec<DbCommand>,
) {
    while let Ok(cmd) = rx.try_recv() {
        match cmd {
            DbCommand::Rebuild { .. }
            | DbCommand::Sync { .. }
            | DbCommand::SyncPaths { .. }
            | DbCommand::EmbedBatch { .. }
            | DbCommand::RebuildEmbeddings { .. }
            | DbCommand::Shutdown => deferred.push(cmd),
            _ => {
                dispatch_command(conn, cmd, notes_cache, rx, note_index, block_index);
            }
        }
    }
}

/// Writes a composed or directly-embedded note vector to both SQLite and the
/// resident index. Returns whether it was actually stored: the ingest guard
/// refuses degenerate vectors, and counting one of those as progress would let
/// the pass report completion for a note that has no vector anywhere — which
/// then keeps it out of `get_embedded_paths` and re-tried by every later pass.
fn store_note_embedding(
    conn: &Connection,
    note_index: &dyn ResidentGraph,
    path: &str,
    embedding: Vec<f32>,
) -> bool {
    if let Err(e) = vector_db::upsert_embedding(conn, path, &embedding) {
        log::warn!("embed_batch: upsert failed for {path}: {e}");
        return false;
    }
    update_if_resident(note_index, |ni| ni.insert(path, embedding));
    true
}

/// The terminal event an embedding pass owes its listeners, or `None` when it
/// was cancelled. A cancelled pass reporting `Completed` is what let a partial
/// run look like a finished one — the FTS path already refuses to do that, and
/// the count it would carry is not the vault's.
pub(crate) fn terminal_embed_event(
    cancelled: bool,
    vault_id: &str,
    embedded: usize,
    elapsed_ms: u64,
) -> Option<EmbeddingProgressEvent> {
    if cancelled {
        log::info!("embed_batch: cancelled after {embedded} notes in {elapsed_ms}ms");
        return None;
    }
    Some(EmbeddingProgressEvent::Completed {
        vault_id: vault_id.to_string(),
        embedded,
        elapsed_ms,
    })
}

/// Past this point an attempt has ended, however the pass's loops left it — a
/// failed encoder breaks out to the same exit. `terminal_embed_event` reports
/// `None` for a cancelled pass: that one stopped rather than finished, so it
/// neither reports progress nor vouches for the scope.
fn finish_embed_pass(
    app_handle: &AppHandle,
    vault_id: &str,
    scope: EmbeddingScope,
    cancel: &Arc<AtomicBool>,
    embedded: usize,
    elapsed: Duration,
) {
    if let Some(event) = terminal_embed_event(
        cancel.load(Ordering::Relaxed),
        vault_id,
        embedded,
        elapsed.as_millis() as u64,
    ) {
        record_embed_attempt(app_handle, vault_id, scope);
        let _ = app_handle.emit("embedding_progress", event);
    }
}

/// The notes a pass still has to embed: cached, eligible under `scope`, and with
/// no stored vector. Model-free by design, so a pass can ask before deciding
/// whether the encoder is needed at all.
pub(crate) fn notes_pending_embedding(
    conn: &Connection,
    notes_cache: &BTreeMap<String, IndexNoteMeta>,
    facts: &BTreeMap<String, NoteEmbedFacts>,
    note_embed_enabled: bool,
    scope: EmbeddingScope,
) -> Vec<String> {
    if !note_embed_enabled {
        return Vec::new();
    }
    let already_embedded = vector_db::get_embedded_paths(conn);
    notes_cache
        .keys()
        .filter(|path| {
            !already_embedded.contains(path.as_str())
                && facts
                    .get(path.as_str())
                    .is_some_and(|facts| note_embed_eligible(facts, scope))
        })
        .cloned()
        .collect()
}

/// Whether the block pass has a section or a file left to embed, so the caller can
/// answer that before loading the model. An unreadable table reports work pending, so
/// the pass surfaces its own error rather than being skipped silently.
pub(crate) fn block_embed_work_pending(
    conn: &Connection,
    facts: &BTreeMap<String, NoteEmbedFacts>,
    scope: EmbeddingScope,
) -> bool {
    match search_db::units_without_vectors(conn, facts, scope) {
        Ok(missing) => missing.iter().any(|(path, ids)| {
            search_db::indexed_units(conn, path).iter().any(|unit| ids.contains(&unit.heading_id))
        }),
        Err(_) => true,
    }
}

pub(crate) fn sweep_stale_embeddings(
    conn: &Connection,
    note_index: &dyn ResidentGraph,
    block_index: &dyn ResidentGraph,
    vault_id: &str,
    scope: EmbeddingScope,
) -> Result<BTreeMap<String, NoteEmbedFacts>, String> {
    let facts = search_db::note_embed_facts(conn)?;
    let swept = sweep_stale_note_vectors(conn, note_index, &facts, scope);
    if swept > 0 {
        log::info!("embed_batch: swept {swept} stale note vectors for {vault_id}");
    }
    let swept_blocks = sweep_orphan_block_vectors(conn, block_index, &facts);
    if swept_blocks > 0 {
        log::info!("embed_batch: swept block vectors of {swept_blocks} orphaned paths for {vault_id}");
    }
    let swept_files = sweep_out_of_scope_full_texts(conn, block_index, &facts, scope)?;
    if swept_files > 0 {
        log::info!("embed_batch: swept block vectors of {swept_files} files out of scope for {vault_id}");
    }
    Ok(facts)
}

fn handle_embed_batch(
    conn: &Connection,
    _vault_root: &Path,
    cancel: &Arc<AtomicBool>,
    app_handle: &AppHandle,
    vault_id: &str,
    notes_cache: &mut BTreeMap<String, IndexNoteMeta>,
    clear_first: bool,
    note_index: &GraphSlot,
    block_index: &GraphSlot,
    rx: &Receiver<DbCommand>,
) -> LoopAction {
    // Embedding pipeline for a vault. Runs in two ordered phases:
    //
    // 1. Block embedding (run_block_embed_pass): embeds each section that has text, and
    //    the full text of each file that has no sections, into block_embeddings.
    //    Must complete before phase 2. (ref: DL-006)
    //
    // 2. Note composition: derives note_embeddings by mean-pooling block vectors for
    //    each note, then L2-normalizing. No separate full-body embed pass; composition
    //    from blocks covers all sections without truncation. Notes with zero block
    //    embeddings fall back to a direct embed of the FTS body; a blank body is skipped. (ref: DL-003, DL-005)
    //
    // Both phases are gated by global feature flags (embedding_block_enabled,
    // embedding_note_enabled), checked before get_or_init so a disabled
    // setting never loads (or downloads) the model.
    let started = Instant::now();
    let embedding_state = app_handle.state::<EmbeddingServiceState>();
    let cache_dir = resolve_embedding_cache_dir(app_handle);
    let short_id = resolve_embedding_model_id(app_handle);

    // Resolved before the flags and the model: every exit below reports the scope
    // this attempt ran under, including one that never got past a model that
    // would not load.
    let scope = resolve_embedding_scope(app_handle, vault_id);

    reconcile_model_version(conn, &short_id, note_index, block_index);

    let (note_embed_enabled, block_embed_enabled) = resolve_embedding_flags(app_handle);
    if !embedding_work_enabled(note_embed_enabled, block_embed_enabled) {
        log::info!("embed_batch: both note and block embedding disabled for {vault_id}");
        record_embed_attempt(app_handle, vault_id, scope);
        return LoopAction::Continue;
    }

    // What this pass would do is decided before the model is touched: the
    // encoder is a synchronous cold load, and an up-to-date vault must not pay
    // it to find out it has nothing to embed. The sweep belongs on this side
    // too — it is pure SQL, and a pass that ends early still owes the resident
    // index its stale rows dropped. (ref: R1)
    let fail_pass = |error: String| {
        log::warn!("embed_batch for {vault_id}: {error}");
        record_embed_attempt(app_handle, vault_id, scope);
        let _ = app_handle.emit(
            "embedding_progress",
            EmbeddingProgressEvent::Failed {
                vault_id: vault_id.to_string(),
                error,
            },
        );
    };
    let facts = match sweep_stale_embeddings(conn, note_index, block_index, vault_id, scope) {
        Ok(facts) => facts,
        Err(e) => {
            fail_pass(format!("Cannot read note metadata before embedding cleanup: {e}"));
            return LoopAction::Continue;
        }
    };
    let notes_needing_embedding =
        notes_pending_embedding(conn, notes_cache, &facts, note_embed_enabled, scope);

    // `clear_first` wipes every stored vector below: it is a user-triggered full
    // rebuild, so the plan above describes a state it is about to destroy and
    // must not be what it returns early on.
    if !clear_first
        && notes_needing_embedding.is_empty()
        && !(block_embed_enabled && block_embed_work_pending(conn, &facts, scope))
    {
        log::info!("embed_batch: nothing to embed for {vault_id}; model not loaded");
        finish_embed_pass(app_handle, vault_id, scope, cancel, 0, started.elapsed());
        return LoopAction::Continue;
    }

    let model = match embedding_state.get_or_init(
        cache_dir,
        &short_id,
        app_handle,
        ModelLoadNotify::Silent,
    ) {
        Ok(m) => m,
        Err(e) => {
            fail_pass(format!("Embedding model unavailable: {e}"));
            return LoopAction::Continue;
        }
    };

    if clear_first {
        if let Err(e) = vector_db::clear_all_embeddings(conn) {
            log::warn!("embed_batch: clear failed: {e}");
        }
        update_if_resident(note_index, |ni| ni.clear());
        update_if_resident(block_index, |bi| bi.clear());
    }

    // A save that arrived while this pass held `init_lock` skipped embedding
    // and invalidated its rows. Apply it now, with the model resident so it
    // embeds inline, before the facts/section snapshot is taken.
    let mut deferred: Vec<DbCommand> = Vec::new();
    drain_pending_commands(conn, rx, notes_cache, note_index, block_index, &mut deferred);

    // Re-planned after the drain: the saves applied above (and `clear_first`'s
    // wipe) moved the work on, and the pass must run against the rows as they
    // are now rather than against the state the pre-load gate saw.
    let facts = match search_db::note_embed_facts(conn) {
        Ok(facts) => facts,
        Err(e) => {
            fail_pass(format!("Cannot replan embedding after pending writes: {e}"));
            return dispatch_deferred(conn, deferred, notes_cache, rx, note_index, block_index);
        }
    };
    let notes_needing_embedding =
        notes_pending_embedding(conn, notes_cache, &facts, note_embed_enabled, scope);

    let total = notes_needing_embedding.len();
    let pass_start = Instant::now();

    if total > 0 {
        let _ = app_handle.emit(
            "embedding_progress",
            EmbeddingProgressEvent::Started {
                vault_id: vault_id.to_string(),
                total,
            },
        );
    }

    if block_embed_enabled {
        run_block_embed_pass(BlockEmbedPass {
            conn,
            cancel,
            encoder: model.as_ref(),
            vault_id,
            facts: &facts,
            scope,
            note_index,
            block_index,
            emit: &|event| {
                let _ = app_handle.emit("embedding_progress", event);
            },
            between_batches: &mut |batch_time| {
                // Yield CPU to the foreground without halving indexing throughput:
                // the worker already runs at background QoS, so a short fraction of
                // the batch time is enough to stay responsive.
                std::thread::sleep(Duration::from_millis(yield_sleep_ms(batch_time)));
                drain_pending_commands(
                    conn, rx, notes_cache, note_index, block_index, &mut deferred,
                );
            },
            changes: 0,
            embedded: 0,
        });
    }

    // The block pass drops the vector of each note whose sections it stored, so the
    // plan from before it is not complete.
    let notes_needing_embedding =
        notes_pending_embedding(conn, notes_cache, &facts, note_embed_enabled, scope);
    let total = notes_needing_embedding.len();

    let mut embedded = 0usize;
    if note_embed_enabled {
        // Batch size for progress emission and deferred-command draining.
        let progress_batch: usize = if cfg!(debug_assertions) { 5 } else { 16 };
        if block_embed_enabled {
            // Bulk-fetch all block embeddings in one query, then compose per note. (N+1 avoided)
            let path_refs: Vec<&str> = notes_needing_embedding.iter().map(|s| s.as_str()).collect();
            let all_block_vecs = vector_db::get_block_embeddings_for_notes(conn, &path_refs);

            // Pass 1: compose from block vectors, which is pure arithmetic.
            // Notes with none are only *collected* here — embedding them one at
            // a time is what made this loop slow, and holding their bodies would
            // materialise the whole fallback population in memory, so pass 2
            // re-reads each body from its own chunk. (ref: DL-005)
            let mut fallback: Vec<&str> = Vec::new();
            for chunk in notes_needing_embedding.chunks(progress_batch) {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                for path in chunk {
                    match all_block_vecs.get(path) {
                        Some(bvs) if !bvs.is_empty() => {
                            let vecs: Vec<Vec<f32>> = bvs.iter().map(|(_, v)| v.clone()).collect();
                            if store_note_embedding(
                                conn,
                                note_index,
                                path,
                                vector_db::mean_pool_normalize(&vecs),
                            ) {
                                embedded += 1;
                            }
                        }
                        _ => fallback.push(path.as_str()),
                    }
                }
                let _ = app_handle.emit(
                    "embedding_progress",
                    EmbeddingProgressEvent::Progress {
                        vault_id: vault_id.to_string(),
                        embedded,
                        total,
                    },
                );
                drain_pending_commands(
                    conn,
                    rx,
                    notes_cache,
                    note_index,
                    block_index,
                    &mut deferred,
                );
            }

            // Pass 2: embed the fallback population in batches instead of one
            // note at a time. Progress cadence over these notes is the batch
            // width rather than `progress_batch`.
            for chunk in fallback.chunks(EMBED_BATCH_SIZE) {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                // `fallback` is a snapshot taken across the whole of pass 1, and
                // commands drained during it can have moved on underneath us in
                // two ways. A save may have embedded the note already — tested
                // against the note table itself, since block rows only prove a
                // *composition input* exists, not a vector. Or a delete may have
                // removed it, in which case re-embedding would resurrect it as
                // a ghost hit until the next restart reconciled it away.
                let mut already = 0usize;
                let pending: Vec<&str> = chunk
                    .iter()
                    .copied()
                    .filter(|path| {
                        if !notes_cache.contains_key(*path) {
                            return false;
                        }
                        if vector_db::has_embedding(conn, path) {
                            already += 1;
                            return false;
                        }
                        true
                    })
                    .collect();
                embedded += already;

                let batch_start = Instant::now();
                let pending: Vec<(&str, String)> = pending
                    .into_iter()
                    .filter_map(|path| embed_text_for_note(conn, path).map(|text| (path, text)))
                    .filter(|(_, text)| !embeddings::is_unusable_content(text))
                    .collect();
                if !pending.is_empty() {
                    let text_refs: Vec<&str> = pending.iter().map(|(_, t)| t.as_str()).collect();
                    // Per-note error semantics have to survive batching: these
                    // notes' rows were already invalidated, so a whole batch
                    // lost to one bad text would stay unembedded.
                    let embedded_texts = embed_with_singles_fallback(&text_refs, |window| {
                        model.embed_documents(window, Some(cancel.as_ref()))
                    });
                    match embedded_texts {
                        Ok(vectors) => {
                            for ((path, text), vector) in pending.iter().zip(vectors) {
                                if let Some(vector) = vector {
                                    if store_note_embedding(conn, note_index, path, vector) {
                                        embedded += 1;
                                    } else {
                                        embeddings::mark_unusable_content(text);
                                    }
                                }
                            }
                        }
                        Err(e) => {
                            log::info!("embed_batch: {e}");
                            break;
                        }
                    }
                }

                let _ = app_handle.emit(
                    "embedding_progress",
                    EmbeddingProgressEvent::Progress {
                        vault_id: vault_id.to_string(),
                        embedded,
                        total,
                    },
                );
                let sleep_ms = yield_sleep_ms(batch_start.elapsed());
                std::thread::sleep(std::time::Duration::from_millis(sleep_ms));
                drain_pending_commands(
                    conn,
                    rx,
                    notes_cache,
                    note_index,
                    block_index,
                    &mut deferred,
                );
            }
        } else {
            // block embed disabled: fall back to direct batch embed on FTS bodies. (ref: DL-002)
            for chunk in notes_needing_embedding.chunks(EMBED_BATCH_SIZE) {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                let pending: Vec<(&str, String)> = chunk
                    .iter()
                    .filter_map(|path| {
                        embed_text_for_note(conn, path).map(|text| (path.as_str(), text))
                    })
                    .filter(|(_, text)| !embeddings::is_unusable_content(text))
                    .collect();
                let batch_start = Instant::now();
                if !pending.is_empty() {
                    let text_refs: Vec<&str> = pending.iter().map(|(_, t)| t.as_str()).collect();
                    let embedded_texts = embed_with_singles_fallback(&text_refs, |window| {
                        model.embed_documents(window, Some(cancel.as_ref()))
                    });
                    match embedded_texts {
                        Ok(vectors) => {
                            for ((path, text), vector) in pending.iter().zip(vectors) {
                                if let Some(vector) = vector {
                                    if store_note_embedding(conn, note_index, path, vector) {
                                        embedded += 1;
                                    } else {
                                        embeddings::mark_unusable_content(text);
                                    }
                                }
                            }
                        }
                        Err(e) => {
                            log::info!("embed_batch: {e}");
                            break;
                        }
                    }
                }
                let _ = app_handle.emit(
                    "embedding_progress",
                    EmbeddingProgressEvent::Progress {
                        vault_id: vault_id.to_string(),
                        embedded,
                        total,
                    },
                );
                // Yield CPU to the foreground without halving indexing throughput:
                // the worker already runs at background QoS, so a short fraction of
                // the batch time is enough to stay responsive. (was: full batch time)
                let sleep_ms = yield_sleep_ms(batch_start.elapsed());
                std::thread::sleep(std::time::Duration::from_millis(sleep_ms));
                drain_pending_commands(
                    conn,
                    rx,
                    notes_cache,
                    note_index,
                    block_index,
                    &mut deferred,
                );
            }
        }
    }

    // One exit for every path, including the one where no note needs embedding:
    // that path used to return early without a terminal event, leaving the
    // "Embedding sections" indicator spinning and `wait_for_embedding_run`
    // unresolved for the rest of the session. The embedded count reflects notes
    // written to note_embeddings, not raw model invocations. (ref: DL-003)
    finish_embed_pass(app_handle, vault_id, scope, cancel, embedded, pass_start.elapsed());

    dispatch_deferred(conn, deferred, notes_cache, rx, note_index, block_index)
}

fn dispatch_deferred(
    conn: &Connection,
    deferred: Vec<DbCommand>,
    notes_cache: &mut BTreeMap<String, IndexNoteMeta>,
    rx: &Receiver<DbCommand>,
    note_index: &GraphSlot,
    block_index: &GraphSlot,
) -> LoopAction {
    // A deferred Shutdown must reach the writer loop, or it blocks on the
    // channel until the exit join times out and the dump is lost.
    for cmd in deferred {
        if matches!(
            dispatch_command(conn, cmd, notes_cache, rx, note_index, block_index),
            LoopAction::Break
        ) {
            return LoopAction::Break;
        }
    }
    LoopAction::Continue
}

/// The encoder calls of the bulk pass. A seam for the same reason as [`SaveEncoder`].
pub(crate) trait WindowEncoder {
    fn split(&self, text: &str) -> Vec<String>;
    fn encode(&self, windows: &[&str], cancel: &AtomicBool) -> Result<Vec<Vec<f32>>, String>;
}

impl WindowEncoder for EmbeddingService {
    fn split(&self, text: &str) -> Vec<String> {
        self.split_to_token_budget(text)
    }

    fn encode(&self, windows: &[&str], cancel: &AtomicBool) -> Result<Vec<Vec<f32>>, String> {
        self.embed_documents(windows, Some(cancel))
    }
}

struct PendingUnit {
    path: String,
    unit: search_db::EmbeddableSection,
    /// `BlockEmbedPass::changes` when the text was read.
    read_at: u64,
}

pub(crate) struct BlockEmbedPass<'a> {
    pub conn: &'a Connection,
    pub cancel: &'a AtomicBool,
    pub encoder: &'a dyn WindowEncoder,
    pub vault_id: &'a str,
    pub facts: &'a BTreeMap<String, NoteEmbedFacts>,
    pub scope: EmbeddingScope,
    pub note_index: &'a dyn ResidentGraph,
    pub block_index: &'a dyn ResidentGraph,
    pub emit: &'a dyn Fn(EmbeddingProgressEvent),
    /// Runs after each encoder batch with the time that it took. Saves that waited
    /// for the writer thread are applied here.
    pub between_batches: &'a mut dyn FnMut(Duration),
    /// How many times `between_batches` changed the database.
    pub changes: u64,
    pub embedded: usize,
}

impl BlockEmbedPass<'_> {
    fn yield_after_batch(&mut self, batch_time: Duration) {
        let before = self.conn.total_changes();
        (self.between_batches)(batch_time);
        if self.conn.total_changes() != before {
            self.changes += 1;
        }
    }

    /// `None` when the windows have no vectors, because the pass was cancelled or the
    /// encoder failed.
    fn encode_windows(&mut self, windows: &[String]) -> Option<Vec<Vec<f32>>> {
        let mut vectors = Vec::with_capacity(windows.len());
        for batch in windows.chunks(EMBED_BATCH_SIZE) {
            if self.cancel.load(Ordering::Relaxed) {
                return None;
            }
            let started = Instant::now();
            let batch: Vec<&str> = batch.iter().map(String::as_str).collect();
            match self.encoder.encode(&batch, self.cancel) {
                Ok(encoded) if encoded.len() == batch.len() => vectors.extend(encoded),
                Ok(encoded) => {
                    log::warn!(
                        "block_embed: {} vectors for {} windows",
                        encoded.len(),
                        batch.len()
                    );
                    return None;
                }
                Err(e) if is_cancellation(&e) => {
                    log::info!("block_embed: cancelled");
                    return None;
                }
                Err(e) => {
                    log::warn!("block_embed: batch embedding failed: {e}");
                    return None;
                }
            }
            self.yield_after_batch(started.elapsed());
        }
        Some(vectors)
    }

    /// Embeds and stores the buffer. A long unit takes many batches, and a save between
    /// two of them can change its text.
    fn flush(&mut self, pending: &mut Vec<PendingUnit>) {
        let pending = std::mem::take(pending);
        if self.cancel.load(Ordering::Relaxed) {
            return;
        }
        let windows: Vec<Vec<String>> =
            pending.iter().map(|p| self.encoder.split(&p.unit.text)).collect();
        let Some(vectors) = self.encode_windows(&windows.concat()) else {
            return;
        };
        let mut vectors = vectors.into_iter();
        let mut stored = 0usize;
        // Counted, not logged per section: a systematically bad batch refuses every
        // row, and one line per section buries the fact that the whole batch failed
        // under thousands of identical ones.
        let mut refused: Option<(String, String)> = None;
        for (unit, windows) in pending.iter().zip(&windows) {
            let vectors: Vec<Vec<f32>> = vectors.by_ref().take(windows.len()).collect();
            if !self.is_current(unit) {
                continue;
            }
            match self.store(unit, &vectors) {
                Ok(()) => stored += 1,
                Err(e) => {
                    embeddings::mark_unusable_content(&unit.unit.text);
                    refused = Some((format!("{}#{}", unit.path, unit.unit.heading_id), e));
                }
            }
        }
        if let Some((key, error)) = refused {
            log::warn!(
                "block_embed: stored {stored}/{} sections (e.g. {key}: {error})",
                pending.len(),
            );
        }
        // Counts complete sections written, not vectors returned: the ingest guard can
        // refuse a degenerate one, and a section counted but not stored is retried by
        // every later pass.
        self.embedded += stored;
    }

    fn is_current(&self, pending: &PendingUnit) -> bool {
        pending.read_at == self.changes
            || search_db::indexed_units(self.conn, &pending.path).iter().any(|unit| {
                unit.heading_id == pending.unit.heading_id && unit.hash == pending.unit.hash
            })
    }

    /// The note vector is made from the section vectors, so a new section vector makes
    /// it stale. The composition after this pass makes it again.
    fn store(&self, pending: &PendingUnit, vectors: &[Vec<f32>]) -> Result<(), String> {
        let PendingUnit { path, unit, .. } = pending;
        vector_db::upsert_block_embeddings(
            self.conn, path, &unit.heading_id, vectors, &unit.hash,
        )?;
        update_if_resident(self.block_index, |bi| {
            publish_section_windows(bi, path, &unit.heading_id, vectors)
        });
        vector_db::remove_embedding(self.conn, path)?;
        update_if_resident(self.note_index, |ni| ni.remove(path));
        Ok(())
    }
}

/// Each flush stores complete sections, so a pass that stops loses the sections of one
/// flush at most, and the next pass embeds only what has no vector.
pub(crate) fn run_block_embed_pass(mut pass: BlockEmbedPass) {
    let vault_id = pass.vault_id.to_string();
    let missing = match search_db::units_without_vectors(pass.conn, pass.facts, pass.scope) {
        Ok(missing) if missing.is_empty() => return,
        Ok(missing) => missing,
        Err(e) => {
            log::warn!("block_embed: failed to get sections for {vault_id}: {e}");
            return;
        }
    };
    let total = missing.values().map(Vec::len).sum();
    log::info!("block_embed: {total} sections to embed for {vault_id}");
    (pass.emit)(EmbeddingProgressEvent::BlockStarted { vault_id: vault_id.clone(), total });

    // Units stream into `pending` and flush at the batch width rather than one path at
    // a time: a path often has only a few, so a flush for each would run many narrow
    // encoder batches. The body of a path is dropped before the next one is read.
    let mut pending: Vec<PendingUnit> = Vec::new();
    let mut pending_windows = 0usize;
    for (path, ids) in &missing {
        let read_at = pass.changes;
        let units = search_db::indexed_units(pass.conn, path);
        for unit in units.into_iter().filter(|unit| ids.contains(&unit.heading_id)) {
            if embeddings::is_unusable_content(&unit.text) {
                continue;
            }
            pending_windows += estimated_chunk_count(&unit.text);
            pending.push(PendingUnit { path: path.clone(), unit, read_at });
            if pending_windows >= EMBED_BATCH_SIZE {
                pass.flush(&mut pending);
                pending_windows = 0;
                (pass.emit)(EmbeddingProgressEvent::BlockProgress {
                    vault_id: vault_id.clone(),
                    embedded: pass.embedded,
                    total,
                });
            }
        }
        if pass.cancel.load(Ordering::Relaxed) {
            break;
        }
    }
    pass.flush(&mut pending);

    if pass.embedded > 0 {
        log::info!("block_embed: embedded {} sections for {vault_id}", pass.embedded);
    }
    (pass.emit)(EmbeddingProgressEvent::BlockCompleted { vault_id, embedded: pass.embedded });
}

pub(crate) fn resolve_embedding_cache_dir(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| PathBuf::from(".cache"))
        .join("models");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub(crate) fn with_read_conn<F, T>(app: &AppHandle, vault_id: &str, f: F) -> Result<T, String>
where
    F: FnOnce(&Connection) -> Result<T, String>,
{
    let (read_conn, _) = read_handles(app, vault_id)?;
    let conn = read_conn.lock().map_err(|e| e.to_string())?;
    f(&conn)
}

fn with_index<T>(
    app: &AppHandle,
    vault_id: &str,
    kind: GraphKind,
    f: impl FnOnce(&VectorIndex) -> T,
) -> Result<T, String> {
    let (_, graphs) = read_handles(app, vault_id)?;
    let index = graphs.acquire(kind)?;
    let idx = index.read().map_err(|e| e.to_string())?;
    Ok(f(&idx))
}

pub(crate) fn read_handles(
    app: &AppHandle,
    vault_id: &str,
) -> Result<(Arc<Mutex<Connection>>, Arc<GraphCache>), String> {
    ensure_worker(app, vault_id)?;
    let state = app.state::<SearchDbState>();
    let map = state.workers.lock().map_err(|e| e.to_string())?;
    let worker = map.get(vault_id).ok_or("vault worker not found")?;
    Ok((worker.read_conn.clone(), worker.graphs.clone()))
}

fn write_sender(app: &AppHandle, vault_id: &str) -> Result<Sender<DbCommand>, String> {
    ensure_worker(app, vault_id)?;
    let state = app.state::<SearchDbState>();
    let map = state.workers.lock().map_err(|e| e.to_string())?;
    let worker = map.get(vault_id).ok_or("vault worker not found")?;
    Ok(worker.write_tx.clone())
}

fn send_write(app: &AppHandle, vault_id: &str, cmd: DbCommand) -> Result<(), String> {
    write_sender(app, vault_id)?.send(cmd).map_err(|e| e.to_string())
}

fn send_write_reply<T>(
    app: &AppHandle,
    vault_id: &str,
    make_cmd: impl FnOnce(SyncSender<Result<T, String>>) -> DbCommand,
) -> Result<T, String> {
    let (reply_tx, reply_rx) = mpsc::sync_channel(1);
    let cmd = make_cmd(reply_tx);
    send_write(app, vault_id, cmd)?;
    reply_rx.recv().map_err(|e| e.to_string())?
}

fn send_write_blocking(
    app: &AppHandle,
    vault_id: &str,
    make_cmd: impl FnOnce(SyncSender<Result<(), String>>) -> DbCommand,
) -> Result<(), String> {
    send_write_reply(app, vault_id, make_cmd)
}

pub(crate) fn run_with_deadline<T: Send + 'static>(
    wait: Duration,
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(work());
    });
    rx.recv_timeout(wait)
        .map_err(|e| format!("no result after {} ms: {e}", wait.as_millis()))?
}

/// A model on disk loads well inside this. A first download does not, and it
/// continues after the wait ends.
const MODEL_LOAD_WAIT: Duration = Duration::from_secs(10);

fn wait_for_model(app: &AppHandle) -> Result<Arc<EmbeddingService>, String> {
    let is_load_deferred = app
        .state::<EmbeddingServiceState>()
        .failed_recently(&resolve_embedding_model_id(app));
    match query_model(app) {
        Ok(model) => return Ok(model),
        Err(reason) if is_load_deferred || reason == KeywordOnlyReason::EmbeddingsDisabled => {
            return Err(reason.to_string())
        }
        Err(_) => {}
    }
    let app = app.clone();
    run_with_deadline(MODEL_LOAD_WAIT, move || {
        app.state::<EmbeddingServiceState>().get_or_init(
            resolve_embedding_cache_dir(&app),
            &resolve_embedding_model_id(&app),
            &app,
            ModelLoadNotify::Emit,
        )
    })
}

/// Query-path model access: never blocks on a synchronous HF download. On a
/// cold cache the load is kicked off in the background and the query returns
/// an error, letting callers degrade to keyword-only for this request.
fn query_model(app: &AppHandle) -> Result<Arc<EmbeddingService>, KeywordOnlyReason> {
    let embedding_state = app.state::<EmbeddingServiceState>();
    let cache_dir = resolve_embedding_cache_dir(app);
    let short_id = resolve_embedding_model_id(app);
    if let Some(model) = embedding_state.try_get(&short_id) {
        return Ok(model);
    }
    let (note_enabled, block_enabled) = resolve_embedding_flags(app);
    if !embedding_work_enabled(note_enabled, block_enabled) {
        return Err(KeywordOnlyReason::EmbeddingsDisabled);
    }
    let reason = absent_model_reason(&embedding_state, &short_id);
    if !embedding_state.failed_recently(&short_id) {
        embedding_state.init_in_background(cache_dir, short_id, app);
    }
    Err(reason)
}

pub(crate) fn absent_model_reason<M: LoadableModel>(
    slot: &ModelSlot<M>,
    id: &str,
) -> KeywordOnlyReason {
    if slot.did_last_load_fail(id) {
        KeywordOnlyReason::ModelFailed
    } else {
        KeywordOnlyReason::ModelLoading
    }
}

fn get_worker_is_embedding(app: &AppHandle, vault_id: &str) -> Result<Arc<AtomicBool>, String> {
    let state = app.state::<SearchDbState>();
    let map = state.workers.lock().map_err(|e| e.to_string())?;
    let worker = map.get(vault_id).ok_or("vault worker not found")?;
    Ok(Arc::clone(&worker.is_embedding))
}

/// Records that an embedding attempt reached an end under `scope`: one bump of
/// the per-vault attempt counter, plus the scope tag readiness compares with the
/// scope it resolves now. A **cancelled** pass never gets here — it stopped
/// mid-work rather than finishing it, and its remaining notes are re-queued.
///
/// The counter is what marks an attempt as ended; `is_embedding == false` alone
/// cannot, since startup may not have queued one yet. `Release` pairs with the
/// `Acquire` load in `get_embedding_status_inner`, so a reader that sees the
/// bumped count also sees the tag written before it.
fn record_embed_attempt(app: &AppHandle, vault_id: &str, scope: EmbeddingScope) {
    let state = app.state::<SearchDbState>();
    let Ok(map) = state.workers.lock() else {
        log::warn!("embed attempt: worker map lock poisoned for {vault_id}");
        return;
    };
    let Some(worker) = map.get(vault_id) else {
        // The worker is gone: the vault was closed or the app is exiting, so
        // there is no status left to report completion to.
        return;
    };
    worker
        .embed_attempt_scope
        .store(embedding_scope_code(scope), Ordering::Relaxed);
    worker.embed_attempts.fetch_add(1, Ordering::Release);
}

fn fresh_worker_cancel_token(app: &AppHandle, vault_id: &str) -> Result<Arc<AtomicBool>, String> {
    let next_cancel = Arc::new(AtomicBool::new(false));
    ensure_worker(app, vault_id)?;
    let state = app.state::<SearchDbState>();
    let mut map = state.workers.lock().map_err(|e| e.to_string())?;
    let worker = map.get_mut(vault_id).ok_or("vault worker not found")?;
    worker.cancel = Arc::clone(&next_cancel);
    Ok(next_cancel)
}

fn replace_worker_cancel_token(app: &AppHandle, vault_id: &str) -> Result<Arc<AtomicBool>, String> {
    ensure_worker(app, vault_id)?;
    let state = app.state::<SearchDbState>();
    let mut map = state.workers.lock().map_err(|e| e.to_string())?;
    let worker = map.get_mut(vault_id).ok_or("vault worker not found")?;
    worker.cancel.store(true, Ordering::Relaxed);
    drop(map);
    fresh_worker_cancel_token(app, vault_id)
}

fn fresh_embed_cancel_token(app: &AppHandle, vault_id: &str) -> Result<Arc<AtomicBool>, String> {
    let next_cancel = Arc::new(AtomicBool::new(false));
    ensure_worker(app, vault_id)?;
    let state = app.state::<SearchDbState>();
    let mut map = state.workers.lock().map_err(|e| e.to_string())?;
    let worker = map.get_mut(vault_id).ok_or("vault worker not found")?;
    worker.embed_cancel = Arc::clone(&next_cancel);
    Ok(next_cancel)
}

/// Supersedes a running embedding pass: only `rebuild_embeddings` does this,
/// because it recomputes everything the running pass was working on.
fn replace_embed_cancel_token(app: &AppHandle, vault_id: &str) -> Result<Arc<AtomicBool>, String> {
    ensure_worker(app, vault_id)?;
    {
        let state = app.state::<SearchDbState>();
        let map = state.workers.lock().map_err(|e| e.to_string())?;
        let worker = map.get(vault_id).ok_or("vault worker not found")?;
        worker.embed_cancel.store(true, Ordering::Relaxed);
    }
    fresh_embed_cancel_token(app, vault_id)
}

fn enqueue_index_command(
    app: &AppHandle,
    vault_id: &str,
    make_cmd: impl FnOnce(PathBuf, Arc<AtomicBool>, AppHandle, String) -> DbCommand,
) -> Result<(), String> {
    let vault_root = storage::vault_path(app, vault_id)?;
    let cancel = replace_worker_cancel_token(app, vault_id)?;
    let cmd = make_cmd(vault_root, cancel, app.clone(), vault_id.to_string());
    send_write(app, vault_id, cmd)
}

#[tauri::command]
#[specta::specta]
pub async fn index_build(app: AppHandle, vault_id: String) -> Result<(), String> {
    crate::shared::blocking::blocking("index_build", move || index_build_inner(app, vault_id)).await
}

pub fn index_build_inner(app: AppHandle, vault_id: String) -> Result<(), String> {
    log::info!("Building index vault_id={}", vault_id);
    enqueue_index_command(
        &app,
        &vault_id,
        |vault_root, cancel, app_handle, vault_id| DbCommand::Sync {
            vault_root,
            cancel,
            app_handle,
            vault_id,
        },
    )
}

#[tauri::command]
#[specta::specta]
pub async fn index_sync_paths(
    app: AppHandle,
    vault_id: String,
    changed_paths: Vec<String>,
    removed_paths: Vec<String>,
) -> Result<(), String> {
    crate::shared::blocking::blocking("index_sync_paths", move || {
        index_sync_paths_inner(app, vault_id, changed_paths, removed_paths)
    })
    .await
}

pub fn index_sync_paths_inner(
    app: AppHandle,
    vault_id: String,
    changed_paths: Vec<String>,
    removed_paths: Vec<String>,
) -> Result<(), String> {
    log::info!(
        "Incremental sync vault_id={} changed={} removed={}",
        vault_id,
        changed_paths.len(),
        removed_paths.len()
    );
    let vault_root = storage::vault_path(&app, &vault_id)?;
    let cancel = replace_worker_cancel_token(&app, &vault_id)?;
    let cmd = DbCommand::SyncPaths {
        vault_root,
        cancel,
        app_handle: app.clone(),
        vault_id: vault_id.clone(),
        changed_paths,
        removed_paths,
    };
    send_write(&app, &vault_id, cmd)
}

#[tauri::command]
#[specta::specta]
pub async fn index_cancel(app: AppHandle, vault_id: String) -> Result<(), String> {
    crate::shared::blocking::blocking("index_cancel", move || index_cancel_inner(app, vault_id))
        .await
}

/// Stops *all* background work for a vault. Its one caller is the vault-switch
/// path, which is leaving this vault behind, so it cancels the embedding pass
/// too — the one place that still wants the breadth the shared token used to
/// give every index enqueue.
pub fn index_cancel_inner(app: AppHandle, vault_id: String) -> Result<(), String> {
    let (cancel, embed_cancel) = {
        ensure_worker(&app, &vault_id)?;
        let state = app.state::<SearchDbState>();
        let map = state.workers.lock().map_err(|e| e.to_string())?;
        let worker = map.get(&vault_id).ok_or("vault worker not found")?;
        (Arc::clone(&worker.cancel), Arc::clone(&worker.embed_cancel))
    };
    cancel.store(true, Ordering::Relaxed);
    embed_cancel.store(true, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn index_rebuild(app: AppHandle, vault_id: String) -> Result<(), String> {
    crate::shared::blocking::blocking("index_rebuild", move || index_rebuild_inner(app, vault_id))
        .await
}

pub fn index_rebuild_inner(app: AppHandle, vault_id: String) -> Result<(), String> {
    log::info!("Rebuilding index vault_id={}", vault_id);
    replace_damaged_index(&app, &vault_id)?;
    enqueue_index_command(
        &app,
        &vault_id,
        |vault_root, cancel, app_handle, vault_id| DbCommand::Rebuild {
            vault_root,
            cancel,
            app_handle,
            vault_id,
        },
    )
}

/// The worker map stays locked from the second check to the new file, so that no
/// worker opens the file in that time and a second call finds a healthy index.
fn replace_damaged_index(app: &AppHandle, vault_id: &str) -> Result<(), String> {
    let path = search_db::db_path(app, vault_id)?;
    if !search_db::is_damaged(&path) {
        return Ok(());
    }
    log::warn!("{}: the search index is damaged, making a new one", path.display());
    let state = app.state::<SearchDbState>();
    loop {
        shutdown_worker_internal(app, vault_id)?;
        let map = state.workers.lock().map_err(|e| e.to_string())?;
        if map.contains_key(vault_id) {
            continue;
        }
        if search_db::is_damaged(&path) {
            search_db::replace_damaged_db(&path)?;
        }
        return Ok(());
    }
}

#[tauri::command]
#[specta::specta]
pub async fn index_search(
    app: AppHandle,
    vault_id: String,
    query: SearchQueryInput,
    limit: Option<usize>,
    include_linked: Option<bool>,
) -> Result<Vec<SearchHit>, String> {
    crate::shared::blocking::blocking("index_search", move || {
        index_search_inner(app, vault_id, query, limit, include_linked)
    })
    .await
}

pub fn index_search_inner(
    app: AppHandle,
    vault_id: String,
    query: SearchQueryInput,
    limit: Option<usize>,
    include_linked: Option<bool>,
) -> Result<Vec<SearchHit>, String> {
    log::debug!("Searching index vault_id={} query={}", vault_id, query.text);
    let max = limit.unwrap_or(50);
    let include_linked = include_linked.unwrap_or(true);
    with_read_conn(&app, &vault_id, |conn| {
        hybrid::fts_search(conn, &query, max, include_linked)
    })
}

// Normalize FTS BM25 scores (negative; more negative = better) to positive,
// then merge in fuzzy suggestions only when FTS is sparse. Negation runs
// unconditionally — before the early return — so the exposed score has a
// consistent positive scale regardless of result count. `fetch_fuzzy` is lazy
// so the extra query only runs on the sparse path.
fn finalize_suggestions(
    mut fts_results: Vec<search_db::SuggestionHit>,
    fuzzy_threshold: usize,
    max: usize,
    fetch_fuzzy: impl FnOnce() -> Result<Vec<search_db::SuggestionHit>, String>,
) -> Result<Vec<search_db::SuggestionHit>, String> {
    for hit in &mut fts_results {
        hit.score = -hit.score;
    }
    if fts_results.len() >= fuzzy_threshold {
        return Ok(fts_results);
    }
    let fuzzy_results = fetch_fuzzy()?;
    let seen: std::collections::HashSet<String> =
        fts_results.iter().map(|h| h.note.path.clone()).collect();
    let mut merged = fts_results;
    for hit in fuzzy_results {
        if !seen.contains(&hit.note.path) {
            merged.push(hit);
        }
    }
    // Re-sort the full merged list so the best results float to the top
    // regardless of source. Both FTS (now positive) and skim scores use
    // higher = better after normalization.
    merged.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    merged.truncate(max);
    Ok(merged)
}

#[tauri::command]
#[specta::specta]
pub async fn index_suggest(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<search_db::SuggestionHit>, String> {
    crate::shared::blocking::blocking("index_suggest", move || {
        index_suggest_inner(app, vault_id, query, limit)
    })
    .await
}

pub fn index_suggest_inner(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<search_db::SuggestionHit>, String> {
    log::debug!(
        "Suggesting from index vault_id={} query={}",
        vault_id,
        query
    );
    let max = limit.unwrap_or(15);
    let fuzzy_threshold = 5;
    with_read_conn(&app, &vault_id, |conn| {
        let fts_results = search_db::suggest(conn, &query, max)?;
        finalize_suggestions(fts_results, fuzzy_threshold, max, || {
            search_db::fuzzy_suggest(conn, &query, max)
        })
    })
}

#[tauri::command]
#[specta::specta]
pub async fn index_suggest_planned(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<search_db::PlannedSuggestionHit>, String> {
    crate::shared::blocking::blocking("index_suggest_planned", move || {
        index_suggest_planned_inner(app, vault_id, query, limit)
    })
    .await
}

pub fn index_suggest_planned_inner(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<search_db::PlannedSuggestionHit>, String> {
    log::debug!(
        "Suggesting planned links from index vault_id={} query={}",
        vault_id,
        query
    );
    with_read_conn(&app, &vault_id, |conn| {
        search_db::suggest_planned(conn, &query, limit.unwrap_or(15))
    })
}

#[tauri::command]
#[specta::specta]
pub async fn index_list_note_paths_by_prefix(
    app: AppHandle,
    vault_id: String,
    prefix: String,
) -> Result<Vec<String>, String> {
    crate::shared::blocking::blocking("index_list_note_paths_by_prefix", move || {
        index_list_note_paths_by_prefix_inner(app, vault_id, prefix)
    })
    .await
}

pub fn index_list_note_paths_by_prefix_inner(
    app: AppHandle,
    vault_id: String,
    prefix: String,
) -> Result<Vec<String>, String> {
    with_read_conn(&app, &vault_id, |conn| {
        search_db::list_note_paths_by_prefix(conn, &prefix)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn index_upsert_note(
    app: AppHandle,
    vault_id: String,
    note_id: String,
) -> Result<(), String> {
    crate::shared::blocking::blocking("index_upsert_note", move || {
        index_upsert_note_inner(app, vault_id, note_id)
    })
    .await
}

pub fn index_upsert_note_inner(
    app: AppHandle,
    vault_id: String,
    note_id: String,
) -> Result<(), String> {
    let vault_root = storage::vault_path(&app, &vault_id)?;
    send_write_blocking(&app, &vault_id, |reply| DbCommand::UpsertNote {
        vault_root,
        vault_id: vault_id.clone(),
        note_id,
        app_handle: app.clone(),
        reply,
    })
}

/// The way of one note text into the index queue. Neither step waits for the index,
/// so a save can call `open` before the write and `queue` under the note lock. A
/// caller that does not wait for the reply can drop it: a failure goes to the log,
/// and the next mtime-diff sync repairs it. `metadata-changed` fires post-commit.
pub(crate) struct NoteTextIndex {
    sender: Option<Sender<DbCommand>>,
    app: AppHandle,
    vault_root: PathBuf,
    vault_id: String,
    note_id: String,
}

type IndexReply = SyncSender<Result<(), String>>;

impl NoteTextIndex {
    pub(crate) fn open(app: &AppHandle, vault_id: &str, note_id: &str) -> Result<Self, String> {
        Ok(Self {
            sender: app.state::<SearchDbState>().sender_if_open(vault_id),
            app: app.clone(),
            vault_root: storage::vault_path(app, vault_id)?,
            vault_id: vault_id.to_string(),
            note_id: note_id.to_string(),
        })
    }

    pub(crate) fn queue(
        mut self,
        markdown: String,
        mtime_ms: Option<i64>,
    ) -> Receiver<Result<(), String>> {
        let (reply, on_reply) = mpsc::sync_channel(1);
        let command = self.upsert(markdown, mtime_ms, reply.clone());
        if !is_sent(self.sender.take(), command) {
            std::thread::spawn(move || self.queue_when_open(reply));
        }
        on_reply
    }

    fn queue_when_open(self, reply: IndexReply) {
        let note_id = self.note_id.clone();
        let queued = write_sender(&self.app, &self.vault_id).and_then(|sender| {
            let abs = notes_service::safe_vault_abs(&self.vault_root, &self.note_id)?;
            queue_text_on_disk(&abs, |markdown, mtime_ms| {
                sender
                    .send(self.upsert(markdown, Some(mtime_ms), reply.clone()))
                    .map_err(|e| e.to_string())
            })
        });
        if let Err(e) = queued {
            log::warn!("{note_id}: saved, but not indexed: {e}");
            let _ = reply.send(Err(e));
        }
    }

    fn upsert(&self, markdown: String, mtime_ms: Option<i64>, reply: IndexReply) -> DbCommand {
        DbCommand::UpsertNoteWithContent {
            vault_root: self.vault_root.clone(),
            vault_id: self.vault_id.clone(),
            note_id: self.note_id.clone(),
            markdown,
            mtime_ms,
            app_handle: self.app.clone(),
            reply,
        }
    }
}

/// False also when the worker stopped after its queue was taken: a rebuild of the
/// index or a close of the vault can stop it while a note is written.
fn is_sent(sender: Option<Sender<DbCommand>>, command: DbCommand) -> bool {
    sender.is_some_and(|sender| sender.send(command).is_ok())
}

/// For a text that gets to the queue after its save. A later save can be in the queue
/// already, so the text comes from the disk again, under the note lock: the last text
/// in the queue is then always the text of the disk.
pub(crate) fn queue_text_on_disk<T>(
    abs: &Path,
    queue: impl FnOnce(String, i64) -> Result<T, String>,
) -> Result<T, String> {
    let _lock = lock_note(abs);
    let markdown = read_note_text(abs).map_err(|e| format!("{}: {e}", abs.display()))?;
    let (mtime_ms, _, _) = notes_service::file_meta(abs)?;
    queue(markdown, mtime_ms)
}

#[tauri::command]
#[specta::specta]
pub async fn index_remove_note(
    app: AppHandle,
    vault_id: String,
    note_id: String,
) -> Result<(), String> {
    crate::shared::blocking::blocking("index_remove_note", move || {
        index_remove_note_inner(app, vault_id, note_id)
    })
    .await
}

pub fn index_remove_note_inner(
    app: AppHandle,
    vault_id: String,
    note_id: String,
) -> Result<(), String> {
    send_write_blocking(&app, &vault_id, |reply| DbCommand::RemoveNote {
        note_id,
        reply,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn index_remove_notes(
    app: AppHandle,
    vault_id: String,
    note_ids: Vec<String>,
) -> Result<(), String> {
    crate::shared::blocking::blocking("index_remove_notes", move || {
        index_remove_notes_inner(app, vault_id, note_ids)
    })
    .await
}

pub fn index_remove_notes_inner(
    app: AppHandle,
    vault_id: String,
    note_ids: Vec<String>,
) -> Result<(), String> {
    send_write_blocking(&app, &vault_id, |reply| DbCommand::RemoveNotes {
        note_ids,
        reply,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn index_remove_notes_by_prefix(
    app: AppHandle,
    vault_id: String,
    prefix: String,
) -> Result<(), String> {
    crate::shared::blocking::blocking("index_remove_notes_by_prefix", move || {
        index_remove_notes_by_prefix_inner(app, vault_id, prefix)
    })
    .await
}

pub fn index_remove_notes_by_prefix_inner(
    app: AppHandle,
    vault_id: String,
    prefix: String,
) -> Result<(), String> {
    send_write_blocking(&app, &vault_id, |reply| DbCommand::RemoveNotesByPrefix {
        prefix,
        reply,
    })
}

pub fn linked_source_index(
    app: &AppHandle,
    vault_id: &str,
    source_name: &str,
    source_root: &str,
    file_path: &str,
    title: &str,
    body: &str,
    page_offsets: &[usize],
    file_type: &str,
    modified_at: u64,
    linked_meta: crate::features::search::model::LinkedSourceMeta,
) -> Result<(), String> {
    send_write_blocking(app, vault_id, |reply| DbCommand::UpsertLinkedContent {
        source_name: source_name.to_string(),
        source_root: source_root.to_string(),
        file_path: file_path.to_string(),
        title: title.to_string(),
        body: body.to_string(),
        page_offsets: page_offsets.to_vec(),
        file_type: file_type.to_string(),
        modified_at,
        linked_meta,
        reply,
    })
}

pub fn linked_source_remove(
    app: &AppHandle,
    vault_id: &str,
    source_name: &str,
    file_path: &str,
) -> Result<(), String> {
    send_write_blocking(app, vault_id, |reply| DbCommand::RemoveLinkedContent {
        source_name: source_name.to_string(),
        file_path: file_path.to_string(),
        reply,
    })
}

pub fn linked_source_clear(
    app: &AppHandle,
    vault_id: &str,
    source_name: &str,
) -> Result<(), String> {
    let prefix = format!("@linked/{source_name}/");
    send_write_blocking(app, vault_id, |reply| DbCommand::RemoveNotesByPrefix {
        prefix,
        reply,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn query_linked_notes_by_source(
    app: AppHandle,
    vault_id: String,
    source_name: String,
) -> Result<Vec<crate::features::search::model::LinkedNoteInfo>, String> {
    crate::shared::blocking::blocking("query_linked_notes_by_source", move || {
        query_linked_notes_by_source_inner(app, vault_id, source_name)
    })
    .await
}

pub fn query_linked_notes_by_source_inner(
    app: AppHandle,
    vault_id: String,
    source_name: String,
) -> Result<Vec<crate::features::search::model::LinkedNoteInfo>, String> {
    with_read_conn(&app, &vault_id, |conn| {
        search_db::query_linked_notes_by_source(conn, &source_name)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn count_linked_notes_by_source(
    app: AppHandle,
    vault_id: String,
    source_name: String,
) -> Result<usize, String> {
    crate::shared::blocking::blocking("count_linked_notes_by_source", move || {
        count_linked_notes_by_source_inner(app, vault_id, source_name)
    })
    .await
}

pub fn count_linked_notes_by_source_inner(
    app: AppHandle,
    vault_id: String,
    source_name: String,
) -> Result<usize, String> {
    with_read_conn(&app, &vault_id, |conn| {
        search_db::count_linked_notes_by_source(conn, &source_name)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn find_note_by_citekey(
    app: AppHandle,
    vault_id: String,
    citekey: String,
) -> Result<Option<crate::features::search::model::LinkedNoteInfo>, String> {
    crate::shared::blocking::blocking("find_note_by_citekey", move || {
        find_note_by_citekey_inner(app, vault_id, citekey)
    })
    .await
}

pub fn find_note_by_citekey_inner(
    app: AppHandle,
    vault_id: String,
    citekey: String,
) -> Result<Option<crate::features::search::model::LinkedNoteInfo>, String> {
    with_read_conn(&app, &vault_id, |conn| {
        search_db::find_note_by_citekey(conn, &citekey)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn search_linked_notes(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<crate::features::search::model::LinkedNoteInfo>, String> {
    crate::shared::blocking::blocking("search_linked_notes", move || {
        search_linked_notes_inner(app, vault_id, query, limit)
    })
    .await
}

pub fn search_linked_notes_inner(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<crate::features::search::model::LinkedNoteInfo>, String> {
    let limit = limit.unwrap_or(50);
    with_read_conn(&app, &vault_id, |conn| {
        search_db::search_linked_notes(conn, &query, limit)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn resolve_linked_note_file_path(
    app: AppHandle,
    vault_id: String,
    note_path: String,
) -> Result<Option<String>, String> {
    crate::shared::blocking::blocking("resolve_linked_note_file_path", move || {
        resolve_linked_note_file_path_inner(app, vault_id, note_path)
    })
    .await
}

pub fn resolve_linked_note_file_path_inner(
    app: AppHandle,
    vault_id: String,
    note_path: String,
) -> Result<Option<String>, String> {
    use tauri::Manager;
    let triple = with_read_conn(&app, &vault_id, |conn| {
        search_db::resolve_linked_note_file_path(conn, &note_path)
    })?;

    let triple = match triple {
        Some(t) => t,
        None => return Ok(None),
    };

    let (external_file_path, home_relative_path, vault_relative_path) = triple;

    let home_dir = app
        .path()
        .home_dir()
        .ok()
        .map(|p| p.to_string_lossy().into_owned());

    let vault_root = crate::shared::storage::vault_path(&app, &vault_id)
        .ok()
        .map(|p| p.to_string_lossy().into_owned());

    Ok(resolve_existing_linked_path(
        external_file_path,
        home_relative_path,
        vault_relative_path,
        home_dir.as_deref(),
        vault_root.as_deref(),
        |p| Path::new(p).exists(),
    ))
}

// Resolves a linked note's stored anchors to a concrete file path. The portable
// anchors (vault-relative, then home-relative) take priority over
// `external_file_path`, which is only a cache of the absolute path on the
// machine that indexed the file and may not exist elsewhere. Among the
// candidates we return the first one that actually exists on disk; if none
// exist we fall back to the most-portable candidate as a best guess so callers
// still surface a "file not found" rather than silently doing nothing.
fn resolve_existing_linked_path(
    external_file_path: Option<String>,
    home_relative_path: Option<String>,
    vault_relative_path: Option<String>,
    home_dir: Option<&str>,
    vault_root: Option<&str>,
    exists: impl Fn(&str) -> bool,
) -> Option<String> {
    let mut candidates: Vec<String> = Vec::new();

    if let (Some(vrp), Some(root)) = (&vault_relative_path, vault_root) {
        // An anchor like `../linked/x.pdf` must give a clean absolute path
        // rather than one containing `..` segments.
        let path = storage::lexically_normalize(&Path::new(root).join(vrp));
        candidates.push(path.to_string_lossy().into_owned());
    }
    if let (Some(hrp), Some(home)) = (&home_relative_path, home_dir) {
        if let Some(rest) = hrp.strip_prefix("~/") {
            candidates.push(format!("{}/{}", home.trim_end_matches('/'), rest));
        }
    }
    if let Some(ext) = external_file_path {
        candidates.push(ext);
    }

    candidates
        .iter()
        .find(|p| exists(p))
        .cloned()
        .or_else(|| candidates.into_iter().next())
}

#[tauri::command]
#[specta::specta]
pub async fn update_linked_note_metadata(
    app: AppHandle,
    vault_id: String,
    source_name: String,
    external_file_path: String,
    linked_meta: crate::features::search::model::LinkedSourceMeta,
) -> Result<bool, String> {
    crate::shared::blocking::blocking("update_linked_note_metadata", move || {
        update_linked_note_metadata_inner(
            app,
            vault_id,
            source_name,
            external_file_path,
            linked_meta,
        )
    })
    .await
}

pub fn update_linked_note_metadata_inner(
    app: AppHandle,
    vault_id: String,
    source_name: String,
    external_file_path: String,
    linked_meta: crate::features::search::model::LinkedSourceMeta,
) -> Result<bool, String> {
    send_write_reply(&app, &vault_id, |reply| DbCommand::UpdateLinkedMetadata {
        source_name,
        external_file_path,
        linked_meta,
        reply,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn index_rename_folder(
    app: AppHandle,
    vault_id: String,
    old_prefix: String,
    new_prefix: String,
) -> Result<usize, String> {
    crate::shared::blocking::blocking("index_rename_folder", move || {
        index_rename_folder_inner(app, vault_id, old_prefix, new_prefix)
    })
    .await
}

pub fn index_rename_folder_inner(
    app: AppHandle,
    vault_id: String,
    old_prefix: String,
    new_prefix: String,
) -> Result<usize, String> {
    send_write_reply(&app, &vault_id, |reply| DbCommand::RenamePaths {
        old_prefix,
        new_prefix,
        reply,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn index_rename_note(
    app: AppHandle,
    vault_id: String,
    old_path: String,
    new_path: String,
) -> Result<(), String> {
    crate::shared::blocking::blocking("index_rename_note", move || {
        index_rename_note_inner(app, vault_id, old_path, new_path)
    })
    .await
}

pub fn index_rename_note_inner(
    app: AppHandle,
    vault_id: String,
    old_path: String,
    new_path: String,
) -> Result<(), String> {
    send_write_blocking(&app, &vault_id, |reply| DbCommand::RenamePath {
        old_path,
        new_path,
        reply,
    })
}

#[tauri::command]
#[specta::specta]
pub async fn semantic_search(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SemanticSearchHit>, String> {
    crate::shared::blocking::blocking("semantic_search", move || {
        semantic_search_inner(app, vault_id, query, limit)
    })
    .await
}

pub fn semantic_search_inner(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SemanticSearchHit>, String> {
    let model = query_model(&app).map_err(|reason| reason.to_string())?;
    let query_vec = model.embed_query(&query)?;
    let limit = limit.unwrap_or(20);

    let hits = match usable_query_vector(query_vec, &query) {
        Some(query_vec) => with_index(&app, &vault_id, GraphKind::Notes, |idx| idx.search(&query_vec, limit))?,
        None => Vec::new(),
    };

    with_read_conn(&app, &vault_id, |conn| {
        let mut results = Vec::with_capacity(hits.len());
        for (path, distance) in &hits {
            if let Ok(Some(note)) = search_db::get_note_meta(conn, path) {
                results.push(SemanticSearchHit {
                    note,
                    distance: *distance,
                });
            }
        }
        Ok(results)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn find_similar_notes(
    app: AppHandle,
    vault_id: String,
    note_path: String,
    limit: Option<usize>,
    exclude_already_linked: Option<bool>,
    include_linked_sources: Option<bool>,
) -> Result<Vec<SemanticSearchHit>, String> {
    crate::shared::blocking::blocking("find_similar_notes", move || {
        find_similar_notes_inner(
            app,
            vault_id,
            note_path,
            limit,
            exclude_already_linked,
            include_linked_sources,
        )
    })
    .await
}

/// `exclude_already_linked` drops notes this one already wiki-links to (or from):
/// a suggestion you have acted on is not a suggestion. `include_linked_sources`
/// is the separate "Include Sources in Search" setting, and drops `@linked/`
/// reference sources. The two filters are unrelated — an earlier name of
/// `exclude_linked` for the first read like the second.
pub fn find_similar_notes_inner(
    app: AppHandle,
    vault_id: String,
    note_path: String,
    limit: Option<usize>,
    exclude_already_linked: Option<bool>,
    include_linked_sources: Option<bool>,
) -> Result<Vec<SemanticSearchHit>, String> {
    let limit = limit.unwrap_or(5);
    let exclude = exclude_already_linked.unwrap_or(false);
    let include_sources = include_linked_sources.unwrap_or(true);

    let extra = if exclude { 20 } else { 1 };
    let fetch_limit = if include_sources { limit + extra } else { limit + extra + 20 };
    let Some(hits) = with_index(&app, &vault_id, GraphKind::Notes, |idx| {
        idx.get_vector(&note_path).map(|query| idx.search(query, fetch_limit))
    })? else {
        return Ok(vec![]);
    };

    with_read_conn(&app, &vault_id, |conn| {
        let linked: std::collections::HashSet<String> = if exclude {
            let mut set = std::collections::HashSet::new();
            if let Ok(backlinks) = search_db::get_backlinks(conn, &note_path) {
                for n in backlinks {
                    set.insert(n.path.clone());
                }
            }
            if let Ok(outlinks) = search_db::get_outlinks(conn, &note_path) {
                for n in outlinks {
                    set.insert(n.path.clone());
                }
            }
            set
        } else {
            std::collections::HashSet::new()
        };

        let mut results = Vec::with_capacity(limit);
        for (path, distance) in &hits {
            if *path == note_path {
                continue;
            }
            if exclude && linked.contains(path.as_str()) {
                continue;
            }
            if !include_sources && search_db::is_linked_path(path) {
                continue;
            }
            if let Ok(Some(note)) = search_db::get_note_meta(conn, path) {
                results.push(SemanticSearchHit {
                    note,
                    distance: *distance,
                });
                if results.len() >= limit {
                    break;
                }
            }
        }
        Ok(results)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn find_similar_blocks(
    app: AppHandle,
    vault_id: String,
    note_path: String,
    heading_id: String,
    limit: Option<usize>,
) -> Result<Vec<BlockSearchHit>, String> {
    crate::shared::blocking::blocking("find_similar_blocks", move || {
        find_similar_blocks_inner(app, vault_id, note_path, heading_id, limit)
    })
    .await
}

pub fn find_similar_blocks_inner(
    app: AppHandle,
    vault_id: String,
    note_path: String,
    heading_id: String,
    limit: Option<usize>,
) -> Result<Vec<BlockSearchHit>, String> {
    let limit = limit.unwrap_or(10).min(50);

    with_index(&app, &vault_id, GraphKind::Blocks, |idx| {
        similar_blocks_indexed(idx, &note_path, &heading_id, limit)
    })
}

pub(crate) fn similar_blocks_indexed(
    idx: &VectorIndex,
    note_path: &str,
    heading_id: &str,
    limit: usize,
) -> Vec<BlockSearchHit> {
    if limit == 0 {
        return Vec::new();
    }
    let prefix = format!("{note_path}\0{heading_id}\0");
    let keys = idx.keys_with_prefix(&prefix);
    let mut fetch = limit.saturating_mul(3).max(1).min(idx.len());
    loop {
        let mut best: HashMap<(String, String), f32> = HashMap::new();
        let mut each_window_has_enough = true;
        for source in &keys {
            let mut seen = HashSet::new();
            let Some(vector) = idx.get_vector(source) else {
                continue;
            };
            for (key, distance) in idx.search(vector, fetch) {
                let Some((path, heading, _)) = vector_db::parse_block_window_key(&key) else {
                    continue;
                };
                if path == note_path && heading == heading_id {
                    continue;
                }
                seen.insert((path.to_string(), heading.to_string()));
                best.entry((path.to_string(), heading.to_string()))
                    .and_modify(|d| *d = d.min(distance))
                    .or_insert(distance);
            }
            each_window_has_enough &= seen.len() >= limit;
        }
        let mut hits: Vec<BlockSearchHit> = best
            .into_iter()
            .map(|((path, heading_id), distance)| BlockSearchHit { path, heading_id, distance })
            .collect();
        hits.sort_by(|a, b| {
            a.distance.total_cmp(&b.distance)
                .then_with(|| a.path.cmp(&b.path))
                .then_with(|| a.heading_id.cmp(&b.heading_id))
        });
        if each_window_has_enough || fetch >= idx.len() || keys.is_empty() {
            hits.truncate(limit);
            return hits;
        }
        fetch = fetch.saturating_mul(2).min(idx.len());
    }
}

const MISSING_LINK_DEFAULT_K: usize = 3;
const MISSING_LINK_MAX_K: usize = 20;
const MISSING_LINK_DEFAULT_MIN_SCORE: f32 = 0.6;
// Neighbours from the same note and from already-linked notes are filtered
// after the index search, so each block over-fetches to keep `k` fillable.
const MISSING_LINK_OVERFETCH: usize = 20;

#[tauri::command]
#[specta::specta]
pub async fn find_missing_links(
    app: AppHandle,
    vault_id: String,
    note_path: String,
    k: Option<usize>,
    min_score: Option<f32>,
) -> Result<Vec<MissingLinkHit>, String> {
    crate::shared::blocking::blocking("find_missing_links", move || {
        find_missing_links_inner(app, vault_id, note_path, k, min_score)
    })
    .await
}

/// Blocks of `note_path` whose nearest indexed neighbours live in notes that
/// neither link to nor are linked from `note_path`. One hit per target note,
/// best block pair wins; `min_score` is a cosine similarity, higher is stricter.
pub fn find_missing_links_inner(
    app: AppHandle,
    vault_id: String,
    note_path: String,
    k: Option<usize>,
    min_score: Option<f32>,
) -> Result<Vec<MissingLinkHit>, String> {
    let k = k.unwrap_or(MISSING_LINK_DEFAULT_K).min(MISSING_LINK_MAX_K);
    if k == 0 {
        return Ok(vec![]);
    }
    let min_score = min_score.unwrap_or(MISSING_LINK_DEFAULT_MIN_SCORE);

    let (linked, sections) = with_read_conn(&app, &vault_id, |conn| {
        let mut linked = HashSet::new();
        for note in search_db::get_backlinks(conn, &note_path)? {
            linked.insert(note.path);
        }
        for note in search_db::get_outlinks(conn, &note_path)? {
            linked.insert(note.path);
        }
        let sections = search_db::get_embeddable_sections_for_note(
            conn,
            &note_path,
            search_db::BLOCK_EMBED_MIN_WORDS,
            search_db::BLOCK_EMBED_MIN_LINES,
        )?;
        Ok((linked, sections))
    })?;

    with_index(&app, &vault_id, GraphKind::Blocks, |idx| {
        missing_links_indexed(idx, &note_path, &sections, &linked, k, min_score)
    })
}

pub(crate) fn missing_links_indexed(
    idx: &VectorIndex,
    note_path: &str,
    sections: &[(String, String, i64, i64)],
    linked: &HashSet<String>,
    k: usize,
    min_score: f32,
) -> Vec<MissingLinkHit> {
    let mut fetch = k.saturating_add(MISSING_LINK_OVERFETCH).min(idx.len());
    loop {
        let mut candidates = Vec::new();
        for (_, heading_id, start_line, end_line) in sections {
            for hit in similar_blocks_indexed(idx, note_path, heading_id, fetch) {
                if hit.heading_id == search_db::FULL_TEXT_ID {
                    continue;
                }
                candidates.push(MissingLinkCandidate {
                    source_heading_id: heading_id.clone(),
                    source_start_line: *start_line,
                    source_end_line: *end_line,
                    target_key: vector_db::block_window_key(&hit.path, &hit.heading_id, 0),
                    score: 1.0 - hit.distance,
                });
            }
        }
        let hits = select_missing_link_hits(candidates, note_path, linked, k, min_score);
        if hits.len() >= k || fetch >= idx.len() {
            return hits;
        }
        fetch = fetch.saturating_mul(2).min(idx.len());
    }
}

struct MissingLinkCandidate {
    source_heading_id: String,
    source_start_line: i64,
    source_end_line: i64,
    target_key: String,
    score: f32,
}

fn select_missing_link_hits(
    candidates: Vec<MissingLinkCandidate>,
    note_path: &str,
    linked: &HashSet<String>,
    k: usize,
    min_score: f32,
) -> Vec<MissingLinkHit> {
    let mut best_per_target: HashMap<String, MissingLinkHit> = HashMap::new();
    for candidate in candidates {
        let Some((target_path, _)) = candidate.target_key.split_once('\0') else {
            continue;
        };
        if target_path == note_path
            || linked.contains(target_path)
            || candidate.score < min_score
        {
            continue;
        }
        let beats_existing = best_per_target
            .get(target_path)
            .is_none_or(|existing| candidate.score > existing.score);
        if beats_existing {
            best_per_target.insert(
                target_path.to_string(),
                MissingLinkHit {
                    source_heading_id: candidate.source_heading_id,
                    source_start_line: candidate.source_start_line,
                    source_end_line: candidate.source_end_line,
                    target_path: target_path.to_string(),
                    score: candidate.score,
                },
            );
        }
    }

    let mut hits: Vec<MissingLinkHit> = best_per_target.into_values().collect();
    hits.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.target_path.cmp(&b.target_path))
    });
    hits.truncate(k);
    hits
}

#[tauri::command]
#[specta::specta]
pub async fn search_blocks(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
    date_range: Option<DateRange>,
    scope: Option<ScopeFilter>,
    include_linked: Option<bool>,
) -> Result<Vec<BlockSectionHit>, String> {
    crate::shared::blocking::blocking("search_blocks", move || {
        search_blocks_inner(app, vault_id, query, limit, date_range, scope, include_linked)
    })
    .await
}

pub fn search_blocks_inner(
    app: AppHandle,
    vault_id: String,
    query: String,
    limit: Option<usize>,
    date_range: Option<DateRange>,
    scope: Option<ScopeFilter>,
    include_linked: Option<bool>,
) -> Result<Vec<BlockSectionHit>, String> {
    if limit == Some(0) || query.trim().is_empty() {
        return Ok(Vec::new());
    }
    // An explicit passage request has no lexical fallback. Wait on its
    // blocking task without holding a graph or the shared SQLite reader.
    let model = wait_for_model(&app)?;
    let query_vec = model.embed_query(&query)?;
    let Some(query_vec) = usable_query_vector(query_vec, &query) else {
        return Ok(Vec::new());
    };
    let (read_conn, graphs) = read_handles(&app, &vault_id)?;
    let blocks = graphs.acquire(GraphKind::Blocks)?;
    let conn = read_conn.lock().map_err(|e| e.to_string())?;
    let idx = blocks.read().map_err(|e| e.to_string())?;
    let candidates = search_blocks_indexed(
        &conn,
        &idx,
        &query_vec,
        limit.unwrap_or(15),
        date_range.map(|d| (d.start_ms, d.end_ms)),
        scope.as_ref(),
        include_linked.unwrap_or(true),
    )?;
    drop((idx, conn));
    Ok(candidates.into_hits(|text| model.window_spans(text)))
}

pub(crate) fn search_blocks_indexed(
    conn: &Connection,
    idx: &VectorIndex,
    query: &[f32],
    limit: usize,
    date_range: Option<(i64, i64)>,
    scope: Option<&ScopeFilter>,
    include_linked: bool,
) -> Result<BlockCandidates, String> {
    if limit == 0 {
        return BlockCandidates::read(conn, idx, Vec::new());
    }
    let allowed = hybrid::resolve_allowed_paths(conn, date_range, scope, None)?;
    let scoped_keys: Option<Vec<&str>> = allowed.as_ref().map(|paths| idx.keys().filter(|key| {
        vector_db::parse_block_window_key(key).is_some_and(|(path, _, _)| paths.contains(path))
    }).collect());
    let exact_keys = scoped_keys.as_ref().filter(|keys| keys.len() <= hybrid::FILTERED_EXACT_MAX);
    let available = exact_keys.map_or(idx.len(), |keys| keys.len());
    let mut fetch = limit.saturating_mul(3).min(available);
    loop {
        let raw = match exact_keys {
            Some(keys) => idx.search_within(query, keys.iter().copied(), fetch),
            None => idx.search(query, fetch),
        };
        let mut seen = HashSet::new();
        let mut results = Vec::with_capacity(limit);
        for (key, distance) in raw {
            let Some((path, heading_id, window_index)) = vector_db::parse_block_window_key(&key) else {
                continue;
            };
            if !include_linked && search_db::is_linked_path(path) {
                continue;
            }
            if !seen.insert((path.to_string(), heading_id.to_string())) {
                continue;
            }
            if scope.is_some_and(|sf| sf.is_active() && !sf.matches(path)) {
                continue;
            }
            let Some(note) = search_db::get_note_meta(conn, path)? else {
                continue;
            };
            // `BlockCandidates` reads the text of the file, which gives its last line.
            let section = if heading_id == search_db::FULL_TEXT_ID {
                Some((note.title.clone(), 0, 0))
            } else {
                search_db::get_section(conn, path, heading_id)?
            };
            let Some((heading, start_line, end_line)) = section else {
                continue;
            };
            if date_range.is_some_and(|(start, end)| note.mtime_ms < start || note.mtime_ms >= end) {
                continue;
            }
            let hit = BlockSectionHit {
                note,
                heading_id: heading_id.to_string(),
                heading,
                start_line: start_line as u32,
                end_line: end_line as u32,
                matched_lines: None,
                distance,
            };
            results.push((hit, window_index));
            if results.len() == limit {
                break;
            }
        }
        if results.len() >= limit || fetch >= available {
            return BlockCandidates::read(conn, idx, results);
        }
        fetch = fetch.saturating_mul(2).min(available);
    }
}

#[tauri::command]
#[specta::specta]
pub async fn semantic_search_batch(
    app: AppHandle,
    vault_id: String,
    paths: Vec<String>,
    limit: usize,
    distance_threshold: f32,
) -> Result<Vec<BatchSemanticEdge>, String> {
    // The O(paths²) KNN would stall the main thread as a sync command
    let (read_conn, graphs) = read_handles(&app, &vault_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let ni = graphs.acquire(GraphKind::Notes)?;
        let linked_sets = {
            let conn = read_conn.lock().map_err(|e| e.to_string())?;
            search_db::get_linked_paths_batch(&conn, &paths)?
        };
        let idx = ni.read().map_err(|e| e.to_string())?;
        let edges = vector_db::knn_search_batch_indexed(
            &idx,
            &paths,
            limit,
            distance_threshold,
            &linked_sets,
        );
        Ok(edges
            .into_iter()
            .map(|(source, target, distance)| BatchSemanticEdge {
                source,
                target,
                distance,
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[specta::specta]
pub async fn hybrid_search(
    app: AppHandle,
    vault_id: String,
    query: SearchQueryInput,
    limit: Option<usize>,
    date_range: Option<DateRange>,
    include_linked: Option<bool>,
    scope: Option<ScopeFilter>,
    rerank: Option<bool>,
) -> Result<HybridSearchResponse, String> {
    let limit = limit.unwrap_or(20);
    let rerank = rerank.unwrap_or(false);
    let date_range = date_range.map(|d| (d.start_ms, d.end_ms));
    let include_linked = include_linked.unwrap_or(true);

    tauri::async_runtime::spawn_blocking(move || {
        run_hybrid_search(
            &app,
            &vault_id,
            &query,
            limit,
            date_range,
            include_linked,
            scope.as_ref(),
            rerank,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) fn context_search_sync(
    app: &AppHandle,
    vault_id: &str,
    query: &str,
    limit: usize,
) -> Result<HybridSearchResponse, String> {
    let query_input = SearchQueryInput {
        raw: query.to_string(),
        text: query.to_string(),
        scope: SearchScope::All,
        path_filter: None,
    };

    // Agent/MCP-facing search has no user setting to read; linked sources stay in.
    run_hybrid_search(app, vault_id, &query_input, limit, None, true, None, true)
}

/// Hybrid search for every caller: fused hits, reordered by the cross-encoder
/// when the caller asks for it (`rerank`: context retrieval for the assistant
/// and MCP, never the per-keystroke omnibar) and the setting is on and the
/// model resident. Locks are held for fusion and passage selection only;
/// scoring runs after they are released so a rerank never blocks other reads
/// on the vault. Without a reranker the result is exactly the fused list at
/// `limit`.
#[allow(clippy::too_many_arguments)]
fn run_hybrid_search(
    app: &AppHandle,
    vault_id: &str,
    query: &SearchQueryInput,
    limit: usize,
    date_range: Option<(i64, i64)>,
    include_linked: bool,
    scope: Option<&ScopeFilter>,
    rerank: bool,
) -> Result<HybridSearchResponse, String> {
    // Encoded before the locks are taken. The model memoizes the vector, so the
    // searches below do not encode it again.
    let model = match query_model(app) {
        Err(reason) if !rerank => return Err(reason.to_string()),
        Ok(model) if rerank && model.embed_query(&query.text).is_err() => {
            Err(KeywordOnlyReason::ModelFailed)
        }
        model => model,
    };
    let reranker = rerank.then(|| query_reranker(app)).flatten();
    let (read_conn, graphs) = read_handles(app, vault_id)?;
    let note_index = graphs.acquire(GraphKind::Notes)?;
    let conn = read_conn.lock().map_err(|e| e.to_string())?;
    let notes = note_index.read().map_err(|e| e.to_string())?;

    let model = match model {
        Ok(model) => model,
        Err(reason) => {
            let hits = hybrid::context_search_with_embedder(
                &conn,
                &notes,
                || Err(reason.to_string()),
                query,
                limit,
                date_range,
                include_linked,
                scope,
            )?;
            return Ok(HybridSearchResponse { hits, keyword_only: Some(reason) });
        }
    };

    let Some(reranker) = reranker else {
        let search = if rerank { hybrid::context_search } else { hybrid::hybrid_search };
        let hits = search(
            &conn,
            &notes,
            &model,
            query,
            limit,
            date_range,
            include_linked,
            scope,
        )?;
        return Ok(HybridSearchResponse { hits, keyword_only: None });
    };

    let candidates = rerank::rerank_candidates(
        &conn,
        &notes,
        &model,
        query,
        limit,
        date_range,
        include_linked,
        scope,
    )?;
    drop((notes, conn));
    let hits = candidates.rerank(
        &query.text,
        reranker.as_ref(),
        |text| model.split_to_token_budget(text),
        limit,
    );
    Ok(HybridSearchResponse { hits, keyword_only: None })
}

/// The resident reranker, or `None` — disabled, or still loading. A cold
/// model starts loading in the background and this query ranks by fusion.
fn query_reranker(app: &AppHandle) -> Option<Arc<CrossEncoder>> {
    if !rerank_enabled(&settings_service::load_settings(app).unwrap_or_default()) {
        return None;
    }
    let state = app.state::<RerankerState>();
    if let Some(reranker) = state.try_get(RERANKER_ID) {
        return Some(reranker);
    }
    state.init_in_background(resolve_embedding_cache_dir(app), RERANKER_ID.to_string(), app);
    None
}

#[tauri::command]
#[specta::specta]
pub async fn get_embedding_status(
    app: AppHandle,
    vault_id: String,
) -> Result<EmbeddingStatus, String> {
    crate::shared::blocking::blocking("get_embedding_status", move || {
        get_embedding_status_inner(app, vault_id)
    })
    .await
}

pub fn get_embedding_status_inner(
    app: AppHandle,
    vault_id: String,
) -> Result<EmbeddingStatus, String> {
    // The readiness denominator is the set the pass actually selects against, so
    // it has to be counted under the scope the pass would resolve now.
    let scope = resolve_embedding_scope(&app, &vault_id);
    let (note_embed_enabled, block_embed_enabled) = resolve_embedding_flags(&app);
    let embedding_enabled = embedding_work_enabled(note_embed_enabled, block_embed_enabled);
    let (is_embedding, embed_attempt_completed) = {
        let state = app.state::<SearchDbState>();
        let map = state.workers.lock().map_err(|e| e.to_string())?;
        match map.get(&vault_id) {
            Some(worker) => (
                worker.is_embedding.load(Ordering::Relaxed)
                    || worker.embed_queued.load(Ordering::Relaxed),
                embed_attempt_completed(
                    worker.embed_attempts.load(Ordering::Acquire),
                    worker.embed_attempt_scope.load(Ordering::Relaxed),
                    scope,
                ),
            ),
            None => (false, false),
        }
    };
    with_read_conn(&app, &vault_id, |conn| {
        let total_notes = search_db::get_note_count(conn)?;
        // Raw rows, stale and out-of-scope vectors included: existing consumers
        // gate on "any vector at all" rather than on coverage.
        let embedded_notes = vector_db::get_embedding_count(conn);
        let facts = search_db::note_embed_facts(conn)?;
        let coverage = embed_coverage(conn, &facts, scope, note_embed_enabled);
        let model_version =
            vector_db::get_model_version(conn).unwrap_or_else(|| "unavailable".to_string());
        Ok(EmbeddingStatus {
            total_notes,
            embedded_notes,
            eligible_notes: coverage.eligible_notes,
            embedded_eligible_notes: coverage.embedded_eligible_notes,
            skipped_notes: coverage.skipped_notes,
            embed_attempt_completed,
            embedding_enabled,
            model_version,
            is_embedding,
        })
    })
}

#[tauri::command]
#[specta::specta]
pub async fn rebuild_embeddings(app: AppHandle, vault_id: String) -> Result<(), String> {
    crate::shared::blocking::blocking("rebuild_embeddings", move || {
        rebuild_embeddings_inner(app, vault_id)
    })
    .await
}

pub fn rebuild_embeddings_inner(app: AppHandle, vault_id: String) -> Result<(), String> {
    let vault_root = storage::vault_path(&app, &vault_id)?;
    let cancel = replace_embed_cancel_token(&app, &vault_id)?;
    let is_embedding = get_worker_is_embedding(&app, &vault_id)?;
    let vid = vault_id.clone();
    send_write(
        &app,
        &vault_id,
        DbCommand::RebuildEmbeddings {
            vault_root,
            app_handle: app.clone(),
            vault_id: vid,
            cancel,
            is_embedding,
        },
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum EmbedRequest {
    /// Nothing running or queued: enqueue a pass.
    Enqueue,
    /// A pass is queued but has not started, so it will discover this work
    /// itself when it runs.
    Skip,
    /// A pass is *running* and took its work snapshot before this request
    /// existed. Dropping the request here is what left sections unembedded
    /// until the vault was reopened.
    Rearm,
}

pub(crate) fn classify_embed_request(is_embedding: bool, embed_queued: bool) -> EmbedRequest {
    if embed_queued {
        EmbedRequest::Skip
    } else if is_embedding {
        EmbedRequest::Rearm
    } else {
        EmbedRequest::Enqueue
    }
}

/// Consumes a pending re-arm at the end of a pass, enqueueing exactly one more.
/// Bounded by construction: only an incoming request sets the flag, never the
/// pass itself, so a vault with no further requests stops.
fn rearm_embed_pass(app: &AppHandle, vault_id: &str) {
    let rearmed = {
        let state = app.state::<SearchDbState>();
        let Ok(map) = state.workers.lock() else {
            log::warn!("embed re-arm: worker map lock poisoned for {vault_id}");
            return;
        };
        map.get(vault_id)
            .is_some_and(|worker| worker.embed_rearm.swap(false, Ordering::Relaxed))
    };
    if !rearmed {
        return;
    }
    if let Err(e) = embed_sync_inner(app.clone(), vault_id.to_string()) {
        log::warn!("embed re-arm: enqueue failed for {vault_id}: {e}");
    }
}

#[tauri::command]
#[specta::specta]
pub async fn embed_sync(app: AppHandle, vault_id: String) -> Result<(), String> {
    crate::shared::blocking::blocking("embed_sync", move || embed_sync_inner(app, vault_id)).await
}

pub fn embed_sync_inner(app: AppHandle, vault_id: String) -> Result<(), String> {
    log::info!("embed_sync phase=begin vault_id={}", vault_id);
    ensure_worker(&app, &vault_id)?;
    let embed_queued = {
        let state = app.state::<SearchDbState>();
        let map = state.workers.lock().map_err(|e| e.to_string())?;
        let worker = map.get(&vault_id).ok_or("vault worker not found")?;
        match classify_embed_request(
            worker.is_embedding.load(Ordering::Relaxed),
            worker.embed_queued.load(Ordering::Relaxed),
        ) {
            EmbedRequest::Skip => {
                log::info!("embed_sync: skipped, a pass is already queued for this work");
                return Ok(());
            }
            EmbedRequest::Rearm => {
                log::info!("embed_sync: re-armed, the running pass will enqueue one more");
                worker.embed_rearm.store(true, Ordering::Relaxed);
                return Ok(());
            }
            EmbedRequest::Enqueue => {
                worker.embed_queued.store(true, Ordering::Relaxed);
                Arc::clone(&worker.embed_queued)
            }
        }
    };

    // Past this point embed_queued is set; reset it on any failure so a skipped
    // enqueue never wedges future syncs.
    let send = (|| {
        let vault_root = storage::vault_path(&app, &vault_id)?;
        let cancel = fresh_embed_cancel_token(&app, &vault_id)?;
        let is_embedding = get_worker_is_embedding(&app, &vault_id)?;
        send_write(
            &app,
            &vault_id,
            DbCommand::EmbedBatch {
                vault_root,
                app_handle: app.clone(),
                vault_id: vault_id.clone(),
                cancel,
                is_embedding,
                embed_queued: Arc::clone(&embed_queued),
            },
        )
    })();

    if send.is_err() {
        embed_queued.store(false, Ordering::Relaxed);
    }
    send
}

#[tauri::command]
#[specta::specta]
pub async fn get_note_stats(
    app: AppHandle,
    vault_id: String,
    note_path: String,
) -> Result<crate::features::search::model::NoteStats, String> {
    crate::shared::blocking::blocking("get_note_stats", move || {
        get_note_stats_inner(app, vault_id, note_path)
    })
    .await
}

pub fn get_note_stats_inner(
    app: AppHandle,
    vault_id: String,
    note_path: String,
) -> Result<crate::features::search::model::NoteStats, String> {
    with_read_conn(&app, &vault_id, |conn| {
        search_db::get_note_stats(conn, &note_path)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn get_note_headings(
    app: AppHandle,
    vault_id: String,
    note_path: String,
) -> Result<Vec<crate::features::search::model::NoteHeading>, String> {
    crate::shared::blocking::blocking("get_note_headings", move || {
        get_note_headings_inner(app, vault_id, note_path)
    })
    .await
}

pub fn get_note_headings_inner(
    app: AppHandle,
    vault_id: String,
    note_path: String,
) -> Result<Vec<crate::features::search::model::NoteHeading>, String> {
    with_read_conn(&app, &vault_id, |conn| {
        search_db::get_note_headings(conn, &note_path)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn get_note_links(
    app: AppHandle,
    vault_id: String,
    note_path: String,
) -> Result<Vec<crate::features::search::model::NoteLink>, String> {
    crate::shared::blocking::blocking("get_note_links", move || {
        get_note_links_inner(app, vault_id, note_path)
    })
    .await
}

pub fn get_note_links_inner(
    app: AppHandle,
    vault_id: String,
    note_path: String,
) -> Result<Vec<crate::features::search::model::NoteLink>, String> {
    with_read_conn(&app, &vault_id, |conn| {
        search_db::get_note_links(conn, &note_path)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn note_get_file_cache(
    app: AppHandle,
    vault_id: String,
    note_path: String,
) -> Result<crate::features::search::model::FileCache, String> {
    crate::shared::blocking::blocking("note_get_file_cache", move || {
        note_get_file_cache_inner(app, vault_id, note_path)
    })
    .await
}

pub fn note_get_file_cache_inner(
    app: AppHandle,
    vault_id: String,
    note_path: String,
) -> Result<crate::features::search::model::FileCache, String> {
    with_read_conn(&app, &vault_id, |conn| {
        search_db::get_file_cache(conn, &note_path)
    })
}

fn strip_link_suffix(raw: &str) -> &str {
    let trimmed = raw.trim();
    match trimmed.find(|c| c == '?' || c == '#') {
        Some(i) => &trimmed[..i],
        None => trimmed,
    }
}

pub(crate) fn source_dir(path: &str) -> &str {
    match path.rfind('/') {
        Some(i) => &path[..i],
        None => "",
    }
}

pub(crate) fn resolve_relative_path(base_dir: &str, target: &str) -> Option<String> {
    let mut segments: Vec<&str> = if base_dir.is_empty() {
        vec![]
    } else {
        base_dir.split('/').collect()
    };

    for part in target.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            if segments.is_empty() {
                return None;
            }
            segments.pop();
            continue;
        }
        segments.push(part);
    }

    if segments.is_empty() {
        None
    } else {
        Some(segments.join("/"))
    }
}

#[tauri::command]
#[specta::specta]
pub fn resolve_note_link(source_path: String, raw_target: String) -> Option<String> {
    if raw_target.trim_start().starts_with('◈') {
        return None;
    }
    let trimmed = strip_link_suffix(&raw_target);
    let base_dir = if trimmed.starts_with('/') {
        ""
    } else {
        source_dir(&source_path)
    };
    let cleaned = trimmed.trim_start_matches('/');
    if cleaned.is_empty() {
        return None;
    }
    let leaf = cleaned.rsplit('/').next().unwrap_or(cleaned);
    let candidate = if leaf.contains('.') {
        cleaned.to_string()
    } else {
        format!("{cleaned}.md")
    };
    resolve_relative_path(base_dir, &candidate)
}

#[tauri::command]
#[specta::specta]
pub fn resolve_wiki_link(source_path: String, raw_target: String) -> Option<String> {
    if raw_target.trim_start().starts_with('◈') {
        return None;
    }
    let cleaned = strip_link_suffix(&raw_target).trim_start_matches('/');
    if cleaned.is_empty() {
        return None;
    }
    let with_ext = if cleaned.ends_with(".md") {
        cleaned.to_string()
    } else {
        format!("{cleaned}.md")
    };
    let base_dir = if cleaned.starts_with("./") || cleaned.starts_with("../") {
        source_dir(&source_path)
    } else {
        ""
    };
    resolve_relative_path(base_dir, &with_ext)
}

#[derive(Serialize, Deserialize, Type)]
pub struct RewriteLinksResult {
    pub markdown: String,
    pub changed: bool,
}

#[tauri::command]
#[specta::specta]
pub async fn rewrite_note_links(
    app: AppHandle,
    vault_id: String,
    markdown: String,
    old_source_path: String,
    new_source_path: String,
    target_map: HashMap<String, String>,
) -> Result<RewriteLinksResult, String> {
    crate::shared::blocking::blocking("rewrite_note_links", move || {
        let note_paths = with_read_conn(&app, &vault_id, link_rewrite::list_note_paths)?;
        let links = LinkMoves::for_text(note_paths, &target_map, &markdown);
        Ok(link_rewrite::rewrite_links(
            markdown,
            &old_source_path,
            &new_source_path,
            &links,
        ))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn find_link_sources(
    app: AppHandle,
    vault_id: String,
    target_map: HashMap<String, String>,
) -> Result<Vec<String>, String> {
    crate::shared::blocking::blocking("find_link_sources", move || {
        with_read_conn(&app, &vault_id, |conn| {
            link_rewrite::find_link_sources(conn, &target_map)
        })
    })
    .await
}

#[derive(Serialize, Type)]
pub struct LinksSnapshot {
    pub backlinks: Vec<IndexNoteMeta>,
    pub outlinks: Vec<IndexNoteMeta>,
    pub orphan_links: Vec<OrphanLink>,
    pub attachments: Vec<AttachmentLink>,
}

#[tauri::command]
#[specta::specta]
pub async fn index_note_links_snapshot(
    app: AppHandle,
    vault_id: String,
    note_id: String,
) -> Result<LinksSnapshot, String> {
    crate::shared::blocking::blocking("index_note_links_snapshot", move || {
        index_note_links_snapshot_inner(app, vault_id, note_id)
    })
    .await
}

pub fn index_note_links_snapshot_inner(
    app: AppHandle,
    vault_id: String,
    note_id: String,
) -> Result<LinksSnapshot, String> {
    with_read_conn(&app, &vault_id, |conn| {
        Ok(LinksSnapshot {
            backlinks: search_db::get_backlinks(conn, &note_id)?,
            outlinks: search_db::get_outlinks(conn, &note_id)?,
            orphan_links: search_db::get_orphan_outlinks(conn, &note_id)?,
            attachments: search_db::get_attachment_links(conn, &note_id)?,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_save_does_not_wait_while_an_index_opens() {
        let state = Arc::new(SearchDbState::default());
        let opening = state.workers.lock().unwrap();
        let (done, on_done) = mpsc::channel();
        let saver = Arc::clone(&state);
        std::thread::spawn(move || done.send(saver.sender_if_open("vault").is_none()));

        let answer = on_done.recv_timeout(Duration::from_secs(2));
        drop(opening);

        assert_eq!(answer, Ok(true));
    }

    #[test]
    fn a_text_is_not_sent_to_an_index_that_is_closed_or_stopped() {
        let (open, on_command) = mpsc::channel();
        let (stopped, receiver) = mpsc::channel();
        drop(receiver);

        assert!(is_sent(Some(open), DbCommand::Shutdown));
        assert!(on_command.try_recv().is_ok());
        assert!(!is_sent(Some(stopped), DbCommand::Shutdown));
        assert!(!is_sent(None, DbCommand::Shutdown));
    }

    #[test]
    fn a_save_takes_the_queue_of_an_open_index() {
        let state = SearchDbState::default();
        let dir = tempfile::tempdir().unwrap();
        let (write_tx, on_command) = mpsc::channel();
        let conn = search_db::open_search_db_at_path(&dir.path().join("vault.db")).unwrap();
        let worker = VaultWorker {
            write_tx,
            read_conn: Arc::new(Mutex::new(conn)),
            cancel: Arc::default(),
            embed_cancel: Arc::default(),
            is_embedding: Arc::default(),
            embed_queued: Arc::default(),
            embed_rearm: Arc::default(),
            embed_attempts: AtomicU64::new(0),
            embed_attempt_scope: AtomicU8::new(0),
            join_handle: None,
            graphs: Arc::new(GraphCache::new(dir.path().into(), "vault".into(), 2)),
        };
        state.workers.lock().unwrap().insert("vault".into(), worker);

        state.sender_if_open("vault").expect("open").send(DbCommand::Shutdown).unwrap();

        assert!(matches!(on_command.try_recv(), Ok(DbCommand::Shutdown)));
        assert!(state.sender_if_open("other").is_none());
    }

    fn rewrite_note_links(
        markdown: String,
        old_source_path: String,
        new_source_path: String,
        target_map: HashMap<String, String>,
    ) -> RewriteLinksResult {
        rewrite_in_vault(markdown, old_source_path, new_source_path, target_map, Vec::new())
    }

    fn rewrite_in_vault(
        markdown: String,
        old_source_path: String,
        new_source_path: String,
        target_map: HashMap<String, String>,
        note_paths: Vec<String>,
    ) -> RewriteLinksResult {
        let rewrite = |links: LinkMoves| {
            link_rewrite::rewrite_links(markdown.clone(), &old_source_path, &new_source_path, &links)
        };
        let result = rewrite(LinkMoves::for_text(note_paths.clone(), &target_map, &markdown));
        assert_eq!(result.markdown, rewrite(LinkMoves::new(note_paths, &target_map)).markdown);
        result
    }

    fn make_target_map(entries: &[(&str, &str)]) -> HashMap<String, String> {
        entries
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn suggestion(path: &str, score: f64) -> search_db::SuggestionHit {
        search_db::SuggestionHit {
            note: crate::features::search::model::IndexNoteMeta {
                id: path.to_string(),
                path: path.to_string(),
                title: path.to_string(),
                name: path.to_string(),
                mtime_ms: 0,
                ctime_ms: 0,
                size_bytes: 0,
                blurb: String::new(),
                file_type: None,
                source: None,
            },
            score,
        }
    }

    fn paths(hits: &[search_db::SuggestionHit]) -> Vec<String> {
        hits.iter().map(|h| h.note.path.clone()).collect()
    }

    #[test]
    fn finalize_suggestions_normalizes_scores_on_dense_fts_path() {
        // >= threshold: return FTS only, without fetching fuzzy, and flip the
        // negative BM25 scores to positive (the FIX-6 regression — the dense
        // path previously leaked raw negative scores).
        let fts = vec![
            suggestion("a.md", -5.0),
            suggestion("b.md", -4.0),
            suggestion("c.md", -3.0),
            suggestion("d.md", -2.0),
            suggestion("e.md", -1.0),
        ];
        let mut fuzzy_called = false;
        let out = finalize_suggestions(fts, 5, 15, || {
            fuzzy_called = true;
            Ok(vec![])
        })
        .unwrap();

        assert!(!fuzzy_called, "fuzzy fetched on the dense path");
        assert_eq!(out.len(), 5);
        assert!(
            out.iter().all(|h| h.score > 0.0),
            "dense-path scores not normalized to positive"
        );
    }

    #[test]
    fn finalize_suggestions_merges_dedups_and_sorts_on_sparse_path() {
        let fts = vec![suggestion("a.md", -1.0), suggestion("b.md", -3.0)];
        let fuzzy = vec![suggestion("a.md", 5.0), suggestion("c.md", 2.0)];

        let out = finalize_suggestions(fts, 5, 15, || Ok(fuzzy)).unwrap();

        // a.md(-1 -> 1.0), b.md(-3 -> 3.0); fuzzy a.md deduped, c.md(2.0) kept;
        // sorted desc by score.
        assert_eq!(paths(&out), vec!["b.md", "c.md", "a.md"]);
        assert!(out.iter().all(|h| h.score > 0.0));
    }

    #[test]
    fn finalize_suggestions_truncates_to_max() {
        let fts = vec![suggestion("a.md", -1.0)];
        let fuzzy = vec![suggestion("b.md", 9.0), suggestion("c.md", 8.0)];

        let out = finalize_suggestions(fts, 5, 2, || Ok(fuzzy)).unwrap();

        assert_eq!(paths(&out), vec!["b.md", "c.md"]);
    }

    fn candidate(source_heading_id: &str, target_key: &str, score: f32) -> MissingLinkCandidate {
        MissingLinkCandidate {
            source_heading_id: source_heading_id.to_string(),
            source_start_line: 2,
            source_end_line: 5,
            target_key: target_key.to_string(),
            score,
        }
    }

    fn linked(paths: &[&str]) -> HashSet<String> {
        paths.iter().map(|p| p.to_string()).collect()
    }

    fn targets(hits: &[MissingLinkHit]) -> Vec<&str> {
        hits.iter().map(|h| h.target_path.as_str()).collect()
    }

    #[test]
    fn select_missing_link_hits_excludes_self_note() {
        let hits = select_missing_link_hits(
            vec![
                candidate("h1", "a.md\0h2", 0.99),
                candidate("h1", "b.md\0h1", 0.8),
            ],
            "a.md",
            &linked(&[]),
            5,
            0.0,
        );

        assert_eq!(targets(&hits), vec!["b.md"]);
    }

    #[test]
    fn select_missing_link_hits_excludes_linked_targets() {
        let hits = select_missing_link_hits(
            vec![
                candidate("h1", "outlinked.md\0h1", 0.95),
                candidate("h1", "backlinked.md\0h1", 0.9),
                candidate("h1", "stranger.md\0h1", 0.7),
            ],
            "a.md",
            &linked(&["outlinked.md", "backlinked.md"]),
            5,
            0.0,
        );

        assert_eq!(targets(&hits), vec!["stranger.md"]);
    }

    #[test]
    fn select_missing_link_hits_respects_min_score() {
        let hits = select_missing_link_hits(
            vec![
                candidate("h1", "b.md\0h1", 0.61),
                candidate("h1", "c.md\0h1", 0.59),
            ],
            "a.md",
            &linked(&[]),
            5,
            0.6,
        );

        assert_eq!(targets(&hits), vec!["b.md"]);
    }

    #[test]
    fn select_missing_link_hits_respects_k() {
        let hits = select_missing_link_hits(
            vec![
                candidate("h1", "b.md\0h1", 0.9),
                candidate("h1", "c.md\0h1", 0.8),
                candidate("h2", "d.md\0h1", 0.7),
            ],
            "a.md",
            &linked(&[]),
            2,
            0.0,
        );

        assert_eq!(targets(&hits), vec!["b.md", "c.md"]);
    }

    #[test]
    fn select_missing_link_hits_keeps_best_hit_per_target_note() {
        let hits = select_missing_link_hits(
            vec![
                candidate("h1", "b.md\0intro", 0.7),
                candidate("h2", "b.md\0results", 0.9),
                candidate("h3", "b.md\0outro", 0.8),
            ],
            "a.md",
            &linked(&[]),
            5,
            0.0,
        );

        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].source_heading_id, "h2");
        assert_eq!(hits[0].source_start_line, 2);
        assert_eq!(hits[0].source_end_line, 5);
        assert!((hits[0].score - 0.9).abs() < f32::EPSILON);
    }

    #[test]
    fn select_missing_link_hits_orders_by_score_desc_then_path() {
        let hits = select_missing_link_hits(
            vec![
                candidate("h1", "c.md\0h1", 0.8),
                candidate("h1", "b.md\0h1", 0.8),
                candidate("h1", "d.md\0h1", 0.95),
            ],
            "a.md",
            &linked(&[]),
            5,
            0.0,
        );

        assert_eq!(targets(&hits), vec!["d.md", "b.md", "c.md"]);
    }

    #[test]
    fn yield_sleep_is_quarter_batch_capped_at_50ms() {
        use std::time::Duration;
        assert_eq!(yield_sleep_ms(Duration::from_millis(40)), 10);
        assert_eq!(yield_sleep_ms(Duration::from_millis(200)), 50);
        assert_eq!(yield_sleep_ms(Duration::from_secs(2)), 50);
    }

    #[test]
    fn evict_note_from_indices_drops_note_and_block_vectors() {
        let note_index: SharedVectorIndex = Arc::new(RwLock::new(VectorIndex::new(4)));
        let block_index: SharedVectorIndex = Arc::new(RwLock::new(VectorIndex::new(4)));
        {
            let mut ni = note_index.write().unwrap();
            ni.insert("a.md", vec![1.0, 0.0, 0.0, 0.0]);
            ni.insert("b.md", vec![0.0, 1.0, 0.0, 0.0]);
            let mut bi = block_index.write().unwrap();
            bi.insert("a.md\0h1", vec![1.0, 0.0, 0.0, 0.0]);
            bi.insert("a.md\0h2", vec![0.0, 1.0, 0.0, 0.0]);
            bi.insert("b.md\0h1", vec![0.0, 0.0, 1.0, 0.0]);
        }

        evict_note_from_indices(&note_index, &block_index, &["a.md"]);

        let ni = note_index.read().unwrap();
        assert!(ni.get_vector("a.md").is_none(), "deleted note vector remains");
        assert!(ni.get_vector("b.md").is_some(), "sibling note vector evicted");
        let bi = block_index.read().unwrap();
        assert!(bi.get_vector("a.md\0h1").is_none());
        assert!(bi.get_vector("a.md\0h2").is_none());
        assert!(
            bi.get_vector("b.md\0h1").is_some(),
            "sibling block vector evicted"
        );
    }

    #[test]
    fn resolve_existing_prefers_existing_vault_relative_over_stale_external() {
        let existing = ["/Users/bob/projects/linked/paper.pdf"];
        let resolved = resolve_existing_linked_path(
            Some("/Users/alice/icloud/paper.pdf".into()),
            None,
            Some("../linked/paper.pdf".into()),
            Some("/Users/bob"),
            Some("/Users/bob/projects/vault"),
            |p| existing.contains(&p),
        );
        assert_eq!(
            resolved.as_deref(),
            Some("/Users/bob/projects/linked/paper.pdf")
        );
    }

    #[test]
    fn resolve_existing_falls_through_to_external_when_anchors_missing() {
        let existing = ["/Users/alice/icloud/paper.pdf"];
        let resolved = resolve_existing_linked_path(
            Some("/Users/alice/icloud/paper.pdf".into()),
            None,
            Some("../linked/paper.pdf".into()),
            Some("/Users/bob"),
            Some("/Users/bob/projects/vault"),
            |p| existing.contains(&p),
        );
        assert_eq!(resolved.as_deref(), Some("/Users/alice/icloud/paper.pdf"));
    }

    #[test]
    fn resolve_existing_expands_home_relative_anchor() {
        let existing = ["/Users/bob/Library/paper.pdf"];
        let resolved = resolve_existing_linked_path(
            None,
            Some("~/Library/paper.pdf".into()),
            None,
            Some("/Users/bob"),
            None,
            |p| existing.contains(&p),
        );
        assert_eq!(resolved.as_deref(), Some("/Users/bob/Library/paper.pdf"));
    }

    #[test]
    fn resolve_existing_returns_best_guess_when_nothing_exists() {
        let resolved = resolve_existing_linked_path(
            Some("/Users/alice/icloud/paper.pdf".into()),
            None,
            Some("../linked/paper.pdf".into()),
            Some("/Users/bob"),
            Some("/Users/bob/projects/vault"),
            |_| false,
        );
        // Falls back to the most-portable candidate (vault-relative) as a guess.
        assert_eq!(
            resolved.as_deref(),
            Some("/Users/bob/projects/linked/paper.pdf")
        );
    }

    #[test]
    fn resolve_existing_returns_none_without_candidates() {
        let resolved =
            resolve_existing_linked_path(None, None, None, Some("/Users/bob"), None, |_| true);
        assert_eq!(resolved, None);
    }

    #[test]
    fn rewrite_simple_wikilink() {
        let md = "See [[notes/foo]] for details.".to_string();
        let map = make_target_map(&[("notes/foo.md", "archive/foo.md")]);
        let result = rewrite_note_links(md, "index.md".into(), "index.md".into(), map);
        assert!(result.changed);
        assert_eq!(result.markdown, "See [[archive/foo]] for details.");
    }

    #[test]
    fn rewrite_with_anchor_and_display() {
        let md = "See [[notes/foo#heading|my link]] here.".to_string();
        let map = make_target_map(&[("notes/foo.md", "archive/foo.md")]);
        let result = rewrite_note_links(md, "index.md".into(), "index.md".into(), map);
        assert!(result.changed);
        assert_eq!(result.markdown, "See [[archive/foo#heading|my link]] here.");
    }

    #[test]
    fn rewrite_embed_link() {
        let md = "![[notes/image]]".to_string();
        let map = make_target_map(&[("notes/image.md", "media/image.md")]);
        let result = rewrite_note_links(md, "index.md".into(), "index.md".into(), map);
        assert!(result.changed);
        assert_eq!(result.markdown, "![[media/image]]");
    }

    #[test]
    fn no_change_when_target_not_in_map() {
        let md = "See [[notes/foo]] and [[other/bar]].".to_string();
        let map = make_target_map(&[("unrelated.md", "moved.md")]);
        let result = rewrite_note_links(md, "index.md".into(), "index.md".into(), map);
        assert!(!result.changed);
        assert_eq!(result.markdown, "See [[notes/foo]] and [[other/bar]].");
    }

    #[test]
    fn skips_code_blocks() {
        let md = "```\n[[notes/foo]]\n```\n[[notes/foo]]".to_string();
        let map = make_target_map(&[("notes/foo.md", "archive/foo.md")]);
        let result = rewrite_note_links(md, "index.md".into(), "index.md".into(), map);
        assert!(result.changed);
        assert_eq!(result.markdown, "```\n[[notes/foo]]\n```\n[[archive/foo]]");
    }

    #[test]
    fn skips_frontmatter() {
        let md = "---\naliases: [[notes/foo]]\n---\n[[notes/foo]]".to_string();
        let map = make_target_map(&[("notes/foo.md", "archive/foo.md")]);
        let result = rewrite_note_links(md, "index.md".into(), "index.md".into(), map);
        assert!(result.changed);
        assert_eq!(
            result.markdown,
            "---\naliases: [[notes/foo]]\n---\n[[archive/foo]]"
        );
    }

    #[test]
    fn multiple_links_on_same_line() {
        let md = "See [[a]] and [[b]] here.".to_string();
        let map = make_target_map(&[("a.md", "x/c.md"), ("b.md", "x/d.md")]);
        let result = rewrite_note_links(md, "index.md".into(), "index.md".into(), map);
        assert!(result.changed);
        assert_eq!(result.markdown, "See [[c]] and [[d]] here.");
    }

    #[test]
    fn empty_target_map_returns_unchanged() {
        let md = "See [[notes/foo]].".to_string();
        let result = rewrite_note_links(
            md.clone(),
            "index.md".into(),
            "index.md".into(),
            HashMap::new(),
        );
        assert!(!result.changed);
        assert_eq!(result.markdown, md);
    }

    #[derive(serde::Deserialize)]
    struct LinkRepairFixture {
        cases: Vec<LinkRepairCase>,
    }

    #[derive(serde::Deserialize)]
    struct LinkRepairCase {
        name: String,
        old_source_path: String,
        new_source_path: String,
        target_map: HashMap<String, String>,
        input_markdown: String,
        expected_markdown: String,
        expected_changed: bool,
        #[serde(default)]
        note_paths: Vec<String>,
    }

    fn load_shared_fixture() -> LinkRepairFixture {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .expect("workspace root")
            .join("tests/fixtures/link_repair_cases.json");
        let raw = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("read fixture at {:?}: {}", path, e));
        serde_json::from_str(&raw).expect("parse link_repair_cases.json")
    }

    /// Drives the shared fixture file used by both Rust and TS link-repair
    /// suites. If this test diverges from the TS side, fix the rewriter —
    /// not the fixture.
    #[test]
    fn shared_fixture_parity_with_ts_suite() {
        let fixture = load_shared_fixture();
        assert!(!fixture.cases.is_empty(), "fixture must have cases");

        for case in fixture.cases {
            let result = rewrite_in_vault(
                case.input_markdown.clone(),
                case.old_source_path.clone(),
                case.new_source_path.clone(),
                case.target_map.clone(),
                case.note_paths.clone(),
            );
            assert_eq!(
                result.changed, case.expected_changed,
                "case '{}': changed flag mismatch",
                case.name
            );
            assert_eq!(
                result.markdown, case.expected_markdown,
                "case '{}': markdown mismatch",
                case.name
            );
        }
    }
}

use super::hnsw_index::{SharedVectorIndex, VectorIndex};
use super::vector_db;
use rusqlite::{Connection, OpenFlags};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

pub(crate) const BLOCK_IDLE: Duration = Duration::from_secs(60);

#[derive(Clone, Copy)]
pub(crate) enum GraphKind {
    Notes,
    Blocks,
}

impl GraphKind {
    fn name(self) -> &'static str {
        match self {
            Self::Notes => "notes",
            Self::Blocks => "blocks",
        }
    }
}

#[derive(Default)]
pub(crate) struct GraphSlot {
    publication: Mutex<()>,
    state: Mutex<Option<(SharedVectorIndex, Instant)>>,
}

pub(crate) trait ResidentGraph {
    fn resident(&self) -> Option<SharedVectorIndex>;
}

impl ResidentGraph for GraphSlot {
    fn resident(&self) -> Option<SharedVectorIndex> {
        let _publication = self.publication.lock().expect("graph publication poisoned");
        self.current()
    }
}

impl GraphSlot {
    pub(super) fn current(&self) -> Option<SharedVectorIndex> {
        self.state
            .lock()
            .expect("graph slot poisoned")
            .as_ref()
            .map(|(idx, _)| idx.clone())
    }

    pub(super) fn reconcile(&self, conn: &Connection, kind: GraphKind) -> Result<(), String> {
        let _publication = self.publication.lock().map_err(|e| e.to_string())?;
        let mut slot = self.state.lock().map_err(|e| e.to_string())?;
        let Some((idx, _)) = slot.as_ref() else {
            return Ok(());
        };
        let result = idx
            .write()
            .map_err(|e| e.to_string())?
            .reconcile_from_sqlite(conn, kind.name());
        if let Err(e) = result {
            slot.take();
            return Err(format!(
                "{} graph dropped after incomplete reconciliation: {e}",
                kind.name()
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
impl ResidentGraph for SharedVectorIndex {
    fn resident(&self) -> Option<SharedVectorIndex> {
        Some(self.clone())
    }
}

pub(crate) fn update_if_resident(slot: &dyn ResidentGraph, update: impl FnOnce(&mut VectorIndex)) {
    if let Some(index) = slot.resident() {
        update(&mut index.write().expect("graph poisoned"));
    }
}

pub(crate) struct GraphCache {
    dir: PathBuf,
    vault_id: String,
    dims: usize,
    pub(super) shutdown: AtomicBool,
    pub(super) notes: GraphSlot,
    pub(super) blocks: GraphSlot,
}

impl GraphCache {
    pub(crate) fn new(dir: PathBuf, vault_id: String, dims: usize) -> Self {
        Self {
            dir,
            vault_id,
            dims,
            shutdown: AtomicBool::new(false),
            notes: GraphSlot::default(),
            blocks: GraphSlot::default(),
        }
    }

    pub(crate) fn slot(&self, kind: GraphKind) -> &GraphSlot {
        match kind {
            GraphKind::Notes => &self.notes,
            GraphKind::Blocks => &self.blocks,
        }
    }

    #[cfg(test)]
    pub(crate) fn resident(&self, kind: GraphKind) -> Option<SharedVectorIndex> {
        self.slot(kind).resident()
    }

    fn require_open(&self) -> Result<(), String> {
        if self.shutdown.load(Ordering::Acquire) {
            return Err(format!(
                "search worker for {} is shutting down",
                self.vault_id
            ));
        }
        Ok(())
    }

    fn open_reader(&self) -> Result<Connection, String> {
        let db = self.dir.join(format!("{}.db", self.vault_id));
        Connection::open_with_flags(&db, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| format!("{}: {e}", db.display()))
    }

    pub(crate) fn acquire(&self, kind: GraphKind) -> Result<SharedVectorIndex, String> {
        let slot = self.slot(kind);
        let _publication = slot.publication.lock().map_err(|e| e.to_string())?;
        self.require_open()?;
        if let Some((index, last_use)) = slot.state.lock().map_err(|e| e.to_string())?.as_mut() {
            *last_use = Instant::now();
            return Ok(index.clone());
        }
        // Publishing under the same lock as resident() orders a cold snapshot
        // against writer updates, which follow their authoritative SQLite write.
        let conn = self.open_reader()?;
        let snapshot = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let version = vector_db::get_model_version(&snapshot)
            .ok_or_else(|| format!("missing embedding model version for {}", self.vault_id))?;
        let name = kind.name();
        let idx = VectorIndex::load_or_rebuild(
            &snapshot,
            name,
            self.dims,
            &self.dir,
            &format!("{}-{name}", self.vault_id),
            &version,
        )
        .map_err(|e| format!("loading {name} graph for {}: {e}", self.vault_id))?;
        let index = Arc::new(RwLock::new(idx));
        self.require_open()?;
        *slot.state.lock().map_err(|e| e.to_string())? = Some((index.clone(), Instant::now()));
        Ok(index)
    }

    fn dump(
        &self,
        kind: GraphKind,
        index: &SharedVectorIndex,
        conn: &Connection,
    ) -> Result<(), String> {
        let mut idx = index.write().map_err(|e| e.to_string())?;
        if idx.is_dirty() {
            let name = format!("{}-{}", self.vault_id, kind.name());
            let version = vector_db::get_model_version(conn)
                .ok_or_else(|| format!("{name}: missing model version"))?;
            idx.dump(&self.dir, &name, &version)
                .map_err(|e| format!("{name}: {e}"))?;
            idx.mark_clean();
        }
        Ok(())
    }

    pub(super) fn dump_resident(&self, conn: &Connection) {
        for kind in [GraphKind::Notes, GraphKind::Blocks] {
            if let Some(idx) = self.slot(kind).current() {
                if let Err(e) = self.dump(kind, &idx, conn) {
                    log::warn!("graph dump failed: {e}");
                }
            }
        }
    }

    pub(crate) fn evict_idle_blocks(&self, conn: &Connection, now: Instant) -> bool {
        let mut slot = self.blocks.state.lock().expect("graph slot poisoned");
        let Some((index, last_use)) = slot.as_mut() else {
            return false;
        };
        if Arc::strong_count(index) > 1 {
            *last_use = now;
            return false;
        }
        if now.saturating_duration_since(*last_use) < BLOCK_IDLE {
            return false;
        }
        // The writer owns eviction. Persist dirty changes before dropping the
        // graph so the next reload retains its topology as well as its vectors.
        if let Err(e) = self.dump(GraphKind::Blocks, index, conn) {
            log::warn!("retaining dirty block graph: {e}");
            *last_use = now;
            return false;
        }
        let evicted = slot.take();
        drop(slot);
        drop(evicted);
        true
    }
}

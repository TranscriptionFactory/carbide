use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use crate::shared::io_utils::atomic_write;

static APPROVALS_LOCK: Mutex<()> = Mutex::new(());

pub fn content_hash(content: &str) -> String {
    blake3::hash(content.as_bytes()).to_hex().to_string()
}

/// One approved content for each vault. The file is outside each vault, so a
/// vault cannot bring its own approval.
#[derive(Clone)]
pub struct VaultApprovals {
    path: PathBuf,
}

impl VaultApprovals {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// An unreadable file approves nothing, so the user is asked again.
    fn load(&self) -> HashMap<String, String> {
        let Ok(bytes) = std::fs::read(&self.path) else {
            return HashMap::new();
        };
        serde_json::from_slice(&bytes).unwrap_or_else(|e| {
            log::warn!("Ignored {}: {}", self.path.display(), e);
            HashMap::new()
        })
    }

    pub fn approves(&self, vault_id: &str, content: &str) -> bool {
        self.load().get(vault_id) == Some(&content_hash(content))
    }

    pub fn approve(&self, vault_id: &str, content_hash: &str) -> Result<(), String> {
        let _guard = APPROVALS_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
        let mut approvals = self.load();
        approvals.insert(vault_id.to_string(), content_hash.to_string());
        let json = serde_json::to_vec_pretty(&approvals).map_err(|e| e.to_string())?;
        atomic_write(&self.path, json)
    }
}

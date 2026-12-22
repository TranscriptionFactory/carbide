use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::features::ai::agent_stream::ToolKind;
use crate::features::ai::harness::strip_mcp_prefix;
use crate::features::mcp::auth::dirs_config_path;
use crate::shared::io_utils::atomic_write;

const STORE_FILE: &str = "acp-permissions.json";
const STORE_VERSION: u32 = 2;

/// Which tool a grant is for. An ACP agent sends a title for people
/// ("Edit notes/a.md") and no tool name, so its file tools are known by kind.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GrantTool {
    Named(String),
    Kind(ToolKind),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum GrantScope {
    Command {
        command: String,
        /// `None` when the agent stated no folder.
        dir: Option<PathBuf>,
        inputs: Option<String>,
    },
    Folder { tool: GrantTool, path: PathBuf },
    Host { host: String },
    WebSearch,
    Tool { name: String },
}

impl GrantScope {
    fn covers(&self, call: &GrantScope) -> bool {
        match (self, call) {
            (
                Self::Folder { tool, path },
                Self::Folder {
                    tool: called,
                    path: touched,
                },
            ) => tool == called && touched.starts_with(path),
            _ => self == call,
        }
    }

    /// Completes the sentence "Always allow …". The prompt and the list of
    /// grants both print it, so the scope a user reads is the scope stored.
    pub fn describe(&self, vault: &Path) -> String {
        let vault_name = vault.file_name().unwrap_or(vault.as_os_str()).to_string_lossy();
        match self {
            Self::Command {
                command,
                dir,
                inputs,
            } => {
                let folder = match dir {
                    None => " in any folder".to_string(),
                    Some(dir) if dir == vault => String::new(),
                    Some(dir) => format!(" in \"{}\"", display_folder(dir, vault)),
                };
                let inputs = inputs
                    .as_ref()
                    .map_or_else(String::new, |inputs| format!("\nwith {inputs}"));
                format!("this exact command{folder} (vault \"{vault_name}\"): {command}{inputs}")
            }
            Self::Folder { tool, path } if path == vault => {
                format!("{} in all folders (vault \"{vault_name}\")", describe_tool(tool))
            }
            Self::Folder { tool, path } => format!(
                "{} in \"{}\" and its subfolders (vault \"{vault_name}\")",
                describe_tool(tool),
                display_folder(path, vault)
            ),
            Self::Host { host } => format!("web requests to {host} (vault \"{vault_name}\")"),
            Self::WebSearch => format!("web searches (vault \"{vault_name}\")"),
            Self::Tool { name } => format!(
                "{} with any input (vault \"{vault_name}\")",
                strip_mcp_prefix(name)
            ),
        }
    }
}

fn display_folder(path: &Path, vault: &Path) -> String {
    path.strip_prefix(vault)
        .unwrap_or(path)
        .to_string_lossy()
        .into_owned()
}

fn describe_tool(tool: &GrantTool) -> String {
    match tool {
        GrantTool::Named(name) => strip_mcp_prefix(name).to_string(),
        GrantTool::Kind(ToolKind::Read) => "file reads".to_string(),
        GrantTool::Kind(ToolKind::Search) => "file searches".to_string(),
        GrantTool::Kind(ToolKind::Edit) => "file edits".to_string(),
        GrantTool::Kind(ToolKind::Delete) => "file deletions".to_string(),
        GrantTool::Kind(ToolKind::Move) => "file moves".to_string(),
        GrantTool::Kind(kind) => format!("{kind:?} calls"),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct StoredGrant {
    /// Minted here, not derived from the scope: revocation addresses one row,
    /// not a re-derived match.
    id: String,
    agent_id: String,
    vault_path: PathBuf,
    scope: GrantScope,
    granted_at: u64,
}

/// A standing grant as the settings list shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct Grant {
    pub id: String,
    pub agent_id: String,
    pub vault_path: String,
    pub description: String,
}

#[derive(Serialize, Deserialize)]
struct StoreFile {
    version: u32,
    grants: Vec<StoredGrant>,
}

/// Read ahead of the grants, whose shape depends on it.
#[derive(Deserialize)]
struct StoreVersion {
    version: u32,
}

pub fn random_hex_id() -> String {
    let mut bytes = [0u8; 8];
    rand::RngCore::fill_bytes(&mut rand::rngs::OsRng, &mut bytes);
    hex::encode(bytes)
}

pub fn default_store_dir() -> PathBuf {
    dirs_config_path()
}

/// Persistent "allow always" grants. Reading never writes: an unreadable or
/// other-versioned file is treated as empty in memory but left on disk, so a
/// newer Carbide's grants survive being opened by an older one. Version 1
/// grants name no vault, so there is no scope to honour them in.
pub struct GrantStore {
    path: PathBuf,
    grants: Vec<StoredGrant>,
}

impl GrantStore {
    pub fn load(dir: &Path) -> Self {
        let path = dir.join(STORE_FILE);
        let grants = match std::fs::read_to_string(&path) {
            Ok(raw) => parse_grants(&raw).unwrap_or_else(|reason| {
                log::warn!(
                    "ACP permission store at {} {reason}; ignoring its grants",
                    path.display()
                );
                Vec::new()
            }),
            Err(_) => Vec::new(),
        };
        Self { path, grants }
    }

    pub fn grants(&self) -> Vec<Grant> {
        self.grants
            .iter()
            .map(|grant| Grant {
                id: grant.id.clone(),
                agent_id: grant.agent_id.clone(),
                vault_path: grant.vault_path.to_string_lossy().into_owned(),
                description: grant.scope.describe(&grant.vault_path),
            })
            .collect()
    }

    pub fn has_grant(&self, agent_id: &str, vault_path: &Path, call: &GrantScope) -> bool {
        self.grants.iter().any(|grant| {
            grant.agent_id == agent_id
                && grant.vault_path == vault_path
                && grant.scope.covers(call)
        })
    }

    /// Memory only, so a caller holding a lock can drop it before the write.
    pub fn insert_grant(&mut self, agent_id: &str, vault_path: &Path, scope: GrantScope) {
        self.grants.retain(|grant| {
            !(grant.agent_id == agent_id
                && grant.vault_path == vault_path
                && grant.scope == scope)
        });
        self.grants.push(StoredGrant {
            id: random_hex_id(),
            agent_id: agent_id.to_string(),
            vault_path: vault_path.to_path_buf(),
            scope,
            granted_at: unix_secs(),
        });
    }

    pub fn revoke(&mut self, id: &str) -> Result<(), String> {
        let before = self.grants.len();
        self.grants.retain(|grant| grant.id != id);
        if self.grants.len() == before {
            return Ok(());
        }
        self.pending_write()?.commit()
    }

    /// A serialized snapshot plus its destination: the payload is built while
    /// the caller still holds the store, the file write happens after.
    pub fn pending_write(&self) -> Result<StoreWrite, String> {
        let body = serde_json::to_string_pretty(&StoreFile {
            version: STORE_VERSION,
            grants: self.grants.clone(),
        })
        .map_err(|e| format!("Failed to serialize permission grants: {e}"))?;
        Ok(StoreWrite {
            path: self.path.clone(),
            body,
        })
    }
}

fn parse_grants(raw: &str) -> Result<Vec<StoredGrant>, String> {
    let unreadable = |e: serde_json::Error| format!("is unreadable ({e})");
    let StoreVersion { version } = serde_json::from_str(raw).map_err(unreadable)?;
    if version != STORE_VERSION {
        return Err(format!("has unsupported version {version}"));
    }
    let file: StoreFile = serde_json::from_str(raw).map_err(unreadable)?;
    Ok(file.grants)
}

pub struct StoreWrite {
    path: PathBuf,
    body: String,
}

impl StoreWrite {
    pub fn commit(self) -> Result<(), String> {
        atomic_write(&self.path, &self.body)
    }

    /// Fire-and-forget: the grant is already live in memory, so a decision
    /// never waits on disk. Off an executor the write runs inline, which is
    /// also what keeps the store tests deterministic.
    pub fn schedule(self) {
        let write = move || {
            if let Err(e) = self.commit() {
                log::warn!("Failed to persist permission grants: {e}");
            }
        };
        match tokio::runtime::Handle::try_current() {
            Ok(_) => {
                tauri::async_runtime::spawn_blocking(write);
            }
            Err(_) => write(),
        }
    }
}

fn unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

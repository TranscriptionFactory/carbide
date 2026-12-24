use std::ffi::OsString;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::AppHandle;

use crate::features::ai::tool_paths::real_location;
use crate::shared::constants::APP_DIR;
use crate::shared::storage::{self, lexically_normalize};
use crate::shared::vault_approvals::{content_hash, VaultApprovals};

/// The frontend matches this text, reads the question after it, and asks the user.
const LINKS_NOT_APPROVED: &str = "vault:carbide_links_not_approved";
const MAX_LINK_HOPS: usize = 40;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct OutsideLink {
    pub path: String,
    pub target: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct VaultLinkQuestion {
    pub vault_id: String,
    pub vault_path: String,
    pub links_hash: String,
    pub links: Vec<OutsideLink>,
}

impl VaultLinkQuestion {
    pub fn to_error(&self) -> String {
        match serde_json::to_string(self) {
            Ok(question) => format!("{LINKS_NOT_APPROVED}:{question}"),
            Err(e) => format!("cannot open {}: {e}", self.vault_path),
        }
    }

    fn refusal(&self) -> String {
        let links: Vec<String> = self
            .links
            .iter()
            .map(|link| format!("{} leads to {}", link.path, link.target))
            .collect();
        format!(
            "Cannot use the vault {}: it has links that lead out of the vault, and the user did not approve them ({}). Open this vault in Carbide one time and answer the question. Then try again.",
            self.vault_path,
            links.join(", ")
        )
    }
}

/// The links at `.carbide` and at its direct entries that lead out of the vault. A
/// linked `.carbide` folder counts one time, not again for each file in it.
pub fn outside_links(vault_path: &Path) -> Result<Vec<OutsideLink>, String> {
    let Ok(vault) = vault_path.canonicalize() else {
        return Ok(Vec::new());
    };
    let state_folder = vault.join(APP_DIR);
    let mut links = Vec::new();
    let mut known_folders = vec![vault];

    let state_target = target_of(&state_folder);
    if !is_below(&state_target, &known_folders) {
        links.push(link(PathBuf::from(APP_DIR), &state_target));
        known_folders.push(state_target);
    }
    for name in entry_names(&state_folder)? {
        let target = target_of(&state_folder.join(&name));
        if !is_below(&target, &known_folders) {
            links.push(link(Path::new(APP_DIR).join(name), &target));
        }
    }
    Ok(links)
}

fn link(path: PathBuf, target: &Path) -> OutsideLink {
    OutsideLink {
        path: storage::normalize_relative_path(&path),
        target: target.to_string_lossy().into_owned(),
    }
}

fn is_below(target: &Path, folders: &[PathBuf]) -> bool {
    folders.iter().any(|folder| target.starts_with(folder))
}

fn entry_names(folder: &Path) -> Result<Vec<OsString>, String> {
    let failed = |e: std::io::Error| format!("cannot read {}: {e}", folder.display());
    if !folder.is_dir() {
        return Ok(Vec::new());
    }
    let mut names = std::fs::read_dir(folder)
        .map_err(failed)?
        .map(|entry| entry.map(|entry| entry.file_name()))
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    names.sort();
    Ok(names)
}

fn target_of(path: &Path) -> PathBuf {
    real_location(path).unwrap_or_else(|| dead_link_target(path))
}

/// The place where a write through the dead link makes a file.
fn dead_link_target(link: &Path) -> PathBuf {
    let mut current = link.to_path_buf();
    for _ in 0..MAX_LINK_HOPS {
        let Ok(next) = std::fs::read_link(&current) else {
            break;
        };
        let folder = current.parent().unwrap_or(&current);
        let folder = folder.canonicalize().unwrap_or_else(|_| folder.to_path_buf());
        current = lexically_normalize(&folder.join(next));
    }
    real_location(&current).unwrap_or(current)
}

/// `None` when the vault has no such link, or the user approved these targets.
pub fn open_question(
    approvals: &VaultApprovals,
    vault_id: &str,
    vault_path: &Path,
) -> Result<Option<VaultLinkQuestion>, String> {
    let links = outside_links(vault_path)?;
    if links.is_empty() {
        return Ok(None);
    }
    let content = serde_json::to_string(&links).map_err(|e| e.to_string())?;
    if approvals.approves(vault_id, &content) {
        return Ok(None);
    }
    Ok(Some(VaultLinkQuestion {
        vault_id: vault_id.to_string(),
        vault_path: vault_path.to_string_lossy().into_owned(),
        links_hash: content_hash(&content),
        links,
    }))
}

pub fn check_open(
    approvals: &VaultApprovals,
    vault_id: &str,
    vault_path: &Path,
) -> Result<(), String> {
    match open_question(approvals, vault_id, vault_path)? {
        Some(question) => Err(question.to_error()),
        None => Ok(()),
    }
}

/// For MCP and the CLI, which cannot ask.
pub fn refusal_without_question(
    approvals: &VaultApprovals,
    vault_id: &str,
    vault_path: &Path,
) -> Option<String> {
    match open_question(approvals, vault_id, vault_path) {
        Ok(question) => question.map(|question| question.refusal()),
        Err(error) => Some(error),
    }
}

/// The trash refuses each link. An approved `.carbide` link gives it the real
/// folder, and a link at `trash` itself stays refused.
pub fn trash_root_behind_link(
    approvals: &VaultApprovals,
    vault_id: &str,
    vault_path: &Path,
    trash_root: PathBuf,
) -> PathBuf {
    let state_folder = vault_path.join(APP_DIR);
    let is_approved = matches!(open_question(approvals, vault_id, vault_path), Ok(None));
    if !is_approved || trash_root.parent() != Some(state_folder.as_path()) {
        return trash_root;
    }
    match (real_location(&state_folder), trash_root.file_name()) {
        (Some(real), Some(name)) => real.join(name),
        _ => trash_root,
    }
}

pub(crate) fn link_approvals(app: &AppHandle) -> Result<VaultApprovals, String> {
    let path = storage::store_path(app)?.with_file_name("vault_link_approvals.json");
    Ok(VaultApprovals::new(path))
}

/// An unknown vault passes: each caller has its own error for it.
pub(crate) fn refusal_for_vault(app: &AppHandle, vault_id: &str) -> Option<String> {
    let vault_path = storage::vault_path(app, vault_id).ok()?;
    match link_approvals(app) {
        Ok(approvals) => refusal_without_question(&approvals, vault_id, &vault_path),
        Err(error) => Some(error),
    }
}

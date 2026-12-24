use std::path::{Path, PathBuf};

use crate::features::ai::tool_paths::real_location;
use crate::features::markdown_lsp::vault_write::real_file_in_vault;
use crate::features::vault::link_approval::open_question;
use crate::shared::constants::APP_DIR;
use crate::shared::io_utils::{atomic_write_with_mode, current_mode, write_missing_file};
use crate::shared::vault_approvals::VaultApprovals;

const DEFAULT_CONFIG: &str = r#"# Carbide default rumdl configuration
# Rules tuned for GFM/Obsidian conventions

# Disable rules that conflict with wiki-links and Obsidian patterns
[MD033]
enabled = false

[MD041]
enabled = false

# Allow longer lines (common in notes)
[MD013]
line_length = 120
"#;

pub fn config_path(vault_path: &Path) -> PathBuf {
    vault_path.join(APP_DIR).join(".rumdl.toml")
}

pub fn write_default_config(vault_path: &Path) -> Result<(), anyhow::Error> {
    let path = config_path(vault_path);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if !path.exists() {
        write_missing_file(&path, DEFAULT_CONFIG).map_err(anyhow::Error::msg)?;
    }
    Ok(())
}

/// The file that a write to the config changes. A place out of the vault is an error,
/// unless the user approved the links of the vault.
fn config_target(
    approvals: &VaultApprovals,
    vault_id: &str,
    vault_path: &Path,
) -> Result<PathBuf, String> {
    let path = config_path(vault_path);
    if open_question(approvals, vault_id, vault_path)?.is_none() {
        if let Some(target) = real_location(&path) {
            return Ok(target);
        }
    }
    real_file_in_vault(vault_path, &path)
}

pub fn write_merged_config(
    approvals: &VaultApprovals,
    vault_id: &str,
    vault_path: &Path,
    user_overrides: &str,
) -> Result<(), anyhow::Error> {
    let path = config_path(vault_path);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let content = if user_overrides.is_empty() {
        DEFAULT_CONFIG.to_string()
    } else {
        format!("{DEFAULT_CONFIG}\n# User overrides\n{user_overrides}\n")
    };
    let target = config_target(approvals, vault_id, vault_path).map_err(anyhow::Error::msg)?;
    atomic_write_with_mode(&target, content.as_bytes(), current_mode(&target))
        .map_err(anyhow::Error::msg)
}

use std::path::{Path, PathBuf};

use crate::features::ai::tool_paths::real_location;

/// The file that a write to `path` changes. An error if the file or its folder is
/// not in the vault, because a vault from another person can hold any link.
pub(crate) fn real_file_in_vault(vault_path: &Path, path: &Path) -> Result<PathBuf, String> {
    real_folder_in_vault(vault_path, path)?;
    real_path_in_vault(vault_path, path)
}

/// The path of the entry itself: a rename or a delete of a link does not touch the
/// target of the link.
pub(crate) fn real_entry_in_vault(vault_path: &Path, path: &Path) -> Result<PathBuf, String> {
    let name = path
        .file_name()
        .ok_or_else(|| format!("{} names no file", path.display()))?;
    Ok(real_folder_in_vault(vault_path, path)?.join(name))
}

fn real_folder_in_vault(vault_path: &Path, path: &Path) -> Result<PathBuf, String> {
    let folder = path
        .parent()
        .ok_or_else(|| format!("{} has no folder", path.display()))?;
    real_path_in_vault(vault_path, folder)
}

fn real_path_in_vault(vault_path: &Path, path: &Path) -> Result<PathBuf, String> {
    let vault = std::fs::canonicalize(vault_path)
        .map_err(|e| format!("Cannot read the vault folder {}: {}", vault_path.display(), e))?;
    let real = real_location(path).ok_or_else(|| {
        format!(
            "{} is a link with no target. Carbide does not write through it.",
            path.display()
        )
    })?;
    if real.starts_with(&vault) {
        return Ok(real);
    }
    Err(format!(
        "{} leads to {}, which is not in the vault. Carbide does not write there.",
        path.display(),
        real.display()
    ))
}

/// The real path has no link, so the write replaces only a file of the vault.
pub(crate) fn write_vault_file(
    vault_path: &Path,
    path: &Path,
    content: &str,
) -> Result<(), String> {
    let file = real_file_in_vault(vault_path, path)?;
    file.parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| std::fs::write(&file, content))
        .map_err(|e| format!("Failed to write {}: {}", file.display(), e))
}

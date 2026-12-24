use crate::shared::constants;
use crate::shared::io_utils::write_missing_file;
use crate::shared::storage::{self, VaultMode};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use walkdir::WalkDir;

const TRASH_DIR: &str = "trash";
pub const TRASH_GRACE_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const META_FILE: &str = "meta.json";
const PAYLOAD_NAME: &str = "payload";
const GIT_IGNORE_FILE: &str = ".gitignore";

/// The entries that this run of the app made, each with the real path of its
/// file. The disk cannot hold this list: a vault from another person can have a
/// planted one.
static ENTRIES_OF_THIS_RUN: LazyLock<Mutex<HashMap<PathBuf, PathBuf>>> =
    LazyLock::new(Mutex::default);

fn entries_of_this_run() -> MutexGuard<'static, HashMap<PathBuf, PathBuf>> {
    ENTRIES_OF_THIS_RUN.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Debug, Serialize, Deserialize)]
struct TrashMeta {
    original_path: String,
    is_dir: bool,
    deleted_at_ms: i64,
    // The note stayed in the vault with a new text, and this entry has the old text.
    #[serde(default)]
    is_copy: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct TrashedEntry {
    pub trash_id: String,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct TrashListEntry {
    pub trash_id: String,
    pub original_path: String,
    pub is_dir: bool,
    pub is_copy: bool,
    pub deleted_at_ms: i64,
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct RestoredEntry {
    pub path: String,
    pub is_dir: bool,
    pub note_paths: Vec<String>,
}

// A browsed folder is not Carbide's to write state into, so its trash lives in
// the app's home state directory instead.
pub fn trash_root(mode: &VaultMode, vault_root: &Path, home: &Path, vault_id: &str) -> PathBuf {
    match mode {
        VaultMode::Vault => vault_root.join(constants::APP_DIR).join(TRASH_DIR),
        VaultMode::Browse => home
            .join(constants::APP_DIR)
            .join(TRASH_DIR)
            .join(vault_id),
    }
}

pub fn move_to_trash(
    trash_root: &Path,
    source_abs: &Path,
    original_rel: &str,
    now_ms: i64,
) -> Result<TrashedEntry, String> {
    let is_dir = std::fs::symlink_metadata(source_abs)
        .map_err(|e| format!("cannot delete {original_rel}: {e}"))?
        .is_dir();
    let meta = TrashMeta {
        original_path: original_rel.to_string(),
        is_dir,
        deleted_at_ms: now_ms,
        is_copy: false,
    };
    let moved = add_entry(trash_root, &meta, source_abs, |payload| {
        move_path(source_abs, payload).map_err(|error| PlaceError {
            is_source_complete: holds_all_of(source_abs, payload),
            error,
        })
    });
    moved.map_err(|PlaceError { error, is_source_complete }| {
        let state = if is_source_complete {
            ""
        } else {
            ". Some of its files are deleted already. The trash has a full copy"
        };
        format!("cannot delete {original_rel}: {error}{state}")
    })
}

/// Keeps the current text of a file that a caller is about to replace.
pub fn copy_to_trash(
    trash_root: &Path,
    source_abs: &Path,
    original_rel: &str,
    now_ms: i64,
) -> Result<TrashedEntry, String> {
    let meta = TrashMeta {
        original_path: original_rel.to_string(),
        is_dir: false,
        deleted_at_ms: now_ms,
        is_copy: true,
    };
    add_entry(trash_root, &meta, source_abs, |payload| {
        std::fs::copy(source_abs, payload)
            .map(|_| ())
            .map_err(|e| PlaceError::from(e.to_string()))
    })
    .map_err(|PlaceError { error, .. }| {
        format!("cannot change {original_rel}: cannot keep a copy of the old text: {error}")
    })
}

struct PlaceError {
    error: String,
    is_source_complete: bool,
}

impl From<String> for PlaceError {
    fn from(error: String) -> Self {
        Self {
            error,
            is_source_complete: true,
        }
    }
}

fn add_entry(
    trash_root: &Path,
    meta: &TrashMeta,
    source_abs: &Path,
    place_payload: impl FnOnce(&Path) -> Result<(), PlaceError>,
) -> Result<TrashedEntry, PlaceError> {
    ensure_trash_root(trash_root)?;
    let real_source = real_path_of(source_abs)?;
    let (trash_id, entry_dir) = create_entry_dir(trash_root, meta.deleted_at_ms)?;
    entries_of_this_run().insert(entry_dir.clone(), real_source);
    let placed = write_meta(&entry_dir, meta)
        .map_err(PlaceError::from)
        .and_then(|()| place_payload(&entry_dir.join(PAYLOAD_NAME)));
    if let Err(failure) = placed {
        if failure.is_source_complete {
            entries_of_this_run().remove(&entry_dir);
            let _ = std::fs::remove_dir_all(&entry_dir);
        }
        return Err(failure);
    }
    Ok(TrashedEntry { trash_id })
}

/// `false` also when the copy cannot be read, because the copy can then be the
/// only place of a file.
fn holds_all_of(source: &Path, copy: &Path) -> bool {
    let is_present = |path: &Path| std::fs::symlink_metadata(path).is_ok();
    if !is_present(source) || !is_present(copy) {
        return is_present(source);
    }
    WalkDir::new(copy).min_depth(1).into_iter().all(|entry| {
        entry.is_ok_and(|entry| {
            entry
                .path()
                .strip_prefix(copy)
                .is_ok_and(|relative| is_present(&source.join(relative)))
        })
    })
}

pub fn restore_from_trash(
    trash_root: &Path,
    vault_root: &Path,
    trash_id: &str,
) -> Result<RestoredEntry, String> {
    let entry_dir = entry_dir_for(trash_root, trash_id)?;
    let meta = read_meta(&entry_dir)
        .map_err(|e| format!("cannot restore trash entry {trash_id}: {e}"))?;
    let payload = entry_dir.join(PAYLOAD_NAME);
    let original = accepted_restore_target(vault_root, &entry_dir, &meta).map_err(|e| {
        format!(
            "cannot restore {}: {e}. The copy is in {}",
            meta.original_path,
            payload.display()
        )
    })?;
    if let Some(parent) = original.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("cannot restore {}: {e}", meta.original_path))?;
    }
    let restored_path = free_restore_path(vault_root, &meta)?;
    let target = super::service::safe_vault_abs(vault_root, &restored_path)?;
    move_path(&payload, &target)
        .map_err(|e| format!("cannot restore {}: {e}", meta.original_path))?;
    entries_of_this_run().remove(&entry_dir);
    let _ = std::fs::remove_dir_all(&entry_dir);
    Ok(RestoredEntry {
        note_paths: restored_note_paths(&target, &restored_path, meta.is_dir),
        path: restored_path,
        is_dir: meta.is_dir,
    })
}

fn accepted_restore_target(
    vault_root: &Path,
    entry_dir: &Path,
    meta: &TrashMeta,
) -> Result<PathBuf, String> {
    let target = super::service::safe_vault_abs(vault_root, &meta.original_path)?;
    if !returns_to_its_place(entry_dir, &target) {
        check_restore_target(vault_root, &target)?;
    }
    Ok(target)
}

/// A folder link can lead to a different folder since the delete.
fn returns_to_its_place(entry_dir: &Path, target: &Path) -> bool {
    let real_source = entries_of_this_run().get(entry_dir).cloned();
    real_source.is_some() && real_source == real_path_of(target).ok()
}

/// Follows the links of the folders, not a link at the path itself. The folders
/// at the end of the path can be missing.
fn real_path_of(path: &Path) -> Result<PathBuf, String> {
    let (present, real) = real_present_folder(path)?;
    let rest = path.strip_prefix(present).map_err(|e| e.to_string())?;
    Ok(real.join(rest))
}

fn real_present_folder(path: &Path) -> Result<(&Path, PathBuf), String> {
    let present = path
        .ancestors()
        .skip(1)
        .find(|folder| std::fs::symlink_metadata(folder).is_ok())
        .ok_or("its folder has no parent")?;
    let real = present
        .canonicalize()
        .map_err(|e| format!("{}: {e}", present.display()))?;
    Ok((present, real))
}

/// A vault from another person can hold a planted entry. Git puts no file below
/// `.git` on a clone, so a restore must not do it either.
fn check_restore_target(vault_root: &Path, target: &Path) -> Result<(), String> {
    let vault = super::service::canonical_vault_root(vault_root)?;
    let (_, real) = real_present_folder(target)?;
    let real_folder = real
        .strip_prefix(&vault)
        .map_err(|_| format!("its folder leads to {}, which is not in the vault", real.display()))?;
    let written = target.strip_prefix(&vault).map_err(|e| e.to_string())?;
    let is_in_git = |path: &Path| path.to_string_lossy().split(['/', '\\']).any(is_git_name);
    if is_in_git(real_folder) || is_in_git(written) {
        return Err("it is in a .git folder".to_string());
    }
    Ok(())
}

/// Windows and macOS open `.git` also under these names: other letter case, dots
/// and spaces at the end, a stream after `:`, the short name `git~1`, and
/// characters that the file system of macOS ignores.
fn is_git_name(segment: &str) -> bool {
    let is_ignored = |c: char| {
        matches!(c, '\u{200c}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
            | '\u{206a}'..='\u{206f}' | '\u{feff}')
    };
    let plain: String = segment.chars().filter(|c| !is_ignored(*c)).collect();
    let name = plain.split(':').next().unwrap_or_default();
    let name = name.trim_end_matches(['.', ' ']).to_ascii_lowercase();
    let is_short_name = name
        .strip_prefix("git~")
        .is_some_and(|number| !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()));
    name == ".git" || is_short_name
}

// An occupied original path restores next to it under the same de-duplicated
// name a new asset would get, so a restore never overwrites newer work.
fn free_restore_path(vault_root: &Path, meta: &TrashMeta) -> Result<String, String> {
    let (parent, name) = match meta.original_path.rsplit_once('/') {
        Some((parent, name)) => (Some(parent), name),
        None => (None, meta.original_path.as_str()),
    };
    let candidates: Box<dyn Iterator<Item = String>> = if meta.is_dir {
        Box::new(super::service::folder_name_candidates(name))
    } else {
        Box::new(super::service::filename_candidates(name))
    };
    for candidate in candidates {
        let relative = match parent {
            Some(parent) => format!("{parent}/{candidate}"),
            None => candidate,
        };
        let target = super::service::safe_vault_abs(vault_root, &relative)?;
        if std::fs::symlink_metadata(&target).is_err() {
            return Ok(relative);
        }
    }
    Err(format!("cannot restore {}: no free name next to it", meta.original_path))
}

/// The entries that a restore can use, the newest first.
pub fn list_trash(trash_root: &Path) -> Result<Vec<TrashListEntry>, String> {
    let mut listed: Vec<TrashListEntry> = entry_dirs(trash_root)?
        .iter()
        .filter_map(|entry_dir| match read_list_entry(entry_dir) {
            Ok(entry) => Some(entry),
            Err(e) => {
                log::warn!("Trash entry {} is not usable: {e}", entry_dir.display());
                None
            }
        })
        .collect();
    listed.sort_by(|a, b| {
        (b.deleted_at_ms, &b.trash_id).cmp(&(a.deleted_at_ms, &a.trash_id))
    });
    Ok(listed)
}

fn read_list_entry(entry_dir: &Path) -> Result<TrashListEntry, String> {
    let meta = read_meta(entry_dir)?;
    std::fs::symlink_metadata(entry_dir.join(PAYLOAD_NAME)).map_err(|e| e.to_string())?;
    let trash_id = entry_dir
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("the entry name is not text")?;
    Ok(TrashListEntry {
        trash_id: trash_id.to_string(),
        original_path: meta.original_path,
        is_dir: meta.is_dir,
        is_copy: meta.is_copy,
        deleted_at_ms: meta.deleted_at_ms,
        expires_at_ms: meta.deleted_at_ms.saturating_add(TRASH_GRACE_MS),
    })
}

/// Deletes the entries for good. An entry that is gone already is no error.
pub fn delete_entries(trash_root: &Path, trash_ids: &[String]) -> Result<(), String> {
    let entry_dirs = trash_ids
        .iter()
        .map(|trash_id| entry_dir_for(trash_root, trash_id))
        .collect::<Result<Vec<_>, _>>()?;
    for entry_dir in entry_dirs {
        match std::fs::remove_dir_all(&entry_dir) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                return Err(format!("cannot delete trash entry {}: {e}", entry_dir.display()))
            }
        }
    }
    Ok(())
}

/// Runs at each open of a vault with no question, so it deletes only what
/// Carbide made, and nothing if the trash is refused. An entry that a restore
/// refuses can be the only copy of a file, so it stays.
pub fn purge_expired(trash_root: &Path, vault_root: &Path, now_ms: i64) -> Result<usize, String> {
    if let Err(error) = check_trash_root(trash_root) {
        log::warn!("The trash is not purged: {error}");
        return Ok(0);
    }
    let mut purged = 0;
    for entry_dir in entry_dirs(trash_root)? {
        if !has_entry_name(&entry_dir) || !is_purgeable(&entry_dir, vault_root, now_ms) {
            continue;
        }
        match std::fs::remove_dir_all(&entry_dir) {
            Ok(()) => purged += 1,
            Err(e) => log::warn!("Failed to purge trash entry {}: {e}", entry_dir.display()),
        }
    }
    Ok(purged)
}

fn entry_dirs(trash_root: &Path) -> Result<Vec<PathBuf>, String> {
    check_trash_root(trash_root)?;
    match std::fs::read_dir(trash_root) {
        Ok(entries) => Ok(entries
            .flatten()
            .filter(|entry| entry.file_type().is_ok_and(|file_type| file_type.is_dir()))
            .map(|entry| entry.path())
            .collect()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("cannot read trash {}: {e}", trash_root.display())),
    }
}

fn ensure_trash_root(trash_root: &Path) -> Result<(), String> {
    check_trash_root(trash_root)?;
    std::fs::create_dir_all(trash_root).map_err(|e| e.to_string())?;
    let git_ignore = trash_root.join(GIT_IGNORE_FILE);
    if !git_ignore.exists() {
        if let Err(error) = write_missing_file(&git_ignore, "*\n") {
            log::warn!("The trash gets no .gitignore: {error}");
        }
    }
    Ok(())
}

fn create_entry_dir(trash_root: &Path, now_ms: i64) -> Result<(String, PathBuf), String> {
    for sequence in 0..1000 {
        let trash_id = format!("{now_ms}-{sequence}");
        let entry_dir = trash_root.join(&trash_id);
        match std::fs::create_dir(&entry_dir) {
            Ok(()) => return Ok((trash_id, entry_dir)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("no free trash entry id".to_string())
}

fn entry_dir_for(trash_root: &Path, trash_id: &str) -> Result<PathBuf, String> {
    check_trash_root(trash_root)?;
    let mut components = Path::new(trash_id).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) if !trash_root.join(trash_id).is_symlink() => {
            Ok(trash_root.join(trash_id))
        }
        _ => Err(format!("invalid trash entry id: {trash_id}")),
    }
}

/// A vault from another person can hold any link, and the trash deletes folders.
/// So the real trash must be in the folder that holds it: the vault, or the
/// state folder in the home folder for a browsed folder.
fn check_trash_root(trash_root: &Path) -> Result<(), String> {
    let refused = |reason: String| {
        Err(format!("the trash folder {} is refused: {reason}", trash_root.display()))
    };
    if trash_root.is_symlink() {
        return refused("it is a link".to_string());
    }
    let mut ancestors = trash_root.ancestors();
    let (Some(_), Some(parent), Some(holder)) =
        (ancestors.next(), ancestors.next(), ancestors.next())
    else {
        return refused("it is in no folder".to_string());
    };
    let Some(present) = [trash_root, parent]
        .into_iter()
        .find(|path| std::fs::symlink_metadata(path).is_ok())
    else {
        return Ok(());
    };
    match (present.canonicalize(), holder.canonicalize()) {
        (Ok(real), Ok(real_holder)) if real.starts_with(&real_holder) => Ok(()),
        (Ok(real), Ok(_)) => refused(format!("it leads to {}", real.display())),
        (Err(e), _) | (_, Err(e)) => refused(e.to_string()),
    }
}

fn has_entry_name(entry_dir: &Path) -> bool {
    let is_number = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    entry_dir
        .file_name()
        .and_then(|name| name.to_str())
        .and_then(|name| name.split_once('-'))
        .is_some_and(|(ms, sequence)| is_number(ms) && is_number(sequence))
}

fn write_meta(entry_dir: &Path, meta: &TrashMeta) -> Result<(), String> {
    let bytes = serde_json::to_vec(meta).map_err(|e| e.to_string())?;
    std::fs::write(entry_dir.join(META_FILE), bytes).map_err(|e| e.to_string())
}

fn read_meta(entry_dir: &Path) -> Result<TrashMeta, String> {
    let bytes = std::fs::read(entry_dir.join(META_FILE)).map_err(|e| e.to_string())?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

fn is_purgeable(entry_dir: &Path, vault_root: &Path, now_ms: i64) -> bool {
    read_meta(entry_dir).is_ok_and(|meta| {
        now_ms.saturating_sub(meta.deleted_at_ms) > TRASH_GRACE_MS
            && accepted_restore_target(vault_root, entry_dir, &meta).is_ok()
    })
}

// A browse-mode trash lives outside the browsed folder and can sit on another
// filesystem, where rename fails.
fn move_path(from: &Path, to: &Path) -> Result<(), String> {
    if std::fs::rename(from, to).is_ok() {
        return Ok(());
    }
    copy_recursively(from, to)?;
    if from.is_dir() {
        std::fs::remove_dir_all(from).map_err(|e| e.to_string())
    } else {
        std::fs::remove_file(from).map_err(|e| e.to_string())
    }
}

fn copy_recursively(from: &Path, to: &Path) -> Result<(), String> {
    for entry in WalkDir::new(from) {
        let entry = entry.map_err(|e| e.to_string())?;
        let relative = entry.path().strip_prefix(from).map_err(|e| e.to_string())?;
        let target = to.join(relative);
        if entry.file_type().is_dir() {
            std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
        } else {
            std::fs::copy(entry.path(), &target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn restored_note_paths(target: &Path, restored_path: &str, is_dir: bool) -> Vec<String> {
    if !is_dir {
        return if is_markdown(target) {
            vec![restored_path.to_string()]
        } else {
            Vec::new()
        };
    }
    let mut note_paths: Vec<String> = WalkDir::new(target)
        .into_iter()
        .filter_entry(|entry| !constants::is_excluded_folder(&entry.file_name().to_string_lossy()))
        .flatten()
        .filter(|entry| entry.file_type().is_file() && is_markdown(entry.path()))
        .filter_map(|entry| {
            let relative = entry.path().strip_prefix(target).ok()?;
            Some(format!(
                "{restored_path}/{}",
                storage::normalize_relative_path(relative)
            ))
        })
        .collect();
    note_paths.sort();
    note_paths
}

fn is_markdown(path: &Path) -> bool {
    path.extension().and_then(|extension| extension.to_str()) == Some("md")
}

use super::link_approval;
use crate::shared::storage;
use crate::shared::storage::{Vault, VaultEntry, VaultMode, VaultStore};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use walkdir::WalkDir;

fn canonicalize_path(path: &str) -> Result<String, String> {
    let p = PathBuf::from(path);
    let p = p.canonicalize().map_err(|e| e.to_string())?;
    Ok(p.to_string_lossy().to_string())
}

fn vault_name(path: &str) -> String {
    PathBuf::from(path)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string()
}

fn is_vault_path_available(path: &str) -> bool {
    use std::sync::mpsc;
    use std::time::Duration;

    let path = path.to_string();
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new()
        .name("vault-path-check".to_string())
        .spawn(move || {
            let result = std::fs::metadata(&path)
                .map(|metadata| metadata.is_dir())
                .unwrap_or(false);
            let _ = tx.send(result);
        })
        .ok();
    rx.recv_timeout(Duration::from_millis(500)).unwrap_or(false)
}

/// A folder on a drive that does not answer must not hold the check, so the
/// links are read only when the vault is available.
fn check_links_if_available(app: &AppHandle, vault_id: &str) -> Result<bool, String> {
    let Some(path) = storage::vault_path_by_id(&storage::load_store(app)?, vault_id) else {
        return Ok(false);
    };
    let is_available = is_vault_path_available(&path);
    if is_available {
        check_links(app, vault_id, &path)?;
    }
    Ok(is_available)
}

fn refresh_vault_availability(vault: &mut Vault) {
    vault.is_available = is_vault_path_available(&vault.path);
}

fn mark_vault_opened(vault: &mut Vault, opened_at: i64) {
    vault.last_opened_at = Some(opened_at);
}

fn load_note_count(app: &AppHandle, vault_id: &str) -> Option<u64> {
    let root = match storage::vault_path(app, vault_id) {
        Ok(path) => path,
        Err(error) => {
            log::warn!(
                "Failed to resolve vault path for note count {}: {}",
                vault_id,
                error
            );
            return None;
        }
    };

    let mut count = 0u64;
    for entry in WalkDir::new(&root)
        .follow_links(true)
        .max_depth(crate::shared::constants::MAX_VAULT_WALK_DEPTH)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !crate::shared::constants::is_excluded_folder(&name)
        })
        .filter_map(|e| e.ok())
    {
        if entry.file_type().is_file()
            && entry.path().extension().and_then(|e| e.to_str()) == Some("md")
        {
            count += 1;
        }
    }
    Some(count)
}

#[derive(Debug, Deserialize, Type)]
pub struct OpenVaultArgs {
    pub vault_path: String,
}

fn check_links(app: &AppHandle, vault_id: &str, vault_path: &str) -> Result<(), String> {
    link_approval::check_open(
        &link_approval::link_approvals(app)?,
        vault_id,
        Path::new(vault_path),
    )
}

#[tauri::command]
#[specta::specta]
pub async fn approve_vault_links(
    app: AppHandle,
    vault_id: String,
    links_hash: String,
) -> Result<(), String> {
    crate::shared::blocking::blocking("approve_vault_links", move || {
        link_approval::link_approvals(&app)?.approve(&vault_id, &links_hash)
    })
    .await
}

struct ResolvedPath {
    vault_path: String,
    raw_path: String,
    id: String,
}

fn resolve_open_path(args: &OpenVaultArgs) -> Result<ResolvedPath, String> {
    let vault_path = canonicalize_path(&args.vault_path).map_err(|e| {
        log::error!("Failed to canonicalize path {}: {}", args.vault_path, e);
        e
    })?;
    let meta = std::fs::metadata(&vault_path).map_err(|e| {
        log::error!("Failed to read metadata for {}: {}", vault_path, e);
        e.to_string()
    })?;
    if !meta.is_dir() {
        return Err("path is not a directory".to_string());
    }

    let id = storage::vault_id_for_path(&vault_path);
    Ok(ResolvedPath {
        vault_path,
        raw_path: args.vault_path.clone(),
        id,
    })
}

fn finish_open(
    app: &AppHandle,
    resolved: ResolvedPath,
    mode: VaultMode,
    reuse_note_count: bool,
) -> Result<Vault, String> {
    storage::update_store(app, |store| {
        let existing = store.vaults.iter().find(|v| v.vault.id == resolved.id);
        let created_at = existing
            .map(|v| v.vault.created_at)
            .unwrap_or_else(storage::now_ms);
        let note_count = if reuse_note_count {
            existing.and_then(|v| v.vault.note_count)
        } else {
            None
        };

        let vault = Vault {
            id: resolved.id.clone(),
            path: resolved.vault_path.clone(),
            name: vault_name(&resolved.raw_path),
            created_at,
            last_opened_at: Some(storage::now_ms()),
            note_count,
            is_available: true,
            mode,
        };

        upsert_vault(store, vault.clone());
        Ok(vault)
    })
}

fn upsert_vault(store: &mut VaultStore, mut vault: Vault) {
    let now = storage::now_ms();
    store.last_vault_id = Some(vault.id.clone());
    vault.last_opened_at = Some(now);

    if let Some(existing) = store.vaults.iter_mut().find(|v| v.vault.id == vault.id) {
        if vault.note_count.is_none() {
            vault.note_count = existing.vault.note_count;
        }
        existing.vault = vault;
        existing.last_opened_at = now;
        return;
    }

    store.vaults.push(VaultEntry {
        vault,
        last_opened_at: now,
    });
}

#[tauri::command]
#[specta::specta]
pub async fn open_vault(app: AppHandle, args: OpenVaultArgs) -> Result<Vault, String> {
    crate::shared::blocking::blocking("open_vault", move || open_vault_inner(app, args)).await
}

pub fn open_vault_inner(app: AppHandle, args: OpenVaultArgs) -> Result<Vault, String> {
    log::info!("Opening vault path={}", args.vault_path);
    let resolved = resolve_open_path(&args)?;
    check_links(&app, &resolved.id, &resolved.vault_path)?;
    finish_open(&app, resolved, VaultMode::Vault, true)
}

#[tauri::command]
#[specta::specta]
pub async fn open_vault_by_id(app: AppHandle, vault_id: String) -> Result<Vault, String> {
    crate::shared::blocking::blocking("open_vault_by_id", move || {
        open_vault_by_id_inner(app, vault_id)
    })
    .await
}

pub fn open_vault_by_id_inner(app: AppHandle, vault_id: String) -> Result<Vault, String> {
    log::info!("Opening vault by id vault_id={}", vault_id);
    let now = storage::now_ms();
    let is_available = check_links_if_available(&app, &vault_id)?;

    // update_store always persists, so the refreshed availability is saved even
    // when the vault turns out to be unavailable; the outcome is decided after.
    let vault = storage::update_store(&app, |store| {
        let entry = store
            .vaults
            .iter_mut()
            .find(|v| v.vault.id == vault_id)
            .ok_or_else(|| {
                log::error!("Vault not found: {}", vault_id);
                "vault not found".to_string()
            })?;

        entry.vault.is_available = is_available;
        if is_available {
            entry.last_opened_at = now;
            mark_vault_opened(&mut entry.vault, now);
        }
        Ok(entry.vault.clone())
    })?;

    if !vault.is_available {
        let message = format!("vault unavailable at path: {}", vault.path);
        log::warn!("Open vault by id skipped: {}", message);
        return Err(message);
    }
    Ok(vault)
}

#[tauri::command]
#[specta::specta]
pub async fn list_vaults(app: AppHandle) -> Result<Vec<Vault>, String> {
    crate::shared::blocking::blocking("list_vaults", move || list_vaults_inner(app)).await
}

pub fn list_vaults_inner(app: AppHandle) -> Result<Vec<Vault>, String> {
    log::info!("Listing vaults");
    let mut store = storage::load_store(&app)?;
    store
        .vaults
        .sort_by(|a, b| b.last_opened_at.cmp(&a.last_opened_at));
    let vaults = store
        .vaults
        .iter_mut()
        .map(|entry| {
            refresh_vault_availability(&mut entry.vault);
            let mut vault = entry.vault.clone();
            if vault.last_opened_at.is_none() {
                vault.last_opened_at = Some(entry.last_opened_at);
            }
            vault
        })
        .collect();
    Ok(vaults)
}

#[derive(Debug, Deserialize, Type)]
pub struct RememberLastArgs {
    pub vault_id: String,
}

#[derive(Debug, Deserialize, Type)]
pub struct RemoveVaultArgs {
    pub vault_id: String,
    #[serde(default)]
    pub delete_data: bool,
}

#[tauri::command]
#[specta::specta]
pub async fn remember_last_vault(app: AppHandle, args: RememberLastArgs) -> Result<(), String> {
    crate::shared::blocking::blocking("remember_last_vault", move || {
        remember_last_vault_inner(app, args)
    })
    .await
}

pub fn remember_last_vault_inner(app: AppHandle, args: RememberLastArgs) -> Result<(), String> {
    log::info!("Remembering last vault vault_id={}", args.vault_id);
    storage::update_store(&app, |store| {
        store.last_vault_id = Some(args.vault_id);
        Ok(())
    })
}

#[tauri::command]
#[specta::specta]
pub async fn remove_vault_from_registry(
    app: AppHandle,
    args: RemoveVaultArgs,
) -> Result<(), String> {
    crate::shared::blocking::blocking("remove_vault_from_registry", move || {
        remove_vault_from_registry_inner(app, args)
    })
    .await
}

pub fn remove_vault_from_registry_inner(
    app: AppHandle,
    args: RemoveVaultArgs,
) -> Result<(), String> {
    log::info!("Removing vault from registry vault_id={}", args.vault_id);
    storage::update_store(&app, |store| {
        store.vaults.retain(|entry| entry.vault.id != args.vault_id);
        if store.last_vault_id.as_deref() == Some(args.vault_id.as_str()) {
            store.last_vault_id = None;
        }
        Ok(())
    })?;
    if args.delete_data {
        let _ = crate::features::search::service::shutdown_worker_internal(&app, &args.vault_id);
        let db = crate::features::search::db::db_path(&app, &args.vault_id)?;
        if db.exists() {
            std::fs::remove_file(&db).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn get_last_vault_id(app: AppHandle) -> Result<Option<String>, String> {
    crate::shared::blocking::blocking("get_last_vault_id", move || get_last_vault_id_inner(app))
        .await
}

pub fn get_last_vault_id_inner(app: AppHandle) -> Result<Option<String>, String> {
    let store = storage::load_store(&app)?;
    Ok(store.last_vault_id)
}

#[tauri::command]
#[specta::specta]
pub async fn open_folder(app: AppHandle, args: OpenVaultArgs) -> Result<Vault, String> {
    crate::shared::blocking::blocking("open_folder", move || open_folder_inner(app, args)).await
}

pub fn open_folder_inner(app: AppHandle, args: OpenVaultArgs) -> Result<Vault, String> {
    log::info!("Opening folder path={}", args.vault_path);
    let resolved = resolve_open_path(&args)?;
    check_links(&app, &resolved.id, &resolved.vault_path)?;

    let mode = folder_mode(&resolved.vault_path, home_dir(&app).as_deref(), &storage::load_store(&app)?);
    let reuse_note_count = mode == VaultMode::Vault;

    finish_open(&app, resolved, mode, reuse_note_count)
}

fn home_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().home_dir().ok()?.canonicalize().ok()
}

pub(crate) fn folder_mode(
    canonical_path: &str,
    home: Option<&Path>,
    store: &VaultStore,
) -> VaultMode {
    let id = storage::vault_id_for_path(canonical_path);
    let is_registered_vault = store
        .vaults
        .iter()
        .any(|entry| entry.vault.id == id && entry.vault.mode == VaultMode::Vault);
    // The app keeps its own files in the `.carbide` folder of the home folder.
    let path = Path::new(canonical_path);
    let has_vault_data = home != Some(path) && path.join(".carbide").is_dir();

    if is_registered_vault || has_vault_data {
        VaultMode::Vault
    } else {
        VaultMode::Browse
    }
}

#[tauri::command]
#[specta::specta]
pub async fn is_vault_folder(app: AppHandle, args: OpenVaultArgs) -> Result<bool, String> {
    crate::shared::blocking::blocking("is_vault_folder", move || is_vault_folder_inner(app, args))
        .await
}

pub fn is_vault_folder_inner(app: AppHandle, args: OpenVaultArgs) -> Result<bool, String> {
    let resolved = resolve_open_path(&args)?;
    let mode = folder_mode(&resolved.vault_path, home_dir(&app).as_deref(), &storage::load_store(&app)?);
    Ok(mode == VaultMode::Vault)
}

#[derive(Debug, Deserialize, Type)]
pub struct PromoteToVaultArgs {
    pub vault_id: String,
}

#[tauri::command]
#[specta::specta]
pub async fn promote_to_vault(app: AppHandle, args: PromoteToVaultArgs) -> Result<Vault, String> {
    crate::shared::blocking::blocking("promote_to_vault", move || {
        promote_to_vault_inner(app, args)
    })
    .await
}

pub fn promote_to_vault_inner(app: AppHandle, args: PromoteToVaultArgs) -> Result<Vault, String> {
    log::info!("Promoting to vault vault_id={}", args.vault_id);
    check_links_if_available(&app, &args.vault_id)?;
    storage::update_store(&app, |store| {
        let entry = store
            .vaults
            .iter_mut()
            .find(|v| v.vault.id == args.vault_id)
            .ok_or_else(|| {
                log::error!("Vault not found for promote: {}", args.vault_id);
                "vault not found".to_string()
            })?;

        entry.vault.mode = VaultMode::Vault;
        Ok(entry.vault.clone())
    })
}

#[tauri::command]
#[specta::specta]
pub async fn refresh_note_count(app: AppHandle, vault_id: String) -> Result<Option<u64>, String> {
    crate::shared::blocking::blocking("refresh_note_count", move || {
        refresh_note_count_inner(app, vault_id)
    })
    .await
}

pub fn refresh_note_count_inner(app: AppHandle, vault_id: String) -> Result<Option<u64>, String> {
    let count = load_note_count(&app, &vault_id);
    if let Some(c) = count {
        storage::update_store(&app, |store| {
            if let Some(entry) = store.vaults.iter_mut().find(|v| v.vault.id == vault_id) {
                entry.vault.note_count = Some(c);
            }
            Ok(())
        })?;
    }
    Ok(count)
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct FileVaultResolution {
    pub vault_id: String,
    pub vault_path: String,
    pub relative_path: String,
}

#[tauri::command]
#[specta::specta]
pub async fn resolve_file_to_vault(
    app: AppHandle,
    file_path: String,
) -> Result<Option<FileVaultResolution>, String> {
    crate::shared::blocking::blocking("resolve_file_to_vault", move || {
        resolve_file_to_vault_inner(app, file_path)
    })
    .await
}

pub fn resolve_file_to_vault_inner(
    app: AppHandle,
    file_path: String,
) -> Result<Option<FileVaultResolution>, String> {
    log::info!("Resolving file to vault: {}", file_path);
    let canonical = canonicalize_path(&file_path)?;
    Ok(vault_of_file(&canonical, &storage::load_store(&app)?))
}

pub(crate) fn vault_of_file(canonical: &str, store: &VaultStore) -> Option<FileVaultResolution> {
    store.vaults.iter().find_map(|entry| {
        let vault = &entry.vault;
        let relative = Path::new(canonical).strip_prefix(&vault.path).ok()?;
        Some(FileVaultResolution {
            vault_id: vault.id.clone(),
            vault_path: vault.path.clone(),
            relative_path: relative.to_string_lossy().into_owned(),
        })
    })
}

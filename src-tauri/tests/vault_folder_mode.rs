use crate::features::vault::service::folder_mode;
use crate::shared::storage::{vault_id_for_path, Vault, VaultEntry, VaultMode, VaultStore};
use tempfile::TempDir;

fn store_with(path: &str, mode: VaultMode) -> VaultStore {
    VaultStore {
        vaults: vec![VaultEntry {
            vault: Vault {
                id: vault_id_for_path(path),
                path: path.to_string(),
                name: "Notes".to_string(),
                created_at: 0,
                last_opened_at: None,
                note_count: None,
                is_available: true,
                mode,
            },
            last_opened_at: 0,
        }],
        last_vault_id: None,
    }
}

fn path_of(dir: &TempDir) -> String {
    dir.path().to_string_lossy().to_string()
}

#[test]
fn a_new_folder_is_browsed() {
    let dir = TempDir::new().unwrap();
    assert!(folder_mode(&path_of(&dir), &VaultStore::default()) == VaultMode::Browse);
}

#[test]
fn a_folder_with_a_carbide_directory_is_a_vault() {
    let dir = TempDir::new().unwrap();
    std::fs::create_dir(dir.path().join(".carbide")).unwrap();
    let path = path_of(&dir);
    assert!(folder_mode(&path, &VaultStore::default()) == VaultMode::Vault);
    assert!(folder_mode(&path, &store_with(&path, VaultMode::Browse)) == VaultMode::Vault);
}

#[test]
fn a_file_named_carbide_does_not_make_a_vault() {
    let dir = TempDir::new().unwrap();
    std::fs::write(dir.path().join(".carbide"), "").unwrap();
    assert!(folder_mode(&path_of(&dir), &VaultStore::default()) == VaultMode::Browse);
}

#[test]
fn a_registered_vault_stays_a_vault_without_a_carbide_directory() {
    let dir = TempDir::new().unwrap();
    let path = path_of(&dir);
    assert!(folder_mode(&path, &store_with(&path, VaultMode::Vault)) == VaultMode::Vault);
    assert!(folder_mode(&path, &store_with(&path, VaultMode::Browse)) == VaultMode::Browse);
}

#[test]
fn a_vault_does_not_change_the_mode_of_its_subfolder() {
    let dir = TempDir::new().unwrap();
    let child = dir.path().join("child");
    std::fs::create_dir(&child).unwrap();
    let store = store_with(&path_of(&dir), VaultMode::Vault);
    assert!(folder_mode(&child.to_string_lossy(), &store) == VaultMode::Browse);
}

use crate::features::vault::service::{folder_mode, vault_of_file};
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
    assert!(folder_mode(&path_of(&dir), None, &VaultStore::default()) == VaultMode::Browse);
}

#[test]
fn a_folder_with_a_carbide_directory_is_a_vault() {
    let dir = TempDir::new().unwrap();
    std::fs::create_dir(dir.path().join(".carbide")).unwrap();
    let path = path_of(&dir);
    assert!(folder_mode(&path, None, &VaultStore::default()) == VaultMode::Vault);
    assert!(folder_mode(&path, None, &store_with(&path, VaultMode::Browse)) == VaultMode::Vault);
}

#[test]
fn a_file_named_carbide_does_not_make_a_vault() {
    let dir = TempDir::new().unwrap();
    std::fs::write(dir.path().join(".carbide"), "").unwrap();
    assert!(folder_mode(&path_of(&dir), None, &VaultStore::default()) == VaultMode::Browse);
}

#[test]
fn a_registered_vault_stays_a_vault_without_a_carbide_directory() {
    let dir = TempDir::new().unwrap();
    let path = path_of(&dir);
    assert!(folder_mode(&path, None, &store_with(&path, VaultMode::Vault)) == VaultMode::Vault);
    assert!(folder_mode(&path, None, &store_with(&path, VaultMode::Browse)) == VaultMode::Browse);
}

#[test]
fn a_vault_does_not_change_the_mode_of_its_subfolder() {
    let dir = TempDir::new().unwrap();
    let child = dir.path().join("child");
    std::fs::create_dir(&child).unwrap();
    let store = store_with(&path_of(&dir), VaultMode::Vault);
    assert!(folder_mode(&child.to_string_lossy(), None, &store) == VaultMode::Browse);
}

#[test]
fn the_home_folder_is_not_a_vault_because_the_app_keeps_its_own_files_there() {
    let home = TempDir::new().unwrap();
    std::fs::create_dir(home.path().join(".carbide")).unwrap();
    let path = path_of(&home);
    let mode = |store: &VaultStore| folder_mode(&path, Some(home.path()), store);
    assert!(mode(&VaultStore::default()) == VaultMode::Browse);
    assert!(mode(&store_with(&path, VaultMode::Browse)) == VaultMode::Browse);
    assert!(mode(&store_with(&path, VaultMode::Vault)) == VaultMode::Vault);
}

#[test]
fn a_vault_below_the_home_folder_stays_a_vault() {
    let home = TempDir::new().unwrap();
    let notes = home.path().join("notes");
    std::fs::create_dir_all(notes.join(".carbide")).unwrap();
    let mode = folder_mode(&notes.to_string_lossy(), Some(home.path()), &VaultStore::default());
    assert!(mode == VaultMode::Vault);
}

#[test]
fn a_folder_whose_name_starts_with_the_vault_name_is_outside_the_vault() {
    let store = store_with("/v/main", VaultMode::Vault);
    assert!(vault_of_file("/v/main2/x.md", &store).is_none());
    assert!(vault_of_file("/v/main.md", &store).is_none());
}

#[test]
fn a_file_of_a_vault_gets_its_path_in_the_vault() {
    for (vault, file, relative) in [
        ("/v/main", "/v/main/x.md", "x.md"),
        ("/v/main", "/v/main/a b/día.md", "a b/día.md"),
        ("/", "/x.md", "x.md"),
    ] {
        let found = vault_of_file(file, &store_with(vault, VaultMode::Vault)).unwrap();
        assert_eq!(found.vault_path, vault);
        assert_eq!(found.relative_path, relative);
    }
}

#[test]
fn a_file_goes_to_the_vault_that_holds_it_when_a_similar_name_comes_first() {
    let mut store = store_with("/v/main", VaultMode::Vault);
    store.vaults.extend(store_with("/v/main2", VaultMode::Vault).vaults);
    let found = vault_of_file("/v/main2/x.md", &store).unwrap();
    assert_eq!((found.vault_path.as_str(), found.relative_path.as_str()), ("/v/main2", "x.md"));
}

#![cfg(unix)]

use crate::features::notes::trash::{list_trash, move_to_trash, restore_from_trash};
use std::fs::{self, Permissions};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use tempfile::TempDir;

const NOW_MS: i64 = 1_800_000_000_000;

/// A read-only folder cannot be renamed, and nothing directly in it can be
/// deleted. So the trash copies it, as it does for a trash on another disk, and
/// the delete of the source stops there.
struct Vault {
    _dir: TempDir,
    root: PathBuf,
    read_only: Vec<PathBuf>,
}

impl Vault {
    fn new() -> Self {
        let dir = TempDir::new().unwrap();
        let root = dir.path().canonicalize().unwrap().join("vault");
        fs::create_dir(&root).unwrap();
        Self { _dir: dir, root, read_only: Vec::new() }
    }

    fn trash(&self) -> PathBuf {
        self.root.join(".carbide").join("trash")
    }

    fn write(&self, path: &str) {
        let abs = self.root.join(path);
        fs::create_dir_all(abs.parent().unwrap()).unwrap();
        fs::write(abs, path).unwrap();
    }

    fn lock(&mut self, path: &str) {
        let abs = self.root.join(path);
        fs::set_permissions(&abs, Permissions::from_mode(0o555)).unwrap();
        self.read_only.push(abs);
    }

    fn unlock(&mut self) {
        for path in self.read_only.drain(..) {
            let _ = fs::set_permissions(path, Permissions::from_mode(0o755));
        }
    }

    fn holds(&self, path: &str) -> bool {
        self.root.join(path).exists()
    }

    fn delete(&self, path: &str) -> String {
        move_to_trash(&self.trash(), &self.root.join(path), path, NOW_MS)
            .map(|_| ())
            .expect_err("the source cannot be deleted")
    }
}

impl Drop for Vault {
    fn drop(&mut self) {
        self.unlock();
    }
}

fn text(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

#[test]
fn a_delete_that_stops_in_the_middle_keeps_the_full_copy() {
    let mut vault = Vault::new();
    vault.write("proj/sub/one.md");
    vault.write("proj/sub/two.md");
    vault.lock("proj");

    let error = vault.delete("proj");

    assert!(!vault.holds("proj/sub/one.md"), "the delete did not start");
    assert!(vault.holds("proj/sub"));
    assert!(error.starts_with("cannot delete proj: "), "{error}");
    assert!(error.contains("The trash has a full copy"), "{error}");
    let entries = list_trash(&vault.trash()).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].original_path, "proj");

    vault.unlock();
    let restored =
        restore_from_trash(&vault.trash(), &vault.root, &entries[0].trash_id).unwrap();
    assert_eq!(restored.note_paths.len(), 2);
    for note in ["sub/one.md", "sub/two.md"] {
        let path = vault.root.join(&restored.path).join(note);
        assert_eq!(text(&path), format!("proj/{note}"));
    }
}

#[test]
fn a_delete_that_removes_only_an_empty_folder_keeps_the_copy() {
    let mut vault = Vault::new();
    fs::create_dir_all(vault.root.join("proj/empty/inner")).unwrap();
    vault.lock("proj");

    vault.delete("proj");

    assert!(!vault.holds("proj/empty/inner"), "the delete did not start");
    assert_eq!(list_trash(&vault.trash()).unwrap().len(), 1);
}

#[test]
fn a_delete_that_removes_nothing_leaves_no_entry() {
    let mut vault = Vault::new();
    vault.write("proj/locked/two.md");
    vault.lock("proj/locked");
    vault.lock("proj");

    for path in ["proj", "proj/locked/two.md"] {
        let error = vault.delete(path);

        assert!(error.starts_with(&format!("cannot delete {path}: ")), "{error}");
        assert!(!error.contains("full copy"), "{error}");
        assert!(vault.holds("proj/locked/two.md"));
        assert!(list_trash(&vault.trash()).unwrap().is_empty(), "{path}");
    }
}

#[test]
fn a_copy_that_stops_leaves_the_source_and_no_entry() {
    let mut vault = Vault::new();
    vault.write("proj/one.md");
    std::os::unix::fs::symlink("missing.md", vault.root.join("proj/two.md")).unwrap();
    vault.lock("proj");

    vault.delete("proj");

    assert!(vault.holds("proj/one.md"));
    assert!(list_trash(&vault.trash()).unwrap().is_empty());
}

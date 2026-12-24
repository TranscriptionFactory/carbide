#![cfg(unix)]

use crate::features::notes::trash::{
    copy_to_trash, delete_entries, list_trash, move_to_trash, purge_expired, restore_from_trash,
    trash_root, TRASH_GRACE_MS,
};
use crate::shared::storage::{now_ms, VaultMode};
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use tempfile::TempDir;

const OLD_MS: i64 = 1_600_000_000_000;

struct Fixture {
    _dir: TempDir,
    area: PathBuf,
    vault: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let dir = TempDir::new().expect("temp dir");
        let area = dir.path().canonicalize().expect("real path").join("documents");
        let vault = area.join("vault");
        fs::create_dir_all(&vault).expect("vault");
        write(&area.join("photos/a.txt"), "photo");
        write(&area.join(format!("{OLD_MS}-0/b.txt")), "named like an entry");
        write_entry(&area.join(format!("{OLD_MS}-1")), "note.md");
        Self { _dir: dir, area, vault }
    }

    fn trash(&self) -> PathBuf {
        trash_root(&VaultMode::Vault, &self.vault, &self.area, "id")
    }

    fn link_trash(&self, target: impl AsRef<Path>) {
        fs::create_dir_all(self.vault.join(".carbide")).expect("state folder");
        symlink(target, self.trash()).expect("link");
    }

    fn assert_nothing_outside_changed(&self) {
        assert_eq!(read(&self.area.join("photos/a.txt")), "photo");
        assert_eq!(
            read(&self.area.join(format!("{OLD_MS}-0/b.txt"))),
            "named like an entry"
        );
        assert_eq!(read(&self.area.join(format!("{OLD_MS}-1/payload"))), "old text");
        assert!(self.area.join(format!("{OLD_MS}-1/meta.json")).is_file());
        assert!(self.vault.is_dir());
        let mut names: Vec<_> = fs::read_dir(&self.area)
            .expect("area")
            .map(|entry| entry.expect("entry").file_name().into_string().expect("text"))
            .collect();
        names.sort();
        let expected = [format!("{OLD_MS}-0"), format!("{OLD_MS}-1"), "photos".into(), "vault".into()];
        assert_eq!(names, expected);
    }
}

fn write(path: &Path, content: &str) {
    fs::create_dir_all(path.parent().expect("parent")).expect("create parent");
    fs::write(path, content).expect("write");
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

fn write_entry(entry_dir: &Path, original_path: &str) {
    write(
        &entry_dir.join("meta.json"),
        &format!(r#"{{"original_path":"{original_path}","is_dir":false,"deleted_at_ms":{OLD_MS}}}"#),
    );
    write(&entry_dir.join("payload"), "old text");
}

// Each folder of a fixture is new, so the purge runs at a later time.
fn after_the_grace_period() -> i64 {
    now_ms() + 2 * TRASH_GRACE_MS
}

fn purge(trash: &Path, vault: &Path) -> Result<usize, String> {
    purge_expired(trash, vault, after_the_grace_period())
}

fn assert_every_operation_refuses(fixture: &Fixture) {
    let trash = fixture.trash();
    let note = fixture.vault.join("note.md");
    write(&note, "present");
    let id = format!("{OLD_MS}-1");
    let named = trash.to_string_lossy().into_owned();

    let errors = [
        list_trash(&trash).map(|_| ()).expect_err("list"),
        delete_entries(&trash, &[id.clone()]).expect_err("delete"),
        restore_from_trash(&trash, &fixture.vault, &id).map(|_| ()).expect_err("restore"),
        move_to_trash(&trash, &note, "note.md", OLD_MS).map(|_| ()).expect_err("move"),
        copy_to_trash(&trash, &note, "note.md", OLD_MS).map(|_| ()).expect_err("copy"),
    ];

    for error in errors {
        assert!(error.contains(&named), "the error does not name the path: {error}");
    }
    assert_eq!(read(&note), "present");
    fixture.assert_nothing_outside_changed();
}

#[test]
fn a_purge_through_a_trash_link_to_a_folder_deletes_nothing() {
    let fixture = Fixture::new();
    fixture.link_trash(&fixture.area);

    assert_eq!(purge(&fixture.trash(), &fixture.vault), Ok(0));

    fixture.assert_nothing_outside_changed();
}

#[test]
fn a_purge_through_a_relative_trash_link_deletes_nothing() {
    let fixture = Fixture::new();
    fixture.link_trash("../..");

    assert_eq!(purge(&fixture.trash(), &fixture.vault), Ok(0));

    fixture.assert_nothing_outside_changed();
}

#[test]
fn a_purge_through_a_state_folder_link_deletes_nothing() {
    let fixture = Fixture::new();
    let outside = TempDir::new().expect("temp dir");
    write_entry(&outside.path().join(format!("trash/{OLD_MS}-0")), "note.md");
    symlink(outside.path(), fixture.vault.join(".carbide")).expect("link");

    assert_eq!(purge(&fixture.trash(), &fixture.vault), Ok(0));

    assert_eq!(read(&outside.path().join(format!("trash/{OLD_MS}-0/payload"))), "old text");
}

#[test]
fn a_purge_through_a_trash_link_in_the_vault_deletes_nothing() {
    let fixture = Fixture::new();
    write_entry(&fixture.vault.join(format!("kept/{OLD_MS}-0")), "note.md");
    fixture.link_trash("../kept");

    assert_eq!(purge(&fixture.trash(), &fixture.vault), Ok(0));

    assert!(fixture.vault.join(format!("kept/{OLD_MS}-0/payload")).is_file());
}

#[test]
fn every_operation_refuses_a_trash_link() {
    let fixture = Fixture::new();
    fixture.link_trash("../..");

    assert_every_operation_refuses(&fixture);
}

#[test]
fn a_delete_through_a_state_folder_link_writes_nothing_outside() {
    let fixture = Fixture::new();
    let outside = TempDir::new().expect("temp dir");
    symlink(outside.path(), fixture.vault.join(".carbide")).expect("link");
    let note = fixture.vault.join("note.md");
    write(&note, "present");

    let error = move_to_trash(&fixture.trash(), &note, "note.md", OLD_MS).expect_err("refused");

    assert!(error.contains(&fixture.trash().to_string_lossy().into_owned()), "{error}");
    assert_eq!(read(&note), "present");
    assert_eq!(fs::read_dir(outside.path()).expect("outside").count(), 0);
}

#[test]
fn a_purge_deletes_only_entries_that_carbide_made() {
    let fixture = Fixture::new();
    let trash = fixture.trash();
    let expired = trash.join(format!("{OLD_MS}-0"));
    write_entry(&expired, "note.md");
    let kept = ["photos", "1600000000000", "1600000000000-x", "-1", "1-", "a-1", "+1-1", "1-1-1"];
    for name in kept {
        write_entry(&trash.join(name), "note.md");
    }
    let no_meta = trash.join(format!("{OLD_MS}-1"));
    write(&no_meta.join("payload"), "text");
    let bad_meta = trash.join(format!("{OLD_MS}-2"));
    write(&bad_meta.join("meta.json"), "{");

    assert_eq!(purge(&trash, &fixture.vault), Ok(1));

    assert!(!expired.exists());
    for name in kept {
        assert!(trash.join(name).join("payload").is_file(), "{name} was deleted");
    }
    assert!(no_meta.join("payload").is_file());
    assert!(bad_meta.join("meta.json").is_file());
}

#[test]
fn an_entry_that_is_a_link_is_not_an_entry() {
    let fixture = Fixture::new();
    let trash = fixture.trash();
    fs::create_dir_all(&trash).expect("trash");
    let id = format!("{OLD_MS}-1");
    symlink(fixture.area.join(&id), trash.join(&id)).expect("link");

    assert_eq!(purge(&trash, &fixture.vault), Ok(0));
    assert!(list_trash(&trash).expect("list").is_empty());
    assert!(restore_from_trash(&trash, &fixture.vault, &id).is_err());
    assert!(delete_entries(&trash, &[id.clone()]).is_err());

    assert!(trash.join(&id).is_symlink());
    fixture.assert_nothing_outside_changed();
}

#[test]
fn a_link_inside_an_expired_entry_does_not_lead_the_purge_outside() {
    let fixture = Fixture::new();
    let trash = fixture.trash();
    let entry = trash.join(format!("{OLD_MS}-0"));
    write_entry(&entry, "note.md");
    symlink(&fixture.area, entry.join("out")).expect("link");

    assert_eq!(purge(&trash, &fixture.vault), Ok(1));

    assert!(!entry.exists());
    fixture.assert_nothing_outside_changed();
}

#[test]
fn a_vault_that_is_opened_through_a_link_keeps_its_trash() {
    let fixture = Fixture::new();
    let links = TempDir::new().expect("temp dir");
    let vault = links.path().join("vault");
    symlink(&fixture.vault, &vault).expect("link");
    let trash = trash_root(&VaultMode::Vault, &vault, &fixture.area, "id");
    write(&vault.join("note.md"), "text");

    move_to_trash(&trash, &vault.join("note.md"), "note.md", OLD_MS).expect("delete");

    assert_eq!(list_trash(&trash).expect("list").len(), 1);
    assert_eq!(purge(&trash, &fixture.vault), Ok(1));
}

#[test]
fn a_browsed_folder_keeps_its_trash_in_the_home_folder_also_behind_a_state_folder_link() {
    for state_folder_is_link in [false, true] {
        let fixture = Fixture::new();
        let home = TempDir::new().expect("temp dir");
        let dotfiles = TempDir::new().expect("temp dir");
        if state_folder_is_link {
            symlink(dotfiles.path(), home.path().join(".carbide")).expect("link");
        }
        let trash = trash_root(&VaultMode::Browse, &fixture.vault, home.path(), "id");
        let note = fixture.vault.join("note.md");
        write(&note, "text");

        let first = move_to_trash(&trash, &note, "note.md", OLD_MS).expect("delete");
        restore_from_trash(&trash, &fixture.vault, &first.trash_id).expect("restore");
        assert_eq!(read(&note), "text");

        let second = move_to_trash(&trash, &note, "note.md", OLD_MS).expect("delete again");
        assert_eq!(list_trash(&trash).expect("list")[0].trash_id, second.trash_id);
        assert_eq!(purge(&trash, &fixture.vault), Ok(1));
        assert!(!fixture.vault.join(".carbide").exists());
    }
}

fn plant_entry(fixture: &Fixture, original_path: &str) -> String {
    let id = format!("{OLD_MS}-0");
    write_entry(&fixture.trash().join(&id), original_path);
    id
}

fn assert_restore_is_refused(fixture: &Fixture, original_path: &str) {
    let id = plant_entry(fixture, original_path);

    let error = restore_from_trash(&fixture.trash(), &fixture.vault, &id)
        .map(|restored| restored.path)
        .expect_err(original_path);

    assert!(error.contains(original_path), "{error}");
    assert!(fixture.trash().join(&id).join("payload").is_file(), "{original_path}");
}

#[test]
fn a_restore_puts_nothing_into_a_git_folder() {
    let fixture = Fixture::new();
    fs::create_dir_all(fixture.vault.join(".git/hooks")).expect("git folder");
    fs::create_dir_all(fixture.vault.join("sub")).expect("folder");
    symlink("../.git/hooks", fixture.vault.join("sub/tools")).expect("link");

    for path in [
        ".git/hooks/pre-commit",
        ".GIT/hooks/pre-commit",
        ".git",
        "sub/.git/config",
        "sub/tools/pre-commit",
        "sub/.git./config",
        "sub/.git /config",
        "sub/GIT~1/config",
        "sub/.git::$INDEX_ALLOCATION/config",
        "sub/.g\u{200c}it/config",
    ] {
        assert_restore_is_refused(&fixture, path);
    }

    assert_eq!(fs::read_dir(fixture.vault.join(".git/hooks")).expect("hooks").count(), 0);
    assert_eq!(fs::read_dir(fixture.vault.join("sub")).expect("sub").count(), 1);
}

#[test]
fn a_restore_does_not_leave_the_vault_through_a_folder_link() {
    let fixture = Fixture::new();
    symlink(&fixture.area, fixture.vault.join("docs")).expect("link");
    symlink("../missing", fixture.vault.join("dead")).expect("link");

    for path in ["docs/x.md", "docs/new/deep/x.md", "dead/x.md"] {
        assert_restore_is_refused(&fixture, path);
    }

    fixture.assert_nothing_outside_changed();
}

#[test]
fn a_restore_accepts_a_folder_link_that_stays_in_the_vault_and_a_hidden_file() {
    let fixture = Fixture::new();
    fs::create_dir_all(fixture.vault.join("real")).expect("folder");
    symlink("real", fixture.vault.join("alias")).expect("link");

    for path in [
        "alias/x.md",
        ".github/x.md",
        ".gitignore",
        ".carbide/bases/mine.json",
        "digit~1/git~x.md",
    ] {
        let id = plant_entry(&fixture, path);
        let restored = restore_from_trash(&fixture.trash(), &fixture.vault, &id).expect(path);
        assert_eq!(restored.path, path);
        assert_eq!(read(&fixture.vault.join(path)), "old text");
    }
}

#[test]
fn a_restore_of_a_hidden_file_replaces_no_file() {
    let fixture = Fixture::new();
    write(&fixture.vault.join(".envrc"), "present");
    let id = plant_entry(&fixture, ".envrc");

    let restored = restore_from_trash(&fixture.trash(), &fixture.vault, &id).expect("restore");

    assert_eq!(read(&fixture.vault.join(".envrc")), "present");
    assert_ne!(restored.path, ".envrc");
    assert_eq!(read(&fixture.vault.join(&restored.path)), "old text");
}

fn link_folder(fixture: &Fixture) -> TempDir {
    let linked = TempDir::new().expect("temp dir");
    write(&linked.path().join("plan.md"), "plan");
    symlink(linked.path(), fixture.vault.join("work")).expect("link");
    linked
}

fn delete(fixture: &Fixture, path: &str) -> String {
    move_to_trash(&fixture.trash(), &fixture.vault.join(path), path, OLD_MS)
        .expect("delete")
        .trash_id
}

#[test]
fn a_delete_of_this_run_in_a_linked_folder_can_be_undone() {
    let fixture = Fixture::new();
    let linked = link_folder(&fixture);
    let id = delete(&fixture, "work/plan.md");
    assert!(!linked.path().join("plan.md").exists());

    let restored = restore_from_trash(&fixture.trash(), &fixture.vault, &id).expect("restore");

    assert_eq!(restored.path, "work/plan.md");
    assert_eq!(read(&linked.path().join("plan.md")), "plan");
}

#[test]
fn a_restore_in_a_linked_folder_makes_the_deleted_folder_again_and_replaces_nothing() {
    let fixture = Fixture::new();
    let linked = link_folder(&fixture);
    write(&linked.path().join("sub/deep.md"), "deep");
    let deep = delete(&fixture, "work/sub/deep.md");
    fs::remove_dir(linked.path().join("sub")).expect("remove folder");
    let plan = delete(&fixture, "work/plan.md");
    write(&linked.path().join("plan.md"), "newer");

    restore_from_trash(&fixture.trash(), &fixture.vault, &deep).expect("restore folder");
    let restored = restore_from_trash(&fixture.trash(), &fixture.vault, &plan).expect("restore");

    assert_eq!(read(&linked.path().join("sub/deep.md")), "deep");
    assert_eq!(read(&linked.path().join("plan.md")), "newer");
    assert_eq!(read(&fixture.vault.join(&restored.path)), "plan");
}

#[test]
fn a_delete_of_this_run_does_not_follow_a_link_that_changed_later() {
    let fixture = Fixture::new();
    let _linked = link_folder(&fixture);
    let id = delete(&fixture, "work/plan.md");
    fs::remove_file(fixture.vault.join("work")).expect("remove link");
    symlink(&fixture.area, fixture.vault.join("work")).expect("other link");

    let error = restore_from_trash(&fixture.trash(), &fixture.vault, &id)
        .map(|restored| restored.path)
        .expect_err("other folder");

    assert!(error.contains("not in the vault"), "{error}");
    fixture.assert_nothing_outside_changed();
}

#[test]
fn a_refused_restore_names_the_copy_in_the_trash() {
    let fixture = Fixture::new();
    symlink(&fixture.area, fixture.vault.join("docs")).expect("link");
    let id = plant_entry(&fixture, "docs/x.md");

    let error = restore_from_trash(&fixture.trash(), &fixture.vault, &id)
        .map(|restored| restored.path)
        .expect_err("planted");

    let copy = fixture.trash().join(&id).join("payload");
    assert!(error.contains(&copy.to_string_lossy().into_owned()), "{error}");
}

#[test]
fn a_purge_keeps_an_entry_that_a_restore_refuses() {
    let fixture = Fixture::new();
    symlink(&fixture.area, fixture.vault.join("docs")).expect("link");
    let trash = fixture.trash();
    let refused = ["docs/x.md", ".git/config", "../x.md"];
    for (index, path) in refused.iter().enumerate() {
        write_entry(&trash.join(format!("{OLD_MS}-{index}")), path);
    }
    write_entry(&trash.join(format!("{OLD_MS}-9")), "note.md");

    assert_eq!(purge(&trash, &fixture.vault), Ok(1));

    for (index, path) in refused.iter().enumerate() {
        let copy = trash.join(format!("{OLD_MS}-{index}/payload"));
        assert!(copy.is_file(), "{path} was deleted");
    }
}

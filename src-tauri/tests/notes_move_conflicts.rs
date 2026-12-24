use crate::features::notes::service::{
    ensure_free_rename_target, move_items_in_vault, MoveConflictPolicy, MoveItem, MoveItemResult, MoveItemsArgs,
};
use crate::features::notes::trash::restore_from_trash;
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::TempDir;

struct Vault {
    _dir: TempDir,
    root: PathBuf,
    trash_root: PathBuf,
}

impl Vault {
    fn with_files(files: &[(&str, &str)]) -> Self {
        let dir = TempDir::new().expect("temp dir");
        let root = dir.path().canonicalize().expect("canonical root");
        let trash_root = root.join(".carbide").join("trash");
        for (rel, content) in files {
            let abs = root.join(rel);
            fs::create_dir_all(abs.parent().expect("parent")).expect("create parent");
            fs::write(abs, content).expect("write file");
        }
        Vault {
            _dir: dir,
            root,
            trash_root,
        }
    }

    fn move_into(
        &self,
        target_folder: &str,
        items: &[(&str, bool)],
        on_conflict: MoveConflictPolicy,
    ) -> Vec<MoveItemResult> {
        let args = MoveItemsArgs {
            vault_id: "move-conflicts".to_string(),
            items: items
                .iter()
                .map(|(path, is_folder)| MoveItem {
                    path: path.to_string(),
                    is_folder: *is_folder,
                })
                .collect(),
            target_folder: target_folder.to_string(),
            on_conflict,
        };
        move_items_in_vault(&self.root, &self.trash_root, &args).expect("move items")
    }

    fn undo(&self, result: &MoveItemResult) -> String {
        let trash_id = result
            .replaced_trash_id
            .as_deref()
            .expect("the replaced item has a trash id");
        restore_from_trash(&self.trash_root, &self.root, trash_id)
            .expect("restore")
            .path
    }

    fn read(&self, rel: &str) -> String {
        fs::read_to_string(self.root.join(rel)).unwrap_or_else(|e| panic!("read {rel}: {e}"))
    }

    fn exists(&self, rel: &str) -> bool {
        self.root.join(rel).exists()
    }

    fn trash_entry_count(&self) -> usize {
        fs::read_dir(&self.trash_root).map_or(0, |entries| {
            entries
                .flatten()
                .filter(|entry| entry.path().is_dir())
                .count()
        })
    }
}

fn only(results: Vec<MoveItemResult>) -> MoveItemResult {
    assert_eq!(results.len(), 1);
    results.into_iter().next().expect("one result")
}

#[test]
fn replacing_a_note_moves_the_old_note_to_the_trash_and_undo_restores_it() {
    let vault = Vault::with_files(&[("a.md", "moved"), ("archive/a.md", "old")]);

    let result = only(vault.move_into(
        "archive",
        &[("a.md", false)],
        MoveConflictPolicy::Replace,
    ));

    assert!(result.success, "{:?}", result.error);
    assert_eq!(result.new_path, "archive/a.md");
    assert_eq!(vault.read("archive/a.md"), "moved");
    assert!(!vault.exists("a.md"));
    assert_eq!(vault.trash_entry_count(), 1);

    assert_eq!(vault.undo(&result), "archive/a-2.md");
    assert_eq!(vault.read("archive/a-2.md"), "old");
    assert_eq!(vault.read("archive/a.md"), "moved");
}

#[test]
fn replacing_a_folder_moves_every_old_file_to_the_trash_and_undo_restores_them() {
    let vault = Vault::with_files(&[
        ("Projects/new.md", "new"),
        ("Archive/Projects/old.md", "old"),
        ("Archive/Projects/deep/nested/older.md", "older"),
        ("Archive/Projects/deep/image.png", "png"),
    ]);

    let result = only(vault.move_into(
        "Archive",
        &[("Projects", true)],
        MoveConflictPolicy::Replace,
    ));

    assert!(result.success, "{:?}", result.error);
    assert_eq!(vault.read("Archive/Projects/new.md"), "new");
    assert!(!vault.exists("Archive/Projects/old.md"));
    assert!(!vault.exists("Archive/Projects/deep"));

    assert_eq!(vault.undo(&result), "Archive/Projects-2");
    assert_eq!(vault.read("Archive/Projects-2/old.md"), "old");
    assert_eq!(
        vault.read("Archive/Projects-2/deep/nested/older.md"),
        "older"
    );
    assert_eq!(vault.read("Archive/Projects-2/deep/image.png"), "png");
    assert_eq!(vault.read("Archive/Projects/new.md"), "new");
}

#[test]
fn replacing_a_folder_that_contains_the_moved_item_is_refused_and_changes_nothing() {
    let vault = Vault::with_files(&[
        ("Archive/Projects/outer.md", "outer"),
        ("Archive/Projects/Projects/inner.md", "inner"),
    ]);

    let result = only(vault.move_into(
        "Archive",
        &[("Archive/Projects/Projects", true)],
        MoveConflictPolicy::Replace,
    ));

    assert!(!result.success);
    assert_eq!(
        result.error.as_deref(),
        Some("cannot replace a folder that contains the moved item")
    );
    assert_eq!(vault.read("Archive/Projects/outer.md"), "outer");
    assert_eq!(vault.read("Archive/Projects/Projects/inner.md"), "inner");
    assert_eq!(vault.trash_entry_count(), 0);
}

#[test]
fn keeping_both_moves_an_item_out_of_a_folder_of_the_same_name() {
    let vault = Vault::with_files(&[
        ("Archive/Projects/outer.md", "outer"),
        ("Archive/Projects/Projects/inner.md", "inner"),
    ]);

    let result = only(vault.move_into(
        "Archive",
        &[("Archive/Projects/Projects", true)],
        MoveConflictPolicy::KeepBoth,
    ));

    assert!(result.success, "{:?}", result.error);
    assert_eq!(result.new_path, "Archive/Projects-2");
    assert_eq!(vault.read("Archive/Projects-2/inner.md"), "inner");
    assert_eq!(vault.read("Archive/Projects/outer.md"), "outer");
}

#[test]
fn replacing_across_kinds_is_refused_and_keeps_both_items() {
    let vault = Vault::with_files(&[
        ("a.md", "note"),
        ("b/inside.md", "inside"),
        ("archive/a.md/inside.md", "folder named like a note"),
        ("archive/b", "file named like a folder"),
    ]);

    let results = vault.move_into(
        "archive",
        &[("a.md", false), ("b", true)],
        MoveConflictPolicy::Replace,
    );

    assert_eq!(results.len(), 2);
    assert!(results.iter().all(|result| !result.success));
    assert_eq!(vault.read("a.md"), "note");
    assert_eq!(vault.read("b/inside.md"), "inside");
    assert_eq!(
        vault.read("archive/a.md/inside.md"),
        "folder named like a note"
    );
    assert_eq!(vault.read("archive/b"), "file named like a folder");
    assert_eq!(vault.trash_entry_count(), 0);
}

#[cfg(unix)]
fn set_mode(path: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(mode)).expect("set permissions");
}

#[cfg(unix)]
#[test]
fn a_replace_whose_move_fails_puts_the_target_back() {
    let vault = Vault::with_files(&[
        ("locked/Projects/new.md", "new"),
        ("Archive/Projects/old.md", "old"),
    ]);
    set_mode(&vault.root.join("locked"), 0o555);

    let results = vault.move_into(
        "Archive",
        &[("locked/Projects", true)],
        MoveConflictPolicy::Replace,
    );
    set_mode(&vault.root.join("locked"), 0o755);

    let result = only(results);
    assert!(!result.success);
    assert_eq!(result.replaced_trash_id, None);
    assert_eq!(vault.read("Archive/Projects/old.md"), "old");
    assert_eq!(vault.read("locked/Projects/new.md"), "new");
    assert_eq!(vault.trash_entry_count(), 0);
}

#[cfg(unix)]
#[test]
fn a_replace_in_a_linked_folder_whose_move_fails_puts_the_target_back() {
    let vault = Vault::with_files(&[("locked/Projects/new.md", "new")]);
    let linked = TempDir::new().expect("temp dir");
    fs::create_dir_all(linked.path().join("Projects")).expect("folder");
    fs::write(linked.path().join("Projects/old.md"), "old").expect("file");
    link_to(&vault, &linked.path().to_string_lossy(), "Archive");
    set_mode(&vault.root.join("locked"), 0o555);

    let results = vault.move_into(
        "Archive",
        &[("locked/Projects", true)],
        MoveConflictPolicy::Replace,
    );
    set_mode(&vault.root.join("locked"), 0o755);

    let result = only(results);
    assert!(!result.success);
    assert_eq!(vault.read("Archive/Projects/old.md"), "old", "{:?}", result.error);
    assert_eq!(vault.trash_entry_count(), 0);
}

#[test]
fn keeping_both_uses_the_next_free_suffix_for_a_note() {
    let vault = Vault::with_files(&[
        ("a.md", "moved"),
        ("archive/a.md", "first"),
        ("archive/a-2.md", "second"),
    ]);

    let result = only(vault.move_into(
        "archive",
        &[("a.md", false)],
        MoveConflictPolicy::KeepBoth,
    ));

    assert!(result.success, "{:?}", result.error);
    assert_eq!(result.new_path, "archive/a-3.md");
    assert_eq!(result.replaced_trash_id, None);
    assert_eq!(vault.read("archive/a.md"), "first");
    assert_eq!(vault.read("archive/a-2.md"), "second");
    assert_eq!(vault.read("archive/a-3.md"), "moved");
    assert!(!vault.exists("a.md"));
}

#[test]
fn keeping_both_uses_the_next_free_suffix_for_a_folder_with_a_dot_in_its_name() {
    let vault = Vault::with_files(&[
        ("v1.0/new.md", "moved"),
        ("archive/v1.0/old.md", "first"),
        ("archive/v1.0-2/old.md", "second"),
    ]);

    let result = only(vault.move_into(
        "archive",
        &[("v1.0", true)],
        MoveConflictPolicy::KeepBoth,
    ));

    assert!(result.success, "{:?}", result.error);
    assert_eq!(result.new_path, "archive/v1.0-3");
    assert_eq!(vault.read("archive/v1.0-3/new.md"), "moved");
    assert_eq!(vault.read("archive/v1.0/old.md"), "first");
    assert_eq!(vault.read("archive/v1.0-2/old.md"), "second");
}

#[test]
fn keeping_both_keeps_two_moved_notes_that_share_a_name() {
    let vault = Vault::with_files(&[("x/a.md", "from x"), ("y/a.md", "from y"), ("in/b.md", "b")]);

    let results = vault.move_into(
        "in",
        &[("x/a.md", false), ("y/a.md", false)],
        MoveConflictPolicy::KeepBoth,
    );

    assert!(results.iter().all(|result| result.success));
    assert_eq!(vault.read("in/a.md"), "from x");
    assert_eq!(vault.read("in/a-2.md"), "from y");
}

#[test]
fn replacing_never_trashes_an_item_of_the_same_move() {
    let vault = Vault::with_files(&[
        ("x/a.md", "from x"),
        ("y/a.md", "from y"),
        ("in/a.md", "old"),
    ]);

    let results = vault.move_into(
        "in",
        &[("x/a.md", false), ("y/a.md", false)],
        MoveConflictPolicy::Replace,
    );

    assert!(results[0].success);
    assert!(!results[1].success);
    assert_eq!(vault.read("in/a.md"), "from x");
    assert_eq!(vault.read("y/a.md"), "from y");
    assert_eq!(vault.trash_entry_count(), 1);
    vault.undo(&results[0]);
    assert_eq!(vault.read("in/a-2.md"), "old");
}

#[test]
fn a_conflict_without_a_policy_fails_and_changes_nothing() {
    let vault = Vault::with_files(&[("a.md", "moved"), ("archive/a.md", "old")]);

    let result = only(vault.move_into("archive", &[("a.md", false)], MoveConflictPolicy::Fail));

    assert!(!result.success);
    assert_eq!(result.error.as_deref(), Some("target already exists"));
    assert_eq!(vault.read("a.md"), "moved");
    assert_eq!(vault.read("archive/a.md"), "old");
}

#[test]
fn a_move_without_a_conflict_keeps_the_name_under_every_policy() {
    for policy in [
        MoveConflictPolicy::Fail,
        MoveConflictPolicy::Replace,
        MoveConflictPolicy::KeepBoth,
    ] {
        let vault = Vault::with_files(&[("a.md", "moved"), ("archive/b.md", "b")]);

        let result = only(vault.move_into("archive", &[("a.md", false)], policy));

        assert!(result.success, "{policy:?}: {:?}", result.error);
        assert_eq!(result.new_path, "archive/a.md");
        assert_eq!(result.replaced_trash_id, None);
        assert_eq!(vault.trash_entry_count(), 0);
    }
}

#[cfg(unix)]
fn link_to(vault: &Vault, target: &str, link: &str) {
    let link_abs = vault.root.join(link);
    fs::create_dir_all(link_abs.parent().expect("parent")).expect("create parent");
    std::os::unix::fs::symlink(target, link_abs).expect("create link");
}

#[cfg(unix)]
#[test]
fn keeping_both_keeps_the_target_of_a_moved_link() {
    let vault = Vault::with_files(&[("b/x.md", "real"), ("b/foo/in.md", "inside")]);
    link_to(&vault, "../b/x.md", "a/x.md");
    link_to(&vault, "../b/foo", "a/foo");

    let results = vault.move_into(
        "b",
        &[("a/x.md", false), ("a/foo", true)],
        MoveConflictPolicy::KeepBoth,
    );

    assert!(results.iter().all(|result| result.success), "{results:?}");
    assert_eq!(results[0].new_path, "b/x-2.md");
    assert_eq!(results[1].new_path, "b/foo-2");
    assert_eq!(vault.read("b/x.md"), "real");
    assert_eq!(vault.read("b/foo/in.md"), "inside");
}

#[cfg(unix)]
#[test]
fn moving_a_note_onto_a_link_to_that_note_keeps_the_link() {
    let vault = Vault::with_files(&[("a/x.md", "real")]);
    link_to(&vault, "../a/x.md", "b/x.md");

    let kept = only(vault.move_into("b", &[("a/x.md", false)], MoveConflictPolicy::KeepBoth));

    assert_eq!(kept.new_path, "b/x-2.md");
    assert!(vault.root.join("b/x.md").is_symlink());
    assert_eq!(vault.read("b/x-2.md"), "real");
}

#[cfg(unix)]
#[test]
fn replacing_a_link_to_the_moved_note_is_refused_and_changes_nothing() {
    let vault = Vault::with_files(&[("a/x.md", "real")]);
    link_to(&vault, "../a/x.md", "b/x.md");

    let refused = only(vault.move_into("b", &[("a/x.md", false)], MoveConflictPolicy::Replace));

    assert!(!refused.success);
    assert_eq!(
        refused.error.as_deref(),
        Some("cannot replace an item with a link to the same item")
    );
    assert!(vault.root.join("b/x.md").is_symlink());
    assert_eq!(vault.read("a/x.md"), "real");
}

#[cfg(unix)]
#[test]
fn replacing_the_target_of_a_moved_link_is_refused_and_changes_nothing() {
    let vault = Vault::with_files(&[("b/x.md", "real"), ("b/foo/in.md", "inside")]);
    link_to(&vault, "../b/x.md", "a/x.md");
    link_to(&vault, "../b/foo", "a/foo");

    let results = vault.move_into(
        "b",
        &[("a/x.md", false), ("a/foo", true)],
        MoveConflictPolicy::Replace,
    );

    for result in &results {
        assert!(!result.success);
        assert_eq!(
            result.error.as_deref(),
            Some("cannot replace an item with a link to the same item")
        );
    }
    assert_eq!(vault.read("b/x.md"), "real");
    assert_eq!(vault.read("b/foo/in.md"), "inside");
    assert_eq!(vault.read("a/x.md"), "real");
    assert_eq!(vault.trash_entry_count(), 0);
}

#[cfg(unix)]
#[test]
fn a_move_from_a_linked_folder_into_the_same_folder_keeps_the_note() {
    for policy in [MoveConflictPolicy::Replace, MoveConflictPolicy::KeepBoth] {
        let vault = Vault::with_files(&[("b/x.md", "real")]);
        link_to(&vault, "b", "link");

        let result = only(vault.move_into("b", &[("link/x.md", false)], policy));

        assert!(result.success, "{policy:?}: {:?}", result.error);
        assert_eq!(result.new_path, "b/x.md");
        assert_eq!(vault.read("b/x.md"), "real");
        assert_eq!(vault.trash_entry_count(), 0);
    }
}

#[test]
fn replacing_a_folder_that_contains_another_selected_item_is_refused_in_each_order() {
    let folder = ("a/foo", true);
    let note = ("foo/bar.md", false);
    for items in [[folder, note], [note, folder]] {
        let vault = Vault::with_files(&[("foo/bar.md", "bar"), ("a/foo/new.md", "new")]);

        let results = vault.move_into("", &items, MoveConflictPolicy::Replace);

        let result_of = |path: &str| {
            results
                .iter()
                .find(|result| result.path == path)
                .expect("result of the item")
        };
        assert!(result_of("foo/bar.md").success, "{results:?}");
        assert_eq!(
            result_of("a/foo").error.as_deref(),
            Some("cannot replace an item that is or contains another selected item")
        );
        assert_eq!(vault.read("bar.md"), "bar");
        assert_eq!(vault.read("a/foo/new.md"), "new");
        assert!(vault.exists("foo"));
        assert_eq!(vault.trash_entry_count(), 0);
    }
}

#[test]
fn replacing_a_selected_item_that_stays_in_place_is_refused() {
    let vault = Vault::with_files(&[("x.md", "root"), ("a/x.md", "nested")]);

    let results = vault.move_into(
        "",
        &[("a/x.md", false), ("x.md", false)],
        MoveConflictPolicy::Replace,
    );

    assert!(results.iter().all(|result| !result.success), "{results:?}");
    assert_eq!(vault.read("x.md"), "root");
    assert_eq!(vault.read("a/x.md"), "nested");
    assert_eq!(vault.trash_entry_count(), 0);
}

#[test]
fn only_a_refusal_for_an_existing_target_says_that_the_target_exists() {
    let vault = Vault::with_files(&[
        ("a.md", "moved"),
        ("paper.pdf", "new pdf"),
        ("Projects/new.md", "new"),
        ("free.md", "free"),
        ("archive/a.md", "old"),
        ("archive/paper.pdf", "old pdf"),
        ("archive/Projects/old.md", "old"),
    ]);

    let results = vault.move_into(
        "archive",
        &[
            ("a.md", false),
            ("paper.pdf", false),
            ("Projects", true),
            ("missing.md", false),
            ("free.md", false),
        ],
        MoveConflictPolicy::Fail,
    );

    let outcome_of = |path: &str| {
        results
            .iter()
            .find(|result| result.path == path)
            .map(|result| (result.success, result.target_exists))
            .expect("result of the item")
    };
    assert_eq!(outcome_of("a.md"), (false, true));
    assert_eq!(outcome_of("paper.pdf"), (false, true));
    assert_eq!(outcome_of("Projects"), (false, true));
    assert_eq!(outcome_of("missing.md"), (false, false));
    assert_eq!(outcome_of("free.md"), (true, false));
    assert_eq!(vault.read("archive/a.md"), "old");
    assert_eq!(vault.read("archive/free.md"), "free");
}

#[test]
fn a_name_taken_by_an_item_of_the_same_move_is_not_an_existing_target() {
    let vault = Vault::with_files(&[("x/a.md", "from x"), ("y/a.md", "from y"), ("in/b.md", "b")]);

    let results = vault.move_into(
        "in",
        &[("x/a.md", false), ("y/a.md", false)],
        MoveConflictPolicy::Fail,
    );

    assert!(results[0].success);
    assert!(!results[1].success);
    assert!(!results[1].target_exists);
    assert_eq!(
        results[1].error.as_deref(),
        Some("another moved item has the same name")
    );
    assert_eq!(vault.read("in/a.md"), "from x");
    assert_eq!(vault.read("y/a.md"), "from y");
}

#[cfg(unix)]
#[test]
fn a_rename_onto_a_link_to_the_same_note_is_refused() {
    let vault = Vault::with_files(&[("a.md", "real")]);
    link_to(&vault, "a.md", "b.md");
    let (note, link) = (vault.root.join("a.md"), vault.root.join("b.md"));

    assert!(ensure_free_rename_target(&note, &link).is_err());
    assert!(ensure_free_rename_target(&link, &note).is_err());
    assert!(ensure_free_rename_target(&note, &vault.root.join("free.md")).is_ok());
    assert!(ensure_free_rename_target(&note, &note).is_ok());
}

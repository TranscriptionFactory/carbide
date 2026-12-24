use crate::features::notes::service::trash_file;
use crate::features::notes::trash::{
    copy_to_trash, delete_entries, list_trash, move_to_trash, purge_expired, restore_from_trash,
    trash_root, TRASH_GRACE_MS,
};
use crate::shared::storage::VaultMode;
use std::fs;
use std::path::{Path, PathBuf};
use tempfile::TempDir;

const NOW_MS: i64 = 1_800_000_000_000;

fn vault() -> (TempDir, PathBuf, PathBuf) {
    let dir = TempDir::new().expect("temp dir");
    let root = dir.path().canonicalize().expect("canonical root");
    let trash_root = root.join(".carbide").join("trash");
    (dir, root, trash_root)
}

fn write(root: &Path, rel: &str, content: &str) {
    let abs = root.join(rel);
    fs::create_dir_all(abs.parent().expect("parent")).expect("create parent");
    fs::write(abs, content).expect("write file");
}

fn entry_count(trash_root: &Path) -> usize {
    fs::read_dir(trash_root)
        .expect("read trash")
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .count()
}

#[test]
fn trashed_note_leaves_the_vault_and_restores_with_its_content() {
    let (_dir, root, trash_root) = vault();
    write(&root, "docs/alpha.md", "# Alpha");

    let trashed = move_to_trash(&trash_root, &root.join("docs/alpha.md"), "docs/alpha.md", NOW_MS)
        .expect("trash note");

    assert!(!root.join("docs/alpha.md").exists());
    assert_eq!(entry_count(&trash_root), 1);

    let restored = restore_from_trash(&trash_root, &root, &trashed.trash_id).expect("restore");

    assert_eq!(restored.path, "docs/alpha.md");
    assert!(!restored.is_dir);
    assert_eq!(restored.note_paths, vec!["docs/alpha.md".to_string()]);
    assert_eq!(
        fs::read_to_string(root.join("docs/alpha.md")).expect("read restored"),
        "# Alpha"
    );
    assert_eq!(entry_count(&trash_root), 0);
}

#[test]
fn trashed_folder_restores_every_file_and_lists_its_notes() {
    let (_dir, root, trash_root) = vault();
    write(&root, "proj/one.md", "one");
    write(&root, "proj/deep/two.md", "two");
    write(&root, "proj/deep/image.png", "png");

    let trashed =
        move_to_trash(&trash_root, &root.join("proj"), "proj", NOW_MS).expect("trash folder");
    assert!(!root.join("proj").exists());

    let restored = restore_from_trash(&trash_root, &root, &trashed.trash_id).expect("restore");

    assert!(restored.is_dir);
    assert_eq!(
        restored.note_paths,
        vec!["proj/deep/two.md".to_string(), "proj/one.md".to_string()]
    );
    assert_eq!(fs::read_to_string(root.join("proj/one.md")).expect("one"), "one");
    assert_eq!(
        fs::read_to_string(root.join("proj/deep/two.md")).expect("two"),
        "two"
    );
    assert_eq!(
        fs::read_to_string(root.join("proj/deep/image.png")).expect("png"),
        "png"
    );
}

#[test]
fn restore_recreates_a_parent_folder_that_was_removed_meanwhile() {
    let (_dir, root, trash_root) = vault();
    write(&root, "docs/alpha.md", "# Alpha");
    let trashed = move_to_trash(&trash_root, &root.join("docs/alpha.md"), "docs/alpha.md", NOW_MS)
        .expect("trash note");
    fs::remove_dir(root.join("docs")).expect("remove parent");

    restore_from_trash(&trash_root, &root, &trashed.trash_id).expect("restore");

    assert!(root.join("docs/alpha.md").is_file());
}

#[test]
fn restore_onto_an_occupied_note_path_uses_a_suffixed_name_and_keeps_both_copies() {
    let (_dir, root, trash_root) = vault();
    write(&root, "docs/alpha.md", "old");
    let trashed = move_to_trash(&trash_root, &root.join("docs/alpha.md"), "docs/alpha.md", NOW_MS)
        .expect("trash note");
    write(&root, "docs/alpha.md", "new");

    let restored = restore_from_trash(&trash_root, &root, &trashed.trash_id).expect("restore");

    assert_eq!(restored.path, "docs/alpha-2.md");
    assert_eq!(restored.note_paths, vec!["docs/alpha-2.md".to_string()]);
    assert_eq!(
        fs::read_to_string(root.join("docs/alpha-2.md")).expect("read restored"),
        "old"
    );
    assert_eq!(
        fs::read_to_string(root.join("docs/alpha.md")).expect("read current"),
        "new"
    );
    assert_eq!(entry_count(&trash_root), 0);
}

#[test]
fn restore_skips_suffixed_names_that_are_also_taken() {
    let (_dir, root, trash_root) = vault();
    write(&root, "alpha.md", "old");
    let trashed = move_to_trash(&trash_root, &root.join("alpha.md"), "alpha.md", NOW_MS)
        .expect("trash note");
    write(&root, "alpha.md", "new");
    write(&root, "alpha-2.md", "other");

    let restored = restore_from_trash(&trash_root, &root, &trashed.trash_id).expect("restore");

    assert_eq!(restored.path, "alpha-3.md");
    assert_eq!(fs::read_to_string(root.join("alpha-3.md")).expect("read"), "old");
    assert_eq!(fs::read_to_string(root.join("alpha-2.md")).expect("read"), "other");
}

#[test]
fn restore_onto_an_occupied_folder_path_uses_a_suffixed_name_and_lists_its_notes() {
    let (_dir, root, trash_root) = vault();
    write(&root, "area/proj.v1/one.md", "one");
    let trashed = move_to_trash(&trash_root, &root.join("area/proj.v1"), "area/proj.v1", NOW_MS)
        .expect("trash folder");
    write(&root, "area/proj.v1/fresh.md", "fresh");

    let restored = restore_from_trash(&trash_root, &root, &trashed.trash_id).expect("restore");

    assert_eq!(restored.path, "area/proj.v1-2");
    assert!(restored.is_dir);
    assert_eq!(restored.note_paths, vec!["area/proj.v1-2/one.md".to_string()]);
    assert_eq!(
        fs::read_to_string(root.join("area/proj.v1-2/one.md")).expect("read restored"),
        "one"
    );
    assert_eq!(
        fs::read_to_string(root.join("area/proj.v1/fresh.md")).expect("read current"),
        "fresh"
    );
    assert!(!root.join("area/proj.v1/one.md").exists());
}

#[test]
fn restore_rejects_ids_that_escape_the_trash() {
    let (_dir, root, trash_root) = vault();
    write(&root, "docs/alpha.md", "# Alpha");

    for trash_id in ["../docs", "a/b", "..", ""] {
        let error = restore_from_trash(&trash_root, &root, trash_id).expect_err("invalid id");
        assert!(error.contains("invalid trash entry id"), "{error}");
    }
    assert!(root.join("docs/alpha.md").is_file());
}

#[test]
fn two_deletes_in_the_same_millisecond_get_distinct_entries() {
    let (_dir, root, trash_root) = vault();
    write(&root, "a.md", "a");
    write(&root, "b.md", "b");

    let first = move_to_trash(&trash_root, &root.join("a.md"), "a.md", NOW_MS).expect("a");
    let second = move_to_trash(&trash_root, &root.join("b.md"), "b.md", NOW_MS).expect("b");

    assert_ne!(first.trash_id, second.trash_id);
    assert_eq!(entry_count(&trash_root), 2);
}

#[test]
fn deleting_a_missing_path_fails_and_leaves_no_entry() {
    let (_dir, root, trash_root) = vault();

    let error = move_to_trash(&trash_root, &root.join("gone.md"), "gone.md", NOW_MS)
        .expect_err("missing source");

    assert!(error.contains("gone.md"), "{error}");
    assert!(!trash_root.exists() || entry_count(&trash_root) == 0);
}

#[test]
fn trash_root_ignores_itself_for_git() {
    let (_dir, root, trash_root) = vault();
    write(&root, "a.md", "a");

    move_to_trash(&trash_root, &root.join("a.md"), "a.md", NOW_MS).expect("trash");

    assert_eq!(
        fs::read_to_string(trash_root.join(".gitignore")).expect("gitignore"),
        "*\n"
    );
}

#[test]
fn purge_removes_only_entries_past_the_grace_period() {
    let (_dir, root, trash_root) = vault();
    write(&root, "expired.md", "expired");
    write(&root, "boundary.md", "boundary");
    write(&root, "fresh.md", "fresh");
    move_to_trash(&trash_root, &root.join("expired.md"), "expired.md", NOW_MS).expect("expired");
    let boundary = move_to_trash(&trash_root, &root.join("boundary.md"), "boundary.md", NOW_MS + 1)
        .expect("boundary");
    let fresh = move_to_trash(
        &trash_root,
        &root.join("fresh.md"),
        "fresh.md",
        NOW_MS + TRASH_GRACE_MS,
    )
    .expect("fresh");

    let purged = purge_expired(&trash_root, &root, NOW_MS + TRASH_GRACE_MS + 1).expect("purge");

    assert_eq!(purged, 1);
    assert_eq!(entry_count(&trash_root), 2);
    assert!(trash_root.join(".gitignore").is_file());
    restore_from_trash(&trash_root, &root, &boundary.trash_id).expect("boundary survives");
    restore_from_trash(&trash_root, &root, &fresh.trash_id).expect("fresh survives");
}

#[test]
fn purge_of_a_missing_trash_is_a_no_op() {
    let (_dir, root, trash_root) = vault();

    assert_eq!(purge_expired(&trash_root, &root, NOW_MS).expect("purge"), 0);
}

#[test]
fn vault_trash_lives_in_the_hidden_state_dir_and_browse_trash_outside_the_folder() {
    let vault_root = Path::new("/vaults/work");
    let home = Path::new("/home/user");

    assert_eq!(
        trash_root(&VaultMode::Vault, vault_root, home, "abc"),
        PathBuf::from("/vaults/work/.carbide/trash")
    );
    assert_eq!(
        trash_root(&VaultMode::Browse, vault_root, home, "abc"),
        PathBuf::from("/home/user/.carbide/trash/abc")
    );
}

#[test]
fn restored_folder_lists_no_notes_from_app_state_dirs() {
    let (_dir, root, trash_root) = vault();
    write(&root, "proj/one.md", "one");
    write(&root, "proj/.git/notes.md", "internal");

    let trashed =
        move_to_trash(&trash_root, &root.join("proj"), "proj", NOW_MS).expect("trash folder");
    let restored = restore_from_trash(&trash_root, &root, &trashed.trash_id).expect("restore");

    assert_eq!(restored.note_paths, vec!["proj/one.md".to_string()]);
    assert!(root.join("proj/.git/notes.md").is_file());
}

#[test]
fn the_list_names_each_entry_with_the_newest_first() {
    let (_dir, root, trash_root) = vault();
    write(&root, "docs/alpha.md", "old");
    write(&root, "proj/one.md", "one");
    let copy = copy_to_trash(&trash_root, &root.join("docs/alpha.md"), "docs/alpha.md", NOW_MS)
        .expect("copy");
    let note = move_to_trash(
        &trash_root,
        &root.join("docs/alpha.md"),
        "docs/alpha.md",
        NOW_MS + 1,
    )
    .expect("trash note");
    let folder =
        move_to_trash(&trash_root, &root.join("proj"), "proj", NOW_MS + 2).expect("trash folder");

    let listed = list_trash(&trash_root).expect("list");

    let rows: Vec<_> = listed
        .iter()
        .map(|entry| {
            (
                entry.trash_id.as_str(),
                entry.original_path.as_str(),
                entry.is_dir,
                entry.is_copy,
                entry.deleted_at_ms - NOW_MS,
            )
        })
        .collect();
    assert_eq!(
        rows,
        vec![
            (folder.trash_id.as_str(), "proj", true, false, 2),
            (note.trash_id.as_str(), "docs/alpha.md", false, false, 1),
            (copy.trash_id.as_str(), "docs/alpha.md", false, true, 0),
        ]
    );
    assert_eq!(listed[0].expires_at_ms, NOW_MS + 2 + TRASH_GRACE_MS);
}

#[test]
fn the_list_leaves_out_what_a_restore_cannot_use() {
    let (_dir, root, trash_root) = vault();
    assert!(list_trash(&trash_root).expect("no trash yet").is_empty());

    write(&root, "a.md", "a");
    write(&root, "b.md", "b");
    let kept = move_to_trash(&trash_root, &root.join("a.md"), "a.md", NOW_MS).expect("trash a");
    let emptied = move_to_trash(&trash_root, &root.join("b.md"), "b.md", NOW_MS).expect("trash b");
    fs::remove_file(trash_root.join(&emptied.trash_id).join("payload")).expect("drop payload");
    fs::create_dir(trash_root.join("no-meta")).expect("entry with no meta");

    let listed = list_trash(&trash_root).expect("list");

    let ids: Vec<_> = listed.iter().map(|entry| &entry.trash_id).collect();
    assert_eq!(ids, vec![&kept.trash_id]);
}

#[test]
fn a_restored_copy_never_replaces_the_present_note() {
    let (_dir, root, trash_root) = vault();
    write(&root, "alpha.md", "old");
    let copy = copy_to_trash(&trash_root, &root.join("alpha.md"), "alpha.md", NOW_MS).expect("copy");
    write(&root, "alpha.md", "present");

    let restored = restore_from_trash(&trash_root, &root, &copy.trash_id).expect("restore");

    assert_eq!(restored.path, "alpha-2.md");
    assert_eq!(fs::read_to_string(root.join("alpha.md")).expect("present"), "present");
    assert_eq!(fs::read_to_string(root.join("alpha-2.md")).expect("old"), "old");
}

#[test]
fn a_delete_for_good_takes_only_the_named_entries() {
    let (_dir, root, trash_root) = vault();
    let ids: Vec<String> = ["a.md", "b.md", "c.md"]
        .iter()
        .map(|rel| {
            write(&root, rel, rel);
            move_to_trash(&trash_root, &root.join(rel), rel, NOW_MS).expect("trash").trash_id
        })
        .collect();

    delete_entries(&trash_root, &ids[..2]).expect("delete");
    delete_entries(&trash_root, &ids[..2]).expect("an entry that is gone is no error");

    let listed = list_trash(&trash_root).expect("list");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].trash_id, ids[2]);
}

#[test]
fn a_delete_for_good_refuses_an_id_that_leaves_the_trash_and_deletes_nothing() {
    let (_dir, root, trash_root) = vault();
    write(&root, "a.md", "a");
    write(&root, "docs/b.md", "b");
    let kept = move_to_trash(&trash_root, &root.join("a.md"), "a.md", NOW_MS)
        .expect("trash")
        .trash_id;
    let absolute = root.join("docs").to_string_lossy().into_owned();

    for bad in ["", ".", "..", "../../docs", absolute.as_str()] {
        let ids = [kept.clone(), bad.to_string()];
        assert!(delete_entries(&trash_root, &ids).is_err(), "{bad:?} was accepted");
    }

    assert_eq!(entry_count(&trash_root), 1);
    assert!(root.join("docs/b.md").is_file());
}

#[test]
fn a_saved_query_goes_to_the_trash_and_comes_back() {
    let (_dir, root, trash_root) = vault();
    write(&root, "urgent.query", "notes with #urgent");

    let trashed = trash_file(&root, &trash_root, "urgent.query").expect("trash query");
    assert!(!root.join("urgent.query").exists());
    let restored = restore_from_trash(&trash_root, &root, &trashed.trash_id).expect("restore");

    assert_eq!(restored.path, "urgent.query");
    assert!(restored.note_paths.is_empty());
    assert_eq!(
        fs::read_to_string(root.join("urgent.query")).expect("read"),
        "notes with #urgent"
    );
}

#[test]
fn a_file_move_to_the_trash_refuses_a_folder_and_a_missing_file() {
    let (_dir, root, trash_root) = vault();
    write(&root, "docs/a.md", "a");

    for rel in ["docs", "gone.query", "../out.query"] {
        assert!(trash_file(&root, &trash_root, rel).is_err(), "{rel} was accepted");
    }
    assert!(root.join("docs/a.md").is_file());
}

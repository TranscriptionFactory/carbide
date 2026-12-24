use crate::shared::io_utils::atomic_write;
use std::fs;
use std::path::Path;

fn names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[cfg(unix)]
#[test]
fn a_save_does_not_follow_a_link_that_has_the_name_of_the_note_and_tmp() {
    let outside = tempfile::tempdir().unwrap();
    let vault = tempfile::tempdir().unwrap();
    let foreign = outside.path().join("bashrc");
    fs::write(&foreign, "foreign").unwrap();
    std::os::unix::fs::symlink(&foreign, vault.path().join("note.md.tmp")).unwrap();

    atomic_write(vault.path().join("note.md"), "saved").unwrap();

    assert_eq!(fs::read_to_string(&foreign).unwrap(), "foreign");
    let note = vault.path().join("note.md");
    assert!(!note.is_symlink());
    assert_eq!(fs::read_to_string(note).unwrap(), "saved");
    assert_eq!(names(vault.path()), ["note.md", "note.md.tmp"]);
}

#[test]
fn a_save_keeps_a_user_file_that_has_the_name_of_the_note_and_tmp() {
    let vault = tempfile::tempdir().unwrap();
    let user_file = vault.path().join("note.md.tmp");
    fs::write(&user_file, "mine").unwrap();

    atomic_write(vault.path().join("note.md"), "saved").unwrap();

    assert_eq!(fs::read_to_string(&user_file).unwrap(), "mine");
}

#[test]
fn a_failed_save_leaves_only_the_files_of_the_user() {
    let vault = tempfile::tempdir().unwrap();
    fs::create_dir(vault.path().join("note.md")).unwrap();
    fs::write(vault.path().join("note.md.tmp"), "mine").unwrap();

    assert!(atomic_write(vault.path().join("note.md"), "saved").is_err());

    assert_eq!(names(vault.path()), ["note.md", "note.md.tmp"]);
}

#[cfg(unix)]
#[test]
fn a_note_with_the_longest_name_of_the_file_system_can_be_saved() {
    let vault = tempfile::tempdir().unwrap();
    let note = vault.path().join(format!("{}.md", "n".repeat(252)));
    fs::write(&note, "old").unwrap();

    atomic_write(&note, "saved").unwrap();

    assert_eq!(fs::read_to_string(note).unwrap(), "saved");
}

#[cfg(unix)]
#[test]
fn a_new_file_gets_the_default_mode_of_the_process() {
    use std::os::unix::fs::PermissionsExt;
    let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode();
    let vault = tempfile::tempdir().unwrap();
    let plain = vault.path().join("plain.md");
    fs::write(&plain, "").unwrap();

    atomic_write(vault.path().join("note.md"), "saved").unwrap();

    assert_eq!(mode(&vault.path().join("note.md")), mode(&plain));
}

#[cfg(windows)]
#[test]
fn a_save_replaces_a_note_that_a_different_program_has_open() {
    let vault = tempfile::tempdir().unwrap();
    let note = vault.path().join("note.md");
    fs::write(&note, "old").unwrap();
    let _reader = fs::File::open(&note).unwrap();

    atomic_write(&note, "saved").unwrap();

    assert_eq!(fs::read_to_string(&note).unwrap(), "saved");
    assert_eq!(names(vault.path()), ["note.md"]);
}

#[cfg(windows)]
#[test]
fn a_saved_file_has_no_temporary_attribute() {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_TEMPORARY: u32 = 0x100;
    let vault = tempfile::tempdir().unwrap();
    let note = vault.path().join("note.md");

    atomic_write(&note, "saved").unwrap();

    let attributes = fs::metadata(&note).unwrap().file_attributes();
    assert_eq!(attributes & FILE_ATTRIBUTE_TEMPORARY, 0);
}

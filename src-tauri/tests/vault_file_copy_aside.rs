use crate::features::notes::service::copy_app_file_aside;
use std::fs;
use tempfile::TempDir;

const FILE: &str = ".carbide/assistant/proposals.json";
const COPY: &str = ".carbide/assistant/proposals.json.corrupt-1";

fn vault_with(content: &[u8]) -> TempDir {
    let vault = TempDir::new().unwrap();
    fs::create_dir_all(vault.path().join(".carbide/assistant")).unwrap();
    fs::write(vault.path().join(FILE), content).unwrap();
    fs::write(vault.path().join("note.md"), "note").unwrap();
    vault
}

#[test]
fn copies_bytes_that_are_not_text() {
    let content = [b"{\"version\":1,".as_slice(), &[0, 0, 0xff, 0xfe, 0]].concat();
    let vault = vault_with(&content);

    copy_app_file_aside(vault.path(), FILE, COPY).unwrap();

    assert_eq!(fs::read(vault.path().join(COPY)).unwrap(), content);
    assert_eq!(fs::read(vault.path().join(FILE)).unwrap(), content);
}

#[test]
fn does_not_write_over_an_earlier_copy() {
    let vault = vault_with(b"second");
    fs::write(vault.path().join(COPY), "first").unwrap();

    let refusal = copy_app_file_aside(vault.path(), FILE, COPY).unwrap_err();

    assert!(refusal.contains(COPY), "{refusal}");
    assert_eq!(fs::read(vault.path().join(COPY)).unwrap(), b"first");
}

#[test]
fn refuses_each_path_outside_the_app_folder() {
    let vault = vault_with(b"{}");
    fs::create_dir(vault.path().join(".carbide-notes")).unwrap();
    fs::write(vault.path().join(".carbide-notes/a.md"), "a").unwrap();

    for (from, to) in [
        ("note.md", COPY),
        (".carbide-notes/a.md", COPY),
        (".carbide/../note.md", COPY),
        (FILE, "copy.md"),
        (FILE, ".carbide-notes/copy.md"),
        (FILE, ".carbide/../copy.md"),
    ] {
        assert!(
            copy_app_file_aside(vault.path(), from, to).is_err(),
            "{from} -> {to}"
        );
    }
    assert!(!vault.path().join(COPY).exists());
    assert!(!vault.path().join("copy.md").exists());
    assert!(!vault.path().join(".carbide-notes/copy.md").exists());
}

#[cfg(unix)]
#[test]
fn refuses_a_link_that_leaves_the_app_folder() {
    let vault = vault_with(b"{}");
    std::os::unix::fs::symlink(
        vault.path().join("note.md"),
        vault.path().join(".carbide/link.json"),
    )
    .unwrap();

    assert!(copy_app_file_aside(vault.path(), ".carbide/link.json", COPY).is_err());
    assert!(!vault.path().join(COPY).exists());
}

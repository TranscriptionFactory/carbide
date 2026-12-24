use crate::features::bases::service::{
    delete_view_file, write_note_property, write_view_file, BaseViewDefinition,
};
use crate::features::notes::trash::restore_from_trash;
use std::fs;
use std::path::PathBuf;
use tempfile::TempDir;

const BINARY: &[u8] = b"\x89PNG\r\n\x1a\n\x00\xff\xfe\x80";

fn vault_with(rel: &str, bytes: &[u8]) -> TempDir {
    let dir = TempDir::new().expect("temp dir");
    let abs = dir.path().join(rel);
    fs::create_dir_all(abs.parent().expect("parent")).expect("create parent");
    fs::write(abs, bytes).expect("write file");
    dir
}

fn trash_root(vault: &TempDir) -> PathBuf {
    vault.path().join(".carbide").join("trash")
}

fn view() -> BaseViewDefinition {
    serde_json::from_value(serde_json::json!({
        "name": "Mine",
        "query": { "filters": [], "sort": [], "limit": 100, "offset": 0 },
        "view_mode": "table"
    }))
    .expect("view definition")
}

#[test]
fn a_property_write_refuses_a_file_that_is_not_a_markdown_note() {
    for rel in ["image.png", "data.json", "docs/report.docx", "LICENSE", "a.md.bak"] {
        let vault = vault_with(rel, BINARY);

        let result = write_note_property(vault.path(), rel, "color", "blue", |text| text);

        let bytes = fs::read(vault.path().join(rel)).expect("read file");
        assert_eq!(bytes, BINARY, "{rel} changed");
        let error = result.expect_err(rel);
        assert!(error.contains(rel), "{error} does not name {rel}");
    }
}

#[test]
fn a_property_write_changes_a_markdown_note() {
    for rel in ["docs/demo.md", "docs/DEMO.MD"] {
        let vault = vault_with(rel, b"body\n");

        let updated =
            write_note_property(vault.path(), rel, "color", "blue", |text| text).expect(rel);

        assert_eq!(updated, "---\ncolor: blue\n---\nbody\n");
        let on_disk = fs::read_to_string(vault.path().join(rel)).expect("read note");
        assert_eq!(on_disk, updated);
    }
}

#[test]
fn a_view_save_or_delete_refuses_a_file_that_is_not_a_saved_view() {
    for rel in ["docs/demo.md", "data.json", ".carbide/settings.json", ".carbide/bases/a.md"] {
        let vault = vault_with(rel, b"original");

        let saved = write_view_file(vault.path(), rel, &view());
        let deleted = delete_view_file(vault.path(), &trash_root(&vault), rel);

        let bytes = fs::read(vault.path().join(rel)).expect("the file stays");
        assert_eq!(bytes, b"original", "{rel} changed");
        for error in [saved.expect_err(rel), deleted.expect_err(rel)] {
            assert!(error.contains(rel), "{error} does not name {rel}");
        }
    }
}

#[test]
fn a_saved_view_is_written_and_deleted() {
    let rel = ".carbide/bases/mine.json";
    let vault = vault_with(rel, b"{}");

    write_view_file(vault.path(), rel, &view()).expect("save view");
    let json = fs::read_to_string(vault.path().join(rel)).expect("read view");
    assert!(json.contains("\"name\": \"Mine\""));

    let trashed =
        delete_view_file(vault.path(), &trash_root(&vault), rel).expect("delete view");
    assert!(!vault.path().join(rel).exists());

    let restored =
        restore_from_trash(&trash_root(&vault), vault.path(), &trashed.trash_id).expect("restore");
    assert_eq!(restored.path, rel);
    let restored_json = fs::read_to_string(vault.path().join(rel)).expect("read restored view");
    assert_eq!(restored_json, json);
}

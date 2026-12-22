use crate::shared::buffer::BufferManager;

#[test]
fn a_buffer_can_hold_a_note_whose_file_does_not_exist() {
    let vault = tempfile::tempdir().expect("tempdir");
    let path = vault.path().join("deleted.md");
    let manager = BufferManager::new();

    let lines = manager.create_buffer("note_deleted.md".into(), &path, "one\ntwo");

    let buffer = manager.get_buffer("note_deleted.md").expect("buffer");
    assert_eq!(lines, 2);
    assert_eq!(buffer.rope.to_string(), "one\ntwo");
    assert_eq!(buffer.path, path.to_string_lossy());
    assert!(!path.exists());
}

#[test]
fn creating_buffers_evicts_the_oldest_one_at_the_limit() {
    let vault = tempfile::tempdir().expect("tempdir");
    let manager = BufferManager::new();

    for index in 0..21 {
        manager.create_buffer(format!("note_{index}"), &vault.path().join("a.md"), "");
    }

    assert!(manager.get_buffer("note_0").is_none());
    assert!(manager.get_buffer("note_1").is_some());
    assert!(manager.get_buffer("note_20").is_some());
}

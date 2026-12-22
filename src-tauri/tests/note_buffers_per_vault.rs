use crate::features::canvas::watched_board::WatchedBoard;
use crate::features::notes::service::safe_vault_abs_for_write;
use crate::shared::buffer::BufferManager;
use crate::shared::storage::vault_id_for_path;
use std::path::PathBuf;
use tempfile::TempDir;

struct Vault {
    dir: TempDir,
    id: String,
}

impl Vault {
    fn new() -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        let id = vault_id_for_path(&dir.path().to_string_lossy());
        Self { dir, id }
    }

    fn path(&self, note: &str) -> PathBuf {
        self.dir.path().join(note)
    }

    fn write(&self, note: &str, text: &str) {
        std::fs::write(self.path(note), text).expect("write");
    }

    fn read(&self, note: &str) -> String {
        std::fs::read_to_string(self.path(note)).expect("read")
    }
}

struct App {
    buffers: BufferManager,
    board: WatchedBoard,
    _config: TempDir,
}

impl App {
    fn new() -> Self {
        let config = tempfile::tempdir().expect("tempdir");
        Self {
            buffers: BufferManager::new(),
            board: WatchedBoard::load(config.path().join("watched-board.json")),
            _config: config,
        }
    }

    fn open(&self, vault: &Vault, note: &str) -> Result<String, String> {
        self.buffers.open_note(vault.dir.path(), &vault.id, note)
    }

    fn save(&self, vault: &Vault, note: &str, text: &str) -> Result<(), String> {
        let abs = safe_vault_abs_for_write(vault.dir.path(), note)?;
        self.buffers
            .save_note(&self.board, &vault.id, note, &abs, text)
    }
}

#[test]
fn saving_a_new_note_does_not_write_the_same_path_of_another_vault() {
    let (app, a, b) = (App::new(), Vault::new(), Vault::new());
    a.write("Ideas.md", "text of A");
    app.open(&a, "Ideas.md").expect("open in A");
    b.write("Ideas.md", "first text of B");

    app.save(&b, "Ideas.md", "second text of B").expect("save in B");

    assert_eq!(a.read("Ideas.md"), "text of A");
    assert_eq!(b.read("Ideas.md"), "second text of B");
}

#[test]
fn a_note_open_in_two_vaults_saves_to_each_vault() {
    let (app, a, b) = (App::new(), Vault::new(), Vault::new());
    a.write("Ideas.md", "A");
    b.write("Ideas.md", "B");
    app.open(&a, "Ideas.md").expect("open in A");
    app.open(&b, "Ideas.md").expect("open in B");

    app.save(&a, "Ideas.md", "A2").expect("save in A");
    app.save(&b, "Ideas.md", "B2").expect("save in B");

    assert_eq!(a.read("Ideas.md"), "A2");
    assert_eq!(b.read("Ideas.md"), "B2");
}

#[test]
fn saving_a_note_with_no_buffer_and_no_file_creates_the_file() {
    let (app, vault) = (App::new(), Vault::new());

    app.save(&vault, "folder/deleted.md", "restored").expect("save");

    assert_eq!(vault.read("folder/deleted.md"), "restored");
}

#[test]
fn saving_over_a_binary_document_is_refused() {
    let (app, vault) = (App::new(), Vault::new());
    for note in ["paper.pdf", "book.epub"] {
        vault.write(note, "binary");

        assert!(app.open(&vault, note).is_err());
        assert!(app.save(&vault, note, "text").is_err());

        assert_eq!(vault.read(note), "binary");
    }
}

#[test]
fn saving_an_open_note_at_the_buffer_limit_evicts_no_other_note() {
    let (app, vault) = (App::new(), Vault::new());
    for index in 0..20 {
        let note = format!("{index}.md");
        vault.write(&note, "text");
        app.open(&vault, &note).expect("open");
    }

    app.save(&vault, "19.md", "edited").expect("save");

    assert_eq!(app.buffers.buffers.lock().unwrap().len(), 20);
    assert_eq!(vault.read("19.md"), "edited");
}

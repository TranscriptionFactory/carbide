use crate::features::canvas::watched_board::WatchedBoard;
use crate::features::notes::service::safe_vault_abs_for_write;
use crate::shared::buffer::{open_note, save_note, BufferManager};
use std::path::PathBuf;
use tempfile::TempDir;

struct Vault {
    dir: TempDir,
}

impl Vault {
    fn new() -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        Self { dir }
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
        open_note(vault.dir.path(), note)
    }

    fn save(&self, vault: &Vault, note: &str, text: &str) -> Result<(), String> {
        let abs = safe_vault_abs_for_write(vault.dir.path(), note)?;
        save_note(&self.board, &abs, text)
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
fn saving_a_note_at_the_buffer_limit_evicts_no_document() {
    let (app, vault) = (App::new(), Vault::new());
    for index in 0..20 {
        let note = format!("{index}.md");
        vault.write(&note, "text");
        app.buffers.create_buffer(format!("document-{index}"), &vault.path(&note), "text");
    }

    app.save(&vault, "19.md", "edited").expect("save");

    assert_eq!(app.buffers.buffers.lock().unwrap().len(), 20);
    assert_eq!(vault.read("19.md"), "edited");
}

#[test]
fn an_open_and_a_save_of_a_note_leave_no_buffer_in_memory() {
    let (app, vault) = (App::new(), Vault::new());
    vault.write("a.md", "text");

    app.open(&vault, "a.md").expect("open");
    app.save(&vault, "a.md", "edited").expect("save");

    assert!(app.buffers.buffers.lock().unwrap().is_empty());
}

#[test]
fn many_saves_at_one_time_each_write_their_own_text() {
    let (app, vault) = (App::new(), Vault::new());

    std::thread::scope(|scope| {
        for index in 0..60 {
            let (app, vault) = (&app, &vault);
            scope.spawn(move || {
                let note = format!("{index}.md");
                for round in 0..5 {
                    let text = format!("{index} {round}");
                    app.save(vault, &note, &text).expect("save");
                    assert_eq!(vault.read(&note), text);
                }
            });
        }
    });
}

#[test]
fn a_note_that_became_binary_while_it_was_open_is_not_replaced() {
    let (app, vault) = (App::new(), Vault::new());
    let binary = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
    vault.write("a.md", "text");
    app.open(&vault, "a.md").expect("open");
    std::fs::write(vault.path("a.md"), binary).expect("write");

    let error = app.save(&vault, "a.md", "edited").expect_err("a binary file");

    assert!(error.contains("a.md") && error.contains("not text"), "{error}");
    assert_eq!(std::fs::read(vault.path("a.md")).expect("read"), binary);
}

#[test]
fn a_note_that_carbide_wrote_with_a_nul_can_be_saved_again() {
    let (app, vault) = (App::new(), Vault::new());

    app.save(&vault, "a.md", "one\0two").expect("first save");
    app.save(&vault, "a.md", "one two").expect("second save");

    assert_eq!(vault.read("a.md"), "one two");
}

#[test]
fn a_note_in_an_old_encoding_can_be_saved() {
    let (app, vault) = (App::new(), Vault::new());
    std::fs::write(vault.path("a.md"), b"Le caf\xe9 est tr\xe8s bon").expect("write");

    let text = app.open(&vault, "a.md").expect("open");
    app.save(&vault, "a.md", &format!("{text}!")).expect("save");

    assert_eq!(vault.read("a.md"), "Le café est très bon!");
}

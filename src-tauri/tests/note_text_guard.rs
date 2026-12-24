use crate::features::bases::service::write_note_property;
use crate::features::notes::service::{read_absolute_text_file_inner, read_vault_text};
use crate::features::tasks::service::{
    add_task_to_file, update_task_due_date_in_file, update_task_state_in_file,
};
use crate::features::tasks::types::TaskStatus;
use crate::shared::buffer::{open_note, read_note_text};
use std::path::{Path, PathBuf};
use tempfile::TempDir;

const ZIP_BYTES: &[u8] = b"PK\x03\x04\x14\x00\x06\x00\x08\x00\x00\x00!\x00\xdf\xa4\xd2lZ\x01\x81\x8d";

fn vault_file(name: &str, bytes: &[u8]) -> (TempDir, PathBuf) {
    let vault = TempDir::new().expect("vault");
    let path = vault.path().join(name);
    std::fs::write(&path, bytes).expect("write");
    (vault, path)
}

fn every_byte() -> Vec<u8> {
    (0..=255).collect()
}

fn utf16_le_with_mark(text: &str) -> Vec<u8> {
    let mut bytes = vec![0xff, 0xfe];
    bytes.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
    bytes
}

#[test]
fn a_binary_file_is_refused_and_keeps_its_bytes() {
    let cases: [(&str, Vec<u8>); 7] = [
        ("report.docx", ZIP_BYTES.to_vec()),
        ("BINFILE", every_byte()),
        ("photo.unknown", b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR".to_vec()),
        ("note.md", ZIP_BYTES.to_vec()),
        ("high-bytes-only", vec![0x81, 0x8d, 0x8f, 0x90, 0x9d, 0xff]),
        ("text-then-nul", b"plain ascii\x00\x00\x00".to_vec()),
        ("utf16-without-mark", b"h\x00i\x00".to_vec()),
    ];
    for (name, bytes) in cases {
        let (_vault, path) = vault_file(name, &bytes);

        let error = read_note_text(&path).expect_err(name);

        assert!(error.contains(&path.display().to_string()), "{error}");
        assert!(error.contains("not text"), "{error}");
        assert_eq!(std::fs::read(&path).expect("read"), bytes, "{name}");
    }
}

#[test]
fn a_binary_file_does_not_open_as_a_note() {
    let (vault, path) = vault_file("report.docx", ZIP_BYTES);

    let error = open_note(vault.path(), "report.docx").expect_err("a binary file is not a note");

    assert!(error.contains("not text"), "{error}");
    assert_eq!(std::fs::read(path).expect("read"), ZIP_BYTES);
}

#[test]
fn a_text_file_opens_in_each_encoding_that_decodes_without_loss() {
    let russian = "Привет, это обычный текст на русском языке.";
    let japanese = "これは日本語の文章です。今日は天気がいいです。";
    let cases: [(&str, Vec<u8>, &str); 9] = [
        ("empty", Vec::new(), ""),
        ("LICENSE", "Größe\t1\r\n".into(), "Größe\t1\r\n"),
        ("ansi.log", b"\x1b[31mred\x1b[0m".to_vec(), "\x1b[31mred\x1b[0m"),
        ("marked.md", "\u{feff}# Título".into(), "# Título"),
        ("utf16", utf16_le_with_mark("# Título"), "# Título"),
        ("latin.txt", b"Le caf\xe9 est tr\xe8s bon".to_vec(), "Le café est très bon"),
        ("dos.txt", b"Le caf\xe9 est bon\r\n\x1a".to_vec(), "Le café est bon\r\n\u{1a}"),
        ("russian.txt", encoding_rs::WINDOWS_1251.encode(russian).0.into_owned(), russian),
        ("japanese.txt", encoding_rs::SHIFT_JIS.encode(japanese).0.into_owned(), japanese),
    ];
    for (name, bytes, text) in cases {
        let (_vault, path) = vault_file(name, &bytes);

        assert_eq!(read_note_text(&path).as_deref(), Ok(text), "{name}");
    }
}

#[test]
fn a_document_read_refuses_a_binary_file_and_keeps_its_bytes() {
    for force in [None, Some(true)] {
        let (_vault, path) = vault_file("data.bin", &every_byte());

        let vault_error = read_vault_text(&path, force).expect_err("vault read");
        let absolute_error = read_absolute_text_file_inner(path.display().to_string(), force)
            .expect_err("absolute read");

        for error in [vault_error, absolute_error] {
            assert!(error.contains("data.bin") && error.contains("not text"), "{error}");
        }
        assert_eq!(std::fs::read(&path).expect("read"), every_byte());
    }
}

#[test]
fn a_document_read_opens_a_text_file_in_an_old_encoding() {
    let (_vault, path) = vault_file("notes.txt", b"Le caf\xe9 est tr\xe8s bon");

    assert_eq!(read_vault_text(&path, None).as_deref(), Ok("Le café est très bon"));
    assert_eq!(
        read_absolute_text_file_inner(path.display().to_string(), None).as_deref(),
        Ok("Le café est très bon")
    );
}

#[test]
fn a_task_or_a_property_change_refuses_a_binary_file_and_names_it() {
    type Change = fn(&Path, &Path) -> Result<(), String>;
    let changes: [(&str, Change); 4] = [
        ("new task", |_, path| add_task_to_file(path, "task")),
        ("state", |_, path| update_task_state_in_file(path, 1, TaskStatus::Done)),
        ("due date", |_, path| update_task_due_date_in_file(path, 1, None)),
        ("property", |root, _| write_note_property(root, "note.md", "color", "blue", |_| ())),
    ];
    let bytes = [b"- [ ] task\n".as_slice(), ZIP_BYTES].concat();
    for (name, change) in changes {
        let (vault, path) = vault_file("note.md", &bytes);

        let error = change(vault.path(), &path).expect_err(name);

        assert!(error.contains("note.md") && error.contains("not text"), "{name}: {error}");
        assert_eq!(std::fs::read(&path).expect("read"), bytes, "{name}");
    }
}

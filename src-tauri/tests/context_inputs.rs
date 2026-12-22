use crate::features::search::db::{get_fts_body, open_search_db_at_path, sync_index_paths, upsert_note};
use crate::features::search::hnsw_index::VectorIndex;
use crate::features::search::hybrid;
use crate::features::search::model::{
    HitSource, HybridSearchResponse, IndexNoteMeta, KeywordOnlyReason, SearchScope,
};
use crate::features::search::service::{run_with_deadline, SearchQueryInput};
use crate::shared::buffer::read_note_text;
use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Document, Object, Stream};
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::time::Duration;
use tempfile::TempDir;

const COLD_MODEL: &str = "embedding model not ready; initializing in background";

fn pdf_with_text(text: &str) -> Vec<u8> {
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let font_id = doc.add_object(dictionary! {
        "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
        "Encoding" => "WinAnsiEncoding",
    });
    let content = Content {
        operations: vec![
            Operation::new("BT", vec![]),
            Operation::new("Tf", vec!["F1".into(), 12.into()]),
            Operation::new("Td", vec![50.into(), 700.into()]),
            Operation::new("Tj", vec![Object::string_literal(text)]),
            Operation::new("ET", vec![]),
        ],
    };
    let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().expect("content")));
    let page_id = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages_id, "Contents" => content_id,
        "Resources" => dictionary! { "Font" => dictionary! { "F1" => font_id } },
        "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
    });
    doc.objects.insert(
        pages_id,
        Object::Dictionary(dictionary! {
            "Type" => "Pages", "Kids" => vec![page_id.into()], "Count" => 1,
        }),
    );
    let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog_id);
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).expect("save pdf");
    bytes
}

fn index_file(root: &Path, rel: &str, bytes: &[u8]) -> (TempDir, rusqlite::Connection) {
    std::fs::write(root.join(rel), bytes).expect("write vault file");
    let dir = TempDir::new().expect("db dir");
    let conn = open_search_db_at_path(&dir.path().join("test.db")).expect("db");
    sync_index_paths(
        None,
        "vault",
        &conn,
        root,
        &AtomicBool::new(false),
        &|_, _| {},
        &mut || {},
        &[rel.to_string()],
        &[],
    )
    .expect("sync");
    (dir, conn)
}

#[test]
fn the_index_holds_the_text_of_a_vault_pdf_and_not_its_bytes() {
    let vault = TempDir::new().expect("vault");
    let (_dir, conn) = index_file(vault.path(), "paper.pdf", &pdf_with_text("Clustering finds groups"));

    let body = get_fts_body(&conn, "paper.pdf").expect("indexed body");

    assert!(body.contains("Clustering finds groups"), "{body:?}");
    assert!(!body.contains("%PDF"), "{body:?}");
}

#[test]
fn a_file_with_no_extractor_has_an_empty_index_body() {
    let vault = TempDir::new().expect("vault");
    let (_dir, conn) = index_file(vault.path(), "photo.png", b"\x89PNG\r\n\x1a\nraw");

    assert_eq!(get_fts_body(&conn, "photo.png").as_deref(), Some(""));
}

#[test]
fn a_pdf_or_epub_is_not_read_as_note_text() {
    let vault = TempDir::new().expect("vault");
    for (name, bytes) in [
        ("paper.pdf", pdf_with_text("Clustering finds groups")),
        ("PAPER.PDF", b"%PDF-1.5 raw".to_vec()),
        ("book.epub", b"PK\x03\x04raw".to_vec()),
    ] {
        let path = vault.path().join(name);
        std::fs::write(&path, bytes).expect("write");

        let error = read_note_text(&path).expect_err(name);

        assert!(error.contains(name), "{error}");
    }
}

#[test]
fn text_files_are_still_read_as_note_text() {
    let vault = TempDir::new().expect("vault");
    for name in ["note.md", "page.html", "board.canvas", "data.unknown"] {
        let path = vault.path().join(name);
        std::fs::write(&path, "plain text").expect("write");

        assert_eq!(read_note_text(&path).as_deref(), Ok("plain text"), "{name}");
    }
}

fn keyword_vault() -> (TempDir, rusqlite::Connection) {
    let dir = TempDir::new().expect("dir");
    let conn = open_search_db_at_path(&dir.path().join("test.db")).expect("db");
    for (path, title, body) in [
        ("ownership.md", "Ownership", "# Ownership\n\nthe borrow checker of rust\n"),
        ("return-customs-list.md", "Customs", "parcels"),
    ] {
        let meta = IndexNoteMeta {
            id: path.into(),
            path: path.into(),
            title: title.into(),
            name: path.trim_end_matches(".md").into(),
            mtime_ms: 0,
            ctime_ms: 0,
            size_bytes: 0,
            blurb: String::new(),
            file_type: None,
            source: None,
        };
        upsert_note(&conn, &meta, body).expect("upsert");
    }
    (dir, conn)
}

fn rust_query() -> SearchQueryInput {
    SearchQueryInput {
        raw: "rust".into(),
        text: "rust".into(),
        scope: SearchScope::All,
        path_filter: None,
    }
}

#[test]
fn context_search_answers_from_keywords_while_the_model_is_cold() {
    let (_dir, conn) = keyword_vault();
    let mut index = VectorIndex::new(2);
    index.insert("return-customs-list.md", vec![1.0, 0.0]);

    let hits = hybrid::context_search_with_embedder(
        &conn, &index, || Err(COLD_MODEL.to_string()), &rust_query(), 15, None, true, None,
    )
    .expect("a cold model must not fail the search");

    let paths: Vec<&str> = hits.iter().map(|hit| hit.note.path.as_str()).collect();
    assert_eq!(paths, vec!["ownership.md"]);
    assert_eq!(hits[0].source, HitSource::Fts);
    assert!(hits[0].matched_section.is_some());
}

#[test]
fn the_omnibar_search_still_reports_a_cold_model() {
    let (_dir, conn) = keyword_vault();

    let result = hybrid::search_with_embedder(
        &conn, &VectorIndex::new(2), || Err(COLD_MODEL.to_string()), &rust_query(), 15, None, true, None,
    );

    assert_eq!(result.err().as_deref(), Some(COLD_MODEL));
}

#[test]
fn a_wait_with_a_deadline_ends_before_slow_work_does() {
    let (release, blocked) = std::sync::mpsc::channel::<()>();

    let result = run_with_deadline(Duration::from_millis(20), move || {
        let _ = blocked.recv_timeout(Duration::from_secs(2));
        Ok(())
    });

    assert!(result.is_err());
    drop(release);
}

#[test]
fn a_wait_with_a_deadline_gives_the_result_or_the_error_of_the_work() {
    let wait = Duration::from_secs(30);

    assert_eq!(run_with_deadline(wait, || Ok(7)), Ok(7));
    assert_eq!(
        run_with_deadline(wait, || Err::<(), _>("weights download: offline".to_string())),
        Err("weights download: offline".to_string())
    );
}

#[test]
fn the_keyword_only_values_match_the_fixture_that_typescript_reads() {
    let responses: Vec<HybridSearchResponse> = [
        None,
        Some(KeywordOnlyReason::ModelLoading),
        Some(KeywordOnlyReason::EmbeddingsDisabled),
        Some(KeywordOnlyReason::ModelFailed),
    ]
    .into_iter()
    .map(|keyword_only| HybridSearchResponse { hits: Vec::new(), keyword_only })
    .collect();
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../tests/fixtures/hybrid_search_responses.json"))
            .expect("fixture");

    assert_eq!(serde_json::to_value(responses).expect("serialize"), fixture);
}

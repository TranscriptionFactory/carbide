use crate::features::search::db::{
    self as search_db, embeddable_sections, open_search_db_at_path, upsert_linked_content,
    upsert_note, FULL_TEXT_ID,
};
use crate::features::search::embed_scope::EmbeddingScope;
use crate::features::search::embedding_model::{
    self, encoding_fingerprint, encoding_inputs, EncodingInputs, DEFAULT_MODEL_SHORT_ID,
};
use crate::features::search::embeddings::{
    token_window_spans, window_spans, without_truncation, MAX_EMBED_BYTES, MAX_SEQUENCE_TOKENS,
};
use crate::features::search::hnsw_index::{SharedVectorIndex, VectorIndex};
use crate::features::search::model::{
    BlockSectionHit, HitSource, HybridSearchHit, IndexNoteMeta, LinkedSourceMeta, SearchScope,
};
use crate::features::search::rerank::{passage_sources, passage_texts};
use crate::features::search::service::{
    apply_note_embedding_on_save, block_embed_work_pending, missing_links_indexed,
    reconcile_model_version, run_embed_pass, search_blocks_indexed,
    sweep_out_of_scope_full_texts, EmbedPass, SaveEmbedding, SaveEncoder, WindowEncoder,
    MAX_SAVE_WINDOWS,
};
use crate::features::search::vector_db::{self, block_window_key};
use rusqlite::Connection;
use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::ops::Range;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;
use tempfile::TempDir;
use tokenizers::models::wordlevel::WordLevel;
use tokenizers::pre_tokenizers::whitespace::WhitespaceSplit;
use tokenizers::{Tokenizer, TruncationParams};

const NEAR: [f32; 2] = [1.0, 0.0];
const FAR: [f32; 2] = [0.0, 1.0];

/// Each word is one token.
fn word_tokenizer() -> Tokenizer {
    let model = WordLevel::builder()
        .vocab([("[UNK]".to_string(), 0)].into_iter().collect())
        .unk_token("[UNK]".into())
        .build()
        .unwrap();
    let mut tokenizer = Tokenizer::new(model);
    tokenizer.with_pre_tokenizer(Some(WhitespaceSplit));
    tokenizer
}

fn spans(text: &str) -> Vec<Range<usize>> {
    token_window_spans(&word_tokenizer(), text)
}

fn word_offsets(text: &str) -> Vec<(usize, usize)> {
    word_tokenizer().encode(text, false).unwrap().get_offsets().to_vec()
}

/// Near the query when the window holds the needle.
struct NeedleEncoder<'a> {
    needle: &'a str,
    seen: RefCell<Vec<String>>,
}

impl<'a> NeedleEncoder<'a> {
    fn new(needle: &'a str) -> Self {
        Self { needle, seen: RefCell::default() }
    }

    fn vector(&self, window: &str) -> Vec<f32> {
        if window.contains(self.needle) { NEAR.to_vec() } else { FAR.to_vec() }
    }
}

impl WindowEncoder for NeedleEncoder<'_> {
    fn split(&self, text: &str) -> Vec<String> {
        spans(text).into_iter().map(|span| text[span].to_string()).collect()
    }

    fn encode(&self, windows: &[&str], _: &AtomicBool) -> Result<Vec<Vec<f32>>, String> {
        self.seen.borrow_mut().extend(windows.iter().map(|w| w.to_string()));
        Ok(windows.iter().map(|w| self.vector(w)).collect())
    }
}

impl SaveEncoder for NeedleEncoder<'_> {
    fn encode_sections(&self, texts: &[&str]) -> Result<Vec<Vec<Vec<f32>>>, String> {
        Ok(texts.iter().map(|t| self.split(t).iter().map(|w| self.vector(w)).collect()).collect())
    }

    fn encode_note(&self, text: &str) -> Result<Vec<f32>, String> {
        Ok(self.vector(text))
    }
}

struct Vault {
    tmp: TempDir,
    conn: Connection,
    notes: SharedVectorIndex,
    blocks: SharedVectorIndex,
    note_embed_enabled: bool,
}

fn meta(path: &str) -> IndexNoteMeta {
    IndexNoteMeta {
        id: path.into(),
        path: path.into(),
        title: "Ops".into(),
        name: "ops".into(),
        mtime_ms: 100,
        ctime_ms: 50,
        size_bytes: 0,
        blurb: String::new(),
        file_type: None,
        source: None,
    }
}

impl Vault {
    fn new() -> Self {
        let tmp = TempDir::new().unwrap();
        let conn = open_search_db_at_path(&tmp.path().join("search.db")).unwrap();
        vector_db::init_vector_schema(&conn).unwrap();
        let index = || Arc::new(RwLock::new(VectorIndex::new(2)));
        Self { tmp, conn, notes: index(), blocks: index(), note_embed_enabled: false }
    }

    fn note(&self, path: &str, body: &str) {
        upsert_note(&self.conn, &meta(path), body).unwrap();
    }

    fn file_on_disk(&self, name: &str, body: &str) {
        let root = self.tmp.path().join("vault");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join(name), body).unwrap();
        search_db::sync_index_paths(
            None,
            "vault",
            &self.conn,
            &root,
            &AtomicBool::new(false),
            &|_, _| {},
            &mut || {},
            &[name.into()],
            &[],
        )
        .unwrap();
    }

    fn linked_pdf(&self, body: &str) -> String {
        upsert_linked_content(
            &self.conn,
            "refs",
            "/refs",
            "/refs/paper.pdf",
            "Paper",
            body,
            &[],
            "pdf",
            0,
            &LinkedSourceMeta::default(),
        )
        .unwrap()
        .0
        .path
    }

    fn pass_in(
        &self,
        scope: EmbeddingScope,
        encoder: &dyn WindowEncoder,
        cancel: &AtomicBool,
        between_batches: &mut dyn FnMut(Duration),
    ) {
        run_embed_pass(EmbedPass {
            conn: &self.conn,
            cancel,
            encoder,
            vault_id: "vault",
            scope,
            note_embed_enabled: self.note_embed_enabled,
            block_embed_enabled: true,
            note_index: &self.notes,
            block_index: &self.blocks,
            emit: &|_| {},
            between_batches,
            changes: 0,
            embedded_units: 0,
            embedded_notes: 0,
        })
        .unwrap();
    }

    fn embed(&self, needle: &str) {
        self.pass_in(
            EmbeddingScope::Documents,
            &NeedleEncoder::new(needle),
            &AtomicBool::new(false),
            &mut |_| {},
        );
    }

    fn save(&self, path: &str, body: &str, needle: &str) -> SaveEmbedding {
        self.note(path, body);
        apply_note_embedding_on_save(
            &self.conn,
            path,
            "Ops",
            body,
            &self.notes,
            &self.blocks,
            true,
            true,
            Some(&NeedleEncoder::new(needle)),
        )
    }

    fn nearest(&self) -> BlockSectionHit {
        search_blocks_indexed(
            &self.conn,
            &self.blocks.read().unwrap(),
            &NEAR,
            1,
            None,
            None,
            true,
        )
        .unwrap()
        .into_hits(spans)
        .remove(0)
    }

    fn is_pending(&self) -> bool {
        let facts = search_db::note_embed_facts(&self.conn).unwrap();
        block_embed_work_pending(&self.conn, &facts, EmbeddingScope::Documents)
    }

    fn section_ids(&self, path: &str) -> HashSet<String> {
        vector_db::get_block_hashes(&self.conn, path).into_keys().collect()
    }
}

fn paragraphs(count: usize) -> String {
    (0..count).map(|n| format!("paragraph {n} has seven words in it\n\n")).collect()
}

fn line_of(body: &str, needle: &str) -> u32 {
    body.lines().position(|line| line.contains(needle)).unwrap() as u32
}

const RUNBOOK_TAIL: &str =
    "## Key rotation\n\nEvery 90 days via the ops portal.\n\n## Owner\n\nAda\n";

fn runbook() -> String {
    format!("# Runbook\n\n## Deploy\n\n{}{RUNBOOK_TAIL}", paragraphs(10))
}

#[test]
fn a_short_section_of_a_longer_note_is_found_under_its_own_heading() {
    let vault = Vault::new();
    let body = runbook();
    vault.note("ops.md", &body);
    vault.embed("90 days");

    let hit = vault.nearest();

    assert_eq!(hit.distance, 0.0);
    assert_eq!((hit.heading.as_str(), hit.heading_id.as_str()), ("Key rotation", "h-2-key-rotation-0"));
    assert_eq!(hit.start_line, line_of(&body, "## Key rotation"));
    assert_eq!(hit.end_line, line_of(&body, "## Owner") - 1);
}

#[test]
fn a_save_gives_a_short_section_a_vector_too() {
    let vault = Vault::new();
    assert_eq!(vault.save("ops.md", &runbook(), "90 days"), SaveEmbedding::Done);

    assert_eq!(vault.nearest().heading, "Key rotation");
    assert!(!vault.is_pending(), "the save and the background pass agree on the sections");
}

#[test]
fn a_short_section_is_embedded_with_the_headings_above_it() {
    let sections = embeddable_sections(&runbook(), "Ops");
    let short = sections.iter().find(|s| s.heading_id == "h-2-key-rotation-0").unwrap();

    assert!(short.text.starts_with("Ops › Runbook\n\n## Key rotation\n\nEvery 90 days"), "{}", short.text);
}

#[test]
fn a_heading_with_no_text_has_no_vector_and_is_not_pending() {
    let vault = Vault::new();
    let body = format!("# Empty\n\n## Closed heading ##\n\n## Rule\n\n---\n\n## Blank{}\n## Text\n\nword\n", "\n".repeat(20));
    vault.note("n.md", &body);
    assert!(vault.is_pending());
    vault.embed("none");

    assert_eq!(vault.section_ids("n.md"), HashSet::from(["h-2-text-0".to_string()]));
    assert!(!vault.is_pending(), "a section that never gets a vector must not load the model at each start");
}

#[test]
fn a_file_with_no_sections_is_found_by_text_that_is_far_from_its_start() {
    let vault = Vault::new();
    let body = format!("{}the needle is here\n{}", paragraphs(300), paragraphs(100));
    let path = vault.linked_pdf(&body);
    vault.embed("needle");

    let hit = vault.nearest();

    assert_eq!((hit.note.path.as_str(), hit.heading.as_str()), (path.as_str(), "Paper"));
    assert_eq!((hit.start_line, hit.end_line), (0, body.lines().count() as u32 - 1));
    let matched = hit.matched_lines.expect("a long file has a matched window");
    assert!((matched.start_line..=matched.end_line).contains(&line_of(&body, "needle")));
    assert!(matched.end_line - matched.start_line < 120, "{matched:?}");
    assert!(!vault.is_pending());
}

#[test]
fn a_file_of_one_window_gives_all_of_its_lines() {
    let vault = Vault::new();
    vault.linked_pdf("first\nthe needle\nlast\n");
    vault.embed("needle");

    let hit = vault.nearest();

    assert_eq!((hit.start_line, hit.end_line, hit.matched_lines), (0, 2, None));
}

#[test]
fn hash_lines_of_a_text_file_are_not_headings() {
    let vault = Vault::new();
    vault.file_on_disk("setup.txt", "# first comment\nneedle\n# second comment\nmore\n");
    vault.embed("needle");

    assert_eq!(vault.section_ids("setup.txt"), HashSet::from([FULL_TEXT_ID.to_string()]));
    assert_eq!(vault.nearest().heading_id, FULL_TEXT_ID);
}

#[test]
fn a_changed_file_loses_its_old_vectors_and_is_embedded_again() {
    let vault = Vault::new();
    vault.file_on_disk("list.txt", "old words");
    vault.embed("none");
    assert!(!vault.is_pending());

    vault.file_on_disk("list.txt", "new words in the list");

    assert!(vault.section_ids("list.txt").is_empty());
    assert!(vault.is_pending());
}

#[test]
fn code_has_vectors_only_in_the_scope_that_includes_it() {
    let vault = Vault::new();
    vault.file_on_disk("run.py", "# start\nprint('needle')\n");
    vault.note("n.md", "# N\n\nsome text\n");
    let encoder = NeedleEncoder::new("needle");
    let sweep = |scope| {
        let facts = search_db::note_embed_facts(&vault.conn).unwrap();
        sweep_out_of_scope_full_texts(&vault.conn, &vault.blocks, &facts, scope).unwrap()
    };

    vault.pass_in(EmbeddingScope::Documents, &encoder, &AtomicBool::new(false), &mut |_| {});
    assert!(vault.section_ids("run.py").is_empty());

    vault.pass_in(EmbeddingScope::All, &encoder, &AtomicBool::new(false), &mut |_| {});
    assert_eq!(sweep(EmbeddingScope::All), 0);
    assert_eq!(vault.nearest().note.path, "run.py");

    assert_eq!(sweep(EmbeddingScope::Documents), 1);
    assert!(vault.section_ids("run.py").is_empty());
    assert_eq!(vault.section_ids("n.md").len(), 1, "notes keep their sections");
    assert!(vault.blocks.read().unwrap().keys_with_prefix("run.py\0").is_empty());
}

#[test]
fn a_file_is_not_suggested_as_a_missing_link() {
    let mut index = VectorIndex::new(2);
    index.insert(&block_window_key("source.md", "h", 0), NEAR.to_vec());
    index.insert(&block_window_key("paper.pdf", FULL_TEXT_ID, 0), NEAR.to_vec());
    index.insert(&block_window_key("target.md", "h", 0), vec![0.8, 0.6]);
    let sections = [("source.md".to_string(), "h".to_string(), 0, 30)];

    let hits = missing_links_indexed(&index, "source.md", &sections, &HashSet::new(), 5, 0.5);

    assert_eq!(hits.iter().map(|h| h.target_path.as_str()).collect::<Vec<_>>(), ["target.md"]);
}

#[test]
fn the_reranker_reads_the_part_of_a_file_that_matched() {
    let vault = Vault::new();
    let body = format!("# not a heading\n{}the needle is here\n{}", paragraphs(300), paragraphs(100));
    let path = vault.linked_pdf(&body);
    vault.embed("needle");
    let hit = HybridSearchHit {
        note: IndexNoteMeta { title: "Paper".into(), ..meta(&path) },
        score: 0.1,
        snippet: None,
        snippet_page: None,
        line: None,
        source: HitSource::Vector,
        matched_section: None,
    };

    let sources = passage_sources(&vault.conn, Some(&NEAR), &[hit]).unwrap();
    let passages =
        passage_texts("where is it", &sources, |text| NeedleEncoder::new("needle").split(text));

    assert!(passages[0].contains("needle"), "{}", passages[0]);
}

#[test]
fn the_limit_of_the_model_file_does_not_hide_the_end_of_a_long_text() {
    let mut from_model_file = word_tokenizer();
    from_model_file
        .with_truncation(Some(TruncationParams { max_length: 512, ..Default::default() }))
        .unwrap();
    let text = paragraphs(500);

    let spans = token_window_spans(&without_truncation(&from_model_file).unwrap(), &text);

    assert!(text[spans.last().unwrap().clone()].contains("paragraph 499 has"));
    assert!(spans.len() > 14, "{} windows", spans.len());
}

#[test]
fn windows_overlap_and_end_at_paragraphs_and_lose_no_text() {
    let text = paragraphs(500);
    let spans = spans(&text);

    assert_eq!(spans[0].start, 0);
    assert_eq!(spans.last().unwrap().end, text.trim_end().len());
    for pair in spans.windows(2) {
        let shared = text[pair[1].start..pair[0].end].split_whitespace().count();
        assert!((30..=38).contains(&shared), "{shared} shared words");
        assert!(text[pair[0].end..].starts_with("\n\n"), "a window ends inside a paragraph");
    }
    for span in &spans {
        let words = text[span.clone()].split_whitespace().count();
        assert!(words <= MAX_SEQUENCE_TOKENS - 2, "{words} words");
    }
}

#[test]
fn a_text_with_no_breaks_is_cut_and_always_ends() {
    let text = "x".repeat(1000);
    let offsets: Vec<(usize, usize)> = (0..1000).map(|n| (n, n + 1)).collect();

    for (budget, overlap) in [(1, 0), (1, 5), (10, 2), (10, 10), (254, 38)] {
        let spans = window_spans(&text, &offsets, budget, overlap);
        assert_eq!((spans[0].start, spans.last().unwrap().end), (0, 1000));
        assert!(spans.iter().all(|s| s.len() <= budget));
        assert!(spans.windows(2).all(|p| p[1].start <= p[0].end && p[1].start > p[0].start));
    }
}

#[test]
fn only_the_first_mebibyte_of_a_very_large_file_has_windows() {
    let text = "größer als vorher\n".repeat(80_000);
    assert!(text.len() > MAX_EMBED_BYTES);

    let end = spans(&text).last().unwrap().end;

    assert!(end <= MAX_EMBED_BYTES && end > MAX_EMBED_BYTES - 100, "{end}");
}

#[test]
fn a_long_paragraph_is_cut_between_words() {
    let text = "alpha beta gamma delta ".repeat(200);
    let offsets = word_offsets(&text);

    for span in window_spans(&text, &offsets, 100, 15) {
        assert!(!text[span.clone()].starts_with(' ') && !text[span].ends_with(' '));
    }
}

#[test]
fn an_index_of_the_version_before_is_emptied_and_computed_again() {
    let model = embedding_model::lookup(DEFAULT_MODEL_SHORT_ID);
    let before = encoding_fingerprint(&EncodingInputs {
        section_windows: "nonoverlapping-content-budget;per-window-v1;note-flat-window-mean",
        ..encoding_inputs(model)
    });
    let vault = Vault::new();
    vault.note("ops.md", &runbook());
    vault.embed("none");
    vector_db::upsert_embedding(&vault.conn, "ops.md", &NEAR).unwrap();
    vector_db::set_model_version(&vault.conn, &format!("{DEFAULT_MODEL_SHORT_ID}@{before}")).unwrap();

    reconcile_model_version(&vault.conn, DEFAULT_MODEL_SHORT_ID, &vault.notes, &vault.blocks);

    assert_eq!(vector_db::get_block_embedding_count(&vault.conn), 0);
    assert_eq!(vector_db::get_embedding_count(&vault.conn), 0);
    assert!(vault.blocks.read().unwrap().is_empty());
    assert!(vault.is_pending());
    let found = search_db::search(&vault.conn, "portal", SearchScope::All, 5, None, true, None).unwrap();
    assert_eq!(found[0].note.path, "ops.md", "keyword search works with no vectors");

    vault.embed("none");
    assert!(!vault.is_pending());
}

fn many_notes(vault: &Vault, count: usize) {
    for n in 0..count {
        vault.note(&format!("{n:02}.md"), &format!("# Note {n}\n\n{}", paragraphs(40)));
    }
}

#[test]
fn a_pass_that_stops_keeps_its_vectors_and_the_next_one_does_only_the_rest() {
    let vault = Vault::new();
    many_notes(&vault, 40);
    let cancel = AtomicBool::new(false);
    let batches = Cell::new(0);
    let first = NeedleEncoder::new("none");
    vault.pass_in(EmbeddingScope::Documents, &first, &cancel, &mut |_| {
        batches.set(batches.get() + 1);
        cancel.store(batches.get() == 6, Ordering::Relaxed);
    });

    let other = open_search_db_at_path(&vault.tmp.path().join("search.db")).unwrap();
    let stored = vector_db::get_block_embedded_keys(&other).len();
    assert!(stored > 0 && stored < 40, "{stored} sections are on the disk");
    assert!(vault.is_pending());

    let second = NeedleEncoder::new("none");
    vault.pass_in(EmbeddingScope::Documents, &second, &AtomicBool::new(false), &mut |_| {});
    assert_eq!(vector_db::get_block_embedded_keys(&vault.conn).len(), 40);
    let windows_per_note = first.split(&embeddable_sections(&format!("# Note 1\n\n{}", paragraphs(40)), "Ops")[0].text).len();
    assert_eq!(second.seen.borrow().len(), (40 - stored) * windows_per_note);
}

#[test]
fn searches_find_words_and_finished_sections_while_the_pass_runs() {
    let vault = Vault::new();
    many_notes(&vault, 20);
    let reader = open_search_db_at_path(&vault.tmp.path().join("search.db")).unwrap();
    let (mut words, mut sections) = (0, 0);
    vault.pass_in(
        EmbeddingScope::Documents,
        &NeedleEncoder::new("Note 0"),
        &AtomicBool::new(false),
        &mut |_| {
            words += usize::from(
                !search_db::search(&reader, "paragraph", SearchScope::All, 5, None, true, None)
                    .unwrap()
                    .is_empty(),
            );
            let index = vault.blocks.read().unwrap();
            let hits = search_blocks_indexed(&reader, &index, &NEAR, 1, None, None, true)
                .unwrap()
                .into_hits(spans);
            sections += usize::from(hits.first().is_some_and(|h| h.note.path == "00.md"));
        },
    );

    assert!(words > 2, "{words}");
    let turns_of_the_first_three_notes = 6;
    assert!(
        sections > 0 && sections >= words - turns_of_the_first_three_notes,
        "{sections} of {words}"
    );
}

#[test]
fn a_save_in_the_middle_of_a_long_file_is_not_overwritten_by_the_old_text() {
    let vault = Vault::new();
    let long = format!("# Log\n\n{}", paragraphs(1000));
    vault.note("log.md", &long);
    vault.note("gone.md", &long);
    vault.note("same.md", &long);
    let mut is_first = true;
    vault.pass_in(
        EmbeddingScope::Documents,
        &NeedleEncoder::new("paragraph 900 "),
        &AtomicBool::new(false),
        &mut |_| {
            if std::mem::take(&mut is_first) {
                vault.save("log.md", "# Log\n\nshort now\n", "short now");
                search_db::remove_note(&vault.conn, "gone.md").unwrap();
            }
        },
    );

    let current = search_db::embeddable_section_hashes("# Log\n\nshort now\n", "Ops");
    assert_eq!(vector_db::get_block_hashes(&vault.conn, "log.md"), current);
    assert_eq!(vault.blocks.read().unwrap().keys_with_prefix("log.md\0").len(), 1);
    assert!(vault.section_ids("gone.md").is_empty());
    assert_eq!(vault.section_ids("same.md").len(), 1, "a file that did not change is stored");
}

#[test]
fn a_new_section_vector_drops_the_note_vector_that_was_made_without_it() {
    let vault = Vault::new();
    vault.note("n.md", &runbook());
    vector_db::upsert_embedding(&vault.conn, "n.md", &NEAR).unwrap();
    vault.notes.write().unwrap().insert("n.md", NEAR.to_vec());

    vault.embed("none");

    assert!(!vector_db::has_embedding(&vault.conn, "n.md"));
    assert!(vault.notes.read().unwrap().is_empty());
}

#[test]
fn a_save_with_too_much_new_text_leaves_the_sections_to_the_background_pass() {
    let vault = Vault::new();
    let small = "# Log\n\nshort\n\n# Tail\n\nunchanged\n";
    assert_eq!(vault.save("log.md", small, "none"), SaveEmbedding::Done);
    let words = MAX_SAVE_WINDOWS * MAX_SEQUENCE_TOKENS;
    let large = small.replace("short", &"many words ".repeat(words));

    assert_eq!(vault.save("log.md", &large, "none"), SaveEmbedding::Deferred);

    assert_eq!(vault.section_ids("log.md"), HashSet::from(["h-1-tail-0".to_string()]));
    assert!(!vector_db::has_embedding(&vault.conn, "log.md"));
    assert!(vault.is_pending());
    vault.embed("none");
    assert_eq!(vault.section_ids("log.md").len(), 2);
}

struct WatchedEncoder<'a> {
    needles: NeedleEncoder<'a>,
    before_window: &'a dyn Fn(&str),
}

impl WindowEncoder for WatchedEncoder<'_> {
    fn split(&self, text: &str) -> Vec<String> {
        self.needles.split(text)
    }

    fn encode(&self, windows: &[&str], cancel: &AtomicBool) -> Result<Vec<Vec<f32>>, String> {
        windows.iter().for_each(|window| (self.before_window)(window));
        self.needles.encode(windows, cancel)
    }
}

impl Vault {
    fn with_note_vectors() -> Self {
        Self { note_embed_enabled: true, ..Self::new() }
    }

    fn note_changed_at(&self, path: &str, mtime_ms: i64, body: &str) {
        let size_bytes = body.len() as i64;
        upsert_note(&self.conn, &IndexNoteMeta { mtime_ms, size_bytes, ..meta(path) }, body).unwrap();
    }

    fn embed_watched(&self, before_window: &dyn Fn(&str), between_batches: &mut dyn FnMut(Duration)) {
        let encoder = WatchedEncoder { needles: NeedleEncoder::new("needle"), before_window };
        self.pass_in(EmbeddingScope::Documents, &encoder, &AtomicBool::new(false), between_batches);
    }

    fn has_note_vector(&self, path: &str) -> bool {
        vector_db::has_embedding(&self.conn, path)
            && self.notes.read().unwrap().get_vector(path).is_some()
    }
}

/// The names in the order in which their text gets to the encoder.
fn embed_order_of(vault: &Vault, names: &[&str]) -> Vec<String> {
    let seen = RefCell::new(Vec::new());
    vault.embed_watched(
        &|window| {
            for name in names.iter().filter(|name| window.contains(**name)) {
                if !seen.borrow().iter().any(|s: &String| s == name) {
                    seen.borrow_mut().push(name.to_string());
                }
            }
        },
        &mut |_| {},
    );
    seen.into_inner()
}

#[test]
fn the_last_changed_notes_come_first_and_long_texts_do_not_stand_before_short_ones() {
    let vault = Vault::with_note_vectors();
    vault.file_on_disk("a.txt", &format!("bookfile\n{}", paragraphs(900)));
    vault.file_on_disk("b.txt", "pagefile and some words");
    vault.note_changed_at("c.md", 100, "# C\n\noldnote\n");
    vault.note_changed_at("d.md", 300, "# D\n\nnewnote\n");
    vault.note_changed_at("e.md", 900, &format!("# E\n\nlongnote\n\n{}", paragraphs(9000)));

    let order = embed_order_of(&vault, &["bookfile", "pagefile", "oldnote", "newnote", "longnote"]);

    assert_eq!(order, ["newnote", "oldnote", "longnote", "pagefile", "bookfile"]);
}

#[test]
fn each_note_is_found_before_the_first_file_starts() {
    let vault = Vault::with_note_vectors();
    vault.file_on_disk("a.txt", &format!("bookfile\n{}", paragraphs(900)));
    vault.note("only_headings.md", "# One\n\n## Two\n");
    many_notes(&vault, 20);
    let files_started = Cell::new(false);

    vault.embed_watched(
        &|window| {
            if window.contains("bookfile") && !files_started.replace(true) {
                for n in 0..20 {
                    assert!(vault.has_note_vector(&format!("{n:02}.md")), "{n:02}.md");
                }
                assert!(vault.has_note_vector("only_headings.md"));
                assert_eq!(vector_db::get_block_embedded_paths(&vault.conn).len(), 20);
            }
        },
        &mut |_| {},
    );

    assert!(files_started.get());
    assert!(vault.has_note_vector("a.txt"));
}

#[test]
fn a_file_is_found_before_the_next_one_starts() {
    let vault = Vault::with_note_vectors();
    vault.file_on_disk("a.txt", &format!("bookfile\n{}", paragraphs(900)));
    vault.file_on_disk("b.txt", &format!("pagefile\n{}", paragraphs(700)));
    let was_ready = Cell::new(None);

    vault.embed_watched(
        &|window| {
            if window.contains("bookfile") {
                was_ready.set(Some(vault.has_note_vector("b.txt")));
            }
        },
        &mut |_| {},
    );

    assert_eq!(was_ready.get(), Some(true));
}

#[test]
fn a_note_that_a_save_left_to_the_pass_does_not_wait_for_the_other_files() {
    let vault = Vault::with_note_vectors();
    vault.file_on_disk("a.txt", &format!("bookfile\n{}", paragraphs(900)));
    vault.file_on_disk("b.txt", &format!("pagefile\n{}", paragraphs(700)));
    let is_page_running = Cell::new(false);
    let was_ready = Cell::new(None);
    let large = format!("# Log\n\n{}", paragraphs(1000));

    vault.embed_watched(
        &|window| {
            is_page_running.set(is_page_running.get() || window.contains("pagefile"));
            if window.contains("bookfile") {
                was_ready.set(Some(vault.has_note_vector("log.md")));
            }
        },
        &mut |_| {
            if is_page_running.get() && vault.section_ids("log.md").is_empty() && !vault.has_note_vector("log.md") {
                let mut stmt = vault.conn.prepare("SELECT 1 FROM notes WHERE path = 'log.md'").unwrap();
                if !stmt.exists([]).unwrap() {
                    assert_eq!(vault.save("log.md", &large, "none"), SaveEmbedding::Deferred);
                }
            }
        },
    );

    assert_eq!(was_ready.get(), Some(true));
    assert!(vault.has_note_vector("a.txt") && vault.has_note_vector("b.txt"));
    assert!(!vault.is_pending());
}

#[test]
fn a_save_of_a_long_journal_does_not_hold_the_other_writes() {
    let vault = Vault::new();
    let journal = |bytes: usize| format!("# Log\n\n{}", "ten bytes ".repeat(bytes / 10));

    assert_eq!(vault.save("short.md", &journal(4_000), "none"), SaveEmbedding::Done);
    assert_eq!(vault.save("long.md", &journal(25_000), "none"), SaveEmbedding::Deferred);
}

#[test]
fn a_long_text_that_is_tokenized_in_parts_has_the_same_windows() {
    let unbroken = "x".repeat(100_000);
    let texts = [
        paragraphs(8000),
        "größer als 日本語 vorher\n".repeat(9000),
        format!("{} {unbroken} {}", paragraphs(3000), paragraphs(3000)),
        format!("{unbroken}{unbroken}"),
        " ".repeat(100_000),
    ];
    for text in texts {
        let whole = window_spans(&text, &word_offsets(&text), MAX_SEQUENCE_TOKENS - 2, 38);
        assert_eq!(spans(&text), whole, "{:?}", &text.chars().take(20).collect::<String>());
    }
}

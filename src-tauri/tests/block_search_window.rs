use crate::features::search::db::{self as search_db, open_search_db_at_path, upsert_note};
use crate::features::search::embeddings::window_spans;
use crate::features::search::hnsw_index::{SharedVectorIndex, VectorIndex};
use crate::features::search::model::{BlockSectionHit, IndexNoteMeta, LineRange, ScopeFilter};
use crate::features::search::service::{
    apply_note_embedding_on_save, search_blocks_indexed, SaveEncoder,
};
use crate::features::search::vector_db;
use rusqlite::Connection;
use std::ops::Range;
use std::sync::{Arc, RwLock};
use tempfile::TempDir;

const QUERY: [f32; 2] = [1.0, 0.0];
const NEAR: [f32; 2] = [1.0, 0.0];
const FAR: [f32; 2] = [0.0, 1.0];
const WORDS_IN_A_WINDOW: usize = 40;
const WORDS_IN_AN_OVERLAP: usize = 6;

struct Vault {
    _tmp: TempDir,
    conn: Connection,
    blocks: SharedVectorIndex,
}

/// Cuts at word limits with the function that cuts at token limits in the app.
fn split(text: &str) -> Vec<Range<usize>> {
    let offsets: Vec<(usize, usize)> = text
        .split_whitespace()
        .map(|word| {
            let start = word.as_ptr() as usize - text.as_ptr() as usize;
            (start, start + word.len())
        })
        .collect();
    window_spans(text, &offsets, WORDS_IN_A_WINDOW, WORDS_IN_AN_OVERLAP)
}

fn windows_of(text: &str) -> Vec<String> {
    split(text).into_iter().map(|span| text[span].to_string()).collect()
}

struct WindowEncoder<F>(F);

impl<F: Fn(usize, &str) -> [f32; 2]> SaveEncoder for WindowEncoder<F> {
    fn encode_sections(&self, texts: &[&str]) -> Result<Vec<Vec<Vec<f32>>>, String> {
        Ok(texts
            .iter()
            .map(|text| {
                windows_of(text).iter().enumerate().map(|(i, w)| (self.0)(i, w).to_vec()).collect()
            })
            .collect())
    }

    fn encode_note(&self, _: &str) -> Result<Vec<f32>, String> {
        Ok(FAR.to_vec())
    }
}

fn near_the_needle(_: usize, window: &str) -> [f32; 2] {
    if window.contains("needle") { NEAR } else { FAR }
}

impl Vault {
    fn new() -> Self {
        let tmp = TempDir::new().unwrap();
        let conn = open_search_db_at_path(&tmp.path().join("search.db")).unwrap();
        vector_db::init_vector_schema(&conn).unwrap();
        Self { _tmp: tmp, conn, blocks: Arc::new(RwLock::new(VectorIndex::new(2))) }
    }

    fn index_text(&self, path: &str, body: &str) {
        let meta = IndexNoteMeta {
            id: path.into(),
            path: path.into(),
            title: "Log".into(),
            name: "log".into(),
            mtime_ms: 100,
            ctime_ms: 50,
            size_bytes: body.len() as i64,
            blurb: String::new(),
            file_type: None,
            source: None,
        };
        upsert_note(&self.conn, &meta, body).unwrap();
    }

    fn add(&self, path: &str, body: &str, encode: impl Fn(usize, &str) -> [f32; 2]) {
        self.index_text(path, body);
        let notes: SharedVectorIndex = Arc::new(RwLock::new(VectorIndex::new(2)));
        apply_note_embedding_on_save(
            &self.conn,
            path,
            "Log",
            body,
            &notes,
            &self.blocks,
            true,
            true,
            Some(&WindowEncoder(encode)),
        );
    }

    fn search(
        &self,
        limit: usize,
        date_range: Option<(i64, i64)>,
        scope: Option<&ScopeFilter>,
        include_linked: bool,
    ) -> Vec<BlockSectionHit> {
        let idx = self.blocks.read().unwrap();
        search_blocks_indexed(&self.conn, &idx, &QUERY, limit, date_range, scope, include_linked)
            .unwrap()
            .into_hits(split)
    }

    fn nearest(&self) -> BlockSectionHit {
        self.search(1, None, None, true).remove(0)
    }
}

fn log_lines(from: usize, count: usize) -> String {
    (from..from + count).map(|n| format!("entry {n} has six plain words\n")).collect()
}

fn text_of(body: &str, range: LineRange) -> String {
    let lines: Vec<&str> = body.lines().collect();
    lines[range.start_line as usize..=range.end_line as usize].join("\n")
}

fn line_of(body: &str, needle: &str) -> u32 {
    body.lines().position(|line| line.contains(needle)).unwrap() as u32
}

#[test]
fn a_match_in_the_middle_of_a_long_section_gives_the_lines_of_its_window() {
    let vault = Vault::new();
    let body = format!(
        "---\nstatus: open\n---\n# Log\n\nshort start\n\n## Work\n\n{}the needle is here\n{}",
        log_lines(0, 200),
        log_lines(200, 200),
    );
    vault.add("log.md", &body, near_the_needle);

    let hit = vault.nearest();

    let matched = hit.matched_lines.expect("a long section has a matched window");
    let needle = line_of(&body, "needle");
    assert!((matched.start_line..=matched.end_line).contains(&needle), "{matched:?} {needle}");
    assert!(matched.end_line - matched.start_line < 10, "{matched:?}");
    assert_eq!(hit.start_line, line_of(&body, "## Work"));
    assert_eq!(hit.end_line, body.lines().count() as u32 - 1);
}

#[test]
fn each_window_gives_its_own_lines_when_the_text_repeats() {
    let body = format!("# Work\n\n{}", "the same six words each time\n".repeat(120));
    let windows = windows_of(&search_db::embeddable_sections(&body, "Log")[0].text);
    assert!(windows.len() > 10);

    let mut next_line = 0;
    for nearest in 0..windows.len() {
        let vault = Vault::new();
        vault.add("log.md", &body, |i, _| if i == nearest { NEAR } else { FAR });

        let matched = vault.nearest().matched_lines.expect("matched window");

        assert!(matched.start_line == next_line || matched.start_line + 1 == next_line, "{matched:?}");
        let text = text_of(&body, matched);
        assert!(nearest == 0 || text.contains(windows[nearest].as_str()), "{text}");
        next_line = matched.end_line + 1;
    }
    assert_eq!(next_line as usize, body.lines().count());
}

#[test]
fn windows_lines_ending_with_crlf_and_wide_characters_keep_their_lines() {
    let vault = Vault::new();
    let body = format!(
        "# Große Überschrift 日本\n\n{}die needle ist für 日本 da\n{}",
        log_lines(0, 60),
        log_lines(60, 60)
    )
    .replace('\n', "\r\n");
    vault.add("log.md", &body, near_the_needle);

    let matched = vault.nearest().matched_lines.expect("matched window");

    assert!(text_of(&body, matched).contains("needle"), "{matched:?}");
    assert!(matched.end_line - matched.start_line < 10, "{matched:?}");
}

#[test]
fn the_first_window_starts_at_the_heading_and_not_before_it() {
    let vault = Vault::new();
    let body = format!("# Top\n\nshort\n\n## Work\n\nneedle\n{}", log_lines(0, 100));
    vault.add("log.md", &body, near_the_needle);

    let hit = vault.nearest();

    assert_eq!(hit.matched_lines.unwrap().start_line, line_of(&body, "## Work"));
}

#[test]
fn a_section_of_one_window_has_no_matched_lines() {
    let vault = Vault::new();
    vault.add("log.md", &format!("# Work\n\nneedle\n{}", log_lines(0, 4)), near_the_needle);

    assert_eq!(vault.nearest().matched_lines, None);
}

#[test]
fn a_section_that_changed_after_its_embedding_has_no_matched_lines() {
    let vault = Vault::new();
    let body = format!("# Work\n\n{}needle\n{}", log_lines(0, 100), log_lines(100, 100));
    vault.add("log.md", &body, near_the_needle);
    let changed = body.replacen("# Work\n", &format!("# Work\n{}", log_lines(900, 30)), 1);
    vault.index_text("log.md", &changed);

    let hit = vault.nearest();

    assert_eq!(hit.end_line, changed.lines().count() as u32 - 1);
    assert_eq!(hit.matched_lines, None);
}

fn vault_with_nearer_linked_sections() -> Vault {
    let vault = Vault::new();
    let section = format!("# Work\n\n{}", log_lines(0, 5));
    for n in 0..60 {
        vault.add(&format!("@linked/papers/{n}.md"), &section, |_, _| NEAR);
    }
    for path in ["a.md", "b.md"] {
        vault.add(path, &section, |_, _| [0.8, 0.6]);
    }
    vault
}

fn paths(hits: &[BlockSectionHit]) -> Vec<&str> {
    let mut paths: Vec<&str> = hits.iter().map(|hit| hit.note.path.as_str()).collect();
    paths.sort();
    paths
}

#[test]
fn linked_sections_take_no_place_when_the_search_leaves_them_out() {
    let vault = vault_with_nearer_linked_sections();

    assert_eq!(paths(&vault.search(2, None, None, false)), ["a.md", "b.md"]);
    assert_eq!(paths(&vault.search(15, None, None, false)), ["a.md", "b.md"]);
    assert_eq!(paths(&vault.search(15, Some((0, 200)), None, false)), ["a.md", "b.md"]);
}

#[test]
fn a_scope_of_linked_files_is_empty_when_the_search_leaves_them_out() {
    let vault = vault_with_nearer_linked_sections();
    let scope = ScopeFilter { paths: vec![], prefixes: vec!["@linked/papers/".into()] };

    assert_eq!(vault.search(5, None, Some(&scope), true).len(), 5);
    assert!(vault.search(5, None, Some(&scope), false).is_empty());
}

#[test]
fn linked_sections_keep_their_places_when_the_search_includes_them() {
    let vault = vault_with_nearer_linked_sections();

    let hits = vault.search(15, None, None, true);

    assert_eq!(hits.len(), 15);
    assert!(hits.iter().all(|hit| search_db::is_linked_path(&hit.note.path)));
}

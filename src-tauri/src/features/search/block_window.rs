use crate::features::search::db as search_db;
use crate::features::search::hnsw_index::VectorIndex;
use crate::features::search::model::{BlockSectionHit, LineRange};
use crate::features::search::vector_db::{block_window_key, get_block_hashes};
use rusqlite::Connection;
use std::collections::HashMap;

struct EmbeddedWindow {
    index: usize,
    section_hash: String,
}

/// The nearest sections, with what the lines of their matched windows are read
/// from. A caller holds its locks for [`BlockCandidates::read`] only.
pub(crate) struct BlockCandidates {
    hits: Vec<(BlockSectionHit, Option<EmbeddedWindow>)>,
    bodies: HashMap<String, String>,
}

impl BlockCandidates {
    /// `nearest` gives each section with the number of its nearest window.
    pub(crate) fn read(
        conn: &Connection,
        idx: &VectorIndex,
        nearest: Vec<(BlockSectionHit, usize)>,
    ) -> Result<Self, String> {
        let hits: Vec<_> = nearest
            .into_iter()
            .map(|(hit, index)| {
                let window = has_more_than_one_window(idx, &hit)
                    .then(|| get_block_hashes(conn, &hit.note.path).remove(&hit.heading_id))
                    .flatten()
                    .map(|section_hash| EmbeddedWindow { index, section_hash });
                (hit, window)
            })
            .collect();
        let paths: Vec<&str> = hits
            .iter()
            .filter(|(_, window)| window.is_some())
            .map(|(hit, _)| hit.note.path.as_str())
            .collect();
        let bodies = search_db::get_fts_bodies(conn, &paths)?;
        Ok(Self { hits, bodies })
    }

    /// `split` must cut a section into the windows its vectors were made from, so
    /// that a window number gives the text it encodes.
    pub(crate) fn into_hits(self, split: impl Fn(&str) -> Vec<String>) -> Vec<BlockSectionHit> {
        let Self { hits, bodies } = self;
        hits.into_iter()
            .map(|(mut hit, window)| {
                hit.matched_lines = window.and_then(|window| {
                    matched_lines(&hit, &window, bodies.get(&hit.note.path)?, &split)
                });
                hit
            })
            .collect()
    }
}

fn has_more_than_one_window(idx: &VectorIndex, hit: &BlockSectionHit) -> bool {
    idx.get_vector(&block_window_key(&hit.note.path, &hit.heading_id, 1)).is_some()
}

/// `None` when the text is not the text that was embedded: the window number then
/// says nothing about the lines.
fn matched_lines(
    hit: &BlockSectionHit,
    window: &EmbeddedWindow,
    body: &str,
    split: impl Fn(&str) -> Vec<String>,
) -> Option<LineRange> {
    let section = search_db::embeddable_sections(body, &hit.note.title)
        .into_iter()
        .find(|s| s.heading_id == hit.heading_id && s.hash == window.section_hash)?;
    let (start, end) = window_span(&section.text, &split(&section.text), window.index)?;

    // Counted from the end, because the text starts with the title and the parent
    // headings, which are not lines of the section.
    let line_at = |offset: usize| {
        let lines_after = section.text[offset..].matches('\n').count() as u32;
        hit.end_line.saturating_sub(lines_after).max(hit.start_line)
    };
    Some(LineRange { start_line: line_at(start), end_line: line_at(end) })
}

/// The windows are in text order, so each search starts after the last window. A
/// log can hold the same text many times.
fn window_span(text: &str, windows: &[String], index: usize) -> Option<(usize, usize)> {
    let mut span = (0, 0);
    for window in windows.get(..=index)? {
        let start = span.1 + text[span.1..].find(window.as_str())?;
        span = (start, start + window.len());
    }
    Some(span)
}

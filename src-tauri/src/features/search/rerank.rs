use crate::features::search::cjk_tokenizer::is_cjk;
use crate::features::search::db::{self as search_db, KeywordRule};
use crate::features::search::embeddings::{usable_query_vector, EmbeddingService};
use crate::features::search::hnsw_index::VectorIndex;
use crate::features::search::hybrid;
use crate::features::search::model::{HybridSearchHit, LineRange, ScopeFilter};
use crate::features::search::service::{note_embed_text, SearchQueryInput};
use crate::features::search::vector_db::nearest_block_window;
use rusqlite::Connection;
use std::cmp::Ordering;

/// Scores (query, passage) pairs jointly. Higher is more relevant; the scale
/// is the scorer's own (a cross-encoder logit).
pub trait PassageScorer {
    fn score(&self, query: &str, passages: &[&str]) -> Result<Vec<f32>, String>;
}

/// How many fused hits the reranker reorders (ref: DL-007). Scoring cost is
/// linear in this (~34 ms per pair on CPU), and hybrid recall@10 is already
/// ~0.98, so a deeper window buys latency, not recall.
pub const RERANK_CANDIDATES: usize = 20;

/// Fusion depth to request when reranking: a small `limit` still gets a full
/// window to reorder, so a deep candidate can enter it.
pub fn candidate_pool(limit: usize) -> usize {
    limit.max(RERANK_CANDIDATES)
}

/// What a candidate's passage is built from, read while the DB and index
/// locks are held. Building the text (markdown parse, tokenizer split) and
/// scoring happen after they are released.
pub struct PassageSource {
    title: String,
    body: Option<String>,
    window: Option<(String, usize)>,
    matched_section: Option<LineRange>,
}

pub struct RerankCandidates {
    hits: Vec<HybridSearchHit>,
    sources: Vec<PassageSource>,
}

impl RerankCandidates {
    /// `split` must cut a section into the windows its block vectors were
    /// embedded from, so a window index resolves to the text it encodes.
    pub fn rerank(
        self,
        query: &str,
        scorer: &dyn PassageScorer,
        split: impl Fn(&str) -> Vec<String>,
        limit: usize,
    ) -> Vec<HybridSearchHit> {
        let passages = passage_texts(query, &self.sources, split);
        rerank(query, self.hits, &passages, Some(scorer), limit)
    }
}

/// Fuses a rerank-sized candidate pool and reads each candidate's passage
/// source. Callers hold their locks for this step only.
#[allow(clippy::too_many_arguments)]
pub fn rerank_candidates(
    conn: &Connection,
    note_index: &VectorIndex,
    model: &EmbeddingService,
    query: &SearchQueryInput,
    limit: usize,
    date_range: Option<(i64, i64)>,
    include_linked: bool,
    scope: Option<&ScopeFilter>,
) -> Result<RerankCandidates, String> {
    let hits = hybrid::context_search(
        conn,
        note_index,
        model,
        query,
        candidate_pool(limit),
        date_range,
        include_linked,
        scope,
    )?;
    // Memoized by `context_search`'s own embed of the same text: no second pass.
    let query_vec = model
        .embed_query(&query.text)
        .ok()
        .and_then(|v| usable_query_vector(v, &query.text));
    let sources = passage_sources(conn, query_vec.as_deref(), &hits)?;
    Ok(RerankCandidates { hits, sources })
}

/// One source per hit in the rerank window, in hit order: the note's body, its
/// section window nearest the query, if it has section vectors, and the section
/// that holds the words of the query, if a text match has one.
pub fn passage_sources(
    conn: &Connection,
    query_vec: Option<&[f32]>,
    hits: &[HybridSearchHit],
) -> Result<Vec<PassageSource>, String> {
    hits.iter()
        .take(RERANK_CANDIDATES)
        .map(|hit| {
            let window = match query_vec {
                Some(query) => nearest_block_window(conn, &hit.note.path, query)
                    .map_err(|e| format!("rerank candidate {}: {e}", hit.note.path))?,
                None => None,
            };
            Ok(PassageSource {
                title: hit.note.title.clone(),
                body: search_db::get_fts_body(conn, &hit.note.path),
                window,
                matched_section: hit.matched_section,
            })
        })
        .collect()
}

/// The text each source is scored as: the better of its nearest section window
/// and its matched section, or the whole-note embed text, or the bare title.
pub fn passage_texts(
    query: &str,
    sources: &[PassageSource],
    split: impl Fn(&str) -> Vec<String>,
) -> Vec<String> {
    let words = QueryWords::new(query);
    sources
        .iter()
        .map(|source| {
            let body = source.body.as_deref();
            body.and_then(|body| {
                let nearest = nearest_passage(source, body, &split);
                let matched = matched_passage(source, body, &split, &words);
                better_passage(nearest, matched, &words)
            })
            .or_else(|| body.and_then(|b| note_embed_text(&source.title, b)))
            .unwrap_or_else(|| source.title.clone())
        })
        .collect()
}

/// The window exactly as it was embedded.
fn nearest_passage(
    source: &PassageSource,
    body: &str,
    split: impl Fn(&str) -> Vec<String>,
) -> Option<String> {
    let (heading_id, window_index) = source.window.as_ref()?;
    let section = search_db::embeddable_sections(body, &source.title)
        .into_iter()
        .find(|s| s.heading_id == *heading_id)?;
    split(&section.text).into_iter().nth(*window_index)
}

/// The scorer reads one window of a long section, so this is the first one that
/// holds the most words of the query.
fn matched_passage(
    source: &PassageSource,
    body: &str,
    split: impl Fn(&str) -> Vec<String>,
    words: &QueryWords,
) -> Option<String> {
    let section = search_db::section_text_with_context(body, &source.title, source.matched_section?)?;
    split(&section)
        .into_iter()
        .rev()
        .max_by_key(|window| words.count_in(window))
}

// Most of the query words must be in the matched section. One shared word is
// weaker evidence than the nearest vector, which can match a paraphrase.
fn better_passage(
    nearest: Option<String>,
    matched: Option<String>,
    words: &QueryWords,
) -> Option<String> {
    let (Some(nearest), Some(matched)) = (&nearest, &matched) else {
        return nearest.or(matched);
    };
    let count = words.count_in(matched);
    let matched_wins = count > words.count_in(nearest) && count * 2 > words.0.len();
    Some(if matched_wins { matched } else { nearest }.clone())
}

struct QueryWords(Vec<String>);

impl QueryWords {
    fn new(query: &str) -> Self {
        let words = KeywordRule::AnyContentWord.terms(query);
        Self(words.iter().map(|word| word.to_lowercase()).collect())
    }

    fn count_in(&self, passage: &str) -> usize {
        let passage = passage.to_lowercase();
        let starts: Vec<&str> =
            passage.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
        self.0
            .iter()
            .filter(|word| {
                let in_run_of_text = word.chars().any(is_cjk) && passage.contains(word.as_str());
                in_run_of_text || starts.iter().any(|s| s.starts_with(word.as_str()))
            })
            .count()
    }
}

/// RRF constant for blending the fused order with the reranker's (ref: DL-007).
/// Much smaller than fusion's K=60: over a 20-item window, 60 would flatten
/// both lists into near-ties, so neither signal could move a hit.
const RERANK_BLEND_K: f32 = 10.0;

/// Reorders the top `passages.len()` hits by blending their fused rank with
/// the reranker's rank, then cuts to `limit`. The tail keeps its fused order.
/// Any scorer failure — error, wrong count, non-finite score — returns the
/// fused order unchanged: reranking may only improve on fusion, never take
/// results away.
pub fn rerank(
    query: &str,
    mut hits: Vec<HybridSearchHit>,
    passages: &[String],
    scorer: Option<&dyn PassageScorer>,
    limit: usize,
) -> Vec<HybridSearchHit> {
    let window = passages.len().min(hits.len());
    if let Some(scorer) = scorer.filter(|_| window > 0 && is_rerankable(query)) {
        let texts: Vec<&str> = passages[..window].iter().map(String::as_str).collect();
        match scorer.score(query, &texts) {
            Ok(scores) if scores.len() == window && scores.iter().all(|s| s.is_finite()) => {
                reorder_head(&mut hits, &scores);
            }
            Ok(scores) => log::warn!(
                "reranker returned {} scores for {window} passages (or a non-finite score); keeping fused order",
                scores.len()
            ),
            Err(e) => log::warn!("reranker failed; keeping fused order: {e}"),
        }
    }
    hits.truncate(limit);
    hits
}

fn is_rerankable(query: &str) -> bool {
    query.chars().any(char::is_alphanumeric)
}

// The window's fused scores are reassigned in the new order, so `score` stays
// monotone with list order and on the scale callers fuse it at (RAG adds
// block-search RRF to it and re-sorts).
fn reorder_head(hits: &mut Vec<HybridSearchHit>, scores: &[f32]) {
    let tail = hits.split_off(scores.len());
    let mut window_scores: Vec<f32> = hits.iter().map(|h| h.score).collect();
    window_scores.sort_by(|a, b| b.total_cmp(a));
    let mut blended: Vec<(f32, HybridSearchHit)> = blend_ranks(scores)
        .into_iter()
        .zip(hits.drain(..))
        .collect();
    blended.sort_by(|(a, x), (b, y)| {
        b.partial_cmp(a)
            .unwrap_or(Ordering::Equal)
            .then_with(|| x.note.path.cmp(&y.note.path))
    });
    hits.extend(
        blended
            .into_iter()
            .zip(window_scores)
            .map(|((_, mut hit), score)| {
                hit.score = score;
                hit
            }),
    );
    hits.extend(tail);
}

// RRF over two lists of the same hits: their fused order (the input order)
// and their order by reranker score. Equal reranker scores keep fused order.
fn blend_ranks(scores: &[f32]) -> Vec<f32> {
    let mut by_score: Vec<usize> = (0..scores.len()).collect();
    by_score.sort_by(|&a, &b| scores[b].partial_cmp(&scores[a]).unwrap_or(Ordering::Equal));
    let mut rerank_rank = vec![0usize; scores.len()];
    for (rank, &i) in by_score.iter().enumerate() {
        rerank_rank[i] = rank;
    }
    let rrf = |rank: usize| 1.0 / (RERANK_BLEND_K + rank as f32 + 1.0);
    (0..scores.len())
        .map(|fused_rank| rrf(fused_rank) + rrf(rerank_rank[fused_rank]))
        .collect()
}

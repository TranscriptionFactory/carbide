use crate::features::search::embedding_model::{self, Pooling};
use crate::features::search::hnsw_index::is_usable_vector;
use crate::features::search::model_slot::{fetch_model_files, LoadableModel, ModelLoadNotify, ModelSlot};
use candle_core::{DType, Device, Tensor};
use candle_nn::VarBuilder;
use candle_transformers::models::bert::{BertModel, Config};
use std::collections::HashSet;
use std::ops::Range;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex, PoisonError};
use tauri::{AppHandle, Emitter};
use tokenizers::{PaddingParams, PaddingStrategy, Tokenizer, TruncationParams, TruncationStrategy};

/// Sequence budget the model is encoded at. Covers >95% of PKM sections;
/// shorter sequences yield [B,12,256,256] attention tensors, keeping Metal
/// buffer accumulation below 1 GB at batch_size=16. (ref: DL-001)
pub(crate) const MAX_SEQUENCE_TOKENS: usize = 256;
/// Room for the two special tokens the encoder adds around every input.
const MAX_CONTENT_TOKENS: usize = MAX_SEQUENCE_TOKENS - 2;

/// Tokens that a window shares with the window before it, about 15%: a fact at a cut
/// is then complete in one of the two.
const WINDOW_OVERLAP_TOKENS: usize = 38;

/// The most text of one section, or of one file with no sections, that gets
/// vectors. It is about 250,000 tokens of English, or 1,200 windows. Keyword search
/// still finds the text after it.
pub(crate) const MAX_EMBED_BYTES: usize = 1024 * 1024;

/// Below this the vector carries no direction and dividing by it would produce
/// inf/NaN, which one bad row propagates through an entire cosine graph.
const MIN_NORM: f32 = 1e-12;

/// Byte ceiling applied to whole-note text before it reaches the tokenizer.
/// `tokenizers` truncates in post-processing, so without this a 50 KB note is
/// WordPiece-tokenized in full just to keep [`MAX_CONTENT_TOKENS`] of it. The
/// budget leaves ~32 bytes of headroom per kept token: a token can be a single
/// CJK character (3 bytes), so a naive `budget * k` char slice could drop text
/// the tokenizer would have kept, and only a ceiling this far past any
/// plausible boundary is safe to cut blind.
pub(crate) const PRETRUNCATE_BYTES: usize = MAX_CONTENT_TOKENS * 32;

/// Bytes of text that typically separate the starts of two encoder windows. Used
/// only to size batches, never to cut text.
const BYTES_PER_CHUNK: usize = (MAX_CONTENT_TOKENS - WINDOW_OVERLAP_TOKENS) * 4;

pub struct EmbeddingService {
    model: BertModel,
    tokenizer: Tokenizer,
    // Untruncated twin of `tokenizer`, used only to find chunk boundaries in
    // over-long text.
    splitter: Tokenizer,
    device: Device,
    pooling: Pooling,
    query_prefix: Option<&'static str>,
    // Single-entry cache of the last query embedding. The search graph embeds
    // the same query twice in one pass (hybrid + semantic); this lets the
    // second call skip a redundant BERT forward pass. Scoped to queries so a
    // concurrent document batch cannot evict it between those two calls.
    last_query: Mutex<Option<(String, Vec<f32>)>>,
    // candle's Metal backend is not safe for concurrent forward passes on one
    // device: overlapping passes return NaN or finite garbage, and the garbage
    // passes `is_usable_vector`. Queries run on the blocking pool while the
    // writer embeds documents, so every pass takes this lock.
    forward_lock: Mutex<()>,
}

impl EmbeddingService {
    pub fn new(cache_dir: PathBuf, short_id: &str) -> Result<Self, String> {
        let spec = embedding_model::lookup(short_id);
        let model_id = spec.hf_repo;
        let device = {
            #[cfg(target_os = "macos")]
            {
                match Device::new_metal(0) {
                    Ok(d) => {
                        log::info!("Embedding device: Metal GPU");
                        d
                    }
                    Err(e) => {
                        log::warn!("Metal GPU unavailable, falling back to CPU: {e}");
                        Device::Cpu
                    }
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                Device::Cpu
            }
        };

        // f32 on every device. candle's BERT builds its additive attention mask
        // as `(1 - mask) * f32::MIN` cast to the model dtype
        // (candle-transformers bert.rs `get_extended_attention_mask`); in f16
        // `f32::MIN` saturates to -inf, so every *unmasked* position evaluates
        // `0 * -inf` = NaN and poisons the whole forward pass. There is no
        // f16-safe path through that function, so the dtype is not ours to
        // choose. (ref: DL-002)
        let model_dtype = DType::F32;

        let files = fetch_model_files(cache_dir, model_id)?;

        let config: Config = serde_json::from_str(
            &std::fs::read_to_string(&files.config).map_err(|e| format!("read config: {e}"))?,
        )
        .map_err(|e| format!("parse config: {e}"))?;

        let vb = unsafe {
            VarBuilder::from_mmaped_safetensors(&[files.weights], model_dtype, &device)
                .map_err(|e| format!("load weights: {e}"))?
        };

        let model = BertModel::load(vb, &config).map_err(|e| format!("load model: {e}"))?;

        let mut tokenizer =
            Tokenizer::from_file(&files.tokenizer).map_err(|e| format!("load tokenizer: {e}"))?;
        let splitter = without_truncation(&tokenizer)?;

        tokenizer
            .with_truncation(Some(TruncationParams {
                max_length: MAX_SEQUENCE_TOKENS,
                strategy: TruncationStrategy::LongestFirst,
                ..Default::default()
            }))
            .map_err(|e| format!("tokenizer truncation config: {e}"))?;
        tokenizer.with_padding(Some(PaddingParams {
            strategy: PaddingStrategy::BatchLongest,
            ..Default::default()
        }));

        let service = Self {
            model,
            tokenizer,
            splitter,
            device,
            pooling: spec.pooling,
            query_prefix: spec.query_prefix,
            last_query: Mutex::new(None),
            forward_lock: Mutex::new(()),
        };
        service.check_encoder()?;
        Ok(service)
    }

    /// One forward pass at load. A dtype or kernel fault is uniform — it ruins
    /// one sentence exactly as thoroughly as it ruins a vault — so proving the
    /// encoder here turns what was a silent vault-wide corruption into a model
    /// that refuses to load and says so.
    fn check_encoder(&self) -> Result<(), String> {
        let probe = self.embed_documents(&["carbide encoder self-check"], None)?;
        match probe.first() {
            Some(vector) if is_usable_vector(vector) => Ok(()),
            _ => Err(format!(
                "encoder produced an unusable vector on {:?}",
                self.device
            )),
        }
    }

    /// Embeds a search query: applies the model's asymmetric query prefix and
    /// memoizes the result. Queries are short, so no chunking.
    pub fn embed_query(&self, text: &str) -> Result<Vec<f32>, String> {
        {
            let cache = self.last_query.lock().map_err(|e| e.to_string())?;
            if let Some((ref cached_text, ref cached_vec)) = *cache {
                if cached_text == text {
                    return Ok(cached_vec.clone());
                }
            }
        }
        let prefixed = match self.query_prefix {
            Some(prefix) => format!("{prefix}{text}"),
            None => text.to_string(),
        };
        let mut results = self.embed_batch(&[prefixed.as_str()], None, "query")?;
        let result = results
            .pop()
            .ok_or_else(|| "no embedding result".to_string())?;
        if is_usable_vector(&result) {
            *self.last_query.lock().map_err(|e| e.to_string())? =
                Some((text.to_string(), result.clone()));
        }
        Ok(result)
    }

    /// Embeds indexed content. Never prefixed, never memoized.
    pub fn embed_documents(
        &self,
        texts: &[&str],
        cancel: Option<&AtomicBool>,
    ) -> Result<Vec<Vec<f32>>, String> {
        self.embed_batch(texts, cancel, "documents")
    }

    /// On a CPU a batch of full windows takes as long as its rows one at a time, so one
    /// full window is the limit and a write that waits for the encoder waits for about
    /// 0.2 s. A GPU works on the rows together, and only the caller limits their number.
    pub(crate) fn max_batch_tokens(&self) -> usize {
        if self.device.is_cpu() { MAX_SEQUENCE_TOKENS } else { usize::MAX }
    }

    /// The windows that `text` is embedded as, each within the encoder's budget.
    /// One span of the full text when it already fits, so callers can treat the
    /// single-window case as free.
    pub fn window_spans(&self, text: &str) -> Vec<Range<usize>> {
        token_window_spans(&self.splitter, text)
    }

    pub fn split_to_token_budget(&self, text: &str) -> Vec<String> {
        self.window_spans(text).into_iter().map(|span| text[span].to_string()).collect()
    }

    fn embed_batch(
        &self,
        texts: &[&str],
        cancel: Option<&AtomicBool>,
        caller: &'static str,
    ) -> Result<Vec<Vec<f32>>, String> {
        let pooled = self.encode_pooled(texts, cancel)?;
        if let Some(message) =
            unusable_rows_log_message(&self.device, self.pooling, caller, texts, &pooled)
        {
            log::warn!("{message}");
        }
        Ok(normalize_rows(pooled))
    }

    /// The forward pass and pooling, before normalization. Split out so the
    /// pooled rows can be inspected as the encoder produced them: once
    /// `normalize_rows` has zeroed a degenerate row, a non-finite forward pass
    /// and an all-zero one are indistinguishable.
    pub(crate) fn encode_pooled(
        &self,
        texts: &[&str],
        cancel: Option<&AtomicBool>,
    ) -> Result<Vec<Vec<f32>>, String> {
        if texts.is_empty() {
            return Ok(vec![]);
        }

        let encodings = self
            .tokenizer
            .encode_batch(texts.to_vec(), true)
            .map_err(|e| format!("tokenize: {e}"))?;

        if cancel.is_some_and(|c| c.load(Ordering::Relaxed)) {
            return Err("embedding cancelled".to_string());
        }

        let token_ids: Vec<Vec<u32>> = encodings.iter().map(|e| e.get_ids().to_vec()).collect();
        let attention_masks: Vec<Vec<u32>> = encodings
            .iter()
            .map(|e| e.get_attention_mask().to_vec())
            .collect();
        let type_ids: Vec<Vec<u32>> = encodings
            .iter()
            .map(|e| e.get_type_ids().to_vec())
            .collect();

        let _forward = self
            .forward_lock
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let token_ids = Tensor::new(token_ids, &self.device).map_err(|e| e.to_string())?;
        let attention_mask =
            Tensor::new(attention_masks, &self.device).map_err(|e| e.to_string())?;
        let type_ids = Tensor::new(type_ids, &self.device).map_err(|e| e.to_string())?;

        let hidden = self
            .model
            .forward(&token_ids, &type_ids, Some(&attention_mask))
            .map_err(|e| format!("forward: {e}"))?;

        if cancel.is_some_and(|c| c.load(Ordering::Relaxed)) {
            return Err("embedding cancelled".to_string());
        }

        // Pool on-device, then move only [B, D] across. The hidden state is
        // [B, S, D] — ~6.3 MB at B=32, S=256, D=384 — to produce 48 KB of
        // output, so the transfer, not the pooling arithmetic, is the cost.
        let pooled = pool_on_device(&hidden, &attention_mask, self.pooling)
            .map_err(|e| format!("pool: {e}"))?
            .to_device(&Device::Cpu)
            .map_err(|e| e.to_string())?
            .to_vec2::<f32>()
            .map_err(|e| e.to_string())?;

        if cancel.is_some_and(|c| c.load(Ordering::Relaxed)) {
            return Err("embedding cancelled".to_string());
        }

        Ok(pooled)
    }
}

pub(crate) fn token_window_spans(splitter: &Tokenizer, text: &str) -> Vec<Range<usize>> {
    let text = head_of(text, MAX_EMBED_BYTES);
    // A token never spans fewer than one byte, so text this short cannot exceed the
    // budget and does not need a second tokenization pass.
    if text.len() <= MAX_CONTENT_TOKENS {
        return vec![0..text.len()];
    }
    match token_offsets(splitter, text) {
        Ok(offsets) => window_spans(text, &offsets, MAX_CONTENT_TOKENS, WINDOW_OVERLAP_TOKENS),
        Err(e) => {
            log::warn!("embed: cannot split the text into windows: {e}");
            vec![0..text.len()]
        }
    }
}

/// Small, so that the cores share the work evenly. Parts of 32 KiB take up to twice as
/// long for a file of 400 KB.
const SPLIT_PART_BYTES: usize = 8 * 1024;

/// The byte range of each token. A search cuts each long file that it finds into its
/// windows again, so the parts of the text go to all cores.
fn token_offsets(splitter: &Tokenizer, text: &str) -> tokenizers::Result<Vec<(usize, usize)>> {
    let parts = parts_between_words(text, SPLIT_PART_BYTES);
    let texts: Vec<&str> = parts.iter().map(|part| &text[part.clone()]).collect();
    let encodings = splitter.encode_batch(texts, false)?;
    Ok(parts
        .iter()
        .zip(&encodings)
        .flat_map(|(part, encoding)| {
            encoding.get_offsets().iter().map(|(from, to)| (part.start + from, part.start + to))
        })
        .collect())
}

/// Ranges of about `bytes` that together are the text. Each cut is before a white space,
/// where every model of the registry ends a token, so the tokens of the parts are the
/// tokens of the text.
fn parts_between_words(text: &str, bytes: usize) -> Vec<Range<usize>> {
    let mut parts = Vec::new();
    let mut start = 0;
    while start < text.len() {
        let target = ceil_char_boundary(text, start + bytes);
        let end = text[target..]
            .find(|c: char| c.is_ascii_whitespace())
            .map_or(text.len(), |offset| target + offset);
        parts.push(start..end);
        start = end;
    }
    parts
}

/// The model file limits the input to 512 tokens, which hides the rest of a long
/// text from the splitter.
pub(crate) fn without_truncation(tokenizer: &Tokenizer) -> Result<Tokenizer, String> {
    let mut splitter = tokenizer.clone();
    splitter
        .with_truncation(None)
        .map_err(|e| format!("tokenizer truncation config: {e}"))?;
    splitter.with_padding(None);
    Ok(splitter)
}

/// Caps whole-note text at [`PRETRUNCATE_BYTES`], cutting on a char boundary.
/// The encoder truncates this text to [`MAX_CONTENT_TOKENS`] anyway, so the only
/// content this can lose is text past a point the tokenizer would have discarded
/// — and only if the note averaged over 32 bytes per token up to that point,
/// which no natural language does.
pub(crate) fn pretruncate(text: &str) -> &str {
    head_of(text, PRETRUNCATE_BYTES)
}

fn head_of(text: &str, max_bytes: usize) -> &str {
    &text[..floor_char_boundary(text, max_bytes)]
}

fn floor_char_boundary(text: &str, index: usize) -> usize {
    let mut index = index.min(text.len());
    while !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

fn ceil_char_boundary(text: &str, index: usize) -> usize {
    let mut index = index.min(text.len());
    while !text.is_char_boundary(index) {
        index += 1;
    }
    index
}

/// How many encoder passes `text` will cost once [`EmbeddingService::split_to_token_budget`]
/// has cut it. Estimated from bytes rather than a second tokenizer pass, which
/// would cost more than the batching it sizes ever saves. Callers use it to keep
/// one flush from ballooning into many encoder passes, so an over- or
/// under-estimate costs responsiveness, never correctness.
pub(crate) fn estimated_chunk_count(text: &str) -> usize {
    text.len().min(MAX_EMBED_BYTES).div_ceil(BYTES_PER_CHUNK).max(1)
}

/// The tokens of `text`, without a tokenizer pass. High for text that is not prose: a
/// digit, a sign or a character that is not ASCII can each be one token.
pub(crate) fn estimated_token_count(text: &str) -> usize {
    let letters = text.bytes().filter(u8::is_ascii_alphabetic).count();
    let others = text.chars().filter(|c| !c.is_ascii_alphabetic() && !c.is_whitespace()).count();
    letters.div_ceil(4) + others
}

/// Whether an embedding error reports cancellation rather than a real failure.
/// Callers must stop their loop instead of logging it as a per-item failure.
pub(crate) fn is_cancellation(error: &str) -> bool {
    error.contains("cancelled")
}

/// Chars of input text a diagnostic log line carries — enough to recognize
/// the note or query, short enough to stay a single log line.
pub(crate) const EXCERPT_CHARS: usize = 80;

/// First [`EXCERPT_CHARS`] chars of `text` with control characters escaped,
/// so a log line can name the input that triggered it without newlines or
/// other control bytes breaking the line or hiding in it.
pub(crate) fn excerpt(text: &str) -> String {
    let mut out = String::new();
    for (i, c) in text.chars().enumerate() {
        if i == EXCERPT_CHARS {
            out.push('…');
            break;
        }
        match c {
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

/// Builds the warn for pooled rows the ingest guard will refuse, or `None`
/// when every row is usable. Names the caller and the first unusable input:
/// device/pooling/dims alone never identified what the encoder choked on, and
/// without the input the trigger is unobservable. `texts` must line up with
/// `pooled` one row per input, as every `embed_batch` call does.
pub(crate) fn unusable_rows_log_message(
    device: &Device,
    pooling: Pooling,
    caller: &str,
    texts: &[&str],
    pooled: &[Vec<f32>],
) -> Option<String> {
    let (index, sample) = pooled
        .iter()
        .enumerate()
        .find(|(_, row)| !is_usable_vector(row))?;
    let unusable = pooled.iter().filter(|row| !is_usable_vector(row)).count();
    let nan = sample.iter().filter(|x| x.is_nan()).count();
    let infinite = sample.iter().filter(|x| x.is_infinite()).count();
    let zero = sample.iter().filter(|x| **x == 0.0).count();
    Some(format!(
        "embed: {unusable}/{} pooled rows unusable — caller={caller} device={device:?} \
         pooling={pooling:?} dims={} input={} sample row: nan={nan} inf={infinite} zero={zero}",
        pooled.len(),
        sample.len(),
        excerpt(texts.get(index).copied().unwrap_or("")),
    ))
}

static UNUSABLE_QUERY_WARNED: AtomicBool = AtomicBool::new(false);

/// Filters a query embedding the encoder could not turn into a usable vector.
/// `normalize_rows` has already zeroed such a row, and a zero query is
/// cosine-equidistant from every point, so feeding it to the index would
/// return arbitrary neighbours ranked as confidently as real ones. `None`
/// means "skip the vector leg" — text search degrades honestly instead. The
/// encoder fault is input-specific and repeat queries are common, so the warn
/// fires once per session rather than per query.
pub(crate) fn usable_query_vector(vector: Vec<f32>, query_text: &str) -> Option<Vec<f32>> {
    if is_usable_vector(&vector) {
        return Some(vector);
    }
    if !UNUSABLE_QUERY_WARNED.swap(true, Ordering::Relaxed) {
        log::warn!("{}", unusable_query_log_message(query_text));
    }
    None
}

/// Builds the once-per-session warn for an unusable query embedding, naming
/// the query so the input that triggered the encoder fault is observable.
pub(crate) fn unusable_query_log_message(query_text: &str) -> String {
    format!(
        "embed: query vector unusable — skipping vector leg; query={}",
        excerpt(query_text)
    )
}

/// Content hashes the encoder turned into a refused (non-finite or all-zero)
/// vector this session. Keyed by the input's blake3 hash so an unchanged note
/// or section is skipped on later passes instead of re-embedded forever, while
/// an edited body hashes differently and re-arms. The writer thread is the only
/// producer and consumer, but the set is global so it survives across the
/// session's separate embed passes.
static UNUSABLE_CONTENT_HASHES: LazyLock<Mutex<HashSet<String>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));

fn content_hash(text: &str) -> String {
    blake3::hash(text.as_bytes()).to_hex().to_string()
}

/// Whether `text` produced a refused vector earlier this session and should not
/// be re-selected for embedding.
pub(crate) fn is_unusable_content(text: &str) -> bool {
    let hash = content_hash(text);
    UNUSABLE_CONTENT_HASHES
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .contains(&hash)
}

/// Records that `text` produced a refused vector. Logs the offending excerpt
/// once — the first marking, mirroring the query-side once-guard — and returns
/// whether this marking was the first for the input.
pub(crate) fn mark_unusable_content(text: &str) -> bool {
    let hash = content_hash(text);
    let mut set = UNUSABLE_CONTENT_HASHES
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    if set.insert(hash) {
        log::warn!(
            "embed: refusing to re-embed unusable content; input={}",
            excerpt(text)
        );
        return true;
    }
    false
}

#[cfg(test)]
pub(crate) fn clear_unusable_content_for_test() {
    UNUSABLE_CONTENT_HASHES
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clear();
}

/// Embeds `texts` in one pass, retrying one at a time if the batch fails, so a
/// single unembeddable input costs only itself rather than its whole batch.
/// Entries that fail alone come back as `None`. `Err` means cancelled — the
/// caller must break, not retry.
pub(crate) fn embed_with_singles_fallback<F>(
    texts: &[&str],
    mut embed: F,
) -> Result<Vec<Option<Vec<f32>>>, String>
where
    F: FnMut(&[&str]) -> Result<Vec<Vec<f32>>, String>,
{
    match embed(texts) {
        Ok(vectors) if vectors.len() == texts.len() => {
            return Ok(vectors.into_iter().map(Some).collect())
        }
        Ok(vectors) => log::warn!(
            "embed: batch returned {} vectors for {} texts; retrying one at a time",
            vectors.len(),
            texts.len()
        ),
        Err(e) if is_cancellation(&e) => return Err(e),
        Err(e) => log::warn!(
            "embed: batch of {} failed ({e}); retrying one at a time",
            texts.len()
        ),
    }

    let mut vectors = Vec::with_capacity(texts.len());
    for text in texts {
        match embed(std::slice::from_ref(text)) {
            Ok(mut single) => vectors.push(single.pop()),
            Err(e) if is_cancellation(&e) => return Err(e),
            Err(e) => {
                log::warn!("embed: single text failed: {e}");
                vectors.push(None);
            }
        }
    }
    Ok(vectors)
}

/// Cuts `text` into windows of at most `budget` tokens, using each token's byte
/// span. Each window starts about `overlap` tokens before the end of the last one.
/// Offsets are snapped outward to char boundaries: a normalizer can map a token onto
/// the interior of a multi-byte codepoint, and slicing there would drop the whole
/// window. Falls back to the whole text rather than returning nothing, so no content
/// is ever silently lost.
pub(crate) fn window_spans(
    text: &str,
    offsets: &[(usize, usize)],
    budget: usize,
    overlap: usize,
) -> Vec<Range<usize>> {
    if offsets.len() <= budget {
        return vec![0..text.len()];
    }
    let mut spans = Vec::new();
    let mut first = 0;
    loop {
        let end = window_end(text, offsets, first, budget);
        let span = floor_char_boundary(text, offsets[first].0)
            ..ceil_char_boundary(text, offsets[end - 1].1);
        if !text[span.clone()].trim().is_empty() {
            spans.push(span);
        }
        if end == offsets.len() {
            break;
        }
        first = next_window_start(text, offsets, first, end, overlap);
    }
    if spans.is_empty() {
        spans.push(0..text.len());
    }
    spans
}

/// The text between a token and the token before it.
fn gap_before<'a>(text: &'a str, offsets: &[(usize, usize)], token: usize) -> &'a str {
    text.get(offsets[token - 1].1..offsets[token].0).unwrap_or("")
}

/// The last quarter of a full window is searched for a place to cut: the end of a
/// paragraph, then of a line, then of a word.
fn window_end(text: &str, offsets: &[(usize, usize)], first: usize, budget: usize) -> usize {
    let limit = first + budget;
    if limit >= offsets.len() {
        return offsets.len();
    }
    let earliest = first + (budget * 3 / 4).max(1);
    let last_gap = |is_break: fn(&str) -> bool| {
        (earliest..=limit).rev().find(|token| is_break(gap_before(text, offsets, *token)))
    };
    last_gap(|gap| gap.matches('\n').count() >= 2)
        .or_else(|| last_gap(|gap| gap.contains('\n')))
        .or_else(|| last_gap(|gap| !gap.is_empty()))
        .unwrap_or(limit)
}

fn next_window_start(
    text: &str,
    offsets: &[(usize, usize)],
    first: usize,
    end: usize,
    overlap: usize,
) -> usize {
    let target = end.saturating_sub(overlap).max(first + 1);
    (target..end)
        .find(|token| !gap_before(text, offsets, *token).is_empty())
        .unwrap_or(target)
}

/// Reduces `[B, S, D]` token states to `[B, D]` without leaving the device.
/// Both branches settle on f32 so the contract holds for any dtype the model
/// is loaded at, not just the f32 it currently uses.
pub(crate) fn pool_on_device(
    hidden: &Tensor,
    mask: &Tensor,
    strategy: Pooling,
) -> Result<Tensor, candle_core::Error> {
    match strategy {
        Pooling::Cls => hidden.narrow(1, 0, 1)?.squeeze(1)?.to_dtype(DType::F32),
        Pooling::Mean => {
            let hidden = hidden.to_dtype(DType::F32)?;
            let mask = mask.to_dtype(DType::F32)?;
            let counts = mask.sum(1)?.clamp(1.0f32, f32::INFINITY)?;
            hidden
                .broadcast_mul(&mask.unsqueeze(2)?)?
                .sum(1)?
                .broadcast_div(&counts.unsqueeze(1)?)
        }
    }
}

/// L2-normalizes each row in place. A row whose norm is zero or non-finite is
/// zeroed rather than divided: one NaN in a cosine graph degrades neighbour
/// selection for every query, not just its own.
pub(crate) fn normalize_rows(mut rows: Vec<Vec<f32>>) -> Vec<Vec<f32>> {
    for row in rows.iter_mut() {
        let norm = row.iter().map(|x| x * x).sum::<f32>().sqrt();
        if norm.is_finite() && norm > MIN_NORM {
            row.iter_mut().for_each(|x| *x /= norm);
        } else {
            row.iter_mut().for_each(|x| *x = 0.0);
        }
    }
    rows
}

/// CPU reference for the pooling contract, on plain slices so it is testable
/// with no model and no GPU. `pool_on_device` must agree with it exactly; the
/// pooling tests assert that equivalence.
#[cfg(test)]
pub(crate) fn pool_and_normalize(
    hidden: &[Vec<Vec<f32>>],
    mask: &[Vec<u32>],
    strategy: Pooling,
) -> Vec<Vec<f32>> {
    let pooled: Vec<Vec<f32>> = hidden
        .iter()
        .zip(mask.iter())
        .map(|(sequence, sequence_mask)| match strategy {
            Pooling::Cls => sequence.first().cloned().unwrap_or_default(),
            Pooling::Mean => {
                let dims = sequence.first().map(Vec::len).unwrap_or(0);
                let mut sum = vec![0.0f32; dims];
                let mut count = 0.0f32;
                for (token, keep) in sequence.iter().zip(sequence_mask.iter()) {
                    if *keep == 0 {
                        continue;
                    }
                    count += 1.0;
                    for (acc, x) in sum.iter_mut().zip(token.iter()) {
                        *acc += x;
                    }
                }
                let divisor = count.max(1.0);
                sum.iter_mut().for_each(|x| *x /= divisor);
                sum
            }
        })
        .collect();

    normalize_rows(pooled)
}

pub type EmbeddingServiceState = ModelSlot<EmbeddingService>;

impl LoadableModel for EmbeddingService {
    const KIND: &'static str = "embedding";

    fn load(cache_dir: PathBuf, id: &str) -> Result<Self, String> {
        EmbeddingService::new(cache_dir, id)
    }

    fn on_loaded(app: &AppHandle, notify: ModelLoadNotify) {
        if notify == ModelLoadNotify::Emit {
            let _ = app.emit("embedding_model_loaded", ());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unusable_content_is_marked_once_and_then_skipped() {
        clear_unusable_content_for_test();
        let text = "a note body that poisons the encoder";

        assert!(mark_unusable_content(text), "first marking logs once and returns true");
        assert!(
            !mark_unusable_content(text),
            "re-marking the same input returns false"
        );
        assert!(is_unusable_content(text));

        let other = "an unrelated body";
        assert!(!is_unusable_content(other), "different content is not marked");
        assert!(mark_unusable_content(other), "a distinct input marks independently");

        clear_unusable_content_for_test();
        assert!(!is_unusable_content(text), "clearing the set re-arms the input");
    }
}

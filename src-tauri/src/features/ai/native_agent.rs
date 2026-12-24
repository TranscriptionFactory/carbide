use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{Stream, StreamExt};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

use crate::features::mcp::auth;
use crate::features::mcp::router::McpRouter;
use crate::features::mcp::tools::notes::{page_note, shown_mtime, NotePage};
use crate::features::mcp::types::{ContentBlock, ToolDefinition, ToolResult};

use super::permissions::{
    mint_request_id, option_kind_name, Evaluation, ParkOutcome, PermissionEngine,
    PermissionRequestSpec, SessionPolicy,
};
use super::agent_stream::{
    infer_tool_kind, summarize_chars, summarize_json, AgentEvent, AgentRunSpec, AgentRunState, AgentRunStats,
    PermissionOptionKind, PermissionOptionSpec, ToolSelector,
};
use super::tool_paths::{extract_tool_paths, extract_tool_target, VaultRoot};
use super::service::{AiProviderConfig, AiTransport};
use super::stream::{AiContentPart, AiMessage, AiMessageContent, AiStreamEvent, AiToolCall};

pub const MAX_ITERATIONS: u32 = 16;
/// An unattended run gets a longer leash than a chat turn: nobody is watching to
/// nudge it, so it must be able to finish a multi-note pass on its own.
pub const UNATTENDED_MAX_ITERATIONS: u32 = 48;
/// The ceiling the backend enforces no matter what the frontend asks for. The
/// frontend owns which default applies (`unattended_policy.ts`); this is the
/// backstop it cannot be talked past, so a malformed or hostile spec still
/// terminates.
pub const MAX_ITERATIONS_HARD_CAP: u32 = 128;

/// The one typed-mutation tool an unattended run may call, and only in its
/// typed form.
pub const TYPED_EDIT_TOOL: &str = "edit_note";

/// Why the toolset alone is not enough: `handle_edit_note` has two paths. With a
/// typed `operation` it returns a proposal and writes nothing; with
/// `old_string`/`new_string` it falls through to `shared_ops::edit_note`, which
/// writes to disk. An unattended run advertises `edit_note` for the first path,
/// so the second has to be refused explicitly.
///
/// Returns the refusal text, or `None` when the call may proceed.
pub fn proposal_only_refusal(
    name: &str,
    arguments: Option<&Value>,
    mutating: bool,
) -> Option<String> {
    if !mutating {
        return None;
    }
    if name == TYPED_EDIT_TOOL && has_typed_operation(arguments) {
        return None;
    }
    if name == TYPED_EDIT_TOOL {
        return Some(format!(
            "Tool '{name}' was called without a typed `operation`. An unattended run \
             proposes edits for review and never writes to disk; re-issue the call with \
             the `operation` argument."
        ));
    }
    Some(format!(
        "Tool '{name}' writes directly and is not available to an unattended run. \
         Propose edits with '{TYPED_EDIT_TOOL}' and a typed `operation` instead."
    ))
}

fn has_typed_operation(arguments: Option<&Value>) -> bool {
    arguments
        .and_then(|value| value.get("operation"))
        .is_some_and(|operation| !operation.is_null())
}

/// `requested` of `None` or `0` means "no opinion" and takes the kind's default.
/// Everything is clamped to the hard cap.
pub fn resolve_max_iterations(requested: Option<u32>, unattended: bool) -> u32 {
    let default = if unattended {
        UNATTENDED_MAX_ITERATIONS
    } else {
        MAX_ITERATIONS
    };
    let chosen = match requested {
        Some(value) if value > 0 => value,
        _ => default,
    };
    chosen.min(MAX_ITERATIONS_HARD_CAP)
}
pub const TOOL_RESULT_MAX_CHARS: usize = 4000;
/// The largest part of a note that one `read_note` call gives the model.
pub const READ_NOTE_MAX_CHARS: usize = 20_000;
pub const HISTORY_MAX_MESSAGES: usize = 40;
pub const HISTORY_MAX_CHARS: usize = 100_000;
/// About half of a context window: the rest is for the tool list and the answer.
const HISTORY_CHARS_PER_WINDOW_TOKEN: usize = 2;
const REMOVED_RESULT: &str = "[older result removed]";
const REMOVED_ARGUMENT: &str = "[older text removed]";
const CUT_MARK_CHARS: usize = 120;
const KEPT_ARGUMENT_CHARS: usize = 200;
const MAX_NOTE_READ_RECORDS: usize = 64;
pub const SUMMARY_MAX_CHARS: usize = 200;

pub trait ModelClient: Send + Sync {
    fn stream_turn(
        &self,
        messages: Vec<AiMessage>,
        tools: Vec<ToolDefinition>,
    ) -> impl Stream<Item = AiStreamEvent> + Send;

    /// The most characters of history that one call may send.
    fn context_max_chars(&self) -> usize {
        HISTORY_MAX_CHARS
    }
}

pub fn allowed_tools(catalog: &[ToolDefinition], selector: &ToolSelector) -> Vec<ToolDefinition> {
    catalog
        .iter()
        .filter(|t| auth::selector_allows(selector, &t.name))
        .cloned()
        .collect()
}

pub fn truncate_tool_result(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= TOOL_RESULT_MAX_CHARS {
        return text.to_string();
    }
    let head: String = chars[..TOOL_RESULT_MAX_CHARS].iter().collect();
    let dropped = chars.len() - TOOL_RESULT_MAX_CHARS;
    format!("{head}\n…[truncated {dropped} chars]")
}

type NoteKey = (String, String);

struct ReadProgress {
    /// The note is known from its start to here, with no gap.
    read_to: usize,
    total: usize,
    /// The time of the first page. A page with a different time, or with none,
    /// shows that the known text is not the text of one version of the note.
    mtime: Option<i64>,
}

/// How far the model read each note in this chat. A tool that replaces a whole
/// note is refused while the model knows only a part of it.
#[derive(Default)]
pub struct NoteReads {
    notes: HashMap<NoteKey, ReadProgress>,
    /// The note whose text a result of the present turn holds, by the position
    /// of the result in the messages of the turn.
    shown: HashMap<usize, NoteKey>,
}

/// The read record of each chat between two turns, by the id of the last turn:
/// the frontend sends that id with the next turn. The oldest ones go first.
#[derive(Default)]
pub struct NoteReadRecords {
    chats: VecDeque<(String, NoteReads)>,
}

impl NoteReadRecords {
    pub fn take(&mut self, last_turn: Option<&str>) -> NoteReads {
        self.chats
            .iter()
            .position(|(id, _)| Some(id.as_str()) == last_turn)
            .and_then(|index| self.chats.remove(index))
            .map(|(_, reads)| reads)
            .unwrap_or_default()
    }

    pub fn keep(&mut self, turn: String, reads: NoteReads) {
        if reads.notes.is_empty() {
            return;
        }
        if self.chats.len() == MAX_NOTE_READ_RECORDS {
            self.chats.pop_front();
        }
        self.chats.push_back((turn, reads));
    }
}

/// One tool call, ready to run.
struct PreparedCall {
    args: Option<Value>,
    page: Option<PageRequest>,
    changed: Option<NoteKey>,
    renamed_to: Option<NoteKey>,
}

struct PageRequest {
    offset: usize,
    limit: usize,
    /// The note that the page shows. `None` for an old version of a note.
    note: Option<NoteKey>,
}

/// The model gets `text`. `page` can make a shorter one.
struct FinishedText {
    text: String,
    page: Option<ResultPage>,
}

/// A result that shows a part of a note.
struct ResultPage {
    tool: String,
    offset: usize,
    /// The note from `offset` to its end.
    rest: String,
    /// The data about the note after its text.
    data: String,
}

/// The mark that `page_note` puts after a part is shorter than this.
const PAGE_MARK_CHARS: usize = 150;

impl ResultPage {
    fn shorten(&self, max_chars: usize) -> (String, usize) {
        let others = PAGE_MARK_CHARS + self.data.chars().count();
        let limit = max_chars.saturating_sub(others).max(1);
        let page = page_note(&self.tool, &self.rest, self.offset, Some(limit));
        (with_data(page.text, &self.data), page.end)
    }
}

fn with_data(text: String, data: &str) -> String {
    if data.is_empty() {
        return text;
    }
    format!("{text}\n{data}")
}

/// The tools whose result is the text of a note.
const PAGED_TOOLS: [&str; 2] = ["read_note", "read_note_version"];

fn note_key(vault: &VaultRoot, args: &Value, path_field: &str) -> Option<NoteKey> {
    let path = args.get(path_field)?.as_str()?;
    let vault_id = args
        .get("vault_id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .unwrap_or(vault.id());
    // Only the vault of the session has a known folder to follow links in.
    let location = (vault_id == vault.id())
        .then(|| vault.resolve(path))
        .flatten()
        .map_or_else(|| path.to_string(), |real| real.to_string_lossy().into_owned());
    Some((vault_id.to_string(), location))
}

fn replaces_whole_note(name: &str, args: &Value) -> bool {
    match name {
        "update_note" => true,
        "create_note" => args.get("overwrite").and_then(Value::as_bool) == Some(true),
        _ => false,
    }
}

impl NoteReads {
    fn overwrite_refusal(&self, vault: &VaultRoot, name: &str, args: &Value) -> Option<String> {
        if !replaces_whole_note(name, args) {
            return None;
        }
        let progress = self.notes.get(&note_key(vault, args, "path")?)?;
        let ReadProgress { read_to, total, .. } = progress;
        (read_to < total).then(|| {
            format!(
                "Tool '{name}' was not executed. It replaces the whole note, and you have only \
                 {read_to} of its {total} characters. Call read_note with offset {read_to} to read \
                 the rest, or change a part of the note with edit_note."
            )
        })
    }

    fn record_page(&mut self, key: NoteKey, offset: usize, page: &NotePage, mtime: Option<i64>) {
        let NotePage { end, total, .. } = *page;
        let progress = self.notes.entry(key).or_insert(ReadProgress { read_to: 0, total, mtime });
        progress.total = total;
        if progress.mtime != mtime {
            progress.read_to = 0;
        }
        if offset == 0 {
            progress.mtime = mtime;
        }
        if offset <= progress.read_to {
            progress.read_to = progress.read_to.max(end);
        }
    }

    /// A page is read to the end of the note and is cut in `finish`, so that the
    /// length of the note is known without a parse of the result text.
    fn prepare(&self, vault: &VaultRoot, name: &str, args: Option<&Value>) -> PreparedCall {
        // A link must be followed before the call moves or deletes it.
        let key = |field: &str| args.and_then(|args| note_key(vault, args, field));
        let (changed, renamed_to) = match name {
            "rename_note" => (key("old_path"), key("new_path")),
            "update_note" | "create_note" | "delete_note" => (key("path"), None),
            _ => (None, None),
        };
        let mut call = PreparedCall { args: args.cloned(), page: None, changed, renamed_to };
        let fields = call.args.as_mut().and_then(Value::as_object_mut);
        let Some(fields) = fields.filter(|_| PAGED_TOOLS.contains(&name)) else {
            return call;
        };
        let number = |value: Option<&Value>| value.and_then(Value::as_u64).map(|n| n as usize);
        let offset = number(fields.get("offset")).unwrap_or(0);
        let limit = number(fields.remove("limit").as_ref())
            .filter(|limit| *limit > 0)
            .unwrap_or(READ_NOTE_MAX_CHARS)
            .min(READ_NOTE_MAX_CHARS);
        let note = (name == "read_note").then(|| key("path")).flatten();
        if name == "read_note" {
            let first_mtime = note.as_ref().and_then(|key| self.notes.get(key)?.mtime);
            let expected = fields.entry("expected_mtime").or_insert(Value::Null);
            if expected.is_null() {
                *expected = first_mtime.into();
            }
        }
        call.page = Some(PageRequest { offset, limit, note });
        call
    }

    /// Records what the call did and gives the text for the model, which goes to
    /// `position` in the messages of the turn.
    fn finish(
        &mut self,
        name: &str,
        call: PreparedCall,
        result: &mut ToolResult,
        position: usize,
    ) -> FinishedText {
        let Some(page) = call.page else {
            if !result.is_error {
                self.after_change(name, call.changed, call.renamed_to);
            }
            let text = truncate_tool_result(&tool_result_text(result));
            return FinishedText { text, page: None };
        };
        let mtime = shown_mtime(result);
        // Only the first block is note text. The others are data about the note.
        let blocks = std::mem::take(&mut result.content);
        let mut texts = blocks.into_iter().map(|ContentBlock::Text { text }| text);
        let rest = texts.next().unwrap_or_default();
        let data = texts.collect::<Vec<_>>().join("\n");
        if result.is_error {
            return FinishedText { text: with_data(rest, &data), page: None };
        }
        let shown = page_note(name, &rest, page.offset, Some(page.limit));
        if let Some(key) = page.note {
            self.record_page(key.clone(), page.offset, &shown, mtime);
            self.shown.insert(position, key);
        }
        let page = ResultPage { tool: name.to_string(), offset: page.offset, rest, data };
        FinishedText { text: with_data(shown.text, &page.data), page: Some(page) }
    }

    /// The result at `position` shows its note only to `end`.
    fn shorten_result(&mut self, position: usize, end: usize) {
        let note = self.shown.get(&position);
        if let Some(progress) = note.and_then(|key| self.notes.get_mut(key)) {
            progress.read_to = progress.read_to.min(end);
        }
    }

    fn after_change(&mut self, name: &str, before: Option<NoteKey>, after: Option<NoteKey>) {
        let Some(before) = before else {
            return;
        };
        let progress = self.notes.remove(&before);
        let is_rename = name == "rename_note";
        if let (true, Some(progress), Some(after)) = (is_rename, progress, after) {
            for key in self.shown.values_mut().filter(|key| **key == before) {
                *key = after.clone();
            }
            self.notes.insert(after, progress);
        } else {
            self.shown.retain(|_, key| *key != before);
        }
    }

    /// The history of a chat holds no tool results, so the model starts each turn
    /// with no text of the notes that it read before.
    fn begin_turn(&mut self) {
        self.shown.clear();
        for progress in self.notes.values_mut() {
            progress.read_to = 0;
        }
    }

    /// The model no longer has the text of the result at `position`.
    fn forget_result(&mut self, position: usize) {
        let note = self.shown.remove(&position);
        if let Some(progress) = note.and_then(|key| self.notes.get_mut(&key)) {
            progress.read_to = 0;
        }
    }
}

fn message_char_len(message: &AiMessage) -> usize {
    match &message.content {
        AiMessageContent::Text(text) => text.chars().count(),
        AiMessageContent::Parts(parts) => parts
            .iter()
            .map(|part| match part {
                AiContentPart::Text { text } => text.chars().count(),
                AiContentPart::Image { .. } => 0,
            })
            .sum(),
    }
}

pub fn evict_history(history: Vec<AiMessage>) -> Vec<AiMessage> {
    let mut kept: Vec<AiMessage> = Vec::new();
    let mut chars = 0usize;
    for message in history.into_iter().rev() {
        let len = message_char_len(&message);
        if kept.len() + 1 > HISTORY_MAX_MESSAGES || chars + len > HISTORY_MAX_CHARS {
            break;
        }
        chars += len;
        kept.push(message);
    }
    kept.reverse();

    // An assistant `tool_calls` message and its following `tool` results are one
    // atomic unit: evicting the assistant but keeping a `tool` result leaves an
    // orphaned tool_call_id, which breaks OpenAI-compatible APIs. Drop the
    // orphaned leading `tool` messages the cap left behind.
    let orphan_end = kept
        .iter()
        .position(|message| message.role != "tool")
        .unwrap_or(kept.len());
    kept.drain(..orphan_end);
    kept
}

fn context_len(message: &AiMessage) -> usize {
    let calls = message.tool_calls.iter().flatten();
    message_char_len(message) + calls.map(|call| call.arguments.chars().count()).sum::<usize>()
}

/// The model has not read the results of the last calls yet, so none of them goes
/// away. If they alone are longer than `limit`, the longest ones are cut.
fn cut_last_results(
    turn: &mut [AiMessage],
    pages: &HashMap<usize, ResultPage>,
    note_reads: &mut NoteReads,
    limit: usize,
) {
    let Some(last_calls) = turn.iter().rposition(|message| message.tool_calls.is_some()) else {
        return;
    };
    let lengths: Vec<usize> = turn[last_calls + 1..].iter().map(message_char_len).collect();
    let Some(share) = longest_share(lengths, limit) else {
        return;
    };
    for (position, message) in turn.iter_mut().enumerate().skip(last_calls + 1) {
        let AiMessageContent::Text(text) = &mut message.content else {
            continue;
        };
        if text.chars().count() <= share {
            continue;
        }
        *text = match pages.get(&position) {
            Some(page) => {
                let (shorter, end) = page.shorten(share);
                note_reads.shorten_result(position, end);
                shorter
            }
            None => cut_text(text, share),
        };
    }
}

/// The length that lets results of these lengths fit in `limit` when each longer
/// one is cut to it. `None` when they fit as they are.
fn longest_share(mut lengths: Vec<usize>, limit: usize) -> Option<usize> {
    lengths.sort_unstable();
    let mut left = limit;
    for (index, length) in lengths.iter().enumerate() {
        let share = left / (lengths.len() - index);
        if *length > share {
            return Some(share);
        }
        left -= length;
    }
    None
}

fn cut_text(text: &str, max_chars: usize) -> String {
    let kept = max_chars.saturating_sub(CUT_MARK_CHARS);
    let head: String = text.chars().take(kept).collect();
    let cut = text.chars().count() - kept;
    format!("{head}\n…[{cut} characters cut. To see them, make fewer calls at one time or ask for less.]")
}

/// Shortens the messages of one model call to `limit`, oldest first: the chat
/// before the turn, then the tool results and the written text of the turn. The
/// prompt, the last calls and their results stay, and each call keeps its
/// result. Gives the positions in `turn` of the results that were removed.
fn fit_context(chat: &mut Vec<AiMessage>, turn: &mut [AiMessage], limit: usize) -> Vec<usize> {
    let mut total: usize = chat.iter().chain(turn.iter()).map(context_len).sum();
    let mut dropped = 0;
    while let Some(message) = chat.get(dropped) {
        let is_orphan = dropped > 0 && message.role == "tool";
        if total <= limit && !is_orphan {
            break;
        }
        total -= context_len(message);
        dropped += 1;
    }
    chat.drain(..dropped);

    let last_calls = turn.iter().rposition(|message| message.tool_calls.is_some());
    let mut removed = Vec::new();
    for position in 1..last_calls.unwrap_or_default() {
        if total <= limit {
            break;
        }
        let message = &mut turn[position];
        let before = context_len(message);
        if message.role == "tool" {
            if before <= REMOVED_RESULT.len() {
                continue;
            }
            message.content = AiMessageContent::Text(REMOVED_RESULT.into());
            removed.push(position);
        }
        for call in message.tool_calls.iter_mut().flatten() {
            call.arguments = shorten_arguments(&call.arguments);
        }
        total = total + context_len(message) - before;
    }
    removed
}

fn shorten_arguments(arguments: &str) -> String {
    let Ok(mut value) = serde_json::from_str(arguments) else {
        return arguments.to_string();
    };
    shorten_texts(&mut value);
    value.to_string()
}

fn shorten_texts(value: &mut Value) {
    match value {
        Value::String(text) if text.chars().nth(KEPT_ARGUMENT_CHARS).is_some() => {
            *text = REMOVED_ARGUMENT.into();
        }
        Value::Array(items) => items.iter_mut().for_each(shorten_texts),
        Value::Object(fields) => fields.values_mut().for_each(shorten_texts),
        _ => {}
    }
}

// Scope-aware so a narrowed surface never advertises an "edit" capability the
// selector will refuse at dispatch. Consent is not described here: it can
// change mid-run, and a system prompt cannot.
pub fn build_system_prompt(vault_path: &str, toolset: &ToolSelector) -> String {
    let actions = match toolset {
        ToolSelector::Full => "read, search, and edit notes",
        ToolSelector::Only { .. } => "read and search notes",
    };
    let memory = if auth::selector_allows(toolset, "save_memory") && auth::selector_allows(toolset, "list_memories") {
        "Call list_memories to recall what you saved in earlier sessions and save_memory to keep a durable fact for later. "
    } else if auth::selector_allows(toolset, "save_memory") {
        "Call save_memory to keep a durable fact for later. "
    } else if auth::selector_allows(toolset, "list_memories") {
        "Call list_memories to recall what you saved in earlier sessions. "
    } else {
        ""
    };
    let edits = if auth::selector_allows(toolset, "edit_note") {
        "Prefer edit_note's operation object for replace_span, insert_at_heading, set_frontmatter, or rename_with_repair. These stage review proposals without changing files; read-after-proposal still returns the original note. "
    } else { "" };
    format!(
        "You are Carbide's vault-scoped assistant operating on the vault at {vault_path}. \
Use the provided tools to {actions} before answering. \
{memory}{edits}\
Only act within this vault; do not assume access to anything outside the tool catalog."
    )
}

/// `None` when the model sent no arguments, which some models write as `null`.
fn parse_arguments(arguments: &str) -> Result<Option<Value>, String> {
    if arguments.trim().is_empty() {
        return Ok(None);
    }
    match serde_json::from_str(arguments) {
        Ok(Value::Null) => Ok(None),
        Ok(value @ Value::Object(_)) => Ok(Some(value)),
        Ok(_) => Err("expected a JSON object".into()),
        Err(error) => Err(error.to_string()),
    }
}

/// A server can refuse each later request when the history has broken JSON.
fn replayed_arguments(arguments: &str) -> &str {
    match parse_arguments(arguments) {
        Ok(Some(_)) => arguments,
        _ => "{}",
    }
}

fn summarize_arguments(arguments: &str, parsed: Option<&Value>) -> String {
    match parsed {
        Some(value) => summarize_json(value, SUMMARY_MAX_CHARS),
        None => summarize_chars(arguments, SUMMARY_MAX_CHARS),
    }
}

fn tool_result_text(result: &ToolResult) -> String {
    result
        .content
        .iter()
        .map(|block| match block {
            ContentBlock::Text { text } => text.clone(),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn system_message(prompt: String) -> AiMessage {
    AiMessage {
        role: "system".into(),
        content: AiMessageContent::Text(prompt),
        tool_calls: None,
        tool_call_id: None,
    }
}

fn user_message(prompt: String) -> AiMessage {
    AiMessage {
        role: "user".into(),
        content: AiMessageContent::Text(prompt),
        tool_calls: None,
        tool_call_id: None,
    }
}

fn assistant_tool_call_message(text: &str, calls: &[(String, String, String)]) -> AiMessage {
    AiMessage {
        role: "assistant".into(),
        content: AiMessageContent::Text(text.to_string()),
        tool_calls: Some(
            calls
                .iter()
                .map(|(id, name, arguments)| AiToolCall {
                    id: id.clone(),
                    name: name.clone(),
                    arguments: replayed_arguments(arguments).to_string(),
                })
                .collect(),
        ),
        tool_call_id: None,
    }
}

fn tool_result_message(id: &str, text: String) -> AiMessage {
    AiMessage {
        role: "tool".into(),
        content: AiMessageContent::Text(text),
        tool_calls: None,
        tool_call_id: Some(id.to_string()),
    }
}

/// What the approval hook decided for one dispatch, before any prompt.
pub enum NativeGate {
    Allow,
    Prompt {
        request_id: String,
        wait: futures_util::future::BoxFuture<'static, ParkOutcome>,
    },
}

/// The prompt options the native loop offers — it mints its own, having no
/// agent on the wire to propose any.
pub fn native_permission_options() -> Vec<PermissionOptionSpec> {
    vec![
        PermissionOptionSpec {
            option_id: "allow-once".to_string(),
            label: "Allow".to_string(),
            kind: PermissionOptionKind::AllowOnce,
        },
        PermissionOptionSpec {
            option_id: "allow-always".to_string(),
            label: "Always allow".to_string(),
            kind: PermissionOptionKind::AllowAlways,
        },
        PermissionOptionSpec {
            option_id: "reject-once".to_string(),
            label: "Deny".to_string(),
            kind: PermissionOptionKind::RejectOnce,
        },
    ]
}

pub const NATIVE_AGENT_ID: &str = "native";

struct FinishedCall {
    result: ToolResult,
    was_stopped: bool,
}

/// Runs a tool on a thread that may block. Stop ends the wait for a read. It does
/// not end a write, so the run waits for the result and reports it. `None` when
/// the run stopped with nothing to report.
async fn run_tool<D>(
    dispatch: &Arc<D>,
    name: &str,
    args: Option<Value>,
    mutating: bool,
    abort_rx: &mut oneshot::Receiver<()>,
) -> Option<FinishedCall>
where
    D: Fn(&str, Option<&Value>) -> ToolResult + Send + Sync + 'static,
{
    let mut work = tokio::task::spawn_blocking({
        let dispatch = dispatch.clone();
        let name = name.to_string();
        move || dispatch(&name, args.as_ref())
    });
    let (joined, was_stopped) = tokio::select! {
        biased;
        joined = &mut work => (joined, false),
        Ok(()) = &mut *abort_rx, if !abort_rx.is_terminated() => {
            if !mutating {
                return None;
            }
            (work.await, true)
        }
    };
    let result = joined
        .unwrap_or_else(|error| ToolResult::error(format!("Tool '{name}' failed: {error}")));
    Some(FinishedCall { result, was_stopped })
}

#[allow(clippy::too_many_arguments)]
pub async fn run_native_turn<C, D, E, A>(
    client: C,
    vault: VaultRoot,
    dispatch: D,
    note_reads: &mut NoteReads,
    session_id: String,
    system_prompt: String,
    history: Vec<AiMessage>,
    catalog: Vec<ToolDefinition>,
    toolset: ToolSelector,
    max_iterations: u32,
    unattended: bool,
    mut abort_rx: oneshot::Receiver<()>,
    mut emit: E,
    approval: A,
) where
    C: ModelClient,
    D: Fn(&str, Option<&Value>) -> ToolResult + Send + Sync + 'static,
    E: FnMut(AgentEvent),
    A: Fn(&PermissionRequestSpec) -> NativeGate,
{
    emit(AgentEvent::Init { session_id });
    let start = Instant::now();

    // The catalog is never narrowed by consent — mutating dispatches are
    // gated on approval instead. Only the surface's own scope narrows it.
    let allowed = allowed_tools(&catalog, &toolset);
    let allowed_names: HashSet<String> = allowed.iter().map(|t| t.name.clone()).collect();
    let mutating_names: HashSet<String> = catalog
        .iter()
        .filter(|t| t.mutating)
        .map(|t| t.name.clone())
        .collect();

    let mut num_turns: u32 = 0;
    let mut stopped_at_cap = false;
    let dispatch = Arc::new(dispatch);
    let mut chat = history;
    // The prompt is the last message, and the turn adds its messages after it.
    let mut turn = chat.split_off(chat.len().saturating_sub(1));
    note_reads.begin_turn();
    let mut last_pages = HashMap::new();

    loop {
        if abort_rx.try_recv().is_ok() {
            emit(AgentEvent::Error {
                message: "aborted".into(),
            });
            return;
        }
        if num_turns >= max_iterations {
            // Not an error: the run ends cleanly and whatever it already
            // produced still stands. The flag is what lets the surface say the
            // run was cut short rather than finished.
            stopped_at_cap = true;
            break;
        }
        num_turns += 1;

        let context_limit = client.context_max_chars();
        cut_last_results(&mut turn, &last_pages, note_reads, context_limit);
        last_pages.clear();
        for position in fit_context(&mut chat, &mut turn, context_limit) {
            note_reads.forget_result(position);
        }
        let mut messages = Vec::with_capacity(chat.len() + turn.len() + 1);
        messages.push(system_message(system_prompt.clone()));
        messages.extend(chat.iter().chain(&turn).cloned());

        let mut stream = std::pin::pin!(client.stream_turn(messages, allowed.clone()));
        let mut assistant_text = String::new();
        let mut tool_calls: Vec<(String, String, String)> = Vec::new();
        let mut errored = false;

        loop {
            // A receiver whose sender is gone must not be polled again.
            let next = tokio::select! {
                biased;
                Ok(()) = &mut abort_rx, if !abort_rx.is_terminated() => {
                    emit(AgentEvent::Error { message: "aborted".into() });
                    return;
                }
                next = stream.next() => next,
            };
            let Some(event) = next else { break };
            match event {
                AiStreamEvent::Text { text } => {
                    emit(AgentEvent::Text {
                        delta: text.clone(),
                    });
                    assistant_text.push_str(&text);
                }
                AiStreamEvent::Reasoning { text } => {
                    emit(AgentEvent::Reasoning { delta: text });
                }
                AiStreamEvent::ToolCall {
                    id,
                    name,
                    arguments,
                } => {
                    tool_calls.push((id, name, arguments));
                }
                AiStreamEvent::Error { error } => {
                    emit(AgentEvent::Error { message: error });
                    errored = true;
                    break;
                }
                AiStreamEvent::Done => {}
            }
        }

        if errored {
            return;
        }

        if tool_calls.is_empty() {
            break;
        }

        turn.push(assistant_tool_call_message(&assistant_text, &tool_calls));

        for (id, name, arguments) in tool_calls {
            if abort_rx.try_recv().is_ok() {
                emit(AgentEvent::Error {
                    message: "aborted".into(),
                });
                return;
            }

            let (args_value, argument_error) = match parse_arguments(&arguments) {
                Ok(value) => (value, None),
                Err(error) => (None, Some(error)),
            };
            let input_summary = summarize_arguments(&arguments, args_value.as_ref());
            let paths = args_value
                .as_ref()
                .map(extract_tool_paths)
                .unwrap_or_default();
            let mutating = mutating_names.contains(&name);
            emit(AgentEvent::ToolStart {
                id: id.clone(),
                name: name.clone(),
                kind: infer_tool_kind(&name),
                input_summary: input_summary.clone(),
                paths: paths.clone(),
                mutating,
                locations: Vec::new(),
            });

            let refusal = if !allowed_names.contains(&name) {
                Some(format!(
                    "Tool '{name}' is not available on this surface and was not executed."
                ))
            } else if let Some(error) = argument_error {
                Some(format!(
                    "Tool '{name}' was not executed. Its arguments are not valid JSON: {error}. \
                     Send the arguments again as one JSON object."
                ))
            } else {
                // Ahead of the consent gate on purpose: an unattended run has nobody
                // to prompt, so a write must be refused outright rather than parked.
                unattended
                    .then(|| proposal_only_refusal(&name, args_value.as_ref(), mutating))
                    .flatten()
                    .or_else(|| note_reads.overwrite_refusal(&vault, &name, args_value.as_ref()?))
            };
            if let Some(denial) = refusal {
                emit(AgentEvent::ToolEnd {
                    id: id.clone(),
                    name: name.clone(),
                    ok: false,
                    result_summary: Some(summarize_chars(&denial, SUMMARY_MAX_CHARS)),
                    paths,
                    mutating,
                    edit_operations: None,
                    proposals: None,
                });
                turn.push(tool_result_message(&id, denial));
                continue;
            }

            let spec = PermissionRequestSpec {
                agent_id: NATIVE_AGENT_ID.to_string(),
                tool_call_id: Some(id.clone()),
                name: name.clone(),
                kind: infer_tool_kind(&name),
                input_summary: input_summary.clone(),
                arguments: None,
                paths: paths.clone(),
                target: args_value.as_ref().map(extract_tool_target).unwrap_or_default(),
                vault: vault.clone(),
                mutating,
                pre_authorized: false,
                options: native_permission_options(),
            };
            let approved = match approval(&spec) {
                NativeGate::Allow => true,
                NativeGate::Prompt { request_id, wait } => {
                    emit(spec.to_event(request_id.clone()));
                    // Stop must land while the user is still deciding: dropping
                    // the wait future is what releases the engine's parked entry.
                    let decision = tokio::select! {
                        decision = wait => decision,
                        Ok(()) = &mut abort_rx => {
                            emit(AgentEvent::Error { message: "aborted".into() });
                            return;
                        }
                    };
                    let (outcome, auto, approved) = match decision {
                        ParkOutcome::Selected { kind, auto, .. } => (
                            format!("selected:{}", option_kind_name(kind)),
                            auto,
                            matches!(
                                kind,
                                PermissionOptionKind::AllowOnce
                                    | PermissionOptionKind::AllowAlways
                            ),
                        ),
                        ParkOutcome::Cancelled => ("cancelled".to_string(), true, false),
                        ParkOutcome::Timeout => ("timeout".to_string(), true, false),
                    };
                    emit(AgentEvent::PermissionResolved {
                        request_id,
                        outcome,
                        auto,
                    });
                    approved
                }
            };
            if !approved {
                let denial =
                    format!("Tool '{name}' was denied by the user and was not executed.");
                emit(AgentEvent::ToolEnd {
                    id: id.clone(),
                    name: name.clone(),
                    ok: false,
                    result_summary: Some(summarize_chars(&denial, SUMMARY_MAX_CHARS)),
                    paths,
                    mutating,
                    edit_operations: None,
                    proposals: None,
                });
                turn.push(tool_result_message(&id, denial));
                continue;
            }

            let call = note_reads.prepare(&vault, &name, args_value.as_ref());
            let finished =
                run_tool(&dispatch, &name, call.args.clone(), mutating, &mut abort_rx).await;
            let Some(FinishedCall { mut result, was_stopped }) = finished else {
                emit(AgentEvent::Error { message: "aborted".into() });
                return;
            };
            let FinishedText { text, page } =
                note_reads.finish(&name, call, &mut result, turn.len());
            if let Some(page) = page {
                last_pages.insert(turn.len(), page);
            }
            let ok = !result.is_error;
            emit(AgentEvent::ToolEnd {
                id: id.clone(),
                name: name.clone(),
                ok,
                result_summary: Some(summarize_chars(&text, SUMMARY_MAX_CHARS)),
                paths,
                mutating,
                    edit_operations: (!result.edit_operations.is_empty()).then(|| result.edit_operations.clone()),
                proposals: (!result.proposals.is_empty()).then(|| result.proposals.clone()),
            });
            turn.push(tool_result_message(&id, text));
            if was_stopped {
                emit(AgentEvent::Error { message: "aborted".into() });
                return;
            }
        }
    }

    emit(AgentEvent::Done {
        stats: AgentRunStats {
            duration_ms: start.elapsed().as_millis() as u32,
            num_turns,
            total_cost_usd: 0.0,
            stopped_at_cap,
            stop_reason: None,
        },
    });
}

pub struct TransportModelClient {
    provider_config: AiProviderConfig,
    idle_limit: Option<Duration>,
}

impl TransportModelClient {
    pub fn new(provider_config: AiProviderConfig, idle_limit: Option<Duration>) -> Self {
        Self { provider_config, idle_limit }
    }
}

async fn request_completion(
    config: AiProviderConfig,
    messages: Vec<AiMessage>,
    tools: Vec<ToolDefinition>,
    idle_limit: Option<Duration>,
    tx: tokio::sync::mpsc::UnboundedSender<AiStreamEvent>,
) -> Result<(), String> {
    let AiTransport::Api {
        base_url,
        api_key_env,
    } = &config.transport
    else {
        return Err("Native agent mode requires an API transport".into());
    };

    let url = super::stream::chat_completions_url(base_url);
    let model = config.model.clone().unwrap_or_default();
    let body = super::stream::build_chat_request_body("", &messages, &model, true, Some(&tools));
    let auth_token = super::key_store::resolve_api_key(&config.id, api_key_env.as_deref());

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;
    let mut request = client.post(&url).json(&body);
    if let Some(token) = auth_token {
        request = request.bearer_auth(token);
    }
    let deadline = super::stream::deadline_after(idle_limit);
    let response = super::stream::finish_by(deadline, request.send())
        .await?
        .map_err(|e| format!("Could not reach AI server: {e}"))?;

    super::stream::consume_sse_within(response, idle_limit, &mut |event| {
        let _ = tx.send(event);
    })
    .await
}

impl ModelClient for TransportModelClient {
    fn context_max_chars(&self) -> usize {
        self.provider_config
            .context_window_tokens
            .filter(|tokens| *tokens > 0)
            .map_or(HISTORY_MAX_CHARS, |tokens| {
                (tokens as usize * HISTORY_CHARS_PER_WINDOW_TOKEN).min(HISTORY_MAX_CHARS)
            })
    }

    fn stream_turn(
        &self,
        messages: Vec<AiMessage>,
        tools: Vec<ToolDefinition>,
    ) -> impl Stream<Item = AiStreamEvent> + Send {
        let config = self.provider_config.clone();
        let idle_limit = self.idle_limit;
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        tokio::spawn(async move {
            // The turn drops the receiver when it stops, which closes the request.
            tokio::select! {
                result = request_completion(config, messages, tools, idle_limit, tx.clone()) => {
                    if let Err(error) = result {
                        let _ = tx.send(AiStreamEvent::Error { error });
                    }
                }
                () = tx.closed() => {}
            }
        });
        futures_util::stream::unfold(rx, |mut rx| async move {
            rx.recv().await.map(|event| (event, rx))
        })
    }
}

pub fn spawn_native_turn(
    app: AppHandle,
    event_name: String,
    request_id: String,
    spec: AgentRunSpec,
    policy: Arc<SessionPolicy>,
    abort_rx: oneshot::Receiver<()>,
) {
    let vault = VaultRoot::new(&spec.vault_path);
    let mut router = McpRouter::with_app(app.clone());
    router.set_session_vault(Some(vault.id().to_string()), policy.clone());
    let run_ended = Arc::new(AtomicBool::new(false));
    router.set_run_ended(run_ended.clone());
    let catalog = router.tool_definitions_public();
    let dispatch = move |name: &str, args: Option<&Value>| router.dispatch_tool_public(name, args);

    let mut history = evict_history(spec.history);
    history.push(user_message(spec.prompt.clone()));
    let system_prompt = build_system_prompt(&spec.vault_path, &spec.toolset);
    let max_iterations = resolve_max_iterations(spec.max_iterations, spec.unattended);
    let spec_unattended = spec.unattended;
    let session_id = request_id.clone();
    let last_turn = spec.resume_session_id;
    let idle_limit = spec
        .timeout_seconds
        .filter(|seconds| *seconds > 0)
        .map(|seconds| Duration::from_secs(seconds.into()));
    let client = TransportModelClient::new(spec.provider_config, idle_limit);
    let toolset = spec.toolset;

    let emit_app = app.clone();
    let emit = move |event: AgentEvent| {
        let _ = emit_app.emit(&event_name, event);
    };

    let engine = app
        .state::<std::sync::Arc<PermissionEngine>>()
        .inner()
        .clone();
    let gate_policy = policy.clone();
    let approval = move |spec: &PermissionRequestSpec| -> NativeGate {
        match engine.evaluate(&gate_policy, spec) {
            Evaluation::Allow => NativeGate::Allow,
            Evaluation::Prompt => {
                let request_id = mint_request_id();
                NativeGate::Prompt {
                    wait: Box::pin(engine.ask(&gate_policy, request_id.clone(), spec.clone())),
                    request_id,
                }
            }
        }
    };

    let app_clone = app.clone();
    let req_id = request_id.clone();
    tokio::spawn(async move {
        let state = app_clone.state::<AgentRunState>();
        let mut note_reads = state.note_reads().take(last_turn.as_deref());
        run_native_turn(
            client,
            vault,
            dispatch,
            &mut note_reads,
            session_id,
            system_prompt,
            history,
            catalog,
            toolset,
            max_iterations,
            spec_unattended,
            abort_rx,
            emit,
            approval,
        )
        .await;
        // Stop does not end a tool that reads. Its thread sees this instead.
        run_ended.store(true, Ordering::Relaxed);
        state.note_reads().keep(req_id.clone(), note_reads);
        state.remove_handle(&req_id).await;
        // A native turn IS its session; nothing outlives it that a flip could
        // still be addressed to.
        state.remove_native_policy(&req_id);
    });
}

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Instant;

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
pub const SUMMARY_MAX_CHARS: usize = 200;

pub trait ModelClient: Send + Sync {
    fn stream_turn(
        &self,
        messages: Vec<AiMessage>,
        tools: Vec<ToolDefinition>,
    ) -> impl Stream<Item = AiStreamEvent> + Send;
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

/// How far the model read each note in this turn. A tool that replaces a whole
/// note is refused while the model knows only a part of it.
#[derive(Default)]
struct NoteReads {
    notes: HashMap<NoteKey, ReadProgress>,
}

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
                "Tool '{name}' was not executed. It replaces the whole note, and you read only \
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

    /// Reads to the end of the note and cuts here, so that the length of the
    /// note is known without a parse of the result text.
    fn read_page<D>(&mut self, vault: &VaultRoot, args: &Value, dispatch: &mut D) -> ToolResult
    where
        D: FnMut(&str, Option<&Value>) -> ToolResult,
    {
        let number = |field: &str| args.get(field).and_then(Value::as_u64).map(|n| n as usize);
        let offset = number("offset").unwrap_or(0);
        let limit = number("limit")
            .filter(|limit| *limit > 0)
            .unwrap_or(READ_NOTE_MAX_CHARS)
            .min(READ_NOTE_MAX_CHARS);
        let key = note_key(vault, args, "path");
        let first_mtime = key.as_ref().and_then(|key| self.notes.get(key)?.mtime);
        let mut to_end = args.clone();
        if let Some(fields) = to_end.as_object_mut() {
            fields.remove("limit");
            let expected = fields.entry("expected_mtime").or_insert(Value::Null);
            if expected.is_null() {
                *expected = first_mtime.into();
            }
        }
        let result = dispatch("read_note", Some(&to_end));
        if result.is_error {
            return result;
        }
        let mtime = shown_mtime(&result);
        // Only the first block is note text. The others are data about the note.
        let mut blocks = result.content.into_iter();
        let Some(ContentBlock::Text { text }) = blocks.next() else {
            return ToolResult::error("read_note gave no text".into());
        };
        let page = page_note(&text, offset, Some(limit));
        if let Some(key) = key {
            self.record_page(key, offset, &page, mtime);
        }
        let mut shown = ToolResult::text(page.text);
        shown.content.extend(blocks);
        shown
    }

    fn after_change(&mut self, name: &str, before: Option<NoteKey>, after: Option<NoteKey>) {
        let Some(progress) = before.and_then(|key| self.notes.remove(&key)) else {
            return;
        };
        if let ("rename_note", Some(key)) = (name, after) {
            self.notes.insert(key, progress);
        }
    }

    fn dispatch<D>(
        &mut self,
        vault: &VaultRoot,
        name: &str,
        args: Option<&Value>,
        dispatch: &mut D,
    ) -> (ToolResult, String)
    where
        D: FnMut(&str, Option<&Value>) -> ToolResult,
    {
        if let ("read_note", Some(args)) = (name, args) {
            let result = self.read_page(vault, args, dispatch);
            let text = tool_result_text(&result);
            return (result, text);
        }
        // A link must be followed before the call moves or deletes it.
        let key = |field: &str| args.and_then(|args| note_key(vault, args, field));
        let (before, after) = match name {
            "rename_note" => (key("old_path"), key("new_path")),
            "update_note" | "create_note" | "delete_note" => (key("path"), None),
            _ => (None, None),
        };
        let result = dispatch(name, args);
        if !result.is_error {
            self.after_change(name, before, after);
        }
        let text = truncate_tool_result(&tool_result_text(&result));
        (result, text)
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

fn parse_arguments(arguments: &str) -> Option<Value> {
    let trimmed = arguments.trim();
    if trimmed.is_empty() {
        return None;
    }
    serde_json::from_str(trimmed).ok()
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
                    arguments: arguments.clone(),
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

#[allow(clippy::too_many_arguments)]
pub async fn run_native_turn<C, D, E, A>(
    client: C,
    vault: VaultRoot,
    mut dispatch: D,
    session_id: String,
    system_prompt: String,
    mut history: Vec<AiMessage>,
    catalog: Vec<ToolDefinition>,
    toolset: ToolSelector,
    max_iterations: u32,
    unattended: bool,
    mut abort_rx: oneshot::Receiver<()>,
    mut emit: E,
    approval: A,
) where
    C: ModelClient,
    D: FnMut(&str, Option<&Value>) -> ToolResult,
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
    let mut note_reads = NoteReads::default();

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

        let mut messages = Vec::with_capacity(history.len() + 1);
        messages.push(system_message(system_prompt.clone()));
        messages.extend(history.iter().cloned());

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

        history.push(assistant_tool_call_message(&assistant_text, &tool_calls));

        for (id, name, arguments) in tool_calls {
            if abort_rx.try_recv().is_ok() {
                emit(AgentEvent::Error {
                    message: "aborted".into(),
                });
                return;
            }

            let args_value = parse_arguments(&arguments);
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

            if !allowed_names.contains(&name) {
                let denial = format!(
                    "Tool '{name}' is not available on this surface and was not executed."
                );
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
                history.push(tool_result_message(&id, denial));
                continue;
            }

            // Ahead of the consent gate on purpose: an unattended run has nobody
            // to prompt, so a write must be refused outright rather than parked.
            if let Some(denial) = unattended
                .then(|| proposal_only_refusal(&name, args_value.as_ref(), mutating))
                .flatten()
                .or_else(|| note_reads.overwrite_refusal(&vault, &name, args_value.as_ref()?))
            {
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
                history.push(tool_result_message(&id, denial));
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
                history.push(tool_result_message(&id, denial));
                continue;
            }

            let (result, text) =
                note_reads.dispatch(&vault, &name, args_value.as_ref(), &mut dispatch);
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
            history.push(tool_result_message(&id, text));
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
}

impl TransportModelClient {
    pub fn new(provider_config: AiProviderConfig) -> Self {
        Self { provider_config }
    }
}

async fn request_completion(
    config: AiProviderConfig,
    messages: Vec<AiMessage>,
    tools: Vec<ToolDefinition>,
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
    let auth_token = super::secrets::resolve_api_key(&config.id, api_key_env.as_deref());

    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;
    let mut request = client.post(&url).json(&body);
    if let Some(token) = auth_token {
        request = request.bearer_auth(token);
    }
    let response = request
        .send()
        .await
        .map_err(|e| format!("Could not reach AI server: {e}"))?;

    super::stream::consume_sse_response(response, &mut |event| {
        let _ = tx.send(event);
    })
    .await
}

impl ModelClient for TransportModelClient {
    fn stream_turn(
        &self,
        messages: Vec<AiMessage>,
        tools: Vec<ToolDefinition>,
    ) -> impl Stream<Item = AiStreamEvent> + Send {
        let config = self.provider_config.clone();
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        tokio::spawn(async move {
            // The turn drops the receiver when it stops, which closes the request.
            tokio::select! {
                result = request_completion(config, messages, tools, tx.clone()) => {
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
    let catalog = router.tool_definitions_public();
    let dispatch = move |name: &str, args: Option<&Value>| router.dispatch_tool_public(name, args);

    let mut history = evict_history(spec.history);
    history.push(user_message(spec.prompt.clone()));
    let system_prompt = build_system_prompt(&spec.vault_path, &spec.toolset);
    let max_iterations = resolve_max_iterations(spec.max_iterations, spec.unattended);
    let spec_unattended = spec.unattended;
    let session_id = request_id.clone();
    let client = TransportModelClient::new(spec.provider_config);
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
        run_native_turn(
            client,
            vault,
            dispatch,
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
        let state = app_clone.state::<AgentRunState>();
        state.remove_handle(&req_id).await;
        // A native turn IS its session; nothing outlives it that a flip could
        // still be addressed to.
        state.remove_native_policy(&req_id);
    });
}

use crate::features::pipeline::service as pipeline;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashMap;
use std::future::Future;
use std::io::ErrorKind;
use std::process::{ExitStatus, Stdio};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, ChildStdout, Command};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use tokio::time::Instant;

use super::cli_model::with_model_flag;
use super::service::{substitute_args, AiProviderConfig, AiTransport};
use super::text_run_lockdown::{restrict_text_run_args, restrict_text_run_env};
use crate::features::mcp::types::ToolDefinition;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AiMessage {
    pub role: String,
    pub content: AiMessageContent,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<AiToolCall>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AiToolCall {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(untagged)]
pub enum AiMessageContent {
    Text(String),
    Parts(Vec<AiContentPart>),
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum AiContentPart {
    #[serde(rename = "text")]
    Text { text: String },
    #[serde(rename = "image")]
    Image { media_type: String, data: String },
}

impl From<String> for AiMessageContent {
    fn from(text: String) -> Self {
        AiMessageContent::Text(text)
    }
}

impl From<&str> for AiMessageContent {
    fn from(text: &str) -> Self {
        AiMessageContent::Text(text.to_string())
    }
}

impl AiMessageContent {
    fn as_prompt_text(&self) -> String {
        match self {
            AiMessageContent::Text(text) => text.clone(),
            AiMessageContent::Parts(parts) => parts
                .iter()
                .map(|part| match part {
                    AiContentPart::Text { text } => text.clone(),
                    AiContentPart::Image { .. } => "[image omitted]".to_string(),
                })
                .collect::<Vec<String>>()
                .join("\n"),
        }
    }

    fn to_chat_content(&self) -> serde_json::Value {
        match self {
            AiMessageContent::Text(text) => serde_json::Value::String(text.clone()),
            AiMessageContent::Parts(parts) => serde_json::Value::Array(
                parts
                    .iter()
                    .map(|part| match part {
                        AiContentPart::Text { text } => {
                            serde_json::json!({ "type": "text", "text": text })
                        }
                        AiContentPart::Image { media_type, data } => serde_json::json!({
                            "type": "image_url",
                            "image_url": { "url": format!("data:{media_type};base64,{data}") },
                        }),
                    })
                    .collect(),
            ),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum AiStreamEvent {
    #[serde(rename = "text")]
    Text { text: String },
    #[serde(rename = "reasoning")]
    Reasoning { text: String },
    #[serde(rename = "tool_call")]
    ToolCall {
        id: String,
        name: String,
        arguments: String,
    },
    #[serde(rename = "error")]
    Error { error: String },
    #[serde(rename = "done")]
    Done,
}

struct StreamHandle {
    abort_tx: tokio::sync::oneshot::Sender<()>,
}

pub struct AiStreamState {
    handles: Mutex<HashMap<String, StreamHandle>>,
}

impl Default for AiStreamState {
    fn default() -> Self {
        Self {
            handles: Mutex::new(HashMap::new()),
        }
    }
}

fn speaker_name(role: &str) -> &'static str {
    match role {
        "assistant" => "Assistant",
        "system" => "System",
        _ => "User",
    }
}

fn build_prompt_text(system_prompt: &str, messages: &[AiMessage]) -> String {
    let mut parts = Vec::new();
    if !system_prompt.is_empty() {
        parts.push(system_prompt.to_string());
    }
    let is_conversation = messages.len() > 1;
    for msg in messages {
        let text = msg.content.as_prompt_text();
        parts.push(if is_conversation {
            format!("{}: {text}", speaker_name(&msg.role))
        } else {
            text
        });
    }
    parts.join("\n\n")
}

pub(crate) fn chat_completions_url(base_url: &str) -> String {
    format!("{}/chat/completions", base_url.trim_end_matches('/'))
}

pub(crate) fn build_chat_request_body(
    system_prompt: &str,
    messages: &[AiMessage],
    model: &str,
    stream: bool,
    tools: Option<&[ToolDefinition]>,
) -> serde_json::Value {
    let mut msgs: Vec<serde_json::Value> = Vec::new();
    if !system_prompt.is_empty() {
        msgs.push(serde_json::json!({ "role": "system", "content": system_prompt }));
    }
    for msg in messages {
        let mut entry =
            serde_json::json!({ "role": msg.role, "content": msg.content.to_chat_content() });
        if let Some(calls) = &msg.tool_calls {
            entry["tool_calls"] = calls
                .iter()
                .map(|call| {
                    serde_json::json!({
                        "id": call.id,
                        "type": "function",
                        "function": { "name": call.name, "arguments": call.arguments },
                    })
                })
                .collect();
        }
        if let Some(id) = &msg.tool_call_id {
            entry["tool_call_id"] = serde_json::json!(id);
        }
        msgs.push(entry);
    }
    let mut body = serde_json::json!({
        "model": model,
        "messages": msgs,
        "stream": stream,
    });
    if let Some(tools) = tools.filter(|t| !t.is_empty()) {
        body["tools"] = tools
            .iter()
            .map(|tool| {
                serde_json::json!({
                    "type": "function",
                    "function": {
                        "name": tool.name,
                        "description": tool.description,
                        "parameters": tool.input_schema,
                    },
                })
            })
            .collect();
    }
    body
}

#[derive(Deserialize)]
struct ChatChunk {
    #[serde(default)]
    choices: Vec<ChatChoice>,
    #[serde(default)]
    error: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct ChatChoice {
    #[serde(default)]
    delta: ChatDelta,
    #[serde(default)]
    finish_reason: Option<String>,
}

#[derive(Deserialize, Default)]
struct ChatDelta {
    content: Option<String>,
    #[serde(alias = "reasoning")]
    reasoning_content: Option<String>,
    tool_calls: Option<Vec<ToolCallDelta>>,
}

#[derive(Deserialize)]
struct ToolCallDelta {
    #[serde(default)]
    index: u32,
    id: Option<String>,
    function: Option<ToolCallFunctionDelta>,
}

#[derive(Deserialize)]
struct ToolCallFunctionDelta {
    name: Option<String>,
    arguments: Option<String>,
}

enum SseEvent {
    Delta(ChatDelta),
    Finish(String),
    Error(String),
    Done,
}

impl SseEvent {
    fn is_part_of_answer(&self) -> bool {
        let SseEvent::Delta(delta) = self else {
            return true;
        };
        let has_text = |text: &Option<String>| text.as_ref().is_some_and(|text| !text.is_empty());
        has_text(&delta.content)
            || has_text(&delta.reasoning_content)
            || delta.tool_calls.as_ref().is_some_and(|calls| !calls.is_empty())
    }
}

#[derive(Default)]
struct PartialToolCall {
    id: String,
    name: String,
    arguments: String,
}

#[derive(Default)]
struct ToolCallAssembler {
    calls: std::collections::BTreeMap<u32, PartialToolCall>,
}

impl ToolCallAssembler {
    fn push(&mut self, deltas: Vec<ToolCallDelta>) {
        for delta in deltas {
            let call = self.calls.entry(delta.index).or_default();
            if let Some(id) = delta.id {
                call.id.push_str(&id);
            }
            if let Some(function) = delta.function {
                if let Some(name) = function.name {
                    call.name.push_str(&name);
                }
                if let Some(arguments) = function.arguments {
                    call.arguments.push_str(&arguments);
                }
            }
        }
    }

    fn flush(&mut self) -> Vec<AiStreamEvent> {
        std::mem::take(&mut self.calls)
            .into_values()
            .filter(|call| !call.name.is_empty())
            .map(|call| AiStreamEvent::ToolCall {
                id: call.id,
                name: call.name,
                arguments: call.arguments,
            })
            .collect()
    }
}

struct SseDecoder {
    buf: Vec<u8>,
}

impl SseDecoder {
    fn new() -> Self {
        Self { buf: Vec::new() }
    }

    fn push(&mut self, bytes: &[u8]) -> Vec<SseEvent> {
        self.buf.extend_from_slice(bytes);
        let mut events = Vec::new();
        while let Some(idx) = self.buf.iter().position(|&b| b == b'\n') {
            let line_bytes: Vec<u8> = self.buf.drain(..=idx).collect();
            let line = String::from_utf8_lossy(&line_bytes);
            events.extend(parse_sse_line(line.trim_end_matches(['\r', '\n'])));
        }
        events
    }

    fn finish(self) -> Vec<SseEvent> {
        parse_sse_line(&String::from_utf8_lossy(&self.buf))
    }
}

fn parse_sse_line(line: &str) -> Vec<SseEvent> {
    let Some(data) = line.strip_prefix("data:") else {
        return Vec::new();
    };
    let data = data.trim();
    if data.is_empty() {
        return Vec::new();
    }
    if data == "[DONE]" {
        return vec![SseEvent::Done];
    }
    let Ok(chunk) = serde_json::from_str::<ChatChunk>(data) else {
        return Vec::new();
    };
    if let Some(error) = chunk.error {
        return vec![SseEvent::Error(stream_error_text(&error))];
    }
    let Some(choice) = chunk.choices.into_iter().next() else {
        return Vec::new();
    };
    let mut events = Vec::new();
    let delta = choice.delta;
    if delta.content.is_some() || delta.reasoning_content.is_some() || delta.tool_calls.is_some() {
        events.push(SseEvent::Delta(delta));
    }
    if let Some(reason) = choice.finish_reason.filter(|r| !r.is_empty()) {
        events.push(SseEvent::Finish(reason));
    }
    events
}

fn stream_error_text(error: &serde_json::Value) -> String {
    let detail = error
        .get("message")
        .unwrap_or(error)
        .as_str()
        .map_or_else(|| error.to_string(), str::to_string);
    format!("AI server reported an error: {}", clamp_stderr(&detail))
}

#[tauri::command]
#[specta::specta]
pub async fn ai_stream_start(
    app: AppHandle,
    state: tauri::State<'_, AiStreamState>,
    request_id: String,
    provider_config: AiProviderConfig,
    system_prompt: String,
    messages: Vec<AiMessage>,
    model: Option<String>,
    vault_path: Option<String>,
    timeout_seconds: Option<u64>,
) -> Result<(), String> {
    let event_name = format!("ai:chunk:{}", request_id);

    match &provider_config.transport {
        AiTransport::Cli {
            command,
            args,
            stream_args,
            ..
        } => {
            let args = stream_args.as_deref().unwrap_or(args.as_slice());
            let resolved_model = model.or(provider_config.model.clone()).unwrap_or_default();
            let prompt_text = build_prompt_text(&system_prompt, &messages);
            let prompt_via_stdin = !args.iter().any(|a| a.contains("{prompt}"));

            let final_args = streamed_text_args(
                &provider_config.id,
                command,
                args,
                &resolved_model,
                &prompt_text,
            );

            let path = pipeline::get_expanded_path();

            let probe = tauri::async_runtime::spawn_blocking({
                let command = command.clone();
                let path = path.clone();
                move || pipeline::resolve_cli_with_path(&command, &path)
            })
            .await
            .map_err(|e| e.to_string())?;

            if probe.status != pipeline::CliProbeStatus::Present {
                let error = match (&probe.status, &probe.error) {
                    (_, Some(detail)) if detail.contains("not executable") => {
                        format!("{}: {}", provider_config.name, detail)
                    }
                    (pipeline::CliProbeStatus::Unknown, _) => format!(
                        "Could not verify the {} CLI — set an absolute command path in AI settings",
                        provider_config.name
                    ),
                    _ => format!("{} CLI not found", provider_config.name),
                };
                let _ = app.emit(&event_name, AiStreamEvent::Error { error });
                return Ok(());
            }

            let (abort_tx, abort_rx) = tokio::sync::oneshot::channel::<()>();

            state
                .handles
                .lock()
                .await
                .insert(request_id.clone(), StreamHandle { abort_tx });

            let path = probe
                .resolved_path
                .as_deref()
                .and_then(|p| std::path::Path::new(p).parent())
                .map(|parent| pipeline::path_with_dir_prepended(parent, &path))
                .unwrap_or(path);
            let command = probe.resolved_path.unwrap_or_else(|| command.clone());

            let stream_json = uses_stream_json(&final_args);
            let timeout = timeout_seconds.filter(|s| *s > 0).map(Duration::from_secs);

            tokio::spawn(async move {
                let emit = |event| {
                    let _ = app.emit(&event_name, event);
                };
                let result = run_streaming_cli(
                    emit,
                    CliStream {
                        command: &command,
                        args: &final_args,
                        prompt: &prompt_text,
                        prompt_via_stdin,
                        path: &path,
                        cwd: vault_path.as_deref(),
                        stream_json,
                        timeout,
                    },
                    abort_rx,
                )
                .await;

                if let Err(e) = result {
                    let _ = app.emit(&event_name, AiStreamEvent::Error { error: e });
                }
            });

            Ok(())
        }
        AiTransport::Api {
            base_url,
            api_key_env,
        } => {
            let resolved_model = model.or(provider_config.model.clone()).unwrap_or_default();
            let url = chat_completions_url(base_url);
            let body =
                build_chat_request_body(&system_prompt, &messages, &resolved_model, true, None);
            let auth_token =
                super::secrets::resolve_api_key(&provider_config.id, api_key_env.as_deref());

            let (abort_tx, abort_rx) = tokio::sync::oneshot::channel::<()>();
            state
                .handles
                .lock()
                .await
                .insert(request_id.clone(), StreamHandle { abort_tx });

            let timeout = timeout_seconds.filter(|s| *s > 0).map(Duration::from_secs);

            tokio::spawn(async move {
                let emit = |event| {
                    let _ = app.emit(&event_name, event);
                };
                let result =
                    run_streaming_api(emit, &url, body, auth_token, abort_rx, timeout).await;

                if let Err(e) = result {
                    let _ = app.emit(&event_name, AiStreamEvent::Error { error: e });
                }
            });

            Ok(())
        }
    }
}

async fn run_streaming_api<F: FnMut(AiStreamEvent)>(
    mut emit: F,
    url: &str,
    body: serde_json::Value,
    auth_token: Option<String>,
    abort_rx: tokio::sync::oneshot::Receiver<()>,
    timeout: Option<Duration>,
) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    let mut request = client.post(url).json(&body);
    if let Some(token) = auth_token {
        request = request.bearer_auth(token);
    }

    let ended = tokio::select! {
        result = stream_chat_completions(request, &mut emit) => return result,
        _ = elapse(timeout) => pipeline::TIMED_OUT_ERROR,
        _ = abort_rx => pipeline::ABORTED_ERROR,
    };
    emit(AiStreamEvent::Error {
        error: ended.to_string(),
    });
    Ok(())
}

async fn stream_chat_completions<F: FnMut(AiStreamEvent)>(
    request: reqwest::RequestBuilder,
    emit: &mut F,
) -> Result<(), String> {
    let response = request
        .send()
        .await
        .map_err(|e| format!("Could not reach AI server: {e}"))?;

    consume_sse_response(response, emit).await
}

pub(crate) async fn consume_sse_response<F: FnMut(AiStreamEvent)>(
    response: reqwest::Response,
    emit: &mut F,
) -> Result<(), String> {
    consume_sse_within(response, None, emit).await
}

pub(crate) fn deadline_after(limit: Option<Duration>) -> Option<Instant> {
    limit.map(|limit| Instant::now() + limit)
}

pub(crate) async fn finish_by<T>(
    deadline: Option<Instant>,
    work: impl Future<Output = T>,
) -> Result<T, String> {
    match deadline {
        Some(deadline) => tokio::time::timeout_at(deadline, work)
            .await
            .map_err(|_| pipeline::TIMED_OUT_ERROR.to_string()),
        None => Ok(work.await),
    }
}

/// Ends with the timeout error when the server gives no part of an answer for
/// `idle_limit`. A server can send keep-alive comments and empty deltas with no
/// end, so they do not count as a part.
pub(crate) async fn consume_sse_within<F: FnMut(AiStreamEvent)>(
    response: reqwest::Response,
    idle_limit: Option<Duration>,
    emit: &mut F,
) -> Result<(), String> {
    let mut deadline = deadline_after(idle_limit);
    if !response.status().is_success() {
        let status = response.status();
        let body = finish_by(deadline, response.text()).await?;
        let detail = clamp_stderr(&body.unwrap_or_default());
        let error = if detail.is_empty() {
            format!("AI server returned {status}")
        } else {
            format!("AI server returned {status}: {detail}")
        };
        emit(AiStreamEvent::Error { error });
        return Ok(());
    }

    let mut stream = response.bytes_stream();
    let mut decoder = SseDecoder::new();
    let mut reply = ChatReply::default();

    while let Some(chunk) = finish_by(deadline, stream.next()).await? {
        let bytes = chunk.map_err(|e| format!("Stream error: {e}"))?;
        for event in decoder.push(&bytes) {
            if event.is_part_of_answer() {
                deadline = deadline_after(idle_limit);
            }
            if reply.handle(event, emit) {
                return Ok(());
            }
        }
    }
    for event in decoder.finish() {
        if reply.handle(event, emit) {
            return Ok(());
        }
    }
    reply.close(emit);
    Ok(())
}

const CLOSED_EARLY_ERROR: &str =
    "The AI server closed the stream before the reply was complete";

fn cut_reply_error(finish_reason: &str) -> Option<&'static str> {
    match finish_reason {
        "length" => Some("The reply was cut off because the model reached its output limit"),
        "content_filter" => Some("The reply was cut off by the content filter of the AI server"),
        "error" => Some("The AI server stopped the reply because of an error"),
        _ => None,
    }
}

#[derive(Default)]
struct ChatReply {
    assembler: ToolCallAssembler,
    finished: bool,
}

impl ChatReply {
    /// Returns true when the reply has ended and no later event counts.
    fn handle<F: FnMut(AiStreamEvent)>(&mut self, event: SseEvent, emit: &mut F) -> bool {
        match event {
            SseEvent::Delta(delta) => {
                if let Some(calls) = delta.tool_calls {
                    self.assembler.push(calls);
                }
                if let Some(text) = delta.reasoning_content.filter(|t| !t.is_empty()) {
                    emit(AiStreamEvent::Reasoning { text });
                }
                if let Some(text) = delta.content.filter(|t| !t.is_empty()) {
                    emit(AiStreamEvent::Text { text });
                }
                false
            }
            SseEvent::Finish(reason) => {
                if let Some(error) = cut_reply_error(&reason) {
                    emit(AiStreamEvent::Error {
                        error: error.to_string(),
                    });
                    return true;
                }
                if reason == "tool_calls" {
                    self.flush_tool_calls(emit);
                }
                self.finished = true;
                false
            }
            SseEvent::Error(error) => {
                emit(AiStreamEvent::Error { error });
                true
            }
            SseEvent::Done => {
                self.complete(emit);
                true
            }
        }
    }

    fn close<F: FnMut(AiStreamEvent)>(&mut self, emit: &mut F) {
        if self.finished {
            self.complete(emit);
        } else {
            emit(AiStreamEvent::Error {
                error: CLOSED_EARLY_ERROR.to_string(),
            });
        }
    }

    fn complete<F: FnMut(AiStreamEvent)>(&mut self, emit: &mut F) {
        self.flush_tool_calls(emit);
        emit(AiStreamEvent::Done);
    }

    fn flush_tool_calls<F: FnMut(AiStreamEvent)>(&mut self, emit: &mut F) {
        for event in self.assembler.flush() {
            emit(event);
        }
    }
}

#[derive(Debug, PartialEq)]
struct ThinkSegment {
    reasoning: bool,
    text: String,
}

struct ThinkScanner {
    in_think: bool,
}

impl ThinkScanner {
    fn new() -> Self {
        Self { in_think: false }
    }

    fn scan_line(&mut self, line: &str) -> Vec<ThinkSegment> {
        let mut segments: Vec<ThinkSegment> = Vec::new();
        let mut push = |reasoning: bool, text: &str| {
            if !text.is_empty() {
                segments.push(ThinkSegment {
                    reasoning,
                    text: text.to_string(),
                });
            }
        };
        let mut rest = line;
        loop {
            if self.in_think {
                match rest.find("</think>") {
                    Some(idx) => {
                        push(true, &rest[..idx]);
                        rest = &rest[idx + "</think>".len()..];
                        self.in_think = false;
                    }
                    None => {
                        push(true, rest);
                        break;
                    }
                }
            } else {
                match rest.find("<think>") {
                    Some(idx) => {
                        push(false, &rest[..idx]);
                        rest = &rest[idx + "<think>".len()..];
                        self.in_think = true;
                    }
                    None => {
                        push(false, rest);
                        break;
                    }
                }
            }
        }
        match segments.last_mut() {
            Some(last) => last.text.push('\n'),
            None => segments.push(ThinkSegment {
                reasoning: self.in_think,
                text: "\n".to_string(),
            }),
        }
        segments
    }
}

fn uses_stream_json(args: &[String]) -> bool {
    args.iter().any(|a| a == "--output-format=stream-json")
        || args
            .windows(2)
            .any(|w| w[0] == "--output-format" && w[1] == "stream-json")
}

// A stream-json line is one JSON object per line. Only the partial-message
// deltas carry new text; the `assistant` line that follows them repeats the
// whole message, and emitting both would double every answer. A failed run
// reports its reason in the closing `result` line on stdout, while stderr
// holds at most a terse tag.
fn parse_stream_json_line(line: &str) -> Option<AiStreamEvent> {
    let value: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
    match value.get("type")?.as_str()? {
        "stream_event" => {}
        "result" => return parse_stream_json_result(&value),
        _ => return None,
    }
    let event = value.get("event")?;
    if event.get("type")?.as_str()? != "content_block_delta" {
        return None;
    }
    let delta = event.get("delta")?;
    match delta.get("type")?.as_str()? {
        "text_delta" => Some(AiStreamEvent::Text {
            text: delta.get("text")?.as_str()?.to_string(),
        }),
        "thinking_delta" => Some(AiStreamEvent::Reasoning {
            text: delta.get("thinking")?.as_str()?.to_string(),
        }),
        _ => None,
    }
}

fn parse_stream_json_result(value: &serde_json::Value) -> Option<AiStreamEvent> {
    if !value.get("is_error")?.as_bool()? {
        return None;
    }
    let text = value.get("result")?.as_str()?.trim();
    if text.is_empty() {
        return None;
    }
    Some(AiStreamEvent::Error {
        error: text.to_string(),
    })
}

fn line_events(scanner: &mut ThinkScanner, line: &str, stream_json: bool) -> Vec<AiStreamEvent> {
    if stream_json {
        return parse_stream_json_line(line).into_iter().collect();
    }
    let cleaned = pipeline::clean_cli_line(line);
    // scan_line re-appends the newline next_line_lossy() strips so multi-line CLI
    // replies keep their paragraph structure
    scanner
        .scan_line(&cleaned)
        .into_iter()
        .map(|segment| {
            if segment.reasoning {
                AiStreamEvent::Reasoning { text: segment.text }
            } else {
                AiStreamEvent::Text { text: segment.text }
            }
        })
        .collect()
}

// Every channel reports an elapsed run as pipeline::TIMED_OUT_ERROR; the
// kernel turns that sentinel into a message naming the configured limit.
async fn elapse(timeout: Option<Duration>) {
    match timeout {
        Some(duration) => tokio::time::sleep(duration).await,
        None => std::future::pending().await,
    }
}

pub(crate) struct CliStream<'a> {
    pub(crate) command: &'a str,
    pub(crate) args: &'a [String],
    pub(crate) prompt: &'a str,
    pub(crate) prompt_via_stdin: bool,
    pub(crate) path: &'a str,
    pub(crate) cwd: Option<&'a str>,
    pub(crate) stream_json: bool,
    pub(crate) timeout: Option<Duration>,
}

pub(crate) fn streamed_text_args(
    provider_id: &str,
    command: &str,
    args: &[String],
    model: &str,
    prompt: &str,
) -> Vec<String> {
    let args = with_model_flag(provider_id, command, args, model);
    substitute_args(&args, prompt, model, None)
}

pub(crate) fn streamed_text_command(
    command: &str,
    args: &[String],
    path: &str,
    cwd: Option<&str>,
) -> Command {
    let mut cmd = Command::new(command);
    cmd.args(restrict_text_run_args(command, args))
        .env("PATH", path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    if let Some(dir) = cwd.filter(|d| !d.is_empty()) {
        cmd.current_dir(dir);
    }
    restrict_text_run_env(cmd.as_std_mut());
    cmd
}

pub(crate) async fn run_streaming_cli<F: FnMut(AiStreamEvent)>(
    mut emit: F,
    run: CliStream<'_>,
    abort_rx: tokio::sync::oneshot::Receiver<()>,
) -> Result<(), String> {
    let command = run.command;
    let stdin = if run.prompt_via_stdin {
        Stdio::piped()
    } else {
        Stdio::null()
    };
    let mut child = streamed_text_command(command, run.args, run.path, run.cwd)
        .stdin(stdin)
        .spawn()
        .map_err(|e| format!("Failed to spawn {command}: {e}"))?;

    let write_error = prompt_write_error(child.stdin.take(), run.prompt);
    let stdout = child.stdout.take().ok_or("Failed to capture stdout")?;
    let stderr = child.stderr.take().map(|stderr| {
        tokio::spawn(async move {
            let mut bytes = Vec::new();
            let _ = BufReader::new(stderr).read_to_end(&mut bytes).await;
            String::from_utf8_lossy(&bytes).into_owned()
        })
    });

    let reply = async {
        let reported_error = stream_reply(stdout, run.stream_json, &mut emit)
            .await
            .map_err(|e| format!("Failed to read the output of `{command}`: {e}"))?;
        let status = child
            .wait()
            .await
            .map_err(|e| format!("Process error: {e}"))?;
        match reported_error {
            Some(error) => Err(error),
            None if status.success() => Ok(()),
            None => Err(exit_error(command, status, stderr, run.prompt).await),
        }
    };

    let result = tokio::select! {
        result = reply => result,
        error = write_error => Err(error),
        _ = elapse(run.timeout) => Err(pipeline::TIMED_OUT_ERROR.to_string()),
        _ = abort_rx => Err(pipeline::ABORTED_ERROR.to_string()),
    };

    match result {
        Ok(()) => {
            emit(AiStreamEvent::Done);
            Ok(())
        }
        Err(error) => {
            let _ = child.kill().await;
            Err(error)
        }
    }
}

// Resolves only for a failure that must end the run. A broken pipe means that
// the child closed its stdin or exited, so its status and stderr give the answer.
async fn prompt_write_error(stdin: Option<ChildStdin>, prompt: &str) -> String {
    if let Some(mut stdin) = stdin {
        if let Err(e) = stdin.write_all(prompt.as_bytes()).await {
            if e.kind() != ErrorKind::BrokenPipe {
                return format!("Failed to write stdin: {e}");
            }
        }
    }
    std::future::pending().await
}

async fn stream_reply<F: FnMut(AiStreamEvent)>(
    stdout: ChildStdout,
    stream_json: bool,
    emit: &mut F,
) -> std::io::Result<Option<String>> {
    let mut reader = BufReader::new(stdout);
    let mut scanner = ThinkScanner::new();
    let mut reported_error = None;
    while let Some(line) = next_line_lossy(&mut reader).await? {
        for event in line_events(&mut scanner, &line, stream_json) {
            match event {
                AiStreamEvent::Error { error } => reported_error = Some(error),
                event => emit(event),
            }
        }
    }
    Ok(reported_error)
}

async fn next_line_lossy(
    reader: &mut BufReader<ChildStdout>,
) -> std::io::Result<Option<String>> {
    let mut bytes = Vec::new();
    if reader.read_until(b'\n', &mut bytes).await? == 0 {
        return Ok(None);
    }
    let line = bytes.strip_suffix(b"\n").unwrap_or(&bytes);
    let line = line.strip_suffix(b"\r").unwrap_or(line);
    Ok(Some(String::from_utf8_lossy(line).into_owned()))
}

async fn exit_error(
    command: &str,
    status: ExitStatus,
    stderr: Option<JoinHandle<String>>,
    prompt: &str,
) -> String {
    let code = status.code().unwrap_or(-1);
    let detail = collect_stderr_detail(stderr, prompt).await;
    if detail.is_empty() {
        format!(
            "`{command}` exited with code {code} with no output — check it is installed, authenticated, and the model is available"
        )
    } else {
        format!("`{command}` exited with code {code}: {detail}")
    }
}

async fn collect_stderr_detail(
    handle: Option<JoinHandle<String>>,
    prompt: &str,
) -> String {
    let Some(handle) = handle else {
        return String::new();
    };
    stderr_detail(&handle.await.unwrap_or_default(), prompt)
}

// `codex exec` echoes its whole prompt, note included, to stderr. Kept, that
// echo would be shown as the error and scanned by the error classifier. Both
// sides go through clean_cli_output so they compare in the same form, and only
// whole lines are removed, so a short prompt cannot cut a word out. A CLI can
// trim the prompt before it echoes it, so the first line also matches without
// its indentation.
pub(crate) fn stderr_detail(stderr: &str, prompt: &str) -> String {
    let echo = pipeline::clean_cli_output(prompt);
    let lines = format!("\n{}\n", pipeline::clean_cli_output(stderr));
    let without_echo = lines
        .replace(&format!("\n{echo}\n"), "\n\n")
        .replace(&format!("\n{}\n", echo.trim_start()), "\n\n");
    clamp_stderr(&without_echo)
}

pub(crate) fn clamp_stderr(raw: &str) -> String {
    const MAX_CHARS: usize = 800;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= MAX_CHARS {
        trimmed.to_string()
    } else {
        let tail: String = chars[chars.len() - MAX_CHARS..].iter().collect();
        format!("…{tail}")
    }
}

#[tauri::command]
#[specta::specta]
pub async fn ai_stream_abort(
    state: tauri::State<'_, AiStreamState>,
    request_id: String,
) -> Result<(), String> {
    if let Some(handle) = state.handles.lock().await.remove(&request_id) {
        let _ = handle.abort_tx.send(());
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn ai_test_provider(provider_config: AiProviderConfig) -> Result<String, String> {
    match &provider_config.transport {
        AiTransport::Cli { command, .. } => {
            let command = command.clone();
            let probe = tauri::async_runtime::spawn_blocking(move || pipeline::probe_cli(&command))
                .await
                .map_err(|e| e.to_string())?;
            match probe.status {
                pipeline::CliProbeStatus::Present => Ok(probe
                    .version
                    .map(|v| format!("CLI found · v{v}"))
                    .unwrap_or_else(|| "CLI found".to_string())),
                _ => Err(probe
                    .error
                    .unwrap_or_else(|| format!("{} CLI not found", provider_config.name))),
            }
        }
        AiTransport::Api {
            base_url,
            api_key_env,
        } => {
            let model = provider_config.model.clone().unwrap_or_default();
            let url = chat_completions_url(base_url);
            let messages = vec![AiMessage {
                role: "user".to_string(),
                content: "Reply with exactly OK.".into(),
                tool_calls: None,
                tool_call_id: None,
            }];
            let mut body = build_chat_request_body("", &messages, &model, false, None);
            body["max_tokens"] = serde_json::json!(8);
            let auth_token =
                super::secrets::resolve_api_key(&provider_config.id, api_key_env.as_deref());

            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(15))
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
            let status = response.status();
            if !status.is_success() {
                let detail = clamp_stderr(&response.text().await.unwrap_or_default());
                return Err(if detail.is_empty() {
                    format!("AI server returned {status}")
                } else {
                    format!("AI server returned {status}: {detail}")
                });
            }
            Ok("OK".to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        build_chat_request_body, build_prompt_text, chat_completions_url, clamp_stderr,
        line_events, parse_stream_json_line, stderr_detail, uses_stream_json,
        AiContentPart, AiMessage, AiMessageContent, AiStreamEvent, AiToolCall,
        ChatReply, SseDecoder, SseEvent, ThinkScanner, ThinkSegment, ToolDefinition,
    };
    use crate::features::mcp::types::InputSchema;
    use std::time::Duration;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| (*v).to_string()).collect()
    }

    fn text_of(events: Vec<AiStreamEvent>) -> Vec<String> {
        events
            .into_iter()
            .filter_map(|e| match e {
                AiStreamEvent::Text { text } => Some(text),
                _ => None,
            })
            .collect()
    }

    fn msg(role: &str, content: AiMessageContent) -> AiMessage {
        AiMessage {
            role: role.to_string(),
            content,
            tool_calls: None,
            tool_call_id: None,
        }
    }

    fn deltas(events: Vec<SseEvent>) -> Vec<String> {
        events
            .into_iter()
            .filter_map(|e| match e {
                SseEvent::Delta(d) => d.content,
                SseEvent::Finish(_) | SseEvent::Error(_) | SseEvent::Done => None,
            })
            .collect()
    }

    fn seg(reasoning: bool, text: &str) -> ThinkSegment {
        ThinkSegment {
            reasoning,
            text: text.to_string(),
        }
    }

    #[test]
    fn chat_url_appends_completions_path() {
        assert_eq!(
            chat_completions_url("http://localhost:1234/v1"),
            "http://localhost:1234/v1/chat/completions"
        );
    }

    #[test]
    fn chat_url_strips_trailing_slash() {
        assert_eq!(
            chat_completions_url("http://localhost:1234/v1/"),
            "http://localhost:1234/v1/chat/completions"
        );
    }

    #[test]
    fn request_body_prepends_system_and_keeps_messages() {
        let msgs = vec![msg("user", "hi".into())];
        let body = build_chat_request_body("sys", &msgs, "m", true, None);
        assert_eq!(body["model"], "m");
        assert_eq!(body["stream"], true);
        let arr = body["messages"].as_array().unwrap();
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["role"], "system");
        assert_eq!(arr[0]["content"], "sys");
        assert_eq!(arr[1]["role"], "user");
        assert_eq!(arr[1]["content"], "hi");
    }

    #[test]
    fn request_body_omits_empty_system() {
        let body = build_chat_request_body("", &[], "m", true, None);
        assert_eq!(body["messages"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn decoder_emits_single_delta() {
        let mut d = SseDecoder::new();
        let evs = d.push(b"data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\n");
        assert_eq!(deltas(evs), vec!["Hi".to_string()]);
    }

    #[test]
    fn decoder_reassembles_event_split_across_chunks() {
        let mut d = SseDecoder::new();
        assert!(d.push(b"data: {\"choices\":[{\"delta\":{\"con").is_empty());
        let evs = d.push(b"tent\":\"Hi\"}}]}\n");
        assert_eq!(deltas(evs), vec!["Hi".to_string()]);
    }

    #[test]
    fn decoder_yields_multiple_events_in_one_chunk() {
        let mut d = SseDecoder::new();
        let evs = d.push(
            b"data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\ndata: {\"choices\":[{\"delta\":{\"content\":\"b\"}}]}\n",
        );
        assert_eq!(deltas(evs), vec!["a".to_string(), "b".to_string()]);
    }

    #[test]
    fn decoder_emits_done_on_sentinel() {
        let mut d = SseDecoder::new();
        let evs = d.push(b"data: [DONE]\n\n");
        assert!(matches!(evs.as_slice(), [SseEvent::Done]));
    }

    #[test]
    fn decoder_ignores_blank_and_comment_lines() {
        let mut d = SseDecoder::new();
        assert!(d.push(b": ping\n\n").is_empty());
    }

    #[test]
    fn decoder_skips_malformed_json() {
        let mut d = SseDecoder::new();
        assert!(d.push(b"data: {not json}\n").is_empty());
    }

    #[test]
    fn decoder_skips_content_less_delta() {
        let mut d = SseDecoder::new();
        let evs = d.push(b"data: {\"choices\":[{\"delta\":{}}]}\n");
        assert!(deltas(evs).is_empty());
    }

    #[test]
    fn decoder_extracts_reasoning_content_delta() {
        let mut d = SseDecoder::new();
        let evs = d.push(b"data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"hmm\"}}]}\n");
        match evs.as_slice() {
            [SseEvent::Delta(delta)] => {
                assert_eq!(delta.reasoning_content.as_deref(), Some("hmm"));
                assert_eq!(delta.content, None);
            }
            other => panic!("expected one delta, got {} events", other.len()),
        }
    }

    #[test]
    fn decoder_accepts_reasoning_alias() {
        let mut d = SseDecoder::new();
        let evs = d.push(b"data: {\"choices\":[{\"delta\":{\"reasoning\":\"hmm\"}}]}\n");
        match evs.as_slice() {
            [SseEvent::Delta(delta)] => {
                assert_eq!(delta.reasoning_content.as_deref(), Some("hmm"));
            }
            other => panic!("expected one delta, got {} events", other.len()),
        }
    }

    #[test]
    fn decoder_keeps_content_and_reasoning_in_same_delta() {
        let mut d = SseDecoder::new();
        let evs = d.push(
            b"data: {\"choices\":[{\"delta\":{\"content\":\"a\",\"reasoning_content\":\"b\"}}]}\n",
        );
        match evs.as_slice() {
            [SseEvent::Delta(delta)] => {
                assert_eq!(delta.content.as_deref(), Some("a"));
                assert_eq!(delta.reasoning_content.as_deref(), Some("b"));
            }
            other => panic!("expected one delta, got {} events", other.len()),
        }
    }

    #[test]
    fn scanner_passes_through_lines_without_tags() {
        let mut s = ThinkScanner::new();
        assert_eq!(s.scan_line("hello"), vec![seg(false, "hello\n")]);
        assert_eq!(s.scan_line(""), vec![seg(false, "\n")]);
    }

    #[test]
    fn scanner_marks_lines_between_tags_as_reasoning() {
        let mut s = ThinkScanner::new();
        assert_eq!(s.scan_line("<think>"), vec![seg(true, "\n")]);
        assert_eq!(s.scan_line("step one"), vec![seg(true, "step one\n")]);
        assert_eq!(s.scan_line("step two"), vec![seg(true, "step two\n")]);
        assert_eq!(s.scan_line("</think>"), vec![seg(false, "\n")]);
        assert_eq!(s.scan_line("answer"), vec![seg(false, "answer\n")]);
    }

    #[test]
    fn scanner_handles_open_and_close_on_same_line() {
        let mut s = ThinkScanner::new();
        assert_eq!(
            s.scan_line("before <think>hidden</think> after"),
            vec![seg(false, "before "), seg(true, "hidden"), seg(false, " after\n")]
        );
        assert_eq!(s.scan_line("next"), vec![seg(false, "next\n")]);
    }

    #[test]
    fn scanner_keeps_reasoning_open_across_lines_until_close() {
        let mut s = ThinkScanner::new();
        assert_eq!(
            s.scan_line("<think>first half"),
            vec![seg(true, "first half\n")]
        );
        assert_eq!(
            s.scan_line("second half</think>answer"),
            vec![seg(true, "second half"), seg(false, "answer\n")]
        );
    }

    #[test]
    fn scanner_flushes_unclosed_think_as_reasoning_until_eof() {
        let mut s = ThinkScanner::new();
        assert_eq!(s.scan_line("<think>never"), vec![seg(true, "never\n")]);
        assert_eq!(s.scan_line("closed"), vec![seg(true, "closed\n")]);
    }

    #[test]
    fn decoder_handles_multibyte_content() {
        let mut d = SseDecoder::new();
        let evs = d.push("data: {\"choices\":[{\"delta\":{\"content\":\"é\"}}]}\n".as_bytes());
        assert_eq!(deltas(evs), vec!["é".to_string()]);
    }

    #[test]
    fn empty_or_whitespace_stderr_yields_nothing() {
        assert_eq!(clamp_stderr(""), "");
        assert_eq!(clamp_stderr("   \n\t "), "");
    }

    #[test]
    fn short_stderr_is_trimmed_and_kept() {
        assert_eq!(
            clamp_stderr("\n  Error: not authenticated\n"),
            "Error: not authenticated"
        );
    }

    #[test]
    fn long_stderr_keeps_a_marked_tail() {
        let raw = "x".repeat(2000);
        let out = clamp_stderr(&raw);
        assert!(out.starts_with('…'));
        assert_eq!(out.chars().count(), 801);
        assert!(out.ends_with('x'));
    }

    #[test]
    fn multibyte_stderr_is_not_split_mid_char() {
        let raw = "é".repeat(2000);
        let out = clamp_stderr(&raw);
        assert!(out.starts_with('…'));
        assert_eq!(out.chars().count(), 801);
    }

    fn spawn_mock_server(response: String) -> std::net::SocketAddr {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            let mut buf = [0u8; 2048];
            let _ = conn.read(&mut buf);
            let _ = conn.write_all(response.as_bytes());
            let _ = conn.flush();
        });
        addr
    }

    #[tokio::test]
    async fn streams_deltas_from_mock_llama_server() {
        let body = concat!(
            "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hello\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\" world\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
            "data: [DONE]\n\n",
        );
        let addr = spawn_mock_server(format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{body}"
        ));

        let response = reqwest::Client::new()
            .post(format!("http://{addr}/v1/chat/completions"))
            .json(&super::build_chat_request_body(
                "sys",
                &[msg("user", "hi".into())],
                "m",
                true,
                None,
            ))
            .send()
            .await
            .unwrap();

        let mut events = Vec::new();
        super::consume_sse_response(response, &mut |e| events.push(e))
            .await
            .unwrap();

        let texts: Vec<String> = events
            .iter()
            .filter_map(|e| match e {
                super::AiStreamEvent::Text { text } => Some(text.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(texts, vec!["Hello".to_string(), " world".to_string()]);
        assert!(matches!(events.last(), Some(super::AiStreamEvent::Done)));
        assert!(!events
            .iter()
            .any(|e| matches!(e, super::AiStreamEvent::ToolCall { .. })));
    }

    #[tokio::test]
    async fn surfaces_http_error_status_from_mock_server() {
        let addr = spawn_mock_server(
            "HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\nmodel not loaded"
                .to_string(),
        );

        let response = reqwest::Client::new()
            .post(format!("http://{addr}/v1/chat/completions"))
            .send()
            .await
            .unwrap();

        let mut events = Vec::new();
        super::consume_sse_response(response, &mut |e| events.push(e))
            .await
            .unwrap();

        match events.as_slice() {
            [super::AiStreamEvent::Error { error }] => {
                assert!(error.contains("500"), "got: {error}");
                assert!(error.contains("model not loaded"), "got: {error}");
            }
            other => panic!("expected one error event, got {other:?}"),
        }
    }

    #[test]
    fn message_content_deserializes_untagged() {
        let text: AiMessage = serde_json::from_str(r#"{"role":"user","content":"hi"}"#).unwrap();
        assert!(matches!(text.content, AiMessageContent::Text(ref s) if s == "hi"));

        let parts: AiMessage = serde_json::from_str(
            r#"{"role":"user","content":[{"type":"text","text":"hi"},{"type":"image","media_type":"image/png","data":"abc"}]}"#,
        )
        .unwrap();
        match parts.content {
            AiMessageContent::Parts(ref p) => assert_eq!(p.len(), 2),
            _ => panic!("expected parts"),
        }
    }

    #[test]
    fn chat_request_body_encodes_image_parts_as_image_url() {
        let messages = vec![msg(
            "user",
            AiMessageContent::Parts(vec![
                AiContentPart::Text {
                    text: "look".to_string(),
                },
                AiContentPart::Image {
                    media_type: "image/png".to_string(),
                    data: "abc".to_string(),
                },
            ]),
        )];
        let body = build_chat_request_body("", &messages, "m", true, None);
        let content = &body["messages"][0]["content"];
        assert_eq!(content[0]["type"], "text");
        assert_eq!(content[1]["type"], "image_url");
        assert_eq!(
            content[1]["image_url"]["url"],
            "data:image/png;base64,abc"
        );
    }

    #[test]
    fn chat_request_body_keeps_plain_string_content() {
        let messages = vec![msg("user", AiMessageContent::Text("hi".to_string()))];
        let body = build_chat_request_body("sys", &messages, "m", true, None);
        assert_eq!(body["messages"][0]["content"], "sys");
        assert_eq!(body["messages"][1]["content"], "hi");
    }

    #[test]
    fn cli_prompt_strips_images() {
        let messages = vec![msg(
            "user",
            AiMessageContent::Parts(vec![
                AiContentPart::Text {
                    text: "describe".to_string(),
                },
                AiContentPart::Image {
                    media_type: "image/png".to_string(),
                    data: "abc".to_string(),
                },
            ]),
        )];
        let prompt = build_prompt_text("", &messages);
        assert!(prompt.contains("describe"));
        assert!(prompt.contains("[image omitted]"));
        assert!(!prompt.contains("abc"));
    }

    #[test]
    fn cli_prompt_never_injects_role_tags() {
        let messages = vec![msg("user", AiMessageContent::Text("the question".to_string()))];
        let prompt = build_prompt_text("You are an assistant.", &messages);
        assert!(prompt.contains("You are an assistant."));
        assert!(prompt.contains("the question"));
        for tag in ["<system>", "</system>", "<user>", "</user>"] {
            assert!(!prompt.contains(tag), "prompt must not inject {tag}");
        }
    }

    #[test]
    fn cli_prompt_names_the_speaker_of_each_turn_in_a_conversation() {
        let text = |role: &str, text: &str| msg(role, AiMessageContent::Text(text.to_string()));
        let messages = vec![
            text("user", "first question"),
            text("assistant", "first answer"),
            text("user", "second question"),
        ];
        assert_eq!(
            build_prompt_text("Rules.", &messages),
            "Rules.\n\nUser: first question\n\nAssistant: first answer\n\nUser: second question"
        );
    }

    #[test]
    fn cli_prompt_with_one_message_has_no_speaker_name() {
        let messages = vec![msg("user", AiMessageContent::Text("the question".to_string()))];
        assert_eq!(build_prompt_text("Rules.", &messages), "Rules.\n\nthe question");
    }

    fn tool_def(name: &str) -> ToolDefinition {
        ToolDefinition {
            name: name.to_string(),
            description: "desc".to_string(),
            input_schema: InputSchema {
                schema_type: "object".to_string(),
                properties: std::collections::HashMap::new(),
                required: Vec::new(),
            },
            mutating: false,
        }
    }

    #[test]
    fn request_body_serializes_tools_in_function_format() {
        let tools = vec![tool_def("search_notes")];
        let body = build_chat_request_body("", &[], "m", true, Some(&tools));
        let arr = body["tools"].as_array().unwrap();
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0]["type"], "function");
        assert_eq!(arr[0]["function"]["name"], "search_notes");
        assert_eq!(arr[0]["function"]["description"], "desc");
        assert_eq!(arr[0]["function"]["parameters"]["type"], "object");
    }

    #[test]
    fn request_body_omits_tools_when_absent_or_empty() {
        assert!(build_chat_request_body("", &[], "m", true, None)
            .get("tools")
            .is_none());
        assert!(build_chat_request_body("", &[], "m", true, Some(&[]))
            .get("tools")
            .is_none());
    }

    #[test]
    fn request_body_serializes_assistant_tool_calls_in_wire_shape() {
        let mut message = msg("assistant", "".into());
        message.tool_calls = Some(vec![AiToolCall {
            id: "call_1".to_string(),
            name: "search_notes".to_string(),
            arguments: "{\"query\":\"x\"}".to_string(),
        }]);
        let body = build_chat_request_body("", &[message], "m", true, None);
        let call = &body["messages"][0]["tool_calls"][0];
        assert_eq!(call["id"], "call_1");
        assert_eq!(call["type"], "function");
        assert_eq!(call["function"]["name"], "search_notes");
        assert_eq!(call["function"]["arguments"], "{\"query\":\"x\"}");
    }

    #[test]
    fn request_body_serializes_tool_role_message_with_call_id() {
        let mut message = msg("tool", "result text".into());
        message.tool_call_id = Some("call_1".to_string());
        let body = build_chat_request_body("", &[message], "m", true, None);
        let entry = &body["messages"][0];
        assert_eq!(entry["role"], "tool");
        assert_eq!(entry["tool_call_id"], "call_1");
        assert_eq!(entry["content"], "result text");
        assert!(entry.get("tool_calls").is_none());
    }

    #[test]
    fn decoder_emits_finish_reason_as_separate_event() {
        let mut d = SseDecoder::new();
        let evs = d.push(b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n");
        match evs.as_slice() {
            [SseEvent::Finish(reason)] => assert_eq!(reason, "stop"),
            other => panic!("expected one finish event, got {} events", other.len()),
        }
    }

    fn collect_tool_calls(events: &[AiStreamEvent]) -> Vec<(String, String, String)> {
        events
            .iter()
            .filter_map(|e| match e {
                AiStreamEvent::ToolCall {
                    id,
                    name,
                    arguments,
                } => Some((id.clone(), name.clone(), arguments.clone())),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn tool_call_line_split_across_byte_chunks_assembles() {
        let line = "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"c1\",\"function\":{\"name\":\"read_note\",\"arguments\":\"{}\"}}]}}]}\n";
        let mut d = SseDecoder::new();
        let mut reply = ChatReply::default();
        let mut events = Vec::new();
        for piece in line.as_bytes().chunks(7) {
            for event in d.push(piece) {
                reply.handle(event, &mut |e| events.push(e));
            }
        }
        assert!(events.is_empty());
        let calls = collect_tool_calls(&reply.assembler.flush());
        assert_eq!(
            calls,
            vec![(
                "c1".to_string(),
                "read_note".to_string(),
                "{}".to_string()
            )]
        );
    }

    #[tokio::test]
    async fn assembles_tool_call_arguments_fragmented_across_sse_chunks() {
        let body = concat!(
            "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"function\":{\"name\":\"search_notes\",\"arguments\":\"\"}}]}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"{\\\"qu\"}}]}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"ery\\\":\"}}]}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"hnsw\"}}]}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\" index\\\"}\"}}]}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n",
            "data: [DONE]\n\n",
        );
        let addr = spawn_mock_server(format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{body}"
        ));

        let response = reqwest::Client::new()
            .post(format!("http://{addr}/v1/chat/completions"))
            .send()
            .await
            .unwrap();

        let mut events = Vec::new();
        super::consume_sse_response(response, &mut |e| events.push(e))
            .await
            .unwrap();

        let calls = collect_tool_calls(&events);
        assert_eq!(calls.len(), 1);
        let (id, name, arguments) = &calls[0];
        assert_eq!(id, "call_1");
        assert_eq!(name, "search_notes");
        let parsed: serde_json::Value = serde_json::from_str(arguments).unwrap();
        assert_eq!(parsed["query"], "hnsw index");
        assert!(matches!(events.last(), Some(AiStreamEvent::Done)));
        assert!(!events
            .iter()
            .any(|e| matches!(e, AiStreamEvent::Text { .. })));
    }

    #[test]
    fn assembler_tracks_parallel_tool_calls_by_index() {
        let chunks = [
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"a\",\"function\":{\"name\":\"read_note\",\"arguments\":\"{\\\"p\"}},{\"index\":1,\"id\":\"b\",\"function\":{\"name\":\"search_notes\",\"arguments\":\"\"}}]}}]}\n",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"ath\\\":\\\"x\\\"}\"}},{\"index\":1,\"function\":{\"arguments\":\"{}\"}}]}}]}\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n",
        ];
        let mut d = SseDecoder::new();
        let mut reply = ChatReply::default();
        let mut events = Vec::new();
        for chunk in chunks {
            for event in d.push(chunk.as_bytes()) {
                reply.handle(event, &mut |e| events.push(e));
            }
        }
        let calls = collect_tool_calls(&events);
        assert_eq!(
            calls,
            vec![
                (
                    "a".to_string(),
                    "read_note".to_string(),
                    "{\"path\":\"x\"}".to_string()
                ),
                (
                    "b".to_string(),
                    "search_notes".to_string(),
                    "{}".to_string()
                ),
            ]
        );
        assert!(collect_tool_calls(&reply.assembler.flush()).is_empty());
    }

    #[test]
    fn detects_stream_json_in_either_flag_spelling() {
        assert!(uses_stream_json(&args(&[
            "-p",
            "--output-format",
            "stream-json"
        ])));
        assert!(uses_stream_json(&args(&[
            "-p",
            "--output-format=stream-json"
        ])));
        assert!(!uses_stream_json(&args(&["-p", "--output-format", "text"])));
        assert!(!uses_stream_json(&args(&["run", "{model}"])));
    }

    #[test]
    fn parses_text_and_thinking_deltas_from_stream_json() {
        let text = parse_stream_json_line(
            r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}}"#,
        );
        assert!(matches!(text, Some(AiStreamEvent::Text { text }) if text == "hello"));

        let reasoning = parse_stream_json_line(
            r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hmm"}}}"#,
        );
        assert!(matches!(reasoning, Some(AiStreamEvent::Reasoning { text }) if text == "hmm"));
    }

    #[test]
    fn ignores_stream_json_lines_that_carry_no_new_text() {
        let non_delta = [
            r#"{"type":"system","subtype":"init","tools":[]}"#,
            r#"{"type":"stream_event","event":{"type":"message_start","message":{"role":"assistant"}}}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_stop","index":0}}"#,
            r#"{"type":"result","is_error":false,"num_turns":1}"#,
            "not json at all",
            "",
        ];

        for line in non_delta {
            assert!(
                parse_stream_json_line(line).is_none(),
                "expected no event from {line}"
            );
        }
    }

    #[test]
    fn reports_the_result_text_of_a_failed_stream_json_run() {
        let event = parse_stream_json_line(
            r#"{"type":"result","subtype":"success","is_error":true,"api_error_status":404,"result":"There's an issue with the selected model (does-not-exist). It may not exist or you may not have access to it.","num_turns":1}"#,
        );

        assert!(matches!(
            event,
            Some(AiStreamEvent::Error { error })
                if error.contains("issue with the selected model (does-not-exist)")
        ));
    }

    #[test]
    fn ignores_a_failed_result_line_with_no_text() {
        assert!(parse_stream_json_line(
            r#"{"type":"result","is_error":true,"result":"  "}"#
        )
        .is_none());
    }

    // The assistant line repeats the whole message the deltas already streamed.
    #[test]
    fn ignores_the_assistant_line_that_repeats_streamed_text() {
        assert!(parse_stream_json_line(
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"hello"}]}}"#
        )
        .is_none());
    }

    #[test]
    fn plain_text_lines_keep_the_think_scanner() {
        let mut scanner = ThinkScanner::new();

        assert_eq!(
            text_of(line_events(&mut scanner, "plain answer", false)),
            vec!["plain answer\n".to_string()]
        );
        assert!(text_of(line_events(
            &mut scanner,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}}}"#,
            true
        ))
        .contains(&"x".to_string()));
    }

    #[test]
    fn plain_text_lines_keep_their_whitespace() {
        let mut scanner = ThinkScanner::new();
        let reply = [
            "- parent",
            "  - child",
            "",
            "\tindented code",
            "hard break  ",
            "    <think>why</think>    x = 1",
        ];

        let text: String = reply
            .iter()
            .flat_map(|line| text_of(line_events(&mut scanner, line, false)))
            .collect();

        assert_eq!(
            text,
            "- parent\n  - child\n\n\tindented code\nhard break  \n        x = 1\n"
        );
    }

    #[test]
    fn plain_text_lines_drop_terminal_codes_and_keep_indentation() {
        let mut scanner = ThinkScanner::new();

        assert_eq!(
            text_of(line_events(
                &mut scanner,
                "Loading \u{2819}\rLoading \u{2838}\r\u{1b}[32m    return 1\u{1b}[0m",
                false
            )),
            vec!["    return 1\n".to_string()]
        );
    }

    #[test]
    fn stderr_detail_drops_an_echoed_prompt_from_raw_terminal_output() {
        let stderr = "\u{1b}[1mcodex\u{1b}[0m\nuser\nsecret note\r\nline two\r\n\nERROR: quota\n";

        assert_eq!(
            stderr_detail(stderr, "secret note\nline two"),
            "codex\nuser\n\n\nERROR: quota"
        );
    }

    #[tokio::test]
    async fn api_stream_reports_the_timeout_sentinel_when_the_server_stalls() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (_conn, _) = listener.accept().unwrap();
            std::thread::sleep(Duration::from_secs(5));
        });
        let (_abort_tx, abort_rx) = tokio::sync::oneshot::channel();
        let mut events = Vec::new();

        super::run_streaming_api(
            |e| events.push(e),
            &format!("http://{addr}/v1/chat/completions"),
            serde_json::json!({}),
            None,
            abort_rx,
            Some(Duration::from_millis(200)),
        )
        .await
        .unwrap();

        match events.as_slice() {
            [AiStreamEvent::Error { error }] => {
                assert_eq!(error, crate::features::pipeline::service::TIMED_OUT_ERROR);
            }
            other => panic!("expected one timeout error, got {other:?}"),
        }
    }
}

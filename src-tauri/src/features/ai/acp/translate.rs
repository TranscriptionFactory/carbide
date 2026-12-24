use std::collections::HashMap;

use agent_client_protocol::schema::v1::{
    ContentBlock, SessionUpdate, ToolCall, ToolCallContent, ToolCallLocation,
    RequestPermissionRequest, ToolCallStatus as AcpToolCallStatus, ToolCallUpdate, ToolKind as AcpToolKind,
};

use serde_json::Value;

use crate::features::ai::agent_stream::{
    declared_tool_kind, infer_tool_kind, summarize_chars, summarize_json, AgentEvent, ToolCallStatus, ToolContent,
    ToolKind, ToolLocation,
};
use crate::features::ai::harness::{strip_mcp_prefix, MutatingToolSet};
use crate::features::ai::tool_paths::{
    extract_tool_paths, is_shell_command, is_write_input, push_unique,
};

const SUMMARY_LIMIT: usize = 200;

/// Per-call bookkeeping so the terminal `ToolEnd` can re-state the union of
/// everything the call touched, not just what its last update carried.
struct CallState {
    name: String,
    paths: Vec<String>,
    mutating: bool,
    status: ToolCallStatus,
}

pub struct TurnTranslator {
    mutating: MutatingToolSet,
    calls: HashMap<String, CallState>,
    /// The last input that the agent stated for each open call.
    inputs: HashMap<String, Value>,
}

impl TurnTranslator {
    pub fn new(mutating: MutatingToolSet) -> Self {
        Self {
            mutating,
            calls: HashMap::new(),
            inputs: HashMap::new(),
        }
    }

    /// A cancelled or crashed turn strands per-call state no update will ever
    /// settle; the session actor calls this at every turn boundary.
    pub fn clear_open_calls(&mut self) {
        self.calls.clear();
        self.inputs.clear();
    }

    /// Gives a request that states no input the input that the call stated
    /// before, which the card shows. The approval then pays for that input.
    pub fn complete_request(&mut self, request: &mut RequestPermissionRequest) {
        let id = request.tool_call.tool_call_id.to_string();
        let raw_input = &mut request.tool_call.fields.raw_input;
        if states_input(raw_input.as_ref()) {
            self.keep_input(&id, raw_input.as_ref());
        } else if let Some(stated) = self.inputs.get(&id) {
            *raw_input = Some(stated.clone());
        }
    }

    fn keep_input(&mut self, id: &str, raw_input: Option<&Value>) {
        if let Some(input) = raw_input.filter(|_| states_input(raw_input)) {
            self.inputs.insert(id.to_string(), input.clone());
        }
    }

    pub fn on_update(&mut self, update: &SessionUpdate) -> Vec<AgentEvent> {
        match update {
            SessionUpdate::AgentMessageChunk(chunk) => block_text(&chunk.content)
                .map(|delta| AgentEvent::Text { delta })
                .into_iter()
                .collect(),
            SessionUpdate::AgentThoughtChunk(chunk) => block_text(&chunk.content)
                .map(|delta| AgentEvent::Reasoning { delta })
                .into_iter()
                .collect(),
            SessionUpdate::ToolCall(call) => vec![self.on_tool_call(call)],
            SessionUpdate::ToolCallUpdate(update) => self.on_tool_call_update(update),
            _ => Vec::new(),
        }
    }

    fn on_tool_call(&mut self, call: &ToolCall) -> AgentEvent {
        let id = call.tool_call_id.to_string();
        self.keep_input(&id, call.raw_input.as_ref());
        let name = call.title.clone();
        let kind = resolve_kind(Some(call.kind), &name);

        let paths = collect_paths(
            Some(&call.locations),
            Some(&call.content),
            call.raw_input.as_ref(),
        );

        let mutating = is_mutating_kind(kind)
            || matches_mutating(&self.mutating, &name)
            || has_diff(&call.content)
            || writes_a_file(call.raw_input.as_ref());

        let status = map_status(call.status);
        self.calls.insert(
            id.clone(),
            CallState {
                name: name.clone(),
                paths: paths.clone(),
                mutating,
                status,
            },
        );

        AgentEvent::ToolStart {
            id,
            name,
            kind,
            input_summary: call
                .raw_input
                .as_ref()
                .map(|input| summarize_json(input, SUMMARY_LIMIT))
                .unwrap_or_default(),
            paths,
            mutating,
            locations: call.locations.iter().map(map_location).collect(),
        }
    }

    fn on_tool_call_update(&mut self, update: &ToolCallUpdate) -> Vec<AgentEvent> {
        let id = update.tool_call_id.to_string();
        let fields = &update.fields;
        self.keep_input(&id, fields.raw_input.as_ref());

        let paths = collect_paths(
            fields.locations.as_deref(),
            fields.content.as_deref(),
            fields.raw_input.as_ref(),
        );

        let content = fields.content.as_deref().map(map_content).unwrap_or_default();

        let state = self.calls.entry(id.clone()).or_insert_with(|| CallState {
            name: fields.title.clone().unwrap_or_else(|| id.clone()),
            paths: Vec::new(),
            mutating: false,
            status: ToolCallStatus::Pending,
        });
        if let Some(title) = &fields.title {
            state.name = title.clone();
        }
        for path in &paths {
            push_unique(&mut state.paths, path.clone());
        }
        if fields
            .content
            .as_ref()
            .is_some_and(|blocks| has_diff(blocks))
            || is_mutating_kind(resolve_kind(fields.kind, &state.name))
            || matches_mutating(&self.mutating, &state.name)
            || writes_a_file(fields.raw_input.as_ref())
        {
            state.mutating = true;
        }
        let status = fields.status.map(map_status).unwrap_or(state.status);
        state.status = status;

        // Summary taken by reference before `content` moves into the update
        // event — a long-running execute tool re-sends its whole accumulated
        // output per update, and cloning it per event is quadratic.
        let result_summary = matches!(status, ToolCallStatus::Completed | ToolCallStatus::Failed)
            .then(|| first_text(&content).map(|text| summarize_chars(text, SUMMARY_LIMIT)))
            .flatten();

        // summarize_json serializes only as far as the cap, so a refined input
        // carrying a whole file body is not rendered in full once per update.
        let input_summary = fields
            .raw_input
            .as_ref()
            .map(|input| summarize_json(input, SUMMARY_LIMIT));

        let mut events = vec![AgentEvent::ToolUpdate {
            id: id.clone(),
            status,
            content,
            paths,
            input_summary,
            name: fields.title.clone(),
        }];

        if matches!(status, ToolCallStatus::Completed | ToolCallStatus::Failed) {
            let state = self.calls.remove(&id).expect("state inserted above");
            self.inputs.remove(&id);
            events.push(AgentEvent::ToolEnd {
                id,
                name: state.name,
                ok: status == ToolCallStatus::Completed,
                result_summary,
                paths: state.paths,
                mutating: state.mutating,
                    edit_operations: None,
                    proposals: None,
            });
        }

        events
    }
}

/// The first message of a call can have an empty object before its input is known.
fn states_input(raw_input: Option<&Value>) -> bool {
    raw_input.is_some_and(|input| {
        !input.is_null() && !input.as_object().is_some_and(|fields| fields.is_empty())
    })
}

pub(crate) fn resolve_kind(kind: Option<AcpToolKind>, name: &str) -> ToolKind {
    stated_kind(kind, name).unwrap_or_else(|| infer_tool_kind(name))
}

/// The kind that Carbide's catalog or the agent states. `None` when only a
/// guess from the name is left.
pub(crate) fn stated_kind(kind: Option<AcpToolKind>, name: &str) -> Option<ToolKind> {
    if let Some(declared) = declared_tool_kind(&strip_mcp_prefix(name).to_ascii_lowercase()) {
        return Some(declared);
    }
    match kind? {
        AcpToolKind::Read => Some(ToolKind::Read),
        AcpToolKind::Edit => Some(ToolKind::Edit),
        AcpToolKind::Delete => Some(ToolKind::Delete),
        AcpToolKind::Move => Some(ToolKind::Move),
        AcpToolKind::Search => Some(ToolKind::Search),
        AcpToolKind::Execute => Some(ToolKind::Execute),
        AcpToolKind::Think => Some(ToolKind::Think),
        AcpToolKind::Fetch => Some(ToolKind::Fetch),
        AcpToolKind::SwitchMode => Some(ToolKind::SwitchMode),
        // `Other` is ACP's deserialize fallback for unknown kinds, so it carries
        // no more information than an absent kind does.
        _ => None,
    }
}

fn map_status(status: AcpToolCallStatus) -> ToolCallStatus {
    match status {
        AcpToolCallStatus::Pending => ToolCallStatus::Pending,
        AcpToolCallStatus::InProgress => ToolCallStatus::InProgress,
        AcpToolCallStatus::Completed => ToolCallStatus::Completed,
        AcpToolCallStatus::Failed => ToolCallStatus::Failed,
        _ => ToolCallStatus::InProgress,
    }
}

fn map_location(location: &ToolCallLocation) -> ToolLocation {
    ToolLocation {
        path: location.path.to_string_lossy().into_owned(),
        line: location.line,
    }
}

fn map_content(blocks: &[ToolCallContent]) -> Vec<ToolContent> {
    blocks
        .iter()
        .filter_map(|block| match block {
            ToolCallContent::Content(content) => {
                block_text(&content.content).map(|text| ToolContent::Text { text })
            }
            ToolCallContent::Diff(diff) => Some(ToolContent::Diff {
                path: diff.path.to_string_lossy().into_owned(),
                old_text: diff.old_text.clone(),
                new_text: diff.new_text.clone(),
            }),
            _ => None,
        })
        .collect()
}

fn block_text(block: &ContentBlock) -> Option<String> {
    match block {
        ContentBlock::Text(text) => Some(text.text.clone()),
        _ => None,
    }
}

fn first_text(content: &[ToolContent]) -> Option<&str> {
    content.iter().find_map(|item| match item {
        ToolContent::Text { text } => Some(text.as_str()),
        ToolContent::Diff { .. } => None,
    })
}

pub(crate) fn has_diff(blocks: &[ToolCallContent]) -> bool {
    blocks
        .iter()
        .any(|block| matches!(block, ToolCallContent::Diff(_)))
}

/// Whether the input is that of a write, whatever kind the agent states.
fn writes_a_file(raw_input: Option<&serde_json::Value>) -> bool {
    raw_input.is_some_and(|input| is_write_input(input) && !is_shell_command(input))
}

/// `MutatingToolSet` keys MCP tools by their prefixed wire name and built-ins by
/// their bare name, so a title of either shape has to be probed both ways.
fn matches_mutating(set: &MutatingToolSet, name: &str) -> bool {
    set.contains(name) || set.contains(strip_mcp_prefix(name))
}

pub(crate) fn is_mutating_kind(kind: ToolKind) -> bool {
    matches!(kind, ToolKind::Edit | ToolKind::Delete | ToolKind::Move)
}

pub(crate) fn collect_paths(
    locations: Option<&[ToolCallLocation]>,
    blocks: Option<&[ToolCallContent]>,
    raw_input: Option<&serde_json::Value>,
) -> Vec<String> {
    let mut out = Vec::new();
    for location in locations.unwrap_or_default() {
        push_unique(&mut out, location.path.to_string_lossy().into_owned());
    }
    for block in blocks.unwrap_or_default() {
        if let ToolCallContent::Diff(diff) = block {
            push_unique(&mut out, diff.path.to_string_lossy().into_owned());
        }
    }
    if let Some(input) = raw_input {
        for path in extract_tool_paths(input) {
            push_unique(&mut out, path);
        }
    }
    out
}

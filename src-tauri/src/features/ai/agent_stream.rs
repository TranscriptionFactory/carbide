use crate::features::mcp::auth;
use crate::features::mcp::http::HttpServerState;
use crate::features::mcp::router::McpRouter;
use crate::features::mcp::setup;
use crate::features::pipeline::service as pipeline;
use crate::shared::storage::vault_id_for_path;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashMap;
use std::sync::{Arc, Mutex as SyncMutex};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{oneshot, Mutex};

use super::harness::McpEndpoint;
use super::native_agent::NoteReadRecords;
use super::permissions::SessionPolicy;
use super::service::{AiProviderConfig, AiTransport};
use super::stream::AiMessage;

/// Surface capability scope, not a permission mode: it says which tools a
/// surface advertises at all, never whether the user consented to one. Chat
/// sends `Full` and gates on `SessionPolicy`; inline edit sends `Only`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ToolSelector {
    Full,
    Only { names: Vec<String> },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum AgentRunBackend {
    Acp,
    Native,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AgentRunSpec {
    pub provider_config: AiProviderConfig,
    pub prompt: String,
    pub vault_path: String,
    pub toolset: ToolSelector,
    /// The session's live consent as the frontend holds it. Applied to the
    /// session's shared cell on every turn, so the store stays authoritative
    /// even if a flip was missed while no run was in flight.
    #[serde(default)]
    pub auto_approve: bool,
    pub resume_session_id: Option<String>,
    pub backend: AgentRunBackend,
    #[serde(default)]
    pub acp_agent: Option<super::acp::AcpAgentSpec>,
    #[serde(default)]
    pub history: Vec<AiMessage>,
    /// Per-run iteration budget. `None` takes the kind's default; the backend
    /// clamps to `MAX_ITERATIONS_HARD_CAP` regardless.
    #[serde(default)]
    pub max_iterations: Option<u32>,
    /// How long a native model call may give no part of an answer. `None` or 0
    /// is no limit. An ACP agent calls its model itself, so it is not used there.
    #[serde(default)]
    pub timeout_seconds: Option<u32>,
    /// A run nobody is watching. Raises the default iteration budget and puts
    /// the run behind the proposal-only gate, so it can never write to disk.
    #[serde(default)]
    pub unattended: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct AgentRunStats {
    pub duration_ms: u32,
    pub num_turns: u32,
    pub total_cost_usd: f64,
    /// The run ended because it exhausted its iteration budget rather than
    /// because the model was finished.
    #[serde(default)]
    pub stopped_at_cap: bool,
    /// Why the agent ended the turn early. `None` when it finished.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_reason: Option<RunStopReason>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum RunStopReason {
    MaxTokens,
    MaxTurnRequests,
    Refusal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ToolKind {
    Read,
    Edit,
    Delete,
    Move,
    Search,
    Execute,
    Think,
    Fetch,
    SwitchMode,
    Other,
}

/// Carbide MCP tools whose names would mislead the substring heuristic below.
/// Takes the MCP-prefix-stripped, lowercased name.
pub fn declared_tool_kind(name: &str) -> Option<ToolKind> {
    match name {
        "create_checkpoint" => Some(ToolKind::Execute),
        "save_memory" => Some(ToolKind::Edit),
        "list_memories" => Some(ToolKind::Read),
        _ => None,
    }
}

/// Best-effort kind for tools that don't declare one (native loop, MCP names).
pub fn infer_tool_kind(name: &str) -> ToolKind {
    let lower = super::harness::strip_mcp_prefix(name).to_ascii_lowercase();
    if let Some(kind) = declared_tool_kind(&lower) {
        return kind;
    }
    if lower.contains("delete") || lower.contains("remove") {
        ToolKind::Delete
    } else if lower.contains("move") || lower.contains("rename") {
        ToolKind::Move
    } else if lower.contains("search") || lower.contains("list") || lower.contains("glob") {
        ToolKind::Search
    } else if lower.contains("write") || lower.contains("edit") || lower.contains("update") || lower.contains("create") {
        ToolKind::Edit
    } else if lower.contains("read") || lower.contains("get") || lower.contains("cat") {
        ToolKind::Read
    } else if lower.contains("bash") || lower.contains("exec") || lower.contains("shell") || lower.contains("terminal") {
        ToolKind::Execute
    } else if lower.contains("fetch") || lower.contains("web") {
        ToolKind::Fetch
    } else {
        ToolKind::Other
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct ToolLocation {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ToolContent {
    Diff {
        path: String,
        old_text: Option<String>,
        new_text: String,
    },
    Text {
        text: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ToolCallStatus {
    Pending,
    InProgress,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PermissionOptionKind {
    AllowOnce,
    AllowAlways,
    RejectOnce,
    RejectAlways,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct PermissionOptionSpec {
    pub option_id: String,
    pub label: String,
    pub kind: PermissionOptionKind,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum AgentEvent {
    #[serde(rename = "init")]
    Init { session_id: String },
    #[serde(rename = "text")]
    Text { delta: String },
    #[serde(rename = "reasoning")]
    Reasoning { delta: String },
    #[serde(rename = "tool_start")]
    ToolStart {
        id: String,
        name: String,
        kind: ToolKind,
        input_summary: String,
        paths: Vec<String>,
        mutating: bool,
        locations: Vec<ToolLocation>,
    },
    // The first `tool_call` frame comes from `content_block_start`, where the
    // streaming API carries `input: {}` — so its `input_summary` and its
    // input-derived `name` are both placeholders. The corrected values arrive
    // here and must be carried forward, or the card renders that first snapshot
    // for the call's whole life. Absent on updates that refine neither.
    #[serde(rename = "tool_update")]
    ToolUpdate {
        id: String,
        status: ToolCallStatus,
        content: Vec<ToolContent>,
        paths: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        input_summary: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
    },
    // `paths`/`mutating` re-state the union accumulated across the call's
    // updates: proposal production reads them off the terminal event, so a
    // diff surfaced only mid-call must still be visible here.
    #[serde(rename = "tool_end")]
    ToolEnd {
        id: String,
        name: String,
        ok: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        result_summary: Option<String>,
        paths: Vec<String>,
        mutating: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        edit_operations: Option<Vec<crate::features::notes::edit_operation::NativeEditOperation>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        proposals: Option<Vec<crate::features::notes::edit_operation::NativeProposal>>,
    },
    #[serde(rename = "permission_request")]
    PermissionRequest {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool_call_id: Option<String>,
        name: String,
        kind: ToolKind,
        input_summary: String,
        paths: Vec<String>,
        mutating: bool,
        options: Vec<PermissionOptionSpec>,
    },
    #[serde(rename = "permission_resolved")]
    PermissionResolved {
        request_id: String,
        outcome: String,
        auto: bool,
    },
    #[serde(rename = "done")]
    Done { stats: AgentRunStats },
    #[serde(rename = "error")]
    Error { message: String },
}

impl AgentEvent {
    /// A turn gets exactly one of these, and it is the last event of the turn.
    pub fn is_end_of_turn(&self) -> bool {
        matches!(self, AgentEvent::Done { .. } | AgentEvent::Error { .. })
    }
}

#[derive(Default)]
pub struct AgentRunState {
    handles: Mutex<HashMap<String, oneshot::Sender<()>>>,
    /// Live consent cells for NATIVE turns only, keyed by the session id the
    /// frontend learns from `Init` — which is what a flip arrives addressed
    /// to. A native turn is its own session, so the entry lives exactly as
    /// long as the turn. An ACP session's cell hangs off its `ManagedSession`
    /// instead, where the session's own lifetime already governs it.
    native_policies: SyncMutex<HashMap<String, Arc<SessionPolicy>>>,
    note_reads: SyncMutex<NoteReadRecords>,
}

impl AgentRunState {
    pub(crate) async fn remove_handle(&self, request_id: &str) {
        self.handles.lock().await.remove(request_id);
    }

    pub(crate) fn insert_native_policy(&self, session_key: &str, policy: Arc<SessionPolicy>) {
        self.lock_policies().insert(session_key.to_string(), policy);
    }

    pub(crate) fn remove_native_policy(&self, session_key: &str) {
        self.lock_policies().remove(session_key);
    }

    pub(crate) fn native_policy(&self, session_key: &str) -> Option<Arc<SessionPolicy>> {
        self.lock_policies().get(session_key).cloned()
    }

    pub(crate) fn note_reads(&self) -> std::sync::MutexGuard<'_, NoteReadRecords> {
        self.note_reads.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Recovered rather than propagated: a panic while holding this would
    /// otherwise wedge every later flip and every later run start.
    fn lock_policies(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<SessionPolicy>>> {
        self.native_policies.lock().unwrap_or_else(|e| e.into_inner())
    }
}

// The minted token carries the surface's tool scope and the session's live
// policy: an agent that ignores its client-side restrictions still cannot
// reach a tool outside the selector, nor mutate without consent.
pub(crate) async fn prepare_mcp_endpoint(
    app: &AppHandle,
    toolset: &ToolSelector,
    policy: Arc<SessionPolicy>,
    vault_path: &str,
) -> Result<McpEndpoint, String> {
    let server = app.state::<HttpServerState>();
    let info = server.start(app.clone()).await?;
    let token = server.mint_scoped_token(
        toolset.clone(),
        policy,
        Some(vault_id_for_path(vault_path)),
    );
    Ok(McpEndpoint {
        port: info.port,
        token,
    })
}

// Terminal handoff runs under the user's own hands; it keeps the legacy
// global token, which resolves to Full.
pub(crate) async fn prepare_mcp_config(app: &AppHandle) -> Result<String, String> {
    let server = app.state::<HttpServerState>();
    server.require_mcp_setting(app).await?;
    let info = server.start(app.clone()).await?;
    let token = auth::read_or_create_token()?;
    let config_path = setup::write_agent_mcp_config(info.port, &token)?;
    Ok(config_path.to_string_lossy().to_string())
}

/// Character-bounded summary for anything shown in a tool card: cuts on a char
/// boundary and marks the cut so a capped summary is never mistaken for the
/// whole value.
pub fn summarize_chars(text: &str, limit: usize) -> String {
    match text.char_indices().nth(limit) {
        Some((cut, _)) => format!("{}…", &text[..cut]),
        None => text.to_string(),
    }
}

const VAULT_ID_KEY: &str = "vault_id";

/// Leads with `vault_id` so the cap never cuts the one argument that says
/// which vault a call acts on, wherever the agent placed it.
struct VaultFirst<'a>(&'a serde_json::Map<String, serde_json::Value>);

impl Serialize for VaultFirst<'_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        if let Some(vault_id) = self.0.get(VAULT_ID_KEY) {
            map.serialize_entry(VAULT_ID_KEY, vault_id)?;
        }
        for (key, value) in self.0 {
            if key != VAULT_ID_KEY {
                map.serialize_entry(key, value)?;
            }
        }
        map.end()
    }
}

/// Serializes only as far as the cap: raw tool input can carry a whole file,
/// and rendering it in full just to slice 200 chars off the front is the
/// expensive part.
pub fn summarize_json(value: &serde_json::Value, limit: usize) -> String {
    let mut writer = CappedWriter {
        buf: Vec::with_capacity(limit.min(1024)),
        limit,
    };
    let written = match value.as_object() {
        Some(arguments) => serde_json::to_writer(&mut writer, &VaultFirst(arguments)),
        None => serde_json::to_writer(&mut writer, value),
    };
    let truncated = written.is_err();
    let text = String::from_utf8_lossy(&writer.buf).into_owned();
    if truncated {
        format!("{text}…")
    } else {
        text
    }
}

struct CappedWriter {
    buf: Vec<u8>,
    limit: usize,
}

impl std::io::Write for CappedWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        let room = self.limit.saturating_sub(self.buf.len());
        if room == 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::WriteZero,
                "summary limit reached",
            ));
        }
        let take = room.min(data.len());
        self.buf.extend_from_slice(&data[..take]);
        Ok(take)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

pub fn cli_probe_error_message(provider_name: &str, probe: &pipeline::CliProbe) -> String {
    match (&probe.status, &probe.error) {
        (_, Some(detail)) if detail.contains("not executable") => {
            format!("{provider_name}: {detail}")
        }
        (pipeline::CliProbeStatus::Unknown, _) => format!(
            "Could not verify the {provider_name} CLI — set an absolute command path in AI settings"
        ),
        _ => format!(
            "{provider_name} CLI not found — install it or set an absolute command path in AI settings"
        ),
    }
}

/// The live session of this chat, or a new one. The policy is the cell that
/// the returned session reads.
async fn acquire_acp_session(
    app: &AppHandle,
    session_key: &str,
    spec: &AgentRunSpec,
) -> Result<(super::acp::SessionHandle, Arc<SessionPolicy>), String> {
    let acp_spec = spec.acp_agent.clone().ok_or_else(|| {
        format!(
            "{} has no ACP agent configured — pick one in AI settings",
            spec.provider_config.name
        )
    })?;

    // Consent is deliberately NOT part of session identity — it lives in the
    // session's shared cell, which is what makes it flippable
    // mid-conversation. Only the surface's tool scope, which the scoped token
    // is minted against, can retire the process.
    let fingerprint = format!(
        "{}|{}",
        serde_json::to_string(&acp_spec).unwrap_or_default(),
        serde_json::to_string(&spec.toolset).unwrap_or_default(),
    );

    // Follow-up turn on a live session: no launch resolution, no token mint,
    // no catalog rebuild — straight to the prompt. The cell comes back with
    // the handle, so the turn always addresses the one this process actually
    // reads.
    let manager = app.state::<super::acp::AcpSessionManager>();
    if let Some(found) = manager.get_matching(session_key, &fingerprint, &spec.vault_path) {
        return Ok(found);
    }

    let policy: Arc<SessionPolicy> = Arc::default();
    let path_env = pipeline::get_expanded_path();
    let launch = {
        let acp_spec = acp_spec.clone();
        let path_env = path_env.clone();
        tauri::async_runtime::spawn_blocking(move || {
            super::acp::resolve_acp_launch(&acp_spec, &path_env)
        })
        .await
        .map_err(|e| e.to_string())??
    };

    let endpoint = prepare_mcp_endpoint(app, &spec.toolset, policy.clone(), &spec.vault_path)
        .await
        .map_err(|e| format!("Carbide MCP server unavailable: {e}"))?;

    let catalog = McpRouter::with_app(app.clone()).tool_definitions_public();
    let mutating = super::harness::MutatingToolSet::from_catalog(&catalog);

    let agent_id = acp_spec.agent_id();
    let config = super::acp::AcpSessionConfig {
        chat_key: session_key.to_string(),
        earlier: super::acp::EarlierContext::new(
            spec.resume_session_id.as_deref(),
            &agent_id,
        ),
        launch,
        cwd: spec.vault_path.clone(),
        path_env,
        mcp_port: endpoint.port,
        mcp_token: endpoint.token.clone(),
        policy,
        mutating,
        agent_id,
        permissions: app
            .state::<std::sync::Arc<super::permissions::PermissionEngine>>()
            .inner()
            .clone(),
        limits: super::acp::SessionLimits::default(),
    };

    // Token lifetime is owned by session lifetime: whatever retires the
    // process revokes its credential. The policy needs no hook — it hangs off
    // the session itself.
    let revoke_app = app.clone();
    let token = endpoint.token;
    let on_retire = Box::new(move || {
        revoke_app
            .state::<HttpServerState>()
            .revoke_scoped_token(&token);
    });

    manager.get_or_spawn(session_key, &fingerprint, config, on_retire)
}

/// An `Err` means that the turn never reached the session, so the caller owns
/// its end-of-turn event. After `Ok` the session emits it.
async fn start_acp_turn(
    app: &AppHandle,
    event_name: &str,
    request_id: &str,
    spec: &AgentRunSpec,
    abort_rx: oneshot::Receiver<()>,
) -> Result<(), String> {
    // The id round-trips through the frontend: it stores the one from Init, so
    // a later turn's resume_session_id finds the same live process, or names
    // the provider session that a new process continues.
    let session_key = super::acp::chat_key(spec.resume_session_id.as_deref().unwrap_or(request_id));
    let (handle, policy) = acquire_acp_session(app, &session_key, spec).await?;

    // After acquiring, never before: the store is authoritative, and this is
    // the one place both paths agree on which cell is live.
    policy.set_auto_approve(spec.auto_approve);

    let sink = acp_event_sink(app, event_name, request_id);
    if let Err(message) = handle.prompt(
        request_id.to_string(),
        spec.prompt.clone(),
        spec.history.clone(),
        sink,
    ) {
        app.state::<super::acp::AcpSessionManager>()
            .remove(&session_key);
        return Err(message);
    }

    // After the prompt, never before: the session ignores a cancel for a turn
    // it has not seen.
    let turn_id = request_id.to_string();
    tokio::spawn(async move {
        if abort_rx.await.is_ok() {
            let _ = handle.cancel(turn_id);
        }
    });
    Ok(())
}

fn acp_event_sink(
    app: &AppHandle,
    event_name: &str,
    request_id: &str,
) -> super::acp::EventSink {
    let app = app.clone();
    let event_name = event_name.to_string();
    let request_id = request_id.to_string();
    Arc::new(move |event| {
        let ended = event.is_end_of_turn();
        let _ = app.emit(&event_name, event);
        if ended {
            let app = app.clone();
            let request_id = request_id.clone();
            tauri::async_runtime::spawn(async move {
                app.state::<AgentRunState>().remove_handle(&request_id).await;
            });
        }
    })
}

#[tauri::command]
#[specta::specta]
pub async fn agent_run_start(
    app: AppHandle,
    state: tauri::State<'_, AgentRunState>,
    request_id: String,
    spec: AgentRunSpec,
) -> Result<(), String> {
    let event_name = format!("agent-run-event:{request_id}");

    match &spec.backend {
        AgentRunBackend::Acp => {
            // Registered before the agent is resolved and started: that can
            // take seconds, and a Stop in that time must still find the run.
            let (abort_tx, abort_rx) = oneshot::channel::<()>();
            state
                .handles
                .lock()
                .await
                .insert(request_id.clone(), abort_tx);

            if let Err(message) =
                start_acp_turn(&app, &event_name, &request_id, &spec, abort_rx).await
            {
                state.remove_handle(&request_id).await;
                let _ = app.emit(&event_name, AgentEvent::Error { message });
            }
        }
        AgentRunBackend::Native => {
            let AiTransport::Api { .. } = &spec.provider_config.transport else {
                let _ = app.emit(
                    &event_name,
                    AgentEvent::Error {
                        message: format!(
                            "{} does not support native agent mode",
                            spec.provider_config.name
                        ),
                    },
                );
                return Ok(());
            };

            let (abort_tx, abort_rx) = oneshot::channel::<()>();
            state
                .handles
                .lock()
                .await
                .insert(request_id.clone(), abort_tx);

            // A native turn is its own session: it announces `request_id` as
            // the session id, so that is the key a flip arrives addressed to.
            let policy: Arc<SessionPolicy> = Arc::default();
            policy.set_auto_approve(spec.auto_approve);
            state.insert_native_policy(&request_id, policy.clone());

            super::native_agent::spawn_native_turn(
                app,
                event_name,
                request_id,
                spec,
                policy,
                abort_rx,
            );
        }
    }

    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn agent_run_abort(
    state: tauri::State<'_, AgentRunState>,
    request_id: String,
) -> Result<(), String> {
    if let Some(abort_tx) = state.handles.lock().await.remove(&request_id) {
        let _ = abort_tx.send(());
    }
    Ok(())
}

/// Flips one session's consent while it is live. Addressed by the session id
/// the frontend holds, so a session with nothing in flight is simply unknown
/// here — the store is authoritative and the next run carries the value in.
///
/// Switching on decides whatever this session left parked, except a plan: the
/// flip IS the answer to a prompt the user is looking at, and leaving it
/// standing would make the toggle a promise the run does not keep.
#[tauri::command]
#[specta::specta]
pub async fn agent_run_set_auto_approve(
    state: tauri::State<'_, AgentRunState>,
    sessions: tauri::State<'_, super::acp::AcpSessionManager>,
    engine: tauri::State<'_, Arc<super::permissions::PermissionEngine>>,
    session_id: String,
    enabled: bool,
) -> Result<bool, String> {
    let found = sessions
        .policy(&session_id)
        .or_else(|| state.native_policy(&session_id));
    let Some(policy) = found else {
        return Ok(false);
    };
    policy.set_auto_approve(enabled);
    if !enabled {
        return Ok(true);
    }

    engine.resolve_parked(&policy);
    Ok(true)
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_checkpoint_is_declared_execute_not_edit() {
        assert_eq!(declared_tool_kind("create_checkpoint"), Some(ToolKind::Execute));
        assert_eq!(infer_tool_kind("create_checkpoint"), ToolKind::Execute);
        assert_eq!(
            infer_tool_kind("mcp__carbide__create_checkpoint"),
            ToolKind::Execute
        );
    }

    #[test]
    fn undeclared_names_fall_through_to_the_heuristic() {
        assert_eq!(declared_tool_kind("create_note"), None);
        assert_eq!(infer_tool_kind("create_note"), ToolKind::Edit);
    }
}

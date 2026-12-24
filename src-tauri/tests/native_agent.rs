use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use futures_util::{stream, Stream};
use serde_json::Value;
use tokio::sync::oneshot;

use crate::features::ai::agent_stream::{AgentEvent, ToolKind, ToolSelector};
use crate::features::ai::permissions::{
    ParkOutcome, PermissionEngine, PermissionRequestSpec, SessionPolicy,
};
use crate::features::ai::tool_paths::VaultRoot;
use crate::features::ai::agent_stream::PermissionOptionKind;
use crate::features::ai::native_agent::{
    allowed_tools, build_system_prompt, evict_history, proposal_only_refusal,
    resolve_max_iterations, run_native_turn,
    truncate_tool_result, ModelClient, NoteReads, NativeGate, TransportModelClient, HISTORY_MAX_CHARS, HISTORY_MAX_MESSAGES,
    MAX_ITERATIONS, MAX_ITERATIONS_HARD_CAP, TOOL_RESULT_MAX_CHARS, UNATTENDED_MAX_ITERATIONS,
};
use crate::features::ai::service::{AiProviderConfig, AiTransport};
use crate::features::ai::stream::{AiMessage, AiMessageContent, AiStreamEvent, AiToolCall};
use crate::features::mcp::shared_ops::{apply_edit, OpError};
use crate::features::mcp::types::{InputSchema, ToolDefinition, ToolResult};

struct FakeClient {
    turns: Arc<Mutex<VecDeque<Vec<AiStreamEvent>>>>,
    seen_tools: Arc<Mutex<Vec<Vec<String>>>>,
}

impl ModelClient for FakeClient {
    fn stream_turn(
        &self,
        _messages: Vec<AiMessage>,
        tools: Vec<ToolDefinition>,
    ) -> impl Stream<Item = AiStreamEvent> + Send {
        self.seen_tools
            .lock()
            .unwrap()
            .push(tools.iter().map(|t| t.name.clone()).collect());
        let events = self.turns.lock().unwrap().pop_front().unwrap_or_default();
        stream::iter(events)
    }
}

struct AlwaysToolClient {
    calls: Arc<Mutex<u32>>,
}

impl ModelClient for AlwaysToolClient {
    fn stream_turn(
        &self,
        _messages: Vec<AiMessage>,
        _tools: Vec<ToolDefinition>,
    ) -> impl Stream<Item = AiStreamEvent> + Send {
        let n = {
            let mut guard = self.calls.lock().unwrap();
            *guard += 1;
            *guard
        };
        stream::iter(vec![AiStreamEvent::ToolCall {
            id: format!("call-{n}"),
            name: "search".into(),
            arguments: "{}".into(),
        }])
    }
}

fn tool_def(name: &str, mutating: bool) -> ToolDefinition {
    ToolDefinition {
        name: name.to_string(),
        description: String::new(),
        input_schema: InputSchema {
            schema_type: "object".into(),
            properties: Default::default(),
            required: Vec::new(),
        },
        mutating,
    }
}

fn text_turn(text: &str) -> Vec<AiStreamEvent> {
    vec![AiStreamEvent::Text { text: text.into() }]
}

fn call_turn(id: &str, name: &str, args: &str) -> Vec<AiStreamEvent> {
    vec![AiStreamEvent::ToolCall {
        id: id.into(),
        name: name.into(),
        arguments: args.into(),
    }]
}

fn tag(event: &AgentEvent) -> &'static str {
    match event {
        AgentEvent::Init { .. } => "init",
        AgentEvent::Text { .. } => "text",
        AgentEvent::ToolStart { .. } => "tool_start",
        AgentEvent::ToolUpdate { .. } => "tool_update",
        AgentEvent::Reasoning { .. } => "reasoning",
        AgentEvent::ToolEnd { .. } => "tool_end",
        AgentEvent::PermissionRequest { .. } => "permission_request",
        AgentEvent::PermissionResolved { .. } => "permission_resolved",
        AgentEvent::Done { .. } => "done",
        AgentEvent::Error { .. } => "error",
    }
}

fn allow_all(_: &PermissionRequestSpec) -> NativeGate {
    NativeGate::Allow
}

#[allow(clippy::too_many_arguments)]
async fn drive_inner<C, D, A>(
    client: C,
    catalog: Vec<ToolDefinition>,
    selector: ToolSelector,
    dispatch: D,
    max_iterations: u32,
    unattended: bool,
    abort_rx: oneshot::Receiver<()>,
    approval: A,
) -> Vec<AgentEvent>
where
    C: ModelClient,
    D: Fn(&str, Option<&Value>) -> ToolResult + Send + Sync + 'static,
    A: Fn(&PermissionRequestSpec) -> NativeGate,
{
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = events.clone();
    let emit = move |event: AgentEvent| sink.lock().unwrap().push(event);
    run_native_turn(
        client,
        VaultRoot::new("/vault"),
        dispatch,
        &mut NoteReads::default(),
        "sess".into(),
        "sys".into(),
        Vec::new(),
        catalog,
        selector,
        max_iterations,
        unattended,
        abort_rx,
        emit,
        approval,
    )
    .await;
    let out = events.lock().unwrap().clone();
    out
}

async fn drive<C, D>(
    client: C,
    catalog: Vec<ToolDefinition>,
    selector: ToolSelector,
    dispatch: D,
    abort_rx: oneshot::Receiver<()>,
) -> Vec<AgentEvent>
where
    C: ModelClient,
    D: Fn(&str, Option<&Value>) -> ToolResult + Send + Sync + 'static,
{
    drive_gated(client, catalog, selector, dispatch, abort_rx, allow_all).await
}

async fn drive_gated<C, D, A>(
    client: C,
    catalog: Vec<ToolDefinition>,
    selector: ToolSelector,
    dispatch: D,
    abort_rx: oneshot::Receiver<()>,
    approval: A,
) -> Vec<AgentEvent>
where
    C: ModelClient,
    D: Fn(&str, Option<&Value>) -> ToolResult + Send + Sync + 'static,
    A: Fn(&PermissionRequestSpec) -> NativeGate,
{
    drive_inner(
        client,
        catalog,
        selector,
        dispatch,
        MAX_ITERATIONS,
        false,
        abort_rx,
        approval,
    )
    .await
}

/// Records every tool name that actually reached dispatch, so a refusal can be
/// proven by absence rather than only by the emitted event.
fn recording_dispatch(
    seen: Arc<Mutex<Vec<String>>>,
) -> impl Fn(&str, Option<&Value>) -> ToolResult + Send + Sync + 'static {
    move |name: &str, _args: Option<&Value>| {
        seen.lock().unwrap().push(name.to_string());
        ToolResult::text("result".into())
    }
}

/// Same harness with the unattended flag raised.
async fn drive_unattended<C, D>(
    client: C,
    catalog: Vec<ToolDefinition>,
    selector: ToolSelector,
    dispatch: D,
    abort_rx: oneshot::Receiver<()>,
) -> Vec<AgentEvent>
where
    C: ModelClient,
    D: Fn(&str, Option<&Value>) -> ToolResult + Send + Sync + 'static,
{
    drive_inner(
        client,
        catalog,
        selector,
        dispatch,
        MAX_ITERATIONS,
        true,
        abort_rx,
        allow_all,
    )
    .await
}

/// Same harness with an explicit iteration budget, for the cap tests only.
async fn drive_with_limit<C, D, A>(
    client: C,
    catalog: Vec<ToolDefinition>,
    selector: ToolSelector,
    dispatch: D,
    max_iterations: u32,
    abort_rx: oneshot::Receiver<()>,
    approval: A,
) -> Vec<AgentEvent>
where
    C: ModelClient,
    D: Fn(&str, Option<&Value>) -> ToolResult + Send + Sync + 'static,
    A: Fn(&PermissionRequestSpec) -> NativeGate,
{
    drive_inner(
        client,
        catalog,
        selector,
        dispatch,
        max_iterations,
        false,
        abort_rx,
        approval,
    )
    .await
}

fn scripted(turns: Vec<Vec<AiStreamEvent>>) -> (FakeClient, Arc<Mutex<Vec<Vec<String>>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let client = FakeClient {
        turns: Arc::new(Mutex::new(turns.into())),
        seen_tools: seen.clone(),
    };
    (client, seen)
}

fn ok_dispatch() -> impl Fn(&str, Option<&Value>) -> ToolResult + Send + Sync + 'static {
    |_name: &str, _args: Option<&Value>| ToolResult::text("result".into())
}

fn done_stopped_at_cap(events: &[AgentEvent]) -> bool {
    match events.last() {
        Some(AgentEvent::Done { stats }) => stats.stopped_at_cap,
        other => panic!("expected done, got {other:?}"),
    }
}

fn done_num_turns(events: &[AgentEvent]) -> u32 {
    match events.last() {
        Some(AgentEvent::Done { stats }) => stats.num_turns,
        other => panic!("expected done, got {other:?}"),
    }
}

#[tokio::test]
async fn scenario_1_happy_path_event_order() {
    let (client, _seen) = scripted(vec![call_turn("c1", "search", "{}"), text_turn("answer")]);
    let (_tx, rx) = oneshot::channel();
    let events = drive(
        client,
        vec![tool_def("search", false)],
        ToolSelector::Full,
        ok_dispatch(),
        rx,
    )
    .await;

    let tags: Vec<&str> = events.iter().map(tag).collect();
    assert_eq!(tags, ["init", "tool_start", "tool_end", "text", "done"]);
    assert!(matches!(
        events[2],
        AgentEvent::ToolEnd { ok: true, .. }
    ));
    assert_eq!(done_num_turns(&events), 2);
}

#[tokio::test]
async fn scenario_2_safe_mode_offers_the_catalog_and_gates_the_write_on_approval() {
    let (client, seen) = scripted(vec![call_turn("c1", "write_note", "{}"), text_turn("ok")]);
    let dispatched = Arc::new(Mutex::new(Vec::<String>::new()));
    let log = dispatched.clone();
    let dispatch = move |name: &str, _args: Option<&Value>| {
        log.lock().unwrap().push(name.to_string());
        ToolResult::text("result".into())
    };
    let (_tx, rx) = oneshot::channel();

    let events = drive_gated(
        client,
        vec![tool_def("search", false), tool_def("write_note", true)],
        ToolSelector::Full,
        dispatch,
        rx,
        |spec| {
            if !spec.mutating {
                return NativeGate::Allow;
            }
            NativeGate::Prompt {
                request_id: "perm-test".to_string(),
                wait: Box::pin(async {
                    ParkOutcome::Selected {
                        option_id: "reject-once".to_string(),
                        kind: PermissionOptionKind::RejectOnce,
                        auto: false,
                    }
                }),
            }
        },
    )
    .await;

    let first_call_tools = &seen.lock().unwrap()[0];
    assert!(
        first_call_tools.contains(&"write_note".to_string()),
        "safe mode offers the catalog and gates on approval instead of hiding tools"
    );
    assert!(
        dispatched.lock().unwrap().is_empty(),
        "a denied call must not be dispatched"
    );
    assert!(events
        .iter()
        .any(|e| matches!(e, AgentEvent::ToolEnd { ok: false, name, .. } if name == "write_note")));
    assert!(events.iter().any(|e| matches!(
        e,
        AgentEvent::PermissionResolved { auto: false, outcome, .. } if outcome.starts_with("selected:reject")
    )));
    assert!(matches!(events.last(), Some(AgentEvent::Done { .. })));
}

#[tokio::test]
async fn prompt_approval_resumes_the_dispatch() {
    let (client, _seen) = scripted(vec![call_turn("c1", "write_note", "{}"), text_turn("ok")]);
    let dispatched = Arc::new(Mutex::new(Vec::<String>::new()));
    let log = dispatched.clone();
    let dispatch = move |name: &str, _args: Option<&Value>| {
        log.lock().unwrap().push(name.to_string());
        ToolResult::text("result".into())
    };
    let (_tx, rx) = oneshot::channel();

    let events = drive_gated(
        client,
        vec![tool_def("write_note", true)],
        ToolSelector::Full,
        dispatch,
        rx,
        |spec| {
            if !spec.mutating {
                return NativeGate::Allow;
            }
            NativeGate::Prompt {
                request_id: "perm-test".to_string(),
                wait: Box::pin(async {
                    ParkOutcome::Selected {
                        option_id: "allow-once".to_string(),
                        kind: PermissionOptionKind::AllowOnce,
                        auto: false,
                    }
                }),
            }
        },
    )
    .await;

    assert_eq!(dispatched.lock().unwrap().as_slice(), ["write_note"]);
    let tags: Vec<&str> = events.iter().map(tag).collect();
    assert_eq!(
        tags,
        [
            "init",
            "tool_start",
            "permission_request",
            "permission_resolved",
            "tool_end",
            "text",
            "done"
        ]
    );
    assert!(events.iter().any(|e| matches!(
        e,
        AgentEvent::PermissionResolved { auto: false, outcome, .. } if outcome == "selected:allow_once"
    )));
}

#[tokio::test]
async fn a_prompt_that_auto_approve_answers_is_reported_as_automatic() {
    let (client, _seen) = scripted(vec![call_turn("c1", "write_note", "{}"), text_turn("ok")]);
    let dir = tempfile::tempdir().unwrap();
    let engine = Arc::new(PermissionEngine::new(dir.path()));
    let policy = Arc::new(SessionPolicy::default());
    policy.set_auto_approve(true);
    let (_tx, rx) = oneshot::channel();

    let events = drive_gated(
        client,
        vec![tool_def("write_note", true)],
        ToolSelector::Full,
        ok_dispatch(),
        rx,
        |spec| NativeGate::Prompt {
            request_id: "perm-test".to_string(),
            wait: Box::pin(engine.ask(&policy, "perm-test".to_string(), spec.clone())),
        },
    )
    .await;

    assert!(
        events.iter().any(|e| matches!(
            e,
            AgentEvent::PermissionResolved { auto: true, outcome, .. } if outcome == "selected:allow_once"
        )),
        "{events:?}"
    );
}

#[tokio::test]
async fn stopping_the_run_ends_a_turn_parked_on_a_prompt() {
    let (client, _seen) = scripted(vec![call_turn("c1", "write_note", "{}"), text_turn("ok")]);
    let (abort_tx, abort_rx) = oneshot::channel();

    let turn = drive_gated(
        client,
        vec![tool_def("write_note", true)],
        ToolSelector::Full,
        ok_dispatch(),
        abort_rx,
        |_spec| NativeGate::Prompt {
            request_id: "perm-test".to_string(),
            // Nobody ever answers: only the stop signal can end this turn.
            wait: Box::pin(std::future::pending()),
        },
    );

    let stop = async {
        tokio::task::yield_now().await;
        abort_tx.send(()).unwrap();
    };
    let (events, ()) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        tokio::join!(turn, stop)
    })
    .await
    .expect("a stopped run must not wait out the permission timeout");

    let tags: Vec<&str> = events.iter().map(tag).collect();
    assert_eq!(tags, ["init", "tool_start", "permission_request", "error"]);
    assert!(matches!(
        events.last(),
        Some(AgentEvent::Error { message }) if message == "aborted"
    ));
}

#[tokio::test]
async fn scenario_3_power_mode_dispatches_mutating_tool() {
    let (client, seen) = scripted(vec![call_turn("c1", "write_note", "{}"), text_turn("done")]);
    let dispatched = Arc::new(Mutex::new(Vec::<String>::new()));
    let log = dispatched.clone();
    let dispatch = move |name: &str, _args: Option<&Value>| {
        log.lock().unwrap().push(name.to_string());
        ToolResult::text("wrote note".into())
    };
    let (_tx, rx) = oneshot::channel();

    let events = drive(
        client,
        vec![tool_def("search", false), tool_def("write_note", true)],
        ToolSelector::Full,
        dispatch,
        rx,
    )
    .await;

    assert!(seen.lock().unwrap()[0].contains(&"write_note".to_string()));
    assert_eq!(dispatched.lock().unwrap().as_slice(), ["write_note"]);
    assert!(events
        .iter()
        .any(|e| matches!(e, AgentEvent::ToolEnd { ok: true, name, .. } if name == "write_note")));
    assert!(matches!(events.last(), Some(AgentEvent::Done { .. })));
}

#[tokio::test]
async fn scenario_4_tool_error_recovery() {
    let (client, _seen) = scripted(vec![
        call_turn("c1", "search", "{}"),
        call_turn("c2", "search", "{}"),
        text_turn("recovered"),
    ]);
    let count = Arc::new(Mutex::new(0u32));
    let c = count.clone();
    let dispatch = move |_name: &str, _args: Option<&Value>| {
        let mut n = c.lock().unwrap();
        *n += 1;
        if *n == 1 {
            ToolResult::error("bad arguments".into())
        } else {
            ToolResult::text("results".into())
        }
    };
    let (_tx, rx) = oneshot::channel();

    let events = drive(
        client,
        vec![tool_def("search", false)],
        ToolSelector::Full,
        dispatch,
        rx,
    )
    .await;

    assert_eq!(*count.lock().unwrap(), 2);
    let tool_ends: Vec<bool> = events
        .iter()
        .filter_map(|e| match e {
            AgentEvent::ToolEnd { ok, .. } => Some(*ok),
            _ => None,
        })
        .collect();
    assert_eq!(tool_ends, [false, true]);
    assert!(matches!(events.last(), Some(AgentEvent::Done { .. })));
}

#[tokio::test]
async fn scenario_5_max_iterations_cap() {
    let client = AlwaysToolClient {
        calls: Arc::new(Mutex::new(0)),
    };
    let (_tx, rx) = oneshot::channel();

    let events = drive(
        client,
        vec![tool_def("search", false)],
        ToolSelector::Full,
        ok_dispatch(),
        rx,
    )
    .await;

    assert!(
        !events.iter().any(|e| matches!(e, AgentEvent::Error { .. })),
        "cap must not surface an error"
    );
    assert_eq!(done_num_turns(&events), MAX_ITERATIONS);
    assert!(
        done_stopped_at_cap(&events),
        "a run cut short by the budget must say so"
    );
}

#[test]
fn resolve_max_iterations_takes_the_kind_default_when_unset() {
    assert_eq!(resolve_max_iterations(None, false), MAX_ITERATIONS);
    assert_eq!(resolve_max_iterations(None, true), UNATTENDED_MAX_ITERATIONS);
}

#[test]
fn resolve_max_iterations_treats_zero_as_no_opinion() {
    assert_eq!(resolve_max_iterations(Some(0), false), MAX_ITERATIONS);
    assert_eq!(
        resolve_max_iterations(Some(0), true),
        UNATTENDED_MAX_ITERATIONS
    );
}

#[test]
fn resolve_max_iterations_honours_an_explicit_budget() {
    assert_eq!(resolve_max_iterations(Some(3), false), 3);
    assert_eq!(resolve_max_iterations(Some(64), true), 64);
}

#[test]
fn resolve_max_iterations_clamps_to_the_hard_cap() {
    assert_eq!(
        resolve_max_iterations(Some(10_000), true),
        MAX_ITERATIONS_HARD_CAP
    );
    assert_eq!(
        resolve_max_iterations(Some(u32::MAX), false),
        MAX_ITERATIONS_HARD_CAP
    );
}

#[tokio::test]
async fn a_run_stops_at_its_own_budget_not_the_interactive_default() {
    let client = AlwaysToolClient {
        calls: Arc::new(Mutex::new(0)),
    };
    let (_tx, rx) = oneshot::channel();

    let events = drive_with_limit(
        client,
        vec![tool_def("search", false)],
        ToolSelector::Full,
        ok_dispatch(),
        3,
        rx,
        allow_all,
    )
    .await;

    assert!(
        !events.iter().any(|e| matches!(e, AgentEvent::Error { .. })),
        "cap must not surface an error"
    );
    assert_eq!(done_num_turns(&events), 3);
    assert!(done_stopped_at_cap(&events));
}

#[tokio::test]
async fn a_run_that_finishes_early_is_not_flagged_as_capped() {
    let (client, _seen) = scripted(vec![vec![AiStreamEvent::Text {
        text: "all done".into(),
    }]]);
    let (_tx, rx) = oneshot::channel();

    let events = drive_with_limit(
        client,
        vec![tool_def("search", false)],
        ToolSelector::Full,
        ok_dispatch(),
        16,
        rx,
        allow_all,
    )
    .await;

    assert_eq!(done_num_turns(&events), 1);
    assert!(
        !done_stopped_at_cap(&events),
        "a model that stopped on its own was not capped"
    );
}

#[tokio::test]
async fn scenario_6_abort_between_tool_calls_stops_dispatch() {
    let (client, _seen) = scripted(vec![vec![
        AiStreamEvent::ToolCall {
            id: "a".into(),
            name: "search".into(),
            arguments: "{}".into(),
        },
        AiStreamEvent::ToolCall {
            id: "b".into(),
            name: "search".into(),
            arguments: "{}".into(),
        },
    ]]);
    let (abort_tx, abort_rx) = oneshot::channel();
    let sender = Arc::new(Mutex::new(Some(abort_tx)));
    let dispatched = Arc::new(Mutex::new(Vec::<String>::new()));
    let log = dispatched.clone();
    let tx = sender.clone();
    let dispatch = move |name: &str, _args: Option<&Value>| {
        log.lock().unwrap().push(name.to_string());
        if let Some(s) = tx.lock().unwrap().take() {
            let _ = s.send(());
        }
        ToolResult::text("result".into())
    };

    let events = drive(
        client,
        vec![tool_def("search", false)],
        ToolSelector::Full,
        dispatch,
        abort_rx,
    )
    .await;

    assert_eq!(
        dispatched.lock().unwrap().len(),
        1,
        "second tool call must not dispatch after abort"
    );
    assert!(matches!(
        events.last(),
        Some(AgentEvent::Error { message }) if message == "aborted"
    ));
}

#[tokio::test]
async fn scenario_8_oversized_tool_result_truncated_with_marker() {
    let oversized = "x".repeat(TOOL_RESULT_MAX_CHARS + 500);
    let truncated = truncate_tool_result(&oversized);

    assert!(truncated.starts_with(&"x".repeat(TOOL_RESULT_MAX_CHARS)));
    assert!(truncated.contains("truncated"));
    let data: String = truncated.chars().take_while(|c| *c == 'x').collect();
    assert_eq!(data.chars().count(), TOOL_RESULT_MAX_CHARS);

    let small = "short";
    assert_eq!(truncate_tool_result(small), small);
}

#[test]
fn full_selector_keeps_entire_catalog() {
    let catalog = vec![tool_def("search", false), tool_def("create_note", true)];
    let allowed = allowed_tools(&catalog, &ToolSelector::Full);
    assert_eq!(allowed.len(), 2, "Full must keep every tool including mutating");
}

#[test]
fn only_selector_keeps_named_tools() {
    let catalog = vec![
        tool_def("search", false),
        tool_def("read_note", false),
        tool_def("create_note", true),
    ];
    let allowed = allowed_tools(
        &catalog,
        &ToolSelector::Only {
            names: vec!["read_note".to_string()],
        },
    );
    let names: Vec<&str> = allowed.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(names, ["read_note"]);
}

fn spawn_sse_fixture_server(response: String) -> std::net::SocketAddr {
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

fn fixture_provider(addr: std::net::SocketAddr) -> AiProviderConfig {
    AiProviderConfig {
        id: "native-agent-fixture-test".into(),
        name: "Fixture".into(),
        transport: AiTransport::Api {
            base_url: format!("http://{addr}/v1"),
            api_key_env: None,
        },
        model: Some("m".into()),
        context_window_tokens: None,
        install_url: None,
        is_preset: None,
    }
}

#[tokio::test]
async fn wire_format_real_client_assembles_recorded_sse_fixture() {
    use futures_util::StreamExt;

    let body = concat!(
        "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n",
        "data: {\"choices\":[{\"delta\":{\"content\":\"Let me search.\"}}]}\n\n",
        "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{\"name\":\"search_notes\",\"arguments\":\"\"}}]}}]}\n\n",
        "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"{\\\"que\"}}]}}]}\n\n",
        "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"ry\\\":\\\"foo\\\"}\"}}]}}]}\n\n",
        "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n",
        "data: [DONE]\n\n",
    );
    let addr = spawn_sse_fixture_server(format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{body}"
    ));

    let client = TransportModelClient::new(fixture_provider(addr), None);
    let messages = vec![AiMessage {
        role: "user".into(),
        content: "find foo".into(),
        tool_calls: None,
        tool_call_id: None,
    }];
    let mut stream = std::pin::pin!(client.stream_turn(messages, Vec::new()));
    let mut events = Vec::new();
    while let Some(event) = stream.next().await {
        events.push(event);
    }

    assert!(events
        .iter()
        .any(|e| matches!(e, AiStreamEvent::Text { text } if text == "Let me search.")));
    let tool_call = events
        .iter()
        .find_map(|e| match e {
            AiStreamEvent::ToolCall {
                id,
                name,
                arguments,
            } => Some((id.clone(), name.clone(), arguments.clone())),
            _ => None,
        })
        .expect("fixture stream must yield an assembled ToolCall");
    assert_eq!(tool_call.0, "call_1");
    assert_eq!(tool_call.1, "search_notes");
    let parsed: Value = serde_json::from_str(&tool_call.2).unwrap();
    assert_eq!(parsed["query"], "foo");
    assert!(matches!(events.last(), Some(AiStreamEvent::Done)));
}

async fn native_turn_over_http(body: &str) -> Vec<AgentEvent> {
    let addr = spawn_sse_fixture_server(format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{body}"
    ));
    let (_abort_tx, abort_rx) = oneshot::channel();
    drive(
        TransportModelClient::new(fixture_provider(addr), None),
        vec![tool_def("search_notes", false)],
        ToolSelector::Full,
        ok_dispatch(),
        abort_rx,
    )
    .await
}

#[tokio::test]
async fn a_failed_or_cut_model_answer_ends_the_run_with_an_error() {
    let text = "data: {\"choices\":[{\"delta\":{\"content\":\"Half\"}}]}\n\n";
    let call = "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"c1\",\"function\":{\"name\":\"search_notes\",\"arguments\":\"{}\"}}]}}]}\n\n";
    let length = "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}]}\n\ndata: [DONE]\n\n";
    let failure = "data: {\"error\":{\"code\":500,\"message\":\"slot lost\"}}\n\n";

    for (ending, expected) in [
        (failure, "slot lost"),
        (length, "output limit"),
        ("", "before the reply was complete"),
    ] {
        let events = native_turn_over_http(&format!("{text}{call}{ending}")).await;

        let tags: Vec<&str> = events.iter().map(tag).collect();
        assert_eq!(tags, ["init", "text", "error"], "{expected}");
        assert!(
            matches!(events.last(), Some(AgentEvent::Error { message }) if message.contains(expected)),
            "{events:?}"
        );
    }
}

struct HangingClient;

impl ModelClient for HangingClient {
    fn stream_turn(
        &self,
        _messages: Vec<AiMessage>,
        _tools: Vec<ToolDefinition>,
    ) -> impl Stream<Item = AiStreamEvent> + Send {
        use futures_util::StreamExt;
        stream::iter(text_turn("first words")).chain(stream::pending())
    }
}

#[tokio::test]
async fn stopping_the_run_ends_a_model_answer_in_progress() {
    let (abort_tx, abort_rx) = oneshot::channel();
    let turn = drive(HangingClient, Vec::new(), ToolSelector::Full, ok_dispatch(), abort_rx);
    let stop = async {
        tokio::task::yield_now().await;
        abort_tx.send(()).unwrap();
    };

    let (events, ()) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        tokio::join!(turn, stop)
    })
    .await
    .expect("a stopped run must not wait for the model");

    let tags: Vec<&str> = events.iter().map(tag).collect();
    assert_eq!(tags, ["init", "text", "error"]);
    assert!(matches!(
        events.last(),
        Some(AgentEvent::Error { message }) if message == "aborted"
    ));
}

#[tokio::test]
async fn a_dropped_abort_sender_does_not_end_the_run() {
    let (client, _seen) = scripted(vec![call_turn("c1", "search", "{}"), text_turn("answer")]);
    let (abort_tx, abort_rx) = oneshot::channel();
    drop(abort_tx);

    let events = drive(
        client,
        vec![tool_def("search", false)],
        ToolSelector::Full,
        ok_dispatch(),
        abort_rx,
    )
    .await;

    let tags: Vec<&str> = events.iter().map(tag).collect();
    assert_eq!(tags, ["init", "tool_start", "tool_end", "text", "done"]);
}

/// Sends the start of an answer and then nothing. The first signal reports that
/// the answer began, the second that the client closed the connection.
fn spawn_stalling_sse_server() -> (
    std::net::SocketAddr,
    oneshot::Receiver<()>,
    oneshot::Receiver<()>,
) {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let (started_tx, started_rx) = oneshot::channel();
    let (closed_tx, closed_rx) = oneshot::channel();
    std::thread::spawn(move || {
        let (mut conn, _) = listener.accept().unwrap();
        let mut buf = [0u8; 4096];
        let _ = conn.read(&mut buf);
        conn.write_all(
            b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n\
              data: {\"choices\":[{\"delta\":{\"content\":\"first words\"}}]}\n\n",
        )
        .unwrap();
        conn.flush().unwrap();
        let _ = started_tx.send(());
        while matches!(conn.read(&mut buf), Ok(n) if n > 0) {}
        let _ = closed_tx.send(());
    });
    (addr, started_rx, closed_rx)
}

#[tokio::test]
async fn stopping_the_run_closes_the_request_to_the_model() {
    let (addr, started, closed) = spawn_stalling_sse_server();
    let client = TransportModelClient::new(fixture_provider(addr), None);
    let (abort_tx, abort_rx) = oneshot::channel();
    let turn = drive(client, Vec::new(), ToolSelector::Full, ok_dispatch(), abort_rx);
    let stop = async {
        started.await.unwrap();
        abort_tx.send(()).unwrap();
    };

    let limit = std::time::Duration::from_secs(5);
    let (events, ()) = tokio::time::timeout(limit, async { tokio::join!(turn, stop) })
        .await
        .expect("a stopped run must not wait for the model");
    tokio::time::timeout(limit, closed)
        .await
        .expect("a stopped run must close its request")
        .unwrap();

    assert_eq!(events.iter().filter(|e| tag(e) == "error").count(), 1);
    assert_eq!(events.iter().filter(|e| tag(e) == "done").count(), 0);
}

struct RecordingClient {
    seen_messages: Arc<Mutex<Vec<Vec<AiMessage>>>>,
    turns: Arc<Mutex<VecDeque<Vec<AiStreamEvent>>>>,
}

impl ModelClient for RecordingClient {
    fn stream_turn(
        &self,
        messages: Vec<AiMessage>,
        _tools: Vec<ToolDefinition>,
    ) -> impl Stream<Item = AiStreamEvent> + Send {
        self.seen_messages.lock().unwrap().push(messages);
        let events = self.turns.lock().unwrap().pop_front().unwrap_or_default();
        stream::iter(events)
    }
}

fn user_msg(content: &str) -> AiMessage {
    AiMessage {
        role: "user".into(),
        content: content.into(),
        tool_calls: None,
        tool_call_id: None,
    }
}

fn assistant_call_msg(text: &str, id: &str) -> AiMessage {
    AiMessage {
        role: "assistant".into(),
        content: text.into(),
        tool_calls: Some(vec![AiToolCall {
            id: id.into(),
            name: "search".into(),
            arguments: "{}".into(),
        }]),
        tool_call_id: None,
    }
}

fn tool_result_msg(id: &str, content: &str) -> AiMessage {
    AiMessage {
        role: "tool".into(),
        content: content.into(),
        tool_calls: None,
        tool_call_id: Some(id.into()),
    }
}

fn content_text(message: &AiMessage) -> String {
    match &message.content {
        AiMessageContent::Text(text) => text.clone(),
        AiMessageContent::Parts(_) => String::new(),
    }
}

#[test]
fn evict_history_keeps_newest_and_preserves_order() {
    let history: Vec<AiMessage> = (0..HISTORY_MAX_MESSAGES + 2)
        .map(|i| user_msg(&format!("m{i}")))
        .collect();

    let kept = evict_history(history);

    assert_eq!(kept.len(), HISTORY_MAX_MESSAGES);
    assert_eq!(content_text(&kept[0]), "m2");
    assert_eq!(
        content_text(kept.last().unwrap()),
        format!("m{}", HISTORY_MAX_MESSAGES + 1)
    );
}

#[test]
fn evict_history_at_exact_count_cap_keeps_all() {
    let history: Vec<AiMessage> = (0..HISTORY_MAX_MESSAGES)
        .map(|i| user_msg(&format!("m{i}")))
        .collect();

    let kept = evict_history(history);

    assert_eq!(kept.len(), HISTORY_MAX_MESSAGES);
    assert_eq!(content_text(&kept[0]), "m0");
}

#[test]
fn evict_history_never_orphans_tool_result() {
    // Oldest is an assistant tool-call whose result follows; the count cap forces
    // the assistant out, so its now-orphaned tool result must go too.
    let mut history = vec![assistant_call_msg("searching", "c1"), tool_result_msg("c1", "hit")];
    history.extend((0..HISTORY_MAX_MESSAGES - 1).map(|i| user_msg(&format!("u{i}"))));

    let kept = evict_history(history);

    assert_eq!(kept.len(), HISTORY_MAX_MESSAGES - 1);
    assert!(kept.iter().all(|m| m.role != "tool"));
    assert_eq!(content_text(&kept[0]), "u0");
}

#[test]
fn evict_history_drops_tool_group_exceeding_char_cap() {
    let oversized = "x".repeat(HISTORY_MAX_CHARS);
    let history = vec![
        user_msg("older"),
        assistant_call_msg("call", "c1"),
        tool_result_msg("c1", &oversized),
    ];

    let kept = evict_history(history);

    // The assistant+tool unit is 1 char over the cap, so the whole unit is
    // dropped; keeping the tool result alone would orphan its tool_call_id.
    assert!(kept.is_empty());
}

#[test]
fn evict_history_at_exact_char_cap_keeps_both() {
    let half = "y".repeat(HISTORY_MAX_CHARS / 2);
    let history = vec![user_msg(&half), user_msg(&half)];

    let kept = evict_history(history);

    assert_eq!(kept.len(), 2);
}

/// `is_error` only drives a UI flag — the model receives the error *text* as an
/// ordinary tool result. That makes a self-describing near-miss report the whole
/// retry signal, so it has to survive the trip into the next turn's messages.
#[tokio::test]
async fn a_near_miss_edit_error_reaches_the_model_and_it_corrects_itself() {
    let seen_messages = Arc::new(Mutex::new(Vec::new()));
    let client = RecordingClient {
        seen_messages: seen_messages.clone(),
        turns: Arc::new(Mutex::new(
            vec![
                call_turn("c1", "edit_note", r#"{"old_string":"alpha\nbeta"}"#),
                call_turn("c2", "edit_note", r#"{"old_string":"  alpha\n  beta"}"#),
                text_turn("edited"),
            ]
            .into(),
        )),
    };

    let note = "  alpha\n  beta\n";
    let dispatch = move |_name: &str, args: Option<&Value>| {
        let old = args
            .and_then(|a| a.get("old_string"))
            .and_then(Value::as_str)
            .unwrap_or_default();
        match apply_edit(note, old, "gamma", false) {
            Ok(_) => ToolResult::text("edited the note".into()),
            Err(OpError::NotFound(message)) | Err(OpError::BadRequest(message)) => {
                ToolResult::error(message)
            }
            Err(other) => panic!("unexpected error: {other:?}"),
        }
    };

    let (_tx, rx) = oneshot::channel();
    let events = drive(
        client,
        vec![tool_def("edit_note", true)],
        ToolSelector::Full,
        dispatch,
        rx,
    )
    .await;

    let recorded = seen_messages.lock().unwrap();
    let retry_prompt = recorded
        .get(1)
        .expect("the model should be asked for a second turn");
    let near_miss = retry_prompt
        .iter()
        .find(|m| m.tool_call_id.as_deref() == Some("c1"))
        .map(content_text)
        .expect("the failed call's result should be in history");

    assert!(near_miss.contains("leading indentation"), "{near_miss}");
    assert!(near_miss.contains("read_note"), "{near_miss}");

    // The corrected retry is the point: the report told the model what differed
    // and its next call succeeded.
    assert!(matches!(events[2], AgentEvent::ToolEnd { ok: false, .. }));
    assert!(matches!(events[4], AgentEvent::ToolEnd { ok: true, .. }));
}

#[tokio::test]
async fn replay_history_reaches_model_system_first() {
    let seen_messages = Arc::new(Mutex::new(Vec::new()));
    let client = RecordingClient {
        seen_messages: seen_messages.clone(),
        turns: Arc::new(Mutex::new(vec![text_turn("final answer")].into())),
    };
    // Turn-1 transcript followed by the turn-2 prompt, exactly as spawn_native_turn
    // assembles it (evicted replay + appended user prompt).
    let history = vec![
        user_msg("turn one question"),
        assistant_call_msg("let me search", "c1"),
        tool_result_msg("c1", "search result"),
        user_msg("turn two question"),
    ];
    let (_tx, rx) = oneshot::channel();
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = events.clone();
    let emit = move |event: AgentEvent| sink.lock().unwrap().push(event);

    run_native_turn(
        client,
        VaultRoot::new("/vault"),
        ok_dispatch(),
        &mut NoteReads::default(),
        "sess".into(),
        "sys".into(),
        history,
        vec![tool_def("search", false)],
        ToolSelector::Full,
        MAX_ITERATIONS,
        false,
        rx,
        emit,
        allow_all,
    )
    .await;

    let recorded = seen_messages.lock().unwrap();
    let first = &recorded[0];
    let roles: Vec<&str> = first.iter().map(|m| m.role.as_str()).collect();
    assert_eq!(roles, ["system", "user", "assistant", "tool", "user"]);
    assert_eq!(content_text(&first[0]), "sys");
    assert_eq!(content_text(&first[1]), "turn one question");
    assert_eq!(first[2].tool_calls.as_ref().unwrap()[0].id, "c1");
    assert_eq!(content_text(&first[3]), "search result");
    assert_eq!(first[3].tool_call_id.as_deref(), Some("c1"));
    assert_eq!(content_text(&first[4]), "turn two question");
}

#[tokio::test]
async fn save_memory_is_gated_as_an_edit_and_prompts_unless_auto_approved() {
    let (client, _seen) = scripted(vec![
        call_turn("c1", "save_memory", r#"{"title":"Deploy region","body":"eu-west"}"#),
        call_turn("c2", "list_memories", "{}"),
        text_turn("ok"),
    ]);
    let dispatched = Arc::new(Mutex::new(Vec::<String>::new()));
    let log = dispatched.clone();
    let dispatch = move |name: &str, _args: Option<&Value>| {
        log.lock().unwrap().push(name.to_string());
        ToolResult::text("result".into())
    };
    let gated = Arc::new(Mutex::new(Vec::<(String, ToolKind, bool)>::new()));
    let seen_specs = gated.clone();
    let (_tx, rx) = oneshot::channel();

    let events = drive_gated(
        client,
        vec![tool_def("list_memories", false), tool_def("save_memory", true)],
        ToolSelector::Full,
        dispatch,
        rx,
        move |spec| {
            seen_specs
                .lock()
                .unwrap()
                .push((spec.name.clone(), spec.kind, spec.mutating));
            if spec.kind != ToolKind::Edit {
                return NativeGate::Allow;
            }
            NativeGate::Prompt {
                request_id: "perm-memory".to_string(),
                wait: Box::pin(async {
                    ParkOutcome::Selected {
                        option_id: "reject-once".to_string(),
                        kind: PermissionOptionKind::RejectOnce,
                        auto: false,
                    }
                }),
            }
        },
    )
    .await;

    assert_eq!(
        gated.lock().unwrap().as_slice(),
        [
            ("save_memory".to_string(), ToolKind::Edit, true),
            ("list_memories".to_string(), ToolKind::Read, false),
        ]
    );
    assert_eq!(dispatched.lock().unwrap().as_slice(), ["list_memories"]);
    assert!(events
        .iter()
        .any(|e| matches!(e, AgentEvent::ToolEnd { ok: false, name, .. } if name == "save_memory")));
    assert!(matches!(events.last(), Some(AgentEvent::Done { .. })));
}

#[test]
fn system_prompt_points_the_loop_at_the_memory_tools() {
    let full = build_system_prompt("/vault", &ToolSelector::Full);
    assert!(full.contains("list_memories"));
    assert!(full.contains("save_memory"));

    let read_only = build_system_prompt(
        "/vault",
        &ToolSelector::Only {
            names: vec!["list_memories".into()],
        },
    );
    assert!(read_only.contains("list_memories"));
    assert!(!read_only.contains("save_memory"));

    let no_memory = build_system_prompt(
        "/vault",
        &ToolSelector::Only {
            names: vec!["search_notes".into()],
        },
    );
    assert!(!no_memory.contains("list_memories"));
}

#[test]
fn save_only_memory_prompt_does_not_advertise_list_memories() {
    let prompt = build_system_prompt("/vault", &ToolSelector::Only { names: vec!["save_memory".into()] });
    assert!(prompt.contains("save_memory"));
    assert!(!prompt.contains("list_memories"));
}

#[tokio::test]
async fn native_tool_summaries_lead_with_the_vault_id() {
    let arguments = format!(r#"{{"content":"{}","vault_id":"other-vault"}}"#, "x".repeat(500));
    let (client, _) = scripted(vec![call_turn("c1", "search_notes", &arguments), text_turn("done")]);
    let (_tx, rx) = oneshot::channel();

    let events = drive(client, vec![tool_def("search_notes", false)], ToolSelector::Full, |_, _| ToolResult::text("ok".to_string()), rx).await;

    let summary = events
        .iter()
        .find_map(|event| match event {
            AgentEvent::ToolStart { input_summary, .. } => Some(input_summary.clone()),
            _ => None,
        })
        .expect("a tool_start event");
    assert!(summary.starts_with(r#"{"vault_id":"other-vault","content":"xxx"#), "{summary}");
    assert!(summary.ends_with('…'), "a capped summary marks the cut");
}

#[tokio::test]
async fn native_edit_operations_survive_summary_truncation() {
    let (client, _) = scripted(vec![call_turn("c1", "edit_note", "{}"), text_turn("done")]);
    let (_tx, rx) = oneshot::channel();
    let base = format!("{} target", "x".repeat(2000));
    let operations = crate::features::notes::edit_operation::replacement_operations("a.md", &base, "target", "changed", false).unwrap();
    let expected = operations.clone();
    let events = drive(client, vec![tool_def("edit_note", true)], ToolSelector::Full, move |_, _| {
        let mut result = ToolResult::text("summary".repeat(200));
        result.edit_operations = operations.clone();
        result
    }, rx).await;
    let payload = events.iter().find_map(|event| match event {
        AgentEvent::ToolEnd { edit_operations, ok: true, .. } => edit_operations.as_ref(),
        _ => None,
    }).unwrap();
    assert_eq!(payload, &expected);
}

#[test]
fn proposal_only_gate_lets_every_read_only_tool_through() {
    assert_eq!(proposal_only_refusal("search_notes", None, false), None);
    assert_eq!(proposal_only_refusal("read_note", None, false), None);
}

#[test]
fn proposal_only_gate_allows_a_typed_edit() {
    let args = serde_json::json!({ "path": "n.md", "operation": { "kind": "replace_span" } });
    assert_eq!(proposal_only_refusal("edit_note", Some(&args), true), None);
}

#[test]
fn proposal_only_gate_refuses_an_untyped_edit() {
    let args = serde_json::json!({ "path": "n.md", "old_string": "a", "new_string": "b" });
    let refusal = proposal_only_refusal("edit_note", Some(&args), true)
        .expect("find/replace reaches the writing path and must be refused");
    assert!(refusal.contains("operation"), "refusal must name the fix: {refusal}");
}

#[test]
fn proposal_only_gate_refuses_a_null_operation() {
    let args = serde_json::json!({ "path": "n.md", "operation": null });
    assert!(proposal_only_refusal("edit_note", Some(&args), true).is_some());
}

#[test]
fn proposal_only_gate_refuses_other_mutating_tools() {
    for name in ["create_note", "delete_note", "append_note", "rename_note", "save_memory"] {
        let refusal = proposal_only_refusal(name, None, true)
            .unwrap_or_else(|| panic!("{name} writes and must be refused"));
        assert!(refusal.contains("edit_note"), "refusal should point at the typed tool");
    }
}

#[tokio::test]
async fn an_unattended_run_refuses_an_untyped_edit_before_it_reaches_dispatch() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (client, _) = scripted(vec![
        call_turn("c1", "edit_note", r#"{"path":"n.md","old_string":"a","new_string":"b"}"#),
        text_turn("understood"),
    ]);
    let (_tx, rx) = oneshot::channel();

    let events = drive_unattended(
        client,
        vec![tool_def("edit_note", true)],
        ToolSelector::Full,
        recording_dispatch(seen.clone()),
        rx,
    )
    .await;

    assert!(
        seen.lock().unwrap().is_empty(),
        "the writing path must never be dispatched in an unattended run"
    );
    let ends: Vec<bool> = events
        .iter()
        .filter_map(|e| match e {
            AgentEvent::ToolEnd { ok, .. } => Some(*ok),
            _ => None,
        })
        .collect();
    assert_eq!(ends, [false]);
    assert!(matches!(events.last(), Some(AgentEvent::Done { .. })));
}

#[tokio::test]
async fn an_unattended_run_dispatches_a_typed_edit() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (client, _) = scripted(vec![
        call_turn(
            "c1",
            "edit_note",
            r#"{"path":"n.md","operation":{"kind":"replace_span"}}"#,
        ),
        text_turn("done"),
    ]);
    let (_tx, rx) = oneshot::channel();

    let events = drive_unattended(
        client,
        vec![tool_def("edit_note", true)],
        ToolSelector::Full,
        recording_dispatch(seen.clone()),
        rx,
    )
    .await;

    assert_eq!(*seen.lock().unwrap(), vec!["edit_note".to_string()]);
    assert!(events
        .iter()
        .any(|e| matches!(e, AgentEvent::ToolEnd { ok: true, .. })));
}

#[tokio::test]
async fn an_interactive_run_is_unaffected_by_the_gate() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (client, _) = scripted(vec![
        call_turn("c1", "edit_note", r#"{"path":"n.md","old_string":"a","new_string":"b"}"#),
        text_turn("done"),
    ]);
    let (_tx, rx) = oneshot::channel();

    let events = drive(
        client,
        vec![tool_def("edit_note", true)],
        ToolSelector::Full,
        recording_dispatch(seen.clone()),
        rx,
    )
    .await;

    assert_eq!(
        *seen.lock().unwrap(),
        vec!["edit_note".to_string()],
        "the gate must not narrow chat"
    );
    assert!(events
        .iter()
        .any(|e| matches!(e, AgentEvent::ToolEnd { ok: true, .. })));
}

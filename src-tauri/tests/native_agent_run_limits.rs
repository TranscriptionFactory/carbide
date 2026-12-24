use std::collections::VecDeque;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{stream, Stream};
use serde_json::{json, Value};
use tokio::sync::oneshot;

use crate::features::ai::agent_stream::{AgentEvent, ToolSelector};
use crate::features::ai::native_agent::{
    run_native_turn, ModelClient, NativeGate, NoteReads, TransportModelClient, HISTORY_MAX_CHARS,
    UNATTENDED_MAX_ITERATIONS,
};
use crate::features::ai::service::{AiProviderConfig, AiTransport};
use crate::features::ai::stream::{AiMessage, AiMessageContent, AiStreamEvent};
use crate::features::ai::tool_paths::VaultRoot;
use crate::features::mcp::router::McpRouter;
use crate::features::mcp::types::{ToolDefinition, ToolResult};

type Requests = Arc<Mutex<Vec<Vec<AiMessage>>>>;

struct ScriptedClient {
    turns: Mutex<VecDeque<Vec<(String, String)>>>,
    requests: Requests,
}

impl ModelClient for ScriptedClient {
    fn stream_turn(
        &self,
        messages: Vec<AiMessage>,
        _tools: Vec<ToolDefinition>,
    ) -> impl Stream<Item = AiStreamEvent> + Send {
        let turn = self.requests.lock().unwrap().len();
        self.requests.lock().unwrap().push(messages);
        let calls = self.turns.lock().unwrap().pop_front().unwrap_or_default();
        stream::iter(calls.into_iter().enumerate().map(move |(index, (name, arguments))| {
            AiStreamEvent::ToolCall { id: format!("c{turn}-{index}"), name, arguments }
        }))
    }
}

struct Run {
    events: Vec<AgentEvent>,
    requests: Vec<Vec<AiMessage>>,
}

async fn run_model(
    client: impl ModelClient,
    history: Vec<AiMessage>,
    dispatch: impl Fn(&str, Option<&Value>) -> ToolResult + Send + Sync + 'static,
    abort_rx: oneshot::Receiver<()>,
) -> Vec<AgentEvent> {
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = events.clone();
    run_native_turn(
        client,
        VaultRoot::new("/vault"),
        dispatch,
        &mut NoteReads::default(),
        "session".into(),
        "system".into(),
        history,
        McpRouter::new().tool_definitions_public(),
        ToolSelector::Full,
        UNATTENDED_MAX_ITERATIONS,
        false,
        abort_rx,
        move |event| sink.lock().unwrap().push(event),
        |_spec| NativeGate::Allow,
    )
    .await;
    let events = events.lock().unwrap().clone();
    events
}

async fn run(
    history: Vec<AiMessage>,
    turns: Vec<Vec<(&str, String)>>,
    dispatch: impl Fn(&str, Option<&Value>) -> ToolResult + Send + Sync + 'static,
) -> Run {
    let requests = Requests::default();
    let turns = turns
        .into_iter()
        .map(|calls| calls.into_iter().map(|(name, args)| (name.to_string(), args)).collect())
        .collect();
    let client = ScriptedClient { turns: Mutex::new(turns), requests: requests.clone() };
    let (_abort_tx, abort_rx) = oneshot::channel();
    let events = run_model(client, history, dispatch, abort_rx).await;
    let requests = requests.lock().unwrap().clone();
    Run { events, requests }
}

fn message(role: &str, text: &str) -> AiMessage {
    AiMessage {
        role: role.into(),
        content: AiMessageContent::Text(text.into()),
        tool_calls: None,
        tool_call_id: None,
    }
}

fn text_of(message: &AiMessage) -> &str {
    match &message.content {
        AiMessageContent::Text(text) => text,
        AiMessageContent::Parts(_) => panic!("only text is sent here"),
    }
}

fn results(request: &[AiMessage]) -> Vec<&str> {
    request.iter().filter(|m| m.role == "tool").map(text_of).collect()
}

fn is_aborted(event: Option<&AgentEvent>) -> bool {
    matches!(event, Some(AgentEvent::Error { message }) if message == "aborted")
}

#[tokio::test]
async fn arguments_that_are_not_a_json_object_are_refused_and_the_model_is_told() {
    for (arguments, cause) in [
        (r#"{"path": "a.md", "content": "Half a no"#, "EOF"),
        (r#"{"path": a.md}"#, "line 1"),
        (r#"["a.md"]"#, "object"),
        (r#""a.md""#, "object"),
    ] {
        let ran = Arc::new(AtomicBool::new(false));
        let seen = ran.clone();
        let run = run(vec![message("user", "go")], vec![vec![("create_note", arguments.into())]], move |_, _| {
            seen.store(true, Ordering::SeqCst);
            ToolResult::text("done".into())
        })
        .await;

        assert!(!ran.load(Ordering::SeqCst), "{arguments}");
        let result = results(&run.requests[1])[0];
        assert!(result.contains("JSON") && result.contains(cause), "{arguments}: {result}");
        assert!(
            run.events.iter().any(|event| matches!(event, AgentEvent::ToolEnd { ok: false, .. })),
            "{arguments}"
        );
        let calls = run.requests[1].iter().find_map(|m| m.tool_calls.as_ref()).unwrap();
        assert_eq!(calls[0].arguments, "{}", "a server can refuse a history with broken JSON");
    }
}

#[tokio::test]
async fn a_call_with_no_arguments_runs() {
    for arguments in ["", "  ", "null", "{}"] {
        let run = run(vec![message("user", "go")], vec![vec![("list_vaults", arguments.into())]], |_, _| {
            ToolResult::text("one vault".into())
        })
        .await;
        assert_eq!(results(&run.requests[1]), ["one vault"], "{arguments:?}");
    }
}

fn size(request: &[AiMessage]) -> usize {
    request
        .iter()
        .map(|m| {
            let calls = m.tool_calls.iter().flatten().map(|c| c.arguments.chars().count());
            text_of(m).chars().count() + calls.sum::<usize>()
        })
        .sum()
}

fn assert_pairs(request: &[AiMessage]) {
    let called: Vec<&str> =
        request.iter().flat_map(|m| m.tool_calls.iter().flatten()).map(|c| c.id.as_str()).collect();
    let answered: Vec<&str> = request.iter().filter_map(|m| m.tool_call_id.as_deref()).collect();
    assert_eq!(called, answered);
}

fn long_result(name: &str, _args: Option<&Value>) -> ToolResult {
    ToolResult::text(if name == "read_note" { "x".repeat(20_000) } else { "done".into() })
}

fn read(path: &str) -> (&'static str, String) {
    ("read_note", json!({ "path": path }).to_string())
}

#[tokio::test]
async fn many_long_results_stay_in_the_context_limit() {
    let turns = (0..12).map(|_| vec![read("a.md"), read("b.md"), read("c.md"), read("d.md")]).collect();
    let run = run(vec![message("user", "tidy up")], turns, long_result).await;

    assert_eq!(run.requests.len(), 13);
    for request in &run.requests {
        assert!(size(request) <= HISTORY_MAX_CHARS + "system".len(), "{}", size(request));
        assert_pairs(request);
        assert_eq!(text_of(&request[1]), "tidy up");
    }
    let last = results(run.requests.last().unwrap());
    assert!(last[0].contains("removed") && last[0].len() < 100, "{}", last[0]);
    assert!(last.iter().rev().take(4).all(|result| result.len() == 20_000));
}

#[tokio::test]
async fn long_written_text_stays_in_the_context_limit_and_keeps_its_path() {
    let content = "y".repeat(30_000);
    let write = json!({ "path": "a.md", "content": content }).to_string();
    let turns = (0..8).map(|_| vec![("create_note", write.clone())]).collect();
    let run = run(vec![message("user", "go")], turns, long_result).await;

    let last = run.requests.last().unwrap();
    assert!(size(last) <= HISTORY_MAX_CHARS + "system".len(), "{}", size(last));
    let calls: Vec<Value> = last
        .iter()
        .flat_map(|m| m.tool_calls.iter().flatten())
        .map(|c| serde_json::from_str(&c.arguments).unwrap())
        .collect();
    assert!(calls.iter().all(|call| call["path"] == "a.md"));
    assert_ne!(calls[0]["content"], content);
    assert_eq!(calls[7]["content"], content);
}

#[tokio::test]
async fn the_oldest_chat_messages_go_before_the_results_of_the_run() {
    let old = "z".repeat(45_000);
    let history =
        vec![message("user", &old), message("assistant", &old), message("user", "the new question")];
    let run = run(history, vec![vec![read("a.md")], vec![read("b.md")]], long_result).await;

    let last = run.requests.last().unwrap();
    assert!(size(last) <= HISTORY_MAX_CHARS + "system".len());
    assert!(results(last).iter().all(|result| result.len() == 20_000));
    let texts: Vec<&str> = last.iter().map(text_of).collect();
    assert_eq!(texts.iter().filter(|text| **text == old).count(), 1);
    assert!(texts.contains(&"the new question"));
}

#[tokio::test]
async fn one_result_that_is_larger_than_the_rest_of_the_limit_still_reaches_the_model() {
    let prompt = "p".repeat(HISTORY_MAX_CHARS);
    let run = run(vec![message("user", &prompt)], vec![vec![read("a.md")]], long_result).await;
    assert_eq!(results(&run.requests[1])[0].len(), 20_000);
    assert_eq!(text_of(&run.requests[1][1]), prompt);
}

#[tokio::test]
async fn a_slow_tool_does_not_hold_the_async_worker() {
    let ticked = Arc::new(AtomicBool::new(false));
    let seen = ticked.clone();
    let dispatch = move |_: &str, _: Option<&Value>| {
        let ran_next_to_it = (0..200).any(|_| {
            std::thread::sleep(Duration::from_millis(5));
            seen.load(Ordering::SeqCst)
        });
        ToolResult::text(ran_next_to_it.to_string())
    };
    let turns = vec![vec![("list_vaults", "{}".to_string())]];
    let (run, ()) = tokio::join!(run(vec![message("user", "go")], turns, dispatch), async {
        tokio::task::yield_now().await;
        ticked.store(true, Ordering::SeqCst);
    });
    assert_eq!(results(&run.requests[1]), ["true"]);
}

/// Stops the run while `tool` works. The tool ends after the stop.
async fn stop_during(tool: &'static str) -> Vec<AgentEvent> {
    let (started_tx, started_rx) = oneshot::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let started = Mutex::new(Some(started_tx));
    let release = Mutex::new(release_rx);
    let dispatch = move |_: &str, _: Option<&Value>| {
        let _ = started.lock().unwrap().take().unwrap().send(());
        let _ = release.lock().unwrap().recv_timeout(Duration::from_secs(3));
        ToolResult::text("done".into())
    };
    let turn = vec![(tool.to_string(), json!({ "path": "a.md" }).to_string())];
    let client =
        ScriptedClient { turns: Mutex::new(vec![turn].into()), requests: Requests::default() };
    let (abort_tx, abort_rx) = oneshot::channel();
    let is_write = tool != "read_note";
    let stop = async move {
        started_rx.await.unwrap();
        abort_tx.send(()).unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        if is_write {
            release_tx.send(()).unwrap();
        } else {
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
    };
    let begin = std::time::Instant::now();
    let turn = async {
        let events = run_model(client, vec![message("user", "go")], dispatch, abort_rx).await;
        (events, begin.elapsed())
    };
    let ((events, elapsed), ()) = tokio::join!(turn, stop);
    if !is_write {
        assert!(elapsed < Duration::from_millis(400), "Stop waited for a read: {elapsed:?}");
    }
    events
}

#[tokio::test]
async fn stop_during_a_read_ends_the_run_at_once() {
    let events = stop_during("read_note").await;
    assert!(is_aborted(events.last()));
}

#[tokio::test]
async fn stop_during_a_write_reports_the_write_and_then_ends_the_run() {
    let events = stop_during("create_note").await;
    assert!(is_aborted(events.last()));
    let end = &events[events.len() - 2];
    assert!(
        matches!(end, AgentEvent::ToolEnd { ok: true, mutating: true, paths, .. } if paths == &["a.md"]),
        "{end:?}"
    );
}

#[tokio::test]
async fn a_tool_that_panics_fails_and_the_run_goes_on() {
    let turns = vec![vec![("list_vaults", "{}".to_string())]];
    let run = run(vec![message("user", "go")], turns, |_, _| panic!("a defect in a tool")).await;
    assert!(results(&run.requests[1])[0].contains("list_vaults"));
    assert!(matches!(run.events.last(), Some(AgentEvent::Done { .. })));
}

const HEAD: &str =
    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n";
const TEXT: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"word \"}}]}\n\n";
const ARGUMENT: &str = "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\" \"}}]}}]}\n\n";
const EMPTY_DELTA: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"\"}}]}\n\n";
const STOP: &str =
    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
const IDLE_LIMIT: Duration = Duration::from_millis(400);

/// Sends `head`, then `part` each 100 ms, `count` times, then `end`. The
/// connection stays open until the client closes it.
async fn run_against(head: &'static str, part: &'static str, count: usize, end: &'static str) -> Vec<AgentEvent> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    std::thread::spawn(move || {
        let (mut conn, _) = listener.accept().unwrap();
        let mut buf = [0u8; 65_536];
        let _ = conn.read(&mut buf);
        let mut send = |text: &str| conn.write_all(text.as_bytes()).and_then(|()| conn.flush());
        let _ = send(head);
        for _ in 0..count {
            std::thread::sleep(Duration::from_millis(100));
            if send(part).is_err() {
                return;
            }
        }
        let _ = send(end);
        while matches!(conn.read(&mut buf), Ok(n) if n > 0) {}
    });
    let provider = AiProviderConfig {
        id: "native-limit-test".into(),
        name: "Local".into(),
        transport: AiTransport::Api { base_url: format!("http://{addr}/v1"), api_key_env: None },
        model: None,
        context_window_tokens: None,
        install_url: None,
        is_preset: None,
    };
    let (_abort_tx, abort_rx) = oneshot::channel();
    let client = TransportModelClient::new(provider, Some(IDLE_LIMIT));
    let run = run_model(client, vec![message("user", "go")], long_result, abort_rx);
    tokio::time::timeout(Duration::from_secs(5), run).await.expect("the call had no stall limit")
}

fn provider_with_window(context_window_tokens: Option<u32>) -> AiProviderConfig {
    AiProviderConfig {
        id: "native-limit-test".into(),
        name: "Local".into(),
        transport: AiTransport::Api { base_url: "http://127.0.0.1:1/v1".into(), api_key_env: None },
        model: None,
        context_window_tokens,
        install_url: None,
        is_preset: None,
    }
}

#[test]
fn the_context_limit_follows_a_small_context_window() {
    for (tokens, limit) in [
        (None, HISTORY_MAX_CHARS),
        (Some(200_000), HISTORY_MAX_CHARS),
        (Some(8_000), 16_000),
        (Some(0), HISTORY_MAX_CHARS),
    ] {
        let client = TransportModelClient::new(provider_with_window(tokens), None);
        assert_eq!(client.context_max_chars(), limit, "{tokens:?}");
    }
}

fn is_timed_out(events: &[AgentEvent]) -> bool {
    matches!(events.last(), Some(AgentEvent::Error { message }) if message == "Pipeline timed out")
}

#[tokio::test]
async fn a_model_that_sends_nothing_is_stopped() {
    for (head, end) in [
        ("", ""),
        (HEAD, ""),
        (HEAD, TEXT),
        ("HTTP/1.1 500 Internal Server Error\r\nContent-Length: 9\r\n\r\n", ""),
    ] {
        let events = run_against(head, "", 0, end).await;
        assert!(is_timed_out(&events), "{head:?} {end:?}: {events:?}");
    }
}

#[tokio::test]
async fn a_model_that_sends_only_keep_alives_is_stopped() {
    for part in [": keep-alive\n\n", "data: {\"choices\":[]}\n\n", EMPTY_DELTA] {
        let events = run_against(HEAD, part, 60, "").await;
        assert!(is_timed_out(&events), "{part:?}: {events:?}");
    }
}

#[tokio::test]
async fn a_model_that_keeps_sending_is_not_stopped() {
    for part in [TEXT, ARGUMENT] {
        let events = run_against(HEAD, part, 10, STOP).await;
        assert!(matches!(events.last(), Some(AgentEvent::Done { .. })), "{part:?}: {events:?}");
    }
}

use std::io::{Read, Write};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::sync::oneshot;

use crate::features::ai::agent_stream::{AgentEvent, ToolSelector};
use crate::features::ai::key_store::{ai_delete_api_key, ai_has_api_key, ai_set_api_key};
use crate::features::ai::native_agent::{
    run_native_turn, NativeGate, NoteReads, TransportModelClient,
};
use crate::features::ai::service::{AiProviderConfig, AiTransport};
use crate::features::ai::stream::{
    ai_test_provider, start_stream, AiMessage, AiMessageContent, AiStreamEvent, AiStreamState,
    StreamRequest,
};
use crate::features::ai::tool_paths::VaultRoot;
use crate::features::mcp::types::ToolResult;
use crate::tests::fake_key_store::{answer_with, Answer};

const AT_ONCE: Duration = Duration::from_secs(2);
const NO_SERVER: &str = "http://127.0.0.1:1/v1";

fn provider(id: &str, base_url: &str) -> AiProviderConfig {
    AiProviderConfig {
        id: id.into(),
        name: "Local".into(),
        transport: AiTransport::Api { base_url: base_url.into(), api_key_env: None },
        model: None,
        context_window_tokens: None,
        install_url: None,
        is_preset: None,
    }
}

fn question() -> Vec<AiMessage> {
    vec![AiMessage {
        role: "user".into(),
        content: AiMessageContent::Text("go".into()),
        tool_calls: None,
        tool_call_id: None,
    }]
}

async fn chat_events(id: &str, base_url: &str) -> Vec<AiStreamEvent> {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let request = StreamRequest {
        provider_config: provider(id, base_url),
        system_prompt: String::new(),
        messages: question(),
        model: None,
        vault_path: None,
        timeout: None,
    };
    start_stream(&AiStreamState::default(), id, request, move |event| {
        let _ = tx.send(event);
    });
    let mut events = Vec::new();
    while let Some(event) = rx.recv().await {
        events.push(event);
    }
    events
}

async fn chat_error(id: &str, base_url: &str) -> String {
    match chat_events(id, base_url).await.as_slice() {
        [AiStreamEvent::Error { error }] => error.clone(),
        other => panic!("expected one error, got {other:?}"),
    }
}

/// Gives the address of a server that sends `replies` in sequence, and the
/// requests that it gets.
fn serve(replies: Vec<String>) -> (String, Arc<Mutex<Vec<String>>>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let seen = requests.clone();
    std::thread::spawn(move || {
        for reply in replies {
            let (mut conn, _) = listener.accept().unwrap();
            let mut buf = [0u8; 65_536];
            let size = conn.read(&mut buf).unwrap();
            let request = String::from_utf8_lossy(&buf[..size]).to_lowercase();
            seen.lock().unwrap().push(request);
            conn.write_all(reply.as_bytes()).unwrap();
        }
    });
    (format!("http://{addr}/v1"), requests)
}

fn http(status: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

const REFUSED: &str = r#"{"error":{"message":"No API key"}}"#;
const TEXT_REPLY: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"hi\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
const CALL_REPLY: &str = "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"c1\",\"function\":{\"name\":\"list_vaults\",\"arguments\":\"{}\"}}]},\"finish_reason\":\"tool_calls\"}]}\n\ndata: [DONE]\n\n";

async fn agent_end(id: &str, base_url: &str, abort_rx: oneshot::Receiver<()>) -> AgentEvent {
    let events = Arc::new(Mutex::new(Vec::new()));
    let sink = events.clone();
    run_native_turn(
        TransportModelClient::new(provider(id, base_url), None),
        VaultRoot::new("/vault"),
        |_, _| ToolResult::text(String::new()),
        &mut NoteReads::default(),
        "session".into(),
        "system".into(),
        question(),
        Vec::new(),
        ToolSelector::Full,
        3,
        false,
        abort_rx,
        move |event| sink.lock().unwrap().push(event),
        |_| NativeGate::Allow,
    )
    .await;
    let last = events.lock().unwrap().last().cloned();
    last.expect("the run gave no event")
}

async fn agent_error(id: &str, abort_rx: oneshot::Receiver<()>) -> String {
    match agent_end(id, NO_SERVER, abort_rx).await {
        AgentEvent::Error { message } => message,
        other => panic!("expected an error, got {other:?}"),
    }
}

fn assert_names_the_keychain(error: &str, cause: &str) {
    assert!(error.contains("Keychain unavailable") && error.contains(cause), "{error}");
}

#[tokio::test]
async fn each_key_command_ends_when_the_store_does_not_answer() {
    answer_with("commands-hang", Answer::Hangs);
    let id = || "commands-hang".to_string();
    let start = Instant::now();
    let (set, delete, hint) = tokio::join!(
        ai_set_api_key(id(), "invented-key".into()),
        ai_delete_api_key(id()),
        ai_has_api_key(id()),
    );
    assert!(start.elapsed() < AT_ONCE, "{:?}", start.elapsed());
    for error in [set.unwrap_err(), delete.unwrap_err(), hint.unwrap_err()] {
        assert_names_the_keychain(&error, "did not answer");
    }
}

#[tokio::test]
async fn each_key_command_gives_the_cause_of_a_store_error() {
    answer_with("commands-fail", Answer::Fails);
    let id = || "commands-fail".to_string();
    for error in [
        ai_set_api_key(id(), "invented-key".into()).await.unwrap_err(),
        ai_delete_api_key(id()).await.unwrap_err(),
        ai_has_api_key(id()).await.unwrap_err(),
    ] {
        assert_names_the_keychain(&error, "locked");
    }
}

#[tokio::test]
async fn a_key_is_stored_shown_as_a_hint_and_deleted() {
    let id = || "commands-work".to_string();
    assert_eq!(ai_has_api_key(id()).await, Ok(None));
    ai_set_api_key(id(), " invented-key-wxyz ".into()).await.unwrap();
    assert_eq!(ai_has_api_key(id()).await, Ok(Some("••••wxyz".into())));
    ai_delete_api_key(id()).await.unwrap();
    assert_eq!(ai_has_api_key(id()).await, Ok(None));
    assert_eq!(ai_delete_api_key(id()).await, Ok(()));
}

#[tokio::test]
async fn the_hint_shows_no_part_of_a_key_below_12_characters() {
    for (key, hint) in [
        ("abcd", "••••"),
        ("abcdefghijk", "••••"),
        ("abcdefghijkl", "••••ijkl"),
        ("ééééééééééé", "••••"),
    ] {
        answer_with("short-key", Answer::Key(key.into()));
        assert_eq!(ai_has_api_key("short-key".into()).await, Ok(Some(hint.into())), "{key}");
    }
}

#[tokio::test]
async fn a_chat_run_names_the_store_that_does_not_answer() {
    answer_with("chat-hang", Answer::Hangs);
    let start = Instant::now();
    assert_names_the_keychain(&chat_error("chat-hang", NO_SERVER).await, "did not answer");
    assert!(start.elapsed() < AT_ONCE, "{:?}", start.elapsed());
}

#[tokio::test]
async fn a_chat_run_names_the_store_that_fails() {
    answer_with("chat-fail", Answer::Fails);
    assert_names_the_keychain(&chat_error("chat-fail", NO_SERVER).await, "locked");
}

#[tokio::test]
async fn a_provider_test_names_the_store_that_does_not_answer() {
    answer_with("test-hang", Answer::Hangs);
    let start = Instant::now();
    let error = ai_test_provider(provider("test-hang", NO_SERVER)).await.unwrap_err();
    assert_names_the_keychain(&error, "did not answer");
    assert!(start.elapsed() < AT_ONCE, "{:?}", start.elapsed());
}

#[tokio::test]
async fn an_agent_run_names_the_store_that_does_not_answer() {
    answer_with("agent-hang", Answer::Hangs);
    let (_abort_tx, abort_rx) = oneshot::channel();
    let start = Instant::now();
    assert_names_the_keychain(&agent_error("agent-hang", abort_rx).await, "did not answer");
    assert!(start.elapsed() < AT_ONCE, "{:?}", start.elapsed());
}

#[tokio::test]
async fn stop_ends_the_wait_of_an_agent_run_for_the_store() {
    answer_with("agent-stop", Answer::Hangs);
    let (abort_tx, abort_rx) = oneshot::channel();
    let start = Instant::now();
    let stop = async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let _ = abort_tx.send(());
    };
    let (error, ()) = tokio::join!(agent_error("agent-stop", abort_rx), stop);
    assert_eq!(error, "aborted");
    assert!(start.elapsed() < Duration::from_millis(500), "{:?}", start.elapsed());
}

#[tokio::test]
async fn a_refused_request_names_the_store_that_fails() {
    answer_with("refused", Answer::Fails);
    let refused = || http("401 Unauthorized", REFUSED);

    let (url, _) = serve(vec![refused()]);
    let error = chat_error("refused", &url).await;
    assert!(error.starts_with("AI server returned 401"), "{error}");
    let last_line = error.lines().last().unwrap();
    assert!(last_line.starts_with("Keychain unavailable: "), "{error}");
    assert!(last_line.ends_with("The request used no API key."), "{error}");

    let (url, _) = serve(vec![refused()]);
    let (_abort_tx, abort_rx) = oneshot::channel();
    match agent_end("refused", &url, abort_rx).await {
        AgentEvent::Error { message } => assert_eq!(message, error),
        other => panic!("expected an error, got {other:?}"),
    }

    let (url, _) = serve(vec![refused()]);
    let test = ai_test_provider(provider("refused", &url)).await;
    assert_eq!(test, Err(error));
}

#[tokio::test]
async fn a_refused_request_with_a_store_that_answers_names_no_keychain() {
    let (url, _) = serve(vec![http("401 Unauthorized", REFUSED)]);
    let error = chat_error("no-key", &url).await;
    assert_eq!(error, format!("AI server returned 401 Unauthorized: {REFUSED}"));
}

#[tokio::test]
async fn a_run_that_needs_no_key_completes_when_the_store_fails() {
    answer_with("keyless", Answer::Fails);
    let (url, requests) = serve(vec![http("200 OK", TEXT_REPLY)]);
    let events = chat_events("keyless", &url).await;
    assert!(matches!(events.first(), Some(AiStreamEvent::Text { text }) if text == "hi"), "{events:?}");
    assert!(!events.iter().any(|e| matches!(e, AiStreamEvent::Error { .. })), "{events:?}");
    assert!(!requests.lock().unwrap()[0].contains("authorization"));
}

#[tokio::test]
async fn an_agent_run_waits_for_a_store_that_hangs_one_time_only() {
    answer_with("agent-once", Answer::Hangs);
    let (url, requests) = serve(vec![http("200 OK", CALL_REPLY), http("200 OK", TEXT_REPLY)]);
    let (_abort_tx, abort_rx) = oneshot::channel();
    let start = Instant::now();
    let end = agent_end("agent-once", &url, abort_rx).await;
    assert!(matches!(end, AgentEvent::Done { .. }), "{end:?}");
    assert_eq!(requests.lock().unwrap().len(), 2);
    assert!(start.elapsed() < Duration::from_millis(1100), "{:?}", start.elapsed());
}

#[tokio::test]
async fn each_kind_of_run_sends_the_stored_key() {
    answer_with("sends-key", Answer::Key("invented-key".into()));
    let (url, requests) = serve(vec![http("200 OK", TEXT_REPLY); 3]);
    chat_events("sends-key", &url).await;
    let (_abort_tx, abort_rx) = oneshot::channel();
    agent_end("sends-key", &url, abort_rx).await;
    ai_test_provider(provider("sends-key", &url)).await.unwrap();
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert!(requests.iter().all(|r| r.contains("authorization: bearer invented-key")));
}

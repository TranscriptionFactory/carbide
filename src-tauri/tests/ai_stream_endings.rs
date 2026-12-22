use crate::features::ai::stream::{consume_sse_response, AiStreamEvent};
use std::io::{Read, Write};

const TEXT: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"Half an ans\"}}]}\n\n";
const TOOL_CALL: &str = "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"c1\",\"function\":{\"name\":\"create_note\",\"arguments\":\"{\\\"path\"}}]}}]}\n\n";
const STOP: &str = "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n";

fn finish(reason: &str) -> String {
    format!("data: {{\"choices\":[{{\"delta\":{{}},\"finish_reason\":\"{reason}\"}}]}}\n\n")
}

async fn events_of(body: &str) -> Vec<AiStreamEvent> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{body}"
    );
    std::thread::spawn(move || {
        let (mut conn, _) = listener.accept().unwrap();
        let mut buf = [0u8; 2048];
        let _ = conn.read(&mut buf);
        let _ = conn.write_all(response.as_bytes());
    });
    let response = reqwest::Client::new()
        .post(format!("http://{addr}/v1/chat/completions"))
        .send()
        .await
        .unwrap();
    let mut events = Vec::new();
    consume_sse_response(response, &mut |e| events.push(e))
        .await
        .unwrap();
    events
}

fn assert_ends_with_error(events: &[AiStreamEvent], expected: &str) {
    match events.last() {
        Some(AiStreamEvent::Error { error }) => {
            assert!(error.contains(expected), "expected {expected:?} in {error:?}")
        }
        other => panic!("expected an error at the end, got {other:?} in {events:?}"),
    }
    assert!(
        !events
            .iter()
            .any(|e| matches!(e, AiStreamEvent::Done | AiStreamEvent::ToolCall { .. })),
        "a failed reply must not complete or call a tool: {events:?}"
    );
}

fn assert_completes_with_text(events: &[AiStreamEvent]) {
    assert!(
        matches!(
            events,
            [AiStreamEvent::Text { text }, AiStreamEvent::Done] if text == "Half an ans"
        ),
        "got {events:?}"
    );
}

#[tokio::test]
async fn an_error_object_in_the_stream_is_an_error() {
    for error in [
        "{\"error\":{\"code\":500,\"message\":\"context size exceeded\",\"type\":\"server_error\"}}",
        "{\"error\":\"context size exceeded\"}",
        "{\"choices\":[],\"error\":{\"message\":\"context size exceeded\"}}",
    ] {
        let events = events_of(&format!("{TEXT}data: {error}\n\n")).await;
        assert_ends_with_error(&events, "context size exceeded");
        assert_eq!(events.len(), 2, "the partial text and one error");
    }
}

#[tokio::test]
async fn an_error_object_with_no_message_shows_its_content() {
    let events = events_of("data: {\"error\":{\"code\":503}}\n\ndata: [DONE]\n\n").await;
    assert_ends_with_error(&events, "503");
}

#[tokio::test]
async fn a_reply_that_hits_the_output_limit_is_an_error() {
    let events = events_of(&format!("{TEXT}{}data: [DONE]\n\n", finish("length"))).await;
    assert_ends_with_error(&events, "output limit");
}

#[tokio::test]
async fn a_reply_that_a_content_filter_stops_is_an_error() {
    let events = events_of(&format!("{TEXT}{}data: [DONE]\n\n", finish("content_filter"))).await;
    assert_ends_with_error(&events, "content filter");
}

#[tokio::test]
async fn a_tool_call_cut_at_the_output_limit_is_not_called() {
    let events = events_of(&format!("{TOOL_CALL}{}data: [DONE]\n\n", finish("length"))).await;
    assert_ends_with_error(&events, "output limit");
}

#[tokio::test]
async fn a_connection_that_closes_with_no_end_marker_is_an_error() {
    for body in [TEXT.to_string(), format!("{TEXT}{TOOL_CALL}"), String::new()] {
        assert_ends_with_error(&events_of(&body).await, "before the reply was complete");
    }
}

#[tokio::test]
async fn an_empty_finish_reason_does_not_end_the_reply() {
    assert_ends_with_error(
        &events_of(&format!("{TEXT}{}", finish(""))).await,
        "before the reply was complete",
    );
}

#[tokio::test]
async fn a_finish_reason_with_no_done_line_completes_the_reply() {
    assert_completes_with_text(&events_of(&format!("{TEXT}{STOP}")).await);
}

#[tokio::test]
async fn a_done_line_with_no_finish_reason_completes_the_reply() {
    assert_completes_with_text(&events_of(&format!("{TEXT}data: [DONE]\n\n")).await);
}

#[tokio::test]
async fn an_end_marker_with_no_line_break_completes_the_reply() {
    assert_completes_with_text(&events_of(&format!("{TEXT}data: [DONE]")).await);
    assert_completes_with_text(&events_of(&format!("{TEXT}{}", STOP.trim_end())).await);
}

#[tokio::test]
async fn a_null_error_field_is_not_an_error() {
    let chunk = "data: {\"error\":null,\"choices\":[{\"delta\":{\"content\":\"Half an ans\"}}]}\n\n";
    assert_completes_with_text(&events_of(&format!("{chunk}{STOP}data: [DONE]\n\n")).await);
}

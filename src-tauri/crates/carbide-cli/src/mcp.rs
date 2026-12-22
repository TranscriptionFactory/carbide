use serde_json::{json, Value};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::task::JoinSet;

use crate::client::CarbideClient;

const INTERNAL_ERROR: i32 = -32603;

pub async fn run_proxy(client: &CarbideClient) -> Result<(), String> {
    proxy(
        client,
        BufReader::new(tokio::io::stdin()),
        tokio::io::stdout(),
    )
    .await
}

async fn proxy(
    client: &CarbideClient,
    input: impl AsyncBufRead + Unpin,
    mut stdout: impl AsyncWrite + Unpin,
) -> Result<(), String> {
    let mut lines = input.lines();
    let mut calls = JoinSet::new();
    let mut input_open = true;

    while input_open || !calls.is_empty() {
        tokio::select! {
            line = lines.next_line(), if input_open => {
                match line.map_err(|e| format!("stdin read error: {e}"))? {
                    Some(line) if line.trim().is_empty() => {}
                    Some(line) => {
                        let client = client.clone();
                        calls.spawn(async move { forward(&client, &line).await });
                    }
                    None => input_open = false,
                }
            }
            Some(answer) = calls.join_next() => {
                if let Some(answer) = answer.map_err(|e| format!("proxy task error: {e}"))? {
                    write_line(&mut stdout, &answer).await?;
                }
            }
        }
    }

    Ok(())
}

async fn forward(client: &CarbideClient, line: &str) -> Option<String> {
    match client.post_mcp_raw(line).await {
        Ok(answer) => answer,
        Err(message) => {
            eprintln!("proxy error: {message}");
            error_answer(line, &message)
        }
    }
}

/// A notification has no `id` and gets no answer. A line that is not a request
/// object gets an answer with a null `id`, as JSON-RPC demands.
fn error_answer(line: &str, message: &str) -> Option<String> {
    let id = match serde_json::from_str::<Value>(line) {
        Ok(Value::Object(request)) => request.get("id")?.clone(),
        _ => Value::Null,
    };
    Some(
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": INTERNAL_ERROR, "message": message }
        })
        .to_string(),
    )
}

async fn write_line(output: &mut (impl AsyncWrite + Unpin), line: &str) -> Result<(), String> {
    output
        .write_all(format!("{line}\n").as_bytes())
        .await
        .map_err(|e| format!("stdout write error: {e}"))?;
    output
        .flush()
        .await
        .map_err(|e| format!("stdout flush error: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    type Reply = (u16, String);

    fn read_request(stream: &mut TcpStream) -> (String, Value) {
        let mut raw = Vec::new();
        let mut buffer = [0u8; 4096];
        loop {
            let count = stream.read(&mut buffer).unwrap();
            assert!(count > 0, "the request ended early");
            raw.extend_from_slice(&buffer[..count]);
            let text = String::from_utf8_lossy(&raw).to_string();
            let Some((head, body)) = text.split_once("\r\n\r\n") else {
                continue;
            };
            let head = head.to_lowercase();
            let length: usize = head
                .lines()
                .find_map(|line| line.strip_prefix("content-length: "))
                .unwrap()
                .parse()
                .unwrap();
            if body.len() < length {
                continue;
            }
            let token = head
                .lines()
                .find_map(|line| line.strip_prefix("authorization: bearer "))
                .unwrap()
                .to_string();
            return (token, serde_json::from_str(body).unwrap());
        }
    }

    /// Answers each connection in its own thread, so a slow answer does not hold
    /// a fast one.
    fn serve(answer: impl Fn(&str, &Value) -> Reply + Send + Sync + 'static) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let answer = Arc::new(answer);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let (mut stream, answer) = (stream.unwrap(), answer.clone());
                std::thread::spawn(move || {
                    let (token, request) = read_request(&mut stream);
                    let (status, body) = answer(&token, &request);
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                });
            }
        });
        url
    }

    fn unused_url() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        format!("http://{}", listener.local_addr().unwrap())
    }

    fn ok(request: &Value) -> Reply {
        (200, json!({"jsonrpc":"2.0","id":request["id"],"result":{}}).to_string())
    }

    fn client(url: String) -> CarbideClient {
        CarbideClient::with_token_source(url, Arc::new(|| Ok("token".into()))).unwrap()
    }

    async fn answers(client: &CarbideClient, lines: &[String]) -> Vec<Value> {
        let input = lines.join("\n") + "\n";
        let mut output = Vec::new();
        tokio::time::timeout(
            Duration::from_secs(20),
            proxy(client, input.as_bytes(), &mut output),
        )
        .await
        .expect("the proxy must finish")
        .unwrap();
        String::from_utf8(output)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn call(id: impl Into<Value>, name: &str) -> String {
        json!({"jsonrpc":"2.0","id":id.into(),"method":"tools/call","params":{"name":name}})
            .to_string()
    }

    #[tokio::test]
    async fn an_absent_app_gives_an_error_for_each_request() {
        let client = client(unused_url());

        let mut answers = answers(&client, &[call(1, "a"), call("two", "b")]).await;

        answers.sort_by_key(|answer| answer["id"].to_string());
        let ids: Vec<_> = answers.iter().map(|answer| answer["id"].clone()).collect();
        assert_eq!(ids, [json!("two"), json!(1)]);
        for answer in answers {
            assert_eq!(answer["jsonrpc"], "2.0");
            assert_eq!(answer["error"]["code"], -32603);
            let message = answer["error"]["message"].as_str().unwrap();
            assert!(message.contains("Carbide is not running"), "{message}");
        }
    }

    #[tokio::test]
    async fn an_absent_app_gives_no_answer_to_a_notification() {
        let client = client(unused_url());
        let note = json!({"jsonrpc":"2.0","method":"notifications/initialized"}).to_string();

        assert!(answers(&client, &[note]).await.is_empty());
    }

    #[tokio::test]
    async fn a_line_that_is_no_request_gets_an_answer_when_the_app_is_absent() {
        let client = client(unused_url());

        let answers = answers(&client, &["{broken".into(), "[]".into()]).await;

        assert_eq!(answers.len(), 2);
        assert!(answers.iter().all(|answer| answer["id"].is_null()));
        assert!(answers.iter().all(|answer| answer["error"].is_object()));
    }

    #[tokio::test]
    async fn an_app_that_closes_during_a_call_gives_an_error() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            read_request(&mut stream);
        });

        let answers = answers(&client(url), &[call(7, "a")]).await;

        assert_eq!(answers[0]["id"], 7);
        assert!(answers[0]["error"].is_object());
    }

    #[tokio::test]
    async fn a_slow_call_does_not_hold_a_later_one() {
        let url = serve(|_, request| {
            if request["params"]["name"] == "slow" {
                std::thread::sleep(Duration::from_secs(1));
            }
            ok(request)
        });

        let answers = answers(&client(url), &[call(1, "slow"), call(2, "fast")]).await;

        let ids: Vec<_> = answers.iter().map(|answer| answer["id"].clone()).collect();
        assert_eq!(ids, [json!(2), json!(1)]);
    }

    #[tokio::test]
    async fn a_regenerated_token_is_read_again_and_the_call_succeeds() {
        let current = Arc::new(Mutex::new("old".to_string()));
        let source = current.clone();
        let client = CarbideClient::with_token_source(
            serve(|token, request| match token {
                "new" => ok(request),
                _ => (401, json!({"error":"Unauthorized"}).to_string()),
            }),
            Arc::new(move || Ok(source.lock().unwrap().clone())),
        )
        .unwrap();
        *current.lock().unwrap() = "new".into();

        for id in [1, 2] {
            let answers = answers(&client, &[call(id, "a")]).await;
            assert_eq!(answers, [json!({"jsonrpc":"2.0","id":id,"result":{}})]);
        }
    }

    #[tokio::test]
    async fn a_refused_token_gives_the_reason_of_the_app_after_one_retry() {
        let calls = Arc::new(Mutex::new(0));
        let seen = calls.clone();
        let url = serve(move |_, _| {
            *seen.lock().unwrap() += 1;
            (401, json!({"error":"The MCP server is off"}).to_string())
        });

        let answers = answers(&client(url), &[call(1, "a")]).await;

        assert_eq!(answers[0]["id"], 1);
        let message = answers[0]["error"]["message"].as_str().unwrap();
        assert!(message.contains("The MCP server is off"), "{message}");
        assert_eq!(*calls.lock().unwrap(), 2);
    }

    #[tokio::test]
    async fn an_empty_success_writes_no_line() {
        let url = serve(|_, _| (202, String::new()));
        let note = json!({"jsonrpc":"2.0","method":"notifications/initialized"}).to_string();

        assert!(answers(&client(url), &[note]).await.is_empty());
    }
}

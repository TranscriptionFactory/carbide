use crate::features::ai::stream::test_chat_model;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};

const UNSUPPORTED_LIMIT: &str = r#"{"error":{"message":"Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.","type":"invalid_request_error","param":"max_tokens","code":"unsupported_parameter"}}"#;

type Bodies = Arc<Mutex<Vec<serde_json::Value>>>;

fn read_body(connection: &TcpStream) -> serde_json::Value {
    let mut reader = BufReader::new(connection);
    let mut length = 0;
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        if line.trim().is_empty() {
            break;
        }
        if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            length = value.trim().parse().unwrap();
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).unwrap();
    serde_json::from_slice(&body).unwrap()
}

fn serve(answer: fn(&serde_json::Value) -> (&'static str, &'static str)) -> (String, Bodies) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/v1/chat/completions", listener.local_addr().unwrap());
    let bodies = Bodies::default();
    let seen = Arc::clone(&bodies);
    std::thread::spawn(move || {
        for connection in listener.incoming() {
            let mut connection = connection.unwrap();
            let body = read_body(&connection);
            let (status, text) = answer(&body);
            seen.lock().unwrap().push(body);
            write!(
                connection,
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
                text.len()
            )
            .unwrap();
        }
    });
    (url, bodies)
}

async fn test_model(url: &str) -> Result<String, String> {
    test_chat_model(url, serde_json::json!({ "model": "m", "messages": [] }), None).await
}

#[tokio::test]
async fn a_model_that_refuses_the_token_limit_passes_the_test() {
    let (url, bodies) = serve(|body| match body.get("max_tokens") {
        Some(_) => ("400 Bad Request", UNSUPPORTED_LIMIT),
        None => ("200 OK", "{}"),
    });

    assert_eq!(test_model(&url).await, Ok("OK".to_string()));
    let last = bodies.lock().unwrap().last().unwrap().clone();
    assert_eq!(last, serde_json::json!({ "model": "m", "messages": [] }));
}

#[tokio::test]
async fn a_model_that_accepts_the_token_limit_gets_one_short_request() {
    let (url, bodies) = serve(|_| ("200 OK", "{}"));

    assert_eq!(test_model(&url).await, Ok("OK".to_string()));
    let bodies = bodies.lock().unwrap();
    assert_eq!(bodies.len(), 1);
    assert_eq!(bodies[0]["max_tokens"], 8);
}

#[tokio::test]
async fn a_request_that_fails_without_the_limit_too_reports_its_own_error() {
    let (url, _) = serve(|body| match body.get("max_tokens") {
        Some(_) => ("400 Bad Request", UNSUPPORTED_LIMIT),
        None => ("400 Bad Request", "unknown model m"),
    });

    assert_eq!(
        test_model(&url).await,
        Err("AI server returned 400 Bad Request: unknown model m".to_string())
    );
}

#[tokio::test]
async fn a_refused_key_is_not_tried_again() {
    let (url, bodies) = serve(|_| ("401 Unauthorized", "bad key"));

    assert_eq!(
        test_model(&url).await,
        Err("AI server returned 401 Unauthorized: bad key".to_string())
    );
    assert_eq!(bodies.lock().unwrap().len(), 1);
}

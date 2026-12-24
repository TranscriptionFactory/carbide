use carbide::features::external_mcp::{ExternalMcpConfig, ExternalMcpState, ExternalMcpStatus};
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

fn mock_mcp_config() -> ExternalMcpConfig {
    // A Python one-liner that acts as a minimal MCP server:
    // reads JSON-RPC lines from stdin, responds to requests (has "id"),
    // ignores notifications (no "id").
    ExternalMcpConfig {
        binary: "python3".to_string(),
        args: vec![
            "-c".to_string(),
            r#"
import sys, json
while True:
    line = sys.stdin.readline()
    if not line:
        break
    msg = json.loads(line)
    if "id" not in msg:
        continue
    method = msg.get("method", "")
    if method == "initialize":
        resp = {"jsonrpc":"2.0","id":msg["id"],"result":{"protocolVersion":"2024-11-05","serverInfo":{"name":"mock"},"capabilities":{}}}
    elif method == "tools/list":
        resp = {"jsonrpc":"2.0","id":msg["id"],"result":{"tools":[{"name":"test_tool","description":"A test tool","inputSchema":{"type":"object"}}]}}
    elif method == "tools/call":
        resp = {"jsonrpc":"2.0","id":msg["id"],"result":{"content":[{"type":"text","text":"ok"}]}}
    else:
        resp = {"jsonrpc":"2.0","id":msg["id"],"result":{}}
    sys.stdout.write(json.dumps(resp) + "\n")
    sys.stdout.flush()
"#
            .to_string(),
        ],
        env_vars: vec![],
        working_dir: None,
        request_timeout_ms: 10_000,
        init_timeout_ms: 10_000,
    }
}

#[tokio::test]
async fn status_returns_stopped_for_unknown_server() {
    let state = ExternalMcpState::default();
    let status = state.status("nonexistent").await;
    match status {
        carbide::features::external_mcp::ExternalMcpStatus::Stopped => {}
        other => panic!("Expected Stopped, got {:?}", other),
    }
}

#[tokio::test]
async fn start_stop_lifecycle() {
    let state = ExternalMcpState::default();

    state
        .start("test-server".to_string(), mock_mcp_config())
        .await
        .expect("start should succeed");

    let status = state.status("test-server").await;
    match status {
        carbide::features::external_mcp::ExternalMcpStatus::Running { tool_count } => {
            assert_eq!(tool_count, 1, "mock provides 1 tool");
        }
        other => panic!("Expected Running, got {:?}", other),
    }

    state
        .stop("test-server")
        .await
        .expect("stop should succeed");

    let status = state.status("test-server").await;
    match status {
        carbide::features::external_mcp::ExternalMcpStatus::Stopped => {}
        other => panic!("Expected Stopped after stop, got {:?}", other),
    }
}

#[tokio::test]
async fn start_duplicate_returns_already_running() {
    let state = ExternalMcpState::default();

    state
        .start("dup-server".to_string(), mock_mcp_config())
        .await
        .expect("first start should succeed");

    let err = state
        .start("dup-server".to_string(), mock_mcp_config())
        .await
        .expect_err("second start should fail");

    assert!(
        format!("{}", err).contains("already running"),
        "Expected AlreadyRunning error, got: {}",
        err
    );

    // Cleanup
    state.stop("dup-server").await.expect("cleanup stop");
}

#[tokio::test]
async fn stop_unknown_server_returns_not_found() {
    let state = ExternalMcpState::default();

    let err = state
        .stop("does-not-exist")
        .await
        .expect_err("stop unknown should fail");

    assert!(
        format!("{}", err).contains("not found"),
        "Expected ServerNotFound, got: {}",
        err
    );
}

#[tokio::test]
async fn call_tool_on_running_server() {
    let state = ExternalMcpState::default();

    state
        .start("tool-server".to_string(), mock_mcp_config())
        .await
        .expect("start should succeed");

    let result = state
        .call_tool("tool-server", "test_tool", serde_json::json!({"input": "hello"}))
        .await
        .expect("call_tool should succeed");

    assert!(result.get("content").is_some(), "Expected content in response");

    state.stop("tool-server").await.expect("cleanup stop");
}

#[tokio::test]
async fn shutdown_stops_all_servers() {
    let state = ExternalMcpState::default();

    state
        .start("srv-a".to_string(), mock_mcp_config())
        .await
        .expect("start a");
    state
        .start("srv-b".to_string(), mock_mcp_config())
        .await
        .expect("start b");

    state.shutdown().await;

    match state.status("srv-a").await {
        carbide::features::external_mcp::ExternalMcpStatus::Stopped => {}
        other => panic!("Expected Stopped after shutdown, got {:?}", other),
    }
    match state.status("srv-b").await {
        carbide::features::external_mcp::ExternalMcpStatus::Stopped => {}
        other => panic!("Expected Stopped after shutdown, got {:?}", other),
    }
}

#[tokio::test]
async fn start_fails_with_invalid_binary() {
    let state = ExternalMcpState::default();
    let config = ExternalMcpConfig {
        binary: "/nonexistent/binary/path".to_string(),
        args: vec![],
        env_vars: vec![],
        working_dir: None,
        request_timeout_ms: 5_000,
        init_timeout_ms: 5_000,
    };

    let err = state
        .start("bad-server".to_string(), config)
        .await
        .expect_err("start with bad binary should fail");

    assert!(
        format!("{}", err).contains("spawn failed"),
        "Expected ProcessSpawnFailed, got: {}",
        err
    );
}

/// Answers each request in its own thread. `slow` takes 30 s. `CHILD_PID_FILE`
/// receives the process id. The process ignores the end of stdin, as a server
/// behind a wrapper does.
const SLOW_SERVER: &str = r#"
import sys, json, os, threading, time
pid_file = os.environ.get("CHILD_PID_FILE")
if pid_file:
    with open(pid_file + ".tmp", "w") as f:
        f.write(str(os.getpid()))
    os.rename(pid_file + ".tmp", pid_file)
lock = threading.Lock()
def answer(msg):
    method = msg.get("method")
    result = {}
    if method == "initialize":
        time.sleep(float(os.environ.get("INIT_DELAY", "0")))
    if method == "tools/list":
        result = {"tools": [{"name": "slow"}, {"name": "fast"}]}
    if method == "tools/call":
        if msg["params"]["name"] == "slow":
            time.sleep(30)
        result = {"content": []}
    reply = {"jsonrpc": "2.0", "id": msg["id"], "result": result}
    if method == "initialize" and os.environ.get("INIT_FAILS"):
        reply = {"jsonrpc": "2.0", "id": msg["id"], "error": {"code": 1, "message": "no licence"}}
    with lock:
        sys.stdout.write(json.dumps(reply) + "\n")
        sys.stdout.flush()
for line in sys.stdin:
    msg = json.loads(line)
    if "id" in msg:
        threading.Thread(target=answer, args=(msg,), daemon=True).start()
time.sleep(60)
"#;

const WRAPPER: &str = r#"
import subprocess, sys
subprocess.Popen([sys.executable, "-c", sys.argv[1]]).wait()
"#;

const EXITING_WRAPPER: &str = r#"
import subprocess, sys, time
subprocess.Popen([sys.executable, "-c", sys.argv[1]])
time.sleep(2)
"#;

fn python_config(args: Vec<&str>, env: Vec<(&str, String)>) -> ExternalMcpConfig {
    let mut full_args = vec!["-c".to_string()];
    full_args.extend(args.into_iter().map(String::from));
    ExternalMcpConfig {
        binary: "python3".to_string(),
        args: full_args,
        env_vars: env.into_iter().map(|(k, v)| (k.to_string(), v)).collect(),
        working_dir: None,
        request_timeout_ms: 25_000,
        init_timeout_ms: 15_000,
    }
}

async fn within<T>(seconds: u64, what: &str, future: impl Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(seconds), future)
        .await
        .unwrap_or_else(|_| panic!("{what} did not finish within {seconds} s"))
}

fn spawn_slow_call(
    state: &Arc<ExternalMcpState>,
    server_id: &'static str,
) -> tokio::task::JoinHandle<Result<serde_json::Value, String>> {
    let state = state.clone();
    tokio::spawn(async move {
        state
            .call_tool(server_id, "slow", serde_json::json!({}))
            .await
            .map_err(|e| e.to_string())
    })
}

async fn started_with_slow_call(
    server_id: &'static str,
) -> (
    Arc<ExternalMcpState>,
    tokio::task::JoinHandle<Result<serde_json::Value, String>>,
) {
    let state = Arc::new(ExternalMcpState::default());
    state
        .start(server_id.into(), python_config(vec![SLOW_SERVER], vec![]))
        .await
        .expect("start");
    let call = spawn_slow_call(&state, server_id);
    tokio::time::sleep(Duration::from_millis(300)).await;
    (state, call)
}

#[tokio::test]
async fn a_slow_tool_blocks_no_other_server_and_no_status() {
    let (state, call) = started_with_slow_call("a").await;

    within(10, "the start of b", async {
        state
            .start("b".into(), python_config(vec![SLOW_SERVER], vec![]))
            .await
            .expect("start b");
    })
    .await;
    let status = within(2, "the status of a", state.status("a")).await;
    assert!(matches!(status, ExternalMcpStatus::Running { tool_count: 2 }));
    within(5, "a call to b", state.call_tool("b", "fast", serde_json::json!({})))
        .await
        .expect("fast call");
    assert!(!call.is_finished());

    within(10, "shutdown", state.shutdown()).await;
}

#[tokio::test]
async fn stop_during_a_slow_call_ends_the_call_with_an_error() {
    let (state, call) = started_with_slow_call("a").await;

    within(5, "stop", state.stop("a")).await.expect("stop");

    let result = within(2, "the open call", call).await.unwrap();
    assert!(result.unwrap_err().contains("exited"));
}

#[tokio::test]
async fn shutdown_does_not_wait_for_a_slow_call() {
    let (state, call) = started_with_slow_call("a").await;

    within(5, "shutdown", state.shutdown()).await;

    assert!(within(2, "the open call", call).await.unwrap().is_err());
}

#[tokio::test]
async fn a_slow_start_blocks_no_other_server_and_can_be_stopped() {
    let state = Arc::new(ExternalMcpState::default());
    let starting = {
        let state = state.clone();
        let config = python_config(vec![SLOW_SERVER], vec![("INIT_DELAY", "12".into())]);
        tokio::spawn(async move { state.start("slow".into(), config).await })
    };
    tokio::time::sleep(Duration::from_millis(300)).await;

    let status = within(2, "the status", state.status("slow")).await;
    assert!(matches!(status, ExternalMcpStatus::Starting));
    let duplicate = within(2, "a second start", state.start("slow".into(), mock_mcp_config())).await;
    assert!(duplicate.unwrap_err().to_string().contains("already running"));
    within(5, "another server", state.start("b".into(), mock_mcp_config()))
        .await
        .expect("start b");

    within(5, "stop", state.stop("slow")).await.expect("stop");
    assert!(within(2, "the start", starting).await.unwrap().is_err());
    assert!(matches!(state.status("slow").await, ExternalMcpStatus::Stopped));
    state.shutdown().await;
}

#[cfg(unix)]
mod process_tree {
    use super::*;
    use std::path::Path;

    async fn read_pid(path: &Path) -> String {
        within(10, "the pid file", async {
            loop {
                if let Ok(pid) = std::fs::read_to_string(path) {
                    return pid;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
    }

    fn is_running(pid: &str) -> bool {
        let output = std::process::Command::new("ps")
            .args(["-o", "stat=", "-p", pid])
            .output()
            .expect("ps");
        let state = String::from_utf8_lossy(&output.stdout).trim().to_string();
        !state.is_empty() && !state.starts_with('Z')
    }

    async fn assert_ends(pid: &str) {
        for _ in 0..100 {
            if !is_running(pid) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let _ = std::process::Command::new("kill").args(["-KILL", pid]).status();
        panic!("the server behind the wrapper still runs");
    }

    fn wrapped(wrapper: &str, pid_file: &Path, extra: Vec<(&str, String)>) -> ExternalMcpConfig {
        let mut env = vec![("CHILD_PID_FILE", pid_file.display().to_string())];
        env.extend(extra);
        python_config(vec![wrapper, SLOW_SERVER], env)
    }

    #[tokio::test]
    async fn stop_ends_the_server_behind_a_wrapper() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("pid");
        let state = ExternalMcpState::default();
        state
            .start("w".into(), wrapped(WRAPPER, &pid_file, vec![]))
            .await
            .expect("start");
        let pid = read_pid(&pid_file).await;

        let stopped = tokio::time::timeout(Duration::from_secs(5), state.stop("w")).await;

        assert_ends(&pid).await;
        stopped.expect("stop must finish within 5 s").expect("stop");
    }

    /// The runtime of the test has one thread, so each timer that fires wakes it.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn an_idle_server_wakes_the_app_only_a_few_times() {
        fn wakeups() -> u64 {
            let status = std::fs::read_to_string("/proc/thread-self/status").unwrap();
            let count = status
                .lines()
                .find_map(|line| line.strip_prefix("voluntary_ctxt_switches:"))
                .expect("the count of context switches");
            count.trim().parse().unwrap()
        }
        let state = ExternalMcpState::default();
        state.start("idle".into(), mock_mcp_config()).await.expect("start");
        let before = wakeups();

        tokio::time::sleep(Duration::from_secs(4)).await;

        let count = wakeups() - before;
        state.stop("idle").await.expect("stop");
        assert!(count < 30, "{count} wakeups in 4 s");
    }

    #[tokio::test]
    async fn a_failed_start_ends_the_server_behind_a_wrapper() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("pid");
        let state = ExternalMcpState::default();
        let config = wrapped(WRAPPER, &pid_file, vec![("INIT_FAILS", "1".into())]);

        let error = state.start("w".into(), config).await.expect_err("must fail");

        assert!(error.to_string().contains("no licence"));
        assert_ends(&read_pid(&pid_file).await).await;
        assert!(matches!(state.status("w").await, ExternalMcpStatus::Stopped));
    }

    #[tokio::test]
    async fn a_wrapper_that_exits_ends_its_server_and_the_open_call() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("pid");
        let state = Arc::new(ExternalMcpState::default());
        state
            .start("w".into(), wrapped(EXITING_WRAPPER, &pid_file, vec![]))
            .await
            .expect("start");
        let pid = read_pid(&pid_file).await;
        let call = spawn_slow_call(&state, "w");

        let result = tokio::time::timeout(Duration::from_secs(8), call).await;

        assert_ends(&pid).await;
        let error = result.expect("the call must end").unwrap().unwrap_err();
        assert!(error.contains("exited"), "{error}");
        assert!(matches!(
            state.status("w").await,
            ExternalMcpStatus::Error { .. }
        ));
    }
}

/// Sends its own messages before each reply, as the MCP specification permits.
/// Each of its requests has the id of the open client request, or a string id.
/// The result of `tools/call` holds the replies and the notifications that the
/// server received.
const TALKATIVE_SERVER: &str = r#"
import sys, json
received = []
def send(msg):
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", **msg}) + "\n")
    sys.stdout.flush()
def ask(id, method):
    send({"id": id, "method": method})
    received.append(json.loads(sys.stdin.readline()))
for line in sys.stdin:
    msg = json.loads(line)
    if "id" not in msg:
        received.append(msg)
        continue
    send({"method": "notifications/message", "params": {"level": "info", "data": "busy"}})
    ask(msg["id"], "ping")
    ask("roots-1", "roots/list")
    result = {}
    if msg["method"] == "tools/list":
        result = {"tools": [{"name": "report"}]}
    if msg["method"] == "tools/call":
        if msg["params"]["name"] == "hang":
            continue
        result = {"received": received}
    send({"id": msg["id"], "result": result})
    received = []
"#;

async fn started_talkative_server(request_timeout_ms: u64) -> ExternalMcpState {
    let state = ExternalMcpState::default();
    let mut config = python_config(vec![TALKATIVE_SERVER], vec![]);
    config.request_timeout_ms = request_timeout_ms;
    within(20, "the start", state.start("talk".into(), config))
        .await
        .expect("start");
    state
}

#[tokio::test]
async fn messages_of_the_server_do_not_count_as_replies_at_the_start() {
    let state = started_talkative_server(5_000).await;

    assert!(matches!(
        state.status("talk").await,
        ExternalMcpStatus::Running { tool_count: 1 }
    ));
    state.stop("talk").await.expect("stop");
}

#[tokio::test]
async fn a_server_request_gets_a_reply_and_does_not_end_the_open_call() {
    let state = started_talkative_server(5_000).await;

    let result = within(
        10,
        "the call",
        state.call_tool("talk", "report", serde_json::json!({})),
    )
    .await
    .expect("call");

    let replies: Vec<_> = result["received"]
        .as_array()
        .unwrap_or_else(|| panic!("the call returned {result}"))
        .iter()
        .filter(|message| message.get("method").is_none())
        .collect();
    assert_eq!(replies.len(), 2, "{replies:?}");
    assert!(replies[0]["id"].is_i64());
    assert_eq!(replies[0]["result"], serde_json::json!({}));
    assert_eq!(replies[1]["id"], "roots-1");
    assert_eq!(replies[1]["error"]["code"], -32601);
    state.stop("talk").await.expect("stop");
}

#[tokio::test]
async fn a_call_that_times_out_is_cancelled_at_the_server() {
    let state = started_talkative_server(1_000).await;

    let error = state
        .call_tool("talk", "hang", serde_json::json!({}))
        .await
        .expect_err("the call must time out");
    assert!(error.to_string().contains("timed out"), "{error}");

    let result = within(
        10,
        "the next call",
        state.call_tool("talk", "report", serde_json::json!({})),
    )
    .await
    .expect("the next call");
    let cancel = result["received"]
        .as_array()
        .unwrap_or_else(|| panic!("the call returned {result}"))
        .iter()
        .find(|message| message["method"] == "notifications/cancelled")
        .unwrap_or_else(|| panic!("no cancel in {result}"));
    assert!(cancel["params"]["requestId"].is_i64(), "{cancel}");
    state.stop("talk").await.expect("stop");
}

#[tokio::test]
async fn notifications_do_not_extend_the_init_limit() {
    const NEVER_READY: &str = r#"
import sys, json, time
while True:
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/message"}) + "\n")
    sys.stdout.flush()
    time.sleep(0.1)
"#;
    let state = ExternalMcpState::default();
    let mut config = python_config(vec![NEVER_READY], vec![]);
    config.init_timeout_ms = 1_500;

    let error = within(10, "the start", state.start("never".into(), config))
        .await
        .expect_err("the start must fail");

    assert!(error.to_string().contains("timed out"), "{error}");
}

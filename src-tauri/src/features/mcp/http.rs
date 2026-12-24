use axum::extract::{Request, State};
use axum::http::{header::ORIGIN, HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use futures_util::stream;
use rand::RngCore;
use serde::Serialize;
use serde_json::Value;
use specta::Type;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tower_http::cors::{AllowOrigin, CorsLayer};

use crate::features::ai::agent_stream::ToolSelector;
use crate::features::ai::permissions::SessionPolicy;
use crate::features::mcp::auth::{self, GlobalToken, ScopedTokenTable, TokenScope};
use crate::features::canvas::watched_board::WatchedBoard;
use crate::features::mcp::{cli_routes, tools::canvas};
use crate::features::mcp::router::{named_other_vault, McpRouter};
use crate::features::vault::link_approval;
use crate::features::settings::service::{load_settings, SettingsStore};
use crate::features::mcp::types::{
    method, JsonRpcError, JsonRpcRequest, JsonRpcResponse, ToolResult, INVALID_REQUEST, PARSE_ERROR,
};
use crate::shared::blocking::blocking;

pub const DEFAULT_PORT: u16 = 3457;

const MCP_ENABLED_KEY: &str = "mcp_enabled";
const MCP_OFF_MESSAGE: &str =
    "The Carbide MCP server is off. Turn on \"Enable MCP Server\" in Carbide Settings.";

/// MCP clients give up on a call with no first byte after 60 s, so the answer to
/// a slower question would be lost.
const RAG_ANSWER_LIMIT: Duration = Duration::from_secs(50);

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HttpServerInfo {
    pub port: u16,
    pub running: bool,
    pub error: Option<String>,
}

#[derive(Clone)]
#[allow(dead_code)]
pub struct HttpAppState {
    app: AppHandle,
    global_token: Arc<GlobalToken>,
    scoped_tokens: Arc<ScopedTokenTable>,
}

impl HttpAppState {
    pub fn new(
        app: AppHandle,
        global_token: Arc<GlobalToken>,
        scoped_tokens: Arc<ScopedTokenTable>,
    ) -> Self {
        Self {
            app,
            global_token,
            scoped_tokens,
        }
    }

    pub fn app(&self) -> &AppHandle {
        &self.app
    }
}

fn is_local_origin(origin: &str) -> bool {
    let Ok(url) = url::Url::parse(origin) else {
        return false;
    };
    match url.scheme() {
        "tauri" => true,
        "http" | "https" => matches!(url.host_str(), Some("localhost" | "127.0.0.1")),
        _ => false,
    }
}

fn cors_layer() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(|origin, _| {
            origin.to_str().is_ok_and(is_local_origin)
        }))
        .allow_methods([
            axum::http::Method::GET,
            axum::http::Method::POST,
            axum::http::Method::OPTIONS,
        ])
        .allow_headers([
            axum::http::header::CONTENT_TYPE,
            axum::http::header::AUTHORIZATION,
            axum::http::header::ACCEPT,
        ])
}

/// The global token from `~/.carbide/mcp-token` grants everything — terminal
/// handoff and the CLI depend on it, and both run under the user's own hands
/// with no session to flip — while a scoped token resolves to whatever scope
/// and live policy its agent run was minted with.
pub(crate) fn resolve_request_scope(
    provided: Option<&str>,
    global_token: &str,
    scoped_tokens: &ScopedTokenTable,
) -> Option<TokenScope> {
    let provided = provided?;
    if auth::verify_token(provided, global_token) {
        return Some(TokenScope {
            selector: ToolSelector::Full,
            policy: GLOBAL_TOKEN_POLICY.clone(),
            vault_id: None,
        });
    }
    scoped_tokens.lookup(provided)
}

/// One policy for the global token, not one per request: there is no session
/// behind it to flip, so its answer is the same every time.
static GLOBAL_TOKEN_POLICY: LazyLock<Arc<SessionPolicy>> =
    LazyLock::new(|| Arc::new(SessionPolicy::always_on()));

#[derive(Clone)]
enum McpAccess {
    Session(TokenScope),
    Board(WatchedBoard, String),
}

async fn auth_middleware(
    State((global, scoped, board)): State<(Arc<GlobalToken>, Arc<ScopedTokenTable>, WatchedBoard)>,
    mut request: Request,
    next: Next,
) -> axum::response::Response {
    let token = extract_bearer_token(request.headers());
    let access = resolve_request_scope(token, &global.current(), &scoped)
        .map(McpAccess::Session)
        .or_else(|| {
            let token = token?;
            board
                .allows(token)
                .then(|| McpAccess::Board(board, token.into()))
        });
    match access {
        Some(access) => {
            request.extensions_mut().insert(access);
            next.run(request).await
        }
        None => (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "Unauthorized"})),
        )
            .into_response(),
    }
}

/// Answers "is the MCP setting on" at the time of the request. The settings file
/// is the one source, so no start order of the app can leave access open.
type McpSetting = Arc<dyn Fn() -> bool + Send + Sync>;

/// The setting is on by default. A file that cannot be read means off.
fn mcp_enabled_in(settings: Result<SettingsStore, String>) -> bool {
    match settings {
        Ok(store) => store
            .settings
            .get(MCP_ENABLED_KEY)
            .is_none_or(|value| value == true),
        Err(error) => {
            log::error!("MCP access refused, settings are not readable: {}", error);
            false
        }
    }
}

fn app_vault_links(app: AppHandle) -> cli_routes::VaultRefusal {
    Arc::new(move |vault_id| link_approval::refusal_for_vault(&app, vault_id))
}

fn app_mcp_setting(app: AppHandle) -> McpSetting {
    Arc::new(move || mcp_enabled_in(load_settings(&app)))
}

async fn mcp_setting_is_on(setting: McpSetting) -> bool {
    blocking("mcp_setting", move || Ok(setting()))
        .await
        .unwrap_or(false)
}

/// Refuses the global token while the setting is off. Session and board tokens
/// are grants that the user made in the app, so they pass.
async fn mcp_setting_middleware(
    State((global, setting)): State<(Arc<GlobalToken>, McpSetting)>,
    request: Request,
    next: Next,
) -> axum::response::Response {
    let is_global = check_auth(request.headers(), &global.current()).is_ok();
    if is_global && !mcp_setting_is_on(setting).await {
        return cli_routes::json_err(StatusCode::UNAUTHORIZED, MCP_OFF_MESSAGE);
    }
    next.run(request).await
}

/// A browser sends the origin of the page with each POST, and a client that is no
/// browser sends none. So a page of a different site gets no answer, also when a
/// DNS change points its host name at this computer.
async fn origin_middleware(request: Request, next: Next) -> axum::response::Response {
    let is_foreign = request
        .headers()
        .get(ORIGIN)
        .is_some_and(|origin| !origin.to_str().is_ok_and(is_local_origin));
    if is_foreign {
        return cli_routes::json_err(
            StatusCode::FORBIDDEN,
            "Carbide refuses MCP requests from web pages that are not local.",
        );
    }
    next.run(request).await
}

/// Runs the handlers on a blocking thread: they read files, databases and git
/// synchronously, and the async runtime also serves the commands of the webview.
async fn blocking_thread_middleware(request: Request, next: Next) -> axum::response::Response {
    let runtime = tokio::runtime::Handle::current();
    blocking("mcp_http_request", move || {
        Ok(runtime.block_on(next.run(request)))
    })
    .await
    .unwrap_or_else(|error| cli_routes::json_err(StatusCode::INTERNAL_SERVER_ERROR, error))
}

fn new_session_id() -> String {
    let mut bytes = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

fn protected_routes(
    global_token: Arc<GlobalToken>,
    scoped_tokens: Arc<ScopedTokenTable>,
    board: WatchedBoard,
    mcp_setting: McpSetting,
    mcp: Router,
    cli: Router,
) -> Router {
    let blocking_thread = middleware::from_fn(blocking_thread_middleware);
    let refuse_when_off =
        middleware::from_fn_with_state((global_token.clone(), mcp_setting), mcp_setting_middleware);
    let cli = cli.layer(blocking_thread.clone()).layer(middleware::from_fn_with_state(
        global_token.clone(),
        |State(token): State<Arc<GlobalToken>>, request: Request, next: Next| async move {
            match check_auth(request.headers(), &token.current()) {
                Ok(()) => next.run(request).await,
                Err(status) => status.into_response(),
            }
        },
    ));
    mcp.layer(blocking_thread)
        .layer(middleware::from_fn_with_state(
            (global_token, scoped_tokens, board),
            auth_middleware,
        ))
        .layer(refuse_when_off)
        .layer(middleware::from_fn(origin_middleware))
    .nest("/cli", cli)
}

pub fn build_router(state: HttpAppState) -> Router {
    let state = Arc::new(state);
    let app = state.app().clone();
    let routes = protected_routes(
        state.global_token.clone(),
        state.scoped_tokens.clone(),
        state.app().state::<WatchedBoard>().inner().clone(),
        app_mcp_setting(state.app().clone()),
        mcp_routes(Some(state.app().clone())),
        cli_routes::refuse_vault_links(cli_routes::cli_router().with_state(state), app_vault_links(app)),
    );
    Router::new()
        .route("/health", get(health_handler))
        .merge(routes)
        .layer(cors_layer())
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    version: &'static str,
}

async fn health_handler() -> impl IntoResponse {
    Json(HealthResponse {
        status: "ok",
        version: env!("CARGO_PKG_VERSION"),
    })
}

fn wants_sse(headers: &HeaderMap) -> bool {
    headers
        .get(axum::http::header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.contains("text/event-stream"))
        .unwrap_or(false)
}

fn sse_response(response: JsonRpcResponse) -> impl IntoResponse {
    let data = serde_json::to_string(&response).unwrap_or_default();
    let event = Event::default().event("message").data(data);
    Sse::new(stream::once(async move {
        Ok::<_, std::convert::Infallible>(event)
    }))
    .keep_alive(KeepAlive::default())
}

/// A surface that narrows its catalog gets a narrowed `tools/list`; consent
/// never narrows it. A harness reads the catalog once at session start, so
/// filtering on consent could not widen when the user turns auto-approve on
/// mid-conversation — the tool would stay invisible for the rest of the
/// session. Advertising it and refusing the call at dispatch is what makes the
/// toggle live, and it lets the model report a blocked call instead of
/// silently lacking the capability.
fn filter_tools_response(mut response: JsonRpcResponse, selector: &ToolSelector) -> JsonRpcResponse {
    if let Some(tools) = response
        .result
        .as_mut()
        .and_then(|result| result.get_mut("tools"))
        .and_then(|tools| tools.as_array_mut())
    {
        tools.retain(|tool| {
            let name = tool.get("name").and_then(|n| n.as_str()).unwrap_or_default();
            auth::selector_allows(selector, name)
        });
    }
    response
}

/// The tool catalog is a pure function of the compiled-in tool modules, so the
/// mutability every scoped call has to check is resolved once rather than
/// rebuilt per request.
static TOOL_MUTABILITY: LazyLock<HashMap<String, bool>> = LazyLock::new(|| {
    McpRouter::new()
        .tool_definitions_public()
        .into_iter()
        .map(|def| (def.name, def.mutating))
        .collect()
});

/// `None` when the call may proceed. Tools the router does not know fall
/// through so it can report them as unknown rather than as blocked.
///
/// Two independent questions, in order: does this surface offer the tool at
/// all, and did the user consent to a change or to a call that leaves the vault
/// of the session. A ticket answers the second for a call that the user approved
/// with these arguments in the harness's permission prompt.
fn refuse_out_of_scope_call(
    request: &JsonRpcRequest,
    scope: &TokenScope,
) -> Option<JsonRpcResponse> {
    let params = request.params.as_ref()?;
    let name = params.get("name")?.as_str()?;
    let arguments = params.get("arguments");
    let mutating = *TOOL_MUTABILITY.get(name)?;

    if !auth::selector_allows(&scope.selector, name) {
        return Some(refusal(
            request,
            format!("Tool `{name}` is not available on this surface"),
        ));
    }

    let other_vault = scope
        .vault_id
        .as_deref()
        .and_then(|session_vault| named_other_vault(session_vault, arguments));
    let needs_consent = mutating || other_vault.is_some();
    if !needs_consent
        || scope.policy.auto_approve()
        || scope.policy.consume_ticket(name, arguments, other_vault.is_some())
    {
        return None;
    }

    let message = match other_vault {
        Some(vault) => format!(
            "Tool `{name}` was not executed. The call names the vault `{vault}`, which is not the \
vault of this session, auto-approve is off, and the user did not approve this call with these \
arguments. Call the tool again without `vault_id`."
        ),
        None => format!(
            "Tool `{name}` writes to the vault, auto-approve is off for this session, and the user \
did not approve this call with these arguments. Ask the user to turn on Auto-approve, or use a \
read-only tool."
        ),
    };
    Some(refusal(request, message))
}

fn refusal(request: &JsonRpcRequest, message: String) -> JsonRpcResponse {
    JsonRpcResponse::success(
        request.id.clone(),
        serde_json::to_value(ToolResult::error(message)).unwrap_or_default(),
    )
}

pub(crate) fn handle_scoped_request(
    router: &mut McpRouter,
    request: &JsonRpcRequest,
    scope: &TokenScope,
) -> Option<JsonRpcResponse> {
    if request.method == method::TOOLS_CALL {
        if let Some(refusal) = refuse_out_of_scope_call(request, scope) {
            return Some(refusal);
        }
    }

    router.set_session_vault(scope.vault_id.clone(), scope.policy.clone());
    let response = router.handle_request(request)?;

    if request.method == method::TOOLS_LIST {
        return Some(filter_tools_response(response, &scope.selector));
    }
    Some(response)
}

fn mcp_routes(app: Option<AppHandle>) -> Router {
    Router::new()
        .route("/mcp", post(mcp_post_handler))
        .with_state(app)
}

/// `None` for a reply: Carbide sends no request to a client, so no call waits
/// for it.
fn read_message(body: &str) -> Result<Option<JsonRpcRequest>, JsonRpcResponse> {
    let error = |id, code, message| {
        JsonRpcResponse::error(id, JsonRpcError { code, message, data: None })
    };
    let message: Value = serde_json::from_str(body)
        .map_err(|e| error(None, PARSE_ERROR, format!("Parse error: {e}")))?;
    let is_reply = message.get("method").is_none()
        && (message.get("result").is_some() || message.get("error").is_some());
    if is_reply {
        return Ok(None);
    }
    if message.is_array() {
        return Err(error(
            None,
            INVALID_REQUEST,
            "Carbide does not accept a JSON-RPC batch. Send each request in its own message.".into(),
        ));
    }
    let id = message
        .get("id")
        .and_then(|id| serde_json::from_value(id.clone()).ok());
    serde_json::from_value(message)
        .map(Some)
        .map_err(|e| error(id, INVALID_REQUEST, format!("Invalid request: {e}")))
}

async fn mcp_post_handler(
    State(app): State<Option<AppHandle>>,
    Extension(access): Extension<McpAccess>,
    headers: HeaderMap,
    body: String,
) -> impl IntoResponse {
    let request = match read_message(&body) {
        Ok(Some(request)) => request,
        Ok(None) => return StatusCode::ACCEPTED.into_response(),
        Err(error) => return Json(error).into_response(),
    };

    let is_initialize = request.method == "initialize";
    let scope = match access {
        McpAccess::Board(board, token) => {
            return match canvas::handle(board, token, &request).await {
                Some(response) => Json(response).into_response(),
                None => StatusCode::ACCEPTED.into_response(),
            };
        }
        McpAccess::Session(scope) => scope,
    };
    let mut router = app.map(McpRouter::with_app).unwrap_or_else(McpRouter::new);
    router.set_rag_answer_limit(RAG_ANSWER_LIMIT);
    match handle_scoped_request(&mut router, &request, &scope) {
        None => StatusCode::ACCEPTED.into_response(),
        Some(resp) if wants_sse(&headers) => {
            let mut response = sse_response(resp).into_response();
            if is_initialize {
                response
                    .headers_mut()
                    .insert("Mcp-Session-Id", new_session_id().parse().unwrap());
            }
            response
        }
        Some(resp) => {
            let mut response = (StatusCode::OK, Json(resp)).into_response();
            if is_initialize {
                response
                    .headers_mut()
                    .insert("Mcp-Session-Id", new_session_id().parse().unwrap());
            }
            response
        }
    }
}

pub fn extract_bearer_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
}

pub fn check_auth(headers: &HeaderMap, expected_token: &str) -> Result<(), StatusCode> {
    let provided = extract_bearer_token(headers).ok_or(StatusCode::UNAUTHORIZED)?;
    if auth::verify_token(provided, expected_token) {
        Ok(())
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

async fn serve(listener: TcpListener, router: Router, mut shutdown_rx: watch::Receiver<bool>) {
    let result = axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            let _ = shutdown_rx.wait_for(|v| *v).await;
            log::info!("HTTP server shutting down");
        })
        .await;
    match result {
        Ok(()) => log::info!("HTTP server stopped"),
        Err(e) => log::error!("HTTP server error: {}", e),
    }
}

const SHUTDOWN_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

async fn shutdown_task(mut handle: tokio::task::JoinHandle<()>) {
    if tokio::time::timeout(SHUTDOWN_GRACE, &mut handle)
        .await
        .is_err()
    {
        log::warn!("HTTP server graceful shutdown timed out; aborting task to release the port");
        handle.abort();
        let _ = handle.await;
    }
}

#[derive(Default)]
struct ServerInner {
    shutdown_tx: Option<watch::Sender<bool>>,
    task_handle: Option<tokio::task::JoinHandle<()>>,
    error: Option<String>,
}

impl ServerInner {
    fn is_running(&self) -> bool {
        self.task_handle.as_ref().is_some_and(|t| !t.is_finished())
    }
}

#[derive(Clone)]
pub struct HttpServerState {
    inner: Arc<tokio::sync::Mutex<ServerInner>>,
    port: u16,
    global_token: Arc<GlobalToken>,
    scoped_tokens: Arc<ScopedTokenTable>,
}

impl Default for HttpServerState {
    fn default() -> Self {
        Self {
            inner: Arc::default(),
            port: DEFAULT_PORT,
            global_token: Arc::new(GlobalToken::new(auth::dirs_config_path())),
            scoped_tokens: Arc::new(ScopedTokenTable::default()),
        }
    }
}

impl HttpServerState {
    /// The table is held here rather than in `HttpAppState` so scoped tokens
    /// survive a server restart and stay reachable from the `AppHandle` that
    /// agent runs mint against.
    pub fn mint_scoped_token(
        &self,
        selector: ToolSelector,
        policy: Arc<SessionPolicy>,
        vault_id: Option<String>,
    ) -> String {
        self.scoped_tokens
            .mint_scoped_token(selector, policy, vault_id)
    }

    pub fn revoke_scoped_token(&self, token: &str) {
        self.scoped_tokens.revoke(token);
    }

    pub fn regenerate_global_token(&self) -> Result<String, String> {
        self.global_token.regenerate()
    }

    pub async fn start(&self, app: AppHandle) -> Result<HttpServerInfo, String> {
        self.launch(|| {
            super::setup::ensure_cli_current(&app);
            self.global_token.load()?;
            Ok(build_router(HttpAppState::new(
                app,
                self.global_token.clone(),
                self.scoped_tokens.clone(),
            )))
        })
        .await
    }

    /// The error stays in the state until a start succeeds, so a later status
    /// request can show it.
    async fn launch(
        &self,
        make_router: impl FnOnce() -> Result<Router, String>,
    ) -> Result<HttpServerInfo, String> {
        let mut inner = self.inner.lock().await;
        if inner.is_running() {
            return Ok(self.info(&inner));
        }

        match self.bind_and_serve(make_router).await {
            Ok((shutdown_tx, task_handle)) => {
                *inner = ServerInner {
                    shutdown_tx: Some(shutdown_tx),
                    task_handle: Some(task_handle),
                    error: None,
                };
                log::info!("HTTP server started on port {}", self.port);
                Ok(self.info(&inner))
            }
            Err(error) => {
                inner.error = Some(error.clone());
                Err(error)
            }
        }
    }

    async fn bind_and_serve(
        &self,
        make_router: impl FnOnce() -> Result<Router, String>,
    ) -> Result<(watch::Sender<bool>, tokio::task::JoinHandle<()>), String> {
        let addr = SocketAddr::from(([127, 0, 0, 1], self.port));
        let listener = TcpListener::bind(addr).await.map_err(|e| {
            format!(
                "The MCP server could not use port {}: {}. Close the program that uses this port, then turn \"Enable MCP Server\" off and on.",
                self.port, e
            )
        })?;
        let router = make_router()?;
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        Ok((shutdown_tx, tokio::spawn(serve(listener, router, shutdown_rx))))
    }

    pub async fn stop(&self) -> Result<(), String> {
        let mut inner = self.inner.lock().await;
        let ServerInner {
            shutdown_tx,
            task_handle,
            ..
        } = std::mem::take(&mut *inner);

        if let Some(tx) = shutdown_tx {
            let _ = tx.send(true);
        }
        if let Some(handle) = task_handle {
            shutdown_task(handle).await;
            log::info!("HTTP server stopped");
        }
        Ok(())
    }

    pub async fn get_info(&self) -> HttpServerInfo {
        self.info(&*self.inner.lock().await)
    }

    fn info(&self, inner: &ServerInner) -> HttpServerInfo {
        HttpServerInfo {
            port: self.port,
            running: inner.is_running(),
            error: inner.error.clone(),
        }
    }

    /// For a client that connects with the global token.
    pub async fn require_mcp_setting(&self, app: &AppHandle) -> Result<(), String> {
        if mcp_setting_is_on(app_mcp_setting(app.clone())).await {
            Ok(())
        } else {
            Err(MCP_OFF_MESSAGE.into())
        }
    }

    pub async fn shutdown(&self) {
        if let Err(e) = self.stop().await {
            log::error!("HTTP server shutdown error: {}", e);
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn http_server_start(
    app: AppHandle,
    state: tauri::State<'_, HttpServerState>,
) -> Result<HttpServerInfo, String> {
    state.start(app).await
}

#[tauri::command]
#[specta::specta]
pub async fn http_server_stop(state: tauri::State<'_, HttpServerState>) -> Result<(), String> {
    state.stop().await
}

#[tauri::command]
#[specta::specta]
pub async fn http_server_status(
    state: tauri::State<'_, HttpServerState>,
) -> Result<HttpServerInfo, String> {
    Ok(state.get_info().await)
}

pub fn http_server_auto_start(app: &AppHandle) {
    let state = app.state::<HttpServerState>();
    let app_handle = app.clone();
    let state_clone = state.inner().clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = state_clone.start(app_handle).await {
            log::error!("HTTP server auto-start failed: {}", e);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::features::mcp::types::INVALID_PARAMS;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    fn test_board() -> WatchedBoard {
        WatchedBoard::load(
            tempfile::tempdir()
                .unwrap()
                .path()
                .join("watched-board.json"),
        )
    }

    fn test_token(value: &str) -> Arc<GlobalToken> {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("mcp-token"), value).unwrap();
        let token = GlobalToken::new(dir.path().to_path_buf());
        token.load().unwrap();
        Arc::new(token)
    }

    fn setting(is_on: bool) -> McpSetting {
        Arc::new(move || is_on)
    }

    async fn status_with_token(routes: &Router, path: &str, token: &str) -> StatusCode {
        let request = Request::builder()
            .uri(path)
            .header("Authorization", format!("Bearer {token}"))
            .body(Body::empty())
            .unwrap();
        routes.clone().oneshot(request).await.unwrap().status()
    }

    struct RotationFixture {
        global: Arc<GlobalToken>,
        scoped: String,
        routes: Router,
        entered: Arc<tokio::sync::Notify>,
        release: Arc<tokio::sync::Notify>,
        _config_dir: tempfile::TempDir,
    }

    /// `/slow` signals `entered` after it passed authentication, then stays open
    /// until `release`.
    fn rotation_fixture() -> RotationFixture {
        let config_dir = tempfile::tempdir().unwrap();
        let global = Arc::new(GlobalToken::new(config_dir.path().to_path_buf()));
        let tokens = Arc::new(ScopedTokenTable::default());
        let scoped = tokens.mint_scoped_token(ToolSelector::Full, GLOBAL_TOKEN_POLICY.clone(), None);
        let entered = Arc::new(tokio::sync::Notify::new());
        let release = Arc::new(tokio::sync::Notify::new());
        let (on_enter, on_release) = (entered.clone(), release.clone());
        let mcp = Router::new()
            .route("/mcp", get(|| async { "mcp" }))
            .route(
                "/slow",
                get(move || async move {
                    on_enter.notify_one();
                    on_release.notified().await;
                    "done"
                }),
            );
        let cli = Router::new().route("/write", get(|| async { "ran" }));
        let routes = protected_routes(global.clone(), tokens, test_board(), setting(true), mcp, cli);
        RotationFixture {
            global,
            scoped,
            routes,
            entered,
            release,
            _config_dir: config_dir,
        }
    }

    #[tokio::test]
    async fn each_regenerate_kills_the_earlier_tokens_on_a_running_server() {
        let fixture = rotation_fixture();
        let first = fixture.global.load().unwrap();
        for path in ["/mcp", "/cli/write"] {
            assert_eq!(
                status_with_token(&fixture.routes, path, &first).await,
                StatusCode::OK
            );
        }

        let mut dead = vec![first];
        for _ in 0..2 {
            let live = fixture.global.regenerate().unwrap();
            for path in ["/mcp", "/cli/write"] {
                assert_eq!(
                    status_with_token(&fixture.routes, path, &live).await,
                    StatusCode::OK,
                    "{path} must accept the new token"
                );
                for old in &dead {
                    assert_eq!(
                        status_with_token(&fixture.routes, path, old).await,
                        StatusCode::UNAUTHORIZED,
                        "{path} must refuse a replaced token"
                    );
                }
            }
            dead.push(live);
        }
        assert_eq!(
            status_with_token(&fixture.routes, "/mcp", &fixture.scoped).await,
            StatusCode::OK,
            "an agent session keeps its own token"
        );
    }

    #[tokio::test]
    async fn a_request_open_during_regenerate_completes_and_its_token_is_dead_after() {
        let fixture = rotation_fixture();
        let old = fixture.global.load().unwrap();
        let open = {
            let (routes, old) = (fixture.routes.clone(), old.clone());
            tokio::spawn(async move { status_with_token(&routes, "/slow", &old).await })
        };
        tokio::time::timeout(std::time::Duration::from_secs(5), fixture.entered.notified())
            .await
            .expect("the open request must pass authentication");

        let new = fixture.global.regenerate().unwrap();

        assert_eq!(
            status_with_token(&fixture.routes, "/mcp", &old).await,
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            status_with_token(&fixture.routes, "/mcp", &new).await,
            StatusCode::OK
        );
        fixture.release.notify_one();
        assert_eq!(open.await.unwrap(), StatusCode::OK);
    }

    #[test]
    fn cors_accepts_only_the_exact_local_hosts() {
        for origin in [
            "http://localhost",
            "http://localhost:5173",
            "https://localhost:5173",
            "http://127.0.0.1:3457",
            "https://127.0.0.1",
            "tauri://localhost",
        ] {
            assert!(is_local_origin(origin), "{origin} must be accepted");
        }
        for origin in [
            "http://localhost.attacker.example",
            "https://localhost.attacker.example:5173",
            "http://127.0.0.1.attacker.example",
            "http://localhost@attacker.example",
            "http://localhost:80.attacker.example",
            "http://localhostile.example",
            "http://attacker.example",
            "null",
            "",
        ] {
            assert!(!is_local_origin(origin), "{origin} must be refused");
        }
    }

    #[tokio::test]
    async fn board_bearer_can_only_call_its_canvas_tools() {
        use serde_json::json;
        let dir = tempfile::tempdir().unwrap();
        let board = WatchedBoard::load(dir.path().join("binding.json"));
        let path = dir.path().join("remote.canvas");
        std::fs::write(&path, r#"{"nodes":[],"edges":[],"custom":true}"#).unwrap();
        let token = board
            .issue(dir.path(), "vault".into(), "remote.canvas".into())
            .unwrap();
        let routes = protected_routes(
            test_token("global"),
            Arc::default(),
            board.clone(),
            setting(true),
            mcp_routes(None),
            Router::new().route("/write", axum::routing::post(|| async { StatusCode::OK })),
        );
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());
        let server_routes = routes.clone();
        let server =
            tokio::spawn(async move { axum::serve(listener, server_routes).await.unwrap() });
        let client = reqwest::Client::new();
        let rpc = |method, params| {
            let req = client.post(&url).bearer_auth(&token).json(&json!({
                "jsonrpc":"2.0","id":1,"method":method,"params":params
            }));
            async move {
                req.send()
                    .await
                    .unwrap()
                    .error_for_status()
                    .unwrap()
                    .json::<serde_json::Value>()
                    .await
                    .unwrap()
            }
        };
        let listed = rpc("tools/list", json!({})).await;
        let names: Vec<_> = listed["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["canvas_read", "canvas_apply"]);
        assert!(
            rpc("resources/read", json!({"uri":"carbide://vaults"})).await["error"].is_object()
        );
        let call = |name, arguments| rpc("tools/call", json!({"name":name,"arguments":arguments}));
        assert_eq!(call("list_vaults", json!({})).await["error"]["code"], INVALID_PARAMS);
        let other_board = call("canvas_read", json!({"path":"other.canvas"})).await;
        assert_eq!(other_board["result"]["isError"], true);
        for version in ["2024-11-05", "2025-03-26", "2025-11-25"] {
            let params = json!({"protocolVersion":version,"capabilities":{},"clientInfo":{"name":"test"}});
            assert_eq!(rpc("initialize", params).await["result"]["protocolVersion"], version);
        }
        let batch = json!({"operations":[
            {"op":"add","id":"a","text":"first"},{"op":"add","id":"b","text":"second"},
            {"op":"connect","id":"edge","fromNode":"a","toNode":"b","label":"depends on"}
        ]});
        for status in ["created", "unchanged"] {
            let response = call("canvas_apply", batch.clone()).await;
            assert_eq!(response["result"]["isError"], false);
            let receipt: serde_json::Value =
                serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(receipt["ok"], true);
            assert_eq!(
                receipt["results"],
                json!([
                    {"op":"add","id":"a","status":status},
                    {"op":"add","id":"b","status":status},
                    {"op":"connect","id":"edge","status":status}
                ])
            );
        }
        let before = std::fs::read(&path).unwrap();
        let conflict = call(
            "canvas_apply",
            json!({"operations":[
                {"op":"update","id":"b","text":"temporary"},{"op":"add","id":"a","text":"conflict"}
            ]}),
        )
        .await;
        assert_eq!(conflict["result"]["isError"], true);
        assert!(conflict["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .starts_with("operation 1 (id: \"a\")"));
        assert_eq!(std::fs::read(&path).unwrap(), before);
        let block = |rpc: &serde_json::Value, index: usize| -> serde_json::Value {
            serde_json::from_str(rpc["result"]["content"][index]["text"].as_str().unwrap()).unwrap()
        };
        let start = block(&call("canvas_read", json!({})).await, 1);
        assert_eq!(start["displayName"], "remote.canvas");
        let mut guarded = json!({"expectedBoardId":start["boardId"],"expectedRevision":start["revision"],
            "operations":[{"op":"update","id":"a","text":"changed"}]});
        let update = call("canvas_apply", guarded.clone()).await;
        let revision = block(&update, 0)["revision"].clone();
        assert_ne!(revision, start["revision"]);
        let stale = call("canvas_apply", guarded.clone()).await;
        assert_eq!(stale["result"]["isError"], true);
        assert!(stale["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .starts_with("Stale revision"));
        guarded["expectedRevision"] = revision.clone();
        let noop = block(&call("canvas_apply", guarded).await, 0);
        assert_eq!(noop["revision"], revision);
        assert_eq!(noop["results"][0]["status"], "unchanged");
        assert_eq!(update["result"]["isError"], false);
        let result = call("canvas_read", json!({})).await;
        let read: serde_json::Value =
            serde_json::from_str(result["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(block(&result, 1)["revision"], revision);
        let saved: serde_json::Value =
            serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(read, saved);
        assert_eq!(saved["nodes"].as_array().unwrap().len(), 2);
        assert_eq!(saved["nodes"][0]["text"], "changed");
        assert_eq!(saved["edges"][0]["id"], "edge");
        assert_eq!(saved["edges"][0]["label"], "depends on");
        assert_eq!(saved["custom"], true);
        let mut cli_req = mcp_request(routes.clone(), &token, "{}");
        *cli_req.uri_mut() = "/cli/write".parse().unwrap();
        assert_eq!(
            routes.clone().oneshot(cli_req).await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
        board.revoke().unwrap();
        let req = mcp_request(routes.clone(), &token, "{}");
        assert_eq!(
            routes.oneshot(req).await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
        server.abort();
    }

    fn test_mcp_router(token: &str) -> Router {
        protected_routes(
            test_token(token),
            Arc::default(),
            test_board(),
            setting(true),
            mcp_routes(None),
            Router::new(),
        )
    }

    #[tokio::test]
    async fn cli_boundary_rejects_even_a_full_scoped_token() {
        let tokens = Arc::new(ScopedTokenTable::default());
        let scoped = tokens.mint_scoped_token(ToolSelector::Full, GLOBAL_TOKEN_POLICY.clone(), None);
        let routes = protected_routes(
            test_token("global"),
            tokens,
            test_board(),
            setting(true),
            Router::new().route("/mcp", get(|| async { "mcp" })),
            Router::new().route("/write", get(|| async { "ran" })),
        );
        for (path, token, expected) in [
            ("/mcp", scoped.as_str(), StatusCode::OK),
            ("/cli/write", scoped.as_str(), StatusCode::UNAUTHORIZED),
            ("/cli/write", "global", StatusCode::OK),
        ] {
            let request = Request::builder()
                .uri(path)
                .header("Authorization", format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap();
            assert_eq!(
                routes.clone().oneshot(request).await.unwrap().status(),
                expected
            );
        }
    }

    fn mcp_request(router: Router, token: &str, body: &str) -> Request<Body> {
        Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("Content-Type", "application/json")
            .header("Authorization", format!("Bearer {}", token))
            .body(Body::from(body.to_string()))
            .unwrap()
    }

    async fn response_json(resp: axum::response::Response) -> serde_json::Value {
        let body = axum::body::to_bytes(resp.into_body(), 1024 * 1024).await.unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    #[tokio::test]
    async fn test_mcp_endpoint_auth_rejected_no_token() {
        let router = test_mcp_router("secret");
        let req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("Content-Type", "application/json")
            .body(Body::from("{}"))
            .unwrap();

        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        let json = response_json(resp).await;
        assert_eq!(json["error"], "Unauthorized");
    }

    #[tokio::test]
    async fn test_mcp_endpoint_auth_rejected_wrong_token() {
        let router = test_mcp_router("secret");
        let req = mcp_request(
            router.clone(),
            "wrong",
            r#"{"jsonrpc":"2.0","method":"ping","id":1}"#,
        );
        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn test_mcp_endpoint_malformed_json() {
        let router = test_mcp_router("secret");
        let req = mcp_request(router.clone(), "secret", "not json");
        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let json = response_json(resp).await;
        assert_eq!(json["error"]["code"], PARSE_ERROR);
        assert!(json["error"]["message"]
            .as_str()
            .unwrap()
            .contains("Parse error"));
    }

    #[tokio::test]
    async fn test_mcp_endpoint_ping() {
        let router = test_mcp_router("secret");
        let body = r#"{"jsonrpc":"2.0","method":"ping","id":1}"#;
        let req = mcp_request(router.clone(), "secret", body);
        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let json = response_json(resp).await;
        assert_eq!(json["jsonrpc"], "2.0");
        assert!(json["result"].is_object());
        assert!(json["error"].is_null());
    }

    #[tokio::test]
    async fn test_mcp_endpoint_tools_list() {
        let router = test_mcp_router("secret");
        let body = r#"{"jsonrpc":"2.0","method":"tools/list","id":2}"#;
        let req = mcp_request(router.clone(), "secret", body);
        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let json = response_json(resp).await;
        assert!(json["result"]["tools"].is_array());
        assert!(json["result"]["tools"].as_array().unwrap().len() > 0);
    }

    #[tokio::test]
    async fn test_mcp_endpoint_exposes_rag_tools() {
        let router = test_mcp_router("secret");
        let body = r#"{"jsonrpc":"2.0","method":"tools/list","id":2}"#;
        let req = mcp_request(router.clone(), "secret", body);
        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let json = response_json(resp).await;
        let tools = json["result"]["tools"].as_array().unwrap();

        let rag_query = tools
            .iter()
            .find(|t| t["name"] == "rag_query")
            .expect("rag_query tool is exposed over the MCP protocol");
        assert_eq!(rag_query["inputSchema"]["required"][0], "question");

        let rag_status = tools
            .iter()
            .find(|t| t["name"] == "rag_status")
            .expect("rag_status tool is exposed over the MCP protocol");
        assert!(rag_status["inputSchema"]["properties"]["vault_id"].is_object());
        // vault_id resolves from the active vault when omitted, so it is optional.
        assert!(rag_status["inputSchema"]["required"]
            .as_array()
            .map(|r| r.is_empty())
            .unwrap_or(true));
    }

    #[tokio::test]
    async fn test_mcp_endpoint_unknown_method() {
        let router = test_mcp_router("secret");
        let body = r#"{"jsonrpc":"2.0","method":"unknown/method","id":3}"#;
        let req = mcp_request(router.clone(), "secret", body);
        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let json = response_json(resp).await;
        assert_eq!(json["error"]["code"], -32601);
    }

    #[tokio::test]
    async fn test_mcp_endpoint_notification_returns_accepted() {
        let router = test_mcp_router("secret");
        let body = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
        let req = mcp_request(router.clone(), "secret", body);
        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::ACCEPTED);
        assert!(axum::body::to_bytes(resp.into_body(), 4096).await.unwrap().is_empty());
    }

    async fn answer_to(body: &str) -> (StatusCode, String) {
        let router = test_mcp_router("secret");
        let request = mcp_request(router.clone(), "secret", body);
        let response = router.oneshot(request).await.unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
        (status, String::from_utf8(body.to_vec()).unwrap())
    }

    #[tokio::test]
    async fn a_reply_that_a_client_posts_is_accepted_with_no_answer() {
        for reply in [
            r#"{"jsonrpc":"2.0","id":1,"result":{}}"#,
            r#"{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"no"}}"#,
        ] {
            assert_eq!(answer_to(reply).await, (StatusCode::ACCEPTED, String::new()), "{reply}");
        }
    }

    #[tokio::test]
    async fn valid_json_that_is_no_request_is_an_invalid_request() {
        for (body, id) in [
            (r#"[{"jsonrpc":"2.0","id":1,"method":"ping"}]"#, serde_json::json!(null)),
            (r#"{"jsonrpc":"2.0","id":"a"}"#, serde_json::json!("a")),
            ("{}", serde_json::json!(null)),
            ("1", serde_json::json!(null)),
        ] {
            let (status, answer) = answer_to(body).await;
            let answer: serde_json::Value = serde_json::from_str(&answer).unwrap();
            assert_eq!(status, StatusCode::OK, "{body}");
            assert_eq!(answer["error"]["code"], INVALID_REQUEST, "{body}: {answer}");
            assert_eq!(answer["id"], id, "{body}");
        }
    }

    #[tokio::test]
    async fn only_a_local_origin_or_none_reaches_the_mcp_endpoint() {
        for (origin, expected) in [
            (None, StatusCode::OK),
            (Some("http://localhost:5173"), StatusCode::OK),
            (Some("tauri://localhost"), StatusCode::OK),
            (Some("http://attacker.example"), StatusCode::FORBIDDEN),
            (Some("http://localhost.attacker.example"), StatusCode::FORBIDDEN),
            (Some("null"), StatusCode::FORBIDDEN),
        ] {
            let router = test_mcp_router("secret");
            let mut request =
                mcp_request(router.clone(), "secret", r#"{"jsonrpc":"2.0","method":"ping","id":1}"#);
            if let Some(origin) = origin {
                request.headers_mut().insert(ORIGIN, origin.parse().unwrap());
            }
            assert_eq!(router.oneshot(request).await.unwrap().status(), expected, "{origin:?}");
        }
    }

    #[test]
    fn test_extract_bearer_token_valid() {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            "Bearer abc123".parse().unwrap(),
        );
        assert_eq!(extract_bearer_token(&headers), Some("abc123"));
    }

    #[test]
    fn test_extract_bearer_token_missing() {
        let headers = HeaderMap::new();
        assert_eq!(extract_bearer_token(&headers), None);
    }

    #[test]
    fn test_extract_bearer_token_wrong_scheme() {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            "Basic abc123".parse().unwrap(),
        );
        assert_eq!(extract_bearer_token(&headers), None);
    }

    #[test]
    fn test_check_auth_valid() {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            "Bearer mytoken".parse().unwrap(),
        );
        assert!(check_auth(&headers, "mytoken").is_ok());
    }

    #[test]
    fn test_check_auth_invalid_token() {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            "Bearer wrong".parse().unwrap(),
        );
        assert_eq!(
            check_auth(&headers, "mytoken"),
            Err(StatusCode::UNAUTHORIZED)
        );
    }

    #[test]
    fn test_check_auth_missing_header() {
        let headers = HeaderMap::new();
        assert_eq!(
            check_auth(&headers, "mytoken"),
            Err(StatusCode::UNAUTHORIZED)
        );
    }

    #[test]
    fn test_health_response_serialization() {
        let resp = HealthResponse {
            status: "ok",
            version: "1.0.0",
        };
        let json = serde_json::to_value(resp).unwrap();
        assert_eq!(json["status"], "ok");
        assert_eq!(json["version"], "1.0.0");
    }

    #[tokio::test]
    async fn test_health_endpoint() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;

        let router = Router::new().route("/health", get(health_handler));

        let req = Request::builder()
            .uri("/health")
            .body(Body::empty())
            .unwrap();

        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let body = axum::body::to_bytes(resp.into_body(), 1024).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["status"], "ok");
    }

    #[tokio::test]
    async fn test_shutdown_task_aborts_hung_server() {
        // A server whose graceful shutdown never completes (e.g. an open SSE
        // keep-alive stream) must be aborted so the listener — and its port — is
        // released rather than detached and leaked.
        let handle = tokio::spawn(std::future::pending::<()>());
        tokio::time::timeout(SHUTDOWN_GRACE * 4, shutdown_task(handle))
            .await
            .expect("shutdown_task must return by aborting a task that never completes");
    }

    #[tokio::test]
    async fn test_shutdown_task_awaits_clean_exit() {
        let handle = tokio::spawn(async {});
        tokio::time::timeout(SHUTDOWN_GRACE, shutdown_task(handle))
            .await
            .expect("shutdown_task must return promptly when the task exits cleanly");
    }

    #[tokio::test]
    async fn test_server_start_stop_lifecycle() {
        let state = HttpServerState::default();

        let info = state.get_info().await;
        assert!(!info.running);

        let stop_result = state.stop().await;
        assert!(stop_result.is_ok());
    }

    #[tokio::test]
    async fn test_post_with_sse_accept_returns_event_stream() {
        let router = test_mcp_router("secret");
        let body = r#"{"jsonrpc":"2.0","method":"ping","id":1}"#;
        let req = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("Content-Type", "application/json")
            .header("Authorization", "Bearer secret")
            .header("Accept", "text/event-stream")
            .body(Body::from(body.to_string()))
            .unwrap();
        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let ct = resp
            .headers()
            .get("content-type")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(ct.contains("text/event-stream"));
        let body = axum::body::to_bytes(resp.into_body(), 4096).await.unwrap();
        let text = String::from_utf8(body.to_vec()).unwrap();
        assert!(text.contains("event: message"));
        assert!(text.contains("data: "));
    }

    #[tokio::test]
    async fn test_post_without_sse_returns_json() {
        let router = test_mcp_router("secret");
        let body = r#"{"jsonrpc":"2.0","method":"ping","id":1}"#;
        let req = mcp_request(router.clone(), "secret", body);
        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let ct = resp
            .headers()
            .get("content-type")
            .unwrap()
            .to_str()
            .unwrap();
        assert!(ct.contains("application/json"));
    }

    #[tokio::test]
    async fn test_initialize_returns_session_id_header() {
        let router = test_mcp_router("secret");
        let body = r#"{"jsonrpc":"2.0","method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test"}},"id":1}"#;
        let req = mcp_request(router.clone(), "secret", body);
        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let session_id = resp.headers().get("Mcp-Session-Id");
        assert!(session_id.is_some());
        let id_str = session_id.unwrap().to_str().unwrap();
        assert_eq!(id_str.len(), 32);
    }

    #[tokio::test]
    async fn test_non_initialize_no_session_id_header() {
        let router = test_mcp_router("secret");
        let body = r#"{"jsonrpc":"2.0","method":"ping","id":1}"#;
        let req = mcp_request(router.clone(), "secret", body);
        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert!(resp.headers().get("Mcp-Session-Id").is_none());
    }

    #[tokio::test]
    async fn test_get_mcp_is_not_allowed() {
        let router = test_mcp_router("secret");
        assert_eq!(
            status_with_token(&router, "/mcp", "secret").await,
            StatusCode::METHOD_NOT_ALLOWED
        );
    }

    #[tokio::test]
    async fn test_get_mcp_without_auth_returns_401() {
        let router = test_mcp_router("secret");
        let req = Request::builder()
            .method("GET")
            .uri("/mcp")
            .body(Body::empty())
            .unwrap();
        let resp = ServiceExt::<Request<Body>>::oneshot(router, req)
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    async fn post(routes: &Router, path: &str, token: &str) -> (StatusCode, String) {
        let request = Request::builder()
            .method("POST")
            .uri(path)
            .header("Authorization", format!("Bearer {token}"))
            .body(Body::from(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#))
            .unwrap();
        let response = routes.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
        (status, String::from_utf8(body.to_vec()).unwrap())
    }

    #[tokio::test]
    async fn the_setting_controls_the_global_token_on_mcp_and_no_other_grant() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("b.canvas"), r#"{"nodes":[],"edges":[]}"#).unwrap();
        let board = WatchedBoard::load(dir.path().join("binding.json"));
        let board_token = board
            .issue(dir.path(), "vault".into(), "b.canvas".into())
            .unwrap();
        let scoped = Arc::new(ScopedTokenTable::default());
        let session = scoped.mint_scoped_token(ToolSelector::Full, GLOBAL_TOKEN_POLICY.clone(), None);
        let is_on = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let live = is_on.clone();
        let routes = protected_routes(
            test_token("global"),
            scoped,
            board,
            Arc::new(move || live.load(std::sync::atomic::Ordering::SeqCst)),
            mcp_routes(None),
            Router::new().route("/read", axum::routing::post(|| async { "note" })),
        );

        let (status, body) = post(&routes, "/mcp", "global").await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert!(body.contains("Enable MCP Server"), "{body}");
        assert_eq!(status_with_token(&routes, "/mcp", "global").await, StatusCode::UNAUTHORIZED);
        for (path, token) in [
            ("/mcp", session.as_str()),
            ("/mcp", board_token.as_str()),
            ("/cli/read", "global"),
        ] {
            assert_eq!(post(&routes, path, token).await.0, StatusCode::OK, "{path}");
        }
        let (status, body) = post(&routes, "/mcp", "wrong").await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert!(!body.contains("Enable MCP Server"));

        is_on.store(true, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(post(&routes, "/mcp", "global").await.0, StatusCode::OK);
    }

    #[test]
    fn the_setting_is_on_by_default_and_off_when_it_cannot_be_read() {
        let stored = |value| {
            Ok(SettingsStore {
                settings: HashMap::from([(MCP_ENABLED_KEY.to_string(), value)]),
            })
        };
        assert!(mcp_enabled_in(Ok(SettingsStore::default())));
        assert!(mcp_enabled_in(stored(serde_json::json!(true))));
        assert!(!mcp_enabled_in(stored(serde_json::json!(false))));
        assert!(!mcp_enabled_in(stored(serde_json::json!("yes"))));
        assert!(!mcp_enabled_in(Err("broken".into())));
    }

    fn server_on(port: u16) -> HttpServerState {
        HttpServerState {
            port,
            ..HttpServerState::default()
        }
    }

    fn health_router() -> Result<Router, String> {
        Ok(Router::new().route("/health", get(health_handler)))
    }

    #[tokio::test]
    async fn a_taken_port_is_reported_until_a_start_succeeds() {
        let other = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = other.local_addr().unwrap().port();
        let server = server_on(port);

        let error = server.launch(health_router).await.unwrap_err();
        assert!(error.contains(&port.to_string()), "{error}");
        let info = server.get_info().await;
        assert!(!info.running);
        assert_eq!(info.error, Some(error));

        drop(other);
        assert!(server.launch(health_router).await.unwrap().running);
        let info = server.get_info().await;
        assert!(info.running);
        assert_eq!(info.error, None);
        let health = reqwest::get(format!("http://127.0.0.1:{port}/health")).await.unwrap();
        assert_eq!(health.status().as_u16(), 200);

        server.stop().await.unwrap();
        assert!(!server.get_info().await.running);
    }

    #[tokio::test]
    async fn a_second_start_keeps_the_running_server() {
        let port = TcpListener::bind(("127.0.0.1", 0)).await.unwrap().local_addr().unwrap().port();
        let server = server_on(port);
        server.launch(health_router).await.unwrap();

        let info = server.launch(|| panic!("no second router")).await.unwrap();

        assert!(info.running);
        server.stop().await.unwrap();
    }

    #[tokio::test]
    async fn a_server_task_that_ended_is_not_running_and_can_start_again() {
        let port = TcpListener::bind(("127.0.0.1", 0)).await.unwrap().local_addr().unwrap().port();
        let server = server_on(port);
        server.launch(health_router).await.unwrap();
        {
            let mut inner = server.inner.lock().await;
            let task = inner.task_handle.as_mut().unwrap();
            task.abort();
            let _ = task.await;
        }

        assert!(!server.get_info().await.running);
        assert!(server.launch(health_router).await.unwrap().running);
        server.stop().await.unwrap();
    }

    /// The test runtime has one thread, so a handler that blocks it also stops
    /// the timer.
    #[tokio::test]
    async fn a_slow_handler_leaves_the_async_runtime_free() {
        let slow = || {
            axum::routing::post(|| async {
                std::thread::sleep(Duration::from_secs(1));
                "done"
            })
        };
        let routes = protected_routes(
            test_token("global"),
            Arc::default(),
            test_board(),
            setting(true),
            Router::new().route("/mcp", slow()),
            Router::new().route("/write", slow()),
        );

        for path in ["/mcp", "/cli/write"] {
            tokio::select! {
                biased;
                _ = post(&routes, path, "global") => panic!("{path} held the runtime"),
                _ = tokio::time::sleep(Duration::from_millis(100)) => {}
            }
        }
    }

    #[tokio::test]
    async fn a_handler_that_panics_gives_a_server_error() {
        let routes = protected_routes(
            test_token("global"),
            Arc::default(),
            test_board(),
            setting(true),
            Router::new(),
            Router::new().route(
                "/write",
                axum::routing::post(|| async {
                    if true {
                        panic!("broken tool");
                    }
                }),
            ),
        );

        let (status, _) = post(&routes, "/cli/write", "global").await;

        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
    }
}

use serde_json::Value;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;
use tauri::AppHandle;

use crate::features::ai::permissions::SessionPolicy;
use crate::features::mcp::resources::{self, ResourceError};
use crate::features::mcp::shared_ops;
use crate::features::mcp::tools;
use crate::features::vault::link_approval;
use crate::features::mcp::types::{
    method, InitializeParams, InitializeResult, JsonRpcError, JsonRpcRequest, JsonRpcResponse,
    ListedTool, ResourcesCapability, ResourcesReadParams, ServerCapabilities, ServerInfo, ToolCallParams,
    ToolDefinition, ToolResult, ToolsCapability, INTERNAL_ERROR, INVALID_PARAMS, METHOD_NOT_FOUND,
    PROTOCOL_VERSIONS,
};

pub struct McpRouter {
    initialized: bool,
    app: Option<AppHandle>,
    session_vault: Option<String>,
    session_policy: Arc<SessionPolicy>,
    rag_answer_limit: Duration,
    run_ended: Arc<AtomicBool>,
}

impl McpRouter {
    pub fn new() -> Self {
        Self {
            initialized: false,
            app: None,
            session_vault: None,
            session_policy: Arc::default(),
            rag_answer_limit: tools::rag::DEFAULT_ANSWER_LIMIT,
            run_ended: Arc::default(),
        }
    }

    pub fn with_app(app: AppHandle) -> Self {
        Self {
            initialized: false,
            app: Some(app),
            session_vault: None,
            session_policy: Arc::default(),
            rag_answer_limit: tools::rag::DEFAULT_ANSWER_LIMIT,
            run_ended: Arc::default(),
        }
    }

    /// The vault for a call that names none. Without it, the vault that is open
    /// in the window is used, which changes when the user opens another vault.
    /// The policy is the live one of the session: the user can switch
    /// auto-approve during a run.
    pub fn set_session_vault(&mut self, vault_id: Option<String>, policy: Arc<SessionPolicy>) {
        self.session_vault = vault_id;
        self.session_policy = policy;
    }

    pub fn set_rag_answer_limit(&mut self, limit: Duration) {
        self.rag_answer_limit = limit;
    }

    /// True after the run that uses this router ended, so nobody waits for an
    /// answer.
    pub fn set_run_ended(&mut self, run_ended: Arc<AtomicBool>) {
        self.run_ended = run_ended;
    }

    pub fn handle_request(&mut self, request: &JsonRpcRequest) -> Option<JsonRpcResponse> {
        if let Err(err) = request.validate() {
            return Some(JsonRpcResponse::error(request.id.clone(), err));
        }

        if request.is_notification() {
            self.handle_notification(request);
            return None;
        }

        let result = match request.method.as_str() {
            method::INITIALIZE => self.handle_initialize(request.params.as_ref()),
            method::PING => Ok(serde_json::json!({})),
            method::TOOLS_LIST => self.handle_tools_list(),
            method::TOOLS_CALL => self.handle_tools_call(request.params.as_ref()),
            method::RESOURCES_LIST => self.handle_resources_list(),
            method::RESOURCES_READ => self.handle_resources_read(request.params.as_ref()),
            _ => Err(JsonRpcError {
                code: METHOD_NOT_FOUND,
                message: format!("Method not found: {}", request.method),
                data: None,
            }),
        };

        Some(match result {
            Ok(value) => JsonRpcResponse::success(request.id.clone(), value),
            Err(err) => JsonRpcResponse::error(request.id.clone(), err),
        })
    }

    fn handle_notification(&mut self, request: &JsonRpcRequest) {
        match request.method.as_str() {
            method::INITIALIZED => {
                log::info!("MCP client confirmed initialization");
            }
            _ => {
                log::debug!("Unknown MCP notification: {}", request.method);
            }
        }
    }

    fn handle_initialize(&mut self, params: Option<&Value>) -> Result<Value, JsonRpcError> {
        let init_params: InitializeParams = params
            .map(|p| serde_json::from_value(p.clone()))
            .transpose()
            .map_err(|e| JsonRpcError {
                code: INVALID_PARAMS,
                message: format!("Invalid initialize params: {}", e),
                data: None,
            })?
            .ok_or_else(|| JsonRpcError {
                code: INVALID_PARAMS,
                message: "initialize requires params".into(),
                data: None,
            })?;

        self.initialized = true;

        let result = InitializeResult {
            protocol_version: negotiate_version(&init_params.protocol_version).into(),
            capabilities: ServerCapabilities {
                tools: Some(ToolsCapability {
                    list_changed: false,
                }),
                resources: Some(ResourcesCapability {
                    subscribe: false,
                    list_changed: false,
                }),
            },
            server_info: ServerInfo {
                name: "carbide".into(),
                version: env!("CARGO_PKG_VERSION").into(),
            },
        };

        serde_json::to_value(result).map_err(|e| JsonRpcError {
            code: INTERNAL_ERROR,
            message: format!("Serialization error: {}", e),
            data: None,
        })
    }

    fn handle_tools_list(&self) -> Result<Value, JsonRpcError> {
        let tools = listed_tools(self.get_tool_definitions());
        serde_json::to_value(serde_json::json!({ "tools": tools })).map_err(|e| JsonRpcError {
            code: INTERNAL_ERROR,
            message: format!("Serialization error: {}", e),
            data: None,
        })
    }

    fn handle_tools_call(&self, params: Option<&Value>) -> Result<Value, JsonRpcError> {
        let call_params: ToolCallParams = params
            .map(|p| serde_json::from_value(p.clone()))
            .transpose()
            .map_err(|e| JsonRpcError {
                code: INVALID_PARAMS,
                message: format!("Invalid tool call params: {}", e),
                data: None,
            })?
            .ok_or_else(|| JsonRpcError {
                code: INVALID_PARAMS,
                message: "tools/call requires params with name".into(),
                data: None,
            })?;

        if !self
            .get_tool_definitions()
            .iter()
            .any(|tool| tool.name == call_params.name)
        {
            return Err(unknown_tool(&call_params.name));
        }

        let arguments = call_params.arguments.as_ref();
        let result = tools::notes::refuse_typed_operation(&call_params.name, arguments)
            .unwrap_or_else(|| {
                let arguments = tools::notes::with_default_page(&call_params.name, arguments);
                self.dispatch_tool(&call_params.name, arguments.as_ref())
            });

        serde_json::to_value(result).map_err(|e| JsonRpcError {
            code: INTERNAL_ERROR,
            message: format!("Serialization error: {}", e),
            data: None,
        })
    }

    fn handle_resources_list(&self) -> Result<Value, JsonRpcError> {
        let resources = resources::list_resources(self.app.as_ref());
        serde_json::to_value(serde_json::json!({ "resources": resources })).map_err(|e| {
            JsonRpcError {
                code: INTERNAL_ERROR,
                message: format!("Serialization error: {}", e),
                data: None,
            }
        })
    }

    fn handle_resources_read(&self, params: Option<&Value>) -> Result<Value, JsonRpcError> {
        let read_params: ResourcesReadParams = params
            .map(|p| serde_json::from_value(p.clone()))
            .transpose()
            .map_err(|e| JsonRpcError {
                code: INVALID_PARAMS,
                message: format!("Invalid resources/read params: {}", e),
                data: None,
            })?
            .ok_or_else(|| JsonRpcError {
                code: INVALID_PARAMS,
                message: "resources/read requires params with uri".into(),
                data: None,
            })?;

        let content = resources::read_resource(self.app.as_ref(), &read_params.uri)
            .map_err(resource_error_to_jsonrpc)?;

        serde_json::to_value(serde_json::json!({ "contents": [content] })).map_err(|e| {
            JsonRpcError {
                code: INTERNAL_ERROR,
                message: format!("Serialization error: {}", e),
                data: None,
            }
        })
    }

    fn get_tool_definitions(&self) -> Vec<ToolDefinition> {
        let mut defs = tools::notes::tool_definitions();
        defs.extend(tools::search::tool_definitions());
        defs.extend(tools::metadata::tool_definitions());
        defs.extend(tools::vault::tool_definitions());
        defs.extend(tools::graph::tool_definitions());
        defs.extend(tools::references::tool_definitions());
        defs.extend(tools::git::tool_definitions());
        defs.extend(tools::tasks::tool_definitions());
        defs.extend(tools::rag::tool_definitions());
        defs
    }

    fn dispatch_tool(&self, name: &str, arguments: Option<&Value>) -> ToolResult {
        if let Some(refusal) = self.refuse_other_vault(name, arguments) {
            return refusal;
        }
        let app = match &self.app {
            Some(a) => a,
            None => return ToolResult::error("No app context available".into()),
        };

        let arguments = self.arguments_with_vault(arguments, || {
            shared_ops::get_active_vault_id(app).ok().flatten()
        });
        let arguments_ref = arguments.as_ref();
        if let Some(refusal) = self.refuse_missing_vault(name, arguments_ref) {
            return refusal;
        }
        let refused_links = |vault_id: &str| link_approval::refusal_for_vault(app, vault_id);
        if let Some(refusal) = self.refuse_vault_links(name, arguments_ref, refused_links) {
            return refusal;
        }

        if let Some(result) = tools::notes::dispatch(app, name, arguments_ref) {
            return result;
        }
        if let Some(result) = tools::search::dispatch(app, name, arguments_ref) {
            return result;
        }
        if let Some(result) = tools::metadata::dispatch(app, name, arguments_ref) {
            return result;
        }
        if let Some(result) = tools::vault::dispatch(app, name, arguments_ref) {
            return result;
        }
        if let Some(result) = tools::graph::dispatch(app, name, arguments_ref) {
            return result;
        }
        if let Some(result) = tools::references::dispatch(app, name, arguments_ref) {
            return result;
        }
        if let Some(result) = tools::git::dispatch(app, name, arguments_ref) {
            return result;
        }
        if let Some(result) = tools::tasks::dispatch(app, name, arguments_ref) {
            return result;
        }
        if let Some(result) = tools::rag::dispatch(app, name, arguments_ref, self.rag_answer_limit, &self.run_ended) {
            return result;
        }

        ToolResult::error(format!("Unknown tool: {}", name))
    }

    /// With auto-approve on, nobody sees that a call leaves the vault of the
    /// session, and the review of the turn does not cover the other vault.
    fn refuse_other_vault(&self, name: &str, arguments: Option<&Value>) -> Option<ToolResult> {
        let session_vault = self.session_vault.as_deref()?;
        let named = named_other_vault(session_vault, arguments)?;
        self.session_policy.auto_approve().then(|| {
            ToolResult::error(format!(
                "Tool `{name}` was not executed. The call names the vault `{named}`, which is \
different from the vault of this session (`{session_vault}`). While Auto-approve is on, only the \
vault of the session can be used. Call the tool again without `vault_id`, or ask the user to \
turn off Auto-approve."
            ))
        })
    }

    pub(crate) fn refuse_missing_vault(
        &self,
        name: &str,
        arguments: Option<&Value>,
    ) -> Option<ToolResult> {
        let vault_id = arguments.and_then(|arguments| arguments.get("vault_id"));
        (self.uses_vault(name) && names_no_vault(vault_id))
            .then(|| ToolResult::error(shared_ops::NO_VAULT.into()))
    }

    fn uses_vault(&self, name: &str) -> bool {
        self.get_tool_definitions()
            .iter()
            .any(|tool| tool.name == name && tool.input_schema.properties.contains_key("vault_id"))
    }

    pub(crate) fn refuse_vault_links(
        &self,
        name: &str,
        arguments: Option<&Value>,
        refusal_for: impl FnOnce(&str) -> Option<String>,
    ) -> Option<ToolResult> {
        let vault_id = arguments?.get("vault_id")?.as_str()?;
        if !self.uses_vault(name) {
            return None;
        }
        refusal_for(vault_id).map(ToolResult::error)
    }

    /// A blank `vault_id` counts as absent, as it does for the tool handlers.
    pub(crate) fn arguments_with_vault(
        &self,
        arguments: Option<&Value>,
        open_vault: impl FnOnce() -> Option<String>,
    ) -> Option<Value> {
        let mut fields = match arguments {
            None => serde_json::Map::new(),
            Some(Value::Object(fields)) => fields.clone(),
            Some(other) => return Some(other.clone()),
        };
        if !names_no_vault(fields.get("vault_id")) {
            return arguments.cloned();
        }
        let Some(vault_id) = self.session_vault.clone().or_else(open_vault) else {
            return arguments.cloned();
        };
        fields.insert("vault_id".into(), Value::String(vault_id));
        Some(Value::Object(fields))
    }

    pub fn tool_definitions_public(&self) -> Vec<ToolDefinition> {
        self.get_tool_definitions()
    }

    pub fn dispatch_tool_public(&self, name: &str, arguments: Option<&Value>) -> ToolResult {
        self.dispatch_tool(name, arguments)
    }
}

impl Default for McpRouter {
    fn default() -> Self {
        Self::new()
    }
}

fn names_no_vault(vault_id: Option<&Value>) -> bool {
    match vault_id {
        None | Some(Value::Null) => true,
        Some(Value::String(id)) => id.trim().is_empty(),
        Some(_) => false,
    }
}

fn listed_tools(defs: Vec<ToolDefinition>) -> Vec<ListedTool> {
    tools::notes::without_typed_operation(defs).into_iter().map(ListedTool::from).collect()
}

fn negotiate_version(requested: &str) -> &'static str {
    PROTOCOL_VERSIONS
        .into_iter()
        .find(|version| *version == requested)
        .unwrap_or(PROTOCOL_VERSIONS[0])
}

pub(crate) fn unknown_tool(name: &str) -> JsonRpcError {
    JsonRpcError {
        code: INVALID_PARAMS,
        message: format!("Unknown tool: {name}"),
        data: None,
    }
}

/// The vault that a call names, if it is not the vault of its session. A blank
/// `vault_id` counts as absent.
pub(crate) fn named_other_vault<'a>(
    session_vault: &str,
    arguments: Option<&'a Value>,
) -> Option<&'a str> {
    let named = arguments?.get("vault_id")?.as_str()?;
    (!named.trim().is_empty() && named != session_vault).then_some(named)
}

fn resource_error_to_jsonrpc(error: ResourceError) -> JsonRpcError {
    let code = match &error {
        ResourceError::NotFound(_) => INVALID_PARAMS,
        ResourceError::Internal(_) => INTERNAL_ERROR,
    };
    JsonRpcError {
        code,
        message: error.to_string(),
        data: None,
    }
}

#[tauri::command]
pub async fn mcp_list_tool_definitions() -> Result<Value, String> {
    crate::shared::blocking::blocking("mcp_list_tool_definitions", mcp_list_tool_definitions_inner)
        .await
}

pub fn mcp_list_tool_definitions_inner() -> Result<Value, String> {
    let router = McpRouter::new();
    serde_json::to_value(listed_tools(router.tool_definitions_public())).map_err(|e| format!("Serialization error: {}", e))
}

#[tauri::command]
pub async fn mcp_call_tool(
    app: AppHandle,
    tool_name: String,
    arguments: Option<Value>,
) -> Result<Value, String> {
    crate::shared::blocking::blocking("mcp_call_tool", move || {
        mcp_call_tool_inner(app, tool_name, arguments)
    })
    .await
}

pub fn mcp_call_tool_inner(
    app: AppHandle,
    tool_name: String,
    arguments: Option<Value>,
) -> Result<Value, String> {
    call_tool_for_plugin(&McpRouter::with_app(app), &tool_name, arguments.as_ref())
}

pub(crate) fn call_tool_for_plugin(
    router: &McpRouter,
    name: &str,
    arguments: Option<&Value>,
) -> Result<Value, String> {
    let result = tools::notes::refuse_typed_operation(name, arguments)
        .unwrap_or_else(|| router.dispatch_tool_public(name, arguments));
    serde_json::to_value(result).map_err(|e| format!("Serialization error: {}", e))
}

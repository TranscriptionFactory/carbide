use agent_client_protocol::schema::v1::{
    PermissionOption, PermissionOptionKind as AcpPermissionOptionKind, RequestPermissionRequest,
    ToolKind as AcpToolKind,
};

use crate::features::ai::agent_stream::{
    infer_tool_kind, summarize_json, PermissionOptionKind, PermissionOptionSpec, ToolKind,
};
use crate::features::ai::harness::{MutatingToolSet, MCP_TOOL_PREFIX};
use crate::features::ai::permissions::PermissionRequestSpec;
use crate::features::ai::tool_paths::{
    extract_tool_target, is_shell_command, is_write_input, VaultRoot,
};

use super::translate::{collect_paths, has_diff, is_mutating_kind, stated_kind};

// Pure ACP-request → engine-spec mapping. The decision itself lives in
// PermissionEngine; this module only translates wire shapes.

const INPUT_SUMMARY_CHARS: usize = 200;
const NO_STATED_INPUT: &str = "The agent did not state the input of this call.";

pub fn build_request_spec(
    agent_id: &str,
    vault: &VaultRoot,
    request: &RequestPermissionRequest,
    mutating_tools: &MutatingToolSet,
) -> PermissionRequestSpec {
    let tool_call_id = request.tool_call.tool_call_id.to_string();
    let fields = &request.tool_call.fields;
    let name = fields
        .title
        .clone()
        .unwrap_or_else(|| tool_call_id.clone());
    let raw_input = fields.raw_input.as_ref().filter(|input| !input.is_null());
    let target = raw_input.map(extract_tool_target).unwrap_or_default();
    let is_write = raw_input.is_some_and(is_write_input)
        || fields.content.as_deref().is_some_and(has_diff);
    let labelled_kind = match permission_kind(fields.kind, &name) {
        // These kinds pass with no prompt, so the label alone is not enough.
        ToolKind::Read | ToolKind::Search | ToolKind::Think if is_write => ToolKind::Edit,
        kind => kind,
    };
    // Some agents label a shell command by what it does, so `cat x` arrives as
    // a read.
    let kind = if raw_input.is_some_and(is_shell_command) {
        ToolKind::Execute
    } else {
        labelled_kind
    };
    let paths = collect_paths(
        fields.locations.as_deref(),
        fields.content.as_deref(),
        raw_input,
    );
    let mutating = mutating_tools.contains(&name) || is_mutating_kind(labelled_kind);

    PermissionRequestSpec {
        agent_id: agent_id.to_string(),
        tool_call_id: Some(tool_call_id),
        name: mutating_tools.mcp_name(&name).unwrap_or(&name).to_string(),
        kind,
        input_summary: raw_input
            .map(|input| summarize_json(input, INPUT_SUMMARY_CHARS))
            .unwrap_or_else(|| NO_STATED_INPUT.to_string()),
        arguments: raw_input.cloned(),
        paths,
        target,
        vault: vault.clone(),
        // Nothing arrives here already gated. Carbide's own MCP tools used to
        // be exempt because the scoped token hid the mutating ones outright;
        // now they are advertised and the engine is their gate too, with the
        // ticket it mints carrying the answer to the HTTP dispatch layer.
        pre_authorized: false,
        mutating,
        options: request.options.iter().filter_map(map_option).collect(),
    }
}

/// The kind the decision is made on. A guess from the name may add a prompt but
/// never remove one: `send_to_target` contains "get" and reads nothing. The
/// guess is safe for Carbide's own tools, whose writes `mutating_tools` lists.
fn permission_kind(wire: Option<AcpToolKind>, name: &str) -> ToolKind {
    let guess = infer_tool_kind(name);
    stated_kind(wire, name).unwrap_or(match guess {
        ToolKind::Edit | ToolKind::Delete | ToolKind::Move | ToolKind::Execute => guess,
        _ if name.starts_with(MCP_TOOL_PREFIX) => guess,
        _ => ToolKind::Other,
    })
}

fn map_option_kind(kind: AcpPermissionOptionKind) -> Option<PermissionOptionKind> {
    match kind {
        AcpPermissionOptionKind::AllowOnce => Some(PermissionOptionKind::AllowOnce),
        AcpPermissionOptionKind::AllowAlways => Some(PermissionOptionKind::AllowAlways),
        AcpPermissionOptionKind::RejectOnce => Some(PermissionOptionKind::RejectOnce),
        AcpPermissionOptionKind::RejectAlways => Some(PermissionOptionKind::RejectAlways),
        // The wire enum is non-exhaustive. An option we cannot name is one we
        // cannot label honestly, so it is dropped rather than guessed at.
        _ => None,
    }
}

fn map_option(option: &PermissionOption) -> Option<PermissionOptionSpec> {
    Some(PermissionOptionSpec {
        option_id: option.option_id.to_string(),
        label: option.name.clone(),
        kind: map_option_kind(option.kind)?,
    })
}

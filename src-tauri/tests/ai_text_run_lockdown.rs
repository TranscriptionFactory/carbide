#![cfg(unix)]

use crate::features::ai::service::{execute_cli, AiExecState, AiProviderConfig, AiTransport};
use crate::features::ai::stream::streamed_text_command;
use crate::features::pipeline::service::pipeline_execute;
use serde_json::Value;

const PRINT_PERMISSION: &str = "printf '%s' \"${OPENCODE_PERMISSION:-unset}\"";

const DENIED: [&str; 13] = [
    "*",
    "read",
    "edit",
    "glob",
    "grep",
    "list",
    "bash",
    "task",
    "skill",
    "lsp",
    "webfetch",
    "websearch",
    "external_directory",
];

fn print_permission_args() -> Vec<String> {
    vec!["-c".to_string(), PRINT_PERMISSION.to_string()]
}

fn assert_denies_every_tool(permission: &str) {
    let parsed: Value = serde_json::from_str(permission)
        .unwrap_or_else(|e| panic!("permission is not JSON: {permission:?}: {e}"));
    let rules = parsed.as_object().expect("permission should be an object");
    for key in DENIED {
        assert_eq!(rules.get(key), Some(&Value::from("deny")), "rule {key}");
    }
    assert_eq!(rules.len(), DENIED.len());
}

#[tokio::test]
async fn one_shot_text_run_denies_every_opencode_tool() {
    let vault = tempfile::tempdir().unwrap();
    let provider = AiProviderConfig {
        id: "opencode".to_string(),
        name: "opencode".to_string(),
        transport: AiTransport::Cli {
            command: "sh".to_string(),
            args: print_permission_args(),
            stream_args: None,
            acp: None,
        },
        model: None,
        context_window_tokens: None,
        install_url: None,
        is_preset: None,
    };

    let result = execute_cli(
        &AiExecState::default(),
        provider,
        vault.path().to_string_lossy().to_string(),
        "note.md".to_string(),
        "prompt".to_string(),
        Some(30),
        None,
    )
    .await
    .unwrap();

    assert!(result.success, "{:?}", result.error);
    assert_denies_every_tool(&result.output);
}

#[tokio::test]
async fn streamed_text_run_denies_every_opencode_tool() {
    let output = streamed_text_command("sh", &print_permission_args(), "/usr/bin:/bin", None)
        .output()
        .await
        .unwrap();

    assert_denies_every_tool(&String::from_utf8(output.stdout).unwrap());
}

#[tokio::test]
async fn generic_pipeline_command_is_not_restricted() {
    let dir = tempfile::tempdir().unwrap();
    let result = pipeline_execute(
        "sh".to_string(),
        print_permission_args(),
        None,
        dir.path().to_string_lossy().to_string(),
        Some(30),
    )
    .await
    .unwrap();

    assert_eq!(result.output, "unset");
}

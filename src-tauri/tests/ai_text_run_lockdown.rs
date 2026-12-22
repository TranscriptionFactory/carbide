#![cfg(unix)]

use crate::features::ai::service::{execute_cli, AiExecState, AiProviderConfig, AiTransport};
use crate::features::ai::stream::streamed_text_command;
use crate::features::pipeline::service::pipeline_execute;
use serde_json::Value;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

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

fn cli_provider(command: &str, args: Vec<String>) -> AiProviderConfig {
    AiProviderConfig {
        id: "custom".to_string(),
        name: "custom".to_string(),
        transport: AiTransport::Cli {
            command: command.to_string(),
            args,
            stream_args: None,
            acp: None,
        },
        model: None,
        context_window_tokens: None,
        install_url: None,
        is_preset: None,
    }
}

async fn one_shot_output(command: &str, args: Vec<String>) -> String {
    let vault = tempfile::tempdir().unwrap();
    let result = execute_cli(
        &AiExecState::default(),
        cli_provider(command, args),
        vault.path().to_string_lossy().to_string(),
        "note.md".to_string(),
        "prompt".to_string(),
        Some(30),
        None,
    )
    .await
    .unwrap();
    assert!(result.success, "{:?}", result.error);
    result.output
}

async fn streamed_output(command: &str, args: &[String]) -> String {
    let output = streamed_text_command(command, args, "/usr/bin:/bin", None)
        .output()
        .await
        .unwrap();
    String::from_utf8(output.stdout).unwrap()
}

fn write_args_printer(dir: &Path, name: &str) -> String {
    let path = dir.join(name);
    std::fs::write(&path, "#!/bin/sh\nprintf '%s\\n' \"$@\"\n").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path.to_string_lossy().to_string()
}

async fn assert_started_args(program: &str, stored: &[&str], expected: &[&str]) {
    let dir = tempfile::tempdir().unwrap();
    let command = write_args_printer(dir.path(), program);
    let stored: Vec<String> = stored.iter().map(|arg| arg.to_string()).collect();

    let one_shot = one_shot_output(&command, stored.clone()).await;
    assert_eq!(one_shot.lines().collect::<Vec<_>>(), expected, "one-shot");

    let streamed = streamed_output(&command, &stored).await;
    assert_eq!(streamed.lines().collect::<Vec<_>>(), expected, "streamed");
}

#[tokio::test]
async fn pi_text_run_without_a_tool_flag_starts_with_no_tools() {
    assert_started_args("pi", &["-p"], &["--no-tools", "-p"]).await;
    assert_started_args("pi.cmd", &["-p"], &["--no-tools", "-p"]).await;
}

#[tokio::test]
async fn pi_tool_flag_after_the_option_terminator_is_prompt_text() {
    assert_started_args(
        "pi",
        &["-p", "--", "--tools"],
        &["--no-tools", "-p", "--", "--tools"],
    )
    .await;
}

#[tokio::test]
async fn pi_text_run_keeps_an_explicit_tool_selection() {
    for selection in [
        &["-p", "--no-tools"][..],
        &["-p", "-nt"][..],
        &["-p", "--tools", "read"][..],
        &["-p", "-t", "read"][..],
    ] {
        assert_started_args("pi", selection, selection).await;
    }
}

#[tokio::test]
async fn text_run_of_another_program_keeps_its_args() {
    assert_started_args("pip", &["-p"], &["-p"]).await;
}

#[tokio::test]
async fn text_runs_ignore_the_opencode_project_config() {
    let args = vec![
        "-c".to_string(),
        "printf '%s' \"${OPENCODE_DISABLE_PROJECT_CONFIG:-unset}\"".to_string(),
    ];

    assert_eq!(one_shot_output("sh", args.clone()).await, "1");
    assert_eq!(streamed_output("sh", &args).await, "1");
}

#[tokio::test]
async fn one_shot_text_run_denies_every_opencode_tool() {
    assert_denies_every_tool(&one_shot_output("sh", print_permission_args()).await);
}

#[tokio::test]
async fn streamed_text_run_denies_every_opencode_tool() {
    assert_denies_every_tool(&streamed_output("sh", &print_permission_args()).await);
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

#[tokio::test]
async fn generic_pipeline_command_named_pi_keeps_its_args() {
    let dir = tempfile::tempdir().unwrap();
    let result = pipeline_execute(
        write_args_printer(dir.path(), "pi"),
        vec!["-p".to_string()],
        None,
        dir.path().to_string_lossy().to_string(),
        Some(30),
    )
    .await
    .unwrap();

    assert_eq!(result.output.trim(), "-p");
}

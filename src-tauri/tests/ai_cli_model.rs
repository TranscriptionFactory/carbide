use crate::features::ai::service::{AiProviderConfig, AiTransport};
use crate::features::ai::stream::streamed_text_args;
use crate::features::markdown_lsp::service::iwe_config_for_provider;

fn list(args: &[&str]) -> Vec<String> {
    args.iter().map(|a| a.to_string()).collect()
}

fn streamed(id: &str, command: &str, args: &[&str], model: &str) -> Vec<String> {
    streamed_text_args(id, command, &list(args), model, "the prompt")
}

const CLAUDE_STREAM: [&str; 8] = [
    "-p",
    "--output-format",
    "stream-json",
    "--include-partial-messages",
    "--verbose",
    "--strict-mcp-config",
    "--tools",
    "",
];

#[test]
fn a_model_reaches_the_streamed_command_line_of_each_preset() {
    let mut claude = vec!["--model", "opus"];
    claude.extend(CLAUDE_STREAM);
    assert_eq!(streamed("claude", "claude", &CLAUDE_STREAM, "opus"), list(&claude));
    assert_eq!(
        streamed("opencode", "opencode", &["run"], "openai/gpt-5"),
        list(&["run", "--model", "openai/gpt-5"])
    );
    assert_eq!(
        streamed("pi", "pi", &["-p", "--no-tools"], "sonnet"),
        list(&["--model", "sonnet", "-p", "--no-tools"])
    );
}

#[test]
fn a_model_reaches_a_known_cli_by_path_or_by_preset_id() {
    for (id, command) in [
        ("custom", "/opt/bin/claude"),
        ("custom", "C:\\npm\\claude.cmd"),
        ("claude", "/home/u/bin/claude-wrapper"),
    ] {
        assert_eq!(
            streamed(id, command, &["-p"], "opus"),
            list(&["--model", "opus", "-p"]),
            "{id} {command}"
        );
    }
}

#[test]
fn no_model_adds_no_flag() {
    for model in ["", "  "] {
        assert_eq!(streamed("claude", "claude", &["-p"], model), list(&["-p"]));
    }
}

#[test]
fn an_unknown_cli_gets_no_flag() {
    assert_eq!(streamed("mine", "my-llm", &["ask"], "m"), list(&["ask"]));
}

#[test]
fn a_placeholder_or_a_flag_in_the_args_wins() {
    assert_eq!(
        streamed("claude", "claude", &["-p", "--model", "{model}"], "opus"),
        list(&["-p", "--model", "opus"])
    );
    assert_eq!(
        streamed("ollama", "ollama", &["run", "--hidethinking", "{model}"], "qwen3:8b"),
        list(&["run", "--hidethinking", "qwen3:8b"])
    );
    for args in [
        vec!["run", "--model", "a/b"],
        vec!["run", "--model=a/b"],
        vec!["run", "-m", "a/b"],
    ] {
        assert_eq!(streamed("opencode", "opencode", &args, "c/d"), list(&args));
    }
}

#[test]
fn prompt_text_is_not_read_as_a_placeholder_or_a_flag() {
    let args = streamed_text_args(
        "pi",
        "pi",
        &list(&["-p", "{prompt}"]),
        "sonnet",
        "--model {model}",
    );
    assert_eq!(args, list(&["--model", "sonnet", "-p", "--model {model}"]));
}

#[test]
fn text_after_a_double_dash_is_not_read_as_a_flag() {
    assert_eq!(
        streamed("pi", "pi", &["-p", "--", "--model"], "sonnet"),
        list(&["--model", "sonnet", "-p", "--", "--model"])
    );
    assert_eq!(
        streamed("codex", "codex", &["--", "exec"], "o3"),
        list(&["--model", "o3", "--", "exec"])
    );
}

// tests/unit/features/settings/ai_provider_args_fields.test.ts checks that the
// settings form saves this file's content.
fn provider_saved_by_settings() -> AiProviderConfig {
    serde_json::from_str(include_str!(
        "../../tests/fixtures/ai/edited_claude_provider.json"
    ))
    .expect("the saved provider must match the Rust type")
}

#[test]
fn a_provider_saved_by_settings_runs_with_its_model_and_args() {
    let config = provider_saved_by_settings();
    let AiTransport::Cli {
        command,
        stream_args: Some(stream_args),
        ..
    } = &config.transport
    else {
        panic!("expected a streaming CLI transport");
    };

    let argv = streamed_text_args(
        &config.id,
        command,
        stream_args,
        config.model.as_deref().unwrap_or_default(),
        "the prompt",
    );

    assert_eq!(
        argv,
        list(&["--model", "opus", "-p", "--effort", "high", "--tools", ""])
    );
}

#[test]
fn a_model_reaches_the_command_line_of_the_iwe_config() {
    let written = iwe_config_for_provider(
        include_str!("../resources/iwe-default-config.toml"),
        &provider_saved_by_settings(),
    )
    .unwrap();
    let args: Vec<&str> = written
        .lines()
        .filter_map(|line| line.strip_prefix("args = "))
        .collect();
    assert_eq!(args, [r#"["--model", "opus", "-p", "--effort", "low"]"#; 5]);
}

#[cfg(unix)]
mod one_shot {
    use super::{list, AiProviderConfig, AiTransport};
    use crate::features::ai::service::{execute_cli, AiExecState};
    use std::os::unix::fs::PermissionsExt;

    const CODEX_ARGS: [&str; 8] = [
        "exec",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--ephemeral",
        "--output-last-message",
        "{output_file}",
        "-",
    ];

    async fn codex_argv(args: &[&str], model: Option<&str>) -> Vec<String> {
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("codex");
        std::fs::write(&program, "#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' \"$@\"\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();

        let config = AiProviderConfig {
            id: "codex".to_string(),
            name: "Codex".to_string(),
            transport: AiTransport::Cli {
                command: program.to_string_lossy().to_string(),
                args: list(args),
                stream_args: None,
                acp: None,
            },
            model: model.map(str::to_string),
            context_window_tokens: None,
            install_url: None,
            is_preset: Some(true),
        };
        let result = execute_cli(
            &AiExecState::default(),
            config,
            dir.path().to_string_lossy().to_string(),
            "note.md".to_string(),
            "the prompt".to_string(),
            Some(20),
            None,
        )
        .await
        .unwrap();
        assert!(result.success, "{:?}", result.error);
        result.output.lines().map(str::to_string).collect()
    }

    #[tokio::test]
    async fn a_model_reaches_the_one_shot_command_line() {
        let argv = codex_argv(&CODEX_ARGS, Some("gpt-5")).await;
        assert_eq!(argv[..4], list(&["exec", "--model", "gpt-5", "--skip-git-repo-check"]));
        assert_eq!(argv.last().map(String::as_str), Some("-"));
        assert_eq!(argv.len(), CODEX_ARGS.len() + 2);
    }

    #[tokio::test]
    async fn a_one_shot_run_with_no_model_keeps_its_args() {
        let argv = codex_argv(&CODEX_ARGS, None).await;
        assert_eq!(argv.len(), CODEX_ARGS.len());
        assert!(!argv.contains(&"--model".to_string()));
    }

    #[tokio::test]
    async fn edited_one_shot_args_reach_the_command_line() {
        let argv = codex_argv(&["exec", "-m", "o3", "-"], Some("gpt-5")).await;
        assert_eq!(argv, list(&["exec", "-m", "o3", "-"]));
    }
}

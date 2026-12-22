#![cfg(unix)]

use crate::features::ai::service::{AiProviderConfig, AiTransport};
use crate::features::markdown_lsp::provider::provider_for;
use crate::features::markdown_lsp::service::iwe_config_for_provider;
use crate::features::markdown_lsp::types::MarkdownLspProvider;
use crate::shared::lsp_client::LspClient;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

const RECORD_ENV: &str = "#!/bin/sh\nprintf '%s|%s' \"${OPENCODE_PERMISSION:-unset}\" \"${OPENCODE_DISABLE_PROJECT_CONFIG:-unset}\" > env.txt\n";

async fn recorded_server_env(provider: MarkdownLspProvider) -> String {
    let vault = tempfile::tempdir().unwrap();
    let server = vault.path().join("server");
    std::fs::write(&server, RECORD_ENV).unwrap();
    std::fs::set_permissions(&server, std::fs::Permissions::from_mode(0o755)).unwrap();

    let config = provider_for(provider).build_config(
        &server,
        "file:///vault",
        vault.path().to_str().unwrap(),
    );
    assert!(LspClient::start(config).await.is_err());

    std::fs::read_to_string(vault.path().join("env.txt")).unwrap()
}

fn iwe_config_with(command: &str, args: &[&str]) -> String {
    let provider = AiProviderConfig {
        id: "custom".to_string(),
        name: "custom".to_string(),
        transport: AiTransport::Cli {
            command: command.to_string(),
            args: args.iter().map(|arg| arg.to_string()).collect(),
            stream_args: None,
            acp: None,
        },
        model: None,
        context_window_tokens: None,
        install_url: None,
        is_preset: None,
    };
    let default_config = include_str!("../resources/iwe-default-config.toml");
    iwe_config_for_provider(default_config, &provider).unwrap()
}

fn assert_every_command_has_args(config: &str, expected: &str) {
    let args: Vec<&str> = config
        .lines()
        .filter_map(|line| line.strip_prefix("args = "))
        .collect();
    assert_eq!(args, [expected; 5]);
}

#[tokio::test]
async fn iwes_process_gets_the_opencode_lockdown() {
    let env = recorded_server_env(MarkdownLspProvider::Iwes).await;
    let (permission, project_config) = env.split_once('|').unwrap();

    let rules: serde_json::Value = serde_json::from_str(permission)
        .unwrap_or_else(|e| panic!("permission is not JSON: {permission:?}: {e}"));
    assert_eq!(rules["*"], "deny");
    assert_eq!(rules["bash"], "deny");
    assert_eq!(project_config, "1");
}

#[tokio::test]
async fn other_markdown_servers_do_not_get_the_opencode_lockdown() {
    for provider in [
        MarkdownLspProvider::MarkdownOxide,
        MarkdownLspProvider::Marksman,
    ] {
        assert_eq!(recorded_server_env(provider).await, "unset|unset");
    }
}

#[test]
fn iwe_config_disables_the_tools_of_pi() {
    let config = iwe_config_with("pi", &["-p"]);
    assert_every_command_has_args(&config, r#"["--no-tools", "-p"]"#);
}

#[test]
fn iwe_config_keeps_an_explicit_pi_tool_selection() {
    let config = iwe_config_with("/opt/bin/pi", &["-p", "--tools", "read"]);
    assert_every_command_has_args(&config, r#"["-p", "--tools", "read"]"#);
}

#[test]
fn iwe_config_keeps_the_args_of_another_program() {
    let config = iwe_config_with("opencode", &["run"]);
    assert_every_command_has_args(&config, r#"["run"]"#);
}

#[test]
fn only_the_iwe_server_config_has_an_environment_list() {
    let env_of = |provider| {
        provider_for(provider)
            .build_config(Path::new("server"), "file:///vault", "/vault")
            .env
    };

    assert!(!env_of(MarkdownLspProvider::Iwes).is_empty());
    assert!(env_of(MarkdownLspProvider::MarkdownOxide).is_empty());
    assert!(env_of(MarkdownLspProvider::Marksman).is_empty());
}

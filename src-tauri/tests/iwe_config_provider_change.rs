use crate::features::ai::service::{AiProviderConfig, AiTransport};
use crate::features::markdown_lsp::service::iwe_config_for_provider;

const DEFAULT_CONFIG: &str = include_str!("../resources/iwe-default-config.toml");

const USER_CONFIG: &str = r#"[commands]
inline = { run = "date" }

[commands.ai_translate]
run = "my-translate"

[actions.rewrite]
type = "transform"
title = "My rewrite"
command = "ai_translate"
"#;

pub(crate) fn provider(id: &str, transport: AiTransport) -> AiProviderConfig {
    AiProviderConfig {
        id: id.to_string(),
        name: id.to_string(),
        transport,
        model: Some("some-model".to_string()),
        context_window_tokens: None,
        install_url: None,
        is_preset: None,
    }
}

pub(crate) fn cli(command: &str, args: &[&str]) -> AiProviderConfig {
    provider(
        command,
        AiTransport::Cli {
            command: command.to_string(),
            args: args.iter().map(|arg| arg.to_string()).collect(),
            stream_args: None,
            acp: None,
        },
    )
}

pub(crate) fn api() -> AiProviderConfig {
    provider(
        "api",
        serde_json::from_value(serde_json::json!({
            "kind": "api", "base_url": "http://localhost:1/v1"
        }))
        .unwrap(),
    )
}

fn count(config: &str, prefix: &str) -> usize {
    config.lines().filter(|line| line.starts_with(prefix)).count()
}

#[test]
fn an_api_provider_turns_the_transforms_off() {
    let config = iwe_config_for_provider(DEFAULT_CONFIG, &api()).unwrap();

    assert_eq!(count(&config, "[commands."), 0);
    assert_eq!(count(&config, "type = \"transform\""), 0);
    assert_eq!(count(&config, "[actions.extract]"), 1);
    assert_eq!(count(&config, "[templates.default]"), 1);
    assert_eq!(iwe_config_for_provider(&config, &api()).unwrap(), config);
}

#[test]
fn the_next_cli_provider_turns_the_transforms_on_again() {
    let off = iwe_config_for_provider(DEFAULT_CONFIG, &api()).unwrap();

    let config = iwe_config_for_provider(&off, &cli("opencode", &["run"])).unwrap();

    assert_eq!(count(&config, "run = \"opencode\""), 5);
    assert_eq!(count(&config, "type = \"transform\""), 5);
    let again = iwe_config_for_provider(&config, &cli("opencode", &["run"])).unwrap();
    assert_eq!(again, config);
}

#[test]
fn an_api_provider_does_not_change_a_config_with_no_command_of_carbide() {
    for config in [USER_CONFIG, "[library]\npath = \"\"", ""] {
        assert_eq!(iwe_config_for_provider(config, &api()).unwrap(), config);
    }
}

#[test]
fn a_change_of_provider_keeps_the_commands_and_actions_of_the_user() {
    let config = iwe_config_for_provider(USER_CONFIG, &cli("opencode", &["run"])).unwrap();

    assert!(config.starts_with(USER_CONFIG), "{config}");
    assert_eq!(count(&config, "[actions.rewrite]"), 1);
    assert_eq!(count(&config, "[actions.summarize]"), 1);
    assert_eq!(count(&config, "[commands.ai_summarize]"), 1);
}

#[test]
fn commands_are_added_when_the_config_has_no_commands_header() {
    let user = "[commands.mine]\nrun = \"date\"\n";

    let config = iwe_config_for_provider(user, &cli("opencode", &["run"])).unwrap();

    assert!(config.starts_with(user), "{config}");
    assert_eq!(count(&config, "run = \"opencode\""), 5);
}

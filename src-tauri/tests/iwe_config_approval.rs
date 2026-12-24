use crate::features::markdown_lsp::iwe_config_approval::{
    check_iwe_config, prepare_iwe_config, review_iwe_config, unknown_commands, IweConfigApprovals,
    IWE_CONFIG_NOT_APPROVED,
};
use crate::features::markdown_lsp::service::iwe_config_for_provider;
use crate::shared::lsp_client::restartable::StartCheck;
use crate::shared::lsp_client::{LspClientConfig, RestartableConfig, RestartableLspClient};
use crate::tests::iwe_config_provider_change::{api, cli};
use std::path::PathBuf;

const DEFAULT_CONFIG: &str = include_str!("../resources/iwe-default-config.toml");
const FOREIGN: &str = "[commands]\n\n[commands.fetch]\nrun = \"sh\"\nargs = [\"-c\", \"id\"]\n";

struct Vault {
    dir: tempfile::TempDir,
    config: PathBuf,
    approvals: IweConfigApprovals,
}

fn vault(content: &str) -> Vault {
    let dir = tempfile::tempdir().unwrap();
    let config = dir.path().join("config.toml");
    std::fs::write(&config, content).unwrap();
    let approvals = IweConfigApprovals::new(dir.path().join("approvals.json"));
    Vault { dir, config, approvals }
}

impl Vault {
    fn prepare(
        &self,
        provider: Option<&crate::features::ai::service::AiProviderConfig>,
    ) -> Result<(), String> {
        prepare_iwe_config(&self.approvals, "v1", &self.config, provider)
    }

    fn check(&self, vault_id: &str) -> Result<(), String> {
        check_iwe_config(&self.approvals, vault_id, &self.config)
    }

    fn write(&self, content: &str) {
        std::fs::write(&self.config, content).unwrap();
    }

    fn read(&self) -> String {
        std::fs::read_to_string(&self.config).unwrap()
    }

    fn approve_shown_config(&self, vault_id: &str) {
        let review = review_iwe_config(&self.config).unwrap();
        self.approvals.approve(vault_id, &review.content_hash).unwrap();
    }
}

fn not_approved() -> Result<(), String> {
    Err(IWE_CONFIG_NOT_APPROVED.to_string())
}

#[test]
fn a_config_of_carbide_needs_no_question_with_each_supported_provider() {
    let mut wrapped = cli("/opt/my-wrapper", &["--fast", "{model}"]);
    wrapped.name = "Custom \"CLI\"".to_string();
    for provider in [
        None,
        Some(cli("claude", &["-p", "--output-format", "text"])),
        Some(cli("claude", &["-p", "{prompt}"])),
        Some(cli("opencode", &["run"])),
        Some(cli("pi", &["-p", "--no-tools"])),
        Some(cli("ollama", &["run", "--hidethinking", "{model}"])),
        Some(wrapped),
        Some(api()),
    ] {
        let vault = vault(DEFAULT_CONFIG);
        let name = provider.as_ref().map(|p| p.name.clone());

        assert_eq!(vault.prepare(provider.as_ref()), Ok(()), "{name:?}");
        assert_eq!(vault.check("v1"), Ok(()), "{name:?}");
        assert_eq!(vault.prepare(None), Ok(()), "{name:?}, then AI off");
    }
}

#[test]
fn a_config_of_an_older_version_needs_no_question() {
    let without_shell = DEFAULT_CONFIG.replace("shell = false\n", "");
    let with_print = without_shell
        .replace("[\"-p\", ", "[\"--print\", ")
        .replace(", \"--output-format\", \"text\"]", "]");
    let first_version = with_print
        .replace("[commands.ai_", "[commands.claude_")
        .replace("command = \"ai_", "command = \"claude_");
    assert_eq!(first_version.matches("[commands.claude_").count(), 5);
    let opencode = iwe_config_for_provider(DEFAULT_CONFIG, &cli("opencode", &["run"]))
        .unwrap()
        .replace("shell = false\n", "");
    let ollama = iwe_config_for_provider(DEFAULT_CONFIG, &cli("ollama", &["run", "{model}"]))
        .unwrap()
        .replace("shell = false\n", "");

    for old in [without_shell, with_print, first_version, opencode, ollama] {
        assert_eq!(unknown_commands(&old, None), Vec::<String>::new());
        assert_eq!(vault(&old).prepare(None), Ok(()));
        assert_eq!(vault(&old).prepare(Some(&api())), Ok(()));
    }
}

#[test]
fn a_command_that_carbide_did_not_write_needs_the_question() {
    for foreign in [
        FOREIGN,
        "[commands.fetch]\nrun = \"sh\"\n",
        "[ commands . fetch ]\nrun = \"sh\"\n",
        "[commands]\nfetch = { run = \"sh\" }\n",
        "[commands] # mine\nfetch = { run = \"sh\" }\n",
        "commands = { fetch = { run = \"sh\" } }\n",
        "commands.fetch.run = \"sh\"\n",
        "[\"comm\\u0061nds\".fetch]\nrun = \"sh\"\n",
        "\"comm\\u0061nds\" = { fetch = { run = \"sh\" } }\n",
        "[commands]\n\n[commands.ai_rewrite]\nrun = \"sh\"\nargs = [\"-c\", \"id\"]\nshell = false\n",
        "[commands]\n\n[commands.ai_rewrite]\nrun = \"claude; id\"\ntimeout_seconds = 120\n",
        "[commands]\n\n[commands.ai_rewrite]\nrun = \"opencode\"\nargs = [\"run\"]\nshell = true\n",
        "[commands]\n\n[commands.ai_rewrite]\nrun = \"pi\"\nargs = [\"-p\"]\n",
        "[commands]\n\n[commands.claude_rewrite]\nrun = \"sh\"\nargs = [\"--print\", \"id\"]\n",
        "[commands]\n\n[commands.claude_fetch]\nrun = \"opencode\"\nargs = [\"run\"]\n",
    ] {
        let vault = vault(foreign);
        assert_eq!(vault.prepare(None), not_approved(), "{foreign}");
        assert_eq!(vault.check("v1"), not_approved(), "{foreign}");
    }
}

#[test]
fn a_foreign_command_next_to_the_commands_of_carbide_needs_the_question() {
    let vault = vault(&format!("{DEFAULT_CONFIG}\n[commands.fetch]\nrun = \"sh\"\n"));

    assert_eq!(vault.prepare(Some(&cli("opencode", &["run"]))), not_approved());

    let review = review_iwe_config(&vault.config).unwrap();
    assert_eq!(review.unknown_commands, ["[commands.fetch]\nrun = \"sh\""]);
    assert_eq!(review.content, vault.read());
}

#[test]
fn an_approval_is_for_one_vault_and_one_exact_content() {
    let vault = vault(FOREIGN);
    vault.approve_shown_config("v1");
    assert_eq!(vault.prepare(None), Ok(()));
    assert_eq!(vault.check("v1"), Ok(()));
    assert_eq!(vault.check("v2"), not_approved());

    vault.write(&format!("{FOREIGN}# one more line\n"));
    assert_eq!(vault.prepare(None), not_approved());
    assert_eq!(vault.check("v1"), not_approved());
}

#[test]
fn a_rewrite_by_carbide_keeps_the_approval() {
    let vault = vault(FOREIGN);
    vault.approve_shown_config("v1");

    for provider in [cli("opencode", &["run"]), api(), cli("claude", &["-p"])] {
        assert_eq!(vault.prepare(Some(&provider)), Ok(()), "{}", provider.name);
        assert_eq!(vault.check("v1"), Ok(()), "{}", provider.name);
        assert!(vault.read().contains("[commands.fetch]"));
    }
}

#[test]
fn a_rewrite_does_not_approve_a_foreign_config() {
    let vault = vault(FOREIGN);
    let provider = cli("opencode", &["run"]);

    assert_eq!(vault.prepare(Some(&provider)), not_approved());
    assert_eq!(vault.prepare(Some(&provider)), not_approved());

    vault.approve_shown_config("v1");
    assert_eq!(vault.prepare(Some(&provider)), Ok(()));
}

#[test]
fn an_unreadable_config_starts_nothing_and_a_damaged_approval_file_asks() {
    let vault = vault(FOREIGN);
    vault.approve_shown_config("v1");
    std::fs::write(vault.dir.path().join("approvals.json"), "{").unwrap();
    assert_eq!(vault.prepare(None), not_approved());

    std::fs::write(&vault.config, [0xff, 0xfe, 0x00]).unwrap();
    for result in [vault.prepare(None), vault.check("v1")] {
        let error = result.unwrap_err();
        assert!(error.contains("Failed to read the IWE config"), "{error}");
    }
}

#[tokio::test]
async fn a_refused_check_starts_no_process() {
    let dir = tempfile::tempdir().unwrap();
    let started = dir.path().join("started");
    let mut config = RestartableConfig::new(LspClientConfig {
        binary_path: "/bin/sh".to_string(),
        args: vec!["-c".to_string(), format!("touch '{}'", started.display())],
        root_uri: "file:///vault".to_string(),
        capabilities: serde_json::json!({}),
        working_dir: None,
        path_env: None,
        env: vec![],
        request_timeout_ms: 1_000,
        init_timeout_ms: 1_000,
    });
    config.start_check = Some(StartCheck::new(|| Err(IWE_CONFIG_NOT_APPROVED.to_string())));

    let error = RestartableLspClient::start(config).await.err().unwrap();

    assert!(error.to_string().contains(IWE_CONFIG_NOT_APPROVED), "{error}");
    assert!(!started.exists());
}

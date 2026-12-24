#![cfg(unix)]
use crate::features::ai::service::{AiProviderConfig, AiTransport};
use crate::features::markdown_lsp::provider::ensure_iwe_config;
use crate::features::markdown_lsp::service::rewrite_iwe_config_file;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Path, PathBuf};

const DEFAULT_CONFIG: &str = include_str!("../resources/iwe-default-config.toml");
const OUTSIDE_TEXT: &str = "alias ll='ls -l'\n";

struct Setup {
    dir: tempfile::TempDir,
}

fn setup() -> Setup {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("vault/.iwe")).unwrap();
    std::fs::create_dir_all(dir.path().join("home")).unwrap();
    std::fs::write(dir.path().join("default.toml"), DEFAULT_CONFIG).unwrap();
    Setup { dir }
}

fn opencode() -> AiProviderConfig {
    AiProviderConfig {
        id: "custom".to_string(),
        name: "custom".to_string(),
        transport: AiTransport::Cli {
            command: "opencode".to_string(),
            args: vec!["run".to_string()],
            stream_args: None,
            acp: None,
        },
        model: None,
        context_window_tokens: None,
        install_url: None,
        is_preset: None,
    }
}

impl Setup {
    fn vault(&self) -> PathBuf {
        self.dir.path().join("vault")
    }

    fn config(&self) -> PathBuf {
        self.vault().join(".iwe/config.toml")
    }

    fn outside(&self, name: &str) -> PathBuf {
        self.dir.path().join("home").join(name)
    }

    fn prepare(&self) -> Result<(), String> {
        ensure_iwe_config(&self.dir.path().join("default.toml"), &self.vault())
    }

    async fn use_opencode(&self) -> Result<(), String> {
        rewrite_iwe_config_file(&self.vault(), &opencode()).await
    }
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap()
}

async fn assert_refused(setup: &Setup, named: &Path) {
    for result in [setup.prepare(), setup.use_opencode().await] {
        let error = result.expect_err("not refused");
        assert!(error.contains(&named.display().to_string()), "{error}");
    }
}

#[tokio::test]
async fn a_config_link_out_of_the_vault_gets_no_write_and_no_start() {
    for text in [OUTSIDE_TEXT, "# my commands\n", DEFAULT_CONFIG] {
        let setup = setup();
        let target = setup.outside("bashrc");
        std::fs::write(&target, text).unwrap();
        symlink("../../home/bashrc", setup.config()).unwrap();

        assert_refused(&setup, &setup.config()).await;
        assert_eq!(read(&target), text);
        assert_eq!(read(&setup.config()), text);
    }
}

#[tokio::test]
async fn a_chain_of_config_links_out_of_the_vault_gets_no_write_and_no_start() {
    let setup = setup();
    let target = setup.outside("bashrc");
    std::fs::write(&target, OUTSIDE_TEXT).unwrap();
    symlink(&target, setup.vault().join("second")).unwrap();
    symlink("../second", setup.config()).unwrap();

    assert_refused(&setup, &setup.config()).await;
    assert_eq!(read(&target), OUTSIDE_TEXT);
}

#[tokio::test]
async fn a_linked_iwe_folder_gets_no_write_and_no_start() {
    let setup = setup();
    std::fs::remove_dir(setup.vault().join(".iwe")).unwrap();
    symlink("../home", setup.vault().join(".iwe")).unwrap();

    assert_refused(&setup, &setup.vault().join(".iwe")).await;
    assert!(!setup.outside("config.toml").exists());

    std::fs::write(setup.outside("config.toml"), OUTSIDE_TEXT).unwrap();
    assert_refused(&setup, &setup.vault().join(".iwe")).await;
    assert_eq!(read(&setup.outside("config.toml")), OUTSIDE_TEXT);

    let inside = setup.vault().join("real.toml");
    std::fs::write(&inside, "[library]\n").unwrap();
    std::fs::remove_file(setup.outside("config.toml")).unwrap();
    symlink(&inside, setup.outside("config.toml")).unwrap();
    assert_refused(&setup, &setup.vault().join(".iwe")).await;
    assert_eq!(read(&inside), "[library]\n");
}

#[tokio::test]
async fn a_link_with_no_target_gets_no_write_and_no_start() {
    let config_link = setup();
    symlink("../../home/new", config_link.config()).unwrap();
    assert_refused(&config_link, &config_link.config()).await;
    assert!(!config_link.outside("new").exists());
    assert!(config_link.config().symlink_metadata().unwrap().is_symlink());

    let folder_link = setup();
    let folder = folder_link.vault().join(".iwe");
    std::fs::remove_dir(&folder).unwrap();
    symlink("../home/new", &folder).unwrap();
    assert_refused(&folder_link, &folder).await;
    assert!(!folder_link.outside("new").exists());
}

#[tokio::test]
async fn a_config_link_in_the_vault_stays_a_link() {
    let setup = setup();
    let real = setup.vault().join("iwe.toml");
    std::fs::write(&real, "[library]\npath = \"notes\"\n").unwrap();
    symlink("../iwe.toml", setup.config()).unwrap();

    setup.prepare().unwrap();
    setup.use_opencode().await.unwrap();

    assert!(setup.config().symlink_metadata().unwrap().is_symlink());
    assert!(read(&real).starts_with("[library]\npath = \"notes\"\n"));
    assert!(read(&real).contains("run = \"opencode\""));
}

#[test]
fn a_vault_with_no_config_gets_the_default_config() {
    let setup = setup();
    std::fs::remove_dir(setup.vault().join(".iwe")).unwrap();

    setup.prepare().unwrap();

    assert_eq!(read(&setup.config()), DEFAULT_CONFIG);
}

#[tokio::test]
async fn a_config_with_no_commands_table_keeps_each_line_of_the_user() {
    for user in [
        "# mine\n[library]\npath = \"notes\"\n\n[markdown]\nrefs_extension = \".md\"",
        "[commands.fetch]\nrun = \"fetch\"\n",
    ] {
        let setup = setup();
        std::fs::write(setup.config(), user).unwrap();
        std::fs::set_permissions(setup.config(), std::fs::Permissions::from_mode(0o640)).unwrap();

        setup.prepare().unwrap();

        let config = read(&setup.config());
        assert_eq!(config, format!("{user}\n[commands]\n"));
        setup.prepare().unwrap();
        assert_eq!(read(&setup.config()), config);
        setup.use_opencode().await.unwrap();
        for line in user.lines() {
            assert!(read(&setup.config()).contains(line), "{line}");
        }
        assert!(read(&setup.config()).contains("[commands.ai_rewrite]"));
        let mode = std::fs::metadata(setup.config()).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o640);
    }
}

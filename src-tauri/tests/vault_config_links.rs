use crate::features::git::service::git_init_repo_inner;
use crate::features::lint::config::{config_path, write_default_config, write_merged_config};
use crate::features::notes::trash::{move_to_trash, restore_from_trash};
use crate::features::vault::link_approval::open_question;
use crate::shared::vault_approvals::VaultApprovals;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::PathBuf;
use tempfile::TempDir;

const VAULT_ID: &str = "vault-a";

struct Setup {
    vault: TempDir,
    outside: TempDir,
    app: TempDir,
}

impl Setup {
    fn new() -> Self {
        let setup = Self {
            vault: tempfile::tempdir().unwrap(),
            outside: tempfile::tempdir().unwrap(),
            app: tempfile::tempdir().unwrap(),
        };
        fs::create_dir(setup.in_vault(".carbide")).unwrap();
        setup
    }

    fn in_vault(&self, path: &str) -> PathBuf {
        self.vault.path().join(path)
    }

    fn approvals(&self) -> VaultApprovals {
        VaultApprovals::new(self.app.path().join("approvals.json"))
    }

    fn approve_links(&self) {
        let question = open_question(&self.approvals(), VAULT_ID, self.vault.path()).unwrap();
        self.approvals().approve(VAULT_ID, &question.unwrap().links_hash).unwrap();
    }

    fn write_lint_overrides(&self) -> Result<(), String> {
        write_merged_config(&self.approvals(), VAULT_ID, self.vault.path(), "[MD001]")
            .map_err(|e| e.to_string())
    }

    fn foreign(&self) -> PathBuf {
        self.outside.path().join("foreign")
    }
}

#[test]
fn the_default_lint_config_creates_no_file_behind_a_dead_link() {
    let setup = Setup::new();
    let config = config_path(setup.vault.path());
    symlink(setup.foreign(), &config).unwrap();

    let error = write_default_config(setup.vault.path()).unwrap_err().to_string();

    assert!(error.contains(config.to_str().unwrap()), "{error}");
    assert!(!setup.foreign().exists());
}

#[test]
fn a_lint_config_with_overrides_does_not_go_through_a_link_out_of_the_vault() {
    for target_exists in [true, false] {
        let setup = Setup::new();
        let config = config_path(setup.vault.path());
        if target_exists {
            fs::write(setup.foreign(), "foreign").unwrap();
        }
        symlink(setup.foreign(), &config).unwrap();

        let error = setup.write_lint_overrides().unwrap_err();

        assert!(error.contains(config.to_str().unwrap()), "{error}");
        let foreign = fs::read_to_string(setup.foreign()).ok();
        assert_eq!(foreign.as_deref(), target_exists.then_some("foreign"));
    }
}

#[test]
fn a_lint_config_link_in_the_vault_stays_a_link() {
    let setup = Setup::new();
    let config = config_path(setup.vault.path());
    fs::write(setup.in_vault("rumdl.toml"), "old").unwrap();
    symlink("../rumdl.toml", &config).unwrap();

    setup.write_lint_overrides().unwrap();

    assert!(config.is_symlink());
    let content = fs::read_to_string(setup.in_vault("rumdl.toml")).unwrap();
    assert!(content.contains("[MD001]"), "{content}");
}

#[test]
fn a_lint_config_with_overrides_does_not_replace_a_file_in_a_linked_app_folder() {
    for foreign in [Some("foreign"), None] {
        let setup = Setup::new();
        let target = setup.outside.path().join(".rumdl.toml");
        if let Some(text) = foreign {
            fs::write(&target, text).unwrap();
        }
        fs::remove_dir(setup.in_vault(".carbide")).unwrap();
        symlink(setup.outside.path(), setup.in_vault(".carbide")).unwrap();

        let error = setup.write_lint_overrides().unwrap_err();

        assert!(error.contains(setup.in_vault(".carbide").to_str().unwrap()), "{error}");
        assert_eq!(fs::read_to_string(&target).ok().as_deref(), foreign);
    }
}

#[test]
fn a_lint_config_with_overrides_goes_through_a_link_that_the_user_approved() {
    for linked in [".carbide", ".carbide/.rumdl.toml"] {
        let setup = Setup::new();
        let target = setup.outside.path().join(".rumdl.toml");
        fs::write(&target, "old").unwrap();
        if linked == ".carbide" {
            fs::remove_dir(setup.in_vault(linked)).unwrap();
            symlink(setup.outside.path(), setup.in_vault(linked)).unwrap();
        } else {
            symlink(&target, setup.in_vault(linked)).unwrap();
        }
        setup.approve_links();

        setup.write_lint_overrides().unwrap();

        assert!(setup.in_vault(linked).is_symlink(), "{linked}");
        let content = fs::read_to_string(&target).unwrap();
        assert!(content.contains("[MD001]"), "{linked}: {content}");
    }
}

#[test]
fn an_approval_does_not_cover_a_lint_config_link_that_changed_later() {
    let setup = Setup::new();
    fs::write(setup.foreign(), "foreign").unwrap();
    symlink(setup.outside.path().join("approved"), setup.in_vault(".carbide/other")).unwrap();
    setup.approve_links();
    symlink(setup.foreign(), config_path(setup.vault.path())).unwrap();

    setup.write_lint_overrides().unwrap_err();

    assert_eq!(fs::read_to_string(setup.foreign()).unwrap(), "foreign");
}

#[test]
fn the_default_lint_config_does_not_replace_a_file_in_a_linked_app_folder() {
    let setup = Setup::new();
    let target = setup.outside.path().join(".rumdl.toml");
    fs::write(&target, "foreign").unwrap();
    fs::remove_dir(setup.in_vault(".carbide")).unwrap();
    symlink(setup.outside.path(), setup.in_vault(".carbide")).unwrap();

    write_default_config(setup.vault.path()).unwrap();

    assert_eq!(fs::read_to_string(target).unwrap(), "foreign");
}

#[test]
fn a_new_repository_creates_no_file_behind_a_dead_git_ignore_link() {
    let setup = Setup::new();
    let git_ignore = setup.in_vault(".gitignore");
    symlink(setup.foreign(), &git_ignore).unwrap();

    let error = git_init_repo_inner(setup.vault.path().to_string_lossy().into()).unwrap_err();

    assert!(error.contains(git_ignore.to_str().unwrap()), "{error}");
    assert!(!setup.foreign().exists());
    assert!(!setup.in_vault(".git").exists());
}

#[test]
fn a_delete_works_and_creates_no_file_behind_a_dead_git_ignore_link_in_the_trash() {
    let setup = Setup::new();
    let trash = setup.in_vault(".carbide/trash");
    fs::create_dir(&trash).unwrap();
    symlink(setup.foreign(), trash.join(".gitignore")).unwrap();
    fs::write(setup.in_vault("note.md"), "text").unwrap();

    let entry = move_to_trash(&trash, &setup.in_vault("note.md"), "note.md", 1).unwrap();

    assert!(!setup.foreign().exists());
    assert!(!setup.in_vault("note.md").exists());
    restore_from_trash(&trash, setup.vault.path(), &entry.trash_id).unwrap();
    assert_eq!(fs::read_to_string(setup.in_vault("note.md")).unwrap(), "text");
}

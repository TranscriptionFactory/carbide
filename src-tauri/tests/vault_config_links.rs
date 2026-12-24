use crate::features::git::service::git_init_repo_inner;
use crate::features::lint::config::{config_path, write_default_config, write_merged_config};
use crate::features::notes::trash::{move_to_trash, restore_from_trash};
use std::fs;
use std::os::unix::fs::symlink;
use std::path::PathBuf;
use tempfile::TempDir;

struct Setup {
    vault: TempDir,
    outside: TempDir,
}

impl Setup {
    fn new() -> Self {
        let setup = Self {
            vault: tempfile::tempdir().unwrap(),
            outside: tempfile::tempdir().unwrap(),
        };
        fs::create_dir(setup.in_vault(".carbide")).unwrap();
        setup
    }

    fn in_vault(&self, path: &str) -> PathBuf {
        self.vault.path().join(path)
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

        let error = write_merged_config(setup.vault.path(), "[MD001]").unwrap_err().to_string();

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

    write_merged_config(setup.vault.path(), "[MD001]").unwrap();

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

        let error = write_merged_config(setup.vault.path(), "[MD001]").unwrap_err().to_string();

        assert!(error.contains(setup.in_vault(".carbide").to_str().unwrap()), "{error}");
        assert_eq!(fs::read_to_string(&target).ok().as_deref(), foreign);
    }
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

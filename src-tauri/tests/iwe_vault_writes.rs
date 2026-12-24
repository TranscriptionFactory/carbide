#![cfg(unix)]
use crate::features::ai::service::AiProviderConfig;
use crate::features::markdown_lsp::iwe_config_approval::{
    IweConfigApprovals, IWE_CONFIG_NOT_APPROVED,
};
use crate::features::markdown_lsp::provider::{ensure_vault_config, IweStartup, PreflightError};
use crate::features::markdown_lsp::service::apply_workspace_edit;
use crate::tests::iwe_config_provider_change::{api, cli};
use serde_json::json;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Path, PathBuf};

const DEFAULT_CONFIG: &str = include_str!("../resources/iwe-default-config.toml");
const OUTSIDE_TEXT: &str = "alias ll='ls -l'\n";
const FOREIGN: &str = "[commands.fetch]\nrun = \"sh\"\n";

struct Setup {
    dir: tempfile::TempDir,
}

fn setup() -> Setup {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("vault/.iwe")).unwrap();
    std::fs::create_dir_all(dir.path().join("home")).unwrap();
    let binary = dir.path().join("iwes");
    std::fs::write(&binary, "#!/bin/sh\n").unwrap();
    std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755)).unwrap();
    Setup { dir }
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

    async fn start(&self, provider: Option<&AiProviderConfig>) -> Result<(), PreflightError> {
        IweStartup {
            approvals: IweConfigApprovals::new(self.dir.path().join("approvals.json")),
            vault_id: "v1",
            provider_config: provider,
        }
        .preflight(
            || Ok(DEFAULT_CONFIG.to_string()),
            &self.vault(),
            &self.dir.path().join("iwes"),
        )
        .await
    }
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap()
}

fn uri(path: &Path) -> String {
    url::Url::from_file_path(path).unwrap().to_string()
}

async fn assert_refused(setup: &Setup, named: &Path) {
    for provider in [None, Some(cli("opencode", &["run"])), Some(api())] {
        let result = setup.start(provider.as_ref()).await;
        let Err(PreflightError::Refused(error)) = result else {
            panic!("not refused: {result:?}");
        };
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

    assert_eq!(setup.start(Some(&cli("opencode", &["run"]))).await, Ok(()));

    assert!(setup.config().symlink_metadata().unwrap().is_symlink());
    assert!(read(&real).starts_with("[library]\npath = \"notes\"\n"));
    assert!(read(&real).contains("[commands.ai_rewrite]"));
}

#[tokio::test]
async fn a_link_at_the_temporary_name_is_not_followed() {
    let setup = setup();
    let target = setup.outside("bashrc");
    std::fs::write(&target, OUTSIDE_TEXT).unwrap();
    symlink(&target, setup.vault().join(".iwe/config.toml.tmp")).unwrap();

    assert_eq!(setup.start(Some(&cli("opencode", &["run"]))).await, Ok(()));

    assert_eq!(read(&target), OUTSIDE_TEXT);
    assert!(read(&setup.config()).contains("run = \"opencode\""));
}

#[tokio::test]
async fn a_vault_with_no_config_gets_the_default_config() {
    let setup = setup();
    std::fs::remove_dir(setup.vault().join(".iwe")).unwrap();

    assert_eq!(setup.start(None).await, Ok(()));

    assert_eq!(read(&setup.config()), DEFAULT_CONFIG);
}

#[tokio::test]
async fn a_config_with_no_commands_keeps_each_line_of_the_user() {
    let user = "# mine\n[library]\npath = \"notes\"\n\n[markdown]\nrefs_extension = \".md\"";
    for provider in [None, Some(api()), Some(cli("opencode", &["run"]))] {
        let setup = setup();
        std::fs::write(setup.config(), user).unwrap();
        std::fs::set_permissions(setup.config(), std::fs::Permissions::from_mode(0o640)).unwrap();

        assert_eq!(setup.start(provider.as_ref()).await, Ok(()));

        let config = read(&setup.config());
        assert!(config.starts_with(&format!("{user}\n")), "{config}");
        assert!(config.contains("[commands"), "{config}");
        assert!(!config.contains("run = \"claude\""), "{config}");
        assert_eq!(setup.start(provider.as_ref()).await, Ok(()));
        assert_eq!(read(&setup.config()), config);
        let mode = std::fs::metadata(setup.config()).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o640);
    }
}

#[tokio::test]
async fn a_foreign_command_gets_no_write_before_the_approval() {
    let setup = setup();
    std::fs::write(setup.config(), FOREIGN).unwrap();

    for provider in [None, Some(cli("opencode", &["run"]))] {
        let refused = PreflightError::Refused(IWE_CONFIG_NOT_APPROVED.to_string());
        assert_eq!(setup.start(provider.as_ref()).await, Err(refused));
        assert_eq!(read(&setup.config()), FOREIGN);
    }
}

#[test]
fn a_default_config_does_not_go_through_a_dead_link() {
    let setup = setup();
    let config = setup.vault().join(".moxide.toml");
    symlink("../home/new", &config).unwrap();

    let error =
        ensure_vault_config(&setup.vault(), &config, || Ok(String::new())).unwrap_err();

    assert!(error.contains(&config.display().to_string()), "{error}");
    assert!(!setup.outside("new").exists());
}

#[tokio::test]
async fn an_edit_of_the_server_does_not_leave_the_vault() {
    let setup = setup();
    let vault = setup.vault();
    let note = setup.outside("note.md");
    std::fs::write(&note, "one\n").unwrap();
    symlink(&note, vault.join("linked.md")).unwrap();
    symlink("../home", vault.join("folder")).unwrap();
    symlink("../home/new.md", vault.join("dead.md")).unwrap();
    std::fs::write(vault.join("own.md"), "own\n").unwrap();
    let edits = json!([{
        "range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 3}},
        "newText": "two"
    }]);

    let mut operations = vec![
        json!({"kind": "rename", "oldUri": uri(&vault.join("own.md")), "newUri": uri(&vault.join("folder/own.md"))}),
        json!({"kind": "rename", "oldUri": uri(&vault.join("folder/note.md")), "newUri": uri(&vault.join("taken.md"))}),
        json!({"kind": "delete", "uri": uri(&vault.join("folder/note.md"))}),
        json!({"kind": "delete", "uri": uri(&note)}),
        json!({"kind": "create", "uri": uri(&vault.join("dead.md"))}),
        json!({"kind": "create", "uri": uri(&vault.join("folder/sub/new.md"))}),
    ];
    for path in [vault.join("linked.md"), vault.join("folder/note.md"), note.clone()] {
        operations.push(json!({"kind": "create", "uri": uri(&path)}));
        operations.push(json!({"textDocument": {"uri": uri(&path)}, "edits": edits}));
        operations.push(json!({"changes": {uri(&path): edits}}));
    }
    for operation in operations {
        let edit = match operation.get("changes") {
            Some(_) => operation.clone(),
            None => json!({"documentChanges": [operation]}),
        };
        let result = apply_workspace_edit(&vault, &edit).await.unwrap();
        assert_eq!(result.errors.len(), 1, "{operation}");
        assert!(result.files_modified.is_empty(), "{operation}");
        assert_eq!(read(&note), "one\n", "{operation}");
        assert_eq!(std::fs::read_dir(setup.outside("")).unwrap().count(), 1, "{operation}");
        assert_eq!(read(&vault.join("own.md")), "own\n", "{operation}");
    }
}

#[tokio::test]
async fn an_edit_of_the_server_in_the_vault_is_applied() {
    let setup = setup();
    let vault = setup.vault();
    std::fs::write(vault.join("real.md"), "one\n").unwrap();
    symlink("real.md", vault.join("alias.md")).unwrap();
    let outside = setup.outside("note.md");
    std::fs::write(&outside, "one\n").unwrap();
    symlink(&outside, vault.join("linked.md")).unwrap();

    let result = apply_workspace_edit(
        &vault,
        &json!({"documentChanges": [
            {"textDocument": {"uri": uri(&vault.join("alias.md"))}, "edits": [{
                "range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 3}},
                "newText": "two"
            }]},
            {"kind": "create", "uri": uri(&vault.join("a/b/new.md"))},
            {"kind": "rename", "oldUri": uri(&vault.join("real.md")), "newUri": uri(&vault.join("c/moved.md"))},
            {"kind": "delete", "uri": uri(&vault.join("linked.md"))},
        ]}),
    )
    .await
    .unwrap();

    assert_eq!(result.errors, Vec::<String>::new());
    assert_eq!(read(&vault.join("c/moved.md")), "two\n");
    assert_eq!(read(&vault.join("a/b/new.md")), "");
    assert!(vault.join("linked.md").symlink_metadata().is_err());
    assert_eq!(read(&outside), "one\n");
}

fn replace_one(path: &Path) -> serde_json::Value {
    json!({"textDocument": {"uri": uri(path)}, "edits": [{
        "range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 3}},
        "newText": "two"
    }]})
}

#[tokio::test]
async fn an_edit_with_one_refused_path_changes_nothing() {
    let setup = setup();
    let vault = setup.vault();
    let outside = setup.outside("note.md");
    std::fs::write(&outside, "one\n").unwrap();
    symlink("../home", vault.join("work")).unwrap();
    std::fs::write(vault.join("index.md"), "one\n").unwrap();
    std::fs::write(vault.join("own.md"), "own\n").unwrap();
    let linked = vault.join("work/note.md");

    for refused in [
        json!({"kind": "delete", "uri": uri(&linked)}),
        json!({"kind": "create", "uri": uri(&vault.join("work/new.md"))}),
        json!({"kind": "rename", "oldUri": uri(&linked), "newUri": uri(&vault.join("in.md"))}),
        json!({"kind": "rename", "oldUri": uri(&vault.join("own.md")), "newUri": uri(&vault.join("work/own.md"))}),
        replace_one(&linked),
    ] {
        let edit = json!({"documentChanges": [
            replace_one(&vault.join("index.md")),
            {"kind": "create", "uri": uri(&vault.join("new.md"))},
            {"kind": "delete", "uri": uri(&vault.join("own.md"))},
            refused,
        ]});
        let result = apply_workspace_edit(&vault, &edit).await.unwrap();

        assert_eq!(result.errors.len(), 1, "{refused}: {:?}", result.errors);
        assert!(result.errors[0].contains("/vault/work"), "{:?}", result.errors);
        assert!(result.files_modified.is_empty(), "{refused}");
        assert!(result.files_created.is_empty(), "{refused}");
        assert!(result.files_deleted.is_empty(), "{refused}");
        assert_eq!(read(&vault.join("index.md")), "one\n", "{refused}");
        assert_eq!(read(&vault.join("own.md")), "own\n", "{refused}");
        assert!(!vault.join("new.md").exists(), "{refused}");
        assert_eq!(read(&outside), "one\n", "{refused}");
    }
}

#[tokio::test]
async fn a_refused_path_in_the_changes_map_stops_the_full_edit() {
    let setup = setup();
    let vault = setup.vault();
    std::fs::write(setup.outside("note.md"), "one\n").unwrap();
    symlink("../home", vault.join("work")).unwrap();
    std::fs::write(vault.join("index.md"), "one\n").unwrap();
    let edits = &replace_one(&vault.join("index.md"))["edits"];

    let result = apply_workspace_edit(
        &vault,
        &json!({
            "documentChanges": [replace_one(&vault.join("index.md"))],
            "changes": { uri(&vault.join("work/note.md")): edits },
        }),
    )
    .await
    .unwrap();

    assert_eq!(result.errors.len(), 1);
    assert!(result.files_modified.is_empty());
    assert_eq!(read(&vault.join("index.md")), "one\n");
}

#[tokio::test]
async fn an_edit_after_a_rename_of_a_link_out_of_the_vault_changes_nothing() {
    let setup = setup();
    let vault = setup.vault();
    let outside = setup.outside("note.md");
    std::fs::write(&outside, "one\n").unwrap();
    symlink(&outside, vault.join("linked.md")).unwrap();
    std::fs::write(vault.join("index.md"), "one\n").unwrap();

    let result = apply_workspace_edit(
        &vault,
        &json!({"documentChanges": [
            replace_one(&vault.join("index.md")),
            {"kind": "rename", "oldUri": uri(&vault.join("linked.md")), "newUri": uri(&vault.join("moved.md"))},
            replace_one(&vault.join("moved.md")),
        ]}),
    )
    .await
    .unwrap();

    assert_eq!(result.errors.len(), 1);
    assert_eq!(read(&vault.join("index.md")), "one\n");
    assert!(vault.join("linked.md").symlink_metadata().is_ok());
    assert_eq!(read(&outside), "one\n");
}

#[tokio::test]
async fn a_rename_and_an_edit_of_the_new_name_are_applied() {
    let setup = setup();
    let vault = setup.vault();
    std::fs::write(vault.join("old.md"), "one\n").unwrap();

    let result = apply_workspace_edit(
        &vault,
        &json!({"documentChanges": [
            {"kind": "rename", "oldUri": uri(&vault.join("old.md")), "newUri": uri(&vault.join("a/new.md"))},
            replace_one(&vault.join("a/new.md")),
        ]}),
    )
    .await
    .unwrap();

    assert_eq!(result.errors, Vec::<String>::new());
    assert_eq!(read(&vault.join("a/new.md")), "two\n");
}

fn operation(kind: &str, vault: &Path, target: &str, options: serde_json::Value) -> serde_json::Value {
    let mut operation = match kind {
        "create" => json!({"kind": "create", "uri": uri(&vault.join(target))}),
        _ => json!({
            "kind": "rename",
            "oldUri": uri(&vault.join("source.md")),
            "newUri": uri(&vault.join(target)),
        }),
    };
    if !options.is_null() {
        operation["options"] = options;
    }
    operation
}

fn vault_with_taken_name(setup: &Setup) -> PathBuf {
    let vault = setup.vault();
    std::fs::write(vault.join("index.md"), "one\n").unwrap();
    std::fs::write(vault.join("source.md"), "source\n").unwrap();
    std::fs::write(vault.join("ideas.md"), "ideas\n").unwrap();
    vault
}

#[tokio::test]
async fn a_create_or_a_rename_onto_a_note_that_exists_changes_nothing() {
    for kind in ["create", "rename"] {
        for options in [json!(null), json!({}), json!({"overwrite": false})] {
            let setup = setup();
            let vault = vault_with_taken_name(&setup);

            let result = apply_workspace_edit(
                &vault,
                &json!({"documentChanges": [
                    replace_one(&vault.join("index.md")),
                    operation(kind, &vault, "ideas.md", options.clone()),
                ]}),
            )
            .await
            .unwrap();

            assert_eq!(result.errors.len(), 1, "{kind} {options}: {:?}", result.errors);
            assert!(result.errors[0].contains("ideas.md"), "{:?}", result.errors);
            assert!(result.files_modified.is_empty(), "{kind} {options}");
            assert!(result.files_created.is_empty(), "{kind} {options}");
            assert!(result.files_deleted.is_empty(), "{kind} {options}");
            assert_eq!(read(&vault.join("ideas.md")), "ideas\n", "{kind} {options}");
            assert_eq!(read(&vault.join("source.md")), "source\n", "{kind} {options}");
            assert_eq!(read(&vault.join("index.md")), "one\n", "{kind} {options}");
        }
    }
}

#[tokio::test]
async fn an_operation_that_ignores_a_note_that_exists_does_nothing() {
    for kind in ["create", "rename"] {
        let setup = setup();
        let vault = vault_with_taken_name(&setup);

        let result = apply_workspace_edit(
            &vault,
            &json!({"documentChanges": [
                operation(kind, &vault, "ideas.md", json!({"ignoreIfExists": true})),
                replace_one(&vault.join("index.md")),
            ]}),
        )
        .await
        .unwrap();

        assert_eq!(result.errors, Vec::<String>::new(), "{kind}");
        assert!(result.files_created.is_empty(), "{kind}");
        assert!(result.files_deleted.is_empty(), "{kind}");
        assert_eq!(read(&vault.join("ideas.md")), "ideas\n", "{kind}");
        assert_eq!(read(&vault.join("source.md")), "source\n", "{kind}");
        assert_eq!(read(&vault.join("index.md")), "two\n", "{kind}");
    }
}

#[tokio::test]
async fn an_operation_with_overwrite_replaces_the_note() {
    let overwrite = json!({"overwrite": true, "ignoreIfExists": true});
    for (kind, text) in [("create", ""), ("rename", "source\n")] {
        let setup = setup();
        let vault = vault_with_taken_name(&setup);

        let edit = json!({"documentChanges": [operation(kind, &vault, "ideas.md", overwrite.clone())]});
        let result = apply_workspace_edit(&vault, &edit).await.unwrap();

        assert_eq!(result.errors, Vec::<String>::new(), "{kind}");
        assert_eq!(result.files_created.len(), 1, "{kind}");
        assert_eq!(read(&vault.join("ideas.md")), text, "{kind}");
        assert_eq!(vault.join("source.md").exists(), kind == "create");
    }
}

#[tokio::test]
async fn a_name_that_an_earlier_step_of_the_edit_frees_can_be_used() {
    for free in ["delete", "rename"] {
        for kind in ["create", "rename"] {
            let setup = setup();
            let vault = vault_with_taken_name(&setup);
            let ideas = uri(&vault.join("ideas.md"));
            let first = match free {
                "delete" => json!({"kind": "delete", "uri": ideas}),
                _ => json!({"kind": "rename", "oldUri": ideas, "newUri": uri(&vault.join("old.md"))}),
            };

            let result = apply_workspace_edit(
                &vault,
                &json!({"documentChanges": [first, operation(kind, &vault, "ideas.md", json!(null))]}),
            )
            .await
            .unwrap();

            assert_eq!(result.errors, Vec::<String>::new(), "{free} {kind}");
            let text = if kind == "create" { "" } else { "source\n" };
            assert_eq!(read(&vault.join("ideas.md")), text, "{free} {kind}");
            assert_eq!(vault.join("old.md").exists(), free == "rename");
        }
    }
}

#[tokio::test]
async fn a_name_that_an_earlier_step_of_the_edit_takes_is_refused() {
    let setup = setup();
    let vault = vault_with_taken_name(&setup);

    let result = apply_workspace_edit(
        &vault,
        &json!({"documentChanges": [
            {"kind": "create", "uri": uri(&vault.join("new.md"))},
            operation("rename", &vault, "new.md", json!(null)),
        ]}),
    )
    .await
    .unwrap();

    assert_eq!(result.errors.len(), 1, "{:?}", result.errors);
    assert!(!vault.join("new.md").exists());
    assert_eq!(read(&vault.join("source.md")), "source\n");
}

#[tokio::test]
async fn a_rename_that_changes_only_the_case_of_the_name_is_applied() {
    let setup = setup();
    let vault = vault_with_taken_name(&setup);

    let result = apply_workspace_edit(
        &vault,
        &json!({"documentChanges": [operation("rename", &vault, "Source.md", json!(null))]}),
    )
    .await
    .unwrap();

    assert_eq!(result.errors, Vec::<String>::new());
    let names: Vec<_> = std::fs::read_dir(&vault).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert!(names.contains(&"Source.md".into()), "{names:?}");
    assert!(!names.contains(&"source.md".into()), "{names:?}");
}

// The old and the new name are one entry on a file system that ignores the case.
// The same name twice gives that state on each file system.
#[tokio::test]
async fn a_rename_onto_the_same_entry_is_applied() {
    let setup = setup();
    let vault = vault_with_taken_name(&setup);

    let result = apply_workspace_edit(
        &vault,
        &json!({"documentChanges": [operation("rename", &vault, "source.md", json!(null))]}),
    )
    .await
    .unwrap();

    assert_eq!(result.errors, Vec::<String>::new());
    assert_eq!(read(&vault.join("source.md")), "source\n");
}

#[tokio::test]
async fn a_rename_of_a_link_onto_its_target_is_refused() {
    let setup = setup();
    let vault = vault_with_taken_name(&setup);
    std::fs::remove_file(vault.join("source.md")).unwrap();
    symlink("ideas.md", vault.join("source.md")).unwrap();

    let edit = json!({"documentChanges": [operation("rename", &vault, "ideas.md", json!(null))]});
    let result = apply_workspace_edit(&vault, &edit).await.unwrap();

    assert_eq!(result.errors.len(), 1);
    assert_eq!(read(&vault.join("ideas.md")), "ideas\n");
}

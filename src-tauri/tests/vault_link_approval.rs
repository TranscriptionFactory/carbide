#![cfg(unix)]

use crate::features::mcp::cli_routes::refuse_vault_links;
use crate::features::mcp::router::McpRouter;
use crate::features::notes::trash::{
    delete_entries, list_trash, move_to_trash, purge_expired, restore_from_trash, trash_root,
    TRASH_GRACE_MS,
};
use crate::features::vault::link_approval::{
    check_open, open_question, outside_links, refusal_without_question, trash_root_behind_link,
    OutsideLink, VaultLinkQuestion,
};
use crate::shared::storage::{now_ms, VaultMode};
use crate::shared::vault_approvals::VaultApprovals;
use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use axum::routing::post;
use axum::Router;
use serde_json::json;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tempfile::TempDir;
use tower::ServiceExt;

const VAULT_ID: &str = "vault-a";

struct Setup {
    _dir: TempDir,
    area: PathBuf,
    vault: PathBuf,
    approvals: VaultApprovals,
}

impl Setup {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let area = dir.path().canonicalize().unwrap();
        let vault = area.join("vault");
        fs::create_dir(&vault).unwrap();
        fs::create_dir(area.join("outside")).unwrap();
        fs::write(area.join("outside/mine.txt"), "mine").unwrap();
        let approvals = VaultApprovals::new(area.join("app/approvals.json"));
        fs::create_dir(area.join("app")).unwrap();
        Self { _dir: dir, area, vault, approvals }
    }

    fn with_state_folder() -> Self {
        let setup = Self::new();
        fs::create_dir(setup.vault.join(".carbide")).unwrap();
        setup
    }

    fn with_linked_state_folder() -> Self {
        let setup = Self::new();
        setup.link(".carbide", setup.outside());
        setup
    }

    fn outside(&self) -> PathBuf {
        self.area.join("outside")
    }

    fn link(&self, path: &str, target: impl AsRef<Path>) {
        symlink(target, self.vault.join(path)).unwrap();
    }

    fn links(&self) -> Vec<(String, PathBuf)> {
        outside_links(&self.vault)
            .unwrap()
            .into_iter()
            .map(|link| (link.path, PathBuf::from(link.target)))
            .collect()
    }

    fn question(&self) -> Option<VaultLinkQuestion> {
        open_question(&self.approvals, VAULT_ID, &self.vault).unwrap()
    }

    fn approve(&self) {
        let question = self.question().expect("a question");
        self.approvals.approve(VAULT_ID, &question.links_hash).unwrap();
        assert_eq!(self.question(), None);
    }

    fn plain_trash(&self) -> PathBuf {
        trash_root(&VaultMode::Vault, &self.vault, &self.area, VAULT_ID)
    }

    fn trash(&self) -> PathBuf {
        trash_root_behind_link(&self.approvals, VAULT_ID, &self.vault, self.plain_trash())
    }
}

#[test]
fn a_vault_with_no_link_out_of_it_opens_with_no_question() {
    let missing = Setup::new();
    assert_eq!(missing.question(), None);

    let plain = Setup::with_state_folder();
    fs::write(plain.vault.join(".carbide/settings.json"), "{}").unwrap();
    fs::create_dir(plain.vault.join(".carbide/bases")).unwrap();
    assert_eq!(plain.question(), None);

    let inside = Setup::new();
    fs::create_dir(inside.vault.join("state")).unwrap();
    inside.link(".carbide", "state");
    inside.link("state/bases", "../notes-that-do-not-exist");
    assert_eq!(inside.question(), None);
}

#[test]
fn a_vault_behind_a_link_is_no_link_out_of_the_vault() {
    let setup = Setup::with_state_folder();
    symlink(&setup.vault, setup.area.join("alias")).unwrap();

    assert_eq!(outside_links(&setup.area.join("alias")), Ok(Vec::new()));
}

#[test]
fn each_link_out_of_the_vault_is_found_with_its_real_target() {
    let setup = Setup::with_state_folder();
    let outside = setup.outside();
    symlink("outside", setup.area.join("hop")).unwrap();
    setup.link(".carbide/a_live", &outside);
    setup.link(".carbide/b_relative", "../../outside/mine.txt");
    setup.link(".carbide/c_chain", setup.area.join("hop"));
    setup.link(".carbide/d_dead", outside.join("new.json"));
    setup.link(".carbide/e_dead_chain", "d_dead");
    setup.link(".carbide/f_loop", "f_loop");

    let links = setup.links();

    assert_eq!(
        links[..5],
        [
            (".carbide/a_live".into(), outside.clone()),
            (".carbide/b_relative".into(), outside.join("mine.txt")),
            (".carbide/c_chain".into(), outside.clone()),
            (".carbide/d_dead".into(), outside.join("new.json")),
            (".carbide/e_dead_chain".into(), outside.join("new.json")),
        ]
    );
    assert_eq!(links.len(), 5, "a loop leads to no place outside");
}

#[test]
fn a_linked_state_folder_counts_one_time_and_a_link_that_leaves_it_counts_too() {
    let setup = Setup::with_linked_state_folder();
    let outside = setup.outside();
    fs::create_dir(setup.area.join("other")).unwrap();
    symlink("mine.txt", outside.join("alias.txt")).unwrap();
    symlink(setup.area.join("other"), outside.join("bases")).unwrap();

    assert_eq!(
        setup.links(),
        [
            (".carbide".into(), outside),
            (".carbide/bases".into(), setup.area.join("other")),
        ]
    );
}

#[test]
fn a_dead_state_folder_link_is_a_question() {
    let setup = Setup::new();
    setup.link(".carbide", "../not-yet");

    assert_eq!(setup.links(), [(".carbide".into(), setup.area.join("not-yet"))]);
}

#[test]
fn an_approval_counts_for_these_targets_in_this_vault() {
    let setup = Setup::with_linked_state_folder();
    setup.approve();
    assert_eq!(check_open(&setup.approvals, VAULT_ID, &setup.vault), Ok(()));
    assert!(check_open(&setup.approvals, "vault-b", &setup.vault).is_err());

    fs::remove_file(setup.vault.join(".carbide")).unwrap();
    fs::create_dir(setup.area.join("other")).unwrap();
    setup.link(".carbide", "../other");

    let question = setup.question().expect("a changed target asks again");
    assert_eq!(question.links[0].target, setup.area.join("other").to_string_lossy());
}

#[test]
fn a_new_link_after_the_approval_asks_again() {
    let setup = Setup::with_state_folder();
    setup.link(".carbide/bases", setup.outside());
    setup.approve();
    setup.link(".carbide/references", setup.outside());

    assert_eq!(setup.question().expect("a question").links.len(), 2);
}

#[test]
fn an_approval_of_an_old_question_does_not_open_the_vault() {
    let setup = Setup::with_state_folder();
    setup.link(".carbide/bases", setup.outside());
    let shown = setup.question().expect("a question");
    setup.link(".carbide/references", setup.outside());

    setup.approvals.approve(VAULT_ID, &shown.links_hash).unwrap();

    assert!(setup.question().is_some());
}

#[test]
fn a_question_writes_nothing() {
    let setup = Setup::with_linked_state_folder();

    assert!(check_open(&setup.approvals, VAULT_ID, &setup.vault).is_err());

    let names: Vec<_> = fs::read_dir(setup.outside())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    assert_eq!(names, ["mine.txt"]);
    assert!(!setup.area.join("app/approvals.json").exists());
}

#[test]
fn the_error_of_a_refused_open_has_the_form_that_the_app_reads() {
    let link = |path: &str, target: &str| OutsideLink {
        path: path.into(),
        target: target.into(),
    };
    let question = VaultLinkQuestion {
        vault_id: "vault-a".into(),
        vault_path: "/vault/a".into(),
        links_hash: "hash-1".into(),
        links: vec![
            link(".carbide", "/home/user/dotfiles/carbide"),
            link(".carbide/bases", "/srv/bases"),
        ],
    };

    assert_eq!(
        question.to_error(),
        include_str!("../../tests/fixtures/vault_link_question.txt")
    );
}

#[test]
fn a_caller_that_cannot_ask_gets_a_refusal_until_the_approval() {
    let setup = Setup::with_linked_state_folder();
    let refusal = || refusal_without_question(&setup.approvals, VAULT_ID, &setup.vault);

    let text = refusal().expect("a refusal");
    assert!(text.contains("Open this vault in Carbide one time"), "{text}");
    assert!(text.contains(setup.outside().to_str().unwrap()), "{text}");

    setup.approve();
    assert_eq!(refusal(), None);
}

#[test]
fn an_mcp_tool_that_uses_the_vault_is_refused_and_the_vault_list_is_not() {
    let router = McpRouter::new();
    let refuse = |name: &str, arguments| {
        router
            .refuse_vault_links(name, Some(&arguments), |id| (id == "linked").then(|| "refused".into()))
            .is_some()
    };

    assert!(refuse("read_note", json!({"vault_id": "linked", "path": "a.md"})));
    assert!(!refuse("read_note", json!({"vault_id": "plain", "path": "a.md"})));
    assert!(!refuse("list_vaults", json!({"vault_id": "linked"})));
}

#[tokio::test]
async fn a_cli_route_that_uses_the_vault_is_refused_before_it_runs() {
    let routes = refuse_vault_links(
        Router::new().route("/write", post(|body: String| async move { body })),
        Arc::new(|id| (id == "linked").then(|| "open it one time".to_string())),
    );
    let send = |body: &'static str| {
        let request = Request::post("/write").body(Body::from(body)).unwrap();
        let routes = routes.clone();
        async move {
            let response = routes.oneshot(request).await.unwrap();
            let status = response.status();
            let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
            (status, String::from_utf8(bytes.to_vec()).unwrap())
        }
    };

    let (status, text) = send(r#"{"vault_id":"linked","path":"a.md"}"#).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(text, r#"{"error":"open it one time"}"#);

    for body in [r#"{"vault_id":"plain","path":"a.md"}"#, "{}", "", "no json"] {
        assert_eq!(send(body).await, (StatusCode::OK, body.to_string()));
    }
}

fn delete_note(setup: &Setup, trash: &Path) -> Result<String, String> {
    let note = setup.vault.join("note.md");
    fs::write(&note, "text").unwrap();
    move_to_trash(trash, &note, "note.md", now_ms()).map(|entry| entry.trash_id)
}

#[test]
fn a_delete_uses_the_trash_behind_an_approved_link_only() {
    let setup = Setup::with_linked_state_folder();
    delete_note(&setup, &setup.trash()).expect_err("no approval");
    assert!(!setup.outside().join("trash").exists());

    setup.approve();
    let id = delete_note(&setup, &setup.trash()).expect("delete");
    assert!(!setup.vault.join("note.md").exists());
    assert!(setup.outside().join("trash").join(&id).join("payload").is_file());
    assert_eq!(list_trash(&setup.trash()).unwrap().len(), 1);

    restore_from_trash(&setup.trash(), &setup.vault, &id).expect("undo");
    assert_eq!(fs::read_to_string(setup.vault.join("note.md")).unwrap(), "text");

    let id = delete_note(&setup, &setup.trash()).expect("delete again");
    delete_entries(&setup.trash(), &[id]).expect("delete for good");
    assert!(list_trash(&setup.trash()).unwrap().is_empty());
    assert_eq!(fs::read_to_string(setup.outside().join("mine.txt")).unwrap(), "mine");
}

#[test]
fn a_purge_removes_nothing_behind_an_approved_link() {
    let setup = Setup::with_linked_state_folder();
    setup.approve();
    let id = delete_note(&setup, &setup.trash()).expect("delete");
    let later = now_ms() + 2 * TRASH_GRACE_MS;

    assert_eq!(purge_expired(&setup.plain_trash(), &setup.vault, later), Ok(0));

    assert!(setup.outside().join("trash").join(id).join("payload").is_file());
    assert!(setup.outside().join("mine.txt").is_file());
}

#[test]
fn a_trash_link_stays_refused_after_the_approval() {
    let setup = Setup::with_state_folder();
    setup.link(".carbide/trash", setup.outside());
    setup.approve();

    delete_note(&setup, &setup.trash()).expect_err("a trash link");
    let later = now_ms() + 2 * TRASH_GRACE_MS;
    assert_eq!(purge_expired(&setup.plain_trash(), &setup.vault, later), Ok(0));

    assert!(setup.vault.join("note.md").is_file());
    assert_eq!(fs::read_dir(setup.outside()).unwrap().count(), 1);
}

#[test]
fn the_trash_of_a_browsed_folder_does_not_change() {
    let setup = Setup::with_state_folder();
    for vault in [&setup.vault, &setup.area] {
        let trash = trash_root(&VaultMode::Browse, vault, &setup.area, VAULT_ID);
        assert_eq!(
            trash_root_behind_link(&setup.approvals, VAULT_ID, vault, trash.clone()),
            trash
        );
    }
}

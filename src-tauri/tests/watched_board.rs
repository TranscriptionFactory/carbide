use crate::features::canvas::watched_board::WatchedBoard;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::Barrier;

struct Fixture {
    _dir: tempfile::TempDir,
    path: PathBuf,
    config: PathBuf,
    board: WatchedBoard,
    token: String,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("board.canvas");
        let config = dir.path().join("binding.json");
        fs::write(&path, r#"{"nodes":[],"edges":[],"other":{"keep":1}}"#).unwrap();
        let board = WatchedBoard::load(config.clone());
        let token = board
            .issue(dir.path(), "v".into(), "board.canvas".into())
            .unwrap();
        Self {
            _dir: dir,
            path,
            config,
            board,
            token,
        }
    }

    fn apply(&self, operations: Value) -> Result<Value, String> {
        self.board
            .call(
                &self.token,
                "canvas_apply",
                json!({ "operations": operations }),
            )
            .map(|mut blocks| blocks.remove(0))
    }

    fn read(&self) -> Value {
        self.board
            .call(&self.token, "canvas_read", json!({}))
            .unwrap()
            .remove(0)
    }
}

#[test]
fn batch_retry_preserves_layout_and_metadata_and_update_is_persisted() {
    let f = Fixture::new();
    let add = json!([
        {"op":"add","id":"a","text":"First"},
        {"op":"add","id":"b","text":"Second","x":300,"y":42},
        {"op":"connect","id":"e","fromNode":"a","toNode":"b"}
    ]);
    f.apply(add.clone()).unwrap();
    let mut board = f.read();
    board["nodes"][0]["x"] = json!(50);
    board["nodes"][0]["color"] = json!("red");
    fs::write(&f.path, serde_json::to_vec(&board).unwrap()).unwrap();
    let compact = fs::read(&f.path).unwrap();
    let replay = f.apply(add).unwrap();
    assert_eq!(fs::read(&f.path).unwrap(), compact);
    assert_eq!(
        replay["results"][0],
        json!({"op":"add","id":"a","status":"unchanged"})
    );
    assert_eq!(f.read(), board);
    f.apply(json!([{"op":"update","id":"a","text":"Finished"}]))
        .unwrap();
    board["nodes"][0]["text"] = json!("Finished");
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(&f.path).unwrap()).unwrap(),
        board
    );

    let remove = json!([{"op":"disconnect","id":"e"},{"op":"remove","id":"a"}]);
    let removed = f.apply(remove.clone()).unwrap();
    assert_eq!(removed["results"][0]["status"], "removed");
    let absent = f.apply(remove).unwrap();
    assert_eq!(
        absent["results"],
        json!([
            {"op":"disconnect","id":"e","status":"unchanged"},
            {"op":"remove","id":"a","status":"unchanged"}
        ])
    );
    assert_eq!(f.read()["nodes"].as_array().unwrap().len(), 1);
    assert_eq!(f.read()["edges"], json!([]));
}

#[test]
fn connect_only_checks_the_label_when_supplied() {
    let f = Fixture::new();
    let connect = json!({"op":"connect","id":"e","fromNode":"a","toNode":"b"});
    let mut labeled = connect.clone();
    labeled["label"] = json!("blocks");
    f.apply(json!([{"op":"add","id":"a","text":"A"},{"op":"add","id":"b","text":"B"},labeled]))
        .unwrap();
    let bytes = fs::read(&f.path).unwrap();
    assert_eq!(
        f.apply(json!([connect])).unwrap()["results"][0]["status"],
        "unchanged"
    );
    for label in [json!("requires"), Value::Null] {
        labeled["label"] = label;
        assert!(f
            .apply(json!([{"op":"update","id":"a","text":"changed"}, labeled]))
            .is_err());
    }
    assert_eq!(fs::read(&f.path).unwrap(), bytes);
    assert_eq!(f.read()["edges"][0]["label"], "blocks");
}

#[test]
fn receipts_follow_operation_order_and_report_incident_edges() {
    let f = Fixture::new();
    let receipt = f
        .apply(json!([
            {"op":"add","id":"a","text":"first","x":2,"y":3},
            {"op":"add","id":"a","text":"first","x":99,"y":99},
            {"op":"update","id":"a","text":"first"},
            {"op":"update","id":"a","text":"second"},
            {"op":"connect","id":"loop","fromNode":"a","toNode":"a"}
        ]))
        .unwrap();
    assert_eq!(
        receipt["results"],
        json!([
            {"op":"add","id":"a","status":"created"},
            {"op":"add","id":"a","status":"unchanged"},
            {"op":"update","id":"a","status":"unchanged"},
            {"op":"update","id":"a","status":"updated"},
            {"op":"connect","id":"loop","status":"created"}
        ])
    );
    assert_eq!(f.read()["nodes"][0]["x"].as_f64(), Some(2.0));
    let removal = f.apply(json!([{"op":"remove","id":"a"}])).unwrap();
    assert_eq!(
        removal["results"],
        json!([
            {"op":"remove","id":"a","status":"removed","removedEdgeIds":["loop"]}
        ])
    );
    assert_eq!(f.read()["edges"], json!([]));
}

#[test]
fn oversized_result_returns_no_success_and_does_not_replace_the_file() {
    let f = Fixture::new();
    let before = fs::read(&f.path).unwrap();
    let failure = f.apply(json!([{"op":"add","id":"large","text":"x".repeat(5 * 1024 * 1024)}]));
    assert!(failure.unwrap_err().contains("5 MiB"));
    assert_eq!(fs::read(&f.path).unwrap(), before);
}

#[test]
fn invalid_batch_and_conflicts_leave_disk_untouched() {
    let f = Fixture::new();
    f.apply(json!([{"op":"add","id":"a","text":"First"}]))
        .unwrap();
    let bytes = fs::read(&f.path).unwrap();
    for invalid in [
        json!({"op":"connect","id":"e","fromNode":"a","toNode":"missing"}),
        json!({"op":"add","id":"a","text":"Conflict"}),
        json!({"op":"add","id":"b","text":"Bad position","y":1}),
        json!({"op":"update","id":"missing","text":"No card"}),
        json!({"op":"connect","id":"a","fromNode":"a","toNode":"a"}),
        json!({"op":"disconnect","id":"a"}),
        json!({"op":"remove","id":"a","path":"elsewhere.canvas"}),
    ] {
        let error = f
            .apply(json!([{"op":"update","id":"a","text":"Temporary"},invalid]))
            .unwrap_err();
        assert!(
            error.starts_with(&format!("operation 1 (id: {})", invalid["id"])),
            "{error}"
        );
        assert_eq!(fs::read(&f.path).unwrap(), bytes);
    }
}

#[test]
fn restart_isolation_and_revocation() {
    let f = Fixture::new();
    let root = f.path.parent().unwrap();
    let other = root.join("other.canvas");
    fs::write(&other, r#"{"nodes":[],"edges":[]}"#).unwrap();
    let blocked = || -> Result<(), String> { panic!("watch-only write must not run") };
    assert!(f.board.local_write(&f.path, blocked).unwrap().is_none());
    assert_eq!(f.board.local_write(&other, || Ok(9)).unwrap(), Some(9));
    assert!(!fs::read_to_string(&f.config).unwrap().contains(&f.token));
    let loaded = WatchedBoard::load(f.config.clone());
    assert!(loaded.allows(&f.token));
    assert!(!loaded.allows("wrong"));
    assert!(loaded
        .call(&f.token, "canvas_read", json!({"path":"other.canvas"}))
        .is_err());
    assert!(loaded
        .call(
            &f.token,
            "canvas_apply",
            json!({"vault_id":"other","operations":[]})
        )
        .is_err());
    assert!(loaded
        .issue(root, "v".into(), "other.canvas".into())
        .is_err());
    loaded.revoke().unwrap();
    assert!(!WatchedBoard::load(f.config.clone()).allows(&f.token));
    let next = loaded
        .issue(root, "v".into(), "other.canvas".into())
        .unwrap();
    assert!(!loaded.allows(&f.token));
    assert!(loaded
        .call(&f.token, "canvas_apply", json!({"operations":[]}))
        .is_err());
    assert!(loaded.allows(&next));
}

#[test]
fn identity_survives_restart_and_file_replacement_but_not_resharing() {
    let f = Fixture::new();
    let read = |board: &WatchedBoard, token: &str| {
        board
            .call(token, "canvas_read", json!({}))
            .unwrap()
            .remove(1)
    };
    let first = read(&f.board, &f.token);
    assert_eq!(first["displayName"], "board.canvas");
    let loaded = WatchedBoard::load(f.config.clone());
    assert_eq!(read(&loaded, &f.token), first);

    let mut bytes = fs::read(&f.path).unwrap();
    bytes.push(b' ');
    let replacement = f.path.with_extension("new");
    fs::write(&replacement, &bytes).unwrap();
    fs::rename(&replacement, &f.path).unwrap();
    let latest = read(&loaded, &f.token);
    assert_eq!(latest["boardId"], first["boardId"]);
    assert_ne!(latest["revision"], first["revision"]);
    for (guard, message) in [
        (
            json!({"expectedRevision":first["revision"]}),
            "Stale revision",
        ),
        (json!({"expectedBoardId":"different"}), "Wrong board"),
        (json!({"expectedRevision":null}), "Invalid canvas_apply"),
    ] {
        let mut args = guard;
        args["operations"] = json!([{"op":"add","id":"x","text":"x"}]);
        assert!(loaded
            .call(&f.token, "canvas_apply", args)
            .unwrap_err()
            .starts_with(message));
        assert_eq!(fs::read(&f.path).unwrap(), bytes);
    }

    loaded.revoke().unwrap();
    let next = loaded
        .issue(f.path.parent().unwrap(), "v".into(), "board.canvas".into())
        .unwrap();
    let reshared = read(&loaded, &next);
    assert_ne!(reshared["boardId"], latest["boardId"]);
    assert_eq!(reshared["revision"], latest["revision"]);
    assert!(loaded.call(&f.token, "canvas_read", json!({})).is_err());
}

#[test]
fn only_one_divergent_write_can_use_a_revision() {
    let f = Fixture::new();
    let meta = f
        .board
        .call(&f.token, "canvas_read", json!({}))
        .unwrap()
        .remove(1);
    let gate = Barrier::new(2);
    let write = |id| {
        gate.wait();
        f.board.call(&f.token, "canvas_apply", json!({"expectedRevision":meta["revision"], "operations":[{"op":"add","id":id,"text":"x"}]}))
    };
    let outcomes = std::thread::scope(|scope| {
        let a = scope.spawn(|| write("a"));
        let b = write("b");
        [a.join().unwrap(), b]
    });
    assert_eq!(outcomes.iter().filter(|r| r.is_ok()).count(), 1);
    assert!(outcomes
        .into_iter()
        .find_map(Result::err)
        .unwrap()
        .starts_with("Stale revision"));
    assert_eq!(f.read()["nodes"].as_array().unwrap().len(), 1);
}

#[test]
fn simultaneous_applies_do_not_lose_cards() {
    let f = Fixture::new();
    let gate = Barrier::new(8);
    std::thread::scope(|scope| {
        for i in 0..8 {
            let (f, gate) = (&f, &gate);
            scope.spawn(move || {
                gate.wait();
                f.apply(json!([{"op":"add","id":i.to_string(),"text":i.to_string()}]))
                    .unwrap();
            });
        }
    });
    assert_eq!(f.read()["nodes"].as_array().unwrap().len(), 8);
}

#[cfg(unix)]
#[test]
fn replacing_board_with_symlink_never_retargets_credential() {
    let f = Fixture::new();
    let other = f.path.with_file_name("moved.canvas");
    fs::rename(&f.path, &other).unwrap();
    std::os::unix::fs::symlink(&other, &f.path).unwrap();
    assert!(f.apply(json!([{"op":"add","id":"x","text":"X"}])).is_err());
    assert!(f.board.call(&f.token, "canvas_read", json!({})).is_err());
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(other).unwrap()).unwrap()["nodes"],
        json!([])
    );
}

#[test]
fn local_edits_compare_exact_disk_bytes_and_respect_board_ownership() {
    let f = Fixture::new();
    let before_share = fs::read_to_string(&f.path).unwrap();
    let edited = r#"{"nodes":[{"id":"c","type":"text","text":"Café","x":12,"y":3,"width":280,"height":160}],"edges":[],"other":{"keep":1}}"#;
    assert!(f
        .board
        .save_local_board(&f.path, edited, &before_share)
        .unwrap_err()
        .contains("watch-only"));
    f.apply(json!([{"op":"add","id":"c","text":"draft"}]))
        .unwrap();
    let after_agent = fs::read_to_string(&f.path).unwrap();
    f.board.revoke().unwrap();
    assert!(f
        .board
        .save_local_board(&f.path, edited, &before_share)
        .unwrap_err()
        .contains("changed on disk"));
    assert_eq!(fs::read_to_string(&f.path).unwrap(), after_agent);
    f.board
        .save_local_board(&f.path, edited, &after_agent)
        .unwrap();
    assert_eq!(fs::read_to_string(&f.path).unwrap(), edited);

    fs::write(&f.path, format!("{edited}\n")).unwrap();
    assert!(f
        .board
        .save_local_board(&f.path, &after_agent, edited)
        .unwrap_err()
        .contains("changed on disk"));
    let latest = fs::read_to_string(&f.path).unwrap();
    assert!(f
        .board
        .save_local_board(&f.path, &"x".repeat(5 * 1024 * 1024 + 1), &latest)
        .unwrap_err()
        .contains("5 MiB"));
    assert_eq!(fs::read_to_string(&f.path).unwrap(), latest);
}

#[test]
fn only_one_local_editor_can_save_from_the_same_base() {
    let f = Fixture::new();
    f.board.revoke().unwrap();
    let base = fs::read_to_string(&f.path).unwrap();
    let gate = Barrier::new(2);
    let edits = [format!("{base} "), format!("{base}\n")];
    let results = std::thread::scope(|scope| {
        edits
            .each_ref()
            .map(|edit| {
                scope.spawn(|| {
                    gate.wait();
                    f.board.save_local_board(&f.path, edit, &base)
                })
            })
            .map(|t| t.join().unwrap())
    });
    let winner = results.iter().position(Result::is_ok).unwrap();
    assert!(results[1 - winner]
        .as_ref()
        .unwrap_err()
        .contains("changed on disk"));
    assert_eq!(fs::read_to_string(&f.path).unwrap(), edits[winner]);
}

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
        self.board.call(
            &self.token,
            "canvas_apply",
            json!({ "operations": operations }),
        )
    }

    fn read(&self) -> Value {
        self.board
            .call(&self.token, "canvas_read", json!({}))
            .unwrap()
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
    f.apply(add).unwrap();
    assert_eq!(f.read(), board);
    f.apply(json!([{"op":"update","id":"a","text":"Finished"}]))
        .unwrap();
    board["nodes"][0]["text"] = json!("Finished");
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(&f.path).unwrap()).unwrap(),
        board
    );

    let remove = json!([{"op":"disconnect","id":"e"},{"op":"remove","id":"a"}]);
    f.apply(remove.clone()).unwrap();
    f.apply(remove).unwrap();
    assert_eq!(f.read()["nodes"].as_array().unwrap().len(), 1);
    assert_eq!(f.read()["edges"], json!([]));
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
        assert!(f
            .apply(json!([{"op":"update","id":"a","text":"Temporary"},invalid]))
            .is_err());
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

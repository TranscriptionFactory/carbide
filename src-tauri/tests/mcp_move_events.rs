use std::cell::RefCell;

use serde_json::{json, Value};

use crate::features::mcp::shared_ops::{with_announced_move, OpError};

fn announced(is_folder: bool, result: Result<String, OpError>) -> (Vec<Value>, bool) {
    let events = RefCell::new(Vec::new());
    let announce = |event| events.borrow_mut().push(serde_json::to_value(event).expect("event"));
    let moved = with_announced_move(announce, "v", "old.md", is_folder, || {
        assert_eq!(events.borrow().len(), 1, "the window must know before the file moves");
        result
    });
    (events.into_inner(), moved.is_ok())
}

// src/lib/features/watcher/types/watcher.ts holds the same two shapes.
#[test]
fn a_move_is_announced_before_it_starts_and_gives_the_new_path_at_the_end() {
    let (events, moved) = announced(false, Ok("new.md".into()));
    assert!(moved);
    assert_eq!(
        events,
        [
            json!({"type": "move_started", "vault_id": "v", "path": "old.md"}),
            json!({"type": "move_ended", "vault_id": "v", "path": "old.md", "new_path": "new.md", "is_folder": false}),
        ]
    );
}

#[test]
fn a_failed_move_also_ends_and_has_no_new_path() {
    let (events, moved) = announced(true, Err(OpError::Conflict("taken".into())));
    assert!(!moved);
    assert_eq!(
        events[1],
        json!({"type": "move_ended", "vault_id": "v", "path": "old.md", "new_path": null, "is_folder": true})
    );
}

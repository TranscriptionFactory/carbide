use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use futures_util::{stream, Stream};
use serde_json::{json, Value};
use tokio::sync::oneshot;

use crate::features::ai::agent_stream::ToolSelector;
use crate::features::ai::native_agent::{run_native_turn, ModelClient, NativeGate, MAX_ITERATIONS};
use crate::features::ai::stream::{AiMessage, AiMessageContent, AiStreamEvent};
use crate::features::ai::tool_paths::VaultRoot;
use crate::features::mcp::router::McpRouter;
use crate::features::mcp::shared_ops::NoteText;
use crate::features::mcp::tools::notes::{
    note_page_result, page_note, read_result, with_mtime, ReadNoteArgs,
};
use crate::features::mcp::types::{ToolDefinition, ToolResult};

const NOTE_CHARS: usize = 50_000;

struct ScriptedClient {
    calls: Mutex<VecDeque<(&'static str, Value)>>,
    seen: Arc<Mutex<Vec<AiMessage>>>,
}

impl ModelClient for ScriptedClient {
    fn stream_turn(
        &self,
        messages: Vec<AiMessage>,
        _tools: Vec<ToolDefinition>,
    ) -> impl Stream<Item = AiStreamEvent> + Send {
        *self.seen.lock().unwrap() = messages;
        let next = self.calls.lock().unwrap().pop_front();
        stream::iter(next.map(|(name, args)| AiStreamEvent::ToolCall {
            id: "call".into(),
            name: name.into(),
            arguments: args.to_string(),
        }))
    }
}

struct Turn {
    results: Vec<String>,
    dispatched: Vec<String>,
}

impl Turn {
    fn ran(&self, name: &str) -> bool {
        self.dispatched.iter().any(|seen| seen == name)
    }
}

fn long_note() -> String {
    (0..NOTE_CHARS)
        .map(|index| char::from(b'a' + (index % 26) as u8))
        .collect()
}

fn read_from(note: &str, args: Option<&Value>) -> ToolResult {
    let number = |key: &str| args.and_then(|a| a.get(key)).and_then(Value::as_u64);
    let rest = note.chars().skip(number("offset").unwrap_or(0) as usize);
    ToolResult::text(match number("limit") {
        Some(limit) => rest.take(limit as usize).collect(),
        None => rest.collect(),
    })
}

async fn run(vault: &str, note: &str, calls: Vec<(&'static str, Value)>) -> Turn {
    run_with(vault, |args| read_from(note, args), calls).await
}

async fn run_with(
    vault: &str,
    read_note: impl Fn(Option<&Value>) -> ToolResult + Send,
    calls: Vec<(&'static str, Value)>,
) -> Turn {
    let catalog = McpRouter::new().tool_definitions_public();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let dispatched = Arc::new(Mutex::new(Vec::new()));
    let log = dispatched.clone();
    let (_tx, abort_rx) = oneshot::channel();
    run_native_turn(
        ScriptedClient {
            calls: Mutex::new(calls.into()),
            seen: seen.clone(),
        },
        VaultRoot::new(vault),
        move |name: &str, args: Option<&Value>| {
            log.lock().unwrap().push(name.to_string());
            match name {
                "read_note" => read_note(args),
                _ => ToolResult::text("done".into()),
            }
        },
        "session".into(),
        "system".into(),
        Vec::new(),
        catalog,
        ToolSelector::Full,
        MAX_ITERATIONS,
        false,
        abort_rx,
        |_event| {},
        |_spec| NativeGate::Allow,
    )
    .await;
    let results = seen
        .lock()
        .unwrap()
        .iter()
        .filter(|message| message.role == "tool")
        .map(|message| match &message.content {
            AiMessageContent::Text(text) => text.clone(),
            AiMessageContent::Parts(_) => panic!("tool results are text"),
        })
        .collect();
    let dispatched = dispatched.lock().unwrap().clone();
    Turn { results, dispatched }
}

fn read(path: &str, offset: usize) -> (&'static str, Value) {
    ("read_note", json!({ "vault_id": "v", "path": path, "offset": offset }))
}

fn update(path: &str) -> (&'static str, Value) {
    ("update_note", json!({ "vault_id": "v", "path": path, "content": "tidy" }))
}

fn split_part(result: &str) -> (String, Option<usize>) {
    match result.split_once("\n…[") {
        Some((text, mark)) => {
            let next = mark
                .split("offset ")
                .nth(1)
                .and_then(|tail| tail.split(' ').next())
                .and_then(|number| number.parse().ok());
            (text.to_string(), next)
        }
        None => (result.to_string(), None),
    }
}

#[tokio::test]
async fn a_long_note_can_be_read_to_its_end_in_parts() {
    let note = long_note();
    let mut calls = Vec::new();
    let mut text = String::new();
    let mut offset = 0;
    loop {
        calls.push(read("long.md", offset));
        let turn = run("/vault", &note, calls.clone()).await;
        let (part, next) = split_part(turn.results.last().unwrap());
        text.push_str(&part);
        match next {
            Some(next) => {
                assert!(next > offset, "the next offset must move on");
                offset = next;
            }
            None => break,
        }
        assert!(calls.len() < 10, "the note never ended");
    }
    assert_eq!(text, note);
}

#[tokio::test]
async fn a_cut_read_names_the_length_of_the_note_and_the_next_offset() {
    let turn = run("/vault", &long_note(), vec![read("long.md", 0)]).await;
    let mark = turn.results[0].rsplit('\n').next().unwrap();
    assert!(mark.contains("of 50000"), "{mark}");
    assert!(mark.contains("read_note") && mark.contains("offset"), "{mark}");
}

#[tokio::test]
async fn a_limit_from_the_model_is_kept_and_named_in_the_mark() {
    let call = ("read_note", json!({ "vault_id": "v", "path": "long.md", "limit": 100 }));
    let turn = run("/vault", &long_note(), vec![call]).await;
    let (part, next) = split_part(&turn.results[0]);
    assert_eq!((part.len(), next), (100, Some(100)));
}

#[tokio::test]
async fn update_note_is_refused_after_a_cut_read() {
    let turn = run("/vault", &long_note(), vec![read("long.md", 0), update("long.md")]).await;
    assert!(!turn.ran("update_note"), "a part of the note replaced all of it");
    assert!(turn.results[1].contains("offset"), "{}", turn.results[1]);
}

#[tokio::test]
async fn create_note_with_overwrite_is_refused_after_a_cut_read() {
    let create = |overwrite: bool| {
        (
            "create_note",
            json!({ "vault_id": "v", "path": "long.md", "content": "x", "overwrite": overwrite }),
        )
    };
    let turn = run("/vault", &long_note(), vec![read("long.md", 0), create(true)]).await;
    assert!(!turn.ran("create_note"));
    let turn = run("/vault", &long_note(), vec![read("long.md", 0), create(false)]).await;
    assert!(turn.ran("create_note"));
}

#[tokio::test]
async fn update_note_is_refused_when_a_middle_part_was_skipped() {
    let turn = run(
        "/vault",
        &long_note(),
        vec![read("long.md", 0), read("long.md", 45_000), update("long.md")],
    )
    .await;
    assert!(!turn.ran("update_note"));
}

#[tokio::test]
async fn update_note_is_refused_under_the_new_name_of_a_cut_note() {
    let rename = (
        "rename_note",
        json!({ "vault_id": "v", "old_path": "long.md", "new_path": "new.md" }),
    );
    let turn = run(
        "/vault",
        &long_note(),
        vec![read("long.md", 0), rename, update("new.md")],
    )
    .await;
    assert!(turn.ran("rename_note"));
    assert!(!turn.ran("update_note"));
}

#[cfg(unix)]
#[tokio::test]
async fn update_note_is_refused_through_a_link_to_a_cut_note() {
    let vault = tempfile::tempdir().unwrap();
    std::fs::write(vault.path().join("long.md"), long_note()).unwrap();
    std::os::unix::fs::symlink(vault.path().join("long.md"), vault.path().join("link.md")).unwrap();
    let root = vault.path().to_string_lossy().to_string();
    let id = VaultRoot::new(&root).id().to_string();
    let calls = vec![
        ("read_note", json!({ "vault_id": id, "path": "long.md" })),
        ("update_note", json!({ "path": "link.md", "content": "tidy" })),
    ];
    let turn = run(&root, &long_note(), calls).await;
    assert!(!turn.ran("update_note"));
}

#[tokio::test]
async fn update_note_runs_after_each_part_was_read() {
    let mut calls = vec![read("long.md", 0), read("long.md", 20_000), read("long.md", 40_000)];
    calls.push(update("long.md"));
    let turn = run("/vault", &long_note(), calls).await;
    assert!(turn.ran("update_note"));
}

#[tokio::test]
async fn a_second_look_at_a_part_keeps_a_fully_read_note_writable() {
    let peek = ("read_note", json!({ "vault_id": "v", "path": "short.md", "limit": 5 }));
    let turn = run("/vault", "a short note", vec![read("short.md", 0), peek, update("short.md")]).await;
    assert!(turn.ran("update_note"));
}

#[tokio::test]
async fn a_cut_read_of_one_note_does_not_block_another_note() {
    let turn = run("/vault", &long_note(), vec![read("long.md", 0), update("other.md")]).await;
    assert!(turn.ran("update_note"));
}

#[test]
fn read_note_declares_offset_and_limit_as_optional() {
    let def = McpRouter::new()
        .tool_definitions_public()
        .into_iter()
        .find(|def| def.name == "read_note")
        .unwrap();
    for name in ["offset", "limit"] {
        assert!(def.input_schema.properties.contains_key(name), "{name}");
        assert!(!def.input_schema.required.contains(&name.to_string()));
    }
}

fn page_text(result: &ToolResult) -> &str {
    let crate::features::mcp::types::ContentBlock::Text { text } = &result.content[0];
    text
}

#[test]
fn a_read_with_no_limit_returns_the_full_note_for_an_external_client() {
    let note = long_note();
    let result = note_page_result(&note, 0, None);
    assert_eq!(page_text(&result), note);
    assert_eq!(page_text(&note_page_result("", 0, None)), "");
}

#[test]
fn an_offset_counts_characters_and_not_bytes() {
    let result = note_page_result("é😀bc", 1, Some(2));
    assert!(page_text(&result).starts_with("😀b\n…[characters 1-3 of 4."));
    assert_eq!(page_note("bc", 2, None).text, "bc");
}

#[test]
fn an_offset_past_the_end_is_an_error_that_gives_the_length() {
    let result = note_page_result("abc", 3, None);
    assert!(result.is_error);
    assert!(page_text(&result).contains("3 characters"));
}

#[tokio::test]
async fn the_time_of_a_note_is_shown_and_is_not_counted_as_note_text() {
    let note = "a short note";
    let page = |args: Option<&Value>| with_mtime(read_from(note, args), 1_700_000_000_123);

    let turn = run_with("/vault", page, vec![read("short.md", 0)]).await;
    assert!(turn.results[0].starts_with("a short note\n[mtime=1700000000123"), "{}", turn.results[0]);

    let limited = ("read_note", json!({ "vault_id": "v", "path": "short.md", "limit": 5 }));
    let turn = run_with("/vault", page, vec![limited]).await;
    let result = &turn.results[0];
    assert!(result.contains(&format!("characters 0-5 of {}.", note.len())), "{result}");
    assert!(result.contains("mtime=1700000000123"), "{result}");
}

/// The user saves the note after the agent made `reads` reads of it.
async fn run_with_a_save_after(reads: usize, calls: Vec<(&'static str, Value)>) -> Turn {
    let count = std::sync::atomic::AtomicUsize::new(0);
    let read_note = move |args: Option<&Value>| {
        let saved = count.fetch_add(1, std::sync::atomic::Ordering::SeqCst) >= reads;
        let (first, mtime_ms) = if saved { ("B", 2_000) } else { ("A", 1_000) };
        let note = NoteText { content: format!("{first}{}", long_note()), mtime_ms };
        let args: ReadNoteArgs = serde_json::from_value(args.unwrap().clone()).unwrap();
        read_result(&note, &args)
    };
    run_with("/vault", read_note, calls).await
}

fn each_part() -> Vec<(&'static str, Value)> {
    vec![read("long.md", 0), read("long.md", 20_000), read("long.md", 40_000)]
}

#[tokio::test]
async fn update_note_is_refused_when_the_note_changed_between_two_parts() {
    let mut calls = each_part();
    calls.push(update("long.md"));
    let turn = run_with_a_save_after(1, calls).await;
    assert!(!turn.ran("update_note"), "the old start of the note replaced the change of the user");
    for part in &turn.results[1..3] {
        assert!(!part.contains("mtime=2000"), "a later part gave the new time");
        assert!(part.contains("changed") && part.contains("offset 0"));
    }
    assert!(turn.results[3].contains("offset 0"), "{}", turn.results[3]);
}

#[tokio::test]
async fn update_note_is_refused_when_a_second_look_shows_a_changed_note() {
    let mut calls = each_part();
    calls.extend([read("long.md", 40_000), update("long.md")]);
    let turn = run_with_a_save_after(3, calls).await;
    assert!(!turn.ran("update_note"));
}

#[tokio::test]
async fn update_note_runs_after_the_changed_note_was_read_again() {
    let mut calls = vec![read("long.md", 0), read("long.md", 20_000)];
    calls.extend(each_part());
    calls.push(update("long.md"));
    let turn = run_with_a_save_after(1, calls).await;
    assert!(turn.ran("update_note"), "{}", turn.results.last().unwrap());
    assert!(turn.results[4].contains("mtime=2000"));
}

#[tokio::test]
async fn each_part_of_an_unchanged_note_gives_its_time() {
    let mut calls = each_part();
    calls.push(update("long.md"));
    let turn = run_with_a_save_after(usize::MAX, calls).await;
    assert!(turn.ran("update_note"));
    for part in &turn.results[..3] {
        assert!(part.contains("mtime=1000"));
    }
}

use std::collections::HashMap;
use std::path::Path;

use serde::Deserialize;
use serde_json::Value;
use specta::Type;
use walkdir::WalkDir;

use super::watched_board::WatchedBoard;
use crate::features::search::link_rewrite::{rewrite_links, LinkMoves};
use crate::shared::constants::{is_excluded_folder, MAX_VAULT_WALK_DEPTH};
use crate::shared::io_utils::atomic_write;
use crate::shared::note_lock::lock_note;

const CARD_TEXT_FIELDS: [&str; 1] = ["text"];
const DRAWING_TEXT_FIELDS: [&str; 3] = ["text", "originalText", "link"];

/// Each problem starts with the path of its board.
#[derive(Default)]
pub struct BoardRewrite {
    pub updated: usize,
    pub failed: Vec<String>,
    /// The boards that this app cannot read or cannot change.
    pub skipped: Vec<String>,
}

enum BoardStatus {
    Unchanged,
    Updated,
    Skipped(String),
}

/// A file or a folder that is at its new path now.
#[derive(Debug, Clone, Deserialize, Type)]
pub struct MovedPath {
    pub from: String,
    pub to: String,
}

/// Old path to new path of each file. A board can show a file of any type, so a
/// folder gives all the files that are in it now.
fn moved_files(root: &Path, moves: &[MovedPath]) -> HashMap<String, String> {
    moves.iter().flat_map(|moved| files_of_move(root, moved)).collect()
}

fn files_of_move(root: &Path, moved: &MovedPath) -> Vec<(String, String)> {
    let new_root = root.join(&moved.to);
    if !new_root.is_dir() {
        return vec![(moved.from.clone(), moved.to.clone())];
    }
    WalkDir::new(&new_root)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|entry| !entry.file_type().is_dir())
        .filter_map(|entry| {
            let rest = entry.path().strip_prefix(&new_root).ok()?;
            let rest = rest.to_string_lossy().replace('\\', "/");
            Some((format!("{}/{rest}", moved.from), format!("{}/{rest}", moved.to)))
        })
        .collect()
}

pub fn rewrite_boards_after_moves(
    root: &Path,
    guard: &WatchedBoard,
    note_paths: Vec<String>,
    moves: &[MovedPath],
) -> BoardRewrite {
    let files = moved_files(root, moves);
    rewrite_vault_boards(root, guard, &LinkMoves::new(note_paths, &files))
}

pub fn is_board(path: &Path) -> bool {
    matches!(path.extension().and_then(|ext| ext.to_str()), Some("canvas" | "excalidraw"))
}

/// Updates the links and the file cards of each board after the files moved.
pub fn rewrite_vault_boards(root: &Path, guard: &WatchedBoard, links: &LinkMoves) -> BoardRewrite {
    let mut result = BoardRewrite::default();
    let boards = WalkDir::new(root)
        .follow_links(true)
        .max_depth(MAX_VAULT_WALK_DEPTH)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|entry| !is_excluded_folder(&entry.file_name().to_string_lossy()))
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file() && is_board(entry.path()));

    for entry in boards {
        let abs = entry.path();
        let path = abs.strip_prefix(root).unwrap_or(abs).to_string_lossy().replace('\\', "/");
        match rewrite_board(abs, &path, guard, links) {
            Ok(BoardStatus::Unchanged) => {}
            Ok(BoardStatus::Updated) => result.updated += 1,
            Ok(BoardStatus::Skipped(reason)) => result.skipped.push(format!("{path}: {reason}")),
            Err(error) => result.failed.push(format!("{path}: {error}")),
        }
    }
    result
}

fn rewrite_board(
    abs: &Path,
    path: &str,
    guard: &WatchedBoard,
    links: &LinkMoves,
) -> Result<BoardStatus, String> {
    let _lock = lock_note(abs);
    let content = match std::fs::read_to_string(abs) {
        Ok(content) => content,
        Err(error) => return Ok(BoardStatus::Skipped(error.to_string())),
    };
    let mut board: Value = match serde_json::from_str(&content) {
        Ok(board) => board,
        Err(error) if links.names_a_moved_note(&content) => {
            return Ok(BoardStatus::Skipped(format!("the board is not valid JSON: {error}")));
        }
        Err(_) => return Ok(BoardStatus::Unchanged),
    };
    if !rewrite_board_links(&mut board, path, links) {
        return Ok(BoardStatus::Unchanged);
    }
    let output = serde_json::to_string_pretty(&board).map_err(|e| e.to_string())?;
    let written = guard.local_write(abs, || atomic_write(abs, output.as_bytes()))?;
    Ok(match written {
        Some(()) => BoardStatus::Updated,
        None => BoardStatus::Skipped("this agent-managed canvas is watch-only".into()),
    })
}

fn rewrite_board_links(board: &mut Value, path: &str, links: &LinkMoves) -> bool {
    let mut changed = false;
    for card in items_mut(board, "nodes") {
        changed |= rewrite_file_card(card, links);
        changed |= rewrite_text_fields(card, &CARD_TEXT_FIELDS, path, links);
    }
    for element in items_mut(board, "elements") {
        changed |= rewrite_text_fields(element, &DRAWING_TEXT_FIELDS, path, links);
    }
    changed
}

fn items_mut<'a>(board: &'a mut Value, key: &str) -> impl Iterator<Item = &'a mut Value> {
    board.get_mut(key).and_then(Value::as_array_mut).into_iter().flatten()
}

fn rewrite_file_card(card: &mut Value, links: &LinkMoves) -> bool {
    let Some(file) = card.get_mut("file") else {
        return false;
    };
    let Some(new_path) = file.as_str().and_then(|path| links.moved_path_of(path)) else {
        return false;
    };
    *file = Value::String(new_path.clone());
    true
}

fn rewrite_text_fields(item: &mut Value, fields: &[&str], path: &str, links: &LinkMoves) -> bool {
    let mut changed = false;
    for field in fields {
        let Some(value) = item.get_mut(*field) else {
            continue;
        };
        let Some(text) = value.as_str() else {
            continue;
        };
        let result = rewrite_links(text.to_string(), links.old_path_of(path), path, links);
        if result.changed {
            *value = Value::String(result.markdown);
            changed = true;
        }
    }
    changed
}

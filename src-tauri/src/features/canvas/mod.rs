pub mod board_links;
pub mod canvas_link_extractor;
pub mod watched_board;

use std::collections::HashMap;

use crate::features::search::link_rewrite::{list_note_paths, LinkMoves};
use crate::features::search::service::with_read_conn;
use crate::shared::storage;
use tauri::{AppHandle, Manager};

#[tauri::command]
#[specta::specta]
pub async fn extract_canvas_links(
    app: AppHandle,
    vault_id: String,
    relative_path: String,
) -> Result<Vec<String>, String> {
    crate::shared::blocking::blocking("extract_canvas_links", move || {
        extract_canvas_links_inner(app, vault_id, relative_path)
    })
    .await
}

pub fn extract_canvas_links_inner(
    app: AppHandle,
    vault_id: String,
    relative_path: String,
) -> Result<Vec<String>, String> {
    let root = storage::vault_path(&app, &vault_id)?;
    let abs = root.join(&relative_path);
    let content = std::fs::read_to_string(&abs).map_err(|e| e.to_string())?;
    canvas_link_extractor::extract_all_link_targets(&content)
}

#[tauri::command]
#[specta::specta]
pub async fn extract_canvas_text(
    app: AppHandle,
    vault_id: String,
    relative_path: String,
) -> Result<String, String> {
    crate::shared::blocking::blocking("extract_canvas_text", move || {
        extract_canvas_text_inner(app, vault_id, relative_path)
    })
    .await
}

pub fn extract_canvas_text_inner(
    app: AppHandle,
    vault_id: String,
    relative_path: String,
) -> Result<String, String> {
    let root = storage::vault_path(&app, &vault_id)?;
    let abs = root.join(&relative_path);
    let content = std::fs::read_to_string(&abs).map_err(|e| e.to_string())?;
    let extracted = canvas_link_extractor::extract_canvas_content(&content)?;
    Ok(extracted.text_body)
}

#[tauri::command]
#[specta::specta]
pub async fn rewrite_canvas_file_refs(
    app: AppHandle,
    vault_id: String,
    canvas_path: String,
    old_path: String,
    new_path: String,
) -> Result<bool, String> {
    crate::shared::blocking::blocking("rewrite_canvas_file_refs", move || {
        rewrite_canvas_file_refs_inner(app, vault_id, canvas_path, old_path, new_path)
    })
    .await
}

pub fn rewrite_canvas_file_refs_inner(
    app: AppHandle,
    vault_id: String,
    canvas_path: String,
    old_path: String,
    new_path: String,
) -> Result<bool, String> {
    let root = storage::vault_path(&app, &vault_id)?;
    let abs = root.join(&canvas_path);
    let content = std::fs::read_to_string(&abs).map_err(|e| e.to_string())?;

    let mut json: serde_json::Value =
        serde_json::from_str(&content).map_err(|e| format!("Failed to parse canvas: {e}"))?;

    let old_name = old_path
        .rsplit('/')
        .next()
        .unwrap_or(&old_path)
        .trim_end_matches(".md");
    let new_name = new_path
        .rsplit('/')
        .next()
        .unwrap_or(&new_path)
        .trim_end_matches(".md");

    let mut changed = false;

    if let Some(nodes) = json.get_mut("nodes").and_then(|n| n.as_array_mut()) {
        for node in nodes {
            if let Some(file_val) = node.get_mut("file") {
                if file_val.as_str() == Some(&old_path) {
                    *file_val = serde_json::Value::String(new_path.clone());
                    changed = true;
                }
            }
            if let Some(text_val) = node.get_mut("text") {
                if let Some(text) = text_val.as_str() {
                    let old_link = format!("[[{old_name}]]");
                    let new_link = format!("[[{new_name}]]");
                    if text.contains(&old_link) {
                        let rewritten = text.replace(&old_link, &new_link);
                        *text_val = serde_json::Value::String(rewritten);
                        changed = true;
                    }
                }
            }
        }
    }

    if changed {
        let output = serde_json::to_string_pretty(&json).map_err(|e| e.to_string())?;
        if app.state::<watched_board::WatchedBoard>()
            .local_write(&abs, || crate::shared::io_utils::atomic_write(&abs, output.as_bytes()))?
            .is_none()
        {
            return Ok(false);
        }
    }

    Ok(changed)
}

#[tauri::command]
#[specta::specta]
pub async fn rewrite_canvas_refs_for_rename(
    app: AppHandle,
    vault_id: String,
    old_path: String,
    new_path: String,
) -> Result<u32, String> {
    crate::shared::blocking::blocking("rewrite_canvas_refs_for_rename", move || {
        rewrite_canvas_refs_for_rename_inner(app, vault_id, old_path, new_path)
    })
    .await
}

pub fn rewrite_canvas_refs_for_rename_inner(
    app: AppHandle,
    vault_id: String,
    old_path: String,
    new_path: String,
) -> Result<u32, String> {
    let root = storage::vault_path(&app, &vault_id)?;
    let note_paths = with_read_conn(&app, &vault_id, list_note_paths)?;
    let moves = HashMap::from([(old_path, new_path)]);
    let links = LinkMoves::new(note_paths, &moves);
    let boards = board_links::rewrite_vault_boards(
        &root,
        &app.state::<watched_board::WatchedBoard>(),
        &links,
    );
    for problem in &boards.skipped {
        log::warn!("Board links are not updated: {problem}");
    }
    if !boards.failed.is_empty() {
        return Err(boards.failed.join("\n"));
    }
    Ok(boards.updated as u32)
}

use crate::features::canvas::watched_board::WatchedBoard;
use crate::features::notes::service::safe_vault_abs;
use crate::features::search::text_extractor::{classify_file, FileCategory};
use crate::shared::io_utils;
use crate::shared::note_lock::lock_note;
use crate::shared::storage;
use ropey::Rope;
use std::collections::{HashMap, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex};
use tauri::Manager;

const MAX_BUFFER_COUNT: usize = 20;

pub struct ManagedBuffer {
    pub rope: Rope,
    pub path: String,
}

pub struct BufferManager {
    pub buffers: Mutex<HashMap<String, Arc<ManagedBuffer>>>,
    access_order: Mutex<VecDeque<String>>,
}

pub(crate) fn read_note_text(path: &Path) -> Result<String, String> {
    match classify_file(path) {
        FileCategory::Pdf | FileCategory::Epub => Err(format!(
            "cannot read \"{}\" as text: the file is a binary document",
            path.display()
        )),
        _ => io_utils::read_text_file(path),
    }
}

pub(crate) fn open_note(root: &Path, note_id: &str) -> Result<String, String> {
    read_note_text(&safe_vault_abs(root, note_id)?)
}

pub(crate) fn save_note(board: &WatchedBoard, abs: &Path, markdown: &str) -> Result<(), String> {
    if abs.exists() {
        refuse_binary_target(abs)?;
    }
    board.write_local_file(abs, markdown.as_bytes())
}

/// A UTF-8 file is text here also when it holds a NUL, because Carbide can have
/// written it.
fn refuse_binary_target(abs: &Path) -> Result<(), String> {
    let is_document = matches!(classify_file(abs), FileCategory::Pdf | FileCategory::Epub);
    let bytes = std::fs::read(abs).map_err(|e| format!("{}: {e}", abs.display()))?;
    if is_document || std::str::from_utf8(&bytes).is_err() {
        read_note_text(abs)?;
    }
    Ok(())
}

impl BufferManager {
    pub fn new() -> Self {
        Self {
            buffers: Mutex::new(HashMap::new()),
            access_order: Mutex::new(VecDeque::new()),
        }
    }

    pub fn open_buffer(
        &self,
        app: &tauri::AppHandle,
        id: String,
        vault_id: String,
        relative_path: String,
    ) -> Result<usize, String> {
        let root = storage::vault_path(app, &vault_id)?;
        let abs = safe_vault_abs(&root, &relative_path)?;

        let content = read_note_text(&abs)?;
        Ok(self.create_buffer(id, &abs, &content))
    }

    /// Holds `content` for `path` without reading the disk, so the file does not
    /// have to exist yet.
    pub fn create_buffer(&self, id: String, path: &Path, content: &str) -> usize {
        let rope = Rope::from_str(content);
        let line_count = rope.len_lines();

        let mut buffers = self.buffers.lock().unwrap();
        let mut access_order = self.access_order.lock().unwrap();

        if buffers.remove(&id).is_some() {
            access_order.retain(|k| k != &id);
        }

        while buffers.len() >= MAX_BUFFER_COUNT {
            if let Some(oldest) = access_order.pop_front() {
                buffers.remove(&oldest);
            } else {
                break;
            }
        }

        buffers.insert(
            id.clone(),
            Arc::new(ManagedBuffer {
                rope,
                path: path.to_string_lossy().to_string(),
            }),
        );
        access_order.push_back(id);
        line_count
    }

    pub fn update_buffer(&self, id: String, content: &str) -> Result<(), String> {
        let mut buffers = self.buffers.lock().unwrap();
        if let Some(buffer) = buffers.get_mut(&id) {
            let path = buffer.path.clone();
            *buffer = Arc::new(ManagedBuffer {
                rope: Rope::from_str(content),
                path,
            });
            Ok(())
        } else {
            Err("Buffer not found".to_string())
        }
    }

    pub fn save_buffer(&self, id: &str, board: &WatchedBoard) -> Result<(), String> {
        let buffer = self.get_buffer(id).ok_or("Buffer not found")?;
        let content = buffer.rope.to_string();
        let path = Path::new(&buffer.path);
        let _lock = lock_note(path);
        board.write_local_file(path, content.as_bytes())
    }

    pub fn get_buffer(&self, id: &str) -> Option<Arc<ManagedBuffer>> {
        let buffers = self.buffers.lock().unwrap();
        buffers.get(id).cloned()
    }

    pub fn close_buffer(&self, id: &str) {
        let mut buffers = self.buffers.lock().unwrap();
        buffers.remove(id);
        let mut access_order = self.access_order.lock().unwrap();
        access_order.retain(|k| k != id);
    }
}

#[tauri::command]
#[specta::specta]
pub async fn open_buffer(
    app: tauri::AppHandle,
    id: String,
    vault_id: String,
    relative_path: String,
) -> Result<usize, String> {
    crate::shared::blocking::blocking("open_buffer", move || {
        open_buffer_inner(app, id, vault_id, relative_path)
    })
    .await
}

pub fn open_buffer_inner(
    app: tauri::AppHandle,
    id: String,
    vault_id: String,
    relative_path: String,
) -> Result<usize, String> {
    let manager = app.state::<BufferManager>();
    manager.open_buffer(&app, id, vault_id, relative_path)
}

#[tauri::command]
#[specta::specta]
pub async fn update_buffer(
    id: String,
    content: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    crate::shared::blocking::blocking("update_buffer", move || {
        update_buffer_inner(id, content, app)
    })
    .await
}

pub fn update_buffer_inner(
    id: String,
    content: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let manager = app.state::<BufferManager>();
    manager.update_buffer(id, &content)
}

#[tauri::command]
#[specta::specta]
pub async fn save_buffer(id: String, app: tauri::AppHandle) -> Result<(), String> {
    crate::shared::blocking::blocking("save_buffer", move || save_buffer_inner(id, app)).await
}

pub fn save_buffer_inner(id: String, app: tauri::AppHandle) -> Result<(), String> {
    let manager = app.state::<BufferManager>();
    manager.save_buffer(&id, &app.state::<WatchedBoard>())
}

#[tauri::command]
#[specta::specta]
pub async fn read_buffer_window(
    id: String,
    start_line: usize,
    end_line: usize,
    app: tauri::AppHandle,
) -> Result<String, String> {
    crate::shared::blocking::blocking("read_buffer_window", move || {
        read_buffer_window_inner(id, start_line, end_line, app)
    })
    .await
}

pub fn read_buffer_window_inner(
    id: String,
    start_line: usize,
    end_line: usize,
    app: tauri::AppHandle,
) -> Result<String, String> {
    let manager = app.state::<BufferManager>();
    let buffer = manager.get_buffer(&id).ok_or("Buffer not found")?;
    let rope = &buffer.rope;

    let line_count = rope.len_lines();
    if start_line >= line_count {
        return Ok(String::new());
    }

    let end_line = end_line.min(line_count);
    if start_line >= end_line {
        return Ok(String::new());
    }

    let start_char = rope.line_to_char(start_line);
    let end_char = if end_line == line_count {
        rope.len_chars()
    } else {
        rope.line_to_char(end_line)
    };

    Ok(rope.slice(start_char..end_char).to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn close_buffer(id: String, app: tauri::AppHandle) -> Result<(), String> {
    crate::shared::blocking::blocking("close_buffer", move || close_buffer_inner(id, app)).await
}

pub fn close_buffer_inner(id: String, app: tauri::AppHandle) -> Result<(), String> {
    let manager = app.state::<BufferManager>();
    manager.close_buffer(&id);
    Ok(())
}

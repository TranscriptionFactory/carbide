use crate::features::{mcp::auth, notes::service::safe_vault_abs};
use crate::shared::{io_utils, storage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{AppHandle, Manager};

#[derive(Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BoardLocation {
    vault_id: String,
    path: String,
}

#[derive(Serialize, Deserialize)]
struct Binding {
    location: BoardLocation,
    absolute: PathBuf,
    digest: String,
}

impl Binding {
    fn board_id(&self) -> String {
        blake3::hash(self.digest.as_bytes()).to_hex().to_string()
    }

    fn matches(&self, token: &str) -> bool {
        auth::verify_token(&self.digest, &blake3::hash(token.as_bytes()).to_hex())
    }
}

type BoardState = Result<Option<Binding>, String>;

#[derive(Clone)]
pub struct WatchedBoard {
    config: PathBuf,
    state: Arc<Mutex<BoardState>>,
}

impl Default for WatchedBoard {
    fn default() -> Self {
        Self::load(auth::dirs_config_path().join("watched-board.json"))
    }
}

impl WatchedBoard {
    pub(crate) fn load(config: PathBuf) -> Self {
        let state = match fs::read(&config) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|e| format!("Invalid watched board configuration: {e}")),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("Cannot read watched board configuration: {e}")),
        };
        Self {
            config,
            state: Arc::new(Mutex::new(state)),
        }
    }

    fn lock(&self) -> MutexGuard<'_, BoardState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn issue(
        &self,
        root: &Path,
        vault_id: String,
        path: String,
    ) -> Result<String, String> {
        let mut state = self.lock();
        if state.as_ref().map_err(Clone::clone)?.is_some() {
            return Err("Revoke the watched board before issuing another credential".into());
        }
        let absolute = safe_vault_abs(root, &path)?;
        if absolute.extension().and_then(|v| v.to_str()) != Some("canvas") {
            return Err("Select an existing .canvas file".into());
        }
        parse_board(&read_board_bytes(&absolute)?)?;
        let token = auth::random_token();
        let binding = Binding {
            location: BoardLocation { vault_id, path },
            absolute,
            digest: blake3::hash(token.as_bytes()).to_hex().to_string(),
        };
        io_utils::atomic_write(
            &self.config,
            serde_json::to_vec(&binding).map_err(|e| e.to_string())?,
        )?;
        *state = Ok(Some(binding));
        Ok(token)
    }

    pub(crate) fn revoke(&self) -> Result<(), String> {
        let mut state = self.lock();
        io_utils::atomic_write(&self.config, b"null")?;
        *state = Ok(None);
        Ok(())
    }

    pub fn allows(&self, token: &str) -> bool {
        self.lock()
            .as_ref()
            .ok()
            .and_then(Option::as_ref)
            .is_some_and(|b| b.matches(token))
    }

    pub(crate) fn local_write<T>(
        &self,
        path: &Path,
        write: impl FnOnce() -> Result<T, String>,
    ) -> Result<Option<T>, String> {
        self.local_writes(&[path], write)
    }

    pub(crate) fn local_writes<T>(
        &self,
        paths: &[impl AsRef<Path>],
        write: impl FnOnce() -> Result<T, String>,
    ) -> Result<Option<T>, String> {
        if !paths
            .iter()
            .any(|p| p.as_ref().extension().is_some_and(|ext| ext == "canvas"))
        {
            return write().map(Some);
        }
        let state = self.lock();
        if let Some(board) = state.as_ref().map_err(Clone::clone)? {
            if paths.iter().any(|p| {
                let path = p.as_ref();
                path == board.absolute || path.canonicalize().ok().as_ref() == Some(&board.absolute)
            }) {
                return Ok(None);
            }
        }
        write().map(Some)
    }

    pub(crate) fn write_local_file(&self, path: &Path, content: &[u8]) -> Result<(), String> {
        self.local_write(path, || io_utils::atomic_write(path, content))?
            .ok_or_else(|| "This agent-managed canvas is watch-only".into())
    }

    pub(crate) fn save_local_board(
        &self,
        path: &Path,
        content: &str,
        expected: &str,
    ) -> Result<(), String> {
        if !path.extension().is_some_and(|ext| ext == "canvas") {
            return Err("Expected a .canvas board".into());
        }
        self.local_write(path, || {
            if read_board_bytes(path)? != expected.as_bytes() {
                return Err(
                    "Board changed on disk. Keep your edits and reconcile before saving.".into(),
                );
            }
            replace_board(path, content.as_bytes())
        })?
        .ok_or_else(|| "This agent-managed canvas is watch-only".into())
    }

    pub fn call(&self, token: &str, name: &str, args: Value) -> Result<Vec<Value>, String> {
        let state = self.lock();
        let binding = state
            .as_ref()
            .map_err(Clone::clone)?
            .as_ref()
            .filter(|b| b.matches(token))
            .ok_or("Board access revoked")?;
        let path = &binding.absolute;
        match name {
            "canvas_read" if args == json!({}) => {
                let bytes = read_board_bytes(path)?;
                Ok(vec![
                    parse_board(&bytes)?,
                    json!({
                        "displayName":path.file_name().and_then(|v| v.to_str()),
                        "boardId":binding.board_id(), "revision":board_revision(&bytes)
                    }),
                ])
            }
            "canvas_apply" => {
                let batch: Batch = serde_json::from_value(args)
                    .map_err(|e| format!("Invalid canvas_apply arguments: {e}"))?;
                if batch
                    .expected_board_id
                    .is_some_and(|id| id != binding.board_id())
                {
                    return Err("Wrong board: use canvas_read to confirm the shared board".into());
                }
                let bytes = read_board_bytes(path)?;
                let mut revision = board_revision(&bytes);
                if batch.expected_revision.is_some_and(|r| r != revision) {
                    return Err(
                        "Stale revision: use canvas_read and reconcile before retrying".into(),
                    );
                }
                let mut board = parse_board(&bytes)?;
                let original = board.clone();
                let mut results = Vec::with_capacity(batch.operations.len());
                for (index, raw) in batch.operations.iter().enumerate() {
                    let context = || format!("operation {index} (id: {})", raw["id"]);
                    let op =
                        Operation::deserialize(raw).map_err(|e| format!("{}: {e}", context()))?;
                    let mut removed_edges = Vec::new();
                    let status = apply_op(&mut board, op, &mut removed_edges)
                        .map_err(|e| format!("{}: {e}", context()))?;
                    let mut result = json!({"op":raw["op"],"id":raw["id"],"status":status});
                    if raw["op"] == "remove" && status == "removed" {
                        result["removedEdgeIds"] = json!(removed_edges);
                    }
                    results.push(result);
                }
                if board != original {
                    let bytes = serde_json::to_vec_pretty(&board).map_err(|e| e.to_string())?;
                    replace_board(path, &bytes)?;
                    revision = board_revision(&bytes);
                }
                Ok(vec![
                    json!({"ok":true,"results":results,"revision":revision}),
                ])
            }
            _ => {
                Err("Expected canvas_read with no arguments or canvas_apply with operations".into())
            }
        }
    }
}

const MAX_BOARD_BYTES: usize = 5 * 1024 * 1024;

fn replace_board(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_BOARD_BYTES {
        return Err("Board exceeds the canvas viewer's 5 MiB limit".into());
    }
    // A unique staging file cannot follow a pre-existing .tmp symlink.
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing board directory")?)
        .map_err(|e| e.to_string())?;
    tmp.as_file()
        .set_permissions(fs::metadata(path).map_err(|e| e.to_string())?.permissions())
        .map_err(|e| e.to_string())?;
    tmp.write_all(bytes)
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    tmp.persist(path)
        .map_err(|e| format!("Cannot replace board: {e}"))?;
    Ok(())
}

fn board_revision(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

fn read_board_bytes(path: &Path) -> Result<Vec<u8>, String> {
    if fs::canonicalize(path).map_err(|e| format!("Cannot resolve board: {e}"))? != path {
        return Err("Board path must not traverse symlinks".into());
    }
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > MAX_BOARD_BYTES as u64 {
        return Err("Board must be a regular .canvas file of at most 5 MiB".into());
    }
    fs::read(path).map_err(|e| e.to_string())
}

pub(crate) fn parse_board(bytes: &[u8]) -> Result<Value, String> {
    let board: Value =
        serde_json::from_slice(bytes).map_err(|e| format!("Invalid board JSON: {e}"))?;
    let mut ids = HashSet::new();
    for key in ["nodes", "edges"] {
        for item in board[key]
            .as_array()
            .ok_or_else(|| format!("Board is missing {key} array"))?
        {
            let id = item["id"]
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or_else(|| format!("Invalid {key} id"))?;
            if !ids.insert(id) {
                return Err(format!("Duplicate board id: {id}"));
            }
        }
    }
    Ok(board)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Batch {
    #[serde(default, deserialize_with = "expected_string")]
    expected_board_id: Option<String>,
    #[serde(default, deserialize_with = "expected_string")]
    expected_revision: Option<String>,
    operations: Vec<Value>,
}

fn expected_string<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    String::deserialize(input).map(Some)
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Operation {
    Add {
        id: String,
        text: String,
        x: Option<f64>,
        y: Option<f64>,
    },
    Update {
        id: String,
        text: String,
    },
    Remove {
        id: String,
    },
    Connect {
        id: String,
        #[serde(rename = "fromNode")]
        from: String,
        #[serde(rename = "toNode")]
        to: String,
        #[serde(default, deserialize_with = "expected_string")]
        label: Option<String>,
    },
    Disconnect {
        id: String,
    },
}

fn apply_op(
    board: &mut Value,
    op: Operation,
    removed_edges: &mut Vec<Value>,
) -> Result<&'static str, String> {
    let id = match &op {
        Operation::Add { id, .. }
        | Operation::Update { id, .. }
        | Operation::Remove { id }
        | Operation::Connect { id, .. }
        | Operation::Disconnect { id } => id,
    };
    if id.trim().is_empty() {
        return Err("Canvas id cannot be empty".into());
    }
    let nodes = board["nodes"].as_array().unwrap();
    let edges = board["edges"].as_array().unwrap();
    let node = nodes.iter().position(|v| v["id"] == *id);
    let edge = edges.iter().position(|v| v["id"] == *id);
    let conflict = format!("Incompatible canvas id: {id}");
    Ok(match op {
        Operation::Add { id, text, x, y } => {
            if x.is_some() != y.is_some() {
                return Err("Provide both x and y or neither".into());
            }
            if edge.is_some() {
                return Err(conflict);
            }
            if let Some(i) = node {
                if nodes[i]["type"] != "text" || nodes[i]["text"] != text {
                    return Err(conflict);
                }
                return Ok("unchanged");
            }
            let x = x.unwrap_or_else(|| {
                nodes
                    .iter()
                    .filter_map(|n| Some(n["x"].as_f64()? + n["width"].as_f64()? + 40.0))
                    .fold(0.0, f64::max)
            });
            if !x.is_finite() {
                return Err("Cannot place card outside finite canvas coordinates".into());
            }
            board["nodes"].as_array_mut().unwrap().push(json!({"id":id,"type":"text","text":text,"x":x,"y":y.unwrap_or(0.0),"width":280,"height":160}));
            "created"
        }
        Operation::Update { id, text } => {
            let i = node.ok_or_else(|| format!("Missing card: {id}"))?;
            if nodes[i]["type"] != "text" {
                return Err(conflict);
            }
            if nodes[i]["text"] == text {
                return Ok("unchanged");
            }
            board["nodes"][i]["text"] = Value::String(text);
            "updated"
        }
        Operation::Remove { id } => {
            if edge.is_some() {
                return Err(conflict);
            }
            if let Some(i) = node {
                board["nodes"].as_array_mut().unwrap().remove(i);
                board["edges"].as_array_mut().unwrap().retain(|e| {
                    let incident = e["fromNode"] == id || e["toNode"] == id;
                    if incident {
                        removed_edges.push(e["id"].clone());
                    }
                    !incident
                });
                "removed"
            } else {
                "unchanged"
            }
        }
        Operation::Connect {
            id,
            from,
            to,
            label,
        } => {
            if node.is_some() {
                return Err(conflict);
            }
            for endpoint in [&from, &to] {
                if !nodes.iter().any(|n| n["id"] == *endpoint) {
                    return Err(format!("Missing edge endpoint: {endpoint}"));
                }
            }
            if let Some(i) = edge {
                if edges[i]["fromNode"] != from
                    || edges[i]["toNode"] != to
                    || label
                        .as_deref()
                        .is_some_and(|label| edges[i]["label"].as_str() != Some(label))
                {
                    return Err(conflict);
                }
                return Ok("unchanged");
            }
            let mut edge = json!({"id":id,"fromNode":from,"toNode":to});
            if let Some(label) = label {
                edge["label"] = Value::String(label);
            }
            board["edges"].as_array_mut().unwrap().push(edge);
            "created"
        }
        Operation::Disconnect { .. } => {
            if node.is_some() {
                return Err(conflict);
            }
            if let Some(i) = edge {
                board["edges"].as_array_mut().unwrap().remove(i);
                "removed"
            } else {
                "unchanged"
            }
        }
    })
}

#[tauri::command]
#[specta::specta]
pub async fn watched_board_status(app: AppHandle) -> Result<Option<BoardLocation>, String> {
    crate::shared::blocking::blocking("watched_board_status", move || {
        Ok(app
            .state::<WatchedBoard>()
            .lock()
            .as_ref()
            .map_err(Clone::clone)?
            .as_ref()
            .map(|b| b.location.clone()))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn watched_board_issue(
    app: AppHandle,
    vault_id: String,
    path: String,
) -> Result<String, String> {
    crate::shared::blocking::blocking("watched_board_issue", move || {
        // Each workbench owns its dirty buffers; this window cannot consent for another.
        if app
            .webview_windows()
            .keys()
            .filter(|label| {
                label.as_str() == "main"
                    || label.starts_with("main-")
                    || label.starts_with("viewer-")
            })
            .count()
            > 1
        {
            return Err(
                "Save edits and close other Carbide windows before sharing a canvas".into(),
            );
        }
        app.state::<WatchedBoard>()
            .issue(&storage::vault_path(&app, &vault_id)?, vault_id, path)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn watched_board_revoke(app: AppHandle) -> Result<(), String> {
    crate::shared::blocking::blocking("watched_board_revoke", move || {
        app.state::<WatchedBoard>().revoke()
    })
    .await
}

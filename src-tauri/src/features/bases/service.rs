use crate::features::notes::service as notes_service;
use crate::features::notes::trash::TrashedEntry;
use crate::features::search::db as search_db;
use crate::features::search::model::{
    BaseFilter, BaseQuery, BaseQueryResults, BaseSort, PropertyInfo,
};
use crate::features::search::service as search_service;
use crate::shared::storage;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

#[derive(Debug, Serialize, Deserialize, Type)]
pub struct KanbanConfig {
    pub group_by: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column_order: Option<Vec<String>>,
}

#[derive(Debug, Serialize, Deserialize, Type)]
pub struct CalendarConfig {
    pub date_property: String,
}

#[derive(Debug, Serialize, Deserialize, Type)]
pub struct TreeConfig {
    pub group_by: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date_format: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Type)]
pub struct BaseViewDefinition {
    pub name: String,
    pub query: BaseQuery,
    pub view_mode: String, // "table" | "list" | "kanban" | "gallery" | "calendar" | "tree"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kanban_config: Option<KanbanConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calendar_config: Option<CalendarConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tree_config: Option<TreeConfig>,
}

#[derive(Debug, Serialize, Deserialize, Type)]
pub struct SavedViewInfo {
    pub name: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub async fn bases_list_properties(
    app: AppHandle,
    vault_id: String,
) -> Result<Vec<PropertyInfo>, String> {
    crate::shared::blocking::blocking("bases_list_properties", move || {
        bases_list_properties_inner(app, vault_id)
    })
    .await
}

pub fn bases_list_properties_inner(
    app: AppHandle,
    vault_id: String,
) -> Result<Vec<PropertyInfo>, String> {
    search_service::with_read_conn(&app, &vault_id, |conn| search_db::list_all_properties(conn))
}

#[tauri::command]
#[specta::specta]
pub async fn bases_query(
    app: AppHandle,
    vault_id: String,
    query: BaseQuery,
) -> Result<BaseQueryResults, String> {
    crate::shared::blocking::blocking("bases_query", move || {
        bases_query_inner(app, vault_id, query)
    })
    .await
}

pub fn bases_query_inner(
    app: AppHandle,
    vault_id: String,
    query: BaseQuery,
) -> Result<BaseQueryResults, String> {
    search_service::with_read_conn(&app, &vault_id, |conn| search_db::query_bases(conn, query))
}

#[tauri::command]
#[specta::specta]
pub async fn bases_count_many(
    app: AppHandle,
    vault_id: String,
    queries: Vec<BaseQuery>,
) -> Result<Vec<u32>, String> {
    crate::shared::blocking::blocking("bases_count_many", move || {
        bases_count_many_inner(app, vault_id, queries)
    })
    .await
}

pub fn bases_count_many_inner(
    app: AppHandle,
    vault_id: String,
    queries: Vec<BaseQuery>,
) -> Result<Vec<u32>, String> {
    search_service::with_read_conn(&app, &vault_id, |conn| {
        search_db::count_bases_many(conn, &queries)
    })
}

#[tauri::command]
#[specta::specta]
pub async fn list_types(
    app: AppHandle,
    vault_id: String,
) -> Result<Vec<search_db::TypeCount>, String> {
    crate::shared::blocking::blocking("list_types", move || list_types_inner(app, vault_id)).await
}

pub fn list_types_inner(
    app: AppHandle,
    vault_id: String,
) -> Result<Vec<search_db::TypeCount>, String> {
    search_service::with_read_conn(&app, &vault_id, |conn| search_db::list_types(conn))
}

#[tauri::command]
#[specta::specta]
pub async fn bases_save_view(
    app: AppHandle,
    vault_id: String,
    path: String,
    view: BaseViewDefinition,
) -> Result<(), String> {
    crate::shared::blocking::blocking("bases_save_view", move || {
        bases_save_view_inner(app, vault_id, path, view)
    })
    .await
}

pub fn bases_save_view_inner(
    app: AppHandle,
    vault_id: String,
    path: String,
    view: BaseViewDefinition,
) -> Result<(), String> {
    if storage::vault_mode_for_id(&app, &vault_id)? == storage::VaultMode::Browse {
        return Err("not available in browse mode".to_string());
    }
    let root = storage::vault_path(&app, &vault_id)?;
    write_view_file(&root, &path, &view)
}

fn require_view_path(path: &str) -> Result<(), String> {
    let candidate = Path::new(path);
    let is_view = candidate.parent() == Some(Path::new(".carbide/bases"))
        && candidate.extension().is_some_and(|ext| ext == "json");
    if is_view {
        Ok(())
    } else {
        Err(format!("{path}: not a saved view in .carbide/bases"))
    }
}

pub(crate) fn write_view_file(
    root: &Path,
    path: &str,
    view: &BaseViewDefinition,
) -> Result<(), String> {
    require_view_path(path)?;
    let abs = notes_service::safe_vault_abs_for_write(root, path)?;
    let json = serde_json::to_string_pretty(view).map_err(|e| e.to_string())?;
    crate::shared::io_utils::atomic_write(&abs, json.as_bytes())
}

#[tauri::command]
#[specta::specta]
pub async fn bases_load_view(
    app: AppHandle,
    vault_id: String,
    path: String,
) -> Result<BaseViewDefinition, String> {
    crate::shared::blocking::blocking("bases_load_view", move || {
        bases_load_view_inner(app, vault_id, path)
    })
    .await
}

pub fn bases_load_view_inner(
    app: AppHandle,
    vault_id: String,
    path: String,
) -> Result<BaseViewDefinition, String> {
    let root = storage::vault_path(&app, &vault_id)?;
    let abs = notes_service::safe_vault_abs(&root, &path)?;

    let content = std::fs::read_to_string(abs).map_err(|e| e.to_string())?;
    let view: BaseViewDefinition = serde_json::from_str(&content).map_err(|e| e.to_string())?;

    Ok(view)
}

#[tauri::command]
#[specta::specta]
pub async fn bases_list_views(
    app: AppHandle,
    vault_id: String,
) -> Result<Vec<SavedViewInfo>, String> {
    crate::shared::blocking::blocking("bases_list_views", move || {
        bases_list_views_inner(app, vault_id)
    })
    .await
}

pub fn bases_list_views_inner(
    app: AppHandle,
    vault_id: String,
) -> Result<Vec<SavedViewInfo>, String> {
    log::info!("bases_list_views phase=begin vault_id={}", vault_id);
    let root = storage::vault_path(&app, &vault_id)?;
    let dir = root.join(".carbide").join("bases");
    if !dir.is_dir() {
        return Ok(vec![]);
    }

    let mut views = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if let Ok(content) = std::fs::read_to_string(&path) {
            if let Ok(view) = serde_json::from_str::<BaseViewDefinition>(&content) {
                let rel = PathBuf::from(".carbide")
                    .join("bases")
                    .join(entry.file_name());
                views.push(SavedViewInfo {
                    name: view.name,
                    path: rel.to_string_lossy().into_owned(),
                    icon: view.icon,
                    color: view.color,
                });
            }
        }
    }

    Ok(views)
}

#[tauri::command]
#[specta::specta]
pub async fn bases_delete_view(
    app: AppHandle,
    vault_id: String,
    path: String,
) -> Result<TrashedEntry, String> {
    crate::shared::blocking::blocking("bases_delete_view", move || {
        bases_delete_view_inner(app, vault_id, path)
    })
    .await
}

pub fn bases_delete_view_inner(
    app: AppHandle,
    vault_id: String,
    path: String,
) -> Result<TrashedEntry, String> {
    let (root, trash_root) = notes_service::vault_and_trash_roots(&app, &vault_id)?;
    delete_view_file(&root, &trash_root, &path)
}

pub(crate) fn delete_view_file(
    root: &Path,
    trash_root: &Path,
    path: &str,
) -> Result<TrashedEntry, String> {
    require_view_path(path)?;
    notes_service::trash_file(root, trash_root, path)
}

const SEED_SENTINEL: &str = ".seeded";

fn slugify(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut prev_dash = false;
    for ch in name.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash {
            out.push('-');
            prev_dash = true;
        }
    }
    out.trim_matches('-').to_string()
}

fn default_seed_views() -> Vec<(BaseViewDefinition, Option<&'static str>)> {
    fn q(filters: Vec<BaseFilter>, sort: Vec<BaseSort>) -> BaseQuery {
        BaseQuery {
            filters,
            sort,
            limit: 100,
            offset: 0,
        }
    }

    vec![
        (
            BaseViewDefinition {
                name: "By Tag".into(),
                query: q(vec![], vec![]),
                view_mode: "tree".into(),
                icon: None,
                color: None,
                kanban_config: None,
                calendar_config: None,
                tree_config: Some(TreeConfig {
                    group_by: vec!["tags".into()],
                    date_format: None,
                }),
            },
            None,
        ),
        (
            BaseViewDefinition {
                name: "By Created Month".into(),
                query: q(vec![], vec![]),
                view_mode: "tree".into(),
                icon: None,
                color: None,
                kanban_config: None,
                calendar_config: None,
                tree_config: Some(TreeConfig {
                    group_by: vec!["created".into()],
                    date_format: Some("YYYY/MM".into()),
                }),
            },
            Some("created"),
        ),
        (
            BaseViewDefinition {
                name: "By Status".into(),
                query: q(vec![], vec![]),
                view_mode: "tree".into(),
                icon: None,
                color: None,
                kanban_config: None,
                calendar_config: None,
                tree_config: Some(TreeConfig {
                    group_by: vec!["status".into()],
                    date_format: None,
                }),
            },
            Some("status"),
        ),
        (
            BaseViewDefinition {
                name: "Modified This Week".into(),
                query: q(
                    vec![BaseFilter {
                        property: "modified".into(),
                        operator: "gt".into(),
                        value: "now()-7d".into(),
                    }],
                    vec![BaseSort {
                        property: "modified".into(),
                        descending: true,
                    }],
                ),
                view_mode: "list".into(),
                icon: None,
                color: None,
                kanban_config: None,
                calendar_config: None,
                tree_config: None,
            },
            None,
        ),
        (
            BaseViewDefinition {
                name: "Orphan Notes".into(),
                query: q(
                    vec![BaseFilter {
                        property: "backlink_count".into(),
                        operator: "eq".into(),
                        value: "0".into(),
                    }],
                    vec![],
                ),
                view_mode: "list".into(),
                icon: None,
                color: None,
                kanban_config: None,
                calendar_config: None,
                tree_config: None,
            },
            Some("backlink_count"),
        ),
        (
            BaseViewDefinition {
                name: "Smart Archive".into(),
                query: q(
                    vec![BaseFilter {
                        property: "accessed".into(),
                        operator: "lt".into(),
                        value: "now()-30d".into(),
                    }],
                    vec![],
                ),
                view_mode: "list".into(),
                icon: None,
                color: None,
                kanban_config: None,
                calendar_config: None,
                tree_config: None,
            },
            None,
        ),
    ]
}

#[tauri::command]
#[specta::specta]
pub async fn bases_seed_default_views(app: AppHandle, vault_id: String) -> Result<u32, String> {
    crate::shared::blocking::blocking("bases_seed_default_views", move || {
        bases_seed_default_views_inner(app, vault_id)
    })
    .await
}

pub fn bases_seed_default_views_inner(app: AppHandle, vault_id: String) -> Result<u32, String> {
    log::info!("bases_seed_default_views phase=begin vault_id={}", vault_id);
    if storage::vault_mode_for_id(&app, &vault_id)? == storage::VaultMode::Browse {
        return Ok(0);
    }
    let root = storage::vault_path(&app, &vault_id)?;
    let dir = root.join(".carbide").join("bases");
    let sentinel = dir.join(SEED_SENTINEL);
    if sentinel.exists() {
        return Ok(0);
    }

    let available: HashSet<String> = search_service::with_read_conn(&app, &vault_id, |conn| {
        search_db::list_all_properties(conn)
    })?
    .into_iter()
    .map(|p: PropertyInfo| p.name)
    .collect();

    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let mut written = 0u32;
    for (view, required_property) in default_seed_views() {
        if let Some(prop) = required_property {
            if !available.contains(prop) {
                continue;
            }
        }
        let slug = slugify(&view.name);
        let file = dir.join(format!("{}.json", slug));
        if file.exists() {
            continue;
        }
        let json = serde_json::to_string_pretty(&view).map_err(|e| e.to_string())?;
        crate::shared::io_utils::atomic_write(&file, json.as_bytes())?;
        written += 1;
    }

    crate::shared::io_utils::atomic_write(&sentinel, b"")?;
    Ok(written)
}

#[tauri::command]
#[specta::specta]
pub async fn bases_update_property(
    app: AppHandle,
    vault_id: String,
    note_path: String,
    key: String,
    value: String,
) -> Result<(), String> {
    crate::shared::blocking::blocking("bases_update_property", move || {
        bases_update_property_inner(app, vault_id, note_path, key, value)
    })
    .await
}

pub fn bases_update_property_inner(
    app: AppHandle,
    vault_id: String,
    note_path: String,
    key: String,
    value: String,
) -> Result<(), String> {
    let root = storage::vault_path(&app, &vault_id)?;
    let index = search_service::NoteTextIndex::open(&app, &vault_id, &note_path)?;
    let index_reply = write_note_property(&root, &note_path, &key, &value, |updated| {
        index.queue(updated, None)
    })?;
    index_reply.recv().map_err(|e| e.to_string())?
}

/// `queue` gets the new text under the note lock, as in `save_and_queue`.
pub(crate) fn write_note_property<T>(
    root: &Path,
    note_path: &str,
    key: &str,
    value: &str,
    queue: impl FnOnce(String) -> T,
) -> Result<T, String> {
    if !note_path.to_lowercase().ends_with(".md") {
        return Err(format!(
            "{note_path}: properties work only on Markdown notes"
        ));
    }
    let abs = notes_service::safe_vault_abs_for_write(root, note_path)?;
    let _lock = crate::shared::note_lock::lock_note(&abs);
    let content = crate::shared::buffer::read_note_text(&abs)?;
    let updated = update_frontmatter_key(&content, key, value)?;
    crate::shared::io_utils::atomic_write(&abs, updated.as_bytes())?;
    Ok(queue(updated))
}

fn update_frontmatter_key(markdown: &str, key: &str, value: &str) -> Result<String, String> {
    let lines: Vec<&str> = markdown.lines().collect();
    if lines.is_empty() || lines[0].trim() != "---" {
        return Ok(format!("---\n{}: {}\n---\n{}", key, value, markdown));
    }

    let end_idx = lines
        .iter()
        .enumerate()
        .skip(1)
        .find(|(_, l)| l.trim() == "---")
        .map(|(i, _)| i)
        .ok_or("Malformed frontmatter: no closing ---")?;

    let key_prefix = format!("{}:", key);
    let trailing_newline = markdown.ends_with('\n');

    for i in 1..end_idx {
        if lines[i].starts_with(&key_prefix) {
            let indent = &lines[i][..lines[i].len() - lines[i].trim_start().len()];
            let new_line = format!("{}{}: {}", indent, key, value);
            // Skip any continuation lines (array items)
            let mut skip_end = i + 1;
            while skip_end < end_idx
                && (lines[skip_end].starts_with("  - ") || lines[skip_end].starts_with("\t- "))
            {
                skip_end += 1;
            }
            let mut out: Vec<String> = lines[..i].iter().map(|s| s.to_string()).collect();
            out.push(new_line);
            out.extend(lines[skip_end..].iter().map(|s| s.to_string()));
            let mut result = out.join("\n");
            if trailing_newline && !result.ends_with('\n') {
                result.push('\n');
            }
            return Ok(result);
        }
    }

    // Key doesn't exist — insert before closing ---
    let new_line = format!("{}: {}", key, value);
    let mut out: Vec<String> = lines[..end_idx].iter().map(|s| s.to_string()).collect();
    out.push(new_line);
    out.extend(lines[end_idx..].iter().map(|s| s.to_string()));
    let mut result = out.join("\n");
    if trailing_newline && !result.ends_with('\n') {
        result.push('\n');
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_frontmatter_key_creates_block_when_missing() {
        let updated = update_frontmatter_key("body text\n", "color", "\"#ff0000\"").unwrap();
        assert_eq!(updated, "---\ncolor: \"#ff0000\"\n---\nbody text\n");
    }

    #[test]
    fn update_frontmatter_key_creates_block_for_empty_note() {
        let updated = update_frontmatter_key("", "icon", "\"🚀\"").unwrap();
        assert_eq!(updated, "---\nicon: \"🚀\"\n---\n");
    }

    #[test]
    fn update_frontmatter_key_replaces_existing_key() {
        let updated =
            update_frontmatter_key("---\ncolor: red\n---\nbody\n", "color", "\"blue\"").unwrap();
        assert_eq!(updated, "---\ncolor: \"blue\"\n---\nbody\n");
    }

    #[test]
    fn update_frontmatter_key_appends_missing_key() {
        let updated =
            update_frontmatter_key("---\ntitle: x\n---\nbody\n", "icon", "\"📁\"").unwrap();
        assert_eq!(updated, "---\ntitle: x\nicon: \"📁\"\n---\nbody\n");
    }

    #[test]
    fn slugify_keeps_alphanumerics_and_collapses_separators() {
        assert_eq!(slugify("By Tag"), "by-tag");
        assert_eq!(slugify("Modified This Week"), "modified-this-week");
        assert_eq!(slugify("  trailing  "), "trailing");
        assert_eq!(slugify("a/b__c"), "a-b-c");
    }

    #[test]
    fn default_seeds_cover_planned_views() {
        let seeds = default_seed_views();
        let names: Vec<&str> = seeds.iter().map(|(v, _)| v.name.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "By Tag",
                "By Created Month",
                "By Status",
                "Modified This Week",
                "Orphan Notes",
                "Smart Archive",
            ]
        );
    }

    #[test]
    fn by_tag_seed_has_no_required_property_and_uses_tree_mode() {
        let seeds = default_seed_views();
        let (view, required) = &seeds[0];
        assert_eq!(view.name, "By Tag");
        assert!(required.is_none(), "tags seed should always apply");
        assert_eq!(view.view_mode, "tree");
        let tree = view.tree_config.as_ref().expect("tree_config required");
        assert_eq!(tree.group_by, vec!["tags"]);
    }

    #[test]
    fn by_created_month_seed_uses_date_format() {
        let (view, required) = default_seed_views().into_iter().nth(1).unwrap();
        assert_eq!(view.name, "By Created Month");
        assert_eq!(required, Some("created"));
        let tree = view.tree_config.as_ref().expect("tree_config required");
        assert_eq!(tree.group_by, vec!["created"]);
        assert_eq!(tree.date_format.as_deref(), Some("YYYY/MM"));
    }

    #[test]
    fn modified_this_week_seed_filters_and_sorts() {
        let (view, required) = default_seed_views().into_iter().nth(3).unwrap();
        assert_eq!(view.name, "Modified This Week");
        assert!(
            required.is_none(),
            "modified seed resolves to mtime_ms, so it always applies"
        );
        assert_eq!(view.query.filters.len(), 1);
        let filter = &view.query.filters[0];
        assert_eq!(filter.property, "modified");
        assert_eq!(filter.operator, "gt");
        assert_eq!(filter.value, "now()-7d");
        assert_eq!(view.query.sort[0].property, "modified");
        assert!(view.query.sort[0].descending);
    }
}

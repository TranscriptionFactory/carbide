pub(crate) mod config;
pub(crate) mod rules;

use crate::features::search::graph_cache::{GraphCache, GraphKind};
use crate::features::search::hnsw_index::SharedVectorIndex;
use crate::features::search::service as search_service;
use crate::shared::storage;
use rules::execute_rules;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::AppHandle;

#[derive(Debug, Serialize, Deserialize, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct SmartLinkRule {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub weight: f64,
}

#[derive(Debug, Serialize, Deserialize, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct SmartLinkRuleGroup {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub rules: Vec<SmartLinkRule>,
}

#[derive(Debug, Serialize, Deserialize, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct SmartLinkRuleMatch {
    pub rule_id: String,
    pub raw_score: f64,
}

#[derive(Debug, Serialize, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct SmartLinkSuggestion {
    pub target_path: String,
    pub target_title: String,
    pub score: f64,
    pub rules: Vec<SmartLinkRuleMatch>,
}

#[derive(Debug, Serialize, Clone, Type)]
#[serde(rename_all = "camelCase")]
pub struct SmartLinkEdge {
    pub source_path: String,
    pub target_path: String,
    pub score: f64,
    pub rules: Vec<SmartLinkRuleMatch>,
}

pub(crate) fn default_rules() -> Vec<SmartLinkRuleGroup> {
    vec![
        SmartLinkRuleGroup {
            id: "metadata".into(),
            name: "Metadata Rules".into(),
            enabled: true,
            rules: vec![
                SmartLinkRule {
                    id: "same_day".into(),
                    name: "Same day creation/modification".into(),
                    enabled: true,
                    weight: 0.3,
                },
                SmartLinkRule {
                    id: "shared_tag".into(),
                    name: "Shared tags".into(),
                    enabled: true,
                    weight: 0.5,
                },
                SmartLinkRule {
                    id: "shared_property".into(),
                    name: "Shared properties".into(),
                    enabled: true,
                    weight: 0.4,
                },
            ],
        },
        SmartLinkRuleGroup {
            id: "semantic".into(),
            name: "Semantic Rules".into(),
            enabled: true,
            rules: vec![
                SmartLinkRule {
                    id: "semantic_similarity".into(),
                    name: "Semantic similarity".into(),
                    enabled: true,
                    weight: 0.6,
                },
                SmartLinkRule {
                    id: "title_overlap".into(),
                    name: "Title overlap".into(),
                    enabled: false,
                    weight: 0.3,
                },
                SmartLinkRule {
                    id: "shared_outlinks".into(),
                    name: "Shared outlinks".into(),
                    enabled: false,
                    weight: 0.4,
                },
                SmartLinkRule {
                    id: "block_semantic_similarity".into(),
                    name: "Block-level semantic similarity".into(),
                    enabled: false,
                    weight: 0.5,
                },
            ],
        },
    ]
}

#[tauri::command]
#[specta::specta]
pub async fn smart_links_load_rules(
    app: AppHandle,
    vault_id: String,
) -> Result<Vec<SmartLinkRuleGroup>, String> {
    crate::shared::blocking::blocking("smart_links_load_rules", move || {
        smart_links_load_rules_inner(app, vault_id)
    })
    .await
}

pub fn smart_links_load_rules_inner(
    app: AppHandle,
    vault_id: String,
) -> Result<Vec<SmartLinkRuleGroup>, String> {
    let root = storage::vault_path(&app, &vault_id)?;
    config::load_rules(&root)
}

#[tauri::command]
#[specta::specta]
pub async fn smart_links_save_rules(
    app: AppHandle,
    vault_id: String,
    rules: Vec<SmartLinkRuleGroup>,
) -> Result<(), String> {
    crate::shared::blocking::blocking("smart_links_save_rules", move || {
        smart_links_save_rules_inner(app, vault_id, rules)
    })
    .await
}

pub fn smart_links_save_rules_inner(
    app: AppHandle,
    vault_id: String,
    rules: Vec<SmartLinkRuleGroup>,
) -> Result<(), String> {
    if storage::vault_mode_for_id(&app, &vault_id)? == storage::VaultMode::Browse {
        return Err("not available in browse mode".to_string());
    }
    let root = storage::vault_path(&app, &vault_id)?;
    config::save_rules(&root, &rules)
}

pub(crate) fn enabled_rule_graphs(groups: &[SmartLinkRuleGroup]) -> (bool, bool) {
    let enabled = |id| {
        groups
            .iter()
            .filter(|group| group.enabled)
            .flat_map(|group| &group.rules)
            .any(|rule| rule.enabled && rule.id == id)
    };
    let blocks = enabled("block_semantic_similarity");
    (blocks || enabled("semantic_similarity"), blocks)
}

fn acquire_rule_graphs(
    graphs: &GraphCache,
    groups: &[SmartLinkRuleGroup],
) -> Result<(Option<SharedVectorIndex>, Option<SharedVectorIndex>), String> {
    let (notes, blocks) = enabled_rule_graphs(groups);
    Ok((
        notes
            .then(|| graphs.acquire(GraphKind::Notes))
            .transpose()?,
        blocks
            .then(|| graphs.acquire(GraphKind::Blocks))
            .transpose()?,
    ))
}

#[tauri::command]
#[specta::specta]
pub async fn smart_links_compute_suggestions(
    app: AppHandle,
    vault_id: String,
    note_path: String,
    limit: Option<usize>,
) -> Result<Vec<SmartLinkSuggestion>, String> {
    crate::shared::blocking::blocking("smart_links_compute_suggestions", move || {
        smart_links_compute_suggestions_inner(app, vault_id, note_path, limit)
    })
    .await
}

pub fn smart_links_compute_suggestions_inner(
    app: AppHandle,
    vault_id: String,
    note_path: String,
    limit: Option<usize>,
) -> Result<Vec<SmartLinkSuggestion>, String> {
    let root = storage::vault_path(&app, &vault_id)?;
    let rule_groups = config::load_rules(&root)?;
    let limit = limit.unwrap_or(20).min(100);

    let (read_conn, graphs) = search_service::read_handles(&app, &vault_id)?;
    let (ni, bi) = acquire_rule_graphs(&graphs, &rule_groups)?;
    let conn = read_conn.lock().map_err(|e| e.to_string())?;

    let ni_guard = ni
        .as_ref()
        .map(|i| i.read())
        .transpose()
        .map_err(|e| e.to_string())?;
    let bi_guard = bi
        .as_ref()
        .map(|i| i.read())
        .transpose()
        .map_err(|e| e.to_string())?;
    let promoted = search_service::resolve_promoted_set(&app, &vault_id, &conn)?;
    execute_rules(
        &conn,
        &note_path,
        &rule_groups,
        limit,
        ni_guard.as_deref(),
        bi_guard.as_deref(),
        &promoted,
    )
}

#[tauri::command]
#[specta::specta]
pub async fn smart_links_compute_vault_edges(
    app: AppHandle,
    vault_id: String,
    min_score: Option<f64>,
    per_note_limit: Option<usize>,
) -> Result<Vec<SmartLinkEdge>, String> {
    let root = storage::vault_path(&app, &vault_id)?;
    let rule_groups = config::load_rules(&root)?;
    let limit = per_note_limit.unwrap_or(5).min(20);
    let threshold = min_score.unwrap_or(0.1);

    // Rule execution walks the whole manifest; as a sync command it would
    // stall the main thread for the duration
    let (read_conn, graphs) = search_service::read_handles(&app, &vault_id)?;
    crate::shared::blocking::blocking("smart_links_compute_vault_edges", move || {
        let (ni, bi) = acquire_rule_graphs(&graphs, &rule_groups)?;
        let (note_paths, promoted): (Vec<String>, _) = {
            let conn = read_conn.lock().map_err(|e| e.to_string())?;
            let paths = crate::features::search::db::get_manifest(&conn)?
                .into_keys()
                .collect();
            let promoted = search_service::resolve_promoted_set(&app, &vault_id, &conn)?;
            (paths, promoted)
        };

        let mut seen = std::collections::HashSet::new();
        let mut edges = Vec::new();

        // Re-acquire the conn and index guards per note so concurrent
        // commands (search, indexing) are not starved for the whole walk
        for source_path in &note_paths {
            let suggestions = {
                let conn = read_conn.lock().map_err(|e| e.to_string())?;
                let ni_guard = ni
                    .as_ref()
                    .map(|i| i.read())
                    .transpose()
                    .map_err(|e| e.to_string())?;
                let bi_guard = bi
                    .as_ref()
                    .map(|i| i.read())
                    .transpose()
                    .map_err(|e| e.to_string())?;
                execute_rules(
                    &conn,
                    source_path,
                    &rule_groups,
                    limit,
                    ni_guard.as_deref(),
                    bi_guard.as_deref(),
                    &promoted,
                )?
            };

            for s in suggestions {
                if s.score < threshold {
                    continue;
                }
                let key = if source_path.as_str() < s.target_path.as_str() {
                    format!("{}|{}", source_path, s.target_path)
                } else {
                    format!("{}|{}", s.target_path, source_path)
                };
                if seen.contains(&key) {
                    continue;
                }
                seen.insert(key);
                edges.push(SmartLinkEdge {
                    source_path: source_path.clone(),
                    target_path: s.target_path,
                    score: s.score,
                    rules: s.rules,
                });
            }
        }

        edges.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        Ok(edges)
    })
    .await
}

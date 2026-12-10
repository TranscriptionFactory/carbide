use crate::features::search::db::open_search_db_at_path;
use crate::features::search::vector_db;
use crate::features::smart_links::{
    default_rules, SmartLinkRule, SmartLinkRuleGroup, SmartLinkSuggestion,
};
use rusqlite::params;
use std::collections::HashSet;
use tempfile::TempDir;

fn setup_db() -> (TempDir, rusqlite::Connection) {
    let tmp = TempDir::new().expect("temp dir");
    let db_path = tmp.path().join("test.db");
    let conn = open_search_db_at_path(&db_path).expect("db open");
    (tmp, conn)
}

fn insert_note(conn: &rusqlite::Connection, path: &str, title: &str, mtime_ms: i64) {
    insert_note_with_times(conn, path, title, mtime_ms, mtime_ms);
}

fn insert_note_with_times(
    conn: &rusqlite::Connection,
    path: &str,
    title: &str,
    ctime_ms: i64,
    mtime_ms: i64,
) {
    conn.execute(
        "INSERT OR REPLACE INTO notes (path, title, mtime_ms, ctime_ms, size_bytes, word_count, char_count, heading_count, reading_time_secs, last_indexed_at, file_type) VALUES (?1, ?2, ?3, ?4, 100, 50, 200, 2, 30, 0, 'md')",
        params![path, title, mtime_ms, ctime_ms],
    )
    .expect("insert note");
}

fn insert_tag(conn: &rusqlite::Connection, path: &str, tag: &str) {
    conn.execute(
        "INSERT OR REPLACE INTO note_inline_tags (path, tag, line, source) VALUES (?1, ?2, 1, 'frontmatter')",
        params![path, tag],
    )
    .expect("insert tag");
}

fn insert_property(conn: &rusqlite::Connection, path: &str, key: &str, value: &str) {
    conn.execute(
        "INSERT INTO note_properties (path, key, value, type) VALUES (?1, ?2, ?3, 'string')",
        params![path, key, value],
    )
    .expect("insert property");
}

fn insert_outlink(conn: &rusqlite::Connection, source: &str, target: &str) {
    conn.execute(
        "INSERT OR REPLACE INTO outlinks (source_path, target_path) VALUES (?1, ?2)",
        params![source, target],
    )
    .expect("insert outlink");
}

fn setup_db_with_vectors() -> (TempDir, rusqlite::Connection) {
    let (tmp, conn) = setup_db();
    vector_db::init_vector_schema(&conn).expect("init vector schema");
    (tmp, conn)
}

fn make_rule_group(rule_id: &str, weight: f64) -> Vec<SmartLinkRuleGroup> {
    vec![SmartLinkRuleGroup {
        id: "test".into(),
        name: "Test".into(),
        enabled: true,
        rules: vec![SmartLinkRule {
            id: rule_id.into(),
            name: rule_id.into(),
            enabled: true,
            weight,
        }],
    }]
}

fn all_promoted(tags: &[&str]) -> HashSet<String> {
    tags.iter().map(|t| t.to_lowercase()).collect()
}

fn compute(
    conn: &rusqlite::Connection,
    note_path: &str,
    groups: &[SmartLinkRuleGroup],
) -> Vec<SmartLinkSuggestion> {
    compute_with(conn, note_path, groups, &all_promoted(&["rust", "coding", "test"]))
}

fn compute_with(
    conn: &rusqlite::Connection,
    note_path: &str,
    groups: &[SmartLinkRuleGroup],
    promoted: &HashSet<String>,
) -> Vec<SmartLinkSuggestion> {
    use crate::features::search::hnsw_index::VectorIndex;
    // Detect dims from first embedding in the DB (tests may use non-384 dims)
    let dims: usize = conn
        .query_row(
            "SELECT length(embedding) / 4 FROM note_embeddings LIMIT 1",
            [],
            |row| row.get(0),
        )
        .unwrap_or(384);
    let (notes, blocks) = crate::features::smart_links::enabled_rule_graphs(groups);
    let note_index = notes.then(|| VectorIndex::rebuild_from_sqlite(conn, "notes", dims).unwrap());
    let block_index = blocks.then(|| VectorIndex::rebuild_from_sqlite(conn, "blocks", dims).unwrap());
    crate::features::smart_links::rules::execute_rules(
        conn,
        note_path,
        groups,
        20,
        note_index.as_ref(),
        block_index.as_ref(),
        promoted,
    )
    .expect("execute_rules")
}

const DAY_MS: i64 = 86_400_000;
/// 2023-11-15T00:00:00Z — the rule buckets by UTC day.
const DAY_0: i64 = 1_700_006_400_000;
const HOUR_MS: i64 = 3_600_000;

fn same_day_groups() -> Vec<SmartLinkRuleGroup> {
    vec![SmartLinkRuleGroup {
        id: "metadata".into(),
        name: "Metadata".into(),
        enabled: true,
        rules: vec![SmartLinkRule {
            id: "same_day".into(),
            name: "Same day".into(),
            enabled: true,
            weight: 1.0,
        }],
    }]
}

#[test]
fn same_day_matches_the_anchor_creation_day_against_either_candidate_timestamp() {
    let (_tmp, conn) = setup_db();
    insert_note_with_times(&conn, "a.md", "Note A", DAY_0 + 9 * HOUR_MS, DAY_0 + DAY_MS + HOUR_MS);
    let evening = DAY_0 + 20 * HOUR_MS;
    insert_note_with_times(&conn, "created.md", "Created", evening, evening);
    insert_note_with_times(&conn, "touched.md", "Touched", DAY_0 - DAY_MS, DAY_0 + 2 * HOUR_MS);
    insert_note_with_times(&conn, "elsewhere.md", "Elsewhere", DAY_0 + DAY_MS, DAY_0 + DAY_MS);

    let results = compute(&conn, "a.md", &same_day_groups());

    let mut paths: Vec<&str> = results.iter().map(|r| r.target_path.as_str()).collect();
    paths.sort_unstable();
    assert_eq!(paths, vec!["created.md", "touched.md"]);
    assert_eq!(results[0].rules.len(), 1);
    assert_eq!(results[0].rules[0].rule_id, "same_day");
}

#[test]
fn same_day_matches_a_note_created_that_day_but_modified_later() {
    let (_tmp, conn) = setup_db();
    insert_note_with_times(&conn, "a.md", "Note A", DAY_0 + 9 * HOUR_MS, DAY_0 + 9 * HOUR_MS);
    insert_note_with_times(
        &conn,
        "drafted.md",
        "Drafted",
        DAY_0 + HOUR_MS,
        DAY_0 + 5 * DAY_MS,
    );

    let results = compute(&conn, "a.md", &same_day_groups());

    assert_eq!(results.len(), 1);
    assert_eq!(results[0].target_path, "drafted.md");
}

#[test]
fn shared_tag_ranks_by_overlap() {
    let (_tmp, conn) = setup_db();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);
    insert_note(&conn, "c.md", "Note C", ts);

    insert_tag(&conn, "a.md", "rust");
    insert_tag(&conn, "a.md", "coding");
    insert_tag(&conn, "b.md", "rust");
    insert_tag(&conn, "b.md", "coding");
    insert_tag(&conn, "c.md", "rust");

    let groups = vec![SmartLinkRuleGroup {
        id: "metadata".into(),
        name: "Metadata".into(),
        enabled: true,
        rules: vec![SmartLinkRule {
            id: "shared_tag".into(),
            name: "Shared tags".into(),
            enabled: true,
            weight: 1.0,
        }],
    }];

    let results = compute(&conn, "a.md", &groups);
    assert_eq!(results.len(), 2);
    assert_eq!(results[0].target_path, "b.md");
    assert!((results[0].score - 1.0).abs() < 0.01);
    assert_eq!(results[1].target_path, "c.md");
    assert!((results[1].score - 0.5).abs() < 0.01);
}

#[test]
fn shared_property_finds_matching_kv_pairs() {
    let (_tmp, conn) = setup_db();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);
    insert_note(&conn, "c.md", "Note C", ts);

    insert_property(&conn, "a.md", "project", "carbide");
    insert_property(&conn, "b.md", "project", "carbide");
    insert_property(&conn, "c.md", "project", "other");

    let groups = vec![SmartLinkRuleGroup {
        id: "metadata".into(),
        name: "Metadata".into(),
        enabled: true,
        rules: vec![SmartLinkRule {
            id: "shared_property".into(),
            name: "Shared properties".into(),
            enabled: true,
            weight: 1.0,
        }],
    }];

    let results = compute(&conn, "a.md", &groups);
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].target_path, "b.md");
}

#[test]
fn disabled_group_skipped() {
    let (_tmp, conn) = setup_db();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);
    insert_tag(&conn, "a.md", "test");
    insert_tag(&conn, "b.md", "test");

    let groups = vec![SmartLinkRuleGroup {
        id: "metadata".into(),
        name: "Metadata".into(),
        enabled: false,
        rules: vec![SmartLinkRule {
            id: "shared_tag".into(),
            name: "Shared tags".into(),
            enabled: true,
            weight: 1.0,
        }],
    }];

    let results = compute(&conn, "a.md", &groups);
    assert!(results.is_empty());
}

#[test]
fn disabled_rule_skipped() {
    let (_tmp, conn) = setup_db();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);
    insert_tag(&conn, "a.md", "test");
    insert_tag(&conn, "b.md", "test");

    let groups = vec![SmartLinkRuleGroup {
        id: "metadata".into(),
        name: "Metadata".into(),
        enabled: true,
        rules: vec![SmartLinkRule {
            id: "shared_tag".into(),
            name: "Shared tags".into(),
            enabled: false,
            weight: 1.0,
        }],
    }];

    let results = compute(&conn, "a.md", &groups);
    assert!(results.is_empty());
}

#[test]
fn multi_rule_scores_aggregate() {
    let (_tmp, conn) = setup_db();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts + 3600_000);
    insert_note(&conn, "c.md", "Note C", ts + 86_400_000);

    insert_tag(&conn, "a.md", "rust");
    insert_tag(&conn, "b.md", "rust");
    insert_tag(&conn, "c.md", "rust");

    let groups = vec![SmartLinkRuleGroup {
        id: "metadata".into(),
        name: "Metadata".into(),
        enabled: true,
        rules: vec![
            SmartLinkRule {
                id: "same_day".into(),
                name: "Same day".into(),
                enabled: true,
                weight: 0.3,
            },
            SmartLinkRule {
                id: "shared_tag".into(),
                name: "Shared tags".into(),
                enabled: true,
                weight: 0.5,
            },
        ],
    }];

    let results = compute(&conn, "a.md", &groups);
    assert_eq!(results.len(), 2);
    assert_eq!(results[0].target_path, "b.md");
    assert!((results[0].score - 0.8).abs() < 0.01); // 0.3*1.0 + 0.5*1.0
    assert_eq!(results[0].rules.len(), 2);
    assert_eq!(results[1].target_path, "c.md");
    assert!((results[1].score - 0.5).abs() < 0.01); // 0.5*1.0 only (different day)
    assert_eq!(results[1].rules.len(), 1);
}

#[test]
fn no_results_for_missing_note() {
    let (_tmp, conn) = setup_db_with_vectors();
    let groups = default_rules();
    let results = compute(&conn, "nonexistent.md", &groups);
    assert!(results.is_empty());
}

#[test]
fn default_rules_structure() {
    let groups = default_rules();
    assert_eq!(groups.len(), 2);
    assert_eq!(groups[0].id, "metadata");
    assert_eq!(groups[0].rules.len(), 3);
    let meta_ids: Vec<&str> = groups[0].rules.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(meta_ids, vec!["same_day", "shared_tag", "shared_property"]);
    assert_eq!(groups[1].id, "semantic");
    assert_eq!(groups[1].rules.len(), 4);
    let sem_ids: Vec<&str> = groups[1].rules.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(
        sem_ids,
        vec![
            "semantic_similarity",
            "title_overlap",
            "shared_outlinks",
            "block_semantic_similarity"
        ]
    );
}

#[test]
fn semantic_similarity_returns_similar_notes() {
    let (_tmp, conn) = setup_db_with_vectors();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);
    insert_note(&conn, "c.md", "Note C", ts);

    let vec_a = vec![1.0f32, 0.0, 0.0];
    let vec_b = vec![0.9, 0.1, 0.0];
    let vec_c = vec![0.0, 0.0, 1.0];
    vector_db::upsert_embedding(&conn, "a.md", &vec_a).expect("upsert a");
    vector_db::upsert_embedding(&conn, "b.md", &vec_b).expect("upsert b");
    vector_db::upsert_embedding(&conn, "c.md", &vec_c).expect("upsert c");

    let groups = make_rule_group("semantic_similarity", 1.0);
    let results = compute(&conn, "a.md", &groups);
    assert!(!results.is_empty());
    assert_eq!(results[0].target_path, "b.md");
    assert_eq!(results[0].rules[0].rule_id, "semantic_similarity");
    assert!(results[0].rules[0].raw_score > 0.5);
}

#[test]
fn semantic_similarity_returns_empty_without_embedding() {
    let (_tmp, conn) = setup_db_with_vectors();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);

    let groups = make_rule_group("semantic_similarity", 1.0);
    let results = compute(&conn, "a.md", &groups);
    assert!(results.is_empty());
}

#[test]
fn title_overlap_finds_similar_titles() {
    let (_tmp, conn) = setup_db();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Rust Programming Guide", ts);
    insert_note(&conn, "b.md", "Rust Programming Tutorial", ts);
    insert_note(&conn, "c.md", "Python Data Science", ts);

    let groups = make_rule_group("title_overlap", 1.0);
    let results = compute(&conn, "a.md", &groups);
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].target_path, "b.md");
    assert_eq!(results[0].rules[0].rule_id, "title_overlap");
    assert!(results[0].rules[0].raw_score > 0.3);
}

#[test]
fn title_overlap_excludes_low_similarity() {
    let (_tmp, conn) = setup_db();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Rust Programming", ts);
    insert_note(&conn, "b.md", "Cooking Recipes", ts);

    let groups = make_rule_group("title_overlap", 1.0);
    let results = compute(&conn, "a.md", &groups);
    assert!(results.is_empty());
}

#[test]
fn shared_outlinks_finds_notes_with_common_targets() {
    let (_tmp, conn) = setup_db();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);
    insert_note(&conn, "c.md", "Note C", ts);
    insert_note(&conn, "target1.md", "Target 1", ts);
    insert_note(&conn, "target2.md", "Target 2", ts);

    insert_outlink(&conn, "a.md", "target1.md");
    insert_outlink(&conn, "a.md", "target2.md");
    insert_outlink(&conn, "b.md", "target1.md");
    insert_outlink(&conn, "b.md", "target2.md");
    insert_outlink(&conn, "c.md", "target1.md");

    let groups = make_rule_group("shared_outlinks", 1.0);
    let results = compute(&conn, "a.md", &groups);
    assert_eq!(results.len(), 2);
    assert_eq!(results[0].target_path, "b.md");
    assert!((results[0].score - 1.0).abs() < 0.01);
    assert_eq!(results[1].target_path, "c.md");
    assert!((results[1].score - 0.5).abs() < 0.01);
}

#[test]
fn shared_outlinks_empty_when_no_outlinks() {
    let (_tmp, conn) = setup_db();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);

    let groups = make_rule_group("shared_outlinks", 1.0);
    let results = compute(&conn, "a.md", &groups);
    assert!(results.is_empty());
}

#[test]
fn cross_group_aggregation_metadata_plus_semantic() {
    let (_tmp, conn) = setup_db_with_vectors();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);

    insert_tag(&conn, "a.md", "rust");
    insert_tag(&conn, "b.md", "rust");

    let vec_a = vec![1.0f32, 0.0, 0.0];
    let vec_b = vec![0.95, 0.05, 0.0];
    vector_db::upsert_embedding(&conn, "a.md", &vec_a).expect("upsert a");
    vector_db::upsert_embedding(&conn, "b.md", &vec_b).expect("upsert b");

    let groups = vec![
        SmartLinkRuleGroup {
            id: "metadata".into(),
            name: "Metadata".into(),
            enabled: true,
            rules: vec![SmartLinkRule {
                id: "shared_tag".into(),
                name: "Shared tags".into(),
                enabled: true,
                weight: 0.5,
            }],
        },
        SmartLinkRuleGroup {
            id: "semantic".into(),
            name: "Semantic".into(),
            enabled: true,
            rules: vec![SmartLinkRule {
                id: "semantic_similarity".into(),
                name: "Semantic".into(),
                enabled: true,
                weight: 0.6,
            }],
        },
    ];

    let results = compute(&conn, "a.md", &groups);
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].target_path, "b.md");
    assert_eq!(results[0].rules.len(), 2);
    let rule_ids: Vec<&str> = results[0]
        .rules
        .iter()
        .map(|r| r.rule_id.as_str())
        .collect();
    assert!(rule_ids.contains(&"shared_tag"));
    assert!(rule_ids.contains(&"semantic_similarity"));
    assert!(results[0].score > 0.5);
}

#[test]
fn block_semantic_similarity_finds_similar_blocks_across_notes() {
    let (_tmp, conn) = setup_db_with_vectors();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);
    insert_note(&conn, "c.md", "Note C", ts);

    let vec_a = vec![1.0f32, 0.0, 0.0];
    let vec_b_similar = vec![0.95, 0.05, 0.0];
    let vec_c_different = vec![0.0, 0.0, 1.0];
    vector_db::upsert_block_embeddings(&conn, "a.md", "h-1-intro-0", std::slice::from_ref(&vec_a), "").unwrap();
    vector_db::upsert_block_embeddings(&conn, "b.md", "h-1-setup-0", std::slice::from_ref(&vec_b_similar), "").unwrap();
    vector_db::upsert_block_embeddings(&conn, "c.md", "h-1-other-0", std::slice::from_ref(&vec_c_different), "").unwrap();

    let groups = make_rule_group("block_semantic_similarity", 1.0);
    let results = compute(&conn, "a.md", &groups);
    assert!(!results.is_empty());
    assert_eq!(results[0].target_path, "b.md");
    assert_eq!(results[0].rules[0].rule_id, "block_semantic_similarity");
    assert!(results[0].rules[0].raw_score > 0.5);
}

#[test]
fn block_semantic_similarity_empty_without_embeddings() {
    let (_tmp, conn) = setup_db_with_vectors();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);

    let groups = make_rule_group("block_semantic_similarity", 1.0);
    let results = compute(&conn, "a.md", &groups);
    assert!(results.is_empty());
}

#[test]
fn block_semantic_similarity_aggregates_best_score_per_note() {
    let (_tmp, conn) = setup_db_with_vectors();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);

    let vec_a1 = vec![1.0f32, 0.0, 0.0];
    let vec_a2 = vec![0.0, 1.0, 0.0];
    let vec_b1 = vec![0.95, 0.05, 0.0];
    let vec_b2 = vec![0.05, 0.95, 0.0];
    vector_db::upsert_block_embeddings(&conn, "a.md", "h-1-intro-0", std::slice::from_ref(&vec_a1), "").unwrap();
    vector_db::upsert_block_embeddings(&conn, "a.md", "h-2-details-0", std::slice::from_ref(&vec_a2), "").unwrap();
    vector_db::upsert_block_embeddings(&conn, "b.md", "h-1-setup-0", std::slice::from_ref(&vec_b1), "").unwrap();
    vector_db::upsert_block_embeddings(&conn, "b.md", "h-2-methods-0", std::slice::from_ref(&vec_b2), "").unwrap();

    let groups = make_rule_group("block_semantic_similarity", 1.0);
    let results = compute(&conn, "a.md", &groups);
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].target_path, "b.md");
    assert!(results[0].score > 0.8);
}

#[test]
fn shared_tag_ignores_candidate_tags() {
    let (_tmp, conn) = setup_db();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);
    insert_tag(&conn, "a.md", "fff");
    insert_tag(&conn, "b.md", "fff");

    let groups = make_rule_group("shared_tag", 1.0);
    let results = compute_with(&conn, "a.md", &groups, &HashSet::new());
    assert!(results.is_empty());
}

#[test]
fn shared_tag_counts_only_promoted_tags() {
    let (_tmp, conn) = setup_db();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);
    insert_note(&conn, "c.md", "Note C", ts);

    insert_tag(&conn, "a.md", "rust");
    insert_tag(&conn, "a.md", "coding");
    insert_tag(&conn, "a.md", "draft");
    insert_tag(&conn, "b.md", "rust");
    insert_tag(&conn, "b.md", "draft");
    insert_tag(&conn, "c.md", "draft");

    let groups = make_rule_group("shared_tag", 1.0);
    let results = compute_with(&conn, "a.md", &groups, &all_promoted(&["rust", "coding"]));
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].target_path, "b.md");
    assert!((results[0].score - 0.5).abs() < 0.01);
}

#[test]
fn shared_tag_matches_promotion_case_insensitively_and_by_ancestor() {
    let (_tmp, conn) = setup_db();
    let ts = 1_700_000_000_000i64;
    insert_note(&conn, "a.md", "Note A", ts);
    insert_note(&conn, "b.md", "Note B", ts);
    insert_tag(&conn, "a.md", "Rust");
    insert_tag(&conn, "a.md", "proj/alpha");
    insert_tag(&conn, "b.md", "Rust");
    insert_tag(&conn, "b.md", "proj/alpha");

    let groups = make_rule_group("shared_tag", 1.0);
    let results = compute_with(&conn, "a.md", &groups, &all_promoted(&["RUST", "proj"]));
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].target_path, "b.md");
    assert!((results[0].score - 1.0).abs() < 0.01);
}

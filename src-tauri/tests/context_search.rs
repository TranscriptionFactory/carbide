use crate::features::search::db as search_db;
use crate::features::search::hnsw_index::VectorIndex;
use crate::features::search::hybrid;
use crate::features::search::model::{HybridSearchHit, IndexNoteMeta, LineRange, SearchScope};
use crate::features::search::service::SearchQueryInput;
use rusqlite::Connection;
use tempfile::TempDir;

const ROUTER_NOTE: &str = "# Router\n\n## Router placement\n\nPut the guest router in the hall, away from the wifi of the neighbours.\nThe password of the admin page is on the label.\n\n## Guest wifi password\n\nhunter2-blue-kettle\n";

struct Vault {
    _dir: TempDir,
    conn: Connection,
    index: VectorIndex,
}

fn meta(path: &str, title: &str, mtime_ms: i64) -> IndexNoteMeta {
    IndexNoteMeta {
        id: path.into(),
        path: path.into(),
        title: title.into(),
        name: path.trim_end_matches(".md").into(),
        mtime_ms,
        ctime_ms: 0,
        size_bytes: 0,
        blurb: String::new(),
        file_type: None,
        source: None,
    }
}

fn vault(notes: &[(&str, &str, &str)]) -> Vault {
    let dir = TempDir::new().expect("tempdir");
    let conn = search_db::open_search_db_at_path(&dir.path().join("search.db")).expect("db");
    for (mtime, (path, title, body)) in notes.iter().enumerate() {
        search_db::upsert_note(&conn, &meta(path, title, mtime as i64), body).expect("upsert");
    }
    Vault { _dir: dir, conn, index: VectorIndex::new(2) }
}

fn query(text: &str) -> SearchQueryInput {
    SearchQueryInput {
        raw: text.into(),
        text: text.into(),
        scope: SearchScope::All,
        path_filter: None,
    }
}

fn context(vault: &Vault, text: &str, limit: usize) -> Vec<HybridSearchHit> {
    hybrid::context_search_with_embedder(
        &vault.conn,
        &vault.index,
        || Ok(vec![1.0, 0.0]),
        &query(text),
        limit,
        None,
        true,
        None,
    )
    .expect("context search")
}

fn omnibar(vault: &Vault, text: &str) -> Vec<HybridSearchHit> {
    hybrid::search_with_embedder(
        &vault.conn,
        &vault.index,
        || Ok(vec![1.0, 0.0]),
        &query(text),
        20,
        None,
        true,
        None,
    )
    .expect("omnibar search")
}

fn paths(hits: &[HybridSearchHit]) -> Vec<&str> {
    hits.iter().map(|h| h.note.path.as_str()).collect()
}

fn matched_text(vault: &Vault, hit: &HybridSearchHit) -> Option<String> {
    let LineRange { start_line, end_line } = hit.matched_section?;
    let body = search_db::get_fts_body(&vault.conn, &hit.note.path)?;
    let lines: Vec<&str> = body.lines().collect();
    Some(lines[start_line as usize..=end_line as usize].join("\n"))
}

#[test]
fn letters_in_order_in_a_filename_are_not_context() {
    let mut vault = vault(&[
        ("bread-crust.md", "Sourdough", "flour and water"),
        ("return-customs-list.md", "Customs", "parcels"),
        ("ownership.md", "Ownership", "the borrow checker of rust"),
    ]);
    vault.index.insert("ownership.md", vec![1.0, 0.0]);

    let hits = context(&vault, "rust", 15);

    assert_eq!(hits[0].note.path, "ownership.md");
    assert!(!paths(&hits).contains(&"return-customs-list.md"), "{:?}", paths(&hits));
}

#[test]
fn every_text_match_outranks_a_name_that_only_contains_the_query() {
    let vault = vault(&[
        ("steamboat.md", "Boats", "a river"),
        ("a.md", "A", "tea tea tea"),
        ("b.md", "B", "one cup of tea with a long list of other words in the same note"),
        ("c.md", "C", "tea and biscuits"),
    ]);

    let hits = context(&vault, "tea", 15);

    assert_eq!(hits.len(), 4);
    assert_eq!(hits[3].note.path, "steamboat.md");
}

#[test]
fn name_guesses_never_push_text_matches_out_of_the_limit() {
    let names: Vec<String> = (0..20).map(|i| format!("steam{i}.md")).collect();
    let mut notes: Vec<(&str, &str, &str)> =
        names.iter().map(|n| (n.as_str(), "Boats", "a river")).collect();
    notes.push(("a.md", "A", "a cup of tea"));
    notes.push(("b.md", "B", "tea and biscuits"));
    let vault = vault(&notes);

    let hits = context(&vault, "tea", 5);

    let mut top = paths(&hits[..2]);
    top.sort();
    assert_eq!(top, vec!["a.md", "b.md"]);
    assert_eq!(hits.len(), 5);
}

#[test]
fn a_file_found_by_name_alone_is_still_retrieved() {
    let vault = vault(&[
        ("refs/annualreport.pdf", "Unrelated", "nothing"),
        ("a.md", "A", "nothing"),
    ]);

    assert_eq!(paths(&context(&vault, "report", 15)), vec!["refs/annualreport.pdf"]);
}

#[test]
fn context_scores_follow_the_order_of_the_hits() {
    let vault = vault(&[
        ("steamboat.md", "Boats", "a river"),
        ("tea.md", "Tea", "leaves"),
        ("a.md", "A", "a cup of tea"),
    ]);

    let hits = context(&vault, "tea", 15);

    assert_eq!(hits.len(), 3);
    assert!(hits.windows(2).all(|w| w[0].score >= w[1].score));
}

#[test]
fn a_text_match_returns_the_section_that_holds_the_phrase() {
    let vault = vault(&[("home/router.md", "Router", ROUTER_NOTE)]);

    let hits = context(&vault, "guest wifi password", 15);

    let text = matched_text(&vault, &hits[0]).expect("a matched section");
    assert!(text.starts_with("## Guest wifi password"), "{text}");
    assert!(text.contains("hunter2-blue-kettle"));
}

#[test]
fn the_section_with_the_most_query_words_wins_when_no_phrase_matches() {
    let vault = vault(&[(
        "n.md",
        "N",
        "# N\n\npump pump pump\n\n## Service\n\nThe pressure of the pump was low.\n\n## Other\n\npressure\n",
    )]);

    let hits = context(&vault, "pressure pump", 15);

    let text = matched_text(&vault, &hits[0]).expect("a matched section");
    assert!(text.starts_with("## Service"), "{text}");
}

#[test]
fn the_matched_section_follows_the_index_on_case_accents_and_prefixes() {
    let vault = vault(&[(
        "n.md",
        "N",
        "# N\n\nintro\n\n## Orders\n\nTwo CAFÉS near the station.\n",
    )]);

    let hits = context(&vault, "cafe", 15);

    let text = matched_text(&vault, &hits[0]).expect("a matched section");
    assert!(text.starts_with("## Orders"), "{text}");
}

#[test]
fn a_match_before_the_first_heading_returns_the_leading_section() {
    let vault = vault(&[(
        "n.md",
        "N",
        "---\ntags: kettle\n---\nThe kettle is blue.\n\n# Later\n\nother words\n",
    )]);

    let hits = context(&vault, "kettle", 15);

    assert_eq!(
        matched_text(&vault, &hits[0]).as_deref().map(str::trim),
        Some("The kettle is blue.")
    );
}

#[test]
fn a_match_outside_the_body_has_no_matched_section() {
    let mut vault = vault(&[
        ("a.md", "Kettle", "# Intro\n\nplain words\n"),
        ("front.md", "F", "---\ntags: kettle\n---\n# Intro\n\nplain words\n"),
        ("near.md", "N", "# Intro\n\nplain words\n"),
    ]);
    vault.index.insert("near.md", vec![1.0, 0.0]);

    let hits = context(&vault, "kettle", 15);

    assert_eq!(hits.len(), 3);
    assert!(hits.iter().all(|h| h.matched_section.is_none()), "{hits:?}");
}

#[test]
fn the_omnibar_ranking_is_fixed() {
    let mut vault = vault(&[
        ("rust.md", "Rust", "notes on the language"),
        ("trust-fund.md", "Funds", "money"),
        ("return-customs-list.md", "Customs", "parcels"),
        ("ownership.md", "Ownership", "the borrow checker of rust"),
        ("near.md", "Near", "systems programming"),
    ]);
    vault.index.insert("ownership.md", vec![1.0, 0.0]);
    vault.index.insert("near.md", vec![0.9, 0.1]);

    let hits = omnibar(&vault, "rust");
    let ranked: Vec<(&str, String)> = hits
        .iter()
        .map(|h| (h.note.path.as_str(), format!("{:.4}", h.score)))
        .collect();

    assert_eq!(
        ranked,
        vec![
            ("rust.md", "0.1231".to_string()),
            ("trust-fund.md", "0.0750".to_string()),
            ("return-customs-list.md", "0.0450".to_string()),
            ("ownership.md", "0.0325".to_string()),
            ("near.md", "0.0161".to_string()),
        ]
    );
    assert!(hits.iter().all(|h| h.matched_section.is_none()));
}

use crate::features::search::db::{self as search_db, KeywordRule};
use crate::features::search::hnsw_index::VectorIndex;
use crate::features::search::hybrid;
use crate::features::search::model::{
    HitSource, HybridSearchHit, IndexNoteMeta, ScopeFilter, SearchScope,
};
use crate::features::search::service::SearchQueryInput;
use rusqlite::Connection;
use tempfile::TempDir;

const ZEBRA: (&str, &str) = (
    "zebra-new.md",
    "# Zebra\n\nintro\n\n## Stripes\n\nThe zebra stripe pattern confuses biting flies.\n",
);

struct Vault {
    _dir: TempDir,
    conn: Connection,
}

fn vault(notes: &[(&str, &str)]) -> Vault {
    let dir = TempDir::new().expect("tempdir");
    let conn = search_db::open_search_db_at_path(&dir.path().join("search.db")).expect("db");
    for (mtime, (path, body)) in notes.iter().enumerate() {
        let meta = IndexNoteMeta {
            id: path.to_string(),
            path: path.to_string(),
            title: format!("Note {mtime}"),
            name: path.trim_end_matches(".md").into(),
            mtime_ms: mtime as i64,
            ctime_ms: 0,
            size_bytes: 0,
            blurb: String::new(),
            file_type: None,
            source: None,
        };
        search_db::upsert_note(&conn, &meta, body).expect("upsert");
    }
    Vault { _dir: dir, conn }
}

fn query(text: &str) -> SearchQueryInput {
    SearchQueryInput {
        raw: text.into(),
        text: text.into(),
        scope: SearchScope::All,
        path_filter: None,
    }
}

fn cold_model() -> Result<Vec<f32>, String> {
    Err("model loading".into())
}

fn ask_with(
    vault: &Vault,
    query: &SearchQueryInput,
    date_range: Option<(i64, i64)>,
    include_linked: bool,
    scope: Option<&ScopeFilter>,
) -> Vec<HybridSearchHit> {
    hybrid::context_search_with_embedder(
        &vault.conn,
        &VectorIndex::new(2),
        cold_model,
        query,
        15,
        date_range,
        include_linked,
        scope,
    )
    .expect("context search")
}

fn ask(vault: &Vault, text: &str) -> Vec<HybridSearchHit> {
    ask_with(vault, &query(text), None, true, None)
}

fn paths(hits: &[HybridSearchHit]) -> Vec<&str> {
    hits.iter().map(|h| h.note.path.as_str()).collect()
}

#[test]
fn a_question_finds_the_note_that_holds_its_content_words() {
    let vault = vault(&[ZEBRA, ("bread.md", "What to do with flour and water")]);

    for question in [
        "What confuses biting flies?",
        "How do zebra stripes confuse biting flies?",
        "What's confusing the biting flies?",
        "What’s biting?",
        "Why don't flies like zebras?",
        "WHICH ANIMAL CONFUSES FLIES",
    ] {
        assert_eq!(paths(&ask(&vault, question)), vec!["zebra-new.md"], "{question}");
    }
}

#[test]
fn a_question_returns_the_section_that_holds_its_content_words() {
    let vault = vault(&[(
        "zebra.md",
        "# Zebra\n\nwhat do we do, and how do we do it\n\n## Stripes\n\nA pattern confuses biting flies.\n",
    )]);

    let hits = ask(&vault, "What confuses the biting flies?");

    assert_eq!(hits[0].source, HitSource::Fts);
    let section = hits[0].matched_section.expect("a matched section");
    assert_eq!(section.start_line, 4);
}

#[test]
fn a_note_with_more_of_the_content_words_comes_first() {
    let vault = vault(&[
        ("one.md", "flies in the kitchen"),
        ("three.md", "a coat confuses biting flies"),
        ("two.md", "biting flies at the lake"),
        ("none.md", "what is this"),
    ]);

    assert_eq!(
        paths(&ask(&vault, "What confuses all those biting flies?")),
        vec!["three.md", "two.md", "one.md"]
    );
}

#[test]
fn a_note_with_the_rarer_content_word_comes_first() {
    let vault = vault(&[
        ("common1.md", "the pump runs"),
        ("common2.md", "the pump stops"),
        ("common3.md", "the pump leaks"),
        ("rare.md", "the gasket fits"),
        ("other1.md", "bread and water"),
        ("other2.md", "tea and biscuits"),
        ("other3.md", "rain on Monday"),
        ("other4.md", "rent is due"),
    ]);

    let hits = ask(&vault, "Which gasket does a pump need?");

    assert_eq!(hits.len(), 4);
    assert_eq!(hits[0].note.path, "rare.md");
}

#[test]
fn function_words_in_a_title_do_not_raise_a_note() {
    let vault = vault(&[("a.md", "gasket seals"), ("b.md", "gasket seals")]);
    vault
        .conn
        .execute("UPDATE notes SET title = 'How do I' WHERE path = 'b.md'", [])
        .expect("title");

    let hits = ask(&vault, "How do I replace a gasket?");

    assert_eq!(hits.len(), 2);
    let step = hits[0].score - hits[1].score;
    assert!(step < 0.001, "a title bonus for function words: {step}");
}

#[test]
fn a_single_letter_matches_only_that_word() {
    let vault = vault(&[("c.md", "pointers in C"), ("cat.md", "cats climb curtains")]);

    assert_eq!(paths(&ask(&vault, "How does C handle memory?")), vec!["c.md"]);
}

#[test]
fn a_query_of_function_words_only_finds_nothing() {
    let vault = vault(&[ZEBRA, ("bread.md", "the start of a story about it")]);

    for text in ["What is it?", "how do I", "Who were they, and why?", "don't", "?", "\"*:-"] {
        assert!(ask(&vault, text).is_empty(), "{text}");
    }
}

#[test]
fn fts_syntax_in_a_question_is_plain_text() {
    let vault = vault(&[ZEBRA]);

    for text in [
        "What \"confuses\" biting insects?",
        "What confuses bit* insects?",
        "what: body:confuses - insects",
        "NOT insects AND confuses OR NEAR(flies, 2)",
        "What {confuses} ^insects (flies",
        "What's \"the biting insects",
    ] {
        assert_eq!(paths(&ask(&vault, text)), vec!["zebra-new.md"], "{text}");
    }
}

#[test]
fn notes_with_each_word_come_before_notes_with_some_of_the_content_words() {
    let vault = vault(&[
        ("both1.md", "biting flies"),
        ("one.md", "flies"),
        ("both2.md", "flies that keep biting all day long near the lake"),
        ("question.md", "what confuses biting flies"),
    ]);

    assert_eq!(
        paths(&ask(&vault, "biting flies")),
        vec!["both1.md", "question.md", "both2.md", "one.md"]
    );
    assert_eq!(
        paths(&ask(&vault, "What confuses biting flies?")),
        vec!["question.md", "both1.md", "both2.md", "one.md"]
    );
}

const DIARY: (&str, &str) = (
    "diary.md",
    "# Diary\n\nI wonder which appliance needs its attention monthly: the lint, the filter, all rinsed.\n",
);
const DRYER: (&str, &str) = (
    "dryer.md",
    "# Dryer\n\nbought in May\n\n## Care\n\nRinse the lint filter of this appliance monthly.\n",
);

#[test]
fn one_note_with_each_word_does_not_hide_the_notes_with_the_content_words() {
    let vault = vault(&[DIARY, DRYER, ("bread.md", "flour and water")]);

    let hits = ask(&vault, "which appliance needs its lint filter rinsed monthly");

    assert_eq!(paths(&hits), vec!["diary.md", "dryer.md"]);
    assert_eq!(hits[1].matched_section.expect("a matched section").start_line, 4);
    assert!(hits[0].matched_section.is_some());
}

#[test]
fn function_words_in_a_title_do_not_raise_a_note_when_another_note_has_each_word() {
    let vault = vault(&[
        ("all.md", "how do i replace a gasket"),
        ("a.md", "gasket seals"),
        ("b.md", "gasket seals"),
    ]);
    vault
        .conn
        .execute("UPDATE notes SET title = 'How do I' WHERE path = 'a.md'", [])
        .expect("title");

    let hits = ask(&vault, "How do I replace a gasket?");

    assert_eq!(hits.len(), 3);
    assert_eq!(hits[0].note.path, "all.md");
    assert!((hits[1].score - hits[2].score).abs() < 0.001, "{hits:?}");
}

#[test]
fn notes_with_each_word_fill_the_result_first() {
    let strict: Vec<String> = (0..50).map(|n| format!("both{n}.md")).collect();
    let mut notes: Vec<(&str, &str)> = strict.iter().map(|p| (p.as_str(), "biting flies")).collect();
    notes.push(("one.md", "flies"));
    let vault = vault(&notes);

    let hits = ask(&vault, "biting flies");

    assert_eq!(hits.len(), 15);
    assert!(!paths(&hits).contains(&"one.md"));
}

#[test]
fn a_file_named_by_the_whole_query_is_not_buried_under_one_word_matches() {
    let vault = vault(&[
        ("refs/annualreport.pdf", "nothing"),
        ("a.md", "a report"),
        ("b.md", "annual rain"),
    ]);

    assert_eq!(paths(&ask(&vault, "annual report")), vec!["refs/annualreport.pdf"]);
}

#[test]
fn the_filters_of_the_search_also_apply_to_a_question() {
    let vault = vault(&[
        ("old/a.md", "biting flies"),
        ("new/b.md", "biting flies"),
        ("@linked/refs/c.md", "biting flies"),
    ]);
    let question = query("What confuses biting flies?");
    let in_folder = SearchQueryInput { path_filter: Some("new".into()), ..query(&question.text) };
    let scope = ScopeFilter { paths: Vec::new(), prefixes: vec!["old/".into()] };

    assert_eq!(ask_with(&vault, &question, None, true, None).len(), 3);
    assert_eq!(paths(&ask_with(&vault, &question, Some((1, 2)), true, None)), vec!["new/b.md"]);
    assert_eq!(paths(&ask_with(&vault, &question, None, true, Some(&scope))), vec!["old/a.md"]);
    assert_eq!(paths(&ask_with(&vault, &in_folder, None, true, None)), vec!["new/b.md"]);
    assert_eq!(ask_with(&vault, &question, None, false, None).len(), 2);
}

#[test]
fn a_question_with_the_model_ready_uses_words_and_vectors() {
    let vault = vault(&[ZEBRA, ("near.md", "insects and coats"), ("far.md", "rent is due")]);
    let mut index = VectorIndex::new(2);
    index.insert("near.md", vec![1.0, 0.0]);
    index.insert("zebra-new.md", vec![0.9, 0.1]);
    index.insert("far.md", vec![0.0, 1.0]);

    let hits = hybrid::context_search_with_embedder(
        &vault.conn,
        &index,
        || Ok(vec![1.0, 0.0]),
        &query("What confuses biting flies?"),
        15,
        None,
        true,
        None,
    )
    .expect("context search");

    assert_eq!(paths(&hits), vec!["zebra-new.md", "near.md", "far.md"]);
    assert_eq!(hits[0].source, HitSource::Both);
    assert!(hits[0].matched_section.is_some());
}

#[test]
fn the_omnibar_still_needs_each_word_of_the_query() {
    let vault = vault(&[ZEBRA]);

    let hits = hybrid::search_with_embedder(
        &vault.conn,
        &VectorIndex::new(2),
        || Ok(vec![1.0, 0.0]),
        &query("What confuses biting flies?"),
        15,
        None,
        true,
        None,
    )
    .expect("omnibar search");

    assert!(hits.is_empty(), "{:?}", paths(&hits));
}

#[test]
fn a_pasted_text_searches_for_its_first_words_one_time_each() {
    let words: Vec<String> = (0..500).map(|n| format!("word{}", n / 2)).collect();
    let first_words: Vec<String> = (0..32).map(|n| format!("word{n}")).collect();

    assert_eq!(KeywordRule::AnyContentWord.terms(&words.join(" ")), first_words);
}

#[test]
fn a_repeated_word_counts_one_time_in_each_letter_case() {
    let terms = KeywordRule::AnyContentWord.terms("Zebra stripes, zebra flies and ZEBRA");

    assert_eq!(terms, ["Zebra", "stripes", "flies"]);
}

#[test]
fn a_long_pasted_text_still_finds_a_note_by_its_first_words() {
    let vault = vault(&[ZEBRA, ("late.md", "a lateword only")]);
    let filler: Vec<String> = (0..500).map(|n| format!("filler{n}")).collect();
    let text = format!("What confuses biting flies? {} lateword", filler.join(" "));

    assert_eq!(paths(&ask(&vault, &text)), vec!["zebra-new.md"]);
}

fn keywords(vault: &Vault, text: &str) -> Vec<HybridSearchHit> {
    hybrid::context_keyword_search(&vault.conn, &query(text), 15, true).expect("keyword search")
}

#[test]
fn a_keyword_search_of_an_agent_answers_a_question() {
    let vault = vault(&[ZEBRA, ("bread.md", "What to do with flour and water")]);
    assert_eq!(paths(&keywords(&vault, "What confuses biting flies?")), vec!["zebra-new.md"]);
}

#[test]
fn a_keyword_search_of_an_agent_does_not_match_letters_in_sequence() {
    let vault = vault(&[("zinc-ebola-report-archive.md", "nothing here")]);
    assert!(keywords(&vault, "zebra").is_empty());
}

#[test]
fn a_keyword_search_of_an_agent_ranks_whole_matches_first_with_positive_scores() {
    let vault = vault(&[
        ("partial.md", "flies flies flies"),
        ("whole.md", "biting insects, for example flies"),
    ]);
    let hits = keywords(&vault, "biting flies");
    assert_eq!(paths(&hits), vec!["whole.md", "partial.md"]);
    assert!(hits[0].score > hits[1].score && hits[1].score > 0.0, "{hits:?}");
    assert!(hits.iter().all(|hit| hit.snippet.is_some()), "{hits:?}");
}

#[test]
fn a_keyword_search_of_an_agent_gives_the_hits_of_a_search_with_no_model() {
    let vault = vault(&[ZEBRA, ("flies.md", "flies"), ("annual-report.md", "text")]);
    for text in ["What confuses flies?", "annual report", "zebra stripe"] {
        assert_eq!(paths(&keywords(&vault, text)), paths(&ask(&vault, text)), "{text}");
    }
}

#[test]
fn a_text_match_in_the_middle_of_a_long_section_gives_its_line_in_the_matched_section() {
    let filler = "a plain entry of the log\n".repeat(200);
    let body = format!("# Log\n\n## Work\n\n{filler}the zebra stripe pattern confuses flies\n{filler}");
    let vault = vault(&[("log.md", &body)]);
    let expected = body.lines().position(|line| line.contains("zebra")).unwrap() as u32;

    for question in ["zebra stripe pattern", "why does a zebra have a stripe pattern"] {
        let hit = ask(&vault, question).remove(0);

        assert_eq!(hit.line, Some(expected), "{question}");
        let section = hit.matched_section.expect("matched section");
        assert!((section.start_line..=section.end_line).contains(&expected), "{question}");
    }
}

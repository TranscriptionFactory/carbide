use crate::features::search::db::{
    get_fts_body, open_search_db_at_path, search, suggest, upsert_note,
    upsert_note_with_links,
};
use crate::features::search::hnsw_index::VectorIndex;
use crate::features::search::hybrid;
use crate::features::search::model::{HybridSearchHit, IndexNoteMeta, SearchHit, SearchScope};
use crate::features::search::service::SearchQueryInput;
use crate::features::search::vector_db::{init_vector_schema, upsert_block_embeddings};
use rusqlite::types::Value;
use rusqlite::Connection;
use std::path::PathBuf;
use tempfile::TempDir;

const LEARNING: &str = "我们今天讨论机器学习的基础知识";

struct Vault {
    _dir: TempDir,
    db: PathBuf,
    conn: Connection,
}

fn meta(path: &str, title: &str) -> IndexNoteMeta {
    IndexNoteMeta {
        id: path.into(),
        path: path.into(),
        title: title.into(),
        name: path.trim_end_matches(".md").into(),
        mtime_ms: 0,
        ctime_ms: 0,
        size_bytes: 0,
        blurb: String::new(),
        file_type: None,
        source: None,
    }
}

fn vault(notes: &[(&str, &str)]) -> Vault {
    let dir = TempDir::new().expect("tempdir");
    let db = dir.path().join("search.db");
    let conn = open_search_db_at_path(&db).expect("db");
    for (path, body) in notes {
        upsert_note_with_links(&conn, &meta(path, "Note"), body).expect("upsert");
    }
    Vault { _dir: dir, db, conn }
}

fn hits(conn: &Connection, query: &str) -> Vec<SearchHit> {
    search(conn, query, SearchScope::All, 20, None, true, None)
        .unwrap_or_else(|e| panic!("{query}: {e}"))
}

fn found(conn: &Connection, query: &str) -> Vec<String> {
    let mut paths: Vec<String> = hits(conn, query).into_iter().map(|h| h.note.path).collect();
    paths.sort();
    paths
}

fn ask(conn: &Connection, text: &str) -> Vec<HybridSearchHit> {
    let query = SearchQueryInput {
        raw: text.into(),
        text: text.into(),
        scope: SearchScope::All,
        path_filter: None,
    };
    hybrid::context_search_with_embedder(
        conn,
        &VectorIndex::new(2),
        || Err("model loading".into()),
        &query,
        15,
        None,
        true,
        None,
    )
    .expect("context search")
}

#[test]
fn a_word_inside_a_run_of_text_is_found() {
    let vault = vault(&[
        ("zh.md", LEARNING),
        ("ja.md", "昨日は東京タワーへ行きました"),
        ("other.md", "学习新的机器"),
    ]);

    for query in ["我们", "机器学习", "知识", "基础"] {
        assert_eq!(found(&vault.conn, query), ["zh.md"], "{query}");
    }
    for query in ["東京", "タワー", "行きました"] {
        assert_eq!(found(&vault.conn, query), ["ja.md"], "{query}");
    }
}

#[test]
fn one_character_is_found_at_each_place() {
    let vault = vault(&[("a.md", "基础知识"), ("b.md", "知道"), ("c.md", "基础")]);

    assert_eq!(found(&vault.conn, "知"), ["a.md", "b.md"]);
    assert_eq!(found(&vault.conn, "識"), Vec::<String>::new());
}

#[test]
fn mixed_text_is_found_by_each_of_its_parts() {
    let vault = vault(&[("rust.md", "Rust言語の所有権とbörrow checker")]);

    for query in ["rust", "Rust言語", "言語", "所有権", "borrow", "権とBörrow", "所有権 checker", "言語 rus"] {
        assert_eq!(found(&vault.conn, query), ["rust.md"], "{query}");
    }
    for query in ["有所", "orrow", "ust言語"] {
        assert!(found(&vault.conn, query).is_empty(), "{query}");
    }
}

#[test]
fn width_forms_and_characters_outside_the_basic_plane_match_themselves() {
    let vault = vault(&[
        ("half.md", "新しいﾃﾞｰﾀです"),
        ("full.md", "新しいデータです"),
        ("latin.md", "東京ＡＢＣ会社"),
        ("rare.md", "大阪の𠮷野家で"),
    ]);

    assert_eq!(found(&vault.conn, "ﾃﾞｰﾀ"), ["half.md"]);
    assert_eq!(found(&vault.conn, "データ"), ["full.md"]);
    assert_eq!(found(&vault.conn, "ａｂｃ"), ["latin.md"]);
    assert_eq!(found(&vault.conn, "𠮷野家"), ["rare.md"]);
    assert_eq!(found(&vault.conn, "𠮷"), ["rare.md"]);
}

#[test]
fn korean_words_match_from_their_start() {
    let vault = vault(&[("ko.md", "오늘은 기계학습을 공부했다")]);

    assert_eq!(found(&vault.conn, "기계학습"), ["ko.md"]);
    assert!(found(&vault.conn, "학습").is_empty());
}

#[test]
fn text_without_these_scripts_matches_as_before() {
    let vault = vault(&[("en.md", "Two CAFÉS near the station, naïve"), ("empty.md", ""), ("sign.md", "。、・")]);

    for query in ["cafe", "stat", "naive", "two cafés"] {
        assert_eq!(found(&vault.conn, query), ["en.md"], "{query}");
    }
    assert!(found(&vault.conn, "ation").is_empty());
    assert!(found(&vault.conn, "。").is_empty());
}

#[test]
fn a_body_with_invalid_utf8_does_not_stop_the_index() {
    let vault = vault(&[]);
    let body = [b"caf\xff ".as_slice(), "学习".as_bytes()].concat();

    vault
        .conn
        .execute(
            "INSERT INTO notes_fts (title, name, path, body) VALUES ('t', 'n', 'bad.md', CAST(?1 AS TEXT))",
            [body],
        )
        .expect("index the text");

    let count: i64 = vault
        .conn
        .query_row("SELECT COUNT(*) FROM notes_fts WHERE notes_fts MATCH '\"caf\"*'", [], |row| row.get(0))
        .expect("query");
    assert_eq!(count, 1);
}

#[test]
fn the_reader_sees_the_text_with_no_added_spaces() {
    let vault = vault(&[("zh.md", LEARNING)]);

    let snippet = hits(&vault.conn, "机器学习").remove(0).snippet.expect("snippet");

    assert_eq!(snippet, "我们今天讨论<b>机器学习</b>的基础知识");
    assert_eq!(get_fts_body(&vault.conn, "zh.md").as_deref(), Some(LEARNING));
}

#[test]
fn a_title_is_suggested_by_a_word_inside_it() {
    let vault = vault(&[]);
    upsert_note(&vault.conn, &meta("a.md", "東京旅行の計画"), "text").expect("upsert");

    let suggested = suggest(&vault.conn, "旅行", 10).expect("suggest");

    assert_eq!(suggested.len(), 1);
}

#[test]
fn a_question_without_spaces_finds_the_section_with_its_words() {
    let vault = vault(&[
        ("zh.md", "# 笔记\n\n今天\n\n## 主题\n\n我们讨论机器学习的基础知识\n"),
        ("other.md", "明天去买面包"),
    ]);

    let hits = ask(&vault.conn, "机器学习是什么？");

    assert_eq!(hits.len(), 1, "{hits:?}");
    assert_eq!(hits[0].note.path, "zh.md");
    assert_eq!(hits[0].matched_section.expect("section").start_line, 4);
}

const QUESTION: &str = "所有権と借用の違い";

fn section_for_the_question(body: &str) -> u32 {
    let vault = vault(&[("ja.md", body)]);
    ask(&vault.conn, QUESTION).remove(0).matched_section.expect("section").start_line
}

#[test]
fn matches_with_no_text_between_them_get_one_pair_of_marks() {
    let vault = vault(&[("ja.md", "所有権と借用")]);
    let marked = |query: &str| -> String {
        vault
            .conn
            .query_row(
                "SELECT highlight(notes_fts, 3, '[', ']') FROM notes_fts WHERE notes_fts MATCH ?1",
                [query],
                |row| row.get(0),
            )
            .expect("highlight")
    };

    assert_eq!(marked(r#""所有"* OR "有権"* OR "権と"*"#), "[所有権と]借用");
    assert_eq!(marked(r#""所有"* OR "権と"*"#), "[所有権と]借用");
    assert_eq!(marked(r#""所有"* OR "と借"*"#), "[所有]権[と借]用");
}

#[test]
fn a_section_with_most_of_the_question_wins_over_a_repeated_part_of_it() {
    let start = section_for_the_question("## 一\n\n所有。所有。所有。\n\n## 二\n\n所有権と借用\n");

    assert_eq!(start, 4);
}

#[test]
fn a_section_with_the_question_in_one_piece_wins_over_its_parts() {
    let parts = "所有権。権と借。借用の。の違い。";
    let start = section_for_the_question(&format!("## 一\n\n{parts}\n\n## 二\n\n{QUESTION}\n"));

    assert_eq!(start, 4);
}

#[test]
fn a_question_in_two_scripts_counts_the_words_of_each() {
    let vault = vault(&[("ja.md", "## 一\n\nRust。Rust。Rust。\n\n## 二\n\nRust所有権\n")]);

    let hits = ask(&vault.conn, "Rust所有権とは何ですか");

    assert_eq!(hits[0].matched_section.expect("section").start_line, 4);
}

const OLD_FTS: &str = "DROP TABLE notes_fts;
    CREATE VIRTUAL TABLE notes_fts USING fts5(
        title, name, path, body,
        tokenize='unicode61 remove_diacritics 2'
    );
    INSERT INTO notes_fts SELECT * FROM saved;
    DROP TABLE saved;
    PRAGMA user_version = 2;";

fn make_old(vault: &Vault) {
    vault
        .conn
        .execute_batch("CREATE TABLE saved AS SELECT title, name, path, body FROM notes_fts;")
        .and_then(|_| vault.conn.execute_batch(OLD_FTS))
        .expect("older index");
}

fn rows_outside_the_text_index(conn: &Connection) -> Vec<(String, Vec<Vec<Value>>)> {
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'notes_fts%' ORDER BY name")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    tables
        .into_iter()
        .map(|table| {
            let mut stmt = conn.prepare(&format!("SELECT * FROM {table}")).unwrap();
            let columns = stmt.column_count();
            let rows = stmt
                .query_map([], |row| (0..columns).map(|i| row.get(i)).collect())
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap();
            (table, rows)
        })
        .collect()
}

#[test]
fn an_older_index_gets_only_a_new_text_index() {
    let vault = vault(&[("zh.md", LEARNING), ("en.md", "# Title\n\nplain [[zh]] words\n")]);
    init_vector_schema(&vault.conn).expect("vector schema");
    upsert_block_embeddings(&vault.conn, "zh.md", "h", &[vec![0.5, 0.5]], "hash").expect("vector");
    make_old(&vault);
    let before = rows_outside_the_text_index(&vault.conn);

    let reopened = open_search_db_at_path(&vault.db).expect("reopen");

    assert_eq!(found(&reopened, "机器学习"), ["zh.md"]);
    assert_eq!(found(&reopened, "plain"), ["en.md"]);
    assert_eq!(get_fts_body(&reopened, "zh.md").as_deref(), Some(LEARNING));
    assert_eq!(rows_outside_the_text_index(&reopened), before);
    assert!(before.iter().any(|(table, rows)| table == "block_embeddings" && rows.len() == 1));
}

#[test]
fn two_connections_that_open_an_older_index_at_one_time_both_work() {
    let vault = vault(&[("zh.md", LEARNING)]);
    for n in 0..300 {
        upsert_note(&vault.conn, &meta(&format!("{n}.md"), "Filler"), &"words here ".repeat(200)).expect("upsert");
    }
    make_old(&vault);

    let openers: Vec<_> = (0..4)
        .map(|_| {
            let db = vault.db.clone();
            std::thread::spawn(move || found(&open_search_db_at_path(&db).expect("open"), "机器学习"))
        })
        .collect();

    for opener in openers {
        assert_eq!(opener.join().expect("thread"), ["zh.md"]);
    }
}

#[test]
#[ignore = "a measurement; run with --ignored --nocapture"]
fn time_of_the_new_text_index_for_5000_notes() {
    let vault = vault(&[]);
    let line = "The pump pressure was low this morning, 我们今天讨论机器学习 and the gasket needs a new seal.\n";
    make_old(&vault);
    vault.conn.execute_batch("BEGIN").unwrap();
    for n in 0..5000 {
        let path = format!("{n}.md");
        let body = format!("# Note {n}\n\n{}", line.repeat(20 + n % 80));
        vault
            .conn
            .execute("INSERT INTO notes (path, title, mtime_ms, size_bytes) VALUES (?1, 'Note', 0, 0)", [&path])
            .unwrap();
        vault
            .conn
            .execute("INSERT INTO notes_fts (title, name, path, body) VALUES ('Note', ?1, ?1, ?2)", [&path, &body])
            .unwrap();
    }
    vault.conn.execute_batch("COMMIT").unwrap();

    let started = std::time::Instant::now();
    let reopened = open_search_db_at_path(&vault.db).expect("reopen");
    println!("new text index: {:?}", started.elapsed());

    let started = std::time::Instant::now();
    assert_eq!(hits(&reopened, "机器学习").len(), 20);
    println!("search that matches 5000 notes: {:?}", started.elapsed());
    let started = std::time::Instant::now();
    ask(&reopened, "What is the pressure of the pump this morning?");
    println!("question, content words in 5000 notes: {:?}", started.elapsed());
}

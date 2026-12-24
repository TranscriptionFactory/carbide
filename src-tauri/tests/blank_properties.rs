use crate::features::mcp::tools::graph::{property_query, QueryByPropertyArgs};
use crate::features::search::db::{
    extract_frontmatter_properties, list_all_properties, list_types, open_search_db_at_path,
    query_bases, rebuild_index,
};
use crate::features::search::model::{BaseFilter, BaseQuery, BaseSort};
use crate::features::smart_links::rules::execute_rules;
use crate::features::smart_links::{SmartLinkRule, SmartLinkRuleGroup};
use rusqlite::Connection;
use std::collections::HashSet;
use std::sync::atomic::AtomicBool;
use tempfile::TempDir;

struct Vault {
    dir: TempDir,
    conn: Connection,
}

fn vault(notes: &[(&str, &str)]) -> Vault {
    let dir = TempDir::new().expect("tempdir");
    let root = dir.path().join("vault");
    std::fs::create_dir(&root).expect("vault dir");
    for (path, body) in notes {
        std::fs::write(root.join(path), body).expect("note");
    }
    let conn = open_search_db_at_path(&dir.path().join("search.db")).expect("db");
    rebuild_index(None, "v", &conn, &root, &AtomicBool::new(false), &|_, _| {}, &mut || {})
        .expect("index");
    Vault { dir, conn }
}

fn status_vault() -> Vault {
    vault(&[
        ("blank.md", "---\nstatus:\npriority:\n---\nbody\n"),
        ("done.md", "---\nstatus: done\npriority: 5\n---\nbody\n"),
        ("last.md", "---\npriority: 1\nstatus:\n---\nbody\n"),
        ("none.md", "status:\n"),
        ("quoted.md", "---\nstatus: \"\"\n---\nbody\n"),
    ])
}

fn found(conn: &Connection, property: &str, operator: Option<&str>, value: Option<&str>) -> Vec<String> {
    let query = property_query(QueryByPropertyArgs {
        vault_id: "v".into(),
        property: property.into(),
        value: value.map(Into::into),
        operator: operator.map(Into::into),
        limit: None,
    });
    let results = query_bases(conn, query).expect("query");
    results.rows.into_iter().map(|row| row.note.path).collect()
}

#[test]
fn a_key_with_no_value_is_found_by_its_name() {
    let vault = status_vault();

    assert_eq!(
        found(&vault.conn, "status", None, None),
        ["blank.md", "done.md", "last.md", "quoted.md"]
    );
    assert_eq!(found(&vault.conn, "status", None, Some("")), ["blank.md", "last.md", "quoted.md"]);
    assert_eq!(found(&vault.conn, "status", None, Some("done")), ["done.md"]);
}

#[test]
fn a_key_with_no_value_is_not_a_number() {
    let vault = status_vault();

    assert_eq!(found(&vault.conn, "priority", Some("lt"), Some("3")), ["last.md"]);
}

#[test]
fn notes_with_no_value_sort_last() {
    let vault = status_vault();
    let query = BaseQuery {
        filters: vec![BaseFilter { property: "priority".into(), operator: "exists".into(), value: String::new() }],
        sort: vec![BaseSort { property: "priority".into(), descending: false }],
        limit: 50,
        offset: 0,
    };

    let rows = query_bases(&vault.conn, query).expect("query").rows;

    let paths: Vec<&str> = rows.iter().map(|r| r.note.path.as_str()).collect();
    assert_eq!(paths, ["last.md", "done.md", "blank.md"]);
}

#[test]
fn a_key_with_no_value_counts_in_the_list_under_the_type_of_its_values() {
    let vault = vault(&[
        ("a.md", "---\npriority:\ntype:\nunused:\n---\n"),
        ("b.md", "---\npriority: 5\ntype: book\n---\n"),
    ]);

    let listed: Vec<(String, String, u32, Vec<String>)> = list_all_properties(&vault.conn)
        .expect("list")
        .into_iter()
        .map(|p| (p.name, p.property_type, p.count as u32, p.unique_values.unwrap_or_default()))
        .collect();

    assert_eq!(
        listed,
        [
            ("priority".into(), "number".into(), 2, vec!["5".into()]),
            ("type".into(), "string".into(), 2, vec!["book".into()]),
            ("unused".into(), "string".into(), 1, Vec::<String>::new()),
        ]
    );
    let types: Vec<String> = list_types(&vault.conn).expect("types").into_iter().map(|t| t.name).collect();
    assert_eq!(types, ["book"]);
}

#[test]
fn a_list_is_not_a_blank_value() {
    for list in ["  - work\n  - home\n", "- work\n- home\n"] {
        let props = extract_frontmatter_properties(&format!("---\nareas:\n{list}next: 1\n---\n"));

        assert_eq!(
            props,
            [
                ("areas".into(), r#"["work","home"]"#.into(), "array".into()),
                ("next".into(), "1".into(), "number".into()),
            ]
        );
    }
}

#[test]
fn notes_that_share_only_a_blank_key_are_not_related() {
    let vault = vault(&[
        ("a.md", "---\nstatus:\narea: home\n---\n"),
        ("b.md", "---\nstatus:\n---\n"),
        ("c.md", "---\narea: home\n---\n"),
    ]);
    let groups = vec![SmartLinkRuleGroup {
        id: "metadata".into(),
        name: "Metadata".into(),
        enabled: true,
        rules: vec![SmartLinkRule { id: "shared_property".into(), name: "Shared".into(), enabled: true, weight: 1.0 }],
    }];

    let related = execute_rules(&vault.conn, "a.md", &groups, 10, None, None, &HashSet::new()).expect("rules");

    let paths: Vec<&str> = related.iter().map(|r| r.target_path.as_str()).collect();
    assert_eq!(paths, ["c.md"]);
}

#[test]
fn an_index_from_an_older_version_gets_its_blank_keys_without_a_new_scan() {
    let vault = status_vault();
    vault
        .conn
        .execute_batch("DELETE FROM note_properties WHERE value = ''; PRAGMA user_version = 2;")
        .expect("older index");

    let reopened = open_search_db_at_path(&vault.dir.path().join("search.db")).expect("reopen");

    assert_eq!(found(&reopened, "status", Some("eq"), None), ["blank.md", "done.md", "last.md", "quoted.md"]);
    let rows: i64 = reopened
        .query_row("SELECT COUNT(*) FROM note_properties", [], |row| row.get(0))
        .expect("count");
    assert_eq!(rows, 7);
}

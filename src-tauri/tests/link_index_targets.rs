use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::AtomicBool;

use rusqlite::{params, Connection};
use tempfile::TempDir;

use crate::features::search::db::{
    get_backlinks, get_orphan_outlinks, open_search_db_at_path, rebuild_index, rename_folder_paths,
    rename_note_path, suggest_planned, sync_index, upsert_note_with_links,
};
use crate::features::mcp::shared_ops::{repair_links_in, LinkRepair};
use crate::features::search::link_rewrite::{find_link_sources, list_note_paths, LinkMoves};
use crate::features::search::model::IndexNoteMeta;
use crate::features::search::vector_db;

struct Vault {
    dir: TempDir,
    conn: Connection,
}

impl Vault {
    fn root(&self) -> std::path::PathBuf {
        self.dir.path().join("vault")
    }

    fn write(&self, path: &str, text: &str) {
        write(&self.root(), path, text);
    }

    fn save(&self, path: &str, text: &str) {
        self.write(path, text);
        let name = path.rsplit('/').next().unwrap().trim_end_matches(".md").to_string();
        let meta = IndexNoteMeta {
            id: path.into(),
            path: path.into(),
            title: name.clone(),
            name,
            mtime_ms: 100,
            ctime_ms: 50,
            size_bytes: text.len() as i64,
            blurb: String::new(),
            file_type: None,
            source: None,
        };
        upsert_note_with_links(&self.conn, &meta, text).unwrap();
    }

    fn backlinks(&self, path: &str) -> Vec<String> {
        let mut paths: Vec<String> =
            get_backlinks(&self.conn, path).unwrap().into_iter().map(|note| note.path).collect();
        paths.sort();
        paths
    }

    fn planned(&self, path: &str) -> Vec<String> {
        get_orphan_outlinks(&self.conn, path).unwrap().into_iter().map(|link| link.target_path).collect()
    }
}

fn write(root: &Path, path: &str, text: &str) {
    let path = root.join(path);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn empty_vault(files: &[(&str, &str)]) -> Vault {
    let dir = TempDir::new().unwrap();
    std::fs::create_dir(dir.path().join("vault")).unwrap();
    let conn = open_search_db_at_path(&dir.path().join("search.db")).unwrap();
    let vault = Vault { dir, conn };
    for (path, text) in files {
        vault.write(path, text);
    }
    vault
}

fn vault(files: &[(&str, &str)]) -> Vault {
    let vault = empty_vault(files);
    rebuild_index(None, "v", &vault.conn, &vault.root(), &AtomicBool::new(false), &|_, _| {}, &mut || {})
        .unwrap();
    vault
}

const LINK_FORMS: &[(&str, &str)] = &[
    ("proj/embed_name.md", "![[seven]]"),
    ("proj/embed_path.md", "![[proj/seven]]"),
    ("proj/markdown.md", "[x](seven.md)"),
    ("proj/markdown_no_extension.md", "[x](seven)"),
    ("proj/dot.md", "[x](./seven.md#part)"),
    ("proj/deep/parent.md", "[x](../seven.md)"),
    ("proj/deep/wiki_parent.md", "[[../seven]]"),
    ("other/from_root.md", "[x](proj/seven.md)"),
    ("other/slash.md", "[x](/proj/seven.md)"),
    ("other/wiki_slash.md", "[[/proj/seven]]"),
    ("other/encoded.md", "[x](../proj/s%65ven.md)"),
];

#[test]
fn each_form_of_a_link_gives_a_backlink() {
    let mut files = vec![("proj/seven.md", "body")];
    files.extend(LINK_FORMS);
    let vault = vault(&files);

    let mut expected: Vec<&str> = LINK_FORMS.iter().map(|(path, _)| *path).collect();
    expected.sort();
    assert_eq!(vault.backlinks("proj/seven.md"), expected);
    for (path, text) in LINK_FORMS {
        assert!(vault.planned(path).is_empty(), "{text}: {:?}", vault.planned(path));
    }
}

#[test]
fn an_embed_of_a_file_is_not_a_note_link() {
    let vault = vault(&[("a.md", "![[image.png]] ![x](photo.jpg) ![[plan]]")]);

    assert_eq!(vault.planned("a.md"), ["plan.md"]);
}

#[test]
fn a_relative_link_does_not_lead_to_the_note_with_its_name_in_the_root() {
    let vault = vault(&[
        ("proj/a.md", "[x](seven.md)"),
        ("proj/seven.md", ""),
        ("seven.md", ""),
    ]);

    assert_eq!(vault.backlinks("proj/seven.md"), ["proj/a.md"]);
    assert!(vault.backlinks("seven.md").is_empty());
}

#[test]
fn a_mark_in_a_name_is_not_a_wildcard() {
    let vault = vault(&[
        ("links.md", "[[a_b]] [[50%]]"),
        ("notes/axb.md", ""),
        ("notes/50 more.md", ""),
    ]);

    assert_eq!(vault.planned("links.md"), ["50%.md", "a_b.md"]);
}

#[test]
fn a_name_with_a_mark_leads_to_its_own_note() {
    let vault = vault(&[
        ("links.md", "[[a_b]]"),
        ("notes/a_b.md", ""),
        ("notes/axb.md", ""),
    ]);

    assert_eq!(vault.backlinks("notes/a_b.md"), ["links.md"]);
}

#[test]
fn a_planned_row_has_the_path_that_a_click_opens() {
    let vault = vault(&[
        ("proj/a.md", "[x](seven.md) [y](../p-eight.md) [z](my%20plan) [[Nine]] [[sub/ten]] [[../up]]"),
        ("other/b.md", "[x](seven.md)"),
    ]);

    assert_eq!(
        vault.planned("proj/a.md"),
        ["Nine.md", "p-eight.md", "proj/my plan.md", "proj/seven.md", "sub/ten.md", "up.md"]
    );
    let sevens: Vec<(String, i64)> = suggest_planned(&vault.conn, "seven", 10)
        .unwrap()
        .into_iter()
        .map(|hit| (hit.target_path, hit.ref_count as i64))
        .collect();
    assert_eq!(sevens, [("other/seven.md".to_string(), 1), ("proj/seven.md".to_string(), 1)]);
}

#[test]
fn a_link_out_of_the_vault_is_not_a_planned_note() {
    let vault = vault(&[("a.md", "[x](../../secret.md) [[../other]]")]);

    assert!(vault.planned("a.md").is_empty());
}

#[test]
fn a_planned_note_that_is_made_gets_its_backlinks() {
    let vault = vault(&[
        ("proj/a.md", "[x](seven.md)"),
        ("other/b.md", "[x](proj/seven.md)"),
        ("c.md", "[[Seven]]"),
        ("d.md", "[[eleven]]"),
    ]);

    vault.save("proj/seven.md", "");

    assert_eq!(vault.backlinks("proj/seven.md"), ["c.md", "other/b.md", "proj/a.md"]);
    for path in ["proj/a.md", "other/b.md", "c.md"] {
        assert!(vault.planned(path).is_empty(), "{path}");
    }
    assert_eq!(vault.planned("d.md"), ["eleven.md"]);
}

#[test]
fn a_first_scan_finds_a_target_that_a_later_batch_adds() {
    let mut files: Vec<(String, String)> =
        (0..250).map(|i| (format!("m/{i:03}.md"), String::new())).collect();
    files.push(("a/links.md".into(), "[[last]] [x](z/last.md)".into()));
    files.push(("z/last.md".into(), String::new()));
    let files: Vec<(&str, &str)> = files.iter().map(|(p, t)| (p.as_str(), t.as_str())).collect();
    let vault = empty_vault(&files);

    sync_index(None, "v", &vault.conn, &vault.root(), &AtomicBool::new(false), &|_, _| {}, &mut || {})
        .unwrap();

    assert_eq!(vault.backlinks("z/last.md"), ["a/links.md"]);
    assert!(vault.planned("a/links.md").is_empty());
}

#[test]
fn an_older_index_gets_its_links_at_the_next_open() {
    let vault = vault(&[
        ("proj/a.md", "[x](seven.md) ![[embedded]]"),
        ("proj/seven.md", ""),
        ("notes/embedded.md", ""),
        ("board.canvas", r#"{"nodes":[{"id":"1","type":"file","file":"proj/seven.md"}]}"#),
    ]);
    vault
        .conn
        .execute_batch(
            "DELETE FROM outlinks WHERE source_path = 'proj/a.md';
             INSERT INTO outlinks VALUES ('proj/a.md', 'seven.md');
             PRAGMA user_version = 3;",
        )
        .unwrap();

    let conn = open_search_db_at_path(&vault.dir.path().join("search.db")).unwrap();
    let vault = Vault { conn, dir: vault.dir };

    assert_eq!(vault.backlinks("proj/seven.md"), ["board.canvas", "proj/a.md"]);
    assert_eq!(vault.backlinks("notes/embedded.md"), ["proj/a.md"]);
    assert!(vault.planned("proj/a.md").is_empty());
}

#[test]
fn a_link_migration_that_stops_in_the_middle_starts_again_at_the_next_open() {
    let vault = vault(&[
        ("a.md", "---\nstatus:\n---\n![[target]]"),
        ("b.md", "![[target]]"),
        ("notes/target.md", ""),
    ]);
    vault
        .conn
        .execute_batch(
            "DELETE FROM outlinks;
             DELETE FROM note_properties;
             INSERT INTO outlinks VALUES ('a.md', 'old.md');
             CREATE TRIGGER stop BEFORE INSERT ON outlinks WHEN NEW.source_path = 'b.md'
             BEGIN SELECT RAISE(ABORT, 'stop'); END;
             PRAGMA user_version = 2;",
        )
        .unwrap();
    let path = vault.dir.path().join("search.db");

    assert!(open_search_db_at_path(&path).is_err());
    assert_eq!(vault.planned("a.md"), ["old.md"]);

    vault.conn.execute_batch("DROP TRIGGER stop").unwrap();
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| open_search_db_at_path(&path).unwrap());
        }
    });
    assert_eq!(vault.backlinks("notes/target.md"), ["a.md", "b.md"]);
    let properties: i64 = vault
        .conn
        .query_row("SELECT COUNT(*) FROM note_properties WHERE key = 'status'", [], |row| row.get(0))
        .unwrap();
    assert_eq!(properties, 1);
}

#[test]
fn a_rename_repairs_each_new_form_of_link_one_time() {
    let mut files = vec![("proj/seven.md", "body")];
    files.extend(LINK_FORMS);
    let vault = vault(&files);
    let moves = HashMap::from([("proj/seven.md".to_string(), "proj/eight.md".to_string())]);

    let sources = find_link_sources(&vault.conn, &moves).unwrap();
    assert_eq!(sources, vault.backlinks("proj/seven.md"));
    let links = LinkMoves::new(list_note_paths(&vault.conn).unwrap(), &moves);
    std::fs::rename(vault.root().join("proj/seven.md"), vault.root().join("proj/eight.md")).unwrap();
    let mut repair = LinkRepair::default();
    repair_links_in(&vault.root(), &sources, &moves, &links, &mut repair);

    assert_eq!((repair.updated, repair.problems.len()), (LINK_FORMS.len(), 0));
    for (path, old) in LINK_FORMS {
        let text = std::fs::read_to_string(vault.root().join(path)).unwrap();
        assert_eq!(text, old.replace("s%65ven", "eight").replace("seven", "eight"), "{path}");
    }
}

#[test]
fn a_renamed_note_keeps_its_backlinks() {
    let vault = vault(&[
        ("a.md", "[[old]]"),
        ("b.md", "[[old]] [[new]]"),
        ("notes/old.md", ""),
    ]);

    rename_note_path(&vault.conn, "notes/old.md", "notes/new.md").unwrap();

    assert_eq!(vault.backlinks("notes/new.md"), ["a.md", "b.md"]);
    assert!(vault.planned("a.md").is_empty());
}

#[test]
fn a_note_that_is_indexed_at_its_new_path_first_keeps_its_backlinks() {
    let vault = vault(&[("a.md", "[[notes/old]]"), ("notes/old.md", "")]);
    vault.save("notes/new.md", "");

    rename_note_path(&vault.conn, "notes/old.md", "notes/new.md").unwrap();

    assert_eq!(vault.backlinks("notes/new.md"), ["a.md"]);
    assert!(vault.planned("a.md").is_empty());
}

#[test]
fn a_folder_rename_does_not_change_the_folder_with_other_case() {
    let vault = empty_vault(&[]);
    vector_db::init_vector_schema(&vault.conn).unwrap();
    let text = "---\nkey: value\n---\n# H\n\n- [ ] task #tag\n\n```rs\ncode\n```\n[[target]]";
    for folder in ["notes", "NOTES"] {
        let path = format!("{folder}/a.md");
        vault.save(&path, text);
        vector_db::upsert_embedding(&vault.conn, &path, &[1., 0.]).unwrap();
        vector_db::upsert_block_embeddings(&vault.conn, &path, "h", &[vec![1., 0.]], "hash").unwrap();
    }
    vault.save("links.md", "[[NOTES/a]] [[notes/a]]");

    assert_eq!(rename_folder_paths(&vault.conn, "notes/", "done/").unwrap(), 1);

    for (table, column) in [
        ("notes", "path"),
        ("notes_fts", "path"),
        ("outlinks", "source_path"),
        ("outlinks", "target_path"),
        ("note_links", "source_path"),
        ("note_links", "target_path"),
        ("note_inline_tags", "path"),
        ("note_sections", "path"),
        ("note_code_blocks", "path"),
        ("note_headings", "note_path"),
        ("tasks", "path"),
        ("note_embeddings", "path"),
        ("block_embeddings", "path"),
    ] {
        let rows = |prefix: &str| -> i64 {
            let sql = format!("SELECT COUNT(*) FROM {table} WHERE substr({column}, 1, ?2) = ?1");
            vault
                .conn
                .query_row(&sql, params![prefix, prefix.len() as i64], |row| row.get(0))
                .unwrap()
        };
        assert_eq!((rows("notes/"), rows("NOTES/"), rows("done/")), (0, 1, 1), "{table}.{column}");
    }
}

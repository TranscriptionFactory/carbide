use std::collections::HashMap;
use std::fs;
use std::path::Path;

use git2::{Repository, Signature};

use crate::features::mcp::shared_ops::{listable_notes, note_page, OpError};
use crate::features::mcp::tools::git::note_history;
use crate::features::mcp::tools::{git, graph, list_page};
use crate::features::notes::service::file_meta;
use crate::features::search::db::CachedNoteMeta;
use crate::shared::vault_ignore::VaultIgnoreMatcher;

const NOTES: [&str; 4] = ["a.md", "p/b.md", "p/q/c.md", "pq/d.md"];

fn vault_with(files: &[&str]) -> tempfile::TempDir {
    let vault = tempfile::tempdir().expect("tempdir");
    for path in files {
        let abs = vault.path().join(path);
        fs::create_dir_all(abs.parent().expect("parent")).expect("folder");
        fs::write(abs, "# Heading in the text\n").expect("file");
    }
    vault
}

fn list(root: &Path, folder: Option<&str>) -> Vec<String> {
    listable_notes(root, &VaultIgnoreMatcher::default(), folder).expect("list")
}

#[test]
fn each_name_of_the_vault_root_lists_all_notes() {
    let vault = vault_with(&NOTES);
    for folder in [None, Some(""), Some("  "), Some("/"), Some("."), Some("./")] {
        assert_eq!(list(vault.path(), folder), NOTES, "{folder:?}");
    }
}

#[test]
fn a_folder_lists_only_the_notes_below_it() {
    let vault = vault_with(&NOTES);
    for folder in ["p", "p/", "/p", "./p"] {
        assert_eq!(list(vault.path(), Some(folder)), ["p/b.md", "p/q/c.md"], "{folder}");
    }
    assert!(list(vault.path(), Some("none")).is_empty());
}

#[test]
fn a_page_takes_its_titles_from_the_index_and_asks_only_for_its_notes() {
    let vault = vault_with(&NOTES);
    let (mtime_ms, _, size_bytes) = file_meta(&vault.path().join("p/b.md")).expect("meta");
    let page = note_page(vault.path(), list(vault.path(), None), 2, 1, |paths| {
        assert_eq!(paths, ["p/b.md", "p/q/c.md"]);
        Some(HashMap::from([(
            "p/b.md".to_string(),
            CachedNoteMeta {
                title: "Title in the index".into(),
                mtime_ms,
                size_bytes,
                content_snippet: None,
                color: None,
                icon: None,
                is_a: None,
            },
        )]))
    })
    .expect("page");

    assert_eq!((page.total, page.offset, page.limit), (4, 1, 2));
    let titles: Vec<&str> = page.items.iter().map(|note| note.title.as_str()).collect();
    assert_eq!(titles, ["Title in the index", "c"], "a note with no index row must not be read");
}

#[test]
fn history_refuses_what_the_note_tools_refuse() {
    let vault = vault_with(&["a.md", ".claude/x.md", "data.csv"]);
    let root = vault.path().to_str().expect("utf-8");
    for path in [".claude/x.md", "data.csv", "../a.md"] {
        let result = note_history(root, path, 5);
        assert!(matches!(result, Err(OpError::BadRequest(_))), "{path}");
    }
}

#[test]
fn history_shows_the_commits_of_a_note_that_is_gone_from_disk() {
    let vault = vault_with(&["old/a.md"]);
    let repo = Repository::init(vault.path()).expect("init");
    let mut index = repo.index().expect("index");
    index.add_path(Path::new("old/a.md")).expect("add");
    let tree = repo.find_tree(index.write_tree().expect("tree id")).expect("tree");
    let author = Signature::now("Test", "test@example.com").expect("signature");
    repo.commit(Some("HEAD"), &author, &author, "first", &tree, &[]).expect("commit");
    fs::remove_dir_all(vault.path().join("old")).expect("remove");

    let commits = note_history(vault.path().to_str().expect("utf-8"), "old/a.md", 5);
    assert_eq!(commits.expect("history").len(), 1);
}

fn entries(count: usize) -> Vec<String> {
    (0..count).map(|n| format!("n{n}")).collect()
}

#[test]
fn a_short_list_is_shown_in_full_with_no_added_line() {
    assert_eq!(list_page("get_backlinks", &entries(2), None, None), "n0\nn1");
    assert_eq!(list_page("get_backlinks", &[], None, None), "");
}

#[test]
fn a_long_list_is_cut_and_its_offsets_reach_each_entry_one_time() {
    let all = entries(450);
    let mut seen = Vec::new();
    let mut offset = 0;
    loop {
        let page = list_page("get_backlinks", &all, Some(offset), None);
        let shown: Vec<&str> = page.lines().filter(|line| !line.starts_with('(')).collect();
        assert!(shown.len() <= 200);
        seen.extend(shown.iter().map(|line| line.to_string()));
        offset += shown.len();
        let next = format!("Call get_backlinks with offset {offset} to read on");
        if !page.contains(&next) {
            break;
        }
    }
    assert_eq!(seen, all);
}

#[test]
fn a_page_obeys_the_limits_and_names_an_offset_after_the_end() {
    assert_eq!(list_page("t", &entries(900), None, Some(9_999)).lines().count(), 501);
    assert_eq!(list_page("t", &entries(300), None, Some(0)).lines().count(), 201);
    let past = list_page("t", &entries(3), Some(3), None);
    assert!(past.contains("offset 3") && past.contains("has 3"), "{past}");
}

#[test]
fn the_tools_with_a_long_list_have_a_limit_and_an_offset() {
    let mut defs = git::tool_definitions();
    defs.extend(graph::tool_definitions());
    for name in ["git_status", "get_backlinks", "get_outgoing_links", "list_properties"] {
        let def = defs.iter().find(|def| def.name == name).expect(name);
        for field in ["limit", "offset"] {
            assert!(def.input_schema.properties.contains_key(field), "{name}: {field}");
        }
    }
}

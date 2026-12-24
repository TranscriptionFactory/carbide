use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::AtomicBool;

use tempfile::TempDir;

use crate::features::mcp::shared_ops::{repair_links_in, LinkRepair};
use crate::features::mcp::tools::git::rename_reply;
use crate::features::search::db::{open_search_db_at_path, rebuild_index, rename_note_path};
use crate::features::search::link_rewrite::{
    find_link_sources, list_note_paths, rewrite_links, LinkMoves,
};

fn vault(files: &[(&str, &str)]) -> TempDir {
    let dir = TempDir::new().unwrap();
    for (path, text) in files {
        let path = dir.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    dir
}

fn index_of(root: &Path) -> (TempDir, rusqlite::Connection) {
    let db_dir = TempDir::new().unwrap();
    let conn = open_search_db_at_path(&db_dir.path().join("test.db")).unwrap();
    let cancel = AtomicBool::new(false);
    rebuild_index(None, "v", &conn, root, &cancel, &|_, _| {}, &mut || {}).unwrap();
    (db_dir, conn)
}

fn moves() -> HashMap<String, String> {
    HashMap::from([("notes/target.md".into(), "notes/renamed.md".into())])
}

const LINKING_NOTES: &[(&str, &str)] = &[
    ("notes/target.md", "[[target]]"),
    ("bare.md", "[[Target]]"),
    ("embed.md", "![[target]]"),
    ("fence.md", "```\n~~~\n```\n[[target]]"),
    ("full.md", "[[notes/target#A]]"),
    ("notes/relative.md", "[t](target.md)"),
    ("unrelated.md", "[[other]] target"),
];

const SOURCES: [&str; 5] = ["bare.md", "embed.md", "fence.md", "full.md", "notes/relative.md"];

#[test]
fn the_index_gives_each_note_that_links_to_the_moved_note() {
    let dir = vault(LINKING_NOTES);
    let (_db, conn) = index_of(dir.path());

    assert_eq!(find_link_sources(&conn, &moves()).unwrap(), SOURCES);

    rename_note_path(&conn, "notes/target.md", "notes/renamed.md").unwrap();
    assert_eq!(find_link_sources(&conn, &moves()).unwrap(), SOURCES);
}

#[test]
fn a_repair_is_the_same_before_and_after_the_index_follows_the_rename() {
    for index_follows in [false, true] {
        let dir = vault(LINKING_NOTES);
        let (_db, conn) = index_of(dir.path());
        std::fs::rename(dir.path().join("notes/target.md"), dir.path().join("notes/renamed.md")).unwrap();
        if index_follows {
            rename_note_path(&conn, "notes/target.md", "notes/renamed.md").unwrap();
        }

        let moves = moves();
        let sources = find_link_sources(&conn, &moves).unwrap();
        let links = LinkMoves::new(list_note_paths(&conn).unwrap(), &moves);
        let mut repair = LinkRepair::default();
        repair_links_in(dir.path(), &sources, &moves, &links, &mut repair);

        assert_eq!((repair.updated, repair.problems.len()), (6, 0));
        let read = |path: &str| std::fs::read_to_string(dir.path().join(path)).unwrap();
        assert_eq!(read("notes/renamed.md"), "[[renamed]]");
        assert_eq!(read("bare.md"), "[[renamed]]");
        assert_eq!(read("embed.md"), "![[renamed]]");
        assert_eq!(read("fence.md"), "```\n~~~\n```\n[[renamed]]");
        assert_eq!(read("full.md"), "[[notes/renamed#A]]");
        assert_eq!(read("notes/relative.md"), "[t](renamed.md)");
    }
}

#[test]
fn a_note_that_cannot_be_updated_is_named_and_the_others_are_updated() {
    let dir = vault(&[("notes/renamed.md", ""), ("b.md", "[[target]]")]);
    let moves = moves();
    let mut repair = LinkRepair::default();

    repair_links_in(
        dir.path(),
        &["a.md".to_string(), "b.md".to_string()],
        &moves,
        &LinkMoves::new([], &moves),
        &mut repair,
    );

    assert_eq!(repair.updated, 1);
    assert_eq!(repair.problems.len(), 1);
    let reply = rename_reply("x → y", &repair);
    assert!(reply.starts_with("Renamed: x → y. Updated links in 1 note(s)."), "{reply}");
    assert!(reply.contains("\n- a.md: "), "{reply}");
}

#[test]
fn the_index_gives_the_notes_with_a_table_link_a_title_or_a_reference_definition() {
    let dir = vault(&[
        ("notes/target.md", "body"),
        ("angle.md", "[t](<notes/target.md> \"a\")"),
        ("definition.md", "[t][ref]\n\n[ref]: notes/target.md#A \"a\"\n"),
        ("encoded.md", "[ref]: notes/t%61rget.md\n"),
        ("table.md", "| a |\n| - |\n| [[target\\|b]] |\n"),
        ("title.md", "[t](notes/target.md \"a/b\")"),
        ("title_with_marks.md", "[t](notes/target.md \"a > b\")"),
        ("unrelated.md", "[t][ref]\n\n[ref]: other.md \"target\"\n[x](<y.md>)"),
        ("words.md", "[target]: x.md and target"),
    ]);
    let (_db, conn) = index_of(dir.path());
    let expected = [
        "angle.md",
        "definition.md",
        "encoded.md",
        "table.md",
        "title.md",
        "title_with_marks.md",
    ];

    assert_eq!(find_link_sources(&conn, &moves()).unwrap(), expected);

    rename_note_path(&conn, "notes/target.md", "notes/renamed.md").unwrap();
    assert_eq!(find_link_sources(&conn, &moves()).unwrap(), expected);
}

#[test]
fn the_index_gives_the_notes_whose_only_link_has_a_hash_a_short_title_or_an_image() {
    let dir = vault(&[
        ("notes/C# notes.md", "body"),
        ("hash.md", "[x](notes/C%23%20notes.md)"),
        ("hash_heading.md", "[x](notes/C%23%20notes#Part)"),
        ("image.md", "[![alt](a.png)](notes/C%23%20notes.md)"),
        ("title.md", "[t](notes/C%23%20notes \"title\")"),
        ("unrelated.md", "[x](notes/C.md) [![C# notes](C%23%20notes.png)](other.md)"),
    ]);
    let (_db, conn) = index_of(dir.path());
    let moves = HashMap::from([("notes/C# notes.md".into(), "notes/D# notes.md".into())]);
    let expected = ["hash.md", "hash_heading.md", "image.md", "title.md"];

    assert_eq!(find_link_sources(&conn, &moves).unwrap(), expected);

    let sources = expected.map(String::from);
    let links = LinkMoves::new(list_note_paths(&conn).unwrap(), &moves);
    std::fs::rename(dir.path().join("notes/C# notes.md"), dir.path().join("notes/D# notes.md")).unwrap();
    let mut repair = LinkRepair::default();
    repair_links_in(dir.path(), &sources, &moves, &links, &mut repair);

    assert_eq!((repair.updated, repair.problems.len()), (4, 0));
    let read = |path: &str| std::fs::read_to_string(dir.path().join(path)).unwrap();
    assert_eq!(read("hash.md"), "[x](notes/D%23%20notes.md)");
    assert_eq!(read("hash_heading.md"), "[x](notes/D%23%20notes#Part)");
    assert_eq!(read("image.md"), "[![alt](a.png)](notes/D%23%20notes.md)");
    assert_eq!(read("title.md"), "[t](notes/D%23%20notes \"title\")");
}

#[test]
fn a_rewrite_with_the_names_of_the_text_follows_each_link_as_with_all_notes() {
    let texts = [
        "[[target]] [[Target#a|b]] [[other]] [[./target]] [[../notes/target.md]]",
        "[x](notes/target.md) [x](t%61rget) [x](../notes/target.md \"t\") [[/notes/target]]",
        "[r]: <notes/target.md#x> \"t\"",
        "`[[target` [[target]] ``[x](target.md)``",
        "[x](other.md) [x](deep/other.md)",
        "no link",
    ];
    let vaults: [&[&str]; 4] = [
        &["index.md", "notes/target.md", "notes/other.md", "notes/deep/other.md"],
        &["target.md", "notes/target.md", "a/renamed.md"],
        &["notes/renamed.md", "x/target.md"],
        &[],
    ];
    let moves = moves();
    for (text, vault) in texts.iter().flat_map(|text| vaults.iter().map(move |vault| (text, vault))) {
        for source in ["index.md", "notes/a.md", "notes/deep/a.md"] {
            let paths = || vault.iter().map(|path| path.to_string());
            let with_all = LinkMoves::new(paths(), &moves);
            let with_names = LinkMoves::for_text(paths(), &moves, text);
            let rewrite = |links| rewrite_links(text.to_string(), source, "x/a.md", links).markdown;
            assert_eq!(rewrite(&with_names), rewrite(&with_all), "{source}: {text} in {vault:?}");
        }
    }
}

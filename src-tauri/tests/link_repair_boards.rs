use std::collections::HashMap;
use std::path::Path;

use serde_json::{json, Value};
use tempfile::TempDir;

use crate::features::canvas::board_links::{rewrite_boards_after_moves, BoardRewrite, MovedPath};
use crate::features::canvas::watched_board::WatchedBoard;
use crate::features::mcp::shared_ops::{repair_vault_links, LinkRepair};
use crate::features::search::link_rewrite::LinkMoves;

struct Vault {
    dir: TempDir,
    config: TempDir,
}

impl Vault {
    fn new(files: &[(&str, String)]) -> Self {
        let vault = Self {
            dir: TempDir::new().unwrap(),
            config: TempDir::new().unwrap(),
        };
        for (path, text) in files {
            let path = vault.root().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        vault
    }

    fn root(&self) -> &Path {
        self.dir.path()
    }

    fn guard(&self) -> WatchedBoard {
        WatchedBoard::load(self.config.path().join("binding.json"))
    }

    fn repair(&self, guard: &WatchedBoard, moves: &[(&str, &str)]) -> LinkRepair {
        let moves: HashMap<String, String> =
            moves.iter().map(|(from, to)| (from.to_string(), to.to_string())).collect();
        let note_paths = ["notes/other.md".to_string(), "other/target.md".to_string()];
        let links = LinkMoves::new(note_paths, &moves);
        let mut repair = LinkRepair::default();
        repair_vault_links(self.root(), guard, &[], &moves, &links, &mut repair);
        repair
    }

    fn repair_app_move(&self, note_paths: &[&str], moves: &[(&str, &str)]) -> BoardRewrite {
        let moves: Vec<MovedPath> = moves
            .iter()
            .map(|(from, to)| MovedPath { from: from.to_string(), to: to.to_string() })
            .collect();
        let note_paths = note_paths.iter().map(|path| path.to_string()).collect();
        rewrite_boards_after_moves(self.root(), &self.guard(), note_paths, &moves)
    }

    fn text(&self, path: &str) -> String {
        std::fs::read_to_string(self.root().join(path)).unwrap()
    }

    fn json(&self, path: &str) -> Value {
        serde_json::from_str(&self.text(path)).unwrap()
    }
}

fn text_card(text: &str) -> String {
    json!({"nodes": [{"id": "1", "type": "text", "text": text}], "edges": []}).to_string()
}

const RENAME: &[(&str, &str)] = &[("notes/target.md", "notes/renamed.md")];

#[test]
fn a_rename_updates_the_text_cards_and_the_file_cards_of_a_canvas() {
    let board = json!({
        "nodes": [
            {"id": "1", "type": "text", "text": "a\n[[notes/target#H|x]] [t](../notes/target.md \"q\")\n\n[r]: ../notes/target.md"},
            {"id": "2", "type": "file", "file": "notes/target.md", "subpath": "#H"},
            {"id": "3", "type": "file", "file": "notes/other.md"},
        ],
        "edges": [{"id": "e", "fromNode": "1", "toNode": "2"}],
        "custom": {"keep": 1},
    });
    let vault =
        Vault::new(&[("notes/renamed.md", "".into()), ("boards/plan.canvas", board.to_string())]);

    let repair = vault.repair(&vault.guard(), RENAME);

    assert_eq!((repair.updated, repair.problems), (1, vec![]));
    let mut expected = board;
    expected["nodes"][0]["text"] =
        json!("a\n[[notes/renamed#H|x]] [t](../notes/renamed.md \"q\")\n\n[r]: ../notes/renamed.md");
    expected["nodes"][1]["file"] = json!("notes/renamed.md");
    assert_eq!(vault.json("boards/plan.canvas"), expected);
}

#[test]
fn a_rename_updates_the_text_and_the_element_links_of_a_drawing() {
    let drawing = json!({"type": "excalidraw", "elements": [
        {"id": "1", "type": "text", "text": "[[notes/target]]", "originalText": "[[notes/target]]", "link": null},
        {"id": "2", "type": "rectangle", "link": "[[notes/target]]"},
    ]});
    let vault =
        Vault::new(&[("notes/renamed.md", "".into()), ("sketch.excalidraw", drawing.to_string())]);

    let repair = vault.repair(&vault.guard(), RENAME);

    assert_eq!((repair.updated, repair.problems), (1, vec![]));
    let drawing = vault.json("sketch.excalidraw");
    assert_eq!(drawing["elements"][0]["text"], "[[notes/renamed]]");
    assert_eq!(drawing["elements"][0]["originalText"], "[[notes/renamed]]");
    assert_eq!(drawing["elements"][1]["link"], "[[notes/renamed]]");
}

#[test]
fn a_folder_move_updates_the_links_of_a_board_that_moved_with_its_notes() {
    let board = json!({"nodes": [
        {"id": "1", "type": "text", "text": "[a](a.md) [o](../notes/other.md)"},
        {"id": "2", "type": "file", "file": "work/a.md"},
        {"id": "3", "type": "file", "file": "work/sub.canvas"},
    ]});
    let vault = Vault::new(&[
        ("x/work/a.md", "".into()),
        ("x/work/plan.canvas", board.to_string()),
        ("x/work/sub.canvas", text_card("no links")),
    ]);

    let repair = vault.repair(
        &vault.guard(),
        &[
            ("work/a.md", "x/work/a.md"),
            ("work/plan.canvas", "x/work/plan.canvas"),
            ("work/sub.canvas", "x/work/sub.canvas"),
        ],
    );

    assert_eq!((repair.updated, repair.problems), (1, vec![]));
    let nodes = &vault.json("x/work/plan.canvas")["nodes"];
    assert_eq!(nodes[0]["text"], "[a](a.md) [o](../../notes/other.md)");
    assert_eq!(nodes[1]["file"], "x/work/a.md");
    assert_eq!(nodes[2]["file"], "x/work/sub.canvas");
}

#[test]
fn a_board_with_no_link_to_the_note_keeps_its_bytes() {
    let name_of_two_notes = text_card("[[target]] [[notes/other]] [t](other/target.md)");
    let vault = Vault::new(&[
        ("notes/renamed.md", "".into()),
        ("board.canvas", name_of_two_notes.clone()),
        ("empty.canvas", "".into()),
        (".carbide/copy.canvas", text_card("[[notes/target]]")),
    ]);

    let repair = vault.repair(&vault.guard(), RENAME);

    assert_eq!((repair.updated, repair.problems), (0, vec![]));
    assert_eq!(vault.text("board.canvas"), name_of_two_notes);
    assert_eq!(vault.text(".carbide/copy.canvas"), text_card("[[notes/target]]"));
}

#[test]
fn a_board_that_cannot_be_updated_is_named_and_the_others_are_updated() {
    let vault = Vault::new(&[
        ("notes/renamed.md", "".into()),
        ("broken.canvas", "{ [[notes/target]]".into()),
        ("broken_other.canvas", "{ [[notes/other]]".into()),
        ("plan.canvas", text_card("[[notes/target]]")),
        ("watched.canvas", text_card("[[notes/target]]")),
    ]);
    let guard = vault.guard();
    guard.issue(vault.root(), "v".into(), "watched.canvas".into()).unwrap();

    let repair = vault.repair(&guard, RENAME);

    assert_eq!(repair.updated, 1);
    assert!(vault.text("plan.canvas").contains("[[notes/renamed]]"));
    assert_eq!(vault.text("watched.canvas"), text_card("[[notes/target]]"));
    assert_eq!(repair.problems.len(), 2, "{:?}", repair.problems);
    assert!(repair.problems[0].starts_with("broken.canvas: "), "{:?}", repair.problems);
    assert!(repair.problems[1].starts_with("watched.canvas: "), "{:?}", repair.problems);
}

fn file_cards(files: &[&str]) -> String {
    let nodes: Vec<Value> = files
        .iter()
        .enumerate()
        .map(|(id, file)| json!({"id": id.to_string(), "type": "file", "file": file}))
        .collect();
    json!({"nodes": nodes, "edges": []}).to_string()
}

fn card_files(board: &Value) -> Vec<&str> {
    board["nodes"].as_array().unwrap().iter().filter_map(|card| card["file"].as_str()).collect()
}

#[test]
fn an_app_move_of_a_folder_updates_the_cards_of_each_file_in_it() {
    let vault = Vault::new(&[
        ("archive/docs/a.md", "".into()),
        ("archive/docs/deep/photo.png", "".into()),
        ("archive/docs/paper.pdf", "".into()),
        ("docs-2/a.md", "".into()),
        (
            "plan.canvas",
            file_cards(&["docs/a.md", "docs/deep/photo.png", "docs/paper.pdf", "docs-2/a.md"]),
        ),
    ]);

    let boards = vault.repair_app_move(&["docs/a.md", "docs-2/a.md"], &[("docs", "archive/docs")]);

    assert_eq!((boards.updated, boards.failed), (1, vec![]));
    assert_eq!(
        card_files(&vault.json("plan.canvas")),
        ["archive/docs/a.md", "archive/docs/deep/photo.png", "archive/docs/paper.pdf", "docs-2/a.md"]
    );
}

#[test]
fn an_app_move_back_restores_the_bytes_of_the_cards() {
    let vault = Vault::new(&[
        ("archive/docs/paper.pdf", "".into()),
        ("plan.canvas", file_cards(&["docs/paper.pdf"])),
    ]);
    vault.repair_app_move(&[], &[("docs", "archive/docs")]);
    assert_eq!(card_files(&vault.json("plan.canvas")), ["archive/docs/paper.pdf"]);

    std::fs::rename(vault.root().join("archive/docs"), vault.root().join("docs")).unwrap();
    vault.repair_app_move(&[], &[("archive/docs", "docs")]);

    assert_eq!(card_files(&vault.json("plan.canvas")), ["docs/paper.pdf"]);
}

#[test]
fn a_board_in_a_moved_folder_gets_its_cards_and_relative_links() {
    let board = json!({
        "nodes": [
            {"id": "1", "type": "file", "file": "docs/a.md"},
            {"id": "2", "type": "text", "text": "[a](a.md) [other](../notes/other.md)"},
        ],
        "edges": [],
    });
    let vault = Vault::new(&[
        ("archive/docs/a.md", "".into()),
        ("archive/docs/plan.canvas", board.to_string()),
        ("notes/other.md", "".into()),
    ]);

    vault.repair_app_move(&["docs/a.md", "notes/other.md"], &[("docs", "archive/docs")]);

    let moved = vault.json("archive/docs/plan.canvas");
    assert_eq!(card_files(&moved), ["archive/docs/a.md"]);
    assert_eq!(moved["nodes"][1]["text"], "[a](a.md) [other](../../notes/other.md)");
}

#[test]
fn an_app_move_of_several_items_reads_each_board_with_all_moves() {
    let vault = Vault::new(&[
        ("dest/one/x.png", "".into()),
        ("dest/b.pdf", "".into()),
        ("plan.canvas", file_cards(&["one/x.png", "b.pdf"])),
    ]);

    let boards = vault.repair_app_move(&[], &[("one", "dest/one"), ("b.pdf", "dest/b.pdf")]);

    assert_eq!(boards.updated, 1);
    assert_eq!(card_files(&vault.json("plan.canvas")), ["dest/one/x.png", "dest/b.pdf"]);
}

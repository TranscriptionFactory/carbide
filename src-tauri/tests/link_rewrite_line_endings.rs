use std::collections::HashMap;

use crate::features::notes::proposal_mutations::{apply_mutations, prepare_rename};
use crate::features::search::link_rewrite::{rewrite_links, LinkMoves};

fn assert_only_target_changes(template: &str) {
    let before = template.replace("{target}", "Old");
    let expected = template.replace("{target}", "Renamed é");
    let moves = HashMap::from([("Old.md".into(), "Renamed é.md".into())]);
    let result = rewrite_links(before, "source.md", "source.md", &LinkMoves::new([], &moves));
    assert!(result.changed, "no rewrite for {template:?}");
    assert_eq!(result.markdown, expected, "template {template:?}");
}

#[test]
fn lf_note_changes_only_the_target() {
    assert_only_target_changes("# Tïtle\n\nline one\nSee [[{target}]] for details.\nend\n");
}

#[test]
fn crlf_note_changes_only_the_target() {
    assert_only_target_changes("# T\r\n\r\nline one\r\nSee [[{target}]] for details.\r\nend\r\n");
}

#[test]
fn crlf_note_with_multibyte_text_changes_only_the_target() {
    assert_only_target_changes("# Tïtle 😀\r\n\r\n日本語\r\nVoilà 😀 [[{target}]] été.\r\nfin 語\r\n");
}

#[test]
fn crlf_offset_inside_a_multibyte_character_does_not_panic() {
    assert_only_target_changes("a\r\n😀[[{target}]]\r\n");
}

#[test]
fn mixed_line_ends_change_only_the_target() {
    assert_only_target_changes("one\r\ntwo\nthree\r\n\n[[{target}]] a\r\n[[{target}]] b\nend\r\n");
}

#[test]
fn link_on_the_last_line_without_a_final_line_end() {
    assert_only_target_changes("one\r\ntwo\r\nlast [[{target}]]");
    assert_only_target_changes("one\ntwo\nlast [[{target}]]");
}

#[test]
fn several_crlf_links_keep_anchor_alias_and_embed() {
    assert_only_target_changes(
        "x\r\n![[{target}]] é [[{target}#Part|alias]]\r\n\r\n- [[{target}|b]]\r\n",
    );
}

#[test]
fn crlf_frontmatter_and_code_blocks_stay_unchanged() {
    assert_only_target_changes(
        "---\r\nup: \"[[Old]]\"\r\n---\r\n```\r\n[[Old]]\r\n```\r\n[[{target}]]\r\n",
    );
}

#[test]
fn proposal_rename_keeps_crlf_bytes_in_the_linking_and_the_renamed_note() {
    let dir = tempfile::tempdir().unwrap();
    let template = "# Tïtle\r\n\r\n日本語\r\nVoilà [[{target}]] été.\r\n";
    std::fs::write(dir.path().join("Old.md"), template.replace("{target}", "Old")).unwrap();
    std::fs::write(dir.path().join("links.md"), template.replace("{target}", "Old")).unwrap();

    let mutations = prepare_rename(dir.path(), "Old.md", "New.md").unwrap();
    apply_mutations(dir.path(), &mutations).unwrap();

    let expected = template.replace("{target}", "New").into_bytes();
    assert_eq!(std::fs::read(dir.path().join("links.md")).unwrap(), expected);
    assert_eq!(std::fs::read(dir.path().join("New.md")).unwrap(), expected);
}

fn text_after_moves(text: &str, note_paths: &[&str], moves: &[(&str, &str)]) -> String {
    let moves: HashMap<String, String> =
        moves.iter().map(|(from, to)| (from.to_string(), to.to_string())).collect();
    let note_paths = note_paths.iter().map(|path| path.to_string());
    let links = LinkMoves::new(note_paths, &moves);
    rewrite_links(text.to_string(), "c.md", "c.md", &links).markdown
}

// An agent turn renames one note at a time and each rename repairs the links. The
// checkpoint text gets all renames of the turn at the same time.
#[test]
fn a_swap_in_one_pass_gives_the_text_of_its_three_renames() {
    let text = "[[a|1]] [[b|2]] [[n/a]] [x](a.md \"t\")\n[r]: b.md\n";
    let first = text_after_moves(text, &["b.md", "c.md", "tmp.md"], &[("a.md", "tmp.md")]);
    let second = text_after_moves(&first, &["a.md", "c.md", "tmp.md"], &[("b.md", "a.md")]);
    let third = text_after_moves(&second, &["a.md", "b.md", "c.md"], &[("tmp.md", "b.md")]);

    let in_one_pass =
        text_after_moves(text, &["a.md", "b.md", "c.md"], &[("a.md", "b.md"), ("b.md", "a.md")]);

    assert_eq!(in_one_pass, "[[b|1]] [[a|2]] [[n/a]] [x](b.md \"t\")\n[r]: a.md\n");
    assert_eq!(in_one_pass, third);
}

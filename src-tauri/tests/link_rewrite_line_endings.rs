use std::collections::HashMap;

use crate::features::notes::proposal_mutations::{apply_mutations, prepare_rename};
use crate::features::search::service::rewrite_note_links;

fn assert_only_target_changes(template: &str) {
    let before = template.replace("{target}", "Old");
    let expected = template.replace("{target}", "Renamed é");
    let result = rewrite_note_links(
        before,
        "source.md".into(),
        "source.md".into(),
        HashMap::from([("Old.md".into(), "Renamed é.md".into())]),
    );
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

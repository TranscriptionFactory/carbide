use crate::features::notes::proposal_mutations::prepare_rename;

struct Rename {
    from: &'static str,
    to: &'static str,
    other_notes: &'static [&'static str],
}

const RENAME: Rename = Rename {
    from: "notes/target.md",
    to: "notes/renamed.md",
    other_notes: &[],
};

fn text_after(rename: &Rename, source: &str, text: &str) -> String {
    let dir = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let path = dir.path().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    write(rename.from, "target text");
    for note in rename.other_notes {
        write(note, "other note");
    }
    write(source, text);

    let new_source = if source == rename.from { rename.to } else { source };
    prepare_rename(dir.path(), rename.from, rename.to)
        .unwrap()
        .into_iter()
        .find(|mutation| mutation.path == new_source)
        .and_then(|mutation| mutation.after)
        .unwrap_or_else(|| text.to_string())
}

fn assert_rewrites(rename: &Rename, source: &str, cases: &[(&str, &str)]) {
    for (before, after) in cases {
        assert_eq!(&text_after(rename, source, before), after, "{source}: {before:?}");
    }
}

#[test]
fn a_bare_name_of_a_note_in_a_subfolder_becomes_the_new_bare_name() {
    let cases = [
        ("[[target]]", "[[renamed]]"),
        ("[[Target]]", "[[renamed]]"),
        ("[[target.md]]", "[[renamed.md]]"),
        ("[[target|alias]]", "[[renamed|alias]]"),
        ("[[target#Heading]]", "[[renamed#Heading]]"),
        ("[[target#^block-1|alias]]", "[[renamed#^block-1|alias]]"),
        ("![[target]]", "![[renamed]]"),
        ("a\r\n\r\né [[target]]\r\nb\r\n", "a\r\n\r\né [[renamed]]\r\nb\r\n"),
    ];
    assert_rewrites(&RENAME, "index.md", &cases);
    assert_rewrites(&RENAME, "notes/deep/index.md", &cases);
}

#[test]
fn a_path_from_the_vault_root_keeps_its_form() {
    assert_rewrites(
        &RENAME,
        "other/index.md",
        &[
            ("[[notes/target]]", "[[notes/renamed]]"),
            ("[[/notes/target#A|b]]", "[[/notes/renamed#A|b]]"),
            ("[a](/notes/target.md)", "[a](/notes/renamed.md)"),
            ("[a](notes/target.md)", "[a](notes/renamed.md)"),
        ],
    );
}

#[test]
fn a_new_name_that_a_different_note_has_gives_the_full_path() {
    let rename = Rename {
        other_notes: &["archive/Renamed.md"],
        ..RENAME
    };
    assert_rewrites(
        &rename,
        "index.md",
        &[("[[target#A|b]]", "[[notes/renamed#A|b]]")],
    );
}

#[test]
fn a_bare_name_that_stays_unique_in_a_move_does_not_change() {
    let rename = Rename {
        to: "archive/target.md",
        ..RENAME
    };
    assert_rewrites(&rename, "index.md", &[("[[target]]", "[[target]]")]);
}

#[test]
fn a_bare_name_of_two_notes_means_the_note_in_the_vault_root() {
    let nested = Rename {
        other_notes: &["archive/target.md"],
        ..RENAME
    };
    assert_rewrites(&nested, "index.md", &[("[[target]]", "[[target]]")]);

    let in_root = Rename {
        from: "target.md",
        to: "renamed.md",
        other_notes: &["archive/target.md"],
    };
    assert_rewrites(&in_root, "index.md", &[("[[target]]", "[[renamed]]")]);
}

#[test]
fn a_name_is_not_a_pattern() {
    let rename = Rename {
        from: "notes/my-note.md",
        ..RENAME
    };
    assert_rewrites(&rename, "index.md", &[("[[my_note]]", "[[my_note]]")]);
}

#[test]
fn a_relative_link_gets_the_new_relative_path() {
    assert_rewrites(
        &RENAME,
        "notes/index.md",
        &[
            ("[t](target.md)", "[t](renamed.md)"),
            ("[t](./target.md#A)", "[t](./renamed.md#A)"),
            ("[t](target)", "[t](renamed)"),
            ("![t](target.md)", "![t](renamed.md)"),
            ("[[./target|b]]", "[[./renamed|b]]"),
        ],
    );
    assert_rewrites(
        &RENAME,
        "projects/a/index.md",
        &[
            ("[t](../../notes/target.md)", "[t](../../notes/renamed.md)"),
            ("[[../../notes/target]]", "[[../../notes/renamed]]"),
        ],
    );
}

#[test]
fn a_url_keeps_its_encoding_style() {
    let rename = Rename {
        from: "notes/my target.md",
        to: "notes/new (100%) name.md",
        ..RENAME
    };
    assert_rewrites(
        &rename,
        "notes/index.md",
        &[
            ("[t](my%20target.md#a%20b)", "[t](new%20%28100%25%29%20name.md#a%20b)"),
            ("[t](<my target.md>)", "[t](<new %28100%25%29 name.md>)"),
        ],
    );
}

#[test]
fn a_move_to_a_different_folder_updates_relative_links_in_both_directions() {
    let rename = Rename {
        to: "archive/2026/target.md",
        other_notes: &["notes/friend.md"],
        ..RENAME
    };
    assert_rewrites(
        &rename,
        "notes/index.md",
        &[("[t](target.md)", "[t](../archive/2026/target.md)")],
    );
    assert_rewrites(
        &rename,
        "notes/target.md",
        &[
            ("[f](friend.md)", "[f](../../notes/friend.md)"),
            ("[self](target.md#A)", "[self](target.md#A)"),
            ("[missing](nobody.md)", "[missing](nobody.md)"),
            ("[[friend]]", "[[friend]]"),
        ],
    );
}

#[test]
fn only_the_target_of_a_rewritten_link_changes() {
    assert_rewrites(
        &RENAME,
        "index.md",
        &[
            ("[[ notes/target | x ]]", "[[ notes/renamed | x ]]"),
            ("[[ target | x ]]", "[[ renamed | x ]]"),
            ("[[notes/target.md]]", "[[notes/renamed.md]]"),
            ("[[notes/target #A]]", "[[notes/renamed #A]]"),
        ],
    );
}

#[test]
fn other_links_and_other_text_stay() {
    let text = "target [[targets]] [[my target]] [x](https://a.b/target.md) [t](target.pdf) \
                [t](#target) [[#target]] [[◈ target]] [t](../../../target.md) [[other/target]]";
    assert_rewrites(&RENAME, "notes/index.md", &[(text, text)]);
}

#[test]
fn a_link_in_inline_code_stays() {
    assert_rewrites(
        &RENAME,
        "notes/index.md",
        &[
            ("`[[notes/target]]` [[notes/target]]", "`[[notes/target]]` [[notes/renamed]]"),
            ("`` ` [t](target.md) ``", "`` ` [t](target.md) ``"),
            ("[`code`](target.md)", "[`code`](renamed.md)"),
            ("[[target|`x`]]", "[[renamed|`x`]]"),
        ],
    );
}

#[test]
fn only_a_matching_fence_closes_a_code_block() {
    assert_rewrites(
        &RENAME,
        "index.md",
        &[
            (
                "```\n~~~\n[[notes/target]]\n```\n[[notes/target]]",
                "```\n~~~\n[[notes/target]]\n```\n[[notes/renamed]]",
            ),
            (
                "````\n```\n[[notes/target]]\n````\n[[notes/target]]",
                "````\n```\n[[notes/target]]\n````\n[[notes/renamed]]",
            ),
            ("```a``` text\n[[notes/target]]", "```a``` text\n[[notes/renamed]]"),
        ],
    );
}

#[test]
fn a_table_link_keeps_the_escape_of_its_alias_mark() {
    assert_rewrites(
        &RENAME,
        "index.md",
        &[
            (r"| [[target\|b]] |", r"| [[renamed\|b]] |"),
            (r"| [[notes/target.md#A\|b]] |", r"| [[notes/renamed.md#A\|b]] |"),
            (r"| ![[ target \| 200 ]] |", r"| ![[ renamed \| 200 ]] |"),
            (r"| [[other\|target]] |", r"| [[other\|target]] |"),
        ],
    );
}

#[test]
fn a_markdown_link_keeps_its_title() {
    assert_rewrites(
        &RENAME,
        "notes/index.md",
        &[
            ("[t](target.md \"a\")", "[t](renamed.md \"a\")"),
            ("[t](target.md#A  'a')", "[t](renamed.md#A  'a')"),
            ("[t](target.md (a))", "[t](renamed.md (a))"),
            ("[t](<target.md> \"a\")", "[t](<renamed.md> \"a\")"),
            ("[t](target.md \"a) > b\") x", "[t](renamed.md \"a) > b\") x"),
            (r#"[t](target.md "a \" b")"#, r#"[t](renamed.md "a \" b")"#),
            ("[t](other.md \"target.md\")", "[t](other.md \"target.md\")"),
        ],
    );
}

#[test]
fn a_url_with_a_space_and_no_angle_brackets_is_still_a_link() {
    let rename = Rename {
        from: "notes/my target.md",
        ..RENAME
    };
    assert_rewrites(
        &rename,
        "notes/index.md",
        &[
            ("[t](my target.md)", "[t](renamed.md)"),
            ("[t]( my target.md )", "[t]( renamed.md )"),
            ("[t](my target.md \"a\")", "[t](renamed.md \"a\")"),
        ],
    );
}

#[test]
fn a_reference_definition_gets_the_new_target() {
    assert_rewrites(
        &RENAME,
        "notes/index.md",
        &[
            ("[t][ref]\n\n[ref]: target.md\n", "[t][ref]\n\n[ref]: renamed.md\n"),
            ("[a b]: ./target.md#A \"t\"\r\n", "[a b]: ./renamed.md#A \"t\"\r\n"),
            ("[ref]: <target.md> 't'", "[ref]: <renamed.md> 't'"),
            ("[ref]:/notes/target.md", "[ref]:/notes/renamed.md"),
            ("> [ref]: target.md", "> [ref]: renamed.md"),
        ],
    );
}

#[test]
fn text_that_is_not_a_reference_definition_stays() {
    for text in [
        "[^1]: target.md",
        "[ref]: target.md is text",
        "text [ref]: target.md",
        "[ref] target.md",
        "[ref]: https://a.b/target.md",
        "```\n[ref]: target.md\n```",
    ] {
        assert_rewrites(&RENAME, "notes/index.md", &[(text, text)]);
    }
}

use crate::features::mcp::shared_ops::{prepend_after_frontmatter, render_frontmatter};

#[test]
fn prepend_keeps_the_frontmatter_of_a_crlf_note() {
    let existing = "---\r\ntitle: x\r\ntags: [a]\r\n---\r\nBody\r\n";
    assert_eq!(
        prepend_after_frontmatter(existing, "ADDED\n"),
        "---\r\ntitle: x\r\ntags: [a]\r\n---\r\nADDED\nBody\r\n"
    );
}

#[test]
fn prepend_accepts_a_note_that_ends_at_the_closing_fence() {
    assert_eq!(
        prepend_after_frontmatter("---\ntitle: x\n---", "ADDED"),
        "---\ntitle: x\n---\nADDED\n"
    );
}

#[test]
fn prepend_accepts_a_crlf_note_that_ends_at_the_closing_fence() {
    assert_eq!(
        prepend_after_frontmatter("---\r\ntitle: x\r\n---", "ADDED"),
        "---\r\ntitle: x\r\n---\nADDED\n"
    );
}

#[test]
fn prepend_puts_text_after_the_frontmatter_of_an_lf_note() {
    assert_eq!(
        prepend_after_frontmatter("---\ntitle: é\n---\nBody", "ADDED"),
        "---\ntitle: é\n---\nADDED\nBody"
    );
}

#[test]
fn prepend_starts_a_note_that_has_no_complete_frontmatter() {
    for existing in ["", "Body", "# Title\r\nBody", "---", "---\ntitle: x\nBody"] {
        assert_eq!(
            prepend_after_frontmatter(existing, "ADDED"),
            format!("ADDED\n{existing}")
        );
    }
}

#[test]
fn rendered_frontmatter_escapes_the_title() {
    for title in ["Plain", "The \"big\" plan", "back\\slash"] {
        let block = render_frontmatter(title, "2026-01-02");
        let value = block
            .lines()
            .find_map(|line| line.strip_prefix("title: "))
            .expect("title line");
        let decoded: String = serde_json::from_str(value)
            .unwrap_or_else(|error| panic!("{value} is not a quoted scalar: {error}"));
        assert_eq!(decoded, title);
    }
}

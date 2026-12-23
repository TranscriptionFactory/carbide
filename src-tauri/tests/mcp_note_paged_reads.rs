use crate::features::mcp::shared_ops::NoteText;
use crate::features::mcp::tools::notes::{read_result, ReadNoteArgs};
use crate::features::mcp::types::{ContentBlock, ToolResult};

const FIRST: i64 = 1_700_000_000_000;
const CHANGED: i64 = 1_700_000_100_000;

fn read(content: &str, mtime_ms: i64, offset: usize, expected_mtime: Option<i64>) -> ToolResult {
    let note = NoteText { content: content.into(), mtime_ms };
    let args = ReadNoteArgs { offset: Some(offset), limit: Some(4), expected_mtime, ..Default::default() };
    read_result(&note, &args)
}

fn blocks(result: &ToolResult) -> Vec<&str> {
    result.content.iter().map(|ContentBlock::Text { text }| text.as_str()).collect()
}

#[test]
fn the_first_page_gives_the_time_of_the_note() {
    for expected in [None, Some(FIRST), Some(CHANGED)] {
        let result = read("abcdefgh", FIRST, 0, expected);
        assert!(blocks(&result)[1].contains(&format!("mtime={FIRST}")), "{result:?}");
    }
}

#[test]
fn a_later_page_gives_the_time_only_when_it_is_the_time_of_the_first_page() {
    let result = read("abcdefgh", FIRST, 4, Some(FIRST));
    assert_eq!(blocks(&result)[0], "efgh");
    assert!(blocks(&result)[1].contains(&format!("mtime={FIRST}")), "{result:?}");
}

#[test]
fn a_later_page_of_a_changed_note_tells_the_agent_to_read_from_the_start() {
    let result = read("Abcdefgh", CHANGED, 4, Some(FIRST));
    assert!(!result.is_error);
    assert_eq!(blocks(&result)[0], "efgh");
    let notice = blocks(&result)[1];
    assert!(!notice.contains(&CHANGED.to_string()), "{notice}");
    assert!(notice.contains("changed") && notice.contains("offset 0"), "{notice}");
}

#[test]
fn a_later_page_with_no_time_from_the_agent_asks_for_the_time_of_the_first_page() {
    let result = read("abcdefgh", CHANGED, 4, None);
    let notice = blocks(&result)[1];
    assert!(!notice.contains(&CHANGED.to_string()), "{notice}");
    assert!(notice.contains("first page") && notice.contains("expected_mtime"), "{notice}");
}

#[test]
fn an_offset_that_a_change_removed_names_the_change() {
    let result = read("abc", CHANGED, 4, Some(FIRST));
    assert!(result.is_error);
    assert!(blocks(&result).join("\n").contains("changed"), "{result:?}");
}

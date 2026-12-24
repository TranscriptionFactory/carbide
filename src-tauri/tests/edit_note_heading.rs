use serde::Deserialize;

use crate::features::notes::edit_operation::{
    find_heading, prepare_native_proposal, EditKind, NativeProposal, StructuredEditOperation,
};

#[derive(Deserialize)]
struct Case {
    name: String,
    content: String,
    heading: String,
    insert_after_line: Option<usize>,
}

fn propose(content: &str, heading: &str) -> Result<NativeProposal, String> {
    let operation = StructuredEditOperation {
        base_revision: String::new(),
        hunk_id: String::new(),
        edit: EditKind::InsertAtHeading { heading: heading.into(), text: "inserted".into() },
    };
    prepare_native_proposal("vault".into(), "a.md".into(), content.into(), vec![operation])
}

#[test]
fn a_heading_insertion_is_staged_only_when_the_editor_finds_the_heading() {
    let cases: Vec<Case> =
        serde_json::from_str(include_str!("../../tests/fixtures/heading_match_cases.json"))
            .unwrap();
    let mut wrong = Vec::new();
    for case in cases {
        let staged = propose(&case.content, &case.heading).is_ok();
        let line = find_heading(&case.content, &case.heading).ok();
        if staged != case.insert_after_line.is_some() || line != case.insert_after_line {
            wrong.push(format!("{}: staged {staged}, line {line:?}", case.name));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn an_agent_learns_why_a_heading_insertion_is_refused() {
    let missing = propose("# Intro\nbody", "## Outro").unwrap_err();
    let repeated = propose("---\na: 1\n---\n# Intro\n\n## **Intro**", "Intro").unwrap_err();

    assert!(missing.contains("\"Outro\" is not in the note"), "{missing}");
    assert!(missing.contains("read_note"), "{missing}");
    assert!(repeated.contains("2 times, at lines 4, 6"), "{repeated}");
}

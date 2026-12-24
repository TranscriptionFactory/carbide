#![cfg(unix)]

use std::fs::File;
use std::process::Command;
use std::time::{Duration, UNIX_EPOCH};

use crate::features::mcp::shared_ops::NoteChanges;

const EXPECTED_DAY: &str = "CARBIDE_TEST_EXPECTED_DAY";
const TEST_NAME: &str =
    "tests::mcp_frontmatter_local_day::the_frontmatter_tool_writes_the_local_day_of_the_note";
/// 2026-12-22T02:30:00Z
const MODIFIED: Duration = Duration::from_secs(1_797_906_600);

fn assert_day_in_this_time_zone(expected: &str) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("note.md");
    std::fs::write(&path, "body\n").unwrap();
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(UNIX_EPOCH + MODIFIED)
        .unwrap();

    let changes = NoteChanges {
        root: dir.path().to_path_buf(),
        trash_root: dir.path().join(".carbide/trash"),
        index: |_: &str| {},
    };
    changes.ensure_frontmatter("note.md").unwrap();

    let content = std::fs::read_to_string(&path).unwrap();
    assert!(content.contains(&format!("date_created: {expected}\n")), "{content}");
}

/// A process reads its time zone one time, and all tests share this process, so
/// each zone gets a new process that runs only this test.
#[test]
fn the_frontmatter_tool_writes_the_local_day_of_the_note() {
    if let Ok(expected) = std::env::var(EXPECTED_DAY) {
        return assert_day_in_this_time_zone(&expected);
    }
    for (zone, expected) in [
        ("EST5", "2026-12-21"),
        ("UTC0", "2026-12-22"),
        ("JST-9", "2026-12-22"),
    ] {
        let output = Command::new(std::env::current_exe().unwrap())
            .args([TEST_NAME, "--exact"])
            .env("TZ", zone)
            .env(EXPECTED_DAY, expected)
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success(), "{zone}: {stdout}");
        assert!(stdout.contains("1 passed"), "{zone}: {stdout}");
    }
}

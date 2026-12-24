#![cfg(unix)]

use crate::features::pipeline::probe_process::ProbeProcesses;
use crate::features::pipeline::service::{probe_cli, CliProbeStatus};
use crate::tests::executable_script::write_executable_script;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};
use tempfile::TempDir;

const HANGING_WRAPPER: &str = "#!/bin/sh\nsleep 60 & echo $! > \"$0.pid\"; wait\n";
const LONG: Duration = Duration::from_secs(30);

fn cli(text: &str) -> (TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fake-cli");
    write_executable_script(&path, text);
    (dir, path)
}

fn poll_until(mut ready: impl FnMut() -> bool) -> bool {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(5) {
        if ready() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    ready()
}

// Killed on drop, so a failed assertion leaves no `sleep` behind.
struct Process(String);

impl Process {
    fn child_of(cli: &Path) -> Self {
        let file = PathBuf::from(format!("{}.pid", cli.display()));
        let read = || std::fs::read_to_string(&file).unwrap_or_default();
        assert!(poll_until(|| read().ends_with('\n')), "the CLI never started its child");
        Self(read().trim().to_string())
    }

    fn signal(&self, signal: &str) -> bool {
        let output = Command::new("kill").args([signal, &self.0]).output().unwrap();
        output.status.success()
    }

    fn ends(&self) -> bool {
        poll_until(|| !self.signal("-0"))
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.signal("-KILL");
    }
}

#[test]
fn a_version_probe_that_hangs_leaves_no_child() {
    let (_dir, path) = cli(HANGING_WRAPPER);

    let probe = probe_cli(&path.to_string_lossy());

    assert_eq!(probe.status, CliProbeStatus::Present);
    assert_eq!(probe.version, None);
    assert!(Process::child_of(&path).ends(), "the child of the CLI still runs");
}

#[test]
fn the_app_exit_ends_a_running_probe_and_its_child() {
    let (_dir, path) = cli(HANGING_WRAPPER);
    let probes = ProbeProcesses::new();

    std::thread::scope(|scope| {
        let started = Instant::now();
        let run = scope.spawn(|| probes.run(Command::new(&path), LONG));
        let child = Process::child_of(&path);

        probes.shutdown();

        assert!(child.ends(), "the child of the CLI still runs");
        assert!(!run.join().unwrap().is_some_and(|(status, _)| status.success()));
        assert!(started.elapsed() < LONG);
    });
}

#[test]
fn no_probe_starts_after_the_app_exit() {
    let (_dir, path) = cli("#!/bin/sh\ntouch \"$0.ran\"\n");
    let probes = ProbeProcesses::new();
    probes.shutdown();

    assert_eq!(probes.run(Command::new(&path), LONG), None);
    assert!(!PathBuf::from(format!("{}.ran", path.display())).exists());
}

#[test]
fn a_probe_that_ends_gives_its_output() {
    let (_dir, path) = cli("#!/bin/sh\necho \"tool 1.2.3\"\n");

    let probe = probe_cli(&path.to_string_lossy());

    assert_eq!(probe.version.as_deref(), Some("1.2.3"));
}

#[test]
fn a_probe_that_fails_gives_no_version() {
    let (_dir, path) = cli("#!/bin/sh\necho 1.2.3; exit 3\n");

    let probe = probe_cli(&path.to_string_lossy());

    assert_eq!(probe.status, CliProbeStatus::Present);
    assert_eq!(probe.version, None);
}

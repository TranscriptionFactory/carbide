use super::service::read_stream_to_string;
use crate::shared::process_tree::{kill_process_group, start_std_process_group};
use std::collections::BTreeSet;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

const EXIT_CHECK: Duration = Duration::from_millis(50);

/// The probes of the app. They are blocking calls of plain functions, so they
/// reach no managed state.
pub static APP_PROBES: ProbeProcesses = ProbeProcesses::new();

/// The process groups of the short commands that look for a CLI. `None` after the
/// app exit, when no new one can start.
///
/// An id stays in the set only until its process is reaped, and both happen under
/// the lock: after that the system can give the id to another process.
pub struct ProbeProcesses(Mutex<Option<BTreeSet<u32>>>);

impl ProbeProcesses {
    pub const fn new() -> Self {
        Self(Mutex::new(Some(BTreeSet::new())))
    }

    /// Gives the output of a command that ends in time, and its exit status.
    pub fn run(&self, mut cmd: Command, timeout: Duration) -> Option<(ExitStatus, String)> {
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        start_std_process_group(&mut cmd);
        let mut child = self.spawn(cmd)?;
        let reader = child.stdout.take().map(read_stream_to_string);
        let status = self.wait(&mut child, timeout)?;
        let output = reader.and_then(|r| r.join().ok()).unwrap_or_default();
        Some((status, output))
    }

    pub fn shutdown(&self) {
        for group in self.lock().take().into_iter().flatten() {
            kill_process_group(group);
        }
    }

    fn spawn(&self, mut cmd: Command) -> Option<Child> {
        let mut groups = self.lock();
        let groups = groups.as_mut()?;
        let child = cmd.spawn().ok()?;
        groups.insert(child.id());
        Some(child)
    }

    fn wait(&self, child: &mut Child, timeout: Duration) -> Option<ExitStatus> {
        let start = Instant::now();
        loop {
            {
                let mut groups = self.lock();
                let exit = child.try_wait();
                let is_late = start.elapsed() >= timeout;
                if is_late && matches!(exit, Ok(None)) {
                    kill_process_group(child.id());
                    let _ = child.kill();
                    let _ = child.wait();
                }
                if is_late || !matches!(exit, Ok(None)) {
                    if let Some(groups) = groups.as_mut() {
                        groups.remove(&child.id());
                    }
                    return exit.ok().flatten();
                }
            }
            std::thread::sleep(EXIT_CHECK);
        }
    }

    fn lock(&self) -> MutexGuard<'_, Option<BTreeSet<u32>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

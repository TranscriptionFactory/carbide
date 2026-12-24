use std::process::Stdio;
use std::time::Duration;
use tokio::process::{Child, Command};

const KILL_LIMIT: Duration = Duration::from_secs(1);

/// `kill_process_tree` reaches only the processes of the group that this starts.
pub fn start_process_group(cmd: &mut Command) {
    cmd.kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);
}

/// A wrapper such as `npx` starts the real program as its child, so the kill goes
/// to the process group and not to the wrapper alone.
pub async fn kill_process_tree(child: &mut Child, group: Option<u32>) {
    if let Some(group) = group {
        let killed = tokio::time::timeout(KILL_LIMIT, tree_kill_command(group).status()).await;
        if !matches!(killed, Ok(Ok(_))) {
            log::warn!("Process tree {} could not be killed", group);
        }
    }
    let _ = child.start_kill();
    let _ = tokio::time::timeout(KILL_LIMIT, child.wait()).await;
}

#[cfg(unix)]
fn tree_kill_command(group: u32) -> Command {
    let mut cmd = Command::new("/bin/kill");
    cmd.arg("-KILL").arg(format!("-{group}"));
    cmd.stderr(Stdio::null()).kill_on_drop(true);
    cmd
}

#[cfg(windows)]
fn tree_kill_command(root: u32) -> Command {
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let mut cmd = Command::new("taskkill");
    cmd.args(["/T", "/F", "/PID", &root.to_string()]);
    cmd.stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .kill_on_drop(true);
    cmd
}

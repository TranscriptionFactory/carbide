use std::io;
use std::process::{ExitStatus, Stdio};
use std::time::Duration;
use tokio::process::{Child, Command};

const FIRST_EXIT_CHECK: Duration = Duration::from_millis(50);
const LAST_EXIT_CHECK: Duration = Duration::from_secs(1);
const KILL_LIMIT: Duration = Duration::from_secs(1);

/// `kill_process_tree` reaches only the processes of the group that this starts.
pub fn start_process_group(cmd: &mut Command) {
    cmd.kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);
}

/// Waits for the exit and leaves the process to be reaped. Until then the system
/// gives its id, which is also the id of its group, to no other process. The checks
/// become rare, because an external server can run for days.
pub async fn wait_for_exit(child: &mut Child) -> io::Result<()> {
    #[cfg(unix)]
    {
        let mut pause = FIRST_EXIT_CHECK;
        while let Some(pid) = child.id() {
            if has_exited(pid)? {
                return Ok(());
            }
            tokio::time::sleep(pause).await;
            pause = (pause * 2).min(LAST_EXIT_CHECK);
        }
    }
    // An open handle keeps the id on Windows. On Unix, the process is reaped here.
    child.wait().await.map(drop)
}

/// Tokio and the standard library can only wait for an exit and reap together.
#[cfg(unix)]
fn has_exited(pid: u32) -> io::Result<bool> {
    use std::os::raw::{c_int, c_uint, c_void};
    extern "C" {
        fn waitid(id_type: c_uint, id: c_uint, info: *mut c_void, options: c_int) -> c_int;
    }
    const P_PID: c_uint = 1;
    const WNOHANG: c_int = 1;
    const WEXITED: c_int = 4;
    #[cfg(target_os = "linux")]
    const WNOWAIT: c_int = 0x0100_0000;
    #[cfg(not(target_os = "linux"))]
    const WNOWAIT: c_int = 0x20;

    // At least as large as `siginfo_t`, which stays zero while the process runs.
    let mut info = [0u64; 16];
    let options = WEXITED | WNOHANG | WNOWAIT;
    if unsafe { waitid(P_PID, pid, info.as_mut_ptr().cast(), options) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(info.iter().any(|word| *word != 0))
}

/// A wrapper such as `npx` starts the real program as its child, so the kill goes
/// to the process group and not to the wrapper alone. A child that is already
/// reaped has no id: its group can belong to another program, so it is left alone.
/// Gives the exit status, if the child ended in time.
pub async fn kill_process_tree(child: &mut Child) -> Option<ExitStatus> {
    if let Some(group) = child.id() {
        let killed = tokio::time::timeout(KILL_LIMIT, tree_kill_command(group).status()).await;
        if !matches!(killed, Ok(Ok(_))) {
            log::warn!("Process tree {} could not be killed", group);
        }
        let _ = child.start_kill();
    }
    tokio::time::timeout(KILL_LIMIT, child.wait()).await.ok()?.ok()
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

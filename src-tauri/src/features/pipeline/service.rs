use super::cli_process::{read_lossy, stdin_write_error, CliProcess};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::ffi::OsString;
use std::future::Future;
use std::io::Read;
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::time::Duration;
use tokio::sync::oneshot;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct PipelineResult {
    pub success: bool,
    pub output: String,
    pub error: Option<String>,
}

pub fn get_expanded_path() -> String {
    let system_path = std::env::var_os("PATH").unwrap_or_else(|| OsString::from(""));
    let home = std::env::var("HOME").unwrap_or_else(|_| String::new());

    if home.is_empty() {
        return PathBuf::from(system_path).to_string_lossy().to_string();
    }

    let candidate_dirs = [
        format!("{home}/.nvm/versions/node"),
        format!("{home}/.fnm/node-versions"),
        format!("{home}/.local/share/mise/installs/node"),
    ];
    let static_dirs = [
        format!("{home}/.volta/bin"),
        format!("{home}/.local/bin"),
        format!("{home}/.claude/local"),
        format!("{home}/.npm-global/bin"),
        format!("{home}/.npm/bin"),
        format!("{home}/.asdf/shims"),
        "/usr/local/bin".to_string(),
        "/opt/homebrew/bin".to_string(),
        "/home/linuxbrew/.linuxbrew/bin".to_string(),
    ];

    let mut expanded: Vec<PathBuf> = static_dirs.into_iter().map(PathBuf::from).collect();

    for base in candidate_dirs {
        if let Ok(entries) = std::fs::read_dir(base) {
            for entry in entries.flatten() {
                let bin_path = entry.path().join("bin");
                if bin_path.exists() {
                    expanded.push(bin_path);
                }
            }
        }
    }

    expanded.extend(std::env::split_paths(&system_path));

    std::env::join_paths(expanded)
        .unwrap_or(system_path)
        .to_string_lossy()
        .to_string()
}

pub fn no_window_cmd(program: &str) -> std::process::Command {
    let cmd = std::process::Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = cmd;
        cmd.creation_flags(0x08000000);
        cmd
    }
    #[cfg(not(target_os = "windows"))]
    {
        cmd
    }
}

pub fn check_cli_exists(command_name: &str, path: &str) -> Result<bool, String> {
    Ok(resolve_cli_with_path(command_name, path).status != CliProbeStatus::Missing)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum CliProbeStatus {
    Present,
    Missing,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct CliProbe {
    pub status: CliProbeStatus,
    pub resolved_path: Option<String>,
    pub version: Option<String>,
    pub error: Option<String>,
}

impl CliProbe {
    fn present(path: PathBuf) -> Self {
        Self {
            status: CliProbeStatus::Present,
            resolved_path: Some(path.to_string_lossy().to_string()),
            version: None,
            error: None,
        }
    }

    fn missing(error: Option<String>) -> Self {
        Self {
            status: CliProbeStatus::Missing,
            resolved_path: None,
            version: None,
            error,
        }
    }

    #[cfg(unix)]
    fn unknown(error: Option<String>) -> Self {
        Self {
            status: CliProbeStatus::Unknown,
            resolved_path: None,
            version: None,
            error,
        }
    }
}

fn expand_tilde(command: &str) -> String {
    let home = std::env::var("HOME")
        .or_else(|_| std::env::var("USERPROFILE"))
        .ok();
    expand_tilde_with_home(command, home.as_deref())
}

fn expand_tilde_with_home(command: &str, home: Option<&str>) -> String {
    let Some(rest) = command.strip_prefix("~/") else {
        return command.to_string();
    };
    match home {
        Some(home) if !home.is_empty() => format!("{home}/{rest}"),
        _ => command.to_string(),
    }
}

#[cfg(unix)]
fn is_executable(path: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(windows)]
fn is_executable(path: &std::path::Path) -> bool {
    std::fs::metadata(path).map(|m| m.is_file()).unwrap_or(false)
}

fn scan_path_dirs(command: &str, path: &str) -> Option<PathBuf> {
    for dir in std::env::split_paths(path) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        let candidate = dir.join(command);
        if is_executable(&candidate) {
            return Some(candidate);
        }
        #[cfg(windows)]
        for ext in ["exe", "cmd", "bat"] {
            let with_ext = dir.join(format!("{command}.{ext}"));
            if is_executable(&with_ext) {
                return Some(with_ext);
            }
        }
    }
    None
}

fn wait_with_timeout(
    child: &mut Child,
    timeout: std::time::Duration,
) -> Option<std::process::ExitStatus> {
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) if start.elapsed() >= timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(50)),
            Err(_) => return None,
        }
    }
}

#[cfg(unix)]
enum ShellLookup {
    Found(PathBuf),
    NotFound,
    Failed,
}

#[cfg(unix)]
fn login_shell_lookup(command: &str) -> ShellLookup {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
    let quoted = format!("'{}'", command.replace('\'', "'\\''"));
    let spawned = no_window_cmd(&shell)
        .arg("-lc")
        .arg(format!("command -v {quoted}"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut child) = spawned else {
        return ShellLookup::Failed;
    };
    let reader = child.stdout.take().map(read_stream_to_string);
    let Some(status) = wait_with_timeout(&mut child, std::time::Duration::from_secs(5)) else {
        return ShellLookup::Failed;
    };
    if !status.success() {
        return ShellLookup::NotFound;
    }
    let output = reader.and_then(|r| r.join().ok()).unwrap_or_default();
    for line in output.lines() {
        let candidate = PathBuf::from(line.trim());
        if candidate.is_absolute() && is_executable(&candidate) {
            return ShellLookup::Found(candidate);
        }
    }
    ShellLookup::Failed
}

pub fn resolve_cli(command: &str) -> CliProbe {
    resolve_cli_with_path(command, &get_expanded_path())
}

pub fn resolve_cli_with_path(command: &str, path: &str) -> CliProbe {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return CliProbe::missing(Some("No command configured".to_string()));
    }
    let expanded = expand_tilde(trimmed);

    if expanded.contains('/') || expanded.contains(std::path::MAIN_SEPARATOR) {
        let candidate = PathBuf::from(&expanded);
        if is_executable(&candidate) {
            return CliProbe::present(candidate);
        }
        if candidate.exists() {
            return CliProbe::missing(Some(format!("{expanded} found but not executable")));
        }
        return CliProbe::missing(Some(format!("{expanded} does not exist")));
    }

    if let Some(found) = scan_path_dirs(&expanded, path) {
        return CliProbe::present(found);
    }

    #[cfg(unix)]
    {
        match login_shell_lookup(&expanded) {
            ShellLookup::Found(found) => CliProbe::present(found),
            ShellLookup::NotFound => CliProbe::missing(None),
            ShellLookup::Failed => {
                CliProbe::unknown(Some(format!("Could not verify {expanded}")))
            }
        }
    }
    #[cfg(not(unix))]
    {
        CliProbe::missing(None)
    }
}

pub fn probe_cli(command: &str) -> CliProbe {
    let mut probe = resolve_cli(command);
    if probe.status != CliProbeStatus::Present {
        return probe;
    }
    if let Some(resolved) = probe.resolved_path.clone() {
        probe.version = read_cli_version(&resolved);
    }
    probe
}

fn read_cli_version(program: &str) -> Option<String> {
    let mut cmd = no_window_cmd(program);
    cmd.arg("--version")
        .env("PATH", get_expanded_path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().ok()?;
    let reader = child.stdout.take().map(read_stream_to_string);
    let status = wait_with_timeout(&mut child, std::time::Duration::from_secs(5))?;
    if !status.success() {
        return None;
    }
    let output = reader.and_then(|r| r.join().ok()).unwrap_or_default();
    extract_version_token(&strip_ansi(&output))
}

fn extract_version_token(text: &str) -> Option<String> {
    text.split_whitespace().find_map(|token| {
        let cleaned = token.trim_matches(|c: char| !c.is_ascii_digit());
        let mut segments = cleaned.split('.');
        match (segments.next(), segments.next()) {
            (Some(major), Some(minor))
                if !major.is_empty()
                    && major.chars().all(|c| c.is_ascii_digit())
                    && !minor.is_empty()
                    && minor.chars().all(|c| c.is_ascii_digit()) =>
            {
                Some(cleaned.to_string())
            }
            _ => None,
        }
    })
}

/// Both spellings, because the sibling of a Windows `npx.cmd` is `node.exe`.
const NODE_BINARIES: [&str; 2] = ["node", "node.exe"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodeRuntime {
    pub path: String,
    pub version: String,
}

/// The Node behind an already-resolved npx-style shim. Lives here rather than
/// in a caller because this module already owns shim-aware binary resolution —
/// `get_expanded_path` hardcodes the nvm / fnm / mise layouts, and that is
/// exactly what makes a bare `node` lookup untrustworthy: it prepends *every*
/// installed Node `bin` in nondeterministic `read_dir` order, so it can answer
/// for a different install than the shim came from. Resolve the sibling first;
/// PATH is the fallback, not the first choice.
///
/// `None` whenever the runtime cannot be identified or its version cannot be
/// read — callers use this to gate, and an unverifiable runtime must not be
/// reported as a bad one.
pub fn node_runtime_for_shim(shim_path: &str, path_env: &str) -> Option<NodeRuntime> {
    let path = resolve_node_for_shim(shim_path, path_env)?;
    let version = read_cli_version(&path)?;
    Some(NodeRuntime { path, version })
}

pub fn resolve_node_for_shim(shim_path: &str, path_env: &str) -> Option<String> {
    let sibling = std::path::Path::new(shim_path).parent().and_then(|dir| {
        NODE_BINARIES
            .iter()
            .map(|name| dir.join(name))
            .find(|candidate| candidate.is_file())
    });
    if let Some(sibling) = sibling {
        return Some(sibling.to_string_lossy().to_string());
    }

    let probe = resolve_cli_with_path(NODE_BINARIES[0], path_env);
    match probe.status {
        CliProbeStatus::Present => probe.resolved_path,
        _ => None,
    }
}

pub fn path_with_dir_prepended(dir: &std::path::Path, path: &str) -> String {
    let mut dirs = vec![dir.to_path_buf()];
    dirs.extend(std::env::split_paths(path).filter(|p| p != dir));
    std::env::join_paths(dirs)
        .map(|joined| joined.to_string_lossy().to_string())
        .unwrap_or_else(|_| path.to_string())
}

pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();

    while let Some(ch) = chars.next() {
        if ch != '\u{1b}' {
            out.push(ch);
            continue;
        }

        match chars.peek().copied() {
            Some('[') => {
                let _ = chars.next();
                while let Some(next) = chars.next() {
                    if next.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
            Some(']') => {
                let _ = chars.next();
                while let Some(next) = chars.next() {
                    if next == '\u{7}' {
                        break;
                    }
                }
            }
            _ => {}
        }
    }

    out
}

pub fn read_stream_to_string<T: Read + Send + 'static>(
    mut handle: T,
) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = handle.read_to_end(&mut bytes);
        String::from_utf8_lossy(&bytes).into_owned()
    })
}

pub fn resolve_carriage_returns(input: &str) -> String {
    input
        .lines()
        .map(|line| {
            if let Some(pos) = line.rfind('\r') {
                &line[pos + 1..]
            } else {
                line
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Cleans one line of a stream. The whitespace at its ends is part of the text:
/// it holds list nesting, code indentation and hard line breaks.
pub fn clean_cli_line(line: &str) -> String {
    resolve_carriage_returns(&strip_ansi(line))
}

/// Drops the blank lines around a whole output. The indentation of the first
/// text line stays, because it is part of a code block or of a nested list.
pub fn clean_cli_output(input: &str) -> String {
    let cleaned = resolve_carriage_returns(&strip_ansi(input));
    let text = cleaned.trim_end();
    let indentation = text.len() - text.trim_start().len();
    let first_line = text[..indentation].rfind('\n').map_or(0, |at| at + 1);
    text[first_line..].to_string()
}

pub fn resolve_cli_output(stdout_clean: &str, output_path: Option<&PathBuf>) -> String {
    let Some(path) = output_path else {
        return stdout_clean.to_string();
    };

    match std::fs::read(path) {
        Ok(file_output) => clean_cli_output(&String::from_utf8_lossy(&file_output)),
        Err(_) => stdout_clean.to_string(),
    }
}

pub const ABORTED_ERROR: &str = "aborted";
pub const TIMED_OUT_ERROR: &str = "Pipeline timed out";

fn failed_run(output: String, error: String) -> PipelineResult {
    PipelineResult {
        success: false,
        output,
        error: Some(error),
    }
}

/// Runs `work` until the timeout or Stop. A Stop that came first keeps `work`
/// from starting. Each channel reports an elapsed run as `TIMED_OUT_ERROR`; the
/// kernel turns it into a message that names the configured limit.
pub async fn until_stopped<T>(
    work: impl Future<Output = T>,
    abort_rx: &mut oneshot::Receiver<()>,
    timeout: Option<Duration>,
) -> Result<T, &'static str> {
    let elapsed = async {
        match timeout {
            Some(timeout) => tokio::time::sleep(timeout).await,
            None => std::future::pending().await,
        }
    };
    tokio::select! {
        biased;
        _ = abort_rx => Err(ABORTED_ERROR),
        output = work => Ok(output),
        _ = elapsed => Err(TIMED_OUT_ERROR),
    }
}

struct PipelineRun {
    command: String,
    args: Vec<String>,
    stdin_input: Option<String>,
    current_dir: String,
    output_path: Option<PathBuf>,
    configure: Option<fn(&mut std::process::Command)>,
}

fn pipeline_command(run: &PipelineRun) -> Result<std::process::Command, String> {
    let path = get_expanded_path();
    let resolved = resolve_cli_with_path(&run.command, &path);
    if resolved.status != CliProbeStatus::Present {
        return Err(match resolved.error {
            Some(detail) if detail.contains("not executable") => detail,
            _ if resolved.status == CliProbeStatus::Unknown => {
                format!("Could not verify command: {}", run.command)
            }
            _ => format!("Command not found: {}", run.command),
        });
    }
    let program = resolved
        .resolved_path
        .unwrap_or_else(|| run.command.clone());
    let path = std::path::Path::new(&program)
        .parent()
        .map(|parent| path_with_dir_prepended(parent, &path))
        .unwrap_or(path);

    let mut cmd = no_window_cmd(&program);
    cmd.args(&run.args)
        .current_dir(&run.current_dir)
        .env("PATH", &path)
        .stdin(if run.stdin_input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(configure) = run.configure {
        configure(&mut cmd);
    }
    Ok(cmd)
}

/// An error means that the CLI did not finish. `process` then holds what to kill.
async fn run_pipeline(
    run: PipelineRun,
    process: &mut Option<CliProcess>,
) -> Result<PipelineResult, String> {
    let (run, cmd) = tokio::task::spawn_blocking(move || {
        let cmd = pipeline_command(&run);
        (run, cmd)
    })
    .await
    .map_err(|e| format!("Failed to join pipeline task: {e}"))?;

    let spawned = CliProcess::spawn(cmd?.into())
        .map_err(|e| format!("Failed to execute {}: {}", run.command, e))?;
    let process = process.insert(spawned);
    let write_error = stdin_write_error(
        process.take_stdin(),
        run.stdin_input.as_deref().unwrap_or_default(),
    );
    let stdout = read_lossy(process.take_stdout());
    let stderr = read_lossy(process.take_stderr());

    let (status, (stdout, stderr)) = tokio::select! {
        finished = process.finish(async { tokio::join!(stdout, stderr) }) => {
            finished.map_err(|e| format!("Process error: {e}"))?
        }
        error = write_error => return Err(format!("Failed to write to stdin: {error}")),
    };

    let output = clean_cli_output(&stdout);
    if !status.success() {
        return Ok(failed_run(output, clean_cli_output(&stderr)));
    }
    Ok(PipelineResult {
        success: true,
        output: resolve_cli_output(&output, run.output_path.as_ref()),
        error: None,
    })
}

pub async fn execute_pipeline(
    command: String,
    args: Vec<String>,
    stdin_input: Option<String>,
    current_dir: String,
    timeout_seconds: Option<u64>,
    output_path: Option<PathBuf>,
    abort_rx: Option<oneshot::Receiver<()>>,
    configure: Option<fn(&mut std::process::Command)>,
) -> Result<PipelineResult, String> {
    let timeout = Duration::from_secs(timeout_seconds.unwrap_or(300));
    let (_never_aborts, no_abort_rx) = oneshot::channel();
    let mut abort_rx = abort_rx.unwrap_or(no_abort_rx);
    let run = PipelineRun {
        command,
        args,
        stdin_input,
        current_dir,
        output_path,
        configure,
    };

    let mut process = None;
    let result = until_stopped(
        run_pipeline(run, &mut process),
        &mut abort_rx,
        Some(timeout),
    )
    .await
    .unwrap_or_else(|stopped| Err(stopped.to_string()));

    match result {
        Ok(result) => Ok(result),
        Err(error) => {
            if let Some(mut process) = process {
                process.kill().await;
            }
            Ok(failed_run(String::new(), error))
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn pipeline_execute(
    command: String,
    args: Vec<String>,
    stdin_input: Option<String>,
    current_dir: String,
    timeout_seconds: Option<u64>,
) -> Result<PipelineResult, String> {
    execute_pipeline(
        command,
        args,
        stdin_input,
        current_dir,
        timeout_seconds,
        None,
        None,
        None,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_carriage_returns_strips_spinner_lines() {
        let input = "Loading model ⠙\rLoading model ⠹\rLoading model ⠸\rActual output";
        assert_eq!(resolve_carriage_returns(input), "Actual output");
    }

    #[test]
    fn resolve_carriage_returns_preserves_multiline_output() {
        let input = "line one\nline two\nline three";
        assert_eq!(
            resolve_carriage_returns(input),
            "line one\nline two\nline three"
        );
    }

    #[test]
    fn resolve_carriage_returns_handles_mixed() {
        let input = "Spinner ⠙\rSpinner ⠹\rDone loading\nsecond line";
        assert_eq!(resolve_carriage_returns(input), "Done loading\nsecond line");
    }

    #[test]
    fn clean_cli_output_strips_spinner_and_ansi() {
        let input = "\u{1b}[32mLoading model ⠙\rLoading model ⠸\rHello world\u{1b}[0m\n";
        assert_eq!(clean_cli_output(input), "Hello world");
    }

    #[test]
    fn clean_cli_output_no_cr_keeps_only_the_indentation() {
        assert_eq!(clean_cli_output("  hello world  "), "  hello world");
    }

    #[test]
    fn clean_cli_output_drops_the_blank_lines_around_the_text() {
        assert_eq!(clean_cli_output("\n \t\r\n\t- a\n  - b\n \n"), "\t- a\n  - b");
        assert_eq!(clean_cli_output(" \n\t\n"), "");
        assert_eq!(clean_cli_output(""), "");
    }

    #[test]
    fn expand_tilde_swaps_home_prefix() {
        assert_eq!(
            expand_tilde_with_home("~/bin/claude", Some("/home/u")),
            "/home/u/bin/claude"
        );
        assert_eq!(expand_tilde_with_home("claude", Some("/home/u")), "claude");
        assert_eq!(
            expand_tilde_with_home("/usr/bin/claude", Some("/home/u")),
            "/usr/bin/claude"
        );
        assert_eq!(expand_tilde_with_home("~/bin/claude", None), "~/bin/claude");
    }

    #[cfg(unix)]
    fn write_executable(dir: &std::path::Path, name: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join(name);
        std::fs::write(&path, "#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    #[cfg(unix)]
    #[test]
    fn resolve_cli_finds_command_on_provided_path() {
        let dir = tempfile::tempdir().unwrap();
        let bin = write_executable(dir.path(), "fake-cli");
        let path = dir.path().to_string_lossy().to_string();
        let probe = resolve_cli_with_path("fake-cli", &path);
        assert_eq!(probe.status, CliProbeStatus::Present);
        assert_eq!(
            probe.resolved_path,
            Some(bin.to_string_lossy().to_string())
        );
    }

    #[cfg(unix)]
    #[test]
    fn resolve_cli_absolute_non_executable_is_missing_with_detail() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("not-exec");
        std::fs::write(&file, "data").unwrap();
        let probe = resolve_cli_with_path(file.to_str().unwrap(), "");
        assert_eq!(probe.status, CliProbeStatus::Missing);
        assert!(probe.error.unwrap().contains("not executable"));
    }

    #[test]
    fn resolve_cli_absolute_miss_is_missing() {
        let probe = resolve_cli_with_path("/definitely/not/here/cli-xyz", "");
        assert_eq!(probe.status, CliProbeStatus::Missing);
        assert!(probe.resolved_path.is_none());
    }

    #[test]
    fn extract_version_token_finds_first_dotted_number() {
        assert_eq!(
            extract_version_token("1.0.35 (Claude Code)").as_deref(),
            Some("1.0.35")
        );
        assert_eq!(
            extract_version_token("codex-cli v0.4.1").as_deref(),
            Some("0.4.1")
        );
        assert_eq!(extract_version_token("no version here"), None);
    }

    #[test]
    fn path_with_dir_prepended_dedups() {
        let joined = path_with_dir_prepended(std::path::Path::new("/a/b"), "/a/b:/usr/bin");
        assert_eq!(joined, "/a/b:/usr/bin");
        let prepended = path_with_dir_prepended(std::path::Path::new("/x"), "/usr/bin");
        assert_eq!(prepended, "/x:/usr/bin");
    }
}

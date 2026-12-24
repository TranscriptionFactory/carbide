use std::path::Path;

/// A child process writes the file. If this process held it open for a write, a
/// command that another thread starts could inherit the descriptor, and the
/// kernel refuses to execute a file that is open for a write (ETXTBSY).
#[cfg(unix)]
pub fn write_executable(path: &Path, data: &[u8]) -> Result<(), String> {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let failed = |cause: &str| format!("Failed to write {}: {cause}", path.display());
    let mut writer = Command::new("/bin/sh")
        .args(["-c", r#"cat > "$0" && chmod 755 "$0""#])
        .arg(path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| failed(&e.to_string()))?;

    let written = match writer.stdin.take() {
        Some(mut stdin) => stdin.write_all(data),
        None => Ok(()),
    };
    let output = writer
        .wait_with_output()
        .map_err(|e| failed(&e.to_string()))?;
    if !output.status.success() {
        return Err(failed(String::from_utf8_lossy(&output.stderr).trim()));
    }
    written.map_err(|e| failed(&e.to_string()))
}

#[cfg(not(unix))]
pub fn write_executable(path: &Path, data: &[u8]) -> Result<(), String> {
    std::fs::write(path, data).map_err(|e| format!("Failed to write {}: {e}", path.display()))
}

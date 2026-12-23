#![cfg(unix)]

use std::path::Path;
use std::process::Command;

// A child process writes the file. If this process held it open for a write, a
// command that another test thread starts could inherit the descriptor, and the
// kernel refuses to execute a file that is open for a write (ETXTBSY).
pub(crate) fn write_executable_script(path: &Path, text: &str) {
    let status = Command::new("/bin/sh")
        .args(["-c", r#"printf %s "$1" > "$0" && chmod 755 "$0""#])
        .arg(path)
        .arg(text)
        .status()
        .unwrap_or_else(|e| panic!("start /bin/sh to write {}: {e}", path.display()));
    assert!(status.success(), "write {}: {status}", path.display());
}

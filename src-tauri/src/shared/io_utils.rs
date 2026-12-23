use std::collections::hash_map::DefaultHasher;
use std::fs::OpenOptions;
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::Path;
use std::sync::{LazyLock, Mutex, MutexGuard};

const WRITE_LOCK_STRIPES: usize = 64;

// Every write to a path stages through the same "<file>.tmp" (the watcher keys
// self-write suppression on that name), so concurrent writers to one path
// would truncate and rename each other's staging file. Striped by path hash to
// stay bounded without per-path bookkeeping.
static WRITE_LOCKS: LazyLock<[Mutex<()>; WRITE_LOCK_STRIPES]> =
    LazyLock::new(|| std::array::from_fn(|_| Mutex::new(())));

fn lock_path(path: &Path) -> MutexGuard<'static, ()> {
    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    let stripe = (hasher.finish() as usize) % WRITE_LOCK_STRIPES;
    WRITE_LOCKS[stripe]
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Atomically writes content to a file by writing to a temporary file first,
/// syncing it to disk, and then renaming it to the target path.
pub fn atomic_write<P: AsRef<Path>, C: AsRef<[u8]>>(path: P, content: C) -> Result<(), String> {
    atomic_write_with_mode(path.as_ref(), content.as_ref(), None)
}

/// `mode` is the Unix permission mode of the new file. `None` gives the default
/// of the process. Windows ignores it.
pub fn atomic_write_with_mode(
    path: &Path,
    content: &[u8],
    mode: Option<u32>,
) -> Result<(), String> {
    let dir = path
        .parent()
        .ok_or_else(|| format!("Invalid path: {}", path.display()))?;
    let _guard = lock_path(path);

    // Ensure parent directory exists
    std::fs::create_dir_all(dir).map_err(|e| {
        log::error!("Failed to create directory {}: {}", dir.display(), e);
        e.to_string()
    })?;

    // Create a temporary file in the same directory
    // Using a simple .tmp extension as per the plan
    let file_name = path
        .file_name()
        .ok_or_else(|| format!("Invalid file name: {}", path.display()))?;
    let mut tmp_file_name = file_name.to_os_string();
    tmp_file_name.push(".tmp");
    let tmp_path = dir.join(tmp_file_name);

    let mut tmp_file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&tmp_path)
        .map_err(|e| {
            log::error!("Failed to open temp file {}: {}", tmp_path.display(), e);
            e.to_string()
        })?;

    // Before the content: a temp file that a crash left behind keeps its old mode.
    if let Some(mode) = mode {
        set_mode(&tmp_file, mode).map_err(|e| {
            log::error!("Failed to set the mode of {}: {}", tmp_path.display(), e);
            e.to_string()
        })?;
    }

    // Write content
    tmp_file.write_all(content).map_err(|e| {
        log::error!("Failed to write to temp file {}: {}", tmp_path.display(), e);
        e.to_string()
    })?;

    // Sync to disk to ensure data is actually written
    tmp_file.sync_all().map_err(|e| {
        log::error!("Failed to sync temp file {}: {}", tmp_path.display(), e);
        e.to_string()
    })?;

    // Atomic rename to replace the target file.
    // On iCloud Drive the parent directory can be evicted between create_dir_all
    // and rename, so retry once after re-creating the parent on NotFound.
    if let Err(e) = std::fs::rename(&tmp_path, path) {
        if e.kind() == std::io::ErrorKind::NotFound {
            log::warn!(
                "Rename {} -> {} failed with NotFound, retrying after mkdir",
                tmp_path.display(),
                path.display(),
            );
            let _ = std::fs::create_dir_all(dir);
            std::fs::rename(&tmp_path, path).map_err(|e2| {
                log::error!(
                    "Retry rename {} -> {} failed: {}",
                    tmp_path.display(),
                    path.display(),
                    e2
                );
                let _ = std::fs::remove_file(&tmp_path);
                e2.to_string()
            })?;
        } else {
            log::error!(
                "Failed to rename {} -> {}: {}",
                tmp_path.display(),
                path.display(),
                e
            );
            let _ = std::fs::remove_file(&tmp_path);
            return Err(e.to_string());
        }
    }

    Ok(())
}

#[cfg(unix)]
fn set_mode(file: &std::fs::File, mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    file.set_permissions(std::fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn set_mode(_file: &std::fs::File, _mode: u32) -> std::io::Result<()> {
    Ok(())
}

pub fn create_file(path: &Path, content: &[u8]) -> Result<(), String> {
    let dir = path.parent()
        .ok_or_else(|| format!("Invalid path: {}", path.display()))?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut staged = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    staged.write_all(content).map_err(|e| e.to_string())?;
    staged.persist_noclobber(path)
        .map_err(|e| format!("{}: {}", path.display(), e.error))?;
    Ok(())
}

/// Copies the bytes of a file to a name that does not exist. It needs no rename
/// without overwrite, which some file systems (exFAT) do not have.
pub fn copy_to_new_file(source: &Path, copy: &Path) -> Result<(), String> {
    let mut from = std::fs::File::open(source).map_err(|e| e.to_string())?;
    let mut to = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(copy)
        .map_err(|e| format!("{}: {}", copy.display(), e))?;
    std::io::copy(&mut from, &mut to)
        .and_then(|_| to.sync_all())
        .map_err(|e| {
            let _ = std::fs::remove_file(copy);
            e.to_string()
        })
}

/// Reads a file into a UTF-8 string, detecting the encoding and converting it if necessary.
pub fn read_file_to_string<P: AsRef<Path>>(path: P) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;

    if bytes.is_empty() {
        return Ok(String::new());
    }

    // Use chardetng to guess the encoding
    let mut detector = chardetng::EncodingDetector::new();
    detector.feed(&bytes, true);
    let encoding = detector.guess(None, true);

    // Decode to UTF-8
    let (decoded, _, _) = encoding.decode(&bytes);
    Ok(decoded.to_string())
}

/// Reads a text file as `read_file_to_string` does, and refuses a file whose
/// bytes a later save of the text would destroy.
pub fn read_text_file(path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let mut detector = chardetng::EncodingDetector::new();
    detector.feed(&bytes, true);
    let (text, _, had_errors) = detector.guess(None, true).decode(&bytes);

    // The single-byte encodings map every byte, so a binary file can decode with
    // no error. Its control characters give it away. The editor cannot keep NUL.
    let is_utf8 = std::str::from_utf8(&bytes).is_ok();
    let is_binary = had_errors
        || text
            .chars()
            .any(|c| c == '\0' || (!is_utf8 && is_binary_control(c)));
    if is_binary {
        return Err(format!(
            "cannot read \"{}\" as text: the file is not text",
            path.display()
        ));
    }
    Ok(text.into_owned())
}

fn is_binary_control(c: char) -> bool {
    c.is_control() && !matches!(c, '\t' | '\n' | '\r' | '\x0c' | '\x1a' | '\x1b')
}

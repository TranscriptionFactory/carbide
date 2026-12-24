use std::collections::hash_map::DefaultHasher;
use std::fs::OpenOptions;
use std::hash::{Hash, Hasher};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard};

const WRITE_LOCK_STRIPES: usize = 64;

const STAGING_PREFIX: &str = ".carbide-";
const STAGING_SUFFIX: &str = ".tmp";
const STAGING_RANDOM_LEN: usize = 12;

// Writers to one path take turns, so the last call decides the content. Striped
// by path hash to stay bounded without per-path bookkeeping.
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
    let path = path.as_ref();
    let dir = path
        .parent()
        .ok_or_else(|| format!("Invalid path: {}", path.display()))?;
    let _guard = lock_path(path);

    // Ensure parent directory exists
    std::fs::create_dir_all(dir).map_err(|e| {
        log::error!("Failed to create directory {}: {}", dir.display(), e);
        e.to_string()
    })?;

    let staged = stage(dir, content.as_ref()).map_err(|e| {
        log::error!("Failed to stage the write of {}: {}", path.display(), e);
        e.to_string()
    })?;

    // Atomic rename to replace the target file.
    // On iCloud Drive the parent directory can be evicted between create_dir_all
    // and rename, so retry once after re-creating the parent on NotFound.
    let renamed = std::fs::rename(&staged, path).or_else(|e| {
        if e.kind() != std::io::ErrorKind::NotFound {
            return Err(e);
        }
        log::warn!("Rename to {} failed with NotFound, retrying after mkdir", path.display());
        let _ = std::fs::create_dir_all(dir);
        std::fs::rename(&staged, path)
    });
    renamed.map_err(|e| {
        log::error!("Failed to rename the staging file to {}: {}", path.display(), e);
        e.to_string()
    })
}

/// The name is new for each write and the open fails if it exists, because a vault
/// can bring a link or a file with any name that is known before. The file is
/// removed when the returned value is dropped.
///
/// Windows: `std::fs::rename` can replace a file that a different program has open,
/// and `NamedTempFile::persist` cannot. The file is closed here and opened with no
/// temporary attribute, because the rename keeps the attributes.
fn stage(dir: &Path, content: &[u8]) -> std::io::Result<tempfile::TempPath> {
    let mut staged = tempfile::Builder::new()
        .prefix(STAGING_PREFIX)
        .suffix(STAGING_SUFFIX)
        .rand_bytes(STAGING_RANDOM_LEN)
        .make_in(dir, |path| OpenOptions::new().write(true).create_new(true).open(path))?;
    staged.write_all(content)?;
    staged.as_file().sync_all()?;
    Ok(staged.into_temp_path())
}

pub fn is_staging_name(name: &str) -> bool {
    name.strip_prefix(STAGING_PREFIX)
        .and_then(|rest| rest.strip_suffix(STAGING_SUFFIX))
        .is_some_and(|random| {
            random.len() == STAGING_RANDOM_LEN && random.bytes().all(|b| b.is_ascii_alphanumeric())
        })
}

/// Writes a file that must not exist. A link with no target counts as a file, so
/// nothing is created behind it.
pub fn write_missing_file(path: &Path, content: &str) -> Result<(), String> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .and_then(|mut file| file.write_all(content.as_bytes()))
        .map_err(|e| {
            if path.is_symlink() {
                return dead_link_error(path);
            }
            format!("Failed to write {}: {}", path.display(), e)
        })
}

/// The file that a write to `path` changes. An error if `path` is a link that
/// leaves the vault, because a vault from another person can hold any link.
pub fn link_target_in_vault(vault_path: &Path, path: &Path) -> Result<PathBuf, String> {
    if !path.is_symlink() {
        return Ok(path.to_path_buf());
    }
    let target = std::fs::canonicalize(path).map_err(|_| dead_link_error(path))?;
    let vault = std::fs::canonicalize(vault_path)
        .map_err(|e| format!("Cannot read the vault folder {}: {}", vault_path.display(), e))?;
    if target.starts_with(vault) {
        return Ok(target);
    }
    Err(format!(
        "{} leads to {}, which is not in the vault. Carbide does not write there.",
        path.display(),
        target.display()
    ))
}

fn dead_link_error(path: &Path) -> String {
    format!(
        "{} is a link with no target. Carbide does not write through it.",
        path.display()
    )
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

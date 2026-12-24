use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard};

const NOTE_LOCK_STRIPES: usize = 64;

// Note changes run in parallel, and a change of a note is a read and then a
// write. The lock covers both, so that no other change falls between them.
// Take a note lock before any other lock, and never two with `lock_note`: two
// notes can share a stripe.
static NOTE_LOCKS: LazyLock<[Mutex<()>; NOTE_LOCK_STRIPES]> =
    LazyLock::new(|| std::array::from_fn(|_| Mutex::new(())));

pub(crate) fn lock_note(abs: &Path) -> MutexGuard<'static, ()> {
    let mut hasher = DefaultHasher::new();
    lock_key(abs).hash(&mut hasher);
    lock_stripe(&NOTE_LOCKS[(hasher.finish() as usize) % NOTE_LOCK_STRIPES])
}

/// For a change of more than one note, such as a rename that also changes the
/// notes that link to it.
pub(crate) fn lock_every_note() -> Vec<MutexGuard<'static, ()>> {
    NOTE_LOCKS.iter().map(lock_stripe).collect()
}

fn lock_stripe(stripe: &'static Mutex<()>) -> MutexGuard<'static, ()> {
    stripe.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// One file has one key, also when a path goes through a symbolic link.
fn lock_key(abs: &Path) -> PathBuf {
    abs.canonicalize()
        .or_else(|_| {
            let parent = abs.parent().unwrap_or(abs).canonicalize()?;
            Ok::<_, std::io::Error>(parent.join(abs.file_name().unwrap_or_default()))
        })
        .unwrap_or_else(|_| abs.to_path_buf())
}

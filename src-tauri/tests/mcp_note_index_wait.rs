use std::path::Path;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::features::mcp::shared_ops::{index_in_time, NoteChanges};

const NOTE: &str = "note.md";
const LIMIT: Duration = Duration::from_secs(10);

struct Job {
    path: String,
    reply: Sender<()>,
}

/// As the writer thread of the index does: one job at a time, the text is read
/// when the job runs, and no job runs while a model loads.
struct Writer {
    jobs: Sender<Job>,
    model_loaded: Sender<()>,
    indexed: Arc<Mutex<Vec<String>>>,
}

fn writer(root: &Path) -> Writer {
    let (jobs, on_job) = channel::<Job>();
    let (model_loaded, on_loaded) = channel();
    let indexed = Arc::new(Mutex::new(Vec::new()));
    let (root, texts) = (root.to_path_buf(), indexed.clone());
    std::thread::spawn(move || {
        let _ = on_loaded.recv();
        for job in on_job {
            let text = std::fs::read_to_string(root.join(&job.path)).unwrap();
            texts.lock().unwrap().push(text);
            let _ = job.reply.send(());
        }
    });
    Writer { jobs, model_loaded, indexed }
}

fn changes(root: &Path, jobs: Sender<Job>) -> NoteChanges<impl Fn(&str)> {
    NoteChanges {
        root: root.to_path_buf(),
        trash_root: root.join(".carbide/trash"),
        index: move |path: &str| {
            let (jobs, path) = (jobs.clone(), path.to_string());
            index_in_time(&path.clone(), move || {
                let (reply, done) = channel();
                jobs.send(Job { path, reply }).map_err(|e| e.to_string())?;
                done.recv().map_err(|e| e.to_string())
            });
        },
    }
}

#[test]
fn a_write_answers_while_the_index_is_blocked_and_the_index_gets_the_last_text() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    std::fs::write(root.join(NOTE), "").unwrap();
    let Writer { jobs, model_loaded, indexed } = writer(&root);

    let (answered, on_answer) = channel();
    let vault = root.clone();
    std::thread::spawn(move || {
        let changes = changes(&vault, jobs);
        for line in ["first\n", "second\n"] {
            answered.send(changes.append(NOTE, line, None).is_ok()).unwrap();
        }
    });
    for call in 0..2 {
        assert_eq!(on_answer.recv_timeout(LIMIT), Ok(true), "call {call} waits for the index");
    }
    assert_eq!(std::fs::read_to_string(root.join(NOTE)).unwrap(), "first\nsecond\n");
    assert!(indexed.lock().unwrap().is_empty());

    model_loaded.send(()).unwrap();
    let start = Instant::now();
    while indexed.lock().unwrap().len() < 2 {
        assert!(start.elapsed() < LIMIT, "the index work stopped with the answer");
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(indexed.lock().unwrap().last().unwrap(), "first\nsecond\n");
}

#[test]
fn a_write_with_a_free_index_answers_when_the_index_is_complete() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(NOTE), "").unwrap();
    let Writer { jobs, model_loaded, indexed } = writer(dir.path());
    model_loaded.send(()).unwrap();

    changes(dir.path(), jobs).append(NOTE, "line\n", None).unwrap();

    assert_eq!(*indexed.lock().unwrap(), ["line\n"]);
}

#[test]
fn a_failed_index_is_not_a_failed_write() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(NOTE), "").unwrap();
    let changes = NoteChanges {
        root: dir.path().to_path_buf(),
        trash_root: dir.path().join(".carbide/trash"),
        index: |path: &str| index_in_time(path, || Err("no index".into())),
    };

    assert!(changes.append(NOTE, "line\n", None).is_ok());
}

use crate::features::search::db::{self as search_db, open_search_db_at_path, upsert_note};
use crate::features::search::embed_scope::EmbeddingScope;
use crate::features::search::embedding_model::DEFAULT_MODEL_SHORT_ID;
use crate::features::search::embeddings::{EmbeddingService, MAX_SEQUENCE_TOKENS};
use crate::features::search::graph_cache::GraphSlot;
use crate::features::search::model::IndexNoteMeta;
use crate::features::search::service::{
    apply_note_embedding_on_save, block_embed_work_pending, drain_pending_commands,
    run_embed_pass, serve_writes, yield_sleep_ms, DbCommand, EmbedPass, SaveEncoder, WindowEncoder,
};
use crate::features::search::vector_db;
use crate::tests::retrieval_eval::model_cache_dir;
use rusqlite::Connection;
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Sender};
use std::time::{Duration, Instant};
use tempfile::TempDir;

const WORDS_PER_WINDOW: usize = 200;

/// A word is one token. The time of a batch grows with its rows and its longest row,
/// as in the real encoder.
#[derive(Default)]
struct SlowEncoder {
    time_per_window: Duration,
    batches: RefCell<Vec<Vec<usize>>>,
    windows: AtomicUsize,
}

impl SlowEncoder {
    fn new(time_per_window: Duration) -> Self {
        Self { time_per_window, ..Self::default() }
    }

    fn padded_tokens(&self) -> Vec<usize> {
        self.batches.borrow().iter().map(|b| b.len() * b.iter().max().unwrap()).collect()
    }
}

fn windows_of(text: &str) -> Vec<String> {
    let words: Vec<&str> = text.split_whitespace().collect();
    words.chunks(WORDS_PER_WINDOW).map(|words| words.join(" ")).collect()
}

impl WindowEncoder for SlowEncoder {
    fn split(&self, text: &str) -> Vec<String> {
        windows_of(text)
    }

    fn encode(&self, windows: &[&str], _: &AtomicBool) -> Result<Vec<Vec<f32>>, String> {
        let tokens: Vec<usize> = windows.iter().map(|w| w.split_whitespace().count()).collect();
        let padded = tokens.len() * tokens.iter().max().unwrap();
        std::thread::sleep(self.time_per_window.mul_f64(padded as f64 / WORDS_PER_WINDOW as f64));
        self.batches.borrow_mut().push(tokens);
        self.windows.fetch_add(windows.len(), Ordering::SeqCst);
        Ok(vec![vec![1.0, 0.0]; windows.len()])
    }
}

struct Vault {
    _tmp: TempDir,
    conn: Connection,
    slots: [GraphSlot; 2],
}

impl Vault {
    fn new() -> Self {
        let tmp = TempDir::new().unwrap();
        let conn = open_search_db_at_path(&tmp.path().join("search.db")).unwrap();
        vector_db::init_vector_schema(&conn).unwrap();
        Self { _tmp: tmp, conn, slots: Default::default() }
    }

    fn index(&self, path: &str, file_type: Option<&str>, body: &str) {
        let meta = IndexNoteMeta {
            id: path.into(),
            path: path.into(),
            title: "Ops".into(),
            name: "ops".into(),
            mtime_ms: 100,
            ctime_ms: 50,
            size_bytes: body.len() as i64,
            blurb: String::new(),
            file_type: file_type.map(str::to_string),
            source: None,
        };
        upsert_note(&self.conn, &meta, body).unwrap();
    }

    fn note(&self, path: &str, body: &str) {
        self.index(path, None, body);
    }

    fn pass(
        &self,
        encoder: &dyn WindowEncoder,
        block_embed_enabled: bool,
        cancel: &AtomicBool,
        between_batches: &mut dyn FnMut(Duration),
    ) {
        run_embed_pass(EmbedPass {
            conn: &self.conn,
            cancel,
            encoder,
            vault_id: "vault",
            scope: EmbeddingScope::Documents,
            note_embed_enabled: true,
            block_embed_enabled,
            note_index: &self.slots[0],
            block_index: &self.slots[1],
            emit: &|_| {},
            between_batches,
            changes: 0,
            embedded_units: 0,
            embedded_notes: 0,
        })
        .unwrap();
    }

    /// Runs the pass as the writer thread does while `write` sends commands from a
    /// different thread. The writer starts with the first batch.
    fn pass_during(&self, encoder: &SlowEncoder, write: impl FnOnce(Sender<DbCommand>, &AtomicBool) + Send) {
        let (tx, rx) = mpsc::channel();
        let (is_running, is_over) = (AtomicBool::new(false), AtomicBool::new(false));
        std::thread::scope(|scope| {
            scope.spawn(|| {
                while !is_running.load(Ordering::SeqCst) {
                    std::thread::yield_now();
                }
                write(tx, &is_over);
            });
            let mut cache = BTreeMap::new();
            let mut deferred = Vec::new();
            is_running.store(true, Ordering::SeqCst);
            self.pass(encoder, true, &AtomicBool::new(false), &mut |batch_time| {
                let pause = Duration::from_millis(yield_sleep_ms(batch_time));
                drain_pending_commands(
                    &self.conn, &rx, &mut cache, &self.slots[0], &self.slots[1], &mut deferred, pause,
                );
            });
            is_over.store(true, Ordering::SeqCst);
            while let Ok(command) = rx.recv_timeout(Duration::from_millis(200)) {
                drop(command);
            }
            drop(rx);
        });
    }

    fn is_pending(&self) -> bool {
        let facts = search_db::note_embed_facts(&self.conn).unwrap();
        block_embed_work_pending(&self.conn, &facts, EmbeddingScope::Documents)
    }
}

fn words(count: usize) -> String {
    "word ".repeat(count)
}

fn sections(count: usize, words_each: usize) -> String {
    (0..count).map(|n| format!("# Part {n}\n\n{}\n\n", words(words_each))).collect()
}

/// False when the pass stopped to take commands.
fn rename(tx: &Sender<DbCommand>, old_path: &str, new_path: &str) -> bool {
    let (reply, on_reply) = mpsc::sync_channel(1);
    let command =
        DbCommand::RenamePath { old_path: old_path.into(), new_path: new_path.into(), reply };
    tx.send(command).is_ok() && on_reply.recv().is_ok()
}

#[test]
fn a_batch_has_at_most_the_work_of_one_full_window() {
    let vault = Vault::new();
    vault.note("long.md", &sections(1, 20 * WORDS_PER_WINDOW));
    vault.note("mixed.md", &format!("{}{}", sections(2, 150), sections(12, 12)));
    let encoder = SlowEncoder::default();

    vault.pass(&encoder, true, &AtomicBool::new(false), &mut |_| {});

    let padded = encoder.padded_tokens();
    assert!(padded.iter().all(|tokens| *tokens <= MAX_SEQUENCE_TOKENS), "{padded:?}");
    assert!(!vault.is_pending());
}

#[test]
fn short_windows_still_share_a_batch() {
    let vault = Vault::new();
    vault.note("short.md", &sections(30, 12));
    let encoder = SlowEncoder::default();

    vault.pass(&encoder, true, &AtomicBool::new(false), &mut |_| {});

    let windows = encoder.windows.load(Ordering::SeqCst);
    let batches = encoder.batches.borrow().len();
    assert!(windows >= 30 && batches * 3 <= windows, "{batches} batches for {windows} windows");
}

#[test]
fn a_note_without_sections_is_encoded_in_the_same_small_batches() {
    let vault = Vault::new();
    for n in 0..12 {
        vault.note(&format!("{n:02}.md"), &words(180));
    }
    let encoder = SlowEncoder::default();
    let yields = Cell::new(0);

    vault.pass(&encoder, false, &AtomicBool::new(false), &mut |_| yields.set(yields.get() + 1));

    let padded = encoder.padded_tokens();
    assert!(padded.iter().all(|tokens| *tokens <= MAX_SEQUENCE_TOKENS), "{padded:?}");
    assert!(yields.get() >= 12, "{} yields", yields.get());
    assert_eq!(vector_db::get_embedded_paths(&vault.conn).len(), 12);
}

#[test]
fn a_note_that_changes_between_two_batches_gets_no_vector_of_its_old_text() {
    let vault = Vault::new();
    for n in 0..4 {
        vault.note(&format!("{n:02}.md"), &words(180));
    }
    let is_first = Cell::new(true);

    vault.pass(&SlowEncoder::default(), false, &AtomicBool::new(false), &mut |_| {
        if is_first.replace(false) {
            search_db::remove_note(&vault.conn, "02.md").unwrap();
            vault.note("03.md", "a new text");
        }
    });

    assert!(vector_db::has_embedding(&vault.conn, "01.md"));
    assert!(!vector_db::has_embedding(&vault.conn, "02.md"));
    assert!(!vector_db::has_embedding(&vault.conn, "03.md"));
}

#[test]
fn a_row_of_writes_does_not_wait_for_a_batch_each() {
    let vault = Vault::new();
    vault.note("long.md", &sections(1, 60 * WORDS_PER_WINDOW));
    vault.note("w0.md", "");
    let encoder = SlowEncoder::new(Duration::from_millis(50));
    let encoded = &encoder.windows;
    let during = AtomicUsize::new(usize::MAX);

    let counts = &during;
    let write = move |tx: Sender<DbCommand>, _: &AtomicBool| {
        assert!(rename(&tx, "w0.md", "w1.md"));
        let before = encoded.load(Ordering::SeqCst);
        for n in 1..30 {
            assert!(rename(&tx, &format!("w{n}.md"), &format!("w{}.md", n + 1)));
        }
        counts.store(encoded.load(Ordering::SeqCst) - before, Ordering::SeqCst);
    };
    vault.pass_during(&encoder, write);

    let during = during.load(Ordering::SeqCst);
    assert!(during <= 10, "{during} windows during 29 writes");
    assert!(!vault.is_pending());
}

#[test]
fn the_pass_ends_while_writes_come_without_a_stop() {
    let vault = Vault::new();
    vault.note("long.md", &sections(1, 4 * WORDS_PER_WINDOW));
    vault.note("w0.md", "");
    let encoder = SlowEncoder::new(Duration::from_millis(5));

    vault.pass_during(&encoder, |tx, is_over| {
        let mut n = 0;
        while !is_over.load(Ordering::SeqCst)
            && rename(&tx, &format!("w{n}.md"), &format!("w{}.md", n + 1))
        {
            n += 1;
        }
    });

    assert!(!vault.is_pending());
}

#[test]
fn the_files_are_embedded_and_the_pass_ends_while_a_long_section_changes_all_the_time() {
    let vault = Vault::new();
    vault.index("a.txt", Some("text"), &words(300));
    vault.index("b.txt", Some("text"), &words(400));
    vault.note("log.md", &sections(1, 300));
    let cancel = AtomicBool::new(false);
    let edits = Cell::new(0);

    vault.pass(&SlowEncoder::default(), true, &cancel, &mut |_| {
        edits.set(edits.get() + 1);
        let body = format!("{}edit{}", sections(1, 300), edits.get());
        vault.note("log.md", &body);
        let slots = &vault.slots;
        apply_note_embedding_on_save(
            &vault.conn, "log.md", "Ops", &body, &slots[0], &slots[1], true, true, None,
        );
        cancel.store(edits.get() >= 100, Ordering::Relaxed);
    });

    assert!(vector_db::has_embedding(&vault.conn, "a.txt"));
    assert!(vector_db::has_embedding(&vault.conn, "b.txt"));
    assert!(edits.get() < 100, "the pass did not end");
}

type Save = (String, String, mpsc::SyncSender<()>);

/// Sends `count` saves, each after the reply to the one before it, as the link repair
/// does. The sleep stands for the read and the rewrite of the note.
fn repair(tx: &Sender<Save>, count: usize, link: &str) -> Vec<Duration> {
    let mut waits = Vec::new();
    for n in 0..count {
        std::thread::sleep(Duration::from_millis(10));
        let started = Instant::now();
        let (reply, on_reply) = mpsc::sync_channel(1);
        tx.send((format!("s{n:03}.md"), small_note(n, link), reply)).unwrap();
        on_reply.recv().unwrap();
        waits.push(started.elapsed());
    }
    waits
}

const PROSE: &str = "The queue takes each write in its order, and the background pass \
    reads the changed text again before it stores a vector for that part of the vault. ";

fn small_note(n: usize, link: &str) -> String {
    format!("# Topic {n}\n\n{PROSE}{PROSE}\n\nSee [[{link}/target]].\n")
}

fn report(label: &str, waits: &mut [Duration], total: Duration) {
    waits.sort();
    let slow = waits.iter().filter(|wait| **wait > Duration::from_millis(300)).count();
    println!(
        "{label}: total {total:.1?}, median {:.0?}, p95 {:.0?}, longest {:.0?}, {slow} of {} above 300 ms",
        waits[waits.len() / 2], waits[waits.len() * 95 / 100], waits[waits.len() - 1], waits.len()
    );
}

/// `CARBIDE_MODEL_CACHE=<dir> cargo test --release --lib search_embed_pass_writes -- --ignored --nocapture`
#[test]
#[ignore = "needs downloaded model weights and an optimized build"]
fn measure_a_link_repair_during_the_pass() {
    const REPAIRED: usize = 300;
    let model = EmbeddingService::new(model_cache_dir(), DEFAULT_MODEL_SHORT_ID).unwrap();
    let vault = Vault::new();
    let save = |(path, body, reply): Save| {
        vault.note(&path, &body);
        let slots = &vault.slots;
        apply_note_embedding_on_save(
            &vault.conn, &path, "Ops", &body, &slots[0], &slots[1], true, true,
            Some(&model as &dyn SaveEncoder),
        );
        let _ = reply.send(());
        true
    };

    for n in 0..REPAIRED {
        vault.note(&format!("s{n:03}.md"), &small_note(n, "old"));
    }
    for n in 0..60 {
        vault.note(&format!("p{n:03}.md"), &format!("# A{n}\n\n{}# B{n}\n\n{}", PROSE.repeat(16), PROSE.repeat(n % 5 + 1)));
    }
    let started = Instant::now();
    vault.pass(&model, true, &AtomicBool::new(false), &mut |batch_time| {
        std::thread::sleep(Duration::from_millis(yield_sleep_ms(batch_time)));
    });
    println!("pass with no writes: {:.1?}", started.elapsed());

    let (tx, rx) = mpsc::channel();
    let writer = std::thread::spawn(move || {
        let started = Instant::now();
        (repair(&tx, REPAIRED, "new"), started.elapsed())
    });
    rx.iter().for_each(|command| {
        save(command);
    });
    let (mut waits, alone) = writer.join().unwrap();
    report("repair with no pass", &mut waits, alone);

    for n in 0..400 {
        vault.note(&format!("q{n:03}.md"), &format!("# C{n}\n\n{}", PROSE.repeat(30)));
    }
    let (tx, rx) = mpsc::channel();
    let writer = std::thread::spawn(move || {
        let started = Instant::now();
        (repair(&tx, REPAIRED, "newer"), started.elapsed())
    });
    let cancel = AtomicBool::new(false);
    vault.pass(&model, true, &cancel, &mut |batch_time| {
        serve_writes(&rx, Duration::from_millis(yield_sleep_ms(batch_time)), save);
        cancel.store(writer.is_finished(), Ordering::Relaxed);
    });
    let was_running = cancel.load(Ordering::Relaxed);
    let (mut waits, during) = writer.join().unwrap();
    report("repair during the pass", &mut waits, during);

    assert!(was_running, "the pass ended before the repair");
    assert!(during < alone * 2, "{during:?} against {alone:?}");
}

/// A turn is the time that a write can wait for the pass.
#[test]
#[ignore = "needs downloaded model weights and an optimized build"]
fn measure_the_longest_time_between_two_turns() {
    const TURNS: usize = 20;
    let model = EmbeddingService::new(model_cache_dir(), DEFAULT_MODEL_SHORT_ID).unwrap();
    let texts = [
        ("prose", PROSE.repeat(180)),
        ("numbers", (0..4000).map(|n| format!("{},{}\n", n * 7919, n * 31)).collect()),
        ("japanese", "検索の索引は毎回の保存で更新されます。".repeat(400)),
    ];
    for (name, text) in texts {
        let vault = Vault::new();
        vault.index("file.txt", Some("text"), &text);
        let mut turns = vec![Instant::now()];
        let cancel = AtomicBool::new(false);
        vault.pass(&model, true, &cancel, &mut |_| {
            turns.push(Instant::now());
            cancel.store(turns.len() > TURNS, Ordering::Relaxed);
        });
        let longest = turns.windows(2).map(|turn| turn[1] - turn[0]).max().unwrap();
        println!("{name}: longest {longest:.0?} in {} turns", turns.len() - 1);
    }
}

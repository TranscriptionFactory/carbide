use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::sync::oneshot;

const SHUTDOWN_LIMIT: Duration = Duration::from_secs(3);
const SHUTDOWN_POLL: Duration = Duration::from_millis(20);

struct ActiveRun {
    request_id: Option<String>,
    abort_tx: Option<oneshot::Sender<()>>,
}

impl ActiveRun {
    fn abort(&mut self) {
        if let Some(abort_tx) = self.abort_tx.take() {
            let _ = abort_tx.send(());
        }
    }
}

#[derive(Default)]
struct Runs {
    last_key: u64,
    active: HashMap<u64, ActiveRun>,
}

/// The runs that did not end yet. A stopped run stays until its process is dead,
/// so that a shutdown waits for it.
#[derive(Clone, Default)]
pub struct RunRegistry {
    runs: Arc<Mutex<Runs>>,
}

/// Removes the run when it goes out of scope.
pub struct RegisteredRun {
    registry: RunRegistry,
    key: u64,
}

impl Drop for RegisteredRun {
    fn drop(&mut self) {
        self.registry.lock().active.remove(&self.key);
    }
}

impl RunRegistry {
    fn lock(&self) -> MutexGuard<'_, Runs> {
        self.runs.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn register(&self, request_id: Option<&str>) -> (RegisteredRun, oneshot::Receiver<()>) {
        let (abort_tx, abort_rx) = oneshot::channel();
        let mut runs = self.lock();
        runs.last_key += 1;
        let key = runs.last_key;
        runs.active.insert(
            key,
            ActiveRun {
                request_id: request_id.map(str::to_string),
                abort_tx: Some(abort_tx),
            },
        );
        let run = RegisteredRun {
            registry: self.clone(),
            key,
        };
        (run, abort_rx)
    }

    pub fn abort(&self, request_id: &str) {
        self.lock()
            .active
            .values_mut()
            .filter(|run| run.request_id.as_deref() == Some(request_id))
            .for_each(ActiveRun::abort);
    }

    pub fn active_count(&self) -> usize {
        self.lock().active.len()
    }

    /// Stops each run, also one that registers during the wait.
    pub async fn shutdown(&self) {
        let all_ended = async {
            while self.active_count() > 0 {
                self.lock().active.values_mut().for_each(ActiveRun::abort);
                tokio::time::sleep(SHUTDOWN_POLL).await;
            }
        };
        if tokio::time::timeout(SHUTDOWN_LIMIT, all_ended).await.is_err() {
            log::warn!("{} AI runs did not stop in time", self.active_count());
        }
    }
}

//! Replaces the key store of the system in each test build, so that no test
//! reads or changes the keys of this machine.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use keyring::{Error, Result};

/// A test runtime waits for its blocking calls when it stops, so a store that
/// hangs must answer in the end.
const HANG: Duration = Duration::from_secs(3);

#[derive(Clone)]
pub enum Answer {
    Key(String),
    Fails,
    Hangs,
}

static ANSWERS: LazyLock<Mutex<HashMap<String, Answer>>> = LazyLock::new(Mutex::default);

pub fn answer_with(provider_id: &str, answer: Answer) {
    ANSWERS.lock().unwrap().insert(provider_id.into(), answer);
}

fn stored(provider_id: &str) -> Result<Option<String>> {
    let answer = ANSWERS.lock().unwrap().get(provider_id).cloned();
    match answer {
        Some(Answer::Key(key)) => Ok(Some(key)),
        Some(Answer::Fails) => Err(Error::NoStorageAccess("the store is locked".into())),
        Some(Answer::Hangs) => {
            std::thread::sleep(HANG);
            Ok(None)
        }
        None => Ok(None),
    }
}

pub fn read(provider_id: &str) -> Result<String> {
    stored(provider_id)?.ok_or(Error::NoEntry)
}

pub fn write(provider_id: &str, key: &str) -> Result<()> {
    stored(provider_id)?;
    answer_with(provider_id, Answer::Key(key.into()));
    Ok(())
}

pub fn delete(provider_id: &str) -> Result<()> {
    stored(provider_id)?.ok_or(Error::NoEntry)?;
    ANSWERS.lock().unwrap().remove(provider_id);
    Ok(())
}

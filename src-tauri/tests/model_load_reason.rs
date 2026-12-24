use std::path::PathBuf;
use std::time::{Duration, Instant};

use crate::features::search::model::KeywordOnlyReason;
use crate::features::search::model_slot::{LoadableModel, ModelSlot};
use crate::features::search::service::absent_model_reason;

struct FakeModel;

impl LoadableModel for FakeModel {
    const KIND: &'static str = "fake";

    fn load(_cache_dir: PathBuf, _id: &str) -> Result<Self, String> {
        Err("no network".into())
    }
}

#[test]
fn a_model_that_did_not_load_is_a_failed_model() {
    let slot = ModelSlot::<FakeModel>::default();
    slot.record_failure("a").unwrap();

    assert_eq!(absent_model_reason(&slot, "a"), KeywordOnlyReason::ModelFailed);
}

#[test]
fn a_model_with_no_failure_of_its_own_is_loading() {
    let slot = ModelSlot::<FakeModel>::default();
    assert_eq!(absent_model_reason(&slot, "a"), KeywordOnlyReason::ModelLoading);

    slot.record_failure("other").unwrap();
    assert_eq!(absent_model_reason(&slot, "a"), KeywordOnlyReason::ModelLoading);
}

#[test]
fn a_model_whose_last_load_failed_is_a_failed_model_until_a_load_succeeds() {
    let slot = ModelSlot::<FakeModel>::default();
    let long_ago = Instant::now() - Duration::from_secs(120);
    slot.record_failure_at("a", long_ago).unwrap();

    assert!(!slot.failed_recently("a"), "a new load can start");
    assert_eq!(absent_model_reason(&slot, "a"), KeywordOnlyReason::ModelFailed);
}

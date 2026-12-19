//! Upload and retry rules (CORE-005), driven through the `Scenario` DSL.
//!
//! Run with:
//!   cargo test -p virtue-core --features testing --test upload
#![cfg(feature = "testing")]

mod common;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use common::*;
use hpke::aead::AesGcm256;
use hpke::kdf::HkdfSha256;
use hpke::kem::{Kem, X25519HkdfSha256, XWing};
use hpke::{Deserializable, OpModeR, Serializable, setup_receiver};
use virtue_core::CoreError;
use virtue_core::api::UploadedBatchResponse;
use virtue_core::model::{AnnouncementLevel, BatchRecipient, DeviceAnnouncement, DeviceSettings};
use virtue_core::testing::{MockApiClient, Scenario, TestPlatformHooks};

/// An authenticated scenario with the next screenshot far away, so the only
/// events are the ones a test queues.
fn quiet_scenario() -> Scenario {
    let mut scenario = Scenario::authenticated();
    scenario.with_state_mut(|s| s.screenshot.next_screenshot_at_ms = Some(FAR_FUTURE));
    scenario
}

/// The X25519 base point (u=9), a valid public key.
const X25519_BASE_POINT: &str = "CQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

fn down() -> CoreError {
    CoreError::CommandFailed("server down".into())
}

// ── Nothing is queued without credentials ────────────────────────────────────

// CORE-005: while no device credentials are stored, events are not queued.
#[test]
fn events_are_not_queued_while_no_device_credentials_are_stored() {
    let mut scenario = Scenario::new();
    scenario
        .at_t(T0)
        .queue_upload(dev("ignored"))
        .note_user_stop("test")
        .force_capture_now()
        .flush_batch_now()
        .tick_n(3);

    assert!(queued_events(&scenario).is_empty());
    let status = scenario.status();
    assert_eq!(status.pending_batch_count, 0);
    let api = scenario.api.state();
    assert!(api.batch_uploads.is_empty());
}

// ── Retries with exponential backoff, kept in the state object ───────────────

/// Drives `attempts` failed upload attempts, each at the moment the previous
/// backoff ended, checking via `count` that nothing is retried a moment
/// before. Returns how long each failure's backoff was.
fn backoff_delays(
    scenario: &mut Scenario,
    attempts: usize,
    count: impl Fn(&Scenario) -> usize,
    retry_at: impl Fn(&Scenario) -> i64,
) -> Vec<i64> {
    let mut delays = Vec::new();
    let mut now = T0;
    for attempt in 1..=attempts {
        scenario.at_t(now).tick();
        assert_eq!(
            count(scenario),
            attempt,
            "attempt {attempt} should have been made"
        );

        let retry = retry_at(scenario);
        delays.push(retry - now);
        scenario.at_t(retry - 1).tick();
        assert_eq!(
            count(scenario),
            attempt,
            "attempt {attempt} must not be retried before its backoff ends"
        );
        now = retry;
    }
    scenario.at_t(now);
    delays
}

fn assert_delays_grow(delays: &[i64]) {
    assert!(delays[0] > 0);
    for pair in delays.windows(2) {
        // Each wait doubles, give or take a few hundred ms of jitter.
        assert!(
            pair[1] >= 2 * pair[0] - 500,
            "backoff should grow exponentially: {delays:?}"
        );
    }
}

// CORE-005: a failed batch upload is kept in state and retried with exponential backoff.
#[test]
fn batch_uploads_are_retried_with_exponential_backoff() {
    let mut scenario = quiet_scenario();
    for _ in 0..3 {
        scenario.api.program_batch(Err(down()));
    }
    scenario.queue_upload(dev("retry me"));

    let delays = backoff_delays(
        &mut scenario,
        3,
        |s| s.api.state().batch_uploads.len(),
        |s| s.state().upload.batch_backoff.next_attempt_at_ms,
    );
    assert_delays_grow(&delays);
    assert_eq!(scenario.state().upload.pending_batch_events.len(), 1);

    scenario.tick();
    assert_eq!(scenario.api.state().batch_uploads.len(), 4);
    assert!(scenario.state().upload.pending_batch_events.is_empty());
}

// CORE-005: the retry backoff is stored in the state object, so a restart does not retry early.
#[test]
fn a_restart_does_not_retry_before_the_stored_backoff_ends() {
    let mut first = quiet_scenario();
    first.api.program_batch(Err(down()));
    first.queue_upload(dev("retry me")).flush_batch_now();
    first.at_t(T0).tick();
    let retry_at = first.state().upload.batch_backoff.next_attempt_at_ms;
    assert!(retry_at > T0 + 500);

    let mut second =
        Scenario::authenticated_with_state_dir_at(first.state_dir_path().to_path_buf(), T0 + 500);
    second.tick();
    assert!(
        second.api.state().batch_uploads.is_empty(),
        "still backing off"
    );
    assert_eq!(second.state().upload.pending_batch_events.len(), 1);

    second.at_t(retry_at).tick();
    assert_eq!(second.api.state().batch_uploads.len(), 1);
}

// CORE-005: a batch that cannot be built backs off rather than being retried at once.
#[test]
fn a_batch_that_cannot_be_built_backs_off_like_a_failed_upload() {
    let mut scenario = quiet_scenario();
    scenario.with_state_mut(|s| {
        // A recipient key that is not valid base64 makes the batch unbuildable.
        s.upload.settings.as_mut().unwrap().wrapping_keys[0].pub_key_base64 = "not base64!".into();
    });
    // The server still has the bad key, so refreshing the settings keeps it.
    scenario.api.state().default_device_settings.wrapping_keys[0].pub_key_base64 =
        "not base64!".into();
    scenario.queue_upload(dev("cannot be batched"));

    let build_errors = |s: &mut Scenario| {
        s.status()
            .recent_errors
            .iter()
            .filter(|e| e.context == "batch_upload")
            .count()
    };

    scenario.at_t(T0).tick();
    assert_eq!(build_errors(&mut scenario), 1);
    let retry_at = scenario.state().upload.batch_backoff.next_attempt_at_ms;
    assert!(retry_at > T0, "must not be due again at once");
    assert_eq!(scenario.state().next_wakeup_at_ms, retry_at);

    // Inside the backoff nothing is attempted.
    scenario.at_t(retry_at - 1).tick();
    assert_eq!(build_errors(&mut scenario), 1);

    // Once it ends the build is attempted again, and again backs off for longer.
    scenario.at_t(retry_at).tick();
    assert_eq!(build_errors(&mut scenario), 2);
    let second_retry = scenario.state().upload.batch_backoff.next_attempt_at_ms;
    assert!(second_retry - retry_at >= 2 * (retry_at - T0) - 500);

    // Nothing reached the API, and a fixed key lets the batch through.
    assert!(scenario.api.state().batch_uploads.is_empty());
    scenario.with_state_mut(|s| {
        s.upload.settings.as_mut().unwrap().wrapping_keys[0].pub_key_base64 =
            X25519_BASE_POINT.into();
    });
    scenario.api.state().default_device_settings.wrapping_keys[0].pub_key_base64 =
        X25519_BASE_POINT.into();
    scenario.at_t(second_retry).tick();
    assert_eq!(scenario.api.state().batch_uploads.len(), 1);
}

// ── Access keys ──────────────────────────────────────────────────────────────

/// Opens an `enc || ciphertext` access key with the suite `K` (BATCH-005).
fn open_access_key<K: Kem>(private_key: &K::PrivateKey, wrapped: &str, enc_len: usize) -> Vec<u8> {
    let envelope = B64.decode(wrapped).expect("standard padded base64");
    let enc = K::EncappedKey::from_bytes(&envelope[..enc_len]).expect("encapsulated key");
    setup_receiver::<AesGcm256, HkdfSha256, K>(&OpModeR::Base, private_key, &enc, b"")
        .expect("receiver setup")
        .open(&envelope[enc_len..], b"")
        .expect("the access key opens")
}

/// A restart configuration under which the settings fetch on startup fails, so
/// the saved ones stay.
fn no_settings(_: &TestPlatformHooks, api: &MockApiClient) {
    api.program_get_device_settings(Err(down()));
}

/// `(user_id, decoded length)` of each access key in the only batch uploaded.
fn access_key_sizes(scenario: &Scenario) -> Vec<(String, usize)> {
    let api = scenario.api.state();
    assert_eq!(api.batch_uploads.len(), 1);
    api.batch_uploads[0]
        .batch
        .access_keys
        .iter()
        .map(|key| {
            let wrapped = B64.decode(&key.hpke_key_base64).expect("base64");
            (key.user_id.clone(), wrapped.len())
        })
        .collect()
}

fn xwing_recipient(user_id: &str, xwing_pub_key_base64: String) -> BatchRecipient {
    BatchRecipient {
        user_id: user_id.into(),
        pub_key_base64: X25519_BASE_POINT.into(),
        xwing_pub_key_base64: Some(xwing_pub_key_base64),
    }
}

// CORE-005, BATCH-005: each recipient gets the batch key wrapped with X-Wing
// when they have an X-Wing key, and with X25519 otherwise.
#[test]
fn each_recipient_gets_the_batch_key_in_the_suite_of_their_keys() {
    let (_, owner_x25519_pub) = X25519HkdfSha256::gen_keypair();
    let (owner_xwing, owner_xwing_pub) = XWing::gen_keypair();
    let (partner_x25519, partner_x25519_pub) = X25519HkdfSha256::gen_keypair();

    let mut scenario = quiet_scenario();
    scenario.with_state_mut(|s| {
        s.upload.settings.as_mut().unwrap().wrapping_keys = vec![
            BatchRecipient {
                user_id: "owner".into(),
                pub_key_base64: B64.encode(owner_x25519_pub.to_bytes()),
                xwing_pub_key_base64: Some(B64.encode(owner_xwing_pub.to_bytes())),
            },
            BatchRecipient {
                user_id: "partner".into(),
                pub_key_base64: B64.encode(partner_x25519_pub.to_bytes()),
                xwing_pub_key_base64: None,
            },
        ];
    });
    scenario.queue_upload(dev("shared")).flush_batch_now();
    scenario.at_t(T0).tick();

    assert_eq!(
        access_key_sizes(&scenario),
        [("owner".to_string(), 1168), ("partner".to_string(), 80)]
    );
    let api = scenario.api.state();
    let batch = &api.batch_uploads[0].batch;
    let owner_key =
        open_access_key::<XWing>(&owner_xwing, &batch.access_keys[0].hpke_key_base64, 1120);
    let partner_key = open_access_key::<X25519HkdfSha256>(
        &partner_x25519,
        &batch.access_keys[1].hpke_key_base64,
        32,
    );
    assert_eq!(owner_key, partner_key);
    Aes256Gcm::new_from_slice(&owner_key)
        .expect("32-byte batch key")
        .decrypt(Nonce::from_slice(&batch.bytes[..12]), &batch.bytes[12..])
        .expect("the batch key opens the batch");
}

// CORE-005: a recipient's X-Wing key is saved with the settings, so a batch
// built after a restart without the server still uses it.
#[test]
fn a_saved_xwing_key_is_used_after_a_restart() {
    let (_, xwing_pub) = XWing::gen_keypair();
    let recipient = xwing_recipient("owner", B64.encode(xwing_pub.to_bytes()));

    let first = Scenario::authenticated();
    let second = Scenario::authenticated_with_state_dir_configured(
        first.state_dir_path().to_path_buf(),
        T0,
        |_, api| api.state().default_device_settings.wrapping_keys = vec![recipient],
    );
    let mut third = Scenario::authenticated_with_state_dir_configured(
        second.state_dir_path().to_path_buf(),
        T0,
        no_settings,
    );
    third.queue_upload(dev("later")).flush_batch_now();
    third.at_t(T0).tick();

    assert_eq!(access_key_sizes(&third), [("owner".to_string(), 1168)]);
}

// CORE-016: recipients saved without an `xwing_pub_key`, as by clients that
// predate it, load and are treated as having none.
#[test]
fn recipients_saved_by_an_older_client_load_and_get_x25519() {
    let first = Scenario::authenticated();
    let old_state = serde_json::json!({
        "version": 1,
        "auth": {
            "device_credentials": {"device_id": "d", "refresh_token": "r"},
            "account_email": "old@example.org",
        },
        "screenshot": {"enabled": true, "next_screenshot_at_ms": FAR_FUTURE},
        "upload": {
            "device_credentials": {"device_id": "d", "refresh_token": "r"},
            "settings": {
                "device_id": "d",
                "name": "old device",
                "platform": "linux",
                "wrapping_keys": [{"user_id": "old-owner", "pub_key_base64": X25519_BASE_POINT}],
                "hash_base_url": null,
            },
            "pending_batch_events": [{"ts": T0, "risk": 0.0, "encoded": [1, 2, 3]}],
        },
    });
    std::fs::write(
        first.state_dir_path().join("event_state.json"),
        old_state.to_string(),
    )
    .expect("write the old state file");

    let mut second = Scenario::authenticated_with_state_dir_configured(
        first.state_dir_path().to_path_buf(),
        T0,
        no_settings,
    );
    second.flush_batch_now();
    second.at_t(T0).tick();

    assert_eq!(access_key_sizes(&second), [("old-owner".to_string(), 80)]);
}

// CORE-005, CORE-016: a state file written before 0.1.11, with its hash chain fields,
// loads, uploads its queued events in order and does not write those fields again.
#[test]
fn a_state_file_from_before_0_2_uploads_its_queued_events_and_drops_the_hash_fields() {
    let first = Scenario::authenticated();
    let old_state = serde_json::json!({
        "version": 2,
        "auth": {
            "device_credentials": {"device_id": "d", "refresh_token": "r"},
            "account_email": "old@example.org",
        },
        "screenshot": {"enabled": true, "next_screenshot_at_ms": FAR_FUTURE},
        "upload": {
            "device_credentials": {"device_id": "d", "refresh_token": "r"},
            "settings": {
                "device_id": "d",
                "name": "old device",
                "platform": "linux",
                "wrapping_keys": [{"user_id": "owner", "pub_key_base64": X25519_BASE_POINT}],
                "hash_base_url": "https://hash.example.org",
            },
            "pending_batch_events": [
                {"ts": T0 - 2_000, "risk": 0.0, "encoded": [1, 2, 3], "seq": 4}
            ],
            "pending_hash_events": [
                {"ts": T0 - 1_000, "risk": 0.0, "type": "dev", "data": {"title": "not hashed yet"}}
            ],
            "next_hash_seq": 4,
            "unconfirmed_through_seq": 4,
            "hash_backoff": {"next_attempt_at_ms": 5, "current_backoff_ms": 2_000},
            "hash_token_cache": ["token", 123],
        },
    });
    std::fs::write(
        first.state_dir_path().join("event_state.json"),
        old_state.to_string(),
    )
    .expect("write the old state file");

    let mut second = Scenario::authenticated_with_state_dir_configured(
        first.state_dir_path().to_path_buf(),
        T0,
        no_settings,
    );
    second.flush_batch_now();
    second.at_t(T0).tick();

    let api = second.api.state();
    assert_eq!(api.batch_uploads.len(), 1);
    assert_eq!(api.batch_uploads[0].batch.total_count, 2);
    drop(api);
    assert!(second.state().upload.pending_batch_events.is_empty());
    // The file is encrypted (CORE-034), so read it back through the core.
    let saved = virtue_core::read_state::<serde_json::Value>(
        &second.state_dir_path().join("event_state.json"),
    )
    .to_string();
    assert!(
        saved.contains("pending_batch_events"),
        "the state file was read"
    );
    for field in [
        "next_hash_seq",
        "hash_backoff",
        "hash_token_cache",
        "unconfirmed_through_seq",
    ] {
        assert!(!saved.contains(field), "{field} was written again");
    }
}

// CORE-005, BATCH-005: an X-Wing key that can't be used holds the batch back,
// like a bad `pub_key`. The batch is never wrapped with X25519 instead.
#[test]
fn an_unusable_xwing_key_holds_the_batch_instead_of_falling_back() {
    let (_, xwing_pub) = XWing::gen_keypair();
    let good = xwing_pub.to_bytes().to_vec();
    let cases = [
        ("empty", String::new()),
        ("not base64", "not base64!".to_string()),
        ("an X25519 key", X25519_BASE_POINT.to_string()),
        ("one byte short", B64.encode(&good[..1215])),
        (
            "one byte long",
            B64.encode([good.as_slice(), &[0]].concat()),
        ),
        ("not an ML-KEM key", B64.encode([0xff_u8; 1216])),
    ];

    for (name, bad) in cases {
        let mut scenario = quiet_scenario();
        // The server still has the bad key, so refreshing the settings keeps it.
        scenario.api.state().default_device_settings.wrapping_keys =
            vec![xwing_recipient("owner", bad.clone())];
        scenario.with_state_mut(|s| {
            s.upload.settings.as_mut().unwrap().wrapping_keys = vec![xwing_recipient("owner", bad)];
        });
        scenario.queue_upload(dev("held")).flush_batch_now();
        scenario.at_t(T0).tick();

        assert!(scenario.api.state().batch_uploads.is_empty(), "{name}");
        let state = scenario.state();
        assert_eq!(state.upload.pending_batch_events.len(), 1, "{name}");
        assert!(state.upload.batch_backoff.next_attempt_at_ms > T0, "{name}");

        // The server gets a usable key. The device fetches it when the next
        // attempt to build the batch fails, and the one after that goes through.
        scenario.api.state().default_device_settings.wrapping_keys =
            vec![xwing_recipient("owner", B64.encode(&good))];
        scenario
            .at_t(T0 + 2 * 60 * 60 * 1_000)
            .queue_upload(dev("later"))
            .flush_batch_now()
            .tick()
            .advance(60_000)
            .tick();
        assert_eq!(
            access_key_sizes(&scenario),
            [("owner".to_string(), 1168)],
            "{name}"
        );
    }
}

// ── The screen lock gate ─────────────────────────────────────────────────────

// CORE-005: a batch is not uploaded while locked unless forced by a heartbeat or flush_batch_now.
#[test]
fn a_locked_screen_holds_the_batch_unless_a_heartbeat_or_flush_forces_it() {
    struct Case {
        name: &'static str,
        act: fn(&mut Scenario),
        uploads_while_locked: usize,
    }
    let cases = [
        Case {
            name: "a due batch waits while the screen is locked",
            act: |s| {
                s.at_t(T0 + 70_000);
            },
            uploads_while_locked: 0,
        },
        Case {
            name: "flush_batch_now uploads while the screen is locked",
            act: |s| {
                s.at_t(T0 + 2_000).flush_batch_now();
            },
            uploads_while_locked: 1,
        },
        Case {
            name: "a heartbeat uploads while the screen is locked",
            act: |s| {
                s.with_state_mut(|st| st.heartbeat.last_heartbeat_ms = T0 - DAY_MS + 1_000);
                s.at_t(T0 + 2_000);
            },
            uploads_while_locked: 1,
        },
        Case {
            name: "an event over 90% forces the batch but not past the lock",
            act: |s| {
                s.at_t(T0 + 2_000)
                    .queue_upload(dev_with_risk("alert", 0.95));
            },
            uploads_while_locked: 0,
        },
    ];

    for case in &cases {
        let mut scenario = quiet_scenario();
        scenario.with_state_mut(|s| s.upload.last_batch_at_ms = Some(T0));
        scenario.queue_upload(dev("waiting for the batch"));
        scenario.at_t(T0 + 1_000).tick();
        assert_eq!(scenario.state().upload.pending_batch_events.len(), 1);
        assert!(scenario.api.state().batch_uploads.is_empty());

        scenario.platform.set_locked_or_screensaver(true);
        (case.act)(&mut scenario);
        scenario.tick();
        assert_eq!(
            scenario.api.state().batch_uploads.len(),
            case.uploads_while_locked,
            "{}",
            case.name
        );

        // Held, not lost: unlocking lets it through.
        scenario.platform.set_locked_or_screensaver(false);
        let later = scenario.clock.now_ms() + 1_000;
        scenario.at_t(later).tick();
        assert!(
            !scenario.api.state().batch_uploads.is_empty(),
            "{}: the batch should upload once unlocked",
            case.name
        );
    }
}

// ── Risk forcing and the event counts ────────────────────────────────────────

// CORE-005: a risk of 90% or more, rounded to a whole percent, forces the next batch.
#[test]
fn an_event_at_ninety_percent_rounded_forces_the_batch_without_waiting_for_the_interval() {
    for (risk, forced) in [
        (0.5, false),
        (0.8949, false),
        (0.8951, true),
        (0.9, true),
        (1.0, true),
    ] {
        let mut scenario = quiet_scenario();
        scenario.with_state_mut(|s| s.upload.last_batch_at_ms = Some(T0));
        scenario.queue_upload(dev_with_risk("risky", risk));
        scenario.at_t(T0 + 1_000).tick();

        assert_eq!(
            scenario.api.state().batch_uploads.len(),
            usize::from(forced),
            "risk {risk}"
        );
    }
}

// CORE-005: a heartbeat forces the next batch without waiting for the interval.
#[test]
fn a_heartbeat_forces_the_batch_without_waiting_for_the_interval() {
    let mut scenario = quiet_scenario();
    scenario.with_state_mut(|s| {
        s.upload.last_batch_at_ms = Some(T0);
        s.heartbeat.last_heartbeat_ms = T0 - DAY_MS + 500;
    });
    scenario.at_t(T0 + 1_000).tick();

    assert_eq!(
        queued_count(&scenario, "heartbeat"),
        0,
        "uploaded, not waiting"
    );
    assert_eq!(scenario.api.state().batch_uploads.len(), 1);
}

// CORE-005: events count as high from 70% and medium from 40% to below 70%, by rounded percentage.
#[test]
fn batch_event_counts_use_the_rounded_percentage_bands() {
    let mut scenario = quiet_scenario();
    // 39%: neither. 40%, 69%: medium. 70% (rounded up from 69.51), 70%, 89%, 90%: high.
    for (i, risk) in [0.3949, 0.4, 0.6949, 0.6951, 0.7, 0.8949, 0.9]
        .into_iter()
        .enumerate()
    {
        scenario.queue_upload(dev_with_risk(&format!("risk {i}"), risk));
    }
    scenario.at_t(T0).flush_batch_now().tick();

    let api = scenario.api.state();
    assert_eq!(api.batch_uploads.len(), 1);
    let batch = &api.batch_uploads[0].batch;
    assert_eq!(batch.total_count, 7);
    assert_eq!(batch.medium_risk_count, 2);
    assert_eq!(batch.high_risk_count, 4);
}

// ── What a batch holds ───────────────────────────────────────────────────────

// CORE-005, BATCH-002: a batch holds at most 200 events, oldest first, and the
// rest go in the next one.
#[test]
fn a_batch_holds_at_most_200_events_and_the_rest_go_in_the_next_one() {
    let mut scenario = quiet_scenario();
    for i in 0..250 {
        scenario.queue_upload(dev(&format!("event {i:03}")));
    }

    scenario.at_t(T0).tick();
    {
        let api = scenario.api.state();
        assert_eq!(api.batch_uploads.len(), 1);
        assert_eq!(api.batch_uploads[0].batch.total_count, 200);
    }
    let titles: Vec<String> = queued_events(&scenario)
        .into_iter()
        .filter_map(|e| e.title)
        .collect();
    let expected: Vec<String> = (200..250).map(|i| format!("event {i:03}")).collect();
    assert_eq!(titles, expected, "the oldest 200 went first, in order");

    scenario.flush_batch_now().advance(1).tick();
    let api = scenario.api.state();
    assert_eq!(api.batch_uploads.len(), 2);
    assert_eq!(api.batch_uploads[1].batch.total_count, 50);
}

// ── A lost batch response (API-038) ──────────────────────────────────────────

fn timed_out() -> CoreError {
    CoreError::CommandFailed("timed out reading the response".into())
}

/// Ticks at each wakeup until `done` holds, at most `limit` times.
fn tick_until(scenario: &mut Scenario, limit: usize, done: impl Fn(&Scenario) -> bool) {
    for _ in 0..limit {
        if done(scenario) {
            return;
        }
        let next = scenario.state().next_wakeup_at_ms;
        scenario.at_t(next).tick();
    }
    assert!(done(scenario), "condition not reached in {limit} ticks");
}

// API-038: a batch whose response was lost is uploaded again, and nothing
// stops events queued meanwhile from going with it.
#[test]
fn a_batch_whose_response_was_lost_is_uploaded_again() {
    let mut scenario = quiet_scenario();
    scenario.api.program_batch(Err(timed_out()));
    scenario
        .queue_upload(dev("one"))
        .queue_upload(dev("two"))
        .flush_batch_now();
    scenario.at_t(T0).tick();
    assert_eq!(scenario.api.state().batch_uploads.len(), 1);
    assert_eq!(scenario.state().upload.pending_batch_events.len(), 2);

    scenario.queue_upload(dev("three"));
    tick_until(&mut scenario, 10, |s| {
        s.api.state().batch_uploads.len() == 2
    });
    assert_eq!(scenario.api.state().batch_uploads[1].batch.total_count, 3);
    assert!(scenario.state().upload.pending_batch_events.is_empty());
}

// CORE-005: rejections and timeouts are retried like any failure and keep the events.
#[test]
fn failed_batch_uploads_keep_their_events_until_one_lands() {
    let mut scenario = quiet_scenario();
    let rejections = [
        CoreError::http_status(409, "conflict"),
        CoreError::http_status(429, "slow down"),
        CoreError::http_status(400, "bad"),
        timed_out(),
        down(),
    ];
    for err in rejections {
        scenario.api.program_batch(Err(err));
    }
    scenario.queue_upload(dev("first")).flush_batch_now();
    scenario.at_t(T0).tick();

    for i in 0..5 {
        scenario.queue_upload(dev(&format!("later {i}")));
        let next = scenario.state().next_wakeup_at_ms;
        scenario.at_t(next).tick();
    }
    tick_until(&mut scenario, 10, |s| {
        s.state().upload.pending_batch_events.is_empty()
    });
    let api = scenario.api.state();
    assert_eq!(api.batch_uploads.len(), 6);
    assert_eq!(api.batch_uploads[5].batch.total_count, 6);
}

// ── Device settings ───────────────────────────────────────

fn settings_with(flags: &[&str], recipients: usize) -> DeviceSettings {
    DeviceSettings {
        device_id: "scenario-device".into(),
        name: "refreshed device".into(),
        platform: "test-platform".into(),
        wrapping_keys: (0..recipients)
            .map(|i| BatchRecipient {
                user_id: format!("user-{i}"),
                pub_key_base64: X25519_BASE_POINT.into(),
                xwing_pub_key_base64: None,
            })
            .collect(),
        feature_flags: flags.iter().map(|f| f.to_string()).collect(),
        announcement: None,
        dns_filter_domain: None,
        owner_email_verified: None,
    }
}

// CORE-005: device settings are refreshed on startup, with their feature flags saved to state.
#[test]
fn settings_and_feature_flags_are_fetched_on_startup_and_saved() {
    let first = Scenario::authenticated();
    assert_eq!(first.api.state().get_device_settings_calls.len(), 1);
    assert!(first.state().upload.settings.is_some());

    let second = Scenario::authenticated_with_state_dir_configured(
        first.state_dir_path().to_path_buf(),
        T0,
        |_, api| api.state().default_device_settings.feature_flags = vec!["beta".into()],
    );
    for (name, settings) in [
        ("in memory", second.state().upload.settings),
        ("on disk", persisted(&second).upload.settings),
    ] {
        let settings = settings.expect("settings saved");
        assert!(settings.has_feature_flag("beta"), "{name}");
        assert!(!settings.has_feature_flag("other"), "{name}");
    }
}

// CORE-005, CORE-010: the announcement in the device settings is saved and shown in status.
#[test]
fn the_announcement_is_saved_from_settings_and_shown_in_status() {
    let announcement = DeviceAnnouncement {
        message: "Update by hand".into(),
        url: Some("https://virtueinitiative.org/download".into()),
        level: AnnouncementLevel::Urgent,
    };
    let first = Scenario::authenticated();
    let expected = announcement.clone();
    let mut second = Scenario::authenticated_with_state_dir_configured(
        first.state_dir_path().to_path_buf(),
        T0,
        move |_, api| api.state().default_device_settings.announcement = Some(expected.clone()),
    );
    assert_eq!(second.status().announcement, Some(announcement.clone()));
    assert_eq!(
        persisted(&second)
            .upload
            .settings
            .and_then(|s| s.announcement),
        Some(announcement)
    );
}

// CORE-005: device settings are refreshed on batch upload and saved.
#[test]
fn a_batch_upload_refreshes_the_saved_settings() {
    let mut scenario = quiet_scenario();
    scenario.api.program_batch(Ok(UploadedBatchResponse {
        id: "batch-1".into(),
        settings: settings_with(&["gamma"], 2),
    }));
    scenario.queue_upload(dev("batch me"));
    scenario.at_t(T0).tick();

    let state = scenario.state();
    let settings = state.upload.settings.expect("settings kept");
    assert!(settings.has_feature_flag("gamma"));
    assert_eq!(scenario.status().partner_count, Some(1));
}

// CORE-005: every feature flag is off until settings have been fetched.
#[test]
fn feature_flags_are_off_until_settings_have_been_fetched() {
    let mut first = quiet_scenario();
    // The settings are not known yet, as on an install that has never fetched them.
    first.with_state_mut(|s| s.upload.settings = None);
    first.at_t(T0).tick();

    let mut second = Scenario::authenticated_with_state_dir_configured(
        first.state_dir_path().to_path_buf(),
        T0 + 1_000,
        |_, api| api.program_get_device_settings(Err(down())),
    );
    let settings = second.state().upload.settings;
    assert!(settings.is_none());
    assert!(!settings.is_some_and(|s| s.has_feature_flag("beta")));
    assert_eq!(second.status().partner_count, None);
}

// ── The backoff schedule ─────────────────────────────────────────────────────

/// A time that is not a multiple of 250 ms, so the backoff's jitter is not zero.
const UNEVEN: i64 = T0 + 123;

// CORE-005: the wait starts at 1 second, doubles up to 20 minutes, and gets under
// 250 ms of jitter.
#[test]
fn the_backoff_doubles_from_one_second_to_twenty_minutes() {
    let mut scenario = quiet_scenario();
    scenario.queue_upload(dev("retry me"));

    let mut now = UNEVEN;
    for attempt in 0..14 {
        scenario.api.program_batch(Err(down()));
        scenario.at_t(now).tick();
        let retry = scenario.state().upload.batch_backoff.next_attempt_at_ms;
        let nominal = (1_000_i64 << attempt).min(20 * 60 * 1_000);
        assert!(
            (nominal..nominal + 250).contains(&(retry - now)),
            "attempt {attempt} waits {} ms",
            retry - now
        );
        now = retry;
    }
}

// CORE-005: after a success the next wait starts from 1 second again.
#[test]
fn a_success_starts_the_backoff_over() {
    let mut scenario = quiet_scenario();
    scenario.api.program_batch(Err(down()));
    scenario.api.program_batch(Err(down()));
    scenario.queue_upload(dev("one"));
    scenario.at_t(T0).tick();
    for _ in 0..2 {
        let retry = scenario.state().upload.batch_backoff.next_attempt_at_ms;
        scenario.at_t(retry).tick();
    }
    assert!(scenario.state().upload.pending_batch_events.is_empty());

    scenario.api.program_batch(Err(down()));
    scenario.queue_upload(dev("two")).flush_batch_now();
    scenario.advance(1_000).tick();
    let wait = scenario.state().upload.batch_backoff.next_attempt_at_ms - scenario.clock.now_ms();
    assert!((1_000..1_250).contains(&wait), "waits {wait} ms");
}

// CORE-013: flush_batch_now does not wait out a retry backoff.
#[test]
fn a_flush_retries_a_failed_batch_before_its_backoff_ends() {
    let mut scenario = quiet_scenario();
    scenario.api.program_batch(Err(down()));
    scenario.queue_upload(dev("one")).flush_batch_now();
    scenario.at_t(T0).tick();
    assert_eq!(scenario.api.state().batch_uploads.len(), 1);

    scenario.flush_batch_now().advance(1).tick();
    assert_eq!(scenario.api.state().batch_uploads.len(), 2);
}

// CORE-020: a batch with nobody to encrypt it to is not work a timer can progress.
#[test]
fn a_batch_without_recipients_does_not_pull_the_wakeup_earlier() {
    let mut scenario = quiet_scenario();
    scenario
        .api
        .state()
        .default_device_settings
        .wrapping_keys
        .clear();
    scenario.with_state_mut(|s| s.upload.settings.as_mut().unwrap().wrapping_keys.clear());
    scenario.queue_upload(dev("held")).flush_batch_now();
    scenario.at_t(T0).tick();

    let state = scenario.state();
    assert_eq!(state.upload.pending_batch_events.len(), 1);
    assert!(state.next_wakeup_at_ms > T0 + 1_000);
}

// ── The first batches after a login ──────────────────────────────────────────

/// A freshly logged in scenario with no screenshots coming.
fn logged_in() -> Scenario {
    let mut scenario = Scenario::new();
    scenario.at_t(T0);
    scenario
        .login("new@example.org", "password", None)
        .expect("login");
    scenario.with_state_mut(|s| s.screenshot.next_screenshot_at_ms = Some(FAR_FUTURE));
    scenario
}

/// Queues one event a second later, ticks, and returns the batch attempts so far.
fn queue_and_tick(scenario: &mut Scenario) -> usize {
    scenario.queue_upload(dev("event"));
    scenario.advance(1_000).tick();
    scenario.api.state().batch_uploads.len()
}

// CORE-005: the first 3 batches after a login do not wait for the batch interval.
#[test]
fn only_the_first_three_batches_after_a_login_skip_the_interval() {
    let mut scenario = logged_in();
    let attempts: Vec<usize> = (0..4).map(|_| queue_and_tick(&mut scenario)).collect();
    assert_eq!(attempts, [1, 2, 3, 3]);
}

//! Sign-outs the server has not been told about yet (CORE-039).

use serde::{Deserialize, Serialize};

use crate::api::ApiTransport;
use crate::error::{CoreError, ErrorCode};
use crate::logging::log_warning;
use crate::model::DeviceCredentials;
use crate::module::upload::{
    self, BatchOutcome, PendingBatchEvent, RetryBackoff, UploadState, commit_batch, execute_batch,
    plan_batch,
};

/// How many batches one try uploads before it lets the loop go on, so a long
/// queue cannot hold up a request.
const MAX_BATCHES_PER_TRY: usize = 3;
/// Tries in a row the server refused the events before the logout goes alone.
const MAX_REFUSED_UPLOADS: u32 = 20;
/// Failed tries in a row before the server is taken to be gone.
const MAX_FAILED_TRIES: u32 = 2_000;

/// A session that has ended on this device but not yet on the server. Kept
/// apart from `auth` and `upload`, so nothing takes the device for signed in.
#[derive(Serialize, Deserialize, Clone)]
pub struct UnsentSignOut {
    pub credentials: DeviceCredentials,
    #[serde(default)]
    pub events: Vec<PendingBatchEvent>,
    #[serde(default)]
    pub backoff: RetryBackoff,
    #[serde(default)]
    failed_tries: u32,
    #[serde(default)]
    refused_uploads: u32,
}

enum Try {
    /// Nothing is left to send, or nothing more can be.
    Finished,
    MoreEvents,
    Failed,
}

enum EventsTry {
    AllSent,
    MoreEvents,
    SessionEnded,
    Unreachable,
    Refused,
}

impl UnsentSignOut {
    pub fn new(credentials: DeviceCredentials, events: Vec<PendingBatchEvent>) -> Self {
        Self {
            credentials,
            events,
            backoff: RetryBackoff::default(),
            failed_tries: 0,
            refused_uploads: 0,
        }
    }

    /// Whether this is the device `credentials` belong to. Ids are only
    /// comparable within one server.
    fn is_device(&self, credentials: &DeviceCredentials) -> bool {
        self.credentials.device_id == credentials.device_id
            && self.credentials.api_base_url() == credentials.api_base_url()
    }

    fn try_send<A: ApiTransport>(&mut self, api: &A, now_ms: i64) -> Try {
        match self.try_send_events(api, now_ms) {
            EventsTry::AllSent => {}
            EventsTry::MoreEvents => return Try::MoreEvents,
            EventsTry::SessionEnded => return Try::Finished,
            EventsTry::Unreachable => return Try::Failed,
            EventsTry::Refused => {
                self.refused_uploads += 1;
                if self.refused_uploads < MAX_REFUSED_UPLOADS {
                    return Try::Failed;
                }
                tracing::warn!("signing out without the events the server keeps refusing");
            }
        }
        match api.logout(
            self.credentials.api_base_url(),
            &self.credentials.refresh_token,
        ) {
            Ok(()) => Try::Finished,
            Err(err) if err.ends_session() => Try::Finished,
            Err(err) => {
                log_warning("the server was not told about a sign-out", Some(&err));
                Try::Failed
            }
        }
    }

    #[allow(clippy::field_reassign_with_default)] // It has a private field.
    fn try_send_events<A: ApiTransport>(&mut self, api: &A, now_ms: i64) -> EventsTry {
        if self.events.is_empty() {
            return EventsTry::AllSent;
        }
        let settings = match api.get_device_settings(
            self.credentials.api_base_url(),
            &self.credentials.refresh_token,
        ) {
            Ok(device) => device.settings,
            Err(err) => {
                log_warning("the events before a sign-out were not sent", Some(&err));
                return match err {
                    err if err.ends_session() => EventsTry::SessionEnded,
                    err if is_unreachable(&err) => EventsTry::Unreachable,
                    _ => EventsTry::Refused,
                };
            }
        };

        let mut upload = UploadState::default();
        upload.device_credentials = Some(self.credentials.clone());
        upload.settings = Some(settings);
        upload.pending_batch_events = std::mem::take(&mut self.events);
        // Neither the batch interval nor a locked screen holds these back.
        upload::request_immediate_flush(&mut upload, now_ms);
        let mut result = EventsTry::MoreEvents;
        for _ in 0..MAX_BATCHES_PER_TRY {
            // No plan while events wait means there is nobody to encrypt for.
            let outcome = plan_batch(&upload, now_ms, 0, true).map(|plan| execute_batch(plan, api));
            let uploaded = matches!(outcome, Some(BatchOutcome::Uploaded { .. }));
            if outcome.is_some_and(|outcome| commit_batch(&mut upload, outcome, now_ms)) {
                result = EventsTry::SessionEnded;
                break;
            }
            if !uploaded {
                result = EventsTry::Refused;
                break;
            }
            self.refused_uploads = 0;
            self.failed_tries = 0;
            if upload.pending_batch_events.is_empty() {
                result = EventsTry::AllSent;
                break;
            }
        }
        self.events = upload.pending_batch_events;
        result
    }
}

fn is_unreachable(err: &CoreError) -> bool {
    err.code() == ErrorCode::CannotReachServer.as_str()
}

/// After a login as `credentials`: takes out the sign-out of that same device,
/// whose old session the server ended when it restored the device, and returns
/// its events for the new session to send.
pub fn take_events_of(
    sign_outs: &mut Vec<UnsentSignOut>,
    credentials: &DeviceCredentials,
) -> Vec<PendingBatchEvent> {
    let mut events = Vec::new();
    sign_outs.retain_mut(|entry| {
        let same = entry.is_device(credentials);
        if same {
            events.append(&mut entry.events);
        }
        !same
    });
    events
}

/// Tries each sign-out whose retry is due. `now` is read again after each try,
/// because a try can wait on the network for a while.
pub fn send_due<A: ApiTransport>(
    sign_outs: &mut Vec<UnsentSignOut>,
    api: &A,
    now: impl Fn() -> i64,
) {
    sign_outs.retain_mut(|entry| {
        let now_ms = now();
        if !entry.backoff.ready(now_ms) {
            return true;
        }
        match entry.try_send(api, now_ms) {
            Try::Finished => false,
            Try::MoreEvents => {
                entry.backoff.record_success();
                true
            }
            Try::Failed => {
                entry.failed_tries += 1;
                entry.backoff.record_failure(now());
                let give_up = entry.failed_tries >= MAX_FAILED_TRIES;
                if give_up {
                    tracing::warn!("gave up telling the server about a sign-out");
                }
                !give_up
            }
        }
    });
}

/// When the next try is due, or `None` when nothing is unsent.
pub fn next_try_at_ms(sign_outs: &[UnsentSignOut]) -> Option<i64> {
    sign_outs
        .iter()
        .map(|entry| entry.backoff.next_attempt_at_ms)
        .min()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::MockApiClient;

    // CORE-039: after 2000 failed tries in a row the server is taken to be
    // gone. Tested here because 2000 daemon ticks take a minute.
    #[test]
    fn gives_up_on_a_server_that_is_gone() {
        let credentials = DeviceCredentials {
            device_id: "device".into(),
            refresh_token: "token".into(),
            server: None,
        };
        let mut sign_outs = vec![UnsentSignOut::new(credentials, Vec::new())];
        let api = MockApiClient::new();
        api.set_offline(true);
        let mut now_ms = 1_000;
        for tried in 1..=2_000 {
            assert_eq!(sign_outs.len(), 1, "after {} tries", tried - 1);
            send_due(&mut sign_outs, &api, || now_ms);
            now_ms += 21 * 60 * 1_000;
        }
        assert!(sign_outs.is_empty());
        assert_eq!(api.state().unreachable_calls, 2_000);
    }
}

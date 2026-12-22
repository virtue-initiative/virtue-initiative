use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use crate::api::{
    ApiTransport, BugReportRequest, DeviceLink, DeviceState, RegisteredDevice, SignIn,
    UploadedBatchResponse,
};
use crate::error::CoreResult;
use crate::model::{BatchUpload, ChosenServer, DeviceCredentials, DeviceSettings, NotifyPayload};
use crate::testing::clock::MockClock;

/// Mock `ApiTransport` impl that records every call and serves either a
/// programmed canned response or a sensible default success.
///
/// Cheap to clone — the underlying state is `Arc<Mutex<_>>`, so handing a
/// clone to the test and moving another into the bus is the intended usage:
///
/// ```ignore
/// let mock = MockApiClient::new();
/// let inspector = mock.clone();
/// let observers = build_default_modules(cfg, platform, mock, PlatformConfig::default())?;
/// let mut bus = EventBus::new(observers, StateType::Null)?;
/// // ... drive the bus ...
/// assert_eq!(inspector.state().batch_uploads.len(), 2);
/// ```
#[derive(Clone)]
pub struct MockApiClient {
    state: Arc<Mutex<MockApiState>>,
}

pub struct MockApiState {
    // --- recordings ---
    pub logout_calls: Vec<String>,
    /// The name and platform of every `start_device_link` call (CORE-036).
    pub start_device_link_calls: Vec<(String, String)>,
    pub register_device_calls: Vec<RegisterDeviceCall>,
    pub get_device_settings_calls: Vec<String>,
    pub batch_uploads: Vec<BatchCall>,
    /// Derived from each successful `upload_batch` call's `batch.notifications` —
    /// there is no standalone notify method anymore, so this records what the
    /// batch carried rather than a separate API call.
    pub notify_calls: Vec<NotifyCall>,
    /// Every address `resolve_server` was asked about.
    pub resolve_server_calls: Vec<String>,
    /// The `api_base_url` each main-API call was sent to, with the method's
    /// name, in call order (`None` is the build's default).
    pub api_base_urls: Vec<(&'static str, Option<String>)>,
    pub bug_reports: Vec<BugReportCall>,

    // --- canned responses (FIFO per method) ---
    pub resolve_server_responses: VecDeque<CoreResult<ChosenServer>>,
    pub logout_responses: VecDeque<CoreResult<()>>,
    pub start_device_link_responses: VecDeque<CoreResult<DeviceLink>>,
    pub register_device_responses: VecDeque<CoreResult<RegisteredDevice>>,
    pub get_device_settings_responses: VecDeque<CoreResult<DeviceState>>,
    pub batch_responses: VecDeque<CoreResult<UploadedBatchResponse>>,

    // --- default values used when the canned queue is empty ---
    pub default_device_id: String,
    pub default_refresh_token: String,
    pub default_device_settings: DeviceSettings,
    batch_id_counter: u64,
    /// When set, every successful call answers with the server's time:
    /// the clock's reading plus the offset. See `serve_time`.
    server_clock: Option<(MockClock, i64)>,
    /// The server's time from the latest successful call, until taken.
    pending_server_time_ms: Option<i64>,
}

impl MockApiState {
    fn note_response(&mut self) {
        if let Some((clock, offset_ms)) = &self.server_clock {
            self.pending_server_time_ms = Some(clock.now_ms() + offset_ms);
        }
    }
}

#[derive(Debug, Clone)]
pub struct RegisterDeviceCall {
    pub sign_in: SignIn,
    pub name: String,
    pub platform: String,
    pub app_transaction_id: Option<String>,
    /// The remembered device id the login sent (CORE-035), if any.
    pub device_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct BatchCall {
    pub device_refresh_token: String,
    pub batch: BatchUpload,
}

#[derive(Debug, Clone)]
pub struct NotifyCall {
    pub device_refresh_token: String,
    pub payload: NotifyPayload,
}

/// One `report_issue` call (API-042).
#[derive(Debug, Clone)]
pub struct BugReportCall {
    /// The device's refresh token when the report was attributed to it.
    pub bearer: Option<String>,
    pub message: String,
    pub contact_email: Option<String>,
    pub platform: String,
    pub platform_details: Option<String>,
    pub logs: Option<Vec<u8>>,
}

impl Default for MockApiState {
    fn default() -> Self {
        Self {
            logout_calls: Vec::new(),
            start_device_link_calls: Vec::new(),
            register_device_calls: Vec::new(),
            get_device_settings_calls: Vec::new(),
            batch_uploads: Vec::new(),
            notify_calls: Vec::new(),
            resolve_server_calls: Vec::new(),
            api_base_urls: Vec::new(),
            bug_reports: Vec::new(),

            resolve_server_responses: VecDeque::new(),
            logout_responses: VecDeque::new(),
            start_device_link_responses: VecDeque::new(),
            register_device_responses: VecDeque::new(),
            get_device_settings_responses: VecDeque::new(),
            batch_responses: VecDeque::new(),

            default_device_id: "mock-device".to_string(),
            default_refresh_token: "mock-refresh-token".to_string(),
            default_device_settings: DeviceSettings {
                device_id: "mock-device".to_string(),
                name: "mock device".to_string(),
                platform: "mock".to_string(),
                wrapping_keys: vec![crate::model::BatchRecipient {
                    user_id: "mock-user".to_string(),
                    // X25519 base point (u=9); any valid curve point works here.
                    pub_key_base64: "CQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=".to_string(),
                    xwing_pub_key_base64: None,
                }],
                feature_flags: Vec::new(),
                announcement: None,
                dns_filter_domain: None,
                owner_email_verified: None,
            },
            batch_id_counter: 0,
            server_clock: None,
            pending_server_time_ms: None,
        }
    }
}

impl MockApiClient {
    pub fn new() -> Self {
        Self {
            state: Arc::new(Mutex::new(MockApiState::default())),
        }
    }

    /// Lock the state and return a guard. Use this to inspect recordings or
    /// program canned responses.
    pub fn state(&self) -> std::sync::MutexGuard<'_, MockApiState> {
        self.state.lock().expect("MockApiClient state poisoned")
    }

    // --- convenience programming helpers (each pushes one canned response) ---

    pub fn program_resolve_server(&self, response: CoreResult<ChosenServer>) {
        self.state().resolve_server_responses.push_back(response);
    }

    pub fn program_start_device_link(&self, response: CoreResult<DeviceLink>) {
        self.state().start_device_link_responses.push_back(response);
    }

    pub fn program_register_device(&self, response: CoreResult<RegisteredDevice>) {
        self.state().register_device_responses.push_back(response);
    }

    pub fn program_get_device_settings(&self, response: CoreResult<DeviceState>) {
        self.state()
            .get_device_settings_responses
            .push_back(response);
    }

    pub fn program_batch(&self, response: CoreResult<UploadedBatchResponse>) {
        self.state().batch_responses.push_back(response);
    }

    /// From now on, every successful call reports the server's time as
    /// `clock`'s reading plus `offset_ms`, as a real response's `Date` header
    /// does (CORE-027). Off by default; `Scenario` turns it on.
    pub fn serve_time(&self, clock: MockClock, offset_ms: i64) {
        self.state().server_clock = Some((clock, offset_ms));
    }

    /// From now on, calls report no server time, as when the server can't
    /// be reached.
    pub fn serve_no_time(&self) {
        let mut state = self.state();
        state.server_clock = None;
        state.pending_server_time_ms = None;
    }
}

impl Default for MockApiClient {
    fn default() -> Self {
        Self::new()
    }
}

impl ApiTransport for MockApiClient {
    fn report_issue(
        &self,
        credentials: Option<&DeviceCredentials>,
        request: &BugReportRequest,
        log_file: Option<&[u8]>,
    ) -> CoreResult<()> {
        let mut state = self.state();
        state.api_base_urls.push((
            "report_issue",
            credentials
                .and_then(DeviceCredentials::api_base_url)
                .map(String::from),
        ));
        state.bug_reports.push(BugReportCall {
            bearer: credentials.map(|c| c.refresh_token.clone()),
            message: request.message.to_string(),
            contact_email: request.contact_email.map(String::from),
            platform: request.platform.to_string(),
            platform_details: request.platform_details.map(String::from),
            logs: log_file.map(<[u8]>::to_vec),
        });
        Ok(())
    }

    /// Accepts any address as-is, with no web app, unless programmed.
    fn resolve_server(&self, address: &str) -> CoreResult<ChosenServer> {
        let mut state = self.state();
        state.resolve_server_calls.push(address.to_string());
        state
            .resolve_server_responses
            .pop_front()
            .unwrap_or_else(|| {
                Ok(ChosenServer {
                    api_base_url: address.to_string(),
                    web_app_url: None,
                })
            })
    }

    fn logout(&self, api_base_url: Option<&str>, device_refresh_token: &str) -> CoreResult<()> {
        let mut state = self.state();
        state
            .api_base_urls
            .push(("logout", api_base_url.map(String::from)));
        state.logout_calls.push(device_refresh_token.to_string());
        if let Some(canned) = state.logout_responses.pop_front() {
            canned
        } else {
            Ok(())
        }
    }

    fn start_device_link(
        &self,
        api_base_url: Option<&str>,
        name: &str,
        platform: &str,
    ) -> CoreResult<DeviceLink> {
        let mut state = self.state();
        state
            .api_base_urls
            .push(("start_device_link", api_base_url.map(String::from)));
        state
            .start_device_link_calls
            .push((name.to_string(), platform.to_string()));
        state
            .start_device_link_responses
            .pop_front()
            .unwrap_or_else(|| {
                Ok(DeviceLink {
                    device_code: "dlt_mock".into(),
                    user_code: "WDJB-MJHT".to_string(),
                    link_url: "https://app.example.org/link?code=WDJB-MJHT".to_string(),
                    signup_url: "https://app.example.org/signup?to=%2Flink%3Fcode%3DWDJB-MJHT"
                        .to_string(),
                    enter_url: "https://app.example.org/link".to_string(),
                    expires_at_ms: 1_800_000,
                    poll_interval_seconds: 3,
                })
            })
    }

    fn register_device(
        &self,
        api_base_url: Option<&str>,
        sign_in: &SignIn,
        name: &str,
        platform: &str,
        app_transaction_id: Option<&str>,
        device_id: Option<&str>,
    ) -> CoreResult<RegisteredDevice> {
        let mut state = self.state();
        state
            .api_base_urls
            .push(("register_device", api_base_url.map(String::from)));
        state.register_device_calls.push(RegisterDeviceCall {
            sign_in: sign_in.clone(),
            name: name.to_string(),
            platform: platform.to_string(),
            app_transaction_id: app_transaction_id.map(str::to_string),
            device_id: device_id.map(String::from),
        });
        let response = if let Some(canned) = state.register_device_responses.pop_front() {
            canned
        } else {
            Ok(RegisteredDevice {
                credentials: DeviceCredentials {
                    // Like the server, restore the device it was asked to (API-035).
                    device_id: device_id
                        .map(String::from)
                        .unwrap_or_else(|| state.default_device_id.clone()),
                    refresh_token: state.default_refresh_token.clone(),
                    server: None,
                },
                settings: state.default_device_settings.clone(),
                email: match sign_in {
                    SignIn::Password { email, .. } => Some(email.clone()),
                    SignIn::Link { .. } => Some("linked@example.org".to_string()),
                },
            })
        };
        if response.is_ok() {
            state.note_response();
        }
        response
    }

    fn get_device_settings(
        &self,
        api_base_url: Option<&str>,
        device_refresh_token: &str,
    ) -> CoreResult<DeviceState> {
        let mut state = self.state();
        state
            .api_base_urls
            .push(("get_device_settings", api_base_url.map(String::from)));
        state
            .get_device_settings_calls
            .push(device_refresh_token.to_string());
        let response = if let Some(canned) = state.get_device_settings_responses.pop_front() {
            canned
        } else {
            Ok(DeviceState {
                settings: state.default_device_settings.clone(),
            })
        };
        if response.is_ok() {
            state.note_response();
        }
        response
    }

    fn upload_batch(
        &self,
        api_base_url: Option<&str>,
        device_refresh_token: &str,
        batch: &BatchUpload,
    ) -> CoreResult<UploadedBatchResponse> {
        let mut state = self.state();
        state
            .api_base_urls
            .push(("upload_batch", api_base_url.map(String::from)));
        state.batch_uploads.push(BatchCall {
            device_refresh_token: device_refresh_token.to_string(),
            batch: batch.clone(),
        });
        let response = if let Some(canned) = state.batch_responses.pop_front() {
            canned
        } else {
            state.batch_id_counter += 1;
            Ok(UploadedBatchResponse {
                id: format!("mock-batch-{}", state.batch_id_counter),
                settings: state.default_device_settings.clone(),
            })
        };
        // Notify only counts once the batch actually lands (mirrors what the
        // real server does: notifications are processed after the batch commits).
        if response.is_ok() {
            state.note_response();
            for payload in &batch.notifications {
                state.notify_calls.push(NotifyCall {
                    device_refresh_token: device_refresh_token.to_string(),
                    payload: payload.clone(),
                });
            }
        }
        response
    }

    fn take_server_time_ms(&self) -> Option<i64> {
        self.state().pending_server_time_ms.take()
    }
}

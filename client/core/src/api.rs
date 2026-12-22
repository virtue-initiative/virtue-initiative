use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine;
use rand_core::{OsRng, TryRngCore};
use serde::Deserialize;
use serde::Serialize;
use ureq::Agent;
use ureq::http::{Response, StatusCode};
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

use crate::config::Config;
use crate::crypto::derive_password_auth;
use crate::error::{CoreError, CoreResult, ErrorCode, is_unreachable, server_message};
use crate::model::{
    BatchUpload, ChosenServer, DeviceAnnouncement, DeviceCredentials, DeviceSettings, HashParams,
    NotifyPayload, Redacted,
};

/// The whole codebase shares one version, tracked in `version.properties` (this crate's
/// grandparent directory). This is that version's `/vX`/`/vX.Y` URL-prefix form
/// (API-005). Kept in sync by
/// `scripts/update-version.sh`, which is the only thing that should ever edit this line.
const API_VERSION: &str = "v0.1";

/// Sent as `X-Virtue-Version` on every request, so the server can choose an
/// announcement for this version (API-068, CORE-005). The crate version is the
/// `VERSION` in `version.properties`, kept in sync by the same script.
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Deserialize)]
pub struct UploadedBatchResponse {
    pub id: String,
    pub settings: DeviceSettings,
}

#[derive(Debug, Clone)]
pub struct RegisteredDevice {
    pub credentials: DeviceCredentials,
    pub settings: DeviceSettings,
    /// The account's email as the server has it (API-035), or `None` from a
    /// server that did not say.
    pub email: Option<String>,
}

/// What a device registers with: the account's password (CORE-008) or a link
/// the user approved in a browser (CORE-036).
#[derive(Debug, Clone)]
pub enum SignIn {
    Password {
        email: String,
        password: Redacted<String>,
    },
    Link {
        device_code: Redacted<String>,
    },
}

/// A sign-in waiting for the user's approval in a browser (CORE-036, API-080).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceLink {
    /// Finishes the sign-in, so only the app that started it may see it.
    /// `Redacted`, so logging the reply never shows it.
    pub device_code: Redacted<String>,
    /// What the user types when the browser is on another device.
    pub user_code: String,
    pub link_url: String,
    pub signup_url: String,
    pub enter_url: String,
    pub expires_at_ms: i64,
    pub poll_interval_seconds: u64,
}

#[derive(Debug, Clone)]
pub struct DeviceState {
    pub settings: DeviceSettings,
}

/// Request body for `POST /bug-report` (API-042), sent by the core's
/// `ReportIssue` request (CORE-030).
#[derive(Debug, Clone, Serialize)]
pub struct BugReportRequest<'a> {
    pub message: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contact_email: Option<&'a str>,
    pub platform: &'a str,
    pub app_version: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform_details: Option<&'a str>,
}

/// Client-side mirror of the API's `MAX_LOG_ATTACHMENT_BYTES` (API-042) — shared
/// so every platform's `report-issue`-style flow trims its log excerpt before
/// sending rather than letting the server reject it.
pub const MAX_LOG_ATTACHMENT_BYTES: usize = 8 * 1024 * 1024;

/// Opaque-session-token prefixes this codebase hands out (`api/src/lib/tokens.ts`'s
/// `TOKEN_PREFIXES`) — kept in sync manually, since native clients have no
/// build-time link to that TypeScript file.
const SECRET_TOKEN_PREFIXES: [&str; 8] = [
    "wst_", "dst_", "sut_", "ect_", "evt_", "prt_", "pit_", "dlt_",
];

/// True for a `header.payload.signature`-shaped JWT: three dot-separated
/// base64url segments, each long enough not to false-positive on ordinary
/// dotted text (version strings, filenames, ellipses).
fn looks_like_jwt(word: &str) -> bool {
    let parts: Vec<&str> = word.split('.').collect();
    parts.len() == 3
        && parts.iter().all(|p| {
            p.len() >= 8
                && p.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        })
}

fn looks_like_secret_token(word: &str) -> bool {
    SECRET_TOKEN_PREFIXES
        .iter()
        .any(|prefix| word.contains(prefix))
        || looks_like_jwt(word)
}

/// Defense-in-depth scrub of anything in gathered log text that looks like one
/// of this codebase's opaque session tokens or a JWT, before it leaves a
/// device as a `POST /bug-report` `log_file` attachment (API-042). Shared
/// across platforms rather than duplicated per client, since the token shapes
/// it looks for are the same everywhere.
///
/// Nothing in `core`'s current `tracing` call sites logs a credential
/// (verified by inspecting every `log_error`/`log_warning`/`tracing::*!` call
/// site plus `ureq::Error`'s `Display` impl), but this is cheap insurance
/// against a future logging change, or a dependency's own log line, leaking
/// one.
pub fn redact_secrets(text: &str) -> String {
    text.split_inclusive(char::is_whitespace)
        .map(|chunk| {
            let word = chunk.trim_end();
            let trailing_whitespace = &chunk[word.len()..];
            let core = word.trim_matches(|c: char| {
                !c.is_ascii_alphanumeric() && c != '_' && c != '-' && c != '.'
            });
            if !core.is_empty() && looks_like_secret_token(core) {
                format!("[redacted]{trailing_whitespace}")
            } else {
                chunk.to_string()
            }
        })
        .collect()
}

/// Raw wire shape of `DeviceSettings` embedded in `POST /d/device`, `GET /d/device`,
/// and `POST /d/batch` responses. Differs from the public `DeviceSettings` only in
/// its `id`/`device_id` field name. The server's `hash_base_url` and `hash_token` are
/// ignored: they are only there for clients before 0.1.11 (API-002).
#[derive(Deserialize)]
struct DeviceRecipientResponse {
    user_id: String,
    pub_key: String,
    #[serde(default)]
    xwing_pub_key: Option<String>,
}

#[derive(Deserialize)]
struct DeviceSettingsResponse {
    id: String,
    name: String,
    platform: String,
    #[serde(default)]
    wrapping_keys: Vec<DeviceRecipientResponse>,
    #[serde(default)]
    feature_flags: Vec<String>,
    #[serde(default)]
    announcement: Option<DeviceAnnouncement>,
    #[serde(default)]
    dns_filter_domain: Option<String>,
    #[serde(default)]
    owner_email_verified: Option<bool>,
}

impl From<DeviceSettingsResponse> for DeviceSettings {
    fn from(response: DeviceSettingsResponse) -> Self {
        DeviceSettings {
            device_id: response.id,
            name: response.name,
            platform: response.platform,
            wrapping_keys: response
                .wrapping_keys
                .into_iter()
                .map(|key| crate::model::BatchRecipient {
                    user_id: key.user_id,
                    pub_key_base64: key.pub_key,
                    xwing_pub_key_base64: key.xwing_pub_key,
                })
                .collect(),
            feature_flags: response.feature_flags,
            announcement: response.announcement,
            // CORE-029: a blank domain means no check.
            dns_filter_domain: response
                .dns_filter_domain
                .map(|domain| domain.trim().to_string())
                .filter(|domain| !domain.is_empty()),
            owner_email_verified: response.owner_email_verified,
        }
    }
}

/// Every call that talks to the main API takes `api_base_url`: the session's
/// chosen server (CORE-028), or `None` for the build's default.
pub trait ApiTransport: Send + Sync {
    /// Resolves a server address the user typed into a Virtue API (CORE-028).
    fn resolve_server(&self, address: &str) -> CoreResult<ChosenServer>;
    fn logout(&self, api_base_url: Option<&str>, device_refresh_token: &str) -> CoreResult<()>;
    /// Asks for a device link (API-080, CORE-036).
    fn start_device_link(
        &self,
        api_base_url: Option<&str>,
        name: &str,
        platform: &str,
    ) -> CoreResult<DeviceLink>;
    /// `app_transaction_id` is the App Store app transaction ID, which only
    /// an App Store client has (API-035).
    /// `device_id` is the device this install was last signed in as, for the
    /// server to restore (API-035, CORE-035).
    fn register_device(
        &self,
        api_base_url: Option<&str>,
        sign_in: &SignIn,
        name: &str,
        platform: &str,
        app_transaction_id: Option<&str>,
        device_id: Option<&str>,
    ) -> CoreResult<RegisteredDevice>;
    fn get_device_settings(
        &self,
        api_base_url: Option<&str>,
        device_refresh_token: &str,
    ) -> CoreResult<DeviceState>;
    fn upload_batch(
        &self,
        api_base_url: Option<&str>,
        device_refresh_token: &str,
        batch: &BatchUpload,
    ) -> CoreResult<UploadedBatchResponse>;
    /// The server's time now, from the `Date` header of the latest response
    /// plus the time since it arrived, or `None` when no response has carried
    /// one since the last call. Each response's time is returned once, so a
    /// stale one is never mistaken for a fresh one. See CORE-027.
    fn take_server_time_ms(&self) -> Option<i64> {
        None
    }
    /// `POST /bug-report` (API-042). `credentials` attribute the report to
    /// this device and send it to its server (CLIENT-034); `None` sends it
    /// anonymously to the build's default server.
    fn report_issue(
        &self,
        credentials: Option<&DeviceCredentials>,
        request: &BugReportRequest,
        log_file: Option<&[u8]>,
    ) -> CoreResult<()>;
}

const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone)]
pub struct HttpApiClient {
    base_url: String,
    agent: Agent,
    /// The latest response's `Date`, and when it arrived (CORE-027).
    server_time: Arc<Mutex<Option<(i64, Instant)>>>,
}

impl HttpApiClient {
    pub fn new(config: &Config) -> CoreResult<Self> {
        // `http_status_as_error(false)` keeps 4xx/5xx as ordinary responses so
        // `ensure_success` can read the body for the server's error message.
        // Trust the OS certificate store, so a device told to trust an extra
        // root (MDM, enterprise CA) behaves the way the rest of that OS does.
        // Android is the exception: it uses bundled Mozilla roots instead,
        // to avoid the platform-verifier crate's extra JNI/Gradle plumbing
        // there (see `client/android/rust/Cargo.toml`).
        #[cfg(not(target_os = "android"))]
        let root_certs = RootCerts::PlatformVerifier;
        #[cfg(target_os = "android")]
        let root_certs = RootCerts::WebPki;

        let agent: Agent = Agent::config_builder()
            .timeout_global(Some(REQUEST_TIMEOUT))
            .http_status_as_error(false)
            .tls_config(
                TlsConfig::builder()
                    .provider(TlsProvider::Rustls)
                    .root_certs(root_certs)
                    .build(),
            )
            .build()
            .into();
        Ok(Self {
            base_url: config.api_base_url.trim_end_matches('/').to_string(),
            agent,
            server_time: Arc::new(Mutex::new(None)),
        })
    }

    /// `credentials` are this device's if it is logged in, so the report is
    /// attributed to it and goes to its server (CLIENT-034), or `None` to submit
    /// anonymously to the build's default server; `log_file` is an optional
    /// attachment, e.g. recent client logs (the server accepts both — API-042).
    pub fn report_issue(
        &self,
        credentials: Option<&DeviceCredentials>,
        request: &BugReportRequest,
        log_file: Option<&[u8]>,
    ) -> CoreResult<()> {
        let api_base_url = credentials.and_then(DeviceCredentials::api_base_url);
        let bearer_token = credentials.map(|c| c.refresh_token.as_str());
        let metadata = serde_json::to_string(request)?;
        let boundary = multipart_boundary();
        let body = encode_bug_report_multipart(&boundary, &metadata, log_file);
        let response = self
            .post(api_base_url, "/bug-report", bearer_token)
            .content_type(format!("multipart/form-data; boundary={boundary}"))
            .send(&body)?;
        self.expect_success(response)
    }
}

impl ApiTransport for HttpApiClient {
    fn report_issue(
        &self,
        credentials: Option<&DeviceCredentials>,
        request: &BugReportRequest,
        log_file: Option<&[u8]>,
    ) -> CoreResult<()> {
        HttpApiClient::report_issue(self, credentials, request, log_file)
    }

    fn resolve_server(&self, address: &str) -> CoreResult<ChosenServer> {
        let url = normalize_server_address(address)?;
        // CORE-028: only when no probe got any reply is the server unreachable.
        let mut unreachable = None;
        let mut any_reply = false;
        for candidate in server_candidates(&url) {
            match self.probe_health(&candidate) {
                Ok(Some(web_app_url)) => {
                    return Ok(ChosenServer {
                        api_base_url: candidate,
                        web_app_url,
                    });
                }
                Ok(None) => any_reply = true,
                Err(err) => unreachable = Some(err),
            }
        }
        match unreachable {
            Some(err) if !any_reply => Err(CoreError::coded(
                ErrorCode::CannotReachServer,
                format!("{url}: {err}"),
            )),
            _ => Err(CoreError::with_message(
                ErrorCode::ServerNotFound,
                format!("No Virtue server found at {url}."),
            )),
        }
    }

    fn logout(&self, api_base_url: Option<&str>, device_refresh_token: &str) -> CoreResult<()> {
        let response = self
            .post(api_base_url, "/d/logout", Some(device_refresh_token))
            .send_empty()?;
        self.expect_success(response)
    }

    fn start_device_link(
        &self,
        api_base_url: Option<&str>,
        name: &str,
        platform: &str,
    ) -> CoreResult<DeviceLink> {
        #[derive(Serialize)]
        struct StartLinkRequest<'a> {
            name: &'a str,
            platform: &'a str,
        }

        #[derive(Deserialize)]
        struct StartLinkResponse {
            device_code: Redacted<String>,
            user_code: String,
            link_url: String,
            signup_url: String,
            enter_url: String,
            expires_at: i64,
            poll_interval_seconds: u64,
        }

        let response: StartLinkResponse = self
            .expect_json(
                self.post(api_base_url, "/d/link", None)
                    .send_json(StartLinkRequest { name, platform })?,
            )
            .map_err(|mut err| {
                // CORE-036: a server from before device links doesn't know the route.
                if let CoreError::HttpStatus {
                    status: 404,
                    message,
                    ..
                } = &mut err
                {
                    *message = SERVER_TOO_OLD.to_string();
                }
                err
            })?;

        let base = api_base_url.unwrap_or(&self.base_url);
        for url in [
            &response.link_url,
            &response.signup_url,
            &response.enter_url,
        ] {
            if !is_openable(url, base) {
                return Err(CoreError::coded(
                    ErrorCode::BadServerReply,
                    format!("the device link has an address that can't be opened: {url}"),
                ));
            }
        }
        Ok(DeviceLink {
            device_code: response.device_code,
            user_code: response.user_code,
            link_url: response.link_url,
            signup_url: response.signup_url,
            enter_url: response.enter_url,
            expires_at_ms: response.expires_at,
            poll_interval_seconds: response.poll_interval_seconds,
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
        #[derive(Deserialize)]
        struct LoginMaterialResponse {
            password_salt: String,
            params: HashParams,
        }

        #[derive(Serialize)]
        #[serde(untagged)]
        enum Proof<'a> {
            Password {
                email: &'a str,
                password_auth: String,
            },
            Link {
                device_code: &'a str,
            },
        }

        #[derive(Serialize)]
        struct RegisterDeviceRequest<'a> {
            #[serde(flatten)]
            proof: Proof<'a>,
            name: &'a str,
            platform: &'a str,
            #[serde(skip_serializing_if = "Option::is_none")]
            app_transaction_id: Option<&'a str>,
            #[serde(skip_serializing_if = "Option::is_none")]
            device_id: Option<&'a str>,
        }

        #[derive(Deserialize)]
        struct RegisterDeviceResponse {
            token: String,
            settings: DeviceSettingsResponse,
            #[serde(default)]
            email: Option<String>,
        }

        let proof = match sign_in {
            SignIn::Password { email, password } => {
                let material: LoginMaterialResponse = self.expect_json(
                    self.get(api_base_url, "/user/login-material", None)
                        .query("email", email)
                        .call()?,
                )?;
                let password_salt =
                    base64::engine::general_purpose::STANDARD.decode(material.password_salt)?;
                let password_auth =
                    derive_password_auth(password, &password_salt, &material.params)?;
                Proof::Password {
                    email,
                    password_auth: base64::engine::general_purpose::STANDARD.encode(password_auth),
                }
            }
            SignIn::Link { device_code } => Proof::Link { device_code },
        };

        let response: RegisterDeviceResponse = self.expect_json(
            self.post(api_base_url, "/d/device", None)
                .send_json(RegisterDeviceRequest {
                    proof,
                    name,
                    platform,
                    app_transaction_id,
                    device_id,
                })?,
        )?;

        let settings: DeviceSettings = response.settings.into();
        Ok(RegisteredDevice {
            credentials: DeviceCredentials {
                device_id: settings.device_id.clone(),
                refresh_token: response.token,
                // The caller decides which server the session belongs to.
                server: None,
            },
            settings,
            email: response.email,
        })
    }

    fn get_device_settings(
        &self,
        api_base_url: Option<&str>,
        device_refresh_token: &str,
    ) -> CoreResult<DeviceState> {
        let response: DeviceSettingsResponse = self.expect_json(
            self.get(api_base_url, "/d/device", Some(device_refresh_token))
                .call()?,
        )?;
        Ok(DeviceState {
            settings: response.into(),
        })
    }

    fn upload_batch(
        &self,
        api_base_url: Option<&str>,
        device_refresh_token: &str,
        batch: &BatchUpload,
    ) -> CoreResult<UploadedBatchResponse> {
        #[derive(Serialize)]
        struct EventCounts {
            total: u32,
            high: u32,
            medium: u32,
            screenshot: u32,
        }

        #[derive(Serialize)]
        struct BatchMetadata<'a> {
            start_time: i64,
            end_time: i64,
            access_keys: std::collections::BTreeMap<&'a str, &'a str>,
            event_counts: EventCounts,
            notifications: &'a [NotifyPayload],
        }

        #[derive(Deserialize)]
        struct UploadBatchResponse {
            id: String,
            settings: DeviceSettingsResponse,
        }

        let metadata = serde_json::to_string(&BatchMetadata {
            start_time: batch.start_time_ms,
            end_time: batch.end_time_ms,
            access_keys: batch
                .access_keys
                .iter()
                .map(|entry| (entry.user_id.as_str(), entry.hpke_key_base64.as_str()))
                .collect(),
            event_counts: EventCounts {
                total: batch.total_count,
                high: batch.high_risk_count,
                medium: batch.medium_risk_count,
                screenshot: batch.screenshot_count,
            },
            notifications: &batch.notifications,
        })?;

        let boundary = multipart_boundary();
        let body = encode_multipart(&boundary, &batch.bytes, &metadata);
        let response = self
            .post(api_base_url, "/d/batch", Some(device_refresh_token))
            .content_type(format!("multipart/form-data; boundary={boundary}"))
            .send(&body)?;
        let response: UploadBatchResponse = self.expect_json(response)?;
        Ok(UploadedBatchResponse {
            id: response.id,
            settings: response.settings.into(),
        })
    }

    fn take_server_time_ms(&self) -> Option<i64> {
        let (date_ms, arrived) = self.server_time.lock().ok()?.take()?;
        Some(date_ms + arrived.elapsed().as_millis() as i64)
    }
}

impl HttpApiClient {
    fn get(
        &self,
        base_override: Option<&str>,
        path: &str,
        bearer_token: Option<&str>,
    ) -> ureq::RequestBuilder<ureq::typestate::WithoutBody> {
        let builder = self
            .agent
            .get(self.url(base_override, path))
            .header("X-Virtue-Version", APP_VERSION);
        match bearer_token {
            Some(token) => builder.header("Authorization", format!("Bearer {token}")),
            None => builder,
        }
    }

    fn post(
        &self,
        base_override: Option<&str>,
        path: &str,
        bearer_token: Option<&str>,
    ) -> ureq::RequestBuilder<ureq::typestate::WithBody> {
        let builder = self
            .agent
            .post(self.url(base_override, path))
            .header("X-Virtue-Version", APP_VERSION);
        match bearer_token {
            Some(token) => builder.header("Authorization", format!("Bearer {token}")),
            None => builder,
        }
    }

    fn url(&self, base_override: Option<&str>, path: &str) -> String {
        let base = base_override
            .unwrap_or(&self.base_url)
            .trim_end_matches('/');
        format!("{base}/{API_VERSION}{path}")
    }

    fn expect_json<T: for<'de> Deserialize<'de>>(
        &self,
        response: Response<ureq::Body>,
    ) -> CoreResult<T> {
        let mut response = self.ensure_success(response)?;
        Ok(response.body_mut().read_json()?)
    }

    fn expect_success(&self, response: Response<ureq::Body>) -> CoreResult<()> {
        let _ = self.ensure_success(response)?;
        Ok(())
    }

    fn ensure_success(&self, response: Response<ureq::Body>) -> CoreResult<Response<ureq::Body>> {
        self.note_server_time(&response);
        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }

        let mut response = response;
        let body = response.body_mut().read_to_string().ok();
        let err = server_error(status, body.as_deref());
        // CORE-036: a link the user has not approved yet is not a failure.
        if err.code() == LINK_PENDING {
            return Err(err);
        }
        // CORE-032: the details are for developers, so they go to the log.
        tracing::warn!(
            status = status.as_u16(),
            code = %err.code(),
            details = err.details().as_deref().unwrap_or(""),
            "server replied with an error"
        );
        Err(err)
    }
}

impl HttpApiClient {
    /// Asks `api_base_url` for the health payload (API-007). `Ok(Some)` when
    /// it is a Virtue API, holding the web app URL it named, if any; `Ok(None)`
    /// when something replied that is not one; `Err` when nothing replied.
    fn probe_health(&self, api_base_url: &str) -> Result<Option<Option<String>>, ureq::Error> {
        #[derive(Deserialize)]
        struct Health {
            name: Option<String>,
            app_url: Option<String>,
        }
        let mut response = match self.get(Some(api_base_url), "/", None).call() {
            Ok(response) => response,
            Err(err) if is_unreachable(&err) => return Err(err),
            Err(_) => return Ok(None),
        };
        if !response.status().is_success() {
            return Ok(None);
        }
        let Ok(health) = response.body_mut().read_json::<Health>() else {
            return Ok(None);
        };
        if health.name.as_deref() != Some(VIRTUE_API_NAME) {
            return Ok(None);
        }
        // Every app opens this in a browser, so only a web address is kept.
        Ok(Some(
            health
                .app_url
                .map(|url| url.trim().trim_end_matches('/').to_string())
                .filter(|url| {
                    let lower = url.to_ascii_lowercase();
                    lower.starts_with("https://") || lower.starts_with("http://")
                }),
        ))
    }

    /// Keeps the response's `Date` for `take_server_time_ms`. An error status
    /// still carries the server's time, so every response counts.
    fn note_server_time(&self, response: &Response<ureq::Body>) {
        let date_ms = response
            .headers()
            .get("date")
            .and_then(|value| value.to_str().ok())
            .and_then(parse_http_date_ms);
        if let (Some(date_ms), Ok(mut server_time)) = (date_ms, self.server_time.lock()) {
            // `Date` is truncated to the second, so on average the server's
            // clock was half a second further on.
            *server_time = Some((date_ms + 500, Instant::now()));
        }
    }
}

/// The `name` a Virtue API's health payload carries (API-007).
const VIRTUE_API_NAME: &str = "Virtue Initiative API";

/// The server's code for a device link the user has not approved yet (API-035).
pub(crate) const LINK_PENDING: &str = "link_pending";

/// Whether an app may open `url`, which the API at `api_base_url` sent
/// (CORE-036): an app hands it to the system, which would as readily start
/// another program for another kind of address.
fn is_openable(url: &str, api_base_url: &str) -> bool {
    let starts_with = |text: &str, prefix: &str| text.to_ascii_lowercase().starts_with(prefix);
    starts_with(url, "https://")
        || (starts_with(url, "http://") && starts_with(api_base_url, "http://"))
}

/// Turns a server address the user typed into a URL to try (CORE-028):
/// trimmed, `https://` assumed, and plain `http` only for this machine.
pub fn normalize_server_address(address: &str) -> CoreResult<String> {
    let trimmed = address.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(CoreError::with_message(
            ErrorCode::InvalidServerAddress,
            "Enter a server address.",
        ));
    }
    let url = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let lower = url.to_ascii_lowercase();
    let allowed = lower.starts_with("https://")
        || (lower.starts_with("http://") && is_loopback(&lower["http://".len()..]));
    if !allowed {
        return Err(CoreError::coded(
            ErrorCode::InvalidServerAddress,
            format!("not https or loopback http: {url}"),
        ));
    }
    Ok(url)
}

/// True when the authority at the start of `rest` names this machine.
fn is_loopback(rest: &str) -> bool {
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    // `localhost:1@example.org` is a user name and password for
    // `example.org`, not this machine.
    if authority.contains('@') {
        return false;
    }
    let host = match authority.strip_prefix('[') {
        Some(v6) => v6.split(']').next().unwrap_or(""),
        None => authority.split(':').next().unwrap_or(""),
    };
    matches!(host, "localhost" | "127.0.0.1" | "::1")
}

/// Where a Virtue API might live under `url`: the URL itself, then its
/// `/api` path, which is where a web app that also serves the API puts it.
fn server_candidates(url: &str) -> Vec<String> {
    let mut candidates = vec![url.to_string()];
    if !url.to_ascii_lowercase().ends_with("/api") {
        candidates.push(format!("{url}/api"));
    }
    candidates
}

/// Parses an HTTP `Date` (IMF-fixdate, `Sun, 06 Nov 1994 08:49:37 GMT`, the
/// only form a server may send) into milliseconds since the epoch.
fn parse_http_date_ms(value: &str) -> Option<i64> {
    let mut parts = value.split_whitespace();
    let _weekday = parts.next()?;
    let day: i64 = parts.next()?.parse().ok()?;
    let month = match parts.next()? {
        "Jan" => 1,
        "Feb" => 2,
        "Mar" => 3,
        "Apr" => 4,
        "May" => 5,
        "Jun" => 6,
        "Jul" => 7,
        "Aug" => 8,
        "Sep" => 9,
        "Oct" => 10,
        "Nov" => 11,
        "Dec" => 12,
        _ => return None,
    };
    let year: i64 = parts.next()?.parse().ok()?;
    let mut time = parts
        .next()?
        .split(':')
        .map(|part| part.parse::<i64>().ok());
    let (hour, minute, second) = (time.next()??, time.next()??, time.next()??);
    if parts.next()? != "GMT" || time.next().is_some() {
        return None;
    }
    let seconds = days_from_civil(year, month, day) * 86_400 + hour * 3_600 + minute * 60 + second;
    Some(seconds * 1_000)
}

/// Days from 1970-01-01 to the given proleptic Gregorian date.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year - era * 400;
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// Builds the `multipart/form-data` body `POST /d/batch` expects: the encrypted
/// batch as a `file` part plus a `metadata` text field. Hand-rolled because
/// ureq's own multipart support lives under its semver-exempt `unversioned`
/// module, and this form never varies.
fn encode_multipart(boundary: &str, batch: &[u8], metadata: &str) -> Vec<u8> {
    let mut body = Vec::with_capacity(batch.len() + metadata.len() + 256);
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        b"Content-Disposition: form-data; name=\"file\"; filename=\"batch.enc\"\r\n",
    );
    body.extend_from_slice(b"Content-Type: application/octet-stream\r\n\r\n");
    body.extend_from_slice(batch);
    body.extend_from_slice(format!("\r\n--{boundary}\r\n").as_bytes());
    body.extend_from_slice(b"Content-Disposition: form-data; name=\"metadata\"\r\n\r\n");
    body.extend_from_slice(metadata.as_bytes());
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

/// Builds the `multipart/form-data` body `POST /bug-report` expects: a JSON
/// `metadata` field plus an optional `log_file` attachment (API-042).
fn encode_bug_report_multipart(boundary: &str, metadata: &str, log_file: Option<&[u8]>) -> Vec<u8> {
    let mut body = Vec::with_capacity(metadata.len() + log_file.map_or(0, <[u8]>::len) + 256);
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(b"Content-Disposition: form-data; name=\"metadata\"\r\n\r\n");
    body.extend_from_slice(metadata.as_bytes());
    if let Some(log_file) = log_file {
        body.extend_from_slice(format!("\r\n--{boundary}\r\n").as_bytes());
        body.extend_from_slice(
            b"Content-Disposition: form-data; name=\"log_file\"; filename=\"recent-logs.txt\"\r\n",
        );
        body.extend_from_slice(b"Content-Type: text/plain\r\n\r\n");
        body.extend_from_slice(log_file);
    }
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

/// A random boundary, so it cannot collide with the encrypted batch bytes it
/// delimits.
fn multipart_boundary() -> String {
    let mut raw = [0u8; 16];
    OsRng.try_fill_bytes(&mut raw).expect("OS RNG unavailable");
    let mut boundary = String::with_capacity(38);
    boundary.push_str("virtue-");
    for byte in raw {
        boundary.push_str(&format!("{byte:02x}"));
    }
    boundary
}

/// The `error` texts the API keeps only because released clients match them
/// (API-075). They are not sentences, so CORE-026 replaces them.
const NOT_SENTENCES: [&str; 3] = ["Bad Request", "Unauthorized", "Not found"];

/// How much of a body without a code is kept as details: enough to tell a
/// proxy's page from a server's, without logging a whole HTML page.
const MAX_BODY_DETAILS: usize = 1_000;

/// CORE-036: the message for a server from before device links.
const SERVER_TOO_OLD: &str =
    "This server is too old for this version of Virtue. Update the server and try again.";

/// The error for a non-2xx reply (CORE-026): the server's code and message
/// when the body has both, or else `server_error` with a generic sentence and
/// the body as details.
fn server_error(status: StatusCode, body: Option<&str>) -> CoreError {
    #[derive(Deserialize)]
    struct Body {
        code: Option<String>,
        message: Option<String>,
        error: Option<String>,
        details: Option<serde_json::Value>,
    }
    let non_empty = |text: Option<String>| text.filter(|text| !text.trim().is_empty());
    let parsed = body.and_then(|body| serde_json::from_str::<Body>(body).ok());
    if let Some(parsed) = parsed {
        let message = non_empty(parsed.message).or(non_empty(parsed.error));
        if let (Some(code), Some(message)) = (non_empty(parsed.code), message) {
            let message = if NOT_SENTENCES.contains(&message.as_str()) {
                server_message(status.as_u16()).to_string()
            } else {
                message
            };
            let details = parsed.details.map(|details| match details {
                serde_json::Value::String(text) => text,
                other => other.to_string(),
            });
            return CoreError::HttpStatus {
                status: status.as_u16(),
                code: Some(code),
                message,
                details,
            };
        }
    }
    let details = match body.map(str::trim).filter(|body| !body.is_empty()) {
        Some(body) => truncate(body, MAX_BODY_DETAILS),
        None => format!(
            "HTTP {} {}",
            status.as_u16(),
            status.canonical_reason().unwrap_or("")
        )
        .trim_end()
        .to_string(),
    };
    CoreError::http_status(status.as_u16(), details)
}

/// `text` cut to at most `max` bytes, on a character boundary.
fn truncate(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}...", &text[..end])
}

#[cfg(test)]
mod tests {
    use super::*;

    // CORE-027: the server's time is read from the `Date` header.
    #[test]
    fn http_date_is_parsed_to_epoch_ms() {
        assert_eq!(
            parse_http_date_ms("Sun, 06 Nov 1994 08:49:37 GMT"),
            Some(784_111_777_000)
        );
        assert_eq!(
            parse_http_date_ms("Mon, 16 Nov 2026 14:58:43 GMT"),
            Some(1_794_841_123_000)
        );
        assert_eq!(
            parse_http_date_ms("Thu, 29 Feb 2024 00:00:00 GMT"),
            Some(1_709_164_800_000)
        );
    }

    // CORE-027: a malformed `Date` is ignored rather than misread.
    #[test]
    fn malformed_http_date_is_ignored() {
        for value in [
            "",
            "Sunday, 06-Nov-94 08:49:37 GMT",
            "Sun Nov  6 08:49:37 1994",
            "Sun, 06 Nov 1994 08:49:37 PST",
            "Sun, 06 Foo 1994 08:49:37 GMT",
            "Sun, 06 Nov 1994 08:49 GMT",
        ] {
            assert_eq!(parse_http_date_ms(value), None, "{value:?}");
        }
    }

    // API-038: the batch upload request body.
    #[test]
    fn multipart_body_has_both_parts_in_order() {
        let body = encode_multipart("BOUND", &[0xde, 0xad], "{\"a\":1}");
        let text = String::from_utf8_lossy(&body);

        assert!(text.starts_with("--BOUND\r\n"));
        assert!(text.contains(
            "Content-Disposition: form-data; name=\"file\"; filename=\"batch.enc\"\r\n\
             Content-Type: application/octet-stream\r\n\r\n"
        ));
        assert!(text.contains("Content-Disposition: form-data; name=\"metadata\"\r\n\r\n"));
        assert!(text.ends_with("\r\n--BOUND--\r\n"));
        assert!(
            text.find("name=\"file\"") < text.find("name=\"metadata\""),
            "the file part must come first"
        );
    }

    // API-038: the batch upload request body.
    #[test]
    fn multipart_body_keeps_batch_bytes_verbatim() {
        // The batch is AES-GCM ciphertext: arbitrary bytes, including ones that
        // look like CRLFs and boundary markers. None of it may be escaped or
        // re-encoded on the way out.
        let batch: Vec<u8> = (0u8..=255).collect();
        let body = encode_multipart("BOUND", &batch, "{}");

        let header_end = body
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("file part headers")
            + 4;
        assert_eq!(&body[header_end..header_end + batch.len()], &batch[..]);
    }

    // API-042: the bug report request body.
    #[test]
    fn bug_report_multipart_omits_log_file_part_when_none() {
        let body = encode_bug_report_multipart("BOUND", "{\"message\":\"hi\"}", None);
        let text = String::from_utf8_lossy(&body);

        assert!(text.contains("Content-Disposition: form-data; name=\"metadata\"\r\n\r\n"));
        assert!(!text.contains("log_file"));
        assert!(text.ends_with("\r\n--BOUND--\r\n"));
    }

    // API-042: the bug report request body.
    #[test]
    fn bug_report_multipart_includes_log_file_part_when_given() {
        let body = encode_bug_report_multipart("BOUND", "{}", Some(b"line one\nline two\n"));
        let text = String::from_utf8_lossy(&body);

        assert!(text.contains(
            "Content-Disposition: form-data; name=\"log_file\"; filename=\"recent-logs.txt\"\r\n\
             Content-Type: text/plain\r\n\r\n"
        ));
        assert!(text.contains("line one\nline two\n"));
        assert!(
            text.find("name=\"metadata\"") < text.find("name=\"log_file\""),
            "the metadata part must come first"
        );
    }

    // CORE-023, API-042: credentials are redacted from bug report logs.
    #[test]
    fn redact_secrets_scrubs_opaque_session_tokens() {
        let input = "auth failed: token wst_AbCdEf123456ghijklmnop rejected";
        let redacted = redact_secrets(input);
        assert!(!redacted.contains("wst_"));
        assert_eq!(redacted, "auth failed: token [redacted] rejected");
    }

    // CORE-023, API-042: credentials are redacted from bug report logs.
    #[test]
    fn redact_secrets_scrubs_jwt_shaped_strings() {
        let input =
            "Authorization: Bearer eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiJhYmMifQ.c2lnbmF0dXJlYnl0ZXM";
        let redacted = redact_secrets(input);
        assert_eq!(redacted, "Authorization: Bearer [redacted]");
    }

    // CORE-023, API-042: credentials are redacted from bug report logs.
    #[test]
    fn redact_secrets_leaves_ordinary_text_untouched() {
        let input = "2026-01-01T00:00:00+0000 host virtue[123]: batch upload ok count=3";
        assert_eq!(redact_secrets(input), input);
    }

    // CORE-023, API-042: credentials are redacted from bug report logs.
    #[test]
    fn redact_secrets_does_not_false_positive_on_short_dotted_text() {
        let input = "build 1.2.3 ok";
        assert_eq!(redact_secrets(input), input);
    }

    // API-038: the batch upload request body.
    #[test]
    fn multipart_boundaries_are_unique_and_well_formed() {
        let a = multipart_boundary();
        let b = multipart_boundary();
        assert_ne!(a, b, "each request needs a fresh boundary");
        // RFC 2046 §5.1.1: boundaries are at most 70 chars from a restricted set.
        assert!(a.len() <= 70);
        assert!(
            a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'),
            "unexpected character in boundary {a}"
        );
    }

    /// The code, message and details of a non-2xx reply with `body`.
    fn read_error(status: u16, body: Option<&str>) -> (String, String, Option<String>) {
        let err = server_error(StatusCode::from_u16(status).unwrap(), body);
        (err.code(), err.message(), err.details())
    }

    // CORE-026: a body with a code and a sentence passes both through, from
    // the API (`error`) or another server (`message`), with its details.
    #[test]
    fn a_server_error_passes_its_code_and_sentence_through() {
        let cases = [
            (
                401,
                r#"{"code":"invalid_credentials","error":"Wrong email or password."}"#,
                ("invalid_credentials", "Wrong email or password.", None),
            ),
            (
                400,
                r#"{"code":"invalid_body","message":"The request contains an invalid body","details":"seq"}"#,
                (
                    "invalid_body",
                    "The request contains an invalid body",
                    Some("seq"),
                ),
            ),
            (
                400,
                r#"{"code":"invalid_request","error":"The request is not valid. Check what you entered and try again.","details":{"errors":[],"properties":{"email":{"errors":["Invalid email"]}}}}"#,
                (
                    "invalid_request",
                    "The request is not valid. Check what you entered and try again.",
                    Some(r#"{"errors":[],"properties":{"email":{"errors":["Invalid email"]}}}"#),
                ),
            ),
            // `message` is preferred when a body has both.
            (
                500,
                r#"{"code":"internal_error","message":"Try later.","error":"Try later, old."}"#,
                ("internal_error", "Try later.", None),
            ),
        ];
        for (status, body, (code, message, details)) in cases {
            assert_eq!(
                read_error(status, Some(body)),
                (
                    code.to_string(),
                    message.to_string(),
                    details.map(str::to_string)
                ),
                "{body}"
            );
        }
    }

    // CORE-026: the API's texts kept for released clients are not sentences,
    // so they become the generic one, keeping the code.
    #[test]
    fn a_kept_text_that_is_not_a_sentence_becomes_the_generic_one() {
        for (status, body) in [
            (401, r#"{"code":"unauthorized","error":"Unauthorized"}"#),
            (404, r#"{"code":"not_found","error":"Not found"}"#),
            (400, r#"{"code":"bad_request","error":"Bad Request"}"#),
        ] {
            let (code, message, _) = read_error(status, Some(body));
            assert_ne!(code, "server_error", "{body}");
            assert_eq!(
                message, "The server could not complete this request. Try again later.",
                "{body}"
            );
        }
    }

    // CORE-026: a reply without a code (such as a proxy page) gets
    // `server_error` and a generic sentence, and its body goes to the
    // details, never to the message, even when it has an `error` or
    // validation `details`.
    #[test]
    fn a_reply_without_a_code_gets_a_generic_sentence() {
        const FAILED: &str = "The server had a problem. Try again later.";
        const REFUSED: &str = "The server could not complete this request. Try again later.";
        let cases = [
            (
                400,
                Some(r#"{"error":"bad email"}"#),
                REFUSED,
                r#"{"error":"bad email"}"#,
            ),
            (
                400,
                Some(
                    r#"{"error":"Bad Request","details":{"email":{"_errors":["Invalid email"]}}}"#,
                ),
                REFUSED,
                r#"{"error":"Bad Request","details":{"email":{"_errors":["Invalid email"]}}}"#,
            ),
            (
                502,
                Some("<html>Bad gateway</html>"),
                FAILED,
                "<html>Bad gateway</html>",
            ),
            (502, None, FAILED, "HTTP 502 Bad Gateway"),
            (401, Some("  "), REFUSED, "HTTP 401 Unauthorized"),
            (
                500,
                Some(r#"{"code":"internal_error"}"#),
                FAILED,
                r#"{"code":"internal_error"}"#,
            ),
        ];
        for (status, body, message, details) in cases {
            assert_eq!(
                read_error(status, body),
                (
                    "server_error".to_string(),
                    message.to_string(),
                    Some(details.to_string())
                ),
                "{body:?}"
            );
        }
    }

    // CORE-026: a long page is cut short in the details.
    #[test]
    fn a_long_body_is_cut_short_in_the_details() {
        let page = "é".repeat(MAX_BODY_DETAILS);
        let (_, _, details) = read_error(503, Some(&page));
        let details = details.unwrap();
        assert!(details.len() <= MAX_BODY_DETAILS + 3, "{}", details.len());
        assert!(details.ends_with("..."));
    }

    // CORE-005, API-061: feature flags are off until the API sends them.
    #[test]
    fn device_settings_feature_flags_default_to_none() {
        // An API from before feature flags (API-061) omits the field entirely.
        let without: DeviceSettingsResponse =
            serde_json::from_str(r#"{"id":"d","name":"n","platform":"linux","hash_token":"t"}"#)
                .unwrap();
        let settings = DeviceSettings::from(without);
        assert!(settings.feature_flags.is_empty());
        assert!(!settings.has_feature_flag("beta"));

        let with: DeviceSettingsResponse = serde_json::from_str(
            r#"{"id":"d","name":"n","platform":"linux","hash_token":"t","feature_flags":["beta"]}"#,
        )
        .unwrap();
        let settings = DeviceSettings::from(with);
        assert!(settings.has_feature_flag("beta"));
        assert!(!settings.has_feature_flag("other"));
    }

    // CORE-005, API-002: each wrapping key keeps its `xwing_pub_key`, and a
    // response without one still reads.
    #[test]
    fn wrapping_keys_keep_their_xwing_pub_key() {
        let response: DeviceSettingsResponse = serde_json::from_str(
            r#"{"id":"d","name":"n","platform":"p","hash_token":"t","wrapping_keys":[
                {"user_id":"new","pub_key":"a","xwing_pub_key":"b"},
                {"user_id":"old","pub_key":"c"}]}"#,
        )
        .unwrap();
        let keys: Vec<_> = DeviceSettings::from(response)
            .wrapping_keys
            .into_iter()
            .map(|k| (k.user_id, k.pub_key_base64, k.xwing_pub_key_base64))
            .collect();
        assert_eq!(
            keys,
            [
                ("new".into(), "a".into(), Some("b".into())),
                ("old".into(), "c".into(), None),
            ]
        );
    }

    /// A one-thread HTTP server on 127.0.0.1 that answers the health route
    /// with `health` under `prefix` (e.g. `""` or `"/api"`) and 404 elsewhere.
    /// Returns its `http://127.0.0.1:<port>` URL.
    fn serve_health(prefix: &'static str, health: &'static str) -> String {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                let _ = reader.read_line(&mut request_line);
                let mut header = String::new();
                while reader.read_line(&mut header).is_ok_and(|n| n > 2) {
                    header.clear();
                }
                let path = request_line.split_whitespace().nth(1).unwrap_or("");
                let (status, body) = if path == format!("{prefix}/{API_VERSION}/") {
                    ("200 OK", health)
                } else {
                    ("404 Not Found", r#"{"error":"Not found"}"#)
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        url
    }

    fn client() -> HttpApiClient {
        let config = Config::new(
            "https://default.example.org",
            "d",
            "p",
            std::env::temp_dir(),
            Duration::from_secs(60),
            Duration::from_secs(60),
        );
        HttpApiClient::new(&config).unwrap()
    }

    /// An HTTP server on 127.0.0.1 that gives each request the next of
    /// `replies`, and then returns the path and JSON body of each.
    fn serve_replies(
        replies: Vec<(&'static str, String)>,
    ) -> (
        String,
        std::thread::JoinHandle<Vec<(String, serde_json::Value)>>,
    ) {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let mut requests = Vec::new();
            for (status, body) in replies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                reader.read_line(&mut request_line).unwrap();
                let path = request_line.split_whitespace().nth(1).unwrap().to_string();
                let mut length = 0;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap();
                    }
                    if line.trim().is_empty() {
                        break;
                    }
                }
                let mut sent = vec![0; length];
                reader.read_exact(&mut sent).unwrap();
                requests.push((path, serde_json::from_slice(&sent).unwrap()));
                write!(
                    stream,
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
            requests
        });
        (url, handle)
    }

    fn link_reply(link_url: &str) -> String {
        serde_json::json!({
            "device_code": "dlt_0123",
            "user_code": "WDJB-MJHT",
            "link_url": link_url,
            "signup_url": "https://app.example.org/signup",
            "enter_url": "https://app.example.org/link",
            "expires_at": 1_765_000_006_000_i64,
            "poll_interval_seconds": 3,
        })
        .to_string()
    }

    // CORE-036: a link is asked for in the device's name and platform.
    #[test]
    fn a_device_link_is_asked_for_by_name_and_platform() {
        let (url, server) =
            serve_replies(vec![("200 OK", link_reply("https://app.example.org/l"))]);
        let link = client()
            .start_device_link(Some(&url), "Ada's laptop", "linux")
            .unwrap();
        assert_eq!(link.device_code.0, "dlt_0123");
        assert_eq!(link.user_code, "WDJB-MJHT");
        assert_eq!(link.link_url, "https://app.example.org/l");
        assert_eq!(link.expires_at_ms, 1_765_000_006_000);
        assert_eq!(link.poll_interval_seconds, 3);

        assert_eq!(
            server.join().unwrap(),
            [(
                format!("/{API_VERSION}/d/link"),
                serde_json::json!({ "name": "Ada's laptop", "platform": "linux" }),
            )]
        );
    }

    // CORE-036: the app opens these addresses, so anything but a web address
    // fails the sign-in.
    #[test]
    fn a_device_link_the_app_must_not_open_is_refused() {
        for address in ["file:///etc/passwd", "javascript:alert(1)", "/link", ""] {
            let (url, server) = serve_replies(vec![("200 OK", link_reply(address))]);
            let err = client()
                .start_device_link(Some(&url), "d", "p")
                .expect_err(address);
            assert_eq!(err.code(), "bad_server_reply", "{address}");
            server.join().unwrap();
        }
    }

    // CORE-036: a server from before device links is named as the problem.
    #[test]
    fn a_server_without_device_links_is_called_too_old() {
        let not_found = r#"{"code":"not_found","error":"We couldn't find that."}"#;
        let (url, server) = serve_replies(vec![("404 Not Found", not_found.to_string())]);
        let err = client()
            .start_device_link(Some(&url), "d", "p")
            .unwrap_err();
        assert_eq!(err.code(), "not_found");
        assert_eq!(
            err.message(),
            "This server is too old for this version of Virtue. Update the server and try again."
        );
        server.join().unwrap();
    }

    // CORE-036: plain http is only for a server reached over http.
    #[test]
    fn a_plain_http_link_needs_a_plain_http_server() {
        let link = "http://localhost:5173/link";
        assert!(is_openable(link, "http://localhost:8787"));
        assert!(!is_openable(link, "https://api.example.org"));
        assert!(is_openable(
            "https://app.example.org/link",
            "http://localhost:8787"
        ));
    }

    // CORE-036: an approved link registers the device with its code and the
    // account's email comes from the reply.
    #[test]
    fn an_approved_link_registers_with_its_device_code() {
        let registered = serde_json::json!({
            "token": "dst_0123",
            "email": "ada@example.org",
            "settings": {
                "id": "dev_0123",
                "name": "d",
                "platform": "p",
                "owner_email_verified": false,
            },
        });
        let (url, server) = serve_replies(vec![
            (
                "409 Conflict",
                r#"{"code":"link_pending","error":"This sign-in has not been approved yet."}"#
                    .to_string(),
            ),
            ("200 OK", registered.to_string()),
        ]);
        let sign_in = SignIn::Link {
            device_code: "dlt_0123".into(),
        };
        let register =
            || client().register_device(Some(&url), &sign_in, "d", "p", Some("2000"), Some("dev"));

        assert_eq!(register().unwrap_err().code(), "link_pending");
        let device = register().unwrap();
        assert_eq!(device.email.as_deref(), Some("ada@example.org"));
        assert_eq!(device.credentials.refresh_token, "dst_0123");
        assert_eq!(device.settings.owner_email_verified, Some(false));

        let sent = (
            format!("/{API_VERSION}/d/device"),
            serde_json::json!({
                "device_code": "dlt_0123",
                "name": "d",
                "platform": "p",
                "app_transaction_id": "2000",
                "device_id": "dev",
            }),
        );
        assert_eq!(server.join().unwrap(), [sent.clone(), sent]);
    }

    const HEALTH: &str =
        r#"{"name":"Virtue Initiative API","status":"ok","app_url":"https://app.example.org/"}"#;

    // CORE-028: a server is accepted when its health payload names a Virtue API.
    #[test]
    fn resolve_server_accepts_a_virtue_api_and_keeps_its_web_app() {
        let url = serve_health("", HEALTH);
        let server = client().resolve_server(&format!("  {url}/ ")).unwrap();
        assert_eq!(server.api_base_url, url);
        assert_eq!(
            server.web_app_url.as_deref(),
            Some("https://app.example.org")
        );
    }

    // CORE-028: the `/api` path is tried when the address itself is not the API.
    #[test]
    fn resolve_server_finds_the_api_under_its_api_path() {
        let url = serve_health("/api", HEALTH);
        let server = client().resolve_server(&url).unwrap();
        assert_eq!(server.api_base_url, format!("{url}/api"));
    }

    // CORE-028: a server without a web app URL is still accepted.
    #[test]
    fn resolve_server_accepts_a_server_that_names_no_web_app() {
        let url = serve_health("", r#"{"name":"Virtue Initiative API","status":"ok"}"#);
        let server = client().resolve_server(&url).unwrap();
        assert_eq!(server.web_app_url, None);
    }

    // CORE-028: a web app URL that is not a web address is dropped.
    #[test]
    fn resolve_server_drops_a_web_app_that_is_not_a_web_address() {
        let url = serve_health(
            "",
            r#"{"name":"Virtue Initiative API","status":"ok","app_url":"file:///etc"}"#,
        );
        let server = client().resolve_server(&url).unwrap();
        assert_eq!(server.web_app_url, None);
    }

    // CORE-028: something that is not a Virtue API is refused.
    #[test]
    fn resolve_server_refuses_a_server_that_is_not_virtue() {
        let url = serve_health("", r#"{"name":"Something Else","status":"ok"}"#);
        let err = client().resolve_server(&url).unwrap_err();
        assert_eq!(err.to_string(), format!("No Virtue server found at {url}."));
    }

    // CORE-028, CORE-032: a server that never replies cannot be reached,
    // which is not the same as there being no Virtue server there.
    #[test]
    fn resolve_server_reports_an_unreachable_server_as_unreachable() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let err = client().resolve_server(&url).unwrap_err();
        assert_eq!(err.code(), "cannot_reach_server");
        assert_eq!(
            err.message(),
            "Can't reach Virtue. Check your internet connection and try again."
        );
        assert!(err.details().unwrap().contains(&url), "{:?}", err.details());
    }

    // CORE-028: addresses are trimmed and `https://` is assumed.
    #[test]
    fn server_address_is_normalized() {
        assert_eq!(
            normalize_server_address("  virtue.example.org/ ").unwrap(),
            "https://virtue.example.org"
        );
        assert_eq!(
            normalize_server_address("https://virtue.example.org/api//").unwrap(),
            "https://virtue.example.org/api"
        );
    }

    // CORE-028: plain `http` is allowed only for this machine.
    #[test]
    fn server_address_must_use_https_unless_loopback() {
        for ok in [
            "http://localhost:8787",
            "http://127.0.0.1",
            "http://[::1]:8787/api",
            "HTTPS://virtue.example.org",
        ] {
            assert!(normalize_server_address(ok).is_ok(), "{ok}");
        }
        for bad in [
            "http://virtue.example.org",
            "http://localhost.example.org",
            "http://localhost:80@virtue.example.org",
            "http://[::1]@virtue.example.org",
            "ftp://virtue.example.org",
        ] {
            assert_eq!(
                normalize_server_address(bad).unwrap_err().to_string(),
                "The server address must start with https://.",
                "{bad}"
            );
        }
    }

    // CORE-028: the address itself is tried before its `/api` path.
    #[test]
    fn server_candidates_try_the_api_path_second() {
        assert_eq!(
            server_candidates("https://x.org"),
            vec!["https://x.org".to_string(), "https://x.org/api".to_string()]
        );
        assert_eq!(
            server_candidates("https://x.org/api"),
            vec!["https://x.org/api".to_string()]
        );
    }

    // CORE-005, API-068: the announcement is saved with the settings, and a
    // level this build doesn't know reads as info rather than failing them.
    #[test]
    fn device_settings_carry_the_announcement() {
        use crate::model::AnnouncementLevel;

        let parse = |extra: &str| {
            let json =
                format!(r#"{{"id":"d","name":"n","platform":"linux","hash_token":"t"{extra}}}"#);
            DeviceSettings::from(serde_json::from_str::<DeviceSettingsResponse>(&json).unwrap())
        };

        assert_eq!(parse("").announcement, None);
        assert_eq!(parse(r#","announcement":null"#).announcement, None);
        assert_eq!(
            parse(r#","announcement":{"message":"Update","url":"https://x.org","level":"urgent"}"#)
                .announcement,
            Some(DeviceAnnouncement {
                message: "Update".into(),
                url: Some("https://x.org".into()),
                level: AnnouncementLevel::Urgent,
            })
        );
        let future = parse(r#","announcement":{"message":"Hi","url":null,"level":"sparkly"}"#);
        assert_eq!(future.announcement.unwrap().level, AnnouncementLevel::Info);
    }

    // CORE-005: every API request carries the app version.
    #[test]
    fn requests_send_the_app_version_header() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut buf = [0u8; 1024];
            while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                let n = stream.read(&mut buf).unwrap();
                if n == 0 {
                    break;
                }
                request.extend_from_slice(&buf[..n]);
            }
            let body = r#"{"id":"d","name":"n","platform":"linux","hash_token":"t"}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            String::from_utf8_lossy(&request).to_lowercase()
        });

        let config = Config::new(
            format!("http://127.0.0.1:{port}"),
            "test-device",
            "linux",
            std::path::PathBuf::from("/tmp/virtue-api-version-test"),
            Duration::from_secs(300),
            Duration::from_secs(60),
        );
        HttpApiClient::new(&config)
            .unwrap()
            .get_device_settings(None, "dst_token")
            .unwrap();

        let request = server.join().unwrap();
        assert!(
            request.contains(&format!("\r\nx-virtue-version: {APP_VERSION}\r\n")),
            "{request}"
        );
    }

    // CORE-029: the check domain is read from the settings; a blank one means no check.
    #[test]
    fn device_settings_dns_filter_domain_is_trimmed_and_blank_means_none() {
        let cases = [
            (r#""#, None),
            (r#","dns_filter_domain":null"#, None),
            (r#","dns_filter_domain":"  ""#, None),
            (
                r#","dns_filter_domain":"blocked.example""#,
                Some("blocked.example"),
            ),
            (
                r#","dns_filter_domain":" blocked.example ""#,
                Some("blocked.example"),
            ),
        ];
        for (field, expected) in cases {
            let json =
                format!(r#"{{"id":"d","name":"n","platform":"linux","hash_token":"t"{field}}}"#);
            let response: DeviceSettingsResponse = serde_json::from_str(&json).unwrap();
            let settings = DeviceSettings::from(response);
            assert_eq!(settings.dns_filter_domain.as_deref(), expected, "{json}");
        }
    }
}

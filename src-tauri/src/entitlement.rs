//! Local Ultimate access uses the active period and, outside iOS, the release cutoff.
//! Cloud access includes active trials. A retained version alone only unlocks local features.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Runtime, State};

#[cfg(desktop)]
use crate::common::console;

/// Release date of the running app version (UTC, `YYYY-MM-DD`). The release
/// workflow stamps the build date via the `APP_RELEASE_DATE` env var; the
/// fallback only covers local/dev builds — bump it on release. A version
/// stays unlocked forever when `APP_RELEASE_DATE <= versionLockHorizon`.
pub const APP_RELEASE_DATE: &str = match option_env!("APP_RELEASE_DATE") {
    Some(date) => date,
    None => "2026-09-11",
};

/// Minimum interval between two network refreshes (contract rule 2).
pub const REFRESH_MIN_INTERVAL_MS: i64 = 5 * 60 * 1000;

pub const ENTITLEMENT_ERROR_TYPE: &str = "ENTITLEMENT_REQUIRED";

/// Session health carried on every view — the single source the frontend
/// derives the login CTA and degraded plan display from (replacing lastError
/// string matching):
/// - `signed-in`: the lease/token pair is believed to still serve.
/// - `expired`: the server or the dead token+leaseless combination says
///   re-login is required.
/// - `anonymous`: no credentials at all in this session store.
pub const SESSION_PHASE_SIGNED_IN: &str = "signed-in";
pub const SESSION_PHASE_EXPIRED: &str = "expired";
pub const SESSION_PHASE_ANONYMOUS: &str = "anonymous";

enum SubscriptionsError {
    /// 401 — the access token expired; a session refresh may recover.
    Unauthorized,
    Other(String),
}

/// Days since 1970-01-01 for a civil UTC date (Howard Hinnant's algorithm).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Parse an RFC3339 timestamp (`Z` or `±HH:MM` offset, optional fractional
/// seconds) into unix milliseconds.
pub fn parse_rfc3339_ms(value: &str) -> Option<i64> {
    let value = value.trim();
    let bytes = value.as_bytes();
    if bytes.len() < 19 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year: i64 = value.get(0..4)?.parse().ok()?;
    let month: i64 = value.get(5..7)?.parse().ok()?;
    let day: i64 = value.get(8..10)?.parse().ok()?;
    let hour: i64 = value.get(11..13)?.parse().ok()?;
    let minute: i64 = value.get(14..16)?.parse().ok()?;
    let second: i64 = value.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }

    let mut rest = value.get(19..)?;
    let mut millis = 0i64;
    if rest.starts_with('.') {
        let frac_end = rest[1..]
            .find(|c: char| !c.is_ascii_digit())
            .map(|i| i + 1)
            .unwrap_or(rest.len());
        let digits = &rest[1..frac_end];
        if digits.is_empty() {
            return None;
        }
        let scaled = format!("{:0<3}", &digits[..digits.len().min(3)]);
        millis = scaled.parse().ok()?;
        rest = &rest[frac_end..];
    }

    let offset_ms = match rest {
        "" | "Z" | "z" => 0,
        _ => {
            let sign = match rest.as_bytes()[0] {
                b'+' => 1,
                b'-' => -1,
                _ => return None,
            };
            let offset = &rest[1..];
            if offset.len() != 5 || offset.as_bytes()[2] != b':' {
                return None;
            }
            let oh: i64 = offset.get(0..2)?.parse().ok()?;
            let om: i64 = offset.get(3..5)?.parse().ok()?;
            sign * (oh * 3600 + om * 60) * 1000
        }
    };

    Some(
        (days_from_civil(year, month, day) * 86_400 + hour * 3600 + minute * 60 + second) * 1000
            + millis
            - offset_ms,
    )
}

/// Parse a `YYYY-MM-DD` UTC date into unix milliseconds (start of day).
pub fn parse_date_utc_ms(value: &str) -> Option<i64> {
    let trimmed = value.trim();
    if trimmed.len() != 10 {
        return parse_rfc3339_ms(trimmed);
    }
    let year: i64 = trimmed.get(0..4)?.parse().ok()?;
    let month: i64 = trimmed.get(5..7)?.parse().ok()?;
    let day: i64 = trimmed.get(8..10)?.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    Some(days_from_civil(year, month, day) * 86_400 * 1000)
}

pub fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SubscriptionCache {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    session_hash: Option<String>,
    pub fetched_at_ms: i64,
    #[serde(rename = "ultimateExpiresAt")]
    pub ultimate_expires_at: Option<String>,
    #[serde(rename = "cloudExpiresAt")]
    pub cloud_expires_at: Option<String>,
    #[serde(rename = "paidExpiresAt", default)]
    pub paid_expires_at: Option<String>,
    #[serde(rename = "versionLockHorizon")]
    pub version_lock_horizon: Option<String>,
    #[serde(rename = "cancelScheduledAt")]
    pub cancel_scheduled_at: Option<String>,
}

/// Pure entitlement decision — no transport or caching semantics.
pub struct EntitlementDecision {
    /// Active local benefit, including trials.
    pub ultimate_active: bool,
    pub cloud_active: bool,
    /// This app release falls under the version lock — permanent offline
    /// access to local Ultimate features.
    pub version_locked: bool,
    /// `ultimateActive || versionLocked` — the gate for local features.
    pub local_ultimate: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntitlementView {
    /// Active local benefit, including trials.
    pub ultimate_active: bool,
    pub cloud_active: bool,
    /// This app release falls under the version lock — permanent offline
    /// access to local Ultimate features.
    pub version_locked: bool,
    /// `ultimateActive || versionLocked` — the gate for local features.
    pub local_ultimate: bool,
    pub app_release_date: &'static str,
    pub cloud_expires_at: Option<String>,
    pub paid_expires_at: Option<String>,
    pub ultimate_expires_at: Option<String>,
    pub version_lock_horizon: Option<String>,
    pub cancel_scheduled_at: Option<String>,
    /// True when the view was derived from the cached last success instead
    /// of a fresh network response (offline / degraded / throttled).
    pub cached: bool,
    pub fetched_at_ms: Option<i64>,
    /// Session health verdict (`SESSION_PHASE_*`) — see the constant docs.
    pub session_phase: &'static str,
    pub last_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refreshed_session: Option<crate::session::RefreshedSession>,
}

/// Pure entitlement decision. Fail-closed: an unparseable release date or
/// missing horizon locks the release out of version-locked features.
pub fn compute_entitlement(cache: Option<&SubscriptionCache>, now_ms: i64) -> EntitlementDecision {
    let cutoff = if cfg!(target_os = "ios") {
        None
    } else {
        parse_date_utc_ms(APP_RELEASE_DATE)
    };
    decide_entitlement(cache, now_ms, cutoff)
}

fn decide_entitlement(
    cache: Option<&SubscriptionCache>,
    now_ms: i64,
    release_ms: Option<i64>,
) -> EntitlementDecision {
    let active = |deadline: Option<&str>| {
        deadline
            .and_then(parse_rfc3339_ms)
            .is_some_and(|expires_at| expires_at > now_ms)
    };
    let ultimate_active = active(cache.and_then(|c| c.ultimate_expires_at.as_deref()));
    let cloud_active = active(cache.and_then(|c| c.cloud_expires_at.as_deref()));
    let version_locked = match (release_ms, cache) {
        (Some(release_ms), Some(cache)) => cache
            .version_lock_horizon
            .as_deref()
            .and_then(parse_rfc3339_ms)
            .is_some_and(|horizon| release_ms <= horizon),
        _ => false,
    };
    EntitlementDecision {
        ultimate_active,
        cloud_active,
        version_locked,
        local_ultimate: ultimate_active || version_locked,
    }
}

#[cfg(any(target_os = "ios", test))]
fn store_session_hash(handle: &str) -> String {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use sha2::{Digest, Sha256};
    URL_SAFE_NO_PAD.encode(Sha256::digest(handle.as_bytes()))
}

pub struct EntitlementState {
    cache: Mutex<Option<SubscriptionCache>>,
    last_success_ms: Mutex<i64>,
    cache_path: Mutex<Option<PathBuf>>,
    #[cfg(any(target_os = "ios", test))]
    store_session: Mutex<Option<String>>,
    /// A persisted cache proves nothing about the current session.
    session_confirmed: AtomicBool,
}

impl EntitlementState {
    pub fn load(cache_path: Option<PathBuf>) -> Self {
        let cache = cache_path.as_ref().and_then(|path| {
            std::fs::read_to_string(path)
                .ok()
                .and_then(|raw| serde_json::from_str::<SubscriptionCache>(&raw).ok())
        });
        EntitlementState {
            cache: Mutex::new(cache),
            last_success_ms: Mutex::new(0),
            cache_path: Mutex::new(cache_path),
            #[cfg(any(target_os = "ios", test))]
            store_session: Mutex::new(None),
            session_confirmed: AtomicBool::new(false),
        }
    }

    #[cfg(any(target_os = "ios", test))]
    pub(crate) fn bind_store_session(&self, path: PathBuf, handle: Option<&str>) {
        let mut active = self.store_session.lock().unwrap_or_else(|e| e.into_inner());
        if active.as_deref() == handle {
            return;
        }
        // Restore only a cache written by this Keychain session. A fresh login
        // must wait for its own response, even if the previous app was killed.
        if active.is_some() {
            self.clear();
        }
        let restored = handle.and_then(|id| {
            let hash = store_session_hash(id);
            Self::load(Some(path.clone()))
                .cache
                .into_inner()
                .unwrap_or_else(|e| e.into_inner())
                .filter(|cache| cache.session_hash.as_deref() == Some(hash.as_str()))
        });
        *self.cache_path.lock().unwrap_or_else(|e| e.into_inner()) = Some(path);
        *self.cache.lock().unwrap_or_else(|e| e.into_inner()) = restored;
        *active = handle.map(str::to_owned);
    }

    #[cfg(any(target_os = "ios", test))]
    fn commit_store_refresh(
        &self,
        handle: &str,
        mut cache: SubscriptionCache,
    ) -> Result<(), String> {
        let active = self.store_session.lock().unwrap_or_else(|e| e.into_inner());
        if active.as_deref() != Some(handle) {
            return Err(crate::session::session_rejected_error(
                "Mobile session changed",
            ));
        }
        cache.session_hash = Some(store_session_hash(handle));
        self.set_cache(cache);
        Ok(())
    }

    fn commit_refresh(&self, _token: &str, cache: SubscriptionCache) -> Result<(), String> {
        #[cfg(target_os = "ios")]
        return self.commit_store_refresh(_token, cache);
        #[cfg(not(target_os = "ios"))]
        {
            self.set_cache(cache);
            Ok(())
        }
    }

    pub fn confirm_session(&self) {
        self.session_confirmed.store(true, Ordering::SeqCst);
    }

    pub fn session_confirmed(&self) -> bool {
        self.session_confirmed.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn grant_active_plan_for_test(&self) {
        self.set_cache(SubscriptionCache {
            session_hash: None,
            fetched_at_ms: now_unix_ms(),
            ultimate_expires_at: Some("2999-01-01T00:00:00.000Z".to_string()),
            cloud_expires_at: Some("2999-01-01T00:00:00.000Z".to_string()),
            paid_expires_at: Some("2999-01-01T00:00:00.000Z".to_string()),
            version_lock_horizon: None,
            cancel_scheduled_at: None,
        });
    }

    fn set_cache(&self, cache: SubscriptionCache) {
        if let Ok(raw) = serde_json::to_string(&cache) {
            if let Ok(path) = self.cache_path.lock() {
                if let Some(path) = path.as_ref() {
                    let _ = std::fs::write(path, raw);
                }
            }
        }
        *self.cache.lock().unwrap_or_else(|e| e.into_inner()) = Some(cache);
        *self
            .last_success_ms
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = now_unix_ms();
    }

    pub fn view(
        &self,
        cached: bool,
        last_error: Option<String>,
        session_phase: &'static str,
    ) -> EntitlementView {
        let binding = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        let decision = compute_entitlement(binding.as_ref(), now_unix_ms());
        EntitlementView {
            ultimate_active: decision.ultimate_active,
            cloud_active: decision.cloud_active,
            cloud_expires_at: binding.as_ref().and_then(|c| c.cloud_expires_at.clone()),
            paid_expires_at: binding.as_ref().and_then(|c| c.paid_expires_at.clone()),
            version_locked: decision.version_locked,
            local_ultimate: decision.local_ultimate,
            app_release_date: APP_RELEASE_DATE,
            ultimate_expires_at: binding.as_ref().and_then(|c| c.ultimate_expires_at.clone()),
            version_lock_horizon: binding
                .as_ref()
                .and_then(|c| c.version_lock_horizon.clone()),
            cancel_scheduled_at: binding.as_ref().and_then(|c| c.cancel_scheduled_at.clone()),
            cached,
            fetched_at_ms: binding.as_ref().map(|c| c.fetched_at_ms),
            session_phase,
            last_error,
            refreshed_session: None,
        }
    }

    pub fn local_entitled(&self) -> bool {
        self.view(true, None, SESSION_PHASE_SIGNED_IN)
            .local_ultimate
    }

    /// Wipe the cached entitlement (logout): memory + persisted cache file.
    pub fn clear(&self) {
        *self.cache.lock().unwrap_or_else(|e| e.into_inner()) = None;
        *self
            .last_success_ms
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = 0;
        self.session_confirmed.store(false, Ordering::SeqCst);
        if let Ok(path) = self.cache_path.lock() {
            if let Some(path) = path.as_ref() {
                let _ = std::fs::remove_file(path);
            }
        }
    }

    fn last_success_ms(&self) -> i64 {
        *self
            .last_success_ms
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    fn refresh_throttled(&self) -> bool {
        now_unix_ms() - self.last_success_ms() < REFRESH_MIN_INTERVAL_MS
    }
}

pub fn entitlement_required_error(feature: &str) -> String {
    json!({
        "status": 403,
        "error_type": ENTITLEMENT_ERROR_TYPE,
        "message": format!("'{feature}' requires an Ultimate subscription"),
    })
    .to_string()
}

/// Rust-side gate for local Ultimate features. Commands return the
/// `ENTITLEMENT_REQUIRED` error and the frontend only guides.
pub fn ensure_local_ultimate(state: &EntitlementState, feature: &str) -> Result<(), String> {
    if state.local_entitled() {
        Ok(())
    } else {
        Err(entitlement_required_error(feature))
    }
}

pub(crate) fn gate_ssh_tunnel<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    use tauri::Manager;
    let state = app.state::<EntitlementState>();
    if !state.session_confirmed() {
        return Err(entitlement_required_error("SSH tunnel"));
    }
    ensure_local_ultimate(&state, "SSH tunnel")
}

#[cfg(any(mobile, test))]
fn mobile_entitlements<'a>(
    payload: &'a serde_json::Value,
    owner: &str,
) -> Result<&'a serde_json::Value, SubscriptionsError> {
    let data = &payload["data"];
    if owner.is_empty() || payload["code"] != 2000 || data["accountId"].as_str() != Some(owner) {
        return Err(SubscriptionsError::Other(
            "Invalid mobile entitlement response".into(),
        ));
    }
    Ok(data)
}

async fn fetch_subscriptions(token: &str) -> Result<SubscriptionCache, SubscriptionsError> {
    #[cfg(mobile)]
    let (request, (token, owner)) = (
        crate::mobile_account::request(reqwest::Method::GET, "/api/v1/entitlements")
            .await
            .map_err(SubscriptionsError::Other)?,
        crate::mobile_account::access_with_owner(token)
            .await
            .map_err(|err| {
                if err.contains(crate::session::SESSION_REJECTED_ERROR_TYPE) {
                    SubscriptionsError::Unauthorized
                } else {
                    SubscriptionsError::Other("Device storage unavailable".into())
                }
            })?,
    );
    #[cfg(desktop)]
    let request =
        console::client().get(format!("{}/api/v1/subscriptions", console::api_base_url()));
    let response = request
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| SubscriptionsError::Other(format!("network error: {e}")))?;
    let status = response.status();
    if !status.is_success() {
        if status == reqwest::StatusCode::UNAUTHORIZED {
            return Err(SubscriptionsError::Unauthorized);
        }
        return Err(SubscriptionsError::Other(format!(
            "subscriptions endpoint returned HTTP {status}"
        )));
    }
    let payload: serde_json::Value = response
        .json()
        .await
        .map_err(|e| SubscriptionsError::Other(format!("invalid subscriptions payload: {e}")))?;

    // geekfun API envelope: {code, messages, data} — unwrap before parsing
    #[cfg(mobile)]
    let body = mobile_entitlements(&payload, &owner)?;
    #[cfg(desktop)]
    let body = payload.get("data").unwrap_or(&payload);
    Ok(parse_subscriptions_payload(body, now_unix_ms()))
}

/// Map a subscription or entitlement response onto the persisted cache shape — pure
/// so the server contract stays unit-testable without HTTP.
fn parse_subscriptions_payload(
    payload: &serde_json::Value,
    fetched_at_ms: i64,
) -> SubscriptionCache {
    let field = |name: &str| {
        payload
            .get(name)
            .and_then(|v| v.as_str())
            .filter(|v| !v.is_empty())
            .map(str::to_string)
    };
    SubscriptionCache {
        session_hash: None,
        fetched_at_ms,
        ultimate_expires_at: field("ultimateExpiresAt"),
        cloud_expires_at: field("cloudExpiresAt"),
        // Older servers granted cloud access only for paid subscriptions.
        paid_expires_at: if payload.get("paidExpiresAt").is_some() {
            field("paidExpiresAt")
        } else {
            field("cloudExpiresAt")
        },
        version_lock_horizon: field("versionLockHorizon"),
        cancel_scheduled_at: payload
            .get("subscription")
            .and_then(|s| s.get("cancelScheduledAt"))
            .and_then(|v| v.as_str())
            .filter(|v| !v.is_empty())
            .map(str::to_string),
    }
}

/// No session means no entitlement: drop the cache rather than serve it.
fn anonymous_view(state: &EntitlementState) -> EntitlementView {
    state.clear();
    state.view(
        true,
        Some("not logged in".to_string()),
        SESSION_PHASE_ANONYMOUS,
    )
}

/// Transport-level entitlement refresh: classify the network outcome and
/// resolve it onto a view. A transparent rotation never blocks the caller —
/// the rotated successor rides back as `Some(session)` so the command layer
/// can broadcast it to the frontend session store. Deliberate lease
/// rejections propagate as the structured `SESSION_REJECTED` error.
/// Tauri-runtime-free so the phase exits stay unit-testable over wiremock.
async fn refresh_entitlement_core(
    token: &str,
    refresh_token: Option<&str>,
    force: bool,
    state: &EntitlementState,
    session_state: &crate::session::SessionState,
    identity: &crate::device_activation::DeviceIdentityState,
) -> Result<(EntitlementView, Option<crate::session::RefreshedSession>), String> {
    if token.trim().is_empty() {
        return Ok((anonymous_view(state), None));
    }
    #[cfg(target_os = "ios")]
    if state
        .store_session
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_deref()
        != Some(token)
    {
        return Err(crate::session::session_rejected_error(
            "Mobile session changed",
        ));
    }
    state.confirm_session();
    if !force && state.refresh_throttled() {
        return Ok((state.view(true, None, SESSION_PHASE_SIGNED_IN), None));
    }
    match fetch_subscriptions(token.trim()).await {
        Ok(cache) => {
            state.commit_refresh(token, cache)?;
            Ok((state.view(false, None, SESSION_PHASE_SIGNED_IN), None))
        }
        Err(SubscriptionsError::Unauthorized) => {
            let lease = refresh_token.unwrap_or("").trim();
            if lease.is_empty() {
                return Ok((
                    state.view(
                        true,
                        Some("session expired".to_string()),
                        SESSION_PHASE_EXPIRED,
                    ),
                    None,
                ));
            }
            match crate::session::rotate_session(session_state, lease, &identity.payload()).await {
                Ok(refreshed) => match fetch_subscriptions(&refreshed.access_token).await {
                    Ok(cache) => {
                        state.commit_refresh(token, cache)?;
                        Ok((
                            state.view(false, None, SESSION_PHASE_SIGNED_IN),
                            Some(refreshed),
                        ))
                    }
                    Err(_) => Ok((
                        state.view(
                            true,
                            Some("session refresh failed".to_string()),
                            SESSION_PHASE_SIGNED_IN,
                        ),
                        Some(refreshed),
                    )),
                },
                Err(err) => {
                    if err.contains(crate::session::SESSION_REJECTED_ERROR_TYPE) {
                        Err(err)
                    } else {
                        Ok((state.view(true, Some(err), SESSION_PHASE_SIGNED_IN), None))
                    }
                }
            }
        }
        Err(SubscriptionsError::Other(err)) => {
            Ok((state.view(true, Some(err), SESSION_PHASE_SIGNED_IN), None))
        }
    }
}

/// Refresh entitlements from the server. Network/5xx failures degrade to the
/// cached view (contract rule 5); a 401 triggers one transparent session
/// refresh (rotating the stored lease) before giving up — only then does the
/// cached view carry the error.
#[tauri::command]
pub async fn refresh_entitlement(
    token: String,
    refresh_token: Option<String>,
    force: bool,
    state: State<'_, EntitlementState>,
    session_state: State<'_, crate::session::SessionState>,
    identity: State<'_, crate::device_activation::DeviceIdentityState>,
    app: AppHandle,
) -> Result<EntitlementView, String> {
    let (view, rotated) = refresh_entitlement_core(
        &token,
        refresh_token.as_deref(),
        force,
        &state,
        &session_state,
        &identity,
    )
    .await?;
    Ok(settle_refresh(view, rotated, &app))
}

pub(crate) fn settle_refresh<R: Runtime>(
    mut view: EntitlementView,
    rotated: Option<crate::session::RefreshedSession>,
    app: &AppHandle<R>,
) -> EntitlementView {
    if let Some(refreshed) = rotated {
        view.refreshed_session = Some(refreshed.clone());
        let _ = app.emit(
            "session-refreshed",
            json!({
                "accessToken": refreshed.access_token,
                "refreshToken": refreshed.refresh_token,
                "previousRefreshToken": refreshed.previous_refresh_token,
            }),
        );
    }
    if view.session_phase != SESSION_PHASE_EXPIRED {
        crate::mcp_bridge::sync_with_entitlement(app);
    }
    view
}

#[tauri::command]
pub fn get_entitlement(
    token_present: Option<bool>,
    state: State<'_, EntitlementState>,
    app: AppHandle,
) -> EntitlementView {
    entitlement_view_for_token(token_present, &state, &app)
}

pub(crate) fn entitlement_view_for_token<R: Runtime>(
    token_present: Option<bool>,
    state: &EntitlementState,
    app: &AppHandle<R>,
) -> EntitlementView {
    if token_present == Some(true) {
        state.confirm_session();
        crate::mcp_bridge::sync_with_entitlement(app);
    }
    // Cached read without a session verdict — the frontend derives the phase
    // from token facts and the next refresh corrects it.
    state.view(true, None, SESSION_PHASE_SIGNED_IN)
}

/// Seed the entitlement cache from the login handoff so the plan shows
/// instantly; the regular refresh remains the source of truth.
#[tauri::command]
pub fn seed_entitlement(
    ultimate_expires_at: Option<String>,
    version_lock_horizon: Option<String>,
    cancel_scheduled_at: Option<String>,
    state: State<'_, EntitlementState>,
) -> EntitlementView {
    seed_cache(
        &state,
        ultimate_expires_at,
        version_lock_horizon,
        cancel_scheduled_at,
    )
}

fn seed_cache(
    state: &EntitlementState,
    ultimate_expires_at: Option<String>,
    version_lock_horizon: Option<String>,
    cancel_scheduled_at: Option<String>,
) -> EntitlementView {
    if ultimate_expires_at.is_some() || version_lock_horizon.is_some() {
        state.set_cache(SubscriptionCache {
            session_hash: None,
            fetched_at_ms: now_unix_ms(),
            ultimate_expires_at,
            cloud_expires_at: None,
            paid_expires_at: None,
            version_lock_horizon,
            cancel_scheduled_at,
        });
    }
    state.view(true, None, SESSION_PHASE_SIGNED_IN)
}

/// Called on logout — entitlements are account-scoped, so the cached state
/// must not outlive the session (a different account on the same machine
/// must not inherit the previous account's version lock).
#[tauri::command]
pub fn clear_entitlement(state: State<'_, EntitlementState>, app: AppHandle) -> EntitlementView {
    reset_entitlement(&state, &app)
}

pub(crate) fn reset_entitlement<R: Runtime>(
    state: &EntitlementState,
    app: &AppHandle<R>,
) -> EntitlementView {
    state.clear();
    crate::mcp_bridge::sync_with_entitlement(app);
    state.view(true, None, SESSION_PHASE_ANONYMOUS)
}

#[cfg(test)]
mod tests {
    #[test]
    fn cached_store_access_is_bound_to_both_the_environment_and_the_login() {
        let dir = tempfile::tempdir().unwrap();
        let production = dir.path().join("production");
        let sandbox = dir.path().join("sandbox");
        let paid = || cache(Some("2999-01-01T00:00:00.000Z"), None).unwrap();
        let first = EntitlementState::load(None);
        first.bind_store_session(production.clone(), Some("alice"));
        first.commit_store_refresh("alice", paid()).unwrap();
        assert!(!std::fs::read_to_string(&production)
            .unwrap()
            .contains("alice"));

        let test = EntitlementState::load(None);
        test.bind_store_session(sandbox, Some("alice"));
        assert!(test.cache.lock().unwrap().is_none());
        let other = EntitlementState::load(None);
        other.bind_store_session(production.clone(), Some("bob"));
        assert!(other.cache.lock().unwrap().is_none());
        let restored = EntitlementState::load(None);
        restored.bind_store_session(production.clone(), Some("alice"));
        assert!(restored.cache.lock().unwrap().is_some());
        assert!(!restored.session_confirmed());
        restored.bind_store_session(production.clone(), Some("bob"));
        assert!(restored.commit_store_refresh("alice", paid()).is_err());
        assert!(restored.cache.lock().unwrap().is_none());
        restored.commit_store_refresh("bob", paid()).unwrap();
        restored.bind_store_session(production.clone(), None);
        assert!(restored.commit_store_refresh("bob", paid()).is_err());
        assert!(!production.exists());
    }

    #[test]
    fn mobile_entitlement_requires_a_successful_response_for_the_current_account() {
        let result = json!({"code":2000,"data":{"accountId":"alice"}});
        assert!(mobile_entitlements(&result, "alice").is_ok());
        assert!(mobile_entitlements(&result, "bob").is_err());
        assert!(mobile_entitlements(&json!({"code":2000,"data":{}}), "alice").is_err());
        assert!(
            mobile_entitlements(&json!({"code":4003,"data":{"accountId":"alice"}}), "alice")
                .is_err()
        );
    }

    use super::*;
    use tauri::Manager;

    const NOW: i64 = 1_760_000_000_000; // 2025-10-09T06:13:20Z

    /// One shared mock server per test binary — each test registers its own
    /// mocks keyed by a unique bearer token (or refresh-lease body), so
    /// registrations never cross-match.
    async fn console_server() -> &'static wiremock::MockServer {
        use tokio::sync::OnceCell;
        static SERVER: OnceCell<&'static wiremock::MockServer> = OnceCell::const_new();
        SERVER
            .get_or_init(|| async {
                let server = wiremock::MockServer::start().await;
                std::env::set_var("DOCKIT_CONSOLE_API_URL", server.uri());
                let leaked: &'static wiremock::MockServer = &*Box::leak(Box::new(server));
                leaked
            })
            .await
    }

    fn identity_state(tag: &str) -> crate::device_activation::DeviceIdentityState {
        crate::device_activation::DeviceIdentityState::load(temp_dir(tag))
    }

    fn mock_refresh_lease(lease: &str, status: u16, body: serde_json::Value) -> wiremock::Mock {
        struct BodyContains(String);
        impl wiremock::Match for BodyContains {
            fn matches(&self, request: &wiremock::Request) -> bool {
                let needle = self.0.as_bytes();
                request
                    .body
                    .as_slice()
                    .windows(needle.len())
                    .any(|window| window == needle)
            }
        }
        wiremock::Mock::given(wiremock::matchers::method("POST"))
            .and(wiremock::matchers::path("/api/v1/auth/refresh"))
            .and(BodyContains(lease.to_string()))
            .respond_with(wiremock::ResponseTemplate::new(status).set_body_json(body))
    }

    fn mock_subscriptions(token: &str, status: u16, body: serde_json::Value) -> wiremock::Mock {
        wiremock::Mock::given(wiremock::matchers::method("GET"))
            .and(wiremock::matchers::path("/api/v1/subscriptions"))
            .and(wiremock::matchers::header(
                "Authorization",
                format!("Bearer {token}"),
            ))
            .respond_with(wiremock::ResponseTemplate::new(status).set_body_json(body))
    }

    fn cache(ultimate: Option<&str>, horizon: Option<&str>) -> Option<SubscriptionCache> {
        Some(SubscriptionCache {
            session_hash: None,
            fetched_at_ms: NOW,
            ultimate_expires_at: ultimate.map(str::to_string),
            cloud_expires_at: None,
            paid_expires_at: None,
            version_lock_horizon: horizon.map(str::to_string),
            cancel_scheduled_at: None,
        })
    }

    #[tokio::test]
    async fn a_transient_rotation_failure_can_retry_the_same_lease() {
        let server = console_server().await;
        let lease = format!("transient-{}", uuid::Uuid::new_v4().simple());
        let state = crate::session::SessionState::default();
        let identity = identity_state("transient-rotation").payload();
        let failure = mock_refresh_lease(&lease, 503, json!({ "code": 5000 }))
            .expect(1)
            .mount_as_scoped(server)
            .await;
        assert!(crate::session::rotate_session(&state, &lease, &identity)
            .await
            .is_err());
        drop(failure);
        let success = mock_refresh_lease(
            &lease,
            200,
            json!({
                "code": 2000,
                "data": { "access_token": "next-access", "refresh_token": "next-lease" }
            }),
        )
        .expect(1)
        .mount_as_scoped(server)
        .await;
        let rotated = crate::session::rotate_session(&state, &lease, &identity)
            .await
            .expect("retry after transient failure");
        assert_eq!(rotated.previous_refresh_token, lease);
        drop(success);
    }

    #[tokio::test]
    async fn concurrent_rotations_share_the_successor_without_replaying_the_lease() {
        let server = console_server().await;
        let lease = format!("concurrent-{}", uuid::Uuid::new_v4().simple());
        let response = mock_refresh_lease(
            &lease,
            200,
            json!({
                "code": 2000,
                "data": { "access_token": "next-access", "refresh_token": "next-lease" }
            }),
        )
        .expect(1)
        .mount_as_scoped(server)
        .await;
        let state = crate::session::SessionState::default();
        let identity = identity_state("concurrent-rotation").payload();
        let (first, second) = tokio::join!(
            crate::session::rotate_session(&state, &lease, &identity),
            crate::session::rotate_session(&state, &lease, &identity),
        );
        let first = first.expect("first rotation");
        let second = second.expect("shared rotation");
        assert_eq!(first.refresh_token, second.refresh_token);
        assert_eq!(second.previous_refresh_token, lease);
        drop(response);
    }

    #[test]
    fn parse_rfc3339_handles_utc_millis_and_offsets() {
        assert_eq!(parse_rfc3339_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(
            parse_rfc3339_ms("2026-10-09T00:00:00.000Z"),
            Some(1_791_504_000_000)
        );
        assert_eq!(
            parse_rfc3339_ms("2026-10-09T00:00:00Z"),
            parse_rfc3339_ms("2026-10-09T08:00:00+08:00")
        );
        assert_eq!(
            parse_rfc3339_ms("2026-10-09T00:00:00.5Z"),
            Some(1_791_504_000_500)
        );
        assert_eq!(parse_rfc3339_ms("not-a-date"), None);
        assert_eq!(parse_rfc3339_ms("2026-13-09T00:00:00Z"), None);
    }

    #[test]
    fn cloud_deadline_is_independent_of_local_access_and_excludes_the_expiry_instant() {
        let payload = json!({
            "ultimateExpiresAt": "2030-01-01T00:00:00Z",
            "cloudExpiresAt": "2028-01-01T00:00:00Z",
            "versionLockHorizon": "2029-01-01T00:00:00Z"
        });
        let cache = parse_subscriptions_payload(&payload, NOW);
        let end = parse_rfc3339_ms("2028-01-01T00:00:00Z").unwrap();
        assert!(decide_entitlement(Some(&cache), end - 1, None).cloud_active);
        let at_expiry = decide_entitlement(Some(&cache), end, Some(NOW));
        assert!(at_expiry.ultimate_active && at_expiry.local_ultimate);
        assert!(!at_expiry.cloud_active);
        let locked = decide_entitlement(Some(&cache), i64::MAX, Some(NOW));
        assert!(locked.version_locked && locked.local_ultimate && !locked.cloud_active);
    }

    #[test]
    fn a_legacy_cache_or_invalid_cloud_expiry_does_not_grant_cloud_access() {
        let legacy = json!({"fetched_at_ms": NOW, "ultimateExpiresAt":"2030-01-01T00:00:00Z"});
        let old: SubscriptionCache = serde_json::from_value(legacy).unwrap();
        let decision = compute_entitlement(Some(&old), NOW);
        assert!(decision.local_ultimate && !decision.cloud_active);
        for expiry in [json!(null), json!(""), json!("not-a-date")] {
            let cache = parse_subscriptions_payload(&json!({"cloudExpiresAt": expiry}), NOW);
            assert!(!compute_entitlement(Some(&cache), NOW).cloud_active);
        }
    }

    #[test]
    fn trial_cloud_access_does_not_confirm_a_paid_purchase() {
        let until = "2099-01-01T00:00:00Z";
        let trial = parse_subscriptions_payload(
            &json!({
                "ultimateExpiresAt": until, "cloudExpiresAt": until, "paidExpiresAt": null,
            }),
            NOW,
        );
        assert!(compute_entitlement(Some(&trial), NOW).cloud_active);
        assert_eq!(trial.paid_expires_at, None);
        let legacy = parse_subscriptions_payload(&json!({"cloudExpiresAt": until}), NOW);
        assert_eq!(legacy.paid_expires_at.as_deref(), Some(until));
    }

    #[test]
    fn trial_is_active_but_never_version_locked() {
        let decision =
            compute_entitlement(cache(Some("2026-10-09T00:00:00.000Z"), None).as_ref(), NOW);
        assert!(decision.ultimate_active);
        assert!(!decision.version_locked);
        assert!(decision.local_ultimate);
    }

    #[test]
    fn expired_trial_without_horizon_falls_back_to_free() {
        let decision =
            compute_entitlement(cache(Some("2020-01-01T00:00:00.000Z"), None).as_ref(), NOW);
        assert!(!decision.ultimate_active);
        assert!(!decision.version_locked);
        assert!(!decision.local_ultimate);
    }

    #[test]
    fn ios_uses_active_access_even_when_the_account_has_a_desktop_cutoff() {
        let mut record = cache(
            Some("2020-01-01T00:00:00.000Z"),
            Some("2999-01-01T00:00:00.000Z"),
        )
        .unwrap();
        let expired = decide_entitlement(Some(&record), NOW, None);
        assert!(!expired.ultimate_active && !expired.local_ultimate && !expired.version_locked);
        record.ultimate_expires_at = Some("2999-01-01T00:00:00.000Z".to_string());
        let paid = decide_entitlement(Some(&record), NOW, None);
        assert!(paid.ultimate_active && paid.local_ultimate && !paid.version_locked);
    }

    #[test]
    #[cfg(not(target_os = "ios"))]
    fn expired_subscription_stays_version_locked_for_older_releases() {
        let decision = compute_entitlement(
            cache(
                Some("2020-01-01T00:00:00.000Z"),
                Some("2027-01-01T00:00:00.000Z"),
            )
            .as_ref(),
            NOW,
        );
        assert!(!decision.ultimate_active);
        assert!(decision.version_locked);
        assert!(decision.local_ultimate);
    }

    #[test]
    #[cfg(not(target_os = "ios"))]
    fn releases_after_the_horizon_need_renewal() {
        let decision =
            compute_entitlement(cache(None, Some("2020-01-01T00:00:00.000Z")).as_ref(), NOW);
        assert!(decision.version_locked == (parse_date_utc_ms(APP_RELEASE_DATE).unwrap() <= 0));
        let fresh =
            compute_entitlement(cache(None, Some("2999-01-01T00:00:00.000Z")).as_ref(), NOW);
        assert!(fresh.version_locked);
        assert!(fresh.local_ultimate);
    }

    #[test]
    fn no_cache_means_community_mode() {
        let decision = compute_entitlement(None, NOW);
        assert!(!decision.ultimate_active);
        assert!(!decision.version_locked);
        assert!(!decision.local_ultimate);
    }

    #[test]
    fn entitlement_error_is_structured() {
        let raw = entitlement_required_error("AI");
        assert!(raw.contains(ENTITLEMENT_ERROR_TYPE));
        assert!(raw.contains("AI"));
    }

    #[test]
    fn seed_without_snapshot_fields_leaves_the_cache_empty() {
        let state = EntitlementState::load(None);
        let view = seed_cache(&state, None, None, None);
        assert!(view.fetched_at_ms.is_none());
        assert!(!view.local_ultimate);
    }

    #[test]
    fn views_carry_the_derived_session_phase() {
        let state = EntitlementState::load(None);
        assert_eq!(
            state
                .view(true, None, SESSION_PHASE_SIGNED_IN)
                .session_phase,
            SESSION_PHASE_SIGNED_IN
        );
        assert_eq!(
            state.view(true, None, SESSION_PHASE_EXPIRED).session_phase,
            SESSION_PHASE_EXPIRED
        );
        assert_eq!(
            state
                .view(
                    true,
                    Some("not logged in".to_string()),
                    SESSION_PHASE_ANONYMOUS
                )
                .session_phase,
            SESSION_PHASE_ANONYMOUS
        );
    }

    #[test]
    fn seed_persists_the_snapshot_and_survives_a_restart() {
        let dir = temp_dir("seed");
        let path = dir.join("cache.json");
        let state = EntitlementState::load(Some(path.clone()));

        let view = seed_cache(
            &state,
            Some("2999-01-01T00:00:00.000Z".to_string()),
            Some("2020-01-01T00:00:00.000Z".to_string()),
            None,
        );
        assert!(view.local_ultimate);
        assert!(view.fetched_at_ms.is_some());
        assert!(path.exists(), "seeded snapshot must be persisted");

        let reloaded = EntitlementState::load(Some(path));
        assert!(reloaded.local_entitled(), "seeded cache survives a restart");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_persisted_cache_alone_is_not_a_session() {
        let dir = temp_dir("session-claim");
        let path = dir.join("cache.json");
        let state = EntitlementState::load(Some(path.clone()));
        seed_cache(
            &state,
            Some("2999-01-01T00:00:00.000Z".to_string()),
            None,
            None,
        );

        assert!(state.local_entitled());
        assert!(!state.session_confirmed());

        state.confirm_session();
        assert!(state.session_confirmed());

        let view = anonymous_view(&state);
        assert!(!state.session_confirmed());
        assert!(!view.local_ultimate);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "dockit-entitlement-test-{tag}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).expect("temp dir");
        dir
    }

    #[test]
    fn subscriptions_payload_maps_all_server_fields() {
        let payload = json!({
            "ultimateExpiresAt": "2027-01-01T00:00:00.000Z",
            "versionLockHorizon": "2027-06-01T00:00:00.000Z",
            "subscription": { "cancelScheduledAt": "2026-12-01T00:00:00.000Z" },
        });
        let parsed = parse_subscriptions_payload(&payload, 7);
        assert_eq!(parsed.fetched_at_ms, 7);
        assert_eq!(
            parsed.ultimate_expires_at.as_deref(),
            Some("2027-01-01T00:00:00.000Z")
        );
        assert_eq!(
            parsed.version_lock_horizon.as_deref(),
            Some("2027-06-01T00:00:00.000Z")
        );
        assert_eq!(
            parsed.cancel_scheduled_at.as_deref(),
            Some("2026-12-01T00:00:00.000Z")
        );
    }

    #[test]
    fn subscriptions_payload_treats_missing_and_blank_fields_as_absent() {
        let parsed =
            parse_subscriptions_payload(&json!({ "ultimateExpiresAt": "", "subscription": {} }), 0);
        assert_eq!(parsed.ultimate_expires_at, None);
        assert_eq!(parsed.version_lock_horizon, None);
        assert_eq!(parsed.cancel_scheduled_at, None);
    }

    #[test]
    fn entitlement_state_persists_across_reload_and_clear_wipes() {
        let dir = temp_dir("persist");
        let path = dir.join("cache.json");
        let state = EntitlementState::load(Some(path.clone()));
        assert!(!state.local_entitled());

        state.set_cache(
            cache(
                Some("2999-01-01T00:00:00.000Z"),
                Some("2020-01-01T00:00:00.000Z"),
            )
            .unwrap(),
        );
        assert!(state.local_entitled());
        assert!(
            path.exists(),
            "cache must be persisted for offline restarts"
        );

        let reloaded = EntitlementState::load(Some(path.clone()));
        assert!(reloaded.local_entitled(), "cache survives a restart");

        reloaded.clear();
        assert!(!reloaded.local_entitled());
        assert!(!path.exists(), "logout must remove the persisted cache");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn refresh_throttles_only_after_a_success() {
        let fresh = EntitlementState::load(None);
        assert!(
            !fresh.refresh_throttled(),
            "first refresh is never throttled"
        );

        let state = EntitlementState::load(None);
        state.set_cache(cache(None, None).unwrap());
        assert!(
            state.refresh_throttled(),
            "a success starts the throttle window"
        );
    }

    #[test]
    fn local_gate_fails_closed_and_opens_with_entitlement() {
        let state = EntitlementState::load(None);
        assert_eq!(
            ensure_local_ultimate(&state, "AI"),
            Err(entitlement_required_error("AI"))
        );

        state.set_cache(cache(Some("2999-01-01T00:00:00.000Z"), None).unwrap());
        assert!(ensure_local_ultimate(&state, "AI").is_ok());
    }

    #[tokio::test]
    async fn refresh_without_bearer_reports_anonymous() {
        let state = EntitlementState::load(None);
        let (view, rotated) = refresh_entitlement_core(
            " ",
            None,
            true,
            &state,
            &crate::session::SessionState::default(),
            &identity_state("identity-anon"),
        )
        .await
        .expect("no-bearer refresh resolves");

        assert_eq!(view.session_phase, SESSION_PHASE_ANONYMOUS);
        assert_eq!(view.last_error, Some("not logged in".to_string()));
        assert!(rotated.is_none());
    }

    #[tokio::test]
    async fn refresh_maps_a_successful_check_to_signed_in() {
        if !cfg!(debug_assertions) {
            return; // the console base URL is fixed to prod in release builds
        }
        let server = console_server().await;
        let token = format!("bearer-ok-{}", uuid::Uuid::new_v4().simple());
        mock_subscriptions(
            &token,
            200,
            json!({ "code": 2000, "data": { "ultimateExpiresAt": "2999-01-01T00:00:00.000Z" } }),
        )
        .mount(server)
        .await;

        let state = EntitlementState::load(None);
        let (view, rotated) = refresh_entitlement_core(
            &token,
            None,
            true,
            &state,
            &crate::session::SessionState::default(),
            &identity_state("identity-ok"),
        )
        .await
        .expect("successful check resolves");

        assert!(view.ultimate_active);
        assert_eq!(view.session_phase, SESSION_PHASE_SIGNED_IN);
        assert!(rotated.is_none());
    }

    #[tokio::test]
    async fn refresh_maps_an_expired_bearer_without_lease_to_expired() {
        if !cfg!(debug_assertions) {
            return;
        }
        let server = console_server().await;
        let token = format!("bearer-dead-{}", uuid::Uuid::new_v4().simple());
        mock_subscriptions(&token, 401, json!({}))
            .mount(server)
            .await;

        let state = EntitlementState::load(None);
        let (view, rotated) = refresh_entitlement_core(
            &token,
            None,
            true,
            &state,
            &crate::session::SessionState::default(),
            &identity_state("identity-dead"),
        )
        .await
        .expect("a 401 without a lease still resolves to a view");

        assert_eq!(view.session_phase, SESSION_PHASE_EXPIRED);
        assert_eq!(view.last_error, Some("session expired".to_string()));
        assert!(rotated.is_none());
    }

    #[tokio::test]
    async fn refresh_propagates_a_deliberate_rotation_rejection() {
        if !cfg!(debug_assertions) {
            return;
        }
        let server = console_server().await;
        let token = format!("bearer-rot-reject-{}", uuid::Uuid::new_v4().simple());
        let lease = format!("lease-reject-{}", uuid::Uuid::new_v4().simple());
        mock_subscriptions(&token, 401, json!({}))
            .mount(server)
            .await;
        mock_refresh_lease(
            &lease,
            401,
            json!({ "code": 4010, "messages": ["lease revoked"] }),
        )
        .mount(server)
        .await;

        let state = EntitlementState::load(None);
        let result = refresh_entitlement_core(
            &token,
            Some(&lease),
            true,
            &state,
            &crate::session::SessionState::default(),
            &identity_state("identity-rot-reject"),
        )
        .await;

        let err = result.expect_err("a deliberate rejection must propagate");
        assert!(err.contains(crate::session::SESSION_REJECTED_ERROR_TYPE));
    }

    #[tokio::test]
    async fn refresh_broadcasts_a_rotated_session_and_retries_the_check() {
        if !cfg!(debug_assertions) {
            return;
        }
        let server = console_server().await;
        let token = format!("bearer-rot-ok-{}", uuid::Uuid::new_v4().simple());
        let lease = format!("lease-rot-ok-{}", uuid::Uuid::new_v4().simple());
        let rotated_token = format!("bearer-rot-ok-next-{}", uuid::Uuid::new_v4().simple());
        mock_subscriptions(&token, 401, json!({}))
            .mount(server)
            .await;
        mock_refresh_lease(
            &lease,
            200,
            json!({
                "code": 2000,
                "data": {
                    "access_token": rotated_token,
                    "refresh_token": format!("{lease}-next"),
                },
            }),
        )
        .mount(server)
        .await;
        mock_subscriptions(
            &rotated_token,
            200,
            json!({ "code": 2000, "data": { "ultimateExpiresAt": "2999-01-01T00:00:00.000Z" } }),
        )
        .mount(server)
        .await;

        let state = EntitlementState::load(None);
        let (view, rotated) = refresh_entitlement_core(
            &token,
            Some(&lease),
            true,
            &state,
            &crate::session::SessionState::default(),
            &identity_state("identity-rot-ok"),
        )
        .await
        .expect("rotated retry resolves");

        assert!(
            view.ultimate_active,
            "rotated retry lost the entitlement: {:?}",
            view.last_error
        );
        assert_eq!(view.session_phase, SESSION_PHASE_SIGNED_IN);
        let rotated = rotated.expect("a rotated session rides back");
        assert_eq!(rotated.access_token, rotated_token);
        assert_eq!(rotated.refresh_token, format!("{lease}-next"));
    }

    fn mock_app(state: EntitlementState) -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder()
            .manage(state)
            .manage(crate::mcp_bridge::McpServerHandle::new())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app")
    }

    #[test]
    fn a_present_token_claims_the_session_and_a_missing_one_does_not() {
        let claimed = EntitlementState::load(None);
        let app = mock_app(claimed);
        let state = app.state::<EntitlementState>();
        entitlement_view_for_token(Some(true), &state, app.handle());
        assert!(state.session_confirmed());

        let untouched = EntitlementState::load(None);
        let app = mock_app(untouched);
        let state = app.state::<EntitlementState>();
        entitlement_view_for_token(None, &state, app.handle());
        entitlement_view_for_token(Some(false), &state, app.handle());
        assert!(!state.session_confirmed());
    }

    #[test]
    fn clearing_the_entitlement_drops_the_plan_and_the_session() {
        let state = EntitlementState::load(None);
        state.confirm_session();
        state.grant_active_plan_for_test();
        let app = mock_app(state);
        let state = app.state::<EntitlementState>();

        let view = reset_entitlement(&state, app.handle());

        assert!(!state.session_confirmed());
        assert!(!state.local_entitled());
        assert!(!view.local_ultimate);
        assert_eq!(view.session_phase, SESSION_PHASE_ANONYMOUS);
    }

    #[test]
    fn an_expired_refresh_does_not_sync_and_a_live_one_broadcasts_rotation() {
        let state = EntitlementState::load(None);
        let app = mock_app(state);
        let expired = EntitlementState::load(None).view(
            true,
            Some("session expired".to_string()),
            SESSION_PHASE_EXPIRED,
        );
        let settled = settle_refresh(expired, None, app.handle());
        assert_eq!(settled.session_phase, SESSION_PHASE_EXPIRED);

        let signed_in = EntitlementState::load(None).view(true, None, SESSION_PHASE_SIGNED_IN);
        let settled = settle_refresh(
            signed_in,
            Some(crate::session::RefreshedSession {
                access_token: "next-access".to_string(),
                refresh_token: "next-refresh".to_string(),
                previous_refresh_token: "previous-refresh".to_string(),
            }),
            app.handle(),
        );
        assert_eq!(settled.session_phase, SESSION_PHASE_SIGNED_IN);
        assert!(settled.last_error.is_none());
    }
}

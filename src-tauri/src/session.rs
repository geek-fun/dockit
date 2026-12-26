//! Refresh-token session (geekfun#59 §2.2 / cloud-sync P0).
//!
//! The refresh token is an opaque 30-day bearer credential rotated on every
//! use. Storage lives with the frontend session (the persisted account
//! store) on desktop. Mobile storage and rotation live in mobile_account.
//! The desktop rotation protocol: present the current
//! lease + device identity, receive the successor pair, and classify
//! rejections so the frontend can drop dead leases.
//!
//! Successful rotations are shared by callers presenting the same lease so
//! concurrent entitlement and activation requests cannot replay a consumed token,
//! including when the app sleeps between queued callers.

use serde::{Deserialize, Serialize};
use serde_json::json;
#[cfg(desktop)]
use std::collections::VecDeque;
use tauri::{AppHandle, Emitter, State};

#[cfg(desktop)]
use crate::common::console;
use crate::device_identity;

pub const SESSION_REJECTED_ERROR_TYPE: &str = "SESSION_REJECTED";

#[derive(Default)]
pub struct SessionState {
    #[cfg(desktop)]
    rotations: tokio::sync::Mutex<VecDeque<CachedRotation>>,
}

#[cfg(desktop)]
struct CachedRotation {
    previous: String,
    session: RefreshedSession,
}

#[cfg(desktop)]
const ROTATION_CACHE_LIMIT: usize = 64;

pub fn session_rejected_error(message: &str) -> String {
    json!({
        "error_type": SESSION_REJECTED_ERROR_TYPE,
        "message": message,
    })
    .to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RefreshedSession {
    #[serde(rename = "access_token")]
    pub access_token: String,
    #[serde(rename = "refresh_token")]
    pub refresh_token: String,
    #[serde(default, skip_deserializing)]
    pub previous_refresh_token: String,
}

/// Exchange a lease for the successor pair. The caller must surface the
/// returned refresh token to the frontend (which persists it) before
/// rotating again.
///
/// A deliberate rejection (HTTP 401/403, or a success-status envelope whose
/// code differs from 2000) returns the structured `SESSION_REJECTED` error
/// so the frontend drops the dead lease; transient failures return plain
/// errors and the lease is kept.
pub async fn rotate_session(
    state: &SessionState,
    refresh_token: &str,
    device_payload: &device_identity::DevicePayload,
) -> Result<RefreshedSession, String> {
    let refresh_token = refresh_token.trim();
    if refresh_token.is_empty() {
        return Err("no stored refresh token".to_string());
    }

    #[cfg(mobile)]
    {
        let _ = (state, device_payload);
        crate::mobile_account::rotate(refresh_token).await
    }
    #[cfg(desktop)]
    {
        let mut rotations = state.rotations.lock().await;
        if let Some(cached) = rotations
            .iter()
            .find(|entry| entry.previous == refresh_token)
        {
            return Ok(cached.session.clone());
        }
        let response = console::client()
            .post(format!("{}/api/v1/auth/refresh", console::api_base_url()))
            .json(&json!({ "refresh_token": refresh_token, "device": device_payload }))
            .send()
            .await
            .map_err(|e| format!("network error: {e}"))?;

        let status = response.status();
        let raw: serde_json::Value = response
            .json()
            .await
            .map_err(|e| format!("invalid refresh payload: {e}"))?;

        let code = raw.get("code").and_then(|v| v.as_u64()).unwrap_or(0);
        if is_server_rejected(status, code) {
            let message = raw
                .get("messages")
                .and_then(|m| m.get(0))
                .and_then(|m| m.as_str())
                .unwrap_or("session refresh rejected")
                .to_string();
            return Err(session_rejected_error(&message));
        }

        let data = raw.get("data").cloned().unwrap_or(json!({}));
        let mut session: RefreshedSession =
            serde_json::from_value(data).map_err(|e| format!("invalid refresh result: {e}"))?;
        if !status.is_success() {
            return Err(format!("refresh endpoint returned HTTP {status}"));
        }
        session.previous_refresh_token = refresh_token.to_string();
        if rotations.len() >= ROTATION_CACHE_LIMIT {
            rotations.pop_front();
        }
        rotations.push_back(CachedRotation {
            previous: refresh_token.to_string(),
            session: session.clone(),
        });
        Ok(session)
    }
}

/// Deliberate server rejection (drop the lease) vs transient failure (keep
/// it): auth statuses always reject; a success-status envelope with a
/// non-success code rejects too; 5xx and unparsable bodies are transient.
pub(crate) fn is_server_rejected(status: reqwest::StatusCode, envelope_code: u64) -> bool {
    status == reqwest::StatusCode::UNAUTHORIZED
        || status == reqwest::StatusCode::FORBIDDEN
        || (status.is_success() && envelope_code != 2000)
}

/// Proactive renewal: returns the successor pair (also emitted via
/// `session-refreshed`); rejections carry `SESSION_REJECTED` for the
/// frontend to drop the lease.
#[tauri::command]
pub async fn rotate_session_now(
    refresh_token: Option<String>,
    state: State<'_, SessionState>,
    identity: State<'_, crate::device_activation::DeviceIdentityState>,
    app: AppHandle,
) -> Result<RefreshedSession, String> {
    let lease = refresh_token.as_deref().unwrap_or("").trim().to_string();
    if lease.is_empty() {
        return Err("no stored refresh token".to_string());
    }
    let refreshed = rotate_session(&state, &lease, &identity.payload()).await?;
    let _ = app.emit(
        "session-refreshed",
        json!({
            "accessToken": refreshed.access_token,
            "refreshToken": refreshed.refresh_token,
            "previousRefreshToken": refreshed.previous_refresh_token,
        }),
    );
    Ok(refreshed)
}

#[cfg(any(desktop, test))]
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvatarRefresh {
    pub avatar_url: String,
    /// Signature expiry in unix seconds; absent when the console predates it.
    pub expires_at: Option<i64>,
}

/// The console wraps payloads as `{code, data}` with 2000 meaning success.
#[cfg(any(desktop, test))]
fn parse_avatar_envelope(raw: serde_json::Value) -> Result<AvatarRefresh, String> {
    let code = raw.get("code").and_then(|v| v.as_u64()).unwrap_or(0);
    if code != 2000 {
        return Err(format!("avatar endpoint rejected (code {code})"));
    }
    let data = raw.get("data").cloned().unwrap_or(json!({}));
    let avatar_url = data
        .get("avatarUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if avatar_url.is_empty() {
        return Err("avatar endpoint returned no URL".to_string());
    }
    Ok(AvatarRefresh {
        avatar_url,
        expires_at: data.get("expiresAt").and_then(|v| v.as_i64()),
    })
}

/// Fresh signed URL for the account avatar — the frontend renews it on the
/// session schedule, so this stays cheap and stateless (no caching here).
#[cfg(desktop)]
#[tauri::command]
pub async fn refresh_avatar(token: String, user_id: String) -> Result<AvatarRefresh, String> {
    let token = token.trim();
    let user_id = user_id.trim();
    if token.is_empty() || user_id.is_empty() {
        return Err("avatar refresh requires an authenticated session".to_string());
    }
    let response = console::client()
        .get(format!(
            "{}/api/accounts/{}/avatar",
            console::api_base_url(),
            user_id
        ))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("network error: {e}"))?;
    let status = response.status();
    let raw: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("invalid avatar payload: {e}"))?;
    if !status.is_success() {
        return Err(format!("avatar endpoint returned HTTP {status}"));
    }
    parse_avatar_envelope(raw)
}

/// Logout: best-effort revocation of the presented lease; idempotent and
/// non-fatal by contract — the client clears its local copy regardless.
#[tauri::command]
pub async fn revoke_session(refresh_token: Option<String>) -> Result<(), String> {
    let lease = refresh_token.as_deref().unwrap_or("").trim();
    if lease.is_empty() {
        return Ok(());
    }
    #[cfg(mobile)]
    {
        crate::mobile_account::revoke(lease).await
    }
    #[cfg(desktop)]
    {
        let response = console::client()
            .post(format!("{}/api/v1/auth/logout", console::api_base_url()))
            .json(&json!({ "refresh_token": lease }))
            .send()
            .await
            .map_err(|e| format!("network error: {e}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "logout endpoint returned HTTP {}",
                response.status()
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refreshed_session_deserializes_the_envelope_shape() {
        // the backend keeps access_token-style snake_case for token fields
        let raw = json!({
            "access_token": "jwt-value",
            "refresh_token": "opaque-lease",
        });
        let session: RefreshedSession = serde_json::from_value(raw).expect("session");
        assert_eq!(session.access_token, "jwt-value");
        assert_eq!(session.refresh_token, "opaque-lease");
    }

    #[test]
    fn rejection_error_is_structured() {
        let raw = session_rejected_error("lease expired");
        assert!(raw.contains(SESSION_REJECTED_ERROR_TYPE));
        assert!(raw.contains("lease expired"));
    }

    #[test]
    fn refresh_rejection_classification() {
        use reqwest::StatusCode;

        assert!(is_server_rejected(StatusCode::UNAUTHORIZED, 0));
        assert!(is_server_rejected(StatusCode::FORBIDDEN, 2000));
        assert!(is_server_rejected(StatusCode::OK, 4010));
        // 5xx is transient — the lease stays
        assert!(!is_server_rejected(StatusCode::INTERNAL_SERVER_ERROR, 2000));
        assert!(!is_server_rejected(StatusCode::BAD_GATEWAY, 5000));
        assert!(!is_server_rejected(StatusCode::OK, 2000));
    }

    #[test]
    fn avatar_envelope_parses_url_and_optional_expiry() {
        let raw = json!({
            "code": 2000,
            "data": { "avatarUrl": "https://oss/…/a.webp?Expires=1792916106", "expiresAt": 1792916106 },
        });
        let parsed = parse_avatar_envelope(raw).expect("avatar");
        assert_eq!(parsed.avatar_url, "https://oss/…/a.webp?Expires=1792916106");
        assert_eq!(parsed.expires_at, Some(1_792_916_106));
    }

    #[test]
    fn avatar_envelope_tolerates_a_console_without_expiry() {
        let raw = json!({ "code": 2000, "data": { "avatarUrl": "https://oss/a.webp" } });
        let parsed = parse_avatar_envelope(raw).expect("avatar");
        assert_eq!(parsed.expires_at, None);
    }

    #[test]
    fn avatar_envelope_rejects_non_success_codes_and_empty_urls() {
        let rejected = json!({ "code": 4004, "messages": ["gone"] });
        assert!(parse_avatar_envelope(rejected).is_err());
        let empty = json!({ "code": 2000, "data": { "avatarUrl": null } });
        assert!(parse_avatar_envelope(empty).is_err());
    }

    #[test]
    fn avatar_refresh_serializes_camel_case_for_the_frontend() {
        let refresh = AvatarRefresh {
            avatar_url: "https://oss/a.webp".into(),
            expires_at: None,
        };
        let value = serde_json::to_value(&refresh).expect("serialize");
        assert!(value.get("avatarUrl").is_some());
        assert!(value.get("avatar_url").is_none());
    }
}

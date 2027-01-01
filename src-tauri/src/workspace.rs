#[cfg(desktop)]
use crate::common::console;
use crate::{device_activation::DeviceIdentityState, session};
use serde_json::Value;
use tauri::{AppHandle, State};

async fn send(access: &str, payload: &Value) -> Result<Value, u16> {
    #[cfg(mobile)]
    let token = crate::mobile_account::access(access)
        .await
        .map_err(|_| 4002u16)?;
    #[cfg(desktop)]
    let token = access;
    #[cfg(mobile)]
    let request = crate::mobile_account::request(reqwest::Method::POST, "/api/v1/sync/dockit")
        .await
        .map_err(|e| if e == "unavailable" { 5200u16 } else { 0u16 })?;
    #[cfg(desktop)]
    let request = console::client().post(format!("{}/api/v1/sync/dockit", console::api_base_url()));
    let response = request
        .bearer_auth(token)
        .json(payload)
        .send()
        .await
        .map_err(|_| 0u16)?;
    let status = response.status();
    if status.as_u16() == 401 {
        return Err(4002);
    }
    let body: Value = response.json().await.map_err(|_| 0u16)?;
    if !status.is_success() || body["code"] != 2000 {
        return Err(body["code"].as_u64().unwrap_or(0) as u16);
    }
    Ok(body["data"].clone())
}

// The mobile argument is an opaque handle. Never return a bearer to the web view.
#[tauri::command]
pub async fn workspace_sync(
    payload: Value,
    access: String,
    refresh: String,
    state: State<'_, session::SessionState>,
    identity: State<'_, DeviceIdentityState>,
    app: AppHandle,
) -> Result<Value, u16> {
    if access.is_empty() || refresh.is_empty() {
        return Err(5201);
    }
    if !access.starts_with("dt1.") {
        match send(&access, &payload).await {
            Err(4002) => (),
            other => return other,
        }
    }
    let renewed = session::rotate_session_now(Some(refresh), state, identity, app)
        .await
        .map_err(|error| {
            if error.contains("SESSION_REJECTED") {
                4002u16
            } else {
                0u16
            }
        })?;
    send(&renewed.access_token, &payload).await
}

use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine as _};
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM},
    rand::{SecureRandom, SystemRandom},
};

#[cfg(desktop)]
async fn secret(owner: &str, new_key: Option<&str>) -> Result<String, String> {
    let owner = owner.to_owned();
    let new_key = new_key.map(str::to_owned);
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keyring::Entry::new("club.geekfun.dockit.workspace.v1", &owner)
            .map_err(|_| "storage")?;
        if new_key.as_deref() == Some("") {
            return match entry.delete_credential() {
                Ok(_) | Err(keyring::Error::NoEntry) => Ok(String::new()),
                _ => Err("storage".to_string()),
            };
        }
        match entry.get_password() {
            Ok(value) => Ok(value),
            Err(keyring::Error::NoEntry) => {
                let key = new_key.ok_or("locked")?;
                entry.set_password(&key).map_err(|_| "storage")?;
                Ok(key)
            }
            _ => Err("storage".to_string()),
        }
    })
    .await
    .map_err(|_| "storage")?
}

#[cfg(mobile)]
use crate::mobile_account::workspace_secret as secret;

fn transform(owner: &str, raw: &str, value: &str, wrap: bool) -> Result<String, String> {
    let bytes = B64.decode(raw).map_err(|_| "storage")?;
    let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &bytes).map_err(|_| "storage")?);
    let aad = Aad::from(owner.as_bytes());
    let mut input = B64.decode(value).map_err(|_| "invalid")?;
    if wrap && input.len() == 32 {
        let mut nonce = [0; 12];
        SystemRandom::new()
            .fill(&mut nonce)
            .map_err(|_| "storage")?;
        key.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), aad, &mut input)
            .map_err(|_| "storage")?;
        Ok(B64.encode([nonce.as_slice(), input.as_slice()].concat()))
    } else if !wrap && input.len() == 60 {
        let (iv, sealed) = input.split_at_mut(12);
        let nonce = Nonce::try_assume_unique_for_key(iv).map_err(|_| "storage")?;
        Ok(B64.encode(
            key.open_in_place(nonce, aad, sealed)
                .map_err(|_| "locked")?,
        ))
    } else {
        Err("invalid".into())
    }
}

// Device wrapping keys never leave native storage. No fallback to a plaintext store.
#[tauri::command]
pub async fn workspace_key(owner: String, action: String, value: String) -> Result<String, String> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    if owner.is_empty()
        || owner.len() > 128
        || !owner
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        || value.len() > 100
    {
        return Err("invalid".into());
    }
    let _guard = LOCK.lock().await;
    match action.as_str() {
        "remove" => secret(&owner, Some("")).await,
        "wrap" => {
            let mut key = [0; 32];
            SystemRandom::new().fill(&mut key).map_err(|_| "storage")?;
            transform(
                &owner,
                &secret(&owner, Some(&B64.encode(key))).await?,
                &value,
                true,
            )
        }
        "unwrap" => transform(&owner, &secret(&owner, None).await?, &value, false),
        _ => Err("invalid".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wraps_only_for_the_original_device_and_owner() {
        let raw = B64.encode([3; 32]);
        let code = B64.encode([4; 32]);
        let sealed = transform("one", &raw, &code, true).unwrap();
        assert_ne!(sealed, transform("one", &raw, &code, true).unwrap());
        assert_eq!(transform("one", &raw, &sealed, false).unwrap(), code);
        assert!(transform("two", &raw, &sealed, false).is_err());
        assert!(transform("one", &B64.encode([5; 32]), &sealed, false).is_err());
        assert!(transform("one", &raw, "abc", false).is_err());
    }
}

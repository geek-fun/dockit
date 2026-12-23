use crate::common::aws::{self, now};
use aws_config::{BehaviorVersion, Region};
use aws_sdk_ssooidc::operation::create_token::CreateTokenError;
use aws_types::os_shim_internal::{Env, Fs};
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::HashMap, sync::LazyLock};
use tauri::Manager;
use tokio::sync::Mutex;
use uuid::Uuid;

fn check<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    crate::entitlement::ensure_local_ultimate(
        &app.state::<crate::entitlement::EntitlementState>(),
        "AWS Profile / SSO",
    )
}

async fn profiles(fs: &Fs, env: &Env) -> Result<Vec<Value>, String> {
    let set = aws_config::profile::load(fs, env, &Default::default(), None)
        .await
        .map_err(|_| "Cannot read the AWS configuration files")?;
    let mut names = set.profiles().collect::<Vec<_>>();
    names.sort_unstable();
    Ok(names
        .into_iter()
        .filter_map(|name| set.get_profile(name))
        .map(|p| {
            json!({
                "profileName": p.name(),
                "roleArn": p.get("role_arn"),
                "sourceProfile": p.get("source_profile"),
                "region": p.get("region"),
                "accountId": p.get("sso_account_id"),
                "roleName": p.get("sso_role_name"),
            })
        })
        .collect())
}

#[tauri::command]
pub async fn aws_list_profiles<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Vec<String>, String> {
    let profiles = aws_list_profiles_with_roles(app).await?;
    Ok(profiles
        .iter()
        .filter_map(|p| p["profileName"].as_str().map(str::to_owned))
        .collect())
}

#[tauri::command]
pub async fn aws_list_profiles_with_roles<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Vec<Value>, String> {
    check(&app)?;
    profiles(&Fs::default(), &Env::default()).await
}

#[tauri::command]
pub async fn aws_assume_role<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request: Value,
    mfa_token: Option<String>,
    external_id: Option<String>,
) -> Result<Value, String> {
    check(&app)?;
    let existing = request["identityId"].as_str();
    let id = match existing {
        Some(id) => Uuid::parse_str(id).map_err(|_| "Invalid identity reference")?,
        None => Uuid::new_v4(),
    }
    .to_string();
    let external = match (external_id, existing, request["hasExternalId"].as_bool()) {
        (Some(_), Some(_), _) => {
            return Err("Create a new identity to replace its External ID".into())
        }
        (None, Some(_), Some(true)) => {
            Some(aws::field(&aws::vault(&id, None).await?, "externalId")?.to_owned())
        }
        (value, _, _) => value,
    };
    let auth = json!({
        "kind": "assumeRole",
        "identityId": id,
        "sourceProfileName": request["sourceProfileName"],
        "roleArn": request["roleArn"],
        "stsRegion": request["stsRegion"],
        "mfaSerial": request["mfaSerial"],
        "hasExternalId": external.is_some()
    });
    let credentials = aws::assume(&auth, external.as_deref(), mfa_token.as_deref()).await?;
    if existing.is_none() && external.is_some() {
        aws::vault(&id, Some(json!({"externalId":external}))).await?;
    }
    aws::register(auth, None, Some(credentials)).await
}

#[derive(Clone)]
struct Device {
    start_url: String,
    region: String,
    client_id: String,
    client_secret: String,
    device_code: String,
    until: u64,
    token: Option<String>,
}

static DEVICES: LazyLock<Mutex<HashMap<String, Device>>> = LazyLock::new(Default::default);
async fn device(id: &str) -> Result<Device, String> {
    let mut devices = DEVICES.lock().await;
    devices.retain(|_, d| d.until > now());
    devices
        .get(id)
        .cloned()
        .ok_or_else(|| "AWS_DEVICE_EXPIRED".into())
}

async fn sdk(region: String) -> aws_config::SdkConfig {
    aws_config::defaults(BehaviorVersion::latest())
        .region(Region::new(region))
        .no_credentials()
        .retry_config(aws_config::retry::RetryConfig::disabled())
        .load()
        .await
}

#[tauri::command]
pub async fn aws_sso_start_device_auth<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    start_url: String,
    sso_region: String,
) -> Result<Value, String> {
    check(&app)?;
    if !start_url.starts_with("https://") || sso_region.is_empty() {
        return Err("Enter the HTTPS start URL and IAM Identity Center Region".into());
    }
    let client = aws_sdk_ssooidc::Client::new(&sdk(sso_region.clone()).await);
    let registration = client
        .register_client()
        .client_name("DocKit")
        .client_type("public")
        .send()
        .await
        .map_err(|_| "Cannot register this device. Check the SSO Region and network.")?;
    let client_id = registration
        .client_id()
        .ok_or("Missing SSO client ID")?
        .to_owned();
    let client_secret = registration
        .client_secret()
        .ok_or("Missing SSO client secret")?
        .to_owned();
    let response = client
        .start_device_authorization()
        .client_id(&client_id)
        .client_secret(&client_secret)
        .start_url(&start_url)
        .send()
        .await
        .map_err(|_| {
            "Cannot start device authorization. Check the IAM Identity Center start URL and Region."
        })?;
    let seconds = u64::try_from(response.expires_in())
        .ok()
        .filter(|v| *v > 0)
        .ok_or("Invalid SSO device lifetime")?;
    let uri = response
        .verification_uri_complete()
        .or(response.verification_uri())
        .filter(|v| v.starts_with("https://"))
        .ok_or("Missing SSO verification URL")?;
    let id = Uuid::new_v4().to_string();
    let mut devices = DEVICES.lock().await;
    devices.retain(|_, d| d.until > now());
    devices.insert(
        id.clone(),
        Device {
            start_url,
            region: sso_region,
            client_id,
            client_secret,
            device_code: response
                .device_code()
                .ok_or("Missing SSO device code")?
                .into(),
            until: now() + seconds,
            token: None,
        },
    );
    Ok(json!({
        "requestId": id,
        "verificationUri": uri,
        "userCode": response.user_code(),
        "expiresIn": seconds,
        "interval": if response.interval() > 0 { response.interval() } else { 5 }
    }))
}

fn poll_status(error: &CreateTokenError) -> &'static str {
    match error {
        CreateTokenError::AuthorizationPendingException(_) => "pending",
        CreateTokenError::SlowDownException(_) => "slowDown",
        CreateTokenError::AccessDeniedException(_) => "denied",
        CreateTokenError::ExpiredTokenException(_) => "expired",
        _ => "error",
    }
}

#[tauri::command]
pub async fn aws_sso_cancel(request_id: String) {
    DEVICES.lock().await.remove(&request_id);
}

#[tauri::command]
pub async fn aws_sso_poll_token<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request_id: String,
) -> Result<Value, String> {
    check(&app)?;
    let Ok(d) = device(&request_id).await else {
        return Ok(json!({"status":"expired"}));
    };
    let client = aws_sdk_ssooidc::Client::new(&sdk(d.region).await);
    let result = client
        .create_token()
        .client_id(d.client_id)
        .client_secret(d.client_secret)
        .grant_type("urn:ietf:params:oauth:grant-type:device_code")
        .device_code(d.device_code)
        .send()
        .await;
    let mut devices = DEVICES.lock().await;
    let Some(session) = devices.get_mut(&request_id) else {
        return Ok(json!({"status":"cancelled"}));
    };
    if session.until <= now() {
        devices.remove(&request_id);
        return Ok(json!({"status":"expired"}));
    }
    match result {
        Ok(token) => {
            let duration = u64::try_from(token.expires_in())
                .ok()
                .filter(|t| *t > 0)
                .ok_or("Invalid SSO token lifetime")?;
            session.token = Some(token.access_token().ok_or("Missing SSO token")?.to_owned());
            session.until = now() + duration;
            session.client_secret.clear();
            session.device_code.clear();
            Ok(json!({"status":"success"}))
        }
        Err(error) => {
            let status = error.as_service_error().map(poll_status).unwrap_or("error");
            if !matches!(status, "pending" | "slowDown") {
                devices.remove(&request_id);
            }
            Ok(json!({"status":status}))
        }
    }
}

#[tauri::command]
pub async fn aws_sso_get_role_credentials<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request_id: String,
    account_id: String,
    role_name: String,
    identity_id: Option<String>,
) -> Result<Value, String> {
    check(&app)?;
    let d = device(&request_id).await?;
    let id = identity_id
        .map(|s| Uuid::parse_str(&s))
        .transpose()
        .map_err(|_| "Invalid identity reference")?
        .unwrap_or_else(Uuid::new_v4);
    let descriptor = json!({
        "kind": "sso",
        "identityId": id.to_string(),
        "accountId": account_id,
        "roleName": role_name,
        "startUrl": d.start_url,
        "ssoRegion": d.region
    });
    let result = aws::register(
        descriptor,
        Some((d.token.ok_or("SSO sign-in required")?, d.until)),
        None,
    )
    .await?;
    aws_sso_cancel(request_id).await;
    Ok(result)
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SsoAccount {
    pub account_id: String,
    pub account_name: String,
    pub email_address: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SsoRole {
    pub role_name: String,
    pub account_id: String,
}

#[tauri::command]
pub async fn aws_sso_list_accounts<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request_id: String,
) -> Result<Vec<SsoAccount>, String> {
    check(&app)?;
    let d = device(&request_id).await?;
    let access_token = d.token.ok_or("SSO sign-in required")?;
    let config = sdk(d.region).await;
    let sso_client = aws_sdk_sso::Client::new(&config);

    let mut accounts: Vec<SsoAccount> = Vec::new();
    let mut paginator = sso_client
        .list_accounts()
        .access_token(&access_token)
        .into_paginator()
        .send();

    while let Some(page) = paginator.next().await {
        let page = page.map_err(|e| format!("SSO list accounts failed: {}", e))?;
        for acct in page.account_list() {
            accounts.push(SsoAccount {
                account_id: acct.account_id().unwrap_or_default().to_string(),
                account_name: acct.account_name().unwrap_or_default().to_string(),
                email_address: acct.email_address().map(|s| s.to_string()),
            });
        }
    }

    accounts.sort_by(|a, b| a.account_name.cmp(&b.account_name));
    Ok(accounts)
}

#[tauri::command]
pub async fn aws_sso_list_roles<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request_id: String,
    account_id: String,
) -> Result<Vec<SsoRole>, String> {
    check(&app)?;
    let d = device(&request_id).await?;
    let access_token = d.token.ok_or("SSO sign-in required")?;
    let config = sdk(d.region).await;
    let sso_client = aws_sdk_sso::Client::new(&config);

    let mut roles: Vec<SsoRole> = Vec::new();
    let mut paginator = sso_client
        .list_account_roles()
        .access_token(&access_token)
        .account_id(&account_id)
        .into_paginator()
        .send();

    while let Some(page) = paginator.next().await {
        let page = page.map_err(|e| format!("SSO list roles failed: {}", e))?;
        for role in page.role_list() {
            roles.push(SsoRole {
                role_name: role.role_name().unwrap_or_default().to_string(),
                account_id: role.account_id().unwrap_or_default().to_string(),
            });
        }
    }

    roles.sort_by(|a, b| a.role_name.cmp(&b.role_name));
    Ok(roles)
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_sdk_ssooidc::types::error::*;
    #[test]
    fn modeled_errors_control_the_poll_loop() {
        assert_eq!(
            poll_status(&CreateTokenError::AuthorizationPendingException(
                AuthorizationPendingException::builder().build()
            )),
            "pending"
        );
        assert_eq!(
            poll_status(&CreateTokenError::SlowDownException(
                SlowDownException::builder().build()
            )),
            "slowDown"
        );
        assert_eq!(
            poll_status(&CreateTokenError::ExpiredTokenException(
                ExpiredTokenException::builder().build()
            )),
            "expired"
        );
        assert_eq!(
            poll_status(&CreateTokenError::AccessDeniedException(
                AccessDeniedException::builder().build()
            )),
            "denied"
        );
    }
    #[tokio::test]
    async fn profile_picker_uses_aws_sections_and_file_overrides() {
        let env = Env::from_slice(&[
            ("AWS_CONFIG_FILE", "/config"),
            ("AWS_SHARED_CREDENTIALS_FILE", "/creds"),
        ]);
        let config = concat!(
            "[default]\nregion=us-east-1\n",
            "[profile dev]\nsso_session=team\nsso_role_name=read\n",
            "[sso-session team]\nsso_region=eu-central-1\n",
            "[services example]\n"
        );
        let fs = Fs::from_slice(&[
            ("/config", config),
            ("/creds", "[fallback]\naws_access_key_id=TEST\n"),
        ]);
        let entries = profiles(&fs, &env).await.unwrap();
        assert_eq!(
            entries
                .iter()
                .map(|v| v["profileName"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["default", "dev", "fallback"]
        );
        assert_eq!(entries[1]["roleName"], "read");
        assert!(!serde_json::to_string(&entries).unwrap().contains("TEST"));
    }
}

#[cfg(all(test, unix))]
mod flow_tests;

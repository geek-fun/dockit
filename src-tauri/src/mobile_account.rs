//! Mobile tokens and installation proof stay in native storage. The webview
//! receives only a per-login handle, which is never accepted by the server.
#[cfg(target_os = "ios")]
mod billing;
mod security;
mod state;
#[cfg(target_os = "ios")]
mod store_environment;
use state::*;
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(target_os = "ios")]
use store_environment::{environment, StoreEnvironment};

use crate::{
    common::console,
    session::{session_rejected_error, RefreshedSession},
};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri_plugin_mobile_account::native;
use tokio::sync::Mutex;
use uuid::Uuid;

const APP: &str = "dockit";
static LOCK: Mutex<()> = Mutex::const_new(());
static LOGIN: Mutex<()> = Mutex::const_new(());
static LOGIN_GENERATION: AtomicU64 = AtomicU64::new(0);

async fn snapshot() -> Result<Vault, String> {
    let _guard = LOCK.lock().await;
    read().await
}

fn app() -> Result<&'static tauri::AppHandle, String> {
    crate::APP_HANDLE
        .get()
        .ok_or_else(|| "account_storage".into())
}

pub(crate) async fn request(
    method: reqwest::Method,
    path: &str,
) -> Result<reqwest::RequestBuilder, String> {
    #[cfg(target_os = "ios")]
    return environment().await?.request(method, path);
    #[cfg(target_os = "android")]
    Ok(console::client().request(method, format!("{}{path}", console::api_base_url())))
}

async fn vault_args(value: Option<String>) -> Result<Value, String> {
    let mut args = json!({});
    if let Some(text) = value {
        args["value"] = json!(text);
    }
    #[cfg(target_os = "ios")]
    {
        args["sandbox"] = json!(environment().await? == StoreEnvironment::Sandbox);
    }
    Ok(args)
}

async fn read() -> Result<Vault, String> {
    let raw = native(app()?, "readSession", vault_args(None).await?).await?;
    let value = raw["value"].as_str().ok_or("account_storage")?;
    if value.is_empty() {
        let installation = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let vault = Vault {
            workspace_keys: Default::default(),
            installation,
            session: None,
        };
        save(&vault).await?;
        return Ok(vault);
    }
    let vault = serde_json::from_str(value).map_err(|_| "account_storage")?;
    #[cfg(target_os = "ios")]
    store_environment::bind_session(&vault).await?;
    Ok(vault)
}

async fn save(vault: &Vault) -> Result<(), String> {
    let text = serde_json::to_string(vault).map_err(|_| "account_storage")?;
    native(app()?, "writeSession", vault_args(Some(text)).await?).await?;
    #[cfg(target_os = "ios")]
    store_environment::bind_session(vault).await?;
    Ok(())
}

async fn device(vault: &Vault, full: bool) -> Result<Value, String> {
    let device = native(app()?, "device", json!({})).await?;
    let mut proof = json!({
        "app": APP, "deviceKey": device["deviceKey"], "installationKey": vault.installation
    });
    if full {
        proof["platform"] = json!(std::env::consts::OS);
        proof["model"] = device["model"].clone();
        proof["brand"] = device["brand"].clone();
    }
    Ok(proof)
}

fn expired() -> String {
    session_rejected_error("Mobile session ended")
}

async fn post(path: &str, body: Value, access: Option<&str>) -> Result<Value, String> {
    let request = request(reqwest::Method::POST, path).await?.json(&body);
    let request = if let Some(token) = access {
        request.bearer_auth(token)
    } else {
        request
    };
    let response = request.send().await.map_err(|_| "network")?;
    let status = response.status();
    if status.as_u16() == 429 {
        return Err("429".into());
    }
    if status.as_u16() == 401 || (path == "/api/v1/mobile/refresh" && status.as_u16() == 403) {
        return Err(expired());
    }
    let mut raw = response
        .json::<Value>()
        .await
        .map_err(|_| "invalid_response")?;
    let code = raw["code"].as_u64().ok_or("invalid_response")?;
    if path == "/api/v1/mobile/refresh" && crate::session::is_server_rejected(status, code) {
        return Err(expired());
    }
    if (status.is_success() && matches!(code, 2000 | 2001))
        || (status.as_u16() == 409 && code == 5040)
    {
        return Ok(raw["data"].take());
    }
    Err(code.to_string())
}

fn current<'a>(vault: &'a Vault, handle: &str) -> Result<&'a Session, String> {
    vault
        .session
        .as_ref()
        .filter(|s| s.handle == handle)
        .ok_or_else(expired)
}

pub async fn access(handle: &str) -> Result<String, String> {
    Ok(access_with_owner(handle).await?.0)
}

pub(crate) async fn access_with_owner(handle: &str) -> Result<(String, String), String> {
    let vault = snapshot().await?;
    let tokens = &current(&vault, handle)?.tokens;
    Ok((tokens.access_token.clone(), tokens.account.clone()))
}

async fn renew(vault: &mut Vault, handle: &str) -> Result<(), String> {
    let mut body = device(vault, false).await?;
    let s = current(vault, handle)?;
    body["refresh_token"] = json!(s.tokens.refresh_token);
    let tokens = checked_tokens(post("/api/v1/mobile/refresh", body, None).await?)?;
    if tokens.account != s.tokens.account {
        return Err(expired());
    }
    vault.session.as_mut().ok_or_else(expired)?.tokens = tokens;
    save(vault).await
}

pub async fn rotate(handle: &str) -> Result<RefreshedSession, String> {
    let _guard = LOCK.lock().await;
    let mut vault = read().await?;
    renew(&mut vault, handle).await?;
    Ok(RefreshedSession {
        access_token: handle.into(),
        refresh_token: handle.into(),
        previous_refresh_token: handle.into(),
    })
}

pub async fn revoke(handle: &str) -> Result<(), String> {
    let _guard = LOCK.lock().await;
    let mut vault = read().await?;
    let Ok(s) = current(&vault, handle) else {
        return Ok(());
    };
    let lease = s.tokens.refresh_token.clone();
    security::clear(handle).await;
    vault.session = None;
    save(&vault).await?;
    drop(_guard);
    // Local sign-out must survive a network outage.
    if let Ok(mut proof) = device(&vault, false).await {
        proof["refresh_token"] = json!(lease);
        tauri::async_runtime::spawn(async move {
            let _ = post("/api/v1/mobile/logout", proof, None).await;
        });
    }
    Ok(())
}

async fn get(path: &str, token: Option<&str>) -> Result<Value, String> {
    let request = request(reqwest::Method::GET, path).await?;
    let response = if let Some(token) = token {
        request.bearer_auth(token)
    } else {
        request
    }
    .send()
    .await
    .map_err(|_| "network")?;
    if response.status().as_u16() == 429 {
        return Err("429".into());
    }
    if response.status().as_u16() == 401 {
        return Err(expired());
    }
    if !response.status().is_success() {
        return Err("network".into());
    }
    let mut body = response
        .json::<Value>()
        .await
        .map_err(|_| "invalid_response")?;
    if body["code"] != 2000 {
        return Err("invalid_response".into());
    }
    Ok(body["data"].take())
}

async fn providers() -> Result<Value, String> {
    let config = get(
        &format!(
            "/api/v1/mobile/providers?app={APP}&platform={}",
            std::env::consts::OS
        ),
        None,
    )
    .await?;
    #[cfg(target_os = "ios")]
    let (apple, google_enabled) = {
        let signed = native(app()?, "capabilities", json!({})).await?;
        let apple = signed["apple"] == true
            && config["apple"].is_string()
            && config["apple"] == signed["bundle"];
        let google_enabled = config["google"].as_str().is_some_and(|client| {
            let reverse = client.split('.').rev().collect::<Vec<_>>().join(".");
            signed["schemes"]
                .as_array()
                .is_some_and(|values| values.iter().any(|v| v.as_str() == Some(reverse.as_str())))
        });
        (apple, apple && google_enabled)
    };
    #[cfg(target_os = "android")]
    let (apple, google_enabled) = (false, true);
    let google = config["google"]
        .as_str()
        .filter(|v| google_enabled && v.ends_with(".apps.googleusercontent.com"));
    Ok(json!({"apple":apple,"google":google.is_some(),"client":google}))
}

fn text<'a>(body: &'a Value, field: &str) -> Result<&'a str, String> {
    body[field]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "invalid_response".into())
}

async fn google(client: &str) -> Result<String, String> {
    let response = native(app()?, "google", json!({"clientId":client})).await?;
    if response["cancelled"] == true {
        return Err("cancelled".into());
    }
    #[cfg(target_os = "android")]
    return Ok(text(&response, "idToken")?.to_owned());
    #[cfg(target_os = "ios")]
    {
        let form = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("client_id", client)
            .append_pair("code", text(&response, "code")?)
            .append_pair("code_verifier", text(&response, "verifier")?)
            .append_pair("redirect_uri", text(&response, "redirect")?)
            .append_pair("grant_type", "authorization_code")
            .finish();
        let token = console::client()
            .post("https://oauth2.googleapis.com/token")
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(form)
            .send()
            .await
            .map_err(|_| "network")?;
        if !token.status().is_success() {
            return Err("unavailable".into());
        }
        let token = token
            .json::<Value>()
            .await
            .map_err(|_| "invalid_response")?;
        Ok(text(&token, "id_token")?.to_owned())
    }
}

async fn apple(vault: &Vault, intent: &str) -> Result<Value, String> {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
    use sha2::{Digest, Sha256};
    let verifier = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let start = post(
        "/api/v1/apple/start",
        json!({"app":APP,"intent":intent,"challenge":challenge}),
        None,
    )
    .await?;
    let state = text(&start, "state")?;
    let result = native(
        app()?,
        "apple",
        json!({"state":state,"nonce":text(&start,"nonce")?}),
    )
    .await?;
    if result["cancelled"] == true {
        return Err("cancelled".into());
    }
    if text(&result, "state")? != state {
        return Err("invalid_response".into());
    }
    let mut body = json!({"state":state,"code":text(&result,"code")?,"verifier":verifier});
    if intent == "login" {
        body["mobile"] = device(vault, true).await?;
    }
    if let Some(name) = result["name"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        body["name"] = json!(name.chars().take(100).collect::<String>());
    }
    post("/api/v1/apple/finish", body, None).await
}

async fn proof(
    vault: &Vault,
    method: Provider,
    password: &str,
    intent: &str,
) -> Result<Value, String> {
    if matches!(method, Provider::Password) {
        if password.is_empty() {
            return Err("4001".into());
        }
        return Ok(json!({"password":password}));
    }
    let config = providers().await?;
    match method {
        Provider::Apple if config["apple"] == true => apple(vault, intent).await,
        Provider::Google => Ok(json!({"google":google(text(&config,"client")?).await?,
              "client":{"app":APP,"platform":std::env::consts::OS}})),
        _ => Err("invalid_provider".into()),
    }
}

async fn latest(previous: &Vault, generation: u64) -> Result<Vault, String> {
    let vault = read().await?;
    if generation != LOGIN_GENERATION.load(Ordering::SeqCst) || !vault.same_login(previous) {
        return Err("cancelled".into());
    }
    Ok(vault)
}

async fn finish(
    previous: &Vault,
    generation: u64,
    email: String,
    result: Value,
) -> Result<Value, String> {
    if let Some(challenge) = result["confirmation"].as_str() {
        let _guard = LOCK.lock().await;
        latest(previous, generation).await?;
        let id = park("replace", challenge.into(), email).await;
        return Ok(
            json!({"confirmation":id,"model":result["current"]["model"],"deviceClass":result["current"]["deviceClass"]}),
        );
    }
    if result["needs_consent"] == true {
        let _guard = LOCK.lock().await;
        latest(previous, generation).await?;
        let id = park(
            "apple",
            text(&result, "registration")?.to_owned(),
            String::new(),
        )
        .await;
        return Ok(json!({"registration":id}));
    }
    let tokens = checked_tokens(result)?;
    let email = if email.is_empty() {
        get("/api/v1/identities", Some(&tokens.access_token))
            .await
            .ok()
            .and_then(|data| data["email"].as_str().map(str::to_owned))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "GEEKFUN".into())
    } else {
        email
    };
    let session = Session {
        handle: Uuid::new_v4().to_string(),
        email,
        tokens,
    };
    let response = session.public();
    let _guard = LOCK.lock().await;
    let mut vault = latest(previous, generation).await?;
    vault.session = Some(session);
    save(&vault).await?;
    Ok(response)
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Restore,
    Code {
        email: String,
        register: bool,
    },
    Reset {
        email: String,
    },
    Login {
        email: String,
        password: String,
        verification: String,
    },
    LoginCode {
        email: String,
        code: String,
        verification: String,
    },
    Register {
        email: String,
        code: String,
        password: String,
        verification: String,
        consent: bool,
    },
    Confirm {
        confirmation: String,
    },
    Cancel,
    Providers,
    Provider {
        provider: Provider,
    },
    Consent {
        registration: String,
        consent: bool,
    },
    Legal {
        document: String,
    },
    #[cfg(target_os = "ios")]
    Billing {
        handle: String,
        operation: billing::Operation,
    },
    Security {
        handle: String,
        change: Change,
    },
}

#[tauri::command]
pub async fn mobile_account(request: Request) -> Result<Value, String> {
    let request = match request {
        Request::Providers => {
            #[cfg(target_os = "ios")]
            if environment().await? == StoreEnvironment::Sandbox {
                return Ok(json!({"apple":false,"google":false,"sandbox":true}));
            }
            // Only provider discovery can fall back to password login. An unknown
            // store environment must never select the production account screen.
            let config = providers()
                .await
                .unwrap_or_else(|_| json!({"apple":false,"google":false}));
            return Ok(json!({"apple":config["apple"],"google":config["google"],"sandbox":false}));
        }
        Request::Legal { document } => {
            return native(app()?, "legal", json!({"document":document})).await
        }
        Request::Cancel => {
            let _guard = LOCK.lock().await;
            LOGIN_GENERATION.fetch_add(1, Ordering::SeqCst);
            *PENDING.lock().await = None;
            return Ok(Value::Null);
        }
        Request::Restore => {
            #[cfg(target_os = "ios")]
            tauri::async_runtime::spawn(async {
                let _ = billing::observe().await;
            });
            return Ok(snapshot()
                .await?
                .session
                .as_ref()
                .map_or(Value::Null, Session::public));
        }
        Request::Security { handle, change } => return security::run(&handle, change).await,
        #[cfg(target_os = "ios")]
        Request::Billing { handle, operation } => return billing::run(&handle, operation).await,
        Request::Code { email, register } => {
            return post(
                "/api/accounts/mailer",
                json!({
                    "email": email, "email_type": if register {"REGISTER"} else {"LOGIN"}
                }),
                None,
            )
            .await
        }
        Request::Reset { email } => {
            return post("/api/auth/forgot-password", json!({"email":email}), None).await
        }
        request => request,
    };
    // Serialize competing sign-ins without making a native sheet own the vault.
    let _login = LOGIN.try_lock().map_err(|_| "unavailable")?;
    let generation = LOGIN_GENERATION.load(Ordering::SeqCst);
    let vault = snapshot().await?;
    let (email, result) = match request {
        Request::Login {
            email,
            password,
            verification,
        } => {
            let body = json!({"email":email, "password":password,"mode":"password","mobile":device(&vault,true).await?, "turnstile_token":verification});
            (email, post("/api/auth/login", body, None).await?)
        }
        Request::LoginCode {
            email,
            code,
            verification,
        } => {
            let body = json!({"email":email,"code":code,"mode":"code","mobile":device(&vault,true).await?,"turnstile_token":verification});
            (email, post("/api/auth/login", body, None).await?)
        }
        Request::Register {
            email,
            code,
            password,
            verification,
            consent,
        } => {
            if !consent {
                return Err("consent".into());
            }
            let body = json!({"email":email,"password":password,"mode":"password","code":code,"consent":true,"mobile":device(&vault,true).await?,"turnstile_token":verification});
            (email, post("/api/auth/register", body, None).await?)
        }
        Request::Provider { provider } => {
            let config = providers().await?;
            let data = match provider {
                Provider::Apple if config["apple"] == true => apple(&vault, "login").await?,
                Provider::Google => {
                    let token = google(text(&config, "client")?).await?;
                    let response=post("/api/auth/login",json!({"mode":"google","id_token":token,"mobile":device(&vault,true).await?}),None).await;
                    if matches!(&response,Err(code) if code=="4015") {
                        let _guard = LOCK.lock().await;
                        latest(&vault, generation).await?;
                        let id = park("google", token, String::new()).await;
                        return Ok(json!({"registration":id}));
                    }
                    response?
                }
                _ => return Err("invalid_provider".into()),
            };
            (String::new(), data)
        }
        Request::Consent {
            registration,
            consent,
        } => {
            if !consent {
                return Err("consent".into());
            }
            let pending = take(&registration).await?;
            let mobile = device(&vault, true).await?;
            let data=match pending.kind{
                "apple"=>post("/api/v1/apple/register",json!({"registration":pending.secret,"mobile":mobile,"consent":true}),None).await?,
                "google"=>post("/api/auth/register",json!({"mode":"google","id_token":pending.secret,"mobile":mobile,"consent":true}),None).await?,
                _=>return Err("5043".into())
            };
            (String::new(), data)
        }
        Request::Confirm { confirmation } => {
            let pending = take(&confirmation).await?;
            if pending.kind != "replace" {
                return Err("5043".into());
            }
            let mut body = device(&vault, false).await?;
            body["confirmation"] = json!(pending.secret);
            (
                pending.email,
                post("/api/v1/mobile/confirm", body, None).await?,
            )
        }
        #[cfg(target_os = "ios")]
        Request::Billing { .. } => unreachable!(),
        Request::Security { .. }
        | Request::Providers
        | Request::Legal { .. }
        | Request::Cancel
        | Request::Code { .. }
        | Request::Reset { .. }
        | Request::Restore => unreachable!(),
    };
    finish(&vault, generation, email, result).await
}

pub(crate) async fn workspace_secret(owner: &str, new_key: Option<&str>) -> Result<String, String> {
    let _guard = LOCK.lock().await;
    let mut data = read().await?;
    let (value, changed) = data.workspace_secret(owner, new_key)?;
    if changed {
        save(&data).await?;
    }
    Ok(value)
}

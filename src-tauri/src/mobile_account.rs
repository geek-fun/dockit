//! Mobile tokens and installation proof stay in native storage. The webview
//! receives only a per-login handle, which is never accepted by the server.
mod security;

use crate::{
    common::console,
    session::{session_rejected_error, RefreshedSession},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri_plugin_mobile_account::native;
use tokio::sync::Mutex;
use uuid::Uuid;

const APP: &str = "dockit";
static LOCK: Mutex<()> = Mutex::const_new(());

#[derive(Serialize, Deserialize)]
struct Vault {
    #[serde(default)]
    workspace_keys: std::collections::BTreeMap<String, String>,
    installation: String,
    session: Option<Session>,
}

#[derive(Serialize, Deserialize)]
struct Session {
    handle: String,
    email: String,
    #[serde(flatten)]
    tokens: Tokens,
}

#[derive(Serialize, Deserialize)]
struct Tokens {
    #[serde(rename = "accountId")]
    account: String,
    access_token: String,
    refresh_token: String,
}

impl Session {
    fn public(&self) -> Value {
        json!({"handle": self.handle, "accountId": self.tokens.account, "email": self.email})
    }
}

fn app() -> Result<&'static tauri::AppHandle, String> {
    crate::APP_HANDLE
        .get()
        .ok_or_else(|| "account_storage".into())
}

async fn read() -> Result<Vault, String> {
    let raw = native(app()?, "readSession", json!({})).await?;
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
    serde_json::from_str(value).map_err(|_| "account_storage".into())
}

async fn save(vault: &Vault) -> Result<(), String> {
    let text = serde_json::to_string(vault).map_err(|_| "account_storage")?;
    native(app()?, "writeSession", json!({"value":text})).await?;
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

fn checked_tokens(data: Value) -> Result<Tokens, String> {
    let tokens: Tokens = serde_json::from_value(data).map_err(|_| "invalid_response")?;
    if tokens.account.is_empty()
        || !tokens.access_token.starts_with("ma1.")
        || !tokens.refresh_token.starts_with("mr1.")
    {
        return Err("invalid_response".into());
    }
    Ok(tokens)
}

async fn post(path: &str, body: Value, access: Option<&str>) -> Result<Value, String> {
    let request = console::client()
        .post(format!("{}{path}", console::api_base_url()))
        .json(&body);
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
    if status.as_u16() == 401 {
        return Err(expired());
    }
    let mut raw = response
        .json::<Value>()
        .await
        .map_err(|_| "invalid_response")?;
    let code = raw["code"].as_u64().ok_or("invalid_response")?;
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
    let _guard = LOCK.lock().await;
    let vault = read().await?;
    Ok(current(&vault, handle)?.tokens.access_token.clone())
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
    // Local sign-out must survive a network outage.
    if let Ok(mut proof) = device(&vault, false).await {
        proof["refresh_token"] = json!(lease);
        tauri::async_runtime::spawn(async move {
            let _ = post("/api/v1/mobile/logout", proof, None).await;
        });
    }
    Ok(())
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Apple,
    Google,
    Password,
}

async fn get(path: &str, token: Option<&str>) -> Result<Value, String> {
    let request = console::client().get(format!("{}{path}", console::api_base_url()));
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
            .map_err(|_| "network")?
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

struct Pending {
    id: String,
    secret: String,
    issued: std::time::Instant,
    kind: &'static str,
    email: String,
}
static PENDING: Mutex<Option<Pending>> = Mutex::const_new(None);

async fn park(kind: &'static str, secret: String, email: String) -> String {
    let id = Uuid::new_v4().to_string();
    *PENDING.lock().await = Some(Pending {
        id: id.clone(),
        secret,
        issued: std::time::Instant::now(),
        kind,
        email,
    });
    id
}
async fn take(id: &str) -> Result<Pending, String> {
    let mut pending = PENDING.lock().await;
    if !pending.as_ref().is_some_and(|item| {
        item.id == id
            && item.issued.elapsed().as_secs() < if item.kind == "replace" { 300 } else { 180 }
    }) {
        return Err("5043".into());
    }
    pending.take().ok_or_else(|| "5043".into())
}

async fn finish(vault: &mut Vault, email: String, result: Value) -> Result<Value, String> {
    if let Some(challenge) = result["confirmation"].as_str() {
        let id = park("replace", challenge.into(), email).await;
        return Ok(
            json!({"confirmation":id,"model":result["current"]["model"],"deviceClass":result["current"]["deviceClass"]}),
        );
    }
    if result["needs_consent"] == true {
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
    vault.session = Some(session);
    save(vault).await?;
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
    Security {
        handle: String,
        change: security::Change,
    },
}

#[tauri::command]
pub async fn mobile_account(request: Request) -> Result<Value, String> {
    let request = match request {
        Request::Providers => {
            let config = providers().await?;
            return Ok(json!({"apple":config["apple"],"google":config["google"]}));
        }
        Request::Legal { document } => {
            return native(app()?, "legal", json!({"document":document})).await
        }
        Request::Cancel => {
            *PENDING.lock().await = None;
            return Ok(Value::Null);
        }
        request => request,
    };
    let _guard = LOCK.lock().await;
    let mut vault = read().await?;
    let (email, result) = match request {
        Request::Providers | Request::Legal { .. } | Request::Cancel => unreachable!(),
        Request::Restore => return Ok(vault.session.as_ref().map_or(Value::Null, Session::public)),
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
        Request::Security { handle, change } => {
            return security::run(&mut vault, &handle, change).await
        }
    };
    finish(&mut vault, email, result).await
}

pub(crate) async fn workspace_secret(owner: &str, new_key: Option<&str>) -> Result<String, String> {
    let _guard = LOCK.lock().await;
    let mut data = read().await?;
    if new_key == Some("") && !data.workspace_keys.contains_key(owner) {
        return Ok(String::new());
    }
    if data.session.as_ref().map(|s| s.tokens.account.as_str()) != Some(owner) {
        return Err("locked".into());
    }
    if let Some(value) = new_key {
        if value.is_empty() {
            data.workspace_keys.remove(owner);
            save(&data).await?;
            return Ok(String::new());
        }
        if !data.workspace_keys.contains_key(owner) {
            data.workspace_keys.insert(owner.into(), value.into());
            save(&data).await?;
        }
    }
    data.workspace_keys
        .get(owner)
        .cloned()
        .ok_or_else(|| "locked".into())
}

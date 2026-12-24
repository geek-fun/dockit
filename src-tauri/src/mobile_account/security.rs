use super::{current, expired, get, post, proof, renew, save, text, Provider, Vault};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Instant;
use tokio::sync::Mutex;
use uuid::Uuid;

const PATH: &str = "/api/v1/security";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Verification {
    method: Provider,
    #[serde(default)]
    password: String,
    email: Option<String>,
}

impl Verification {
    async fn resolve(self, vault: &Vault, intent: &str) -> Result<Value, String> {
        let mut value = proof(vault, self.method, &self.password, intent).await?;
        if matches!(self.method, Provider::Password) && intent == "merge" {
            value["email"] = json!(self.email.ok_or("4001")?);
        }
        Ok(value)
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Change {
    Summary,
    Email {
        proof: Verification,
        email: String,
    },
    VerifyEmail {
        challenge: String,
        code: String,
    },
    Password {
        proof: Verification,
        password: String,
    },
    Link {
        proof: Verification,
        provider: Provider,
    },
    Unlink {
        proof: Verification,
        provider: Provider,
    },
    Merge {
        proof: Verification,
        other: Verification,
    },
    ConfirmMerge {
        confirmation: String,
    },
    CancelMerge {
        confirmation: String,
    },
    LogoutOthers {
        proof: Verification,
    },
    RevokeMobile {
        proof: Verification,
        activation_id: String,
    },
    RevokeDesktop {
        proof: Verification,
        device_id: String,
        revision: Option<String>,
    },
    Delete {
        proof: Verification,
        confirm: bool,
    },
}

// Bind short-lived challenges to this login. Web content only sees an opaque reference.
struct Challenge {
    handle: String,
    reference: String,
    field: &'static str,
    value: String,
    issued: Instant,
}
static CHALLENGE: Mutex<Option<Challenge>> = Mutex::const_new(None);

pub async fn clear(handle: &str) {
    let mut pending = CHALLENGE.lock().await;
    if pending.as_ref().is_some_and(|entry| entry.handle == handle) {
        *pending = None;
    }
}

async fn resolve(handle: &str, reference: &str, field: &str) -> Result<String, String> {
    let pending = CHALLENGE.lock().await;
    pending
        .as_ref()
        .filter(|entry| {
            entry.handle == handle
                && entry.reference == reference
                && entry.field == field
                && entry.issued.elapsed().as_secs() < if field == "challenge" { 600 } else { 180 }
        })
        .map(|entry| entry.value.clone())
        .ok_or_else(|| "4022".to_string())
}

async fn prepare(vault: &Vault, handle: &str, change: Change) -> Result<Value, String> {
    let (owner, mut payload) = match change {
        Change::Summary => return Ok(Value::Null),
        Change::VerifyEmail { challenge, code } => {
            return Ok(json!({
                "action":"verify-email","code":code,"challenge":resolve(handle,&challenge,"challenge").await?
            }))
        }
        Change::ConfirmMerge { confirmation } => {
            return Ok(json!({
                "action":"confirm-merge","confirmation":resolve(handle,&confirmation,"confirmation").await?
            }))
        }
        Change::CancelMerge { confirmation } => {
            return Ok(json!({
                "action":"cancel-merge","confirmation":resolve(handle,&confirmation,"confirmation").await?
            }))
        }
        Change::Email { proof, email } => (proof, json!({"action":"email","email":email})),
        Change::Password { proof, password } => {
            (proof, json!({"action":"password","password":password}))
        }
        Change::Link {
            proof: owner,
            provider,
        } => {
            if matches!(provider, Provider::Password) {
                return Err("invalid_provider".into());
            }
            let verified = owner.resolve(vault, "verify").await?;
            let other = proof(vault, provider, "", "link").await?;
            return Ok(json!({"action":"link","proof":verified,"other":other}));
        }
        Change::Unlink { proof, provider } => {
            (proof, json!({"action":"unlink","provider":provider}))
        }
        Change::Merge { proof, other } => {
            let verified = proof.resolve(vault, "verify").await?;
            let second = other.resolve(vault, "merge").await?;
            return Ok(json!({"action":"merge","proof":verified,"other":second}));
        }
        Change::LogoutOthers { proof } => (proof, json!({"action":"logout-others"})),
        Change::RevokeMobile {
            proof,
            activation_id,
        } => (
            proof,
            json!({"action":"revoke-mobile","activationId":activation_id}),
        ),
        Change::RevokeDesktop {
            proof,
            device_id,
            revision,
        } => (
            proof,
            json!({"action":"revoke-desktop","deviceId":device_id,"revision":revision}),
        ),
        Change::Delete { proof, confirm } => {
            if !confirm {
                return Err("consent".into());
            }
            (proof, json!({"action":"delete","confirm":true}))
        }
    };
    payload["proof"] = owner.resolve(vault, "verify").await?;
    Ok(payload)
}

async fn send(vault: &Vault, handle: &str, body: &Value) -> Result<Value, String> {
    let access = &current(vault, handle)?.tokens.access_token;
    if body.is_null() {
        get(PATH, Some(access)).await
    } else {
        post(PATH, body.clone(), Some(access)).await
    }
}

pub async fn run(vault: &mut Vault, handle: &str, change: Change) -> Result<Value, String> {
    current(vault, handle)?;
    let body = prepare(vault, handle, change).await?;
    let mut response = match send(vault, handle, &body).await {
        Err(e) if e == expired() => {
            renew(vault, handle).await?;
            send(vault, handle, &body).await?
        }
        result => result?,
    };
    if body.is_null() {
        if text(&response, "accountId")? != current(vault, handle)?.tokens.account {
            return Err(expired());
        }
        return Ok(response);
    }
    if let Some(sign_out) = response["signOut"].as_bool() {
        clear(handle).await;
        if sign_out {
            if body["action"] == "delete" {
                let owner = current(vault, handle)?.tokens.account.clone();
                vault.workspace_keys.remove(&owner);
            }
            vault.session = None;
            save(vault).await?;
        }
        return Ok(json!({"signOut":sign_out}));
    }
    let field = match body["action"].as_str() {
        Some("email") => "challenge",
        Some("merge") if response["reason"].is_string() => {
            clear(handle).await;
            response["confirmation"] = Value::Null;
            return Ok(response);
        }
        Some("merge") => "confirmation",
        _ => return Err("invalid_response".into()),
    };
    let value = text(&response, field)?.to_owned();
    let reference = Uuid::new_v4().to_string();
    response[field] = json!(reference);
    *CHALLENGE.lock().await = Some(Challenge {
        handle: handle.into(),
        reference,
        field,
        value,
        issued: Instant::now(),
    });
    Ok(response)
}

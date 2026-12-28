use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex;
use uuid::Uuid;

#[cfg(all(desktop, test))]
#[path = "billing.rs"]
mod billing;

#[derive(Serialize, Deserialize)]
pub(super) struct Vault {
    #[serde(default)]
    pub(super) workspace_keys: std::collections::BTreeMap<String, String>,
    pub(super) installation: String,
    pub(super) session: Option<Session>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Session {
    pub(super) handle: String,
    pub(super) email: String,
    #[serde(flatten)]
    pub(super) tokens: Tokens,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Tokens {
    #[serde(rename = "accountId")]
    pub(super) account: String,
    pub(super) access_token: String,
    pub(super) refresh_token: String,
}

impl Session {
    pub(super) fn public(&self) -> Value {
        json!({"handle": self.handle, "accountId": self.tokens.account, "email": self.email})
    }
}

pub(super) fn checked_tokens(data: Value) -> Result<Tokens, String> {
    let tokens: Tokens = serde_json::from_value(data).map_err(|_| "invalid_response")?;
    if tokens.account.trim().is_empty()
        || tokens.access_token.len() <= 4
        || tokens.refresh_token.len() <= 4
        || !tokens.access_token.starts_with("ma1.")
        || !tokens.refresh_token.starts_with("mr1.")
    {
        return Err("invalid_response".into());
    }
    Ok(tokens)
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Apple,
    Google,
    Password,
}

pub(super) struct Pending {
    pub(super) id: String,
    pub(super) secret: String,
    issued: std::time::Instant,
    pub(super) kind: &'static str,
    pub(super) email: String,
}
pub(super) static PENDING: Mutex<Option<Pending>> = Mutex::const_new(None);

pub(super) async fn park(kind: &'static str, secret: String, email: String) -> String {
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
pub(super) async fn take(id: &str) -> Result<Pending, String> {
    let mut pending = PENDING.lock().await;
    if pending.as_ref().is_some_and(|item| {
        item.issued.elapsed().as_secs() >= if item.kind == "replace" { 300 } else { 180 }
    }) {
        *pending = None;
    }
    if !pending.as_ref().is_some_and(|item| item.id == id) {
        return Err("5043".into());
    }
    pending.take().ok_or_else(|| "5043".into())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Verification {
    pub(super) method: Provider,
    #[serde(default)]
    pub(super) password: String,
    pub(super) email: Option<String>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Change {
    Summary {},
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

impl Vault {
    pub(super) fn same_login(&self, previous: &Self) -> bool {
        self.installation == previous.installation
            && self.session.as_ref().map(|s| &s.handle)
                == previous.session.as_ref().map(|s| &s.handle)
    }

    pub(super) fn workspace_secret(
        &mut self,
        owner: &str,
        new_key: Option<&str>,
    ) -> Result<(String, bool), String> {
        if new_key == Some("") && !self.workspace_keys.contains_key(owner) {
            return Ok((String::new(), false));
        }
        if self.session.as_ref().map(|s| s.tokens.account.as_str()) != Some(owner) {
            return Err("locked".into());
        }
        match new_key {
            Some("") => {
                self.workspace_keys.remove(owner);
                Ok((String::new(), true))
            }
            Some(value) if !self.workspace_keys.contains_key(owner) => {
                self.workspace_keys.insert(owner.into(), value.into());
                Ok((value.into(), true))
            }
            _ => self
                .workspace_keys
                .get(owner)
                .cloned()
                .map(|v| (v, false))
                .ok_or_else(|| "locked".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tokens() -> Value {
        json!({"accountId":"owner","access_token":"ma1.test","refresh_token":"mr1.test"})
    }

    fn signed_in() -> Vault {
        Vault {
            workspace_keys: Default::default(),
            installation: "device".into(),
            session: Some(Session {
                handle: "opaque".into(),
                email: "owner@example.com".into(),
                tokens: checked_tokens(tokens()).unwrap(),
            }),
        }
    }

    #[test]
    fn malformed_or_incomplete_mobile_credentials_are_rejected() {
        for (field, value) in [
            ("accountId", " "),
            ("access_token", "ma1."),
            ("refresh_token", "mr1."),
            ("access_token", "mr1.other"),
            ("refresh_token", "ma1.other"),
        ] {
            let mut pair = tokens();
            pair[field] = json!(value);
            assert!(checked_tokens(pair).is_err());
        }
        assert!(checked_tokens(json!({})).is_err());
    }

    #[test]
    fn public_session_contains_only_an_opaque_handle_and_profile() {
        let session = signed_in().session.unwrap();
        assert_eq!(
            session.public(),
            json!({
                "handle":"opaque","accountId":"owner","email":"owner@example.com"
            })
        );
    }

    #[test]
    fn late_login_can_survive_a_refresh_but_not_a_session_or_installation_change() {
        let before = signed_in();
        let mut current = signed_in();
        current.session.as_mut().unwrap().tokens.refresh_token = "mr1.next".into();
        assert!(current.same_login(&before));
        current.session.as_mut().unwrap().handle = "replacement".into();
        assert!(!current.same_login(&before));
        current.session = None;
        assert!(!current.same_login(&before));
        let mut replacement = signed_in();
        replacement.installation = "new-device".into();
        assert!(!replacement.same_login(&before));
    }

    #[test]
    fn workspace_key_is_owner_scoped_and_only_inserted_once() {
        let mut vault = signed_in();
        assert!(vault.workspace_secret("owner", None).is_err());
        assert_eq!(
            vault.workspace_secret("owner", Some("first")).unwrap(),
            ("first".into(), true)
        );
        assert_eq!(
            vault.workspace_secret("owner", Some("again")).unwrap(),
            ("first".into(), false)
        );
        assert_eq!(
            vault.workspace_secret("owner", None).unwrap(),
            ("first".into(), false)
        );
        assert!(vault.workspace_secret("other", Some("key")).is_err());
        vault.session.as_mut().unwrap().tokens.account = "other".into();
        assert!(vault.workspace_secret("owner", Some("")).is_err());
        vault.session = None;
        assert!(vault.workspace_secret("owner", None).is_err());
        assert!(vault.workspace_secret("owner", Some("")).is_err());
        assert_eq!(vault.workspace_keys["owner"], "first");
    }

    #[test]
    fn removing_a_key_returns_no_secret_and_is_idempotent_after_account_deletion() {
        let mut vault = signed_in();
        vault.workspace_secret("owner", Some("first")).unwrap();
        assert_eq!(
            vault.workspace_secret("owner", Some("")).unwrap(),
            (String::new(), true)
        );
        vault.session = None;
        assert_eq!(
            vault.workspace_secret("owner", Some("")).unwrap(),
            (String::new(), false)
        );
        assert!(vault.workspace_keys.is_empty());
    }

    #[tokio::test]
    async fn pending_proofs_are_opaque_single_use_and_expire_by_kind() {
        let old = park("google", "superseded".into(), String::new()).await;
        let id = park("apple", "secret".into(), String::new()).await;
        assert_ne!(id, "secret");
        assert!(take(&old).await.is_err());
        assert_eq!(take(&id).await.unwrap().secret, "secret");
        assert!(take(&id).await.is_err());
        for (kind, age, allowed) in [
            ("google", 180, false),
            ("apple", 180, false),
            ("replace", 200, true),
            ("replace", 300, false),
        ] {
            let id = park(kind, "test".into(), "user@example.com".into()).await;
            PENDING.lock().await.as_mut().unwrap().issued -= std::time::Duration::from_secs(age);
            assert_eq!(take(&id).await.is_ok(), allowed);
            assert!(PENDING.lock().await.is_none());
        }
    }

    #[test]
    fn account_changes_reject_unknown_actions_fields_and_proof_data() {
        let mut body =
            json!({"kind":"revoke-mobile","activationId":"phone","proof":{"method":"apple"}});
        assert!(matches!(serde_json::from_value::<Change>(body.clone()),
            Ok(Change::RevokeMobile{activation_id,..}) if activation_id=="phone"));
        body["proof"]["extra"] = json!(true);
        assert!(serde_json::from_value::<Change>(body).is_err());
        for invalid in [
            json!({"kind":"summary","extra":"ignored"}),
            json!({"kind":"unknown"}),
            json!({"kind":"delete","proof":{"method":"password"}}),
            json!({"kind":"delete","confirm":true,"proof":{"method":"apple"},"extra":true}),
        ] {
            assert!(serde_json::from_value::<Change>(invalid).is_err());
        }
    }
}

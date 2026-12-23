use aws_config::{profile::ProfileFileCredentialsProvider, BehaviorVersion, Region};
use aws_credential_types::{provider::ProvideCredentials, Credentials};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};
use tokio::sync::Mutex;
use uuid::Uuid;

pub(crate) fn now() -> u64 {
    UNIX_EPOCH.elapsed().unwrap_or_default().as_secs()
}

pub(crate) fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str, String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("Missing AWS {key}"))
}

fn expiry(seconds: u64) -> Result<SystemTime, String> {
    UNIX_EPOCH
        .checked_add(Duration::from_secs(seconds))
        .filter(|t| *t > SystemTime::now())
        .ok_or_else(|| "AWS_SESSION_EXPIRED. Sign in to the selected identity again.".into())
}

pub(crate) fn role_expiration(millis: i64) -> Result<u64, String> {
    let seconds = u64::try_from(millis).map_err(|_| "Invalid AWS session lifetime")? / 1000;
    expiry(seconds)?;
    Ok(seconds)
}

fn saved_expiration(auth: &Value) -> Option<u64> {
    auth["expirationTimestamp"].as_u64().map(|v| {
        if auth["kind"] == "sso" && v >= 100_000_000_000 {
            v / 1000
        } else {
            v
        }
    })
}

pub(crate) async fn vault(id: &str, save: Option<Value>) -> Result<Value, String> {
    let id = Uuid::parse_str(id).map_err(|_| "Invalid AWS identity reference")?;
    tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let entry = keyring::Entry::new("club.geekfun.dockit.aws", &id.to_string())
            .map_err(|_| "System credential store is unavailable")?;
        match save {
            Some(Value::Null) => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(Value::Null),
                Err(_) => Err("Cannot remove the saved AWS secret".into()),
            },
            Some(value) => {
                entry.set_password(&value.to_string()).map_err(|_| {
                    "Cannot save AWS credentials. Unlock the system credential store and retry."
                })?;
                Ok(Value::Null)
            }
            None => {
                let value = entry.get_password().map_err(|_| {
                    "AWS identity unavailable. Unlock the system credential store or reconfigure this identity."
                })?;
                serde_json::from_str(&value).map_err(|_| "Invalid saved AWS identity".to_owned())
            }
        }
    })
    .await
    .map_err(|_| "System credential store operation failed")?
}

#[tauri::command]
pub async fn aws_store_identity(auth: Value) -> Result<Value, String> {
    let kind = field(&auth, "kind")?;
    if !matches!(kind, "accessKey" | "sso" | "assumeRole") {
        return Err("Expected an AWS access key or temporary credentials".into());
    }
    // Legacy temporary credentials can already be expired at migration time.
    let mut legacy = auth.clone();
    legacy["expirationTimestamp"] = Value::Null;
    let credentials = access_credentials(&legacy)?;
    let id = Uuid::new_v4().to_string();
    let record = json!({
      "accessKeyId": credentials.access_key_id(),
      "secretAccessKey": credentials.secret_access_key(),
      "sessionToken": credentials.session_token(),
      "expirationTimestamp": saved_expiration(&auth),
      "kind": kind,
    });
    vault(&id, Some(record)).await?;
    Ok(json!({
        "kind": kind,
        "identityId": id,
        "expirationTimestamp": saved_expiration(&auth),
        "region": auth["region"],
    }))
}

#[tauri::command]
pub async fn aws_forget_identity<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    identity_id: String,
) -> Result<(), String> {
    use tauri_plugin_store::StoreExt;
    let store = app
        .store(".store.dat")
        .map_err(|_| "Cannot check AWS identity usage")?;
    let connections = store.get("connections").unwrap_or_else(|| json!([]));
    if connections
        .as_array()
        .ok_or("Invalid connection store")?
        .iter()
        .any(|c| c.pointer("/auth/identityId").and_then(Value::as_str) == Some(&identity_id))
    {
        return Err("This identity is still in use".into());
    }
    vault(&identity_id, Some(Value::Null)).await?;
    SESSIONS.lock().await.remove(&identity_id);
    Ok(())
}

fn access_credentials(auth: &Value) -> Result<Credentials, String> {
    let token = auth["sessionToken"]
        .as_str()
        .filter(|v| !v.is_empty())
        .map(String::from);
    if matches!(auth["kind"].as_str(), Some("sso" | "assumeRole")) && token.is_none() {
        return Err("AWS_SIGN_IN_REQUIRED. Reconnect the selected identity.".into());
    }
    Ok(Credentials::new(
        field(auth, "accessKeyId")?,
        field(auth, "secretAccessKey")?,
        token,
        saved_expiration(auth).map(expiry).transpose()?,
        "DocKit",
    ))
}

#[derive(Default)]
struct Session {
    credentials: Option<Credentials>,
    refreshed: Option<Instant>,
    portal: Option<(String, u64)>,
    target: Option<Value>,
    prompted: bool,
    principal: Option<Value>,
    verified: bool,
    last_failure: Option<(Instant, String)>,
}

type Slot = Arc<Mutex<Session>>;
static SESSIONS: LazyLock<Mutex<HashMap<String, Slot>>> = LazyLock::new(Default::default);
async fn slot(id: &str) -> Slot {
    SESSIONS
        .lock()
        .await
        .entry(id.to_string())
        .or_default()
        .clone()
}

pub(crate) async fn profile(name: &str) -> Result<Credentials, String> {
    if name.trim().is_empty() {
        return Err("Select a named AWS profile".into());
    }
    let credential = ProfileFileCredentialsProvider::builder()
        .profile_name(name)
        .build()
        .provide_credentials()
        .await
        .map_err(|_| {
            concat!(
                "AWS_PROFILE_UNAVAILABLE. Check this profile, its role chain or credential process. ",
                "For IAM Identity Center, run aws sso login for this profile and retry."
            )
        })?;
    if credential
        .expiry()
        .is_some_and(|time| time <= SystemTime::now())
    {
        return Err("AWS_SESSION_EXPIRED. Refresh the selected profile and retry.".into());
    }
    Ok(credential)
}

pub(crate) async fn assume(
    auth: &Value,
    external: Option<&str>,
    mfa: Option<&str>,
) -> Result<Credentials, String> {
    let serial = auth["mfaSerial"].as_str().filter(|s| !s.is_empty());
    if serial.is_some() && mfa.is_none() {
        return Err("AWS_MFA_REQUIRED. Enter a new MFA code for the selected role.".into());
    }
    let source = profile(field(auth, "sourceProfileName")?).await?;
    let config = aws_config::defaults(BehaviorVersion::latest())
        .region(Region::new(field(auth, "stsRegion")?.to_owned()))
        .credentials_provider(source)
        .load()
        .await;
    let result = aws_sdk_sts::Client::new(&config)
        .assume_role()
        .role_session_name("dockit-session")
        .role_arn(field(auth,"roleArn")?).set_external_id(external.map(str::to_string))
        .set_serial_number(serial.map(str::to_string)).set_token_code(mfa.map(str::to_string))
        .send()
        .await
        .map_err(|_| "STS AssumeRole failed. Check the source profile, trust policy, External ID and MFA code.")?;
    let c = result.credentials().ok_or("STS returned no credentials")?;
    let exp = expiry(
        c.expiration()
            .secs()
            .try_into()
            .map_err(|_| "Invalid STS expiration")?,
    )?;
    Ok(Credentials::new(
        c.access_key_id(),
        c.secret_access_key(),
        Some(c.session_token().into()),
        Some(exp),
        "DocKitSTS",
    ))
}

async fn sso(auth: &Value, portal: Option<&(String, u64)>) -> Result<Credentials, String> {
    let (token, _) = portal
        .filter(|(_, until)| *until > now())
        .ok_or("AWS_SIGN_IN_REQUIRED. Sign in to IAM Identity Center again.")?;
    let config = aws_config::defaults(BehaviorVersion::latest())
        .region(Region::new(field(auth, "ssoRegion")?.to_owned()))
        .no_credentials()
        .load()
        .await;
    let response = aws_sdk_sso::Client::new(&config)
        .get_role_credentials()
        .access_token(token)
        .account_id(field(auth, "accountId")?)
        .role_name(field(auth, "roleName")?)
        .send()
        .await
        .map_err(|_| "AWS_SIGN_IN_REQUIRED. Check your account assignment and sign in again.")?;
    let c = response
        .role_credentials()
        .ok_or("SSO returned no credentials")?;
    Ok(Credentials::new(
        c.access_key_id().ok_or("Missing SSO key")?,
        c.secret_access_key().ok_or("Missing SSO secret")?,
        Some(c.session_token().ok_or("Missing SSO session")?.into()),
        Some(expiry(role_expiration(c.expiration())?)?),
        "DocKitSSO",
    ))
}

fn target(auth: &Value) -> Value {
    if auth["kind"] == "profile" {
        return json!(["profile", auth["profileName"]]);
    }
    json!([
        auth["kind"],
        auth["accountId"],
        auth["roleName"],
        auth["ssoRegion"],
        auth["startUrl"],
        auth["roleArn"],
        auth["sourceProfileName"],
        auth["mfaSerial"],
        auth["stsRegion"]
    ])
}

fn remember(session: &mut Session, auth: &Value, credentials: Credentials) -> Value {
    let seconds = credentials
        .expiry()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs());
    session.credentials = Some(credentials);
    session.verified = false;
    session.last_failure = None;
    session.target = Some(target(auth));
    session.refreshed = Some(Instant::now());
    let mut descriptor = auth.clone();
    descriptor["expirationTimestamp"] = json!(seconds);
    descriptor
}

pub(crate) async fn register(
    auth: Value,
    portal: Option<(String, u64)>,
    assumed: Option<Credentials>,
) -> Result<Value, String> {
    let id = field(&auth, "identityId")?;
    let slot = slot(id).await;
    let mut session = slot.lock().await;
    if session.target.as_ref().is_some_and(|v| *v != target(&auth)) {
        return Err("The selected AWS account or role changed. Choose a new identity.".into());
    }
    let credentials = match assumed {
        Some(c) => c,
        None => sso(&auth, portal.as_ref()).await?,
    };
    session.portal = portal;
    Ok(remember(&mut session, &auth, credentials))
}

async fn renew(auth: &Value, session: &Session) -> Result<Credentials, String> {
    if auth["kind"] == "profile" {
        return profile(field(auth, "profileName")?).await;
    }
    if auth["kind"] == "sso" && auth["accountId"].is_string() {
        return sso(auth, session.portal.as_ref()).await;
    }
    let id = field(auth, "identityId")?;
    if auth["kind"] == "assumeRole" && auth["roleArn"].is_string() {
        let external = if auth["hasExternalId"] == true {
            vault(id, None).await?
        } else {
            Value::Null
        };
        return assume(auth, external["externalId"].as_str(), None).await;
    }
    let saved = vault(id, None).await?;
    if saved["kind"] != auth["kind"] {
        return Err("AWS identity type mismatch".into());
    }
    access_credentials(&saved)
}

fn principal(account: &str, arn: &str) -> Result<Value, String> {
    let parts: Vec<_> = arn.splitn(6, ':').collect();
    if parts.len() != 6
        || parts[4] != account
        || account.len() != 12
        || !account.bytes().all(|b| b.is_ascii_digit())
    {
        return Err("Cannot verify the AWS caller account".into());
    }
    let resource = parts[5];
    let stable = if resource.starts_with("assumed-role/") {
        resource
            .rsplit_once('/')
            .filter(|(r, _)| *r != "assumed-role")
            .ok_or("Invalid AWS role")?
            .0
    } else {
        resource
    };
    Ok(
        json!({"account":account,"role":stable,"id":format!("{}:{}:{}:{}",parts[1],parts[2],account,stable)}),
    )
}

fn verify_principal(auth: &Value, previous: Option<&Value>, actual: &Value) -> Result<(), String> {
    if auth["principalId"]
        .as_str()
        .is_some_and(|v| v != actual["id"])
        || auth["accountId"]
            .as_str()
            .is_some_and(|v| v != actual["account"])
        || previous.is_some_and(|v| v != actual)
    {
        return Err("AWS_IDENTITY_CHANGED. The account or principal changed. Restore the selected identity or create a new connection.".into());
    }
    Ok(())
}

async fn identify(region: &str, c: &Credentials) -> Result<Value, String> {
    let cfg = aws_config::defaults(BehaviorVersion::latest())
        .region(Region::new(region.to_owned()))
        .credentials_provider(c.clone())
        .retry_config(aws_config::retry::RetryConfig::disabled())
        .load()
        .await;
    let caller = aws_sdk_sts::Client::new(&cfg)
        .get_caller_identity()
        .send()
        .await
        .map_err(|e| {
            use aws_sdk_sts::error::ProvideErrorMetadata;
            match e.as_service_error().and_then(|v| v.code()) {
                Some("ExpiredToken" | "ExpiredTokenException") => {
                    "AWS_SESSION_EXPIRED. Sign in again to the selected identity."
                }
                Some("InvalidClientTokenId" | "SignatureDoesNotMatch") => {
                    "STS rejected the credentials. Check the session token and clock."
                }
                _ => "Cannot reach regional AWS STS or verify the selected credentials.",
            }
        })?;
    principal(
        caller.account().ok_or("Missing caller account")?,
        caller.arn().ok_or("Missing caller ARN")?,
    )
}

async fn verified(
    config: &Value,
    auth: &Value,
    c: Credentials,
    session: &mut Session,
    verify: bool,
) -> Result<(Credentials, Value), String> {
    if !verify {
        return Ok((c, Value::Null));
    }
    let actual = match &session.principal {
        Some(p) if session.verified => p.clone(),
        _ => match identify(field(config, "region")?, &c).await {
            Ok(caller) => caller,
            Err(error) => {
                if error.contains("AWS_SESSION_EXPIRED") {
                    session.credentials = None;
                    session.last_failure = Some((Instant::now(), error.clone()));
                    require_session(auth, session, &error);
                }
                return Err(error);
            }
        },
    };
    if let Err(error) = verify_principal(auth, session.principal.as_ref(), &actual) {
        session.credentials = None;
        session.last_failure = Some((Instant::now(), error.clone()));
        require_session(auth, session, &error);
        return Err(error);
    }
    if !session.verified {
        session.prompted = false;
        if let Some(app) = crate::APP_HANDLE.get() {
            let _ = app.emit(
                "aws-principal-verified",
                json!({
                    "kind": auth["kind"],
                    "identityId": auth["identityId"],
                    "profileName": auth["profileName"],
                    "principal": actual
                }),
            );
            let _ = app.emit(
                "aws-session-updated",
                json!({
                    "kind": auth["kind"],
                    "identityId": auth["identityId"],
                    "profileName": auth["profileName"],
                    "expirationTimestamp": c.expiry()
                        .and_then(|v| v.duration_since(UNIX_EPOCH).ok())
                        .map(|v| v.as_secs())
                }),
            );
        }
    }
    session.principal = Some(actual.clone());
    session.verified = true;
    Ok((c, actual))
}

#[tauri::command]
pub async fn aws_verify_identity(auth: Value, region: String) -> Result<Value, String> {
    resolve(&json!({"auth":auth,"region":region}), true)
        .await
        .map(|(_, p)| p)
}

#[tauri::command]
pub async fn aws_dismiss_recovery(key: String) {
    if let Some(slot) = SESSIONS.lock().await.get(&key).cloned() {
        let mut session = slot.lock().await;
        session.prompted = false;
        session.last_failure = None;
    }
}

fn require_session(auth: &Value, session: &mut Session, reason: &str) {
    if session.prompted {
        return;
    }
    if let Some(app) = crate::APP_HANDLE.get() {
        let event = json!({
            "identityId":auth["identityId"],
            "profileName":auth["profileName"],
            "kind":auth["kind"],
            "reason":reason
        });
        session.prompted = app.emit("aws-session-required", event).is_ok();
    }
}

pub(crate) async fn dispatch(
    name: &str,
    args: Value,
    config: Option<Value>,
) -> Result<String, String> {
    use data_studio_agent::capabilities::registry;
    let identity = config
        .as_ref()
        .filter(|c| c["type"] == "DYNAMODB")
        .map(|c| json!({"auth":c["auth"]}));
    let output = registry::invoke_capability_inner(name, args, config).await?;
    if let Some(config) = identity {
        if output.contains("ExpiredToken")
            && serde_json::from_str::<Value>(&output).is_ok_and(|result| {
                result["status"].as_u64().is_some_and(|s| s >= 400)
                    && result["message"]
                        .as_str()
                        .is_some_and(|text| text.contains("ExpiredToken"))
            })
        {
            expired(&config).await;
        }
    }
    Ok(output)
}

pub(crate) async fn expired(config: &Value) {
    let auth = &config["auth"];
    let key = if auth["kind"] == "profile" {
        let Ok(profile) = field(auth, "profileName") else {
            return;
        };
        format!("profile:{profile}")
    } else {
        let Ok(id) = field(auth, "identityId") else {
            return;
        };
        id.to_owned()
    };
    let slot = slot(&key).await;
    let mut session = slot.lock().await;
    session.credentials = None;
    session.verified = false;
    require_session(
        auth,
        &mut session,
        "AWS_SESSION_EXPIRED. Sign in before retrying.",
    );
}

pub(crate) async fn credentials(config: &Value) -> Result<Credentials, String> {
    let verify = config["auth"]["principalId"].is_string()
        || (crate::APP_HANDLE.get().is_some()
            && (config["authType"] == "aws"
                || (config["type"] == "DYNAMODB"
                    && (!config["endpointUrl"].is_string()
                        || config["tunnelDerivedEndpoint"] == true))));
    resolve(config, verify).await.map(|(c, _)| c)
}

async fn resolve(config: &Value, verify: bool) -> Result<(Credentials, Value), String> {
    let auth = if config["auth"].is_object() {
        &config["auth"]
    } else {
        config
    };
    let kind = auth["kind"]
        .as_str()
        .or_else(|| config["authKind"].as_str())
        .unwrap_or("accessKey");
    if !matches!(kind, "accessKey" | "profile" | "sso" | "assumeRole") {
        return Err("Unsupported auth kind for AWS identity".into());
    }
    if kind != "accessKey" {
        if let Some(app) = crate::APP_HANDLE.get() {
            crate::entitlement::ensure_local_ultimate(
                &app.state::<crate::entitlement::EntitlementState>(),
                "AWS Profile / SSO",
            )?;
        }
    }
    let mut auth = auth.clone();
    auth["kind"] = json!(kind);
    let id = if kind == "profile" {
        format!("profile:{}", field(&auth, "profileName")?)
    } else if !auth["identityId"].is_null() {
        Uuid::parse_str(field(&auth, "identityId")?)
            .map_err(|_| "Invalid AWS identity reference")?
            .to_string()
    } else {
        return verified(
            config,
            &auth,
            access_credentials(&auth)?,
            &mut Session::default(),
            verify,
        )
        .await;
    };
    let slot = slot(&id).await;
    let mut session = slot.lock().await;
    if session.target.as_ref().is_some_and(|v| *v != target(&auth)) {
        return Err("Selected AWS identity does not match this session".into());
    }
    if let Some(c) = session.credentials.as_ref() {
        let reusable = match c.expiry() {
            Some(exp) => exp.duration_since(SystemTime::now()).is_ok_and(|d| {
                d.as_secs() > 90
                    || (d.as_secs() > 0
                        && (auth["mfaSerial"].as_str().is_some_and(|v| !v.is_empty())
                            || session
                                .refreshed
                                .is_some_and(|t| t.elapsed().as_secs() < 30)))
            }),
            None => {
                kind != "profile"
                    || session
                        .refreshed
                        .is_some_and(|t| t.elapsed().as_secs() < 60)
            }
        };
        if reusable {
            return verified(config, &auth, c.clone(), &mut session, verify).await;
        }
    }
    if let Some((when, error)) = &session.last_failure {
        if when.elapsed() < Duration::from_secs(1) {
            return Err(error.clone());
        }
    }
    match renew(&auth, &session).await {
        Ok(c) => {
            remember(&mut session, &auth, c.clone());
            verified(config, &auth, c, &mut session, verify).await
        }
        Err(e) => {
            session.last_failure = Some((Instant::now(), e.clone()));
            require_session(&auth, &mut session, &e);
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn caller_pins_survive_session_renewal_but_block_account_and_role_changes() {
        let a = principal(
            "111111111111",
            "arn:aws:sts::111111111111:assumed-role/Dev/first",
        )
        .unwrap();
        let b = principal(
            "111111111111",
            "arn:aws:sts::111111111111:assumed-role/Dev/second",
        )
        .unwrap();
        let c = principal(
            "111111111111",
            "arn:aws:sts::111111111111:assumed-role/Admin/second",
        )
        .unwrap();
        let d = principal(
            "222222222222",
            "arn:aws:sts::222222222222:assumed-role/Dev/second",
        )
        .unwrap();
        let auth = json!({"principalId":a["id"]});
        assert!(verify_principal(&auth, Some(&a), &b).is_ok());
        for changed in [c, d] {
            assert!(verify_principal(&auth, None, &changed).is_err());
            assert!(verify_principal(&Value::Null, Some(&a), &changed).is_err());
        }
    }
    #[test]
    fn role_and_saved_lifetimes_use_seconds_once() {
        let t = now() + 120;
        assert_eq!(role_expiration((t * 1000 + 999) as i64).unwrap(), t);
        assert!(role_expiration(0).is_err());
        for (kind, stored) in [("sso", t * 1000), ("sso", t), ("assumeRole", t)] {
            assert_eq!(
                saved_expiration(&json!({"kind":kind,"expirationTimestamp":stored})),
                Some(t)
            );
        }
    }
    #[cfg(unix)]
    async fn cli_sso_cache_fixture() {
        use aws_smithy_runtime_api::client::{
            http::{http_client_fn, HttpConnector, HttpConnectorFuture, SharedHttpConnector},
            orchestrator::{HttpRequest, HttpResponse},
        };
        use aws_smithy_runtime_api::http::StatusCode;
        use aws_smithy_types::body::SdkBody;
        #[derive(Debug)]
        struct Portal;
        impl HttpConnector for Portal {
            fn call(&self, request: HttpRequest) -> HttpConnectorFuture {
                assert!(request.uri().contains("eu-west-1"));
                assert!(request.uri().contains("account_id=222222222222"));
                assert!(request.uri().contains("role_name=Developer"));
                assert_eq!(
                    request.headers().get("x-amz-sso_bearer_token"),
                    Some("fixture-token")
                );
                let response = json!({"roleCredentials":{
                    "accessKeyId":"from-cache",
                    "secretAccessKey":"fixture",
                    "sessionToken":"temporary",
                    "expiration":(now()+3600)*1000
                }});
                HttpConnectorFuture::new(async move {
                    Ok(HttpResponse::new(
                        StatusCode::try_from(200).unwrap(),
                        SdkBody::from(response.to_string()),
                    ))
                })
            }
        }
        let provider = aws_config::provider_config::ProviderConfig::default()
            .with_http_client(http_client_fn(|_, _| SharedHttpConnector::new(Portal)));
        let credential = ProfileFileCredentialsProvider::builder()
            .configure(&provider)
            .profile_name("cli")
            .build()
            .provide_credentials()
            .await
            .unwrap();
        assert_eq!(credential.access_key_id(), "from-cache");
        assert!(
            credential
                .expiry()
                .unwrap()
                .duration_since(SystemTime::now())
                .unwrap()
                < Duration::from_secs(3601)
        );
    }

    #[cfg(unix)]
    #[test]
    fn shared_named_profile_never_uses_default() {
        // A child process isolates SDK configuration and credentials from parallel tests.
        const CHILD: &str = "DOCKIT_AWS_PROFILE_CHILD";
        if let Ok(path) = std::env::var(CHILD) {
            tokio::runtime::Runtime::new().unwrap().block_on(async {
                cli_sso_cache_fixture().await;
                let config = json!({"auth":{"kind":"profile","profileName":"selected"}});
                let mut tasks = tokio::task::JoinSet::new();
                for _ in 0..16 {
                    let cfg = config.clone();
                    tasks.spawn(async move {
                        credentials(&cfg).await.unwrap().access_key_id().to_string()
                    });
                }
                while let Some(result) = tasks.join_next().await {
                    assert_eq!(result.unwrap(), "selected");
                }
                assert_eq!(std::fs::read_to_string(&path).unwrap().lines().count(), 1);
                let s = slot("profile:selected").await;
                s.lock().await.credentials = None;
                std::fs::write(
                    std::env::var("AWS_CONFIG_FILE").unwrap(),
                    "[profile selected]\ncredential_process = /usr/bin/false\n",
                )
                .unwrap();
                assert!(credentials(&config).await.is_err());
                assert!(
                    credentials(&json!({"auth":{"kind":"profile","profileName":"missing"}}))
                        .await
                        .is_err()
                );
                assert_eq!(profile("default").await.unwrap().access_key_id(), "default");
            });
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path();
        let cache = path.join(".aws/sso/cache");
        std::fs::create_dir_all(&cache).unwrap();
        // Standard CLI token-cache file name for the session "team".
        std::fs::write(
            cache.join("d25187dc137f35c88bc80ec8c3ffbdb17b5eb873.json"),
            json!({
                "startUrl":"https://example.invalid/start",
                "region":"eu-west-1",
                "accessToken":"fixture-token",
                "expiresAt":"2099-01-01T00:00:00Z"
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            path.join("credentials"),
            "[default]\naws_access_key_id = default\naws_secret_access_key = fixture\n",
        )
        .unwrap();
        std::fs::write(
            path.join("config"),
            "[profile selected]
credential_process = /bin/sh ./process.sh
[profile cli]
region = us-east-1
sso_session = team
sso_account_id = 222222222222
sso_role_name = Developer
[sso-session team]
sso_start_url = https://example.invalid/start
sso_region = eu-west-1
sso_registration_scopes = sso:account:access
",
        )
        .unwrap();
        std::fs::write(
            path.join("process.sh"),
            r#"echo call >> calls
echo '{"Version":1,"AccessKeyId":"selected","SecretAccessKey":"fixture"}'
"#,
        )
        .unwrap();
        let mut child = std::process::Command::new(std::env::current_exe().unwrap());
        child
            .args([
                "--exact",
                "common::aws::tests::shared_named_profile_never_uses_default",
            ])
            .env_clear()
            .env("PATH", "/bin:/usr/bin")
            .env("HOME", path)
            .current_dir(path)
            .env("AWS_EC2_METADATA_DISABLED", "true")
            .env("AWS_PROFILE", "default")
            .env("AWS_CONFIG_FILE", path.join("config"))
            .env("AWS_SHARED_CREDENTIALS_FILE", path.join("credentials"))
            .env(CHILD, path.join("calls"));
        if let Some(profile) = std::env::var_os("LLVM_PROFILE_FILE") {
            child.env("LLVM_PROFILE_FILE", profile);
        }
        let output = child.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        assert!(path.join("calls").is_file());
    }

    #[tokio::test]
    async fn inline_identity_allows_null_but_not_broken_references() {
        let mut auth = json!({"kind":"accessKey","identityId":null,
            "accessKeyId":"inline","secretAccessKey":"test","sessionToken":""});
        let (c, caller) = resolve(&auth, false).await.unwrap();
        assert_eq!(c.access_key_id(), "inline");
        assert!(c.session_token().is_none() && caller.is_null());
        for id in [json!(""), json!(false), json!("bad-ref")] {
            auth["identityId"] = id;
            assert!(resolve(&auth, false).await.is_err());
        }
        assert!(resolve(&json!({"authKind":"invalid"}), false)
            .await
            .is_err());
        assert!(vault("invalid", None).await.is_err());
        assert!(aws_store_identity(json!({"kind":"profile"})).await.is_err());
        assert!(access_credentials(&json!({"kind":"sso"})).is_err());
        assert!(profile(" ").await.is_err());
    }

    #[tokio::test]
    async fn expired_invalidates_only_the_selected_identity_and_clears_recovery() {
        let id = Uuid::new_v4().to_string();
        let profile = format!("profile:{id}");
        for key in [&id, &profile] {
            let slot = slot(key).await;
            let mut s = slot.lock().await;
            s.verified = true;
            s.prompted = true;
            s.last_failure = Some((Instant::now(), "failed".into()));
        }
        expired(&json!({"auth":{"kind":"sso","identityId":id,"profileName":id}})).await;
        assert!(!slot(&id).await.lock().await.verified);
        assert!(slot(&profile).await.lock().await.verified);
        expired(&json!({"auth":{"kind":"profile","profileName":id,"identityId":"invalid"}})).await;
        assert!(!slot(&profile).await.lock().await.verified);
        aws_dismiss_recovery(id.clone()).await;
        let slot = slot(&id).await;
        let state = slot.lock().await;
        assert!(!state.prompted && state.last_failure.is_none());
    }

    #[tokio::test]
    async fn refresh_handles_empty_mfa_and_respects_the_verified_identity() {
        for serial in ["", "arn:fixture"] {
            let id = Uuid::new_v4().to_string();
            let auth = json!({"kind":"sso","identityId":id,"accountId":"111111111111",
                "roleName":"Dev","mfaSerial":serial});
            let c = Credentials::new(
                "fixture",
                "test",
                None,
                Some(expiry(now() + 70).unwrap()),
                "fixture",
            );
            let descriptor = register(auth.clone(), None, Some(c.clone())).await.unwrap();
            assert!(descriptor["expirationTimestamp"].as_u64().unwrap() > now());
            let mut changed = auth.clone();
            changed["roleName"] = json!("Other");
            assert!(register(changed.clone(), None, Some(c)).await.is_err());
            assert!(resolve(&changed, false).await.is_err());
            let state = slot(&id).await;
            let actual = principal(
                "111111111111",
                "arn:aws:sts::111111111111:assumed-role/Dev/fixture",
            )
            .unwrap();
            {
                let mut session = state.lock().await;
                session.principal = Some(actual.clone());
                session.verified = true;
                session.refreshed = Some(Instant::now() - Duration::from_secs(45));
            }
            if serial.is_empty() {
                let error = resolve(&auth, true).await.unwrap_err();
                assert!(error.contains("SIGN_IN_REQUIRED"));
                assert_eq!(resolve(&auth, true).await.unwrap_err(), error);
            } else {
                assert_eq!(resolve(&auth, true).await.unwrap().1, actual);
                let mut mismatched = auth.clone();
                mismatched["principalId"] = json!("another");
                assert!(resolve(&mismatched, true)
                    .await
                    .unwrap_err()
                    .contains("IDENTITY_CHANGED"));
                assert!(state.lock().await.credentials.is_none());
            }
        }
    }

    #[tokio::test]
    async fn missing_selected_identity_cannot_fall_back() {
        for auth in [
            json!({"kind":"profile","profileName":""}),
            json!({"kind":"accessKey","identityId":"","accessKeyId":"default","secretAccessKey":"default"}),
            json!({"kind":"sso","identityId":Uuid::new_v4().to_string(),"accountId":"123"}),
        ] {
            assert!(credentials(&json!({"auth":auth})).await.is_err());
        }
    }
}

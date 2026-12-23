use super::*;
use tauri_plugin_store::StoreExt;
use wiremock::{
    matchers::{body_string_contains, path},
    Mock, MockServer, ResponseTemplate,
};

// Keep SDK endpoint overrides, profiles, and the mock keyring out of parallel tests.
#[tokio::test]
async fn isolated_aws_login() {
    const CHILD: &str = "DOCKIT_LOGIN_FIXTURE";
    if std::env::var_os(CHILD).is_some() {
        keyring::set_default_credential_builder(keyring::mock::default_credential_builder());
        run_login().await;
        return;
    }
    let server = MockServer::start().await;
    for (route, data) in [
        (
            "/client/register",
            json!({"clientId":"client","clientSecret":"private-client"}),
        ),
        (
            "/device_authorization",
            json!({"deviceCode":"private-device","userCode":"public-code",
            "verificationUriComplete":"https://example.org/confirm","expiresIn":300}),
        ),
        (
            "/token",
            json!({"accessToken":"private-portal","expiresIn":900}),
        ),
        (
            "/assignment/accounts",
            json!({"accountList":[
                {"accountId":"222222222222","accountName":"Zulu"},
                {"accountId":"111111111111","accountName":"Alpha","emailAddress":"user@example.org"}
            ]}),
        ),
        (
            "/assignment/roles",
            json!({"roleList":[
                {"roleName":"Reader","accountId":"111111111111"},
                {"roleName":"Developer","accountId":"111111111111"}
            ]}),
        ),
        (
            "/federation/credentials",
            json!({"roleCredentials":{
                "accessKeyId":"role-key","secretAccessKey":"private-secret","sessionToken":"private-session",
                "expiration":(now()+3600)*1000
            }}),
        ),
    ] {
        Mock::given(path(route))
            .respond_with(ResponseTemplate::new(200).set_body_json(data))
            .mount(&server)
            .await;
    }
    for (action, body) in [
        ("GetCallerIdentity", "<Account>111111111111</Account><Arn>arn:aws:sts::111111111111:assumed-role/Developer/session</Arn><UserId>fixture</UserId>"),
        ("AssumeRole","<Credentials><AccessKeyId>assumed-key</AccessKeyId><SecretAccessKey>private-secret</SecretAccessKey><SessionToken>private-session</SessionToken><Expiration>2099-01-01T00:00:00Z</Expiration></Credentials>"),
    ] {
        Mock::given(body_string_contains(format!("Action={action}")))
            .respond_with(ResponseTemplate::new(200).set_body_string(format!(
                "<{action}Response xmlns=\"https://sts.amazonaws.com/doc/2011-06-15/\"><{action}Result>{body}</{action}Result></{action}Response>"
            ))).mount(&server).await;
    }
    let home = tempfile::tempdir().unwrap();
    let credentials = home.path().join("credentials");
    std::fs::write(
        &credentials,
        "[source]\naws_access_key_id = source\naws_secret_access_key = fixture\n",
    )
    .unwrap();
    let mut child = std::process::Command::new(std::env::current_exe().unwrap());
    child
        .args([
            "--exact",
            "aws_login::flow_tests::isolated_aws_login",
            "--nocapture",
        ])
        .env_clear()
        .env("HOME", home.path())
        .env(CHILD, "1")
        .env("AWS_ENDPOINT_URL", server.uri())
        .env("AWS_EC2_METADATA_DISABLED", "true")
        .env("AWS_MAX_ATTEMPTS", "1")
        .env("AWS_CONFIG_FILE", home.path().join("config"))
        .env("AWS_SHARED_CREDENTIALS_FILE", credentials);
    if let Some(path) = std::env::var_os("LLVM_PROFILE_FILE") {
        child.env("LLVM_PROFILE_FILE", path);
    }
    let out = tokio::task::spawn_blocking(move || child.output().unwrap())
        .await
        .unwrap();
    assert!(
        out.status.success(),
        "{} {}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(server.received_requests().await.unwrap().len() >= 8);
}

async fn run_login() {
    let app = crate::common::test_app();
    let handle = || app.handle().clone();
    let region = || "us-east-1".to_owned();
    let portal = || "https://example.org/start".to_owned();
    assert_eq!(aws_list_profiles(handle()).await.unwrap(), ["source"]);
    assert!(
        aws_sso_start_device_auth(handle(), "http://example.org".into(), region())
            .await
            .is_err()
    );
    let start = aws_sso_start_device_auth(handle(), portal(), region())
        .await
        .unwrap();
    assert_eq!(start["interval"], 5);
    assert_eq!(start["userCode"], "public-code");
    assert!(!start.to_string().contains("private-"));
    let id = start["requestId"].as_str().unwrap().to_owned();
    assert!(aws_sso_list_accounts(handle(), id.clone()).await.is_err());
    let result = aws_sso_poll_token(handle(), id.clone()).await.unwrap();
    assert_eq!(result, json!({"status":"success"}));
    let accounts = aws_sso_list_accounts(handle(), id.clone()).await.unwrap();
    assert_eq!(accounts[0].account_name, "Alpha");
    let account = accounts[0].account_id.clone();
    let roles = aws_sso_list_roles(handle(), id.clone(), account.clone())
        .await
        .unwrap();
    assert_eq!(roles[0].role_name, "Developer");
    let descriptor = aws_sso_get_role_credentials(
        handle(),
        id.clone(),
        account,
        roles[0].role_name.clone(),
        None,
    )
    .await
    .unwrap();
    assert!(!descriptor.to_string().contains("private-"));
    assert_eq!(
        aws_sso_poll_token(handle(), id).await.unwrap()["status"],
        "expired"
    );
    let caller = aws::aws_verify_identity(descriptor.clone(), region())
        .await
        .unwrap();
    assert_eq!(caller["role"], "assumed-role/Developer");
    // Simulate the saved reference being pinned while the first approval is open.
    use crate::common::{connection_resolver::ConnectionResolver, safety};
    use tauri::Listener;
    let saved_connection = json!({"id":1,"type":"DYNAMODB","auth":descriptor,
        "region":region(),"protectedMode":true,"revision":"original"});
    let store = handle().store(".store.dat").unwrap();
    store.set("connections", json!([saved_connection]));
    let saved = ConnectionResolver::resolve(app.handle(), "1").unwrap();
    let mut pinned = saved_connection.clone();
    pinned["auth"]["principalId"] = caller["id"].clone();
    pinned["auth"]["principalRole"] = caller["role"].clone();
    handle().listen_any("write-approval", move |event| {
        let info: Value = serde_json::from_str(event.payload()).unwrap();
        assert_eq!(info["role"], "assumed-role/Developer");
        store.set("connections", json!([pinned]));
        safety::resolve_write_approval(info["requestId"].as_str().unwrap().into(), true).unwrap();
    });
    let checked = safety::guard(app.handle(), &saved, "Editor", "write", &json!({}), false)
        .await
        .unwrap();
    checked.ensure_current(app.handle()).unwrap();
    let config = json!({"auth":descriptor});
    aws::expired(&config).await;
    assert_eq!(
        aws::credentials(&config).await.unwrap().access_key_id(),
        "role-key"
    );

    let request = json!({"roleArn":"arn:aws:iam::111111111111:role/Developer",
        "sourceProfileName":"source","stsRegion":region(),"mfaSerial":"fixture"});
    assert!(aws_assume_role(handle(), request.clone(), None, None)
        .await
        .unwrap_err()
        .contains("MFA"));
    let assumed = aws_assume_role(handle(), request, Some("000000".into()), None)
        .await
        .unwrap();
    assert!(!assumed.to_string().contains("private-"));
    assert!(
        aws_assume_role(handle(), assumed.clone(), None, Some("other".into()))
            .await
            .is_err()
    );
    assert_eq!(
        aws::credentials(&json!({"auth":assumed}))
            .await
            .unwrap()
            .access_key_id(),
        "assumed-key"
    );

    let reference = aws::aws_store_identity(json!({"kind":"sso","expirationTimestamp":1,
        "accessKeyId":"old","secretAccessKey":"private-key","sessionToken":"private-token"}))
    .await
    .unwrap();
    assert!(!reference.to_string().contains("private-"));
    let identity = reference["identityId"].as_str().unwrap().to_owned();
    let store = handle().store(".store.dat").unwrap();
    store.set("connections", json!([{"auth":reference}]));
    assert!(aws::aws_forget_identity(handle(), identity.clone())
        .await
        .unwrap_err()
        .contains("in use"));
    store.set("connections", json!([]));
    aws::aws_forget_identity(handle(), identity).await.unwrap();
}

use super::*;
use crate::ssh::{
    commands::{ssh_host_fingerprint, test_ssh_route, unpin_ssh_host},
    transport::known_hosts,
};
use data_studio_agent::net::{
    dial::{Dialer, HttpConnectClient},
    known_hosts::HostKeyVerifier,
    route::HostPort,
    russh::{
        keys::{key::safe_rng, Algorithm, HashAlg, PrivateKey},
        server::{self, Auth, Server},
        Channel, ChannelOpenFailure,
    },
};
use serde_json::json;
use std::{net::SocketAddr, sync::Arc, time::Duration};
use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri_plugin_store::StoreExt;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
    time::timeout,
};
use wiremock::{matchers, Mock, MockServer, ResponseTemplate};

const LOOPBACK: &str = "127.0.0.1";
const DB_HOST: &str = "db.example.test";

#[derive(Clone)]
struct ForwardingServer {
    password: &'static str,
    target_host: &'static str,
    target_addr: SocketAddr,
}

impl Server for ForwardingServer {
    type Handler = Self;

    fn new_client(&mut self, _: Option<SocketAddr>) -> Self {
        self.clone()
    }
}

impl server::Handler for ForwardingServer {
    type Error = data_studio_agent::net::russh::Error;

    async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
        Ok(if user == "test-user" && password == self.password {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }

    async fn channel_open_direct_tcpip(
        &mut self,
        channel: Channel<server::Msg>,
        host: &str,
        port: u32,
        _: &str,
        _: u32,
        reply: server::ChannelOpenHandle,
        _: &mut server::Session,
    ) -> Result<(), Self::Error> {
        if host != self.target_host || port != u32::from(self.target_addr.port()) {
            reply
                .reject(ChannelOpenFailure::AdministrativelyProhibited)
                .await;
            return Ok(());
        }
        let mut stream = TcpStream::connect(self.target_addr).await?;
        reply.accept().await;
        tokio::spawn(async move {
            let _ = tokio::io::copy_bidirectional(&mut stream, &mut channel.into_stream()).await;
        });
        Ok(())
    }
}

struct SshServer {
    address: SocketAddr,
    fingerprint: String,
    task: JoinHandle<()>,
}

impl SshServer {
    async fn start(
        password: &'static str,
        target_host: &'static str,
        target_addr: SocketAddr,
    ) -> Self {
        let listener = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let key = test_key();
        let fingerprint = key.public_key().fingerprint(HashAlg::Sha256).to_string();
        let config = Arc::new(server::Config {
            keys: vec![key],
            auth_rejection_time: Duration::ZERO,
            ..Default::default()
        });
        let task = tokio::spawn(async move {
            ForwardingServer {
                password,
                target_host,
                target_addr,
            }
            .run_on_socket(config, &listener)
            .await
            .unwrap();
        });
        Self {
            address,
            fingerprint,
            task,
        }
    }

    fn profile(&self, id: &str, password: &str, expose_lan: bool) -> Value {
        json!({
            "id": id, "host": LOOPBACK, "port": self.address.port(),
            "username": "test-user", "authMethod": "password", "password": password,
            "connectTimeoutSecs": 3, "exposeLan": expose_lan,
        })
    }

    fn fingerprint(&self) -> Option<String> {
        ssh_host_fingerprint(LOOPBACK.into(), self.address.port()).unwrap()
    }
}

impl Drop for SshServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn test_key() -> PrivateKey {
    PrivateKey::random(&mut safe_rng(), Algorithm::Ed25519).unwrap()
}

fn mock_ssh_app() -> tauri::App<tauri::test::MockRuntime> {
    let entitlement = crate::entitlement::EntitlementState::load(None);
    entitlement.confirm_session();
    entitlement.grant_active_plan_for_test();
    let mut context = mock_context(noop_assets());
    context.config_mut().identifier = format!("com.dockit.test.{}", uuid::Uuid::new_v4());
    mock_builder()
        .manage(entitlement)
        .manage(TunnelManager::new())
        .plugin(tauri_plugin_store::Builder::default().build())
        .build(context)
        .unwrap()
}

#[tokio::test]
async fn saved_route_connects_through_two_hops_and_drives_database_forwarding() {
    timeout(Duration::from_secs(30), async {
        let db = MockServer::start().await;
        Mock::given(matchers::method("POST"))
            .and(matchers::header(
                "x-amz-target",
                "DynamoDB_20120810.ListTables",
            ))
            .respond_with(
                ResponseTemplate::new(200).set_body_json(json!({"TableNames": ["users"]})),
            )
            .expect(2)
            .mount(&db)
            .await;
        Mock::given(matchers::method("GET"))
            .and(matchers::path("/health"))
            .respond_with(ResponseTemplate::new(200))
            .expect(3)
            .mount(&db)
            .await;

        let trust_dir = tempfile::tempdir().unwrap();
        crate::ssh::init_store_dir(trust_dir.path());
        let second = SshServer::start("second secret", DB_HOST, *db.address()).await;
        let first = SshServer::start("first secret", LOOPBACK, second.address).await;
        let app = mock_ssh_app();
        let store = app
            .store_builder(".store.dat")
            .disable_auto_save()
            .build()
            .unwrap();
        // Store order differs from route order. Only the first hop can reach the second.
        store.set(
            "sshProfiles",
            json!([
                second.profile("target", "second secret", false),
                first.profile("jump", "first secret", false),
                second.profile("lan", "second secret", true),
            ]),
        );
        let route = json!({"enabled": true, "profileIds": ["jump", "target"]});
        let lan_route = json!({"enabled": true, "profileIds": ["jump", "lan"]});
        store.set("connections", json!([{"id": 42, "sshTunnel": route}]));

        assert_eq!(first.fingerprint(), None);
        assert_eq!(second.fingerprint(), None);
        let result = test_ssh_route(app.handle().clone(), route.clone()).await.unwrap();
        assert!(result.success, "{}", result.message);
        assert_eq!(
            first.fingerprint().as_deref(),
            Some(first.fingerprint.as_str())
        );
        assert_eq!(
            second.fingerprint().as_deref(),
            Some(second.fingerprint.as_str())
        );

        unpin_ssh_host(LOOPBACK.into(), second.address.port()).unwrap();
        assert_eq!(second.fingerprint(), None);
        known_hosts()
            .unwrap()
            .verify(
                &HostPort::new(LOOPBACK, second.address.port()),
                test_key().public_key(),
            )
            .unwrap();
        let result = test_ssh_route(app.handle().clone(), route.clone()).await.unwrap();
        assert!(!result.success);
        assert!(result.message.contains("HOST_KEY_CHANGED"), "{}", result.message);
        assert_eq!(
            first.fingerprint().as_deref(),
            Some(first.fingerprint.as_str())
        );
        unpin_ssh_host(LOOPBACK.into(), second.address.port()).unwrap();
        let result = test_ssh_route(app.handle().clone(), route.clone()).await.unwrap();
        assert!(result.success, "{}", result.message);
        assert_eq!(
            second.fingerprint().as_deref(),
            Some(second.fingerprint.as_str())
        );

        let port = db.address().port();
        let mut dynamo = json!({
            "type": "DYNAMODB", "region": "us-east-1", "authKind": "accessKey",
            "accessKeyId": "fixture-key", "secretAccessKey": "fixture-secret",
            "endpointUrl": format!("http://{DB_HOST}:{port}/"), "sshTunnel": route,
        });
        resolve_ssh_in_place(app.handle(), &mut dynamo)
            .await
            .unwrap();
        let local_port = dynamo["port"].as_u64().unwrap();
        assert_eq!(
            dynamo["endpointUrl"],
            format!("http://{LOOPBACK}:{local_port}/")
        );
        assert_eq!(dynamo["tunnelOriginalHost"], DB_HOST);
        assert!(dynamo.get("sshTunnel").is_none());
        assert!(dynamo.get("socks5Proxy").is_none());
        let http = format!("http://{DB_HOST}:{port}/");
        let auth = json!({
            "kind": "accessKey", "accessKeyId": "fixture-key", "secretAccessKey": "fixture-secret",
        });
        let tested = crate::dynamo_client::dynamo_test_connection(
            app.handle().clone(),
            json!({"region": "us-east-1", "endpointUrl": http, "auth": auth}),
            Some(route.clone()),
        ).await.unwrap();
        assert_eq!(tested.data.unwrap()["tableNames"], json!(["users"]));
        let credentials = serde_json::from_value(json!({
            "region": "us-east-1", "endpoint_url": http,
            "auth": {"kind": "accessKey", "access_key_id": "fixture-key", "secret_access_key": "fixture-secret"},
        })).unwrap();
        let options = serde_json::from_value(json!({"operation": "LIST_TABLES", "connection_id": "42"})).unwrap();
        let queried = crate::dynamo_client::dynamo_api(app.handle().clone(), credentials, options)
            .await.unwrap();
        let queried: Value = serde_json::from_str(&queried).unwrap();
        assert_eq!(queried["data"]["tableNames"], json!(["users"]));

        let https = format!("https://{DB_HOST}:{port}/");
        let mut dynamo_tls = json!({"type": "DYNAMODB", "endpointUrl": https, "sshTunnel": route});
        resolve_ssh_in_place(app.handle(), &mut dynamo_tls)
            .await
            .unwrap();
        assert_eq!(dynamo_tls["endpointUrl"], https);
        let (_, proxy_port) = parse_socks5_proxy(dynamo_tls["socks5Proxy"].as_str())
            .unwrap()
            .expect("HTTPS endpoint uses a proxy");
        let mut stream = HttpConnectClient {
            url: format!("http://{LOOPBACK}:{proxy_port}"),
            timeout: Duration::from_secs(3),
        }
        .dial(DB_HOST, port)
        .await
        .expect("HTTP CONNECT reaches the original hostname through the route");
        // The fixture speaks plain HTTP after CONNECT, so test the tunnel without a TLS fixture.
        stream
            .write_all(
                b"GET /health HTTP/1.1\r\nHost: db.example.test\r\nConnection: close\r\n\r\n",
            )
            .await
            .unwrap();
        let mut status = String::new();
        BufReader::new(stream).read_line(&mut status).await.unwrap();
        assert!(status.starts_with("HTTP/1.1 200"), "{status}");

        let endpoint = resolve_mongo_tunnel(app.handle(), Some(&lan_route), DB_HOST, port)
            .await
            .unwrap();
        assert_eq!((endpoint.host.as_str(), endpoint.port), (DB_HOST, port));
        let lan_port = endpoint.local_port.expect("MongoDB LAN listener");
        let mongo_proxy_port = endpoint.socks5_port.expect("MongoDB loopback proxy");
        assert_ne!(lan_port, mongo_proxy_port);
        assert_eq!(
            reqwest::Client::builder()
                .no_proxy()
                .build()
                .unwrap()
                .get(format!("http://{LOOPBACK}:{lan_port}/health"))
                .send()
                .await
                .unwrap()
                .status(),
            reqwest::StatusCode::OK,
        );
        let client = reqwest::Client::builder()
            .proxy(reqwest::Proxy::all(format!("socks5h://{LOOPBACK}:{mongo_proxy_port}")).unwrap())
            .build()
            .unwrap();
        assert_eq!(
            client
                .get(format!("http://{DB_HOST}:{port}/health"))
                .send()
                .await
                .unwrap()
                .status(),
            reqwest::StatusCode::OK,
        );
        let reused = resolve_mongo_tunnel(app.handle(), Some(&lan_route), DB_HOST, port)
            .await
            .unwrap();
        assert_eq!(reused.local_port, Some(lan_port));
        assert_eq!(reused.socks5_port, Some(mongo_proxy_port));
    })
    .await
    .expect("SSH forwarding fixture timed out");
}

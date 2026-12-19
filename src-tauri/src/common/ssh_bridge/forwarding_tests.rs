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

        let trust_dir = init_test_trust_dir();
        let _ = trust_dir;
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
        let result = test_ssh_route(app.handle().clone(), route.clone())
            .await
            .unwrap();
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
        let result = test_ssh_route(app.handle().clone(), route.clone())
            .await
            .unwrap();
        assert!(!result.success);
        assert!(
            result.message.contains("HOST_KEY_CHANGED"),
            "{}",
            result.message
        );
        assert_eq!(
            first.fingerprint().as_deref(),
            Some(first.fingerprint.as_str())
        );
        unpin_ssh_host(LOOPBACK.into(), second.address.port()).unwrap();
        let result = test_ssh_route(app.handle().clone(), route.clone())
            .await
            .unwrap();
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
        )
        .await
        .unwrap();
        assert_eq!(tested.data.unwrap()["tableNames"], json!(["users"]));
        store.set(
            "connections",
            json!([{
                "id": 42, "type": "DYNAMODB", "region": "us-east-1",
                "endpointUrl": http, "auth": auth, "sshTunnel": route,
            }]),
        );
        let mut saved =
            crate::common::connection_resolver::ConnectionResolver::resolve(app.handle(), "42")
                .unwrap();
        resolve_ssh_in_place(app.handle(), &mut saved)
            .await
            .unwrap();
        let client = crate::common::dynamo::create_dynamo_client(&saved, None)
            .await
            .unwrap();
        let queried = crate::dynamo::list_tables::discover(&client, &saved)
            .await
            .unwrap();
        assert_eq!(queried.data.unwrap()["tableNames"], json!(["users"]));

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

        let endpoint = resolve_ssh_tunnel(app.handle(), Some(&lan_route), DB_HOST, port, false)
            .await
            .unwrap();
        assert_eq!((endpoint.host.as_str(), endpoint.port), (DB_HOST, port));
        let lan_port = endpoint.local_port.expect("LAN listener");
        let proxy_port = endpoint.socks5_port.expect("loopback dynamic proxy");
        assert_ne!(lan_port, proxy_port);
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
            .proxy(reqwest::Proxy::all(format!("socks5h://{LOOPBACK}:{proxy_port}")).unwrap())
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
        let reused = resolve_ssh_tunnel(app.handle(), Some(&lan_route), DB_HOST, port, false)
            .await
            .unwrap();
        assert_eq!(reused.local_port, Some(lan_port));
        assert_eq!(reused.socks5_port, Some(proxy_port));

        // HTTPS DynamoDB with exposeLan keeps the real endpoint URL/port and
        // uses the unified companion loopback proxy (preserving SigV4 & TLS).
        let mut dynamo_lan_tls =
            json!({"type": "DYNAMODB", "endpointUrl": https, "sshTunnel": lan_route});
        resolve_ssh_in_place(app.handle(), &mut dynamo_lan_tls)
            .await
            .unwrap();
        assert_eq!(dynamo_lan_tls["endpointUrl"], https);
        assert!(dynamo_lan_tls.get("tunnelLocalPort").is_none());
        let (_, dynamo_lan_proxy) = parse_socks5_proxy(dynamo_lan_tls["socks5Proxy"].as_str())
            .unwrap()
            .expect("HTTPS DynamoDB with exposeLan uses companion loopback proxy");
        assert_eq!(dynamo_lan_proxy, proxy_port);

        // Toggling exposeLan off on the saved profile switches to a single
        // loopback proxy and releases the old companion proxy listener.
        store.set(
            "sshProfiles",
            json!([
                second.profile("target", "second secret", false),
                first.profile("jump", "first secret", false),
                second.profile("lan", "second secret", false),
            ]),
        );
        let switched = resolve_ssh_tunnel(app.handle(), Some(&lan_route), DB_HOST, port, false)
            .await
            .unwrap();
        assert_eq!(switched.local_port, switched.socks5_port);
        assert_ne!(switched.local_port, Some(lan_port));
        assert_eq!(switched.socks5_port, Some(proxy_port));
        // The old LAN fixed-target listener must shut down, and releasing the
        // primary owner must also shut down the reused proxy (proving the
        // companion `{owner}:proxy` lease was released on mode switch).
        for _ in 0..20 {
            if TcpStream::connect((LOOPBACK, lan_port)).await.is_err() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            TcpStream::connect((LOOPBACK, lan_port)).await.is_err(),
            "old LAN listener must close when exposeLan is disabled"
        );
        let tunnels = app.state::<TunnelManager>();
        tunnels.release(&tunnel_owner(&route, DB_HOST, port, false));
        tunnels.release(&tunnel_owner(&lan_route, DB_HOST, port, false));
        for _ in 0..20 {
            if TcpStream::connect((LOOPBACK, proxy_port)).await.is_err() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            TcpStream::connect((LOOPBACK, proxy_port)).await.is_err(),
            "companion proxy lease must not keep the listener open after owners release"
        );
    })
    .await
    .expect("SSH forwarding fixture timed out");
}

fn init_test_trust_dir() -> &'static std::path::Path {
    use std::sync::LazyLock;
    static TRUST_DIR: LazyLock<tempfile::TempDir> = LazyLock::new(|| {
        let dir = tempfile::tempdir().unwrap();
        crate::ssh::init_store_dir(dir.path());
        dir
    });
    TRUST_DIR.path()
}

#[tokio::test]
async fn plain_http_ip_literal_search_routes_through_local_ssh_forward() {
    timeout(Duration::from_secs(15), async {
        const REMOTE_IP: &str = "198.51.100.10";
        let _ = init_test_trust_dir();
        let es = MockServer::start().await;
        let port = es.address().port();
        Mock::given(matchers::method("GET"))
            .and(matchers::path("/_cluster/health"))
            .and(matchers::header("host", format!("{REMOTE_IP}:{port}")))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({"status": "green"})))
            .expect(1)
            .mount(&es)
            .await;

        let bastion = SshServer::start("secret", REMOTE_IP, *es.address()).await;
        let app = mock_ssh_app();
        let store = app
            .store_builder(".store.dat")
            .disable_auto_save()
            .build()
            .unwrap();
        store.set(
            "sshProfiles",
            json!([bastion.profile("bastion", "secret", false)]),
        );
        let route = json!({"enabled": true, "profileIds": ["bastion"]});
        let mut config = json!({
            "type": "ELASTICSEARCH",
            "host": REMOTE_IP,
            "port": port,
            "protocol": "http",
            "sshTunnel": route,
        });
        resolve_ssh_in_place(app.handle(), &mut config)
            .await
            .unwrap();
        assert_eq!(config["host"], LOOPBACK);
        assert_eq!(config["tunnelOriginalHost"], REMOTE_IP);
        assert_eq!(config["tunnelOriginalPort"], port);
        assert!(config.get("socks5Proxy").is_none());

        let body = crate::capabilities::es::execute_es_http(
            "GET",
            "/_cluster/health",
            None,
            &config,
            None,
        )
        .await
        .expect("IP-literal HTTP ES request must go through SSH tunnel");
        assert!(body.contains("green"), "{body}");
    })
    .await
    .expect("IP-literal SSH forwarding fixture timed out");
}

#[tokio::test]
async fn iam_signed_bulk_preserves_tls_and_original_authority_over_two_hops() {
    use crate::common::{opensearch, tls_test_server};
    use tokio::io::AsyncReadExt;
    const HOST: &str = "es.example.com";
    const PAYLOAD: &str = "{\"delete\":{\"_index\":\"sample\",\"_id\":\"1\"}}\n";
    let run = async {
        init_test_trust_dir();
        let tls = tokio_rustls::TlsAcceptor::from(Arc::new(tls_test_server::server_config()));
        let listener = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let second = SshServer::start("second", HOST, address).await;
        let first = SshServer::start("first", LOOPBACK, second.address).await;
        let app = mock_ssh_app();
        let store = app
            .store_builder(".store.dat")
            .disable_auto_save()
            .build()
            .unwrap();
        store.set(
            "sshProfiles",
            json!([
                first.profile("entry", "first", false),
                second.profile("pass", "second", false)
            ]),
        );
        let mut cfg = json!({
            "type":"OPENSEARCH","authType":"aws","protocol":"https","host":HOST,"port":address.port(),
            "region":"us-east-1","awsService":"es","sshTunnel":{"enabled":true,"profileIds":["entry","pass"]},
            "auth":{"kind":"accessKey","accessKeyId":"fixture","secretAccessKey":"test-secret","sessionToken":"test-token"}
        });
        resolve_ssh_in_place(app.handle(), &mut cfg).await.unwrap();
        assert!(cfg["socks5Proxy"].is_string());
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let stream = tls.accept(stream).await.unwrap();
            assert_eq!(stream.get_ref().1.server_name(), Some(HOST));
            let mut stream = BufReader::new(stream);
            let mut headers = String::new();
            loop {
                let mut line = String::new();
                assert_ne!(stream.read_line(&mut line).await.unwrap(), 0);
                if line == "\r\n" {
                    break;
                }
                headers.push_str(&line.to_ascii_lowercase());
            }
            assert!(headers.starts_with("put /_bulk?refresh=true http/1.1"));
            assert!(headers.contains(&format!("host: {HOST}:{}\r\n", address.port())));
            assert!(headers.contains("authorization: aws4-hmac-sha256 credential=fixture/"));
            assert!(headers.contains("/us-east-1/es/aws4_request"));
            assert!(headers.contains("x-amz-security-token: test-token"));
            assert!(!headers.contains("test-secret"));
            let mut body = vec![0; PAYLOAD.len()];
            stream.read_exact(&mut body).await.unwrap();
            assert_eq!(body, PAYLOAD.as_bytes());
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
                .await
                .unwrap();
            stream.shutdown().await.unwrap();
        });
        let reply = opensearch::execute(
            &cfg,
            "POST",
            "/_bulk?refresh=true",
            Some(PAYLOAD),
            Some(vec![tls_test_server::test_root_certificate()]),
        )
        .await
        .unwrap();
        server.await.unwrap();
        assert!(!reply.contains("test-token") && !reply.contains("credential"));
        assert_eq!(
            serde_json::from_str::<Value>(&reply).unwrap()["status"],
            200
        );
    };
    timeout(Duration::from_secs(20), run).await.unwrap();
}

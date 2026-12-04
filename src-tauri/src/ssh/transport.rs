//! Maps saved SSH settings to the shared route and tunnel runtime.

use std::{
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
    time::Duration,
};

use data_studio_agent::net::{
    auth::{Credentials, StoredAuth},
    forward::{DynamicProtocol, ForwardSpec},
    known_hosts::KnownHosts,
    route::{AuthScope, Endpoint, HostPort, ProxyHop, Route},
    ssh::SshChain,
};

use super::config::{
    default_connect_timeout_secs, SshConnectionConfig, SshProfile, SshTunnelConfig,
    TransportLayerConfig,
};
use tauri::{AppHandle, Runtime};
use tauri_plugin_store::StoreExt;

pub use data_studio_agent::net::pool::TunnelPool as TunnelManager;

static STORE_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn init_store_dir(path: &Path) {
    let _ = STORE_DIR.set(path.to_owned());
}

pub fn known_hosts() -> Result<KnownHosts, String> {
    let dir = STORE_DIR
        .get()
        .ok_or("SSH host trust store is unavailable")?;
    Ok(KnownHosts::with_legacy(
        dir.join("known_hosts"),
        dir.join("ssh_known_hosts.json"),
    ))
}

fn endpoint(config: &SshTunnelConfig) -> Endpoint {
    let timeout = if config.connect_timeout_secs == 0 {
        default_connect_timeout_secs()
    } else {
        config.connect_timeout_secs
    };
    Endpoint {
        address: HostPort::new(&config.host, config.port),
        username: config.username.clone(),
        auth_method: config.auth_method.clone(),
        auth_scope: AuthScope::from_config((
            &config.password,
            &config.key_path,
            &config.key_passphrase,
            &config.ssh_agent_sock_path,
        )),
        timeout: Duration::from_secs(timeout),
        keepalive: Duration::from_secs(config.keepalive_interval_secs),
        verify_host_key: true,
    }
}

fn credentials(config: &SshTunnelConfig) -> Credentials {
    match config.auth_method.as_str() {
        "" | "none" => Credentials::None,
        "password" => Credentials::Password(config.password.clone().into()),
        "key" | "privateKey" => Credentials::KeyFile {
            path: data_studio_agent::net::ssh_config::expand_home(&config.key_path),
            passphrase: (!config.key_passphrase.is_empty())
                .then(|| config.key_passphrase.clone().into()),
        },
        "agent" => Credentials::Agent {
            socket: config.ssh_agent_sock_path.clone(),
        },
        other => Credentials::Unknown(other.to_owned()),
    }
}

fn route(configs: &[SshTunnelConfig]) -> (Route, StoredAuth) {
    let route = Route {
        proxy: configs
            .first()
            .and_then(|c| c.use_system_proxy.then_some(ProxyHop::System)),
        hops: configs.iter().map(endpoint).collect(),
    };
    (route, StoredAuth(configs.iter().map(credentials).collect()))
}

pub fn dynamic_forward(layers: &[TransportLayerConfig], supports_proxy: bool) -> bool {
    supports_proxy
        && layers
            .iter()
            .rfind(|layer| layer.enabled())
            .is_some_and(|layer| {
                let TransportLayerConfig::Ssh(config) = layer;
                !config.expose_lan
            })
}

pub async fn start_transport_layers(
    owner: &str,
    layers: &[TransportLayerConfig],
    remote_host: &str,
    remote_port: u16,
    tunnels: &TunnelManager,
    force_port_forward: bool,
) -> Result<Option<u16>, String> {
    let configs: Vec<_> = layers
        .iter()
        .filter(|layer| layer.enabled())
        .map(|layer| {
            let TransportLayerConfig::Ssh(config) = layer;
            super::resolve_ssh_tunnel_config(config)
        })
        .collect();
    let Some(last) = configs.last() else {
        tunnels.release(owner);
        return Ok(None);
    };

    let target = HostPort::new(remote_host, remote_port);
    let listen = (
        if last.expose_lan {
            [0, 0, 0, 0]
        } else {
            [127, 0, 0, 1]
        },
        0,
    )
        .into();
    let forward = if dynamic_forward(layers, !force_port_forward) {
        ForwardSpec::Dynamic {
            listen,
            protocol: DynamicProtocol::Both,
        }
    } else {
        ForwardSpec::Local {
            listen,
            target: target.clone(),
        }
    };
    let (route, auth) = route(&configs);
    tunnels
        .start(
            owner,
            route,
            target,
            forward,
            Arc::new(known_hosts()?),
            Arc::new(auth),
        )
        .await
        .map(Some)
        .map_err(|e| e.to_string())
}

pub async fn test_route(layers: Vec<SshTunnelConfig>) -> Result<(), String> {
    let configs: Vec<_> = layers
        .iter()
        .map(super::resolve_ssh_tunnel_config)
        .collect();
    let (route, auth) = route(&configs);
    let chain = SshChain::connect(&route, Arc::new(known_hosts()?), &auth, None)
        .await
        .map_err(|e| e.to_string())?;
    chain.disconnect().await;
    Ok(())
}

pub fn saved_layers<R: Runtime>(
    app: &AppHandle<R>,
    config: SshConnectionConfig,
) -> Result<Vec<TransportLayerConfig>, String> {
    if !config.enabled {
        return Ok(Vec::new());
    }
    let mut layers = if config.profile_ids.is_empty() {
        config
            .inline
            .into_iter()
            .map(TransportLayerConfig::Ssh)
            .collect()
    } else {
        let store = app
            .store(".store.dat")
            .map_err(|e| format!("Failed to open profiles: {e}"))?;
        let profiles = store
            .get("sshProfiles")
            .and_then(|value| value.as_array().cloned())
            .unwrap_or_default();
        config
            .profile_ids
            .iter()
            .map(|id| {
                let profile = profiles
                    .iter()
                    .find(|profile| profile.get("id").and_then(|v| v.as_str()) == Some(id))
                    .ok_or_else(|| format!("SSH profile '{id}' not found"))?;
                let profile: SshProfile = serde_json::from_value(profile.clone())
                    .map_err(|e| format!("Invalid SSH profile '{id}': {e}"))?;
                Ok(TransportLayerConfig::Ssh(profile.to_tunnel_config()))
            })
            .collect::<Result<Vec<_>, String>>()?
    };
    if let Some(TransportLayerConfig::Ssh(first)) = layers.first_mut() {
        first.use_system_proxy |= config.use_system_proxy;
    }
    Ok(layers)
}

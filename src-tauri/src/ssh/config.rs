use serde::{Deserialize, Serialize};

/// First-class SSH tunnel profile stored in .store.dat under "sshProfiles".
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshProfile {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    /// "password" | "key" | "agent" | "none" | "" (auto-probe)
    #[serde(default, alias = "auth_method")]
    pub auth_method: String,
    #[serde(default)]
    pub password: String,
    #[serde(default, alias = "privateKey")]
    pub key_path: String,
    #[serde(default, alias = "privateKeyPassphrase")]
    pub key_passphrase: String,
    #[serde(default)]
    pub use_ssh_agent: bool,
    #[serde(default)]
    pub ssh_agent_sock_path: String,
    #[serde(default = "default_connect_timeout_secs")]
    pub connect_timeout_secs: u64,
    #[serde(default = "default_keepalive_interval_secs")]
    pub keepalive_interval_secs: u64,
    #[serde(default = "default_true")]
    pub verify_host_key: bool,
    #[serde(default)]
    pub expose_lan: bool,
}

/// SSH tunnel configuration derived from SshProfile at tunnel start time.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshTunnelConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default, alias = "auth_method")]
    pub auth_method: String,
    #[serde(default)]
    pub password: String,
    #[serde(default, alias = "privateKey")]
    pub key_path: String,
    #[serde(default, alias = "privateKeyPassphrase")]
    pub key_passphrase: String,
    #[serde(default)]
    pub use_ssh_agent: bool,
    #[serde(default)]
    pub ssh_agent_sock_path: String,
    #[serde(default = "default_connect_timeout_secs")]
    pub connect_timeout_secs: u64,
    #[serde(default = "default_keepalive_interval_secs")]
    pub keepalive_interval_secs: u64,
    #[serde(default = "default_true")]
    pub verify_host_key: bool,
    #[serde(default)]
    pub expose_lan: bool,
    /// Route the first hop through the detected system proxy (HTTP CONNECT).
    /// Resolved at connect time from the OS, so no URL is persisted.
    #[serde(default)]
    pub use_system_proxy: bool,
}

/// SSH connection configuration stored on each database connection.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshConnectionConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub profile_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inline: Option<SshTunnelConfig>,
    #[serde(default)]
    pub use_system_proxy: bool,
}

impl SshConnectionConfig {
    pub fn decode(value: serde_json::Value) -> Result<Self, String> {
        let mut config: Self = serde_json::from_value(value.clone())
            .map_err(|e| format!("Invalid SSH route settings: {e}"))?;
        if config
            .inline
            .as_ref()
            .is_some_and(|inline| inline.host.trim().is_empty())
        {
            config.inline = None;
        }
        if config.inline.is_none()
            && value
                .get("host")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|host| !host.trim().is_empty())
        {
            config.inline = Some(
                serde_json::from_value(value)
                    .map_err(|e| format!("Invalid inline SSH settings: {e}"))?,
            );
        }
        Ok(config)
    }
}

/// Transport layer configuration — tagged enum for serde.
/// Only SSH in v1; extensible for SOCKS/HTTP tunnel in v2.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum TransportLayerConfig {
    Ssh(SshTunnelConfig),
}

impl TransportLayerConfig {
    pub fn enabled(&self) -> bool {
        match self {
            TransportLayerConfig::Ssh(l) => l.enabled,
        }
    }

    pub fn endpoint(&self) -> (&str, u16) {
        match self {
            TransportLayerConfig::Ssh(l) => (&l.host, l.port),
        }
    }
}

pub use data_studio_agent::net::ssh_config::SshConfigHostEntry;

// ── Defaults & constants ──

fn default_true() -> bool {
    true
}
fn default_ssh_port() -> u16 {
    22
}
pub const fn default_connect_timeout_secs() -> u64 {
    10
}
pub const fn default_keepalive_interval_secs() -> u64 {
    30
}

// ── Conversions ──

impl SshProfile {
    pub fn to_tunnel_config(&self) -> SshTunnelConfig {
        SshTunnelConfig {
            enabled: true,
            host: self.host.clone(),
            port: self.port,
            username: self.username.clone(),
            auth_method: self.auth_method.clone(),
            password: self.password.clone(),
            key_path: self.key_path.clone(),
            key_passphrase: self.key_passphrase.clone(),
            use_ssh_agent: self.use_ssh_agent,
            ssh_agent_sock_path: self.ssh_agent_sock_path.clone(),
            connect_timeout_secs: self.connect_timeout_secs,
            keepalive_interval_secs: self.keepalive_interval_secs,
            verify_host_key: self.verify_host_key,
            expose_lan: self.expose_lan,
            use_system_proxy: false,
        }
    }
}

impl SshTunnelConfig {
    pub fn from_profile(profile: &SshProfile) -> Self {
        profile.to_tunnel_config()
    }
}

// ── Tests ──

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_ssh_profile_serde_roundtrip() {
        let profile = SshProfile {
            id: "p1".into(),
            name: "Bastion".into(),
            host: "bastion.corp.com".into(),
            port: 2222,
            username: "ec2-user".into(),
            auth_method: "key".into(),
            password: String::new(),
            key_path: "~/.ssh/corp.pem".into(),
            key_passphrase: "secret".into(),
            use_ssh_agent: false,
            ssh_agent_sock_path: String::new(),
            connect_timeout_secs: 15,
            keepalive_interval_secs: 60,
            verify_host_key: true,
            expose_lan: false,
        };
        let json = serde_json::to_string(&profile).unwrap();
        let parsed: SshProfile = serde_json::from_str(&json).unwrap();
        assert_eq!(profile, parsed);
    }

    #[test]
    fn test_ssh_tunnel_config_serde_roundtrip() {
        let config = SshTunnelConfig {
            enabled: true,
            host: "host".into(),
            port: 22,
            username: "user".into(),
            auth_method: "password".into(),
            password: "pass".into(),
            key_path: String::new(),
            key_passphrase: String::new(),
            use_ssh_agent: false,
            ssh_agent_sock_path: String::new(),
            connect_timeout_secs: 10,
            keepalive_interval_secs: 30,
            verify_host_key: false,
            expose_lan: false,
            use_system_proxy: false,
        };
        let json = serde_json::to_string(&config).unwrap();
        let parsed: SshTunnelConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(config, parsed);
    }

    #[test]
    fn test_transport_layer_config_ssh_tag() {
        let config = SshTunnelConfig {
            enabled: true,
            host: "h".into(),
            port: 22,
            username: "u".into(),
            auth_method: String::new(),
            password: String::new(),
            key_path: String::new(),
            key_passphrase: String::new(),
            use_ssh_agent: false,
            ssh_agent_sock_path: String::new(),
            connect_timeout_secs: 10,
            keepalive_interval_secs: 30,
            verify_host_key: false,
            expose_lan: false,
            use_system_proxy: false,
        };
        let layer = TransportLayerConfig::Ssh(config);
        let json = serde_json::to_string(&layer).unwrap();
        assert!(json.contains("\"type\":\"ssh\""));
        let parsed: TransportLayerConfig = serde_json::from_str(&json).unwrap();
        assert!(matches!(parsed, TransportLayerConfig::Ssh(_)));
    }

    #[test]
    fn test_ssh_profile_to_tunnel_config() {
        let profile = SshProfile {
            id: "p1".into(),
            name: "B".into(),
            host: "h".into(),
            port: 2222,
            username: "u".into(),
            auth_method: "key".into(),
            password: String::new(),
            key_path: "k".into(),
            key_passphrase: "pp".into(),
            use_ssh_agent: false,
            ssh_agent_sock_path: String::new(),
            connect_timeout_secs: 15,
            keepalive_interval_secs: 60,
            verify_host_key: true,
            expose_lan: true,
        };
        let config = profile.to_tunnel_config();
        assert_eq!(config.host, "h");
        assert_eq!(config.port, 2222);
        assert_eq!(config.auth_method, "key");
        assert_eq!(config.key_path, "k");
        assert_eq!(config.expose_lan, true);
    }

    #[test]
    fn test_default_values() {
        let profile = SshProfile {
            id: String::new(),
            name: String::new(),
            host: String::new(),
            port: 22,
            username: String::new(),
            auth_method: String::new(),
            password: String::new(),
            key_path: String::new(),
            key_passphrase: String::new(),
            use_ssh_agent: false,
            ssh_agent_sock_path: String::new(),
            connect_timeout_secs: 10,
            keepalive_interval_secs: 30,
            verify_host_key: false,
            expose_lan: false,
        };
        // Verify these match our constants
        assert_eq!(profile.connect_timeout_secs, default_connect_timeout_secs());

        assert_eq!(
            profile.keepalive_interval_secs,
            default_keepalive_interval_secs()
        );
    }

    #[test]
    fn test_ssh_connection_config_disabled_default() {
        let json = r#"{}"#;
        let config: SshConnectionConfig = serde_json::from_str(json).unwrap();
        assert!(!config.enabled);
        assert!(config.profile_ids.is_empty());
        assert!(config.inline.is_none());
    }

    #[test]
    fn legacy_tunnel_mode_key_is_ignored() {
        // Old profiles may carry a tunnelMode key; it must be ignored and
        // not re-serialized (mode is derived, never persisted).
        let cfg: SshTunnelConfig =
            serde_json::from_str(r#"{"enabled":true,"host":"h","port":22,"tunnelMode":"socks5"}"#)
                .unwrap();
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(!json.contains("tunnelMode"));
    }

    #[test]
    fn use_system_proxy_default_false() {
        let cfg: SshTunnelConfig = serde_json::from_str(r#"{"host":"h"}"#).unwrap();
        assert!(!cfg.use_system_proxy);
    }

    #[test]
    fn use_system_proxy_camelcase_roundtrip() {
        let cfg: SshTunnelConfig = serde_json::from_str(r#"{"useSystemProxy":true}"#).unwrap();
        assert!(cfg.use_system_proxy);
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(json.contains("\"useSystemProxy\":true"));
    }

    #[test]
    fn decode_ignores_blank_inline_hosts_and_accepts_legacy_flat_host() {
        for raw in [
            serde_json::json!({"enabled": true, "profileIds": [], "host": ""}),
            serde_json::json!({"enabled": true, "host": "   "}),
            serde_json::json!({"enabled": true, "host": null}),
            serde_json::json!({"enabled": true, "inline": {"host": "  "}}),
        ] {
            let decoded = SshConnectionConfig::decode(raw.clone()).unwrap();
            assert!(
                decoded.inline.is_none(),
                "blank host must not decode as inline hop: {raw}"
            );
        }

        let legacy = SshConnectionConfig::decode(
            serde_json::json!({"enabled": true, "host": "bastion.corp", "port": 2222}),
        )
        .unwrap();
        let inline = legacy.inline.expect("legacy flat host should decode");
        assert_eq!(inline.host, "bastion.corp");
        assert_eq!(inline.port, 2222);
    }
}

use crate::ssh::config::{SshConfigHostEntry, SshProfile, SshTunnelConfig};

pub use data_studio_agent::net::ssh_config::{find_host, parse_ssh_config, read_ssh_config};

/// Resolve a SshTunnelConfig against ~/.ssh/config.
/// If host matches an alias, fills in hostname, port, user, key_path from
/// the matching entry — but NEVER overwrites values the user explicitly set.
/// Sentinel values: port==22 (default), user=="" (empty), key_path=="" (empty).
pub fn resolve_ssh_tunnel_config(ssh: &SshTunnelConfig) -> SshTunnelConfig {
    match find_host(&ssh.host) {
        Some(entry) => apply_host_entry(ssh, entry),
        None => ssh.clone(),
    }
}

/// Resolve a SshProfile against ~/.ssh/config.
pub fn resolve_ssh_profile(profile: &SshProfile) -> SshProfile {
    let tunnel = profile.to_tunnel_config();
    let resolved = resolve_ssh_tunnel_config(&tunnel);
    SshProfile {
        id: profile.id.clone(),
        name: profile.name.clone(),
        host: resolved.host,
        port: resolved.port,
        username: resolved.username,
        auth_method: resolved.auth_method,
        password: resolved.password,
        key_path: resolved.key_path,
        key_passphrase: resolved.key_passphrase,
        use_ssh_agent: resolved.use_ssh_agent,
        ssh_agent_sock_path: resolved.ssh_agent_sock_path,
        connect_timeout_secs: resolved.connect_timeout_secs,
        keepalive_interval_secs: resolved.keepalive_interval_secs,
        verify_host_key: resolved.verify_host_key,
        expose_lan: resolved.expose_lan,
    }
}

// ── Internal helpers ──

fn apply_host_entry(ssh: &SshTunnelConfig, entry: SshConfigHostEntry) -> SshTunnelConfig {
    let mut resolved = ssh.clone();

    if let Some(host_name) = entry.host_name {
        resolved.host = host_name;
    }
    // Only fill user if it's empty (not explicitly set)
    if resolved.username.is_empty() {
        if let Some(user) = entry.user {
            resolved.username = user;
        }
    }
    // Only fill port if it's the default 22 (not explicitly set)
    if resolved.port == 22 {
        if let Some(port) = entry.port {
            resolved.port = port;
        }
    }
    // Only fill key_path if it's empty
    if resolved.key_path.is_empty() {
        if let Some(identity_file) = entry.identity_file {
            resolved.key_path = identity_file;
            // Auto-switch to key auth if password is empty
            if resolved.auth_method.is_empty()
                || (resolved.auth_method == "password" && resolved.password.is_empty())
            {
                resolved.auth_method = "key".to_string();
            }
        }
    }

    resolved
}

pub fn resolve_host_address(host: String, port: u16) -> data_studio_agent::net::route::HostPort {
    let alias = find_host(&host);
    let port = if port == 22 {
        alias.as_ref().and_then(|entry| entry.port).unwrap_or(port)
    } else {
        port
    };
    let host = alias.and_then(|entry| entry.host_name).unwrap_or(host);
    data_studio_agent::net::route::HostPort::new(host, port)
}

//! Tauri commands for SSH profile management.

use crate::ssh::config::{SshProfile, SshTunnelConfig};
use crate::ssh::ssh_config::read_ssh_config;
use serde::Serialize;
use tauri::{AppHandle, Runtime};
use tauri_plugin_store::StoreExt;
use uuid::Uuid;

/// List all saved SSH profiles.
#[tauri::command]
pub async fn list_ssh_profiles(app: AppHandle) -> Result<Vec<SshProfile>, String> {
    let store = app
        .store(".store.dat")
        .map_err(|e| format!("Failed to open store: {}", e))?;

    let profiles: Vec<SshProfile> = store
        .get("sshProfiles")
        .and_then(|v| v.as_array().cloned())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| serde_json::from_value(v.clone()).ok())
                .collect()
        })
        .unwrap_or_default();

    Ok(profiles)
}

/// Save (create or update) an SSH profile.
/// Returns the profile ID.
#[tauri::command]
pub async fn save_ssh_profile(app: AppHandle, profile: SshProfile) -> Result<SshProfile, String> {
    crate::entitlement::gate_ssh_tunnel(&app)?;
    let store = app
        .store(".store.dat")
        .map_err(|e| format!("Failed to open store: {}", e))?;

    let mut profile = profile;
    if profile.id.is_empty() {
        profile.id = Uuid::new_v4().to_string();
    }

    let mut profiles: Vec<SshProfile> = store
        .get("sshProfiles")
        .and_then(|v| v.as_array().cloned())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| serde_json::from_value(v.clone()).ok())
                .collect()
        })
        .unwrap_or_default();

    // Update or insert
    if let Some(pos) = profiles.iter().position(|p| p.id == profile.id) {
        profiles[pos] = profile.clone();
    } else {
        profiles.push(profile.clone());
    }

    store.set(
        "sshProfiles".to_string(),
        serde_json::to_value(&profiles).map_err(|e| e.to_string())?,
    );
    store
        .save()
        .map_err(|e| format!("Failed to save store: {}", e))?;

    Ok(profile)
}

/// Delete an SSH profile by ID.
#[tauri::command]
pub async fn delete_ssh_profile(app: AppHandle, profile_id: String) -> Result<(), String> {
    crate::entitlement::gate_ssh_tunnel(&app)?;
    let store = app
        .store(".store.dat")
        .map_err(|e| format!("Failed to open store: {}", e))?;

    let mut profiles: Vec<SshProfile> = store
        .get("sshProfiles")
        .and_then(|v| v.as_array().cloned())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| serde_json::from_value(v.clone()).ok())
                .collect()
        })
        .unwrap_or_default();

    profiles.retain(|p| p.id != profile_id);

    store.set(
        "sshProfiles".to_string(),
        serde_json::to_value(&profiles).map_err(|e| e.to_string())?,
    );
    store
        .save()
        .map_err(|e| format!("Failed to save store: {}", e))?;

    Ok(())
}

/// Test an SSH connection by creating an ephemeral tunnel.
#[derive(Serialize)]
pub struct TestSshResult {
    pub success: bool,
    pub message: String,
}

#[tauri::command]
pub async fn test_ssh_connection(
    app: tauri::AppHandle,
    config: SshTunnelConfig,
    #[allow(unused_variables)] remote_host: String,
    #[allow(unused_variables)] remote_port: u16,
) -> TestSshResult {
    if let Err(raw) = crate::entitlement::gate_ssh_tunnel(&app) {
        return TestSshResult {
            success: false,
            message: raw,
        };
    }
    match super::transport::test_route(vec![config.clone()]).await {
        Ok(()) => TestSshResult {
            success: true,
            message: format!(
                "SSH connection to {}@{}:{} successful",
                config.username, config.host, config.port
            ),
        },
        Err(e) => TestSshResult {
            success: false,
            message: e,
        },
    }
}

/// List hosts from ~/.ssh/config.
#[tauri::command]
pub async fn list_ssh_config_hosts() -> Result<Vec<crate::ssh::config::SshConfigHostEntry>, String>
{
    read_ssh_config()
}

#[tauri::command]
pub fn unpin_ssh_host(host: String, port: u16) -> Result<(), String> {
    let target = super::ssh_config::resolve_host_address(host, port);
    super::transport::known_hosts()?
        .unpin(&target)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ssh_host_fingerprint(host: String, port: u16) -> Result<Option<String>, String> {
    let target = super::ssh_config::resolve_host_address(host, port);
    super::transport::known_hosts()?
        .fingerprint(&target)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn test_ssh_route<R: Runtime>(
    app: AppHandle<R>,
    route: serde_json::Value,
) -> Result<TestSshResult, String> {
    crate::entitlement::gate_ssh_tunnel(&app)?;
    let config = super::SshConnectionConfig::decode(route)?;
    let layers = super::transport::saved_layers(&app, config)?;
    let layers = layers
        .into_iter()
        .filter(|layer| layer.enabled())
        .map(|layer| {
            let super::TransportLayerConfig::Ssh(config) = layer;
            config
        })
        .collect::<Vec<_>>();
    match super::transport::test_route(layers).await {
        Ok(()) => Ok(TestSshResult {
            success: true,
            message: "SSH route connected successfully".into(),
        }),
        Err(message) => Ok(TestSshResult {
            success: false,
            message,
        }),
    }
}

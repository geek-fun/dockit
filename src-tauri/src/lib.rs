#[cfg(mobile)]
mod mobile_account;
#[cfg(all(desktop, test))]
#[allow(dead_code)]
#[path = "mobile_account/state.rs"]
mod mobile_account_state;
#[cfg(all(desktop, test))]
#[path = "mobile_account/store_environment.rs"]
mod store_environment;
mod workspace;
use std::sync::OnceLock;
use tauri::AppHandle;

/// Global AppHandle, set once during app setup. Allows capability handlers
/// and other background code to access the Tauri application handle without
/// threading it through every function signature.
pub static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

pub mod agent;
pub mod agent_adapters;
pub(crate) mod ai_permissions;
mod aws_login;
pub mod capabilities;
pub mod common;
pub mod db;
#[cfg(desktop)]
mod desktop;
pub mod device_activation;
pub mod device_identity;
pub mod dynamo;
pub mod dynamo_client;
pub mod entitlement;
pub mod fetch_client;
pub mod file_api;
pub mod mcp_bridge;
#[cfg(desktop)]
pub mod menu;
pub mod mongo_client;
pub mod session;
pub mod ssh;

use agent::query_history::{
    add_query_history_entry, clear_query_history, delete_query_history_entry, load_query_history,
    toggle_query_history_star,
};
use agent::session_store::{
    clear_agent_session_messages, clear_session_confirmation_rules, create_agent_session,
    delete_agent_session, delete_attached_source, delete_confirmation_rule, export_agent_session,
    import_agent_session, load_agent_sessions, load_attached_sources, load_confirmation_rules,
    load_session_messages, migrate_session_metadata, purge_expired_archived_sessions,
    rename_agent_session, save_attached_source, save_confirmation_rule, set_session_archived,
    set_session_pinned, update_session_meta, update_session_status,
};
use agent_adapters::{
    cancel_agent_loop, compact_agent_session, confirm_tool_call, get_agent_context_usage,
    get_all_tools, get_tool_full_result, list_llm_models, run_agent_loop, run_agent_step,
    validate_llm_config,
};
use aws_login::{
    aws_assume_role, aws_list_profiles, aws_list_profiles_with_roles, aws_sso_cancel,
    aws_sso_get_role_credentials, aws_sso_list_accounts, aws_sso_list_roles, aws_sso_poll_token,
    aws_sso_start_device_auth,
};
use capabilities::commands::{get_available_tools, invoke_capability};
use data_studio_agent as lib;
use data_studio_agent::storage;
use dynamo_client::dynamo_test_connection;
use fetch_client::fetch_api;
use file_api::{get_file_info, read_file_batch};
use mongo_client::{
    mongo_execute_query, mongo_export_documents, mongo_import_documents, mongo_test_connection,
};
#[derive(Clone, serde::Serialize)]
struct AuthPayload {
    token: String,
    #[serde(rename = "userId")]
    user_id: Option<String>,
    username: Option<String>,
    email: Option<String>,
    avatar: Option<String>,
    // unix seconds — signature expiry of `avatar` when the console provides it
    #[serde(rename = "avatarExpiresAt")]
    avatar_expires_at: Option<i64>,
}

fn parse_auth_from_url(url: &str) -> Option<AuthPayload> {
    if cfg!(mobile) {
        return None;
    }
    let url = url::Url::parse(url).ok()?;
    if url.scheme() != "dockit" || url.host_str() != Some("auth") {
        return None;
    }
    // SECURITY: The token is passed as a URL query parameter (dockit://auth?token=...).
    // Query parameters may be recorded in OS URL handler logs and browser history.
    // Ensure the token is short-lived and single-use to limit exposure window.
    let params: std::collections::HashMap<_, _> = url.query_pairs().collect();
    let token = params.get("token")?.to_string();
    let user_id = params.get("userId").map(|v| v.to_string());
    let username = params.get("username").map(|v| v.to_string());
    let email = params.get("email").map(|v| v.to_string());
    let avatar = params.get("avatar").map(|v| v.to_string());
    let avatar_expires_at = params
        .get("avatarExpiresAt")
        .and_then(|v| v.parse::<i64>().ok());
    Some(AuthPayload {
        token,
        user_id,
        username,
        email,
        avatar,
        avatar_expires_at,
    })
}

/// Debug-only: reads a `dockit://auth` link from `DOCKIT_DEV_AUTH_URL` so the
/// deep-link login can be tested with `tauri dev`, which cannot receive URL
/// schemes on macOS (schemes are registered per app bundle).
#[cfg(debug_assertions)]
fn dev_injected_auth() -> Option<AuthPayload> {
    let raw = std::env::var("DOCKIT_DEV_AUTH_URL").ok()?;
    let payload = parse_auth_from_url(&raw);
    if payload.is_none() {
        eprintln!("[dockit] DOCKIT_DEV_AUTH_URL is set but is not a valid dockit://auth link");
    }
    payload
}

/// Deep links that arrive before the frontend has mounted cannot be delivered
/// via events (Tauri events are not queued) — they are parked here and the
/// frontend pulls them via `consume_pending_auth` once its listeners are up.
#[derive(Default)]
struct PendingAuthState(std::sync::Mutex<Option<AuthPayload>>);

impl PendingAuthState {
    fn store(&self, payload: AuthPayload) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(payload);
    }

    /// Take-and-clear so a delivered token can never be replayed.
    fn consume(&self) -> Option<AuthPayload> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).take()
    }
}

#[tauri::command]
fn consume_pending_auth(state: tauri::State<'_, PendingAuthState>) -> Option<AuthPayload> {
    state.consume()
}

fn handle_run_event<R: tauri::Runtime>(app: &AppHandle<R>, event: tauri::RunEvent) {
    match event {
        tauri::RunEvent::Exit => mcp_bridge::cleanup_on_exit(app),
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => desktop::show_main_window(app),
        _ => {}
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_store::Builder::new().build());
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_mobile_account::init());
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_system_info::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            desktop::show_main_window(app);
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build());
    builder
        .plugin(tauri_plugin_deep_link::init())
        .invoke_handler(tauri::generate_handler![
            crate::ai_permissions::get_ai_permissions,
            ai_permissions::invocation::get_ai_context,
            crate::ai_permissions::save_ai_permissions,
            invoke_capability,
            get_available_tools,
            fetch_api,
            aws_list_profiles,
            common::imports::begin_import,
            common::imports::finish_import,
            common::safety::resolve_write_approval,
            common::aws_discovery::aws_discover_search,
            common::opensearch::aws_search_request,
            common::aws::aws_store_identity,
            common::aws::aws_verify_identity,
            common::aws::aws_dismiss_recovery,
            common::aws::aws_forget_identity,
            aws_assume_role,
            aws_sso_start_device_auth,
            aws_sso_cancel,
            aws_sso_poll_token,
            aws_sso_get_role_credentials,
            aws_sso_list_accounts,
            aws_sso_list_roles,
            aws_list_profiles_with_roles,
            get_file_info,
            read_file_batch,
            #[cfg(target_os = "ios")]
            crate::file_api::ios_workspace_can_save,
            dynamo_test_connection,
            mongo_test_connection,
            mongo_execute_query,
            mongo_export_documents,
            mongo_import_documents,
            run_agent_step,
            validate_llm_config,
            list_llm_models,
            get_all_tools,
            run_agent_loop,
            cancel_agent_loop,
            compact_agent_session,
            get_agent_context_usage,
            confirm_tool_call,
            get_tool_full_result,
            load_agent_sessions,
            create_agent_session,
            update_session_status,
            update_session_meta,
            rename_agent_session,
            set_session_pinned,
            set_session_archived,
            purge_expired_archived_sessions,
            delete_agent_session,
            clear_agent_session_messages,
            load_session_messages,
            export_agent_session,
            import_agent_session,
            load_confirmation_rules,
            save_confirmation_rule,
            delete_confirmation_rule,
            clear_session_confirmation_rules,
            load_attached_sources,
            save_attached_source,
            delete_attached_source,
            migrate_session_metadata,
            load_query_history,
            add_query_history_entry,
            toggle_query_history_star,
            delete_query_history_entry,
            clear_query_history,
            crate::ssh::commands::list_ssh_profiles,
            crate::ssh::commands::save_ssh_profile,
            crate::ssh::commands::delete_ssh_profile,
            crate::ssh::commands::test_ssh_connection,
            crate::ssh::commands::test_ssh_route,
            crate::ssh::commands::unpin_ssh_host,
            crate::ssh::commands::ssh_host_fingerprint,
            crate::ssh::commands::list_ssh_config_hosts,
            crate::common::http_client::detect_system_proxy,
            #[cfg(mobile)]
            crate::mobile_account::mobile_account,
            crate::consume_pending_auth,
            crate::entitlement::refresh_entitlement,
            crate::entitlement::get_entitlement,
            #[cfg(desktop)]
            crate::entitlement::seed_entitlement,
            crate::entitlement::clear_entitlement,
            crate::session::rotate_session_now,
            crate::workspace::workspace_sync,
            crate::workspace::workspace_key,
            crate::session::revoke_session,
            #[cfg(desktop)]
            crate::session::refresh_avatar,
            #[cfg(desktop)]
            crate::device_activation::activate_device,
            crate::device_activation::set_ui_locale,
            #[cfg(desktop)]
            crate::mcp_bridge::get_mcp_status,
            #[cfg(desktop)]
            crate::mcp_bridge::save_mcp_config,
        ])
        .setup(|app| {
            #[cfg(desktop)]
            menu::create_menu(app)?;

            // Tray-visible MCP state must exist before desktop::setup spawns
            // the status refresh loop.
            app.manage(crate::mcp_bridge::McpSessionRegistry::default());
            app.manage(crate::mcp_bridge::BridgeStopStatus::default());
            #[cfg(desktop)]
            desktop::setup(app);

            use tauri::Manager;
            // Store AppHandle globally so capability handlers can access the store
            let _ = APP_HANDLE.set(app.handle().clone());
            // Initialize the capability registry
            data_studio_agent::capabilities::registry::init_registry(&[
                crate::capabilities::es::register_all,
                crate::capabilities::mongo::register_all,
                crate::capabilities::dynamo::register_all,
                crate::capabilities::dockit::register_all,
            ]);

            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Failed to resolve app data dir: {}", e))?;
            #[cfg(target_os = "ios")]
            let cache_path = None;
            #[cfg(not(target_os = "ios"))]
            let cache_path = Some(app_data_dir.join("entitlement-cache.json"));
            let entitlement_state = crate::entitlement::EntitlementState::load(cache_path);
            app.manage(entitlement_state);
            app.manage(crate::device_activation::DeviceIdentityState::load(
                app_data_dir.clone(),
            ));
            app.manage(crate::session::SessionState::default());
            let db_path = app_data_dir.join("agent.sqlite");
            let agent_db = storage::db::open(&db_path)?;
            db::initialize_agent_db(&agent_db)?;
            app.manage(agent_db);
            crate::ssh::init_store_dir(&app_data_dir);
            app.manage(crate::ssh::TunnelManager::new());
            app.manage(crate::mcp_bridge::McpServerHandle::new());

            use std::collections::HashMap;
            use std::sync::{Arc, Mutex};
            let confirm_map: lib::traits::ConfirmMap = Arc::new(Mutex::new(HashMap::new()));
            let cancel_map: lib::traits::CancelMap = Arc::new(Mutex::new(HashMap::new()));
            app.manage(confirm_map);
            app.manage(cancel_map);
            app.manage(crate::agent::session_store::SessionRunGate::default());

            // The MCP bridge starts from the entitlement path, never at setup
            // (a disk cache alone says nothing about the current session).

            use tauri::{Emitter, Listener};

            app.manage(PendingAuthState::default());

            // macOS cannot route custom URL schemes to a `tauri dev` binary
            // (schemes are registered per app bundle), so local testing injects
            // the auth deep link through the environment instead:
            //   DOCKIT_DEV_AUTH_URL='dockit://auth?token=…' npm run tauri dev
            #[cfg(debug_assertions)]
            if let Some(payload) = dev_injected_auth() {
                eprintln!("[dockit] auth injected via DOCKIT_DEV_AUTH_URL");
                app.state::<PendingAuthState>().store(payload);
            }

            // Handle deep links received while the app is already running.
            // Double-write: the event reaches a loaded frontend, the pending
            // slot covers the window before its listeners exist.
            let app_handle = app.handle().clone();
            app.listen("deep-link://new-url", move |event: tauri::Event| {
                if let Ok(urls) = serde_json::from_str::<Vec<String>>(event.payload()) {
                    for url in &urls {
                        if let Some(payload) = parse_auth_from_url(url) {
                            app_handle
                                .state::<PendingAuthState>()
                                .store(payload.clone());
                            let _ = app_handle.emit("dockit://auth", payload);
                        }
                    }
                }
            });

            // Cold start: the URL arrived via argv before any frontend
            // listener could exist — park it for the pull above.
            use tauri_plugin_deep_link::DeepLinkExt;
            let pending = app.state::<PendingAuthState>();
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                for url in &urls {
                    if let Some(payload) = parse_auth_from_url(url.as_str()) {
                        pending.store(payload);
                    }
                }
            }

            // On non-macOS, remove native window decorations BEFORE showing
            // the window so there is no flash of the native title bar
            #[cfg(all(desktop, not(target_os = "macos")))]
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_decorations(false);
            }

            // Show the window after full initialization
            #[cfg(desktop)]
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(handle_run_event);
}

// Integration tests — included as a crate module to avoid separate
// binary linking issues on Windows (exit code 127 from cargo test --test).
#[cfg(test)]
mod tests;

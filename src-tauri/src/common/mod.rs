pub(crate) mod aws;
pub(crate) mod aws_discovery;
pub mod bson;
pub mod connection_resolver;
pub mod console;
pub mod dynamo;
pub mod dynamodb_utils;
pub mod es;
pub mod format;
pub mod http_client;
pub(crate) mod imports;
pub mod mongo;
pub(crate) mod opensearch;
pub mod response;
pub(crate) mod safety;
pub mod ssh_bridge;
pub mod validation;

#[cfg(test)]
pub mod tls_test_server;

#[cfg(test)]
pub(crate) fn test_app() -> tauri::App<tauri::test::MockRuntime> {
    use tauri::test::{mock_builder, mock_context, noop_assets};
    use tauri_plugin_store::StoreExt;

    let state = crate::entitlement::EntitlementState::load(None);
    state.confirm_session();
    state.grant_active_plan_for_test();
    let mut context = mock_context(noop_assets());
    context.config_mut().identifier = format!("club.geekfun.dockit.test.{}", uuid::Uuid::new_v4());
    let app = mock_builder()
        .manage(state)
        .plugin(tauri_plugin_store::Builder::default().build())
        .build(context)
        .unwrap();
    app.store_builder(".store.dat")
        .disable_auto_save()
        .build()
        .unwrap();
    app
}

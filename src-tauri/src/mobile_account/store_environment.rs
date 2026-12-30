use crate::common::console;
use reqwest::{Method, RequestBuilder};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum StoreEnvironment {
    Production,
    Sandbox,
}

impl StoreEnvironment {
    fn parse(name: Option<&str>) -> Result<Self, String> {
        match name {
            Some("Production") => Ok(Self::Production),
            Some("Sandbox") => Ok(Self::Sandbox),
            _ => Err("billing_unverified".into()),
        }
    }

    pub(super) fn check_receipt(self, name: Option<&str>) -> Result<(), String> {
        if Self::parse(name)? == self {
            Ok(())
        } else {
            Err("billing_unverified".into())
        }
    }

    pub(super) fn cache_file(self) -> &'static str {
        match self {
            Self::Production => "entitlement-cache.json",
            Self::Sandbox => "entitlement-cache.ios-sandbox.json",
        }
    }

    pub(super) fn request(self, method: Method, path: &str) -> RequestBuilder {
        let base = console::api_base_url();
        match self {
            Self::Production => console::client().request(method, format!("{base}{path}")),
            Self::Sandbox => console::client()
                .request(method, format!("{base}/ios-sandbox{path}"))
                .header("X-DocKit-Sandbox", "1"),
        }
    }
}

#[cfg(target_os = "ios")]
pub(super) async fn environment() -> Result<StoreEnvironment, String> {
    use super::app;
    use crate::entitlement::EntitlementState;
    use tauri::Manager;
    use tokio::sync::OnceCell;

    // Pin a single destination for the vault, all leases, and queued receipts.
    // A transient StoreKit error can be retried without selecting a default.
    static STORE: OnceCell<StoreEnvironment> = OnceCell::const_new();
    STORE
        .get_or_try_init(|| async {
            let app = app()?;
            let result =
                tauri_plugin_mobile_account::native(app, "storeEnvironment", serde_json::json!({}))
                    .await?;
            let env = StoreEnvironment::parse(result["environment"].as_str())?;
            let dir = app.path().app_data_dir().map_err(|_| "account_storage")?;
            app.state::<EntitlementState>()
                .bind_store_cache(dir.join(env.cache_file()));
            Ok::<_, String>(env)
        })
        .await
        .copied()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unverified_unknown_and_cross_environment_receipts_never_settle() {
        for unknown in [None, Some(""), Some("Xcode"), Some("sandbox")] {
            assert!(StoreEnvironment::parse(unknown).is_err());
        }
        for (name, other) in [("Production", "Sandbox"), ("Sandbox", "Production")] {
            let env = StoreEnvironment::parse(Some(name)).unwrap();
            assert!(env.check_receipt(Some(name)).is_ok());
            assert!(env.check_receipt(Some(other)).is_err());
            assert!(env.check_receipt(None).is_err());
        }
    }

    #[test]
    fn the_whole_session_stays_on_one_route() {
        use StoreEnvironment::*;
        assert_eq!(Production.cache_file(), "entitlement-cache.json");
        assert_ne!(Production.cache_file(), Sandbox.cache_file());
        for path in [
            "/api/v1/mobile/providers?app=dockit&platform=ios",
            "/api/auth/login",
            "/api/v1/apple/start",
            "/api/v1/mobile/confirm",
            "/api/v1/mobile/refresh",
            "/api/v1/entitlements",
            "/api/v1/billing/apple/dockit/prepare",
            "/api/v1/billing/apple/dockit/restore",
            "/api/v1/sync/dockit",
            "/api/v1/mobile/logout",
        ] {
            let prod = Production.request(Method::POST, path).build().unwrap();
            let test = Sandbox.request(Method::POST, path).build().unwrap();
            assert_eq!(&prod.url()[url::Position::BeforePath..], path);
            assert_eq!(
                &test.url()[url::Position::BeforePath..],
                format!("/ios-sandbox{path}")
            );
            assert!(!prod.headers().contains_key("X-DocKit-Sandbox"));
            assert_eq!(test.headers()["X-DocKit-Sandbox"], "1");
        }
    }
}

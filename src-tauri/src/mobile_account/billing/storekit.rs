use super::{
    can_finish, eligible, finish_result, public_offers, purchase, receipt, Delivery, Operation,
    Reconciliation,
};
use crate::mobile_account::{app, current, expired, post, read, renew, snapshot, LOCK};
use serde_json::{json, Value};
use tauri::{ipc::Channel, Emitter};
use tauri_plugin_mobile_account::native;
use tokio::sync::{Mutex, OnceCell};

const PREPARE: &str = "/api/v1/billing/apple/dockit/prepare";
const RESTORE: &str = "/api/v1/billing/apple/dockit/restore";
static STORE: Mutex<()> = Mutex::const_new(());
static OBSERVER: OnceCell<()> = OnceCell::const_new();

async fn invoke(request: Value) -> Result<Value, String> {
    let reply = native(app()?, "appleBilling", request).await?;
    match reply["status"].as_str() {
        Some("ok" | "cancelled" | "pending") => Ok(reply),
        Some("billing_changed") => Err("billing_changed".into()),
        Some("billing_restore_required") => Err("billing_restore_required".into()),
        Some("billing_unverified") => Err("billing_unverified".into()),
        _ => Err("unavailable".into()),
    }
}

pub async fn observe() -> Result<(), String> {
    OBSERVER
        .get_or_try_init(|| async {
            let handler = Channel::<Value>::new(|_| {
                tauri::async_runtime::spawn(async {
                    let _guard = STORE.lock().await;
                    let Ok(vault) = snapshot().await else { return };
                    let Some(session) = vault.session else { return };
                    if let Ok(result) =
                        reconcile(&session.handle, &session.tokens.account, false).await
                    {
                        if result["status"] == "synced" {
                            notify(true);
                        }
                    }
                });
                Ok(())
            });
            invoke(json!({"kind":"observe","handler":handler})).await?;
            Ok::<(), String>(())
        })
        .await
        .copied()
}

fn notify(settled: bool) {
    if let Ok(app) = app() {
        let _ = app.emit("billing-updated", settled);
    }
}

// Do not hold the vault lock across a system sheet or a billing network request.
async fn validate(handle: &str, account: &str) -> Result<(), String> {
    if current(&snapshot().await?, handle)?.tokens.account != account {
        return Err(expired());
    }
    Ok(())
}

async fn request(handle: &str, account: &str, path: &str, body: Value) -> Result<Value, String> {
    let before = snapshot().await?;
    let credentials = &current(&before, handle)?.tokens;
    if credentials.account != account {
        return Err(expired());
    }
    let response = match post(path, body.clone(), Some(&credentials.access_token)).await {
        Err(e) if e == expired() => {
            let token = {
                let _guard = LOCK.lock().await;
                let mut vault = read().await?;
                let session = current(&vault, handle)?;
                if session.tokens.account != account {
                    return Err(expired());
                }
                if session.tokens.refresh_token == credentials.refresh_token {
                    renew(&mut vault, handle).await?;
                }
                current(&vault, handle)?.tokens.access_token.clone()
            };
            post(path, body, Some(&token)).await?
        }
        result => result?,
    };
    validate(handle, account).await?;
    Ok(response)
}

async fn submit(handle: &str, account: &str, entry: &Value) -> Result<Delivery, String> {
    let (proof, reference) = receipt(entry)?;
    crate::mobile_account::environment()
        .await?
        .check_receipt(entry["environment"].as_str())?;
    let response = request(handle, account, RESTORE, json!({"proof":proof})).await?;
    if !can_finish(&response, account)? {
        return Ok(Delivery::Pending);
    }
    if let Some(reference) = reference {
        if !finish_result(invoke(json!({"kind":"finish","reference":reference})).await)? {
            return Ok(Delivery::Pending);
        }
    }
    Ok(Delivery::Finished {
        active: matches!(
            response["state"].as_str(),
            Some("active" | "grace" | "canceled")
        ),
    })
}

async fn fulfill(handle: &str, account: &str, result: Value) -> Result<Value, String> {
    validate(handle, account).await?;
    if matches!(result["status"].as_str(), Some("pending" | "cancelled")) {
        return Ok(json!({"status":result["status"]}));
    }
    let entries = result["receipts"].as_array().ok_or("invalid_response")?;
    if entries.is_empty() {
        return Ok(json!({"status":"empty"}));
    }
    let mut batch = Reconciliation::default();
    for entry in entries {
        match submit(handle, account, entry).await {
            Err(error) if error == expired() => return Err(error),
            outcome => batch.record(outcome),
        }
    }
    validate(handle, account).await?;
    let synced = batch.synced;
    let pending = batch.pending;
    let result = batch.result();
    // The initiating caller refreshes on success. Notify separately on partial delivery.
    if synced && (pending || result.is_err()) {
        notify(false);
    }
    result
}

async fn reconcile(handle: &str, account: &str, explicit: bool) -> Result<Value, String> {
    let result = invoke(json!({"kind":if explicit {"restore"} else {"resume"}})).await?;
    fulfill(handle, account, result).await
}

pub async fn run(handle: &str, operation: Operation) -> Result<Value, String> {
    let _guard = match operation {
        Operation::Terms {} | Operation::Manage {} => None,
        Operation::Offers {} | Operation::Resume {} => Some(STORE.lock().await),
        Operation::Restore {} | Operation::Purchase { .. } => {
            Some(STORE.try_lock().map_err(|_| "billing_busy")?)
        }
    };
    let vault = snapshot().await?;
    let account = &current(&vault, handle)?.tokens.account;
    observe().await?;
    match &operation {
        Operation::Restore {} | Operation::Resume {} => {
            reconcile(handle, account, matches!(operation, Operation::Restore {})).await
        }
        Operation::Manage {} | Operation::Terms {} => {
            let kind = if matches!(operation, Operation::Manage {}) {
                "manage"
            } else {
                "terms"
            };
            invoke(json!({"kind":kind})).await?;
            validate(handle, account).await?;
            Ok(json!({"status":"empty"}))
        }
        Operation::Offers {} | Operation::Purchase { .. } => {
            let storefront = invoke(json!({"kind":"storefront"})).await?;
            let region = storefront["region"]
                .as_str()
                .filter(|s| s.len() == 3 && s.bytes().all(|b| b.is_ascii_uppercase()))
                .ok_or("unavailable")?;
            let prepared = request(handle, account, PREPARE, json!({"region":region})).await?;
            if let Operation::Purchase { sku, price } = &operation {
                let order = purchase(&prepared, account, region, sku, price)?;
                let result = invoke(order).await?;
                return fulfill(handle, account, result).await;
            }
            let skus = eligible(&prepared, account)?;
            if skus.is_empty() {
                return Ok(json!({"products":[]}));
            }
            let products = invoke(json!({"kind":"products","skus":skus})).await?;
            validate(handle, account).await?;
            public_offers(&skus, &products)
        }
    }
}

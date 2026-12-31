use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

#[cfg(target_os = "ios")]
mod storekit;
#[cfg(target_os = "ios")]
pub use storekit::{observe, run};

const PRODUCTS: [(&str, &str); 2] = [
    ("club.geekfun.dockit.ultimate.monthly", "MONTHLY"),
    ("club.geekfun.dockit.ultimate.yearly", "YEARLY"),
];

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Operation {
    Offers {},
    Purchase { sku: String, price: String },
    Restore {},
    Resume {},
    Manage {},
    Terms {},
}

fn owner(response: &Value, account: &str) -> Result<(), String> {
    if !account.is_empty() && response["entitlements"]["accountId"] == account {
        Ok(())
    } else {
        Err("5102".into())
    }
}

fn eligible(response: &Value, account: &str) -> Result<Vec<&'static str>, String> {
    owner(response, account)?;
    let offers = response["products"].as_array().ok_or("invalid_response")?;
    Ok(PRODUCTS
        .iter()
        .filter(|(id, plan)| offers.iter().any(|p| p["sku"] == *id && p["plan"] == *plan))
        .map(|&(id, _)| id)
        .collect())
}

fn public_offers(eligible: &[&str], store: &Value) -> Result<Value, String> {
    let products = store["products"].as_array().ok_or("invalid_response")?;
    let available: Vec<Value> = PRODUCTS
        .iter()
        .filter(|(id, _)| eligible.contains(id))
        .filter_map(|&(sku, plan)| {
            let p = products.iter().find(|p| p["sku"] == sku)?;
            let name = p["name"].as_str()?.trim();
            let price = p["price"].as_str()?;
            (!name.is_empty() && !price.trim().is_empty())
                .then(|| json!({"sku":sku,"plan":plan,"name":name,"price":price}))
        })
        .collect();
    Ok(json!({"products":available}))
}

fn purchase(
    response: &Value,
    account: &str,
    region: &str,
    sku: &str,
    price: &str,
) -> Result<Value, String> {
    if !eligible(response, account)?.contains(&sku) || price.trim().is_empty() || price.len() > 128
    {
        return Err("billing_changed".into());
    }
    let token = response["accountToken"]
        .as_str()
        .and_then(|id| Uuid::parse_str(id).ok())
        .filter(|id| !id.is_nil())
        .ok_or("invalid_response")?;
    Ok(json!({
        "kind":"purchase", "region":region, "sku":sku,
        "price":price, "accountToken":token.to_string()
    }))
}

fn can_finish(response: &Value, account: &str) -> Result<bool, String> {
    owner(response, account)?;
    match (response["state"].as_str(), response["finish"].as_bool()) {
        (Some("pending"), _) | (_, Some(false)) => Ok(false),
        (
            Some("active" | "grace" | "canceled" | "retry" | "expired" | "revoked" | "replaced"),
            Some(true),
        ) => Ok(true),
        _ => Err("invalid_response".into()),
    }
}

#[derive(Default)]
struct Reconciliation {
    synced: bool,
    active: bool,
    pending: bool,
    other_account: bool,
    failure: Option<String>,
}

enum Delivery {
    Finished { active: bool },
    Pending,
}

impl Reconciliation {
    fn record(&mut self, result: Result<Delivery, String>) {
        match result {
            Ok(Delivery::Finished { active }) => {
                self.synced = true;
                self.active |= active;
            }
            Ok(Delivery::Pending) => self.pending = true,
            Err(error) if error == "5102" => self.other_account = true,
            Err(error) => self.failure = Some(error),
        }
    }

    fn result(self) -> Result<Value, String> {
        if let Some(error) = self.failure {
            return Err(error);
        }
        // An expired receipt alone cannot establish an active subscription for this account.
        if self.other_account && !self.active {
            return Err("5102".into());
        }
        Ok(json!({"status":if self.pending {"pending"} else {"synced"}}))
    }
}

fn finish_result(reply: Result<Value, String>) -> Result<bool, String> {
    match reply {
        Ok(value) if value["status"] == "ok" => Ok(true),
        // The observer queued a new proof while the previous one was being verified.
        // Keep checkout pending until reconciliation verifies the replacement.
        Err(error) if error == "billing_changed" => Ok(false),
        Err(error) => Err(error),
        Ok(_) => Err("invalid_response".into()),
    }
}

fn receipt(entry: &Value) -> Result<(&str, Option<&str>), String> {
    let proof = entry["proof"].as_str().ok_or("billing_unverified")?;
    let reference = entry["reference"].as_str().ok_or("billing_unverified")?;
    if !PRODUCTS.iter().any(|(id, _)| entry["sku"] == *id)
        || Uuid::parse_str(reference).is_err()
        || proof.len() > 64000
        || proof.split('.').count() != 3
        || proof.split('.').any(str::is_empty)
    {
        return Err("billing_unverified".into());
    }
    let finish_reference = match entry.get("currentOnly") {
        None | Some(Value::Bool(false)) => Some(reference),
        Some(Value::Bool(true)) => None,
        _ => return Err("billing_unverified".into()),
    };
    Ok((proof, finish_reference))
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "12345678-11de-45be-9c16-098765432100";

    #[test]
    fn superseded_finish_waits_for_the_observer_to_verify_the_new_proof() {
        assert_eq!(finish_result(Err("billing_changed".into())), Ok(false));
        assert_eq!(finish_result(Ok(json!({"status":"ok"}))), Ok(true));
        assert_eq!(finish_result(Err("5102".into())), Err("5102".into()));
        assert!(finish_result(Ok(json!({"status":"pending"}))).is_err());
    }

    #[test]
    fn foreign_receipts_do_not_hide_a_verified_active_restore_in_either_order() {
        for foreign_first in [false, true] {
            let mut batch = Reconciliation::default();
            for foreign in [foreign_first, !foreign_first] {
                batch.record(if foreign {
                    Err("5102".into())
                } else {
                    Ok(Delivery::Finished { active: true })
                });
            }
            assert_eq!(batch.result().unwrap()["status"], "synced");
        }
    }

    #[test]
    fn mixed_restores_preserve_pending_delivery_errors_and_ownership_checks() {
        let mut batch = Reconciliation::default();
        batch.record(Err("5102".into()));
        batch.record(Ok(Delivery::Finished { active: false }));
        assert_eq!(batch.result().unwrap_err(), "5102");

        let mut batch = Reconciliation::default();
        batch.record(Ok(Delivery::Finished { active: true }));
        batch.record(Err("5102".into()));
        batch.record(Ok(Delivery::Pending));
        assert_eq!(batch.result().unwrap()["status"], "pending");

        let mut batch = Reconciliation::default();
        batch.record(Ok(Delivery::Finished { active: true }));
        batch.record(Err("network".into()));
        batch.record(Err("5102".into()));
        assert_eq!(batch.result().unwrap_err(), "network");
    }

    fn prepared() -> Value {
        json!({
            "entitlements":{"accountId":"a"}, "accountToken":TOKEN,
            "products":[
                {"sku":PRODUCTS[0].0,"plan":"MONTHLY"},
                {"sku":PRODUCTS[1].0,"plan":"MONTHLY"},
                {"sku":"other","plan":"YEARLY"}
            ]
        })
    }

    #[test]
    fn only_store_localized_and_server_allowed_offers_leave_native_code() {
        let ids = eligible(&prepared(), "a").unwrap();
        let store = json!({"products":[
            {"sku":PRODUCTS[0].0,"name":"Monthly","price":"€9,90","proof":"private"},
            {"sku":PRODUCTS[1].0,"name":"Yearly","price":"€99"},
            {"sku":"other","name":"Other","price":"$1"}
        ]});
        assert_eq!(
            public_offers(&ids, &store).unwrap(),
            json!({"products":[
                {"sku":PRODUCTS[0].0,"plan":"MONTHLY","name":"Monthly","price":"€9,90"}
            ]})
        );
        assert_eq!(public_offers(&[], &store).unwrap(), json!({"products":[]}));
        assert!(eligible(&prepared(), "b").is_err());
    }

    #[test]
    fn checkout_rechecks_owner_plan_and_token_and_rejects_client_proofs() {
        let mut prepared = prepared();
        let sku = PRODUCTS[0].0;
        let request = purchase(&prepared, "a", "USA", sku, "$9.90").unwrap();
        assert_eq!(request["accountToken"], TOKEN);
        assert!(purchase(&prepared, "b", "USA", sku, "$9.90").is_err());
        assert!(purchase(&prepared, "a", "USA", PRODUCTS[1].0, "$99").is_err());
        prepared["accountToken"] = Value::Null;
        assert!(purchase(&prepared, "a", "USA", sku, "$9.90").is_err());
        for request in [
            json!({"kind":"restore","proof":"payload"}),
            json!({"kind":"purchase","sku":sku,"price":"$9.90","accountToken":TOKEN}),
            json!({"kind":"finish","reference":TOKEN}),
            json!({"kind":"resume","region":"USA"}),
        ] {
            assert!(serde_json::from_value::<Operation>(request).is_err());
        }
    }

    #[test]
    fn never_finish_a_pending_ambiguous_or_cross_account_transaction() {
        let mut reply = json!({"state":"active","finish":true,"entitlements":{"accountId":"a"}});
        assert!(can_finish(&reply, "a").unwrap());
        assert_eq!(can_finish(&reply, "b").unwrap_err(), "5102");
        reply["state"] = json!("pending");
        assert!(!can_finish(&reply, "a").unwrap());
        reply["state"] = json!("future");
        assert!(can_finish(&reply, "a").is_err());
        reply["state"] = json!("active");
        reply["finish"] = json!(false);
        assert!(!can_finish(&reply, "a").unwrap());
        reply["finish"] = json!("true");
        assert!(can_finish(&reply, "a").is_err());
    }

    #[test]
    fn only_native_receipts_for_our_products_can_be_submitted() {
        let mut native = json!({"sku":PRODUCTS[0].0,"proof":"a.b.c","reference":TOKEN});
        assert_eq!(receipt(&native).unwrap(), ("a.b.c", Some(TOKEN)));
        native["currentOnly"] = json!(true);
        assert_eq!(receipt(&native).unwrap(), ("a.b.c", None));
        native["currentOnly"] = json!("true");
        assert!(receipt(&native).is_err());
        native["currentOnly"] = json!(false);
        assert_eq!(receipt(&native).unwrap(), ("a.b.c", Some(TOKEN)));
        native["sku"] = json!("other");
        assert!(receipt(&native).is_err());
        native["sku"] = json!(PRODUCTS[0].0);
        for proof in ["a.b.", "a...d", "payload"] {
            native["proof"] = json!(proof);
            assert!(receipt(&native).is_err());
        }
    }
}

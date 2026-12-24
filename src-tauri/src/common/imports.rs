use super::{
    connection_resolver::ConnectionResolver,
    safety::{self, CheckedTarget},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportPlan {
    connection_id: String,
    revision: Option<String>,
    engine: String,
    target: String,
    database: Option<String>,
    partition_key: Option<String>,
    append: bool,
    limit: usize,
    file_name: String,
    sample: Value,
}

#[derive(Deserialize)]
pub struct ImportBatch {
    id: String,
    sequence: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BulkTarget {
    _index: String,
    _id: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum BulkAction {
    Create(BulkTarget),
    Index(BulkTarget),
}

struct Job {
    checked: CheckedTarget,
    plan: ImportPlan,
    sequence: usize,
    last_used: Instant,
}

static JOBS: LazyLock<Mutex<HashMap<String, Job>>> = LazyLock::new(Default::default);
const IDLE_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const INVALID: &str =
    "Import expired or batch does not match the approved import. Restart the import.";

impl ImportPlan {
    fn summary(&self, saved: &Value) -> Result<Value, String> {
        safety::verify_revision(saved, self.revision.as_deref())?;
        if self.limit == 0
            || self.target.trim().is_empty()
            || saved["type"] != self.engine
            || saved["connectionId"] != self.connection_id
        {
            return Err(INVALID.into());
        }
        Ok(json!({
            "file": self.file_name, "database": self.database, "collection": self.target,
            "mode": if self.append { "append" } else { "upsert" },
            "maxRows": self.limit, "partitionKey": self.partition_key, "sample": self.sample
        }))
    }
}

#[tauri::command]
pub(crate) async fn begin_import<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    mut plan: ImportPlan,
) -> Result<String, String> {
    crate::entitlement::ensure_local_ultimate(
        &app.state::<crate::entitlement::EntitlementState>(),
        "Import/Export",
    )?;
    let saved = ConnectionResolver::resolve(&app, &plan.connection_id)?;
    let summary = plan.summary(&saved)?;
    let checked =
        safety::guard(&app, &saved, "Import", "Import documents", &summary, false).await?;
    plan.sample = Value::Null;
    register(checked, plan)
}

fn register(checked: CheckedTarget, plan: ImportPlan) -> Result<String, String> {
    let mut jobs = JOBS.lock().map_err(|_| INVALID)?;
    jobs.retain(|_, job| job.last_used.elapsed() < IDLE_TIMEOUT);
    if jobs.len() >= 32 {
        return Err("Finish pending imports before starting more".into());
    }
    let id = Uuid::new_v4().to_string();
    jobs.insert(
        id.clone(),
        Job {
            checked,
            plan,
            sequence: 0,
            last_used: Instant::now(),
        },
    );
    Ok(id)
}

#[tauri::command]
pub(crate) fn finish_import(id: String) -> Result<(), String> {
    JOBS.lock().map_err(|_| INVALID)?.remove(&id);
    Ok(())
}

impl ImportBatch {
    // Reserve each batch before dispatch. A failed request may already have written some rows.
    fn consume(
        &self,
        saved: &Value,
        validate: impl FnOnce(&ImportPlan) -> Option<usize>,
    ) -> Result<CheckedTarget, String> {
        let mut jobs = JOBS.lock().map_err(|_| INVALID)?;
        let job = jobs.get_mut(&self.id).ok_or(INVALID)?;
        if job.sequence != self.sequence
            || job.last_used.elapsed() >= IDLE_TIMEOUT
            || !job.checked.matches(saved)
        {
            return Err(INVALID.into());
        }
        let count = validate(&job.plan)
            .filter(|n| *n > 0 && *n <= job.plan.limit)
            .ok_or(INVALID)?;
        job.plan.limit -= count;
        job.sequence += 1;
        job.last_used = Instant::now();
        let checked = job.checked.clone();
        if job.plan.limit == 0 {
            jobs.remove(&self.id);
        }
        Ok(checked)
    }

    pub(crate) fn dynamo(
        &self,
        saved: &Value,
        name: &str,
        args: &Value,
    ) -> Result<CheckedTarget, String> {
        self.consume(saved, |plan| {
            let rows = args["items"].as_array()?;
            (plan.engine == "DYNAMODB"
                && name == "dynamo__batch_write_items"
                && args["table_name"] == plan.target
                && args["skip_existing"] == plan.append
                && args["partition_key"].as_str() == plan.partition_key.as_deref()
                && rows.len() <= 25)
                .then_some(rows.len())
        })
    }

    pub(crate) fn mongo(
        &self,
        saved: &Value,
        database: &str,
        collection: &str,
        upsert: bool,
        count: usize,
    ) -> Result<CheckedTarget, String> {
        self.consume(saved, |plan| {
            (plan.engine == "MONGODB"
                && plan.database.as_deref() == Some(database)
                && plan.target == collection
                && plan.append != upsert
                && count <= 500)
                .then_some(count)
        })
    }

    pub(crate) fn search(
        &self,
        saved: &Value,
        method: &str,
        path: &str,
        body: Option<&str>,
    ) -> Result<CheckedTarget, String> {
        self.consume(saved, |plan| {
            if method != "POST"
                || path != "/_bulk"
                || !matches!(
                    plan.engine.as_str(),
                    "ELASTICSEARCH" | "OPENSEARCH" | "EASYSEARCH"
                )
            {
                return None;
            }
            let mut lines = body?.lines();
            let mut count = 0;
            while let Some(header) = lines.next() {
                let target = match serde_json::from_str::<BulkAction>(header).ok()? {
                    BulkAction::Create(target) if plan.append => target,
                    BulkAction::Index(target) if !plan.append => target,
                    _ => return None,
                };
                if count >= 1000
                    || target._index != plan.target
                    || !serde_json::from_str::<Value>(lines.next()?)
                        .ok()?
                        .is_object()
                {
                    return None;
                }
                count += 1;
            }
            Some(count)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri_plugin_store::StoreExt;

    fn plan(engine: &str) -> ImportPlan {
        serde_json::from_value(json!({
            "connectionId":"1","revision":"v1","target":"orders","engine":engine,
            "append":true,"fileName":"orders.json","limit":26,"sample":{"id":1},
            "partitionKey":"id","database":"shop"
        }))
        .unwrap()
    }

    fn job(engine: &str) -> (Value, ImportBatch) {
        let saved = json!({"type":engine,"connectionId":"1","revision":"v1"});
        let checked = CheckedTarget::new(&saved, Value::Null);
        let id = register(checked, plan(engine)).unwrap();
        (saved, ImportBatch { id, sequence: 0 })
    }

    #[tokio::test]
    async fn one_review_covers_only_the_planned_rows_and_order() {
        use tauri::Listener;
        let app = crate::common::test_app();
        let handle = app.handle();
        let target = json!({"id":1,"type":"DYNAMODB","name":"fixture","revision":"v1",
            "environment":"production","endpointUrl":"http://localhost:8000"});
        let store = handle.store(".store.dat").unwrap();
        store.set("connections", json!([target]));
        let (tx, rx) = std::sync::mpsc::channel();
        handle.listen_any("write-approval", move |event| {
            let info: Value = serde_json::from_str(event.payload()).unwrap();
            safety::resolve_write_approval(info["requestId"].as_str().unwrap().into(), true)
                .unwrap();
            tx.send(info).unwrap();
        });
        let mut stale = plan("DYNAMODB");
        stale.revision = None;
        assert!(begin_import(handle.clone(), stale).await.is_err());
        assert!(begin_import(handle.clone(), plan("MONGODB")).await.is_err());
        let id = begin_import(handle.clone(), plan("DYNAMODB"))
            .await
            .unwrap();
        let review = rx.try_recv().unwrap();
        assert_eq!(review["source"], "Import");
        assert_eq!(review["target"], "orders");
        assert_eq!(
            serde_json::from_str::<Value>(review["preview"].as_str().unwrap()).unwrap()["maxRows"],
            26
        );
        let mut batch = ImportBatch { id, sequence: 0 };
        let saved = ConnectionResolver::resolve(handle, "1").unwrap();
        let name = "dynamo__batch_write_items";
        let args = |n: usize| json!({"table_name":"orders","partition_key":"id","skip_existing":true,"items":vec![json!({});n]});
        for (key, v) in [
            ("table_name", json!("other")),
            ("partition_key", json!("other")),
            ("skip_existing", json!(false)),
        ] {
            let mut bad = args(1);
            bad[key] = v;
            assert!(batch.dynamo(&saved, name, &bad).is_err());
        }
        assert!(batch
            .dynamo(&saved, "dynamo__delete_item", &args(1))
            .is_err());
        assert!(batch.dynamo(&saved, name, &args(26)).is_err());
        assert!(batch.dynamo(&saved, name, &args(0)).is_err());
        let checked = batch.dynamo(&saved, name, &args(25)).unwrap();
        checked.ensure_current(handle).unwrap();
        assert!(batch.dynamo(&saved, name, &args(1)).is_err());
        batch.sequence += 1;
        assert!(batch.dynamo(&saved, name, &args(2)).is_err());
        let mut changed = saved.clone();
        changed["connectionId"] = json!("2");
        assert!(batch.dynamo(&changed, name, &args(1)).is_err());
        batch.dynamo(&saved, name, &args(1)).unwrap();
        batch.sequence += 1;
        assert!(batch.dynamo(&saved, name, &args(1)).is_err());
        assert!(rx.try_recv().is_err());
        finish_import(batch.id).unwrap();
    }

    #[test]
    fn mongo_scope_includes_database_mode_expiry_and_revocation() {
        let (saved, batch) = job("MONGODB");
        assert!(batch.mongo(&saved, "other", "orders", false, 1).is_err());
        assert!(batch.mongo(&saved, "shop", "other", false, 1).is_err());
        assert!(batch.mongo(&saved, "shop", "orders", true, 1).is_err());
        batch.mongo(&saved, "shop", "orders", false, 1).unwrap();
        let next = ImportBatch {
            id: batch.id,
            sequence: 1,
        };
        finish_import(next.id.clone()).unwrap();
        assert!(next.mongo(&saved, "shop", "orders", false, 1).is_err());
        let (_, expired) = job("MONGODB");
        JOBS.lock().unwrap().get_mut(&expired.id).unwrap().last_used -= IDLE_TIMEOUT;
        assert!(expired.mongo(&saved, "shop", "orders", false, 1).is_err());
        finish_import(expired.id).unwrap();
    }

    #[test]
    fn every_bulk_pair_must_have_the_approved_action_and_index() {
        let valid = "{\"create\":{\"_index\":\"orders\",\"_id\":\"1\"}}\n{\"test\":1}\n";
        for engine in ["ELASTICSEARCH", "OPENSEARCH", "EASYSEARCH"] {
            let (saved, batch) = job(engine);
            for bad in [
                valid.replace("create", "index"),
                valid.replace("create", "delete"),
                valid.replace("_id", "pipeline"),
                valid.replace("\"_index\":", "\"_index\":\"other\",\"_index\":"),
                format!("{valid}{}", valid.replace("orders", "other")),
                valid.lines().next().unwrap().into(),
                String::new(),
            ] {
                assert!(batch.search(&saved, "POST", "/_bulk", Some(&bad)).is_err());
            }
            assert!(batch.search(&saved, "PUT", "/_bulk", Some(valid)).is_err());
            assert!(batch
                .search(&saved, "POST", "/_bulk?pipeline=x", Some(valid))
                .is_err());
            batch.search(&saved, "POST", "/_bulk", Some(valid)).unwrap();
            finish_import(batch.id).unwrap();
        }
    }
}

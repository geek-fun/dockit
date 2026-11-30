# AI permissions

SQL database and document database connections share one AI permission chain across built-in Data Studio and external MCP clients. This policy does not grant database privileges or change manual database access.

For each action (read, create data, update data, delete data, manage structure/administration), resolve an explicit connection allow/deny first, otherwise use the system default, otherwise deny. Omitted connection decisions inherit; explicit false is a denial. Presets are shortcuts for these individual decisions.

Data Studio only operates on attached connections. Inherited attachment permissions use the live connection policy, rather than a permission snapshot. Custom conversation restrictions can narrow access, but cannot grant an operation denied by the connection chain. Ask/Auto controls confirmation and never grants CRUD permissions. Backend checks run again before execution, including retries.

On a new installation, system defaults allow read, create, and update, and deny delete and management. The sidebar assistant follows the active connection's resolved policy, so it can write data when that policy permits it. By default, Ask mode requires confirmation for elevated operations; Auto mode runs permitted elevated operations without confirmation. Destructive operations require confirmation in either mode unless an Always Allow rule applies. Always Allow never overrides a connection or conversation permission denial. Legacy policy migration preserves existing restrictions instead of resetting them to the new-installation defaults.

An empty set of allowed actions denies access. There is no separate MCP exposure setting or connection allowlist. Connection discovery (`dockit__list_connections` and MCP `/tools`) is connection-unrelated and returns non-sensitive saved connection metadata without per-connection access filtering; database operations enforce the full connection, system default, and Data Studio conversation attachment checks. The MCP server's availability and auto-start preference remain service settings.

External MCP clients receive the worst-case risk of each tool: a tool that can delete data or change structure depending on its payload (bulk requests, scripted updates and reindexing, write statements, output aggregations, administration operations) is advertised as destructive even when a particular call is benign. Connecting agents can use that risk to ask their user for approval, for example allow once or allow for the session. MCP annotations are advisory and do not guarantee a prompt; the client approval policy controls confirmation. That approval is client-side; DocKit still rechecks the permission chain before every execution, and an approval never overrides a connection or conversation denial.

Read & modify data includes data deletion but excludes structure and administration. Mixed operations require every affected permission: SQL writes inspect statement tokens, bulk requests inspect every action, and aggregation pipelines that write require write and management access. Risk controls confirmation independently from action permissions.

Elasticsearch indexing with an automatically generated ID requires create permission. Indexing with an explicit ID also requires update permission because it can replace a document; this distinction also applies to bulk index actions. Bulk create actions require only create permission. Update and reindex scripts, including stored scripts and bulk update scripts, additionally require delete permission because scripts can delete documents. This conservative check applies even to scripts that do not delete, and upserts still require create permission. Permitted scripted operations follow the destructive confirmation flow.

Legacy allowlists migrate to explicit connection decisions preserving exclusions. When an allowlist existed, new connections default to no access. Existing per-connection restrictions are preserved. Corrupt or unreadable policy files deny execution rather than falling back to permissive settings. Policy writes are atomic and take effect for subsequent calls without restarting the bridge.

DocKit uses a release tag for the shared agent runtime and locks its resolved Git commit in Cargo.lock. Each application owns its permission policy and database-operation classification.

The application-owned `ai_permissions` module resolves policy, migrates legacy settings, classifies database payloads, and gates both MCP and built-in agent execution. The shared agent routes requests through an application preparation hook and carries its confirmation risk and context; it does not resolve this permission chain. Execution rechecks the application policy on every attempt.

AI schema reads use the same application gate as tool calls. Cached schema and editor context are included only when the associated connections permit reading. Manual UI capability invocations retain their existing access behavior.

Agent executors are bound to a conversation and its connection/source identities. Before dispatch they reload connection policy, current attachment restrictions, and confirmation rules. Detaching or deleting a source prevents subsequent dispatches. The sidebar uses its bound active connection without requiring a Data Studio attachment.

Preparation rejects denied calls before displaying confirmation. A queued call whose confirmation requirements become stricter returns to the existing approval flow. Permission denials are terminal and do not trigger transport retries; approval never bypasses a later denial. Rechecks occur at dispatch and do not cancel operations already dispatched or erase context already sent to a model.

## Permission controls

Settings separate MCP service controls from the AI defaults shared by Data Studio and external MCP clients. Access levels use the existing settings radio pattern; a short description below the option group updates with the selected access level. Custom is an access choice that reveals individual actions; it edits the same values as the presets. Choosing Custom alone does not change permissions.

Connection dialogs group the agent prompt with the AI permissions section, separate from the SSL and SSH tunnel blocks. They default to system inheritance. Custom actions use switches: inherited actions show Use default (with the current decision), explicit actions show their decision with the connection source, and toggling sets an explicit decision. Within the connection section, saved custom combinations show their action controls automatically. Choosing a preset sets explicit decisions for every action; choosing Use system default clears them.

Editing AI permission defaults and per-connection decisions requires the existing local Ultimate entitlement, including eligible version-locked releases. Community users see the existing upgrade prompt in connection dialogs. Ordinary connection edits preserve saved decisions. Permission cleanup after deletion remains available only when the connection no longer exists; it cannot reset the permissions of a saved connection.

## Data Studio outcomes and recovery

The application traces each tool call through live policy preparation, confirmation, execution revalidation, structured tool-result events, persisted tool-call/result rows, history hydration, and the shared chat view. The same interaction applies to Data Studio and the sidebar assistant; database-specific action classification stays in the application permission chain.

Permission denials carry the connection, required action, and decision source. They persist a blocked outcome and pause further agent work at the existing cancellation boundary. Already dispatched work is not undone. User rejection is identified separately, and missing or interrupted outcomes are never shown as successful.

Review permissions edits the blocked connection, conversation restriction, or saved deny rule. Connection changes preserve system defaults and use the existing Ultimate gate. Saving never executes the action. Retry request starts a fresh turn with the original arguments, refreshed effective permissions (including management), and the normal live authorization and confirmation checks. Earlier denials are historical evidence rather than proof that a new attempt failed.

Conversation source changes persist the final attachment mode and permissions together. Writes are serialized and failed saves remain visible without changing the active permission snapshot. Connection identifiers are reserved in the ordinary application store with a monotonic, time-based floor, independently of the AI policy file. Failed or deleted connections do not release reserved identifiers. Ordinary connection edits remain available when AI permissions cannot be loaded; explicit permission edits still require successful policy persistence.

Authorization distinguishes permission denials from invalid tool input and unavailable infrastructure. Permission denials and revoked targets pause the conversation as blocked. Infrastructure failures stop the run as an error without executing the action. Invalid tool input is returned as a failed tool result so the model can correct it. History preserves these distinctions and restores successful full results rather than replacing them with model-facing summaries.

Legacy sources with missing connection identifiers are never rebound by display name. Names and database types cannot establish connection identity after deletion or recreation. Detach an unbound source and attach the intended saved connection again to restore its binding explicitly.

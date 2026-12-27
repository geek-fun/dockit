# AWS connections and production safeguards

## Using the workspace

Choose DynamoDB or OpenSearch with **AWS IAM**. Choose an existing identity to reuse the same login. Give each connection its own resource Region, endpoint, SSH configuration, resource selection, environment, and AI permissions.

- For a named profile, sign in with `aws sso login --profile dev` when the profile needs it. Refresh the profile list and select the profile. The SDK reads shared configuration, configured credential processes, role chains, and supported IAM Identity Center caches. A missing or failed profile stops the request.
- For in-app sign-in, enter the IAM Identity Center start URL and its SSO Region. Authorize in the browser, then select the account and role. The resource Region can differ. A restart may require another interactive login.
- To assume a role, select a source profile and provide the role ARN. Add MFA and External ID if required. Enter a fresh MFA code when prompted. The app does not save MFA codes.
- Access keys accept an optional session token. The desktop host stores retained AWS secrets in the system credential store. Unlock it before migration. If migration fails, preserve the original connection store and retry after fixing the credential store. Existing local backups may still contain old credentials.
- Cloud connections require access to regional STS to verify the caller. A new role session for the same role can renew. A different account or role is rejected. After resolving a session error, review the selected target and rerun the read. Check the outcome of an interrupted write before deciding whether to submit another request.

## Working with limited permissions

For DynamoDB, choose explicit table names to avoid global listing. If the role cannot describe a table, provide its key names and scalar types. The table remains unverified until a permitted operation succeeds. A denied test is distinct from a successful test on an empty account.

For OpenSearch, enter the HTTPS hostname and check the signing Region and service. Managed domains use `es`. Serverless collections use `aoss`. Supply one collection name or ID for a NextGen account endpoint. To skip global listing, specify an index or alias. The test uses a scoped search with size zero. A manual target in a tool listing reflects configuration only.

Discovery can return warnings for missing metadata. In the export wizard, if mapping access is denied, suggested fields come from a sample document. Verify the field selection for heterogeneous data. An SSH route to a VPC endpoint must preserve the DNS name for TLS and signing. The host still needs network access to the selected identity provider and STS.

The scope controls discovery. Use IAM, domain policies, role mappings, Serverless access policies, and database permissions to restrict data access.

## Reviewing a change

Set **Read-only** to block mutations and commands of unknown effect on a saved connection. Production and protected connections require confirmation for writes. Agent and MCP mutations require a separate desktop review after their own permission checks. Cancel, timeout, or a changed target prevents dispatch. A preview can show only the original values supplied by the operation. Missing old values must not be interpreted as proof that a field is absent.

Approval lasts up to three minutes. When the caller is verified for the first time, DocKit can save that exact principal during review. Changing the saved target, revision, or principal invalidates approval. Closing the request from the Agent or MCP client also dismisses its pending review.

For a protected import, review the file name, row limit, destination, write mode and sample before the first batch. Each batch must match that job, in order. Finishing the import or leaving it idle for 15 minutes ends the authorization. If a batch fails, check the destination before retrying. Earlier batches may already have been written.

In the DynamoDB query editor, choose the table or an eligible index and verify the key types. Omitting the partition key selects Scan. A filtered page can return zero rows and still have a next page. Check evaluated count, returned count, and consumed capacity when available.

For selected rows on the current page, review each key and field change. Conditional updates check the original values of the edited fields. A conflict leaves that item unchanged. Review per-row outcomes before retrying. The operation is not atomic across rows. Append imports use conditional puts to avoid overwriting existing items.

## Local verification

Use a disposable DynamoDB Local instance bound only to the loopback interface. The integration tests create temporary tables. Use an isolated AWS configuration and keep credentials out of the test logs.

```sh
npm run build
npm run lint:check
npx vitest run
cd src-tauri
cargo test --locked --lib
DOCKIT_DYNAMO_QA_ENDPOINT=http://127.0.0.1:8000 DOCKIT_TEST_DYNAMO_PORT=8000 \
  cargo test --locked --lib -- --ignored
cargo clippy --locked --lib
```

| Surface | Local evidence |
| --- | --- |
| Login | Simulated device pending, cumulative slowdown, denial, cancellation and expiry. SDK fixture with a CLI-style SSO cache, plus a named credential process and a different default identity. Concurrent requests share a refresh. |
| Search | Three SigV4 fixtures, encoded parameters, payload hash, signed selector and temporary token. Local HTTPS and two SSH hops exercise the original TLS name, bulk payload, and redirect rejection. Mock regional APIs cover domain lookup, collection pagination and partial denial. |
| DynamoDB | Compare SDK and editor results on DynamoDB Local. Cover numeric keys beyond JavaScript's safe integer range, string ranges, prefix and exclusion filters, cursor continuation, conditional updates and append conflicts. |
| Safety | A mock desktop store exercises editor, import, Agent and MCP decisions. Tests cover one-use approval, cancellation, a changed target during review, protected connections, ambiguous requests, and separation of mixed search tools. |
| macOS desktop | Isolated Tauri app with synthetic data and programmatic webview focus, click, and input events. Test, save, reopen, query, reject read-only mutations, cancel and approve protected writes, detect a stale value. Loopback HTTP verifies Basic and API key requests. The IAM form infers the Region and displays the NextGen selector. A temporary Keychain entry survived a reload and removal of the first connection. Removing the last connection invalidated the reference. |

### Verification record for this change

The production web build and native macOS debug build succeeded. The local run passed 2,218 Vitest cases across 108 files and 776 regular Rust library tests. The two opt-in DynamoDB Local tests also passed when run separately. The local fixtures used synthetic identities and disposable data. They do not establish access to a live AWS account.

The native run used programmatic webview events. Monaco logged clipboard cancellation during synthetic clicks. Verify native clipboard behavior with physical input in the packaged applications.

## Outstanding acceptance checks

Use dedicated accounts and disposable resources. Record outcomes separately from the local tests. Omit account identifiers, endpoint names, authorization headers, tokens, and document contents from evidence.

- [ ] Run a real CLI login and browser device authorization, including slow approval, cancellation, renewal, MFA, External ID and a cross-account role chain. Verify the selected principal in two expired tabs and after restart.
- [ ] Select account B with A as the default. Test, save, reopen, query, refresh and authorize a tool in B. Expire B. Confirm no traffic or late results from A.
- [ ] Exercise a least-privilege table, index and alias with listing and optional metadata denied. Verify actual AWS capacity, partial discovery, and empty results.
- [ ] Test a managed domain directly and through a VPC bastion, then Classic and NextGen Serverless endpoints. Compare parameterized reads, scoped discovery, bulk writes, import and export on disposable resources.
- [ ] Run the full desktop Agent and external MCP client with active grants. Deny, cancel, approve, expire and change the target while approval is pending. Check actual service-side effects.
- [ ] Exercise signed desktop packages, system credential stores, pointer and keyboard on macOS, Windows and Linux. Include an unavailable or locked credential store, upgrade from existing connections, and deletion of the last identity reference.

Reference the AWS guides for [IAM Identity Center profiles](https://docs.aws.amazon.com/sdkref/latest/guide/feature-sso-credentials.html), [request signing](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/managedomains-signing-service-requests.html), [collection endpoints](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/serverless-collection-endpoints.html), and [Serverless operations](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/serverless-genref.html).

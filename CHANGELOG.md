# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **Rapid-MLX provider preset**: Rapid-MLX (local OpenAI-compatible server for Apple Silicon, default base URL `http://127.0.0.1:8000/v1`, no API key) is available as an opt-in keyless AI provider in settings, with models discovered from `/v1/models`

## [2.1.0] - 2026-12-14

### Added

- **New app shell** — three full-height columns (navigation rail, workspace, optional utility pane) under one title bar per workspace, with the buttons of the former right-hand tool rail moved into that title bar; on macOS the traffic lights sit over the navigation rail (#572)
- **Resizable utility pane** — AI Assistant and Task Manager open one at a time in a right-hand pane that can be dragged between 320px and 600px, with its title and actions hosted in the window bar (#572)
- **Conversation quick view** — a minimap along the left edge of Data Studio lists every turn with a short text preview; hover to magnify, click or use the keyboard to jump, and bookmark messages to return to them (#570)
- **Data Studio back, forward, and conversation search** — Back and Forward (⌘[ / ⌘] on macOS, Alt+← / Alt+→ elsewhere) step through recently visited conversations, and a header search finds conversations by title, source, or message content and survives switching views (#572)
- **In-app window controls on Windows and Linux** — minimize, maximize, and close sit at the right end of the main bar in place of the native title bar, and Linux windows resize from every edge and corner; hovering Maximize no longer shows the Windows snap-layouts flyout (#580)
- **SSH host key verification** — SSH hosts are checked before sign-in: the key fingerprint is saved on first connection, a changed key blocks the connection, and saved fingerprints can be cleared from the SSH profile dialog (#571)
- **Windows OpenSSH agent support** — SSH agent sign-in on Windows works with the built-in OpenSSH agent as well as Pageant, falling back to the other when one has no matching key (#571)
- **Window size and position are remembered** — the main window reopens where you left it, and geometry saved on another monitor or display scale is clamped so it never opens off-screen or too small (#569)
- **File type icons in Files** — folders and saved `.search`, `.partiql`, and `.mongo` queries get distinct frosted-glass icons that react to the pointer (#569)
- **More AI options** — WorldRouter and Impact Relay are available as opt-in AI providers in settings (#574)

### Changed

- **Restyled chat** — your messages appear as neutral frosted-glass capsules, assistant answers sit directly on the canvas without a box, and wide windows center the conversation in a reading column (#570)
- **Smoother motion across the app** — navigation, tabs, panes, and dialogs share consistent transitions with immediate press feedback, and the active indicator on the navigation rail, connection tabs, and Settings menu slides with a liquid spring; Reduce Motion turns these animations off (#579)
- **Shared SSH tunnels** — HTTP requests, database operations, and Data Studio tools reuse one tunnel for the whole chain of SSH profiles, and the system HTTP proxy applies to the first hop (#571)
- **Saved Connections fill the row** — connection cards stretch to the toolbar edge instead of leaving an empty column (#569)
- **Tidier headers** — History's Clear All action and the account panel's Refresh action are compact icon buttons with tooltips (#572)

### Fixed

- **Chat keeps following new output** — auto-scroll no longer stops partway through a response when the message list re-measures (#579)
- **Switching conversations no longer mis-targets clicks** — permission and source controls from the outgoing conversation are disabled while the switch animates, so approvals or source edits land on the conversation they belong to (#579)
- **TLS works through SSH tunnels** — MongoDB, HTTPS Elasticsearch/OpenSearch, and HTTPS DynamoDB connections keep their original hostname end to end, so certificate checks and AWS request signing pass, including on tunnels exposed to the LAN (#571)
- **The SSH test covers the whole chain** — Test Connection in the SSH section verifies every hop instead of only the last one (#571)
- **SSH-tunneled connections are more reliable** — HTTP connections to an IP address go through the tunnel, an empty Host field in SSH settings is ignored instead of being treated as a hop, and DynamoDB table metrics follow the connection's tunnel or proxy (#571)
- **Selected items stand out** — conversation, navigation, and tab highlights have stronger contrast in dark mode (#579)
- **Code block padding restored** — fenced code blocks in chat get balanced padding again (#570)
- **MCP setup guides copy correctly** — the Copy buttons copy the command again (#576)
- **MCP clients no longer read a partially written bridge record** (#576)
- **First click counts on macOS** — clicking a control in an inactive DocKit window acts immediately instead of only focusing the window (#569)

### Security

- **Local MCP bridge requires authentication** — requests need a per-session access token, browser-originated requests are rejected, connections set to No Access are hidden from MCP clients, and the token is removed from disk when DocKit exits (#576)
- **MCP clients need `@geek-fun/data-studio-mcp` 0.1.15 or later** to send that token; earlier versions are rejected with a 401, and the setup commands in Settings → MCP now request `@latest` (#576)

## [2.0.5] - 2026-12-01

### Added

- **Context-aware MongoDB completion and database switching** — suggestions follow cursor context across collections, methods, and `$` operators; toolbar database switches now persist and refresh collections immediately (#566)
- **Redesigned Data Studio conversation sidebar** — collapsible sidebar with Pinned, Recent, and Archived sections, auto and inline-editable titles, relative timestamps, read-only archive mode, and auto-delete retention in Settings → AI (#564)
- **Accessible pane resizing and delete confirmations** — split panes support keyboard and button resizing alongside dragging; file, folder, document, and index deletions name the target and block duplicate submissions (#566)
- **More AI options** — Onomeo, LLMTR, and Morse are available as opt-in AI providers in settings (#560) (#561) (#565)

### Changed

- **UberLLM renamed to MartLLM** — the provider preset and links now use MartLLM while existing configurations continue to work (#557)
- **Clearer AI tool confirmation cards** — tool arguments now display with syntax highlighting, copy and expand controls, plain-language risk descriptions, and warnings for high-impact operations (#559)

### Fixed

- **List filters and sorting persist while navigating** — saved-connection filters and sort order, History search, and Manage list filters no longer reset when switching tabs or views (#563)
- **Search bar icons align consistently** across connections, History, Manage, Data Studio, and the model picker (#563)
- **Long editor tab titles truncate cleanly** with an ellipsis and full-name tooltip instead of overlapping the close button (#563)
- **Missing translations resolved** — toast messages, copy errors, and SSH profile dialog buttons now display localized text instead of raw key names across all languages (#563)
- **Thinking blocks render with normal line spacing** — Data Studio reasoning output no longer inserts extra blank lines between paragraphs (#559)
- **Consistent AI and MCP connection discovery** — listing connections and MCP tools returns non-sensitive saved connection metadata without per-connection filtering, while database operations still enforce full permissions (#564)

### Security

- **Upgrade cross-spawn to 7.1.2** to address a critical security advisory (#566)

### Documentation

- **Updated READMEs** with MCP setup instructions, improved installation links, and removal of the outdated Community vs Ultimate comparison

## [2.0.4] - 2026-11-24

### Added

- **MCP Bridge status at a glance** — the system tray shows whether the bridge is running and on which port, and offers Unlock right from the tray when a subscription is required (#554)
- **Revamped MCP settings** — the MCP tab becomes a connection center with bridge status, restart, port and auto-start controls, live server sessions, and copy-ready setup guides for Claude Code, Codex, Cursor, and generic AI clients (#554)
- **Avatars stay fresh** — the account avatar renews automatically on the session schedule instead of fading to a blank box weeks after sign-in (#555)

### Changed

- Settings rows align their labels left and controls right, auto-compact renders as a switch, and provider rows show monochrome brand icons (#554)
- Basic settings now order sections Theme → Language → Plan → History, keeping account-level context after personal preferences (#556)

## [2.0.3] - 2026-11-19

### Added

- **Runs in the system tray** — closing the DocKit window keeps background tasks and the MCP server running; use Show Window from the tray icon to return to your session, Quit to stop the app
- **Four more interface languages** — Portuguese (Brazil), Japanese, Korean, and Spanish are available, with a language picker that no longer maps non-Chinese selections back to English

### Fixed

- Chinese system locale detection follows a unified standard — bare `zh` and `zh-SG` resolve to Simplified Chinese
- Sign-in no longer stalls when locale syncing is slow to respond

## [2.0.2] - 2026-11-13

### Added

- **More AI options** — UberLLM, Standard Compute, cheapaimodel, CloudGPU, and Runcrate are available when configuring a connection (#539) (#541) (#543)
- **Traditional Chinese (繁體中文)** is available as an interface language — translated with Taiwan terminology, and "Follow OS" resolves zh-TW / zh-HK / zh-Hant system locales to it (#542)

### Changed

- **Consistent typography and tighter density** — one shared text scale across dialogs, tables, editors, and settings; slimmer navigation rail and connection cards; no more sub-11px text (#537)
- **DynamoDB Create Item** — a structured attribute editor with typed fields, binary file loading, and index keys arranged in a responsive grid

### Fixed

- **Manually selected language persists across restarts** — a language picked in settings no longer reverts to OS auto-detection on the next launch, and choices made in earlier versions take effect too (#544)
- **DynamoDB Create Item is safer** — key attributes are validated before save, structured numbers keep their exact value, and failures report the reason instead of failing silently
- **DynamoDB operations show progress** while running, and PartiQL queries page through large result sets correctly

## [2.0.1] - 2026-10-28

### Added

- **One AI permission model** — built-in chat, Data Studio, and external MCP clients now share per-connection allow/deny decisions for read, create, update, delete, and structure/administration, with system defaults for whatever a connection inherits
- **Recover from a blocked action without losing the conversation** — blocked, rejected, and interrupted tool calls now say what stopped them, with Review permissions and Retry request actions
- **Cheaper Inference** is available as an AI provider (#532)

### Changed

- **Ask/Auto modes only control confirmation** — neither mode grants a permission that the system default, the connection, or the conversation denies
- **Per-connection AI permissions** are an Ultimate feature, presented as access-level cards with explicit Use default options; the restriction is enforced in the backend, not just the UI
- **Elasticsearch write checks now match what a request can touch** — indexing with a generated ID needs create, indexing with an explicit ID also needs update, and scripted or bulk operations require every permission involved

### Fixed

- **Sign-in and plan state survive restarts** — concurrent token rotations no longer replay a consumed token, which could sign the device out or drop Ultimate access after reopening the app
- **Data Studio sources stay attached** — sources saved without their connection binding were treated as detached after a reload and blocked AI tool calls with "Connection is no longer attached"
- **AI permissions and source bindings persist across restarts** instead of falling back to defaults
- **Third-party provider presets are opt-in** — a fresh install no longer pre-adds nine unusable provider cards or contacts vendor domains for keys that were never configured (#533)
- **DynamoDB PartiQL errors** stay at the top of the result pane, keep their formatting, wrap long diagnostics, scroll, and leave Close reachable (#531)

### Security

- **Upgrade DOMPurify** to address a critical advisory reported by the dependency audit

### Documentation

- **MCP Toplist badge** added to the READMEs (#530)

## [2.0.0] - 2026-10-18

### Added

- **Ultimate plan and version-lock subscription** — AI, MongoDB import/export, SSH, explicit HTTP/SOCKS proxying, AWS Profile/SSO/AssumeRole authentication, and the MCP bridge now require Ultimate; Settings shows plan and version-lock state with login/logout (#505)
- **More AI options** — the API Route preset, Atlas Cloud, and Opper are available when configuring a connection (#519) (#521) (#518)
- **Redesigned Ultimate upgrade gates** — posters, effects, Pro badges, and refined gate motion (#508) (#510)
- **ES editor result layout** — dock the result panel to the bottom or right, and the choice is remembered (#504)
- **Plan status** shows "Checking…" instead of "Unknown" while the first entitlement check runs
- **Themed default avatar** for accounts without a profile picture (#520)

### Changed

- **Task Manager is now an Ultimate feature** (#527)
- **Plan boundaries** — paid features now require a live session, and SSH is no longer available on free plans (#524)
- **Connection Advanced settings** are gated with upgrade links for free plans (#517)
- **Ultimate session handling** — renewal and login handoff are more reliable, and AI features consistently respect the plan (#512)

### Fixed

- **DynamoDB items** — Create Item reloads table keys when the table changes, Edit Item preserves sets, binary, NULL, false, and exact large numbers, attributes can be removed or renamed, and duplicate keys are reported without overwriting (#528)
- **Plan status** — every entitlement check resolves; no more getting stuck on "Checking…" (#513)
- **Plan display** — stays consistent across the app from a single session-phase source (#523)
- **AI provider URLs** that already include a version segment no longer get a duplicated version path (#515)
- **Deep-link sign-in on cold start** — opening a `dockit://auth` link that launches the app no longer drops the token, including links forwarded to an already-running instance (#505)
- **MCP poster** — the Ultimate lock badge is styled correctly (#514)

### Documentation

- **Requesty** is listed in the README's supported AI providers (#507)
- Removed the outdated WeChat group and Discord links from the README (#526)

## [1.4.5] - 2026-09-06

### Added

- **AI chat: summarize tabular results as markdown tables** — multi-row results (index/event listings) now render as a summary table, one row per record, alongside the raw tool output

### Fixed

- **AI chat: scroll newly appended message into view** — a sent message could stay out of view until the next tool call; scrolling now uses the Virtualizer API with a settle retry
- **AI chat: register `es__*` tools on OpenSearch/EasySearch connections** — agent sessions attached to those connections previously received no `es__*` tools and could not query indices
- **AI chat: fix garbled CJK text in streaming responses** — upgrade data-studio-agent to v0.1.8 to fix per-chunk UTF-8 decoding that corrupted CJK characters split across network chunks

## [1.4.4] - 2026-09-03

### Added

- **MongoDB: surface find truncation with grand total** — show total document count when find results are truncated (#484)
- **Result panel: make `_id` editable in insert body** — auto-generate `_id` when left empty, with validation rule (#483)
- **Result panel: color-coded data type hints** — column headers now display type badges with nowrap for better readability (#482)
- **Result panel: data type hints in column headers across all engines** — unified type hints for ES, OpenSearch, DynamoDB, MongoDB (#481)
- **Result panel: Copy JSON/CSV row actions** — copy individual rows as JSON or CSV from any result panel (#480)
- **ES Editor: add Copy JSON action to row menus** — quick copy document as JSON from context menu (#479)
- **Manage: document CRUD in docs browser result panel** — full insert/edit/clone/delete for viewed documents (#478)
- **ES Editor: schema-aware insert template** — insert template includes field types and placeholder guard for `_id` (#477)
- **ES Editor: add ES document CRUD to result panel** — Phase 1b: inline create, edit, clone, delete documents (#476)
- **ES Editor: rich result panel** — full-featured table/tree/JSON view with pagination for ES/OpenSearch/EasySearch (#475)
- **ES Editor: auto-fetch remaining search hits** — fetch all pages automatically for complete pagination (#474)
- **ES Editor: show 'X of Y documents' indicator** — display progress instead of auto-fetching on first load (#473)

### Fixed

- **ES Editor: lint fix** — resolve ESLint warnings (#502)
- **DynamoDB: bound editor heights** — result footer stays in view during editing (#501)
- **DynamoDB: default page size to 25** — page size selector shows a value by default (#500)
- **Result panel: page-size selector in uncontrolled panels** — selector works without controlled state (#499)
- **DynamoDB & MongoDB: port ES result-panel bug fixes** — consistent behavior across all databases (#498)
- **Result panel: keep pagination bar visible in client-mode JSON view** — pagination controls remain accessible (#497)
- **Result panel: hide pagination in JSON view, pad meta summary** — cleaner JSON view layout (#496)
- **Result panel: show hits list in tree view and docs-only exports** — tree view and exports include all hits (#495)
- **Result panel: put `_id` first in insert/clone JSON payload** — consistent field ordering (#494)
- **ES Editor: derive column type hints from result hit indices** — accurate type detection (#493)
- **ES Editor: harden mapping fetch against permission errors** — gracefully handle missing permissions (#492)
- **ES Editor: row actions target the hit's own `_index`** — correct index targeting for row operations (#491)
- **ES Editor: repair mojibake in gutter context menu shortcuts** — fix encoding issues in shortcuts display (#490)
- **ES Editor: persist query result across Query/Browse and tab switches** — results survive navigation (#489)
- **ES Editor: force scrollable-area registration and absolute-fill panel** — fix scrolling and layout issues (#488)
- **ES Editor: auto-id insert must POST `_doc`, not PUT** — correct HTTP method for auto-ID inserts (#487)
- **Result panel: fixed table layout** — every column stays visible, no horizontal overflow (#486)
- **ES Editor: show pagination and bound result panel height** — consistent pagination UI (#485)
- **Result panel: truncate all table cells instead of wrapping** — prevent cell content overflow (#484)
- **ES Editor: make document writes visible to search immediately** — no delay between write and search visibility (#483)
- **ES Editor: URL-encode document IDs and contain JSON parse errors** — robust ID handling and error boundaries (#482)
- **ES Editor: title the actions column and prevent `_id` cell wrapping** — better column UX (#481)
- **ES Editor: add ES document CRUD to result panel (Phase 1b)** — inline document operations (#480)

### Changed

- **DynamoDB: collapse row actions into overflow menu** — cleaner row action presentation (#499)
- **Result panel: unify page-size options across all engines** — consistent pagination options everywhere (#498)

## [1.4.3] - 2026-08-20

### Fixed

- **Connection Agent Prompt persistence** — connection prompts now survive edits across numeric/string connection IDs, missing-record upserts, and all supported connection dialogs (#500)
- **Agent Prompt text assistance** — the prompt textarea now reuses the shared input attributes to disable browser autocomplete, autocapitalization, autocorrection, and spellcheck (#500)

## [1.4.2] - 2026-08-18

### Added

- **Agent DBA capabilities for DynamoDB/ES/Mongo** — expose DynamoDB, Elasticsearch and MongoDB database administration capabilities to the agent (#496)

### Changed

- **DynamoDB editor migrated to shared ResultPanel** — unified table/tree/JSON result view replaces the DynamoDB-specific implementation (#497)
- **MongoDB editor migrated to shared ResultPanel** — unified table/tree/JSON result view replaces the MongoDB-specific implementation (#495)

### Fixed

- **SSH tunnel port-forward scoped to DynamoDB Local** — tunnel port-forwarding no longer interferes with MongoDB and Elasticsearch connections (#499)
- **MongoDB honors SOCKS5 proxy** — capability client factory now respects the `socks5Proxy` setting (#494)
- **AI system prompt input persisted** — the system prompt textarea no longer loses its input (#493)

### Documentation

- **Fix broken star history chart** — correct the broken star history chart in the README (#498).

## [1.4.1] - 2026-08-11

### Added

- **Three-layer user-configurable system prompt** — build agent system prompts from layered, user-editable components (#492)
- **MCP NoSQL discovery workflow** — per-connection discover tool with workflow guidance for agent-driven NoSQL access (#491)
- **MCP dockit tools guidance** — guide agents to use DocKit tools for NoSQL queries (#490)
- **MCP MongoDB/DynamoDB tools** — expose MongoDB and DynamoDB tools to agents with actionable error messages (#489)

### Fixed

- **Restore Data Studio auto-scroll** — the answer panel auto-scrolls to the latest message when a new answer arrives (#487)
- **Copy schema includes defaults** — copying schema now includes default values, and copy works from the action list (#486)
- **Index selector no longer auto-filled** — executing a query no longer auto-selects the index in the selector (#485)

## [1.4.0] - 2026-08-04

### Added

- **SSH tunnel TLS preservation + SOCKS5/HTTP-proxy transport** — SSH-tunneled HTTPS connections (e.g. AWS OpenSearch VPC domains) now keep the real hostname for TLS SNI/certificate validation while routing TCP through the tunnel; supports SOCKS5 and HTTP CONNECT proxy transport, multi-hop chains, system-proxy detection, and expose-to-LAN (#474)
- **MCP bridge with unified capability types** — MCP integration with unified capability registry for agent tools (#471)
- **MCP permission model + unified policy enforcement** — configurable permission policies and enforcement across MCP tools (#473)
- **Schema view tabs** — view index/collection settings and aliases via tabs in the schema dialog (#482)
- **LLM model picker improvements** — search filter for model selection, added OpenCode Zen and Go providers (#481)
- **Console index/collection deselect** — deselect the active index/collection from the console toolbar (#480)

### Fixed

- **Enable SSH tunnel for MongoDB URI auth mode** — SSH tunneling now works when MongoDB is configured via connection URI (#470)
- **Fix test connection with default index** — test connection no longer fails when a default index is selected (#480)

## [1.3.1] - 2026-07-30

### Added

- **Shared ResultPanel** — unified Table/Tree/JSON view component with 3-mode pagination (offset/cursor/client), replacing separate implementations across database engines (#467)
- **View Docs — ES/OS document browser** — paginated document browsing with search, column filters (terms aggregation-based), and cursor-based navigation for Elasticsearch and OpenSearch indices (#464)
- **Docs browser cell context menu** — right-click any cell to filter by value, exclude value, copy value, or view JSON (#467)
- **Docs browser column header context menu** — right-click column header to open the column filter popover (#467)

### Changed

- **Merged search bar and toolbar** — single compact row with search input, Execute button, and Clear Filters; bottom border separates from result panel (#467)

### Fixed

- **Fix view docs index selection sync** — ensure index selection is properly synchronized between toolbar and docs browser (#466)
- **Fix schema dialog Monaco integration** — resolve Monaco editor initialization in schema dialog (#466)
- **Fix docs pagination layout** — correct pagination button alignment and spacing (#466)
- **Fix data studio context manage issues** — resolve context management errors in data studio views
- **Fix `_id` wildcard query crash on ES 9.x** — remove `_id` wildcard from `__all__` search mode to prevent `search_phase_execution_exception: all shards failed` (#467)

## [1.3.0] - 2026-07-21

### Added

- **SSH tunneling with shared profiles** — connect to databases through SSH tunnels with configurable profiles, supporting key-based and password authentication, multi-hop configurations, and profile management (#463)
- **Requesty as an AI provider** — add Requesty to the supported LLM provider list alongside OpenAI, Anthropic, and DeepSeek (#462)

## [1.2.0] - 2026-06-30

### Changed

- **Migrate agent engine to external `data-studio-agent` crate** — extract 12+ inline modules (chat formatters, loop runner, compact, conversation, provider adapter, token counter, tool executor, model registry, etc.) into a reusable Rust crate, reducing the codebase by ~4,100 lines (#460)
  - Agent loop, LLM formatting (OpenAI, Anthropic), provider routing, token budgeting, conversation management, and tool execution now live in the external crate
  - Thin `agent_adapters.rs` layer bridges the crate back to Dockit's capability system, session store, and HTTP client
  - Simplifies maintenance and enables reuse across projects

### Fixed

- Fix agent context awareness: restore assistant role branch in `build_llm_messages` and inject synthetic tool results for missing tool calls to prevent HTTP 400 errors during multi-tool turns (#460)
- Fix system prompt priority chain: instruct LLM to prefer attached sources, then explicit source names, then `list_connections` as last resort (#460)
- Fix `useDataStudioChatAgent` context provider — use `sessionSource.databaseType` (frozen snapshot, always correct) instead of `attachedSource.databaseType` (can be wrong after migration) (#460)

### Documentation

- Restructure README for better scannability: convert prose paragraphs to bullet-point format, add prominent download badge buttons, add English/Chinese language toggle links, reduce oversized QR codes (#459).

## [1.1.1] - 2026-06-05

### Added

- Move session metadata from localStorage to agent.sqlite (#458)
- Migrate query history from .store.dat to agent.sqlite (#457)

### Fixed

- Reset autoCompact to true, remove dead useChatStore, and clean up redundant chatSettings key (#456)
- Comprehensive review and sync of all EN/ZH translations (#454)

## [1.1.0] - 2026-06-04

### Added

- AI Data Studio: multi-provider agent backend with chat-based data exploration (OpenAI, DeepSeek, OpenRouter, Ollama, LM Studio) (#431)
- Multi-source agent architecture with per-source permissions and connection-aware tool routing (#437)
- Native MongoDB support in Data Studio agent with 6 tools (find, aggregate, insert, update, delete, list collections) (#438)
- Agent context compaction, permission modes (Ask/Auto), and chat UX hardening (#440)
- LLM multi-provider refactor: ChatFormatter abstraction, Anthropic streaming, proxy mode selector, error classification, ES alias tools (#444)
- AI improvements for sidebar and data studio: keyboard navigation, searchable select, resizable chat panel, accessibility (#449)
- MongoDB: connection management with SCRAM and URI authentication modes (#415)
- MongoDB: comprehensive query editor with Monaco syntax highlighting, autocomplete, and validation (#422)
- MongoDB: query execution backend with shell syntax parser (#429)
- MongoDB: bulkWrite support and persistent query results per tab (#430)
- MongoDB: Manage View for collection-level infrastructure browsing (#432)
- MongoDB: Manage View enhancements and bug fixes (#443)
- MongoDB: document browser with full CRUD operations (insert, edit, clone, delete) (#441)
- MongoDB: Export & Import in JSON, CSV, and JSONL formats (#448)
- MongoDB: query history metadata with star/bookmark favorites (#447)
- DynamoDB: table lifecycle management Phase 1 — create, delete, truncate tables (#419)
- DynamoDB: table lifecycle Phase 2 — billing mode, TTL, PITR, streams, danger zone (#420)
- EasySearch as a new connection type (Elasticsearch 7.10 fork) (#428)
- OpenSearch split from Elasticsearch as a separate connection type (#425)
- Unified capability registry migrating all legacy datasource functions (#450)
- Inline source management UI for Data Studio with connection chips and add-source dropdown (#433)
- Agent loop improvements and chat panel scroll-to-bottom behavior (#453)

### Fixed

- GSI warm throughput validation and cleanup (#445)
- Destructive agent operations now always require confirmation; target source shown on card
- MongoDB PR #422 review feedback: 17 issues resolved including validation, i18n, circular dependencies (#427)
- README database icons rendering (GitHub compatibility)

### Changed

- Refactored data studio source management to inline chips and dropdown UI (#433)
- Unified capability registry replacing legacy per-source datasource functions (#450)

## [1.0.1] - 2026-05-11

### Added

- Add comprehensive keyboard navigation support for accessibility (#417)

### Fixed

- Fix snippet insertion for query language commands (#416)
- Fix incorrect documentation URLs (#413)

## [1.0.0] - 2026-05-07

### Added

- Add ES|QL query completion support for Elasticsearch (#401)
- Add query language registry with SQL/PPL/EQL support (#402)
- Add body completion for index and component templates (#403)
- Add column sorting for indices and templates tables in Manage panel (#406)

### Fixed

- Fix PartiQL validation and import for new DynamoDB tables (#400)
- Fix missing docPath for API documentation shortcuts (#395)

## [0.9.10] - 2026-04-29

### Fixed

- Field type snippets now only suggested at value positions inside properties/fields blocks (#394)
- Enhance indices sorting, filtering and toggle UX in autocomplete (#393)
- Persist connection version after connecting (#392)
- Fix Ctrl+D doc shortcut not working for all ES APIs (#391)
- Fix scroll issue in fixed-height containers on macOS Monterey (#390)

## [0.9.9] - 2026-04-28

### Added

- Add SSO and AssumeRole authentication for DynamoDB connections (#378)
- Add unified searchable select component across the codebase (#388)
- Add AWS profile and environment variable authentication for DynamoDB (#377)
- Add credential-based connection model for DynamoDB multi-table workflows (#375)
- Improve connection floating button UX with speed-dial pattern (#369)

### Fixed

- Improve search DSL auto-completion accuracy and coverage (#389)
- Fix console queries not executing after navigating to Import/Export tab (#387)

### Security

- Resolve rustls-webpki security vulnerabilities (#379)

## [0.9.8] - 2026-04-22

### Added

- Add keyboard navigation and empty state CTA to history view for improved accessibility (#368)

## [0.9.7] - 2026-04-20

### Added

- Add ability to clone an existing connection from the connection list (#365)
- Add query parameter value autocomplete in the editor (#364)
- Support creating a new index/table during import (#361)

## [0.9.6] - 2026-04-14

### Fixed

- Fix update install failing immediately by re-fetching a fresh update manifest before downloading to avoid expired signed URLs

## [0.9.5] - 2026-04-14

### Fixed

- Fix update install failing immediately on click due to relaunch error propagation
- Extend update relaunch timeout from 5s to 30s to accommodate slower platforms (macOS notarization, Windows installer)

### Changed

- Gate CI checks on push to master in addition to pull requests
- Gate release publish on all platform builds succeeding to prevent partial releases

## [0.9.4] - 2026-04-14

### Added

- Add sort and filter to connections list with ascending/descending direction toggle (#360)
- Add progress bar with percentage indicator during update download and install (#360)

### Fixed

- Fix keyboard shortcuts not working on Windows (#359)

### Changed

- Gate release pipeline on version bump to prevent spurious CI runs

## [0.9.3] - 2026-04-08

### Fixed

- Fix keyboard shortcuts not working on Windows (#356)

### Changed

- Modernize release pipeline and updater mechanism (#354)

## [0.9.2] - 2026-04-04

### Added

- Enable shortcut dialog to allow user view all available shortcuts (#351)

### Fixed

- Fix Windows about menu (#350)
- Fix the latest.json collect issues
- Fix auto updater required json file not upload issue (#346)

### Security

- Security upgrade lodash from 4.17.23 to 4.18.1 (#353)

## [0.9.1] - 2026-03-28

### Added

- Add API Key authentication for Elasticsearch connections (#343)

### Fixed

- Auto completion issue fix (#345)

## [0.9.0] - 2026-03-20

### Added

- Implement query history (#328)
- Add PartiQL document formatting provider (#327)
- Enable DynamoDB Local support via optional endpoint URL (#326)

### Changed

- Migrate UI from Naive UI to shadcn-vue + UnoCSS (#323)
- Migrate update mechanism to official Tauri updater plugin (#341)

### Fixed

- Post migration issues (#338)
- Fix loadHttpClient not pass required credentials (#310)

### Security

- Security upgrade markdown-it from 14.1.0 to 14.1.1 (#322)

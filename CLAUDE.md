# Project Architecture

Apple Tools MCP is a Model Context Protocol server for Apple Mail, iMessages, Calendar, and Contacts on macOS. It reads directly from macOS system databases and `.emlx` files, generates local vector embeddings using `all-MiniLM-L6-v2` (384-dim), and stores them in a LanceDB index at `~/.apple-tools-mcp/vector-index/`. The server communicates over stdio transport and exposes 42 tools: 24 read/search/admin tools plus the 18 write tools. There are no Apple Reminders tools.

A long-lived **indexer daemon** (`--mode=indexer` / `apple-tools-indexer`) owns `~/.apple-tools-mcp/indexer.lock` and refreshes the vector index on an interval from `~/.apple-tools-mcp/config.json` (env `INDEX_INTERVAL_MS` overrides; default 5 minutes, clamped to 15s–6h). MCP stdio clients stay short-lived, exit on stdin close, and index locally only when no daemon holds the lock.

## Core Modules

### index.js -- MCP Server, Indexer Daemon, and Tool Dispatcher

Entry point and process lifecycle manager. Default mode is MCP stdio: registers all 40 MCP tools, routes tool calls, and **exits on stdin close**. `--mode=indexer` (or the `apple-tools-indexer` bin) skips MCP stdio, holds `indexer.lock` for the process lifetime, and runs startup index + background refresh. MCP instances that lose the lock skip background indexing and search the shared index; if the lock is free they index locally (stdio happy path). The HTTP transport never takes the lock (`mcpIndexingStartup(..., { httpMode })` returns `http-server`) and refuses `rebuild_index`, so it can't hold the lock while the daemon restarts after an install. Each finished `indexAll` pass, and a clean `rebuildIndex` of all three sources (`isFullIndexPass`; a source whose read was skipped adds a `phase: "read"` error, so it is not clean), writes `lastIndexPassTime` to `index-meta.json`; replies from index-backed tools (`INDEX_BACKED_TOOLS` in index.js) start with `staleIndexNote` (lib/indexGate.js) when that is older than 3 intervals (floor 15 min), so a stopped daemon is visible over HTTP. The note's cause comes from `readIndexerLockHolder` (lib/indexerLock.js, read only, only once stale): a live holder with a heartbeat under 5 min is still refreshing, an older heartbeat may be stuck, no live holder may be down. Index-backed tools (`mail_*`, `messages_*`, `calendar_search`) return a "still indexing" message until the first index cycle completes (`sessionIndexComplete` flag) **while this process owns the lock**. `calendar_date` and `calendar_free_time` query live Calendar.sqlitedb and do not wait. Contains `smartSearch()` which auto-detects data sources from query intent and searches them in parallel, then groups results into 1-hour time buckets via `synthesizeResults()`.

### indexer.js -- Data Ingestion and Vector Storage

Loads the embedding model, manages the LanceDB vector database (three tables: `emails`, `messages`, `calendar`), and handles all data extraction from macOS sources. Email indexing parses `.emlx` files from `~/Library/Mail` with manual RFC822 header parsing. Message indexing queries `~/Library/Messages/chat.db` and handles `NSAttributedString` binary BLOBs. Calendar indexing reads from `~/Library/Group Containers/group.com.apple.calendar/Calendar.sqlitedb` and converts Mac Absolute Time (epoch 2001-01-01). Supports incremental indexing via `-mtime` filtering.

### search.js -- Vector Search and Result Formatting

Maintains its own LanceDB connection. Implements agentic RAG: query expansion (synonym variants), pronoun resolution, negation parsing (`NOT`/`-`/`without`), natural language date extraction via `chrono-node`, and reciprocal rank fusion (RRF, k=60) to merge multi-variant results. Caches embeddings (TTL=5min, max=100) and results (TTL=5min, max=50). Tracks session query context for conversational continuity. Calendar formatters print event titles, locations and notes through `lib/urlQuery.js` `hideMeetingSecrets`: `stripUrlQueries` drops each URL's query string and fragment (`?pwd=`), and `maskPasscodes` hides the value after a passcode / password / pwd / PIN / host key / access code label (plain or full-width colon, `is`; `PIN is` only before a value with a digit) to the end of its line and the passcode in a one-tap dial string, so meeting passcodes never leave in a calendar reply. `audit_index` (lib/audit.js) prints calendar titles the same way. A bare `,,N#` dial group is the meeting or conference ID and stays.

### contacts.js -- AddressBook Contact Resolution

Reads from `~/Library/Application Support/AddressBook/Sources/*/AddressBook-v22.abcddb` via SQLite. Maintains in-memory lookup maps (`emailToContact`, `phoneToContact`, `nameToContact`) with 5-minute TTL cache.

### lib/shell.js -- Secure Subprocess Wrappers

All shell execution uses `spawnSync` with `shell: false`. Provides `safeSqlite3()`, `safeOsascript()`, `safeMdfind()`, `safeFind()` -- never interpolates strings into a shell command.

### lib/validators.js -- Security and Input Validation

Centralizes injection prevention: path traversal checks, AppleScript/SQL escaping, LanceDB ID allowlisting, a ReDoS-safe regex helper (`safeMatch`), and an iterative HTML tag stripper (no regex).

### lib/audit.js -- Index Integrity Auditor

Compares the vector index against all three source databases with 0% tolerance. Reports missing items, orphaned entries, and duplicates.

### lib/config.js -- Config File and Interval Clamp

Loads `~/.apple-tools-mcp/config.json` (missing/invalid JSON is non-fatal). Resolves the index refresh interval with precedence env `INDEX_INTERVAL_MS` > file `indexInterval` / `indexIntervalMs` > 5-minute default. Accepts human durations (`30s`, `1m`, `1h`) and clamps to 15 seconds–6 hours, logging the effective interval.

### lib/indexMaintenance.js -- Long-run indexer upkeep

`createIndexedIdCache` keeps the indexed ID sets (email `filePath` + `messageId` in one query, message `id`) in memory between passes and re-reads a table only when its LanceDB `version()` moves; `noteAdded` folds this process's own `add()` in when the version moved by exactly one commit, otherwise drops the entry. `createDuplicatePathTracker` remembers email copies skipped as duplicate Message-IDs (IMAP copies in another folder) so they are not parsed every pass, and forgets paths that leave the lookback window. Each email pass also stats the cached paths: when any indexed file is gone (Mail renamed its mailbox UUID folders on a move to a new Mac, a `.partial.emlx` finished downloading, a message moved mailbox), `reconcileStaleEmailRows` in `indexer.js` re-paths the row to the unindexed live file with the same Message-ID (keeping its embedding), removes rows with no live copy, and indexes that pass from the full scan. It skips the whole step when the Mail folder is unreadable or the scan finds no `.emlx`, so lost Full Disk Access never empties the index. `npm run smoke:mail-read` (read-only) checks every `mail_search` hit is readable by `mail_read`. `optimizeIndexTables` / `isIndexOptimizeDue` compact the tables and prune versions older than an hour, once a day after a pass that wrote something (`lastIndexOptimizeTime` in `index-meta.json`); failures are logged, never thrown. LanceDB cache caps (64 MB index, 256 MB metadata; `APPLE_TOOLS_LANCE_*_CACHE_MB`) live in `lib/lancedbTables.js` (`createLanceSession`).

### lib/processMode.js -- Indexer vs MCP stdio

Detects `--mode=indexer` / `--mode indexer` / `apple-tools-indexer` bin so the same `index.js` can run as a daemon or as a short-lived MCP client.

### lib/indexerLock.js -- indexer.lock

Acquire/release/heartbeat for `~/.apple-tools-mcp/indexer.lock`. Never steals from a live PID (even if the timestamp is old). Dead-PID takeover uses a `wx` mutex beside the lock (`indexer.lock.takeover`), re-reads, unlinks only if contents are still the expected dead lock, then `wx`-creates — never renames the live path. A crash-orphaned `.takeover` file is not stolen with compare-then-unlink; waiters `wx` a fence named by the dead PID. Empty or unparsable mutex/lock bytes are unknown (no fence, no steal), so a peer cannot sneak past an in-flight `wx` or heartbeat truncate. MCP local-fallback starts the same lock heartbeat as the daemon.

### lib/orphanWorker.js -- Orphaned index worker reaping

The indexer daemon keeps the write bridge in its parent and indexes in one forked worker (`--mode=indexer --indexer-worker`). A worker whose daemon died abruptly with its event loop blocked keeps `indexer.lock`, and launchd does not kill it: on a job's death launchd signals the rest of the process group but never escalates to SIGKILL. Before each worker start the daemon stops the lock holder only if its parent is PID 1, it runs as this user and its command line has both worker flags: SIGTERM, then SIGKILL after 5 s once the same checks pass again. Nothing else that holds the lock is touched, and the worker never serves writes.

### lib/indexerRuntime.js -- Daemon vs stdio control flow

Stdin-exit policy, overlapping-cycle skip, lock retention across daemon cycles, MCP local-fallback startup, and daemon lock retry.

### lib/messageContact.js -- Messages contact matching and reply recipients

Pure helpers (lookups injected) used by `messages_search`, `messages_recent`, and `messages_conversation`. `createMessageContactMatcher` matches a `contact` argument against a row's `sender` / `chatIdentifier`: raw substring as before, phone input by normalized digits, email exactly, and a name by **exact** Contacts full name / first name / nickname (`resolveByExactName`) expanded to that contact's phones and emails — never fuzzy, so a short name cannot pull in other people's threads. From-me rows match through the 1:1 chat's handle, so a thread includes my replies. `describeMessagePeer` names who a from-me row went to (`Dad (+1…)` or `group chat "Name"`); search and recent output print it as a `To:` line, so "did I reply?" can be answered from a flat list.

### lib/mailFind.js -- Exact mail lookup (Envelope Index)

`mail_find`, bulk `mail_trash` and `mail_unjunk` read Mail's own `~/Library/Mail/V<n>/MailData/Envelope Index` with `sqlite3 -readonly` (Full Disk Access; Mail stays the only writer). Filters are exact (subject prefix/contains with escaped LIKE, sender, sender display name contains (`addresses.comment`, which Mail stores decoded), recipient, sole recipient, from-me = any address seen as a sender in a Sent mailbox, Message-IDs, mailbox kind, dates) and every copy of a message is its own row. A message's AppleScript `id` is its Envelope Index ROWID, so bulk `mail_trash` addresses each copy as `messages of <its mailbox> whose id is N` (~2s on a 60k INBOX) instead of `atmFindMessage`'s 30-38s scan, re-checks the Message-ID before moving, and stops starting new moves after `MAIL_BULK_TRASH_BUDGET_SEC` so the call answers inside the MCP deadline.

### lib/mailLinks.js -- Links in one message (mail_links)

`mail_links` takes the Envelope Index id from `mail_find`, finds that message's `.emlx` or `.partial.emlx` under its mailbox (`<account>/<mailbox>.mbox/<store>/Data/<digits of id/1000, reversed>/Messages/`), and returns each http(s) link with its visible text. It decodes MIME itself (multipart, quoted-printable, base64, charset) because `mail_read` strips HTML and reads the raw file, which loses link targets and breaks quoted-printable URLs. Anchors are scanned with indexOf, not regex, and output is capped at `MAIL_LINKS_MAX`. Read-only; same Full Disk Access as `mail_find`. Inside Edge Meetings to Notion uses it to read EdgeBase magic-link emails.

### lib/writeTools.js -- Write tool surface (2.0.0)

Defines the 18 write tools (`mail_send_reconcile`, `mail_send`, `mail_draft`, `mail_reply`, `mail_forward`, `mail_mark`, `mail_archive`, `mail_trash`, `mail_unjunk`, `messages_send`, `calendar_list_calendars`, `calendar_add`, `calendar_edit`, `calendar_remove`, `calendar_rsvp`, `contacts_add`, `contacts_edit`, `contacts_remove`), maps them to handlers, and dispatches each call local-or-daemon. `index.js` spreads these definitions into `ListTools` and routes matching calls before the read-tool switch, so writes never wait on the index gate.

### lib/writeGuards.js -- Confirm / dry-run policy

The safety contract shared by every write: `dry_run` previews and never executes; deletes and multi-recipient sends require `confirm`; recipients, ids, bodies, and subjects are validated rather than guessed; success and failure lines name the action and target, and `scrubValues()` keeps caller-supplied bodies out of error text. Planned / dry_run / confirm-blocked results use `plannedWriteResult()` (`ok: false`, `planned: true`, `delivered: false`) so MCP `isError` cannot be read as delivered.

### lib/noDashes.js -- No dashes in anything sent as the owner

`withoutDashes(tool, args)` rewrites the subject, body or text of `mail_send`, `mail_draft`, `mail_reply`, `mail_forward` and `messages_send` (em and en dashes and similar characters to commas, "to" between numbers, a spaced hyphen to a comma; HTML dash entities too when `body_format` is html). `executeWriteToolLocally` calls it once, before the idempotency claim, the mail fence and the handler, so every path (stdio, HTTP, the write bridge) sends the rewritten text and Sent verification looks for it; the result message gets `dashNote(count)`. Hyphens inside words, line-start bullets and the `-- ` signature line stay.

### lib/appleScript.js -- Script literals, strict dates, TCC classification

Builds escaped AppleScript literals (`asString`/`asInteger`/`dateCall`), parses writes-only strict local datetimes (no natural language), and classifies osascript failures as `tcc` / `not_found` / `app_unavailable` / `unknown`.

### lib/mailWrite.js, messagesWrite.js, calendarWrite.js, contactsWrite.js -- Write implementations

One module per data source. Each exports pure `build*Script()` builders (unit-tested without macOS) plus the tool functions. Mail addresses messages by RFC822 Message-ID (resolvable from an `.emlx` `file_path`); `mail_send` / `mail_draft` (plain and html) `make new outgoing message` without AppleScript `content`/`html content` (Ventura+ FB11734014 cite-wraps those setters; Mail `mailto` does not return an outgoing message on Mini/MacBook, -2753) and fill the body via the Mini Probe 3 path: exact subject title on the compose window, first `AXWebArea` from System Events `entire contents` of that window, `set focused of` that element to true, prove focus by re-reading `AXFocusedUIElement` (role `AXWebArea` plus matching position and size), then Cmd-A + clipboard paste. Do not deliver with Mail `content` / `html content`, with `set value`, or with `AXUIElementSetAttributeValue` (2.1.4 `atmAxHitFill` returned OK on an empty AXValue, so paste never ran). Do not `click at` body coordinates (Probe 3: the click can hit another Space or app). `atmTopElemBits` / `atmTopElemExactTitle` must wrap `value of attribute "AXTitle"` inside `tell application "System Events"` (2.1.4 Mini osacompile **-2741** on the bare read). Window find is exact title (`windows` name, with the top-level UI-element exact-title fallback). The body walk is `entire contents` of that one window, not a process-wide tree walk. Apple events are `with timeout`; hung osascript is SIGKILL'd. If the write-bridge daemon cannot drive System Events, return `unsupported: true` so stdio falls back in-process. Fail-closed: BODY_FOCUS_FAILED if the window or AXWebArea is missing; BODY_FOCUS_UNPROVEN if focus proof mismatches (draft deleted, nothing sent); BODY_PASTE_MISDIRECTED when To/Cc/Bcc + subject checks fail. The body needle runs only when the focused element is the proven body, so a To: `U+FFFC` chip is not a false misdirect. `mail_reply` / `mail_forward` open a **visible** window (`with opening window`) and prepend the intro with the same Probe 3 paste path (`replaceBody` false: Command-Up then paste, never Cmd-A, never AppleScript `content` — Mail 16 / macOS 26 leaves `set content` empty, which shipped blank replies). Fail-closed on paste/focus failure (draft deleted, nothing sent). A real `mail_send` / `mail_reply` / `mail_forward` is not success until Sent or Outbox verify hits (AppleScript `send` returning is not enough), and not success when the Sent `.emlx` has no text (`mail_send`) or lacks the pasted note (reply, forward) (`sentCopyVerdict`; an unreadable copy is unknown, not empty). The old clipboard text is restored only after `send`; after a hang the tool verifies the same way (In-Reply-To or exact `Re:` + original subject for reply; intended recipient plus exact Fwd: subject or original Message-ID in a forwarded body for forward — never the original itself or an unrelated Fwd: that only shares a To; **To + subject**, and Message-ID when available, for compose — never subject alone) and returns success if Mail already delivered or the message is still in Outbox — `ETIMEDOUT` / `-1712` is a find/reply/open/send timeout (including before send), never `MAIL_TCC_GUIDANCE`; only `-1743` / `-10004` / deny text is a hard Mail deny; clients must Sent-check before retrying a timed-out send. Planned / `dry_run` / confirm-blocked writes return `ok: false` + `planned: true` so MCP `isError` cannot be mistaken for delivered. Messages verifies a `chat_id` against `chat.db` before sending and counts participants to detect group chats; Calendar addresses events by iCal UID and builds RRULEs from an allowlisted grammar; non-recurring `calendar_add` **must** create via EventKit (`via: EventKit` + `eventkit_id` from the in-memory saved event — writeOnly cannot re-query) and does not fall back to Calendar.app; the write-bridge daemon keeps an EventKit session that caches the `EKEvent` so `calendar_edit` / `calendar_remove` can save/remove without `eventWithIdentifier`; ETIMEDOUT is `timeout` not TCC; Contacts addresses people by Contacts.app person id and never writes the AddressBook database directly.

### lib/eventKitSession.js -- writeOnly EventKit object cache

Long-lived `osascript -l JavaScript` worker owned by the indexer write bridge. writeOnly EventKit can create and read ids off the saved `EKEvent` but cannot `eventWithIdentifier` afterwards; the worker caches that object so edit/remove call `saveEvent` / `removeEvent` in the same process.

### lib/writeBridge.js + lib/writeRouting.js -- TCC attribution

macOS attributes Apple events to the process *responsible* for the sender, which for a stdio server is the host app rather than node. A host that cannot hold Contacts/Calendars access therefore blocks those writes regardless of node's Full Disk Access. The launchd-started indexer daemon does not have that problem, so it listens on a 0600 unix socket (`~/.apple-tools-mcp/writer.sock`) and performs writes for stdio clients; `writeRouting.js` holds the pure local-vs-daemon policy, the fallback-to-local rule, and the TCC advice text. The daemon logs one timestamped line per bridged write (`loggedBridgeHandler`: tool, ok / failed / planned, duration, reason class from `classifyWriteFailure` — never addresses, subjects, or bodies). When the daemon declines a write (`unsupported`) and the local fallback also fails, the caller gets the daemon's reason (it holds the grants), with the local failure class appended; the HTTP/stdio log says "declined (reason)" rather than "unavailable (no response)".

Reads and writes hit different gates and must not be conflated. Contacts and Calendar **reads** are sqlite against `AddressBook-v22.abcddb` / `Calendar.sqlitedb` and need only Full Disk Access, so an `EPERM` there is an FDA/attribution problem. **Writes** go through Mail.app, Messages.app, Contacts.app (`CNContactStore`), and Calendar.app (EventKit). Contacts and Calendar writes are also gated by the AddressBook and calendars privacy classes. Claude.app ships with neither `com.apple.security.personal-information.addressbook` nor `…​.calendars` (verified by codesign; only location and photos-library are present), so Contacts and Calendar CRUD under Claude Desktop are host limitations. The ship gate is the Node host with FDA, reached from any client through the bridge. Mail / Messages / Contacts / Calendar / System Events **writes** are granted by Allowing **node** in System Settings → Privacy & Security → **Automation** (Apple Events to Mail.app / Messages.app / Contacts.app / Calendar.app / System Events) while the LaunchAgent owns node — not by adding node via + in the Contacts or Calendars privacy lists (those panes often have no Add button). Contacts or Calendar being allowed does not grant Mail. `apple-tools-mcp permissions` is the one-shot first-install/upgrade probe for those grants, including System Events process / GUI scripting (not a soft `get name`) for the compose body-fill path. A sticky Don't Allow for node → System Events reports missing and exits non-zero until Automation → System Events is on and `permissions` is re-run. `mail_send` `dry_run` never talks to Mail; a hang on real compose is TCC / Automation denied, not “app not available”. `scripts/smoke-writes.js` proves Contacts, Calendar, a live Mail compose (`make new outgoing message`), and a live Messages account lookup. `--apply` fails closed if any of those four Automation grants is missing.

## Common Commands

- **Start server**: `npm start`
- **Indexer daemon**: `npm run indexer` (or `node index.js --mode=indexer`)
- **Run all tests**: `npm test`
- **Unit tests**: `npm run test:unit`
- **Integration tests**: `RUN_E2E_TESTS=1 npm run test:integration` (the periodic-indexing end-to-end case; skipped without the variable)
- **Coverage**: `npm run test:coverage`
- **Indexing tests**: `npm run test:idx`
- **Security tests**: `npm run test:security`
- **Rebuild index**: `npm run build-index` (indexes all email history by default; set `APPLE_TOOLS_INDEX_DAYS_BACK=30` to cap the lookback window)
- **Audit index**: `npm run audit`
- **Try a change like a user**: `scripts/try-apple-tools <checkout> --scenario all --compare` (real server over stdio, made up data, live stores fenced off; `docs/shared-test-tool.md`). Never try a changed server by hand on the real home.

## Terminology

- **MCP** -- Model Context Protocol; the communication standard this server implements (stdio transport)
- **LanceDB** -- Local columnar vector database used for embedding storage and similarity search
- **all-MiniLM-L6-v2** -- The HuggingFace sentence-transformer model used for local embedding generation (384 dimensions)
- **RRF (Reciprocal Rank Fusion)** -- Algorithm that merges result sets from multiple query variants using rank positions (k=60)
- **Mac Absolute Time** -- Apple's timestamp format with epoch at 2001-01-01 (offset 978307200 seconds from Unix epoch)
- **`.emlx`** -- Apple Mail's proprietary email file format; each file contains one message with RFC822 headers
- **NSAttributedString** -- Apple binary format found in Messages `chat.db` BLOBs; requires multiple extraction strategies
- **Smart Search** -- Meta-tool that auto-detects which data sources to query based on natural language intent
- **Query Context** -- Session-level state tracking the last query, person, and source for conversational continuity (5-min expiry)
- **Embedding Cache** -- In-memory TTL cache avoiding redundant vector computations for repeated/similar queries

## Common Patterns

- **File naming**: Source files use `camelCase.js`; test files use `kebab-case.test.js`
- **Function naming**: `camelCase` with semantic prefixes -- `get*` (data retrieval), `format*` (output formatting), `search*` (vector search), `validate*` (input validation), `escape*` (injection prevention), `safe*` (secure shell wrappers), `index*` (indexing operations)
- **Constants**: `SCREAMING_SNAKE_CASE`; millisecond values suffixed with `_MS`
- **MCP tool names**: `snake_case` (e.g., `mail_search`, `calendar_free_time`, `person_search`)
- **Write tool pattern**: validate args -> `planWrite()` (dry_run / confirm gate) -> build escaped script -> `runAppleScript()` -> message naming ids and recipients, never bodies
- **Exports**: Named exports only, never default exports
- **Branching**: Changes use a branch and pull request into `main`
- **CI/CD**: GitHub Release `published` triggers npm Trusted Publishing through OIDC after the macOS unit/security test gate. Privacy scanning covers full Git history on push/PR and package contents before publish. A Test and Publish run can fail after 15 minutes with no step run because GitHub had no free macOS runner (annotation `not acquired by Runner`): read the annotation, then rerun the failed job (`gh run rerun <run> --failed`); it can take more than one try. Stop rerunning once a newer release exists: `prepublishOnly` (`scripts/check-publish-order.js`) refuses a version that npm or a newer `v*` tag is already past, so an older release can't move npm `latest` back.
- **Security pattern**: All subprocess execution goes through `lib/shell.js` wrappers with `shell: false`; all user input goes through `lib/validators.js`
- **Test graceful skipping**: Tests use `describe.skipIf(!condition)` to skip when macOS data sources are unavailable
- **Daemon mode changes**: `tests/unit/indexer-bridge-isolation.test.js` is the production-entrypoint regression (disposable HOME, stalled or blocked index worker, `dry_run` mail preview only, never a send). Run it before the first exact-head gate whenever you split or rename a daemon mode; keep it passing and extend it rather than replacing it.
- **Caching pattern**: In-memory `Map`-based caches with TTL expiry and max-entry limits throughout `search.js` and `contacts.js`

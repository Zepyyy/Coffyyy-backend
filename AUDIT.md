# Coffyyy backend audit

27 December 2026 · `master` at `05704614213f70c10c0f19fe3b221ead7fec937f` · Read-only review of the application. All paths and line numbers refer to that revision.

**Fix sync failures first.** A valid snapshot one byte over 100 KiB failed. Some previously accepted snapshots now fail to load. Reordering two valid IDs can produce a false conflict. The documented production start command also failed.

**Measure database distance before redesigning sync.** A 600-brew save took 21.9 ms locally, including 10.7 ms in eight sequential database calls. Adding a 20 ms delay per call raised the median to 233.2 ms. New workspace creation spent about a quarter second hashing a random password. Existing users skip that step.

**Cleanup is smaller than the correctness work.** Estimated 39 low-risk and 37 medium-risk net lines, plus 57 lines of README template. No unconditional test passes established. Several tests miss the behavior in their names. Keep the old snapshot readers.

[Resolution](#resolution) · [Wait times](#where-time-goes) · [Ranked improvements](#ranked-improvements) · [History](#history-of-waiting) · [Bugs](#bugs-and-operational-risks) · [Catalog](#review-catalog) · [Line counts](#cleanup-ledger) · [Coverage](#coverage-and-reproduction)

## Resolution

Fixed on 27-28 December 2026. Everything below this section describes the original revision and its line numbers.

Same requests against both builds, medians in ms. The delayed columns add 20 ms to each SQL command. 25 samples locally, 10 delayed, fewer for enable.

| Request | SQL before → after | Local before → after | Delayed before → after |
| --- | ---: | ---: | ---: |
| Enable workspace | 3 → 6 | 258.6 → 7.4 | 321 → 129 |
| Session status | 3 → 1 | 6.3 → 4.4 | 67 → 25 |
| PUT 600 brews | 8 → 2 | 25.0 → 22.6 | 188 → 64 |
| PUT 600, equivalent retry | 8 → 3 | 27.6 → 21.9 | 189 → 82 |
| PUT, stale conflict | 8 → 3 | 24.1 → 18.0 | 187 → 80 |
| GET 600 brews, gzip | 3 → 2 | 9.0 → 10.4 | 70 → 50 |
| GET 600, matching ETag | 3 → 2 | 8.7 → 4.3 | 70 → 45 |

Only enrollment beats 10×, and only when the database is close. It now runs in one transaction, which costs three more commands. Compression makes an uncached local GET slightly slower in exchange for a smaller download.

**Not done, needs production access**

- Database placement and pool waits. Set `LOG_TIMINGS=true` to measure.
- Whether the edge already compresses or overrides `Cache-Control`.
- Whether stored snapshots exist that return "Stored snapshot needs repair".
- Actual grants on `User`. No browser-role rule was added; the role behind `DATABASE_URL` must be confirmed first.

**Added after the audit**

- Bounded snapshot backups with a restore script (ADR 0004).
- Daily purge of expired sessions.
- Rejections name the collection and row.

**Left as is**

- Every authenticated read still writes the idle expiry. Coalescing would change the expiry policy.
- Rate limits are per replica.

## Where time goes

The checkout contains the NestJS backend. There are no production traces, client request sequences or frontend render measurements here. Figures below come from synthetic requests to the compiled app and a real disposable PostgreSQL instance. They cannot establish how often a user waits or what fraction of a deployed session is slow.

### Snapshot traffic

Times in milliseconds. **Driver** is the median sum of elapsed `pg.Client.query` calls per request, including transaction control, driver work and scheduling. HTTP time runs through reading the full response. The two medians need not add to other component medians.

| Request | SQL calls | Local p50 | Local p95 | Driver p50 | With 20 ms added per SQL call, p50 / p95 | Delayed driver p50 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Session status | 3 | 7.07 | 10.71 | 3.19 | 74.03 / 74.65 | 67.36 |
| GET empty | 3 | 7.01 | 9.56 | 3.12 | — | — |
| GET 60 brews | 3 | 6.14 | 8.19 | 2.63 | — | — |
| GET 600 brews | 3 | 8.43 | 9.70 | 3.37 | 85.18 / 86.22 | 70.11 |
| GET 600, matching ETag, 304 | 3 | 8.09 | 11.28 | 3.25 | — | — |
| PUT empty, current version | 8 | 11.31 | 17.35 | 6.19 | — | — |
| PUT 60, current version | 8 | 11.56 | 17.10 | 6.19 | — | — |
| PUT 600, current version | 8 | 21.91 | 27.52 | 10.71 | 233.17 / 239.75 | 195.68 |
| PUT 600, equivalent stale retry | 8 | 23.23 | 26.77 | 8.72 | 236.81 / 249.76 | 189.13 |
| PUT 599 against 600, stale conflict | 8 | 21.32 | 24.98 | 8.56 | 236.69 / 243.55 | 190.28 |

The 600-brew GET and PUT returned 89,384 bytes. A matching ETag eliminated the response body but still reached the database three times. Express determines freshness after creating the response. The local p95s give no reason to prioritize tuning tiny reads.

- **GET** reads the session, writes last-seen and idle expiry, then reads the user's snapshot. Even read-only traffic writes. See `src/auth/session-lifecycle.ts:41–67` and `src/workspace/workspace.service.ts:21–30`.
- **PUT** adds a second session read for CSRF, then BEGIN, a full snapshot read used only to establish existence, a version-conditional UPDATE, another snapshot read and COMMIT or ROLLBACK. The first three commands precede controller validation. See `src/auth/auth.guard.ts:24–52`, `src/auth/request-protection.ts:34–51` and `src/workspace/workspace.service.ts:33–79`.
- **An equivalent stale retry** validates the incoming document, normalizes the latest stored document twice and sorts both documents for comparison. The stale read must observe the winner of a concurrent write. Reusing the initial read would break that guarantee.
- **Illustrative client flow** with session status, logged-in CSRF refresh, GET and PUT in sequence incurs 17 database calls, four client round trips and potentially a CORS preflight. At 20 ms per call the database delay alone contributes 340 ms. Verify the actual client sequence first.

### Auth and infrastructure

| Request | SQL calls | Local p50 / p95, ms | Driver p50, ms | Observation |
| --- | ---: | ---: | ---: | --- |
| Health | 1 | 3.08 / 4.51 | 0.42 | Public probe calls SELECT 1 |
| CSRF without session | 0 | 2.42 / 2.97 | 0 | Local generation |
| CSRF with session | 3 | 7.89 / 10.73 | 4.37 | Validation, expiry touch, token update |
| Enable workspace | 3 | 267.74 / 290.31 | 7.64 | Async bcrypt cost 12 alone had a 247.21 ms median |
| Pair existing workspace | 2 | 6.56 / 8.55 | 2.40 | Code lookup and session insert |
| Rotate code | 4 | 8.33 / 15.59 | 4.38 | Auth plus one upsert |
| Logout or revoke all | 6 each | — | — | Single traces only. Each updateMany added BEGIN and COMMIT |

The enable and pair samples are small. Their p95s are sample maxima. One enable and one pair exercise very different paths. Investigating bcrypt will not improve routine reads or saves.

## Ranked improvements

Ranked by plausible recurring time saved, then one-off benefit. Win estimates depend on frequency and network placement. Risk rates the proposed change. Rows overlap and cannot be summed.

| Rank | Win | Risk | Change and evidence | How to verify |
| ---: | --- | --- | --- | --- |
| 1 | High if remote | Medium | **Check app to database placement and pool waits.** At 20 ms versus 2 ms per exchange the modeled eight-call save sheds 144 ms. The delayed save measured 10.6× the local time. No evidence the live system has that delay. | Trace request, pool checkout, query and transaction elapsed time by region and payload size. Check cold starts separately. Move only if measured distance dominates. |
| 2 | High on writes | Medium | **Reduce the successful save to one conditional UPDATE returning persisted data and version.** With the same guard, eight commands could become four if the success path needs no explicit transaction. Four fewer waits save about 80 ms at 20 ms each. First, project only ID on the existence check if keeping it. | Trace emitted SQL. On no match fetch current state and distinguish missing workspace, equivalent retry and conflict. Test concurrent writers, lost replies, delete races, stripped fields and old rows. Preserve the version predicate. |
| 3 | High on slow links | Medium | **Measure response compression and unchanged reads.** No local Content-Encoding. Offline gzip cut a repetitive 89,384-byte envelope to 1,976 bytes and a varied 81,546-byte one to 22,173. At 1 Mbit/s the latter saves about 475 ms of ideal download time. Check edge compression first. | Limit compression to suitable snapshot responses. An early version check must stay authenticated and scoped to workspace, schema and representation. Test account switching and stale validators. An extra query can make changed reads slower. |
| 4 | Medium to high | High | **Consolidate session work.** Conditional validation and expiry update with a narrow return could save one call per GET. Combining inspection or validation with the mutation checks could save a second only if freshness is preserved. Ten hits per touch window could mean 10× fewer writes if the idle-expiry policy permits coalescing. | Race revoke, rotation, expiry and logout against reads and writes. Preserve CSRF checks, owner binding and both expiry bounds. Compare concurrent requests on one session with many sessions. |
| 5 | High once | High | **Retire the unused password requirement through a schema change.** No current login reader found. `src/auth/workspace-enrollment.ts:30–43` still awaits bcrypt before any insert. For a 10× improvement from 267.74 ms the whole replacement must finish within 26.77 ms. | Confirm external consumers, rollback and old login assumptions first. `prisma/schema.prisma:10–20` requires a password and unique username. Keep credential protections. Measure atomic enrollment after migration. |
| 6 | Medium if repeated | Low | **Avoid redundant browser round trips.** Enable and pair already return CSRF tokens. Check whether clients immediately refresh. The local OPTIONS response lacked explicit Access-Control-Max-Age. A bounded preflight TTL can save one client round trip on cache misses. | Check browser waterfall and edge headers. Preserve allowed origin, credential and header rules. Verify response ordering during token refresh. |
| 7 | Low overall | Medium | **Compare retries by exact ID.** For 600 independently copied brews in reverse row and key order, recursive sorting took 2.454 ms versus 0.284 ms with a scratch ID map and deep value comparison, **8.65× for comparison alone**. Late mismatch took 2.213 versus 0.299 ms. | Restrict to validated snapshots. Test all four collections, exact Unicode IDs, keys, nested array order including pours, and extra fields. See `src/workspace/snapshot.ts:197–235`. |
| 8 | Low | Low | **Normalize the winning snapshot once** at `workspace.service.ts:57–67`. One extra fromStored cost 1.005 ms on the large fixture. Reuse each ID Set at `snapshot.ts:247–254`. | Preserve Ajv stripping and input immutability. Full validation cost 1.043 ms. Ajv already compiles once. No separate Set speedup established. |

**10× verdict.** The controlled delay experiment established sensitivity to latency. Only the highly repetitive fixture exceeded 10× in compressed bytes (45.2× versus 3.68× with varied data). Compression CPU medians were 0.34 and 1.25 ms respectively. The enrollment and session-write opportunities are conditional. No production endpoint speedup was demonstrated.

**Capacity checks.** Measure distinct rate-limit keys, expired session growth, database pool queueing and health-probe timeouts. `src/auth/workspace-enrollment.ts:23,75–91` never evicts inactive keys. `prisma/schema.prisma:23–38` indexes expiry, but no session purge runs here. Probe calls share the adapter with user traffic (`src/app.service.ts:38–52`, `src/prisma/prisma.service.ts:7–12`). No saturation or outage inferred.

## History of waiting

All 61 commits reachable from local and remote branch tips and tags, including nine merges, from `42575c2` to `0570461`. No historical latency telemetry found. The following counts come from the code at each revision. Illustrative durations assume 10 ms per sequential operation and exclude transaction control, CPU, payload, locks and retries.

| 2026 | Evidence | What changed |
| --- | --- | --- |
| Jun 21–24 | `fc6cde4`, `05fdef4`, `76879da` | Unbounded Bean, Brew and Machine lists later became owner-scoped and were retired. Removing startup connect shifted potential connection cost to the first database call. |
| Jul 1–17 | `4519e74`, `fed0d5e`, `b15b80c`, `f90fbaa` · historical `src/auth/auth.service.ts:49–57,84–118,149–163` | Synchronous password comparison and local JWT verification gave way to cookie sessions. The guard added two serial DB operations per protected request and a third for mutations or inspection. Async password hashing survived on enable. |
| Jul 17 | `73e2b17` · `src/import/import.service.ts:18–98` | A new import checked and recorded its run, looked up and wrote each bean and machine, then inserted each brew. 10 beans, 2 machines and 100 brews meant 126 operations or roughly 1.26 s. Retired. |
| Jul 21–22 | `ce9d733`, `f6bf6a5` | Auth responses gained CSRF tokens. Refresh for an existing session began validating, touching and updating the token, three calls today. |
| Jul 24 | `aa09d97`, `eb45640`, `a8d35e5`, `a7bbbc0` · `src/sync/sync.service.ts:297–365,407–485,547–564` | Batching saved HTTP trips but each fresh accepted bean still required deduplication, revision, entity check, insert, change log and receipt. 100 creates meant 600 operations or about 6 s if the transaction completed. Retired. |
| Jul 24 | `de74c4e`, `8ed9329`, `2c052c9`, `a7bbbc0` | Cursor safety added two checks per page. For 1,000 accepted changes in pages of 100, ten requests cost 60 DB operations including auth. A midnight purge filtered by creation time without a matching index. Both retired. |
| Jul 31 | `782aafb`, `553c82e`, `5065860` | AppModule unregistered CRUD, import, feeds and purge before physical removal. Permanent codes and whole-document JSONB replaced per-row sync. Operation count stopped growing with entity count. Bytes and CPU still grow. See ADR 0002. |
| Jul 31 | `782aafb` → `5a074d3` → `5065860` · historical `workspace.service.ts:35–53` then `:66–103` | The original check followed by an ID-only update could lose a concurrent change. The fix retained the pre-read, added a conditional update and reread. Successful workspace operations rose from two to three, stale from one to three. Recursive key sorting followed. Keep the race fix. |
| Jul 31–Aug 28 | `80b1b9c`, `8808c25`, `55eba9f`, `026bcd0` | If-Match and CORS changed. Service extraction preserved query counts. Cross-origin PUT may add preflight. |
| Oct 3 | `d01bb4b`, `1c38d91` | Health added SELECT 1. Dropping already dormant relational tables saved no active queries. Ajv introduced a clone on each validation. |
| Oct 24–Nov 21 | `4a8be4b`, `d24d0d4`, `c347b56` | v1 machine and brew conversion, recipes, v3 pours and schedule checks added in-memory work. Old rows upgrade repeatedly until a successful PUT. No additional queries. |

## Bugs and operational risks

Impact below concerns the fault. The cleanup ledger separately rates change risk. HTTP observations used the local compiled app with valid session and CSRF credentials where required.

### Reproduced

| Impact | Location | Evidence and next check |
| --- | --- | --- |
| High | `package.json:16`, `tsconfig.build.json:1–4`, `README.md:58–75` | After client generation and a successful build, start:prod ran `node dist/main` and failed with MODULE_NOT_FOUND. Output was `dist/src/main.js`. Smoke-test the actual production command from a clean install. Document the ignored Prisma client generation step. Deployment may use another command. |
| High | `src/main.ts:6`, `src/workspace/workspace.controller.ts:14–21` | A valid JSON body padded with legal trailing whitespace to 102,400 bytes saved. At 102,401 bytes it returned 413 before the controller. Full replacements can stop syncing as history grows. Define a bounded size policy across client, proxy and API, test both sides and surface the error without retry loops. |
| High, conditional | `src/workspace/snapshot.ts:67–95,140–147,191–195`, `workspace.service.ts:21–30` | `782aafb` accepted a v1 bean with just a localId. A stored v1 snapshot with that bean and empty machines and brews failed current validation with “Invalid name” and GET returned 500. Check for affected records before designing a lossless repair. Never overwrite unreadable data with empty arrays. |
| High, conditional | `prisma/migrations/20260731190000_remove_legacy_sync/migration.sql:8–31` | Replayed earlier SQL, inserted a soft-deleted and an active same-name bean for one owner, then reproduced PostgreSQL 23505 rebuilding Bean_name_userId_key. July 22 partial indexes allowed that state. Machine has the same risk by inspection. The October drop comes too late. Preflight affected upgrades and plan recovery without rewriting applied migrations. Empty DB replay passed with the expected roles. |
| Medium | `src/workspace/workspace.service.ts:34–50`, `docs/openapi.json:402–410` | Blank, `0x1` and `2e0` If-Match values advanced versions 0, 1 and 2. A 22-digit value returned 500. Missing header already fails. Validate decimal syntax and the supported database integer range before persistence. |
| Medium | `src/workspace/snapshot.ts:197–235,247–254` | IDs `é` and `e\u0301` are distinct in a Set but tie under localeCompare. Reversing two such brews on an equivalent stale retry gave 409. Independently reproduced with recipes. Use exact string identity and preserve nested ordering. |
| Medium | `src/auth/auth.controller.ts:88–100`, `workspace-enrollment.ts:46–57,93–95`, `cookies.ts:63–73`, `request-protection.ts:19–31` | Numeric pairing code returned 500. Malformed percent encoding in a session cookie returned 500 on public CSRF refresh. Validate actual request types and parse cookies defensively. Keep generic invalid-credential responses. |
| Medium | `src/app.controller.spec.ts:8–19`, `src/app.service.ts:18`, `test/app.e2e-spec.ts:10–23`, `src/main.ts:19–20,47` | Unit harness lacked PrismaService. Bare E2E app expected 200 at / and got 401 from the global guard. Actual bootstrap served Swagger HTML at both /api and /api/, while the static contract promises a greeting. Decide the root contract, exercise real bootstrap and keep the guard. |
| Medium | `src/main.ts:48–57` | Installed CORS middleware ignores cacheControl, pragma and expires. CSRF and snapshot responses lacked Cache-Control locally. Define route-specific cache behavior and test actual response headers, including through the edge. |
| Low | `.prettierignore:1`, `package.json:10–12` | The blanket ignore makes the normal format command ineffective. Prettier file-info reported both source and E2E input ignored. OpenAPI explicitly overrides the ignore path. |

### Source-confirmed defects and conditional risks

- **High · Enrollment consistency.** `src/auth/workspace-enrollment.ts:30–43,65–73` issues three independently committed statements. Failure after owner or session creation can strand a workspace. Test injected failures and make creation atomic. A lost response after commit still needs a recovery policy. Preserve the owner-scoped manual review rule.
- **Medium · Misleading failure handling.** `src/auth/auth.guard.ts:45–51` translates unexpected database failures to 401. A valid user may be told to sign in again during an outage. `src/app.service.ts:38–51` sends raw database error messages to public health callers. Distinguish outage from invalid session and return safe health detail. Actual message content depends on the driver.
- **Medium · Session lifetime and refresh.** `src/auth/session-lifecycle.ts:14–15,57–81`, `auth.controller.ts:25,45,63–68,101–106` and `cookies.ts:21–26` slide server expiry toward 90 days but set a 30-day browser session cookie only on enable or pair. GET did not renew it. Clarify intended reconnect behavior. Concurrent CSRF refreshes can leave a stale cookie if responses arrive out of write order. Race not observed in live traffic.
- **Medium · Counter lifetime.** `src/auth/workspace-enrollment.ts:23,75–91` resets only revisited keys. Distinct expired keys stay for process lifetime and counters are per replica. Bound expired entries without discarding live limits.
- **Medium · Operator evidence.** `docs/duplicate-workspace-audit.md:15–22` calls all unrevoked sessions active, including expired ones. Compare both expiry dates as in `session-lifecycle.ts:49–54`. Recipe counts are missing. Retain the supplied owner list and read-only workflow.
- **Conditional · Database prerequisites.** Migrations `20260716231000_secure_session_tables:5–14` and `20260722140000_sync_foundation:75–84` assume roles anon and authenticated. A fresh standalone database needs those roles or a documented alternative. The tracked SQL does not establish equivalent browser-role restrictions for User. Check actual deployment grants before drawing any access conclusion.
- **Clarify validation scope.** `snapshot.schema.ts:46,129–147,196–198` describes ranges, per-method fields and timestamps mostly in prose. `snapshot.ts:158–185` uses Date.parse on brew dates and accepts arbitrary strings for recipe createdAt. An espresso starterPours flag is explicitly tested. Confirm intended rules before tightening validation on stored data.

### Contract drift

| Consumer | Disagreement |
| --- | --- |
| README, domain docs and Bruno | `README.md:40–45`, `CONTEXT.md:15` and `Bruno/Coffyyy/Workspace/Get workspace snapshot.yml:37` describe v2. `Update workspace snapshot.yml:19,47,63,68,83,115,147,179,194` uses v1 and its success example shows version 0. With valid auth the outdated request gets 409. Current schema is v3 per `src/workspace/snapshot.schema.ts:37` and ADR 0003. The committed Bruno environment lacks baseUrl and the mutation requests lack explicit CSRF headers. Local overrides unknown. |
| Static OpenAPI | `docs/openapi.json:5,26–30,109,152,393–399,543–563` misstates CSRF and requires sub/sessionId instead of the returned authenticated, workspaceId and expiry fields. Authenticated reads use a session. Mutations need matching cookie and header, with a stored digest check for protected routes. Fix the contract without exposing session IDs. Unknown code returned 401 vs documented 404 at 185. Rotate returned 201 vs 200 at 252. Missing owner maps to 400 in the service vs 404 at 312 and 368, if reached after the guard. |
| Runtime Swagger | `src/main.ts:12–44`, `scripts/openapi.ts:5–8`, `src/workspace/openapi.spec.ts:5–12`. The built Swagger document had only SyncRequestDto in schemas. Snapshot PUT lacked a body and If-Match parameter and listed only 200. The script updates five snapshot components in a separate static document. The passing drift spec covers those components only. Compare full route contracts in CI. |

## Review catalog

These are ways to find suspect code. Authorship cannot be inferred. For each match the second reviewer looked for a caller, invariant or behavior that justified keeping it.

| Pattern | Example from the web | Test applied here |
| --- | --- | --- |
| Tests unable to detect a regression | [Sikkema’s review of generated tests](https://www.albertsikkema.com/ai/development/testing/2026/06/08/your-ai-tests-are-probably-lying-to-you.html) describes mock echoes and status-conditional assertions. | Identify the failing behavior each assertion could catch. Check fixture cardinality and fixed mock replies. |
| Empty wrapper | [Code Humanizer’s examples](https://github.com/LeonardNJU/code-humanizer) include forwarding all arguments without changing the result. | Check decorators, dependency injection, serialization and error translation before inlining. |
| Narrating comments | [Cursor’s review checklist](https://github.com/cursor/plugins/blob/main/cursor-team-kit/skills/deslop/SKILL.md) and [the comment examples](https://github.com/LeonardNJU/code-humanizer) flag prose that just describes the next statement. | Retain constraints, ordering rationale and migration decisions. |
| Invented compatibility | [KickstartAI’s example](https://kickstart.ai/news/agentic-engineering-best-practices-coding-agents-avoid-slop-increase-productivity) keeps the former name after a rename. | Trace stored formats, external API consumers, migrations, scripts and history. |
| Impossible fallback | [Builder’s Agent-Native review](https://www.builder.io/blog/de-slop-ai-generated-codebase) describes losing a validated type across layers and checking it again. | Require a dominating check on unchanged data. Database races and untrusted input count as reachable. |
| Copied logic and drift | [The Code Humanizer case study](https://github.com/LeonardNJU/code-humanizer) found a helper copied into 20 scripts, with three variants gaining a fallback. | Compare behavior, inputs and exceptions. Charge new helpers, imports and test coupling. |

### Tests worth repairing

No entire suite or test qualified as literally unable to fail. The following specific regressions could escape.

| File and lines | Blind spot | Better assertion |
| --- | --- | --- |
| `src/workspace/workspace.service.spec.ts:6–56,157–173` | Reversing three singleton lists changes nothing. The retry branch is real. | Use at least two rows in each reordered list. Verify stored order, version, no extra write and a changed-row conflict. `snapshot.spec.ts:446–461` already reorders recipes and keys. |
| `src/workspace/workspace.service.spec.ts:124–140` | A fixed readback and expect.anything() allow the wrong non-null document to be persisted. The callback mock cannot establish isolation. | Check the sanitized write payload. Race two real writers with one version. |
| `src/auth/session-lifecycle.spec.ts:19–34`, `request-protection.spec.ts:21–29` | Any string passes for stored hashes, including the returned plaintext. | Compare independently derived expected digests and verify distinct stored and returned values. |
| `src/auth/workspace-enrollment.spec.ts:20–34` | The session mock always returns owner 7 even if passed another owner. | Assert session creation took the looked-up owner. Keep the lookup and no-create checks. |
| `src/auth/auth.controller.spec.ts:11–27` | The existence check can catch missing dependencies but exercises no handler. | Cover CSRF rejection, cookies and response fields. The unused guard stub alone is counted below. |

## Cleanup ledger

Estimates use physical line ranges at the pinned revision. Each original file and line pair was checked for overlap. Old → new includes replacement lines, new helpers and imports. Unchanged one-for-one edits and surrounding blank separators earn no credit. Representative rewrites were formatted in memory. These are review estimates before any patch. Bug repairs may add lines.

| Type and location | Old → new | Net | Risk | Independent challenge and disposition |
| --- | ---: | ---: | --- | --- |
| Unused test setup · `src/auth/auth.controller.spec.ts:3,18`, `src/auth/session-lifecycle.spec.ts:11–12`, `src/workspace/workspace.service.spec.ts:125–128` | 8 → 0 | 8 | Low | Standalone controller harness compiled without guard stub. Neither lifecycle test writes updates. The two queued reads consume both calls before the fallback. Keep real guard and test assertions. |
| Delegation and repeat validation · `src/workspace/workspace.service.ts:57–67,82–84` | 14 → 5 | 9 | Low | One combined change. If latest exists, normalize once, compare directly and return that value and version. Keep line 68 for conflicts. The validation wrapper at 86–97 translates errors and stays. |
| Comparator wrappers · `src/workspace/snapshot.ts:218–229` | 12 → 4 | 8 | Low | Each sort can take the same comparator directly. It uses no instance state. Mark its receiver void. Replacing the whole algorithm supersedes this saving. |
| Repeated type · `src/app.service.ts:38–41` | 4 → 1 | 3 | Low | Refer to the database field of HealthStatus. Preserve the public shape. |
| Constant forwarding · `src/app.service.ts:20–22`, `src/app.controller.ts:11` | 4 → 1 | 3 | Low | Return the greeting in the handler if retained. No credit for deleting the route or tests. |
| Obsolete packages · `package.json:28,31` | 2 → 0 | 2 | Low | JWT and scheduler consumers disappeared in `f90fbaa` and `5065860`. No incoming dependency found. Regenerate the lock separately. |
| Redundant direct dependencies · `package.json:29,44` | 2 → 0 | 2 | Low | mapped-types and eslintrc remain under Swagger and ESLint. Only direct declarations count. Confirm via clean install, build and lint. |
| Narration and generated setup text · `src/auth/auth.controller.ts:139`, `scripts/openapi.ts:1`, `prisma.config.ts:1–2` | 4 → 0 | 4 | Low | Optional. Retain route rationale, schema-generation instructions and migration notes elsewhere. |
| Repeated Nest wiring · `src/auth/auth.module.ts:2,4,12,21`, `src/workspace/workspace.module.ts:2–3,8` | 7 → 0 | 7 | Medium | Root loads AuthModule and global Prisma and config. Isolated AppModule initialized with these imports and exports suppressed in memory, stub Prisma and guard active. Standalone feature-module assembly could change. |
| Public wrapper and impossible second check · `src/auth/request-protection.ts:39–41,53–58,60,67` | 11 → 4 | 7 | Medium | Return the checked header from the public assertion and reuse it. Keep normalization, cookie equality, revocation, stored digest and timing-safe comparison. Only the synchronous duplicate missing-header check is redundant. |
| Three identical digest helpers · `src/auth/request-protection.ts:74–76`, `session-lifecycle.ts:98–100`, `workspace-enrollment.ts:93–95` | 9 → 8 | 1 | Medium | Five-line shared file plus three imports. Little payoff. Preserve independent test oracle and separate bcrypt logic. |
| Shared bean fixture · `src/workspace/workspace.service.spec.ts:8–25`, `src/workspace/snapshot.spec.ts:14–29` | 34 → 19 | 15 | Medium | One 16-line test-only export, two imports and one list binding. Keep objects isolated from mutation and outside production build. Related machine and brew variants differ. |
| Duplicate cookie calls · `src/auth/auth.controller.ts:63–68,101–106`, `src/auth/cookies.ts:34–35` | 14 → 7 | 7 | Medium | Two calls, a four-line destructured parameter limited to the two token fields and a type import. A runtime session may also contain a sync code. Never spread it into cookies or output. |
| **Code, config and tests** | **125 → 49** | **76** | **39 low, 37 medium** | **Zero high-risk deletions credited.** |
| Inert CORS options · `src/main.ts:54–56` | 3 → 0 | 3 extra | Low | Only if dropping the settings. Reserve them for real response policy work. This gives a 79-line ceiling before bug fixes. |
| README template · `README.md:1–22,90–124` | 57 → 0 | 57 separate | Low | Nest branding, donation links, deployment pitch, generic resources and social links. Keep app guidance and license. |

### Keep or give zero line credit

- **Stored data and concurrency.** ADRs 0001–0003, current GET and stale retries require old schema readers, pre-Ajv rejection and SQL history. The initial SELECT preserves a distinct missing-owner response. Any removal belongs to the write redesign. Keep fresh revocation and CSRF checks. Session logout and revoke-all have different scopes.
- **Runtime callers.** Nest binds APP_GUARD, Reflector metadata, controllers and DTOs dynamically. Swagger serializes the browser interceptor. Bruno and frontend type generation consume the static contract. Preserve schema conversion, route handlers, distinct cookie clearing and refresh behavior, and the Ajv clone that protects the caller.
- **Tooling.** Keep platform-express, reflection, RxJS, pg, its types, ts-loader, debug registrations, source-map handling and formatters. Nest, Prisma, ESLint, Swagger, Jest and package scripts supply callers absent from ordinary source imports. `src/prisma/seed.ts` is empty and unregistered.
- **Other apparent duplication.** A new wrapper for the two public CSRF calls costs the saved lines. Binding a single ID Set improves work without shrinking source. Returning a string from createSyncCode changes two callers with no guaranteed saving. Repair the singleton reorder test. No lockfile or generated-artifact savings counted.

## Coverage and reproduction

Three groups covered performance history, a full-file review against the catalog and independent attempts to disprove each finding. The challenger reviewed all 24 cleanup candidates, 14 defect groups, history estimates, benchmark harnesses and logs. Checks included package scripts, TS and Nest configuration, boot order, dependency metadata, generated output, framework loading, routes, decorators, Jest discovery, Swagger, Prisma, SQL, Bruno and the documented frontend handoff. No external consumer or deployment inventory was available.

**Complete tracked inventory.** 96 files at the audited revision. All 95 files other than the dependency lock were read end to end, including every source and test. All 891 lock records were parsed for dependency edges. Physical line counts include an unterminated final line in the Bruno ignore file. Ignored local environment data, dependencies and generated output are outside source coverage.

| Scope | Files | Physical lines |
| --- | ---: | ---: |
| Non-test TypeScript, including scripts and Prisma config | 25 | 1,449 |
| Unit and E2E TypeScript | 9 | 927 |
| Prisma schema, migration lock and 19 SQL migrations | 21 | 420 |
| Bruno collection and environment | 18 | 862 |
| OpenAPI document | 1 | 982 |
| Markdown, including all ADRs and operator instructions | 11 | 377 |
| Other configuration and ignore files | 10 | 381 |
| Dependency lockfile | 1 | 1,842 |
| **Total** | **96** | **7,240** |

Recreate the inventory with `git ls-tree -r --name-only 0570461`. Every file below was covered from its first line to EOF. Numbers in parentheses give file lengths.

- **`Bruno/Coffyyy`** · `.gitignore` (9), `opencollection.yml` (28)
- **`Bruno/Coffyyy/App`** · `Root endpoint.yml` (36), `folder.yml` (5)
- **`Bruno/Coffyyy/Authentication`** · `Create workspace and sync code.yml` (69), `Get CSRF token.yml` (40), `Get current session info.yml` (60), `Logout current session.yml` (52), `Pair with existing workspace.yml` (104), `Revoke all sessions.yml` (52), `Rotate sync code.yml` (58), `folder.yml` (4)
- **`Bruno/Coffyyy/Health`** · `Health check.yml` (47), `folder.yml` (4)
- **`Bruno/Coffyyy/Workspace`** · `Get workspace snapshot.yml` (84), `Update workspace snapshot.yml` (199), `folder.yml` (4)
- **`Bruno/Coffyyy/environments`** · `ENV.yml` (7)
- **`docs`** · `duplicate-workspace-audit.md` (27), `openapi.json` (982)
- **`docs/adr`** · `0001-durable-enrollment-and-snapshot-sync.md` (9), `0002-snapshot-only-storage-and-shared-contract.md` (19), `0003-versioned-snapshot-migrations.md` (21)
- **`docs/agents`** · `domain.md` (51), `issue-tracker.md` (45), `triage-labels.md` (15)
- **`prisma`** · `schema.prisma` (47)
- **`prisma/migrations`** · `20260621144130_init/migration.sql` (81), `20260622161836_typo/migration.sql` (3), `20260622163221_cascade_delete/migration.sql` (11), `20260701094107_user/migration.sql` (31), `20260701095558_default_value_user/migration.sql` (2), `20260716120000_ownership_indexes_import_runs/migration.sql` (27), `20260716123000_import_run_primary_key/migration.sql` (6), `20260716124500_remove_redundant_import_index/migration.sql` (2), `20260716230000_anonymous_sessions_sync_codes/migration.sql` (37), `20260716231000_secure_session_tables/migration.sql` (14), `20260722140000_sync_foundation/migration.sql` (84), `20260722153000_allow_reusing_soft_deleted_bean_names/migration.sql` (6), `20260722160000_allow_reusing_soft_deleted_machine_names/migration.sql` (6), `20260724150000_revision_aware_lww/migration.sql` (3), `20260724170000_unique_change_revisions/migration.sql` (3), `20260731150000_snapshot_sync_rewrite/migration.sql` (8), `20260731170000_permanent_sync_codes/migration.sql` (2), `20260731190000_remove_legacy_sync/migration.sql` (34), `20261003120000_drop_legacy_entity_tables/migration.sql` (10), `migration_lock.toml` (3)
- **`root`** · `.gitignore` (62), `.prettierignore` (1), `.prettierrc` (4), `AGENTS.md` (13), `CLAUDE.md` (3), `CONTEXT.md` (46), `README.md` (128), `biome.json` (136), `bun.lock` (1842), `eslint.config.mjs` (35), `nest-cli.json` (9), `package.json` (98), `prisma.config.ts` (14), `tsconfig.build.json` (4), `tsconfig.json` (23)
- **`scripts`** · `openapi.ts` (8)
- **`src`** · `app.controller.spec.ts` (22), `app.controller.ts` (19), `app.module.ts` (19), `app.service.ts` (53), `main.ts` (60)
- **`src/auth`** · `auth.controller.spec.ts` (28), `auth.controller.ts` (153), `auth.guard.ts` (54), `auth.module.ts` (23), `cookies.ts` (74), `public.decorator.ts` (4), `request-protection.spec.ts` (31), `request-protection.ts` (85), `session-lifecycle.spec.ts` (46), `session-lifecycle.ts` (101), `workspace-enrollment.spec.ts` (42), `workspace-enrollment.ts` (96)
- **`src/auth/dto`** · `sync-request.dto.ts` (6)
- **`src/auth/types`** · `session-user.ts` (10)
- **`src/prisma`** · `prisma.module.ts` (9), `prisma.service.ts` (13), `seed.ts` (0)
- **`src/workspace`** · `openapi.spec.ts` (13), `openapi.ts` (25), `snapshot.schema.ts` (236), `snapshot.spec.ts` (462), `snapshot.ts` (255), `workspace.controller.ts` (22), `workspace.module.ts` (12), `workspace.service.spec.ts` (254), `workspace.service.ts` (98)
- **`test`** · `app.e2e-spec.ts` (29), `jest-e2e.json` (9)

### Measurement procedure

1. Export `git archive 0570461` into an empty directory without the checkout's environment file. Use Bun 1.3.14, Node 24.18.0, Linux x86-64 on a four-core i5-6500. Run `bun install --frozen-lockfile`, `bunx prisma generate` and `bun run build`. Build passed. Run `bun run test --runInBand` (67 passed, one failed) and `bun run test:e2e --runInBand` (one failed). Run `bun run start:prod` to reproduce the entry-point failure.
2. Use an isolated PostgreSQL 18.7 database with anon and authenticated roles. Apply `bunx prisma migrate deploy`. Run the emitted `dist/src/main.js` with logging suppressed and an ephemeral loopback listener. Use the actual guard, controllers, Prisma 7.9.0, pg 8.22.0 and database. Bootstrap with CSRF, enable and pair using synthetic credentials. Keep returned cookies and send the matching CSRF header for mutations. No live records or service used.
3. For each v3 body leave beans, machines and recipes empty. Generate 0, 60 or 600 brews with IDs `brew-0` onward, espresso, weights 18 and 36, grind 12, notes “Morning coffee” and date `2026-07-31T00:00:00.000Z`. Compact bodies measured 68, 8,937 and 89,357 bytes. Advance If-Match after each success. Reuse the previous version for retries, drop one brew for conflict. For a conditional GET send the returned ETag with If-None-Match and allow revalidation.
4. Send serial HTTP requests through Node fetch, reading the entire response before stopping the timer. Time pg query completion and bcrypt separately in process. Run through the same local TCP relay in both cases. In the delayed run hold each driver completion for a 20 ms timer, including BEGIN and COMMIT or ROLLBACK. This adds 160 ms of scheduled delay to PUT. Scheduling and other overhead also changed, so the entire 211 ms median difference cannot be attributed to network time.
5. For session and snapshot requests discard 10 warmups then measure 60 locally, and discard three then measure 25 with delay. Health and CSRF used 40 after five warmups, rotate 15 after five. Enable used five and pair eight without warmups. Percentiles use nearest rank. No parallel load, TLS, browser, WAN or production proxy was modeled.
6. For CPU experiments discard 40 iterations then measure 200. Compare validated-shape fixtures using per-collection ID maps and recursive equality with ordered nested arrays. Reverse rows and keys in an independent copy. Change the final note for the mismatch case. Separately time Node gzip on response-shaped JSON. The varied case used 410 brews, random UUID IDs and notes, distinct dates and varying weights and grinds. Counts differ to stay under the body ceiling. These are isolated experiments, with no replacement code shipped.

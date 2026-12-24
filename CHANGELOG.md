# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.27.5] - 2026-12-24

### Fixed

- **Clean-app verification false alarms in `@popcomputer/web/verify`:** Reads back full DB user rows (preserving nullable columns such as `stripeCustomerId`), expands `DbSnapshotter.restore()` with transitive FK children so `ON DELETE CASCADE`/`SET NULL` never corrupts child tables between trials, classifies `publicWhen`, public `cache.tags`, nullable-FK, and audit-author tables without false cross-tenant canaries, keeps first-visit warm-up state in baseline, handles `-y -> -ies` table plurals, isolates per-trial `CF-Connecting-IP` headers, drains Workers `ExecutionContext.waitUntil`, fixes `isMembershipTable()` false matches on CRM `contacts`, and bootstraps real Better Auth register/verify/login flows automatically.
- **Version sync & Vite entrypoint test:** Synced `FRAMEWORK_VERSION` (`src/version.ts`) and `UPGRADING.md` with `package.json`, and listed `./verify` among non-Worker entrypoints in `tests/vite.test.ts`.

### Added

- **Automatic write-integrity & email-recipient probes in `interrogateApp`:** Seeds sibling Tenant A rows and non-null optional fields to detect multi-row `DELETE`/`PUT`/`PATCH` blast radius, `*Dollars -> *_cents` unit scaling mismatches, dropped scalar fields, partial-`PATCH` field clobbering, and unexpected email recipients with zero hand-written contracts.

## [1.27.4] - 2026-12-24

### Added

- **Auto-seeded verification campaigns, snapshot bridge, and Pillar 10 adaptive interrogator (`@popcomputer/web/verify`):** Adds `seedVerifyWorld`, `createDbSnapshotter`, `runVerifyCampaign`, `createVerifyBridgeHandler`, and zero-config `interrogateApp` (live Effect Schema synthesis + 422 repair, mass-assignment, conservation, boundary fuzzing, CRUD lifecycle chaining, cache coherence, concurrent races, 6-role lattice, secret sentinels, and live workflow execution) with camelCase table resolution, cookie bootstrapping, and `headersFor`/`roleHeadersFor` hooks.

## [1.27.3] - 2026-12-24

### Improved

- **Real-framework conformance in `@popcomputer/web/verify`:** All 12 protocol SUTs in `createProtocolSutHandler` / `serveProtocolSut` now execute real `@popcomputer/web` internals (including real SQLite Drizzle `withinSignInLimits`/`sweepSignInFailures`, real `setupWeb` + `routeBinding` + `guard`, real `pageCache` + `privacy`, real `file(Stream)` + `disposeDatabase`, real `intendedUrl`, real `sessionCookies` + `finishResponse`, and real `workflowSpec` + `executeWorkflowStep`), compare observed state fields against Blood's `expected_state`, and report `real_framework: true`.
- **Multi-initial `exportMachineTable`:** `exportMachineTable` now accepts an array of initial states (emitting `initials`) so persisted multi-entry state tables such as `flashCookieTable` (`['Empty', 'Holding', 'Unreadable']`) verify cleanly.

## [1.27.2] - 2026-12-24

### Fixed

- **Default `pageCache` route eligibility:** Route registration (`src/effect/routing.ts` and `src/effect/route-registry.ts`) now sets `pageCache: true` only for `GET` page routes whose visitors are not restricted to `signed-in`, preventing non-GET routes, JSON routes, and `RequireAuthLayer`-protected pages from being marked `pageCache: true` in `web.toJson()` or invoking `allowDefaultPageCache(c)`.

### Added

- **`@popcomputer/web/verify` adapter entrypoint:** Exports `exportMachineTable`, `createLinearRecorder`, `createProtocolSutHandler`, `serveProtocolSut`, `serveWorkflowSut`, and `serveVerifyHandler` for connecting `@popcomputer/web` applications and framework internals to `popweb-verify`.

## [1.27.1] - 2026-12-24

### Fixed

- **SSR dev flash of unstyled HTML (FOUC) and HMR stylesheet handoff:** `reloadWorkerModules()` in `@popcomputer/web/vite` now automatically discovers client entry and transitively imported stylesheets from Vite's module graph and injects render-blocking `<link rel="stylesheet" href="...?direct" data-popweb-dev-style="...">` tags into `X-Popweb-Render: server` HTML responses before first paint (opt out with `reloadWorkerModules({ ssrStyles: false })`).
- `vite.hmrHead(server, { styles })`, `vite.style(path, server)`, and `vite.styleLinks(paths, server)` link compiled `?direct` dev stylesheets without `data-popweb-asset` deploy-reload triggers, and `vite.hmrHead()` installs an idempotent `MutationObserver` that removes each initial `<link>` as soon as Vite injects its matching HMR `<style data-vite-dev-id>` element so live CSS edits and deletions never leave stale cascade rules behind.

### Added

- **`manifestAssets(manifest, entry?, options?)`:** Walks Vite's `manifest.json` (`entry.css`, transitive `imports` CSS, and optional `extraEntries` for code-split pages) and returns `{ scripts, styles, modulePreloads }` that spread directly into `createTemplate(...)`, preventing production FOUC when CSS splits across shared or page chunks.
- **`createTemplate` `modulePreloads` and `(ctx, page)` dynamic callback:** `TemplateOptions` now accepts `modulePreloads`, and dynamic `createTemplate((ctx, page) => ...)` callbacks receive the `PageObject` as their second argument.

## [1.27.0] - 2026-12-23

### Added

- **Dynamic platform runtime ABI (`@popcomputer/web/runtime-abi`) and `popweb-build-runtime` CLI:** Adds the runtime ABI manifest, slice builder, and Vite plugin (`@popcomputer/web/vite`) for building and loading versioned runtime slices alongside host apps.
- **`routes.readOnly()`:** Read-only route builders with compile-time DB mutation exclusion, runtime DB proxy enforcement, and `dbAccess` metadata exported in `web.toJson()`.
- **Blood-audited safety, capability boundaries, and structural route policies:** Tightens commit-boundary and lifetime invariants, database/cache/background-task capability boundaries, structural route policy checks, and corresponding Oxlint boundary rules (`src/lint/boundaries.ts`).
- **Mutant × Test kill matrix in `popweb-mutate`:** Adds `--matrix`, `--tests <path>`, `--json <path>`, `"popweb-mutate": { "shared": [...] }` config support, and `POPWEB_MUTATE_ROOT`, reporting per-file and per-`<testcase>` kills, zero-kill tests, unique kills, and test subsumption alongside mutation scores.

## [1.26.0] - 2026-12-23

This release carries 1.25.0 and 1.25.1 (never published to npm) along with the new `@popcomputer/web/audit` CLI and analyzers, composable Oxlint presets with per-file burndown ratchets, the `POPCOMPUTER_OBSERVER.logObserved` Effect logger bridge, and compatibility, cache, flash, and security fixes.

### Added

- `@popcomputer/web/audit` entrypoint and `popweb-audit` CLI (`effect`, `ui-class-patterns`, `ui-css`, `errors-replay`, `tool-tokens`, `secret-drift`, `ratchet`) for Effect service-composition auditing, UI class/CSS/token auditing, blind-labelled error-grouping replay, MCP tool token-cost measurement, env/secret drift checking, and Oxlint burndown ratchets.
- Composable Oxlint preset entrypoints (`@popcomputer/web/lint/anti-slop`, `@popcomputer/web/lint/test-slop`, `@popcomputer/web/lint/effect-strict`, `@popcomputer/web/lint/ui-craft`) plus `antiSlopLint`, `testSlopLint`, `effectStrictLint`, `uiCraftLint`, `composeLint`, and per-file burndown ratchet helpers (`ratcheted`, `withRatchet`, `loadRatchetBaseline`, `writeRatchetBaseline`, `compareRatchetBaseline`) in `@popcomputer/web/lint`.
- Optional `POPCOMPUTER_OBSERVER.logObserved` Effect `Logger` bridge (`PopcomputerLogLevel`, `PopcomputerLogObservedEvent`), installed automatically across routes, jobs, scheduled triggers, queues, and workflows when bound, plus `testObserver().logs()` in `@popcomputer/web/testing`.

### Fixed

- Dropped `S.optional` inside `Schema.Record` in `ErrorResponse` headers (`S.Record(S.String, S.String)`), fixing module-load crashes on `effect >= 4.0.7` across `@popcomputer/web/schema`, `/endpoint`, `/fuzz`, and `/testing` (#6).
- `cacheInvalidate` and `cacheInvalidatePrefix` now wait for an active transaction to commit via `afterCommit` (dropping on rollback), `cacheInvalidatePrefix` preserves internal `popweb:tag:` and `popweb:gone:` metadata keys, and `version: true` schema hashing safely handles `BigInt` literals, custom filter refinements, and circular `Schema.suspend` ASTs.
- `openFlash` and `web` middleware now treat `Sec-Purpose: prefetch` and `prefetch;prerender` as speculative prefetches (leaving flash data for the real visit), honor `testClock()` when expiring flash data, and include the `until` timestamp in `withinBudget`'s 3,800-byte cookie budget check.
- `wantsJson` now matches `Accept` and `Content-Type` headers case-insensitively.

### Security

- `verifyOrigin` / `originRefusal` now require a non-empty non-browser scheme and non-empty credentials in `Authorization`, so empty, whitespace-only, or tokenless headers (e.g. `""`, `"   "`, `"Bearer"`) still undergo origin verification.
- Auth redirect sanitization (`isLocalPath`) now rejects percent-encoded leading slashes and backslashes (`/%2f`, `/%5c`).

## [1.25.1] - 2026-12-20

### Added

- `setupWeb` `disposeDatabase` option and automatic `Symbol.asyncDispose` teardown for request-scoped databases (draining active streams and background tasks before disposal, and releasing databases on job teardown and preparation failure).
- `setupWeb` `cacheQueryAllowlist` option wired into `pageCache`, plus ignoring `__pop_` and `__Host-pop_` cookies in the page cache.
- `EndpointSpec.bodyLimit` option for JSON endpoints, enforced by `endpointAction`.
- `sweepSignInFailuresWithOptions({ maxBatches })` for bounded, batched deletion of expired sign-in rate-limit rows (5,000 rows per batch, default 20 batches / 100,000 rows, using index-friendly Postgres `LIKE` and SQLite prefix bounds).

### Fixed

- Rejected null bytes (`\0`) in route binding string parameters and string form validators (`trimmed`, `nullableString`, etc.).

## [1.25.0] - 2026-12-20

### Added

- Per-job error isolation (`AggregateError` aggregation + optional `timeoutMs`) and shared tick layer preparation across named `routes.scheduled` entries sharing a cron expression.
- `cacheQueryAllowlist` option on `pageCache` to prevent Workers Cache cardinality bloat on unallowlisted query strings.

## [1.24.1] - 2026-12-19

### Fixed

- Server rendering fallback responses (`X-Popweb-Render: fallback`) are no longer stored in the default page cache or marked shareable by a route's `cache` option (`ssr-fallback` privacy reason), so a transient SSR error never caches an empty client shell.
- Cached server-rendered pages strip `Server-Timing` on storage so cache hits (`X-Popweb-Cache: HIT`) keep `X-Popweb-Render: server` without reporting stale miss render timings.
- Tightened `no-browser-globals-in-render`: reports browser globals read inside synchronous render hooks (`useMemo`, lazy `useState`, `useReducer` init), inside JSX expression containers (`<Host container={document} />`), in default parameter initializers or renamed destructuring keys, and under unrelated or inverted `typeof` checks; allows early-return `if (typeof window === 'undefined') return ...` guards.

## [1.24.0] - 2026-12-19

### Added

- Server rendering. `setupWeb`'s `ssr`, made by `serverRenderer({ resolve, title, wrap })` from the new `@popcomputer/web/react-server` entrypoint, draws a page's HTML on its first load through Inertia 3's own server rendering, and the browser hydrates it. A page guests reach is drawn on the server; one only signed-in visitors reach (`RequireAuthLayer`) is drawn in the browser; a route's new `ssr` option changes either. `createTemplate` writes the HTML inside the root element, marked `data-server-rendered`, with the page's `<Head>` tags, and still writes the page object with `serializePage`. A page that throws while the server draws it is reported to the error observer (operation `ssr`) and answered for the browser to draw, never as a failed request; `brokenPromises` names it. Every page document carries `X-Popweb-Render` (`server`, `client` or `fallback`, `RENDER_MODE_HEADER`), and one the server drew `Server-Timing: ssr;dur=…`. Without `ssr`, nothing changes. See [Server rendering](docs/server-rendering.md).
- `web.toJson()`: each route's `ssr`, and `serverRendering: true` when the application has an `ssr`.
- `readDocument(response)` in `@popcomputer/web/testing`: a first load's render mode, component, server HTML and the text a crawler reads.
- The lint rule `no-browser-globals-in-render`: a page or component that reads `window`, `document`, `localStorage`, `sessionStorage`, `navigator` or `matchMedia` at its module's top level or in a component's or hook's body, which fails on the server.
- `@inertiajs/react`, `react` and `react-dom` are optional peer dependencies, needed only by `@popcomputer/web/react-server`.

## [1.23.0] - 2026-12-15

### Added

- Optional `POPCOMPUTER_OBSERVER.errorObserved` and `eventTracked` hooks (`PopcomputerErrorObservedEvent`, `PopcomputerProductEventObserved`). `observeEffectErrorEvent` and `observeOrLog` bridge defects, 5xx errors, `database`/`configuration`/`service`/`internal` structured errors, unhandled background/workflow failures, and `reportEffectError` calls to `errorObserved` with bounded stacks (`<= 8 KiB`), sanitized metadata, and recursion protection, while skipping routine 4xx client errors.
- `defineEvents` and `event` in `@popcomputer/web/effect` (`DeclaredEvents`, `EventDefinition`), `setupWeb`'s `events` option, and `WebEventJson` in `web.toJson().events`, stripping `sensitive(...)` and `Redacted` fields before dispatching to `eventTracked`.
- `testEvents()` (`TestEvents`) and extended `testObserver()` (`errors()`, `events()`) in `@popcomputer/web/testing`, plus [Product events](docs/events.md).

## [1.22.0] - 2026-12-12

### Added

- A declared email can carry HTML: `mail(schema, compose)`'s `compose` may give `html` beside `subject` and `text`, which the send passes to the mail binding, and `testMailbox()` keeps it as `html` on each sent email. A kind without it sends as before. `docs/mail.md`'s new HTML section says what the application escapes.

## [1.19.0] - 2026-12-10

This release lets an application declare more of itself, and corrects the sign-up the documentation shows. An application can now declare the email it sends, the AI tasks it runs, its persisted workflows, its named schedules and the hosts each secret may be sent to, and `web.toJson()` exports all of it. The package's own code asks no application to change. An application with password sign-up has a change to make all the same: its `createAuth` is a copy of `docs/auth.md`'s, which let whoever registered someone else's address first keep the account, and Security below says what to change. `UPGRADING.md`'s "From 1.18 to 1.19" lists what to look at.

### Added

- `secret(schema, { hosts })` in `@popcomputer/web/env` names the hosts a secret may be sent to, and `setupWeb`'s `outbound: { hosts }` the hosts the Worker may fetch without one. `validateEnvHosts` checks each: an exact DNS hostname (`'api.stripe.com'`) or a single-label wildcard (`'*.stripe.com'`), never a scheme, a port, a path, an IP literal, a single-label suffix (`*.com`), or a local, internal or platform domain. `secret` also takes `{ description, allowQueryParam, allowBody }` and `variable` takes `{ description }`, and `web.toJson()` exports each with `outbound.hosts`. Inside a hosted isolate that carries `POPCOMPUTER_OBSERVER`, `setupWeb` and `env.config` accept a proxy handle matching `PROXY_HANDLE_PATTERN` in place of a host-bound secret's plaintext; `checkEnv` outside an isolate stays strict unless it is given `{ acceptProxyHandles: true }`.
- `web.toJson()` (`WebJson` format `1`) exporting declared `framework` version, `env`, `paths`, `pages`, `shared`, `flash`, `mail`, `ai`, Drizzle SQLite/Postgres `tables` (with `ownedBy` and Better Auth `role`), `queues`, named `schedules`, `auth`, reserved `workflows`, and `routes` (with `id`, `access`, JSON Schemas, `sensitiveFields`, and endpoint `contract`).
- `defineMail`, `mail`, and `MAIL_KIND_HEADER` for declared outbound emails (`MailSendError` 503 boundary), plus `defineAi`, `task`, and `AiBinding` for declared AI tasks (`AiTaskError` 503 boundary).
- `sensitive(schema)` in `@popcomputer/web/schema` (automatically applied to `password(...)` and `currentPassword`, and counting any `S.Redacted` or `S.RedactedFromValue` field), propagating across schema wrappers, records and rest signatures, and stripping sensitive fields before optional `POPCOMPUTER_OBSERVER` hooks (`formCommitted`, `mailSent`, `aiCompleted`, whose `output` is stripped by the task's `gives`).
- `formCommitted` is emitted only for a request whose method is not GET, HEAD or OPTIONS, whose action answered success without leaving through `redirectNow`, and only when the bindings carry an observer: without one a form's input is neither kept nor encoded. Its payload is encoded when it is emitted and never fails the request, even for a schema that cannot encode, and a file is `{ name, type, size }`, never its contents.
- `spec.start(input, { idempotencyKey })` names the instance `wf-` and the hex SHA-256 of the workflow's name and the key, and passes it to the `WORKFLOWS` binding as `instanceId`, inside a transaction and out, so the id it returns is the instance's.
- Named schedule declarations in `routes.scheduled({ name: { cron, run } })` with per-entry `RunCheck`, alongside the existing callback overload.
- `testMailbox()`, `testAi()`, and `testObserver()` in `@popcomputer/web/testing`, and `no-raw-mail-binding` / `no-raw-ai-binding` in `@popcomputer/web/lint`.
- Persisted state-machine workflows (`workflowSpec`, `state.action` / `state.wait` / `state.starts` / `state.terminal`, `implementWorkflow`, `routes.workflow`, `routes.workflowHandler`, `WebJson.workflows`), `testWorkflows()`, `fuzzWorkflow()`, and workflow lint rules (`no-stub-workflow-handler`, `no-unregistered-workflow-start`).

### Security

- The documented Better Auth template no longer lets whoever registers someone else's address first keep the account. An emailed link proved its address for whatever password the account held: a sign-up for an address someone else had registered and not proven was answered as new and emailed a link, and the owner who followed it proved the first registrant's password, which then signed in. `docs/auth.md`'s `createAuth` now takes three of Better Auth's hooks from a module of the application's own, `src/proving-addresses.ts`, which the new `docs/address-hooks.md` shows on Postgres and on D1. An address not yet proven belongs to its latest sign-up, whose password and name replace the pending ones in one write; a proven address's account is never touched. The link's page asks for that sign-up's password, which its action checks as a sign-in, so `auth.signInLimits` counts each try against the account and the client's address. And `beforeEmailVerification` proves the address in the write that checks the password the request matched is still the account's, so Better Auth's own `verify-email`, and the email-OTP plugin's, prove nothing for a link or a code alone. An owner who signed up first never confirms a password a stranger signed up with afterwards: neither link takes the owner's password, and the page says to sign up again. The framework's own code is unchanged: the fix is in the template `docs/` shows, `AGENTS.md`'s rule 7 and the skill, and the seam suite's fixture, whose `tests/better-auth/address-confirmation.test.ts` holds each case.

  What an application with password sign-up needs to change, since its `createAuth` is a copy: add `src/proving-addresses.ts` from `docs/address-hooks.md`; give `createAuth` its `password`, `onExistingUserSignUp` and `beforeEmailVerification`, and a `sendOnSignIn` option that is false on the verify-email path; replace the verify-email action and page with `docs/proving-addresses.md`'s, which post the password with the token; and replace the confirmation email's text, which told a recipient not to follow the link. An application that keeps one Better Auth for the isolate must build it for each request first, as `auth.client` does, since the hooks hold one request's passwords. What remains is in `docs/proving-addresses.md`: someone who keeps signing up for an unproven address keeps replacing its pending password, which delays its owner and takes over nothing, and a confirmation spends two calls the client address's limit counts.

### Fixed

- `prefixMiddleware(...)` runs its handlers once for a request to the prefix itself (`/api`, `/orgs/acme`), where it ran them twice: it registered both `/api` and `/api/*`, and Hono's `/api/*` matches `/api` too. A handler with side effects, such as a counter, a rate limit or an appended header, now acts once there, as it does under the prefix.

## [1.18.1] - 2026-12-02

### Fixed

- `popweb-fence gate`'s `discoverTestFiles` skips hidden subdirectories (such as fixture `.app/` directories), matching `bun test`'s default test discovery so fixture files inside hidden folders are never executed.

### Changed

- The package's own `bun run test` (`prepublishOnly`) now builds once, runs all 147 test files through `popweb-fence gate --tests-only`, and batches unaugmented test files in `tests/typecheck-tests.ts` into a single `tsc` invocation (136 batched + 33 isolated), cutting the full verification suite from ~165 s to ~43 s.

## [1.18.0] - 2026-12-02

This release extends 1.17.0's test speedups to applications with migration-seeded tables and trigger-heavy schemas, and ships a parallel commit gate runner in `popweb-fence`: `testD1` now preserves migration-seeded rows across reused databases, drops only triggers that can fire during resets, lets `reusable().empty(then)` combine emptying and seeding into one `workerd` round trip, and `popweb-fence gate` runs `tsc`, `oxlint`, `popweb-fence debt --check`, and sharded `bun test` in parallel with machine-wide worker slots. It asks no application to change. `UPGRADING.md`'s "From 1.17 to 1.18" lists what to look at.

### Added

- `popweb-fence gate` runs `tsc --noEmit`, `oxlint`, `popweb-fence debt --check`, and `bun test` sharded across worker processes in parallel, stopping every running child as soon as any check fails. It reads `[test]` (`timeout`, `root`, `pathIgnorePatterns`) from `bunfig.toml` and passes `--timeout` explicitly (which `bun test` otherwise ignores when given explicit file arguments), packs shards with Longest Processing Time first using a local per-file timing cache in the temporary directory, and shares a machine-wide lock-file slot pool (`popweb-gate.slots`) so concurrent commits across worktrees do not starve `workerd`. Runs under Node and Bun alike, and is allowed by `commandPolicy` without triggering `startsProcess` prompts. Override concurrency with `--workers <n>` or `POPWEB_WORKERS`, or run tests alone with `--tests-only`. `docs/agent-fence.md` shows `.githooks/pre-commit` calling `bunx popweb-fence gate`.
- `testD1`'s `reusable().empty(then?)` accepts an optional array of prepared statements (such as a fuzz case's seed) to run in the same batch and transaction once the tables are empty and the triggers are restored, cutting empty + seed from two `workerd` round trips to one.

### Changed

- `testD1`'s `fresh()` now reuses databases even when migrations insert seed rows: it snapshots non-empty regular tables once using SQLite's native `quote()` (preserving exact SQLite storage classes, blobs, `rowid`s, and `sqlite_sequence`, up to 1,000 rows / 256 KiB, skipping seeded virtual tables and NUL-byte text as safe fallbacks) and restores them inside the same single reset batch.
- `testD1`'s `empty()` and `fresh()` reuse drop and recreate only the triggers that can fire during a reset — `DELETE` triggers, `UPDATE` triggers on tables whose foreign keys declare `ON DELETE SET NULL` or `ON DELETE SET DEFAULT`, `INSERT` triggers on migration-seeded tables being restored, and any trigger whose header cannot be classified — rather than every trigger in the schema, eliminating wasted DDL statements and `prepare()` IPC crossings on trigger-heavy schemas.
- `docs/test-database.md`, `docs/fuzz-runs.md`, `docs/testing.md`, and `docs/agent-fence.md` document seed-preserving `testD1` reuse, `empty(seedRows)`, caching invariant fuzz `before` snapshots, avoiding repeated password hashing in feature tests, and `popweb-fence gate`.

## [1.17.0] - 2026-11-24

This release makes test runs faster by default, measured on a 32-file application's suite and on the runs agents made of it in a day: `testD1` reuses a finished test's database, emptied, rather than migrating another, and `popweb-mutate` scores only the lines tests reach and shares the machine with the runs beside it. It asks no application to change. `UPGRADING.md`'s "From 1.16 to 1.17" lists what to look at.

### Changed

- `testD1`'s `fresh()` hands a later `fresh()` the database of a test or `fuzz` case that has ended, emptied as `reusable()`'s `empty()` empties one, rather than migrating another: about 10 ms where migrating one took about 175 on an application's 35 tables. A database waits for four others to end before it is handed out again, so work a finished test left running still writes where no test reads. A `bun test` test's end is heard through Bun's `onTestFinished`, as a `fuzz` case's already was. A pool whose migrations insert rows reuses none, since emptying would delete them, and a database whose schema a test changed, or that a table refuses to empty, is finished and another migrated. On that application's suite, where 172 of 484 tests ask for a database, the run went from 112.9 s to 96.3 s; a `fuzz` property taking a database per case now holds five, not one per case. `testD1({ migrations, reuse: false })` keeps each database to one test or case, as before, and with it a database a plain test asked for stays until `dispose()`.
- `popweb-mutate` lists the lines no test reaches apart, as ranges by file, and leaves their mutants out of the score, which `--fail-under` reads. Each was a survivor counted in the score and listed with its source, so a change to a page's components, which no test renders, buried the real survivors: one run listed 241, 228 of them on lines no test reaches. They ran no test then, and run none now.
- `popweb-mutate`'s runs on one machine share its `--workers`: each test run takes a slot, a file in `popweb-mutate.slots` in the temporary directory, and gives it back when it ends, so a run started beside another, as by a second agent in the same checkout, waits its turn. Three runs side by side each took every worker, which drove the load to 58 on an 8-core machine and crashed mutants whose tests then gave no answer. A slot a killed run left is taken back. `--workers` now counts the machine's test runs, other runs' included.
- `AGENTS.md` and the skill ask for `popweb-mutate` and long fuzz runs only when the owner asks for them, not before every finish: each takes minutes, and an agent that ran both after every change spent most of a session on them.

## [1.16.0] - 2026-11-23

This release gives the cases of a `fuzz` property on D1 one database to share, `testD1`'s `reusable()`, emptied in one round trip as each case starts, and fixes what was found on the 1.x line since 1.15.0. A sign-up for a member's address deleted the member when Better Auth answered it 500, which 1.15.0's repair did. A signed cookie's value that someone copied stayed valid for as long as they kept it, whatever its `maxAge`. A failed form's errors and flash values went to whichever page rendered next, `cacheSet` given a value stored one a purge had replaced, and a response Workers Cache stored only after a write's purge kept the old page. It closes ways past the agent fence: commands that ran past the command hook, a debt ledger raised by a patch, a stash or an editor, which passed the gate, and a setting that weakens a protection, which `webLint()` reported as a warning `bunx oxlint` passed. Extending `DataCache.tla` to `cacheInvalidate`, on the way to 2.0, found that a computation finishing while its key was invalidated could store the value the write had replaced, and walking the command hook's tables again against the code found what ran past it. `UPGRADING.md`'s "From 1.15 to 1.16" lists what to check.

What an application's fence may need to change: `webLint()` turns `explain-security-loosening` on as an error, so `bunx oxlint`, and a commit gate that runs it, fails each setting that weakens a protection until a reasoned disable comment acknowledges it where it is set, `// oxlint-disable-next-line popcomputer-web/explain-security-loosening -- <reason>`. The comment counts as debt, which `popweb-fence debt --check` holds to the ledger. Or keep the rule a warning with `webLint({ 'explain-security-loosening': 'warn' })`, which loosens the fence and is the owner's to decide. `popweb-fence debt --check` takes a raised ledger only with the mark `--update --allow-increase` now leaves in `.git/popweb-fence/`, so a ledger raised before upgrading and not yet committed needs `--allow-increase` again. And the command hook asks more often: before a `git merge --no-commit` that may fast-forward, a `git cherry-pick` or `git revert` whose last of `-n`, `--no-commit` and `--commit` is `--commit`, and an option of theirs it does not know; before a branch moves to commits the gate may never have checked, by `git reset` to a commit other than HEAD's own, `update-ref`, `branch -f`, `-M` or `-C`, `switch -C` or `checkout -B`; before `HOME` or `XDG_CONFIG_HOME` points git at another global config; and before a program it does not know, such as `gtimeout`, `op` or `tmux`, is given a command the hook would not allow on its own, in its arguments or whole as one argument.

What a test may need to change: a `fuzz` property on D1 that kept a database from `fresh()`, asked for inside a case, for its later cases takes it from `reusable()`. One from `fresh()` is finished when its case ends, so its Miniflare could be stopped under the later cases once its other databases were handed out and finished, and the pool had no supported way to share one. And a test that hands a job a Workers execution context with `cache.purge` waits for the purge repeated ten seconds later: give it `testEnv(time.layer)` and run it through `time.settle`.

What an application may need to change: one that flashes before redirecting to a path no page of its own renders, such as a static file, sees the flash end with its minute instead of on the page after, since a failed form's errors and flash values go to the page their redirect leads to, and a page at another address takes none of them. One that gives `cacheSet` a value, in a route or a job, once one of its tags was purged, or its key invalidated, since the request or job began stores nothing, where it stored the value as current. Each Workers Cache purge is repeated once, ten seconds after it succeeds, which doubles the purge calls a write makes, and a job that purges ends ten seconds later. And a signed cookie's value that an earlier release signed still reads, as it did: changing the secret ends those.

### Added

- `popweb-mutate` runs each test file `package.json` declares under `"popweb-mutate": { "reachedBy": { "<glob>": ["<test file>"] } }` against every mutant of the files the glob matches. A test that runs `src/` files in a process of its own, as the lint test runs the rules in Oxlint, reaches lines Bun's coverage shows as never run, so their mutants were reported as survivors no test reaches. The framework declares its lint test: of the 17 mutants of `no-dropped-route-builder`, all reported unreached, it now kills 14. A declared path that is not a test file stops the run. `docs/mutation.md` says why the tool does not guess these tests.
- `testD1`'s `reusable()` gives the cases of a `fuzz` property one D1 database to share: `const { database, empty } = await databases.reusable()`, and each case calls `empty()` as it starts. The database is new and migrated, and is kept until `dispose()` wherever it was asked for, inside a case or outside one. A database from `fresh()` asked for inside a case is finished when that case ends, so one kept for later cases could have its Miniflare stopped under them once the Miniflare's other databases were handed out and finished: the pool had no supported way to share one. `empty()` deletes every row of every table the migrations made, which it reads from the database's own schema, so no list is kept by hand as tables are added, and restarts their ids, AUTOINCREMENT's `sqlite_sequence` with them, leaving the tables, indexes and triggers as they were. It is one batch, prepared when the database was made, so it crosses to `workerd` once, and Miniflare runs a batch as one transaction: the database is emptied or, where a table refuses, left as it was, and `empty()` rejects with SQLite's reason and names `fresh()`. The transaction defers the foreign keys, so the tables go in any order and `ON DELETE RESTRICT` waits with them. No trigger fires, as none does for `truncate` on Postgres: the triggers are dropped and made again inside the transaction, since one that refuses a delete, or records one in another table, would leave rows behind. A full-text index is emptied before the table it reads. D1's own `_cf_` tables, which it lets no statement read, and SQLite's are left alone. A row a migration inserted is deleted with the rest. On the D1 test database a case costs what it crosses to `workerd`, more than the SQL it runs: every `prepare`, every `bind` and every run crosses on its own, about 1.3, 0.75 and 1.8 ms on a busy laptop, six crossings for a statement prepared, bound and run alone on Miniflare 4.20260730.0, so Drizzle's `db.batch` of eleven deletes took 18 to 28 ms where one `exec` of the same eleven took 1.4 to 2.6 ms. Measured before this, with a database shared and emptied by hand, on the landing template's request property in the 2-vCPU, 4 GiB Cloudflare container where hosted applications are checked: a case took about 64 ms with a database of its own, and `FUZZ_RUNS=5000`, about 320 s at that rate, did not finish; sharing one, a case took 18.5 ms, the 5,000 took 92.7 s, and 200 cases went from 12.8 s to 5.3 s. On a laptop 200 cases went from 2.9 s to 1.5 s, and 5,000 from 66 s to 25 s. On the package's own five-table fixture, with a full-text index and four triggers, `empty()` takes 1.1 ms on a laptop where `fresh()` takes 5.4, and `reusable()` takes about 14 ms, once, to read the schema and prepare the batch. `docs/test-database.md` shows it, and `docs/fuzz-runs.md` says when a database per case is still the one to use: when a migration inserts rows the application needs, when a table refuses a `DELETE`, or when rows refer to others of their table more than ten deep with `ON DELETE CASCADE`, which `workerd` cannot delete from the first of them in production either.

### Changed

- `docs/fuzzing.md`'s and `docs/fuzz-sessions.md`'s examples share one PGlite database between their cases, emptied as each case starts, rather than starting one per case. Starting PGlite took about 234 ms a case on a nine-table schema, against 9 ms to empty every table and seed it again, and a request about 5 ms. At that cost, the example's 200 cases took about 47 s of `fuzzTimeout`'s 60, which left no time to shrink a failure found late, and `FUZZ_RUNS=5000` spent about 20 minutes starting databases. `docs/test-database.md`'s `reusableDatabase()` truncates every table the migrations made, ones no rule watches too, and restarts their ids, so each case still starts as a new copy would. The requests example runs the default 300 cases again. `docs/fuzz-runs.md` says why. On D1 the cases share one database too, from `testD1`'s `reusable()`, above.

### Fixed

- A computation that finished while its key was being invalidated could store the value the write had replaced, which the next read returned until its `ttl`: `cacheInvalidate` deleted the value before it wrote the mark that tells a computation in flight not to store, so one that looked for the mark between the two found none. It writes the mark first. Extending `DataCache.tla` to `cacheInvalidate`, on the way to 2.0, found it.
- A sign-up for a member's address no longer deletes the member when Better Auth answers it 500, as it does for every sign-up while a plugin's service is down, such as Have I Been Pwned's or a captcha provider's, or the database fails a read. 1.15.0's repair for a sign-up whose account's write failed, which removes the user it left so the address can sign up again, removed whichever user held the address. It now removes one only when the address was free before the sign-up was sent and the user it finds has no account, so a member who signed up meanwhile stays too. Through `betterAuthRedirect('signUpEmail', ...)` and `betterAuthHandler` alike.
- A flash value an action sets after rendering the page a prefetch asked for reaches the next page, as it does after any other page. The prefetch counted it as shown, so it went nowhere.
- A HEAD request to a route that answers with a body `file()` streams releases the services the route held, and in a Worker lets the invocation end. Hono drops a HEAD answer's body unread, so the body never ended, and what it held, with the request's background work, was never released; the same held for a streamed answer that a middleware's later failure replaced. setupWeb now cancels each such body its final answer will not send.
- The command hook reads what ran past it, each found by walking its tables again against the code:
  - a backquote inside a backquote, its escapes unescaped as the shell does, and a backquote or `$(...)` in a `${...}` operand, as `${X:-`...`}`, on the line and in an unquoted heredoc;
  - a compound command after `!` or `time`, as `time { git commit -n; }` or `! for ...`, which the grammar read as commands named `time` and `{`;
  - `arch`, `xcrun`, `script`, `cross-env`, `cross-env-shell`, `dotenv`, `flock`, `concurrently` and GNU `parallel` as the wrappers they are, awk's and osascript's programs as code, ssh's `ProxyCommand`-style settings, `babel-node`, `ts-node-dev`, `tsnd` and `node-dev` as runners, and Wrangler run by `wrangler-dist/cli.js` or a `node_modules/.bin` file;
  - `HOME` or `XDG_CONFIG_HOME` pointing git at another global config, which now asks, and the programs git reads from the environment (`GIT_PAGER`, `PAGER`, `GIT_SSH_COMMAND`, `GIT_EXTERNAL_DIFF`, `GIT_EDITOR`, `EDITOR`), read as command lines;
  - a git alias `git config` sets on the line, followed where it is used, and a subcommand git does not have given commit's `-n`, which asks;
  - writes it missed: code that writes a path its strings name, gawk's `-i inplace`, `patch` and `git apply` by the paths the patch names, a link to a protected path or a directory above one, `git update-index`, `checkout-index` and `read-tree`, and `git checkout`, `restore --source` or `reset` writing `lint-debt.json` from another commit through a pathspec such as `.`;
  - a branch moved to commits the gate may never have checked, which now asks: `git reset` to a commit other than HEAD's own, `update-ref`, `branch -f`, `-M` or `-C`, `switch -C`, `checkout -B`, and `git commit` in a directory above the line's;
  - a value holding a quoted command substitution that bash evaluates as arithmetic, a subscript or `PS4`, which asks.
- `git merge --no-commit` asks the owner unless the last of its `--ff`, `--no-ff` and `--ff-only` is `--no-ff`, and the last of `--commit` and `--no-commit` is `--no-commit`. The command hook allowed it, as making no commit, but git fast-forwards whenever it can, `--no-commit` or not, so the branch moved onto commits the commit gate never checked; `--no-commit --ff-only` and `--no-commit --ff` did the same. A merge option the hook does not know asks too, since git takes an abbreviation such as `--no-f` for `--no-ff`, and `--abort --no-abort` asks, as git reads the last of each pair. `git merge --no-ff --no-commit` still runs.
- The command hook reads macOS's and BSD's `lockf` as the wrapper it is, so `lockf -k /tmp/l git commit -n` is refused and `lockf /tmp/l wrangler deploy` or `git push` asks, as each does bare; it allowed every command after `lockf`, whose arguments it did not read. An option of lockf's the hook does not know asks, and the lock file, which lockf removes unless `-k` keeps it, is read as a write. A program the hook does not know now asks when its arguments, from the first that names a command the hook reads, make a command the hook would not allow on its own, as `gtimeout 5 git commit -n` or `op run -- wrangler deploy` do; when it would allow that command, as `lockf -k /tmp/l bun test`'s, nothing changes. Commands that only print or search their arguments, such as `echo`, `grep` and `man`, are left out.
- `git cherry-pick -n --commit` and `git revert -n --commit` ask the owner, as `--no-commit --commit` and `-n --no-no-commit` do. The command hook allowed any cherry-pick or revert given `-n` or `--no-commit`, as making no commit, but git reads the last of `-n`, `--no-commit` and `--commit`, and committed without the pre-commit hook. An option of theirs the hook does not know asks too, since it may be `--commit`. `git cherry-pick -n` and `git revert --no-commit` still run.
- A command line given whole, as one argument, to a program the command hook does not know is read, and asks when the hook would not allow it on its own: `tmux new-session -d 'git commit -n'`, `tmux new 'cd app && wrangler deploy'`, `hyperfine 'git push'` and `nodemon --exec 'wrangler deploy'` were allowed. A line is read when it begins with a name the hook reads, a shell's own `exec`, `.` or `eval` among them when another word names a program the hook reads, or when `&&`, `||`, `;` or `|` joins commands in it, the shell's grammar reads it, and a word names such a program, so a jq filter such as `.a | .b` is not read. An option's value, as in `--exec='wrangler deploy'`, is read the same way, except a value that is prose: `--title`, `--body`, `--message` or `-m`, `--subject`, `--description`, `--notes` and `--comment`, so `gh pr create --title "git push now asks"` runs. `echo`, `grep`, the other commands that only print or search their arguments, and `logger`, `say`, `terminal-notifier` and `notify-send`, which only display them, are left out. `docs/agent-fence.md` names `turbo`, `lerna` and `nx` beside `make` and `just`, whose targets the hook cannot see.
- `popweb-fence debt --check` takes a raised ledger only with the mark `--update --allow-increase` now leaves in `.git/popweb-fence/`, which no commit carries and the hook refuses an agent's write to. A ledger naming HEAD as `raisedFrom`, written by a patch, a stash or an editor, passed the gate. A ledger raised before upgrading and not yet committed needs `--allow-increase` again.
- A signed cookie with a `maxAge` signs its expiry with its value, so a copy kept past the `maxAge` reads as none. The signature covered only the name and value, so a value someone copied stayed valid for as long as they kept it. A value an earlier release signed still reads, as it did; changing the secret ends those.
- `cacheSet` given a value, in a route or a job, stores nothing once one of its tags was purged, or its key invalidated, since the request or job began, give or take a second for the clocks of Cloudflare's locations. It stored the value as current, so one read before a write whose purge ran first was served until its `ttl`. A tag's generation already names when it was made. `DataCache.tla` now holds given a value, and describes the purge's generation as the code has written it since 1.15.0, whether or not the store shows one.
- Each Workers Cache purge is repeated once, ten seconds after it succeeds, in the background. A GET that read a record before a write, and whose response Workers Cache stored only after the write's purge, kept the old page until its `maxAge`; one stored within those ten seconds is purged now. This doubles the purge calls a write makes, and a job that purges ends ten seconds later, since `routes.run`, `routes.scheduled` and `routes.queue` wait for the background work a job starts. A test that hands a job a Workers execution context with `cache.purge` waits for it too: give it `testEnv(time.layer)` and run it through `time.settle`.
- A Workers Cache purge the API refuses or fails is tried twice more, after 200 and 400 ms, before it fails the work. A job failed and ran again whole on the first refusal, and a request answered 500 though its write had committed.
- `testClock().settle(work)` rejects with the work's failure without the runtime reporting it unhandled first. A rejection that came while `settle` waited for the clock had no handler until `settle` returned, so Bun reported an unhandled error between tests and failed the run, as a job whose purge is refused does once its retries wait on the clock.
- A failed form's errors and flash values go to the page their redirect leads to, not to whichever page renders next. The cookie names that page's path and query; a page at another address, such as one another tab or a poll renders meanwhile, takes none of them and writes no cookie, and a redirect from that page carries them on to where it leads. A page another tab rendered took them, so the form's own page showed no errors. What a redirect to another site, or an answer that is no redirect, leaves still goes to whichever page renders next, and so does a cookie an earlier release wrote. An application that flashes before redirecting to a path no page of its own renders, such as a static file, now sees the flash end with its minute instead of on the page after. A redirect from any other page no longer rewrites the cookie, which it could with errors the form's page had already taken. `Flash.tla` models where the other page renders: the rule holds when it is at another address and breaks, a known limit, when it is at the form's own.
- A browser whose User-Agent names a command-line or AI client, such as one containing `CLI` or `claude`, gets pages again: its failed form goes back to the form, and a failure renders the error page. The error boundary answered every request from such a User-Agent with JSON, a plain form post and a first page load included, so the form got a JSON 422. A User-Agent now counts only when the request does not ask for HTML, so `curl` still reads JSON errors, and an agent's Inertia visit still gets Inertia's page protocol. `prefersJson` and `jsonOrRender` never read the User-Agent, as before.
- `webLint()` turns `explain-security-loosening` on as an error, like every other rule, so the commit gate fails a setting that weakens a protection until a reasoned disable comment acknowledges it where it is set: `// oxlint-disable-next-line popcomputer-web/explain-security-loosening -- <reason>`. As a warning, `bunx oxlint` passed it, and a loosening no one acknowledged was committed with nothing for the owner to see; the disable comment counts as debt, which `popweb-fence debt --check` holds to the ledger. Acknowledge each loosening the application means, or keep the rule a warning with `webLint({ 'explain-security-loosening': 'warn' })`, which loosens the fence and is the owner's to decide.
- `no-external-work-in-transaction` tells `background()`, `cacheSet()` and `invalidateCacheTags()` apart from work outside the database: `dbTransaction` holds those until it commits and drops them on a rollback, as it has since 1.15.0, and the message now says so rather than that they run for writes that roll back. It reports the same calls as before.
- Documentation that had fallen behind the code: `docs/json.md` says the User-Agent counts only for a failure, `docs/database.md` lists all seven constraint kinds, `docs/type-errors.md` gives the application's services to `web.services(...)`, `docs/responses.md` keeps `allowedOrigins` to origins the application owns, `docs/fuzzing.md` and `FuzzOptions.examples` say a `FUZZ_REPLAY` run checks no examples, and `testEnv`'s, `Redirect.back`'s and the body limit's comments say what the code does.

## [1.15.0] - 2026-11-08

This release finishes fixing what the walk of every implicit state machine found, on the 1.x line. It fixes three security bugs: the default page cache could keep a page streamed with one visitor's data for the next, a `guarded` binding that no guard decided ran its action for anyone, and a route builder whose result was dropped, such as `routes.provide(RequireAuthLayer)` written as a statement, left the routes after it open. It makes the mistakes that went unnoticed fail where they are made, holds what a request or job holds until its work has settled, mends the Better Auth seam, rebuilds the test tools and the agent fence, and reports every failure no answer shows. `UPGRADING.md`'s "From 1.14 to 1.15" lists what to check.

What an application with password sign-up may need to change: copy `docs/auth.md`'s `createAuth`, whose `emailVerification.sendOnSignIn` and `emailAndPassword.onExistingUserSignUp` send an address not yet proven a new link when its password is right or it signs up again. Without them, an address whose link expired or never arrived had no way to another. And a password sign-in counted by `auth.signInLimits` inside `dbTransaction` is now refused: call Better Auth before the transaction or after it.

What an application's fence may need to change: the command hook asks more often. It asks before `git pull`, `merge`, `rebase`, `cherry-pick`, `revert` and `am`, settings given by `git -c` or `GIT_CONFIG_*`, a command name or wrapper option it cannot read, a script it cannot open, and code that can start a process, which can make a test script that spawns processes ask; approve it once, or give the hook `readFile` where code calls the policy itself. A new `ignore` entry in `lint-debt.json` now takes `popweb-fence debt --update --allow-increase`, which records the HEAD it was written on as `raisedFrom`, and a raised ledger merged onto another HEAD takes it again. The package now depends on `web-tree-sitter` and `oxc-parser`, neither of which compiles anything on install.

What a test may need to change: `testBrowser` keeps cookies as a browser does, so a test that held a cookie set at one path and read it at another, or relied on a `Max-Age` that never ran out, sees what a browser sends; one that cleared a cookie by setting it at another path calls `browser.clearCookie(name)`. A test that reused an OAuth stand-in's code after a refused exchange gets `invalid_grant`, as from a provider.

What an application may need to change: one with a test that expects no purge when an action fails after a write it made outside a transaction. That write committed, so its purges now run. And one whose `background()` work, run in a test without an execution context, sets a cookie, header or flash value on the response: that work ran before the response, and now runs after it, as in a Worker, so the write is refused. Set it in the action instead.

### Added

- `testBrowser`'s `clearCookie(name, path)` drops a cookie, as the browser does once it expires. Setting one at another path no longer stands in for it: the browser holds a cookie by its name and its path.
- The `no-dropped-route-builder` lint rule reports `routes.provide(...)`, `.middleware(...)`, `.prefix(...)` or `.jsonApi()` written as a statement, whose new builder is dropped, so the routes registered after it have none of what it adds.

### Security

- The default page cache keeps no page a binding was read for while it streamed, and settles when the body fails or a store throws as it is called. A streamed page could reach the next visitor with the first one's data.
- A route builder whose result was dropped is refused. `routes.provide(RequireAuthLayer)` as a statement, or a dropped `middleware`, `prefix` or `jsonApi`, left the routes registered after it open, at the wrong path or answering pages, with no error. Now the first request answers a configuration error naming the call. A dropped `provide` of a layer that gives a service stays a type error at any action that needs it, and a builder kept for a job's services may run it later.
- A `guarded` binding that no guard decided stops the action before it runs, though the action reads nothing. It ran for anyone while `routes.access()` said a guard decides.

### Fixed

- A cached value a purge or an invalidation replaced is no longer read back or stored again. `cache` read with fewer tags than the entry was stored with returned an entry a purge of the others had ended. `cacheInvalidate` during a computation let the computation store the value it read before the write. A purge at a location KV had not yet shown the tag to wrote nothing, so the entry stayed until its `ttl`. A purge now writes each tag's generation whether or not one is stored, which costs a KV write per tag where it cost none.
- A data cache purge that KV refuses fails the run, as a refused Workers Cache purge does, so a job's queue retries it. It was reported and dropped. A refused write is tried three times first, since KV takes one write a second to a key.
- A purge of more than 100 tags goes to Workers Cache in batches, after the data cache. It failed before either, after the write had committed.
- A route's own `cache` option keeps private a page whose header an application middleware read after the route answered. Only a read before `next()` counted.
- `ResponseCacheService.purge` reaches Workers Cache alone, and `recordCacheTag`'s example now uses `purgeCache`, which reaches the data cache too.
- A write that committed is purged whatever the request then answers. A route purged only when its action succeeded, so a write followed by a failure, such as a 422 from validation that came after it or a 409 the action answered, left the cached pages that show the record stale until their `maxAge`. A failure before any write still purges nothing.
- A route registered after the application's first request is refused before it changes anything. Hono refused it after the route table had listed it, so the table, and a failed form's page, named a route that answered 404. A path registered twice is refused across registries too, `prefixMiddleware` after a route under its prefix is refused rather than skipping it, and a route with no form page looks it up once rather than on every request.
- `setupWeb` refuses an app set up already, whose second setup's `render` and jobs replaced the first's, and one with routes registered before it, which were never checked against its bindings.
- What a request to a route needs known is set before the route's own middleware runs, and before setupWeb's: a route middleware that refused a `jsonApi()` route's visitor redirected to sign in rather than answering 401, the origin check answered such a route in HTML when the request sent no `Accept`, and a route middleware's failed form went to `/` rather than the form's page.
- A request's body is read once within its route's limit, the one its form declares, whoever reads it first, and each read is held to its own limit. A second read was held to the first's, so a guard reading first at the default refused a body the action's raised limit allowed, and a smaller limit after a larger one was not applied. A body application middleware read first is held to the route's limit too; it was taken as it was.
- A signed-out visitor to a route whose record only its owner may load is asked to sign in before the database is asked for any of its records, as `routes.access()` says. A record above it, such as a private list over a book, was looked up first and answered 404.
- A record that failed to load fails the same for the rest of the request, with no second query, and a route that purges its records after the action removed one still purges the records above it, such as its organization. They were dropped with it.
- `routeBinding` given a schema that names no table, as one `.mapFields(...)` built from `tableSchema(table)`, is refused when `setupWeb` is called, and so is an `ownedBy` binding when `auth.session` names no table setupWeb can find. The first loaded from whichever table the binding's plural named, and the second skipped the check that its column references the users table. A path-scoped `effectBridge` no longer loses its bindings to a request outside its path that came first.
- Every `shareProps` a route is given runs, however its layers were composed. Two in one `Layer.merge` ran only the second.
- On a stack composed by hand, the user `loadUser()` finds after `effectBridge()` reaches the action, and so does a flash value where `web()` runs after it; the action saw no user, and the flash was dropped. A flash with no `web()` at all fails where it is set.
- Two sign-ups for one new address at once are both answered as a new one is; the second showed "Failed to create user", telling it the address was registered. A sign-up that failed after Better Auth wrote its user, when its password's account could not be written, removes that user, so the address can sign up again; every later sign-up was answered as registered, and no password signed in.
- A sign-in whose count fails to clear after its success keeps its session, and the failure is reported. It answered an error and left a session row nobody held. A password sign-in counted inside `dbTransaction` is refused before its password is checked, since a rollback undid the count and let every guess through.
- `testBrowser` keeps cookies by RFC 6265: a cookie set with no `Path` covers the path that set it, one name at two paths is two cookies, `Max-Age` comes before `Expires`, a `Max-Age` of zero or less however it is spelled clears the cookie, a cookie whose `Max-Age` runs out stops being sent, and `/app` covers `/app/x`, not `/apple`. `follow` repeats the request for a 307 or 308, with its method and body, and resolves a relative `Location` against the URL it answered.
- `testClock`'s `settle` moves the clock only once no sleep on it has started or ended for 50 milliseconds, so work waiting on a read is no longer timed out by its own timeout, and a sleep another request left pending, or one from before the clock was set back, is not ended under it. Two settles at once move the clock once.
- `testD1`'s `dispose()` waits for a `fresh()` under way, for a second `dispose()`, and for Miniflares stopping, so it resolves with nothing running and the pool's folder gone, and the next `fresh()` reads the migrations folder again, one that appeared or a migration added included. A database a case asked for without waiting is finished when the case ends, and an end that fails no longer replaces the case's own answer: it is reported beside it. A pool's folder records its host, so a run in another container sharing the temporary directory no longer removes it, and Miniflare's late-reply wait no longer blocks a caller merely under a folder named `miniflare`.
- `testOAuthProvider`'s `fetch` stand-ins no longer undo one another: every install is one entry of a single stack, removed once, by its own handle or its provider's `restore()`, in any order, and the last removal puts back the `fetch` from before the first. The stand-in spends a code on every exchange that names it, a refused one included, and its access tokens stop reading the person once their hour has passed, by `Date.now` or the new `now` option, such as a `testClock`'s.
- The fuzz session model counts only steps that succeeded: a form that failed validation and went back to its page was a success, so a DELETE marked its record deleted, and a POST whose 303 named a seeded record listed it as created, which turned a public record into a leak. A step now succeeds below 400, not sent to sign in, and with no failure the framework answered. A record created again after its delete is a new one, owned by its creator, a person knows only the ids they sent whole, so `1` is no longer known from `/projects/12`, and `session.probe` sends each cookie only to the paths it covers. `session.history` marks a step that bounced.
- `fuzz` reports an input JSON cannot write, such as a BigInt or a value that holds itself, with why it was refused and its replay token, where it failed with a `TypeError`.
- `openApi` gives a definition holding a `$ref` one component however many endpoints use it: `Outer` became `Outer2` and `Outer3`, and a recursive `Self2` pointed at itself. Two definitions of one document no longer take the same name.
- `popweb-mutate` ends every test run and removes its copies of the tree however it ends: on `SIGTERM` or `SIGHUP`, a test run that could not start, a job that failed, or a `SIGKILL`, which a watchdog process cleans up after. A run that cannot start Bun says so and exits 1.
- `popweb-mutate` counts a mutant as killed only when the failure is its own: each test run starts from a copy put back as the run found it, the files that failed run again with no mutant and must pass, and a mutant whose tests gave no answer, as one a signal ended, is listed apart as `crashed`, not caught. A mutant is planted in the text it was read from, and given no files the command finds every changed file, one whose name git quotes, such as `src/café.ts`, or that has a space, included, reading each hunk by its length.
- The command hook reads a command line with tree-sitter's bash grammar, shipped as WebAssembly, and judges every command the tree holds: in substitutions, arithmetic, heredocs, `trap`, `coproc`, functions, and `sh -c` and `eval` strings. It never reads a word holding an expansion, a substitution or a glob from the line, not even a variable the line sets, and asks the owner where such a word decides what runs, before a script it cannot open, and before code that can start a process. Brace and glob expansion, `${X:+git}`, `$'git'`, aliases, `| bash`, `xargs`, `env -S`, `sudo -i`, `npx --cache`, `git -c alias.x=commit`, `include.path`, `GIT_CONFIG_GLOBAL`, `git send-pack`, a rewritten `.git/config` and `cd .git/hooks && echo x > pre-commit` all went through. Paths are normalised and compared without case, a literal `cd` moves the directory the policy reads from, and the directory `core.hooksPath` names is protected. `docs/agent-fence.md` says the fence is a guard for agents, not a security boundary: a required CI check is what cannot be skipped.
- The debt report reads comments with Oxc's parser, in place of its hand-written scanner, so a directive after a backtick, a quote, a regular expression or `//` in JSX text is counted, as are `/// @ts-ignore` and `/// @ts-expect-error`, and a file it cannot read fails the report rather than counting as clean. `popweb-fence debt --check` reads the index, the commit about to be made, and holds the ledger to HEAD's: one that counts or ignores more passes only when `--update --allow-increase` wrote it on that HEAD, so a ledger restored from an older commit, moved into place or deleted no longer lifts the count, however `--ledger` is spelled and whatever `GIT_DIR` names. A git failure in a repository fails the report rather than reading as no repository.
- A finalizer that dies releasing a service no longer changes what the request or job answered. A route's committed 200 became a 500, a job that succeeded rejected, and a queue message whose work succeeded was retried, so it ran again. The failure is reported to the error observer, and what the request holds, `testEnv`'s services among it, is still released.
- Every failure of work beside a request is reported. A promise handed to `waitUntil` that rejected went unreported when a route's layer had failed, when a slow observer was still reporting the one before, or when a finalizer handed it over, and a guard that failed after one made `app.fetch` reject, a guard's redirect included. A guard that dies now reaches the error observer an action reaches, through the request's own services.
- What a request holds is released after the work it started, whatever that work did. A release ran while work a `waitUntil` promise or a finalizer scheduled was still running, or never ran once a report failed. Releases run in order, the route's runtime before the request's services, and `webContext(c).runtime`, deprecated, is refused once released rather than built again.
- `background()` runs beside the action without an execution context too, as it does in a Worker, and `app.request` resolves once it has settled. A cookie, header or flash value written after the response is finished, by background work or a streamed body, is refused: the write fails and is reported. It was dropped in a Worker and landed in a test.
- A body `file()` streams from an Effect `Stream` keeps the action's services until it has been sent or the client stops reading. They were released before its first chunk. A Stream that fails part way reaches the error observer; it ended the body and was reported nowhere.
- `routes.queue` logs the reason for every retry once, a failed purge or a layer that failed to build among them, which retried with no trace, and acknowledges a message once the background work it started has settled.
- `routes.run` on a stack composed by hand gives the job `testEnv`'s services over the builder's layers, as on `setupWeb`, and rejects with the failure of the services that failed before the job ran, not with "could not reach its route".
- Application middleware that calls `next()` twice is refused, as Hono's compose refuses it: the members after it ran twice. An error page that replaces a finished answer, thrown by middleware after `next()`, carries none of that answer's cookies or `Location` and shows no flash, which showed its messages twice.
- A flash value the cookie's JSON cannot hold fails where it is set. It failed the finish, whose 500 carried nothing the request had queued. A cookie whose string value starts with a quote reads back the same; it lost its quotes.
- Work a rollback must cancel waits for the commit. Inside `dbTransaction`, `purgeCache` purged though the transaction rolled back, `invalidateCacheTags` purged before the commit, so a request that read the old value meanwhile stored it under the new generation, and `background()` and a stale `cache` value's refresh ran on the transaction after it had closed, so their writes failed and reached only the log. Now each waits for the commit, and a rollback drops it. `cache` inside a transaction computes without storing, and `cacheSet` stores once it commits.

## [1.14.0] - 2026-11-07

This release fixes two security bugs. A constraint violation caught inside `dbTransaction` on Postgres returned success with every write gone, which is the one change an application may need: a statement that may fail belongs in a nested `dbTransaction`. And in a browser two people share, a partial reload after the session changed could leave one person's page in the next person's history, on 1.7.0 to 1.13.2. It also fixes what a walk of every implicit state machine against every event found in the session lookup, the flash cookie and what an isolate keeps. `UPGRADING.md`'s "From 1.13 to 1.14" lists what to check.

What an application may need to change: one whose `auth.client` returns a wrapper around Better Auth, such as one that loads it on first use, forwards Better Auth's `$context` from it, or returns the instance, before a visitor's sign-up or update-user through `betterAuthHandler` answers 500.

What an application with Better Auth's `session.cookieCache` on may need to change: each request now asks the session store, so a sign-out, ban or password reset takes effect at once. To keep the read it saved, and accept the delay, set `auth.sessionCookieCache: 'trusted'`.

What an application with `auth.signInLimits`, or a `database` factory that reads Hyperdrive's connection string, may need to change: its public pages are cached for the first time, so a page that reads an external `fetch()` or the current time without `cache: 'private'`, which rendered per request only because nothing was cached, now needs that option. A test that held a page calling `testRateLimiter()` to `MISS` then `HIT` was passing on the double: that page answers `DYNAMIC`, as it does in production.

### Added

- `fuzz` takes `examples`: inputs the same property checks on every run, before the generated cases and however few `FUZZ_RUNS` asks for. Among a hundred routes chance reaches a given write a few times in thousands of cases or not at all, so a count of the writes reached failed at random, and an application moved its checks out of the commit gate to stop it. One request for each write, as `docs/fuzz-writes.md` shows, makes the count mean the same on every run.

### Security

- A statement that failed inside `dbTransaction` on Postgres, where the Effect caught the failure, returned success with every write gone. Postgres aborts the transaction, and its COMMIT then rolls back and reports nothing. Now the transaction fails with a `DatabaseError`. A statement that may fail belongs in a nested `dbTransaction`, which can fail alone.
- A partial reload after the session changed left one person's data in the next person's history, in a browser they share, on 1.7.0 to 1.13.2. The server sent the next person nothing of the first's: its answer took the new visitor's version, the client merged it over the old visitor's props, and Back then showed those props without asking the server, unencrypted where the new visitor was a guest. A partial reload from a visitor the page did not go to now answers the 409 that reloads the page in full.
- `betterAuthHandler`'s `settable` check fails closed. It read the user fields a visitor may set from `auth.options`, which a wrapper that loads Better Auth on first use does not have, so it found none and refused nothing: through such a wrapper, sign-up and update-user stored any `input: true` or plugin user field, as the Stripe plugin's `stripeCustomerId` was on an application upgrading to 1.13.2. It now reads Better Auth's options from the instance or from the `$context` a wrapper forwards, and a request that writes user fields answers 500, naming the fix, when it can read neither. The sign-in limits, which read the same options for Better Auth's rate-limit storage and the username plugin's normalizer, refuse a call they count in the same case. `tests/better-auth/seam.test.ts` and `tests/effect/sign-in-limits.test.ts` cover both, and fail on the code before.

### Fixed

- The first `bound()` inside `dbTransaction` no longer hangs on PGlite, and takes part in the transaction elsewhere. A route's records loaded through the request's database, not the one the caller was on, so they also ignored a database a route's layer provides.
- The flash cookie moves on the answer actually sent. A page an action rendered and then dropped took the flash and the history's clear, and the page that answered showed neither. Now a redirect after it carries them on, and an error page shows them.
- A flash survives any answer that is not a page, as it did a redirect. JSON, plain text and a 204 dropped it, and an Inertia redirect to another site did too. Such an answer now leaves the cookie alone, so it no longer repeats `Set-Cookie` and `no-store` on every answer while the history's clear waits for a page.
- A form too large for the flash cookie keeps as many field errors as fit, in order, with a form error saying the rest could not be shown. Past 69 fields of a typical size the next page had no errors at all.
- `render(..., { clearHistory: false })` leaves the history's clear for the next page, and an application with no `render` never raises it, since no page could take it.
- A flash value beside the history's clear lasts its minute. The cookie has one Max-Age, which the clear removes, so the value lasted until a page took it.
- The asset reload script recovers from a reload the visitor cancels. It kept every later failed chunk from reloading until a manual reload.
- Who is asking is a closed set, so a session lookup that failed or never ran reads as neither a guest nor a member. A failed lookup, and a refusal before the lookup ran for a request that sent a session, no longer clear the tab's history. An action's error page goes to the member a layer gave it, as its success does.
- A session that does not decode no longer stops sign-out. `POST /sign-out` and Better Auth's own API run whoever is asking, so a member with such a session can leave it; other routes answer 500 as before.
- Signing out while impersonating expires the admin's session cookie too. It stayed in the browser after Better Auth expired the impersonation's.
- A cookie Better Auth set across subdomains is expired with its `Domain` when Better Auth cannot be reached.
- A bearer token is looked up when `auth.sessionCookie` is set. Only a named session cookie was.
- A session lookup that races a revocation asks again, so the browser's cookies expire on that answer rather than a 503.
- A member whose session schema decodes no id has a history mark of their own.
- A deleted session no longer reads as signed in while `session.cookieCache` is on. The session store is now asked on every request, which costs the read the cache saved. Set `auth.sessionCookieCache: 'trusted'` to keep it and accept that a sign-out, a ban or a password reset takes up to its `maxAge`.
- A defect or an interruption while building `web.services({ app })` is no longer kept for the isolate's life. Only a typed failure was retried, and the services' type admits only a `ConfigError`, so a transient failure, which can only be a defect, answered 500 on every request until the isolate was replaced.
- The env check belongs to each application and runs before the page cache. It was shared by bindings object across applications, so one `setupWeb` could pass or refuse bindings for another. It missed its memo on every uncached request, because the page cache gives each request a new copy of the bindings. And a cached page was served past a refused env.
- `PendingPurges` and `PendingCacheTags` are taken once, as their comments said: a second `take` was accepted, and gave the same tags again. It is now a defect, as a late `add` was.
- The default page cache keeps a page that only looks at a binding. Reading anything on a Cloudflare binding counted as using it, so in workerd `auth.signInLimits`, which checks on every request that its binding has a `limit` method, made every page of an application answer `X-Popweb-Cache: DYNAMIC` and `private, no-cache`, and a `database` factory reading `c.env.HYPERDRIVE.connectionString` did the same without the limits. Calling a method is now a use, as is taking out an object, which covers Drizzle's `db.query` and a service binding's RPC methods; a check that a method exists and a primitive setting are not. `tests/page-cache-workerd.test.ts` holds this in workerd itself, with Cloudflare's Rate Limiting, Hyperdrive, D1, KV and RPC bindings.
- `testRateLimiter()` returns a class instance, `TestRateLimiter`, as the real binding is. The page cache takes a plain object for a value, so the double hid the bug above from an application's own cache tests, and passed a page that called it as cached. `docs/page-cache.md` says a binding's double must be a class instance.
- `fuzz` keeps a failure the input does not explain. An application of a hundred routes passed `bun run fuzz` about 3 runs in 7 with no bug behind any failure. A case that failed once and then held was reported as refusing "nothing", having lost what failed; and when something outside the input broke, as Miniflare's synchronous fetcher does for good after one missed reply, every later case threw, and shrinking landed on the smallest input there is, reported as a bug in `POST /sign-in`. The first failure is now printed as it happens, with the stack of whatever threw and of what it wraps, as a query error wraps what its database said, and kept in the report. That case then runs again at once, and the case before it: when the case holds now, or the case before it fails now too, the run stops there, unshrunk, and says what it means. This reads no error's text, so it covers a failure that reaches the property as a 500 as well as one that throws.
- `testD1` no longer loses a Miniflare to a wake-up with no reply. A D1 binding's call blocks on a flag a worker thread sets, then reads the reply and asserts it is there. On a busy machine one reply's notify can land after the next call has armed its wait, which wakes with no reply, and the assertion (`false == true`) then fails for that call and every later one on that Miniflare, as each reads the reply before its own. One such miss ended a run of 5,000 cases, at case 196 and at case 443 of the same seed. Miniflare's read now waits for the reply, and anyone else's read of a port behaves as before. Miniflare fixed this on its 5.x line in [workers-sdk#15552](https://github.com/cloudflare/workers-sdk/pull/15552); no 4.x release has it, and `testD1` can drop this once the peer range leaves 4.x.
- `testD1` stops each Miniflare a `fuzz` run has finished with. It kept every one until `dispose()`, so a run with a database per case held one `workerd` for each 64 cases: 78 processes, 6.3 GB and 4 GB of temporary files on a run of 5,000, which a machine under load answered with Miniflare's assertion and SQLite's `SQLITE_CANTOPEN` and `SHMSIZE`. A database a case asked for is now finished when the case ends, and a Miniflare stops once all of its are, so such a run holds one and an application's own rotation can go. A database made outside a case stays until `dispose()`, which `docs/test-database.md` now says may be called mid-run.
- A run killed before `dispose()` no longer leaves its `workerd` and its databases for good. A pool's folder names the process that made it, and the first database of a later run removes, in the background, each folder whose process is gone and stops the `workerd` that `lsof` finds with files open in it, leaving other runs and other applications' `workerd` alone. A folder an older version made, which names no process, goes once it is a day old.
- `popweb-mutate` gives each copy of the tree a temporary directory of its own, removed with it. A mutant really runs, so one planted in code that cleans up the temporary directory acted on the machine's, and what a run killed for timing out left its Miniflare's files there.
- `popweb-mutate` runs a test file that failed its baseline again with nothing beside it before leaving it out, since a file can fail for the memory it lost to the others, and its default is now one worker for each 4 GiB of memory. A test file left out could turn what it catches into survivors; the report now says the score is partial beside the score itself as well as listing the file at its end. Test files under `src/`, where the docs put them, get no mutants, and the score's line counts survivors on lines no test reaches, such as a page no test renders.
- `docs/fuzzing.md` and `docs/fuzz-sessions.md` taught watching a few columns, so a stranger changing any other column kept every rule: an application found its fuzz run reporting a rule it could not see. Their examples and `AGENTS.md` now watch whole rows. `docs/fuzz-runs.md` says how often to run thousands of cases, at the end of a batch of work rather than after each change, and to fix a failure from its replay token.
- `UPGRADING.md`'s "From 1.13.2" list for Better Auth 1.7.16 says what upgrading four applications found. Rotating the auth secret after the Expo or Electron advisory comes after the deploy, and it breaks the jwt plugin's tokens, which `@better-auth/mcp` uses, until the `jwks` rows go; the alternative is Better Auth's versioned `secrets`. A wildcard `trustedOrigins` entry now matches by the URL's parsed scheme, host and path, in Better Auth's core and so for every application. Accounts from a provider that sends `email_verified` as a string need a review. The install line names each `@better-auth/*` package the application pins. The list gains the rows other advisories leave behind: a user-level `stripeCustomerId` where only organizations are billed, which 1.7.16 still writes the user's email onto at each update; every session after MySQL's serial ids; sessions that escaped a revoke-all with `secondaryStorage`; and addresses email OTP's `changeEmail` verified. "Before you start" says an exact pin, such as `effect@4.0.5`, takes its exact version rather than the range.
- "From 1.5 to 1.6" says no check reports a field `settable` leaves out until a visitor's request answers 400, and gives the search that finds the browser's calls first; an upgrade broke a profile sheet's username change this way. A browser-only module that `no-module-level-mutable-state` reports moves under `src/components/` rather than taking a disable comment, as `docs/lint-rules.md` now says too.
- The Effect language service and `popweb-mutate` need TypeScript 7: on TypeScript 5, `effect-tsgo patch` exits 1, so `"prepare": "effect-tsgo patch"` fails every `bun install`. `AGENTS.md`, `docs/lint-rules.md`, `UPGRADING.md`'s tooling and its checklist say so, and the checklist no longer asks for the optional fence's debt check of an application without it.
- Each of `UPGRADING.md`'s sections installs the newest release of its own line, `bun add @popcomputer/web@~1.12.0`, where `@^1.12.0` installed 1.13.2, whose peers an application on Better Auth 1.7.10 does not meet, and `bun add` gave no warning. "From 1.10 to 1.11" says 1.11.0 was never published and 1.12.0 carries its changes, the 1.13 section installs Better Auth 1.7.16 beside the framework, and "Before you start" says `bun add` leaves a peer below its range without a warning.
- "From 1.4 to 1.5" says `RequestService`'s `json()` and `parseBody()` read within the 1 MiB limit too, and take `{ bodyLimit }`; an upgrade found images, briefs and feedback over 1 MiB refused as the action's own error, which no test sending a small file saw.

## [1.13.2] - 2026-11-04

This release needs Better Auth 1.7.16, the release with the fixes for Better Auth's twelve security advisories of 2026-11-03, and checks that its peer range allows no earlier one. Two of the twelve the framework had already answered at its seam since 1.6.0; the rest were Better Auth's alone. `AGENTS.md` no longer gives `phoneNumber` as a field for `betterAuthHandler`'s `settable`.

What an application on 1.13.1 needs to change, which `UPGRADING.md`'s "From 1.12 to 1.13" notes: Better Auth 1.7.16 or a later 1.7.x, and a check of the rows Better Auth wrote before it.

### Security

- Better Auth must be 1.7.16 or a later 1.7.x (`>=1.7.16 <1.8.0`), the release with the fixes for its twelve [advisories of 2026-11-03](https://better-auth.com/blog/security-release-2026-11-03): change-email links that outlive the address (GHSA-hwq2-v29r-p69r), phone numbers claimed before they are verified (GHSA-q747-mqgr-4gh7), an OAuth provider's `email_verified: "false"` taken as verified (GHSA-9hm7-xhfp-cx58), email OTP guesses raced past the attempt limit (GHSA-2f9c-7xj7-gh55), revoked sessions kept by secondary storage or the cookie cache (GHSA-fvxx-76fc-893x), MySQL serial ids (GHSA-48c2-w96j-mv3m), the admin plugin's phone numbers (GHSA-g95c-wqvr-8c3j), padded organization roles (GHSA-c85h-5mrr-mgx4), and the Expo (GHSA-4wq4-2ppv-q3hg), Electron (GHSA-9p5w-h4pr-fcrc), Stripe (GHSA-x8j7-xh58-rv6x) and passkey (GHSA-gv75-j3v8-3crm) plugins. Since 1.6.0 the framework had answered the first two at its seam, sending a signed-out visitor who follows a change-email link to sign in and refusing a `phoneNumber` sent to sign-up, and `betterAuthHandler` refuses the Stripe plugin's `stripeCustomerId` as it refuses every plugin's user field `settable` does not name; the rest were Better Auth's alone. The package's Better Auth tests pass against 1.7.16, and `tests/security/production.test.ts` refuses a peer range that allows 1.7.15.

### Fixed

- `AGENTS.md`'s rule 7 gave the phone-number plugin's `phoneNumber` as a field to name in `betterAuthHandler`'s `settable`, where `docs/auth-plugins.md` says no sign-up sets one, since a number's code signs in whoever holds it. It now gives `username`, and says to leave `phoneNumber` out; `settable`'s doc comment says the same.
- `docs/auth.md` gives the reason that remains on Better Auth 1.7.16 for sending a signed-out visitor who follows a change-email link to sign in: Better Auth no longer signs them in, but still moves the account that asked, so the holder of an address someone else asked for would hand it to the asker's account. The seam suite shows the move without the refusal.

## [1.13.1] - 2026-11-03

This release fixes what upgrading the five example applications to 1.13.0 found, and merges three fixes made on 1.11 that had not reached a release. Every answer now waits for the request's body to end, so an upload behind a proxy such as portless no longer meets a closed connection; `reloadWorkerModules()` pre-bundles the package's Worker entries; `testEnv` returns the bindings it was given with their types, and `secret()` and `variable()` without a schema read as strings; `sendFuzzRequest` sends each request from a client address of its own; `file()` takes an `ArrayBuffer`, and `FormErrors` has `form`. `docs/uploads.md` says where an upload lives, and the upgrade guide, `AGENTS.md` and the fuzzing docs answer what the examples' upgrades asked.

What an application on 1.13.0 may need to change, which `UPGRADING.md`'s "From 1.12 to 1.13" notes: a test that checks a size message for a limit that is not a whole number of megabytes, such as `bodyLimit: 10_100_000`, which read "send at most 9.6 MB", now reads "send at most 10.1 MB".

### Added

- `docs/uploads.md` shows where an upload lives: an R2 bucket declared in `wrangler.jsonc` and typed in `src/env.ts`, as the Quick start's `Bindings` now types `UPLOADS: R2Bucket`; a service `web.services`'s `request` builds from it; actions that store a file under a key the server makes and serve it back with `file()`, the bound record deciding who may do either; and a test that gives the service a bucket in memory. No doc said where an uploaded file goes, and a blind build of a photo journal had to invent it. `docs/which-api.md`, `docs/validation.md` and `docs/responses.md` link it.
- `docs/validation.md`'s "A form's date and time" says what a form does with a `datetime-local` input, whose `2026-11-20T19:30` has no zone and which `isoDateTime` refuses: Inertia's `transform` sends the moment it names in the visitor's zone, an edit form fills the input from a stored moment the other way, and a time that belongs to a place is built on the server with `DateTime.makeZoned(local, { timeZone, adjustForTimeZone: true })`. A blind build of a supper club had to invent it.

### Changed

- `testEnv` returns each binding passed to it with the type it was given, so a test reads rows no page shows, such as the ones a cascade delete removes, from the database it passed, `env.DB`. The env was typed with every binding optional, and a test reading `env.DB` failed with TS18048 until it wrote `env.DB?.`. Bindings it was not given stay optional, and one the application does not declare is still a type error, which names the declared bindings when it sits beside one that is. `docs/testing.md` and `docs/test-database.md` say how a test reads the database.

### Fixed

- A body over the body limit is read to its end, and dropped, before its 413 or its trip back to the form. Reading stopped at the limit, so the answer came while the client was still sending, and the rest of the body met a closed connection. Behind portless, `bun run dev` answered a 12 MB upload to a form taking 10 MB with portless's "502 - Bad Gateway" page in 13 tries out of 20, and once never finished; a server that reads the whole request before answering got 20 out of 20, and with this fix the app gets 40 out of 40. At most the limit and one chunk are still held: the rest is read only to be dropped, up to 100 MiB, past which it is cut off, and a body declaring more than that is refused at once, as before. `validateRequest`, `RequestService`'s `json()` and `parseBody()`, and the Better Auth handler all read bodies this way.
- A body nothing reads is read to its end, and dropped, before the answer too, as a body over the limit now is. An answer that never touched the body, such as a 404, the redirect to sign in `RequireAuthLayer` sends a signed-out visitor, `verifyOrigin`'s 403, or any action that reads no input, came while the client was still sending: behind portless, `bun run dev` answered 12 MB posts over HTTP/2 with portless's "502 - Bad Gateway" page, or never finished them, in 18 tries out of 60 to a 404 and 10 out of 80 to a signed-out route or from another site. With this fix the same posts get 180 answers out of 180. setupWeb's middleware, and `webDefaults()` for a stack composed by hand, now hold every answer until the request's body has ended, up to 100 MiB, past which it is cut off; a body declaring more is not read. A body something has read or started reading is left to its reader, and so is one a streamed response may still read: the request's own body sent back, or a body `file()` streams, whose answer is not held.
- `reloadWorkerModules()` pre-bundles each of the package's entries a Worker imports when the dev server starts, in the Worker's environment. An application's first import of another one, such as `@popcomputer/web/drizzle` for `rowOf`, made Vite pre-bundle its dependencies again while the plugin's reload was loading the Worker. That invalidated the modules already loaded, and the Cloudflare plugin's Worker entry, which imports the Worker twice, ran `src/routes.ts` a second time on the app already loaded: Vite logged "optimized dependencies changed. reloading", then `GET /login is registered twice` with a stack trace, though its next reload loaded the Worker afresh. `@popcomputer/web/drizzle` is pre-bundled only where drizzle-orm, the optional peer it imports, is installed.
- The `registered twice` error's hint says what to do when `vite.config.ts` has `reloadWorkerModules()` already. A first import of a dependency the plugin does not pre-bundle can still make Vite re-optimise while the Worker loads, and log the error once after "optimized dependencies changed. reloading": that reload loads the Worker afresh, so later requests are answered, and restarting the dev server clears it if they are not. It told such an application to add the plugin it had.
- The body limit's refusal names its size in the decimal units `upload`'s `maxBytes` uses. `bodyLimit: 10_100_000` read "send at most 9.6 MB", mebibytes labelled MB, beside `upload({ maxBytes: 10_000_000 })`'s "The file must be at most 10 MB". Both now count a megabyte as 1,000,000 bytes and round down to a tenth, so the size a message names is one its limit accepts: "send at most 10.1 MB". The default 1 MiB limit still reads "1 MB".
- `secret()` and `variable()` without a schema read as `unknown` through `env.config` inside `defineEnv`, where they are any non-empty string and any string: TypeScript took the schema's type from `defineEnv`'s parameter rather than the default, so `Redacted.value(yield* env.config.TURNSTILE_SECRET)` failed the type check where a string was needed. Each now has an overload of its own without a schema. The landing example's upgrade to 1.13.0 found it.
- `sendFuzzRequest` sends each request from a client address of its own, `CF-Connecting-IP` and `X-Forwarded-For`, as `testBrowser` does for each browser, unless the request names one. Every case shared one unknown client, so Better Auth's limit on signing in, kept in memory for the whole test process, answered 429 to the fuzz test's later sign-ins and to other test files' too. The blog example's upgrade to 1.13.0 found it.
- `AGENTS.md`'s rule 4 and `docs/pages.md` gave a failure page as `render(..., { status: 404 })` alone, which answers a JSON client with a page where `brokenPromises` holds it to the JSON envelope; they now say to answer one, as `prefersJson` tells, with the failure itself, `notFound(...)`. The retro example's fuzz test found its invite link answering a JSON client so.
- `popweb-mutate --help` prints its usage, and an option it does not take is refused with its usage and exit code 2, where both threw a stack trace. The CRM example's upgrade to 1.13.0 found it.
- `docs/fuzzing.md` says to give `strangerWrites` `{ id, owner }` for a table no binding owns, and to check a visitor's new account with a rule of the application's own; `docs/agent-fence.md` says a warning the application means, such as `explain-security-loosening` on a binding public by design, gets its reasoned disable comment before the first ledger, which records it. `docs/agent-fence.md` says the template's `.githooks/install.ts` switches the gate on at `bun install`, `docs/fuzzing.md` that an app of thirty routes needs more than 200 cases to reach each, `UPGRADING.md` when a route's `form` option stays on an action that reads no input (it answers `invalid()`) and that a bad form's errors now come before a role's 403, and its checklist to check the language service and the debt check; `docs/test-database.md` says a test that times out takes its Miniflare down, so the `ECONNREFUSED` failures after it hide the cause. The canvas and CRM examples' upgrades found them.
- `UPGRADING.md` puts "From 1.12 to 1.13" after "From 1.11 to 1.12" and in its contents, where 1.13.0 put it before and left it out; a test now checks both. "From 1.11 to 1.12" says what moving a queue's sends to `queue()` changes: a refused send answers 503 with `QueueSendError`, the binding needs no message type, and a test decodes `testQueue().sent()` with the declaration's schema. "Tooling after the upgrade" gives `check` the debt check, and adds the Effect language service and `popweb-mutate`. `AGENTS.md` names `/` as the last page a failed form goes back to.
- A `routeBinding` option of the wrong type is reported where it is written: `publicWhen: { published: 'yes' }` on a boolean column says `Type 'string' is not assignable to type 'boolean | undefined'` at `published`. With one overload for a table and another for an Effect Schema, TypeScript reported the last, `No overload matches this call` naming `Codec`, the table's mismatch with the schema overload. One signature now serves both, so a schema's options are reported the same way, and `docs/type-errors.md`'s row says what each mistake reports.
- `docs/validation.md` shows how to cap an optional link's length, `nullable(url.check(S.isMaxLength(2000, { message })))`, and says why `nullableUrl.check(...)` is a type error.
- `file()` takes an `ArrayBuffer`, as an R2 object's or a `File`'s `arrayBuffer()` reads it, and sends it as it is. It was `TS2345: Argument of type 'ArrayBuffer' is not assignable to parameter of type 'FileBody<never, never>'`.
- `FormErrors` has `form`, where an error that belongs to no field goes: `invalid({ form: 'Every seat is taken.' })`, a body over the limit, more invalid fields than a failure lists, and Better Auth's refusal that the action maps to no field. Reading `errors.form` through a `FormErrors` was TS2339. `docs/forms.md` names the convention, and its page shows the error.
- `docs/forms.md` says `FormInput` types a number field, such as a `positiveInt`, as `number | string`, so a new form starts it at `''`, an edit form at the record's number, and an input's `value` takes either without `String(...)`. A blind build took it for `unknown`; a type test now holds it to `number | string`.
- `docs/type-errors.md` names the cause of Drizzle's `No overload matches this call` at `db.insert(table).values({ ... })`, which says `'id' does not exist in type '{ ... }[]'`: TypeScript reports the overload for an array of rows, though the row holds a value of another type than its column's, such as a `string` for an enum column, or leaves out a required column, or names one the table lacks. Writing the row as `typeof table.$inferInsert` names the field.

## [1.13.0] - 2026-11-03

This release gives an application's tests and its coding agent more to check with. `fuzzSession` and `startFuzzSession` fuzz sessions of requests against one database, where a step names the records earlier steps created; `popweb-mutate` plants small bugs, a flipped comparison or an Effect that swallows one of its own errors, in the lines a change touches and lists the ones no test catches; and `fuzz` and `stepsOf` shrink a failure to the steps it needs. The agent's command hook no longer refuses the template's own scripts.

What an application on 1.12 may need to change, which `UPGRADING.md`'s "From 1.12 to 1.13" details:

- A fuzz test over `stepsOf` sequences sees other sequences from its fixed seed, and may find a failure it missed.
- A field of a form given to `fuzzRequest`'s `forms` that holds `{name}` takes that placeholder's values.

### Added

- `popweb-mutate`, a command the package ships, checks `AGENTS.md`'s rule 12 on a change: it plants small bugs in the `src/` lines changed since `HEAD`, or `--base <ref>`, or in every line of the files it is given, runs each against the test files whose coverage reaches its line, and lists the ones no test catches, with a score per file and per operator; `--fail-under <percent>` makes it fail below that score. Besides syntax bugs, such as a flipped comparison or a dropped guard, it reads each function's `Effect<A, E, R>` through TypeScript's checker and makes the function recover from each tagged error in `E` that the repository declares, which survives where no test makes the function fail that way. On the framework's `src/effect/queue.ts` and `src/cache.ts` those found no test making `sendBatch` fail, nor `kvCache` meet a store that fails. It runs under Bun and reads the code with the repository's TypeScript 7, a new optional peer dependency, `typescript >=7.0.0 <8.0.0`. `docs/mutation.md` explains it, and `AGENTS.md`'s "Before finishing" names it.
- `fuzzSession` and `startFuzzSession` in `@popcomputer/web/fuzz` fuzz sessions of requests against one database, where `fuzzRequest` sends each request alone to a fresh one and so never names a record another request created. `fuzzSession({ ...requestOptions, creates })` gives `stepsOf` sequences of `fuzzRequest`'s requests, 24 steps at most unless `maxLength` says, six in ten a browser's; each placeholder `creates` names also takes references to the records earlier steps created, `~note.0` the latest and `~note.1` the one before. `startFuzzSession(app, { paths, env, owners, created })` sends each step through its person's `testBrowser`, so cookies and flash carry between steps, replaces each reference with the id `created` read from an earlier answer, and keeps a model of who owns each record: the seeded ones `owners` gives, and each created one the owner of the record its path names last, or else its sender. `session.ownerOf`, `session.exists` and `session.canaries` give the model to `strangerWrites`, `leaks` and a rule that compares a refusal with the same request naming a missing record, which `session.probe` sends beside the session; `session.history` lists the steps with the ids they named. The framework's own `tests/fuzz/sessions.test.ts` finds two bugs, planted on main, that its request property passes from every seed: a note edited by the id its form sends without scoping the lookup to the bound project, and a delete that leaves a project's tasks for a list that hides only private projects' tasks. Each is found from ten seeds within the default 300 runs, shrunk to two or three steps. `docs/fuzz-sessions.md` shows a session test.
- `fuzzRequest` takes `mix`, the weights of a browser's requests, ones with one part sent another way and ones with every part any way, `{ browser: 3, onePart: 4, any: 3 }` as before unless given. A form's fields may name a record, `note={note}`, which takes that placeholder's values as the path's do.

### Changed

- `fuzz` shrinks a failure through up to 1,000 candidates, where Effect's check stopped at 100, so a long sequence of steps shrinks to the steps its bug needs: dropping each step it does not need takes a candidate of its own. A bug three steps deep in sequences of up to 200 steps stopped at 10 to 76 steps on 16 seeds of 20, and one seed of 40 of a fuzz of request sessions kept 12 requests where 3 remain. Each candidate is a run of the property, and only a failure shrinks; the 40 sessions took as long with either budget. `{ shrinks }` and `FUZZ_SHRINKS` set the number. Shrinking stops with a quarter of `fuzzTimeout` left, and the failure says so, so a slow property reports its failure, with its replay token, before its test times out.
- `leaks` takes canaries for some of the people, as `session.canaries` gives them, where it took a record for every person.

### Fixed

- `stepsOf` shrinks a failing sequence to the steps it needs when a step stops being needed only after another has shrunk or gone. It shrinks from the last step back, so a request that named the project an earlier one created, once it shrinks to name a seeded one, leaves that earlier request to be dropped, and then drops each step left that the failure no longer needs, such as one that undid a step since dropped. Effect shrinks a sequence's steps in order and never returns to one, so such a step stayed: half the seeds of a fuzz of request sessions shrank a bug two requests reach to three, with a request that made a project left in front. A sequence of the same length still holds the same steps, now in the opposite order, so an application's lifecycle test sees other sequences from the same seed.
- The agent's command hook refused the template's own `bun run db:seed`, `db:reset`, `db:execute`, `env:check` and `secret`: each script's messages, such as `` `${name} isn't in .dev.vars yet` ``, start with or hold only a placeholder, which the hook read as possibly `git commit -n`. In a program's strings it now reads a placeholder as the gate's words only where the string names `git`, `commit`, `-n` or `core.hooksPath`, as `` `git commit ${flags}` `` does, which it still refuses. A string built wholly at run time was already beyond what it can read.
- The command hook read a script again each time a string in it named the script, as a deploy script's "run `bun run deploy` again" does, down to its depth limit: on the template's `bun run db:execute` it ran for minutes, and its answer named the script a dozen times. It reads each file and package script once on the way to a command.

## [1.12.1] - 2026-11-02

Nothing an application on 1.12.0 needs to change. A JSON client signing out through `betterAuthLogoutAction` gets a 204 that expires the session cookies, where it was redirected to `redirectTo`, which with the documented `redirectTo: paths.login` sent it to the sign-in page. A browser and an Inertia visit still get the 303. A test that signs out as a JSON client sees the 204.

### Fixed

- `betterAuthLogoutAction` answers a JSON client with a 204 that expires the session cookies, where it redirected it to `redirectTo`, often the sign-in page, which `docs/json.md` promises a JSON client never is. An Inertia visit and a browser's form post still get the 303. The template's fuzz test found it.

## [1.12.0] - 2026-11-02

This release keeps each route's facts as data and builds on them. The route table holds every fact a registration states, and the framework builds each route's handler from its row; an action can declare its input as its first argument, `action(form(Schema), handler)`, with the page its form is on; `routes.access()` reads who reaches each route; and the fuzz harness makes each route's form and each table's owner keys from the table, so a new action is fuzzed as soon as it is registered. A route's nested records load in one round trip on D1. Vars and secrets read through the schemas `defineEnv` declares, `env.config.NAME`, and a queue is declared once, `queue(binding, Schema)`, for its sender and its consumer alike. A failure's `redirectTo` is now checked as a redirect is, so one built from a visitor's input cannot send a visit to `javascript:`.

What an application on 1.11.0 may need to change, which `UPGRADING.md`'s "From 1.11 to 1.12" details:

- A failed form's or a guests' page's `redirectTo` to a scheme other than `http:` or `https:` answers 500 as a defect, where it was sent as `Location`.
- `routes.endpoint(action, { form })` is a type error: the option never did anything. Remove it.
- A test that compares `routes.toJson()` whole sees each row's new columns.
- Code of the application's own that matches every `AppError` tag needs a case for `QueueSendError`.

### Security

- A failure that names where to send the visitor leads there as a redirect does: to a path or an `http:` or `https:` URL. A failed form's `redirectTo` (`validateRequest(Schema, { redirectTo })`) and a guests' page's (`createGuestLayer(allow, redirectTo)`) went to `Location` unchecked, so one built from a visitor's input could send an Inertia visit to `javascript:`. Any other scheme is now a defect, which answers 500 and reaches the error observer, and a failure thrown where nothing can report it goes back to the form instead. `tests/security/redirect-to.test.ts` covers both, and fails on the code before.

### Added

- A queue is declared once, `export const reminders = queue('REMINDERS', Schema)` from `@popcomputer/web/effect`, on a binding the bindings type has as a queue. An action or a job sends through it, `yield* reminders.send(message, { delaySeconds })` or `sendBatch(messages)`, each message encoded by the schema as JSON and sent as JSON, and `routes.queue(reminders, handle)` decodes it by the same schema, so a `Date` or a `bigint` arrives as it left. Nothing sent a message before: an application reached the binding itself, and nothing shared the schema between sender and consumer. A queue that refuses a message fails the send with the new `QueueSendError` (`WEB_SVC_704_QUEUE_SEND_FAILED`), which answers 503 and reaches the error observer; a binding the Worker lacks is a configuration error naming it. `routes.queue(Schema, handle)` still consumes a queue something else sends to. `testQueue()` from `@popcomputer/web/testing` is a queue binding a test hands the application: it keeps what it was sent as JSON carries it, for `testBatch`, with `messages()` for each one's `delaySeconds` and `fail()` for an unavailable queue.
- `env.config.NAME` reads each var and secret `defineEnv` declares through its own schema, as an Effect `Config`: `variable(S.FiniteFromString)` reads as a number, `S.Literals(...)` as its union, a secret as `Redacted` and an optional one as an `Option`. The schemas ran only at startup before, whose decoded values were thrown away, and `config.string('NAME')` read every value as a raw string. A secret its schema refuses fails the read without its value, even where nothing checked it at startup. `config.string` and `config.redacted` stay for a binding the declaration does not hold, and `prefer-checked-config` names both.
- `routes.access()` reads the route table as who reaches each route: a signed-out visitor, a member who owns the records its path names, and one who does not. Each gets `reaches`, `sign-in`, `home`, `not-found`, `when-public` or `guard`, by the route's layers, its endpoint contract's `auth` and its bindings, so a review reads who may reach what without reading the code. A route table model also names its table's `primaryKey`.
- `fuzzRequest` takes the application's `routes` and makes a form for each route that writes, with fields generated to pass the schema its action declares with `form(Schema)`, nested fields and lists included. A field whose validator Effect cannot generate a value for, such as an email's, is filled from samples it accepts, and one nothing fills, such as a file, is left out. A new action is fuzzed as soon as it is registered, and `forms` is only for what it cannot generate. `ownership(routes, 'projects')` gives `strangerWrites` a table's primary key and the column its binding's `ownedBy` names, read from a row by property key or snake_case name. `docs/fuzzing.md`'s example names no form and no owner column now.
- An action declares its input as its first argument, `action(form(UpdateProject), (input) => Effect.gen(...))`, and its handler receives it decoded. The input is read after the route's layers and before the handler runs, as `validateRequest` reads it, and a form that fails goes back to its page with the errors, without running the handler. `form`'s options are `validateRequest`'s, such as `bodyLimit`, but `redirectTo`, and `page`: the page the form is on, one of setupWeb's paths, which a failed form goes back to when the request names no page, its placeholders filled from the route's. `setupWeb` refuses a page its route's path cannot fill, one also given as the route's `form` option, and one on a route no form posts to (a GET or a JSON route). The route table records the schema, so `routes.toJson()` lists the fields each route accepts as `input`. `validateRequest` still works, and remains the way to read input whose schema or options depend on what the action did first, such as a wizard step's `redirectTo`, or whose failure the action answers itself. The docs' examples, AGENTS.md's rule 5 and its complete action now declare their input with `form`. The lint rules know the form: `no-validation-in-endpoint` no longer takes `action(form(Schema), handler)` for an endpoint, so its handler may answer with `json`.
- The route table: each route's row in `routes.toJson()` holds every fact its registration states. That is the records its path names, with each one's table, who may load it (`ownedBy`, `publicWhen`, `"public"`, `"guarded"`, or `"unsaid"` for a binding that gives none) and whether it is someone's own; who its layers let in (`visitors`: `"signed-in"` under `RequireAuthLayer`, `"guests"` under `RequireGuestLayer` or `createGuestLayer`); how many guards and middleware decide before its action; whether it answers pages or JSON; its `cache` option and whether the default page cache may keep it; what it purges; and where a failed form goes, which a JSON route has none of. A test, a review or an agent reads who may reach a route and what it loads without reading its code. `routes.getRegistry().all()` gives the rows themselves, frozen, an endpoint's with its contract. The framework now builds each route's handler from its row. `docs/route-table.md` shows one.

### Fixed

- `docs/testing.md` said an action is tested by running it under `Effect.provide(signedIn(...))`. `signedIn` gives only the signed-in user, while an action also reads its request, its route's records and its page, and only its route scopes those records and answers a failed form. The docs now test an action through its route and run on its own only a helper that reads the signed-in user or a bound model; `src/testing.ts`'s and `BoundModels.fromModels`' examples say the same.

### Changed

- `routes.endpoint(action, options)` no longer takes a `form` option: an endpoint answers a failed form with a 422, never a page, so the option did nothing.
- A route's records load in one round trip on D1 and libsql, however deeply its path nests them: each lookup carries its parents' conditions as a subquery, so none waits for another's rows, and they go in one batch. `/orgs/{organization:slug}/projects/{project}/tasks/{task}` made three round trips before, one after another. Other databases receive the lookups at once. A guard's read still loads only the records up to the one it reads, and the rest load together after the guards.

## [1.11.0] - 2026-11-02

This release follows a review of the framework's design from 1.0 to 1.10. The code that runs each request builds one Effect runtime where it built two, runs a Cron Trigger's or Queue consumer's job with setupWeb's services directly instead of as a request to a hidden route, and gives one owner each to the application's settings, the rule for which cookies hold a session, what a response carries beside its body, the records a route loads, and why a response may not be shared. That work fixed what it found: a job closed its scoped services before its background work ended, the page cache ignored `errors.envKey`, the cache policies took a `__Host-` session cookie or one under another `cookiePrefix` for no one's own, and sign-out missed a renamed session cookie. `fuzzRequest` now reaches an application's actions, and `brokenPromises` checks more.

What an application on 1.10.0 may need to change, which `UPGRADING.md`'s "From 1.10 to 1.11" details:

- A job given to `routes.run`, `routes.scheduled` or `routes.queue` that calls `validateRequest`, `render`, `json` or a cookie's `set` no longer compiles: it read a request no job has, and failed when it ran. Pass what it needs as its input, from the route that sends it, and return a value.
- A job runs through none of the HTTP middleware, the application's `middleware` included. One that relied on middleware to set something up gets it from a layer given with `routes.provide`.
- `auth.signInLimits` with a MySQL table fails at startup, where every password sign-in answered 500: keep Better Auth's `rateLimit` table in Postgres or SQLite, or leave the limits out.
- An application that copied `docs/auth.md`'s verify-email actions answers a JSON client as the new `expired` does, with the validation failure, and a page visit as before.
- A fuzz test with `fuzzRequest` and `brokenPromises` reaches the application's actions and checks more rules, so it may find a bug it missed.

### Security

- A signed-in page's version marks its user when the user's id is a number, as Better Auth's serial ids are, so Back in a tab whose page went to another member asks the server for theirs there too. Only string ids marked their user: every member of an application with serial ids shared one mark, so their pages, cached in a tab's history, passed as each other's.
- The agent's command hook refuses a command that skips the commit gate through words it cannot read: a substitution or a variable it does not set as git, its subcommand or commit's `-n`, as `git $(echo commit) -n`, `$(which git) commit -n` or `git commit -a$(echo n)`. Each such word is tried as `git`, `commit`, `-n` and `core.hooksPath`, and as several words when unquoted, and a quoted substitution such as a commit message from a heredoc still runs. It refuses a commit written by hand too, `git commit-tree`, `git fast-import` and `git hash-object -t commit`, which run no hook, and asks the owner before a change to husky's `.husky/`, `.pre-commit-config.yaml` and `.simple-git-hooks.json`, whose switches it already refused. All three were found by a review of 1.0 to 1.10.
- The agent's command hook reads the command a program runs from an object's `args`, `argv` or `cmd` key, as `deno eval "new Deno.Command('git', { args: ['commit', '--no-verify'] }).output()"` writes it, and refuses it as it refuses `spawnSync('git', ['commit', '--no-verify'])`. It read the program's strings as one command only when nothing but commas and brackets stood between them, so that commit skipped the gate. Found by the review of the tests.

### Changed

- `routes.run`, `routes.scheduled` and `routes.queue` refuse, at the call, a job that needs a request: the request's input, state or cookies, a page, or a response to answer with. Such a job type-checked and ran against a stand-in request, so `validateRequest` found nothing and `render` and `json` built a response no one received. The type error names `requestOnlyServices` and says to pass the value in.
- The sign-in limits' statements on Better Auth's `rateLimit` table go through `dbQuery` and `dbMutation`: a statement that fails reaches the error observer as a `DatabaseError` with its span, and still fails the sign-in.
- A route's record lookups, the ones `bound()` reads, go through `dbQuery`: a lookup that fails reaches the error observer as a `DatabaseError` with its span, as an action's query does, rather than as the driver's error. It still answers 500.
- A job, from `routes.run`, `routes.scheduled` or `routes.queue`, runs with setupWeb's services directly, not as a request to a hidden route. It passes through none of the HTTP middleware, the application's `middleware` included: no page cache, origin check or session lookup, which had nothing to answer, and an application middleware that refused requests without a header no longer refuses its jobs. A job's own failures, a refused env or a failed purge among them, reject as before. A stack composed by hand, without setupWeb, still sends its jobs through a request.
- A routed request builds one Effect runtime where it built two: `effectBridge` readies the request's services as a layer, and the route builds the request's runtime from it with its own layers.
- `fuzzRequest` reaches the application's actions: three requests in ten are what a browser on the site sends, its pages and its forms with their own fields and a body that matches its `Content-Type`; four send one part of such a request another way, the target, the query, the body, the added fields or one header, so a refusal shows the part it refused; the rest send every part any way, as before. Each query piece is its own parameter, and the pieces any application may be sent, such as `redirect=//evil.test`, are drawn half the time however many the application adds. Before, each header, the body and the target were drawn apart, so a request was rarely one a browser sends: of 400 to the framework's own fuzz application, 9 wrote to its database and 7% were answered 200; now 51 write and 30% are. A failing request shrinks toward the browser's. An application's request test sees other requests from the same seed, so it may find a bug it missed.
- `sendFuzzRequest` records what the error observer sees while the request runs, as the answer's `observed`, in place of the application's own observer, and `brokenPromises` reports each defect there and each failure of background work. A defect no answer shows, such as one in work `background()` runs after its action succeeded or in shared props a page renders without, broke no rule before: only a 500 did. An application's request test may find a defect it missed.
- `brokenPromises` checks two more rules: no answer sends the visitor, by its `Location` or `X-Inertia-Location`, to another site the request named in its path, query, body, `Origin` or `Referer`; and a JSON client is one by `docs/json.md`'s rule, which also counts an `Accept` of `application/json, text/html`, a JSON body, and an `Accept` or `Authorization` without `text/html`, where it counted only an `Accept` of exactly `application/json`.

### Fixed

- A path parameter its binding's column cannot hold, such as `/projects/abc` for an integer id, answers the framework's 404, the error page or the JSON envelope, on a stack composed without setupWeb's error handlers too, where Hono's plain `404 Not Found` answered it. It is still answered before any guard or the action runs, and setupWeb's applications see the same 404 page as before.
- A route writes the cookies and headers its action queued, with `cookie(...)` or `responseHeader`, on a stack composed without `web()`, where only `web()` wrote them and they were lost. On every stack a route now finishes its response before its `cache` option reads it, so the policy sees each cookie the response carries rather than a prediction of what `web()` would add.
- `routes.run`, `routes.scheduled` and `routes.queue` keep the scoped services a builder was given with `provide` open until the background work the job started has settled, as a route does. They closed them when the job's Effect ended, so work the job handed the Worker with `background()` read a closed service, such as a released connection.
- `betterAuthLogoutAction` expires the name `auth.sessionCookie` gives, and its `__Secure-` and `__Host-` forms, when Better Auth's sign-out expires no cookie. It reached only Better Auth's default names unless it was given `cookieNames`, so an application that renamed its session cookie kept the browser signed in when Better Auth could not be reached.
- The page cache and a route's developer warnings decide that the application runs in development as the error page does, by setupWeb's `errors.envKey` and `errors.devValue`. They read `ENVIRONMENT` and `NODE_ENV` for `development` whatever `errors` said, so an application that names its environment `APP_ENV: 'local'` had pages cached on its development server, and no warning that a route's `cache` option did nothing.
- One rule decides which cookies hold a session, for the cache policies, the session lookup, Inertia's history clear and sign-out: Better Auth's cookies under any `cookiePrefix`, and the name `auth.sessionCookie` gives, each also under `__Secure-` and `__Host-`. Each place had its own. The cache policies counted only `better-auth.` names and their `__Secure-` forms, so a request carrying a `__Host-` session cookie, or one under another `cookiePrefix`, counted as someone's own only once the session lookup found its session, though the history clear took the same cookie for a session. With `auth.sessionCookie: 'sid'`, the session lookup asked Better Auth for any cookie whose name ended in it, such as `notsid`; it now asks for a request carrying a session token, Better Auth's included. And when Better Auth's sign-out expired no cookie, `betterAuthLogoutAction` expired only `better-auth.` names and their `__Secure-` forms; it now also expires every session cookie the request sent, and each name's `__Host-` form. `tests/session-cookies.test.ts` pins every place's answer for eleven names. A name `auth.sessionCookie` gives is expired on sign-out only when passed as `cookieNames`, as before.
- Without `auth.share`, the user pages receive takes its `id` from `auth.session` when that id is a number, as Better Auth's serial ids are, in the page and in `WebPage`'s `auth.user` type. The default's text id refused a serial one, so every signed-in page of such an application failed with `setupWeb's auth.share schema does not match the signed-in user` until it declared `auth.share`. An application whose ids are text sees the same `auth.user` as before.
- `setupWeb` refuses `auth.signInLimits` with a MySQL table, naming Postgres and SQLite: each sign-in is counted in one `INSERT ... ON CONFLICT DO UPDATE ... RETURNING`, which Drizzle's MySQL builder lacks, so every password sign-in failed with a 500.
- `docs/auth.md`'s verify-email actions answer a JSON client that fetches the link's page without its token, or posts one that expired, with the validation failure, a 422 in the JSON envelope, where they sent it to sign in, breaking the rule `brokenPromises` checks that a JSON client is never sent to sign in. A page visit still lands on sign-in with `?error=link_expired`. fieldops copied the pattern and its sweep of every page found it. The template in `tests/better-auth/app.ts` now answers an expired verification link as the docs do, and its seam tests check both answers and send each of its sign-in, sign-up and emailed-link pages and forms, from a visitor and a member, as a page load, an Inertia visit and a JSON client, through `brokenPromises`.
- `fuzz` shrinks a property that throws, as an `expect` or the code under test does, and prints its replay token and why, `threw Error: ...`, as for one that returns why. It reported the first input that threw, unshrunk and with no token.
- The framework's own tests check what each says it does. A review that planted 2,065 small bugs across 30 of its source files found 22% that no test caught, some of them changing nothing a test could see, and tests that passed for another reason than their name; each fix below fails on a bug the test before it let through. `dbTransaction`'s tests check that its Effect runs on the transaction's client, as one database connection hid. The cache's freshness test keeps entries as Workers KV does, so `cache()` alone decides that one exactly `ttl` old is stale. The security tests send a method override as the record's owner, check a partial reload of a page a shared cache keeps, and write to a route that asks to be cached. A composite scope is tested by a row that differs only in its tenant, a sign-in that names no account by the limits' own message, `password()` by an input that breaks each rule alone, and `after` and `before` at their own date. New tests cover sign-out's `__Secure-` and `__Host-` cookies, which a browser applies only with `Secure`, a page version that only starts with the assets', IPv6 addresses with zero groups, a body of exactly `bodyLimit`, the command hook's `watch`, `deno eval`, `pnpm exec` and `yarn workspace`, and an `ownedBy` column that references another column of the users table. The fuzz properties over lasting state build their sequences with `stepsOf`, and check that the flash reaches the page a redirect lands on, that the data cache and the page cache serve what they keep, and, for requests, that a refusal answers as a missing record does and a quarter reach their actions: each finds again a bug planted on main that the property before it missed.
- `setupWeb`'s refusal of an `ownedBy` column that references another column of the users table than `id`, such as `user.email`, names that column and says to point the reference at `user.id`. It said the column references "user", not "user", and told the application to scope the binding under a parent row it does not have.
- `fuzz` says so when the case it reports holds when run again, `Refused: nothing when run again`, as a case that failed on what the cases before it left does, such as a rate limit's count or a cache entry: start each case from fresh state. It printed that case with no reason, and its replay token, which runs the case alone, passed.

### Deprecated

- `webContext(c)`'s `signedIn` and `readRequestState`, and the page cache's `dynamic`: one recorder now keeps why a response may not be shared, and each cache reads it. They still hold the same values; 2.0 removes them.
- `webContext(c).runtime`: a route builds the request's one runtime itself. The field still gives a runtime of the request's services, built only when read; 2.0 removes it.
- `webContext(c)`'s `errorBoundary`, `signInPath`, `homePath`, `bodyLimit`, `schema`, `bindings` and `sessionCookies`: copies of the application's setupWeb configuration, which the framework now reads from one value it builds once. They still hold the same values; 2.0 removes them.

## [1.10.0] - 2026-11-01

This release adds `stepsOf` to `@popcomputer/web/fuzz`, the sequences of steps a property over a lifecycle runs, of every length up to its `maxLength`, and builds `textOf` on it. Effect's `Arbitrary.array`, which `docs/fuzzing.md` used, kept sequences to two or three steps, and an application whose type check runs the Effect language service couldn't use it at all.

What an application on 1.9.0 may need to change, which `UPGRADING.md`'s "From 1.9 to 1.10" details:

- A fuzz test that builds its sequences with `Arbitrary.array`, or its steps with `Arbitrary.all`, as `docs/fuzzing.md` showed, moves to `stepsOf`, which its type check accepts.
- A property using `textOf` sees other text from the same seed, so it may find a bug it missed.

### Added

- `stepsOf(step, { maxLength })` in `@popcomputer/web/fuzz`, the sequences of steps a property over lasting state runs: each sequence's length is drawn evenly from none to `maxLength`, 12 unless given, and a failing one shrinks by dropping each step it does not need, then moving each step toward its first choice. A step is a generator, such as `pick(['finish', 'invoice', 'signOff'])`, or a record of generated fields. Effect's `Arbitrary.array`, which `docs/fuzzing.md` used, grows with the run, from no steps in the first to ten in the last whatever its `maxLength`: over twelve steps it averaged 2.4, and in the 300 runs `fuzz` gives it missed a bug three steps deep from 4 seeds in 10. `stepsOf` averages 5.6 and finds that bug from each of them, shrunk to its three steps. `AGENTS.md`'s rule 12 and `docs/which-api.md` name it for a lifecycle.

### Fixed

- `textOf(pieces, maxPieces)` gives text of every number of pieces up to `maxPieces`, 3.7 on average for the default 8. Built on `Arbitrary.array`, it gave 2.3, and never more than ten whatever `maxPieces` said. A property using it sees other text from the same seed, so it may find a bug it missed.
- `docs/fuzzing.md`'s steps over lasting state build their sequences with `stepsOf`, and none of its examples uses `effect/Arbitrary`, which Effect marks unstable: an application whose type check runs the Effect language service, as `AGENTS.md` asks, failed on the cart's `Arbitrary.all` and `Arbitrary.array` and on `Arbitrary.map` with TS377136. A test of an API adds its key in the property, to the request it sends and checks.

## [1.9.0] - 2026-10-30

This release fixes a gap in the sign-in limits: an IPv6 client could send each password guess from another address in its network and never be slowed by the per-address limit, the gap Better Auth's CVE-2026-45364 describes in its own limiter. `auth.signInLimits` now counts an IPv6 client by its network, its /64 unless `ipv6Prefix` says otherwise. The per-account limit was never affected. The README and npm's description also say what the framework is.

What an application on 1.8.1 may need to change, which `UPGRADING.md`'s "From 1.8 to 1.9" details:

- One whose users share an IPv6 network, such as an office's /64, finds them sharing one per-address sign-in budget, as people behind one IPv4 address already do. `auth.signInLimits.ipv6Prefix` sets the network's size, and 128 counts each address alone again.

### Security

- `auth.signInLimits` counts an IPv6 client's sign-in, sign-up and password calls by its network, the first 64 bits of its address, so one client can't guess without limit by sending each guess from another address it owns. It keyed the Rate Limiting binding on the exact text of `CF-Connecting-IP`, and an ISP or a host gives each customer a /64: 2^64 addresses, each a fresh count. An IPv4 address carried in IPv6, `::ffff:203.0.113.7`, counts as that IPv4 address, and every spelling of one IPv6 address, upper case, zero-padded or with a zone, as one. Better Auth's own limiter had the same gap (CVE-2026-45364, GHSA-p6v2-xcpg-h6xw); `tests/security/production.test.ts` replays it.

### Added

- `auth.signInLimits.ipv6Prefix`, the bits of an IPv6 address that name the client its sign-in limit counts: 64 unless given, 48 or 56 where a provider gives each customer more, 128 for each address alone. `setupWeb` refuses one that is not a whole number from 1 to 128.

### Changed

- The README's first screen says what the framework is in the words of someone choosing one: a batteries-included Effect framework for full-stack apps on Cloudflare Workers, in the spirit of Laravel, with Hono, Inertia and React, Better Auth, and Drizzle on D1 or Postgres. Three reasons follow, then the template and the setup prompt for building with an AI, and it links to [web.popcomputer.com](https://web.popcomputer.com). It opened with "Effect-native, server-driven web applications on Hono", which named neither Workers nor what an app gets, and npm shows the same text.
- `package.json`'s `description` says the same, its `homepage` is https://web.popcomputer.com rather than the README on GitHub, and its `keywords`, which npm's search reads, name the parts and what the framework is for, such as `full-stack`, `cloudflare-workers`, `d1`, `better-auth`, `drizzle`, `laravel` and `ai-agents`. They were `hono`, `inertia`, `spa`, `react`, `cloudflare` and `workers`.

## [1.8.1] - 2026-10-30

Nothing an application on 1.8.0 needs to change. Signing out, up or in through `betterAuthRedirect`, `betterAuthCall` or `betterAuthLogoutAction` works in a browser at every address the Worker answers, such as a Version URL, where Better Auth refused the form's origin and a sign-out left the session live. An application whose own tests turn Better Auth's origin checks on finds `testBrowser` sending `Origin`, as a browser does.

### Fixed

- `betterAuthRedirect`, `betterAuthCall` and `betterAuthLogoutAction` work in a browser at every address the Worker answers, such as a Version URL from `bun run preview` or a tenant's hostname. They send the call to Better Auth at its `baseURL`, and the form's `Origin` and `Referer` still named the address it was posted from, which Better Auth, trusting only its `baseURL`, refused: signing out there cleared the browser's cookies but left the session live until it expired, and signing up or in there, by password, magic link or emailed code, answered `Invalid origin`. A form posted from the address the request reached, which setupWeb's cross-site check finds same-origin, now has its `Origin` and `Referer` moved to `baseURL` with the call. Another site's `Origin` reaches Better Auth as it came, so its `trustedOrigins` still decide; a site setupWeb's `verifyOrigin.allowedOrigins` lets post is not trusted by Better Auth for that. The demo template's `trustedOrigins: (request) => [new URL(request.url).origin]`, which never saw the address a forwarded call came from, now matters only to `betterAuthHandler()` routes.

### Changed

- `testBrowser` sends `Origin` on every request but a `GET` or `HEAD`, as a browser does: the origin of the page it last showed, or of the request's own URL, unless the test gives one. Better Auth skips its origin and CSRF checks under a test runner unless `betterAuth({ advanced: { disableOriginCheck: false, disableCSRFCheck: false } })` says otherwise, and the package's Better Auth tests now run with them on, as a Worker does.

## [1.8.0] - 2026-10-30

This release lets an application's routes and actions change while Vite's dev server runs its Worker, and widens two lint rules to a page's components. `@popcomputer/web/vite`'s `reloadWorkerModules()` runs the Worker's modules afresh when one of them changes, where an edit to `src/routes.ts` or an action had every request fail with `GET /login is registered twice` until the dev server restarted. `no-server-imports-in-pages` reports server code a component under `src/components/` or `src/layouts/` imports, and `no-module-level-mutable-state` passes such a component's module state, as it passes a page's.

What an application on 1.7.0 may need to change, which `UPGRADING.md`'s "From 1.7 to 1.8" details:

- One whose Worker runs in Vite's dev server, as the demo's does, adds `reloadWorkerModules()` to `vite.config.ts`'s plugins.
- One whose component under `src/components/` or `src/layouts/` imports server code, such as `drizzle-orm`, `@popcomputer/web/effect` or the schema, passes what it shows as props from its page.

### Added

- `@popcomputer/web/vite`, whose `reloadWorkerModules()` Vite plugin runs the Worker's modules afresh, on a new app, when one of them changes under Vite's dev server, as the demo's `bun run dev` runs it with Cloudflare's Vite plugin. The routes register once, when `src/routes.ts` runs, and Vite's hot update ran again only the modules that import the changed file, up to the Cloudflare plugin's Worker entry, which accepts it: an edit to an action or to `src/routes.ts` ran `src/routes.ts` again on the routes `src/app.ts` had already made, and every request failed with `GET /login is registered twice` until the dev server restarted. The Worker's main module, such as `src/worker.ts`, and the browser's modules keep Vite's hot updates, so the Cloudflare plugin still restarts the dev server when what the Worker exports changes. A route registered twice in one load is still refused, and that error's hint now names the plugin. An application whose Worker runs in Vite's dev server adds it to `vite.config.ts`'s plugins, as `docs/installation.md` shows; Vite 6.1 or later, an optional peer.

### Changed

- `no-server-imports-in-pages` also reports server code imported by a file under `src/components/` or `src/layouts/`, at any depth and with any extension, other than a test. It covered only `src/pages/` and files importing `@popcomputer/web/react`, and a page's sub-component needn't import that, so `src/components/admin/office/InvoiceCard.tsx` importing `drizzle-orm`, `@popcomputer/web/effect` or `../../../schema` passed, and shipped it to the browser. Type-only imports still pass. An application may see new reports: pass what the component shows as props from its page.
- `no-module-level-mutable-state` passes a file under `src/components/` or `src/layouts/`, as it passes pages: the module runs in one visitor's browser, so its state is that visitor's. It reported a component's module-scope `let`, or a `Map` its hook changes, unless the component imported `@popcomputer/web/react`.

## [1.7.0] - 2026-10-30

This release fixes four security issues in the state the framework keeps between requests, and gives applications the tools its fuzz suite runs on. `docs/state-machines.md` now models that state in TLA+, which TLC checks over every order of its steps, and the fuzz suite runs sequences of steps against the real code. Between them they found guesses sent together that a sign-in count let past, Back in one tab showing a previous member's pages from history, an emailed magic link that a mail scanner's fetch used up, and a sign-in redirect that left the site. Each fix is below, with tests that fail on 1.6.0. `@popcomputer/web/fuzz` gives an application's own tests the same tools.

What an application on 1.6.0 may need to change, which `UPGRADING.md`'s "From 1.6 to 1.7" details:

- One with Better Auth's magic-link plugin emails a link to a page whose button posts the token, as `docs/auth-plugins.md` shows, rather than signing in on the link's GET or emailing Better Auth's own `url`.
- One that calls `tagCache` from work that outlives its action, such as `background()`'s, calls it in the action: it now fails with a defect.
- One whose `auth.signInLimits.failures` reads a setting that may be missing gives it a value: `setupWeb` refuses a `max` that is not a whole number of at least 1, and a `window` or `cooldown` that is not a positive duration.

### Security

- `intendedUrl` refuses a `redirect` whose dot segments resolve to a path beginning `//`, such as `/%2e//evil.test`, as `sameOriginReferer` already refuses such a Referer. It checked only the text's first characters, and a browser resolves `/%2e//evil.test` to this site's path `//evil.test`.
- `auth.signInLimits` counts each password sign-in against its account in one statement before its password is checked, unless the account is cooling down, and a successful sign-in deletes the count. It read the count before Better Auth's call and wrote it after, so guesses sent together were not counted against each other: twelve at once against an account with `max: 3` all had their passwords checked, bounded only by the Rate Limiting binding at each Cloudflare location. A count also lasts `failures.window` past the end of its cooldown, so the longest cooldown comes again with each further guess. The window ran from the last failure, so a cooldown was spent toward it, and the longest one ended as the count did, handing back `max` fresh guesses: with the defaults, 14 guesses every half hour for as long as the guessing went on. Each sign-in now writes the account's row, where only a failure did.
- A signed-in page's Inertia `version` names its user: the assets' version, `~`, and 12 hex digits of a hash of the user's id, which `render` gives as `RenderOptions.userId`, and `web()` takes such a version as current. Inertia shows a page from a tab's history only when its version is the current page's, and asks the server otherwise, so Back in any tab whose page went to another member, or to a guest, shows none of the previous member's pages. The one-time clear reached only the tab that showed the first page after the switch: another tab whose next page went to the new member still decrypted the previous member's pages from history, and under `history: { encrypt: true }` a session cookie that simply expired cleared nothing.
- The Better Auth template's emailed sign-in link opens a page whose button signs in, as its verify-email link does: `docs/auth-plugins.md` and `AGENTS.md` email a link to a page that a GET renders, whose button posts the token to the action that calls `magicLinkVerify`. The documented action took the token on a GET, and Better Auth's token signs in once, whoever sends it, so a mail scanner's or a link preview's fetch held the member's session and left their own click on an expired link. An application that signs in on its magic link's GET splits it so.

### Added

- `@popcomputer/web/fuzz`, the tools the package's own fuzz suite runs on, for an application's fuzz tests to build on. `fuzz(arbitrary, holds, { runs })` checks a property on inputs from Effect's generators, from a fixed seed so a commit gate is repeatable, and prints the shrunk case, why it was refused and a replay token (`FUZZ_RUNS`, `FUZZ_SEED=random`, `FUZZ_REPLAY`). `fuzzRequest({ paths, params, people, forms })` generates requests to the application's declared paths, each placeholder filled from `params`, which its type requires for every placeholder, and each form with fields added, from each person and a signed-out visitor, with hostile path spellings, queries, bodies and headers; `sendFuzzRequest` sends one. `brokenPromises` lists how an answer broke the framework's rules (a 500, another site's write not refused, a signed-in answer a shared cache may keep, a JSON failure outside the envelope, an Inertia write not redirected with a 303), `leaks` a person's private text shown to anyone else, `strangerWrites` rows changed by someone other than their owner, and `refusedWrites` rows a 4xx changed. `docs/fuzzing.md` gives a complete request fuzz test to start from. `no-testing-in-production` reports an import of the entrypoint outside tests.
- `docs/state-machines.md` lists the state the framework keeps across requests, from an account's sign-in count to Inertia's history, and the rule each keeps, with TLA+ models of five of them in `docs/state-machines/`, which TLC checks over every order of their steps within small bounds.
- `cacheSet` takes the Effect that reads its value, `cacheSet(key, summarizeProject(id), ProjectSummary, { ttl, tags })`, and reads the tags' generations before it runs the read, as `cache` does, so a write whose purge runs during the read leaves the entry a miss. Given a value read earlier, `cacheSet` cannot know when it was read, and one read before a write whose purge ran first stays until its `ttl`.

### Changed

- `tagCache` called after its route has stored the response, by work that outlived the action such as `background()`'s, fails with a defect naming the call, as a late `purgeCache` does. It added the tags to a set nothing read again, so the response it meant to tag was never purged by them.

### Fixed

- `href` and `redirect` leave a placeholder unfilled for text with a lone surrogate, which no URL can carry, as they do for `..`. `encodeURIComponent` threw on it, so one stored value a JSON body set, such as `"\ud800"`, failed every page and job that listed it.
- `setupWeb` refuses `auth.signInLimits.failures` whose `max` is not a whole number of at least 1, or whose `window` or `cooldown` is not a positive duration. A `NaN`, such as `Number()` of a variable that is not set, turned the cooldown off without a word.
- A session cookie that a response expires with an `Expires` date already past ends the session for the history's clear, as `Max-Age=0` and an empty value do.
- `cacheGet` reads an entry as absent once one of the tags it was stored with has been purged since, as `cache` does, and `cacheSet` with `tags` records their generations. `cacheGet` returned an entry whatever its tags, so the old value of a record a route had written and purged; and `cacheSet` dropped its `tags`, so a purge never invalidated its entry and `cache` with the same tags never read it. `cacheSet` records the generations as they are when it runs, so a value read before a write whose purge ran before `cacheSet` is still stored as current: compute a tagged value through `cache`, which reads them before it computes.
- An endpoint reads its body through the schema's JSON form, as `call` sends it and `openApi` describes it: a `Date` field takes its ISO string. It read the body with the schema itself, so a contract with a `Date` in its body refused every `call`, which sends the date as a string.
- `call` leaves out a body field the struct may leave out, when the caller leaves it out or gives it as `undefined`. It sent `null`, which a field that may also be null, `S.optional(S.NullOr(...))`, reads as a value: an update meant to leave the field alone cleared it.
- `call` sends the fields of an object made with no prototype, such as one from `Object.create(null)`. It sent none of them, and threw for a required one.

## [1.6.0] - 2026-10-25

This release fixes what a second security audit found in the changes 1.5.0 made: one medium and sixteen low findings, and six leads. Each fix was proven by re-running the audit's own reproductions on 1.5.0 and on this release. It also adds lint rules for mistakes the types cannot see, and the agent fence, which runs the framework's checks before every commit and before an agent's commands.

What an application on 1.5.0 may need to change, which `UPGRADING.md`'s "From 1.5 to 1.6" details:

- `webLint()` turns on five new rules as errors and one as a warning: fix what `bunx oxlint` reports.
- One whose browser code sets a plugin's user field through Better Auth's API, such as signing up with the username plugin's `username`, names it in `betterAuthHandler`'s `settable`: `betterAuthHandler({ settable: ['username'] })`.
- One that adopted 1.5.0's single GET verify-email action splits it into a page and a POST, as `docs/auth.md` shows.
- One that came from 1.4 under 1.5.0's guide ends, once, the sessions 1.4's template gave users whose address nobody proved.
- One with `auth.signInLimits` and Better Auth's `rateLimit: { storage: 'database' }` sets `storage: 'memory'`: every request fails until it does.
- One that merges a layer beside a guard, or provides a guard that reads a record under a guarded one before that record's own guard, provides the guard on its own, first.
- One using Better Auth's organization plugin refuses slugs that are not `alphaDash` in its `organizationHooks`.

### Security

- `betterAuthHandler` refuses the user fields Better Auth's plugins add, such as the phone-number plugin's `phoneNumber` and the username plugin's `username`, unless `settable` names them, as it refuses the application's own `input: true` fields. It read only `user.additionalFields`, while Better Auth's sign-up takes every plugin's user fields too, so `settable: []` let a visitor sign up with someone else's address and a phone number they held. The phone-number plugin's verify signs in whoever holds the number's code without reading `emailVerified`, and the owner's first magic-link sign-in left the number on the account: the registrant's next texted code signed them in to the owner's verified account. `/phone-number/verify` still takes the number its code proves, and `settable`'s type now names plugin fields, so TypeScript asks for `settable` once the phone-number or username plugin is on.
- `betterAuthHandler` reads a sign-in's or a user-writing call's body the way Better Auth's own parser does, and refuses with a 415 a `Content-Type` that is not plainly JSON (`application/json` or `application/*+json`) or a form once only space and tab are trimmed. It read JSON for any type whose first part ended `+json`, and trimmed a leading U+00A0, U+000B or U+000C with `String#trim`, where Better Auth keeps them and may read a form. On Bun, one body that parses both ways could set a field `settable` refuses, or have a sign-in counted against another account than the one whose password Better Auth checked.
- A link Better Auth's `user.changeEmail` emails to a new address completes only in a browser signed in to the account that asked to move there: `betterAuthRedirect`, `betterAuthCall` and `betterAuthHandler` send a signed-out visitor to sign in. Better Auth signed whoever followed it with no session in to that account, so the address's holder landed in an account someone else controls. Their error types now include `UnauthorizedError`, which routes answer as `authorize()`'s.
- The Better Auth template's emailed link opens a page whose button proves the address: `routes.get(paths.verifyEmail, showVerifyEmail)` renders `Auth/VerifyEmail`, and `.post(paths.verifyEmail, verifyEmail)` proves it. A single GET action proved the address on any fetch of the link, a mail scanner's or a link checker's HEAD included, without its owner. An application that adopted 1.5.0's template splits its action so, as `UPGRADING.md` says.
- Upgrading from 1.4 ends, once, the sessions 1.4's Better Auth template gave users whose address nobody proved: `UPGRADING.md` gives the SQL, and how members who joined under 1.4 then prove their address. The template signed every sign-up in, so a session it gave someone who registered another person's address kept signing them in after the upgrade.
- `auth.signInLimits` refuses Better Auth's `rateLimit: { storage: 'database' }`: every request, and `routes.run`, fails with a message naming the fix, `storage: 'memory'` or Better Auth's secondary storage, as a misconfigured env does. Better Auth's database storage deletes the rows of its `rateLimit` table by age, the account failure counts among them, so an account's cooldown never grew past about a minute.
- `auth.signInLimits` counts Better Auth's `/verify-password` and `/delete-user` against the client address, as it counts `/change-password`. Both check the signed-in account's password, and were limited only by Better Auth's own per-isolate rule, so a stolen session could guess the password through them at about 100 checks per 10 seconds.
- `auth.signInLimits` counts a username sign-in against the account the username plugin's `usernameNormalization` finds, so every spelling it folds together shares one failure count. It lowercased the username instead, so with a normalizer that folds more, such as one dropping separators, each spelling of one account had a budget and a cooldown of its own.
- A route-model binding whose access option has a value that says nothing, such as `ownedBy`, `publicWhen`, `guarded` or `scope` read from an absent setting, or `public: false`, now fails when `setupWeb` is called (`WEB_RTE_606_BINDING_ACCESS_INVALID`), and on its first load in a composition without `setupWeb`. Before, such a binding was read as giving no option and loaded any record its path names for any visitor, signed out included. The `require-binding-access` lint rule reports an option written `undefined`.
- Under the default `history: { encrypt: 'signed-in' }`, every page rendered to a visitor who is not signed in now clears Inertia's history, so Back cannot re-render a signed-out user's encrypted pages, whether the session ended in that tab, in another, by its cookie's expiry, or where a prefetch or a JSON answer, such as Better Auth's client refetching the session, saw it end first. The first page after an answer that starts a new session, as signing in does, clears it too, and that signal now survives JSON answers, prefetches and the minute flash data keeps. One limit remains: a tab whose next page goes to a newly signed-in member after another tab showed that member a page keeps the previous member's history. Clearing also empties Inertia's prefetch cache, so guest pages no longer keep prefetched pages across a visit.
- A page rendered to a user that an application's own layer signs in, given as `AuthUserService` through `routes.provide(...)` or `web.services`' request layer, is now encrypted in Inertia's history and answered `Cache-Control: no-store`, as a page for Better Auth's session already was, in production as under `testEnv`. Before, such pages were kept in plain in the tab's history, so Back after that user signed out re-rendered their props. `render`'s options gain `signedIn`, which `render` sets from the action's `AuthUserService`.
- An error's structured context, which the error observer receives, no longer carries the values a URL holds: route parameter values and query values are `[redacted]`, a path with parameters is recorded as its route's pattern (`/reset/:token`), and the Referer as its origin. Before, a failed request from a password-reset page whose URL held the token, such as a password too short, handed the live token to the observer, and so to telemetry. An observer that read `context.request.url` or `context.route.params` for a concrete value now gets the redacted form.
- An error thrown by middleware in `setupWeb`'s `middleware` option, or by the framework's own setup middleware, is now answered inside the response policy: a signed-in visitor's error page gets `Cache-Control: no-store`, a guest's `private, no-cache`, the security headers, and the session cookie the lookup renewed. Before, such an error page left with none of them.
- `file(body, { contentType, filename })` now sends `Content-Security-Policy: sandbox` with a download whose type is not inert, as it already did inline: HTML, SVG, XHTML, XML, CSV, an unknown type or `application/octet-stream`. Before, a download relied on `Content-Disposition: attachment` alone, so a web view that shows an attachment in place of saving it would run an uploaded page's script on the application's origin. An application's own Content-Security-Policy header still wins.
- A request that sends more than 1000 values, such as a long list in a JSON body, is now validated up to its first invalid field, with a `form` error saying so, instead of collecting an issue for every invalid item. Before, one anonymous 1 MiB body of empty list items held hundreds of megabytes of the isolate's memory while it validated, however few fields the 422 then listed. Requests of 1000 values or fewer still report every invalid field; `validateRequest(Schema, { parseOptions: { errors: 'all' } })` keeps the old behaviour for one action.
- `href` and `redirect` leave a placeholder unfilled (`/orgs/{organization}`) for a value that cannot be one path segment, an empty one, `.` or `..`, instead of throwing. The link stays on its route and site, as 1.5.0 ensured, and one stored value, such as an organization slug of `..` that Better Auth's plugin accepts, now fails only its own link, never the page, request or scheduled job that lists it for other people. An endpoint's `call` still throws. Applications using the organization plugin should refuse slugs that are not `alphaDash` in its `organizationHooks`.
- A SQLite error other than a constraint's, such as a JSON path or an FTS5 search the database rejects, is now always a `DatabaseError`, whatever the bound value it quotes says. Before, a value reading like `UNIQUE constraint failed: ...` made it a `DatabaseConstraintViolation` that `uniqueFieldErrors` or `constraintFieldErrors` mapped to a field error, answered 409, or, in `dbQuery`, a defect. A codeless driver error counts as a constraint report only when it ends with D1's `: SQLITE_CONSTRAINT` result, so an application's own codeless Error that names a constraint is a `DatabaseError` too.

### Fixed

- A request header or the raw request read by middleware given with `routes.middleware(...)` or `prefixMiddleware(...)`, or by `setupWeb`'s `middleware`, its `database` factory or its `render` template, now keeps a route's `cache: { maxAge }` response out of shared caches (`no-store`), as a read through `RequestService` does, and a template's read keeps the page out of the default page cache. Before, such a route answered `public`, so Workers Cache could serve an API key holder's response to a visitor the middleware refuses, or one tenant's, country's or language's response to the next visitor. `pageCache: true` still caches pages behind the application's middleware.
- The default page cache no longer stores a page a guard decides for when the guard was composed into another layer before it was provided (`Layer.merge`, `Layer.provide`, `Layer.provideMerge`): every `guard(...)` keeps its page out of the cache when it decides, however it was composed, so a visitor it refuses is never served an admitted visitor's cached page. Pages under `routes.prefix(...).prefixMiddleware(...)` are no longer cached by default either, since the cache answers before that middleware runs.
- A `guarded: true` record is decided once the guard that read it has let the visitor in, not as soon as it reads it. A layer merged with a guard (`Layer.merge(guard(...), Breadcrumbs)`) no longer loads the records under the guarded one while the guard decides, and a guard that reads a record under a guarded one, provided before that record's guard or on a route without one, no longer loads both records and answers from them: both now fail with `WEB_RTE_606_BINDING_ACCESS_INVALID` before any lookup, so a visitor the guard turns away gets the same answer whether the record under it exists or not. Provide a guard on its own, before any layer or guard that reads a record under the one it decides for.
- An action that ends with `redirectNow` after a write now purges what the route's `purges` and the action's `purgeCache` name, as one that returns `redirect()` does. Before, its route purged nothing, so cached pages and data-cache entries kept showing what the write changed.
- Work an action hands to `ExecutionContextService`'s `runInBackground` or `schedule` purges what it names with `purgeCache` once it succeeds, as work given to `background()` does. Before, in a Worker, its purges were added after the route had sent its own and were never sent, so cached pages and data-cache entries kept showing what the work changed. `purgeCache` called by work that has outlived what it belongs to is now reported as a defect instead of being dropped unseen.

### Added

- `no-floating-effect` lint rule: reports a framework call that builds an Effect written as a statement, so nothing runs it (`dbMutation(...)`, `flash(...)`, `redirect(...)`, `cart.set(...)`, `Effect.log(...)`, also through `.pipe(...)`, `void` and `&&`), and `yield` without `*`. Its message says to `yield*` or return it. [Lint rules](docs/lint-rules.md) shows how to make `tsc` fail on every floating Effect with the Effect language service (`@effect/tsgo` and `"prepare": "effect-tsgo patch"` on TypeScript 7), which sees the application's own functions too.
- `no-module-level-mutable-state` lint rule: reports a module-scope `let` or `var`, and a module-scope `Map`, `Set` or array that a function changes, in an application's modules (not its tests, configuration, scripts or pages). A Worker's isolate shares them with every request it serves, so one visitor's data can reach another's; its message points to values kept in the action, `web.services({ app })` and `cache(...)`.
- `no-testing-in-production` lint rule: reports an import of `@popcomputer/web/testing` (by `import`, `export ... from`, `import()` or `require()`) from a file that is not a test (`*.test.ts`, `*.spec.ts`, `test-*.ts`, a file under `test/`, `tests/` or `__tests__/`, or the file `bunfig.toml`'s `[test] preload` names). `import type` is allowed.
- `no-server-imports-in-pages` lint rule: reports a page or component (a file under `src/pages/`, or one importing `@popcomputer/web/react`) importing server code: `@popcomputer/web`, `/effect`, `/auth`, `/env`, `/cache`, `/drizzle`, `drizzle-orm`, or the application's schema, env, db, auth, app, routes or worker module or an action. Type-only imports are allowed.
- `require-disable-reason` lint rule: reports an `oxlint-disable*` or `eslint-disable*` comment that turns off a `popcomputer-web/` rule, or every rule, without a reason after ` -- `, as `// oxlint-disable-next-line popcomputer-web/no-sql-interpolation -- the values are constants`. Oxlint parses the reason but requires none.
- `explain-security-loosening` lint rule, a warning by default: reports a setting that weakens a protection the framework gives (`routeBinding(table, { public: true })`, a non-empty `betterAuthHandler({ settable })`, `verifyOrigin`'s `allowedOrigins` or `verifyOrigin: false`, `security.headers: false`, a `bodyLimit` over 1 MiB, `history: { encrypt: false }` or `encryptHistory: false`, and `betterAuth` with password sign-in but no `requireEmailVerification: true`, or with `autoSignInAfterVerification: true`). Acknowledge one that is meant with `// oxlint-disable-next-line popcomputer-web/explain-security-loosening -- <reason>`. `webLint()` turns this rule on as a warning; the others stay errors.
- `@popcomputer/web/fence` and the `popweb-fence` command: the agent fence's checks, importing only Node's built-ins. `popweb-fence hook` runs `commandPolicy` as a Claude Code PreToolUse or Cursor beforeShellExecution hook, or on a command line piped to it: it refuses a command that skips the commit gate (`--no-verify`, `git commit -n`, `HUSKY=0`, `LEFTHOOK=0`, a changed `core.hooksPath`, a write into `.git/hooks`), however the line spells it, and asks the owner before one that deploys, touches remote data (`wrangler d1 migrations apply --remote`, `wrangler d1 execute --remote`), changes secrets (`wrangler secret put`), publishes or pushes, following `sh -c`, `&&` chains, env prefixes, `npx` and `bunx`, and the package.json scripts a runner names. `filePolicy` refuses an agent's edit of `.git/hooks` and asks before one of the fence's own files. `popweb-fence debt` lists every lint and diagnostic disable directive with its reason and counts them; `--check` fails when the count differs from the committed `lint-debt.json`, and `--update` never raises it without the owner's `--allow-increase`, so the debt only shrinks.
- `docs/agent-fence.md`: the agent fence in an application. A commit gate to copy (`.githooks/pre-commit`, or `lefthook.yml`) runs the type check, the lint rules, the tests and `popweb-fence debt --check` before every commit; `.claude/settings.json` and `.cursor/hooks.json` run `popweb-fence hook` before each shell command and file edit; and the debt report keeps `lint-debt.json`, whose count only shrinks.
- `AGENTS.md` says that when an enforced check and a paragraph disagree, the check wins and the paragraph gets fixed, and asks for the lint rule before the cleanup when a bad pattern recurs. Its new "Boundaries and sign-off" section, for an application to copy into its own `AGENTS.md`, lists what an agent changes alone and what needs the owner: deploys, remote D1 migrations, secrets, publishing, pushing, loosening `oxlint.config.ts` or a `webLint` severity, raising the debt count, and widening a binding's access, `settable`, `allowedOrigins`, `bodyLimit` or `history.encrypt`. Rule 12 asks that a new test fail when the behaviour it covers is reverted: plant the bug first.

### Changed

- `WEB_RTE_606_BINDING_ACCESS_INVALID` for a guarded binding now says the route's records were asked for before a guard read the binding and let the visitor in, and its fix names a layer merged beside the guard and a guard that reads a record under the binding as reads that must come after it.

### Verification

- 1449 tests pass, on Better Auth 1.7.10 and Effect 4.0.5. Each of the audit's 23 items was re-run against 1.5.0 and this release: each reproduces on 1.5.0 and not here.

## [1.5.0] - 2026-10-23

This release fixes what a security audit of 1.4.2 found: one high, five medium and eleven low findings, and ten of its eleven leads. Each fix was proven by re-running the audit's own reproductions on 1.4.2 and on this release. The eleventh lead needed no change: Workers Cache keeps a cached route's variants apart, as `docs/page-cache.md` now explains.

An application built from `docs/auth.md`'s `createAuth` adds `requireEmailVerification`, an email sender and a verify-email action, as its "Proving an address" section shows: sign-up then signs no one in until the emailed link is followed.

What else an application on 1.4.2 may need to change:

- One that copied the quick start declares `APP_URL: variable(S.String)` in `src/env.ts` and passes it to Better Auth as `baseURL` (or gives Better Auth `baseURL: { allowedHosts }`), as `docs/setup.md` now does.
- One composed by hand (`docs/lower-level.md`) puts `webDefaults()` first in its stack.
- One whose access check runs in a layer not made with `guard()`, or in Hono middleware added after `setupWeb`, gives those routes `cache: 'private'`; routes a `guard()` or `routes.middleware(...)` decides for are no longer default-cached. One that passes `setupWeb` a `middleware` option and wants the default page cache sets `pageCache: true`.
- One whose API clients authenticate with `Basic` from another origin lists that origin in `security.verifyOrigin.allowedOrigins`.
- One that builds a URL from a name a visitor chose validates it with `alphaDash`: `href()`, the redirect helpers and an endpoint's `call()` now throw for an empty, `.` or `..` placeholder value.
- One whose forms upload files over 1 MiB, or whose API takes JSON bodies over it, passes `bodyLimit` to those actions' `validateRequest`, or to `setupWeb` for every action.
- One whose jobs call `purgeCache` makes them safe to repeat: a failed purge now fails `routes.run` and `routes.scheduled`, and leaves a queue message for the queue to retry.

### Security

- A form or query field named like a method every object inherits, such as `hasOwnProperty[call]=x` or `toString.call=x`, no longer writes onto that method. Nesting read each name through the prototype chain and descended into any object, functions included, so one request from a signed-out visitor to any route that calls `validateRequest`, such as a sign-in form, set the value on `Object.prototype.hasOwnProperty` or `Function.prototype.call`, shared by every request the isolate serves: Drizzle reads rows through `Object.prototype.hasOwnProperty.call`, and every database-backed request answered 500 until the isolate was recycled. Nesting now writes only to objects it made for the request. `validateRequest` drops a JSON body's `__proto__` key, which under `onConflict: 'last-wins'` set the merged input's prototype and so supplied any field the schema declared, and a field named like an inherited method, such as `toString`, is no longer a source conflict.
- A form or query field's list index more than 20 past the number of items sent stays a key, so the field fails to decode as a list, as qs's `arrayLimit` bounds it (CVE-2014-7191). Each list was as long as its largest index, up to 9999, at every level of a name up to 31 deep: a 9 KB urlencoded post from a signed-out visitor held 139 MB of heap while it was validated in Bun, and 16 KB held 273 MB in Node. A form whose rows can be removed must renumber the rows it sends.
- `email` and `nullableEmail` check a failing dotted domain in linear time. Their pattern retried every `.` of a domain that failed against the rest of the value, so the time grew with the square of its length: a 32 KB email field from a signed-out visitor took about 0.5 s, and 64 KB about 2.2 s, on the thread that serves every request, before the sign-in limits counted the post. Both validators now share one pattern that accepts exactly what the old one did.
- The default page cache keys the Inertia page object only on `X-Inertia: true`, as `web()` decides an Inertia visit. It chose the Inertia key for any `X-Inertia` header, while `web()` answers any other value (`1`, `false`, `TRUE`, empty) with the HTML document, so one guest request with such a value stored the HTML document under the key every guest's in-app navigation reads, until the entry expired. Any other value now bypasses the cache, and a response is stored only under the key of the variant it is.
- An Inertia visit is sent to another site only at an `http:` or `https:` URL, and a redirect from an action to any other scheme is a defect that answers 500. `web()` answered an Inertia visit redirected to `javascript:` or `data:`, whose origin is never the application's, with 409 and `X-Inertia-Location`, which Inertia's client assigns to `window.location.href`: an action that redirected to a URL a visitor chose, such as a form's `next` field, which no browser follows as a `Location`, ran that visitor's script on the application's page once the form was posted by Inertia. `redirect()`, `redirectNow()`, `back()` and `Redirect.to()` now refuse every scheme but `http:` and `https:`, read the way a browser reads it, and the url validator shares the same check.
- `back()` and the redirect after a failed form no longer follow a same-origin `Referer` whose path begins `//`, such as that of a page at `https://app//evil.test/x`, whose path a browser reads as a `Location` on another host. The framework serves its error page at such a path, and a form posted from it went back to evil.test; such a `Referer` now gives the fallback, as `intendedUrl` already did.
- `href()`, and so the redirect helpers, and an endpoint's `call()` throw for a placeholder value that is empty, `.` or `..`, which in an action is a defect that answers 500. Encoding leaves these three as they are, and a URL drops a `.` segment and the segment before a `..` one, and makes `//host` of an empty first segment: a label a member named `..` sent an admin's `call()` to archive the whole project, and `redirect('/{owner}/{repo}', input)` with an empty `owner` sent the visitor to the host `repo` named.
- `file()` shows a body without a `filename` as it is only when its type is an image other than SVG, a PDF, plain text, JSON, audio or video; every other inline body gets `Content-Security-Policy: sandbox`, unless the response's `headers` set their own policy. It sandboxed only the types it listed as running script, and `text/rdf`, which Firefox has read as XML, was not one. `text/rdf` is now one of `ACTIVE_CONTENT_TYPES`, so a family such as `text/*` accepts it only when named.
- `RequestService.raw()`, and the context `web.services`' request callback receives (`c.req.header`, `c.req.raw`, `c.req.url`), mark the page dynamic, as `header()` already did. A route with `cache: { maxAge }` that read `X-Api-Key` through `raw().headers` answered `public, max-age=60` with the key holder's data, and a service built from `X-Tenant` let a shared cache hand one tenant's response to another.
- The default page cache no longer caches a route a guard or route middleware decides for. It answered before they ran, so after one admitted visit a refused visitor got the guarded page as `200 X-Popweb-Cache: HIT`. With `setupWeb`'s `middleware` option, pages are cached only when the application sets `pageCache: true`. `privateByDefault` gives `no-store`, not `private, no-cache`, to a signed-in response that sets no Cache-Control.
- Every use of the request's `DatabaseService` marks the page dynamic, whatever its client connects through. The default page cache saw only bindings such as D1 or Hyperdrive, so a page reading records through a client built from a connection string was stored, and kept showing a record its owner had made private or deleted to every cookieless guest until the entry expired. A route's own `cache: { maxAge }` option still keeps its data reads for its fixed time.
- A route with `cache: { maxAge }` decides its cache headers after the cookies and headers `web()` writes for it: `cookie(...).set`, Better Auth's session cookie and `set-auth-token`, `flash(...)`, the flash cookie a request carried, and a revoked session's expiry. It sent `public` beside such a `Set-Cookie`, so a shared cache could hand one visitor's session or cookie to the next. A response that sets a cookie now answers `no-store`, and a stricter `Cache-Control` an action added with `responseHeader` wins.
- `cache: 'private'` sends its own `private, no-cache` (or `no-store` when the request is signed in or the response sets a cookie), as `cache: 'no-store'` already did. It relied on `setupWeb`'s `privateByDefault`, so a hand-composed application sent signed-in pages and `cache: 'private'` routes with no Cache-Control at all.
- A route binding whose `publicWhen` gives a column the value `undefined` is refused when `setupWeb` is called and when a route compiles its bindings (`WEB_RTE_606_BINDING_ACCESS_INVALID`, naming the column), as an empty `publicWhen` is. On a SQLite boolean column (D1, libsql, bun:sqlite) Drizzle compared it as `false`, so the route served the binding's private records to anyone. The `require-binding-access` lint rule reports a `publicWhen` value written `undefined` or `void 0`.
- `betterAuthHandler` refuses the user fields not named in `settable` on Better Auth's email-OTP sign-in (`/sign-in/email-otp`) and phone-number verification (`/phone-number/verify`), as it does on sign-up and update-user. Both plugins create the user on first use from the rest of the body, so a visitor with an inbox or phone they control could set an `input: true` field the application validates only on its own forms. A body the framework cannot read is refused with a 415.
- The cross-site write check passes a request with an `Authorization` header only for a scheme a browser never attaches by itself, such as `Bearer`. `Basic`, `Digest`, `Negotiate` and `NTLM` credentials are checked like a cookie, since a browser resends the ones it cached for the application, as behind a Basic-auth staging gate, with a form another site posts.
- A failed validation hands the error observer each field's message, path and code, but no value the request sent. A sign-up password a rule refused, both passwords of a mismatched confirmation, and the session cookie and bearer token sent to an endpoint whose `headers` rule failed all reached `EffectErrorObserverService`, the integration point for Sentry and PostHog, in production, though every response already left them out. `FieldError.value` is now optional.
- A failed validation lists at most 100 fields, then a `form` error saying more were invalid, and `maxItems` and `minItems` count a list before decoding its items. Each invalid item was a field of its own, with no limit: a 0.5 MB body of invalid list items from any visitor held 110 MB of heap in Bun and 171 MB in Node while it was answered.
- `validateRequest` reads at most 1 MiB of a request body, or setupWeb's new `bodyLimit`, and refuses a larger one with a 413 (`WEB_VAL_007_BODY_TOO_LARGE`) for a JSON client and the form's `form` error for a page. A declared `Content-Length` over the limit is refused before a byte is read, and a body without one stops being read at the limit. Bodies were read whole before: a 64 MiB upload from a signed-out visitor to a form whose `upload` allows 1 KB raised the isolate's memory by 256 MiB in Bun. An action that takes larger uploads passes `validateRequest(Schema, { bodyLimit })`.
- `betterAuthHandler` reads at most setupWeb's `bodyLimit` (1 MiB unless set) of a request body and answers a larger one with a 413 before Better Auth reads it, the same way: a declared `Content-Length` over the limit is refused before a byte is read, and a body without one stops being read at the limit. The handler read a sign-in's or sign-up's body whole to check it, and Better Auth read whole every body it was handed, so a signed-out visitor could post a body of any size to `/api/auth/*`.
- A page rendered to a signed-in request is encrypted in the browser's history, and the first page after the session ends clears it. `render()` could not set Inertia's `encryptHistory` or `clearHistory`, so after a member signed out, the next person at the same browser could press Back and see the member's pages and props. setupWeb's and `web()`'s new `history` option changes the default, `render(component, props, { encryptHistory, clearHistory })` decides for one page, and the new `HistoryConfig` type is exported. Inertia encrypts only in a secure context (HTTPS or localhost).
- `web()` applies `privateByDefault`'s policy to what it answers when no `privateByDefault()` runs around it, so a Worker composed as the 1.4.2 `docs/lower-level.md` showed no longer sends signed-in pages, cookie-reading pages and JSON answers with no Cache-Control. A Cache-Control already present is kept, and under setupWeb or `webDefaults()` nothing changes.
- A guard's read of a guarded record loads only that record and those before it in the path. It loaded every record the path names, so on `/orgs/{organization:slug}/projects/{project}` a guard that turns strangers away answered 403 for a project that exists and 404 for one that does not, and a signed-in stranger could probe what an organization holds. The records under it load on the first read after the guards, and an admitted request runs no more queries than before.
- `purgeCache(...)` inside `background(...)` is sent in a Worker. The route took its pending purges once, right after the action, so a tag the work named later was never purged, and anonymous visitors went on reading a record its owner had just hidden until its `ttl` or `maxAge` ran out. Background work now purges what it names once it succeeds, and a failed purge is reported as the work's failure.
- `routes.run`, `routes.queue` and `routes.scheduled` fail when the cache purge after a job fails. `routes.run` recorded the job's success before the purge ran, so a refused or thrown purge, or one of more than 100 tags, answered 500 inside while the run resolved and the queue acknowledged the message: nothing retried the purge, and the public cached copy stayed readable until its `maxAge` ran out. The queue now retries the message, and `routes.run` also rejects when its route answers anything other than 204 after a successful job.

### Fixed

- The documented Better Auth template, `docs/auth.md`'s `createAuth`, which the quick start builds, signs no one in by a password whose address nobody has proven: `emailAndPassword.requireEmailVerification: true`, and an `emailVerification.sendVerificationEmail` that emails a link to the application's `paths.verifyEmail` through a new `sendEmail` option, telling a recipient who did not sign up to ignore it, with `autoSignInAfterVerification` off. Without them, someone who registered another person's address first, in an application with magic links and two-factor as `docs/auth-plugins.md` adds them, kept the account after its owner's first sign-in by a link: Better Auth's revocation deletes the registrant's password and sessions, but not a two-factor challenge they held or a password sign-in already under way, and either signed them in to the account the owner then used. One risk remains, which `docs/auth.md` describes: an owner who follows a verification link for an account they never created proves the address for whoever chose its password. The seam tests replay both attacks, and the security suite's todo for this is now a test.
- `auth.signInLimits` counts each password sign-in against the account its endpoint checks: the email of `/sign-in/email`, the username of `/sign-in/username` and the phone number of `/sign-in/phone-number`, which it now limits too. It read a body's `email` before its `username` whatever the endpoint, so a username sign-in that also sent a decoy email counted against the decoy, one whose email was not text or blank counted against nothing, and phone-number password sign-ins were limited only by address: each kept checking passwords, and signed in, while the account cooled down. A password sign-in whose identifier is missing, blank or not text is refused with a 400, and `betterAuthHandler` refuses a phone-number sign-in body it cannot read with a 415, as it does the others.
- The quick start (`docs/setup.md`) and the error catalog's fix for a missing `auth.client` take Better Auth's `baseURL` from a declared `APP_URL` var instead of each request's URL. Better Auth builds its emailed reset, verification and magic links from `baseURL`, so a `baseURL` read from the request made those links follow whatever host and scheme reached the Worker.
- `DatabaseConstraintViolation` takes its constraint kind, columns and name from the database's own report. It read them from every error on the cause chain, including Drizzle's wrapper, whose message repeats the statement's bound values, and Postgres messages that quote a rejected value, so a submitted value such as `UNIQUE constraint failed: orders.idempotency_key` turned a foreign-key or CHECK failure into a reported unique violation, which `docs/constraints.md`'s `placeOrder` treats as an order already placed. Drizzle's wrapper is now skipped, SQLite's phrases are read only from SQLite-family errors, and Postgres and MySQL errors only through their codes and fields.

### Added

- `webDefaults()`, exported from `@popcomputer/web`: the response policy `setupWeb` installs (`securityHeaders()`, `privateByDefault()` and `verifyOrigin()`), taking `setupWeb`'s `security` options, now the exported `WebSecurityOptions`. `docs/lower-level.md` puts it first in a hand-composed stack.

### Changed

- `docs/page-cache.md` says how Workers Cache keeps a route's cached variants apart: it keys each header `Vary` names exactly as sent, so a request with cookies is served only an entry stored for the identical `Cookie` header, never the cookieless copy, where the docs said such a request renders afresh. It also says the separation holds only behind a cache that keys on `Vary`: Cloudflare's zone cache ignores `Vary` unless a Cache Rule turns it on.

### Verification

- 1192 tests pass, on Better Auth 1.7.10 and Effect 4.0.5. `docs/installation.md` names both as the versions tested.

## [1.4.2] - 2026-10-23

Nothing an application on 1.4.1 needs to change. One that passed `schema: { ...schema }` to `setupWeb` to get its nested bindings working under Vite's dev server can pass `schema` again.

### Fixed

- Route bindings find their tables under Vite's dev server. Vite gives an application's `import * as schema` as an object of getters, where Bun, Node and workerd give its tables as plain values, and the bindings read only plain values: under `vite dev` a nested binding scoped by its table's `.references()` or `relations()` failed every request with `WEB_RTE_603_RELATION_NOT_FOUND`, a binding named by an Effect Schema with `WEB_RTE_601_TABLE_NOT_FOUND`, and `setupWeb` checked no `ownedBy` column against Better Auth's `user` table, while the same application passed its tests. An application that passed `schema: { ...schema }` to get around it can pass `schema` again. Found by an agent building a blog on the framework, whose public post page answered 500 in development only.

### Verification

- 1088 tests pass, on Better Auth 1.7.10 and Effect 4.0.5. `docs/installation.md` names both as the versions tested.

## [1.4.1] - 2026-10-17

Documentation and tests only: nothing an application on 1.4.0 needs to change.

### Changed

- `docs/guards.md` says that on Postgres through Hyperdrive, whose query caching is on by default, a membership just removed or a role just lowered can still let its member through a guard for up to a minute, and to read memberships, roles and sessions through a Hyperdrive configuration with caching disabled.

### Verification

- A security regression suite, `tests/security/`, attacks the framework the way each class of bug attacked another framework, each file naming the advisories it guards against: a guarded path spelled another way, headers that tell a framework about the request, writes from another site in every body type and spelling, undeclared and prototype keys, uploads served back as pages, open redirects, signed cookies moved between names, page data breaking out of the HTML, a shared cache keeping one visitor's response, concurrent requests seeing each other's user, error detail in production, the client address, validators made slow, and the dependency floors. All 55 pass, and three classes the framework does not yet guard are listed as `todo`: a body size limit, a lint rule for `sql.identifier()` given request input, and Better Auth's account linking in the template.
- 1080 tests pass. Every test file and all 100 TypeScript examples across the 33 documents type-check against the built package and follow its lint rules.

## [1.4.0] - 2026-10-17

A binding that names only its table loads as before, and the new lint rule, on as an error, reports each such binding; `webLint({ 'require-binding-access': 'warn' })` makes it a warning while you move. Hono must be 4.13.5 or later and Drizzle ORM 0.45.2 or later, the first releases with the security fixes for the parts the package uses, and `url` and `nullableUrl` accept only `http:` and `https:` links.

### Added

- A binding says who may load its record, beside its table. `routeBinding(schema.projects, { ownedBy: 'userId' })` loads a record only for the signed-in user whose id the column holds: the lookup's query is scoped by the user, so anyone else gets the 404 a missing record gets, and a signed-out visitor is asked to sign in before the database is asked. `{ publicWhen: { visibility: 'public' } }` loads a record for anyone when its columns hold those values, each typed by its column, `{ public: true }` for anyone, and `{ guarded: true }` says a guard layer decides, such as an organization's membership guard. `RouteBindingAccess` types them. Giving two, or naming a column the table lacks, is a type error, and `setupWeb` rejects it when called (`WEB_RTE_606_BINDING_ACCESS_INVALID`, and the existing column error), as it rejects a `publicWhen` that names no column. An `ownedBy` column must reference the users table's `id`, the table `betterAuthSession` was given or Better Auth's `user`: one that references another table, or none, fails when `setupWeb` is called (`WEB_RTE_607_BINDING_OWNER_NOT_USER`), naming the binding to scope the record to instead, since compared with the user's id it would match no record. A record an organization owns loads under the organization's `guarded: true` binding, scoped to it.
- Registering a route checks its nested bindings: a binding whose `scope` names a binding the path lacks fails then, rather than on the route's first request, and so does a binding that says `public: true` under a parent that says who may load it, which would load for anyone on a path without the parent. The error names the `scope` to give it instead.
- A `guarded: true` binding is read by its guard: a route whose records are asked for, by its action, another layer or a `purges: true` that would read them, before a `guard(...)` it is provided has read the guarded one fails with `WEB_RTE_606_BINDING_ACCESS_INVALID`, so a route registered without its membership guard loads and purges nothing for anyone.
- Registering `cache` on a route whose record depends on the visitor, an `ownedBy` or `guarded` binding or one under them, fails: a shared cache answers before the Worker runs, so it would hand one visitor's record to the next. A page anyone may see binds the table a second time, with `publicWhen` or `public: true`, and caches there.
- `ownedBy` reads the signed-in user when the route's records load, so the user a layer the route provides gives, such as an API key's, owns records as the session's does, and a numeric id, as Better Auth gives with serial ids, matches its column.
- `guard(...)` makes the layer that decides whether a visitor may go on: from the Effect that decides, `guard(authorize(({ user }) => user.emailVerified))`; from a service and the Effect that finds it, `guard(CurrentMember, findMembership)`; or from a layer. Only a guard's reads vouch for a `guarded: true` record, so a layer that reads one for breadcrumbs or a log is no guard. `docs/guards.md` shows a membership guard, roles, and permissions named in one table, checked in the action, `yield* can('members.role')`, or for a group, `routes.provide(guard(can('projects.delete')))`.
- The `require-binding-access` lint rule reports a binding that says none of them: a bare table, an Effect Schema, or `routeBinding` without `ownedBy`, `publicWhen`, `public`, `guarded` or `scope`, under which its parent's option decides.

### Changed

- The documentation's examples say who may load each binding and no longer check ownership in the action. `docs/route-models.md` explains the options, `AGENTS.md`'s rule 6 asks for one, and `docs/guards.md` keeps guards for rules a column cannot state, such as an archived project or an organization's members. `UPGRADING.md` shows the move from 1.3.

### Fixed

- The peer ranges start at the first releases with the security fixes for the parts the package uses: Hono `^4.13.5` (cookie attributes, body parsing) and Drizzle ORM `>=0.45.2` (quoting in `sql.identifier()`). They allowed Hono 4.10 and Drizzle 0.30.
- `setupWeb`'s sign-in limits take the client's address only from Cloudflare's `CF-Connecting-IP`, which a client cannot write, and no longer fall back to `X-Forwarded-For`, which it can; `docs/auth.md`'s Better Auth configuration reads only `cf-connecting-ip` too.
- `upload()` refuses a file whose type is a list, such as `image/png;x=,text/html`, and keeps only a file's media type, `image/png`, so what an application stores is one type. `file()` sends a `Content-Type` that is not one media type as `application/octet-stream`, and shows any XML type inline only under `Content-Security-Policy: sandbox`. A browser reads a list by its last type, so in 1.3.0 an upload that began as a PNG could be served back as a page that ran script on the application's origin.
- The checks `betterAuthHandler` makes on Better Auth's sign-in and sign-up endpoints read the body by its media type in any case, and refuse one they cannot read with 415, so `Content-Type: Application/JSON` no longer sets a user field visitors may set only through the application's own forms, or signs in uncounted by the account's limit, as it did in 1.3.0. They read the path with repeated and trailing slashes dropped.
- A route's `cache` option no longer stores a response that read a request header, a cookie or request state, which Workers Cache's key does not hold, so a response a route's own layer signed in by an API key in a header of its own, or one in the visitor's language, is not served to the next visitor. It stored them publicly in 1.3.0 and earlier: `Authorization` and the session cookie were the only request state it checked.

### Security

- `url` and `nullableUrl` accept only `http:` and `https:` links. They accepted any string `new URL()` parses, so a `javascript:` or `data:` link passed validation, and a page that showed it in an `href`, such as a reading list's link to a book, ran its script on the application's origin when a visitor followed it. The scheme is read as a browser reads it, so `JavaScript:`, spaces or control characters before it and tabs inside it are refused too. Every other scheme, `mailto:` and `ftp:` included, fails with "Use a link that starts with https:// or http://.", as does a string that is not a link at all, which said "Invalid URL". Links already stored are not checked again. Found by an agent building an application on the framework, which had added its own check.

## [1.3.0] - 2026-10-17

Nothing an application on 1.2.4 needs to change. Declaring the Worker's vars and secrets with `@popcomputer/web/env` is optional, and the documentation moves from the README to `docs/`.

### Added

- `@popcomputer/web/env` declares the Worker's vars and secrets once: `defineEnv({ NAME: secret(schema, { generate }), OTHER: variable(schema, { optional: true }) })` in `src/env.ts`. `EnvBindings<typeof env>` types the bindings from it, so `c.env.NAME` and `config.string('NAME')` read the declared names. Each schema decodes from the string the Worker receives; one that does not, such as `S.Number`, is a type error. `randomSecret` makes a secret's value when nobody has to choose one, such as a signing key.
- `setupWeb`'s `env` checks each isolate's bindings against the declaration on its first request, Cron run or queue batch, before the database and auth clients are made, and again only for bindings it hasn't checked. A missing or invalid var or secret fails every request with `EnvInvalid` (code `WEB_CFG_306_ENV_INVALID`), naming each one and never a value; outside development the error page says only that the server failed, so the isolate logs each failure once, through Effect's logger, naming the problems. `routes.scheduled` and `routes.run` reject with it, and `routes.queue` leaves each message to retry. A test's bindings go through the same check.
- `checkEnv(env, values)` lists what is missing or invalid, without the values, for a script that runs outside the Worker, such as a check of `.dev.vars` or a deploy; `describeEnvProblem` says each in a sentence. The entrypoint imports only `effect`. `docs/env.md` shows both, and the Quick start declares its bindings this way.

### Changed

- The README's sections move to `docs/`, one short file per task, which the package ships: `node_modules/@popcomputer/web/docs/` matches the installed version, as `AGENTS.md` does. An agent reads the file a task needs instead of the whole README, whose tables a fetch tool that summarises it loses. `docs/which-api.md` names the API for each task and the file that explains it. The README keeps the overview and links to every file. The text moves as written, and no rule changes. `AGENTS.md`, the skill and `UPGRADING.md` point at `docs/`.
- The documentation check type-checks a `// scripts/<path>.ts` fence as a script beside the application.
- The documentation check type-checks and lints the examples in `docs/` too. It fails on a relative link or `#anchor` that names no file or heading, on a file in `docs/` the README does not link to, and on one longer than 250 lines.
- The README's installation asks for Node.js 22 or later, better 24, as the demo and web.popcomputer.com's setup prompt do: Wrangler needs 22, and portless is built for 24. It said 24.

## [1.2.4] - 2026-10-15

Documentation only: nothing an application on 1.2.3 needs to change. Found by agent runs of the setup prompt on web.popcomputer.com, and by comparing an upgraded application with its 0.4 version.

### Changed

- `UPGRADING.md` warns that every production 404 has the same message, whatever `notFound(...)` or `httpError(404, message)` said: a page that shows a failed request's message shows "Nothing was found at this address." instead, and only in production. A 404 whose message a page shows carries it in a body, `httpError(404, message, Schema, { message })`, which production keeps. Found by comparing an upgraded application with its 0.4 version. The README says the same where it lists what production replaces, and the guide installs 1.2.3.
- The documentation check type-checks and lints examples indented inside list items, which it skipped.
- The README's installation starts an application from the demo, `bun create PatrickOgilvie/popcomputer-web-demo my-app`.
- `AGENTS.md`, the skill and the README point `testD1` at `./migrations`, the folder wrangler applies D1 migrations from and the demo keeps them in, where they said `./drizzle`, drizzle-kit's default. The README says to set `migrations_dir` and drizzle-kit's `out` to the same folder. Found by three agent runs of the setup prompt on web.popcomputer.com.
- The README's installation says a new application needs Node.js 24, Bun and portless as a service, and links to the demo's one-time setup.
- `AGENTS.md` and the skill say to replace only a `CLAUDE.md` written for another setup, and to keep one that points here, as the demo's does: an agent read "a `CLAUDE.md` a project template wrote" as the demo's own.

## [1.2.3] - 2026-10-14

Found by benchmarking that application, upgraded, against its 0.4 version in a browser.

### Fixed

- A sign-in's new session outlives the cookies Better Auth's session lookup sends for the old one. When the browser held a session the database no longer had (revoked elsewhere, such as by a password reset or an admin), or one Better Auth was extending, the lookup's expiry or renewal was written after the response's own cookies, so a sign-in through Better Auth's handler, or an action returning Better Auth's cookies, looked accepted and the next page was signed out, or still the previous user. The lookup's cookies, sent since 1.0.0, are now written only for cookies the response does not set. `betterAuthRedirect` was not affected.

## [1.2.2] - 2026-10-14

Found by upgrading a second application, on 0.4.0, to 1.2.1.

### Fixed

- A failure answers an Inertia visit with Inertia's page protocol whatever its User-Agent says. A visit from a browser or agent whose User-Agent names a command-line or AI client (`curl`, `claude`, `CLI`), such as Claude's own browser, got a JSON error, which an Inertia client cannot read: a failed form now goes back to its page and an error renders the error page, as for any visit. Requests without `X-Inertia` from those clients still get JSON.
- Signing out of a Better Auth loaded on first use ends its session. An application that wraps Better Auth to keep it out of a Worker's startup gives endpoints with no `path`, so `betterAuthLogoutAction` could not find `signOut`, swallowed the error and only cleared the cookies: the session stayed valid in the database. It now uses Better Auth's sign-out path, and a `setupWeb` without a Better Auth instance fails loudly instead. `betterAuthRedirect` and `betterAuthCall`, which take any endpoint, say the wrapper is why they cannot send it, where they blamed a missing plugin.
- `web.services`' `request(c)` is called only when an action's runtime is built. It was called on every request, plain Hono routes included, so an application whose services read bindings or platform APIs did that work for every media file, redirect and `robots.txt`, and a test of such a route had to give bindings it never used.

### Changed

- `UPGRADING.md` covers what upgrading a 0.4 application found: Better Auth 1.7.0 to 1.7.2's required `account.issuer`, which 1.7.3 and later never write, so every sign-up fails until it is relaxed (with a rebuild for SQLite and D1); `effectAuthRoutes`' `/api/auth/*` handler for 0.x applications; server code that edits the template must find `<title inertia>`; packages that peer on Effect, and patches against their old versions; `pageCache: false`; 0.x's middleware form of `setupWeb`; session-derived values a `share` function added; `renderWithErrors`, `setErrors`, `betterAuthFormAction` and `buildContextLayer`; and keeping a test's own small application.
- The README says which User-Agents get JSON errors, how code outside an action recognises Better Auth's `APIError` without importing it, and what works through a wrapper that loads Better Auth on first use. AGENTS rule 7 says to give `auth.client` Better Auth's instance.

## [1.2.1] - 2026-10-14

### Changed

- The upgrade guide is `UPGRADING.md`, shipped in the package. It takes an application on any earlier release, or on the `honertia` package, to the current one, and moves the application's own code from Effect 3 to Effect 4, which is most of an upgrade from `honertia`: what Effect publishes and how to search it, packages first, the renames met most, each checked against Effect 4.0's published types, and the changes no type error shows. It maps `honertia` 0.1's setup, routes and auth routes, and lists what changes without a type error. The README's "Upgrading" and "Migrating from `honertia`" sections point to it, and its examples are type-checked with the README's.
- The `popcomputer-web` skill sends a project on an earlier release, or on `honertia`, to `UPGRADING.md` before its rules. It sent a `honertia` project to the README's migration table, which the guide replaces.

## [1.2.0] - 2026-10-14

Found by upgrading a real application, on the original `honertia` package and Effect 3, to 1.1.0.

### Fixed

- `testD1`'s `dispose()` removes the databases' files before it resolves. Miniflare removes its temporary directory on `dispose()` without waiting, and `bun test` exits as soon as the last `afterAll` resolves, so every run left one `miniflare-*` directory in the system's temporary directory: 4 MB for the template's tests, 90 MB for a larger application's, which filled a disk over a day of runs. `testD1` keeps its Miniflares' files in a directory of its own, `popweb-test-d1-*`, and removes it.
- A service a test fakes in `testEnv`'s layer replaces the one a route gives with `routes.provide()`, as it replaces those `web.services(...)` gives. The route's layer took precedence, so a service only some routes need, given on those routes as AGENTS rule 9 says, could not be faked, and tests faked the other system at its HTTP boundary instead. The test layer is built once a request, so a fake that keeps state keeps one.
- A defect's development error names it: an action's failure piped through `Effect.orDie`, such as a tagged `CrmUnavailable` with no message, read "An unhandled Effect defect occurred: " with nothing after it. It reads "... occurred: CrmUnavailable".

### Added

- `render(component, props, { status })` answers with a status, as a visit and as the Inertia page object: `render('Signing/LinkInvalid', {}, { status: 404 })` for a page that says what is missing. A page answered 200 always, so an action rendering a not-found page answered with a raw `Response`, which the lint rules refuse. `PageRenderOptions` types the options.
- Without a page registry, `render` takes props of any declared shape, interfaces included, whose values JSON carries (`PagePropShape`), and still refuses functions. Props had to fit `PageProps`'s index signature, which no `interface` does: `Index signature for type 'string' is missing in type 'ClauseNode'`.

### Changed

- AGENTS rule 4 and the README say what a failure an action cannot answer becomes: a defect, by piping that call through `Effect.orDie`, which answers 500 and reports the failure; never over `authorize()`, `bound()`, `validateRequest` or the database. The `unhandledErrors` type error's fix says so too. Applications invented an `HttpError(500)` with the failure as its cause, and `Effect.orDie`, side by side.
- "Reading the type errors" says that `"noErrorTruncation": true` shows the whole of an `unhandledErrors` list TypeScript cuts off with `... 7 more ...`.

## [1.1.0] - 2026-10-14

### Fixed

- A page loaded during a deploy reloads instead of staying blank. For a few seconds after `wrangler deploy`, the previous version can still answer at some edge locations, with a page naming the previous build's scripts, which the new deploy no longer serves; web.popcomputer.com rendered blank this way right after its 1.0 deploy. `createTemplate` inlines a script first in every page's head that reloads the page when one of the template's own scripts or stylesheets, now marked `data-popweb-asset`, fails to load, or a chunk Vite loads does (`vite:preloadError`): at once, then after 2 and 4 seconds, and no more than three times a minute in a tab, so it never loops. A script the application adds through `head` never reloads the page.

### Added

- `TEMPLATE_SCRIPT_HASH` from `@popcomputer/web` is the `Content-Security-Policy` source that allows the script `createTemplate` inlines, for an application that sends its own `script-src`.

## [1.0.0] - 2026-10-14

The first stable release. The `1.0.0-next` pre-releases below were never
published to npm, so an application on 0.7.0 reads this section and each of
theirs; `UPGRADING.md` takes it there step by step.

### Added

- A route names the page its form is on with `{ form: paths.page }`, its placeholders filled from the route's own, and a failed form without a same-origin `Referer` goes back there; a route whose path also has a page (a GET route) goes back to it without naming it. It went to `/`, so a test posting a form without visiting it first, as both round 16 clinic builders' did, landed home. `form` takes only a declared path whose placeholders the route provides.
- `testOAuthProvider({ authorizationUrl, tokenUrl, userInfoUrl, client })` from `@popcomputer/web/testing` stands in for an OAuth 2.0 provider: it answers the application's `fetch` requests to the provider's token and user info endpoints, refusing a code exchanged twice, a redirect or PKCE verifier other than its authorization's, or another client, as a real provider does. `signIn(browser, path, person)` signs a person in through the application's own route and Better Auth's callback; `authorization` and `callback` take the steps one at a time, and `accessTokens` holds the tokens it issued. Both builders of the round 15 exam wrote one of their own, one of them in 150 lines.
- `testD1({ migrations })` from `@popcomputer/web/testing` hands each test a newly created, migrated and empty D1 database on Miniflare, typed as the application's D1 binding, starting another Miniflare when one's databases run out; `dispose()` stops them. Miniflare is an optional peer. Both builders of the round 15 exam wrote this pool themselves.
- `betterAuthSession(tableSchema(schema.user), tableSchema(schema.session))` takes the session table too, so the fields Better Auth's plugins add to the session, such as the organization plugin's `activeOrganizationId` and the admin plugin's `impersonatedBy`, reach `authorize()` typed from their columns; the token stays `Redacted`. The session was Better Auth's base fields only, so a guard could not read the active organization.
- Tests of the seam between the framework and Better Auth drive an application written as the README says through sign-up, sign-in, sign-out, session renewal and revocation, two-factor, magic links, an OAuth provider, organizations and invitations, bearer tokens and admin bans and impersonation, on SQLite through Drizzle. Another test checks the README's Better Auth tables, for Postgres and D1, against the columns Better Auth's configuration needs, so a release that adds one fails there first.
- `setupWeb`'s `auth.signInLimits` slows password guessing whichever addresses it comes from. A Cloudflare Workers Rate Limiting binding counts each client address's sign-in, sign-up and password calls, and each account's sign-ins, at the edge. Better Auth's `rateLimit` table counts each account's failed sign-ins: after 10 in 15 minutes the account cools down for a minute, doubled by each further failure up to the window, and a sign-in during a cooldown is refused before its password is hashed. Only a failure writes a row, keyed by a hash of the account. `limiter` accepts only the bindings typed `RateLimit`. `sweepSignInFailures` from `@popcomputer/web/auth` deletes stale rows from a Cron Trigger, and `testRateLimiter()` from `@popcomputer/web/testing` stands in for the binding. Better Auth's own limits count only each address, so guesses spread across many addresses were never slowed, and with `storage: 'database'` every request to Better Auth wrote a row.

### Fixed

- `inArray(['member', 'admin'])` decodes to `'member' | 'admin'`, not `string`, without `as const`; the mismatch surfaced far away, at a database write.
- `betterAuthHandler()` answers Better Auth's own server error as a failure of the authentication service, with the application's error page or JSON envelope, not Better Auth's blank 500.
- `password()`'s documentation is on `password`; it sat above `currentPassword`, so `password`'s type showed none.
- A user Better Auth keeps without a database row, as its memory adapter and stateless sessions keep them, decodes with a field Better Auth left unset as `null`: a user an OAuth provider gave no image had `image: undefined`, which the session schema refused, so every request they made answered 500 ("Authentication provider returned an invalid session").
- A session Better Auth renews while loading it sends the browser its renewed cookie, and a session revoked elsewhere has its cookie cleared. The session was loaded through `auth.api.getSession`, which drops the cookies it sets, so the browser's cookie expired on its first date while the session lived on in the database, signing an active member out, and a revoked session's cookie was sent with every request.
- A failure Better Auth answers with a redirect, such as a used or expired magic link (`?error=INVALID_TOKEN`), fails `betterAuthRedirect` and `betterAuthCall` as a rejection does, with `error.code` naming it, so the action can show it. It counted as a success: the visitor was sent on to `redirectTo` without a session. Any other redirect Better Auth answers fails with `AuthRedirect`, which the error page follows.
- An Inertia visit that a response redirects to another site, such as an OAuth provider or a payment page, gets the 409 and `X-Inertia-Location` Inertia asks for, with the response's cookies, and Inertia loads the site as a full page. It got the redirect, which an Inertia visit cannot follow to another site.
- `betterAuthCall` and `betterAuthRedirect`'s `redirectTo` type an endpoint's result as the JSON Better Auth's handler answers, with dates as ISO strings: it was typed with `Date`s, so an endpoint whose success schema had `S.Date` failed after Better Auth had created the user. The bearer plugin's `set-auth-token` header reaches the response.
- A response that sets a cookie and no `Cache-Control`, such as a sign-in's, gets `no-store` rather than `private, no-cache`.
- The JSON error envelope's `httpStatus` is an integer, so its JSON Schema no longer admits `NaN` or `Infinity`.
- The page data `createTemplate` embeds writes every `<`, `>`, `&`, U+2028 and U+2029 as a JSON `\\u` escape. It escaped only `/`, so a value a visitor wrote containing `<!--<script>`, such as a product name, made the HTML parser read past the page data's closing tag: the page data no longer parsed and the page's scripts never loaded, for everyone viewing that page.
- `upload(...)` checks that a file's contents are what its declared type says: a PNG, JPEG, GIF, WebP, AVIF, HEIC, BMP, PDF or ZIP must start with its signature, and no other image may be markup, so an HTML page sent as `image/png` is refused ("The file is not a PNG image"). It trusted the type the browser declares. Decoding an upload now reads the file, so it decodes with `validateRequest` or `S.decodeUnknownEffect`, not synchronously.
- The README's sign-in schema validated the password with `requiredString`, which trims it, while sign-up kept it as typed: a password chosen with outer spaces never signed in. `currentPassword` from `@popcomputer/web/schema` validates a password to sign in with, required and never trimmed, and the README uses it. `password({ min: 1 })` reads "at least 1 character".
- The type declarations' examples for `RequireAuthLayer`, `RequireGuestLayer`, `createGuestLayer`, `intendedUrl` and `setupWeb` show the current APIs.

### Changed

- The README says what an OAuth sign-in leaves the application to decide: the `?error=` codes a refused sign-in lands with, refusing an email the provider has not verified by throwing from `databaseHooks.user.create.before`, and whether name and email follow the provider (`overrideUserInfo`). Its `createAuth` comment says Better Auth's own limits also cover signing in and up, three from one address in ten seconds. The `testD1` example resolves the migrations folder from the module, not the working directory.
- The README's memberships example binds the member a path names, `/orgs/{organization:slug}/members/{member:userId}` with `member: schema.memberships` among the bindings, so `bound('member')` loads the organization's membership of that user and another organization's member is a 404. It read the user's id as a plain parameter and queried for it, which both round 15 builders copied. AGENTS rule 6 says to bind every record a path names.
- `kvCache` keeps its keys under `popweb:cache:`, so a KV namespace can hold the application's other data, as the README's own audit log example does, which the cache never reads, lists or deletes. Its keys were the cache keys as given, so `cacheInvalidatePrefix('user:')` deleted any key of the namespace starting `user:`, and `cacheInvalidatePrefix('')` every key in it. Entries a deployed application cached before are read as misses, computed again, and expire on their own.
- A Better Auth call that fails hands the application's response only Better Auth's cookies, and a redirect's `Location`, not its other headers: they described Better Auth's own answer, such as its `Content-Type` and `Content-Length`. A call to Better Auth's handler that throws, whatever it throws, is a failure of the authentication service (502) whose message no visitor sees; the handler answers every rejection itself, as a response.
- `auth.signInLimits` does not count a sign-in through an identity provider (`/sign-in/social`, `/sign-in/oauth2`, `/sign-in/sso`) against the client's address: it checks no password here, and an office signing in together through one address hit the limit.
- The README has a section on signing in with an OAuth provider, a company's own through Better Auth's `genericOAuth` or one Better Auth knows: `signInSocial` from an action, Better Auth's handler registered on the provider's callback alone rather than on all of `/api/auth/*`, implicit account linking off so an account reporting someone's email is not given theirs, `onAPIError.errorURL` on the application's page, Better Auth's limit on sign-ins from one address, and a test standing in for the provider through `fetch`. The plugins section says why to check roles before calling the organization plugin, and that on D1 Better Auth writes each row on its own, so an organization and its owner go in the application's own `dbBatch`. Both builders of the round 15 exam had to find each of these in Better Auth's source.
- `betterAuthHandler` is a function: `routes.all(paths.authApi, betterAuthHandler())`. Better Auth's sign-up and update-user, which it exposes, write the user fields declared `input: true` without the application's actions checking them, so once the registered Better Auth declares one, TypeScript asks for those visitors may set there, `betterAuthHandler({ settable: ['timeZone'] })`, and the handler refuses a request setting any other with a 400.
- `better-auth`'s peer range is `>=1.7.7 <1.8.0`, the releases the Better Auth tests pass against, in place of every 1.x. A test fails if the installed Better Auth is outside it.
- `betterAuthLogoutAction` signs out through Better Auth's request handler, as every other call does, rather than its server API.
- The README makes a new member's own records, such as a profile, on their first visit, in a guard layer, rather than in sign-up's `redirectTo`: users Better Auth creates from an OAuth provider or a magic link never pass through a sign-up action. A new section, "Better Auth's plugins", shows where organizations, two-factor, OAuth providers and magic links meet the application.
- The README's page caching and its upgrade guide say a response that sets a cookie and no `Cache-Control` gets `no-store`.
- The README's tests get a fresh PGlite database per test from a snapshot of the migrated one, `dumpDataDir` then `loadDataDir`: about 70 ms a test against about 450 ms to create and migrate even a one-table database. On D1, one Miniflare with a database per test is disposed in a `bunfig.toml` preload, since an undisposed one keeps `workerd` running after `bun test` exits. The first test example reads its page with `readPage`, and the README says why `readJson` beats `await res.json()`.
- The README gives Better Auth's tables for Postgres and Cloudflare D1, including `rateLimit`, where `auth.signInLimits` counts failed sign-ins; the setup keeps Better Auth's own limits in memory. Both were checked by signing up, signing in and being rate limited against them. Installation names the development tools and their versions (drizzle-kit, `@cloudflare/workers-types`, PGlite, Miniflare) and the module type `oxlint.config.ts` needs. The webhook example rejects a signature that is not 64 hex digits before verifying it.
- Every response gets, unless it sets its own, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` and refused framing (`X-Frame-Options: DENY`, `frame-ancestors 'none'` added to its `Content-Security-Policy`), so another site cannot frame a page to trick a visitor into clicking. `security.headers` takes `{ frames: 'same-origin' }`, or `false` for none; `securityHeaders` from `@popcomputer/web` adds them to a lower-level composition.
- `readMigrations(folder)` from `@popcomputer/web/testing` returns drizzle-kit's migrations as statements, for a database that runs many at once: a fresh D1 database migrates in one `batch`.
- `setupWeb`'s `auth.homePath` names where a signed-in visitor goes from a page for guests; `RequireGuestLayer`, and `createGuestLayer` without its own destination, send them there instead of always to `/`.
- The application's own services are given after the registration, `export const { app, routes } = web.services({ app, request })`, in place of `setupWeb`'s `services` option, which is now a type error and throws with directions. `setupWeb`'s type no longer includes them, so a service layer's type is inferred even when it uses `dbQuery`, `config` or `bound`: the annotation every such layer needed, and the `'web' implicitly has type 'any'` (TS7022) error reported at `web` without it, are gone. The routes `web.services` returns accept actions using the services; `web.routes` remains for an application without services of its own. `services.app` is still built once per isolate, a request service still replaces an application service with the same tag, and `testEnv`'s layers replace both.
- The README follows services moving to `web.services(...)`. Layers' types are inferred, so the advice to annotate them and the tradeoff it described are gone. The type-error table names the `services` option `setupWeb` no longer takes. Upgrade step 5 moves `effect.services`, and a pre-release's `services`, to `web.services`. The data cache, scheduled work and testing say "the `app` and `request` layers".
- The README's caching section opens with subsections for the data cache, tagging cached data, store failures and work after the response, and its first example caches a `dbQuery` rather than a promise read outside it.
- The README's Testing is split into subsections: a request through the application, reading a response (with every reader), one visitor across requests, fakes for other systems, time, and what test files share. The task index links to them.
- The README's "Responses and failures" is split into subsections: flash and failed forms, cookies, files, headers and polling, JSON clients, JSON responses declared by a schema, failures a client reads, reporting failures, and the error page. The "Which API for which task" rows link to the subsection that answers them.

### Removed

- `effectifyBetterAuth`, with `BetterAuthEffectApi`, `BetterAuthEffectClient`, `BetterAuthBoundaryFailure` and `BetterAuthActionResult`, from `@popcomputer/web/auth`. It called Better Auth's server API, which skips its rate limits and origin checks, beside `betterAuthRedirect` and `betterAuthCall`, which send calls through its handler: two ways in, one of them unsafe in an action. Code outside an action calls Better Auth's own `auth.api`.

## [1.0.0-next.6] - 2026-10-13

Changes since 1.0.0-next.5.

### Fixed

- Production's 404 message reads "Nothing was found at this address.", for an API's client as for a visitor, in place of "The page you requested was not found."

- `authorize()` without a check is typed as failing only with `UnauthorizedError`; a check adds `ForbiddenError`, whose message `authorize(check, message)` sets.

- A failed form's field errors, and flash values, pass through a request that only redirects, such as a home page sending visitors to their dashboard, to the next page that renders. They were cleared by the redirect, so a form posted without a `Referer`, which goes back to `/`, showed no errors.

### Added

- An endpoint contract's `auth: true` requires a signed-in user: the action runs only for one, receiving it as `auth`, and anyone else is answered 401 before the input is read. `openApi` lists the 401 of such an endpoint and the security schemes its new `security` option names, the 404 of an endpoint whose path names a record, and the limits a validator's checks add, such as `requiredString.check(S.isMaxLength(200))`'s `maxLength`.
- `isoDate` and `isoDateTime` from `@popcomputer/web/schema` accept a calendar day written `YYYY-MM-DD`, kept as that string, and a moment with its time zone, as a `Date`, refusing days the calendar lacks and times without a zone. JSON Schema describes them as `format: date` and `format: date-time`.
- `testEnv(bindings, { database })` takes bindings without a layer, for a test whose visitors sign in through the application.
- `routes.scheduled((event) => effect)` and `routes.queue(Schema, (body, message) => effect)` return the Worker's `scheduled` and `queue` handlers, running each job with the application's services and type-checking it as a registration does. The queue handler decodes each message's body with the schema, acknowledges a message whose work succeeds, and logs and retries one whose body does not decode or whose work fails. `testBatch(bodies)` from `@popcomputer/web/testing` makes a batch that records each message's outcome.

- `call(endpoint, input, options)` takes input that leaves out the fields that may be null, such as a `nullable(...)` filter, and a `testBrowser` is a `fetch` it sends with: `call(endpoints.listPlaces, { query: { minRating: 3 } }, browser)`.
- `setupWeb`'s `version` and `render` are optional. An application without `render` is an API: it answers only JSON, failures and unknown paths included, whatever the client asks for, and rendering a page is a configuration error naming the fix.
- `BoundRequirements<'project'>` from `@popcomputer/web/effect` names what an Effect reading route models with `bound()` requires, for a helper whose type is written out, in place of `BoundModels | RouteModel<'project'>`.
- The lint rule `prefer-checked-config` reports Effect's `Config.String('NAME')` and its siblings where the framework's `config.string('NAME')` reads the same binding and checks its name.
- The lint rule `no-auth-api-in-action` reports a Better Auth endpoint called through `auth.api` in an action, and `no-catch-all-in-action` reports broad recovery piped point-free, as `authorize().pipe(Effect.orDie)`.

### Changed

- The release these pre-releases lead to is 1.0.0, not 0.8.0. The pre-releases are renumbered `1.0.0-next.N`, keeping their numbers: a build packed as `0.8.0-next.N` is `1.0.0-next.N`, and an application on one reads the sections newer than `1.0.0-next.N`.
- A route's `cache: false` is `cache: 'private'`, which says what the response gets: each request renders the page, and only the visitor's browser keeps it (`private, no-cache`), beside `cache: 'no-store'`, which no cache keeps.
- `routes.prefix(prefix)` takes the declared paths under the prefix, whole, in an application that declares its paths: `routes.prefix('/orgs/{org}').get(paths.orgSettings, ...)` registers `/orgs/{org}/settings`, and a path that is not declared, or not under the prefix, is a type error. A prefixed route's page was declared twice before: relative under the prefix, and whole in `src/paths.ts` for `href` and `redirect`. Without declared paths, a path relative to the prefix still works. An endpoint registers under a prefix its path starts with.
- `betterAuthRedirect(endpoint, input, options)` and `betterAuthCall(endpoint, input, options)` name a Better Auth endpoint on `auth.api`, as `betterAuthRedirect('signInEmail', { body: input }, { redirectTo, errors })`, and send the call through Better Auth's request handler, so its rate limits, origin checks and plugins' hooks apply: a server call through `auth.api`, which the callback form made, skips them, leaving sign-in forms open to password guessing. Better Auth's types check the endpoint's name and body, and type its result for `redirectTo` (sign-up's `{ token, user }`); the call no longer passes `headers`, `asResponse` or `returnHeaders`. The README's auth setup turns on Better Auth's rate limits, which it enables only when `NODE_ENV` is `production`, with database storage shared across Worker isolates and Cloudflare's client address header. `errors` may leave fields `undefined`.
- Each `testBrowser` sends its own client address (`CF-Connecting-IP`, `X-Forwarded-For`), so per-client rate limits count browsers apart.
- `testBrowser(app, env).follow(res)` follows any redirect, keeping the cookies it set, including one a test requested with `app.request`. `followRedirect(app, res, env)` is removed: use `testBrowser(app, env).follow(res)`.

- The README's helper that reads a route model is typed with `BoundRequirements<'project'>`, and the upgrade guide from 0.7 renames `cache: false` to `cache: 'private'` and uses `BoundRequirements` in its route model step.
- The README documents `routes.prefix(...)` with declared paths: Quick start's step 4 says what a prefix binds and that each route under it takes its whole declared path, and the memberships pattern registers its routes under one.
- The README's patterns show roles per organization in full. The role lives on a membership row, a guard layer reads it and provides it as a service, and an action states the role it needs. A visitor who is not a member gets 404, and a member without the role 403.
- The README's route model binding section is split by question: what a model is, when it loads, how nested models are scoped, what a lookup column must name, plain parameters, and reading a model from a helper. The last has a type-checked helper whose type carries `RouteModel<'project'>`, and the section says how to lock a bound record in a transaction.
- The README's "Reading the type errors" says where each of the framework's type errors appears, what it means and what to do. It covers the registration's `missingServices`, `unhandledErrors` and `missingRouteModels`, a stale `catchTag`, TS7022 at `setupWeb`, and the D1 errors.
- The README's patterns show several forms on one page in full. A rename form on each row of the project list names its own Inertia error bag, so its errors don't appear in the create form beside it, which has a `name` field too.
- The README's Quick start has a sixth step, "Wire the Worker". It shows the entry module that imports every module of registrations, since a module nothing imports leaves its routes answering 404. It also gives a table of the application's files and what each declares.
- The README's patterns show cursor pagination in full: an action reading its query through `validateRequest`, a keyset query over a timestamp and an id, and the page's `next` cursor. It explains why a Postgres timestamp behind a cursor needs millisecond precision and a time zone. `Projects/Index` in the README's examples carries `next`.
- The README's "Which API for which task" indexes each task an application performs by the one API that does it, with the section that shows it.
- The README's Quick start has a fifth step, "Write the client". It covers a form page typed with `FormInput`, the sign-in page, a page reading shared props, the error page, and `main.tsx`, whose page map makes a page without a component a type error. Form schemas live in `src/forms.ts`, which actions and pages both import. The README's React examples type-check against `@inertiajs/react`.
- The README's upgrade guide from 0.7 shows the 0.7 code each step replaces. It adds the steps it missed: imports from one entrypoint and the removed synonyms, the removed route validation options, and the CLI. It also lists the changes no type error points at, such as origin verification and upload families. The webhook pattern refuses through `httpError` and acknowledges with `noContent`.

## [1.0.0-next.5] - 2026-10-13

Changes since 1.0.0-next.4.

### Added

- Endpoint contracts, from the new `@popcomputer/web/endpoint` entrypoint, which imports only `effect`: `endpoint.get/post/put/patch/delete(path, { query, body, headers, success, status, errors })` declares a JSON endpoint once. `action(endpoint, ({ params, query, body, headers }) => effect)` implements it with its input decoded (invalid input answers 422 before the handler runs) and returns the success value, which is encoded through `success`, so only declared fields leave the server; a failure declared under `errors` (a tagged schema) is answered with its status, its `_tag` as the envelope's `tag` and its fields as `body`. `routes.endpoint(action)` registers it on the contract's method and path and answers JSON, and reports an undeclared failure as `unhandledErrors`. `call(endpoint, input, { fetch })` sends typed input and reads `{ ok, value }` or `{ ok: false, error }`, with declared failures decoded and the rest as `EndpointFailure`; `endpointRequest` and `readEndpoint` are its two halves. `openApi(endpoints, info)` describes every endpoint as an OpenAPI 3.1 document, giving validators that accept form posts the JSON type a client sends.
- `HttpError` takes a `tag` the JSON envelope reports in place of `HttpError`.
- Lint rules ship with the package, from `@popcomputer/web/lint`, as an Oxlint (and ESLint) plugin: `defineConfig(webLint())` in `oxlint.config.ts` turns them on. They report what types cannot see: an `update` or `delete` without `.where(...)`, a write in `dbQuery` (fixable), network, cache or sleep calls inside `dbTransaction`, SQL built from strings, request input read around `validateRequest`, `DatabaseService` in actions, broad recovery over the database or `authorize()`, raw `Response`s, `Effect.provide` and runners in actions, `waitUntil`, and `validateRequest` or `json` in an endpoint's action. Each message names the API to use instead. The README's and AGENTS.md's examples are linted with them.
- `responseHeader(name, value)` adds a header to whatever response the request ends with, failures included, from an action or a guard layer.
- `routes.options(path, action)` registers an OPTIONS route, such as a CORS preflight, and `noContent(headers)` answers 204 with no body or content type.
- `betterAuthCall(call, { errors })` from `@popcomputer/web/auth` calls Better Auth for a result the action uses, mapping its failures as `betterAuthRedirect` does.
- `ACTIVE_CONTENT_TYPES` is exported from `@popcomputer/web/schema`.
- `UnauthorizedError`'s `challenge`, such as `'Bearer'`, is sent as `WWW-Authenticate` on a JSON 401, whatever headers the request carried.
- `FormErrors<typeof Schema>` from `@popcomputer/web/react` types a form's field errors by the fields of its schema.
- `testBrowser` names the page it last showed as the `Referer` of a form it posts, and `setCookie(name, value, path)` gives it a cookie.

### Fixed

- A write run in `dbQuery` by mistake that breaks a constraint is a defect naming `dbMutation`, rather than a `DatabaseError` that field-error mappings silently missed.
- `testBrowser.follow` refuses a response the browser did not receive, rather than following it without its cookies.
- `betterAuthRedirect` keeps Better Auth's session cookie when `redirectTo` fails after Better Auth signed the visitor in, such as a sign-up whose follow-up refuses; the visitor was left signed out of the account just created.
- The development error page of a violation of a named constraint shows the `constraintFieldErrors` entry that would map it.

## [1.0.0-next.4] - 2026-10-13

Changes since 1.0.0-next.3.

### Added

- `constraintFieldErrors({ name: { field: message } })` shows a violation of a named constraint of any kind (a `CHECK`, an exclusion constraint, a trigger) as field errors.
- `FormInput<typeof Schema>` from `@popcomputer/web/react` types a form's fields from the schema its action validates them with.
- `cookie(name, Schema, { signed: { secret } })` signs the value with the secret in that binding (HMAC-SHA256); a value without a valid signature reads as none.
- `testBrowser(app, env)` from `@popcomputer/web/testing` keeps a visitor's cookies across requests, sending each to the paths it covers and dropping the ones a response clears, and follows redirects.
- `betterAuthLogoutAction({ clear: [cookie] })` clears declared application cookies on sign-out; `cookieNames` is documented as replacing Better Auth's session cookie names.
- A `{param:column}` naming no column of its binding's table fails when the route is registered, listing the table's column keys.
- `ifChanged(etag, response)` answers `304 Not Modified` before running the response's Effect, for a body that costs a query to build.
- `readCookie(response, cookie)` from `@popcomputer/web/testing` reads the value a response set for a declared cookie.
- A cookie's `path` takes `{param}` placeholders, filled from the route that sets it.

### Fixed

- An upload's size limit reads in decimal units: `maxBytes: 10_000_000` is `10 MB`, not `9.5 MB`.
- `createGuestLayer`'s `redirectTo` takes a declared path, as other redirect targets do; the removed `createErrorHandlers` no longer appears in the published types.
- A malformed body sent without a JSON or form media type says it could not be read as JSON, rather than asking for a matching Content-Type.
- A cookie whose value's JSON form is a string is stored as it is, so a cookie an application wrote by hand reads the same after it adopts `cookie()`; one stored as a JSON string by 1.0.0-next.3 reads too. Setting a value the schema rejects is a defect naming the cookie.
- `WWW-Authenticate: Bearer` accompanies a JSON 401 only when the request sent a bearer token.

## [1.0.0-next.3] - 2026-10-13

Changes since 1.0.0-next.2.

### Added

- `cookie(name, Schema, options)` declares an application cookie once: actions read it (`Option`), set it and clear it through the declaration, and the response carries what they set, beside flash, through a redirect.
- `json` and `text` take an `etag`: the response carries it, and a request whose `If-None-Match` names it gets `304 Not Modified` with no body.
- `rowOf` takes a column of the table the insert selects from as a value.
- `tagCache(...tags)` tags a cached response with records the action read beyond its route's bindings, such as the translation a fallback page shows, so purging them refreshes it.
- The route option `cache: 'no-store'` keeps a response out of every cache, browsers included, for a page only its link should show.
- `readError(res).errors` is always present, empty when no field failed (`TestErrorResponse`).

### Fixed

- A route binding given as `tableSchema(table, overrides)` loads from that table; it looked for a table named after the parameter and failed every request. A `routeBinding` `table` option naming no table of setupWeb's schema fails when setupWeb is called, listing the schema's keys.
- `{param}` on a table without an `id` column looks the record up by the table's primary key, such as a `code` key, instead of failing every request.
- The package's exports carry a `default` condition, so tools that load a schema file with `require`, such as drizzle-kit, can load one that imports the package.
- A malformed body answers 400, as its envelope says, rather than 422; a failure is labelled `Required Field Missing` only when every invalid field is missing.
- A body sent without a JSON media type, as `fetch` sends a string (`text/plain`), is read as JSON instead of as no fields; one that is not JSON is a 400.
- A tagged union's unknown kind is reported on its `_tag` (`spec._tag: Choose one of: Threshold, Absence`), the field a form chooses it with.
- A blank number or date input, which a form sends as an empty string, reads `This field is required`, as a missing one does, rather than `Expected a number`.
- A JSON 401 for a request with a bearer token, or on a `jsonApi()` route, carries `WWW-Authenticate: Bearer`.
- `invalidateCacheTags` takes `CacheTag`s, as the other tag APIs do.

## [1.0.0-next.2] - 2026-10-13

Changes since 1.0.0-next.1.

### Breaking

- Route `cache.tags`, `purges`, `purgeCache` and the data cache's `tags` take the schema's tables, by their key in the schema, and record tags (`CacheTag`), once the application registers its schema: a tag naming a table by its SQL name, which nothing ever purged, is a type error. `recordCacheTag` returns a record tag of that table.
- `DatabaseConstraintViolation`'s `constraint` adds `'exclusion'` (Postgres's exclusion constraints) and `'trigger'` (a SQLite or D1 trigger's `RAISE(ABORT, 'name')`, with the name as `constraintName`); both were a `DatabaseError`, a 500.

### Added

- `rowOf(table, values)` from `@popcomputer/web/drizzle` builds an insert-select's fields from the table: every column in its order, the values given bound as their columns encode them, and the rest their defaults, so a conditional insert on D1 (`db.insert(t).select(db.select(rowOf(t, values)).from(...).where(condition))`) names no column by hand.
- `validateRequest(Schema, { redirectTo })` sends a failed form to the page given, such as a wizard's step, with its errors.
- `httpError(status, message, Schema, body, { headers })` carries headers, such as `Retry-After`, beside a typed body.

### Fixed

- `readPage` and `readErrorPage` explain an asset version conflict (409) instead of asking for the `X-Inertia` header the request sent.
- A route under a prefix with `{placeholders}`, such as `routes.prefix('/orgs/{org}').get('/settings', ...)`, answered 404: the prefix's placeholders were registered literally. They are now route parameters and bind models, and `purges: true` under such a prefix purges them.
- Page props, shared props, flash values and the shared `auth.user` are encoded from their schema's type, which is what the React page receives as JSON: a schema built from validators, such as a filter form's, serves as a page's props, where a date in it failed with `Expected JSON value`.
- `ensureArray` reports a failing item under its index (`tags.1`), as `S.Array` does.
- `required(message)` shows its message when the field is missing, such as an unselected radio group, as well as when it is blank.
- `nullable(Group)` reads a form group whose every field is blank as `null`.
- A value outside a set of options reads `Choose one of: approver, finance` rather than Effect's `Expected "approver" | "finance"`, and one matching no kind of a union of objects says so rather than printing the schema.

## [1.0.0-next.1] - 2026-10-13

Changes since the previous pre-release. Every pre-release now has its own
version, so an upgrade names what changed since the one installed.

### Added

- `routes.jsonApi()` declares a group of routes as a JSON API: every request to them is a JSON client, whatever headers it sends, so a client without `Accept` or `Authorization` gets a 401 instead of a redirect to sign in, and the JSON envelope for every failure.
- Origin verification answers through the error boundary, so a refused visit gets the error page and a JSON client the envelope, and lets a request with an `Authorization` header through, since a browser never adds one cross-site by itself. A route registered twice says so.
- `BatchStatement` names a statement `dbBatch` takes, for a helper that returns statements; a raw `db.run(sql)` beside query-builder statements in a D1 batch is a type error too.

## [1.0.0-next.0] - 2026-10-13

Changes since 0.7.0. Pre-release builds before 1.0.0-next.1 all carried this
version.

### Breaking

- `setupWeb` verifies the `Origin` (or `Referer`) of state-changing requests by default, refusing another site's with 403; requests without either header pass. `security: { verifyOrigin: false }` turns it off, and `allowedOrigins` lists other origins that post.
- `upload`'s type families, such as `image/*`, leave out types a browser runs script in (`image/svg+xml`, HTML, XML), which are accepted only when named. `file()` sends `X-Content-Type-Options: nosniff`, and a body of such a type shown inline, without a `filename`, gets `Content-Security-Policy: sandbox`: an uploaded SVG served back ran script on the application's origin.
- `validateRequest` nests form and query fields named `lines[0][quantity]` or `lines.0.quantity` into objects and lists, and reads every value of a `tags[]` field, so a list in a form post or a multipart post (which Inertia sends for a form with a file) decodes as it does from JSON; such a form failed with `lines: This field is required`. `RequestContext` has `queries()`, and its `parseBody()` gives each value of a field sent more than once: a hand-built `RequestContext` adds `queries`.
- A request that asks for no HTML is a JSON client when it sends an `Accept` header (`fetch`'s `*/*`) or an `Authorization` header, as well as when it asks for or sends JSON: its failures are JSON (a 422 with the field errors, a 401 instead of a redirect to sign in), and `prefersJson` and `jsonOrRender` answer it with JSON. An API client with a bearer token got an HTML error page, and a revoked key was redirected to `/login`. Browsers, which ask for HTML, and Inertia visits are unchanged.
- `bound('project')` requires `RouteModel<'project'>`, which a route whose path or prefix has `{project}` provides, so an action or a guard layer reading a model its route does not bind is a type error at the registration (`missingRouteModels`) instead of a `RouteConfigurationError` at request time. `routes.run` binds no models. A helper annotated `Effect.Effect<A, E, BoundModels>` adds `RouteModel<'project'>`, and `BoundModels.fromModels(models)` binds the models it holds.
- `cacheInvalidate` and `cacheInvalidatePrefix` report a store failure to `EffectErrorObserverService` and succeed, instead of failing with `CacheError` (503): they follow a write that has already happened, so the 503 told the visitor a saved change had failed. The entry stays until it expires.
- `signedIn` gives a user without a `name` the name `Test User` instead of `null`, which fits Better Auth's `user` table, whose `name` is not null.
- `readPage(...).flash` is typed by setupWeb's `flash` declaration (`FlashData`) instead of `Record<string, unknown>`.
- A `{param}` without a parser in `bindings` is a plain parameter, read with `validateRequest`, beside the route's models. `bound()` failed on any route that mixed the two, because every placeholder was loaded as a model. `bound('param')` for a plain parameter fails with a configuration error naming it, and route parameter validation and cache tags cover only the route's models.
- `purges: true` on a route whose path has no `{param}` throws at registration, naming the route; it purged nothing. List the tags such a route changes, as in `purges: ['posts']`.
- Responses the `cache` route option stores vary on `Cookie` as well as `X-Inertia`. Workers Cache served a guest's cached page to a signed-in member (`auth.user: null`) and to a form redirecting back with flashed errors; now any request with a cookie renders afresh. A signed-in request on a cached route gets `Cache-Control: no-store` instead of no header and a development warning.
- `setupWeb` gives every response without a `Cache-Control` header `private, no-cache` (`DEFAULT_CACHE_CONTROL`, applied by `privateByDefault()`). With Workers Cache enabled, a response without one is stored for a heuristic lifetime and served to other visitors.
- Cache tags name records by primary key: a bound page carries `{table}:{primary key}` for each record it reads (`recordCacheTag(table, key)`), and `purges: true` purges the records its route's bindings name plus the table of the record it writes. A page read through `/posts/{post:slug}` is now purged by `PUT /posts/{post}`; tags used to name the route parameter (`post:hello-world`), so the two never matched. Bound pages no longer carry a collection tag, so a write to one record no longer purges every other record's page; an index declares the table in its `tags`. A route whose action never loaded its models loads them after it succeeds to name their records.
- `redirect(path, params, query)` fills a route path's placeholders and always answers 303: `redirect(paths.project, { project: project.id })`. The status argument is removed; a `Redirect` value can still carry another status.
- An application declares each type once, in `setupWeb`, and registers the result once: `export const web = setupWeb(new Hono<Env>(), config)` and `declare module '@popcomputer/web' { interface Register { web: typeof web } }`. The bindings type comes from the Hono environment, the database and auth types from the `database` and `auth.client` factories, the signed-in user from `auth.session`, route models from `bindings`, and pages from `pages`. The augmentation interfaces `WebDatabaseType`, `WebAuthType`, `WebBindingsType`, `WebAuthUserType`, `WebRouteBindingsType` and `WebPagesType`, which restated those types, are removed with `SessionParserOption`; `auth.session` is never separately required, since the user type is what it decodes. A test or hand-composed application registers types directly with `WebDeclaration<{ database: ... }>`.
- `auth.share` is an Effect Schema of the public user, through which the signed-in user is encoded as the `auth.user` page prop, instead of a projection function; a field it does not name never reaches the browser. `shareAuth` and `shareAuthMiddleware` take `{ schema }` instead of `project`, `fields` and `mapUser`.
- `SharedProps` from `@popcomputer/web/react` is derived from the registration (`auth.user` from `auth.share`, plus the `shared` props) instead of an interface the application augments.
- `dbTransaction` runs an Effect instead of a promise callback: `dbTransaction(Effect.gen(function* () { ... }))`. Inside it `DatabaseService` is the transaction, so every `dbQuery` and `dbMutation` the Effect runs, including those of services it calls, takes part, and domain logic between writes stays Effect code. The transaction commits when the Effect succeeds and rolls back when it fails, failing with the Effect's own typed error instead of a `DatabaseError`.
- Auth routes are ordinary routes on `routes`. `effectAuthRoutes`, which registered pages, actions and Better Auth's API on the Hono app, is removed with `AuthRoutesConfig` and `AuthActionEffect`, and `betterAuthFormAction` is replaced by `betterAuthRedirect(call, { redirectTo, errors })`, which a sign-in or sign-up action calls after its own `validateRequest`, so it can use the validated input for anything else first. `betterAuthHandler` forwards `routes.all('/api/auth/*', ...)` to Better Auth's API.
- A signed-out visitor goes to setupWeb's `auth.signInPath` (default `/login`) instead of a hard-coded `/login`: `authorize()` and `RequireAuthLayer` fail with an `UnauthorizedError` without `redirectTo`, and the boundary resolves it. `betterAuthLogoutAction` redirects to `/` by default.
- `RequestContext` has `raw()`, the request itself, for adapters that forward it.
- `WebPage<Props>` includes the shared props and `errors`, so `WithSharedProps` is removed. The `PageProps` exported from `@popcomputer/web` and `@popcomputer/web/react`, a second type of that name, is removed.
- `jsonOrRender` responses vary on `Accept` as well as `X-Inertia`, so a cache no longer serves a page's JSON to a visit or its HTML to an API client.
- A form submission that fails validation redirects back (303) to the page it came from, which receives the field errors as `errors` on its next render, as Inertia expects. The page renders with all of its own props; `errorComponent` re-rendered the form with only `errors`, so an edit page lost the record it edits. `validateRequest`'s `errorComponent` option, `betterAuthFormAction`'s `errorComponent`, `ValidationError.component` and `renderWithErrors` are removed. Errors go under the form's error bag when Inertia sends `X-Inertia-Error-Bag`. Invalid query parameters on a page visit render the error page with 422, and JSON clients get a 422 as before.
- `PageService` has `flash(key, value)` in place of `setErrors`.
- Database operations read the request's client from `DatabaseService` and give their callback the application's Drizzle client with its own types: `dbMutation(db, input, (tx, values) => ...)` is `dbMutation((db) => ...)`, and `dbTransaction(db, ...)` is `dbTransaction(async (tx) => ...)`. The `SafeTx` wrapper that required `asTrusted` or validated values erased the table type of `insert`, `update` and `delete`, so `.returning()` rows were `{ [x: string]: any }` and `.values()` and `.set()` checked no columns. Drizzle's own types now check every column, and `validateRequest`, the only way an action reads request input, removes undeclared keys. `asTrusted`, `Trusted`, `Validated`, `SafeTx`, `MutationInput` and `mergeMutationInput` are removed, and `validateRequest` returns the decoded value unbranded.
- `DatabaseMutationFailed` and `DatabaseTransactionFailed` are one `DatabaseError` with an `operation` (`query`, `mutation`, `transaction` or `batch`), with the code `WEB_DB_501_OPERATION_FAILED`. `DatabaseConstraintViolation` has `columns` and an optional `constraintName`.
- `dbTransaction` is a type error for a driver whose transactions are synchronous, such as `bun:sqlite`: its `transaction()` commits as soon as the callback returns, before any awaited write runs, so earlier writes stayed committed when a later one failed. On D1, which rejects `BEGIN`, a transaction is a defect whose message names `dbBatch`.
- `RequestContext.json()` returns `Promise<unknown>` instead of a caller-chosen type.
- `signedIn(user)` accepts partial user fields only when Better Auth's default session fits the application's signed-in user; an application whose `auth.session` adds required fields, such as a `role`, passes them, since they have no test default.
- `setupWeb` has one signature instead of overloads for applications with and without a database, so a configuration mistake is reported against the configuration rather than against the last overload.
- The data cache is an application service: provide a store with `kvCache(c.env.KV)` from `@popcomputer/web/cache` in `services.request`. Requests no longer get a `CacheService` backed by a binding named `KV`, or one that failed every call when that binding was absent. `cache()` fails only with its computation's errors: an unreachable store, or an entry that no longer matches the schema, computes the value instead and reports the failure to `EffectErrorObserverService`. `cacheGet` reads such an entry as absent. `cacheGet`, `cacheSet`, `cacheInvalidate` and `cacheInvalidatePrefix` fail with `CacheError`, now one of the package's errors (`WEB_SVC_702_CACHE_UNAVAILABLE`, 503). `CacheClientError` is removed; `CacheClient` implementations fail with `CacheError`.
- `setupWeb`'s `effect: { services }` option is `services: { request }`, and `services.app` adds services built once per isolate and shared by every request. Passing `effect` is a type error and throws with directions. Request services replace application services with the same tag; test layers from `testEnv` replace both.
- `setupWeb(app, config)` returns `{ app, routes }` where `routes` is the route builder for the application, typed by the setup: an action registered on it may use the core services, `DatabaseService` only when `database` is configured, `AuthService` only when `auth.client` is, and the services of `effect.services` and `routes.provide(layer)`. Anything else, or a failure that is not one of the package's errors, is a type error at the registration naming it (`missingServices: "@popcomputer/web/Database"`, `unhandledErrors: "PaymentDeclined"`). `routes` replaces the `RouteRegistry` setupWeb returned; `routes.toJson()` lists the routes and `routes.getRegistry()` returns the registry. `effectRoutes(app)` remains for hand-composed applications and accepts every framework service.
- Routes no longer validate input themselves: the `body`, `query`, `response`, `validateBody`, `validateResponse` and `parseOptions` route options are removed, with `validatedBody`, `validatedQuery`, `ValidatedBodyService` and `ValidatedQueryService`. `validatedBody<T>()` returned whatever type its caller named, whatever the route's schema was. Validate inside the action with `validateRequest(Schema, { request: { order: ['body'] }, parseOptions })`, which returns the schema's type. (`validateResponse` was never implemented.)
- `RouteRegistry` keeps `register`, `all`, `find`, `findByName`, `count`, `has` and `toJson`. `byMethod`, `byPrefix`, `findByPathAndMethod`, `clear` and `toTable` are removed, and route metadata no longer carries schemas, `handlerName` or `sourceLocation`; `toJson()` returns `{ method, path, fullPath, bindings, name }`.
- Route models load when the action first calls `bound()`, instead of before the action runs. A `{param}` the action never reads with `bound()` no longer answers 404 for a missing row, and `bound()` fails with `NotFoundError` (404) when the row is missing. `BoundModels` is a loader service with a `get(key)` method rather than a map; provide fixed models to an action run outside a route with `BoundModels.fromModels({ project })`.
- `validateRequest` fails with a `ValidationError` when route params, query and body provide the same key with different values (`WEB_VAL_006_SOURCE_CONFLICT`, naming the field and both sources). It merged them with the later source winning, so a body field such as `{ "id": "..." }` silently replaced the route's `{id}` parameter. Pass `request: { onConflict: 'last-wins' }` to restore the merge, or `request: { order: ['body'] }` to read only the body.
- The `request.profile` option of `validateRequest` (`'legacy'` or `'laravel'`) and the `RequestValidationProfile` and `RequestValidationConfig` types are removed. `request.order` selects the sources: `['query', 'body']` is the former `'laravel'` profile.
- The default auth user's `session.token` is `Redacted<string>`, decoded with `Schema.RedactedFromValue(Schema.String)`, so returning or rendering the auth user cannot expose the session secret. Read it with `Redacted.value`. An application's own `auth.session` decides its token's type.
- Structured error fixes are `{ description, code? }`: what to change, and code to write when there is some. The `id`, `type`, `confidence`, `automated`, `operations` and `postActions` fields are removed; their "automated" edits anchored on `setupWeb({`, which never matched `setupWeb(app, {`, and nothing applied them. Structured errors no longer carry `source` (never populated) or `docs` (every error linked to one README section that documents no codes), and the error page props no longer include `source` or `docsUrl`.
- Production JSON error responses no longer include `fixes`, which described the application's setup to clients. Development responses and error pages still do.
- Error codes the package never emitted are removed: `VAL_002_FIELD_INVALID`, `VAL_005_TYPE_COERCION_FAILED`, `AUTH_103_INVALID_CREDENTIALS`, `RES_201_ALREADY_EXISTS`, `RES_202_GONE`, `CFG_304_BINDINGS_NOT_CONFIGURED`, `DB_500_CONNECTION_FAILED` and `RTE_602_PARAM_VALIDATION`.
- The `Honertia*` and `honertia*` aliases are removed: `setupHonertia` and its nested `honertia: { ... }` configuration, the `honertia` middleware and `c.var.honertia`, `honertiaContext`, `honertiaServices`, `HonertiaService`, `HonertiaRenderer`, `HonertiaConfig`, `HonertiaInstance`, `HonertiaPage`, `HonertiaRequestContext`, `HonertiaProvidedServices`, `HonertiaApplication`, `HonertiaSetupConfig`, `HonertiaFullConfig`, and the `HonertiaDatabaseType`, `HonertiaAuthType`, `HonertiaBindingsType`, `HonertiaAuthUserType` and `HonertiaRouteBindingsType` augmentation interfaces. `UPGRADING.md` lists each replacement.
- Names without a `Web*` replacement are renamed: `HonertiaConfigurationError` is `ConfigurationError` (`_tag: 'ConfigurationError'`), `HonertiaStructuredError` is `StructuredError`, `HEADERS.HONERTIA` is `HEADERS.INERTIA`, and error codes use the `WEB_` prefix instead of `HON_` (for example `WEB_VAL_001_FIELD_REQUIRED`). The unused `CFG_303_HONERTIA_NOT_CONFIGURED` code is removed.
- Every export has one entrypoint. The root no longer re-exports `@popcomputer/web/effect`, `/effect` no longer re-exports the validators (import them from `/schema`), the KV cache (`cache`, `cacheGet`, `cacheSet`, `cacheInvalidate`, `cacheInvalidatePrefix`, `CacheError`, `CacheService`, `CacheClientError`: import them from `/cache`) or the Better Auth integration (`effectAuthRoutes`, `betterAuthFormAction`, `betterAuthLogoutAction`, `effectifyBetterAuth`, `loadUser`, `shareAuth`, `shareAuthMiddleware` and their types: import them from `/auth`), `/schema` no longer re-exports the validation helpers (import `validateRequest` and `asTrusted` from `/effect`), and `/auth` no longer re-exports services, errors and guards (import them from `/effect`). `PAGE_CACHE_TAG` is exported from `/effect` only.
- Synonyms are removed in favour of one API each: `effectHandler`, `effect` and `handle` (register actions with `effectRoutes`); `requireAuth` (use `authorize()`); `requireGuest` and `isAuthenticated` (use `currentUser`); `validate` (use `validateUnknown`); `asValidated` (validation brands its own output; use `asTrusted` for server-derived values); `optionalString` (an alias of `nullableString`); the `S` re-export from `/schema` (import `Schema` from `effect`); and `getGlobalRegistry`, `resetGlobalRegistry` and `findAppRouteRegistry` (`effectRoutes` registers with the app's registry, which `setupWeb` returns).
- Internal plumbing is no longer exported: `buildContextLayer`, `getEffectRuntime`, `getEffectSchema`, `getEffectBindings`, `errorToResponse`, `getStructuredFromThrown`, `classifyDatabaseFailure`, `pluralize`, `parseBindings`, `toHonoPath`, `deriveCacheTags`, `ResponseFactoryService`, `serializePage`, `getValidationData`, `formatSchemaErrors`, `formatSchemaErrorsWithDetails`, the error catalog, formatter and context helpers, and the structured error types other than `StructuredError` and `FieldError`. `ErrorCodes` remains.
- `setupWeb` takes the app: `setupWeb(app, config)`. The middleware-only form `app.use('*', setupWeb(config))`, which skipped the error boundary, is removed, as are `createErrorHandlers` and the `WebFullConfig` type. `registerErrorHandlers` remains for lower-level composition.
- The `popweb` CLI and the `@popcomputer/web/cli` entrypoint are removed, along with the package's `tsx` dependency. The package now has no runtime dependencies. In place of each command:
  - `generate:action`, `generate:crud`, `generate:feature`, `generate:tests-runner`: write actions and tests by hand from the README examples. The generators produced code that failed its own tests, wrote two files to `index.ts` for CRUD, and did not bundle for Workers.
  - `routes`: `setupWeb(app, config)` returns `routes`, a `RouteRegistry`; `routes.toJson()` lists every route.
  - `check`: the type checker and the configuration errors raised at runtime.
  - `db`: `drizzle-kit` or `wrangler d1 migrations`. The CLI kept a separate `.popweb-applied.json` record of applied migrations that could disagree with the database.
  - `generate:openapi`: no replacement yet.
- Test utilities move to `@popcomputer/web/testing`, which exports two functions:
  - `testEnv(layer, bindings?)` builds a request env for `app.request` whose layer's services replace the request's own. It replaces passing a layer as `env.__testLayer`, which is no longer read: an env built from configuration could carry that string key, while `testEnv` attaches its layer where only the package can read it.
  - `signedIn(user)` replaces `TestLayer.Auth.withUser(user)`.

  `describeRoute`, `createRouteTester`, `generateTestCases`, `TestLayer`, `TestCaptureService` and `EmailService` are removed. `describeRoute`'s `as: 'user'` option never signed the request in, and `TestLayer.Database.inMemory` returned every row whatever the query's `where` condition. Assert on responses instead: an `X-Inertia` request returns the page object as JSON.
- `bound(key)` fails with `RouteConfigurationError` (code `RTE_600_BINDING_NOT_FOUND`, with a hint naming the missing `{key}` placeholder) when the route does not bind `key`. It failed with `BoundModelNotFound`, which no route accepted as a handler error, so `effectRoutes(app).get('/projects/{project}', showProject)` with an action that called `bound()` did not type-check. `BoundModelNotFound` is removed; replace `Effect.catchTag('BoundModelNotFound', ...)` with `Effect.catchTag('RouteConfigurationError', ...)`.

### Added

- `dbBatch` takes a list built at run time, such as one statement per line of a form, and returns its results as a list; an empty list runs nothing.
- A route registered after an earlier route whose path matches it, such as `/products/new` after `/products/{product}`, throws at registration naming the order that works; it was never reached. Configuration errors thrown when the application starts carry their fix in the message.
- `cache()` no longer requires `ExecutionContextService`: a service built on it keeps the framework service out of its interface, and a stale value refreshes inline without one.
- The type error for `dbTransaction` on Cloudflare D1, or a driver without transactions, prints its text, naming `dbBatch`.
- A unique index on an expression, such as `lower(handle)`, is reported by its name on SQLite and D1 (`UNIQUE constraint failed: index '...'`), so `uniqueFieldErrors`'s `constraints` map it to its field; it was read as a column named `index`.
- A form posted while signed out goes to sign in with the page the form was on as `?redirect=`.
- `ErrorResponse` from `@popcomputer/web/schema` is the JSON error envelope as an Effect Schema, which a client decodes failures with; `ErrorResponseBody` is its type. `httpError(status, message, Schema, body)` checks and encodes an error's body through a schema, a test reads it with `readError(res, Schema)`, and a client decodes it with `errorResponseWith(Schema)`.
- `cache(key, effect, schema, { ttl, tags })` tags an entry with the cache tags a route's `purges` and `purgeCache` name: the route that purges one of them after a write invalidates the data along with the cached responses. `purgeCache` also works in `routes.run`.
- `testClock`'s `settle(request, maxTurns?)` runs a request that waits on the test clock to the end, moving the clock to the end of each pending sleep in turn, so an action retrying with `Schedule.exponential` waits exactly its delays.
- `setupWeb` checks its bindings when it is called: a `scope` that names no other binding, or a `foreignKey` or `references` column its table lacks, throws a `RouteConfigurationError` naming the fix, instead of failing every request to the routes that use the binding. `routeBinding(table, { scope })` types `foreignKey` by the table's columns.
- `uniqueFieldErrors`'s `constraints` match a composite key's columns in any order, in camelCase or snake_case, and the development error page of an unmapped unique violation shows the `constraints` entry that would map it.
- A data cache entry stored after the current time, as when a test sets its clock back, is a miss.
- `WebErrorPage` from `@popcomputer/web/react` types the error page component, and `readErrorPage(response)` from `@popcomputer/web/testing` reads it in a test, with the invalid fields of a page visit as `errors`.
- `betterAuthRedirect`'s and `betterAuthLogoutAction`'s `redirectTo`, and `auth.signInPath`, take declared paths, as `redirect` does.
- `tableSchema(table, overrides)` checks the columns `overrides` names with the schemas given, such as a JSON column's or a `$type<...>()` narrowing's, and derives the rest from the table.
- `uniqueFieldErrors(messages, { constraints })` names unique constraints by the field they belong on, for an index on an expression such as `lower(email)`, which reports no columns, or a composite key that belongs on another field. A constraint violation's message on development pages names the constraint and its columns.
- Once setupWeb declares `paths`, a path literal given to `redirect`, `redirectNow`, `back`, `href` or `intendedUrl` must be a declared path or an absolute URL, so a misspelled path is a type error naming the fix; a URL computed at runtime is a string and passes. `back(fallback, params)` fills its fallback's placeholders.
- `json(Schema, value)` answers with a value checked against a schema and encoded through its JSON form, as page props are, and `readJson(response, Schema)` from `@popcomputer/web/testing` decodes it in a test, so a JSON API's response shape is declared once. `readError` explains a response that is not JSON.
- `betterAuthFields(schema.user, { role: { input: false } })` from `@popcomputer/web/auth` is Better Auth's `user.additionalFields` for the named columns of the user table: each field's type, enum values and whether sign-up requires it follow the column, so a user's fields are declared once, in the table.
- `columnsOf(table, schema)` from `@popcomputer/web/schema` is the table's columns a schema's fields name, for a query's `select`, so a page schema decides what its query reads: `db.select({ ...columnsOf(projects, ProjectCard), openTasks: count(tasks.id) })`.
- `ErrorResponseBody` from `@popcomputer/web/effect` types the JSON envelope every failure answers a JSON client with, and `readError(response)` from `@popcomputer/web/testing` reads it in a test. `routes.run` takes `testEnv`'s bindings, so a test runs a scheduled job with its fakes.
- `config` from `@popcomputer/web/effect` is Effect `Config` for the Worker's vars and secrets, each name checked against the bindings the Hono app's type declares: `config.string('REGION')`, `config.redacted('API_KEY')`, `config.duration('HOLD_TTL')`. A misspelled name is a type error instead of a default silently taken.
- A JSON client's 422 carries `errors`, each invalid field's message by name, as a form's page receives them, beside `validation`.
- `redirectNow(path, params)` redirects from anywhere in an action, such as a helper or a guard layer, by failing with the redirect, which the boundary answers; values flashed before it reach the next page. `Redirect` is one of the package's errors.
- `routes.run(effect, env, ctx)` runs an Effect with the application's services outside a request, from a Worker's `scheduled` or `queue` handler: the database, `services`, `Config` from the bindings, `background()` and the builder's provided layers work as in an action. It resolves with the Effect's value and rejects with its failure; an Effect needing a service the setup does not provide is a type error naming it.
- `tableSchema(table)` from `@popcomputer/web/schema` is an Effect Schema struct of a Drizzle table's row, each column checked against its type, nullability and enum values, so page props and the signed-in user take their fields from the table: `tableSchema(schema.projects).mapFields(Struct.pick(['id', 'name']))`. Table route bindings check rows with it.
- `betterAuthSession(user)` from `@popcomputer/web/auth` is setupWeb's `auth.session` with the given user schema, as in `betterAuthSession(tableSchema(schema.user))`, so the user's fields are declared once, in the table. `BetterAuthSessionRecord` is Better Auth's session record.
- `purgeCache(...tags)` adds cache tags for the route to purge once the action succeeds, with its `purges`: records the action changed that the route does not name, such as the listing an accepted offer sold. A failed action purges nothing.
- `followRedirect(app, response, env)` from `@popcomputer/web/testing` follows a redirect as the browser would after a form, as an Inertia visit sending the cookies the response set, so the next page receives its `flash` and `errors`.
- `invalid({ field: message })` sends a form back with field errors, as `validateRequest` does, to show a domain error beside its field: `Effect.catchTag('OfferTooLow', (error) => invalid({ amount: error.message }))`. `back(fallback)` redirects to the same-origin page the request came from.
- `testClock(start)` from `@popcomputer/web/testing` gives a test one clock that every request it makes reads (`Clock`, `DateTime.now`), moved with `await time.advance('8 days')` or `time.set(date)`.
- The README's "Patterns from real applications" collects what building applications taught: rules in services with failures mapped at the action, constraints for invariants under concurrency, guard layers, webhooks, several forms on a page, list fields, cursor pagination, header counts, cached public pages and background work.
- `setupWeb`'s `paths` takes the application's route paths, as `src/paths.ts` declares them, and `routes` then registers only on those paths: a path that is not declared is a type error at its registration. A builder under `.prefix()` takes relative paths and is not checked.
- A route binding can name its Drizzle table: `bindings: { project: schema.projects }`. `bound('project')` is the table's row type, each loaded row is checked against the table's columns (types, nullability and enum values), and the parameter name need not match the table (`{ author: schema.users }`). An Effect Schema still parses a row differently, such as a column narrowed with `$type<...>()`.
- `shareProps(effect)` computes props every page shares, such as a header's unread count, when a page renders: `routes.provide(shareProps(Effect.gen(...)))`. It returns any of setupWeb's `shared` props, encoded through their schema, and never runs for a redirect or a JSON response.
- `href(path, params, query)` from the new `@popcomputer/web/paths` entrypoint builds a link from a route path, with its parameters typed from the path's placeholders (`{project}`, `{page:slug}`). An application declares each path once, in a module of paths that server and React code both import, and registers, redirects and links with it.
- setupWeb's `shared` and `flash` options declare, as Effect Schema structs, the props shared with every page and the values `flash` hands to the next page. `share(key, value)` and `flash(key, value)` accept only their fields and encode values through them; `SharedProps` and `FlashData` type them in React, and pointing Inertia's `InertiaConfig` at them types `usePage()`.
- A signed-out visit to a guarded page carries the page to the sign-in path as `?redirect=`, and `intendedUrl(fallback)` returns it after signing in, reading the parameter from the request or the sign-in page's `Referer`. Only paths on the same site are returned.
- `testEnv(layer, bindings, { database })` gives a test request its own database in place of setupWeb's `database` factory: the database operations, route model binding and the Better Auth client all use it, such as an in-process PGlite database.
- `applyMigrations(folder, run)` from `@popcomputer/web/testing` applies drizzle-kit's SQL migrations through any driver, such as Miniflare's D1 or PGlite.
- `ValidationError` has an optional `redirectTo`: a failed form submission goes to that page with its field errors instead of back, such as a wizard's last step sending errors to an earlier one.
- `file(body, { contentType, filename })` answers with a file: text, bytes, a web stream or an Effect `Stream`, inline or as a download. `json` and `text` take `{ status, headers }` as well as a status.
- `betterAuthRedirect`'s `redirectTo` can be a function of Better Auth's result returning a path or an Effect, so a sign-up can land on, or first create, the new user's own page.
- `dbQuery(query, schema)` decodes the result with an Effect Schema; a result the schema rejects fails with `DatabaseError`.
- `readPage(response, 'Projects/Show')` from `@popcomputer/web/testing` reads an Inertia page response typed by the page registry, and rejects with a message naming what the response was when it is not that page.
- `upload({ types, maxBytes })` and `nullableUpload(...)` from `@popcomputer/web/schema` validate multipart file fields; a file input left empty is no file.
- Effect `Config` reads the Worker's bindings in `services.app`, `services.request` and actions: `Config.String('BASE_URL')` reads a var and `Config.Redacted('API_KEY')` a secret. `services.app` is built with the first request's bindings. Service layers may fail with `ConfigError`, and a missing binding fails the request with `WEB_CFG_305_INVALID_CONFIG`, naming the binding in development.
- A page registry: each page component's props as an Effect Schema, passed as setupWeb's `pages`. `render` and `jsonOrRender` then accept only registered pages and check props against the schema, and encode them as JSON through it, so a `Date` reaches the client as an ISO string. `WebPage<'Projects/Show'>` types the React component with the JSON form of the same props (`Jsonify`).
- `render` and `jsonOrRender` run in a `Web.render` span naming the component.
- `ErrorPageProps` from `@popcomputer/web/react` types the error page component.
- `flash(key, value)` hands a value to the next page the user sees, as Inertia 3's page `flash` field: the page a redirect renders, or the page the same request renders. Flash data and failed-form errors travel in a short-lived `HttpOnly` cookie (`__Host-` over HTTPS) that the next visit reads and clears; Inertia prefetches leave it for the visit.
- `dbQuery((db) => ...)` for reads, failing with `DatabaseError`.
- `dbBatch((db) => [...statements])` applies statements atomically on drivers with batches (Cloudflare D1, libsql, Neon HTTP) and returns each statement's typed result.
- `uniqueFieldErrors({ slug: 'Taken.' })`, a pipeable combinator that turns a unique violation on a listed column into a `ValidationError` for that field.
- `skills/popcomputer-web/SKILL.md`, shipped in the package: the `AGENTS.md` rules as a Claude skill, generated by `scripts/build-skill.ts` and checked by the test suite. It replaces the former `honertia` skill.
- `AGENTS.md`, shipped in the package: rules for coding agents that name the one API to use for each task, with a complete action whose behavior the test suite checks.

### Fixed

- A misspelled path literal's type error shows why and lists the declared paths; it read `not assignable to parameter of type 'never'`.
- `uniqueFieldErrors`'s `constraints` also names a constraint by its columns, joined with commas, as SQLite and D1 report one: they report no constraint name, so a mapping by name never matched there.
- An invalid bound row's error names the field that failed its schema.
- `kvCache` keeps an entry at least 60 seconds, the shortest expiry Workers KV accepts; `cache()` with a shorter `ttl` failed every write and never cached. `cache()` still treats an entry as fresh only for its `ttl`.
- `HttpError.rateLimited(seconds)` sends `Retry-After` as a header as well as in the body.
- A binding `scope` can name any earlier binding of its route, not only the one before it, and a scope naming no binding before it fails with an error listing the ones it can name; it was ignored, and the route failed with a hint to add the scope it had.
- `WebPage` is a React function component (it returns React's `ReactNode`), so a page renders as JSX and resolves in `createInertiaApp`; its return type admitted any object, which React 19's types reject. `@types/react` is an optional peer dependency.
- `PageName` is the registered page names as a plain type, so `const name: PageName = 'Missing'` is a type error and `{ [Name in PageName]: ... }` checks a map of every page. TypeScript took its keys through the registered pages' constraint, `Record<string, ...>`, which admitted any string.
- `dbTransaction` is a type error on Cloudflare D1 when the database type is Drizzle's `DrizzleD1Database<typeof schema>`, which has no `$client` to recognize D1 by; D1 is also recognized by its run result.
- A page visit with invalid query parameters renders the error page with the field errors as `errors`, as a form's page receives them; they were only in its message.
- `readPage` names the error page's message when the response rendered it instead of the expected page, such as a binding a service could not read.
- A route binding whose lookup column matches more than one row, such as a slug unique only within its organization, fails with `RouteConfigurationError` (`WEB_RTE_605_BINDING_AMBIGUOUS`) naming the fix, instead of loading whichever row came first.
- A database result typed `any` is an error type naming the fix (`UntypedDatabaseResult`), so `result.meta.changes` no longer type-checks unchecked. Drizzle's D1 result types name Cloudflare's global types, which are `any` without `@cloudflare/workers-types` in tsconfig's `types`.
- `db.run(sql)` in a Cloudflare D1 `dbBatch` is a type error naming the query builder; Drizzle's D1 batch fails at runtime on it.
- A `DatabaseError`'s message on development pages and in logs names the driver's reason, along its cause chain (Drizzle's failed query, then the driver's error), so a failed batch no longer reads only "Database batch failed and was rolled back." Production still replaces database messages with a generic one.
- `upload({ types })` compares a file's media type without its parameters and in any case, so `text/plain;charset=utf-8`, which Bun and browsers send for text files, is a `text/plain` file.
- A request `testEnv(signedIn(user))` signs in gets the signed-in cache policy (`no-store`, `X-Popweb-Cache: BYPASS`) where no Cache API exists, as in tests, as a session cookie does; it got `private, no-cache`.
- `readPage(...).props.errors` reads a field's message as `string | Readonly<Record<string, string>>` (`TestFieldErrors`), so `expect(page.props.errors.name).toBe('...')` type-checks; Inertia's intersection type made it `string & Record<string, string>`.
- A page rendered for a user signed in without a session cookie, as `testEnv(signedIn(...))` signs a test request in, gets the signed-in cache policy (`BYPASS`, `no-store`), so tests can check it.
- Failed background work and cache store failures are logged through Effect's logger when no `EffectErrorObserverService` is installed, as errors and warnings respectively. They were silent.
- `cache()` serves values that hold dates: a value is stored through its schema's JSON codec (`Schema.toCodecJson`), so it decodes back to itself. A `Date` came back as a string the schema rejected, so the value was computed on every call and the decode failure went only to the error observer. `cache`, `cacheGet` and `cacheSet` accept a schema of any encoded form (`CacheSchema<V>`).
- An absent required field reports "This field is required", as an empty one does, instead of Effect's "Missing key".
- Every 404 has the same message in production, so a response cannot tell a missing record from one the visitor may not see by the resource name in the message (`notFound('Team')` against a missing `{team}` binding).
- `flash()` reaches the next page when the action's response sets cookies of its own, such as `betterAuthRedirect`'s session: Hono replaced the response's `Set-Cookie` headers when the flash cookie was added.
- Route model binding loads through the request's `DatabaseService`, so a database a test provides with `testEnv` serves `bound()` as it serves `dbQuery`. It used the `database` factory's client.
- `WebPage` types `errors` as Inertia does, so a field error and an error bag's fields (`errors.createProject.name`) both read as strings.
- `testEnv` layers apply to page visits while the page cache is on: the cache tracks bindings through a copy of the request env, and the copy lost the layer, so a test-signed-in GET ran as a guest.
- A `services.app` layer that fails to build, such as one reading a missing binding, is built again by the next request instead of failing every later request in the isolate.
- Validators for optional input accept an absent key: `checkbox` decodes it to `false`, the `nullable*` validators to `null`, `filled(schema, value)` to its default and `ensureArray` to `[]`. They failed with "Missing key", so a plain HTML form with an unchecked checkbox, or a page whose query string omitted a filter, failed validation.
- Expected failures (4xx) are no longer logged as errors; only 5xx responses are.
- `ForbiddenError`, `AuthRateLimitError` and `HttpError` render the application's error page for page and HTML requests, with their status, as `NotFoundError` does. They answered every client with JSON, which an Inertia client shows as an invalid-response modal. An `HttpError` with a `body` still answers with JSON.
- An `HttpError` with a 4xx status the catalog does not list (403, 409, 418, ...) has the code `WEB_HTTP_4XX_CLIENT_ERROR` and the title "Request Failed" instead of `WEB_HTTP_500_INTERNAL_ERROR` and "Internal Server Error".
- A request that `testEnv(signedIn(user))` signs in shares that user as the `auth.user` page prop, and the page cache does not store its response, as for a session cookie. Pages saw `auth.user: null`.
- Database constraint violations are classified through Drizzle, which wraps every driver error in a `DrizzleError` and keeps the driver's in `cause`; they were reported as `DatabaseMutationFailed`. SQLite violations (bun:sqlite, libsql, D1) are classified as `unique`, `foreign-key`, `not-null` or `check` instead of `unknown`, from the extended result code or SQLite's message.
- README and `AGENTS.md` examples type-check against the built declarations in `dist`, and a fixture application that registers its setup checks every type derived from it. Declaration emit can resolve an exported type before any application registers, which checks against `src` cannot see.
- `ResponseCachePurgeError` is one of the package's errors (`WEB_SVC_703_CACHE_PURGE_FAILED`, 500), so an action that calls `ResponseCacheService.purge`, as the README shows, can be registered.
- `WebPage` and `WithSharedProps` without props default to no page props instead of every prop being `never`, so shared props such as `errors` type-check.
- Actions that call `background()` or `cache()` type-check when registered: the route service type omitted `ExecutionContextService` and `CacheService`, which every request provides.
- A signed-out request could tell whether a route's record existed: route model bindings were queried before the action and its guards ran, so `/projects/{project}` answered 404 for a missing project and redirected to sign-in for an existing one, even behind `RequireAuthLayer`. Bindings now load when the action calls `bound()`, after the guards.
- An error's own hint, such as which `{placeholder}` a route is missing or how to install `drizzle-orm`, is now its first fix suggestion; hints were dropped before reaching the output. Configuration fixes show code for the current API (`setupWeb(app, { database: (c) => createDb(c.env.DATABASE_URL) })`, an ESM schema import) instead of `require("./db/schema")` and `drizzle(c.env.DB)`.
- Error context reads the matched route pattern with `routePath(c)` from `hono/route` instead of `c.req.routePath`, which Hono 5 removes.
- A JSON request body that is not an object (`null`, an array, a string or a number) fails validation with `422` instead of crashing the request with `500`.
- Route builder methods (`get`, `post`, `put`, `patch`, `delete`, `all`, `group`) return the builder, so registrations chain as the README shows. They returned `undefined`, and a chained call threw a `TypeError`.
- Every test file type-checks, each in its own program, as part of `bun run test:types`. Bun runs tests without type-checking, and 22 files had drifted from the package's types.
- README examples type-check against the package, and `bun run test:types` checks every TypeScript example in the README and `AGENTS.md`. Corrected examples: the `background` call takes an operation name, Workers Cache routes register through `effectRoutes(app)`, `src/routes.ts` imports its app, alternative setups read bindings the `Bindings` type declares, `authorize` predicates use a field of the default user, and the lower-level composition example is a complete module that passes its `Env` to `webServices`.

### Changed

- The package version is `1.0.0-next.0` while these changes are unreleased.
- A `shareProps` computation that fails is reported to `EffectErrorObserverService`, and the page renders without its props, instead of failing every page as a defect.
- A misspelled `config` name's type error lists the binding names it accepts.
- The package ships `CHANGELOG.md`.
- The README documents testing against the production database family (PGlite for Postgres, Miniflare's D1 for D1), `readPage`, uploads and request headers, predicate guards, `file`, where a failed form goes, what Workers Cache cannot see (cookies), what `purges: true` purges.
- `bound(key)` accepts only the keys of the registered bindings, so a misspelled key is a type error at the call (`BoundKey`).
- `dbTransaction` is a type error on Cloudflare D1 (a database whose driver client prepares and batches statements but has no `transaction`), naming `dbBatch`. It failed at runtime.
- A request built with `testEnv` that declares no `ENVIRONMENT` or `NODE_ENV` binding renders errors with development details, so a failing test shows why. Pass `ENVIRONMENT: 'production'` to test production error pages.
- `AGENTS.md` and the README describe the page registry, flash and failed-form redirects, the database operations, Effect `Config` and the auth routes. The canonical action calls `authorize()` before `bound()` and answers another member's record with 404, so its existence stays private. React page examples are type-checked with the package's React types.
- `testEnv(layer, bindings)` takes any of the bindings the application's Hono environment declares, with their declared types, so a misspelled or mistyped binding is a type error.
- `validateRequest` and `validateUnknown` report every invalid field (`errors: 'all'`) instead of the first, so a form shows all of its errors at once. Pass `parseOptions: { errors: 'first' }` for the previous behavior.
- Public operations run in spans named after them: `Web.authorize`, `Web.validateUnknown`, `Web.validateRequest`, `Web.bound`, `Web.background`, `Web.dbMutation`, `Web.dbTransaction`, `Web.cache`, `Web.cacheGet`, `Web.cacheSet`, `Web.cacheInvalidate` and `Web.cacheInvalidatePrefix`. An application that installs an Effect tracer, such as an OpenTelemetry exporter, sees where request time goes.
- The package's errors are `Schema.TaggedError` classes instead of `Data.TaggedError`, so their fields are checked when they are constructed. Construction, `_tag`, `Effect.catchTag` and the fields are unchanged; `FieldError.path` is `readonly string[]`.
- The `hono` peer range is `^4.10.0` (was `>=4.0.0`) and the `drizzle-orm` peer range is `>=0.30.0 <1.0.0` (was `>=0.30.0`). Hono releases before 4.10 fail to type-check the package, and the open upper bounds admitted Hono 5 and Drizzle 1.0, which both break it: Hono 5 removes `c.req.routePath` and changes `app.onError`, and Drizzle 1.0 removes the relation helpers route model binding reads.
- Tested against Effect 4.0.3, Hono 4.13.13, Better Auth 1.7.7 and Drizzle ORM 0.45.4.
- The package is built and type-tested with TypeScript 7. Emitted JavaScript is unchanged and declarations differ only in formatting, so applications on TypeScript 5.x keep working.

## [0.7.0] - 2026-10-12

### Added

- Pages are cached at Cloudflare's edge by default. `setupWeb` serves a page from the Cache API, before database, auth or rendering work, when producing it read nothing request-specific: no binding on `c.env` (D1, KV, R2, Durable Objects, service bindings), no request header or request state through `RequestService`/`RequestStateService`, and no route model binding. Anything else renders on every request. Cached pages are keyed by deploy, via the `CF_VERSION_METADATA` version metadata binding when present or the asset version otherwise, and browsers always revalidate them. Signed-in requests, `Authorization`, app cookies, partial reloads, stale Inertia versions and development bypass the cache, and a page is stored only if the final response, after all middleware, sets no cookie and no other `Cache-Control`. The `X-Popweb-Cache` header reports `HIT`, `MISS`, `DYNAMIC` or `BYPASS`.
- `cache: false` on a route always renders it fresh; `pageCache: false` in `setupWeb` turns the page cache off; `markPageDynamic(c)` marks a page dynamic from Hono middleware; `pageCache({ version })` adds the cache to lower-level compositions.
- `PAGE_CACHE_TAG` (`popweb:page`), a Cache-Tag on every page the `cache` route option stores in Workers Cache.

### Changed

- Signed-in requests (a session cookie or `Authorization`) whose response sets no `Cache-Control` now get `Cache-Control: no-store`.

### Fixed

- Apps without `drizzle-orm` installed bundle for Cloudflare Workers again. Route model binding loaded the optional peer with `import('drizzle-orm')`, which esbuild (used by Wrangler) and Bun must resolve at build time, so every Worker build failed with `Could not resolve "drizzle-orm"` unless the package was installed. The import now sits in a `try` block, which those bundlers leave for runtime when the package is missing; apps that install `drizzle-orm` still bundle it. A binding route that runs without it fails with `RouteConfigurationError` (`HON_CFG_305_INVALID_CONFIG`) and an install hint.
- The `cache` route option no longer lets browsers keep pages. A cached HTML document names its deploy's hashed assets, which the next deploy removes, so a visitor returning within `maxAge` could load scripts that no longer exist and see a blank page. HTML documents and Inertia page objects now get `Cache-Control: public, max-age=0, must-revalidate`, and `maxAge` and `staleWhileRevalidate` move to `Cloudflare-CDN-Cache-Control`, so only Cloudflare keeps pages. Cached responses that are not pages, such as JSON APIs and text, are unchanged.

## [0.6.0] - 2026-10-09

### Breaking

- Effect 4 stable is required. The `effect` peer range is `^4.0.0` (tested with 4.0.2) and no longer accepts `4.0.0-rc.*` prereleases.

### Added

- `vite.script()` and `vite.hmrHead()` accept the dev server's origin (a string or `URL`) as well as a port, exported as the `ViteDevServer` type. Invalid ports and non-HTTP(S) origins fail with `HonertiaConfigurationError`.

### Fixed

- The package runs on Effect 4.0 stable. 0.5.0 declared `^4.0.0-rc.109`, which admitted Effect 4.0.x, but called `SchemaTransformation.transformOrFail` and `Schema.isLengthBetween`, which Effect renamed before 4.0.0, so importing it failed at runtime. Schema helpers now use `transformEffect` and `isBetweenLength`.
- `generate:openapi` keeps documented request and response objects closed (`additionalProperties: false`). Effect 4.0 leaves undeclared properties open by default, which would otherwise loosen every generated contract on upgrade.
- The built-in pattern validators (`digits`, `digitsBetween`, `ipv4`, `ipv6`, `macAddress`, `email`, `alpha`, `alphaDash`, `alphaNum`) and the patterns emitted by `generate:action` and `generate:feature` use Unicode (`u`) regular expressions. Effect 4.0 exports a JSON Schema `pattern` only for Unicode patterns, so these validators would otherwise disappear from generated OpenAPI documents. Matching is unchanged.
- `popweb` runs when started through the `node_modules/.bin/popweb` symlink. The entrypoint check compared the symlink path with the module path, so installed projects got no output and exit code 0. Both paths are now compared after resolving symlinks.
- `createTemplate` marks its `<title>` with Inertia's `inertia` attribute, so `<Head title>` replaces it. Previously the document had two titles and browsers showed the static one.
- `bun run test` builds the package before running tests, so generated-code tests import the current `dist/` instead of a stale or missing build.

## [0.5.0] - 2026-09-12

### Breaking

- `TestCaptureService.get` is an Effect value instead of a zero-argument method. Use `yield* capture.get` instead of `yield* capture.get()`.
- Numeric form coercion, numeric route bindings, and persisted cache timestamps reject non-finite numbers. `nullableString` continues to coerce scalars but rejects objects and arrays.

### Changed

- Cache freshness and timestamps use the Effect clock. Auth test fixtures also use the provided clock for session expiry, and `createRequestTracker` accepts a Clock service for deterministic request timestamps.
- Database transaction and route-layer types preserve their inferred clients, service requirements, and typed failures more precisely.
- Effect workflows use typed failures, Schema decoding, and simpler composition. Native Hono, SDK, CLI, and test-runner exceptions are documented in `LINTING.md`.
- Cache and background-work tests use TestClock and Deferred to control time and completion.

### Fixed

- `declined` correctly decodes negative form values such as `0`, `"false"`, `"no"`, and `"off"` to `false`.
- Migration tracking JSON is validated. Malformed tracking data and unexpected filesystem failures return errors instead of being accepted or treated as empty migration history.
- CLI health checks reject unknown `--only` check names.
- Structured error messages preserve literal replacement text and avoid coercing arbitrary object parameters into diagnostics.

## [0.4.0-rc.1] - 2026-08-15

### Added

- **Effect-native Better Auth boundary**: `effectifyBetterAuth(auth)` mirrors the concrete, plugin-aware `auth.api` with Effect-returning endpoints while retaining the original argument and success types. Better Auth API failures are normalized into a typed failure union, and `raw` remains an explicit escape hatch.
- **Better Auth background-task ownership**: Auth factories receive a `backgroundTasks` service compatible with Better Auth's `advanced.backgroundTasks`. Cloudflare requests use `waitUntil`; local and test requests drain the promises before their scoped runtime is released.

### Changed

- **Effect 4 runtime and schema model**: The package now requires Effect 4 (`4.0.0-rc.109`) and uses its `Context.Service`, flattened `Cause`, managed-runtime `Exit`, and rewritten Schema APIs throughout source, generated code, and tests.

### Breaking

- **Effect 3 is no longer supported**: Applications must upgrade their Effect dependency and Effect-facing schemas, services, layers, and handlers to Effect 4. This release targets Effect `4.0.0-rc.109` and is therefore published as a prerelease.

### Fixed

- **Rejected auth responses preserve Better Auth headers**: Verified headers accumulated in resolved error responses or Better Auth `APIError` metadata now survive typed error mapping and the shared HTTP error renderer, with `Set-Cookie` values appended safely and framework representation headers retained. Thrown Better Auth redirects preserve their status, `Location`, and cookies instead of becoming 502 responses. APIError verification requires a valid numeric `statusCode`, so unverified thrown objects cannot inject response headers.
- **Better Auth façade protocol fidelity**: Explicit `asResponse: true` calls retain raw error responses in the success channel, and plugin domain results with a numeric `status` are only treated as HTTP envelopes when they also carry `headers` or `response`. Proxy reflection now reports only real endpoints and enumerates them consistently.
- **Pre-bridge background cleanup**: Auth promises are drained even when session loading or other middleware fails before the Effect bridge is reached.

## [0.3.0] - 2026-08-10

### Added

- **`@popcomputer/web` package identity**: The framework now publishes under the Popcomputer npm organization while remaining in Patrick Ogilvie's personal GitHub account. The package exposes the `popweb` executable and scoped subpath imports such as `@popcomputer/web/effect`.
- **Clean public names**: `setupWeb`, `web`, `webContext`, `webServices`, `PageService`, `PageRenderer`, and the `Web*Type` augmentation interfaces are the canonical API. Deprecated Honertia-named aliases remain in 0.3 to support controlled source migration.
- **Declarative, fail-closed route model binding**: Every binding now registers an Effect Schema in top-level `setupWeb({ bindings })`. Lookup parameters and database rows are parsed before `bound()` can expose them. Nested bindings must have a relationship discoverable from Drizzle metadata or an explicit `routeBinding(schema, { scope })`; an ambiguous child route now fails with a configuration error instead of silently querying without its parent constraint.
- **Precise database dependency failures**: `dbMutation` and `dbTransaction` now fail with tagged `DatabaseMutationFailed`, `DatabaseTransactionFailed`, or `DatabaseConstraintViolation` values. Common PostgreSQL, MySQL, and SQLite constraint codes are classified at the exception boundary, enabling narrow `Effect.catchTag` recovery without a broad `Error` channel.
- **Runtime-owned background Effects**: `background(operation, effect)` preserves the request Effect context, uses Cloudflare `waitUntil`, keeps the runtime alive until scheduled work settles, and reports failures to `EffectErrorObserverService` with the operation name. Non-Worker runtimes execute the work inline rather than dropping it.
- **Application-owned route metadata**: Each Hono app now owns its `RouteRegistry`. The `routes`, `check`, and `generate:openapi` commands load the selected application with `--app <entrypoint>`, removing correctness dependence on process-global registration state.

### Changed

- **One flat application setup and error boundary**: `setupWeb(app, config)` installs the middleware stack, Effect bridge, not-found renderer, and Hono error handler together, and returns `{ app, routes }`. `version`, `render`, `database`, `schema`, and `bindings` are top-level fields rather than being nested under another framework-named object. Typed failures, defects, plain Hono exceptions, and 404s share the same environment detection, redaction, rendering, status, logging, and observation policy.
- **One owner for each setup concern**: The setup root owns the renderer, database, schema, and route bindings; `auth` owns auth construction, session parsing, cookies, and public projection; `effect` owns only custom Effect services. This removes silent precedence between duplicate configuration sources while preserving schema and binding overrides on standalone `effectBridge()` and `effectRoutes()` composition seams.
- **Migration tracking rename without replay risk**: `popweb` writes `.popweb-applied.json` and falls back to reading `.honertia-applied.json`, so existing projects do not rediscover already-applied migrations.
- **One application-owned Effect runtime**: Effect is now a peer dependency aligned with `@popcomputer/document-graph`, preventing duplicate Context tag and runtime identities when both packages are installed in one application.
- **Authentication is parsed and safe by default**: `auth.client`, `auth.session`, and `auth.share` make the session boundary and public projection explicit. A null provider result means anonymous, provider exceptions become `SessionLookupUnavailable`, malformed sessions become `InvalidAuthSession`, and the default shared user is limited to `id`, `name`, and `image`.

### Breaking

- The npm package changes from `honertia` to `@popcomputer/web`; all package and subpath imports must use the new scoped name.
- The CLI executable changes from `honertia` to `popweb`.
- The canonical setup shape changes from `setupHonertia({ honertia: { version, render, ... } })` to flat `setupWeb({ version, render, ... })`.
- Route-model bindings backed by a database require a registered row parser. Nested bindings without provable or explicit scope no longer run unscoped.
- `effect.schema` and `effect.bindings` are not accepted by `setupWeb()`. Move them to top-level `schema` and `bindings` respectively.
- CLI route introspection requires `--app <entrypoint>` unless a registry is supplied through the programmatic API.
- Inertia error pages preserve the structured HTTP status instead of coercing failures to 200.

## [0.2.1] - 2026-08-02

### Changed

- **`setupHonertia()` now models database presence in its configuration type**: With the standard Honertia module augmentations, bindings, database, auth, and custom Effect services are inferred from `setupHonertia({...})` without explicit generics. The supported use cases are explicit:
  - **Database-backed auth**: Configure `database` and `auth`; the auth factory receives a required, inferred `db`. This is the normal Better Auth setup for persistent users, accounts, sessions, verification records, and database-dependent plugins. Application-side non-null assertions and impossible `db === undefined` guards are no longer needed.
  - **Stateless auth**: Configure `auth` without `database`; the auth factory receives only the request context. This supports Better Auth's intentional signed/encrypted-cookie mode without presenting a meaningless `db: undefined` service.
  - **Database without auth**: Configure `database` alone for applications that need persistence but no authentication.
  - **Neither database nor auth**: Configure only Honertia's core renderer and version for public or otherwise stateless applications.
  - **Migration from the 0.2.0 demo API**: Remove placeholder generic arguments such as `setupHonertia<Env, unknown, unknown, Services>(...)` and call `setupHonertia({...})`; the configured factories and service layer now supply those types. Explicit `unknown` no longer stands in for an absent database because database presence is represented deliberately rather than ambiguously.
- **Default console error output never contains raw `Error` objects**: `createErrorHandlers()` no longer writes raw `Error` objects to `console.error` in production. Explicit development environments retain structured terminal diagnostics; production emits a single-line, client-safe structured projection (code, tag, category, HTTP status, request id — with sensitive messages replaced) so platform logs such as `wrangler tail` keep a correlation signal. Full-detail production reporting belongs in `EffectErrorObserverService` or another configured telemetry sink.
- **Better Auth compatibility is tested against 1.6.25 and capped below 2.0**: Honertia's development dependency is pinned for reproducible integration tests, Drizzle test and demo dependencies are aligned with Better Auth's `^0.45.2` peer, and the optional Better Auth peer range continues to support 1.x without silently accepting a future breaking major.
- **The Effect-first error and observability contract is now explicit**: Expected application failures belong in Effect's typed error channel; defects thrown inside `effectHandler` or `effectRoutes` are observed by `EffectErrorObserverService`; exceptions from plain Hono handlers or middleware are rendered safely but remain outside that observer's reporting guarantee. Direct plain-Hono business handlers are documented as an anti-pattern, while framework middleware remains a supported boundary.

### Fixed

- **`betterAuthFormAction()` now handles resolved Better Auth error responses**: Better Auth 1.6 returns `Response` objects for server API calls that include a `Request`, including expected 401/422 login and registration failures. Honertia now normalizes thrown API errors, resolved HTTP error responses, and status envelopes before deciding whether to redirect. Verified Better Auth 4xx request rejections enter the existing `ValidationError` form-rendering path with typed `status`, `code`, and `message`; auth rate limits become `AuthRateLimitError` with a real 429 response and `Retry-After` guidance; 5xx and unknown dependency failures become safe `HttpError` values. Auth and error mapper callbacks also use the configured `AuthType` and exported `BetterAuthActionError`, removing application-side casts.

### Security

- **The external-error-reporting example no longer serializes raw errors**: Documentation now demonstrates an allowlisted structured telemetry projection instead of forwarding `event.error.message` and arbitrary metadata.
- **Unknown Better Auth dependency failures can no longer become client-visible validation messages**: Only resolved Better Auth error results or thrown `APIError` instances carrying a valid HTTP status are eligible for form error mapping. Arbitrary thrown objects with `message`, `code`, or `status` fields are classified as authentication-service failures, so database, network, and provider diagnostics cannot be rendered into production form errors.

## [0.2.0] - 2026-08-01

### Security

- **Nested route-model binding parent scoping is now enforced**: For a nested binding like `/workspaces/{workspace}/api-keys/{apiKey}`, the child lookup is now correctly constrained to the resolved parent (`WHERE id = ? AND workspace_id = ?`). Previously the parent constraint was **silently dropped** for every real-world schema: relation introspection stubbed Drizzle's `relations()` helpers and always threw internally (swallowed by a bare `catch`), and even the intended path indexed tables by SQL column name (`workspace_id`) where Drizzle keys them by JS property name (`workspaceId`). The child therefore resolved globally by id — a cross-tenant IDOR for any handler that trusted the bound model. Foreign keys are now discovered from the child table's inline `.references()` metadata first, then from `relations()` definitions evaluated with Drizzle's real helpers, and all lookups use JS property keys. Composite relations apply every child/parent column pair atomically rather than scoping by only the first pair. Regression-tested against the idiomatic camelCase-key / snake_case-column shape and composite tenant/parent relations on real SQLite tables.
- **Production JSON errors use an explicit client-safe projection**: `JsonErrorFormatter` now accepts a `safeMessages` option (enabled on the production formatters wired by `createErrorHandlers` and the Effect handler). When on, every 5xx message is replaced with a generic string regardless of category, 5xx `HttpError` bodies and unknown extensions are omitted, and validation details exclude the rejected input value while retaining useful field messages and paths. Previously, 5xx errors categorized as `http`, caller-provided bodies, and raw validation values (including passwords or tokens) could be serialized back to API/JSON clients. The message scrubbing logic is shared via `getClientSafeMessage()` so the JSON and Inertia paths cannot drift.
- **`CF_PAGES_BRANCH` no longer implies development mode**: Dev-mode detection in the Effect handler and `detectOutputFormat()` now requires an explicit `ENVIRONMENT=development` / `NODE_ENV=development`. `CF_PAGES_BRANCH` is set on *all* Cloudflare Pages deployments, including production, so keying dev errors off it exposed stack traces, source locations, and raw messages on production Pages sites. Pages previews that want verbose errors should set `ENVIRONMENT=development`.

### Added

- **First-class Cloudflare Workers Cache support**: A declarative `cache` route option emits correct Workers Cache headers with Inertia-aware guard rails — `Cache-Control: public, max-age=…[, stale-while-revalidate=…]` plus `Vary: X-Inertia` on successful GET/HEAD responses only; partial reloads are marked `no-store`; a handler's own stricter `Cache-Control` (`no-store`, `private`, `no-cache`) always wins over the route option; responses that set cookies are never publicly cached; and private requests — an `Authorization` header, a loaded `authUser`, or a Honertia-known session cookie (better-auth's cookies plus any `loadUser({ sessionCookie })` name) — are never publicly cached, with a once-per-route dev warning. Unrelated cookies (analytics, consent) do not disable caching. Bound routes automatically derive `Cache-Tag` values from their bindings (`project:123,projects`), and a `purges` option on mutating routes purges those same derived tags (or explicit ones) after success via the new `ResponseCacheService` — a typed client probing both documented runtime surfaces (`ctx.cache` and `cloudflare:workers`) that no-ops (with `isAvailable: false`) where the purge API is unavailable — including current dev/preview runtimes; programmatic purge is a staged platform capability until Cloudflare's rollout completes (cache headers and tags work everywhere today). On a cache hit the Worker never runs: zero CPU, no Effect runtime construction, no binding queries. Requires `"cache": { "enabled": true }` in wrangler config.
- **Typed request context (`honertiaContext` / `honertiaServices`)**: Framework per-request state (db, auth, authenticated user, renderer instance, Effect runtime wiring) now lives in one typed `HonertiaRequestContext` instead of ad-hoc string keys on Hono's context. Plain Hono middleware reads it with `honertiaContext(c)` (e.g. `const { authUser, db } = honertiaContext(c)`), and apps composing middleware manually wire services with `app.use('*', honertiaServices((c) => ({ db, auth })))` instead of hand-rolled `c.set('db', ...)`. `c.var.honertia` remains the supported public rendering API for plain Hono handlers.
- **`verifyOrigin()` middleware (opt-in CSRF defense-in-depth)**: Verifies the `Origin` (falling back to `Referer`) of state-changing requests against the request's own origin plus an optional allowlist. Wire it via `setupHonertia({ security: { verifyOrigin: { ... } } })` or `app.use('*', verifyOrigin(...))`. Header-less requests (native apps, server-to-server) are allowed by default; set `requireOrigin: true` for a strict browser-only surface.
- **Configurable shared-user projection**: `shareAuth(config)`, `shareAuthMiddleware(config)`, and `setupHonertia({ auth: { shareFields, mapSharedUser } })` can now limit which user fields are serialized to the client as `auth.user`. Previously the entire user record (email, admin flags, …) was embedded in every page payload.
- **`parseOptions` for validation (mass-assignment hardening)**: `validateRequest`, `validate`, and `validateUnknown` accept a `parseOptions` option, and route-level `body`/`query` validation accepts `parseOptions` in `EffectRouteOptions`. Pass `{ onExcessProperty: 'error' }` to reject request payloads carrying fields the schema does not declare (422 `ValidationError` naming the offending field) instead of silently discarding them. The default remains Effect Schema's `ignore`.
- **`RequestStateService` — request-scoped state shared with Hono middleware**: A new base service backed by Hono's context variables (`c.set`/`c.var`). An Effect action can publish a value (e.g. a verified API key's environment) that wrapping Hono middleware reads after `next()`, and can read values middleware set before the route ran — no more duplicate lookups on either side of the Effect boundary.
- **`prefixMiddleware()` on the route builder**: Attaches Hono middleware to the builder's whole prefix **including unmatched paths**, so cross-cutting response policy (error redaction, envelope shaping, security headers) also applies to 404s. Per-route `.middleware()` only runs when a route matches; a request to an unknown path under the prefix previously bypassed it entirely.

### Changed

- **`shareAuth` is now a factory** (`shareAuth()` instead of `shareAuth`). Calling it with no arguments preserves the previous full-user behavior. **Breaking** for code that referenced `shareAuth` as an `Effect` value directly.
- **`findRelation` is now async and returns complete JS-property column pairs**: It dynamically imports `drizzle-orm` and resolves `{ columnPairs: [{ foreignKey, references }, ...] }` as JS property keys (`workspaceId`) rather than SQL column names (`workspace_id`). Composite relations include every pair. **Breaking** for code that called `findRelation` directly.
- **Nested bindings that can now be scoped return 404 for cross-parent children**: Requests that previously (incorrectly) resolved a child belonging to a different parent now return 404. This is the security fix above viewed as a behavior change — apps that relied on the unscoped behavior for legitimate lookups should bind the child at the top level instead of nesting it.
- **`c.var.db` / `c.var.auth` / `c.var.authUser` are no longer set** (**Breaking**): Framework state moved to the typed request context — read it with `honertiaContext(c)`. Authentication construction moved from `honertia.auth: (c) => ...` (reading `c.var.db`) to top-level `auth.client: (c, { db }) => ...`. Apps wiring services manually must switch from `c.set('db', ...)` to the `honertiaServices()` middleware; providing `DatabaseService` through a custom Effect services layer is no longer supported for route model binding.
- **`userKey` / `authUserKey` options removed** (**Breaking**): `loadUser`, `shareAuthMiddleware`, `setupHonertia({ auth })`, and `effectBridge` no longer accept a configurable context key for the authenticated user; the user is published on the request context as `authUser`.
- **Unconfigured services fail at `yield*`, not at property access** (**Breaking**): `DatabaseService`/`AuthService` are provided to the Effect layer only when configured; the throwing proxy placeholders are gone. Yielding an unconfigured service is now itself a configuration error (previously, yielding without touching a property succeeded silently), rendered as the same structured `CFG_300`/`CFG_301` response with a setup hint. Routes that never yield the service are unaffected. Route model binding without a configured database now renders that configuration error instead of a misleading 404.

### Fixed

- **Partial reloads no longer evaluate filtered-out lazy shared props**: `honertia.render()` now computes the `only`/`except` partial filter before resolving shared props, so a `share(key, () => expensive())` closure that the client did not request is never invoked. Shared props overridden by an explicitly passed prop of the same name are also skipped. This restores the intended performance contract of partial/lazy props.
- **Default logout clears the `__Secure-` cookie variant**: The built-in logout handler in `effectAuthRoutes` now clears both the plain and `__Secure-` prefixed session cookie (matching `betterAuthLogoutAction`), so logout reliably revokes the cookie over HTTPS.
- **Dev warning for unscopable nested route-model bindings**: When a nested binding (e.g. `/users/{user}/posts/{post}`) cannot be scoped to its parent because no foreign key or relation is discoverable in the Drizzle schema, the child silently resolves by primary key alone — an IDOR footgun. Honertia now warns in development so the handler author adds an explicit ownership check, an inline `.references()`, or a `relations()` definition. (With the scoping fix above, this warning now only fires when the schema genuinely declares no link between the tables.)
- **Workers Cache purge rejections now fail the mutation**: The purge adapter parses Cloudflare's resolved result and requires `success: true`. A resolved `{ success: false, errors: [...] }` or malformed response now becomes `ResponseCachePurgeError` instead of being treated as success and leaving stale entries behind.
- **Cache tags now conform to Cloudflare's wire constraints**: Valid printable-ASCII tags remain unchanged; spaces, Unicode, control characters, and commas are percent-encoded identically for response headers and purges. Tags over Cloudflare's 1,024-character limit, response tag sets over 1,000 tags or 16 KB aggregate, and purge calls over 100 tags fail closed instead of sending data Cloudflare rejects or silently drops.

## [0.1.45] - 2026-04-28

### Added

- **`serializePage(page)` helper**: Added a public helper for safely embedding an Inertia page object inside a `<script type="application/json">` initial page payload. The serializer follows the approach used by `@hono/inertia`, escaping forward slashes so `</script>` sequences inside props cannot close the script element early.

### Changed

- **`createTemplate()` now uses Inertia's script-element bootstrap payload**: The default template now emits:

  ```html
  <script data-page="app" type="application/json">...</script>
  <div id="app"></div>
  ```

  instead of storing the page object in a `data-page` attribute on the root div. This aligns Honertia with the newer Inertia script-element initial page transport and avoids HTML attribute encoding for large page props.

### Fixed

- **Test utilities now parse script-element page payloads**: `parseHtmlResponse()` and the default test app renderer now understand the new initial page payload format.

## [0.1.44] - 2026-04-05

### Added

- **`EffectErrorObserverService` — optional error reporting sink**: Register a single observer in `setupHonertia({ effect: { services } })` and receive every request-time Effect failure or defect, whether handled or not. This is the main integration point for PostHog, Sentry, and similar telemetry systems.

  ```typescript
  import { EffectErrorObserverService, type EffectErrorEvent } from '@popcomputer/web/effect'

  app.use('*', setupHonertia<Env>({
    effect: {
      services: (c) =>
        Layer.succeed(EffectErrorObserverService, {
          observe: (event: EffectErrorEvent) =>
            Effect.tryPromise({ try: () => reportToSentry(event), catch: () => undefined })
              .pipe(Effect.asVoid, Effect.catch(() => Effect.void)),
        }),
    },
  }))
  ```

- **`reportEffectError(error, options?)`**: Report intentionally recovered errors to the same observer. Use this with `Effect.tapError` when you catch an error and fall back gracefully but still want it tracked. The observer always receives it as a `source: 'user'`, `handling: 'handled'` event. `metadata` is optional.

  ```typescript
  yield* Effect.tryPromise({ ... }).pipe(
    Effect.tapError((error) => reportEffectError(error, { metadata: { area: 'home' } })),
    Effect.catch(() => Effect.succeed(false))
  )
  ```

- **Error observer events for defects and the temp-runtime path**: The observer now fires for all unhandled failure paths — typed failures, structured defects, generic defects, and the fallback unknown failure path. It also fires correctly when `effectHandler` or `EffectRouteBuilder` creates its own temporary runtime (i.e. when no `effectBridge` middleware is present), by propagating `EffectBridgeConfig` through Hono context.

### Fixed

- **`ValidationError` propagation from `EffectRouteBuilder` schema validation**: Body and query validation now runs through a proper `Exit`-aware wrapper (`runValidation`) instead of bare `Effect.runPromise`. Previously, a `ValidationError` thrown during schema validation could surface as an untyped exception rather than being handled by the structured error path.

## [0.1.43] - 2026-02-18

### Changed

- **`EffectRouteBuilder.provide()` now accepts context-aware layer requirements**: `provide()` can now take layers whose input environment depends on route context services (`BaseServices`), previously provided services, or bridge-level custom services. This aligns TypeScript with existing runtime behavior for patterns like global shared Inertia props.

### Fixed

- **`provide()` layer composition now resolves cross-layer dependencies**: Previously, `.provide(layerA).provide(layerB)` where `layerB` depends on `ServiceA` from `layerA` would type-check but fail at runtime with `Service not found`. The internal composition used `Layer.merge` (parallel, no dependency resolution) instead of `Layer.provideMerge` (sequential, feeds earlier outputs into later inputs). Layers provided via chained `.provide()` calls now correctly receive services from previously provided layers.

## [0.1.42] - 2026-02-12

### Added

- **Request input source configuration for `validateRequest`**: New `request` option controls how request data is extracted and merged. Supports built-in profiles (`'legacy'`, `'laravel'`) and fine-grained control with custom merge order and conflict handling policies (`'last-wins'`, `'first-wins'`, `'error'`).
  ```typescript
  // Laravel-style: query + body only (route params excluded)
  const input = yield* validateRequest(Schema, { request: 'laravel' })

  // Custom merge order with conflict detection
  const input = yield* validateRequest(Schema, {
    request: {
      order: ['params', 'query', 'body'],
      onConflict: 'error',
    },
  })
  ```

- **Exported request validation types**: `RequestValidationSource`, `RequestValidationProfile`, `RequestValidationConflict`, `RequestValidationOptions`, and `RequestValidationConfig` are now exported from `@popcomputer/web/effect` and `honertia`.

### Changed

- **JSON content type detection now supports `+json` suffixes**: Content types like `application/vnd.api+json` are now correctly parsed as JSON when extracting request body data.

## [0.1.41] - 2026-02-06

### Added

- **`honertia` CLI binary**: The package now ships an executable. Run CLI commands directly via `bunx honertia <command>` or `npx honertia <command>`. Supports all subcommands (`routes`, `check`, `db:migrate`, `generate:action`, `generate:crud`, `generate:feature`, `generate:openapi`, `generate:tests-runner`) with grouped aliases (`honertia generate action` = `honertia generate:action`).
  ```bash
  bunx honertia routes --json
  bunx honertia generate:action projects/create --method POST
  bunx honertia db:migrate --preview
  ```

- **Scoped mutation input for `dbMutation` and `dbTransaction`**: New overloads that accept a `Validated<I> | Trusted<I>` input object. Inside the callback, database write methods only accept values carrying the matching scope brand, preventing accidental ad-hoc writes.
  ```typescript
  const txInput = asTrusted({
    createProject: { name: input.name, userId: auth.user.id },
  })

  yield* dbMutation(db, txInput, async (db, scoped) => {
    await db.insert(projects).values(scoped.createProject)
  })
  ```

- **`mergeMutationInput` helper**: Merges additional fields (e.g., transaction-derived IDs) into a scoped mutation input while preserving its scope brand. Patch keys must already exist on the scoped input shape (enforced at compile time).
  ```typescript
  const itemInsert = mergeMutationInput(scoped.createItem, { orderId: created.id })
  ```

- **`MutationInput` type export**: The `MutationInput<Scope, A>` type is now exported from `@popcomputer/web/effect` for explicit type annotations on scoped mutation objects.

- **`validateUnknown` function**: New function for validating unknown/untyped data (external JSON, raw payloads). The original `validate` now enforces compile-time typed input (`data: I`), while `validateUnknown` accepts `data: unknown`.
  ```typescript
  // Typed -- compile-time check on field names
  yield* validate(CheckoutSchema, { status: 'pending', quantity: '2' })

  // Unknown -- for raw/external payloads
  yield* validateUnknown(CheckoutSchema, someUnknownPayload)
  ```

- **`createBodyParseValidationError` export**: Constructs a detailed `ValidationError` for malformed request bodies with actionable hints and structured `fieldDetails`.

- **OpenAPI YAML output format**: The `generate:openapi` command now supports `--format yaml`. New `formatOpenApiOutput(spec, format)` function exported from `@popcomputer/web/cli`.
  ```bash
  honertia generate:openapi --output openapi.yaml --format yaml
  ```

- **CLI generators now write files to disk**: `generate:action`, `generate:crud`, `generate:feature`, `generate:openapi`, and `generate:tests-runner` now create files on disk instead of only printing output. Use `--force` to overwrite existing files.
  ```bash
  honertia generate:action projects/create --method POST --path /projects
  honertia generate:action projects/create --force  # overwrite existing
  ```

- **`authUserKey` option in `EffectBridgeConfig`**: Specify which Hono context variable key holds the authenticated user instead of the hardcoded `'authUser'`.

- **`loadUser` session cookie optimization**: The middleware now checks for the session cookie before calling `auth.api.getSession()`. If absent, the auth API call is skipped entirely.

- **Migration `-- @down` marker support**: Migration SQL files can include a `-- @down` (or `-- down` or `-- rollback`) section. The CLI parses these into separate `upStatements` and `downStatements`.
  ```sql
  CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT);
  -- @down
  DROP TABLE users;
  ```

- **DB migration tracking via JSON file**: `dbMigrate` now persists applied migration state to `.honertia-applied.json` alongside migration files.

### Changed

- **BREAKING: `CacheClient.list` now supports cursor pagination metadata**: The `list` method now accepts an optional `cursor` and returns `{ keys, list_complete, cursor }` to align with paginated backends like Cloudflare KV. All custom `CacheClient` implementations must be updated.
  ```typescript
  list(options?: { prefix?: string; cursor?: string }): Effect.Effect<{
    keys: Array<{ name: string }>
    list_complete: boolean
    cursor?: string
  }, CacheClientError>
  ```

- **BREAKING: `validate` now enforces typed input**: The `data` parameter changed from `unknown` to `I` (the schema's encoded type). Code passing untyped data must switch to `validateUnknown`.

- **SWR behavior in non-Worker environments**: When `ExecutionContextService.isAvailable` is `false`, stale entries within the SWR window are now recomputed synchronously instead of serving stale until SWR expiration.

- **Code generators scaffold `dbMutation`/`asTrusted` for mutations**: `generate:action`, `generate:crud`, and `generate:feature` now produce proper mutation patterns with `dbMutation`, `asTrusted`, and `redirect` for non-GET methods.

- **Generated inline tests use `setupHonertia` and cookie-based auth**: Tests now use the unified setup function and authenticate via session cookies instead of `X-Test-User` headers.

- **`db rollback` is now preview-only**: Running without `--preview` prints an error directing users to run the SQL manually.

- **`runGenerateOpenApi` is now async**: The function signature changed to `async function runGenerateOpenApi(...): Promise<void>`.

### Fixed

- **`cacheInvalidatePrefix` now invalidates across all pages**: Prefix invalidation now loops through paginated `list` results via cursor and deletes all matching keys, not just the first page.

- **Body parse validation errors now include actionable hints**: The `ValidationError` for malformed request bodies includes descriptive hints and populates `fieldDetails` with structured information.

- **Nested route model bindings use `and()` for compound where clauses**: Nested bindings (e.g., `/users/{user}/posts/{post}`) now use `and(eq(...), eq(...))` instead of chaining `.where()` calls, which in Drizzle replaces the previous condition.

- **Invalid regex in routes command no longer throws**: Passing an invalid regex pattern to `routesCommand` now returns an empty result with an error message instead of an unhandled exception.

## [0.1.40] - 2026-01-30

### Added

- **Cache key versioning for safe schema migrations**: New `version` option in cache functions automatically invalidates cache when schemas change. Use `version: true` for auto-hashing based on schema structure, or pass an explicit version string like `'v2'`.
  ```typescript
  // Auto-versioning: cache key becomes "a1b2c3:user:123" (schema hash prefix)
  const user = yield* cache(
    `user:${id}`,
    fetchUser(id),
    UserSchema,
    { ttl: Duration.hours(1), version: true }
  )

  // Explicit version: cache key becomes "v2:user:123"
  const user = yield* cache(
    `user:${id}`,
    fetchUser(id),
    UserSchema,
    { ttl: Duration.hours(1), version: 'v2' }
  )
  ```

- **`CacheGetOptions` type**: New options parameter for `cacheGet()` to support versioning.
  ```typescript
  const cached = yield* cacheGet(`user:${id}`, UserSchema, { version: true })
  ```

- **`CacheInvalidateOptions` type**: New options parameter for `cacheInvalidate()` to support versioned key invalidation.
  ```typescript
  yield* cacheInvalidate(`user:${id}`, { schema: UserSchema, version: true })
  ```

## [0.1.39] - 2026-01-30

### Added

- **`ExecutionContextService` for background task execution**: New service that wraps Cloudflare Workers' `waitUntil` API for running tasks after the response is sent. Provides both Effect-native `runInBackground(effect)` and raw `waitUntil(promise)` methods.
  ```typescript
  const ctx = yield* ExecutionContextService

  // Run analytics in background
  yield* ctx.runInBackground(
    Effect.tryPromise(() => fetch('https://analytics.example.com/events', {
      method: 'POST',
      body: JSON.stringify({ event: 'page_view', userId })
    }))
  )
  ```

- **Stale-while-revalidate (SWR) support for cache**: The `cache()` function now supports an optional `swr` option that returns stale values immediately while triggering a background refresh via `ExecutionContextService`.
  ```typescript
  const user = yield* cache(
    `user:${id}`,
    fetchUser(id),
    UserSchema,
    {
      ttl: Duration.hours(1),      // Fresh for 1 hour
      swr: Duration.minutes(5),    // Serve stale for 5 more minutes while refreshing
    }
  )
  ```

### Changed

- **Cache API now uses options object**: The `cache()` and `cacheSet()` functions now take an options object instead of a direct TTL parameter. This is a breaking change.
  ```typescript
  // Before
  cache(key, compute, schema, Duration.hours(1))

  // After
  cache(key, compute, schema, { ttl: Duration.hours(1) })
  ```

## [0.1.38] - 2026-01-29

### Changed

- **`AuthActionEffect` now includes `DatabaseService`**: Auth actions passed to `effectAuthRoutes` (loginAction, registerAction, logoutAction, guestActions) can now use `DatabaseService` without type errors. This enables common patterns like migrating anonymous user data during login.

## [0.1.37] - 2026-01-29

### Fixed

- **Module augmentation for `HonertiaAuthUserType` now works correctly with `authorize()`**: Previously, `authorize()` was defined in `action.ts` which imported `AuthUser` from `services.ts`. TypeScript resolved the type when processing `action.d.ts`, before user module augmentation was applied. Now `authorize()` is defined in `services.ts` alongside the `AuthUser` type, ensuring custom auth user types are correctly inferred.

## [0.1.36] - 2026-01-29

### Added

- **`createGuestLayer` factory function**: Create custom guest layers with predicates to allow certain authenticated users (e.g., anonymous users) to access guest-only pages like login/register for account upgrades.
  ```typescript
  import { createGuestLayer, effectAuthRoutes } from '@popcomputer/web/effect'

  // Allow anonymous users to access login/register to upgrade accounts
  const AllowAnonymousGuestLayer = createGuestLayer(
    (authUser) => authUser.user.isAnonymous === true
  )

  effectAuthRoutes(app, {
    guestLayer: AllowAnonymousGuestLayer,
    loginComponent: 'Auth/Login',
    registerComponent: 'Auth/Register',
  })
  ```

- **`guestLayer` option in `effectAuthRoutes`**: Replace the default `RequireGuestLayer` with a custom layer for guest-only routes (login, register, guestActions). This enables anonymous user upgrade flows with Better Auth's anonymous plugin.

## [0.1.35] - 2026-01-29

### Added

- **`.middleware()` method on `EffectRouteBuilder`**: Allows adding Hono middleware that runs before the Effect handler. Use this for middleware that needs to redirect or short-circuit requests before the Effect computation runs (e.g., auth redirects for anonymous sessions, rate limiting).
  ```typescript
  effectRoutes(app)
    .middleware(ensureAuthMiddleware)  // Runs first, can redirect
    .provide(RequireAuthLayer)         // Provides services within Effect
    .group((route) => {
      route.get('/article/{article:slug}', showArticle)
    })
  ```
  This solves the architectural gap where Hono middleware (for flow control like redirects) needed to be registered separately from Effect layers (for dependency injection).

## [0.1.34] - 2026-01-29

### Added

- **`HonertiaAuthUserType` augmentable interface**: Allows customizing the `AuthUser` type returned by `authorize()` and other auth functions via module augmentation. This enables typed access to custom user fields (like `isAnonymous`, `isAdmin`, `role`) without casting.
  ```typescript
  // In your types.d.ts
  declare module '@popcomputer/web/effect' {
    interface HonertiaAuthUserType {
      type: AuthUser // Your custom auth user type
    }
  }

  // Then use without casting
  const { user } = yield* authorize()
  user.isAnonymous // typed correctly
  ```
- **`DefaultAuthUser` interface**: The standard Better Auth user/session structure, now exported as a named interface for reference

## [0.1.33] - 2026-01-29

### Fixed

- **Route model binding now works with PostgreSQL and MySQL**: Previously, route model binding used the SQLite-specific `.get()` method which doesn't exist in PostgreSQL or MySQL Drizzle drivers. Now uses the cross-database `.limit(1)` pattern that works with all Drizzle-supported databases.

## [0.1.32] - 2026-01-17

### Added

- **CacheService**: New Effect service for caching expensive database operations with automatic serialization
  - Backed by Cloudflare KV by default, automatically provided when `c.env.KV` is available
  - Swappable for Redis, Memcached, or any custom implementation via Layer
  - `cache(key, compute, schema, ttl)` - Get from cache or compute and store with type-safe serialization
  - `cacheGet(key, schema)` - Get value from cache (returns `Option`)
  - `cacheSet(key, value, schema, ttl)` - Store value in cache
  - `cacheInvalidate(key)` - Delete a single cache key
  - `cacheInvalidatePrefix(prefix)` - Delete all keys matching a prefix (with concurrency limit)
  ```typescript
  const projects = yield* cache(
    `projects:user:${auth.user.id}`,
    Effect.tryPromise(() => db.query.projects.findMany({ where: eq(projects.userId, auth.user.id) })),
    S.Array(ProjectSchema),
    Duration.minutes(5)
  )
  ```
- **CacheClient interface**: Abstraction layer for cache implementations with `get`, `put`, `delete`, `list` methods
- **CacheClientError**: Error class for cache client operations
- **CacheError**: Tagged error for high-level cache function failures
- Comprehensive cache documentation in README with setup, usage patterns, custom implementations, and testing examples
- `@popcomputer/web/cache` export path for standalone cache imports
- 20 cache-specific tests covering all cache operations, error handling, and integration patterns

## [0.1.22] - 2026-01-09

### Added

- **Structured error system with dev/prod filtering**: Errors now include rich metadata in development (code, title, hint, fixes, source location, docs URL) while automatically hiding sensitive details in production
- **Error catalog**: Centralized error definitions with unique codes (e.g., `HON_CFG_100_DATABASE_NOT_CONFIGURED`)
- **Environment-aware error formatting**: Automatically detects development mode via `ENVIRONMENT`, `NODE_ENV`, or `CF_PAGES_BRANCH`
- **Safe message filtering**: Configuration, internal, and database errors show generic messages in production

## [0.1.21] - 2026-01-09

### Added

- **Automatic param schema inference for route model binding**:
  - Added `columnTypeToSchema` and `inferParamsSchema` utilities to `binding.ts`.
  - These functions allow automatic inference of Effect Schemas for route parameters based on Drizzle column types, enabling type-safe validation of URL params for bound models.
  - Supports UUID, integer, bigint, numeric, boolean, and string column types for validation.

## [0.1.20] - 2026-01-09

### Added

- **BindingsService**: New Effect service for accessing Cloudflare bindings (KV, D1, R2, Queues, etc.) directly from actions
  ```typescript
  const { KV } = yield* BindingsService
  const value = yield* Effect.tryPromise(() => KV.get('my-key'))
  ```
- **HonertiaBindingsType**: Module augmentation interface for typed bindings - reference the same `Bindings` type you use for Hono
- **RequestContext.env**: Access environment bindings via `request.env` in RequestService
- `HonertiaConfigurationError` for improved configuration error handling with hints

### Changed

- Simplified `setupHonertia` API - no longer requires passing a custom service type parameter just to access Cloudflare bindings
- Improved generic types on `HonertiaFullConfig` and `HonertiaSetupConfig` for better type inference of `database` and `auth` factories
- Rewrote "Custom Services" documentation to recommend `BindingsService` for simple binding access, reserving `effect.services` for complex scenarios (rate limiters, services needing initialization/mocking)
- Updated "Typed Services via Module Augmentation" section showing how to define types once and use everywhere

## [0.1.19] - 2026-01-08

### Changed

- Made the honertia config errors slightly more helpful

## [0.1.18] - 2026-01-08

### Changed

- **BREAKING**: Consolidated `setupHonertia` configuration - `database`, `auth`, and `schema` now go in the `honertia` object instead of separate config
  - Before: `setupHonertia({ honertia: {...}, effect: { database, schema } })`
  - After: `setupHonertia({ honertia: { database, auth, schema, ... } })`
- `setupHonertia` now automatically sets `c.var.db` and `c.var.auth` - no need for manual middleware
- Schema is now stored in Hono context and shared across all `effectRoutes()` calls - no need to pass schema to each route group
- Removed `database` from `EffectBridgeConfig` (now in `HonertiaFullConfig`)
- Error hint for missing schema now correctly references `setupHonertia({ honertia: { schema } })`

### Added

- `HonertiaFullConfig` interface extending `HonertiaConfig` with `database`, `auth`, and `schema` options
- Helpful error messages when using `DatabaseService` or `AuthService` without configuring them:
  - `DatabaseService is not configured. Add it to setupHonertia: setupHonertia({ honertia: { database: (c) => createDb(...) } })`
  - `AuthService is not configured. Add it to setupHonertia: setupHonertia({ honertia: { auth: (c) => createAuth(...) } })`
- Error `hint` prop now passed to error component in dev mode (shows configuration examples)
- `getEffectSchema()` helper to retrieve schema from Hono context
- Comprehensive test suite for `setupHonertia` configuration (14 tests)

### Fixed

- Auth factory now has access to `c.var.db` (database is set up first)

## [0.1.17] - 2026-01-08

### Changed

- Error handling strategy: most errors now throw to Hono's `onError` handler for rendering via Honertia's error component, instead of returning raw JSON
  - `RouteConfigurationError` and unexpected errors throw to `onError` for proper error page rendering
  - `ForbiddenError` and `HttpError` still return JSON responses (useful for API routes)
  - `ValidationError` re-renders forms with errors or redirects back
  - `UnauthorizedError` redirects to login
  - `NotFoundError` uses Hono's `notFound()` handler
- Effect handler defects now throw to Hono's `onError` handler instead of returning 500 JSON

### Added

- `toThrowableError()` internal function to preserve error metadata (status, hints) when re-throwing
- Comprehensive Error Handling documentation in README with:
  - Built-in error types table showing HTTP status and handling behavior
  - Detailed usage examples for each error type
  - Error handling flow diagram
  - `registerErrorHandlers()` setup guide

### Fixed

- Error type imports in README now correctly reference `@popcomputer/web/effect` instead of `honertia`

## [0.1.16] - 2026-01-08

### Added

- Route model binding now provides a helpful `RouteConfigurationError` when schema is not configured, with clear error messages and hints for setup
- `RouteConfigurationError` is exported and handled in all relevant places (errors, handler, index)
- Route model binding integration tests for missing schema configuration

### Fixed

- Route model binding no longer fails silently when schema is missing; instead, a 500 error with a clear message and hint is returned

## [0.1.15] - 2026-01-08

### Added

- Helpful error types when services are not configured via module augmentation
  - `DatabaseService` shows: "DatabaseService type not configured. Add module augmentation..."
  - `AuthService` shows: "AuthService type not configured..."
  - `bound('project')` shows: "Cannot infer type for bound('project'). Schema not configured..."
  - `dbTransaction` shows: "Database client does not support transactions..." when transaction method is missing
- Compile-time type tests for `Validated`/`Trusted` branding and `SafeTx` wrappers
- Exported `pluralize` function from `@popcomputer/web/effect`

### Fixed

- `bound('project')` now correctly infers types by pluralizing to match schema keys (`project` → `projects`)
- `Pluralize<K>` type now handles double consonants correctly (`buzz` → `buzzes`, `quiz` → `quizzes`)
- Exported `BoundModel<K>` type for explicit typing when needed

## [0.1.14] - 2026-01-07

### Fixed

- Module augmentation now works correctly - `HonertiaDatabaseType` and `HonertiaAuthType` are empty interfaces that users can augment with `type` and `schema` properties
- Added `DatabaseType`, `SchemaType`, and `AuthType` helper types that extract augmented types with sensible defaults

## [0.1.13] - 2026-01-07

### Fixed

- Added `BoundModels` to `BaseServices` type - handlers using `bound()` now correctly satisfy route builder type constraints
- Fixed `HonertiaDatabaseType` interface for proper module augmentation - removed index signature and made `schema` non-optional so user declarations don't conflict with base interface modifiers

## [0.1.12] - 2026-01-07

### Added

- **Laravel-style route model binding**: Routes now support `{param}` syntax that automatically resolves database models
  - `effectRoutes(app, { schema }).get('/projects/{project}', handler)` queries the `projects` table by `id`
  - `{param:column}` syntax for binding by non-id columns: `/projects/{project:slug}`
  - Nested routes auto-scope via Drizzle relations: `/users/{user}/posts/{post}` queries posts where `userId = user.id`
  - `bound('project')` accessor to retrieve resolved models in handlers
  - Zero overhead for routes without `{bindings}` syntax
- Route helpers now accept a `params` schema to validate route parameters and automatically return 404s when the schema fails
- `BoundModels` service and `bound()` helper exported from `@popcomputer/web/effect`
- `parseBindings()` and `toHonoPath()` utilities for custom route handling
- `drizzle-orm` as optional peer dependency for route model binding
- `schema` property on `HonertiaDatabaseType` for typed route model binding
- Comprehensive test suite for route binding with 75+ test cases

## [0.1.11] - 2026-01-06

### Fixed

- Safe write wrappers now accept single branded values even when the underlying `values` signature is inferred as array-only.

## [0.1.10] - 2026-01-06

### Changed

- Brands for validated/trusted inputs are now nominal so merges/spreads require explicit re-branding via `asTrusted`.
- Updated db helper docs and examples to explain the explicit trust boundary and show safe merge patterns.

### Added

- Branding safety tests now cover explicit trusted merges and ensure spreads drop branding.

## [0.1.9] - 2026-01-05

### Fixed

- Module augmentation now actually works in emitted `.d.ts` files; `DatabaseService` and `AuthService` preserve `HonertiaDatabaseType['type']` and `HonertiaAuthType['type']`.
- Module augmentation no longer conflicts with interface merging by using index-signature placeholders and if not we will move onto something else lol.

### Changed

- `DatabaseService` and `AuthService` now expose the augmented types directly (no extra wrapper needed - probably).

### Removed

- `TypedDatabase` and `TypedAuth` alias exports. Hopefully this preserves the clean `yield* DatabaseService` that I was willing to sacrifice everything for. 

## [0.1.8] - 2026-01-05

### Fixed

- Module augmentation for `HonertiaDatabaseType` and `HonertiaAuthType` now works correctly (interfaces use `type` property directly instead of conditional types that were evaluated at library compile time)

## [0.1.7] - 2026-01-05

### Added

- `HonertiaDatabaseType` and `HonertiaAuthType` augmentable interfaces for typed services via module augmentation
- TypeScript section in README explaining how to use module augmentation for `DatabaseService` and `AuthService`
- Documentation clarifying query-level vs `authorize()` checks for resource ownership

### Changed

- `DatabaseService` and `AuthService` now use augmentable interfaces instead of `unknown`

## [0.1.6] - 2026-01-05

### Added

- `ValidateOptions` interface with JSDoc documentation for all options
- Better error handling for malformed JSON request bodies (returns clear `ValidationError` instead of confusing field errors)
- Tests for `attributes` option through `validateRequest`
- Tests for nested field paths (`user.email`), array indices (`tags.1`), and deeply nested paths
- README documentation for all `validateRequest` options (`errorComponent`, `messages`, `attributes`)

### Changed

- Simplified `validate` function signature from curried `validate(schema, options)(data)` to direct `validate(schema, data, options)`
- Simplified `formatSchemaErrors` path extraction logic
- Improved `getValidationData` error handling

## [0.1.5] - 2026-01-05

### Changed

- Changed how `dbTransaction` works so that the API is more consistent

## [0.1.4] - 2026-01-05

### Added

- `action` wrapper for Effect-based actions
- `authorize` helper for authentication and authorization checks
- `dbTransaction` helper for database transactions with automatic rollback

### Changed

- Actions are now composed via `yield*` helpers/services instead of factory functions

### Removed

- Action factories `effectAction`, `dbAction`, `authAction`, `simpleAction`
- Action helpers `injectUser`, `dbOperation`, `prepareData`, `preparedAction`

## [0.1.3] - 2026-01-05

### Added

- `betterAuthFormAction` factory for streamlined form-based authentication (login/register)
- `betterAuthLogoutAction` factory for logout with automatic cookie clearing
- `loginAction`, `registerAction`, `logoutAction` options for `effectAuthRoutes` config
- `guestActions` option for registering additional guest-only POST routes (2FA, forgot password, etc.)
- `AuthActionEffect` type export for typing custom auth actions
- Error mapping support to translate better-auth error codes to field-level validation errors
- Dynamic `redirectTo` support (string or function) for auth actions
- Automatic Set-Cookie header forwarding from better-auth responses
- Fallback cookie clearing when better-auth doesn't return Set-Cookie headers
- Comprehensive test coverage for auth form actions

### Changed

- `effectAuthRoutes` now supports unified auth route configuration (pages + actions in one call)
- README now documents the full better-auth form action pattern with examples

## [0.1.2] - 2026-01-04

### Changed

- `createVersion` now accepts Vite manifest entries (including `file`, `css`, and `assets`)
- README Tailwind v4 setup docs now reference manifest-driven scripts/styles

## [0.1.1] - 2026-01-04

### Added

- Custom services support for Effect bridge/routes via the `services` layer hook
- Custom services support in `setupHonertia` effect configuration
- Cloudflare bindings documentation and examples for custom services
- Custom services tests covering `setupHonertia` and route-only usage

### Changed

- Effect route builder typing to include custom services in handler requirements

## [0.1.0] - 2026-01-03

### Added

- Initial release
- Inertia.js-style server-driven SPA adapter for Hono
- Effect.js integration with per-request runtime
- Laravel-inspired validation with Effect Schema
- Type-safe route handlers returning `Response | Redirect`
- Services: `DatabaseService`, `AuthService`, `AuthUserService`, `HonertiaService`, `RequestService`, `ResponseFactoryService`
- Authentication layers: `RequireAuthLayer`, `RequireGuestLayer`
- Route grouping with `effectRoutes()` and `effectAuthRoutes()`
- Response helpers: `render`, `renderWithErrors`, `redirect`, `json`, `notFound`, `forbidden`
- Validation helpers: `requiredString`, `nullableString`, `email`, `password`, `coercedNumber`, etc.
- Action factories: `effectAction`, `dbAction`, `authAction`
- React integration with `HonertiaPage` type
- Full Cloudflare Workers compatibility

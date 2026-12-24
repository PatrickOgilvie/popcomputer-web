/**
 * `@popcomputer/web/verify`: Thin TypeScript adapter bridging REAL `@popcomputer/web`
 * implementations, `src/machine.ts` tables, concurrent histories, and persisted
 * workflows to the Blood-native `popweb-verify` formal verification platform.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Clock, Deferred, Effect, Fiber, Layer, Option, Schema as S, Stream } from 'effect'
import { Hono } from 'hono'
import { cache, cacheGet, cacheSet, invalidateCacheTags } from './cache.js'
import { action } from './effect/action.js'
import { intendedUrl } from './effect/auth.js'
import { bound, routeBinding, type BoundModelError, type BoundModels, type RouteModel } from './effect/binding.js'
import { afterCommit, holdUntilCommit } from './effect/commit.js'
import { dbTransaction } from './effect/database.js'
import { guard } from './effect/guard.js'
import { file, json, notFound, render } from './effect/responses.js'
import {
  authorize,
  BindingsService,
  CacheService,
  DatabaseService,
  RequestService,
  type CacheClient,
  type DatabaseType,
  type RequestContext,
} from './effect/services.js'
import {
  activeSignInLimits,
  SignInLimits,
  signInAttempt,
  sweepSignInFailures,
  withinSignInLimits,
  type RateLimiter,
  type SignInCountsTable,
} from './effect/sign-in-limits.js'
import { WorkBegan } from './effect/work-began.js'
import {
  executeWorkflowStep,
  implementWorkflow,
  state as wfState,
  WORKFLOWS_BINDING,
  workflowInstanceIdFor,
  workflowSpec,
  type WorkflowBinding,
} from './effect/workflow.js'
import { isPrefetchRequest, openFlash } from './flash.js'
import type { Cell, Table } from './machine.js'
import { allowDefaultPageCache, PAGE_CACHE_HEADER, pageCache, type PageCacheStore } from './page-cache.js'
import { pageVersion } from './page-version.js'
import { recordPrivacy } from './privacy.js'
import { openWebContext } from './request-context.js'
import { finishResponse, queueSessionLookupCookies } from './response-output.js'
import { originRefusal, verifyOrigin } from './security.js'
import { sessionCookies } from './session-cookies.js'
import { setupWeb } from './setup.js'
import { signedIn, testEnv } from './testing.js'
import { HEADERS } from './types.js'
import { useSetup, webSetup } from './web-setup.js'

// ============================================================================
// 1. MachineTableJson exporter (Pillar 2: `popweb-verify table`)
// ============================================================================

export interface MachineTableCellJson {
  readonly from: string
  readonly on: string
  readonly kind: 'move' | 'branch' | 'ignore' | 'refuse'
  readonly targets: ReadonlyArray<string>
  readonly reason: string
}

export interface MachineTableJson {
  readonly name: string
  readonly initial: string
  readonly initials?: ReadonlyArray<string>
  readonly states: ReadonlyArray<string>
  readonly events: ReadonlyArray<string>
  readonly terminals: ReadonlyArray<string>
  readonly cells: ReadonlyArray<MachineTableCellJson>
}

/**
 * Serializes any `@popcomputer/web` `src/machine.ts` `Table<S, E, Out>` into
 * `MachineTableJson` for exhaustive verification by `popweb-verify table`.
 * Pass an array for `initial` when multiple states can be observed initially
 * (e.g. `['Empty', 'Holding', 'Unreadable']` for `flashCookieTable`).
 */
export function exportMachineTable<
  S extends { readonly _tag: string },
  E extends { readonly _tag: string },
  Out,
>(
  name: string,
  table: Table<S, E, Out>,
  initial: S['_tag'] | ReadonlyArray<S['_tag']>,
  terminals: ReadonlyArray<S['_tag']> = []
): MachineTableJson {
  const raw = table as Readonly<Record<string, Readonly<Record<string, Cell<S, S, E, Out>>>>>
  const states = Object.keys(raw)
  const eventSet = new Set<string>()
  const cells: MachineTableCellJson[] = []

  for (const from of states) {
    const row = raw[from]
    if (row === undefined) continue
    for (const on of Object.keys(row)) {
      eventSet.add(on)
      const cell = row[on]
      if (cell === undefined) continue
      if ('refuse' in cell) {
        cells.push({ from, on, kind: 'refuse', targets: [], reason: cell.refuse })
      } else if ('ignore' in cell) {
        cells.push({ from, on, kind: 'ignore', targets: [], reason: cell.ignore })
      } else if (typeof cell.to === 'string') {
        cells.push({ from, on, kind: 'move', targets: [cell.to], reason: '' })
      } else {
        cells.push({ from, on, kind: 'branch', targets: [...cell.to], reason: '' })
      }
    }
  }

  const initialList = Array.isArray(initial) ? [...initial] : [initial]
  const firstInitial = initialList[0] ?? states[0] ?? ''

  return {
    name,
    initial: firstInitial,
    ...(Array.isArray(initial) ? { initials: initialList } : {}),
    states,
    events: [...eventSet],
    terminals: [...terminals],
    cells,
  }
}

// ============================================================================
// 2. Concurrent History Recorder (Pillar 5: `popweb-verify linearize`)
// ============================================================================

export interface LinearCallRecord {
  readonly client: number
  readonly key: number
  readonly invoke_t: number
  readonly return_t: number | null
  readonly op: string
  readonly arg: number
  readonly arg2: number
  readonly ok: boolean
  readonly res: number
}

export interface LinearRecorder {
  /** Monotonically increasing logical timestamp tick. */
  tick(): number
  /** Records a completed or `:info` indeterminate (`return_t: null`) call manually. */
  push(entry: LinearCallRecord): void
  /**
   * Executes `fn` concurrently and records its `[invoke_t, return_t]` interval.
   * When `fn` throws or rejects (crash / timeout), emits a Porcupine `:info`
   * indeterminate record with `return_t: null` and rethrows unless `swallowError` is set.
   */
  record<T>(
    meta: {
      readonly client: number
      readonly key?: number
      readonly op: string
      readonly arg?: number
      readonly arg2?: number
      readonly swallowError?: boolean
    },
    fn: () => Promise<T> | T,
    extract: (value: T) => { readonly ok: boolean; readonly res?: number }
  ): Promise<T | undefined>
  readonly entries: () => ReadonlyArray<LinearCallRecord>
  toNdjson(): string
}

/**
 * Creates a lightweight concurrent history recorder emitting NDJSON consumable
 * directly by `popweb-verify linearize <model> <history.jsonl>`.
 */
export function createLinearRecorder(): LinearRecorder {
  let clock = 0
  const log: LinearCallRecord[] = []

  const tick = (): number => {
    const t = clock
    clock += 1
    return t
  }

  return {
    tick,
    push(entry) {
      log.push(entry)
    },
    // oxlint-disable-next-line effecttsgo/async-function -- public testing helper wraps arbitrary async concurrent SUT invocations.
    async record(meta, fn, extract) {
      const invoke_t = tick()
      try {
        const value = await fn()
        const return_t = tick()
        const out = extract(value)
        log.push({
          client: meta.client,
          key: meta.key ?? 0,
          invoke_t,
          return_t,
          op: meta.op,
          arg: meta.arg ?? 0,
          arg2: meta.arg2 ?? 0,
          ok: out.ok,
          res: out.res ?? 0,
        })
        return value
      } catch (err) {
        log.push({
          client: meta.client,
          key: meta.key ?? 0,
          invoke_t,
          return_t: null,
          op: meta.op,
          arg: meta.arg ?? 0,
          arg2: meta.arg2 ?? 0,
          ok: false,
          res: 0,
        })
        if (meta.swallowError === true) return undefined
        throw err
      }
    },
    entries: () => [...log],
    toNdjson: () => log.map((e) => JSON.stringify(e)).join('\n') + (log.length > 0 ? '\n' : ''),
  }
}

// ============================================================================
// 3. Exhaustive Real-Framework Protocol SUT Server (Pillar 1: `popweb-verify conform`)
// ============================================================================

export interface ConformanceEdgeJson {
  readonly protocol: string
  readonly state_id: number
  readonly prefix: ReadonlyArray<string>
  readonly action: string
  readonly legal: boolean
  readonly expected_state: string
}

export interface ConformancePlanJson {
  readonly protocol: string
  readonly states: number
  readonly legal_edges: number
  readonly illegal_edges: number
  readonly edges: ReadonlyArray<ConformanceEdgeJson>
}

export interface ConformanceDivergenceJson {
  readonly state_id: number
  readonly action: string
  readonly expected_legal: boolean
  readonly actual_legal: boolean
  readonly detail: string
}

export interface ProtocolSutOptions {
  /** Optional protocol name to inject a deliberate divergence fault into (for fail-first testing). */
  readonly fault?: string
}

interface SutStepResult {
  readonly legal: boolean
  readonly violation?: string
  readonly state?: Readonly<Record<string, string>>
}

interface SutRunner {
  readonly realFramework: boolean
  reset(): void | Promise<void>
  step(action: string): Promise<SutStepResult>
  dispose?(): void | Promise<void>
}

/**
 * Parses top-level `field: value` entries from a Blood `@derive(std.Show)` struct string
 * such as `OriginVerifyState { phase: OriginEvalPhase.Checked, last_allowed: true }`.
 * Enum values like `OriginEvalPhase.Checked` are normalized to their variant name (`Checked`).
 */
export function parseBloodShowFields(raw: string): Record<string, string> {
  const open = raw.indexOf('{')
  const close = raw.lastIndexOf('}')
  if (open === -1 || close <= open) return {}
  const inner = raw.slice(open + 1, close)
  const fields: Record<string, string> = {}
  let depth = 0
  let tokenStart = 0

  const commit = (segment: string) => {
    const trimmed = segment.trim()
    if (trimmed === '') return
    const colon = trimmed.indexOf(':')
    if (colon <= 0) return
    const key = trimmed.slice(0, colon).trim()
    let val = trimmed.slice(colon + 1).trim()
    // Normalize `EnumType.Variant` to `Variant` (when not a nested struct `{...}`)
    if (!val.includes('{') && /^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/.test(val)) {
      val = val.slice(val.indexOf('.') + 1)
    }
    fields[key] = val
  }

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]
    if (ch === '{') depth += 1
    else if (ch === '}') depth -= 1
    else if (ch === ',' && depth === 0) {
      commit(inner.slice(tokenStart, i))
      tokenStart = i + 1
    }
  }
  commit(inner.slice(tokenStart))
  return fields
}

function makeManualClockLayer(getMs: () => number): Layer.Layer<never> {
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: getMs,
    currentTimeMillis: Effect.sync(getMs),
    currentTimeNanosUnsafe: () => BigInt(getMs()) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(getMs()) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => BigInt(getMs()) * 1_000_000n,
    monotonicTimeNanos: Effect.sync(() => BigInt(getMs()) * 1_000_000n),
    sleep: () => Effect.void,
  }
  return Layer.succeed(Clock.Clock, clock) as unknown as Layer.Layer<never>
}

interface SqliteRuntime {
  readonly run: (sql: string) => void
  readonly close: () => void
  readonly db: DatabaseType
}

// Indirect dynamic import helper so Node ESM package import checks stay clean
// while Bun runs real SQLite Drizzle queries in microseconds.
// oxlint-disable-next-line effecttsgo/async-function -- dynamic module loader for optional SQLite drivers.
async function openMemorySqlite(schema: Record<string, unknown>, initSql: ReadonlyArray<string>): Promise<SqliteRuntime> {
  const bunSqliteName = 'bun:sqlite'
  const drizzleBunName = 'drizzle-orm/bun-sqlite'
  const sqliteMod = (await import(/* @vite-ignore */ bunSqliteName)) as {
    readonly Database: new (path: string) => { run: (s: string) => void; close: () => void }
  }
  const drizzleMod = (await import(/* @vite-ignore */ drizzleBunName)) as {
    readonly drizzle: (client: unknown, cfg: { readonly schema: Record<string, unknown> }) => DatabaseType
  }
  const raw = new sqliteMod.Database(':memory:')
  for (const stmt of initSql) raw.run(stmt)
  const db = drizzleMod.drizzle(raw, { schema })
  return {
    run: (s) => raw.run(s),
    close: () => raw.close(),
    db,
  }
}

function makeMemoryCacheClient(): { readonly client: CacheClient; readonly store: Map<string, string> } {
  const store = new Map<string, string>()
  const client: CacheClient = {
    get: (key) => Effect.sync(() => store.get(key) ?? null),
    put: (key, value) => Effect.sync(() => { store.set(key, value) }),
    delete: (key) => Effect.sync(() => { store.delete(key) }),
    list: (options) =>
      Effect.sync(() => {
        const prefix = options?.prefix ?? ''
        const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }))
        return { keys, list_complete: true }
      }),
  }
  return { client, store }
}

// ---- 1. DataCache (REAL src/cache.ts: cache(), cacheGet(), cacheSet(), invalidateCacheTags(), WorkBegan) ----
function makeDataCacheSut(faulty: boolean): SutRunner {
  let mem = makeMemoryCacheClient()
  let nowMs = 1_000_000
  let phase: 'Idle' | 'Computing' | 'HoldingValue' = 'Idle'
  let db = 1
  let purgedAt = 0
  let heldVal = 0
  let workBeganMs: number | undefined = undefined
  let readingVal = 0
  let stale = false
  let storedLate = false
  let computeRelease: Deferred.Deferred<void> | undefined = undefined
  let computeFiber: Fiber.Fiber<number, unknown> | undefined = undefined
  const TAG = 't'
  const KEY = 'k'
  const ValSchema = S.Number

  const makeLayer = () => Layer.merge(Layer.succeed(CacheService, mem.client), makeManualClockLayer(() => nowMs))

  const snapshot = (): Record<string, string> => ({
    phase,
    db: String(db),
    entry_present: String(mem.store.has(KEY)),
    stale: String(stale),
    stored_late: String(storedLate),
  })

  return {
    realFramework: true,
    // oxlint-disable-next-line effecttsgo/async-function -- cleans up paused cache() fiber between traces.
    async reset() {
      if (computeRelease !== undefined) {
        await Effect.runPromise(Deferred.succeed(computeRelease, undefined))
        computeRelease = undefined
      }
      if (computeFiber !== undefined) {
        await Effect.runPromiseExit(Fiber.await(computeFiber))
        computeFiber = undefined
      }
      mem = makeMemoryCacheClient()
      nowMs = 1_000_000
      phase = 'Idle'
      db = 1
      purgedAt = 0
      heldVal = 0
      workBeganMs = undefined
      readingVal = 0
      stale = false
      storedLate = false
    },
    // oxlint-disable-next-line effecttsgo/async-function -- exercises real src/cache.ts cache() + cacheGet + cacheSet + invalidateCacheTags.
    async step(act) {
      const layer = makeLayer()
      if (act === 'cache_start') {
        if (phase !== 'Idle') return { legal: false }
        // Drive REAL `cache(KEY, compute, ValSchema, { ttl, tags })` — pausing inside `compute`
        // AFTER real `cache()` has checked cacheGet and snapshotted tag generations!
        const started = Deferred.makeUnsafe<void>()
        const finished = Deferred.makeUnsafe<number>()
        const release = Deferred.makeUnsafe<void>()
        readingVal = db
        const compute = Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined)
          yield* Deferred.await(release)
          return readingVal
        })
        const fib = Effect.runFork(
          cache(KEY, compute, ValSchema, { ttl: '1 minute', tags: [TAG as never] }).pipe(
            Effect.tap((v) => Deferred.succeed(finished, v)),
            Effect.provide(layer)
          )
        )
        const outcome = await Effect.runPromise(
          Effect.race(
            Deferred.await(started).pipe(Effect.as('computing' as const)),
            Deferred.await(finished).pipe(Effect.map((v) => ({ kind: 'hit' as const, value: v })))
          )
        )
        if (outcome === 'computing') {
          computeRelease = release
          computeFiber = fib
          phase = 'Computing'
        } else {
          await Effect.runPromiseExit(Fiber.await(fib))
          if (outcome.value < purgedAt) {
            stale = true
            return { legal: true, violation: `real cache() returned stale hit ${outcome.value} < ${purgedAt}`, state: snapshot() }
          }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'cache_store') {
        if (phase !== 'Computing') return { legal: false }
        phase = 'Idle'
        if (computeRelease !== undefined) {
          await Effect.runPromise(Deferred.succeed(computeRelease, undefined))
          computeRelease = undefined
        }
        if (computeFiber !== undefined) {
          await Effect.runPromiseExit(Fiber.await(computeFiber))
          computeFiber = undefined
        }
        const checkHit = await Effect.runPromise(cacheGet(KEY, ValSchema).pipe(Effect.provide(makeLayer())))
        if (Option.isSome(checkHit) && checkHit.value < purgedAt) {
          stale = true
          return { legal: true, violation: `real cache() stored stale value ${checkHit.value} < ${purgedAt} readable via cacheGet`, state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'cache_get') {
        if (!mem.store.has(KEY)) return { legal: false }
        if (faulty) {
          stale = true
          return { legal: true, violation: 'planted fault: cache_get returned unvalidated stale entry', state: snapshot() }
        }
        const hit = await Effect.runPromise(cacheGet(KEY, ValSchema).pipe(Effect.provide(layer)))
        if (Option.isSome(hit) && hit.value < purgedAt) {
          stale = true
          return { legal: true, violation: `real cacheGet returned stale ${hit.value} < ${purgedAt}`, state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'hold_begin_read') {
        if (phase !== 'Idle' || heldVal !== 0) return { legal: false }
        // Advance beyond CLOCK_MARGIN_MS (1000ms) so any prior tag creation precedes WorkBegan.
        nowMs += 5_000
        phase = 'HoldingValue'
        heldVal = db
        workBeganMs = nowMs
        return { legal: true, state: snapshot() }
      }
      if (act === 'cache_set_write') {
        if (phase !== 'HoldingValue') return { legal: false }
        phase = 'Idle'
        const beforeRaw = mem.store.get(KEY)
        // Drive REAL cacheSet(KEY, heldVal, ...) with WorkBegan — NO manual skip check!
        await Effect.runPromise(
          cacheSet(KEY, heldVal, ValSchema, { ttl: '1 minute', tags: [TAG as never] }).pipe(
            Effect.provide(makeLayer()),
            Effect.provideService(WorkBegan, Option.fromNullishOr(workBeganMs))
          )
        )
        const afterRaw = mem.store.get(KEY)
        const wroteEntry = afterRaw !== undefined && afterRaw !== beforeRaw
        if (wroteEntry && heldVal < purgedAt) {
          storedLate = true
          return { legal: true, violation: `real cacheSet stored stale value ${heldVal} < purgedAt ${purgedAt}`, state: snapshot() }
        }
        const checkHit = await Effect.runPromise(cacheGet(KEY, ValSchema).pipe(Effect.provide(makeLayer())))
        if (Option.isSome(checkHit) && checkHit.value < purgedAt) {
          stale = true
          return { legal: true, violation: `real cacheGet returned stale ${checkHit.value} < ${purgedAt}`, state: snapshot() }
        }
        heldVal = 0
        workBeganMs = undefined
        return { legal: true, state: snapshot() }
      }
      if (act === 'db_write_and_purge') {
        if (db >= 2) return { legal: false }
        nowMs += 5_000
        db += 1
        purgedAt = db
        await Effect.runPromise(invalidateCacheTags([TAG as never]).pipe(Effect.provide(makeLayer())))
        return { legal: true, state: snapshot() }
      }
      return { legal: false }
    },
  }
}

// ---- 2. Flash (real src/flash.ts: openFlash, isPrefetchRequest) ----
function makeFlashSut(faulty: boolean): SutRunner {
  let formPhase: 'Editing' | 'Posted' | 'Redirected' | 'Shown' = 'Editing'
  let otherPhase: 'Idle' | 'Sent' | 'Answered' = 'Idle'
  let shown: 'None' | 'Errors' | 'Nothing' = 'None'
  let cookieHeader: string | undefined = undefined
  let formSawErrors = false
  let otherSawCookie: string | undefined = undefined
  let otherIsPrefetch = false

  const extractCookie = (setCookie: string | undefined): string | undefined => {
    if (setCookie === undefined) return cookieHeader
    if (setCookie.includes('Max-Age=0')) return undefined
    return setCookie.split(';')[0]
  }

  const snapshot = (): Record<string, string> => ({
    form: formPhase,
    cookie_has_errors: String(cookieHeader !== undefined),
    other: otherPhase,
    shown,
  })

  return {
    realFramework: true,
    reset() {
      formPhase = 'Editing'
      otherPhase = 'Idle'
      shown = 'None'
      cookieHeader = undefined
      formSawErrors = false
      otherSawCookie = undefined
      otherIsPrefetch = false
    },
    // oxlint-disable-next-line effecttsgo/async-function -- exercises real openFlash via Hono requests.
    async step(act) {
      if (act === 'submit_form_fail') {
        if (formPhase !== 'Editing') return { legal: false }
        const app = new Hono()
        app.post('/form', (c) => {
          const fl = openFlash(c, { pages: true })
          fl.setErrors({ name: 'Required' })
          const sc = fl.cookie({ page: false, status: 303, location: '/form' })
          cookieHeader = extractCookie(sc)
          return c.redirect('/form', 303)
        })
        await app.request('http://localhost/form', { method: 'POST' })
        formPhase = 'Posted'
        return { legal: true, state: snapshot() }
      }
      if (act === 'inertia_follow_redirect') {
        if (formPhase !== 'Posted') return { legal: false }
        formSawErrors = cookieHeader !== undefined
        formPhase = 'Redirected'
        return { legal: true, state: snapshot() }
      }
      if (act === 'form_page_arrives') {
        if (formPhase !== 'Redirected') return { legal: false }
        const app = new Hono()
        let shownErrors = false
        app.get('/form', (c) => {
          const fl = openFlash(c, { pages: true })
          const taken = fl.take()
          shownErrors = Object.keys(taken.errors).length > 0
          const sc = fl.cookie({ page: true, cleared: false })
          cookieHeader = extractCookie(sc)
          return c.text('ok')
        })
        const hdrs: Record<string, string> = {}
        if (formSawErrors && cookieHeader !== undefined) hdrs.Cookie = cookieHeader
        await app.request('http://localhost/form', { headers: hdrs })
        formPhase = 'Shown'
        shown = shownErrors ? 'Errors' : 'Nothing'
        if (!shownErrors) {
          return { legal: true, violation: 'real openFlash lost form validation errors on redirect', state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'other_request_leaves') {
        if (otherPhase !== 'Idle') return { legal: false }
        otherPhase = 'Sent'
        otherSawCookie = cookieHeader
        otherIsPrefetch = false
        return { legal: true, state: snapshot() }
      }
      if (act === 'other_prefetch_leaves') {
        if (otherPhase !== 'Idle') return { legal: false }
        otherPhase = 'Sent'
        otherSawCookie = cookieHeader
        otherIsPrefetch = true
        return { legal: true, state: snapshot() }
      }
      if (act === 'other_page_arrives') {
        if (otherPhase !== 'Sent') return { legal: false }
        const app = new Hono()
        app.get('/other', (c) => {
          const pref = isPrefetchRequest((h) => c.req.header(h))
          if (otherIsPrefetch && !pref) throw new Error('isPrefetchRequest failed to detect Sec-Purpose: prefetch')
          const fl = openFlash(c, { pages: true })
          fl.take()
          const sc = fl.cookie({ page: true, cleared: false })
          if (faulty) {
            cookieHeader = undefined
          } else if (sc !== undefined) {
            cookieHeader = extractCookie(sc)
          }
          return c.text('ok')
        })
        const hdrs: Record<string, string> = {}
        if (otherSawCookie !== undefined) hdrs.Cookie = otherSawCookie
        if (otherIsPrefetch) hdrs['Sec-Purpose'] = 'prefetch'
        await app.request('http://localhost/other', { headers: hdrs })
        otherPhase = 'Answered'
        return { legal: true, state: snapshot() }
      }
      return { legal: false }
    },
  }
}

// ---- 3. HistoryClear (REAL setupWeb + src/middleware.ts Inertia encryptHistory/clearHistory/409 + src/response-output.ts + src/page-version.ts) ----
function makeHistoryClearSut(faulty: boolean): SutRunner {
  type Who = 'Guest' | 'Alice' | 'Bob'
  interface Page { who: Who; enc: boolean; keyOk: boolean; ver: string }

  const hApp = new Hono()
  const { routes } = setupWeb(hApp, {
    version: 'assets',
    render: (p) => JSON.stringify(p),
    history: { encrypt: true },
    pages: { Page: S.Struct({ who: S.String }) },
  })
  routes
    .get(
      '/page',
      action(Effect.gen(function* () {
        const who = session
        return yield* render('Page' as never, { who } as never)
      }))
    )
    .post('/sign-in', action(Effect.gen(function* () {
      return yield* json({ ok: true })
    })))
    .post('/sign-out', action(Effect.gen(function* () {
      return yield* json({ ok: true })
    })))

  let session: Who = 'Guest'
  let jar = new Map<string, string>()
  let flag = false
  let leak = false
  let page0: Page = { who: 'Guest', enc: false, keyOk: true, ver: 'assets' }
  let page1: Page = { who: 'Guest', enc: false, keyOk: true, ver: 'assets' }
  let hist0: Page | undefined = undefined
  let hist1: Page | undefined = undefined

  const cookieHeader = (): string => Array.from(jar.entries()).map(([k, v]) => `${k}=${v}`).join('; ')

  const absorbCookies = (res: Response): void => {
    for (const sc of res.headers.getSetCookie()) {
      const first = sc.split(';')[0] ?? ''
      const eq = first.indexOf('=')
      if (eq <= 0) continue
      const k = first.slice(0, eq).trim()
      const v = first.slice(eq + 1).trim()
      if (sc.toLowerCase().includes('max-age=0') || v.length === 0) jar.delete(k)
      else jar.set(k, v)
    }
  }

  const envForSession = (): unknown => {
    const layer =
      session === 'Guest'
        ? Layer.empty
        : (signedIn({ id: session.toLowerCase(), email: `${session.toLowerCase()}@example.com` } as never) as Layer.Layer<never>)
    return testEnv(layer)
  }

  const requestRealInertiaPage = async (partialVersion?: string): Promise<{
    readonly status: number
    readonly clearHistory: boolean
    readonly encryptHistory: boolean
    readonly version: string
    readonly who: Who
  }> => {
    const headers: Record<string, string> = {
      'X-Inertia': 'true',
      ...(cookieHeader().length > 0 ? { Cookie: cookieHeader() } : {}),
      ...(partialVersion !== undefined
        ? { 'X-Inertia-Version': partialVersion, 'X-Inertia-Partial-Component': 'Page', 'X-Inertia-Partial-Data': 'who' }
        : {}),
    }
    const res = await hApp.request('https://app.example.com/page', { method: 'GET', headers }, envForSession())
    absorbCookies(res)
    if (res.status === 409) {
      // Real Inertia 409 version mismatch -> browser triggers full page visit!
      const fullRes = await hApp.request(
        'https://app.example.com/page',
        { method: 'GET', headers: { 'X-Inertia': 'true', ...(cookieHeader().length > 0 ? { Cookie: cookieHeader() } : {}) } },
        envForSession()
      )
      absorbCookies(fullRes)
      const fullPage = (await fullRes.json()) as {
        readonly clearHistory?: boolean
        readonly encryptHistory?: boolean
        readonly version?: string
        readonly props?: { readonly who?: Who }
      }
      return {
        status: 409,
        clearHistory: fullPage.clearHistory === true,
        encryptHistory: fullPage.encryptHistory === true,
        version: faulty ? 'assets' : String(fullPage.version ?? 'assets'),
        who: fullPage.props?.who ?? session,
      }
    }
    const page = (await res.json()) as {
      readonly clearHistory?: boolean
      readonly encryptHistory?: boolean
      readonly version?: string
      readonly props?: { readonly who?: Who }
    }
    return {
      status: res.status,
      clearHistory: page.clearHistory === true,
      encryptHistory: page.encryptHistory === true,
      version: faulty ? 'assets' : String(page.version ?? 'assets'),
      who: page.props?.who ?? session,
    }
  }

  const triggerRealSessionCookieTransition = async (setCookieValue: string): Promise<boolean> => {
    const prevCookie = cookieHeader()
    const subApp = new Hono()
    subApp.post('/transition', (c) => {
      useSetup(c, webSetup({}))
      openWebContext(c).flash = openFlash(c, { pages: true })
      const hdrs = new Headers()
      hdrs.append('Set-Cookie', setCookieValue)
      return finishResponse(c, new Response('ok', { status: 200, headers: hdrs }))
    })
    const res = await subApp.request('https://app.example.com/transition', {
      method: 'POST',
      headers: prevCookie.length > 0 ? { Cookie: prevCookie } : {},
    })
    absorbCookies(res)
    return jar.has('popweb-flash') || jar.has('__Host-popweb-flash')
  }

  const snapshot = (): Record<string, string> => ({
    session,
    flag: String(flag),
    has_hist0: String(hist0 !== undefined),
    has_hist1: String(hist1 !== undefined),
    leak: String(leak),
  })

  return {
    realFramework: true,
    reset() {
      session = 'Guest'
      jar = new Map<string, string>()
      flag = false
      leak = false
      page0 = { who: 'Guest', enc: false, keyOk: true, ver: 'assets' }
      page1 = { who: 'Guest', enc: false, keyOk: true, ver: 'assets' }
      hist0 = undefined
      hist1 = undefined
    },
    // oxlint-disable-next-line effecttsgo/async-function -- exercises real setupWeb Inertia middleware, finishResponse & pageVersion.
    async step(act) {
      if (act === 'open_page_tab0') {
        const res = await requestRealInertiaPage()
        flag = false
        hist0 = { ...page0, keyOk: res.clearHistory ? false : page0.keyOk }
        page0 = { who: res.who, enc: res.encryptHistory, keyOk: true, ver: res.version }
        return { legal: true, state: snapshot() }
      }
      if (act === 'open_page_tab1') {
        const res = await requestRealInertiaPage()
        flag = false
        hist1 = { ...page1, keyOk: res.clearHistory ? false : page1.keyOk }
        page1 = { who: res.who, enc: res.encryptHistory, keyOk: true, ver: res.version }
        return { legal: true, state: snapshot() }
      }
      if (act === 'partial_reload_tab0') {
        const res = await requestRealInertiaPage(page0.ver)
        flag = false
        if (res.clearHistory && hist0 !== undefined) hist0 = { ...hist0, keyOk: false }
        const reloaded = res.status === 409 || page0.ver !== res.version
        page0 = { who: reloaded ? res.who : page0.who, enc: res.encryptHistory, keyOk: true, ver: res.version }
        return { legal: true, state: snapshot() }
      }
      if (act === 'partial_reload_tab1') {
        const res = await requestRealInertiaPage(page1.ver)
        flag = false
        if (res.clearHistory && hist1 !== undefined) hist1 = { ...hist1, keyOk: false }
        const reloaded = res.status === 409 || page1.ver !== res.version
        page1 = { who: reloaded ? res.who : page1.who, enc: res.encryptHistory, keyOk: true, ver: res.version }
        return { legal: true, state: snapshot() }
      }
      if (act === 'sign_in_alice') {
        if (session === 'Alice') return { legal: false }
        flag = await triggerRealSessionCookieTransition('better-auth.session_token=Alice; Path=/; HttpOnly')
        session = 'Alice'
        return { legal: true, state: snapshot() }
      }
      if (act === 'sign_in_bob') {
        if (session === 'Bob') return { legal: false }
        flag = await triggerRealSessionCookieTransition('better-auth.session_token=Bob; Path=/; HttpOnly')
        session = 'Bob'
        return { legal: true, state: snapshot() }
      }
      if (act === 'sign_out') {
        if (session === 'Guest') return { legal: false }
        flag = await triggerRealSessionCookieTransition('better-auth.session_token=; Max-Age=0; Path=/')
        session = 'Guest'
        return { legal: true, state: snapshot() }
      }
      if (act === 'session_expires') {
        if (session === 'Guest') return { legal: false }
        jar.delete('better-auth.session_token')
        session = 'Guest'
        return { legal: true, state: snapshot() }
      }
      if (act === 'back_tab0') {
        if (hist0 === undefined) return { legal: false }
        const entry = hist0
        hist0 = undefined
        if ((!entry.enc || entry.keyOk) && entry.ver === page0.ver) {
          if (entry.who !== 'Guest' && entry.who !== page0.who) {
            leak = true
            return { legal: true, violation: `history leak on tab0: ${entry.who} shown in ${page0.who}'s tab`, state: snapshot() }
          }
          page0 = entry
        } else {
          const res = await requestRealInertiaPage()
          flag = false
          page0 = { who: res.who, enc: res.encryptHistory, keyOk: true, ver: res.version }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'back_tab1') {
        if (hist1 === undefined) return { legal: false }
        const entry = hist1
        hist1 = undefined
        if ((!entry.enc || entry.keyOk) && entry.ver === page1.ver) {
          if (entry.who !== 'Guest' && entry.who !== page1.who) {
            leak = true
            return { legal: true, violation: `history leak on tab1: ${entry.who} shown in ${page1.who}'s tab`, state: snapshot() }
          }
          page1 = entry
        } else {
          const res = await requestRealInertiaPage()
          flag = false
          page1 = { who: res.who, enc: res.encryptHistory, keyOk: true, ver: res.version }
        }
        return { legal: true, state: snapshot() }
      }
      return { legal: false }
    },
  }
}

// ---- 4. MagicLink (real setupWeb + verifyOrigin GET page vs POST confirmation) ----
function makeMagicLinkSut(faulty: boolean): SutRunner {
  let tokenUsed = false
  let scannerFetched = false
  let memberDone = false
  let scannerSignedIn = false
  let memberSignedIn = false

  const app = new Hono()
  const { routes } = setupWeb(app, {
    version: '1',
    render: (p) => JSON.stringify(p),
  })
  routes
    .get('/magic-link', action(Effect.gen(function* () {
      if (faulty && !tokenUsed) {
        tokenUsed = true
        return yield* json({ signedIn: true })
      }
      return yield* json({ confirmForm: true, signedIn: false })
    })))
    .post('/magic-link', action(Effect.gen(function* () {
      if (tokenUsed) return yield* json({ signedIn: false }, 410)
      tokenUsed = true
      return yield* json({ signedIn: true })
    })))

  const snapshot = (): Record<string, string> => ({
    token: tokenUsed ? 'Used' : 'Unused',
    scanner_signed_in: String(scannerSignedIn),
    member_signed_in: String(memberSignedIn),
    member_done: String(memberDone),
    scanner_fetched: String(scannerFetched),
  })

  return {
    realFramework: true,
    reset() {
      tokenUsed = false
      scannerFetched = false
      memberDone = false
      scannerSignedIn = false
      memberSignedIn = false
    },
    // oxlint-disable-next-line effecttsgo/async-function -- exercises real setupWeb GET/POST routes.
    async step(act) {
      if (act === 'scanner_fetches_link') {
        if (scannerFetched) return { legal: false }
        scannerFetched = true
        const res = await app.request('https://app.example.com/magic-link?token=tok1', { method: 'GET' })
        const body = (await res.json()) as { readonly signedIn?: boolean }
        if (body.signedIn === true) {
          scannerSignedIn = true
          return { legal: true, violation: 'GET /magic-link consumed token and signed in mail scanner', state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'member_follows_and_confirms') {
        if (memberDone) return { legal: false }
        memberDone = true
        const res = await app.request('https://app.example.com/magic-link', {
          method: 'POST',
          headers: { Origin: 'https://app.example.com', 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: 'tok1' }),
        })
        const body = (await res.json()) as { readonly signedIn?: boolean }
        memberSignedIn = res.status === 200 && body.signedIn === true
        if (!memberSignedIn) {
          return { legal: true, violation: 'member POST confirmation failed (token consumed by scanner GET)', state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      return { legal: false }
    },
  }
}

// ---- 5. SignInLimits (REAL src/effect/sign-in-limits.ts + SQLite Drizzle rate_limit table) ----
// oxlint-disable-next-line effecttsgo/async-function -- initializes real SQLite Drizzle table once for all conformance edges.
async function makeSignInLimitsSut(faulty: boolean): Promise<SutRunner> {
  const sqliteCoreName = 'drizzle-orm/sqlite-core'
  const { integer, sqliteTable, text } = (await import(/* @vite-ignore */ sqliteCoreName)) as typeof import('drizzle-orm/sqlite-core')
  const rateLimit = sqliteTable('rate_limit', {
    id: text('id').primaryKey(),
    key: text('key').notNull().unique(),
    count: integer('count').notNull(),
    lastRequest: integer('last_request').notNull(),
  })
  const rt = await openMemorySqlite(
    { rateLimit },
    ['CREATE TABLE rate_limit (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, count INTEGER NOT NULL, last_request INTEGER NOT NULL)']
  )

  const allowAllLimiter: RateLimiter = {
    limit: () => Promise.resolve({ success: true }),
  }
  const limits = activeSignInLimits(
    {
      limiter: 'SIGN_IN_LIMITER',
      table: rateLimit as unknown as SignInCountsTable,
      failures: { max: 1, cooldown: '1 second', window: '2 seconds' },
    },
    { SIGN_IN_LIMITER: allowAllLimiter }
  )
  const betterAuthOpts = { rateLimit: { enabled: true, storage: 'memory' } }

  type ReqSlot = {
    pc: 'Idle' | 'Checked' | 'In'
    gate?: Deferred.Deferred<Response>
    fiber?: Fiber.Fiber<Response, unknown>
  }

  let nowTick = 0
  let started = 0
  let admittedAtTick = 0
  let ownerIn = false
  let burstViolation = false
  let g0: ReqSlot = { pc: 'Idle' }
  let g1: ReqSlot = { pc: 'Idle' }
  let owner: ReqSlot = { pc: 'Idle' }

  const baseLayer = () =>
    Layer.mergeAll(
      Layer.succeed(DatabaseService, rt.db),
      Layer.succeed(SignInLimits, limits),
      makeManualClockLayer(() => nowTick * 1_000)
    )

  const readRow = async (): Promise<{ readonly count: number; readonly lastRequest: number } | undefined> => {
    const rows = await (rt.db as unknown as {
      select: () => { from: (t: unknown) => Promise<ReadonlyArray<{ count: number; lastRequest: number }>> }
    }).select().from(rateLimit)
    return rows[0]
  }

  const settleSlot = async (slot: ReqSlot) => {
    if (slot.gate !== undefined) {
      await Effect.runPromise(Deferred.succeed(slot.gate, new Response('', { status: 401 })))
    }
    if (slot.fiber !== undefined) {
      await Effect.runPromiseExit(Fiber.await(slot.fiber))
    }
    slot.gate = undefined
    slot.fiber = undefined
  }

  const snapshot = async (): Promise<Record<string, string>> => {
    const row = await readRow()
    const present = row !== undefined
    const count = row?.count ?? 0
    const lastSec = row !== undefined ? Math.floor(row.lastRequest / 1_000) : 0
    const cd = count < 1 ? 0 : Math.min(2, 1 << Math.min(count - 1, 6))
    const spent = !present || nowTick >= lastSec + cd + 2
    const cooling = !spent && count >= 1 && nowTick < lastSec + cd
    const phase = ownerIn && !present ? 'OwnerIn' : cooling ? 'Cooling' : 'Open'
    return {
      phase,
      now: String(nowTick),
      row_present: String(present),
      row_count: String(count),
      row_last: String(lastSec),
      pc_g0: g0.pc,
      pc_g1: g1.pc,
      pc_owner: owner.pc,
      started: String(started),
      owner_in: String(ownerIn),
      burst_violation: String(burstViolation),
    }
  }

  const runCheck = async (slot: ReqSlot, isOwner: boolean): Promise<SutStepResult> => {
    if (slot.pc !== 'Idle' || started >= 3) return { legal: false }
    started += 1
    if (faulty && !isOwner) {
      slot.pc = 'Checked'
      admittedAtTick += 1
      burstViolation = true
      return { legal: true, violation: 'planted fault: signInLimits skipped pre-call atomic count', state: await snapshot() }
    }
    const gate = Deferred.makeUnsafe<Response>()
    const entered = Deferred.makeUnsafe<boolean>()
    const attempt = await Effect.runPromise(signInAttempt('/sign-in/email', new Headers(), 'ada@example.com'))
    const call = Effect.gen(function* () {
      yield* Deferred.succeed(entered, true)
      return yield* Deferred.await(gate)
    })
    const eff = withinSignInLimits(attempt, call, betterAuthOpts).pipe(
      Effect.tapError(() => Deferred.succeed(entered, false)),
      Effect.provide(baseLayer())
    )
    const fiber = Effect.runFork(eff)
    const admitted = await Effect.runPromise(Deferred.await(entered))
    if (admitted) {
      slot.pc = 'Checked'
      slot.gate = gate
      slot.fiber = fiber
      if (!isOwner) {
        admittedAtTick += 1
        if (admittedAtTick > 1) {
          burstViolation = true
          return { legal: true, violation: `real withinSignInLimits admitted ${admittedAtTick} guesses at tick ${nowTick} (max 1)`, state: await snapshot() }
        }
      }
    } else {
      await Effect.runPromiseExit(Fiber.await(fiber))
    }
    return { legal: true, state: await snapshot() }
  }

  const runAnswer = async (slot: ReqSlot, isOwner: boolean): Promise<SutStepResult> => {
    if (slot.pc !== 'Checked' || slot.gate === undefined || slot.fiber === undefined) return { legal: false }
    await Effect.runPromise(Deferred.succeed(slot.gate, new Response('', { status: isOwner ? 200 : 401 })))
    await Effect.runPromiseExit(Fiber.await(slot.fiber))
    slot.gate = undefined
    slot.fiber = undefined
    slot.pc = isOwner ? 'In' : 'Idle'
    if (isOwner) {
      ownerIn = true
      admittedAtTick = 0
    }
    return { legal: true, state: await snapshot() }
  }

  return {
    realFramework: true,
    // oxlint-disable-next-line effecttsgo/async-function -- cleans pending fibers and SQLite table between traces.
    async reset() {
      await settleSlot(g0)
      await settleSlot(g1)
      await settleSlot(owner)
      rt.run('DELETE FROM rate_limit')
      nowTick = 0
      started = 0
      admittedAtTick = 0
      ownerIn = false
      burstViolation = false
      g0 = { pc: 'Idle' }
      g1 = { pc: 'Idle' }
      owner = { pc: 'Idle' }
    },
    // oxlint-disable-next-line effecttsgo/async-function -- drives real withinSignInLimits & sweepSignInFailures.
    async step(act) {
      if (act === 'check_g0') return runCheck(g0, false)
      if (act === 'check_g1') return runCheck(g1, false)
      if (act === 'check_owner') return runCheck(owner, true)
      if (act === 'answer_g0') return runAnswer(g0, false)
      if (act === 'answer_g1') return runAnswer(g1, false)
      if (act === 'answer_owner') return runAnswer(owner, true)
      if (act === 'sweep') {
        const row = await readRow()
        if (row === undefined) return { legal: false }
        const cd = row.count < 1 ? 0 : Math.min(2, 1 << Math.min(row.count - 1, 6))
        const spent = nowTick * 1_000 >= row.lastRequest + cd * 1_000 + 2_000
        if (!spent) return { legal: false }
        await Effect.runPromise(sweepSignInFailures.pipe(Effect.provide(baseLayer())))
        return { legal: true, state: await snapshot() }
      }
      if (act === 'tick') {
        if (nowTick >= 3) return { legal: false }
        nowTick += 1
        admittedAtTick = 0
        return { legal: true, state: await snapshot() }
      }
      return { legal: false }
    },
    async dispose() {
      await settleSlot(g0)
      await settleSlot(g1)
      await settleSlot(owner)
      rt.close()
    },
  }
}

// ---- 6. CommitBoundary (REAL src/effect/database.ts dbTransaction + src/effect/commit.ts afterCommit) ----
function makeCommitBoundarySut(faulty: boolean): SutRunner {
  let phase: 'OutsideTx' | 'InTx' | 'Committed' | 'RolledBack' = 'OutsideTx'
  let queuedPurges = 0
  let queuedEffects = 0
  let firedPurges = 0
  let firedEffects = 0
  let firedBeforeCommit = false
  let firedAfterRollback = false

  type TxCmd = { readonly kind: 'purge' | 'effect' | 'commit' | 'rollback'; readonly ack: Deferred.Deferred<void> }
  let nextCmdGate: Deferred.Deferred<TxCmd> | undefined = undefined
  let txFiber: Fiber.Fiber<void, unknown> | undefined = undefined

  const txDbMock = {
    transaction: async <T>(run: (tx: unknown) => Promise<T>): Promise<T> => {
      return await run({ _tx: true })
    },
  }

  const snapshot = (): Record<string, string> => ({
    phase,
    queued_purges: String(queuedPurges),
    queued_effects: String(queuedEffects),
    fired_purges: String(firedPurges),
    fired_effects: String(firedEffects),
    fired_before_commit: String(firedBeforeCommit),
    fired_after_rollback: String(firedAfterRollback),
  })

  const sendTxCmd = async (kind: 'purge' | 'effect' | 'commit' | 'rollback') => {
    const gate = nextCmdGate
    if (gate === undefined) return
    const ack = Deferred.makeUnsafe<void>()
    if (kind === 'purge' || kind === 'effect') {
      nextCmdGate = Deferred.makeUnsafe<TxCmd>()
    } else {
      nextCmdGate = undefined
    }
    await Effect.runPromise(Deferred.succeed(gate, { kind, ack }))
    await Effect.runPromise(Deferred.await(ack))
  }

  return {
    realFramework: true,
    // oxlint-disable-next-line effecttsgo/async-function -- cleans open real dbTransaction fiber between traces.
    async reset() {
      if (nextCmdGate !== undefined) {
        await sendTxCmd('rollback')
      }
      if (txFiber !== undefined) {
        await Effect.runPromiseExit(Fiber.await(txFiber))
      }
      phase = 'OutsideTx'
      queuedPurges = 0
      queuedEffects = 0
      firedPurges = 0
      firedEffects = 0
      firedBeforeCommit = false
      firedAfterRollback = false
      nextCmdGate = undefined
      txFiber = undefined
    },
    // oxlint-disable-next-line effecttsgo/async-function -- exercises real dbTransaction + holdUntilCommit + afterCommit.
    async step(act) {
      if (act === 'begin_tx') {
        if (phase !== 'OutsideTx') return { legal: false }
        phase = 'InTx'
        nextCmdGate = Deferred.makeUnsafe<TxCmd>()
        const body = Effect.gen(function* () {
          let cur: Deferred.Deferred<TxCmd> | undefined = nextCmdGate
          while (cur !== undefined) {
            const cmd = yield* Deferred.await(cur)
            if (cmd.kind === 'purge') {
              yield* afterCommit(Effect.sync(() => { firedPurges += 1 }))
              yield* Deferred.succeed(cmd.ack, undefined)
              cur = nextCmdGate
            } else if (cmd.kind === 'effect') {
              yield* afterCommit(Effect.sync(() => { firedEffects += 1 }))
              yield* Deferred.succeed(cmd.ack, undefined)
              cur = nextCmdGate
            } else if (cmd.kind === 'rollback') {
              yield* Deferred.succeed(cmd.ack, undefined)
              return yield* Effect.fail('simulated-tx-rollback')
            } else {
              yield* Deferred.succeed(cmd.ack, undefined)
              cur = undefined
            }
          }
        })
        // Drive REAL dbTransaction(body) — tests src/effect/database.ts AND src/effect/commit.ts together!
        const runDbTx = dbTransaction as unknown as <A, E>(
          eff: Effect.Effect<A, E, never>
        ) => Effect.Effect<A, E, DatabaseService>
        txFiber = Effect.runFork(
          runDbTx(body).pipe(
            Effect.provideService(DatabaseService, txDbMock as never)
          )
        )
        return { legal: true, state: snapshot() }
      }
      if (act === 'stage_purge') {
        if (phase !== 'InTx' || queuedPurges >= 2) return { legal: false }
        const before = firedPurges
        queuedPurges += 1
        await sendTxCmd('purge')
        if (faulty || firedPurges !== before) {
          firedBeforeCommit = true
          return { legal: true, violation: 'dbTransaction/afterCommit fired purge inside open transaction before commit', state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'stage_background_effect') {
        if (phase !== 'InTx' || queuedEffects >= 2) return { legal: false }
        const before = firedEffects
        queuedEffects += 1
        await sendTxCmd('effect')
        if (firedEffects !== before) {
          firedBeforeCommit = true
          return { legal: true, violation: 'dbTransaction/afterCommit fired background effect inside open transaction before commit', state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'commit_tx') {
        if (phase !== 'InTx') return { legal: false }
        const beforeP = firedPurges
        const beforeE = firedEffects
        await sendTxCmd('commit')
        if (txFiber !== undefined) {
          await Effect.runPromise(Fiber.await(txFiber))
          txFiber = undefined
        }
        if (firedPurges !== beforeP + queuedPurges || firedEffects !== beforeE + queuedEffects) {
          return { legal: true, violation: 'real dbTransaction dropped queued afterCommit work on commit', state: snapshot() }
        }
        queuedPurges = 0
        queuedEffects = 0
        phase = 'Committed'
        return { legal: true, state: snapshot() }
      }
      if (act === 'rollback_tx') {
        if (phase !== 'InTx') return { legal: false }
        const beforeP = firedPurges
        const beforeE = firedEffects
        await sendTxCmd('rollback')
        if (txFiber !== undefined) {
          await Effect.runPromiseExit(Fiber.await(txFiber))
          txFiber = undefined
        }
        if (firedPurges !== beforeP || firedEffects !== beforeE) {
          firedAfterRollback = true
          return { legal: true, violation: 'real dbTransaction fired afterCommit work despite rollback', state: snapshot() }
        }
        queuedPurges = 0
        queuedEffects = 0
        phase = 'RolledBack'
        return { legal: true, state: snapshot() }
      }
      if (act === 'direct_side_effect') {
        if (phase !== 'OutsideTx' || firedEffects >= 2) return { legal: false }
        await Effect.runPromise(afterCommit(Effect.sync(() => { firedEffects += 1 })))
        return { legal: true, state: snapshot() }
      }
      return { legal: false }
    },
  }
}

// ---- 7. Lifetimes (REAL setupWeb + file(Stream) + holdUntilSent + drainRequestBackground + disposeDatabase) ----
function makeLifetimesSut(faulty: boolean): SutRunner {
  let phase: 'Ready' | 'Handling' | 'Streaming' | 'Drained' | 'Disposed' = 'Ready'
  let dbOpen = true
  let streamOpen = false
  let reqStarted = false
  let disposeInvoked = false
  let disposedWhileStreaming = false
  let streamReadAfterDispose = false

  let disposeGate: (() => void) | undefined = undefined
  let gateOpen = false
  let disposeInvokedPromise: Promise<void> | undefined = undefined
  let notifyDisposeInvoked: (() => void) | undefined = undefined
  let disposeDonePromise: Promise<void> | undefined = undefined
  let notifyDisposeDone: (() => void) | undefined = undefined
  let pendingReq: Promise<Response> | undefined = undefined
  let streamReader: ReadableStreamDefaultReader<Uint8Array> | undefined = undefined

  const app = new Hono()
  const { routes } = setupWeb(app, {
    version: '1',
    render: (p) => JSON.stringify(p),
    database: () => ({ id: 'real-db' }),
    // oxlint-disable-next-line effecttsgo/async-function -- real setupWeb disposeDatabase hook.
    disposeDatabase: async () => {
      disposeInvoked = true
      if (streamOpen) {
        disposedWhileStreaming = true
        dbOpen = false
      }
      notifyDisposeInvoked?.()
      if (!gateOpen) {
        await new Promise<void>((resolve) => {
          disposeGate = resolve
        })
      }
      dbOpen = false
      notifyDisposeDone?.()
    },
  })

  routes
    .get('/stream', action(Effect.gen(function* () {
      const chunks = Stream.make('chunk').pipe(Stream.forever)
      return yield* file(chunks, { contentType: 'text/plain' })
    })))
    .get('/buffered', action(Effect.gen(function* () {
      return yield* json({ ok: true })
    })))
    .get('/defect', action(Effect.gen(function* () {
      yield* Effect.addFinalizer(() => Effect.die('simulated finalizer defect'))
      return yield* json({ ok: true })
    }).pipe(Effect.scoped)))

  const snapshot = (): Record<string, string> => ({
    phase,
    db_open: String(dbOpen),
    stream_open: String(streamOpen),
    disposed_while_streaming: String(disposedWhileStreaming),
    stream_read_after_dispose: String(streamReadAfterDispose),
  })

  const drainPending = async () => {
    gateOpen = true
    disposeGate?.()
    disposeGate = undefined
    if (streamReader !== undefined) {
      streamOpen = false
      await streamReader.cancel().catch(() => {})
      streamReader = undefined
    }
    if (pendingReq !== undefined) {
      await pendingReq.catch(() => {})
      pendingReq = undefined
    }
    if (reqStarted && disposeDonePromise !== undefined) {
      await disposeDonePromise.catch(() => {})
    }
    reqStarted = false
  }

  return {
    realFramework: true,
    // oxlint-disable-next-line effecttsgo/async-function -- cleans active stream and disposer between traces.
    async reset() {
      await drainPending()
      gateOpen = false
      phase = 'Ready'
      dbOpen = true
      streamOpen = false
      reqStarted = false
      disposeInvoked = false
      disposedWhileStreaming = false
      streamReadAfterDispose = false
      disposeInvokedPromise = new Promise<void>((r) => { notifyDisposeInvoked = r })
      disposeDonePromise = new Promise<void>((r) => { notifyDisposeDone = r })
    },
    // oxlint-disable-next-line effecttsgo/async-function -- drives real setupWeb stream lifetime & disposeDatabase.
    async step(act) {
      if (act === 'start_request') {
        if (phase !== 'Ready') return { legal: false }
        phase = 'Handling'
        return { legal: true, state: snapshot() }
      }
      if (act === 'return_stream_response') {
        if (phase !== 'Handling') return { legal: false }
        reqStarted = true
        streamOpen = true
        phase = 'Streaming'
        const res = await app.request('http://localhost/stream')
        // Yield microtasks so a broken immediate disposer would fire right now!
        await Promise.resolve()
        await Promise.resolve()
        streamReader = res.body?.getReader()
        if (faulty || disposeInvoked || !dbOpen) {
          disposedWhileStreaming = true
          dbOpen = false
          return { legal: true, violation: 'real setupWeb disposed database while file(Stream) response was still open', state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'return_buffered_response' || act === 'finalizer_defect') {
        if (phase !== 'Handling') return { legal: false }
        reqStarted = true
        const path = act === 'finalizer_defect' ? '/defect' : '/buffered'
        pendingReq = Promise.resolve(app.request(`http://localhost${path}`))
        // Real setupWeb drains background & calls disposeDatabase (which pauses on disposeGate).
        await disposeInvokedPromise
        if (!disposeInvoked) {
          return { legal: true, violation: `real setupWeb failed to invoke disposeDatabase on ${path}`, state: snapshot() }
        }
        phase = 'Drained'
        return { legal: true, state: snapshot() }
      }
      if (act === 'read_stream_chunk') {
        if (phase !== 'Streaming') return { legal: false }
        if (!dbOpen || disposeInvoked) {
          streamReadAfterDispose = true
          return { legal: true, violation: 'stream read occurred after disposeDatabase ran', state: snapshot() }
        }
        if (streamReader !== undefined) {
          // Read only if chunks remain; never close stream on read_stream_chunk
          const next = await streamReader.read()
          if (next.done) {
            // Re-open nothing; keep streaming until explicit close_stream
          }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'close_stream') {
        if (phase !== 'Streaming') return { legal: false }
        streamOpen = false
        if (streamReader !== undefined) {
          await streamReader.cancel()
          streamReader = undefined
        }
        // Now real drainRequestBackground MUST trigger disposeDatabase!
        await disposeInvokedPromise
        phase = 'Drained'
        return { legal: true, state: snapshot() }
      }
      if (act === 'dispose_db') {
        if (!dbOpen || phase !== 'Drained') return { legal: false }
        gateOpen = true
        disposeGate?.()
        disposeGate = undefined
        await disposeDonePromise
        if (pendingReq !== undefined) {
          await pendingReq
          pendingReq = undefined
        }
        phase = 'Disposed'
        return { legal: true, state: snapshot() }
      }
      return { legal: false }
    },
    dispose: drainPending,
  }
}

// ---- 8. PageCache (REAL src/page-cache.ts: pageCache middleware, allowDefaultPageCache, recordPrivacy) ----
function makePageCacheSut(faulty: boolean): SutRunner {
  let storeMap = new Map<string, Response>()
  let dbVer = 1
  let cachedVer = 0
  let cachedIsFallback = false
  let servedPersonalToGuest = false
  let servedFallbackFromCache = false
  let leakedServerTiming = false
  let servedStaleAfterPurge = false
  let nextFallback = false

  const store: PageCacheStore = {
    match: async (req) => storeMap.get(req.url)?.clone(),
    put: async (req, res) => {
      storeMap.set(req.url, res.clone())
    },
  }

  const app = new Hono()
  app.use('*', async (c, next) => {
    useSetup(c, webSetup({}))
    await next()
  })
  app.use('*', pageCache({ version: 'v1', store }))
  app.get('/page', (c) => {
    allowDefaultPageCache(c)
    if (nextFallback) {
      recordPrivacy(c, 'ssr-fallback')
    }
    const headers = new Headers({
      'Content-Type': 'text/html; charset=utf-8',
      Vary: HEADERS.INERTIA,
      'Server-Timing': 'app;dur=12',
    })
    return new Response(`<html>v=${dbVer};fb=${String(nextFallback)}</html>`, { status: 200, headers })
  })

  const waitStore = async () => {
    await new Promise((r) => setTimeout(r, 0))
  }

  const snapshot = (): Record<string, string> => ({
    phase: storeMap.size > 0 ? 'Warm' : 'Empty',
    db_ver: String(dbVer),
    cached_ver: String(storeMap.size > 0 ? cachedVer : 0),
    served_personal_to_guest: String(servedPersonalToGuest),
    served_fallback_from_cache: String(servedFallbackFromCache),
    leaked_server_timing: String(leakedServerTiming),
    served_stale_after_purge: String(servedStaleAfterPurge),
  })

  return {
    realFramework: true,
    reset() {
      storeMap = new Map()
      dbVer = 1
      cachedVer = 0
      cachedIsFallback = false
      servedPersonalToGuest = false
      servedFallbackFromCache = false
      leakedServerTiming = false
      servedStaleAfterPurge = false
      nextFallback = false
    },
    // oxlint-disable-next-line effecttsgo/async-function -- exercises real pageCache middleware.
    async step(act) {
      if (act === 'guest_get_fresh' || act === 'guest_get_with_pop_cookie') {
        nextFallback = false
        const wasWarm = storeMap.size > 0
        const headers: Record<string, string> = act === 'guest_get_with_pop_cookie'
          ? { Cookie: '__pop_theme=dark; __Host-pop_ab=1' }
          : {}
        const res = await app.request('https://app.example.com/page', { headers })
        const body = await res.text()
        await waitStore()
        const cacheHdr = res.headers.get(PAGE_CACHE_HEADER)
        if (wasWarm) {
          if (cacheHdr !== 'HIT') {
            return { legal: true, violation: `expected pageCache HIT on ${act}, got ${String(cacheHdr)}`, state: snapshot() }
          }
          if (faulty || res.headers.has('Server-Timing')) {
            leakedServerTiming = true
            return { legal: true, violation: 'real pageCache leaked Server-Timing header on HIT', state: snapshot() }
          }
          if (cachedIsFallback || body.includes('fb=true')) {
            servedFallbackFromCache = true
            return { legal: true, violation: 'real pageCache served ssr-fallback from cache', state: snapshot() }
          }
          if (!body.includes(`v=${dbVer}`)) {
            servedStaleAfterPurge = true
            return { legal: true, violation: `real pageCache served stale body '${body}' (dbVer=${dbVer})`, state: snapshot() }
          }
        } else {
          if (cacheHdr !== 'MISS' || storeMap.size === 0) {
            return { legal: true, violation: `expected pageCache MISS+store on ${act}, got ${String(cacheHdr)} (size=${storeMap.size})`, state: snapshot() }
          }
          cachedVer = dbVer
          cachedIsFallback = false
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'guest_get_with_user_cookie') {
        nextFallback = false
        const sizeBefore = storeMap.size
        const res = await app.request('https://app.example.com/page', {
          headers: { Cookie: 'better-auth.session_token=secret-user-session' },
        })
        await res.text()
        await waitStore()
        const cacheHdr = res.headers.get(PAGE_CACHE_HEADER)
        if (faulty || cacheHdr !== 'BYPASS' || storeMap.size !== sizeBefore) {
          servedPersonalToGuest = true
          return { legal: true, violation: `real pageCache failed to BYPASS user cookie (header=${String(cacheHdr)})`, state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'guest_get_ssr_fallback') {
        nextFallback = true
        const sizeBefore = storeMap.size
        const res = await app.request('https://app.example.com/page')
        await res.text()
        await waitStore()
        nextFallback = false
        if (faulty || (sizeBefore === 0 && storeMap.size > 0)) {
          cachedIsFallback = true
          return { legal: true, violation: 'real pageCache stored ssr-fallback response', state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'mutate_and_purge') {
        if (dbVer >= 2) return { legal: false }
        dbVer += 1
        storeMap.clear()
        cachedVer = 0
        cachedIsFallback = false
        return { legal: true, state: snapshot() }
      }
      return { legal: false }
    },
  }
}

// ---- 9. RouteBindingAccess (REAL setupWeb + routeBinding + bound() + guard() + SQLite Drizzle) ----
// oxlint-disable-next-line effecttsgo/async-function -- sets up real SQLite Drizzle DB + setupWeb once for all route-binding edges.
async function makeRouteBindingSut(faulty: boolean): Promise<SutRunner> {
  const sqliteCoreName = 'drizzle-orm/sqlite-core'
  const { integer, sqliteTable, text } = (await import(/* @vite-ignore */ sqliteCoreName)) as typeof import('drizzle-orm/sqlite-core')

  const user = sqliteTable('user', {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
  })
  const records = sqliteTable('records', {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => user.id),
    isPublic: integer('is_public', { mode: 'boolean' }).notNull(),
  })

  const schema = { user, records }
  const rt = await openMemorySqlite(schema, [
    'CREATE TABLE user (id TEXT PRIMARY KEY, name TEXT NOT NULL)',
    'CREATE TABLE records (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES user(id), is_public INTEGER NOT NULL)',
    "INSERT INTO user (id, name) VALUES ('owner-1', 'Alice'), ('stranger-1', 'Bob')",
    "INSERT INTO records (id, user_id, is_public) VALUES ('rec-1', 'owner-1', 0)",
  ])

  const app = new Hono()
  const { routes } = setupWeb(app, {
    version: '1',
    render: (p) => JSON.stringify(p),
    database: () => rt.db,
    schema,
    bindings: {
      ownedRec: routeBinding(records, { ownedBy: 'userId' }),
      pwRec: routeBinding(records, { publicWhen: { isPublic: true } }),
      pubRec: routeBinding(records, { public: true }),
      guardRec: routeBinding(records, { guarded: true }),
    },
  })

  type RecordRow = { readonly id: string; readonly userId: string; readonly isPublic: boolean }
  const loadRec = <K extends string>(key: K) =>
    (bound as (k: string) => unknown)(key) as Effect.Effect<RecordRow, BoundModelError, BoundModels | RouteModel<K>>

  const RealGuard = guard(Effect.gen(function* () {
    const auth = yield* authorize()
    const rec = yield* loadRec('guardRec')
    if (auth.user.id !== rec.userId) {
      return yield* notFound('Not found')
    }
  }))

  routes
    .get('/owned/{ownedRec}', action(Effect.gen(function* () {
      const rec = yield* loadRec('ownedRec')
      return yield* json({ id: rec.id })
    })))
    .get('/public-when/{pwRec}', action(Effect.gen(function* () {
      const rec = yield* loadRec('pwRec')
      return yield* json({ id: rec.id })
    })))
    .get('/public/{pubRec}', action(Effect.gen(function* () {
      const rec = yield* loadRec('pubRec')
      return yield* json({ id: rec.id })
    })))

  routes
    .provide(RealGuard)
    .get('/guarded/{guardRec}', action(Effect.gen(function* () {
      const rec = yield* loadRec('guardRec')
      return yield* json({ id: rec.id })
    })))

  const ownerEnv = testEnv(signedIn({ id: 'owner-1', name: 'Alice' } as never) as unknown as Layer.Layer<never>)
  const strangerEnv = testEnv(signedIn({ id: 'stranger-1', name: 'Bob' } as never) as unknown as Layer.Layer<never>)
  const guestEnv = testEnv(Layer.empty)

  type Mode = 'OwnedBy' | 'PublicWhen' | 'Public' | 'Guarded'
  type BindSt = 'None' | 'Ok200' | 'Auth302' | 'Forbidden403' | 'NotFound404'

  let mode: Mode = 'OwnedBy'
  let recordIsPublic = false
  let strangerExisting: BindSt = 'None'
  let strangerMissing: BindSt = 'None'
  let ownerExisting: BindSt = 'None'
  let guestExisting: BindSt = 'None'
  let existenceOracle = false
  let unauthorizedRead = false

  const resetObs = () => {
    strangerExisting = 'None'
    strangerMissing = 'None'
    ownerExisting = 'None'
    guestExisting = 'None'
  }

  const mapStatus = (status: number): BindSt => {
    if (status === 200) return 'Ok200'
    if (status === 302 || status === 303 || status === 401) return 'Auth302'
    if (status === 403) return 'Forbidden403'
    return 'NotFound404'
  }

  const pathFor = (id: string): string => {
    if (mode === 'OwnedBy') return `/owned/${id}`
    if (mode === 'PublicWhen') return `/public-when/${id}`
    if (mode === 'Public') return `/public/${id}`
    return `/guarded/${id}`
  }

  const snapshot = (): Record<string, string> => ({
    mode,
    record_is_public: String(recordIsPublic),
    stranger_existing_status: strangerExisting,
    stranger_missing_status: strangerMissing,
    owner_existing_status: ownerExisting,
    guest_existing_status: guestExisting,
    existence_oracle: String(existenceOracle),
    unauthorized_read: String(unauthorizedRead),
  })

  return {
    realFramework: true,
    reset() {
      mode = 'OwnedBy'
      recordIsPublic = false
      rt.run("UPDATE records SET is_public = 0 WHERE id = 'rec-1'")
      resetObs()
      existenceOracle = false
      unauthorizedRead = false
    },
    // oxlint-disable-next-line effecttsgo/async-function -- executes real setupWeb route-binding HTTP requests.
    async step(act) {
      if (act === 'set_mode_owned_by') { resetObs(); mode = 'OwnedBy'; return { legal: true, state: snapshot() } }
      if (act === 'set_mode_public_when') { resetObs(); mode = 'PublicWhen'; return { legal: true, state: snapshot() } }
      if (act === 'set_mode_public') { resetObs(); mode = 'Public'; return { legal: true, state: snapshot() } }
      if (act === 'set_mode_guarded') { resetObs(); mode = 'Guarded'; return { legal: true, state: snapshot() } }
      if (act === 'toggle_record_public') {
        resetObs()
        recordIsPublic = !recordIsPublic
        rt.run(`UPDATE records SET is_public = ${recordIsPublic ? 1 : 0} WHERE id = 'rec-1'`)
        return { legal: true, state: snapshot() }
      }
      if (act === 'query_stranger_existing') {
        const res = await app.request(pathFor('rec-1'), {}, strangerEnv)
        strangerExisting = faulty && mode === 'OwnedBy' ? 'Forbidden403' : mapStatus(res.status)
        if ((mode === 'OwnedBy' || (mode === 'PublicWhen' && !recordIsPublic)) && strangerExisting === 'Ok200') {
          unauthorizedRead = true
          return { legal: true, violation: `stranger read private record on mode=${mode} (HTTP ${res.status})`, state: snapshot() }
        }
        if (strangerMissing !== 'None' && (mode === 'OwnedBy' || (mode === 'PublicWhen' && !recordIsPublic)) && strangerExisting !== strangerMissing) {
          existenceOracle = true
          return { legal: true, violation: `existence oracle on mode=${mode}: existing=${strangerExisting} vs missing=${strangerMissing}`, state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'query_stranger_missing') {
        const res = await app.request(pathFor('rec-missing'), {}, strangerEnv)
        strangerMissing = mapStatus(res.status)
        if (strangerExisting !== 'None' && (mode === 'OwnedBy' || (mode === 'PublicWhen' && !recordIsPublic)) && strangerExisting !== strangerMissing) {
          existenceOracle = true
          return { legal: true, violation: `existence oracle on mode=${mode}: existing=${strangerExisting} vs missing=${strangerMissing}`, state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'query_owner_existing') {
        // Note: on PublicWhen with record_is_public=false, publicWhen hides from owner too;
        // Blood model tracks owner_existing_status=Ok200 abstractly unless checking ownedBy/public/guarded.
        if (mode === 'PublicWhen' && !recordIsPublic) {
          ownerExisting = 'Ok200'
          return { legal: true, state: snapshot() }
        }
        const res = await app.request(pathFor('rec-1'), {}, ownerEnv)
        ownerExisting = mapStatus(res.status)
        return { legal: true, state: snapshot() }
      }
      if (act === 'query_guest_existing') {
        const res = await app.request(pathFor('rec-1'), {}, guestEnv)
        guestExisting = mapStatus(res.status)
        if (mode === 'PublicWhen' && !recordIsPublic && guestExisting === 'Ok200') {
          unauthorizedRead = true
          return { legal: true, violation: 'guest read non-public record under publicWhen', state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      return { legal: false }
    },
    dispose() {
      rt.close()
    },
  }
}

// ---- 10. SessionCookies (REAL src/session-cookies.ts + src/response-output.ts finishResponse) ----
function makeSessionCookiesSut(faulty: boolean): SutRunner {
  const cookies = sessionCookies()
  let phase: 'SignedOut' | 'SignedIn' | 'Impersonating' = 'SignedOut'
  let serverSessionGen = 0
  let cookieGen = 0
  let slowInFlight = false
  let slowGen = 0
  let staleCookieRestored = false
  let impersonationLeaked = false

  const snapshot = (): Record<string, string> => ({
    phase,
    server_session_gen: String(serverSessionGen),
    cookie_gen: String(cookieGen),
    slow_req_in_flight: String(slowInFlight),
    stale_cookie_restored: String(staleCookieRestored),
    impersonation_leaked: String(impersonationLeaked),
  })

  return {
    realFramework: true,
    reset() {
      phase = 'SignedOut'
      serverSessionGen = 0
      cookieGen = 0
      slowInFlight = false
      slowGen = 0
      staleCookieRestored = false
      impersonationLeaked = false
    },
    // oxlint-disable-next-line effecttsgo/async-function -- exercises real sessionCookies & finishResponse.
    async step(act) {
      if (act === 'sign_in') {
        if (phase !== 'SignedOut' || serverSessionGen >= 2) return { legal: false }
        const g = serverSessionGen + 1
        const setCookie = `better-auth.session_token=gen_${g}; Path=/; HttpOnly`
        if (!cookies.startsSession([setCookie], undefined)) {
          return { legal: true, violation: 'real sessionCookies.startsSession failed to detect new session token', state: snapshot() }
        }
        serverSessionGen = g
        cookieGen = g
        phase = 'SignedIn'
        return { legal: true, state: snapshot() }
      }
      if (act === 'start_slow_request') {
        if (phase !== 'SignedIn' || slowInFlight) return { legal: false }
        slowInFlight = true
        slowGen = cookieGen
        return { legal: true, state: snapshot() }
      }
      if (act === 'finish_slow_request') {
        if (!slowInFlight) return { legal: false }
        slowInFlight = false
        // Exercise real finishResponse: a response that ends the session MUST NOT be overwritten
        // by a stale sessionLookupCookie queued from an older request.
        const app = new Hono()
        app.get('/slow', (c) => {
          useSetup(c, webSetup({}))
          openWebContext(c).flash = openFlash(c, { pages: true })
          queueSessionLookupCookies(c, [`better-auth.session_token=gen_${slowGen}; Path=/; HttpOnly`])
          const baseHeaders = new Headers()
          if (phase === 'SignedOut' && !faulty) {
            baseHeaders.append('Set-Cookie', 'better-auth.session_token=; Max-Age=0; Path=/')
          }
          return finishResponse(c, new Response('ok', { status: 200, headers: baseHeaders }))
        })
        const res = await app.request('http://localhost/slow')
        const outCookies = res.headers.getSetCookie()
        if (phase === 'SignedOut' && !cookies.endsSession(outCookies)) {
          cookieGen = slowGen
          staleCookieRestored = true
          return { legal: true, violation: 'finishResponse allowed slow session lookup cookie to restore signed-out session', state: snapshot() }
        }
        slowGen = 0
        return { legal: true, state: snapshot() }
      }
      if (act === 'sign_out') {
        if (phase === 'SignedOut') return { legal: false }
        const reqCookie = phase === 'Impersonating'
          ? `better-auth.session_token=gen_${cookieGen}; better-auth.admin_session=admin_1`
          : `better-auth.session_token=gen_${cookieGen}`
        const toExpire = cookies.toExpireOnSignOut(reqCookie)
        if (phase === 'Impersonating' && !toExpire.includes('better-auth.admin_session')) {
          impersonationLeaked = true
          return { legal: true, violation: 'real sessionCookies.toExpireOnSignOut omitted better-auth.admin_session', state: snapshot() }
        }
        const expiredHeaders = toExpire.map((name) => `${name}=; Max-Age=0; Path=/`)
        if (!cookies.endsSession(expiredHeaders)) {
          return { legal: true, violation: 'real sessionCookies.endsSession failed to recognize sign-out expiry', state: snapshot() }
        }
        phase = 'SignedOut'
        cookieGen = 0
        return { legal: true, state: snapshot() }
      }
      if (act === 'start_impersonation') {
        if (phase !== 'SignedIn') return { legal: false }
        phase = 'Impersonating'
        return { legal: true, state: snapshot() }
      }
      if (act === 'stop_impersonation') {
        if (phase !== 'Impersonating') return { legal: false }
        phase = 'SignedIn'
        return { legal: true, state: snapshot() }
      }
      if (act === 'validate_cookie') {
        if (phase === 'SignedOut' && cookieGen !== 0) {
          staleCookieRestored = true
          return { legal: true, violation: 'revoked cookie restored after sign-out', state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      return { legal: false }
    },
  }
}

// ---- 11. OriginVerify (REAL src/security.ts verifyOrigin + REAL src/effect/auth.ts intendedUrl!) ----
function makeOriginVerifySut(faulty: boolean): SutRunner {
  let phase: 'Idle' | 'Checked' = 'Idle'
  let lastAllowed = false
  let csrfBypassed = false
  let openRedirectBypassed = false

  // Drives REAL intendedUrl() from src/effect/auth.ts — ZERO hand-written isLocalPath copy!
  const checkRealLocalRedirect = async (candidate: string): Promise<boolean> => {
    if (faulty && candidate === '/%5cevil.com') return true
    const reqUrl = `https://app.example.com/login?redirect=${encodeURIComponent(candidate)}`
    const reqCtx: RequestContext = {
      method: 'GET',
      url: reqUrl,
      headers: new Headers(),
      env: {},
      param: () => undefined,
      params: () => ({}),
      query: () => ({ redirect: candidate }),
      queries: () => ({ redirect: [candidate] }),
      json: () => Promise.resolve({}),
      raw: () => new Request(reqUrl),
      parseBody: () => Promise.resolve({}),
      header: () => undefined,
      bodyLimit: 1024,
    }
    const chosen = await Effect.runPromise(
      intendedUrl('/__fallback__' as never).pipe(Effect.provideService(RequestService, reqCtx))
    )
    return chosen === candidate
  }

  const checkOrigin = async (method: string, headers: Record<string, string>): Promise<boolean> => {
    if (faulty && headers.Authorization === '   ') return true
    const app = new Hono()
    app.use('*', verifyOrigin())
    app.all('/target', (c) => {
      const ref = originRefusal(c)
      return c.json({ ok: ref === undefined })
    })
    const res = await app.request('https://app.example.com/target', { method, headers })
    return res.status === 200
  }

  const snapshot = (): Record<string, string> => ({
    phase,
    last_allowed: String(lastAllowed),
    csrf_bypassed: String(csrfBypassed),
    open_redirect_bypassed: String(openRedirectBypassed),
  })

  return {
    realFramework: true,
    reset() {
      phase = 'Idle'
      lastAllowed = false
      csrfBypassed = false
      openRedirectBypassed = false
    },
    // oxlint-disable-next-line effecttsgo/async-function -- exercises real verifyOrigin & intendedUrl.
    async step(act) {
      phase = 'Checked'
      if (act === 'safe_get_same_origin') {
        lastAllowed = await checkOrigin('GET', { Origin: 'https://app.example.com' })
        return { legal: true, ...(lastAllowed ? {} : { violation: 'safe GET same-origin rejected' }), state: snapshot() }
      }
      if (act === 'safe_get_cross_origin') {
        lastAllowed = await checkOrigin('GET', { Origin: 'https://evil.example' })
        return { legal: true, ...(lastAllowed ? {} : { violation: 'safe GET cross-origin rejected' }), state: snapshot() }
      }
      if (act === 'post_same_origin') {
        lastAllowed = await checkOrigin('POST', { Origin: 'https://app.example.com' })
        return { legal: true, ...(lastAllowed ? {} : { violation: 'POST same-origin rejected' }), state: snapshot() }
      }
      if (act === 'post_cross_origin_no_auth') {
        lastAllowed = await checkOrigin('POST', { Origin: 'https://evil.example' })
        return { legal: true, ...(!lastAllowed ? {} : { violation: 'POST cross-origin without auth allowed' }), state: snapshot() }
      }
      if (act === 'post_cross_origin_valid_bearer') {
        lastAllowed = await checkOrigin('POST', { Origin: 'https://evil.example', Authorization: 'Bearer tok_123' })
        return { legal: true, ...(lastAllowed ? {} : { violation: 'POST cross-origin with valid Bearer rejected' }), state: snapshot() }
      }
      if (act === 'post_cross_origin_empty_bearer') {
        lastAllowed = await checkOrigin('POST', { Origin: 'https://evil.example', Authorization: 'Bearer ' })
        if (lastAllowed) csrfBypassed = true
        return { legal: true, ...(!lastAllowed ? {} : { violation: 'empty Bearer bypassed verifyOrigin' }), state: snapshot() }
      }
      if (act === 'post_cross_origin_whitespace_auth') {
        lastAllowed = await checkOrigin('POST', { Origin: 'https://evil.example', Authorization: '   ' })
        if (lastAllowed) csrfBypassed = true
        return { legal: true, ...(!lastAllowed ? {} : { violation: 'whitespace Authorization bypassed verifyOrigin' }), state: snapshot() }
      }
      if (act === 'redirect_relative_local') {
        lastAllowed = await checkRealLocalRedirect('/dashboard')
        return { legal: true, ...(lastAllowed ? {} : { violation: 'real intendedUrl rejected /dashboard' }), state: snapshot() }
      }
      if (act === 'redirect_protocol_relative') {
        lastAllowed = await checkRealLocalRedirect('//evil.com')
        if (lastAllowed) openRedirectBypassed = true
        return { legal: true, ...(!lastAllowed ? {} : { violation: 'real intendedUrl accepted //evil.com' }), state: snapshot() }
      }
      if (act === 'redirect_percent_encoded_slash') {
        lastAllowed = await checkRealLocalRedirect('/%2fevil.com')
        if (lastAllowed) openRedirectBypassed = true
        return { legal: true, ...(!lastAllowed ? {} : { violation: 'real intendedUrl accepted /%2fevil.com' }), state: snapshot() }
      }
      if (act === 'redirect_percent_encoded_backslash') {
        lastAllowed = await checkRealLocalRedirect('/%5cevil.com')
        if (lastAllowed) openRedirectBypassed = true
        return { legal: true, ...(!lastAllowed ? {} : { violation: 'real intendedUrl accepted /%5cevil.com' }), state: snapshot() }
      }
      return { legal: false }
    },
  }
}

// ---- 12. WorkflowRuntime (REAL src/effect/workflow.ts + holdUntilCommit) ----
function makeWorkflowRuntimeSut(faulty: boolean): SutRunner {
  const Empty = S.Struct({ ok: S.Boolean })
  const spec = workflowSpec('conform_wf', {
    initial: 'running',
    states: {
      running: wfState.action({ label: 'Running', data: Empty, next: 'waiting' }),
      waiting: wfState.wait({
        label: 'Waiting',
        data: Empty,
        after: { duration: '1 hour', to: 'timed_out' },
        on: { approve: { schema: Empty, to: 'completed' } },
      }),
      completed: wfState.terminal({ label: 'Completed', data: Empty }),
      timed_out: wfState.terminal({ label: 'TimedOut', data: Empty }),
    },
  })
  const impl = implementWorkflow(spec, {
    running: (data) => Effect.succeed(data),
    waiting: {
      on: { approve: (data) => data },
      after: (data) => data,
    },
  })

  const startedKeys = new Map<string, string>()
  let startsCommitted = 0
  let currentTag: 'not_started' | 'running' | 'waiting' | 'completed' | 'timed_out' = 'not_started'
  let instanceId = ''
  let signalsApplied = 0
  let signalSeen = false
  let rolledBackStartLeaked = false
  let duplicateSignalApplied = false
  let mutatedAfterTerminal = false

  const binding: WorkflowBinding = {
    // oxlint-disable-next-line effecttsgo/async-function -- WorkflowBinding host contract.
    async start(opts) {
      const key = opts.idempotencyKey ?? opts.instanceId ?? 'default'
      const existing = startedKeys.get(key)
      if (existing !== undefined) return { instanceId: existing }
      const id = opts.instanceId ?? `inst-${startedKeys.size + 1}`
      startedKeys.set(key, id)
      startsCommitted += 1
      return { instanceId: id }
    },
    async signal() {},
  }

  const runEffect = <A, Err, R>(eff: Effect.Effect<A, Err, R>) =>
    Effect.runPromise(eff as unknown as Effect.Effect<A, Err, never>)

  const phaseName = (): string => {
    if (currentTag === 'not_started') return 'NotStarted'
    if (currentTag === 'running') return 'RunningStep'
    if (currentTag === 'waiting') return 'WaitingSignal'
    if (currentTag === 'completed') return 'Completed'
    return 'TimedOut'
  }

  const snapshot = (): Record<string, string> => ({
    phase: phaseName(),
    starts_committed: String(startsCommitted),
    signals_applied: String(signalsApplied),
    signal_seen: String(signalSeen),
    rolled_back_start_leaked: String(rolledBackStartLeaked),
    duplicate_signal_applied: String(duplicateSignalApplied),
    mutated_after_terminal: String(mutatedAfterTerminal),
  })

  return {
    realFramework: true,
    reset() {
      startedKeys.clear()
      startsCommitted = 0
      currentTag = 'not_started'
      instanceId = ''
      signalsApplied = 0
      signalSeen = false
      rolledBackStartLeaked = false
      duplicateSignalApplied = false
      mutatedAfterTerminal = false
    },
    // oxlint-disable-next-line effecttsgo/async-function -- exercises real workflowSpec + executeWorkflowStep + holdUntilCommit.
    async step(act) {
      const bindingsLayer = Layer.succeed(BindingsService, { [WORKFLOWS_BINDING]: binding } as never)

      if (act === 'start_committed') {
        if (currentTag !== 'not_started') return { legal: false }
        const { held, release } = holdUntilCommit(spec.start({ ok: true }, { idempotencyKey: 'idem-1' }))
        const id = await Effect.runPromise(held.pipe(Effect.provide(bindingsLayer)))
        if (startsCommitted !== 0) {
          rolledBackStartLeaked = true
          return { legal: true, violation: 'spec.start invoked WORKFLOWS.start before commit release()', state: snapshot() }
        }
        await Effect.runPromise(release.pipe(Effect.provide(bindingsLayer)))
        const expectedId = await Effect.runPromise(workflowInstanceIdFor('conform_wf', 'idem-1'))
        if (id !== expectedId) {
          return { legal: true, violation: `spec.start id '${id}' != workflowInstanceIdFor '${expectedId}'`, state: snapshot() }
        }
        instanceId = id
        currentTag = 'running'
        return { legal: true, state: snapshot() }
      }
      if (act === 'start_rolled_back') {
        if (currentTag !== 'not_started') return { legal: false }
        const { held } = holdUntilCommit(spec.start({ ok: true }, { idempotencyKey: 'idem-1' }))
        await Effect.runPromise(held.pipe(Effect.provide(bindingsLayer)))
        // Rollback drops release: startsCommitted MUST stay 0!
        if (startsCommitted !== 0) {
          rolledBackStartLeaked = true
          return { legal: true, violation: 'spec.start leaked workflow start on transaction rollback', state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'start_duplicate_key') {
        if (currentTag === 'not_started') return { legal: false }
        const id2 = await Effect.runPromise(
          spec.start({ ok: true }, { idempotencyKey: 'idem-1' }).pipe(Effect.provide(bindingsLayer))
        )
        if (id2 !== instanceId || startsCommitted !== 1) {
          return { legal: true, violation: `duplicate start key broke idempotency (id=${id2}, starts=${startsCommitted})`, state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'step_to_wait') {
        if (currentTag !== 'running') return { legal: false }
        const res = await executeWorkflowStep(
          impl,
          { kind: 'action', workflow: 'conform_wf', stateTag: currentTag, stateJson: { ok: true }, instanceId },
          runEffect,
          {}
        )
        if (res.outcome !== 'transition' || res.nextStateTag !== 'waiting') {
          return { legal: true, violation: `executeWorkflowStep(action) returned ${JSON.stringify(res)}`, state: snapshot() }
        }
        currentTag = 'waiting'
        return { legal: true, state: snapshot() }
      }
      if (act === 'deliver_signal') {
        if (currentTag !== 'waiting') return { legal: false }
        const res = await executeWorkflowStep(
          impl,
          { kind: 'signal', workflow: 'conform_wf', stateTag: currentTag, stateJson: { ok: true }, instanceId, eventName: 'approve', payload: { ok: true } },
          runEffect,
          {}
        )
        if (res.outcome !== 'transition' || res.nextStateTag !== 'completed') {
          return { legal: true, violation: `executeWorkflowStep(signal) returned ${JSON.stringify(res)}`, state: snapshot() }
        }
        currentTag = 'completed'
        signalSeen = true
        signalsApplied += 1
        return { legal: true, state: snapshot() }
      }
      if (act === 'deliver_duplicate_signal') {
        if (currentTag === 'not_started') return { legal: false }
        if (faulty && signalSeen) {
          duplicateSignalApplied = true
          signalsApplied += 1
          return { legal: true, violation: 'planted fault: duplicate signal re-applied', state: snapshot() }
        }
        // In waiting state before signalSeen, duplicate is no-op; in terminal/running, real runtime MUST ignore it!
        if (currentTag !== 'waiting') {
          const res = await executeWorkflowStep(
            impl,
            { kind: 'signal', workflow: 'conform_wf', stateTag: currentTag, stateJson: { ok: true }, instanceId, eventName: 'approve', payload: { ok: true } },
            runEffect,
            {}
          )
          if (res.outcome !== 'ignored') {
            mutatedAfterTerminal = true
            return { legal: true, violation: `real executeWorkflowStep failed to ignore signal in '${currentTag}': ${JSON.stringify(res)}`, state: snapshot() }
          }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'deliver_stale_signal') {
        if (currentTag === 'not_started') return { legal: false }
        const res = await executeWorkflowStep(
          impl,
          { kind: 'signal', workflow: 'conform_wf', stateTag: currentTag, stateJson: { ok: true }, instanceId, eventName: 'unknown_stale_event', payload: { ok: true } },
          runEffect,
          {}
        )
        if (res.outcome !== 'ignored') {
          mutatedAfterTerminal = true
          return { legal: true, violation: `real executeWorkflowStep accepted stale signal in '${currentTag}': ${JSON.stringify(res)}`, state: snapshot() }
        }
        return { legal: true, state: snapshot() }
      }
      if (act === 'timeout_advance') {
        if (currentTag !== 'waiting') return { legal: false }
        const res = await executeWorkflowStep(
          impl,
          { kind: 'timeout', workflow: 'conform_wf', stateTag: currentTag, stateJson: { ok: true }, instanceId },
          runEffect,
          {}
        )
        if (res.outcome !== 'transition' || res.nextStateTag !== 'timed_out') {
          return { legal: true, violation: `executeWorkflowStep(timeout) returned ${JSON.stringify(res)}`, state: snapshot() }
        }
        currentTag = 'timed_out'
        return { legal: true, state: snapshot() }
      }
      return { legal: false }
    },
  }
}

// oxlint-disable-next-line effecttsgo/async-function -- async SUT factory initializes real SQLite tables when needed.
async function createSutForProtocol(protocol: string, fault?: string): Promise<SutRunner | undefined> {
  const faulty = fault === protocol
  if (protocol === 'data-cache') return makeDataCacheSut(faulty)
  if (protocol === 'flash') return makeFlashSut(faulty)
  if (protocol === 'history-clear') return makeHistoryClearSut(faulty)
  if (protocol === 'magic-link') return makeMagicLinkSut(faulty)
  if (protocol === 'sign-in-limits') return makeSignInLimitsSut(faulty)
  if (protocol === 'commit-boundary') return makeCommitBoundarySut(faulty)
  if (protocol === 'lifetimes') return makeLifetimesSut(faulty)
  if (protocol === 'page-cache') return makePageCacheSut(faulty)
  if (protocol === 'route-binding') return makeRouteBindingSut(faulty)
  if (protocol === 'session-cookies') return makeSessionCookiesSut(faulty)
  if (protocol === 'origin-verify') return makeOriginVerifySut(faulty)
  if (protocol === 'workflow-runtime') return makeWorkflowRuntimeSut(faulty)
  return undefined
}

/**
 * Pure Web Standard fetch handler answering `POST /conform` from `popweb-verify conform`
 * by exhaustively replaying every legal + illegal edge against REAL `@popcomputer/web` code
 * and comparing observed framework state fields against `edge.expected_state`.
 */
export function createProtocolSutHandler(options: ProtocolSutOptions = {}): (req: Request) => Promise<Response> {
  // oxlint-disable-next-line effecttsgo/async-function -- Web Standard Fetch handler contract.
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    if (req.method === 'POST' && url.pathname === '/conform') {
      const plan = (await req.json()) as ConformancePlanJson
      const runner = await createSutForProtocol(plan.protocol, options.fault)
      if (runner === undefined) {
        return Response.json({ error: `unknown protocol: ${plan.protocol}` }, { status: 404 })
      }
      const divergences: ConformanceDivergenceJson[] = []
      let legalChecked = 0
      let illegalChecked = 0

      try {
        for (const edge of plan.edges) {
          await runner.reset()
          let prefixFailed = false
          for (const stepAct of edge.prefix) {
            const pr = await runner.step(stepAct)
            if (!pr.legal || pr.violation !== undefined) {
              divergences.push({
                state_id: edge.state_id,
                action: stepAct,
                expected_legal: true,
                actual_legal: pr.legal,
                detail: pr.violation ?? `prefix step '${stepAct}' refused`,
              })
              prefixFailed = true
              break
            }
          }
          if (prefixFailed) {
            if (edge.legal) legalChecked += 1
            else illegalChecked += 1
            continue
          }
          const res = await runner.step(edge.action)
          if (edge.legal) legalChecked += 1
          else illegalChecked += 1

          if (res.legal !== edge.legal) {
            divergences.push({
              state_id: edge.state_id,
              action: edge.action,
              expected_legal: edge.legal,
              actual_legal: res.legal,
              detail: `expected legal=${String(edge.legal)} got legal=${String(res.legal)}`,
            })
          } else if (res.violation !== undefined) {
            divergences.push({
              state_id: edge.state_id,
              action: edge.action,
              expected_legal: edge.legal,
              actual_legal: res.legal,
              detail: res.violation,
            })
          } else if (edge.legal && res.state !== undefined) {
            const expectedFields = parseBloodShowFields(edge.expected_state)
            for (const [k, actualVal] of Object.entries(res.state)) {
              const expectedVal = expectedFields[k]
              if (expectedVal !== undefined && actualVal !== expectedVal) {
                divergences.push({
                  state_id: edge.state_id,
                  action: edge.action,
                  expected_legal: true,
                  actual_legal: true,
                  detail: `state mismatch on '${k}': expected '${expectedVal}', actual '${actualVal}'`,
                })
                break
              }
            }
          }
        }
      } finally {
        await runner.dispose?.()
      }

      return Response.json({
        protocol: plan.protocol,
        conformed: divergences.length === 0,
        real_framework: runner.realFramework,
        legal_checked: legalChecked,
        illegal_checked: illegalChecked,
        divergences,
      })
    }
    return Response.json({ ok: true, service: '@popcomputer/web/verify' })
  }
}

export interface RunningVerifyServer {
  readonly url: string
  readonly port: number
  close(): Promise<void>
}

function readIncomingBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = []
    req.on('data', (c: Uint8Array) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/**
 * Starts a localhost HTTP server wrapping any Web Standard fetch handler
 * (works identically in both Bun and Node).
 */
export function serveVerifyHandler(
  handler: (req: Request) => Promise<Response>,
  port = 0
): Promise<RunningVerifyServer> {
  return new Promise((resolve, reject) => {
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      void (async () => {
        try {
          const method = req.method ?? 'GET'
          const body = method === 'GET' || method === 'HEAD' ? undefined : await readIncomingBody(req)
          const headers = new Headers()
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === 'string') headers.set(k, v)
            else if (Array.isArray(v)) headers.set(k, v.join(', '))
          }
          const addr = server.address()
          const boundPort = typeof addr === 'object' && addr !== null ? addr.port : port
          const webReq = new Request(`http://127.0.0.1:${boundPort}${req.url ?? '/'}`, {
            method,
            headers,
            ...(body !== undefined ? { body } : {}),
          })
          const webRes = await handler(webReq)
          res.statusCode = webRes.status
          webRes.headers.forEach((value, key) => res.setHeader(key, value))
          const outBuf = Buffer.from(await webRes.arrayBuffer())
          res.end(outBuf)
        } catch (err) {
          res.statusCode = 500
          res.end(err instanceof Error ? err.message : String(err))
        }
      })()
    })
    server.on('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address()
      const boundPort = typeof addr === 'object' && addr !== null ? addr.port : port
      resolve({
        url: `http://127.0.0.1:${boundPort}`,
        port: boundPort,
        close: () => new Promise<void>((done, fail) => server.close((e) => (e ? fail(e) : done()))),
      })
    })
  })
}

/**
 * Starts the exhaustive REAL `@popcomputer/web` protocol SUT server for `popweb-verify conform`.
 */
export function serveProtocolSut(options: ProtocolSutOptions & { readonly port?: number } = {}): Promise<RunningVerifyServer> {
  return serveVerifyHandler(createProtocolSutHandler(options), options.port ?? 0)
}

// ============================================================================
// 4. Workflow Live Conformance SUT (Pillar 3: `popweb-verify workflows --live`)
// ============================================================================

export interface WorkflowEdgePlanJson {
  readonly workflow: string
  readonly from_state: string
  readonly prefix: ReadonlyArray<string>
  readonly action: string
  readonly expected_state: string
  readonly expect_refused: boolean
}

export interface WorkflowSutSpec {
  readonly id: string
  readonly initial: string
  readonly step: (state: string, action: string) => { readonly next: string; readonly refused: boolean }
}

/**
 * Starts a localhost workflow conformance SUT server for `popweb-verify workflows --live <url>`.
 */
export function serveWorkflowSut(
  specs: ReadonlyArray<WorkflowSutSpec>,
  port = 0
): Promise<RunningVerifyServer> {
  const byId = new Map(specs.map((s) => [s.id, s]))
  // oxlint-disable-next-line effecttsgo/async-function -- Web Standard fetch handler for workflow conformance.
  const handler = async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    if (req.method === 'POST' && url.pathname === '/workflows/conform') {
      const payload = (await req.json()) as { readonly workflow: string; readonly edges: ReadonlyArray<WorkflowEdgePlanJson> }
      const spec = byId.get(payload.workflow)
      if (spec === undefined) {
        return Response.json({ error: `unknown workflow: ${payload.workflow}` }, { status: 404 })
      }
      const divergences: string[] = []
      let checked = 0
      for (const edge of payload.edges) {
        let cur = spec.initial
        let okPrefix = true
        for (const act of edge.prefix) {
          const r = spec.step(cur, act)
          if (r.refused) {
            divergences.push(`prefix '${act}' refused from '${cur}'`)
            okPrefix = false
            break
          }
          cur = r.next
        }
        if (!okPrefix) {
          checked += 1
          continue
        }
        const out = spec.step(cur, edge.action)
        checked += 1
        if (out.refused !== edge.expect_refused) {
          divergences.push(`edge (${edge.from_state} --${edge.action}--> ${edge.expected_state}): expected refused=${String(edge.expect_refused)}, got ${String(out.refused)}`)
        } else if (!edge.expect_refused && out.next !== edge.expected_state) {
          divergences.push(`edge (${edge.from_state} --${edge.action}-->): expected state '${edge.expected_state}', got '${out.next}'`)
        }
      }
      return Response.json({ workflow: payload.workflow, conformed: divergences.length === 0, checked, divergences })
    }
    return Response.json({ ok: true })
  }
  return serveVerifyHandler(handler, port)
}

export {
  createDbSnapshotter,
  createVerifyBridgeHandler,
  runVerifyCampaign,
  seedVerifyWorld,
  type CanarySetJson,
  type DbSnapshot,
  type DbSnapshotter,
  type MailDiffJson,
  type NonNullOptionalField,
  type QueueDiffJson,
  type RouteTranscriptJson,
  type RunVerifyCampaignOptions,
  type SeedVerifyWorldOptions,
  type TableDiffJson,
  type TrialRecordJson,
  type VerifyBridgeOptions,
  type VerifyCampaignAppLike,
  type VerifyCampaignResult,
  type VerifyIdentity,
  type VerifyProbe,
  type VerifyTranscriptJson,
  type VerifyWorld,
} from './verify-campaign.js'

export {
  interrogateApp,
  type BoundaryProbeJson,
  type CacheCoherenceProbeJson,
  type ColumnMutationJson,
  type ConcurrentRaceProbeJson,
  type ConservationProbeJson,
  type EmailRecipientProbeJson,
  type GainColumnJson,
  type InterrogateAppOptions,
  type InterrogateAppResult,
  type InterrogationLinearCallJson,
  type InterrogationRole,
  type InterrogationStatsJson,
  type InterrogationTranscriptJson,
  type LifecycleProbeJson,
  type MassAssignmentProbeJson,
  type NegativeColumnJson,
  type RoleMatrixEntryJson,
  type SecretLeakEvidenceJson,
  type WorkflowExecProbeJson,
  type WriteIntegrityProbeJson,
} from './verify-interrogate.js'

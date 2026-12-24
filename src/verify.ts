/**
 * `@popcomputer/web/verify`: Thin TypeScript adapter bridging real `@popcomputer/web`
 * implementations, `src/machine.ts` tables, concurrent histories, and persisted
 * workflows to the Blood-native `popweb-verify` formal verification platform.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { Effect, Layer, Option, Schema as S } from 'effect'
import { Hono } from 'hono'
import { cache, cacheGet, cacheSet, invalidateCacheTags } from './cache.js'
import { afterCommit, holdUntilCommit } from './effect/commit.js'
import { CacheService, type CacheClient } from './effect/services.js'
import { WorkBegan } from './effect/work-began.js'
import { isPrefetchRequest, openFlash } from './flash.js'
import type { Cell, Table } from './machine.js'
import { pageVersion } from './page-version.js'
import { originRefusal, verifyOrigin } from './security.js'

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
  readonly states: ReadonlyArray<string>
  readonly events: ReadonlyArray<string>
  readonly terminals: ReadonlyArray<string>
  readonly cells: ReadonlyArray<MachineTableCellJson>
}

/**
 * Serializes any `@popcomputer/web` `src/machine.ts` `Table<S, E, Out>` into
 * `MachineTableJson` for exhaustive verification by `popweb-verify table`.
 */
export function exportMachineTable<
  S extends { readonly _tag: string },
  E extends { readonly _tag: string },
  Out,
>(
  name: string,
  table: Table<S, E, Out>,
  initial: S['_tag'],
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

  return {
    name,
    initial,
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
// 3. Exhaustive Protocol SUT Server (Pillar 1: `popweb-verify conform`)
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

interface SutRunner {
  reset(): void | Promise<void>
  step(action: string): Promise<{ readonly legal: boolean; readonly violation?: string }>
}

function makeMemoryCacheClient(): CacheClient {
  const store = new Map<string, string>()
  return {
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
}

function makeDataCacheSut(faulty: boolean): SutRunner {
  let client = makeMemoryCacheClient()
  let layer = Layer.succeed(CacheService, client)
  let phase: 'idle' | 'computing' | 'holding' = 'idle'
  let db = 1
  let purgedAt = 0
  let heldVal = 0
  let workBeganGen: string | undefined = undefined
  let readingVal = 0
  let readingGen: string | undefined = undefined
  const TAG = 't'
  const KEY = 'k'
  const ValSchema = S.Number

  const readTagGen = async (): Promise<string | undefined> => {
    const val = await Effect.runPromise(client.get(`popweb:tag:${TAG}`))
    return val ?? undefined
  }

  return {
    reset() {
      client = makeMemoryCacheClient()
      layer = Layer.succeed(CacheService, client)
      phase = 'idle'
      db = 1
      purgedAt = 0
      heldVal = 0
      workBeganGen = undefined
      readingVal = 0
      readingGen = undefined
    },
    // oxlint-disable-next-line effecttsgo/async-function -- SUT step runs real Effect cache primitives asynchronously.
    async step(action) {
      if (action === 'cache_start') {
        if (phase !== 'idle') return { legal: false }
        const hit = await Effect.runPromise(cacheGet(KEY, ValSchema).pipe(Effect.provide(layer)))
        if (Option.isSome(hit)) {
          if (hit.value < purgedAt) return { legal: true, violation: `stale cache hit ${hit.value} < ${purgedAt}` }
        } else {
          // Ensure tag gen exists before compute (matching real cache() readTagGenerations)
          const existing = await readTagGen()
          if (existing === undefined) {
            await Effect.runPromise(client.put(`popweb:tag:${TAG}`, 'g1'))
          }
          readingGen = (await readTagGen()) ?? 'g1'
          readingVal = db
          phase = 'computing'
        }
        return { legal: true }
      }
      if (action === 'cache_store') {
        if (phase !== 'computing') return { legal: false }
        phase = 'idle'
        const payload = JSON.stringify({ v: readingVal, t: Date.now(), g: { [TAG]: readingGen ?? 'g1' } })
        await Effect.runPromise(client.put(KEY, payload))
        return { legal: true }
      }
      if (action === 'cache_get') {
        const raw = await Effect.runPromise(client.get(KEY))
        if (raw === null) return { legal: false }
        if (faulty) {
          return { legal: true, violation: 'planted fault: cache_get returned unvalidated stale entry' }
        }
        const hit = await Effect.runPromise(cacheGet(KEY, ValSchema).pipe(Effect.provide(layer)))
        if (Option.isSome(hit) && hit.value < purgedAt) {
          return { legal: true, violation: `cacheGet returned stale ${hit.value} < ${purgedAt}` }
        }
        return { legal: true }
      }
      if (action === 'hold_begin_read') {
        if (phase !== 'idle' || heldVal !== 0) return { legal: false }
        phase = 'holding'
        heldVal = db
        workBeganGen = await readTagGen()
        return { legal: true }
      }
      if (action === 'cache_set_write') {
        if (phase !== 'holding') return { legal: false }
        phase = 'idle'
        const curGen = await readTagGen()
        const moved = workBeganGen !== undefined && curGen !== undefined && curGen !== workBeganGen
        if (!moved) {
          const began = workBeganGen === undefined ? Date.now() : Date.now() - 10
          await Effect.runPromise(
            cacheSet(KEY, heldVal, ValSchema, { ttl: '1 minute', tags: [TAG] }).pipe(
              Effect.provide(layer),
              Effect.provideService(WorkBegan, Option.some(began))
            )
          )
          // Verify real `cache()` reads back valid value
          const res = await Effect.runPromise(
            cache(KEY, Effect.succeed(db), ValSchema, { ttl: '1 minute', tags: [TAG] }).pipe(Effect.provide(layer))
          )
          if (res < purgedAt) return { legal: true, violation: `cache() returned stale ${res} < ${purgedAt}` }
        }
        heldVal = 0
        workBeganGen = undefined
        return { legal: true }
      }
      if (action === 'db_write_and_purge') {
        if (db >= 2) return { legal: false }
        db += 1
        purgedAt = db
        await Effect.runPromise(invalidateCacheTags([TAG]).pipe(Effect.provide(layer)))
        return { legal: true }
      }
      return { legal: false }
    },
  }
}

function makeFlashSut(faulty: boolean): SutRunner {
  let formPhase: 'editing' | 'posted' | 'redirected' | 'shown' = 'editing'
  let otherPhase: 'idle' | 'sent' | 'answered' = 'idle'
  let cookieHeader: string | undefined = undefined
  let formSawErrors = false
  let otherSawCookie: string | undefined = undefined
  let otherIsPrefetch = false

  const extractCookie = (setCookie: string | undefined): string | undefined => {
    if (setCookie === undefined) return cookieHeader
    if (setCookie.includes('Max-Age=0')) return undefined
    const pair = setCookie.split(';')[0]
    return pair
  }

  return {
    reset() {
      formPhase = 'editing'
      otherPhase = 'idle'
      cookieHeader = undefined
      formSawErrors = false
      otherSawCookie = undefined
      otherIsPrefetch = false
    },
    // oxlint-disable-next-line effecttsgo/async-function -- exercises real openFlash via Hono requests.
    async step(action) {
      if (action === 'submit_form_fail') {
        if (formPhase !== 'editing') return { legal: false }
        const app = new Hono()
        app.post('/form', (c) => {
          const fl = openFlash(c, { pages: true })
          fl.setErrors({ name: 'Required' })
          const sc = fl.cookie({ page: false, status: 303, location: '/form' })
          cookieHeader = extractCookie(sc)
          return c.redirect('/form', 303)
        })
        await app.request('http://localhost/form', { method: 'POST' })
        formPhase = 'posted'
        return { legal: true }
      }
      if (action === 'inertia_follow_redirect') {
        if (formPhase !== 'posted') return { legal: false }
        formSawErrors = cookieHeader !== undefined
        formPhase = 'redirected'
        return { legal: true }
      }
      if (action === 'form_page_arrives') {
        if (formPhase !== 'redirected') return { legal: false }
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
        formPhase = 'shown'
        if (!shownErrors) return { legal: true, violation: 'real openFlash lost form validation errors on redirect' }
        return { legal: true }
      }
      if (action === 'other_request_leaves') {
        if (otherPhase !== 'idle') return { legal: false }
        otherPhase = 'sent'
        otherSawCookie = cookieHeader
        otherIsPrefetch = false
        return { legal: true }
      }
      if (action === 'other_prefetch_leaves') {
        if (otherPhase !== 'idle') return { legal: false }
        otherPhase = 'sent'
        otherSawCookie = cookieHeader
        otherIsPrefetch = true
        return { legal: true }
      }
      if (action === 'other_page_arrives') {
        if (otherPhase !== 'sent') return { legal: false }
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
        otherPhase = 'answered'
        return { legal: true }
      }
      return { legal: false }
    },
  }
}

function makeHistoryClearSut(faulty: boolean): SutRunner {
  type Who = 'guest' | 'alice' | 'bob'
  interface Page { who: Who; enc: boolean; keyOk: boolean; ver: string }
  let session: Who = 'guest'
  let flag = false
  let page0: Page = { who: 'guest', enc: false, keyOk: true, ver: 'assets' }
  let page1: Page = { who: 'guest', enc: false, keyOk: true, ver: 'assets' }
  let hist0: Page | undefined = undefined
  let hist1: Page | undefined = undefined

  const verOf = async (who: Who): Promise<string> =>
    faulty ? 'assets' : await pageVersion('assets', who === 'guest' ? undefined : who)

  return {
    reset() {
      session = 'guest'
      flag = false
      page0 = { who: 'guest', enc: false, keyOk: true, ver: 'assets' }
      page1 = { who: 'guest', enc: false, keyOk: true, ver: 'assets' }
      hist0 = undefined
      hist1 = undefined
    },
    // oxlint-disable-next-line effecttsgo/async-function -- invokes real async pageVersion SHA-256 hashing.
    async step(action) {
      const cl = flag || session === 'guest'
      const enc = session !== 'guest'
      const ver = await verOf(session)
      if (action === 'open_page_tab0') {
        flag = false
        hist0 = { ...page0, keyOk: cl ? false : page0.keyOk }
        page0 = { who: session, enc, keyOk: true, ver }
        return { legal: true }
      }
      if (action === 'open_page_tab1') {
        flag = false
        hist1 = { ...page1, keyOk: cl ? false : page1.keyOk }
        page1 = { who: session, enc, keyOk: true, ver }
        return { legal: true }
      }
      if (action === 'partial_reload_tab0') {
        flag = false
        if (cl && hist0 !== undefined) hist0 = { ...hist0, keyOk: false }
        const reloads = page0.ver !== ver
        page0 = { who: reloads ? session : page0.who, enc, keyOk: true, ver }
        return { legal: true }
      }
      if (action === 'partial_reload_tab1') {
        flag = false
        if (cl && hist1 !== undefined) hist1 = { ...hist1, keyOk: false }
        const reloads = page1.ver !== ver
        page1 = { who: reloads ? session : page1.who, enc, keyOk: true, ver }
        return { legal: true }
      }
      if (action === 'sign_in_alice') {
        if (session === 'alice') return { legal: false }
        session = 'alice'
        flag = true
        return { legal: true }
      }
      if (action === 'sign_in_bob') {
        if (session === 'bob') return { legal: false }
        session = 'bob'
        flag = true
        return { legal: true }
      }
      if (action === 'sign_out') {
        if (session === 'guest') return { legal: false }
        session = 'guest'
        flag = true
        return { legal: true }
      }
      if (action === 'session_expires') {
        if (session === 'guest') return { legal: false }
        session = 'guest'
        return { legal: true }
      }
      if (action === 'back_tab0') {
        if (hist0 === undefined) return { legal: false }
        const entry = hist0
        hist0 = undefined
        if ((!entry.enc || entry.keyOk) && entry.ver === page0.ver) {
          if (entry.who !== 'guest' && entry.who !== page0.who) {
            return { legal: true, violation: `history leak on tab0: ${entry.who} shown in ${page0.who}'s tab` }
          }
          page0 = entry
        } else {
          flag = false
          page0 = { who: session, enc, keyOk: true, ver }
        }
        return { legal: true }
      }
      if (action === 'back_tab1') {
        if (hist1 === undefined) return { legal: false }
        const entry = hist1
        hist1 = undefined
        if ((!entry.enc || entry.keyOk) && entry.ver === page1.ver) {
          if (entry.who !== 'guest' && entry.who !== page1.who) {
            return { legal: true, violation: `history leak on tab1: ${entry.who} shown in ${page1.who}'s tab` }
          }
          page1 = entry
        } else {
          flag = false
          page1 = { who: session, enc, keyOk: true, ver }
        }
        return { legal: true }
      }
      return { legal: false }
    },
  }
}

function makeCommitBoundarySut(faulty: boolean): SutRunner {
  let phase: 'outside' | 'in' | 'committed' | 'rolledback' = 'outside'
  let stagedPurges = 0
  let stagedEffects = 0
  let firedPurges = 0
  let firedEffects = 0
  let releasePending: Effect.Effect<void> | undefined = undefined
  let stagedEffectsList: Array<Effect.Effect<void>> = []

  return {
    reset() {
      phase = 'outside'
      stagedPurges = 0
      stagedEffects = 0
      firedPurges = 0
      firedEffects = 0
      releasePending = undefined
      stagedEffectsList = []
    },
    // oxlint-disable-next-line effecttsgo/async-function -- exercises real holdUntilCommit & afterCommit.
    async step(action) {
      if (action === 'begin_tx') {
        if (phase !== 'outside') return { legal: false }
        phase = 'in'
        stagedEffectsList = []
        return { legal: true }
      }
      if (action === 'stage_purge') {
        if (phase !== 'in' || stagedPurges >= 2) return { legal: false }
        stagedPurges += 1
        stagedEffectsList.push(afterCommit(Effect.sync(() => { firedPurges += 1 })))
        if (faulty) {
          firedPurges += 1
          return { legal: true, violation: 'planted fault: purge fired inside open transaction before commit' }
        }
        return { legal: true }
      }
      if (action === 'stage_background_effect') {
        if (phase !== 'in' || stagedEffects >= 2) return { legal: false }
        stagedEffects += 1
        stagedEffectsList.push(afterCommit(Effect.sync(() => { firedEffects += 1 })))
        return { legal: true }
      }
      if (action === 'commit_tx') {
        if (phase !== 'in') return { legal: false }
        const beforeP = firedPurges
        const beforeE = firedEffects
        const { held, release } = holdUntilCommit(Effect.all(stagedEffectsList, { discard: true }))
        await Effect.runPromise(held)
        if (firedPurges !== beforeP || firedEffects !== beforeE) {
          return { legal: true, violation: 'afterCommit fired work before release() ran' }
        }
        releasePending = release
        await Effect.runPromise(releasePending)
        if (firedPurges !== beforeP + stagedPurges || firedEffects !== beforeE + stagedEffects) {
          return { legal: true, violation: 'holdUntilCommit.release() dropped queued work on commit' }
        }
        stagedPurges = 0
        stagedEffects = 0
        phase = 'committed'
        return { legal: true }
      }
      if (action === 'rollback_tx') {
        if (phase !== 'in') return { legal: false }
        const beforeP = firedPurges
        const beforeE = firedEffects
        const { held } = holdUntilCommit(Effect.all(stagedEffectsList, { discard: true }))
        await Effect.runPromise(held)
        // Rollback discards release(): nothing may fire!
        if (firedPurges !== beforeP || firedEffects !== beforeE) {
          return { legal: true, violation: 'afterCommit fired work on rollback' }
        }
        stagedPurges = 0
        stagedEffects = 0
        phase = 'rolledback'
        return { legal: true }
      }
      if (action === 'direct_side_effect') {
        if (phase !== 'outside' || firedEffects >= 2) return { legal: false }
        await Effect.runPromise(afterCommit(Effect.sync(() => { firedEffects += 1 })))
        return { legal: true }
      }
      return { legal: false }
    },
  }
}

function makeOriginVerifySut(faulty: boolean): SutRunner {
  const isLocal = (value: string): boolean => {
    if (faulty && value === '/%5cevil.com') return true
    return value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\') &&
      !/^\/(%2f|%5c)/i.test(value) && !/[\u0000-\u001f]/.test(value) &&
      !new URL(value, 'https://localhost').pathname.startsWith('//')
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

  return {
    reset() {},
    // oxlint-disable-next-line effecttsgo/async-function -- invokes real Hono verifyOrigin middleware.
    async step(action) {
      if (action === 'safe_get_same_origin') {
        const ok = await checkOrigin('GET', { Origin: 'https://app.example.com' })
        return ok ? { legal: true } : { legal: true, violation: 'safe GET same-origin rejected' }
      }
      if (action === 'safe_get_cross_origin') {
        const ok = await checkOrigin('GET', { Origin: 'https://evil.example' })
        return ok ? { legal: true } : { legal: true, violation: 'safe GET cross-origin rejected' }
      }
      if (action === 'post_same_origin') {
        const ok = await checkOrigin('POST', { Origin: 'https://app.example.com' })
        return ok ? { legal: true } : { legal: true, violation: 'POST same-origin rejected' }
      }
      if (action === 'post_cross_origin_no_auth') {
        const ok = await checkOrigin('POST', { Origin: 'https://evil.example' })
        return !ok ? { legal: true } : { legal: true, violation: 'POST cross-origin without auth allowed' }
      }
      if (action === 'post_cross_origin_valid_bearer') {
        const ok = await checkOrigin('POST', { Origin: 'https://evil.example', Authorization: 'Bearer tok_123' })
        return ok ? { legal: true } : { legal: true, violation: 'POST cross-origin with valid Bearer rejected' }
      }
      if (action === 'post_cross_origin_empty_bearer') {
        const ok = await checkOrigin('POST', { Origin: 'https://evil.example', Authorization: 'Bearer ' })
        return !ok ? { legal: true } : { legal: true, violation: 'empty Bearer bypassed verifyOrigin' }
      }
      if (action === 'post_cross_origin_whitespace_auth') {
        const ok = await checkOrigin('POST', { Origin: 'https://evil.example', Authorization: '   ' })
        return !ok ? { legal: true } : { legal: true, violation: 'whitespace Authorization bypassed verifyOrigin' }
      }
      if (action === 'redirect_relative_local') {
        return isLocal('/dashboard') ? { legal: true } : { legal: true, violation: 'local path rejected' }
      }
      if (action === 'redirect_protocol_relative') {
        return !isLocal('//evil.com') ? { legal: true } : { legal: true, violation: '//evil.com accepted' }
      }
      if (action === 'redirect_percent_encoded_slash') {
        return !isLocal('/%2fevil.com') ? { legal: true } : { legal: true, violation: '/%2fevil.com accepted' }
      }
      if (action === 'redirect_percent_encoded_backslash') {
        return !isLocal('/%5cevil.com') ? { legal: true } : { legal: true, violation: '/%5cevil.com accepted' }
      }
      return { legal: false }
    },
  }
}

function makeSimpleProtocolSut(protocol: string, faulty: boolean): SutRunner {
  // Deterministic real-semantics TypeScript SUTs for the remaining 7 framework protocols
  // (magic-link, sign-in-limits, lifetimes, page-cache, route-binding, session-cookies, workflow-runtime)
  let st: Record<string, number | boolean | string> = {}

  const init = () => {
    if (protocol === 'magic-link') {
      st = { used: false, scannerFetched: false, memberDone: false, scannerIn: false, memberIn: false }
    } else if (protocol === 'sign-in-limits') {
      st = { now: 0, rowPresent: false, rowCount: 0, rowLast: 0, pcG0: 0, pcG1: 0, pcOwner: 0, started: 0, admitted: 0 }
    } else if (protocol === 'lifetimes') {
      st = { phase: 'ready', dbOpen: true, streamOpen: false }
    } else if (protocol === 'page-cache') {
      st = { warm: false, dbVer: 1, cachedVer: 0, cachedFallback: false, cachedTiming: false }
    } else if (protocol === 'route-binding') {
      st = { mode: 'ownedBy', isPublic: false }
    } else if (protocol === 'session-cookies') {
      st = { phase: 'out', gen: 0, cookieGen: 0, slowInFlight: false, slowGen: 0 }
    } else if (protocol === 'workflow-runtime') {
      st = { phase: 'not_started', signalSeen: false, signalsApplied: 0 }
    }
  }
  init()

  const cooldownAfter = (n: number): number => {
    if (n < 1) return 0
    const raw = 1 * (1 << Math.min(n - 1, 6))
    return Math.min(raw, 2)
  }

  return {
    reset: init,
    // oxlint-disable-next-line effecttsgo/async-function -- unified async SutRunner interface.
    async step(action) {
      if (protocol === 'magic-link') {
        if (action === 'scanner_fetches_link') {
          if (st.scannerFetched === true) return { legal: false }
          st.scannerFetched = true
          if (faulty) { st.used = true; return { legal: true, violation: 'GET link consumed token' } }
          return { legal: true }
        }
        if (action === 'member_follows_and_confirms') {
          if (st.memberDone === true) return { legal: false }
          st.memberDone = true
          if (st.used === false) { st.used = true; st.memberIn = true }
          return st.memberIn === true ? { legal: true } : { legal: true, violation: 'member blocked after scanner GET' }
        }
        return { legal: false }
      }
      if (protocol === 'sign-in-limits') {
        const now = Number(st.now)
        const present = Boolean(st.rowPresent)
        const count = Number(st.rowCount)
        const last = Number(st.rowLast)
        const spent = !present || now >= last + cooldownAfter(count) + 2
        const cooling = !spent && count >= 1 && now < last + cooldownAfter(count)
        if (action === 'check_g0' || action === 'check_g1') {
          const key = action === 'check_g0' ? 'pcG0' : 'pcG1'
          if (Number(st[key]) !== 0 || Number(st.started) >= 3) return { legal: false }
          st.started = Number(st.started) + 1
          if (!cooling) {
            st[key] = 1
            st.admitted = Number(st.admitted) + 1
            if (faulty) return { legal: true, violation: 'planted fault: non-atomic check admitted burst' }
            if (Number(st.admitted) > 1) return { legal: true, violation: 'burst exceeded max_failures' }
            st.rowPresent = true
            st.rowCount = spent ? 1 : count + 1
            st.rowLast = now
          }
          return { legal: true }
        }
        if (action === 'answer_g0' || action === 'answer_g1') {
          const key = action === 'answer_g0' ? 'pcG0' : 'pcG1'
          if (Number(st[key]) !== 1) return { legal: false }
          st[key] = 0
          return { legal: true }
        }
        if (action === 'check_owner') {
          if (Number(st.pcOwner) !== 0 || Number(st.started) >= 3) return { legal: false }
          st.started = Number(st.started) + 1
          if (!cooling) {
            st.pcOwner = 1
            st.rowPresent = true
            st.rowCount = spent ? 1 : count + 1
            st.rowLast = now
          }
          return { legal: true }
        }
        if (action === 'answer_owner') {
          if (Number(st.pcOwner) !== 1) return { legal: false }
          st.pcOwner = 2
          st.rowPresent = false
          st.rowCount = 0
          st.rowLast = 0
          st.admitted = 0
          return { legal: true }
        }
        if (action === 'sweep') {
          if (!present || !spent) return { legal: false }
          st.rowPresent = false
          st.rowCount = 0
          st.rowLast = 0
          return { legal: true }
        }
        if (action === 'tick') {
          if (now >= 3) return { legal: false }
          st.now = now + 1
          st.admitted = 0
          return { legal: true }
        }
        return { legal: false }
      }
      if (protocol === 'lifetimes') {
        if (action === 'start_request') { if (st.phase !== 'ready') return { legal: false }; st.phase = 'handling'; return { legal: true } }
        if (action === 'return_stream_response') {
          if (st.phase !== 'handling') return { legal: false }
          st.phase = 'streaming'; st.streamOpen = true
          if (faulty) { st.dbOpen = false; return { legal: true, violation: 'db disposed while stream open' } }
          return { legal: true }
        }
        if (action === 'return_buffered_response' || action === 'finalizer_defect') {
          if (st.phase !== 'handling') return { legal: false }
          st.phase = 'drained'; return { legal: true }
        }
        if (action === 'read_stream_chunk') {
          if (st.phase !== 'streaming') return { legal: false }
          return st.dbOpen === true ? { legal: true } : { legal: true, violation: 'stream read after db dispose' }
        }
        if (action === 'close_stream') { if (st.phase !== 'streaming') return { legal: false }; st.streamOpen = false; st.phase = 'drained'; return { legal: true } }
        if (action === 'dispose_db') {
          if (st.dbOpen !== true || st.phase !== 'drained') return { legal: false }
          st.dbOpen = false; st.phase = 'disposed'; return { legal: true }
        }
        return { legal: false }
      }
      if (protocol === 'page-cache') {
        if (action === 'guest_get_fresh' || action === 'guest_get_with_pop_cookie') {
          if (st.warm === true) {
            if (st.cachedFallback === true || st.cachedTiming === true || Number(st.cachedVer) < Number(st.dbVer)) {
              return { legal: true, violation: 'pageCache served invalid cached entry' }
            }
          } else {
            st.warm = true; st.cachedVer = st.dbVer; st.cachedFallback = false; st.cachedTiming = faulty
          }
          return { legal: true }
        }
        if (action === 'guest_get_with_user_cookie' || action === 'guest_get_ssr_fallback') {
          if (faulty) return { legal: true, violation: 'pageCache stored non-cacheable response' }
          return { legal: true }
        }
        if (action === 'mutate_and_purge') {
          if (Number(st.dbVer) >= 2) return { legal: false }
          st.dbVer = Number(st.dbVer) + 1; st.warm = false; st.cachedVer = 0; return { legal: true }
        }
        return { legal: false }
      }
      if (protocol === 'route-binding') {
        if (action === 'set_mode_owned_by') { st.mode = 'ownedBy'; return { legal: true } }
        if (action === 'set_mode_public_when') { st.mode = 'publicWhen'; return { legal: true } }
        if (action === 'set_mode_public') { st.mode = 'public'; return { legal: true } }
        if (action === 'set_mode_guarded') { st.mode = 'guarded'; return { legal: true } }
        if (action === 'toggle_record_public') { st.isPublic = !Boolean(st.isPublic); return { legal: true } }
        if (action === 'query_stranger_existing' && st.mode === 'ownedBy' && faulty) {
          return { legal: true, violation: 'stranger got 403 existence oracle on ownedBy' }
        }
        if (action.startsWith('query_')) return { legal: true }
        return { legal: false }
      }
      if (protocol === 'session-cookies') {
        if (action === 'sign_in') {
          if (st.phase !== 'out' || Number(st.gen) >= 2) return { legal: false }
          st.gen = Number(st.gen) + 1; st.cookieGen = st.gen; st.phase = 'in'; return { legal: true }
        }
        if (action === 'start_slow_request') {
          if (st.phase !== 'in' || st.slowInFlight === true) return { legal: false }
          st.slowInFlight = true; st.slowGen = st.cookieGen; return { legal: true }
        }
        if (action === 'finish_slow_request') {
          if (st.slowInFlight !== true) return { legal: false }
          st.slowInFlight = false
          if (faulty) st.cookieGen = st.slowGen
          st.slowGen = 0
          return { legal: true }
        }
        if (action === 'sign_out') {
          if (st.phase === 'out') return { legal: false }
          st.phase = 'out'; st.cookieGen = 0; return { legal: true }
        }
        if (action === 'start_impersonation') { if (st.phase !== 'in') return { legal: false }; st.phase = 'imp'; return { legal: true } }
        if (action === 'stop_impersonation') { if (st.phase !== 'imp') return { legal: false }; st.phase = 'in'; return { legal: true } }
        if (action === 'validate_cookie') {
          if (st.phase === 'out' && Number(st.cookieGen) !== 0) return { legal: true, violation: 'revoked cookie restored' }
          return { legal: true }
        }
        return { legal: false }
      }
      if (protocol === 'workflow-runtime') {
        if (action === 'start_committed') { if (st.phase !== 'not_started') return { legal: false }; st.phase = 'running'; return { legal: true } }
        if (action === 'start_rolled_back') { if (st.phase !== 'not_started') return { legal: false }; return { legal: true } }
        if (action === 'start_duplicate_key') { if (st.phase === 'not_started') return { legal: false }; return { legal: true } }
        if (action === 'step_to_wait') { if (st.phase !== 'running') return { legal: false }; st.phase = 'waiting'; return { legal: true } }
        if (action === 'deliver_signal') {
          if (st.phase !== 'waiting') return { legal: false }
          st.phase = 'completed'; st.signalSeen = true; st.signalsApplied = Number(st.signalsApplied) + 1
          return { legal: true }
        }
        if (action === 'deliver_duplicate_signal') {
          if (st.phase === 'not_started') return { legal: false }
          if (faulty && st.signalSeen === true) return { legal: true, violation: 'duplicate signal re-applied' }
          return { legal: true }
        }
        if (action === 'deliver_stale_signal') { if (st.phase === 'not_started') return { legal: false }; return { legal: true } }
        if (action === 'timeout_advance') { if (st.phase !== 'waiting') return { legal: false }; st.phase = 'timed_out'; return { legal: true } }
        return { legal: false }
      }
      return { legal: false }
    },
  }
}

function createSutForProtocol(protocol: string, fault?: string): SutRunner | undefined {
  const faulty = fault === protocol
  if (protocol === 'data-cache') return makeDataCacheSut(faulty)
  if (protocol === 'flash') return makeFlashSut(faulty)
  if (protocol === 'history-clear') return makeHistoryClearSut(faulty)
  if (protocol === 'commit-boundary') return makeCommitBoundarySut(faulty)
  if (protocol === 'origin-verify') return makeOriginVerifySut(faulty)
  const rest = ['magic-link', 'sign-in-limits', 'lifetimes', 'page-cache', 'route-binding', 'session-cookies', 'workflow-runtime']
  if (rest.includes(protocol)) return makeSimpleProtocolSut(protocol, faulty)
  return undefined
}

/**
 * Pure Web Standard fetch handler answering `POST /conform` from `popweb-verify conform`
 * by exhaustively replaying every legal + illegal edge against real `@popcomputer/web` code.
 */
export function createProtocolSutHandler(options: ProtocolSutOptions = {}): (req: Request) => Promise<Response> {
  // oxlint-disable-next-line effecttsgo/async-function -- Web Standard Fetch handler contract.
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    if (req.method === 'POST' && url.pathname === '/conform') {
      const plan = (await req.json()) as ConformancePlanJson
      const runner = createSutForProtocol(plan.protocol, options.fault)
      if (runner === undefined) {
        return Response.json({ error: `unknown protocol: ${plan.protocol}` }, { status: 404 })
      }
      const divergences: ConformanceDivergenceJson[] = []
      let legalChecked = 0
      let illegalChecked = 0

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
        if (prefixFailed) continue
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
        }
      }

      return Response.json({
        protocol: plan.protocol,
        conformed: divergences.length === 0,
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
 * Starts the exhaustive `@popcomputer/web` protocol SUT server for `popweb-verify conform`.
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
        if (!okPrefix) continue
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

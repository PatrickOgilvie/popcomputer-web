/* oxlint-disable effecttsgo/async-function -- Test entrypoints and Hono/Cache API fixtures retain native Promise contracts; inner Effect programs remain composable. */
/**
 * Plan 33 WS-A regression tests in `@popcomputer/web` (R33-03 & R33-04):
 * - R33-03: Postgres `LIKE 'sign-in:%'` sweep filter, SQLite range bounds, and `maxBatches` cap
 * - R33-04: `setupWeb({ cacheQueryAllowlist })` (`BYPASS` before `trackBindings`, `MISS`/`HIT` on allowlisted params),
 *   `__pop_*` / `__Host-pop_*` ignored cookies, `routes.scheduled` error forwarding to
 *   `EffectErrorObserverService` and `POPCOMPUTER_OBSERVER.errorObserved`, and `EndpointSpec.bodyLimit`.
 */

import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { drizzle as drizzlePostgres } from 'drizzle-orm/pglite'
import { bigint, integer as pgInteger, pgTable, text as pgText } from 'drizzle-orm/pg-core'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { Effect, Layer, Schema as S } from 'effect'
import { Hono } from 'hono'
import { setupWeb } from '../src/setup.js'
import { action } from '../src/effect/action.js'
import { EffectErrorObserverService, type EffectErrorEvent } from '../src/effect/error-observer.js'
import { render } from '../src/effect/responses.js'
import { DatabaseService } from '../src/effect/services.js'
import { activeSignInLimits, SignInLimits, sweepSignInFailures, sweepSignInFailuresWithOptions } from '../src/effect/sign-in-limits.js'
import { endpoint } from '../src/endpoint.js'
import { PAGE_CACHE_HEADER, type PageCacheStore } from '../src/page-cache.js'
import { testEnv, testObserver, testRateLimiter, type TestRateLimiter } from '../src/testing.js'

class MemoryCache implements PageCacheStore {
  readonly entries = new Map<string, Response>()
  private readonly pending: Promise<void>[] = []

  async match(request: Request): Promise<Response | undefined> {
    return this.entries.get(request.url)?.clone()
  }

  put(request: Request, response: Response): Promise<void> {
    const stored = response.arrayBuffer().then((body) => {
      this.entries.set(request.url, new Response(body, response))
    })
    this.pending.push(stored)

    return stored
  }

  async settled(): Promise<void> {
    await Promise.all(this.pending)
  }
}

describe('R33-03: sweepSignInFailures Postgres LIKE filter & maxBatches', () => {
  const pgRateLimit = pgTable('rate_limit', {
    id: pgText('id').primaryKey(),
    key: pgText('key').notNull().unique(),
    count: pgInteger('count').notNull(),
    lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
  })

  const sqliteRateLimit = sqliteTable('rate_limit', {
    id: text('id').primaryKey(),
    key: text('key').notNull().unique(),
    count: integer('count').notNull(),
    lastRequest: integer('last_request').notNull(),
  })

  async function openPgSweepFixture() {
    const client = new PGlite()
    await client.waitReady
    await client.exec(`
      CREATE TABLE rate_limit (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL UNIQUE,
        count INTEGER NOT NULL,
        last_request BIGINT NOT NULL
      );
      CREATE INDEX rate_limit_key_pattern_idx ON rate_limit (key text_pattern_ops);
    `)
    const db = drizzlePostgres(client, { schema: { rateLimit: pgRateLimit } })
    const limits = activeSignInLimits(
      { limiter: 'SIGN_IN_LIMITER', table: pgRateLimit, failures: { max: 2, window: '15 minutes', cooldown: '1 minute' } },
      { SIGN_IN_LIMITER: testRateLimiter({ limit: 100 }) }
    )
    return { client, db, limits }
  }

  test('uses LIKE sign-in:% on Postgres, keeps >= / < bounds on SQLite, and caps deletion via maxBatches', async () => {
    const { client, db, limits } = await openPgSweepFixture()
    try {
      const totalSpent = 10_200
      const spentRows = Array.from({ length: totalSpent }, (_, i) => ({
        id: `spent-${i}`,
        key: `sign-in:hash-${String(i).padStart(5, '0')}`,
        count: 5,
        lastRequest: 0,
      }))
      for (let i = 0; i < spentRows.length; i += 1000) {
        await db.insert(pgRateLimit).values(spentRows.slice(i, i + 1000))
      }
      await db.insert(pgRateLimit).values([
        { id: 'keep-active', key: 'sign-in:active', count: 1, lastRequest: Date.now() },
        { id: 'keep-other', key: 'other:spent', count: 5, lastRequest: 0 },
      ])

      const pgSql: string[] = []
      const origQuery = client.query.bind(client)
      const querySpy = spyOn(client, 'query').mockImplementation(((sqlText: string, params?: unknown[]) => {
        if (typeof sqlText === 'string' && sqlText.toLowerCase().includes('delete')) {
          pgSql.push(sqlText)
        }
        return origQuery(sqlText, params)
      }) as typeof client.query)

      // Cap to 1 batch (5,000 rows)
      await Effect.runPromise(
        sweepSignInFailuresWithOptions({ maxBatches: 1 }).pipe(
          Effect.provideService(SignInLimits, limits),
          Effect.provideService(DatabaseService, db as never)
        )
      )
      querySpy.mockRestore()

      expect(pgSql).toHaveLength(1)
      expect(pgSql[0]?.toLowerCase()).toContain('"key" like')
      expect(pgSql[0]).not.toContain('"key" >=')
      expect(pgSql[0]).not.toContain('"key" <')

      const afterFirstCap = await db.select({ id: pgRateLimit.id }).from(pgRateLimit)
      // 10,200 - 5,000 + 2 kept = 5,202
      expect(afterFirstCap).toHaveLength(5_202)

      // Drain remaining 5,200 spent rows with maxBatches: 2
      await Effect.runPromise(
        sweepSignInFailuresWithOptions({ maxBatches: 2 }).pipe(
          Effect.provideService(SignInLimits, limits),
          Effect.provideService(DatabaseService, db as never)
        )
      )
      const remaining = await db.select({ id: pgRateLimit.id }).from(pgRateLimit)
      expect(remaining.map((r) => r.id).sort()).toEqual(['keep-active', 'keep-other'])
    } finally {
      await client.close()
    }

    // Verify SQLite still uses range bounds (>= and <) instead of LIKE
    const sqlite = new Database(':memory:')
    sqlite.run('CREATE TABLE rate_limit (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, count INTEGER NOT NULL, last_request INTEGER NOT NULL)')
    const sqliteDb = drizzle(sqlite, { schema: { rateLimit: sqliteRateLimit } })
    const sqliteLimits = activeSignInLimits(
      { limiter: 'SIGN_IN_LIMITER', table: sqliteRateLimit, failures: { max: 2, window: '15 minutes', cooldown: '1 minute' } },
      { SIGN_IN_LIMITER: testRateLimiter({ limit: 100 }) }
    )
    await sqliteDb.insert(sqliteRateLimit).values([
      { id: 'spent-1', key: 'sign-in:alpha', count: 5, lastRequest: 0 },
      { id: 'keep-semicolon', key: 'sign-in;after', count: 5, lastRequest: 0 },
    ])

    const sqliteSql: string[] = []
    const origPrepare = sqlite.prepare.bind(sqlite)
    const prepareSpy = spyOn(sqlite, 'prepare').mockImplementation(((sqlText: string, ...rest: unknown[]) => {
      if (typeof sqlText === 'string' && sqlText.toLowerCase().includes('delete')) {
        sqliteSql.push(sqlText)
      }
      return (origPrepare as (...args: unknown[]) => ReturnType<typeof origPrepare>)(sqlText, ...rest)
    }) as typeof sqlite.prepare)

    await Effect.runPromise(
      sweepSignInFailures.pipe(
        Effect.provideService(SignInLimits, sqliteLimits),
        Effect.provideService(DatabaseService, sqliteDb as never)
      )
    )
    prepareSpy.mockRestore()

    expect(sqliteSql).toHaveLength(1)
    expect(sqliteSql[0]?.toLowerCase()).not.toContain(' like ')
    expect(sqliteSql[0]).toContain('>=')
    expect(sqliteSql[0]).toContain('<')
    expect(sqliteDb.select().from(sqliteRateLimit).all().map((r) => r.id)).toEqual(['keep-semicolon'])
    sqlite.close()
  }, 30_000)
})

describe('R33-04: cacheQueryAllowlist, __pop_* cookies, routes.scheduled observer, EndpointSpec.bodyLimit', () => {
  let cache: MemoryCache

  beforeEach(() => {
    cache = new MemoryCache()
    Reflect.set(globalThis, 'caches', { default: cache })
  })

  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'caches')
  })

  test('setupWeb cacheQueryAllowlist bypasses disallowed query params before trackBindings and caches allowlisted params', async () => {
    type Env = {
      Bindings: {
        readonly ENVIRONMENT: string
        readonly SIGN_IN_LIMITER: TestRateLimiter
        readonly KV: { readonly get: (key: string) => Promise<string | null> }
      }
    }

    class FakeKv {
      get(_key: string): Promise<string | null> {
        return Promise.resolve('ok')
      }
    }
    const rawKv = new FakeKv()
    let renderCount = 0
    let observedSameBindingRef: boolean | undefined

    const app = new Hono<Env>()
    const { routes } = setupWeb(app, {
      version: '1.0.0',
      render: (page) => `<html>${JSON.stringify(page)}</html>`,
      cacheQueryAllowlist: ['utm_source', 'ref'],
    })

    // Probe route checks whether `c.env.KV` was wrapped by `trackBindings`
    app.use('/probe/*', async (c, next) => {
      observedSameBindingRef = Object.getOwnPropertyDescriptor(c.env, 'KV')?.value === rawKv
      await next()
    })

    routes.get(
      '/probe/landing',
      Effect.gen(function* () {
        renderCount += 1
        return yield* render('Landing', { count: renderCount })
      })
    )

    const env = {
      ENVIRONMENT: 'production',
      SIGN_IN_LIMITER: testRateLimiter(),
      KV: rawKv,
    }

    // Disallowed query param -> BYPASS immediately before trackBindings
    const disallowed = await app.request('http://localhost/probe/landing?evil=1', {}, env)
    expect(disallowed.status).toBe(200)
    expect(disallowed.headers.get(PAGE_CACHE_HEADER)).toBe('BYPASS')
    expect(observedSameBindingRef).toBe(true)
    expect(cache.entries.size).toBe(0)

    // Mixed allowlisted + disallowed -> BYPASS without trackBindings
    const mixed = await app.request('http://localhost/probe/landing?utm_source=gh&evil=1', {}, env)
    expect(mixed.headers.get(PAGE_CACHE_HEADER)).toBe('BYPASS')
    expect(observedSameBindingRef).toBe(true)
    expect(cache.entries.size).toBe(0)

    // Allowlisted query params -> trackBindings runs, MISS then HIT
    const allowedMiss = await app.request('http://localhost/probe/landing?utm_source=gh&ref=top', {}, env)
    expect(allowedMiss.headers.get(PAGE_CACHE_HEADER)).toBe('MISS')
    expect(observedSameBindingRef).toBe(false)
    await allowedMiss.text()
    await cache.settled()
    expect(cache.entries.size).toBe(1)

    const rendersBeforeHit = renderCount
    const allowedHit = await app.request('http://localhost/probe/landing?utm_source=gh&ref=top', {}, env)
    expect(allowedHit.headers.get(PAGE_CACHE_HEADER)).toBe('HIT')
    expect(renderCount).toBe(rendersBeforeHit)
  })

  test('__pop_* and __Host-pop_* cookies do not bypass the edge page cache', async () => {
    const app = new Hono<{ Bindings: { readonly ENVIRONMENT: string } }>()
    const { routes } = setupWeb(app, {
      version: '1.0.0',
      render: (page) => `<html>${JSON.stringify(page)}</html>`,
    })
    routes.get('/public', render('Public', { ok: true }))

    const env = { ENVIRONMENT: 'production' }
    const prime = await app.request('http://localhost/public', {}, env)
    expect(prime.headers.get(PAGE_CACHE_HEADER)).toBe('MISS')
    await prime.text()
    await cache.settled()

    const ignoredCookies = await app.request(
      'http://localhost/public',
      { headers: { Cookie: '__pop_stitched=1; __Host-pop_ab=variant_b; __pop_vid=visitor-9' } },
      env
    )
    expect(ignoredCookies.headers.get(PAGE_CACHE_HEADER)).toBe('HIT')

    const customAppCookie = await app.request(
      'http://localhost/public',
      { headers: { Cookie: 'cart_id=abc' } },
      env
    )
    expect(customAppCookie.headers.get(PAGE_CACHE_HEADER)).toBe('BYPASS')
  })

  test('routes.scheduled forwards errors to both EffectErrorObserverService and POPCOMPUTER_OBSERVER.errorObserved', async () => {
    const observer = testObserver()
    const effectEvents: EffectErrorEvent[] = []
    const effectObserverLayer = Layer.succeed(EffectErrorObserverService, {
      observe: (event) =>
        Effect.sync(() => {
          effectEvents.push(event)
        }),
    })

    // 1. Inside-runtime job defect
    const app = new Hono()
    const { routes } = setupWeb(app, {
      version: '1.0.0',
      render: (page) => JSON.stringify(page),
    })

    const scheduled = routes.scheduled({
      nightly: {
        cron: '0 3 * * *',
        run: () => Effect.die(new Error('nightly cron defect')),
      },
    })

    await expect(
      scheduled(
        { cron: '0 3 * * *', scheduledTime: Date.now() },
        testEnv(effectObserverLayer, { POPCOMPUTER_OBSERVER: observer })
      )
    ).rejects.toBeInstanceOf(AggregateError)

    expect(effectEvents).toHaveLength(1)
    expect(effectEvents[0]).toMatchObject({
      source: 'user',
      handling: 'unhandled',
      kind: 'defect',
      metadata: { job: 'nightly', cron: '0 3 * * *' },
    })
    expect(observer.errors()).toHaveLength(1)
    expect(observer.errors()[0]).toMatchObject({
      source: 'user',
      handling: 'unhandled',
      kind: 'defect',
      message: 'nightly cron defect',
      metadata: { job: 'nightly', cron: '0 3 * * *' },
    })

    // 2. Pre-runtime preparation failure (outside Effect runtime)
    observer.clear()
    effectEvents.length = 0

    const prepApp = new Hono()
    const prepWeb = setupWeb(prepApp, {
      version: '1.0.0',
      render: (page) => JSON.stringify(page),
    })
    const prepRoutes = prepWeb.services({
      request: () => {
        throw new Error('service prep failure')
      },
    }).routes
    const prepScheduled = prepRoutes.scheduled({
      hourly: {
        cron: '0 * * * *',
        run: () => Effect.void,
      },
    })

    let prepErr: unknown
    try {
      await prepScheduled(
        { cron: '0 * * * *', scheduledTime: Date.now() },
        testEnv(effectObserverLayer, { POPCOMPUTER_OBSERVER: observer })
      )
    } catch (error) {
      prepErr = error
    }
    expect(prepErr).toBeDefined()
    expect(String(prepErr instanceof AggregateError ? prepErr.errors[0] : prepErr)).toContain('service prep failure')

    expect(effectEvents).toHaveLength(1)
    expect(effectEvents[0]).toMatchObject({
      source: 'user',
      handling: 'unhandled',
      kind: 'defect',
      metadata: { job: 'hourly', cron: '0 * * * *' },
    })
    expect(observer.errors()).toHaveLength(1)
    expect(observer.errors()[0]).toMatchObject({
      source: 'user',
      handling: 'unhandled',
      kind: 'defect',
      message: 'service prep failure',
      metadata: { job: 'hourly', cron: '0 * * * *' },
    })
  })

  test('EndpointSpec.bodyLimit is honored by endpointAction for both raised and tightened limits', async () => {
    const app = new Hono()
    const { routes } = setupWeb(app, {
      version: '1.0.0',
      render: (page) => JSON.stringify(page),
    })

    const uploadBig = endpoint.post('/api/upload-big', {
      body: S.Struct({ payload: S.String }),
      bodyLimit: 1.5 * 1024 * 1024,
      success: S.Struct({ length: S.Number }),
    })

    const uploadTiny = endpoint.post('/api/upload-tiny', {
      body: S.Struct({ payload: S.String }),
      bodyLimit: 128,
      success: S.Struct({ length: S.Number }),
    })

    routes
      .endpoint(action(uploadBig, ({ body }) => Effect.succeed({ length: body.payload.length })))
      .endpoint(action(uploadTiny, ({ body }) => Effect.succeed({ length: body.payload.length })))

    // > 1 MiB default, < 1.5 MiB bodyLimit -> succeeds
    const largePayload = 'a'.repeat(1_200_000)
    const bigRes = await app.request('/api/upload-big', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ payload: largePayload }),
    })
    expect(bigRes.status).toBe(200)
    expect(await bigRes.json()).toEqual({ length: 1_200_000 })

    // > 128 byte bodyLimit -> rejected with 413
    const tinyRes = await app.request('/api/upload-tiny', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ payload: 'b'.repeat(256) }),
    })
    expect(tinyRes.status).toBe(413)
  })
})

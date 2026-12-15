import { describe, expect, test } from 'bun:test'
import { Effect, Layer, Redacted, Schema as S } from 'effect'
import { Hono } from 'hono'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { setupWeb } from '../../src/setup.js'
import { action, form } from '../../src/effect/action.js'
import { dbMutation, dbTransaction } from '../../src/effect/database.js'
import { defineEvents, event } from '../../src/effect/events.js'
import { EffectErrorObserverService, type EffectErrorEvent } from '../../src/effect/error-observer.js'
import type { PopcomputerObserverBinding } from '../../src/effect/observer.js'
import type { WebDeclaration } from '../../src/effect/register.js'
import { json, notFound } from '../../src/effect/responses.js'
import { requiredString, sensitive } from '../../src/effect/schema.js'
import { signedIn, testClock, testEnv, testEvents, testObserver } from '../../src/testing.js'

const auditRows = pgTable('audit_rows', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
})

type EventsTestDb = ReturnType<typeof drizzle<{ auditRows: typeof auditRows }>>

declare module '../../src/effect/register.js' {
  interface Register {
    web: WebDeclaration<{ database: EventsTestDb }>
  }
}

const ProductEvents = defineEvents({
  exportDownloaded: event(
    S.Struct({
      format: S.Literals(['csv', 'json']),
      rowCount: S.Int,
      occurredOn: S.Date,
    })
  ),
  planUpgraded: event(
    S.Struct({
      plan: S.String,
      annual: S.Boolean,
      couponCode: sensitive(S.String),
      apiToken: S.RedactedFromValue(S.String),
    })
  ),
})

describe('defineEvents() and event()', () => {
  const makeDb = async () => {
    const pg = new PGlite()
    await pg.exec('CREATE TABLE IF NOT EXISTS audit_rows (id TEXT PRIMARY KEY, label TEXT NOT NULL)')
    return drizzle(pg, { schema: { auditRows } })
  }

  test('exports WebEventJson in web.toJson().events with payload schema and sensitiveFields', () => {
    const app = new Hono()
    const web = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
      events: ProductEvents,
    })

    const manifest = web.toJson()

    expect(manifest.events).toHaveLength(2)
    expect(manifest.events?.[0]).toEqual({
      name: 'exportDownloaded',
      payload: expect.objectContaining({
        type: 'object',
        properties: expect.objectContaining({
          format: expect.any(Object),
          rowCount: expect.any(Object),
          occurredOn: expect.objectContaining({ type: 'string' }),
        }),
      }),
    })
    expect(manifest.events?.[1]).toEqual({
      name: 'planUpgraded',
      payload: expect.objectContaining({ type: 'object' }),
      sensitiveFields: ['couponCode', 'apiToken'],
    })

    const emptyApp = new Hono()
    const emptyWeb = setupWeb(emptyApp, {
      version: '1',
      render: (page) => JSON.stringify(page),
    })

    expect(emptyWeb.toJson().events).toBeUndefined()
  })

  test('tracks encoded payloads, strips sensitive/Redacted fields, captures userId/routeId, and respects Clock', async () => {
    const db = await makeDb()
    const app = new Hono<{ Bindings: { POPCOMPUTER_OBSERVER?: PopcomputerObserverBinding } }>()
    const { routes } = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
      database: () => db,
      events: ProductEvents,
    }).services({})

    routes
      .post(
        '/export',
        action(form(S.Struct({ format: S.Literals(['csv', 'json']) })), (input) =>
          Effect.gen(function* () {
            yield* ProductEvents.track.exportDownloaded({
              format: input.format,
              rowCount: 12,
              occurredOn: new Date('2031-01-15T08:30:00.000Z'),
            })
            yield* ProductEvents.track.planUpgraded({
              plan: 'scale',
              annual: true,
              couponCode: 'SECRET-COUPON',
              apiToken: Redacted.make('sk_secret_token'),
            })

            return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
          })
        ),
        { name: 'exports.create' }
      )
      .post(
        '/tx',
        action(form(S.Struct({ id: requiredString, rollback: S.Boolean })), (input) =>
          Effect.gen(function* () {
            yield* dbTransaction(
              Effect.gen(function* () {
                yield* dbMutation((tx) => tx.insert(auditRows).values({ id: input.id, label: 'row' }))
                yield* ProductEvents.track.exportDownloaded({
                  format: 'json',
                  rowCount: 1,
                  occurredOn: new Date('2031-01-15T08:30:00.000Z'),
                })
                if (input.rollback) {
                  return yield* Effect.fail({ _tag: 'AbortTx' } as never)
                }
              })
            )

            return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
          })
        ).pipe(Effect.catch(() => notFound('Row'))),
        { name: 'exports.tx' }
      )
      .scheduled({
        dailyReport: {
          cron: '0 2 * * *',
          run: () =>
            ProductEvents.track.exportDownloaded({
              format: 'csv',
              rowCount: 99,
              occurredOn: new Date('2031-01-15T08:30:00.000Z'),
            }),
        },
      })

    const observer = testObserver()
    const time = await testClock(new Date('2031-01-15T08:30:00.000Z'))

    const res = await app.request(
      '/export',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ format: 'csv' }),
      },
      testEnv(
        Layer.mergeAll(time.layer, signedIn({ id: 'user-42' })),
        { POPCOMPUTER_OBSERVER: observer },
        { database: db }
      )
    )

    expect(res.status).toBe(200)
    expect(observer.events()).toEqual([
      {
        event: 'exportDownloaded',
        payload: {
          format: 'csv',
          rowCount: 12,
          occurredOn: '2031-01-15T08:30:00.000Z',
        },
        userId: 'user-42',
        routeId: 'exports.create',
        occurredAt: '2031-01-15T08:30:00.000Z',
      },
      {
        event: 'planUpgraded',
        payload: {
          plan: 'scale',
          annual: true,
        },
        userId: 'user-42',
        routeId: 'exports.create',
        occurredAt: '2031-01-15T08:30:00.000Z',
      },
    ])

    // Transaction rollback drops tracked events; commit releases them.
    observer.clear()
    expect(observer.events()).toEqual([])

    const rolledBack = await app.request(
      '/tx',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'r1', rollback: true }),
      },
      testEnv(time.layer, { POPCOMPUTER_OBSERVER: observer }, { database: db })
    )
    expect(rolledBack.status).toBe(404)
    expect(observer.events()).toEqual([])

    const committed = await app.request(
      '/tx',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'r2', rollback: false }),
      },
      testEnv(time.layer, { POPCOMPUTER_OBSERVER: observer }, { database: db })
    )
    expect(committed.status).toBe(200)
    expect(observer.events()).toHaveLength(1)

    // Works in routes.run requiring only BindingsService, and is a no-op when POPCOMPUTER_OBSERVER is absent.
    observer.clear()
    await routes.run(
      ProductEvents.track.exportDownloaded({
        format: 'json',
        rowCount: 7,
        occurredOn: new Date('2031-01-15T08:30:00.000Z'),
      }),
      { POPCOMPUTER_OBSERVER: observer }
    )
    expect(observer.events()).toHaveLength(1)
    expect(observer.events()[0]?.routeId).toBeUndefined()
    expect(observer.events()[0]?.userId).toBeUndefined()

    const noObserverRes = await app.request(
      '/export',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ format: 'json' }),
      },
      testEnv(Layer.empty, {}, { database: db })
    )
    expect(noObserverRes.status).toBe(200)
  })

  test('testEvents() records tracked events, clears, and never breaks callers on fail()', async () => {
    const tracked = testEvents()
    const observedErrors: EffectErrorEvent[] = []
    const app = new Hono<{ Bindings: { POPCOMPUTER_OBSERVER?: PopcomputerObserverBinding } }>()
    const { routes } = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
      events: ProductEvents,
    }).services({
      app: Layer.succeed(
        EffectErrorObserverService,
        EffectErrorObserverService.of({
          observe: (e) => Effect.sync(() => void observedErrors.push(e)),
        })
      ),
    })

    routes.post(
      '/upgrade',
      action(form(S.Struct({ plan: requiredString })), (input) =>
        Effect.gen(function* () {
          yield* ProductEvents.track.planUpgraded({
            plan: input.plan,
            annual: false,
            couponCode: 'PROMO-1',
            apiToken: Redacted.make('secret-tok'),
          })

          return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
        })
      ),
      { name: 'billing.upgrade' }
    )

    const res = await app.request(
      '/upgrade',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ plan: 'team' }),
      },
      testEnv(signedIn({ id: 'u-1' }), { POPCOMPUTER_OBSERVER: tracked })
    )

    expect(res.status).toBe(200)
    expect(tracked.events()).toHaveLength(1)
    expect(tracked.tracked()).toEqual(tracked.events())
    expect(tracked.events()[0]).toEqual({
      event: 'planUpgraded',
      payload: { plan: 'team', annual: false },
      userId: 'u-1',
      occurredAt: expect.any(String),
    })

    tracked.clear()
    expect(tracked.events()).toEqual([])

    tracked.fail(new Error('Telemetry queue full'))
    const resilient = await app.request(
      '/upgrade',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ plan: 'enterprise' }),
      },
      testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: tracked })
    )

    expect(resilient.status).toBe(200)
    expect(tracked.events()).toEqual([])
    expect(observedErrors.some((e) => e.metadata?.operation === 'popcomputer.observe.event')).toBe(true)

    // Direct routes.run execution without HTTP route also works.
    tracked.clear()
    await routes.run(
      ProductEvents.track.exportDownloaded({
        format: 'csv',
        rowCount: 3,
        occurredOn: new Date('2031-02-01T00:00:00.000Z'),
      }),
      { POPCOMPUTER_OBSERVER: tracked }
    )
    expect(tracked.events()).toHaveLength(1)
  })
})

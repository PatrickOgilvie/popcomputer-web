/* oxlint-disable effecttsgo/async-function -- Test entrypoints and Hono fixtures retain native Promise contracts; inner Effect programs remain composable. */
/**
 * `POPCOMPUTER_OBSERVER.logObserved` & Effect `Logger` integration:
 * - Maps all 6 Effect log levels to normalized level + OTel severityNumber (1/5/9/13/17/21)
 * - Captures annotations (omitting `Redacted`, flattening plain objects, capping keys & sizes),
 *   log spans (`spans: [{ name, durationMs }]`), and `Cause.pretty` (`attributes.cause`)
 * - Attaches active request context (`routeId`, `routePath`, `method`, `requestId`, `userId`)
 * - Preserves existing console / custom loggers (`mergeWithExisting: true`) without duplicating
 * - Works automatically across HTTP routes, route layers, background(), routes.run,
 *   routes.scheduled, routes.queue, and routes.workflow / stepWorkflow
 * - Dispatches via ExecutionContext.waitUntil and isolates sync/async errors & recursion
 * - Returns Layer.empty / undefined with zero overhead when `logObserved` is unbound
 */

import { describe, expect, test } from 'bun:test'
import { Cause, Context, Duration, Effect, Layer, Logger, Redacted, References, Schema as S } from 'effect'
import { Hono, type ExecutionContext } from 'hono'
import {
  setupWeb,
  type PopcomputerLogLevel,
  type PopcomputerLogObservedEvent,
  type PopcomputerObserverBinding,
} from '../../src/index.js'
import {
  action,
  background,
  guard,
  implementWorkflow,
  json,
  queue,
  state,
  workflowSpec,
  type PopcomputerLogLevel as EffectEntryLogLevel,
  type PopcomputerLogObservedEvent as EffectEntryLogObservedEvent,
  type PopcomputerObserverBinding as EffectEntryObserverBinding,
} from '../../src/effect/index.js'
import { ObservedDefenseHolder, type ObservedWebRequestContext } from '../../src/effect/error-observer.js'
import { createObserverLogger, observerLoggerLayer } from '../../src/effect/observer-logger.js'
import { AuthUserService, type AuthUser } from '../../src/effect/services.js'
import { signedIn, testBatch, testClock, testEnv, testObserver } from '../../src/testing.js'

type ObserverEnv = {
  Bindings: {
    POPCOMPUTER_OBSERVER?: PopcomputerObserverBinding
  }
}

describe('POPCOMPUTER_OBSERVER.logObserved and observerLoggerLayer', () => {
  test('re-exports log observer types identically from root and effect entrypoints', () => {
    const level: PopcomputerLogLevel = 'warn'
    const effectLevel: EffectEntryLogLevel = level
    const event: PopcomputerLogObservedEvent = {
      level: effectLevel,
      severityNumber: 13,
      message: 'typed',
      occurredAt: '2031-01-01T00:00:00.000Z',
    }
    const effectEvent: EffectEntryLogObservedEvent = event
    const binding: PopcomputerObserverBinding = {
      formCommitted: async () => {},
      mailSent: async () => {},
      aiCompleted: async () => {},
      logObserved: async () => {},
    }
    const effectBinding: EffectEntryObserverBinding = binding

    expect(effectEvent.level).toBe('warn')
    expect(typeof effectBinding.logObserved).toBe('function')
  })

  test('returns Layer.empty and undefined with zero overhead when POPCOMPUTER_OBSERVER.logObserved is unbound', async () => {
    const legacyObserver: PopcomputerObserverBinding = {
      formCommitted: async () => {},
      mailSent: async () => {},
      aiCompleted: async () => {},
    }

    expect(createObserverLogger(undefined)).toBeUndefined()
    expect(createObserverLogger({})).toBeUndefined()
    expect(createObserverLogger({ POPCOMPUTER_OBSERVER: legacyObserver })).toBeUndefined()
    expect(observerLoggerLayer(undefined)).toBe(Layer.empty)
    expect(observerLoggerLayer({})).toBe(Layer.empty)
    expect(observerLoggerLayer({ POPCOMPUTER_OBSERVER: legacyObserver })).toBe(Layer.empty)

    const app = new Hono<ObserverEnv>()
    const { routes } = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
    }).services({})

    let loggerCountWithoutObserver = -1
    let hadDefaultLogger = false
    let hadTracerLogger = false

    routes.get(
      '/plain',
      action(
        Effect.gen(function* () {
          const loggers = yield* Logger.CurrentLoggers
          loggerCountWithoutObserver = loggers.size
          hadDefaultLogger = loggers.has(Logger.defaultLogger)
          hadTracerLogger = loggers.has(Logger.tracerLogger)
          yield* Effect.logInfo('running outside popcomputer').pipe(
            Effect.annotateLogs({ area: 'plain', secret: Redacted.make('top-secret') }),
            Effect.withLogSpan('plain-span')
          )
          return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
        })
      ),
      { name: 'plain.show' }
    )

    // Without POPCOMPUTER_OBSERVER at all
    const res1 = await app.request('/plain', { headers: { accept: 'application/json' } }, testEnv(Layer.empty, {}))
    expect(res1.status).toBe(200)
    expect(loggerCountWithoutObserver).toBe(2)
    expect(hadDefaultLogger).toBe(true)
    expect(hadTracerLogger).toBe(true)

    // With legacy observer lacking logObserved
    const res2 = await app.request(
      '/plain',
      { headers: { accept: 'application/json' } },
      testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: legacyObserver })
    )
    expect(res2.status).toBe(200)
    expect(loggerCountWithoutObserver).toBe(2)
  })

  test('maps all 6 Effect log levels to normalized level + OTel severityNumber and captures annotations, spans, cause, and request context', async () => {
    const app = new Hono<ObserverEnv>()
    const { routes } = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
    }).services({})

    let defaultPreserved = false
    let tracerPreserved = false

    routes.post(
      '/checkout',
      action(
        Effect.gen(function* () {
          const loggers = yield* Logger.CurrentLoggers
          defaultPreserved = loggers.has(Logger.defaultLogger)
          tracerPreserved = loggers.has(Logger.tracerLogger)

          yield* Effect.withLogSpan('checkout')(
            Effect.gen(function* () {
              yield* Effect.sleep(Duration.millis(25))
              yield* Effect.withLogSpan('charge')(
                Effect.gen(function* () {
                  yield* Effect.sleep(Duration.millis(10))

                  yield* Effect.logTrace('trace detail')
                  yield* Effect.logDebug('debug detail')
                  yield* Effect.logInfo('order accepted').pipe(
                    Effect.annotateLogs({
                      orderId: 'ord_42',
                      amount: 1999,
                      express: true,
                      coupon: null,
                      apiKey: Redacted.make('sk_live_never_leak'),
                      customer: {
                        plan: 'pro',
                        secretNote: Redacted.make('nested_secret_never_leak'),
                      },
                    })
                  )
                  yield* Effect.logWarning('inventory low', { sku: 'hat-1', token: Redacted.make('msg_secret') })
                  yield* Effect.logError('payment gateway failed', Cause.fail(new Error('card declined'))).pipe(
                    Effect.annotateLogs({ gateway: 'stripe' })
                  )
                  yield* Effect.logFatal('ledger corrupted')
                })
              )
            })
          ).pipe(Effect.provideService(References.MinimumLogLevel, 'Trace'))

          return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
        })
      ),
      { name: 'orders.checkout' }
    )

    const observer = testObserver()
    const time = await testClock(new Date('2031-06-01T12:00:00.000Z'))

    // Preserve default logger presence check while avoiding noisy test stdout by inspecting before silencing in next test
    const res = await time.settle(
      app.request(
        '/checkout',
        {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'x-request-id': 'req-checkout-99',
          },
        },
        testEnv(
          Layer.mergeAll(time.layer, signedIn({ id: 'usr-42' })),
          { POPCOMPUTER_OBSERVER: observer }
        )
      )
    )

    expect(res.status).toBe(200)
    expect(defaultPreserved).toBe(true)
    expect(tracerPreserved).toBe(true)

    const logs = observer.logs()
    expect(logs).toHaveLength(6)

    // Verify all 6 levels & exact OTel severityNumbers
    expect(logs.map((entry) => [entry.level, entry.severityNumber])).toEqual([
      ['trace', 1],
      ['debug', 5],
      ['info', 9],
      ['warn', 13],
      ['error', 17],
      ['fatal', 21],
    ])

    // Verify Info log with annotations, Redacted omission, flattened object, spans, and request context
    const infoLog = logs[2]
    expect(infoLog).toEqual({
      level: 'info',
      severityNumber: 9,
      message: 'order accepted',
      attributes: {
        orderId: 'ord_42',
        amount: 1999,
        express: true,
        coupon: null,
        'customer.plan': 'pro',
      },
      spans: [
        { name: 'charge', durationMs: 10 },
        { name: 'checkout', durationMs: 35 },
      ],
      routeId: 'orders.checkout',
      routePath: '/checkout',
      method: 'POST',
      requestId: 'req-checkout-99',
      userId: 'usr-42',
      occurredAt: '2031-06-01T12:00:00.035Z',
    })

    // Ensure Redacted values never appear anywhere in serialized output
    const serialized = JSON.stringify(logs)
    expect(serialized).not.toContain('sk_live_never_leak')
    expect(serialized).not.toContain('nested_secret_never_leak')
    expect(serialized).not.toContain('msg_secret')
    expect(infoLog?.attributes).not.toHaveProperty('apiKey')
    expect(infoLog?.attributes).not.toHaveProperty('customer.secretNote')

    // Verify Warning log omitted Redacted inside message object
    expect(logs[3]?.message).toBe('inventory low {"sku":"hat-1"}')

    // Verify Error log captured Cause.pretty in attributes.cause
    expect(logs[4]?.level).toBe('error')
    expect(logs[4]?.severityNumber).toBe(17)
    expect(logs[4]?.message).toBe('payment gateway failed')
    expect(logs[4]?.attributes?.gateway).toBe('stripe')
    expect(String(logs[4]?.attributes?.cause)).toContain('card declined')

    // Verify testObserver.clear() clears logs too
    observer.clear()
    expect(observer.logs()).toEqual([])
  })

  test('captures routeId, routePath, method, requestId, and userId even when only logObserved is bound (without requestCompleted)', async () => {
    const captured: PopcomputerLogObservedEvent[] = []
    const logsOnlyObserver: PopcomputerObserverBinding = {
      formCommitted: async () => {},
      mailSent: async () => {},
      aiCompleted: async () => {},
      logObserved: async (event) => {
        captured.push(event)
      },
    }

    const app = new Hono<ObserverEnv>()
    const { routes } = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
    }).services({})

    const guardLayer = guard(
      Effect.gen(function* () {
        yield* Effect.logInfo('guard passed')
      })
    )

    routes
      .provide(guardLayer)
      .get(
        '/items/{id}',
        action(
          Effect.gen(function* () {
            yield* Effect.logInfo('loaded item')
            yield* background('item.audit', Effect.logInfo('audited item'))
            return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
          })
        ),
        { name: 'items.show' }
      )

    const silentLogger = Logger.make<unknown, void>(() => undefined)
    const res = await app.request(
      '/items/123',
      { headers: { accept: 'application/json', 'x-request-id': 'req-only-log-1' } },
      testEnv(
        Layer.mergeAll(Logger.layer([silentLogger]), signedIn({ id: 'usr-only' })),
        { POPCOMPUTER_OBSERVER: logsOnlyObserver }
      )
    )

    expect(res.status).toBe(200)
    expect(captured.map((entry) => entry.message)).toEqual([
      'guard passed',
      'loaded item',
      'audited item',
    ])
    for (const entry of captured) {
      expect(entry.routeId).toBe('items.show')
      expect(entry.routePath).toBe('/items/{id}')
      expect(entry.method).toBe('GET')
      expect(entry.requestId).toBe('req-only-log-1')
      expect(entry.userId).toBe('usr-only')
    }
  })

  test('preserves custom loggers from routes.provide and testEnv without duplicating observer delivery', async () => {
    const customCaptured: string[] = []
    const customLogger = Logger.make<unknown, void>(({ message }) => {
      customCaptured.push(Array.isArray(message) ? message.map(String).join(' ') : String(message))
    })

    const app = new Hono<ObserverEnv>()
    const { routes } = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
    }).services({})

    routes
      .provide(Logger.layer([customLogger]))
      .get(
        '/custom-route-logger',
        action(
          Effect.gen(function* () {
            yield* Effect.logInfo('from route logger')
            return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
          })
        ),
        { name: 'custom.route' }
      )

    const observer = testObserver()
    const res1 = await app.request(
      '/custom-route-logger',
      { headers: { accept: 'application/json' } },
      testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: observer })
    )
    expect(res1.status).toBe(200)
    expect(customCaptured).toEqual(['from route logger'])
    expect(observer.logs().map((e) => e.message)).toEqual(['from route logger'])

    // Now test overriding via testEnv(Logger.layer([...]))
    const testCaptured: string[] = []
    const testLogger = Logger.make<unknown, void>(({ message }) => {
      testCaptured.push(Array.isArray(message) ? message.map(String).join(' ') : String(message))
    })
    observer.clear()

    const res2 = await app.request(
      '/custom-route-logger',
      { headers: { accept: 'application/json' } },
      testEnv(Logger.layer([testLogger]), { POPCOMPUTER_OBSERVER: observer })
    )
    expect(res2.status).toBe(200)
    expect(testCaptured).toEqual(['from route logger'])
    expect(observer.logs().map((e) => e.message)).toEqual(['from route logger'])
  })

  test('sanitizes circular objects, deep nesting, caps keys and value lengths, handles non-finite numbers and cause-only logs', async () => {
    const observer = testObserver()
    const silentLogger = Logger.make<unknown, void>(() => undefined)

    const circular: Record<string, unknown> = { label: 'loop' }
    circular.self = circular

    const manyAnnotations: Record<string, unknown> = {}
    for (let i = 0; i < 50; i += 1) {
      manyAnnotations[`k${String(i).padStart(2, '0')}`] = `v${i}`
    }

    const defense: ObservedWebRequestContext = {
      defenseRoute: {
        routeId: 'standalone.route',
        routePath: '/standalone',
        answers: 'json',
        visitors: 'signed-in',
      },
    }
    const authUser = {
      user: { id: 'standalone-user' },
      session: { id: 's1', userId: 'standalone-user' },
    } as unknown as AuthUser

    const program = Effect.gen(function* () {
      yield* Effect.logInfo('edge cases', Redacted.make('inline-secret')).pipe(
        Effect.annotateLogs({
          requestId: 'req-from-annotation',
          circular,
          deep: { l1: { l2: { l3: { l4: 'deep-value', secret: Redacted.make('deep-secret') } } } },
          longText: 'a'.repeat(900),
          notANumber: Number.NaN,
          infinite: Number.POSITIVE_INFINITY,
          big: 9007199254740993n,
          when: new Date('2032-01-02T03:04:05.000Z'),
          err: new Error('inner failure'),
          arr: ['ok', Redacted.make('array-secret')],
          file: new File(['secret-file-body'], 'report.txt', { type: 'text/plain' }),
        })
      )

      yield* Effect.logError('capped annotations', Cause.fail(new Error('must keep cause'))).pipe(
        Effect.annotateLogs(manyAnnotations)
      )

      yield* Effect.logError(Cause.die(new Error('cause-only error')))
    }).pipe(
      Effect.provideService(ObservedDefenseHolder, defense),
      Effect.provideService(AuthUserService, authUser),
      Effect.provide(
        Layer.provideMerge(
          observerLoggerLayer({ POPCOMPUTER_OBSERVER: observer }),
          Logger.layer([silentLogger])
        )
      )
    )

    await Effect.runPromise(program)

    const logs = observer.logs()
    expect(logs).toHaveLength(3)

    const first = logs[0]
    expect(first?.routeId).toBe('standalone.route')
    expect(first?.routePath).toBe('/standalone')
    expect(first?.userId).toBe('standalone-user')
    expect(first?.requestId).toBe('req-from-annotation')
    expect(first?.message).toBe('edge cases [REDACTED]')
    expect(first?.attributes?.['circular.label']).toBe('loop')
    expect(first?.attributes?.['circular.self']).toBe('[Circular]')
    expect(first?.attributes?.['deep.l1.l2.l3']).toBe('{"l4":"deep-value"}')
    expect(String(first?.attributes?.longText).length).toBe(512)
    expect(first?.attributes?.notANumber).toBeNull()
    expect(first?.attributes?.infinite).toBeNull()
    expect(first?.attributes?.big).toBe('9007199254740993')
    expect(first?.attributes?.when).toBe('2032-01-02T03:04:05.000Z')
    expect(first?.attributes?.err).toBe('Error: inner failure')
    expect(first?.attributes?.arr).toBe('["ok",null]')
    expect(String(first?.attributes?.file)).toContain('report.txt')

    const serialized = JSON.stringify(logs)
    expect(serialized).not.toContain('inline-secret')
    expect(serialized).not.toContain('deep-secret')
    expect(serialized).not.toContain('array-secret')
    expect(serialized).not.toContain('secret-file-body')

    // Second log: 32 annotation keys max + reserved cause key
    const second = logs[1]
    const secondAttrKeys = Object.keys(second?.attributes ?? {})
    expect(secondAttrKeys.filter((k) => k !== 'cause')).toHaveLength(32)
    expect(String(second?.attributes?.cause)).toContain('must keep cause')

    // Third log: cause-only derives message from Cause.pretty
    const third = logs[2]
    expect(third?.message).toContain('cause-only error')
    expect(String(third?.attributes?.cause)).toContain('cause-only error')
  })

  test('works automatically across routes.run, routes.scheduled, routes.queue, and routes.workflow without synthetic GET method', async () => {
    const app = new Hono<ObserverEnv>()
    const { routes } = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
    }).services({})

    const jobsQueue = queue('JOBS', S.Struct({ id: S.String }))

    const SampleFlow = workflowSpec('sample-log-flow', {
      initial: 'start',
      states: {
        start: state.action({
          label: 'Start',
          data: S.Struct({ item: S.String }),
          next: 'done',
        }),
        done: state.terminal({
          label: 'Done',
          data: S.Struct({ item: S.String }),
        }),
      },
    })

    const implemented = implementWorkflow(SampleFlow, {
      start: (data) =>
        Effect.gen(function* () {
          yield* Effect.logInfo('workflow step running').pipe(Effect.annotateLogs({ item: data.item }))
          return { item: data.item }
        }),
    })

    routes.workflow(implemented)

    const scheduledCallback = routes.scheduled((event) =>
      Effect.logInfo('callback cron tick').pipe(Effect.annotateLogs({ cron: event.cron }))
    )

    const scheduledNamed = routes.scheduled({
      nightly: {
        cron: '0 2 * * *',
        run: () => Effect.logWarning('named cron tick'),
      },
    })

    const queueHandler = routes.queue(jobsQueue, (body) =>
      Effect.logInfo('queue job handled').pipe(Effect.annotateLogs({ jobId: body.id }))
    )

    const stepWorkflow = routes.workflowHandler()

    const observer = testObserver()
    const silentLogger = Logger.make<unknown, void>(() => undefined)
    const env = () => testEnv(Logger.layer([silentLogger]), { POPCOMPUTER_OBSERVER: observer })

    // 1. routes.run
    await routes.run(Effect.logInfo('direct run log'), env())

    // 2. routes.scheduled (callback)
    await scheduledCallback({ cron: '*/5 * * * *', scheduledTime: 1000 }, env())

    // 3. routes.scheduled (named)
    await scheduledNamed({ cron: '0 2 * * *', scheduledTime: 2000 }, env())

    // 4. routes.queue
    const batch = testBatch([{ id: 'job-7' }])
    await queueHandler(batch, env())
    expect(batch.acked()).toHaveLength(1)

    // 5. stepWorkflow
    const stepResult = await stepWorkflow(
      {
        workflow: 'sample-log-flow',
        instanceId: 'inst-1',
        stateTag: 'start',
        kind: 'action',
        stateJson: { item: 'widget' },
      },
      env()
    )
    expect(stepResult.outcome).toBe('transition')

    const logs = observer.logs()
    expect(logs.map((entry) => [entry.level, entry.message])).toEqual([
      ['info', 'direct run log'],
      ['info', 'callback cron tick'],
      ['warn', 'named cron tick'],
      ['info', 'queue job handled'],
      ['info', 'workflow step running'],
    ])

    // Non-HTTP jobs must NOT stamp synthetic GET method or /__popweb/run path
    for (const entry of logs) {
      expect(entry.method).toBeUndefined()
      expect(entry.routePath).toBeUndefined()
    }
    expect(logs[1]?.attributes?.cron).toBe('*/5 * * * *')
    expect(logs[3]?.attributes?.jobId).toBe('job-7')
    expect(logs[4]?.attributes?.item).toBe('widget')
  })

  test('schedules async logObserved via ExecutionContext.waitUntil and isolates sync throws, async rejections, and re-entrancy', async () => {
    const app = new Hono<ObserverEnv>()
    const { routes } = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
    }).services({})

    routes.get(
      '/log-test',
      action(
        Effect.gen(function* () {
          yield* Effect.logInfo('hello async observer')
          return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
        })
      ),
      { name: 'log.test' }
    )

    const silentLogger = Logger.make<unknown, void>(() => undefined)

    // 1. Async logObserved is tracked by waitUntil in Cloudflare Workers AND drained in tests
    const waited: Promise<unknown>[] = []
    let settled = false
    const asyncEvents: PopcomputerLogObservedEvent[] = []
    const delayedObserver: PopcomputerObserverBinding = {
      formCommitted: async () => {},
      mailSent: async () => {},
      aiCompleted: async () => {},
      logObserved: (event) =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            asyncEvents.push(event)
            settled = true
            resolve()
          }, 15)
        }),
    }

    const fakeExecutionCtx: ExecutionContext = {
      waitUntil: (promise) => {
        waited.push(promise)
      },
      passThroughOnException: () => {},
      props: {},
    }

    const res1 = await app.fetch(
      new Request('http://localhost/log-test', { headers: { accept: 'application/json' } }),
      testEnv(Logger.layer([silentLogger]), { POPCOMPUTER_OBSERVER: delayedObserver }),
      fakeExecutionCtx
    )
    expect(res1.status).toBe(200)
    expect(waited.length).toBeGreaterThan(0)
    await Promise.all(waited)
    expect(settled).toBe(true)
    expect(asyncEvents).toHaveLength(1)
    expect(asyncEvents[0]?.message).toBe('hello async observer')

    // Non-Worker environment (app.request without ExecutionContext) drains before returning
    settled = false
    asyncEvents.length = 0
    const res2 = await app.request(
      '/log-test',
      { headers: { accept: 'application/json' } },
      testEnv(Logger.layer([silentLogger]), { POPCOMPUTER_OBSERVER: delayedObserver })
    )
    expect(res2.status).toBe(200)
    expect(settled).toBe(true)
    expect(asyncEvents).toHaveLength(1)

    // 2. Failing testObserver (async rejection) never fails request or emits Background work failed errors
    const failingObserver = testObserver()
    failingObserver.fail(new Error('log sink offline'))
    const res3 = await app.request(
      '/log-test',
      { headers: { accept: 'application/json' } },
      testEnv(Logger.layer([silentLogger]), { POPCOMPUTER_OBSERVER: failingObserver })
    )
    expect(res3.status).toBe(200)
    expect(failingObserver.errors()).toEqual([])

    // 3. Synchronous throw + synchronous re-entrancy inside logObserved are isolated with zero recursion
    let calls = 0
    const reentrantObserver: PopcomputerObserverBinding = {
      formCommitted: async () => {},
      mailSent: async () => {},
      aiCompleted: async () => {},
      logObserved: () => {
        calls += 1
        Effect.runSync(
          Effect.logInfo('nested reentrant log').pipe(
            Effect.provide(
              Layer.provideMerge(
                observerLoggerLayer({ POPCOMPUTER_OBSERVER: reentrantObserver }),
                Logger.layer([silentLogger])
              )
            )
          )
        )
        throw new Error('sync throw inside logObserved')
      },
    }

    const res4 = await app.request(
      '/log-test',
      { headers: { accept: 'application/json' } },
      testEnv(Logger.layer([silentLogger]), { POPCOMPUTER_OBSERVER: reentrantObserver })
    )
    expect(res4.status).toBe(200)
    expect(calls).toBe(1)

    // Keep Context import used check clean: verify Context.empty() unaffected
    expect(Context.isContext(Context.empty())).toBe(true)
  })
})

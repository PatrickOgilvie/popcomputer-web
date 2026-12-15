/**
 * Sensitive field redaction and post-commit `POPCOMPUTER_OBSERVER` hooks:
 * - `sensitive(schema)` never mutates shared singletons like `S.String`
 * - `sensitive` propagates across wrappers and `password(...)` / `currentPassword`
 * - `formCommitted` fires strictly after commit and `settlingPurges` succeed
 * - Failed / rolled-back / invalid / unauthorized / unpurged actions emit zero events
 * - `mailSent` and `aiCompleted` defer via `afterCommit` and await when no ExecutionContext
 * - Observer failures are logged and never fail the response, mail send, or AI task
 */

import { describe, expect, test } from 'bun:test'
import { Effect, Layer, Logger, Schema as S, SchemaIssue, SchemaTransformation } from 'effect'
import { Hono } from 'hono'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { setupWeb } from '../../src/setup.js'
import { action, form } from '../../src/effect/action.js'
import { type AiBinding, defineAi, task } from '../../src/effect/ai.js'
import { RequireAuthLayer } from '../../src/effect/auth.js'
import { authorize, BindingsService, type BindingsType } from '../../src/effect/services.js'
import { dbMutation, dbTransaction } from '../../src/effect/database.js'
import { background } from '../../src/effect/background.js'
import { EffectErrorObserverService, reportEffectError, type EffectErrorEvent } from '../../src/effect/error-observer.js'
import { DatabaseConstraintViolation, HttpError } from '../../src/effect/errors.js'
import { defineMail, mail } from '../../src/effect/mail.js'
import type { PopcomputerErrorObservedEvent, PopcomputerObserverBinding } from '../../src/effect/observer.js'
import type { WebDeclaration } from '../../src/effect/register.js'
import { forbidden, invalid, json, notFound, redirect, redirectNow, render } from '../../src/effect/responses.js'
import {
  purgeCache,
  recordCacheTag,
  ResponseCachePurgeError,
  ResponseCacheService,
  type ResponseCacheClient,
} from '../../src/effect/response-cache.js'
import {
  confirmed,
  currentPassword,
  excludeIf,
  filled,
  isSensitiveSchema,
  nullable,
  nullableUpload,
  password,
  requiredString,
  sensitive,
  sensitiveFieldNamesOf,
  stripSensitiveFields,
  upload,
} from '../../src/effect/schema.js'
import { signedIn, testAi, testClock, testEnv, testMailbox, testObserver, type TestMailbox } from '../../src/testing.js'

const notes = pgTable('notes', {
  id: text('id').primaryKey(),
  body: text('body').notNull(),
})

type TestDatabase = ReturnType<typeof drizzle<{ notes: typeof notes }>>

declare module '../../src/effect/register.js' {
  interface Register {
    web: WebDeclaration<{ database: TestDatabase }>
  }
}

const ObserverMail = defineMail(
  { binding: 'EMAIL', from: 'EMAIL_FROM' },
  {
    reset: mail(S.Struct({ email: S.String, token: sensitive(S.String) }), ({ email }) => ({
      subject: 'Reset link',
      text: `Reset for ${email}`,
    })),
  }
)

const ObserverAi = defineAi(
  { binding: 'AI', model: 'AI_MODEL' },
  {
    classify: task(
      { takes: S.Struct({ promptText: S.String, apiSecret: sensitive(S.String) }), gives: S.Struct({ label: S.String }) },
      ({ promptText }) => promptText
    ),
  }
)

describe('sensitive() and stripSensitiveFields()', () => {
  test('never mutates shared S.String singleton and propagates across wrappers', () => {
    const apiKey = sensitive(S.String)
    const wrappedNullable = nullable(apiKey)
    const wrappedFilled = filled(apiKey, 'default')
    const wrappedExcluded = excludeIf(apiKey, (value) => value === '')
    const wrappedOptional = S.optional(apiKey)
    const wrappedNullOr = S.NullOr(apiKey)
    const wrappedUndefinedOr = S.UndefinedOr(apiKey)
    const wrappedChecked = apiKey.check(S.isMinLength(3))
    const wrappedAnnotated = apiKey.annotate({ description: 'secret key' })

    expect(isSensitiveSchema(S.String)).toBe(false)
    expect(isSensitiveSchema(requiredString)).toBe(false)
    expect(isSensitiveSchema(apiKey)).toBe(true)
    expect(isSensitiveSchema(wrappedNullable)).toBe(true)
    expect(isSensitiveSchema(wrappedFilled)).toBe(true)
    expect(isSensitiveSchema(wrappedExcluded)).toBe(true)
    expect(isSensitiveSchema(wrappedOptional)).toBe(true)
    expect(isSensitiveSchema(wrappedNullOr)).toBe(true)
    expect(isSensitiveSchema(wrappedUndefinedOr)).toBe(true)
    expect(isSensitiveSchema(wrappedChecked)).toBe(true)
    expect(isSensitiveSchema(wrappedAnnotated)).toBe(true)

    expect(isSensitiveSchema(password())).toBe(true)
    expect(isSensitiveSchema(password({ symbols: true }))).toBe(true)
    expect(isSensitiveSchema(currentPassword)).toBe(true)
    expect(isSensitiveSchema(nullable(password()))).toBe(true)
  })

  test('collects nested paths and strips sensitive fields across structs, arrays, and unions without mutation', () => {
    const FormSchema = S.Struct({
      name: requiredString,
      password: password(),
      confirm: requiredString,
      credentials: S.Struct({
        publicId: S.String,
        token: sensitive(S.String),
      }),
      keys: S.Array(S.Struct({ label: S.String, secret: sensitive(S.String) })),
      mode: S.Union([
        S.Struct({ kind: S.Literal('oauth'), clientSecret: sensitive(S.String), clientId: S.String }),
        S.Struct({ kind: S.Literal('none') }),
      ]),
    })

    expect(sensitiveFieldNamesOf(FormSchema)).toEqual([
      'password',
      'credentials.token',
      'keys.secret',
      'mode.clientSecret',
    ])

    const original = {
      name: 'Ada',
      password: 'hunter2-very-long',
      confirm: 'hunter2-very-long',
      credentials: { publicId: 'pub_1', token: 'tok_secret' },
      keys: [{ label: 'primary', secret: 'sk_live_1' }],
      mode: { kind: 'oauth', clientId: 'cid_1', clientSecret: 'cs_1' },
    }

    const stripped = stripSensitiveFields(FormSchema, original)

    expect(stripped).toEqual({
      name: 'Ada',
      confirm: 'hunter2-very-long',
      credentials: { publicId: 'pub_1' },
      keys: [{ label: 'primary' }],
      mode: { kind: 'oauth', clientId: 'cid_1' },
    })
    // Original object untouched.
    expect(original.password).toBe('hunter2-very-long')
    expect(original.credentials.token).toBe('tok_secret')
    expect(original.keys[0]?.secret).toBe('sk_live_1')
  })

  test('strips sensitive scalar members inside mixed unions and arrays of unions', () => {
    const UnionSchema = S.Struct({
      label: S.String,
      token: S.Union([sensitive(S.String), S.Literal('')]),
      items: S.Array(S.Union([sensitive(S.String), S.Int])),
    })

    expect(sensitiveFieldNamesOf(UnionSchema)).toEqual(['token', 'items'])

    const stripped = stripSensitiveFields(UnionSchema, {
      label: 'keep',
      token: 'secret-token-value',
      items: ['secret-item', 42],
    })

    expect(stripped).toEqual({
      label: 'keep',
      items: [42],
    })

    // Literal('') non-sensitive branch is preserved when token === ''.
    expect(
      stripSensitiveFields(UnionSchema, {
        label: 'keep',
        token: '',
        items: [42],
      })
    ).toEqual({
      label: 'keep',
      token: '',
      items: [42],
    })
  })

  test('handles S.Array(S.NullOr/UndefinedOr(sensitive(...))), nested arrays, tuples, and S.decodeTo/encodeTo on S.Struct', () => {
    const ArrayNullableSensitive = S.Array(S.NullOr(sensitive(S.String)))
    const ArrayUndefinedSensitive = S.Array(S.UndefinedOr(sensitive(S.String)))
    const NestedSensitive = S.Array(S.Array(S.NullOr(sensitive(S.String))))

    expect(isSensitiveSchema(ArrayNullableSensitive)).toBe(true)
    expect(isSensitiveSchema(ArrayUndefinedSensitive)).toBe(true)
    expect(isSensitiveSchema(NestedSensitive)).toBe(true)

    const ArraysSchema = S.Struct({
      label: S.String,
      tokens: ArrayNullableSensitive,
      optionalTokens: ArrayUndefinedSensitive,
      matrix: NestedSensitive,
      pair: S.Tuple([S.String, sensitive(S.String)]),
    })

    expect(sensitiveFieldNamesOf(ArraysSchema)).toEqual(['tokens', 'optionalTokens', 'matrix', 'pair'])
    expect(
      stripSensitiveFields(ArraysSchema, {
        label: 'visible',
        tokens: ['sec-1', null],
        optionalTokens: ['sec-2', undefined],
        matrix: [['sec-3']],
        pair: ['public-tag', 'secret-tag'],
      })
    ).toEqual({
      label: 'visible',
      pair: ['public-tag'],
    })

    const RawStruct = S.Struct({ k: sensitive(S.String), ok: S.String })
    const DecodedStruct = RawStruct.pipe(
      S.decodeTo(
        S.Struct({ renamed: S.String, ok: S.String }),
        SchemaTransformation.transform({
          decode: (raw) => ({ renamed: raw.k, ok: raw.ok }),
          encode: (decoded) => ({ k: decoded.renamed, ok: decoded.ok }),
        })
      )
    )
    const EncodedStruct = S.Struct({ renamed: S.String, ok: S.String }).pipe(
      S.encodeTo(
        RawStruct,
        SchemaTransformation.transform({
          decode: (raw) => ({ renamed: raw.k, ok: raw.ok }),
          encode: (decoded) => ({ k: decoded.renamed, ok: decoded.ok }),
        })
      )
    )

    expect(sensitiveFieldNamesOf(DecodedStruct)).toEqual(['k'])
    expect(sensitiveFieldNamesOf(EncodedStruct)).toEqual(['k'])
    expect(stripSensitiveFields(DecodedStruct, { k: 'secret-k', ok: 'visible-ok' })).toEqual({ ok: 'visible-ok' })
    expect(stripSensitiveFields(EncodedStruct, { k: 'secret-k', ok: 'visible-ok' })).toEqual({ ok: 'visible-ok' })
  })
})

describe('POPCOMPUTER_OBSERVER runtime hooks', () => {
  async function makeDb() {
    const pg = new PGlite()
    await pg.exec('CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)')
    return drizzle(pg, { schema: { notes } })
  }

  function createApp(options: {
    db?: Awaited<ReturnType<typeof makeDb>>
    observedErrors?: EffectErrorEvent[]
  } = {}) {
    type Database = Awaited<ReturnType<typeof makeDb>>
    type Bindings = {
      EMAIL?: TestMailbox
      EMAIL_FROM?: string
      AI?: AiBinding
      AI_MODEL?: string
      POPCOMPUTER_OBSERVER?: PopcomputerObserverBinding
    }

    const app = new Hono<{ Bindings: Bindings }>()
    const web = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
      database: () => options.db as Database,
      mail: ObserverMail,
      ai: ObserverAi,
    })

    const { routes } = web.services({
      app: Layer.succeed(
        EffectErrorObserverService,
        EffectErrorObserverService.of({
          observe: (event) => Effect.sync(() => void options.observedErrors?.push(event)),
        })
      ),
    })

    const RegisterSchema = S.Struct({
      name: requiredString,
      email: requiredString,
      password: password(),
      current: currentPassword,
    })

    routes
      .post(
        '/register',
        action(form(RegisterSchema), (input) =>
          Effect.gen(function* () {
            yield* ObserverMail.send.reset(input.email, { email: input.email, token: 'reset-secret-token' })
            const classified = yield* ObserverAi.run.classify({ promptText: input.name, apiSecret: 'ai-key-secret' })
            return yield* json(S.Struct({ label: S.String }), classified)
          })
        ),
        { name: 'auth.register' }
      )
      .post(
        '/tx-commit',
        action(form(S.Struct({ id: requiredString, body: requiredString, failAfter: S.optional(S.Boolean) })), (input) =>
          Effect.gen(function* () {
            yield* dbTransaction(
              Effect.gen(function* () {
                yield* dbMutation((db) => db.insert(notes).values({ id: input.id, body: input.body }))
                yield* ObserverMail.send.reset('tx@example.com', { email: 'tx@example.com', token: 'tx-secret' })
                yield* ObserverAi.run.classify({ promptText: input.body, apiSecret: 'tx-ai-secret' })
                if (input.failAfter) {
                  return yield* Effect.fail({ _tag: 'Boom' } as never)
                }
              })
            )
            return yield* redirect('/done')
          })
        ).pipe(Effect.catch(() => notFound('Note'))),
        { name: 'notes.tx' }
      )
      .post(
        '/invalid-domain',
        action(form(S.Struct({ name: requiredString })), () =>
          invalid({ name: 'Already taken' })
        ),
        { name: 'notes.invalid' }
      )
      .post(
        '/not-found',
        action(form(S.Struct({ name: requiredString })), () => notFound('Note')),
        { name: 'notes.missing' }
      )
      .post(
        '/render-error',
        action(form(S.Struct({ name: requiredString })), () =>
          render('ErrorPage', {}, { status: 422 })
        ),
        { name: 'notes.renderError' }
      )
      .post(
        '/purge-guarded',
        action(form(S.Struct({ name: requiredString })), () =>
          Effect.gen(function* () {
            yield* purgeCache(recordCacheTag('notes', '1'))
            return new Response('ok')
          })
        ),
        { name: 'notes.purge' }
      )
      .post(
        '/decode-to',
        action(
          form(
            S.Struct({ k: sensitive(requiredString), ok: requiredString }).pipe(
              S.decodeTo(
                S.Struct({ renamed: S.String, ok: S.String }),
                SchemaTransformation.transform({
                  decode: (raw) => ({ renamed: raw.k, ok: raw.ok }),
                  encode: (decoded) => ({ k: decoded.renamed, ok: decoded.ok }),
                })
              )
            )
          ),
          (input) => json(S.Struct({ renamed: S.String, ok: S.String }), input)
        ),
        { name: 'notes.decodeTo' }
      )
      .provide(RequireAuthLayer)
      .post(
        '/protected',
        action(form(S.Struct({ name: requiredString })), () =>
          Effect.gen(function* () {
            yield* authorize()
            return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
          })
        ),
        { name: 'notes.protected' }
      )

    return { app }
  }

  test('emits formCommitted (stripped), mailSent (stripped), and aiCompleted (stripped) on commit using Clock time', async () => {
    const db = await makeDb()
    const observer = testObserver()
    const mailbox = testMailbox()
    const fakeAi = testAi().answer('classify', { label: 'onboarding' })
    const time = await testClock(new Date('2030-05-01T12:00:00.000Z'))
    const { app } = createApp({ db })

    const res = await app.request(
      '/register',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Ada',
          email: 'ada@example.com',
          password: 'very-secret-password',
          current: 'old-secret-password',
        }),
      },
      testEnv(
        Layer.mergeAll(time.layer),
        {
          EMAIL: mailbox,
          EMAIL_FROM: 'noreply@example.com',
          AI: fakeAi,
          AI_MODEL: 'llama-test',
          POPCOMPUTER_OBSERVER: observer,
        },
        { database: db }
      )
    )

    expect(res.status).toBe(200)
    expect(observer.forms()).toEqual([
      {
        routeId: 'auth.register',
        path: '/register',
        method: 'post',
        payload: { name: 'Ada', email: 'ada@example.com' },
        occurredAt: '2030-05-01T12:00:00.000Z',
      },
    ])
    expect(observer.emails()).toEqual([
      {
        kind: 'reset',
        to: 'ada@example.com',
        input: { email: 'ada@example.com' },
        subject: 'Reset link',
        occurredAt: '2030-05-01T12:00:00.000Z',
      },
    ])
    expect(observer.aiCalls()).toEqual([
      {
        task: 'classify',
        model: 'llama-test',
        input: { promptText: 'Ada' },
        output: { label: 'onboarding' },
        occurredAt: '2030-05-01T12:00:00.000Z',
      },
    ])

    observer.clear()
    const decodeRes = await app.request(
      '/decode-to',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ k: 'top-secret-k', ok: 'safe-value' }),
      },
      testEnv(time.layer, { POPCOMPUTER_OBSERVER: observer }, { database: db })
    )
    expect(decodeRes.status).toBe(200)
    expect(observer.forms()).toEqual([
      {
        routeId: 'notes.decodeTo',
        path: '/decode-to',
        method: 'post',
        payload: { ok: 'safe-value' },
        occurredAt: '2030-05-01T12:00:00.000Z',
      },
    ])
  })

  test('emits zero events on 422 validation, invalid(), 401/403, 404, 422 render, rolled-back tx, and failed purge', async () => {
    const db = await makeDb()
    const observer = testObserver()
    const mailbox = testMailbox()
    const fakeAi = testAi().answer('classify', { label: 'tx' })
    const { app } = createApp({ db })

    const baseEnv = () =>
      testEnv(
        Layer.empty,
        {
          EMAIL: mailbox,
          EMAIL_FROM: 'noreply@example.com',
          AI: fakeAi,
          AI_MODEL: 'llama-test',
          POPCOMPUTER_OBSERVER: observer,
        },
        { database: db }
      )

    // 1. Validation error (empty name)
    const r1 = await app.request(
      '/register',
      { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ name: '', email: 'a@b.com', password: 'short', current: 'x' }) },
      baseEnv()
    )
    expect(r1.status).toBe(422)

    // 2. Domain invalid()
    const r2 = await app.request(
      '/invalid-domain',
      { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ name: 'Ada' }) },
      baseEnv()
    )
    expect(r2.status).toBe(422)

    // 3. 404 notFound()
    const r3 = await app.request(
      '/not-found',
      { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ name: 'Ada' }) },
      baseEnv()
    )
    expect(r3.status).toBe(404)

    // 4. 422 render(..., { status: 422 })
    const r4 = await app.request(
      '/render-error',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada' }) },
      baseEnv()
    )
    expect(r4.status).toBe(422)

    // 5. Auth guard 401
    const r5 = await app.request(
      '/protected',
      { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ name: 'Ada' }) },
      baseEnv()
    )
    expect(r5.status).toBe(401)

    // 6. Rolled-back dbTransaction
    const r6 = await app.request(
      '/tx-commit',
      { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ id: 'n1', body: 'rollback', failAfter: true }) },
      baseEnv()
    )
    expect(r6.status).toBe(404)

    expect(observer.forms()).toEqual([])
    expect(observer.emails()).toEqual([])
    expect(observer.aiCalls()).toEqual([])

    // 7. Failed settlingPurges emits zero formCommitted
    const failingCacheClient: ResponseCacheClient = {
      isAvailable: true,
      purge: (input) => Effect.fail(new ResponseCachePurgeError({ input, cause: new Error('Cache down') })),
    }
    const r7 = await app.request(
      '/purge-guarded',
      { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ name: 'Ada' }) },
      testEnv(
        Layer.mergeAll(signedIn({ id: 'u1' }), Layer.succeed(ResponseCacheService, failingCacheClient)),
        { POPCOMPUTER_OBSERVER: observer },
        { database: db }
      )
    )
    expect(r7.status).toBe(500)
    expect(observer.forms()).toEqual([])

    // 8. Committed dbTransaction releases deferred mailSent, aiCompleted, and formCommitted
    const r8 = await app.request(
      '/tx-commit',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'n2', body: 'committed', failAfter: false }) },
      baseEnv()
    )
    expect(r8.status).toBe(303)
    expect(observer.forms()).toHaveLength(1)
    expect(observer.emails()).toHaveLength(1)
    expect(observer.aiCalls()).toHaveLength(1)
  })

  test('awaits mailSent inside mail.sender(bindings) and catches observer failures without breaking caller', async () => {
    const observedErrors: EffectErrorEvent[] = []
    const observer = testObserver()
    const mailbox = testMailbox()
    const { app } = createApp({ observedErrors })

    // Direct mail.sender(bindings) without ExecutionContextService still awaits observer call.
    await ObserverMail.sender({ EMAIL: mailbox, EMAIL_FROM: 'noreply@example.com', POPCOMPUTER_OBSERVER: observer }).reset(
      'direct@example.com',
      { email: 'direct@example.com', token: 'secret-tok' }
    )
    expect(observer.emails()).toEqual([
      {
        kind: 'reset',
        to: 'direct@example.com',
        input: { email: 'direct@example.com' },
        subject: 'Reset link',
        occurredAt: expect.any(String),
      },
    ])

    // Failing observer never fails HTTP response, mail send, or AI task.
    observer.fail(new Error('Observer RPC down'))
    const fakeAi = testAi().answer('classify', { label: 'resilient' })

    const res = await app.request(
      '/register',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Grace',
          email: 'grace@example.com',
          password: 'very-secret-password',
          current: 'old-secret-password',
        }),
      },
      testEnv(
        Layer.empty,
        {
          EMAIL: mailbox,
          EMAIL_FROM: 'noreply@example.com',
          AI: fakeAi,
          AI_MODEL: 'llama-test',
          POPCOMPUTER_OBSERVER: observer,
        }
      )
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ label: 'resilient' })
    expect(observedErrors.length).toBeGreaterThanOrEqual(3)

    // Also works silently with zero observer binding.
    const silentRes = await app.request(
      '/register',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Ada',
          email: 'ada@example.com',
          password: 'very-secret-password',
          current: 'old-secret-password',
        }),
      },
      testEnv(Layer.empty, {
        EMAIL: mailbox,
        EMAIL_FROM: 'noreply@example.com',
        AI: fakeAi,
        AI_MODEL: 'llama-test',
      })
    )
    expect(silentRes.status).toBe(200)
  })
})

describe('sensitive values inside records, rest signatures and Redacted fields', () => {
  const Accounts = S.Record(S.String, S.Struct({ login: S.String, password: password() }))
  const NestedForm = S.Struct({
    name: requiredString,
    accounts: Accounts,
    apiKey: S.RedactedFromValue(S.String),
    extra: S.StructWithRest(S.Struct({ label: S.String }), [S.Record(S.TemplateLiteral(['token_', S.String]), sensitive(S.String))]),
  })

  test('sensitiveFieldNamesOf follows record values and rest signatures, and counts Redacted fields', () => {
    expect(isSensitiveSchema(S.RedactedFromValue(S.String))).toBe(true)
    expect(isSensitiveSchema(S.Redacted(S.String))).toBe(true)
    expect(isSensitiveSchema(S.NullOr(S.RedactedFromValue(S.String)))).toBe(true)
    expect(sensitiveFieldNamesOf(NestedForm)).toEqual(['accounts.*.password', 'apiKey', 'extra.*'])
    expect(sensitiveFieldNamesOf(S.Record(S.String, sensitive(S.String)))).toEqual(['*'])
  })

  test('stripSensitiveFields drops record values, rest values and Redacted fields', () => {
    expect(
      stripSensitiveFields(NestedForm, {
        name: 'Ada',
        accounts: { work: { login: 'ada', password: 'record-secret-password' } },
        apiKey: 'redacted-secret',
        extra: { label: 'kept', token_a: 'rest-secret' },
      })
    ).toEqual({
      name: 'Ada',
      accounts: { work: { login: 'ada' } },
      extra: { label: 'kept' },
    })
    expect(stripSensitiveFields(S.Record(S.String, sensitive(S.String)), { a: 'x', b: 'y' })).toEqual({})
  })

  test('formCommitted and aiCompleted never carry them', async () => {
    const ExtractAi = defineAi(
      { binding: 'AI', model: 'AI_MODEL' },
      {
        extract: task(
          {
            takes: S.Struct({ text: S.String }),
            gives: S.Struct({ summary: S.String, token: sensitive(S.String), keys: S.Record(S.String, sensitive(S.String)) }),
          },
          ({ text }) => text
        ),
      }
    )
    const app = new Hono<{ Bindings: { AI?: AiBinding; AI_MODEL?: string; POPCOMPUTER_OBSERVER?: PopcomputerObserverBinding } }>()
    const { routes } = setupWeb(app, { version: '1', render: (page) => JSON.stringify(page), ai: ExtractAi }).services({})

    routes.post(
      '/nested',
      action(form(NestedForm), (input) =>
        Effect.gen(function* () {
          yield* ExtractAi.run.extract({ text: input.name })

          return yield* redirect('/done')
        })
      ),
      { name: 'nested.create' }
    )

    const observer = testObserver()
    const res = await app.request(
      '/nested',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Ada',
          accounts: { work: { login: 'ada', password: 'record-secret-password' } },
          apiKey: 'redacted-secret',
          extra: { label: 'kept', token_a: 'rest-secret' },
        }),
      },
      testEnv(Layer.empty, {
        AI: testAi().answer('extract', { summary: 'A note', token: 'output-secret', keys: { a: 'output-key-secret' } }),
        AI_MODEL: 'llama-test',
        POPCOMPUTER_OBSERVER: observer,
      })
    )

    expect(res.status).toBe(303)
    expect(observer.forms().map((event) => event.payload)).toEqual([
      { name: 'Ada', accounts: { work: { login: 'ada' } }, extra: { label: 'kept' } },
    ])
    expect(observer.aiCalls().map((event) => event.output)).toEqual([{ summary: 'A note', keys: {} }])
  })
})

describe('which requests formCommitted sees, and what it is given', () => {
  type Named = { readonly name: string }
  const OneWay = S.Struct({ name: requiredString }).pipe(
    S.decodeTo(
      S.Struct({ name: S.String }),
      SchemaTransformation.transformEffect<Named, Named>({
        decode: (raw) => Effect.succeed(raw),
        encode: () => Effect.die(new Error('This form is never encoded.')),
      })
    )
  )
  const OneWayThrowing = S.Struct({ name: requiredString }).pipe(
    S.decodeTo(
      S.Struct({ name: S.String }),
      SchemaTransformation.transform<Named, Named>({
        decode: (raw) => raw,
        encode: () => {
          throw new Error('This form is never encoded.')
        },
      })
    )
  )
  const OneWayFailing = S.Struct({ name: requiredString }).pipe(
    S.decodeTo(
      S.Struct({ name: S.String }),
      SchemaTransformation.transformEffect({
        decode: (raw) => Effect.succeed(raw),
        encode: (value) => Effect.fail(new SchemaIssue.Forbidden({ message: 'one way' }, value)),
      })
    )
  )

  function createFormsApp() {
    type Bindings = { POPCOMPUTER_OBSERVER?: PopcomputerObserverBinding }
    const app = new Hono<{ Bindings: Bindings }>()
    const { routes } = setupWeb(app, { version: '1', render: (page) => JSON.stringify(page) }).services({})
    const leave = redirectNow('/elsewhere')

    routes
      .get(
        '/search',
        action(form(S.Struct({ q: requiredString })), (input) => json(S.Struct({ q: S.String }), input)),
        { name: 'search' }
      )
      .post(
        '/leave',
        action(form(S.Struct({ name: requiredString })), () =>
          Effect.gen(function* () {
            yield* leave

            return yield* redirect('/done')
          })
        ),
        { name: 'leave' }
      )
      .post('/one-way', action(form(OneWay), () => redirect('/done')), { name: 'oneWay' })
      .post('/one-way-failing', action(form(OneWayFailing), () => redirect('/done')), { name: 'oneWayFailing' })
      .post('/one-way-throwing', action(form(OneWayThrowing), () => redirect('/done')), { name: 'oneWayThrowing' })
      .post('/upload', action(form(S.Struct({ title: requiredString, cover: upload() })), () => redirect('/done')), { name: 'upload' })
      .post(
        '/uploads',
        action(form(S.Struct({ title: requiredString, cover: upload(), extra: nullableUpload() })), () => redirect('/done')),
        { name: 'uploads' }
      )

    return app
  }

  /** An observer that keeps each event as it was handed over, not as JSON. */
  function rawObserver() {
    const forms: Array<Parameters<PopcomputerObserverBinding['formCommitted']>[0]> = []
    const observer: PopcomputerObserverBinding = {
      formCommitted: async (event) => {
        forms.push(event)
      },
      mailSent: async () => {},
      aiCompleted: async () => {},
    }

    return { observer, forms }
  }

  const postJson = (body: unknown) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

  test('a GET form and a redirectNow emit nothing', async () => {
    const app = createFormsApp()
    const observer = testObserver()
    const env = () => testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: observer })

    const search = await app.request('/search?q=shoes', { headers: { accept: 'application/json' } }, env())
    const leave = await app.request('/leave', postJson({ name: 'Ada' }), env())

    expect(search.status).toBe(200)
    expect(leave.status).toBe(303)
    expect(leave.headers.get('location')).toBe('/elsewhere')
    expect(observer.forms()).toEqual([])
  })

  test('a form its schema cannot encode answers as it would without an observer', async () => {
    const app = createFormsApp()
    const { observer, forms } = rawObserver()

    for (const path of ['/one-way', '/one-way-failing', '/one-way-throwing']) {
      const without = await app.request(path, postJson({ name: 'Ada' }), testEnv(Layer.empty, {}))
      const observed = await app.request(path, postJson({ name: 'Ada' }), testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: observer }))

      expect([path, without.status, observed.status]).toEqual([path, 303, 303])
    }

    expect(forms.map((event) => event.payload)).toEqual([{ name: 'Ada' }, { name: 'Ada' }, { name: 'Ada' }])
  })

  test('an upload is emitted as its name, type and size, never its contents', async () => {
    const app = createFormsApp()
    const { observer, forms } = rawObserver()
    const contents = 'the-secret-contents-of-the-file'
    const send = (path: string, extra: boolean) => {
      const body = new FormData()

      body.set('title', 'CV')
      body.set('cover', new File([contents], 'cv.txt', { type: 'text/plain' }))
      if (extra) body.set('extra', new File([contents], 'notes.txt', { type: 'text/plain' }))

      return app.request(path, { method: 'POST', body }, testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: observer }))
    }

    const one = await send('/upload', false)
    const two = await send('/uploads', true)
    const sent = JSON.stringify(forms)
    // The runtime's own spelling of the type a decoded file keeps: Bun adds a charset.
    const type = new File([], 'x', { type: 'text/plain' }).type
    const cover = { name: 'cv.txt', type, size: contents.length }

    expect([one.status, two.status]).toEqual([303, 303])
    expect(sent).not.toContain(contents)
    expect(sent).not.toContain(Buffer.from(contents).toString('base64'))
    expect(forms.map((event) => event.payload)).toEqual([
      { title: 'CV', cover },
      { title: 'CV', cover, extra: { name: 'notes.txt', type, size: contents.length } },
    ])
  })
})

describe('POPCOMPUTER_OBSERVER.errorObserved bridge', () => {
  class UserDomainFailure extends S.TaggedError<UserDomainFailure>()('UserDomainFailure', {
    message: S.String,
  }) {}

  test('forwards defects, 5xx, database/service/config errors, background failures, and reportEffectError while skipping routine 4xx', async () => {
    const app = new Hono<{ Bindings: { POPCOMPUTER_OBSERVER?: PopcomputerObserverBinding } }>()
    const { routes } = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
    }).services({})

    routes
      .post('/validate', action(form(S.Struct({ name: requiredString })), () => json(S.Struct({ ok: S.Boolean }), { ok: true })), {
        name: 'err.validate',
      })
      .get('/not-found', action(notFound('Project')), { name: 'err.notFound' })
      .get('/forbidden', action(forbidden('Nope')), { name: 'err.forbidden' })
      .get('/rate-limited', action(Effect.fail(new HttpError({ status: 429, message: 'Slow down' }))), { name: 'err.rateLimit' })
      .get('/protected', action(Effect.gen(function* () {
        yield* authorize()
        return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
      })), { name: 'err.protected' })
      .get('/defect', action(Effect.sync((): Response => {
        const err = new Error('unexpected crash')
        err.stack = `Error: unexpected crash\n${'at fn (src/app.ts:1:1)\n'.repeat(600)}`
        throw err
      })), { name: 'err.defect' })
      .get('/server-error', action(Effect.fail(new HttpError({ status: 503, message: 'Upstream down' }))), { name: 'err.503' })
      .get('/db-conflict', action(Effect.fail(new DatabaseConstraintViolation({
        operation: 'mutation',
        constraint: 'unique',
        columns: ['slug'],
        constraintName: 'projects_slug_unique',
        cause: new Error('duplicate key'),
      }))), { name: 'err.dbConflict' })
      .get('/reported', action(Effect.gen(function* () {
        yield* reportEffectError(new UserDomainFailure({ message: 'fallback triggered' }), {
          metadata: {
            area: 'billing',
            apiKey: 'secret-value-123',
            token: 'tok_live_abc',
            longNote: 'x'.repeat(800),
            attempt: 2,
          },
        })
        return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
      })), { name: 'err.reported' })
      .get('/bg-fail', action(Effect.gen(function* () {
        yield* background('sync.fail', Effect.die(new Error('background exploded')))
        return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
      })), { name: 'err.bgFail' })

    const observer = testObserver()
    const time = await testClock(new Date('2031-03-01T10:00:00.000Z'))
    const env = () => testEnv(Layer.mergeAll(time.layer, signedIn({ id: 'usr-9' })), { POPCOMPUTER_OBSERVER: observer })

    // Routine 4xx client responses must be skipped.
    expect((await app.request('/validate', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ name: '' }) }, env())).status).toBe(422)
    expect((await app.request('/not-found', { headers: { accept: 'application/json' } }, env())).status).toBe(404)
    expect((await app.request('/forbidden', { headers: { accept: 'application/json' } }, env())).status).toBe(403)
    expect((await app.request('/rate-limited', { headers: { accept: 'application/json' } }, env())).status).toBe(429)
    expect((await app.request('/protected', { headers: { accept: 'application/json' } }, testEnv(time.layer, { POPCOMPUTER_OBSERVER: observer }))).status).toBe(401)
    expect(observer.errors()).toEqual([])

    // Defect -> forwarded with bounded stack <= 8192 bytes, userId, routePath, method.
    expect((await app.request('/defect', { headers: { accept: 'application/json' } }, env())).status).toBe(500)
    expect(observer.errors()).toHaveLength(1)
    const defectEvent = observer.errors()[0]
    expect(defectEvent).toMatchObject({
      source: 'framework',
      handling: 'unhandled',
      kind: 'defect',
      name: 'Error',
      message: 'unexpected crash',
      httpStatus: 500,
      routePath: '/defect',
      method: 'GET',
      userId: 'usr-9',
      occurredAt: '2031-03-01T10:00:00.000Z',
    })
    expect(new TextEncoder().encode(defectEvent?.stack ?? '').byteLength).toBeLessThanOrEqual(8192)

    observer.clear()
    expect(observer.errors()).toEqual([])

    // 503 HttpError & 409 DatabaseConstraintViolation (category: 'database') -> forwarded.
    expect((await app.request('/server-error', { headers: { accept: 'application/json' } }, env())).status).toBe(503)
    expect((await app.request('/db-conflict', { headers: { accept: 'application/json' } }, env())).status).toBe(409)
    expect(observer.errors()).toHaveLength(2)
    expect(observer.errors()[0]?.httpStatus).toBe(503)
    expect(observer.errors()[1]?.category).toBe('database')
    expect(observer.errors()[1]?.httpStatus).toBe(409)

    observer.clear()

    // reportEffectError (source: 'user') -> forwarded with sanitized metadata.
    expect((await app.request('/reported', { headers: { accept: 'application/json' } }, env())).status).toBe(200)
    expect(observer.errors()).toHaveLength(1)
    expect(observer.errors()[0]).toMatchObject({
      source: 'user',
      handling: 'handled',
      kind: 'failure',
      name: 'UserDomainFailure',
      tag: 'UserDomainFailure',
      routeId: 'err.reported',
      userId: 'usr-9',
      metadata: {
        area: 'billing',
        apiKey: '[REDACTED]',
        token: '[REDACTED]',
        attempt: 2,
      },
    })
    expect(String(observer.errors()[0]?.metadata?.longNote).length).toBeLessThanOrEqual(512)

    observer.clear()

    // Background failure -> forwarded via observeOrLog.
    expect((await app.request('/bg-fail', { headers: { accept: 'application/json' } }, env())).status).toBe(200)
    expect(observer.errors()).toHaveLength(1)
    expect(observer.errors()[0]).toMatchObject({
      source: 'framework',
      handling: 'unhandled',
      kind: 'defect',
      message: 'background exploded',
      metadata: { operation: 'sync.fail' },
    })
  })

  test('guards against recursion and logs via Effect.logError when errorObserved fails', async () => {
    const app = new Hono<{ Bindings: { POPCOMPUTER_OBSERVER?: PopcomputerObserverBinding } }>()
    const { routes } = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
    }).services({})

    routes.get(
      '/boom',
      action(Effect.sync((): Response => {
        throw new Error('primary failure')
      })),
      { name: 'err.boom' }
    )

    const loggedErrors: string[] = []
    const loggedWarnings: string[] = []
    const testLogger = Logger.make(({ logLevel, message }) => {
      if (logLevel === 'Error') loggedErrors.push(String(message))
      if (logLevel === 'Warn') loggedWarnings.push(String(message))
    })

    let calls = 0
    const recursiveObserver: PopcomputerObserverBinding = {
      formCommitted: async () => {},
      mailSent: async () => {},
      aiCompleted: async () => {},
      errorObserved: async (_event: PopcomputerErrorObservedEvent) => {
        calls += 1
        // Attempt synchronous re-entry inside errorObserved: must not recurse even with BindingsService present.
        Effect.runSync(
          reportEffectError(new Error('re-entrant failure')).pipe(
            Effect.provideService(BindingsService, { POPCOMPUTER_OBSERVER: recursiveObserver } as unknown as BindingsType)
          )
        )
        throw new Error('observer sink failed')
      },
    }

    const res = await app.request(
      '/boom',
      { headers: { accept: 'application/json' } },
      testEnv(Logger.layer([testLogger]), { POPCOMPUTER_OBSERVER: recursiveObserver })
    )

    expect(res.status).toBe(500)
    // Primary failure calls errorObserved once; synchronous re-entry inside errorObserved is blocked,
    // and its thrown failure logs directly via Effect.logError without re-invoking errorObserved.
    expect(calls).toBe(1)
    expect(loggedErrors.some((msg) => msg.includes('Popcomputer observer errorObserved failed'))).toBe(true)
    expect(loggedWarnings).toEqual([])
  })
})

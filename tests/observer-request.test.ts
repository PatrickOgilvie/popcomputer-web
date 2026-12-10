import { describe, expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { betterAuth } from 'better-auth'
import { memoryAdapter } from 'better-auth/adapters/memory'
import { emailOTP, magicLink, twoFactor } from 'better-auth/plugins'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { Context, Effect, Layer, Schema as S } from 'effect'
import { Hono } from 'hono'
import {
  setupWeb,
  type PopcomputerForeignRecordEvent,
  type PopcomputerObserverBinding,
  type PopcomputerRequestObservedEvent,
} from '../src/index.js'
import { action, form } from '../src/effect/action.js'
import { betterAuthCall, betterAuthHandler, betterAuthRedirect, betterAuthSession } from '../src/auth.js'
import { RequireAuthLayer, RequireGuestLayer } from '../src/effect/auth.js'
import { bound, routeBinding } from '../src/effect/binding.js'
import { EffectErrorObserverService, type EffectErrorEvent } from '../src/effect/error-observer.js'
import { HttpError } from '../src/effect/errors.js'
import { guard } from '../src/effect/guard.js'
import { forbidden, invalid, json, notFound, redirect, render } from '../src/effect/responses.js'
import { authorize } from '../src/effect/services.js'
import { currentPassword, email, requiredString } from '../src/schema.js'
import { tableSchema } from '../src/schema.js'
import { signedIn, testBrowser, testClock, testEnv, testObserver, testRateLimiter } from '../src/testing.js'

const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
  image: text('image'),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date(0)),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull().$defaultFn(() => new Date(0)),
})

const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  userId: text('user_id').notNull().references(() => users.id),
})

const items = sqliteTable('items', {
  id: integer('id').primaryKey(),
  title: text('title').notNull(),
})

const orgs = sqliteTable('orgs', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
})

const rateLimit = sqliteTable('rate_limit', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  lastRequest: integer('last_request').notNull(),
})

const schema = { users, projects, items, orgs, rateLimit }

class CurrentOrgMember extends Context.Service<CurrentOrgMember, { readonly orgId: string }>()(
  'tests/observer-request/CurrentOrgMember'
) {}

function createDb(queries: string[] = []) {
  const sqlite = new Database(':memory:')
  sqlite.run('CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, email_verified INTEGER NOT NULL DEFAULT 0, image TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)')
  sqlite.run('CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, user_id TEXT NOT NULL)')
  sqlite.run('CREATE TABLE items (id INTEGER PRIMARY KEY, title TEXT NOT NULL)')
  sqlite.run('CREATE TABLE orgs (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL)')
  sqlite.run('CREATE TABLE rate_limit (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, count INTEGER NOT NULL, last_request INTEGER NOT NULL)')

  sqlite.run("INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES ('ada', 'Ada', 'ada@example.com', 1, 0, 0), ('bob', 'Bob', 'bob@example.com', 1, 0, 0), ('admin', 'Admin', 'admin@example.com', 1, 0, 0)")
  sqlite.run("INSERT INTO projects (id, name, user_id) VALUES ('ada-1', 'Ada Rocket', 'ada'), ('bob-1', 'Bob Secret', 'bob')")
  sqlite.run("INSERT INTO items (id, title) VALUES (1, 'Widget')")
  sqlite.run("INSERT INTO orgs (id, owner_id) VALUES ('acme', 'ada')")

  return drizzle(sqlite, {
    schema,
    logger: {
      logQuery: (query) => {
        queries.push(query)
      },
    },
  })
}

async function createAuth() {
  const auth = betterAuth({
    database: memoryAdapter({ user: [], session: [], account: [], verification: [], rateLimit: [], twoFactor: [] }),
    baseURL: 'http://localhost',
    secret: 'observer-request-test-secret-with-enough-entropy-012345',
    emailAndPassword: {
      enabled: true,
      sendResetPassword: async () => {},
    },
    rateLimit: { enabled: false },
    logger: { disabled: true },
    plugins: [
      twoFactor({ skipVerificationOnEnable: true }),
      magicLink({ sendMagicLink: async () => {} }),
      emailOTP({ sendVerificationOTP: async () => {} }),
    ],
  })

  await auth.api.signUpEmail({
    body: { name: 'Ada', email: 'ada@example.com', password: 'correct horse battery' },
  })

  return auth
}

type TestBindings = {
  SIGN_IN_LIMITER?: ReturnType<typeof testRateLimiter>
  POPCOMPUTER_OBSERVER?: PopcomputerObserverBinding
}

function createApp(options: {
  queries?: string[]
  auth?: Awaited<ReturnType<typeof createAuth>>
  signInLimits?: { readonly max?: number }
  errorObserver?: (event: EffectErrorEvent) => void
} = {}) {
  const db = createDb(options.queries)
  const app = new Hono<{ Bindings: TestBindings }>()

  const web = setupWeb(app, {
    version: '1',
    render: (page) => JSON.stringify(page),
    database: () => db,
    schema,
    bindings: {
      project: routeBinding(projects, { ownedBy: 'userId' }),
      item: routeBinding(items, { public: true }),
      org: routeBinding(orgs, { guarded: true }),
    },
    ...(options.auth !== undefined && {
      auth: {
        client: () => options.auth!,
        session: betterAuthSession(tableSchema(schema.users)),
        signInPath: '/login',
        homePath: '/dashboard',
        ...(options.signInLimits !== undefined && {
          signInLimits: {
            limiter: 'SIGN_IN_LIMITER',
            table: rateLimit,
            failures: { max: options.signInLimits.max ?? 2, window: '15 minutes', cooldown: '1 minute' },
          },
        }),
      },
    }),
  })

  const baseLayer = options.errorObserver !== undefined
    ? Layer.succeed(EffectErrorObserverService, {
        observe: (event) => Effect.sync(() => options.errorObserver?.(event)),
      })
    : Layer.empty

  const { routes } = web.services({ app: baseLayer })

  const requireOrgMember = guard(
    CurrentOrgMember,
    Effect.gen(function* () {
      const auth = yield* authorize()
      const org = yield* Effect.map(
        bound('org'),
        S.decodeUnknownSync(S.Struct({ id: S.String, ownerId: S.String }))
      )

      if (org.ownerId !== auth.user.id) return yield* forbidden('Not an org member.')

      return CurrentOrgMember.of({ orgId: org.id })
    })
  )

  let itemHandlerRan = false

  routes
    .get('/', action(render('Home', { ok: true })), { name: 'home' })
    .get('/projects/{project}', action(Effect.flatMap(bound('project'), (project) => json(project))), { name: 'projects.show' })
    .get(
      '/items/{item}',
      action(
        Effect.gen(function* () {
          itemHandlerRan = true
          const item = yield* bound('item')

          return yield* json(item)
        })
      ),
      { name: 'items.show' }
    )
    .post('/items', action(json({ created: true })), { name: 'items.create' })
    .get('/page-missing', action(notFound('page')), { name: 'page.missing' })
    .post(
      '/invites/accept',
      action(
        form(S.Struct({ token: requiredString })),
        () => notFound('Invite')
      ),
      { name: 'invites.accept' }
    )
    .post(
      '/redeem',
      action(
        form(S.Struct({ code: requiredString, note: S.optional(S.String) })),
        (input) => invalid({ code: `Unknown gift code: ${input.code}` })
      ),
      { name: 'giftcards.redeem' }
    )
    .post(
      '/small-upload',
      action(form(S.Struct({ payload: requiredString }), { bodyLimit: 32 }), () => json({ ok: true })),
      { name: 'upload.small' }
    )
    .post(
      '/projects/{project}/rename',
      action(
        form(S.Struct({ project: requiredString, name: requiredString })),
        () => json({ ok: true })
      ),
      { name: 'projects.rename' }
    )
    .post(
      '/items/search',
      action(
        form(S.Struct({ q: requiredString }), { request: { onConflict: 'last-wins' } }),
        (input) => json({ q: input.q })
      ),
      { name: 'items.search' }
    )
    .get('/too-large', action(Effect.fail(new HttpError({ status: 413, message: 'Payload too large' }))), { name: 'http.413' })
    .get('/throttled', action(Effect.fail(new HttpError({ status: 429, message: 'Too many requests' }))), { name: 'http.429' })
    .get(
      '/admin/secret',
      action(
        Effect.gen(function* () {
          const auth = yield* authorize((a) => a.user.id === 'admin', 'Admins only.')

          return yield* json({ id: auth.user.id })
        })
      ),
      { name: 'admin.secret', sensitive: true }
    )

  routes
    .provide(RequireAuthLayer)
    .get('/dashboard', action(render('Dashboard', {})), { name: 'dashboard' })
    .get('/api/me', action(Effect.flatMap(authorize(), (auth) => json({ id: auth.user.id }))), { name: 'api.me' })

  routes
    .jsonApi()
    .get('/api/ping', action(json({ ok: true })), { name: 'api.ping' })

  routes
    .provide(RequireGuestLayer)
    .get('/guest-only', action(render('Guest', {})), { name: 'guest.only' })

  routes
    .provide(requireOrgMember)
    .get(
      '/orgs/{org}/settings',
      action(
        Effect.gen(function* () {
          const member = yield* CurrentOrgMember
          const query = new URLSearchParams()
          void query

          return yield* forbidden('Settings locked for ' + member.orgId)
        })
      ),
      { name: 'orgs.settings' }
    )
    .get(
      '/orgs/{org}/check',
      action(
        Effect.gen(function* () {
          yield* CurrentOrgMember

          return yield* notFound('Deployment')
        })
      ),
      { name: 'orgs.check' }
    )

  if (options.auth !== undefined) {
    routes
      .post(
        '/sign-in',
        action(
          form(S.Struct({ email, password: currentPassword })),
          (input) =>
            betterAuthRedirect('signInEmail', { body: input }, {
              redirectTo: '/dashboard',
              errors: (error) => ({ email: error.message }),
            })
        ),
        { name: 'auth.signIn' }
      )
      .post(
        '/magic-link',
        action(
          form(S.Struct({ email })),
          (input) =>
            Effect.andThen(
              betterAuthCall('signInMagicLink', { body: { email: input.email, callbackURL: '/' } }),
              redirect('/')
            )
        ),
        { name: 'auth.magicLink' }
      )
      .all('/api/auth/*', betterAuthHandler({ settable: [] }), { name: 'auth.api' })
  }

  return { app, web, db, wasItemHandlerRan: () => itemHandlerRan }
}

function createWaitUntilCtx() {
  const pending: Promise<unknown>[] = []
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise)
    },
    passThroughOnException: () => {},
    props: {},
  }

  return {
    ctx,
    pending,
    drain: () => Promise.allSettled(pending),
  }
}

describe('standalone zero-overhead default when observer hooks are absent', () => {
  test('unbound POPCOMPUTER_OBSERVER or legacy observer without requestCompleted/observeForeignRecord adds zero SQL queries and leaves responses identical', async () => {
    const unboundQueries: string[] = []
    const legacyQueries: string[] = []
    const observedQueries: string[] = []

    const unbound = createApp({ queries: unboundQueries })
    const legacy = createApp({ queries: legacyQueries })
    const observed = createApp({ queries: observedQueries })

    const legacyObserver: PopcomputerObserverBinding = {
      formCommitted: async () => {},
      mailSent: async () => {},
      aiCompleted: async () => {},
    }
    const fullObserver = testObserver()

    const execUnbound = createWaitUntilCtx()
    const execLegacy = createWaitUntilCtx()
    const execObserved = createWaitUntilCtx()

    const req = () =>
      new Request('http://localhost/projects/bob-1', {
        headers: { Accept: 'application/json' },
      })

    const resUnbound = await unbound.app.fetch(req(), testEnv(signedIn({ id: 'ada' })), execUnbound.ctx)
    const resLegacy = await legacy.app.fetch(
      req(),
      testEnv(signedIn({ id: 'ada' }), { POPCOMPUTER_OBSERVER: legacyObserver }),
      execLegacy.ctx
    )
    const resObserved = await observed.app.fetch(
      req(),
      testEnv(signedIn({ id: 'ada' }), { POPCOMPUTER_OBSERVER: fullObserver }),
      execObserved.ctx
    )

    await execUnbound.drain()
    await execLegacy.drain()
    await execObserved.drain()

    const bodyUnbound = await resUnbound.json()
    const bodyLegacy = await resLegacy.json()
    const bodyObserved = await resObserved.json()
    const stripTimestamp = (body: Record<string, unknown>) => {
      const { timestamp: _ignored, ...rest } = body
      void _ignored
      return rest
    }

    expect(resUnbound.status).toBe(404)
    expect(resLegacy.status).toBe(404)
    expect(resObserved.status).toBe(404)
    expect(stripTimestamp(bodyLegacy as Record<string, unknown>)).toEqual(stripTimestamp(bodyUnbound as Record<string, unknown>))
    expect(stripTimestamp(bodyObserved as Record<string, unknown>)).toEqual(stripTimestamp(bodyUnbound as Record<string, unknown>))

    // Without observeForeignRecord, only the single owner-scoped query runs and no extra waitUntil task is scheduled.
    expect(unboundQueries).toHaveLength(1)
    expect(legacyQueries).toHaveLength(1)
    expect(execLegacy.pending).toHaveLength(execUnbound.pending.length)

    // With observeForeignRecord, the post-response SELECT 1 check runs inside waitUntil.
    expect(observedQueries).toHaveLength(2)
    expect(execObserved.pending).toHaveLength(execUnbound.pending.length + 1)
    expect(fullObserver.foreignRecords()).toHaveLength(1)
  })
})

describe('POPCOMPUTER_OBSERVER.requestCompleted synchronous capture and error isolation', () => {
  test('invokes requestCompleted synchronously before app.request resolves and isolates observer failures', async () => {
    const events: PopcomputerRequestObservedEvent[] = []
    let sawSyncCall = false
    const syncObserver: PopcomputerObserverBinding = {
      formCommitted: async () => {},
      mailSent: async () => {},
      aiCompleted: async () => {},
      requestCompleted: (event) => {
        events.push(event)
        sawSyncCall = true
        return Promise.resolve()
      },
    }

    const { app } = createApp()
    const promise = app.request('/', { headers: { 'X-Inertia': 'true' } }, testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: syncObserver }))
    const res = await promise

    expect(res.status).toBe(200)
    expect(sawSyncCall).toBe(true)
    expect(events).toEqual([
      {
        routeId: 'home',
        routePath: '/',
        method: 'GET',
        status: 200,
        answers: 'page',
        visitors: 'anyone',
        signals: {
          undeclaredFields: [],
          malformedParams: [],
          guardRefused: false,
          noted: [],
        },
      },
    ])

    // Throwing synchronously or returning a rejected Promise never fails the HTTP response.
    const spies = (['log', 'info', 'warn', 'error'] as const).map((method) =>
      spyOn(console, method).mockImplementation(() => undefined)
    )
    try {
      const throwingApp = createApp().app
      const throwingObserver: PopcomputerObserverBinding = {
        formCommitted: async () => {},
        mailSent: async () => {},
        aiCompleted: async () => {},
        requestCompleted: () => {
          throw new Error('sync observer failure')
        },
      }
      const failingObserver = testObserver()
      failingObserver.fail(new Error('async observer failure'))

      const thrownRes = await throwingApp.request('/', {}, testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: throwingObserver }))
      const failedRes = await throwingApp.request('/', {}, testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: failingObserver }))

      expect(thrownRes.status).toBe(200)
      expect(failedRes.status).toBe(200)
      const logged = spies.flatMap((s) => s.mock.calls.flat().map((v) => String(v))).join('\n')
      expect(logged).toContain('Popcomputer observer requestCompleted failed')
    } finally {
      for (const s of spies) s.mockRestore()
    }
  })

  test('captures clean route metadata including visitors, answers, userId, and sensitive: true across event and web.toJson()', async () => {
    const observer = testObserver()
    const { app, web } = createApp()

    const guestRes = await app.request(
      '/guest-only',
      { headers: { 'X-Inertia': 'true' } },
      testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: observer })
    )
    expect(guestRes.status).toBe(200)

    const memberRes = await app.request(
      '/projects/ada-1',
      { headers: { Accept: 'application/json' } },
      testEnv(signedIn({ id: 'ada' }), { POPCOMPUTER_OBSERVER: observer })
    )
    expect(memberRes.status).toBe(200)

    const jsonApiRes = await app.request(
      '/api/ping',
      {},
      testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: observer })
    )
    expect(jsonApiRes.status).toBe(200)

    const adminRes = await app.request(
      '/admin/secret',
      { headers: { Accept: 'application/json' } },
      testEnv(signedIn({ id: 'admin' }), { POPCOMPUTER_OBSERVER: observer })
    )
    expect(adminRes.status).toBe(200)

    expect(observer.requests()).toEqual([
      {
        routeId: 'guest.only',
        routePath: '/guest-only',
        method: 'GET',
        status: 200,
        answers: 'page',
        visitors: 'guests',
        signals: { undeclaredFields: [], malformedParams: [], guardRefused: false, noted: [] },
      },
      {
        routeId: 'projects.show',
        routePath: '/projects/{project}',
        method: 'GET',
        status: 200,
        answers: 'page',
        visitors: 'anyone',
        userId: 'ada',
        signals: { undeclaredFields: [], malformedParams: [], guardRefused: false, noted: [] },
      },
      {
        routeId: 'api.ping',
        routePath: '/api/ping',
        method: 'GET',
        status: 200,
        answers: 'json',
        visitors: 'anyone',
        signals: { undeclaredFields: [], malformedParams: [], guardRefused: false, noted: [] },
      },
      {
        routeId: 'admin.secret',
        routePath: '/admin/secret',
        method: 'GET',
        status: 200,
        answers: 'page',
        visitors: 'anyone',
        sensitive: true,
        userId: 'admin',
        signals: { undeclaredFields: [], malformedParams: [], guardRefused: false, noted: [] },
      },
    ])

    const manifest = web.toJson()
    const sensitiveRoute = manifest.routes.find((r) => r.id === 'admin.secret')
    const normalRoute = manifest.routes.find((r) => r.id === 'home')

    expect(sensitiveRoute?.sensitive).toBe(true)
    expect(normalRoute?.sensitive).toBeUndefined()
    expect(Object.hasOwn(normalRoute ?? {}, 'sensitive')).toBe(false)
  })
})

describe('refusal kinds and request signals', () => {
  test('captures unknown_route (unmatched path, malformed param with malformedParams, and page notFound)', async () => {
    const observer = testObserver()
    const { app, wasItemHandlerRan } = createApp()
    const env = () => testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: observer })

    const unmatched = await app.request('/does-not-exist', { headers: { Accept: 'application/json' } }, env())
    const malformed = await app.request('/items/not-a-number', { headers: { Accept: 'application/json' } }, env())
    const missingPage = await app.request('/page-missing', { headers: { Accept: 'application/json' } }, env())

    expect(unmatched.status).toBe(404)
    expect(malformed.status).toBe(404)
    expect(missingPage.status).toBe(404)
    expect(wasItemHandlerRan()).toBe(false)

    expect(observer.requests()).toEqual([
      {
        method: 'GET',
        status: 404,
        refusal: 'unknown_route',
        signals: { undeclaredFields: [], malformedParams: [], guardRefused: false, noted: [] },
      },
      {
        routeId: 'items.show',
        routePath: '/items/{item}',
        method: 'GET',
        status: 404,
        answers: 'page',
        visitors: 'anyone',
        refusal: 'unknown_route',
        signals: { undeclaredFields: [], malformedParams: ['item'], guardRefused: false, noted: [] },
      },
      {
        routeId: 'page.missing',
        routePath: '/page-missing',
        method: 'GET',
        status: 404,
        answers: 'page',
        visitors: 'anyone',
        refusal: 'unknown_route',
        signals: { undeclaredFields: [], malformedParams: [], guardRefused: false, noted: [] },
      },
    ])
  })

  test('captures missing_record, origin_refused, forbidden, and unauthorized (JSON 401 vs page redirect not refusal)', async () => {
    const observer = testObserver()
    const { app } = createApp()

    const missingProject = await app.request(
      '/projects/nonexistent',
      { headers: { Accept: 'application/json' } },
      testEnv(signedIn({ id: 'ada' }), { POPCOMPUTER_OBSERVER: observer })
    )
    const originRefused = await app.request(
      '/items',
      { method: 'POST', headers: { Origin: 'https://evil.example', Accept: 'application/json' } },
      testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: observer })
    )
    const forbiddenRes = await app.request(
      '/admin/secret',
      { headers: { Accept: 'application/json' } },
      testEnv(signedIn({ id: 'ada' }), { POPCOMPUTER_OBSERVER: observer })
    )
    const jsonUnauthorized = await app.request(
      '/api/me',
      { headers: { Accept: 'application/json' } },
      testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: observer })
    )
    const htmlRedirect = await app.request(
      '/dashboard',
      { headers: { Accept: 'text/html' } },
      testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: observer })
    )
    const inertiaRedirect = await app.request(
      '/dashboard',
      { headers: { 'X-Inertia': 'true' } },
      testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: observer })
    )

    expect(missingProject.status).toBe(404)
    expect(originRefused.status).toBe(403)
    expect(forbiddenRes.status).toBe(403)
    expect(jsonUnauthorized.status).toBe(401)
    expect(htmlRedirect.status).toBe(302)
    expect(inertiaRedirect.status).toBe(303)

    const recorded = observer.requests()
    expect(recorded[0]).toMatchObject({ status: 404, refusal: 'missing_record', userId: 'ada' })
    expect(recorded[1]).toMatchObject({ status: 403, refusal: 'origin_refused', routeId: 'items.create' })
    expect(recorded[2]).toMatchObject({ status: 403, refusal: 'forbidden', sensitive: true, userId: 'ada' })
    expect(recorded[3]).toMatchObject({ status: 401, refusal: 'unauthorized', visitors: 'signed-in' })
    expect(recorded[4]).toMatchObject({ status: 302, visitors: 'signed-in' })
    expect(recorded[4]?.refusal).toBeUndefined()
    expect(recorded[5]).toMatchObject({ status: 303, visitors: 'signed-in' })
    expect(recorded[5]?.refusal).toBeUndefined()
  })

  test('captures invalid_input, undeclaredFields (capped at 32), hashed input.guessed, body_too_large, rate_limited, and guardRefused', async () => {
    const observer = testObserver()
    const { app } = createApp()
    const env = () => testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: observer })

    // 1. Schema failure with 40 undeclared fields -> invalid_input, capped undeclaredFields, NO input.guessed.
    const filler = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`extra_${i}`, 'x']))
    const schemaInvalid = await app.request(
      '/redeem',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ code: '', ...filler }),
      },
      env()
    )
    expect(schemaInvalid.status).toBe(422)

    // 2. Un-coded domain invalid() -> invalid_input + hashed input.guessed (keyed only on refused field `code`).
    const sendGuess = (code: string, note: string) =>
      app.request(
        '/redeem',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ code, note }),
        },
        env()
      )

    expect((await sendGuess('SECRET-GIFT-1', 'first note')).status).toBe(422)
    expect((await sendGuess('SECRET-GIFT-1', 'second note')).status).toBe(422)
    expect((await sendGuess('SECRET-GIFT-2', 'second note')).status).toBe(422)

    // 3. Action notFound after validating form -> missing_record + hashed input.guessed.
    const badInvite = await app.request(
      '/invites/accept',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ token: 'INVITE-SECRET-TOKEN' }),
      },
      env()
    )
    expect(badInvite.status).toBe(404)

    // 4. body_too_large (form bodyLimit + HttpError 413) & rate_limited (HttpError 429).
    const formTooLarge = await app.request(
      '/small-upload',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ payload: 'x'.repeat(128) }),
      },
      env()
    )
    const httpTooLarge = await app.request('/too-large', { headers: { Accept: 'application/json' } }, env())
    const httpRateLimited = await app.request('/throttled', { headers: { Accept: 'application/json' } }, env())

    expect(formTooLarge.status).toBe(413)
    expect(httpTooLarge.status).toBe(413)
    expect(httpRateLimited.status).toBe(429)

    // 5. guardRefused: true when guard fails vs false when action fails after guard lets visitor in.
    const refusedInGuard = await app.request(
      '/orgs/acme/settings',
      { headers: { Accept: 'application/json' } },
      testEnv(signedIn({ id: 'bob' }), { POPCOMPUTER_OBSERVER: observer })
    )
    const refusedAfterGuard = await app.request(
      '/orgs/acme/settings',
      { headers: { Accept: 'application/json' } },
      testEnv(signedIn({ id: 'ada' }), { POPCOMPUTER_OBSERVER: observer })
    )
    const notFoundAfterGuard = await app.request(
      '/orgs/acme/check',
      { headers: { Accept: 'application/json' } },
      testEnv(signedIn({ id: 'ada' }), { POPCOMPUTER_OBSERVER: observer })
    )

    expect(refusedInGuard.status).toBe(403)
    expect(refusedAfterGuard.status).toBe(403)
    expect(notFoundAfterGuard.status).toBe(404)

    const recorded = observer.requests()
    const serialized = JSON.stringify(recorded)

    expect(serialized).not.toContain('SECRET-GIFT-1')
    expect(serialized).not.toContain('SECRET-GIFT-2')
    expect(serialized).not.toContain('INVITE-SECRET-TOKEN')

    expect(recorded[0]?.refusal).toBe('invalid_input')
    expect(recorded[0]?.signals.undeclaredFields).toHaveLength(32)
    expect(recorded[0]?.signals.noted).toEqual([])

    const guessKey1a = recorded[1]?.signals.noted.find((n) => n.name === 'input.guessed')?.key
    const guessKey1b = recorded[2]?.signals.noted.find((n) => n.name === 'input.guessed')?.key
    const guessKey2 = recorded[3]?.signals.noted.find((n) => n.name === 'input.guessed')?.key

    expect(guessKey1a).toMatch(/^[0-9a-f]{64}$/)
    expect(guessKey1a).toBe(guessKey1b)
    expect(guessKey2).toMatch(/^[0-9a-f]{64}$/)
    expect(guessKey2).not.toBe(guessKey1a)

    expect(recorded[4]?.refusal).toBe('missing_record')
    expect(recorded[4]?.signals.noted.find((n) => n.name === 'input.guessed')?.key).toMatch(/^[0-9a-f]{64}$/)

    expect(recorded[5]).toMatchObject({ status: 413, refusal: 'body_too_large' })
    expect(recorded[6]).toMatchObject({ status: 413, refusal: 'body_too_large' })
    expect(recorded[7]).toMatchObject({ status: 429, refusal: 'rate_limited' })

    expect(recorded[8]).toMatchObject({ status: 403, refusal: 'forbidden', signals: { guardRefused: true } })
    expect(recorded[9]).toMatchObject({ status: 403, refusal: 'forbidden', signals: { guardRefused: false } })
    expect(recorded[10]).toMatchObject({ status: 404, refusal: 'missing_record', signals: { guardRefused: false } })
  })

  test('maps VAL_006_SOURCE_CONFLICT to refusal: source_conflict and does not emit source_conflict when resolved or non-conflicting', async () => {
    const observer = testObserver()
    const { app } = createApp()
    const env = () => testEnv(signedIn({ id: 'ada' }), { POPCOMPUTER_OBSERVER: observer })

    // 1. Conflicting route param vs JSON body value -> 422 with refusal: 'source_conflict'.
    const paramBodyConflict = await app.request(
      '/projects/ada-1/rename',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ project: 'bob-1', name: 'Renamed' }),
      },
      env()
    )
    expect(paramBodyConflict.status).toBe(422)

    // 2. Conflicting query vs JSON body value -> 422 with refusal: 'source_conflict'.
    const queryBodyConflict = await app.request(
      '/projects/ada-1/rename?name=FromQuery',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ name: 'FromBody' }),
      },
      env()
    )
    expect(queryBodyConflict.status).toBe(422)

    // 3. Matching values across param and body -> 200, no refusal.
    const sameValue = await app.request(
      '/projects/ada-1/rename',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ project: 'ada-1', name: 'Same' }),
      },
      env()
    )
    expect(sameValue.status).toBe(200)

    // 4. Configured onConflict: 'last-wins' -> 200, no refusal.
    const resolvedConflict = await app.request(
      '/items/search?q=first',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ q: 'second' }),
      },
      env()
    )
    expect(resolvedConflict.status).toBe(200)

    const recorded = observer.requests()
    expect(recorded).toHaveLength(4)
    expect(recorded[0]).toMatchObject({
      routeId: 'projects.rename',
      routePath: '/projects/{project}/rename',
      method: 'POST',
      status: 422,
      refusal: 'source_conflict',
      userId: 'ada',
    })
    expect(recorded[1]).toMatchObject({
      routeId: 'projects.rename',
      routePath: '/projects/{project}/rename',
      method: 'POST',
      status: 422,
      refusal: 'source_conflict',
      userId: 'ada',
    })
    expect(recorded[2]?.status).toBe(200)
    expect(recorded[2]?.refusal).toBeUndefined()
    expect(recorded[3]?.status).toBe(200)
    expect(recorded[3]?.refusal).toBeUndefined()
  })
})

describe('Better Auth sign_in_failed, limitedBy address vs account sign_in_refused, and auth signals', () => {
  test('emits sign_in_refused when limitedBy is address, does NOT emit sign_in_refused when limitedBy is account, and hashes auth signals', async () => {
    const auth = await createAuth()
    const observer = testObserver()
    const time = await testClock(new Date('2026-06-01T00:00:00Z'))

    // Case A: address rate limit triggers sign_in_refused.
    const addressLimiter = testRateLimiter({ limit: 1 })
    const addressApp = createApp({ auth, signInLimits: { max: 100 } }).app
    const addressEnv = testEnv(time.layer, { SIGN_IN_LIMITER: addressLimiter, POPCOMPUTER_OBSERVER: observer })
    const browserA = testBrowser(addressApp, addressEnv)

    const firstFail = await browserA.request('/sign-in', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ada@example.com', password: 'wrong password' }),
    })
    const addressLimited = await browserA.request('/sign-in', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ada@example.com', password: 'wrong password' }),
    })

    expect(firstFail.status).toBe(422)
    expect(addressLimited.status).toBe(429)
    expect(observer.requests().map((e) => e.refusal)).toEqual(['sign_in_failed', 'sign_in_refused'])

    // Case B: account cooldown (limitedBy: 'account') from distributed addresses does NOT emit sign_in_refused.
    observer.clear()
    const accountLimiter = testRateLimiter({ limit: 100 })
    const accountApp = createApp({ auth, signInLimits: { max: 2 } }).app
    const accountEnv = testEnv(time.layer, { SIGN_IN_LIMITER: accountLimiter, POPCOMPUTER_OBSERVER: observer })

    for (const ip of ['192.0.2.10', '192.0.2.11']) {
      const res = await accountApp.request(
        '/sign-in',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Origin: 'http://localhost',
            'CF-Connecting-IP': ip,
          },
          body: JSON.stringify({ email: 'ada@example.com', password: 'wrong password' }),
        },
        accountEnv
      )
      expect(res.status).toBe(422)
    }

    const ownerCooldownRes = await accountApp.request(
      '/sign-in',
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Origin: 'http://localhost',
          'CF-Connecting-IP': '198.51.100.77',
        },
        body: JSON.stringify({ email: 'ada@example.com', password: 'correct horse battery' }),
      },
      accountEnv
    )

    expect(ownerCooldownRes.status).toBe(429)
    expect(observer.requests()).toHaveLength(3)
    expect(observer.requests()[0]?.refusal).toBe('sign_in_failed')
    expect(observer.requests()[1]?.refusal).toBe('sign_in_failed')
    expect(observer.requests()[2]?.status).toBe(429)
    expect(observer.requests()[2]?.refusal).toBeUndefined()

    // Case C: Better Auth handler sign_in_failed + noted auth signals (auth.reset_asked, auth.sign_up, auth.code_failed).
    observer.clear()
    const authApp = createApp({ auth }).app
    const authEnv = testEnv(Layer.empty, { POPCOMPUTER_OBSERVER: observer })
    const sendApi = (path: string, body: unknown) =>
      authApp.request(
        `/api/auth${path}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'http://localhost', Accept: 'application/json' },
          body: JSON.stringify(body),
        },
        authEnv
      )

    expect((await sendApi('/sign-in/email', { email: 'ada@example.com', password: 'wrong' })).status).toBe(401)
    expect((await sendApi('/request-password-reset', { email: 'Grace@example.com', redirectTo: '/reset' })).status).toBe(200)
    expect((await authApp.request(
      '/magic-link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost', Accept: 'application/json' },
        body: JSON.stringify({ email: 'grace@example.com' }),
      },
      authEnv
    )).status).toBe(303)
    expect((await sendApi('/sign-up/email', { name: 'Grace', email: 'grace@example.com', password: 'correct horse battery' })).status).toBe(200)
    expect((await sendApi('/sign-in/email-otp', { email: 'ada@example.com', otp: '000000' })).status).toBe(400)

    const authEvents = observer.requests()
    const authSerialized = JSON.stringify(authEvents)

    expect(authSerialized).not.toContain('ada@example.com')
    expect(authSerialized).not.toContain('grace@example.com')
    expect(authSerialized).not.toContain('Grace@example.com')

    expect(authEvents[0]?.refusal).toBe('sign_in_failed')
    expect(authEvents[1]?.signals.noted[0]?.name).toBe('auth.reset_asked')
    expect(authEvents[1]?.signals.noted[0]?.key).toMatch(/^[0-9a-f]{64}$/)
    expect(authEvents[2]?.signals.noted[0]).toEqual(authEvents[1]?.signals.noted[0])
    expect(authEvents[3]?.signals.noted).toEqual([{ name: 'auth.sign_up' }])
    expect(authEvents[4]?.signals.noted).toEqual([{ name: 'auth.code_failed' }])
  })
})

describe('POPCOMPUTER_OBSERVER.observeForeignRecord inside waitUntil', () => {
  test('emits observeForeignRecord post-response only when ownedBy misses a row owned by someone else, preserving 404 status/body', async () => {
    const observer = testObserver()
    const { app } = createApp()

    const execForeign = createWaitUntilCtx()
    const execMissing = createWaitUntilCtx()
    const execOwned = createWaitUntilCtx()

    // Even when observeForeignRecord takes time, the 404 response returns immediately without waiting on it.
    let releaseForeignObserver!: () => void
    const gatedEvents: PopcomputerForeignRecordEvent[] = []
    const gatedObserver: PopcomputerObserverBinding = {
      formCommitted: async () => {},
      mailSent: async () => {},
      aiCompleted: async () => {},
      observeForeignRecord: async (event) => {
        await new Promise<void>((resolve) => {
          releaseForeignObserver = resolve
        })
        gatedEvents.push(event)
      },
    }
    const execGated = createWaitUntilCtx()
    const gatedRes = await app.fetch(
      new Request('http://localhost/projects/bob-1', { headers: { Accept: 'application/json' } }),
      testEnv(signedIn({ id: 'ada' }), { POPCOMPUTER_OBSERVER: gatedObserver }),
      execGated.ctx
    )
    expect(gatedRes.status).toBe(404)
    expect(gatedEvents).toEqual([])
    releaseForeignObserver()
    await execGated.drain()
    expect(gatedEvents).toHaveLength(1)

    const foreignRes = await app.fetch(
      new Request('http://localhost/projects/bob-1', { headers: { Accept: 'application/json' } }),
      testEnv(signedIn({ id: 'ada' }), { POPCOMPUTER_OBSERVER: observer }),
      execForeign.ctx
    )
    const missingRes = await app.fetch(
      new Request('http://localhost/projects/does-not-exist', { headers: { Accept: 'application/json' } }),
      testEnv(signedIn({ id: 'ada' }), { POPCOMPUTER_OBSERVER: observer }),
      execMissing.ctx
    )
    const ownedRes = await app.fetch(
      new Request('http://localhost/projects/ada-1', { headers: { Accept: 'application/json' } }),
      testEnv(signedIn({ id: 'ada' }), { POPCOMPUTER_OBSERVER: observer }),
      execOwned.ctx
    )

    // HTTP 404 status and body are identical between foreign-owned and nonexistent records.
    const foreignBody = (await foreignRes.json()) as Record<string, unknown>
    const missingBody = (await missingRes.json()) as Record<string, unknown>
    const { timestamp: _fTs, ...foreignBodyWithoutTs } = foreignBody
    const { timestamp: _mTs, ...missingBodyWithoutTs } = missingBody
    void _fTs
    void _mTs

    expect(foreignRes.status).toBe(404)
    expect(missingRes.status).toBe(404)
    expect(ownedRes.status).toBe(200)
    expect(foreignBodyWithoutTs).toEqual(missingBodyWithoutTs)
    expect(execForeign.pending).toHaveLength(execOwned.pending.length + 1)
    expect(execMissing.pending).toHaveLength(execOwned.pending.length + 1)

    await execForeign.drain()
    await execMissing.drain()
    await execOwned.drain()

    expect(observer.foreignRecords()).toEqual([
      {
        routeId: 'projects.show',
        routePath: '/projects/{project}',
        method: 'GET',
        key: 'get /projects/{project} project=bob-1',
        userId: 'ada',
      },
    ])
  })

  test('traps errors thrown by observeForeignRecord inside waitUntil without affecting the 404 response', async () => {
    const errors: EffectErrorEvent[] = []
    const { app } = createApp({ errorObserver: (event) => errors.push(event) })
    const observer: PopcomputerObserverBinding = {
      formCommitted: async () => {},
      mailSent: async () => {},
      aiCompleted: async () => {},
      observeForeignRecord: async (_event: PopcomputerForeignRecordEvent) => {
        throw new Error('foreign observer failed')
      },
    }
    const exec = createWaitUntilCtx()

    const res = await app.fetch(
      new Request('http://localhost/projects/bob-1', { headers: { Accept: 'application/json' } }),
      testEnv(signedIn({ id: 'ada' }), { POPCOMPUTER_OBSERVER: observer }),
      exec.ctx
    )

    expect(res.status).toBe(404)
    await exec.drain()
    const foreignErrors = errors.filter((e) => e.metadata?.operation === 'popcomputer.observe.foreign_record')
    expect(foreignErrors).toHaveLength(1)
    expect(foreignErrors[0]?.metadata).toEqual({
      operation: 'popcomputer.observe.foreign_record',
      routeId: 'projects.show',
    })
  })
})

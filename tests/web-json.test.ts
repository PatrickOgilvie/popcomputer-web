/**
 * `web.toJson()` exports everything an application declares as JSON: framework
 * version, env, paths, pages, shared/flash, mail, AI tasks, Drizzle SQLite and
 * Postgres tables (with ownedBy & Better Auth role), queues, named schedules,
 * auth settings, and every registered route with access & sensitiveFields.
 */

import { describe, expect, test } from 'bun:test'
import { Effect, Layer, Schema as S, SchemaTransformation } from 'effect'
import { integer as pgInt, pgTable, primaryKey as pgPrimaryKey, text as pgText, unique as pgUnique, uuid as pgUuid } from 'drizzle-orm/pg-core'
import { integer, primaryKey, sqliteTable, text, unique, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { Hono } from 'hono'
import packageJson from '../package.json' with { type: 'json' }
import { betterAuthHandler } from '../src/auth.js'
import { setupWeb } from '../src/setup.js'
import { betterAuthSession } from '../src/effect/auth.js'
import { action, form } from '../src/effect/action.js'
import { defineAi, task } from '../src/effect/ai.js'
import { routeBinding } from '../src/effect/binding.js'
import { defineMail, mail } from '../src/effect/mail.js'
import { queue } from '../src/effect/queue.js'
import { json, render } from '../src/effect/responses.js'
import { RequireAuthLayer } from '../src/effect/auth.js'
import { currentPassword, password, requiredString, sensitive, uuid } from '../src/effect/schema.js'
import { endpoint } from '../src/endpoint.js'
import { defineEnv, randomSecret, secret, variable, type EnvBindings } from '../src/env.js'
import { testEnv } from '../src/testing.js'
import { FRAMEWORK_VERSION } from '../src/version.js'

const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
})

const projects = sqliteTable(
  'projects',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    slug: text('slug').notNull(),
    stars: integer('stars').notNull(),
  },
  (table) => [unique('projects_user_slug_unique').on(table.userId, table.slug), uniqueIndex('projects_slug_idx').on(table.slug)]
)

const memberships = sqliteTable(
  'memberships',
  {
    orgId: text('org_id').notNull(),
    userId: text('user_id').notNull(),
  },
  (table) => [primaryKey({ columns: [table.orgId, table.userId] })]
)

const authRateLimit = sqliteTable('custom_rate_limit', {
  id: text('id').primaryKey(),
  key: text('key').notNull(),
  count: integer('count').notNull(),
  lastRequest: integer('last_request').notNull(),
})

const pgInvoices = pgTable(
  'invoices',
  {
    id: pgText('id').primaryKey(),
    accountId: pgText('account_id').notNull(),
    cents: pgInt('cents').notNull(),
  },
  (table) => [pgUnique('invoices_account_unique').on(table.accountId)]
)

const pgAudit = pgTable(
  'pg_audit',
  {
    orgId: pgText('org_id').notNull(),
    seq: pgInt('seq').notNull(),
  },
  (table) => [pgPrimaryKey({ columns: [table.orgId, table.seq] })]
)

const schema = {
  users,
  projects,
  memberships,
  authRateLimit,
  pgInvoices,
  pgAudit,
}

const env = defineEnv({
  API_SECRET: secret(S.String.check(S.isMinLength(8)), { generate: randomSecret }),
  APP_URL: variable(S.String),
  OPTIONAL_VAR: variable(S.String, { optional: true }),
})

const paths = {
  home: '/',
  login: '/login',
  tokens: '/tokens',
  project: '/projects/{project}',
  apiPing: '/api/ping',
} as const

const pages = {
  Home: S.Struct({ title: S.String }),
  'Projects/Show': S.Struct({ id: S.String, name: S.String }),
}

const emails = defineMail(
  { binding: 'EMAIL', from: 'EMAIL_FROM' },
  {
    welcome: mail(S.Struct({ name: S.String }), ({ name }) => ({
      subject: `Welcome ${name}`,
      text: `Hello ${name}`,
    })),
    confirmAddress: mail(S.Struct({ link: sensitive(S.String) }), ({ link }) => ({
      subject: 'Confirm',
      text: link,
    })),
  }
)

const ai = defineAi(
  { binding: 'AI', model: 'AI_MODEL', gateway: 'main-gw' },
  {
    summarize: task(
      { takes: S.Struct({ text: S.String }), gives: S.Struct({ summary: S.String }) },
      ({ text: input }) => `Summarize: ${input}`
    ),
    extractToken: task(
      {
        takes: S.Struct({ prompt: S.String, secret: sensitive(S.String) }),
        gives: S.Struct({ ok: S.Boolean, token: sensitive(S.String) }),
      },
      ({ prompt }) => prompt
    ),
  }
)

const reminders = queue('REMINDERS', S.Struct({ projectId: S.String }))
const webhooks = queue('WEBHOOKS', S.Struct({ eventId: S.String }))

const pingEndpoint = endpoint.post(paths.apiPing, {
  summary: 'Ping',
  auth: true,
  body: S.Struct({ count: S.Int }),
  success: S.Struct({ ok: S.Boolean }),
})

describe('web.toJson()', () => {
  test('FRAMEWORK_VERSION matches package.json version', () => {
    expect(FRAMEWORK_VERSION).toBe(packageJson.version)
  })

  test('exports framework, env, paths, pages, shared, flash, mail, ai, tables, auth, queues, schedules, and routes', async () => {
    type Bindings = EnvBindings<typeof env> & {
      REMINDERS: unknown
      WEBHOOKS: unknown
      SIGN_IN_LIMITER: { limit(opts: { key: string }): Promise<{ success: boolean }> }
    }

    const app = new Hono<{ Bindings: Bindings }>()
    const web = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
      env,
      paths,
      pages,
      schema,
      bindings: {
        project: routeBinding(schema.projects, { ownedBy: 'userId' }),
      },
      auth: {
        session: betterAuthSession(
          S.Struct({ id: S.String, email: S.String, name: S.String, emailVerified: S.Boolean, image: S.NullOr(S.String) })
        ),
        signInPath: paths.login,
        homePath: paths.home,
        signInLimits: {
          limiter: 'SIGN_IN_LIMITER',
          table: schema.authRateLimit,
        },
      },
      shared: S.Struct({ locale: S.String }),
      flash: S.Struct({ notice: S.String }),
      mail: emails,
      ai,
      queues: [reminders, webhooks],
    })

    const { routes } = web.services({ app: Layer.empty })

    routes
      .get(paths.home, action(render('Home', { title: 'Hi' })))
      .post(
        paths.login,
        action(
          form(
            S.Struct({
              email: requiredString,
              password: password(),
              current: currentPassword,
              apiKey: sensitive(requiredString),
            })
          ),
          () => Effect.succeed(new Response('ok'))
        ),
        { name: 'auth.login' }
      )
      .post(
        paths.tokens,
        action(
          form(
            S.Struct({
              tokens: S.Array(S.NullOr(sensitive(S.String))),
              k: sensitive(requiredString),
              ok: requiredString,
            }).pipe(
              S.decodeTo(
                S.Struct({ tokens: S.Array(S.NullOr(S.String)), renamed: S.String, ok: S.String }),
                SchemaTransformation.transform({
                  decode: (raw) => ({ tokens: raw.tokens, renamed: raw.k, ok: raw.ok }),
                  encode: (decoded) => ({ tokens: decoded.tokens, k: decoded.renamed, ok: decoded.ok }),
                })
              )
            )
          ),
          () => Effect.succeed(new Response('ok'))
        ),
        { name: 'auth.tokens' }
      )
      .provide(RequireAuthLayer)
      .put(
        paths.project,
        action(form(S.Struct({ name: requiredString })), () => Effect.succeed(new Response('saved'))),
        { name: 'projects.update' }
      )

    routes.endpoint(
      action(pingEndpoint, () => Effect.succeed({ ok: true }))
    )

    routes.queue(reminders, () => Effect.void)

    const ranCron: string[] = []
    const scheduled = routes.provide(Layer.empty).scheduled({
      nightly: {
        cron: '0 3 * * *',
        run: (event) => Effect.sync(() => void ranCron.push(`nightly:${event.cron}`)),
      },
      hourly: {
        cron: '0 * * * *',
        run: (event) => Effect.sync(() => void ranCron.push(`hourly:${event.cron}`)),
      },
    })

    await scheduled(
      { cron: '0 3 * * *', scheduledTime: 1_700_000_000_000 },
      testEnv({ API_SECRET: 'super-secret-value', APP_URL: 'https://app.example.com' })
    )
    expect(ranCron).toEqual(['nightly:0 3 * * *'])

    const manifest = web.toJson()

    expect(manifest.format).toBe(1)
    expect(manifest.framework).toBe(packageJson.version)
    expect(manifest.workflows).toBeUndefined()

    expect(manifest.env?.map((e) => ({ name: e.name, kind: e.kind, optional: e.optional, generated: e.generated }))).toEqual([
      { name: 'API_SECRET', kind: 'secret', optional: false, generated: true },
      { name: 'APP_URL', kind: 'variable', optional: false, generated: false },
      { name: 'OPTIONAL_VAR', kind: 'variable', optional: true, generated: false },
    ])
    expect(JSON.stringify(manifest)).not.toContain('super-secret-value')

    expect(manifest.paths).toEqual(paths)
    expect(manifest.pages?.map((p) => p.name)).toEqual(['Home', 'Projects/Show'])
    expect(manifest.shared).toBeDefined()
    expect(manifest.flash).toBeDefined()

    expect(manifest.mail).toMatchObject({
      binding: 'EMAIL',
      from: 'EMAIL_FROM',
      kinds: [
        { name: 'welcome' },
        { name: 'confirmAddress', sensitiveFields: ['link'] },
      ],
    })
    expect(manifest.mail?.kinds.find((k) => k.name === 'welcome')?.sensitiveFields).toBeUndefined()

    expect(manifest.ai).toMatchObject({
      binding: 'AI',
      model: 'AI_MODEL',
      gateway: 'main-gw',
      tasks: [
        { name: 'summarize' },
        { name: 'extractToken', inputSensitiveFields: ['secret'], outputSensitiveFields: ['token'] },
      ],
    })
    const summarizeTask = manifest.ai?.tasks.find((t) => t.name === 'summarize')
    expect(summarizeTask?.inputSensitiveFields).toBeUndefined()
    expect(summarizeTask?.outputSensitiveFields).toBeUndefined()

    expect(manifest.auth).toEqual({
      signInPath: '/login',
      homePath: '/',
      signInLimits: true,
      usersTable: 'users',
    })

    const usersTable = manifest.tables?.find((t) => t.key === 'users')
    expect(usersTable).toMatchObject({
      name: 'users',
      dialect: 'sqlite',
      primaryKey: ['id'],
      unique: [['email']],
      ownedBy: null,
      role: 'user',
    })

    const projectsTable = manifest.tables?.find((t) => t.key === 'projects')
    expect(projectsTable).toMatchObject({
      name: 'projects',
      dialect: 'sqlite',
      primaryKey: ['id'],
      ownedBy: 'user_id',
      role: null,
    })
    expect(projectsTable?.unique).toEqual([['user_id', 'slug'], ['slug']])
    expect(projectsTable?.columns.find((c) => c.name === 'user_id')).toMatchObject({
      required: true,
      references: { table: 'users', column: 'id' },
    })

    const membershipsTable = manifest.tables?.find((t) => t.key === 'memberships')
    expect(membershipsTable?.primaryKey).toEqual(['org_id', 'user_id'])

    const rateLimitTable = manifest.tables?.find((t) => t.key === 'authRateLimit')
    expect(rateLimitTable?.role).toBe('rateLimit')

    const pgInvoicesTable = manifest.tables?.find((t) => t.key === 'pgInvoices')
    expect(pgInvoicesTable).toMatchObject({
      name: 'invoices',
      dialect: 'pg',
      primaryKey: ['id'],
      unique: [['account_id']],
    })

    const pgAuditTable = manifest.tables?.find((t) => t.key === 'pgAudit')
    expect(pgAuditTable).toMatchObject({
      name: 'pg_audit',
      dialect: 'pg',
      primaryKey: ['org_id', 'seq'],
    })

    expect(manifest.queues).toHaveLength(2)
    expect(manifest.queues?.find((q) => q.binding === 'REMINDERS')).toMatchObject({ binding: 'REMINDERS', consumed: true })
    expect(manifest.queues?.find((q) => q.binding === 'WEBHOOKS')).toMatchObject({ binding: 'WEBHOOKS', consumed: false })

    expect(manifest.schedules).toEqual([
      { name: 'nightly', cron: '0 3 * * *' },
      { name: 'hourly', cron: '0 * * * *' },
    ])

    const loginRoute = manifest.routes.find((r) => r.id === 'auth.login')
    expect(loginRoute?.input?.sensitiveFields).toEqual(['password', 'current', 'apiKey'])

    const tokensRoute = manifest.routes.find((r) => r.id === 'auth.tokens')
    expect(tokensRoute?.input?.sensitiveFields).toEqual(['tokens', 'k'])

    const updateRoute = manifest.routes.find((r) => r.id === 'projects.update')
    expect(updateRoute?.access).toEqual({ signedOut: 'sign-in', owner: 'reaches', stranger: 'not-found' })
    expect(updateRoute?.input?.sensitiveFields).toBeUndefined()

    const pingRoute = manifest.routes.find((r) => r.path === '/api/ping')
    expect(pingRoute?.contract).toMatchObject({
      summary: 'Ping',
      auth: true,
      status: 200,
    })
    expect(manifest.outbound).toBeUndefined()
  })

  test('emits host-bound secret metadata and normalized outbound.hosts when declared', () => {
    const hostEnv = defineEnv({
      STRIPE_KEY: secret(S.String.check(S.isStartingWith('sk_')), {
        optional: true,
        hosts: ['API.Stripe.COM', 'api.stripe.com'],
        description: 'Stripe secret key',
        allowQueryParam: false,
        allowBody: true,
      }),
      PLAIN_SECRET: secret(),
      APP_URL: variable(S.String, { description: 'Public app URL' }),
    })

    const app = new Hono<{ Bindings: EnvBindings<typeof hostEnv> }>()
    const web = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
      env: hostEnv,
      outbound: {
        hosts: ['API.GitHub.COM', '*.Example.COM', 'api.github.com'],
      },
    })

    const manifest = web.toJson()

    expect(manifest.env).toEqual([
      {
        name: 'STRIPE_KEY',
        kind: 'secret',
        optional: true,
        generated: false,
        schema: expect.objectContaining({ type: 'string' }),
        description: 'Stripe secret key',
        hosts: ['api.stripe.com'],
        allowQueryParam: false,
        allowBody: true,
      },
      {
        name: 'PLAIN_SECRET',
        kind: 'secret',
        optional: false,
        generated: false,
        schema: expect.objectContaining({ type: 'string' }),
      },
      {
        name: 'APP_URL',
        kind: 'variable',
        optional: false,
        generated: false,
        schema: expect.objectContaining({ type: 'string' }),
        description: 'Public app URL',
      },
    ])
    expect(manifest.outbound).toEqual({
      hosts: ['api.github.com', '*.example.com'],
    })
  })

  test('normalizes WebAuthJson.sessionCookies from string or string[] and omits when empty', () => {
    const appString = new Hono()
    const webString = setupWeb(appString, {
      version: '1',
      render: (page) => JSON.stringify(page),
      auth: {
        sessionCookie: 'better-auth.session_token',
      },
    })
    const manifestString = webString.toJson()
    expect(manifestString.auth?.sessionCookies).toEqual(['better-auth.session_token'])

    const appArray = new Hono()
    const webArray = setupWeb(appArray, {
      version: '1',
      render: (page) => JSON.stringify(page),
      auth: {
        sessionCookie: ['  __Secure-app.session  ', 'better-auth.session_token', '__Secure-app.session', '', '   '],
      },
    })
    const manifestArray = webArray.toJson()
    expect(manifestArray.auth?.sessionCookies).toEqual(['__Secure-app.session', 'better-auth.session_token'])

    const appEmpty = new Hono()
    const webEmpty = setupWeb(appEmpty, {
      version: '1',
      render: (page) => JSON.stringify(page),
      auth: {
        sessionCookie: ['   ', ''],
      },
    })
    const manifestEmpty = webEmpty.toJson()
    expect(manifestEmpty.auth?.sessionCookies).toBeUndefined()
    expect(Object.hasOwn(manifestEmpty.auth ?? {}, 'sessionCookies')).toBe(false)
  })

  test('emits WebRouteJson.paramFormats for PgUUID, integer columns, and explicit params with precedence over inferred types', () => {
    const pgOrders = pgTable('orders', {
      id: pgUuid('id').primaryKey(),
      seq: pgInt('seq').notNull(),
    })
    const sqlitePosts = sqliteTable('posts', {
      id: text('id').primaryKey(),
      slug: text('slug').notNull(),
    })
    const sqliteCounters = sqliteTable('counters', {
      id: integer('id').primaryKey(),
    })
    const paramSchema = {
      pgOrders,
      sqlitePosts,
      sqliteCounters,
    }

    const app = new Hono()
    const web = setupWeb(app, {
      version: '1',
      render: (page) => JSON.stringify(page),
      schema: paramSchema,
      bindings: {
        order: routeBinding(pgOrders, { public: true }),
        orderBySeq: routeBinding(pgOrders, { public: true }),
        post: routeBinding(sqlitePosts, { public: true }),
        counter: routeBinding(sqliteCounters, { public: true }),
      },
    })

    web.routes
      .get('/orders/{order}', action(json({ ok: true })), { name: 'orders.uuid' })
      .get('/orders-seq/{orderBySeq:seq}', action(json({ ok: true })), { name: 'orders.pgInt' })
      .get('/counters/{counter}', action(json({ ok: true })), { name: 'counters.sqliteInt' })
      .get('/posts/{post}', action(json({ ok: true })), { name: 'posts.sqliteText' })
      .get('/posts/by-slug/{post:slug}', action(json({ ok: true })), { name: 'posts.slug' })
      .get('/static', action(json({ ok: true })), { name: 'static' })
      // Explicit params schemas on unbound placeholders:
      .get(
        '/tokens/{token}/items/{num}',
        action(json({ ok: true })),
        {
          name: 'unbound.explicit',
          params: S.Struct({
            token: uuid,
            num: S.FiniteFromString.check(S.isInt()),
          }),
        }
      )
      // Explicit params schema overrides inferred column format:
      .get(
        '/posts-uuid/{post}',
        action(json({ ok: true })),
        { name: 'posts.overrideUuid', params: S.Struct({ post: uuid }) }
      )
      .get(
        '/counters-uuid/{counter}',
        action(json({ ok: true })),
        { name: 'counters.overrideUuid', params: S.Struct({ counter: uuid }) }
      )
      .get(
        '/orders-raw/{order}',
        action(json({ ok: true })),
        { name: 'orders.overridePlainString', params: S.Struct({ order: S.String }) }
      )

    const manifest = web.toJson()
    const routeById = (id: string) => manifest.routes.find((r) => r.id === id)

    expect(routeById('orders.uuid')?.paramFormats).toEqual({ order: 'uuid' })
    expect(routeById('orders.pgInt')?.paramFormats).toEqual({ orderBySeq: 'int' })
    expect(routeById('counters.sqliteInt')?.paramFormats).toEqual({ counter: 'int' })

    expect(routeById('posts.sqliteText')?.paramFormats).toBeUndefined()
    expect(Object.hasOwn(routeById('posts.sqliteText') ?? {}, 'paramFormats')).toBe(false)
    expect(routeById('posts.slug')?.paramFormats).toBeUndefined()
    expect(routeById('static')?.paramFormats).toBeUndefined()

    expect(routeById('unbound.explicit')?.paramFormats).toEqual({ token: 'uuid', num: 'int' })
    expect(routeById('posts.overrideUuid')?.paramFormats).toEqual({ post: 'uuid' })
    expect(routeById('counters.overrideUuid')?.paramFormats).toEqual({ counter: 'uuid' })
    expect(routeById('orders.overridePlainString')?.paramFormats).toBeUndefined()
    expect(Object.hasOwn(routeById('orders.overridePlainString') ?? {}, 'paramFormats')).toBe(false)
  })

  test('emits WebJson.hasWildcardRoutes only for non-Better-Auth wildcard/all routes', () => {
    const fakeAuth = {
      api: {},
      handler: () => new Response('ok'),
    }

    // 1. Standard routes + Better Auth /api/auth/* -> hasWildcardRoutes omitted.
    const authOnlyApp = new Hono()
    const authOnlyWeb = setupWeb(authOnlyApp, {
      version: '1',
      render: (page) => JSON.stringify(page),
      auth: { client: () => fakeAuth },
    })
    authOnlyWeb.routes
      .get('/health', action(json({ ok: true })))
      .all('/api/auth/*', betterAuthHandler({ settable: [] }), { name: 'auth.api' })

    const authOnlyManifest = authOnlyWeb.toJson()
    expect(authOnlyManifest.hasWildcardRoutes).toBeUndefined()
    expect(Object.hasOwn(authOnlyManifest, 'hasWildcardRoutes')).toBe(false)

    // 2. Non-Better-Auth routes.all('/webhook', ...) -> hasWildcardRoutes: true.
    const allMethodApp = new Hono()
    const allMethodWeb = setupWeb(allMethodApp, {
      version: '1',
      render: (page) => JSON.stringify(page),
      auth: { client: () => fakeAuth },
    })
    allMethodWeb.routes
      .all('/api/auth/*', betterAuthHandler({ settable: [] }))
      .all('/webhook', action(json({ ok: true })))

    expect(allMethodWeb.toJson().hasWildcardRoutes).toBe(true)

    // 3. Non-Better-Auth wildcard path '/files/*' -> hasWildcardRoutes: true.
    const wildcardPathApp = new Hono()
    const wildcardPathWeb = setupWeb(wildcardPathApp, {
      version: '1',
      render: (page) => JSON.stringify(page),
    })
    wildcardPathWeb.routes.get('/files/*', action(json({ ok: true })))

    expect(wildcardPathWeb.toJson().hasWildcardRoutes).toBe(true)
  })
})

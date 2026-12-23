/* oxlint-disable effecttsgo/async-function -- Test entrypoints and Hono/SDK fixtures retain native Promise contracts; inner Effect programs remain composable. */
/**
 * Compile-time contracts for setupWeb's inferred application wiring.
 *
 * This file is checked by `bun run test:types`; it is intentionally not a
 * runtime test because the assertions are TypeScript assignability claims.
 */

import { Context, Effect, Layer, Schema as S } from 'effect'
import { Hono, type Context as HonoContext } from 'hono'
import { setupWeb } from '@popcomputer/web'
import { cache, kvCache } from '@popcomputer/web/cache'
import {
  action,
  AuthService,
  background,
  bound,
  cookie,
  DatabaseService,
  dbRead,
  ExecutionContextService,
  flash,
  json,
  NotFoundError,
  RequestMetaService,
  responseHeader,
  signedInUser,
  validateRequest,
} from '@popcomputer/web/effect'
import { betterAuthRedirect, betterAuthSession } from '@popcomputer/web/auth'
import { tableSchema } from '@popcomputer/web/schema'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import type { WebDeclaration } from '@popcomputer/web'

type TestDatabase = {
  readonly name: string
  readonly insert?: () => Promise<void>
  readonly update?: () => Promise<void>
  readonly delete?: () => Promise<void>
  readonly transaction?: () => Promise<void>
  readonly batch?: () => Promise<void>
}

type TestAuth = {
  readonly databaseName: string
}

type TestBindings = {
  readonly DATABASE_NAME: string
  readonly AUTH_SECRET: string
}

type TestEnv = {
  readonly Bindings: TestBindings
}

const testRouteBindings = {
  project: S.Struct({ id: S.String }),
}

const TestAuthSession = S.Struct({
  user: S.Struct({
    id: S.String,
    email: S.String,
    name: S.NullOr(S.String),
    emailVerified: S.Boolean,
    image: S.NullOr(S.String),
    createdAt: S.Date,
    updatedAt: S.Date,
  }),
  session: S.Struct({
    id: S.String,
    userId: S.String,
    expiresAt: S.Date,
    token: S.RedactedFromValue(S.String),
    createdAt: S.Date,
    updatedAt: S.Date,
  }),
})

declare module '@popcomputer/web' {
  interface Register {
    web: WebDeclaration<{
      database: TestDatabase
      auth: TestAuth
      bindings: TestBindings
      user: S.Schema.Type<typeof TestAuthSession>
      routeBindings: typeof testRouteBindings
    }>
  }
}

const typedBoundProject = Effect.gen(function* () {
  const project = yield* bound('project')
  const id: string = project.id
  // @ts-expect-error Parser output contains no undeclared database fields.
  void project.internalName

  return id
})

void typedBoundProject

class TestSearchService extends Context.Service<
  TestSearchService,
  { readonly search: () => 'ok' }
>()('test/SearchService') {}

const inferredApplication = setupWeb(new Hono<TestEnv>(), {
  version: 'type-test',
  render: (page) => JSON.stringify(page),
  database: (context) => ({ name: context.env.DATABASE_NAME }),
  auth: {
    client: (context, { db, backgroundTasks }) => {
      const database: TestDatabase = db
      const secret: string = context.env.AUTH_SECRET

      const handleBackground: (promise: Promise<unknown>) => void =
        backgroundTasks.handler

      void secret
      void handleBackground

      return { databaseName: database.name }
    },
    session: TestAuthSession,
  },
}).services({
  request: () =>
    Layer.succeed(TestSearchService, {
      search: () => 'ok',
    }),
})

const inferredApplicationApp: Hono<TestEnv> = inferredApplication.app

void inferredApplicationApp

const app = new Hono<TestEnv>()

const application = setupWeb(app, {
  version: 'type-test',
  render: (page) => JSON.stringify(page),
  errors: { component: 'Problem' },
})

const inferredApp: Hono<TestEnv> = application.app

const routeCount: number = application.routes.toJson().length

void inferredApp

void routeCount

setupWeb(new Hono<TestEnv>(), {
  version: 'type-test',
  render: (page) => JSON.stringify(page),
  auth: {
    client: (context, { backgroundTasks }) => {
      const secret: string = context.env.AUTH_SECRET
      backgroundTasks.handler(Promise.resolve())
      void secret

      return { databaseName: 'none' }
    },
    session: TestAuthSession,
  },
})

setupWeb(new Hono<TestEnv>(), {
  version: 'type-test',
  render: (page) => JSON.stringify(page),
  // @ts-expect-error Auth construction has one owner: the auth.client field.
  auth: () => ({ databaseName: 'legacy' }),
})

setupWeb(new Hono<TestEnv>(), {
  version: 'type-test',
  render: (page) => JSON.stringify(page),
  // @ts-expect-error effect.services is now services.request.
  effect: {
    services: () => Layer.empty,
  },
})

setupWeb(new Hono<TestEnv>(), {
  version: 'type-test',
  render: (page) => JSON.stringify(page),
  auth: {
    // @ts-expect-error Database-backed auth requires a database factory.
    client: (_context: HonoContext<TestEnv>, { db }: { readonly db: TestDatabase }) => ({
      databaseName: db.name,
    }),
    session: TestAuthSession,
  },
})

setupWeb(new Hono<TestEnv>(), {
  version: 'type-test',
  render: (page) => JSON.stringify(page),
  // @ts-expect-error A configured database factory must return a database object.
  database: () => undefined,
})

const typedAuthAction = Effect.gen(function* () {
  const input = yield* validateRequest(S.Struct({ email: S.String }))

  // A client without Better Auth's endpoint types takes any endpoint name and body.
  return yield* betterAuthRedirect('signInEmail', { body: input }, {
    redirectTo: '/',
    errors: (error) => {
      const status: number | undefined = error.status
      const code: string | undefined = error.code
      const message: string = error.message
      void status
      void code

      return { email: message, password: undefined }
    },
  })
})

void typedAuthAction

// ---------------------------------------------------------------------------
// The routes setupWeb returns accept exactly the services it configures.
// ---------------------------------------------------------------------------

class TestMailer extends Context.Service<
  TestMailer,
  { readonly send: (to: string) => Effect.Effect<void> }
>()('test/Mailer') {}

class TestDomainFailure extends S.TaggedError<TestDomainFailure>()(
  'TestDomainFailure',
  {}
) {}

const usesDatabase = action(Effect.gen(function* () {
  const db = yield* DatabaseService

  return yield* json({ name: db.name })
}))

const usesAuthService = action(Effect.gen(function* () {
  const auth = yield* AuthService

  return yield* json({ databaseName: auth.databaseName })
}))

const usesMailer = action(Effect.gen(function* () {
  const mailer = yield* TestMailer
  yield* mailer.send('ada@example.com')

  return yield* json({ sent: true })
}))

const usesCoreServices = action(Effect.gen(function* () {
  yield* background('audit', Effect.void)

  return yield* json({ ok: true })
}))

// background() rejects response-output services at compile time (inspired by Blood's capability separation).
{
  const lateCookie = cookie('late', S.String, { path: '/' })
  // @ts-expect-error background() cannot use ResponseHeaders.
  void background('bad-header', responseHeader('X-Late', '1'))
  // @ts-expect-error background() cannot use CookieService.
  void background('bad-cookie', lateCookie.set('1'))
  // @ts-expect-error background() cannot use PageService.
  void background('bad-flash', flash('notice', 'Saved'))
  // @ts-expect-error background() cannot use ResponseFactoryService.
  void background('bad-json', json({ ok: true }))
  void Effect.gen(function* () {
    const exec = yield* ExecutionContextService
    // @ts-expect-error ExecutionContextClient.runInBackground cannot use ResponseHeaders.
    yield* exec.runInBackground(responseHeader('X-Late', '1'))
    // @ts-expect-error ExecutionContextClient.schedule cannot use CookieService.
    yield* exec.schedule('late', lateCookie.set('1'))
  })
}

const failsWithDomainError = action(Effect.gen(function* () {
  yield* new TestDomainFailure()

  return yield* json({ ok: true })
}))

const failsWithPackageError = action(Effect.gen(function* () {
  yield* new NotFoundError({ resource: 'project' })

  return yield* json({ ok: true })
}))

{
  const { routes } = setupWeb(new Hono<TestEnv>(), {
    version: 'type-test',
    render: (page) => JSON.stringify(page),
  })

  routes.get('/core', usesCoreServices)
  routes.get('/missing', failsWithPackageError)
  // @ts-expect-error No database is configured.
  routes.get('/database', usesDatabase)
  // @ts-expect-error No auth client is configured.
  routes.get('/auth', usesAuthService)
  // @ts-expect-error Nothing provides TestMailer.
  routes.post('/mail', usesMailer)
  // @ts-expect-error TestDomainFailure is not one of the package's errors.
  routes.post('/domain', failsWithDomainError)

  routes
    .provide(Layer.succeed(TestMailer, TestMailer.of({ send: () => Effect.void })))
    .post('/mail', usesMailer)
}

{
  const { routes } = setupWeb(new Hono<TestEnv>(), {
    version: 'type-test',
    render: (page) => JSON.stringify(page),
    database: (context) => ({ name: context.env.DATABASE_NAME }),
    auth: { client: (_context, { db }) => ({ databaseName: db.name }), session: TestAuthSession },
  }).services({
    request: () => Layer.succeed(TestMailer, TestMailer.of({ send: () => Effect.void })),
  })

  routes
    .get('/database', usesDatabase)
    .get('/auth', usesAuthService)
    .post('/mail', usesMailer)
}

{
  const { routes } = setupWeb(new Hono<TestEnv>(), {
    version: 'type-test',
    render: (page) => JSON.stringify(page),
    database: (context) => ({ name: context.env.DATABASE_NAME }),
  })

  routes.get('/database', usesDatabase)
  // @ts-expect-error A database alone does not configure auth.
  routes.get('/auth', usesAuthService)
}

// The data cache is a service the setup provides, and it never adds failures.
declare const kv: Parameters<typeof kvCache>[0]

const usesCache = action(Effect.gen(function* () {
  const count = yield* cache('count', Effect.succeed(1), S.Number, { ttl: '1 minute' })

  return yield* json({ count })
}))

{
  const { routes } = setupWeb(new Hono<TestEnv>(), {
    version: 'type-test',
    render: (page) => JSON.stringify(page),
  })

  // @ts-expect-error Nothing provides CacheService.
  routes.get('/count', usesCache)
}

{
  const { routes } = setupWeb(new Hono<TestEnv>(), {
    version: 'type-test',
    render: (page) => JSON.stringify(page),
  }).services({ request: () => kvCache(kv) })

  routes.get('/count', usesCache)
}

// The user pages see unless auth.share declares one: id, name and image, the
// id of the session user's own type when it is a number, as Better Auth's
// serial ids are, and text otherwise.
type PublicUserOf<Web> = Web extends WebDeclaration<infer Types> ? Types['publicUser'] : never

{
  const serialUsers = sqliteTable('user', {
    id: integer('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    emailVerified: integer('email_verified', { mode: 'boolean' }).notNull(),
    image: text('image'),
    createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
  })
  const serial = setupWeb(new Hono<TestEnv>(), {
    version: 'type-test',
    render: (page) => JSON.stringify(page),
    auth: { session: betterAuthSession(tableSchema(serialUsers)) },
  })
  const textIds = setupWeb(new Hono<TestEnv>(), { version: 'type-test', render: (page) => JSON.stringify(page) })

  const serialUser: PublicUserOf<typeof serial> = { id: 1, name: 'Ada', image: null }
  // @ts-expect-error A serial id is a number.
  const serialAsText: PublicUserOf<typeof serial> = { id: '1', name: 'Ada', image: null }
  const textUser: PublicUserOf<typeof textIds> = { id: 'user-1', name: null, image: null }
  // @ts-expect-error Better Auth's default id is text.
  const textAsNumber: PublicUserOf<typeof textIds> = { id: 1, name: null, image: null }

  void [serialUser, serialAsText, textUser, textAsNumber]
}

// ============================================================================
// v2 Capability Boundaries (ReadDatabaseService, signedInUser, RequestMetaService,
// structural route policy builders, and cache() response-output exclusion)
// ============================================================================

{
  // dbRead statically omits mutation/transaction/batch methods from the DB client.
  const validRead = dbRead((db) => Promise.resolve(db.name))
  const readOnlyAction = action(Effect.gen(function* () {
    const name = yield* validRead

    return yield* json({ name })
  }))
  const badReadInsert = dbRead((db) => {
    // @ts-expect-error ReadDatabaseType omits insert() at compile time.
    return Promise.resolve(db.insert?.())
  })
  const badReadDelete = dbRead((db) => {
    // @ts-expect-error ReadDatabaseType omits delete() at compile time.
    return Promise.resolve(db.delete?.())
  })
  void [badReadInsert, badReadDelete]

  // signedInUser requires AuthUserService (provided by routes.authed() / RequireAuthLayer) and has E = never.
  const authedAction = action(Effect.gen(function* () {
    const auth = yield* signedInUser
    const userId: string = auth.user.id

    return yield* json({ userId })
  }))

  // RequestMetaService is lean: method/url/header/headers/raw, never env/query/json.
  const metaAction = action(Effect.gen(function* () {
    const meta = yield* RequestMetaService
    const method: string = meta.method
    const bearer = meta.header('authorization')
    // @ts-expect-error RequestMetaService does not expose raw Worker env bindings.
    void meta.env
    // @ts-expect-error RequestMetaService does not parse query parameters.
    void meta.query
    // @ts-expect-error RequestMetaService does not parse request bodies.
    void meta.json

    return yield* json({ method, bearer })
  }))

  // cache() rejects compute Effects that depend on response-output services (which break SWR).
  const badCachedHeader = cache(
    'bad-header',
    // @ts-expect-error cache() compute cannot use ResponseHeaders (breaks SWR background refresh).
    Effect.andThen(responseHeader('X-Bad', '1'), Effect.succeed(1)),
    S.Number,
    { ttl: '1 minute' }
  )
  void badCachedHeader

  const noDb = setupWeb(new Hono<TestEnv>(), {
    version: 'type-test',
    render: (page) => JSON.stringify(page),
  })
  // @ts-expect-error dbRead requires ReadDatabaseService, which setupWeb provides only with database.
  noDb.routes.get('/read-without-db', readOnlyAction)
  // @ts-expect-error signedInUser requires routes.authed() or RequireAuthLayer.
  noDb.routes.get('/authed-without-layer', authedAction)
  // RequestMetaService is in CoreServices on every route.
  noDb.routes.get('/meta', metaAction)

  // Structural builders provide AuthUserService + guard services cleanly.
  class TenantWitness extends Context.Service<TenantWitness, { readonly orgId: string }>()('test/TenantWitness') {}
  const withDb = setupWeb(new Hono<TestEnv>(), {
    version: 'type-test',
    render: (page) => JSON.stringify(page),
    database: (context) => ({ name: context.env.DATABASE_NAME }),
  })
  withDb.routes.get('/read-ok', readOnlyAction)
  withDb.routes.readOnly().get('/readonly-ok', readOnlyAction)
  // @ts-expect-error routes.readOnly() excludes DatabaseService, so actions using DatabaseService / dbMutation fail at compile time.
  withDb.routes.readOnly().get('/readonly-write-rejected', usesDatabase)
  withDb.routes.authed().get('/authed-ok', authedAction)
  withDb.routes
    .authed()
    .guarded(TenantWitness, Effect.gen(function* () {
      const auth = yield* signedInUser
      return TenantWitness.of({ orgId: auth.user.id })
    }))
    .sensitive()
    .get('/tenant-secret', action(Effect.gen(function* () {
      const auth = yield* signedInUser
      const tenant = yield* TenantWitness
      return yield* json({ userId: auth.user.id, orgId: tenant.orgId })
    })))
}

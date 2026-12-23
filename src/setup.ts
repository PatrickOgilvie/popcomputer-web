/** Application setup for @popcomputer/web. */

import { createMiddleware } from 'hono/factory'
import type { Hono } from 'hono'
import type { MiddlewareHandler, Env, Context } from 'hono'
import { Effect, type Config, type Layer, type Schema as S } from 'effect'
import { web } from './middleware.js'
import { activeSignInLimits, assertSignInLimitsConfig, signInLimitsStorageError, type RateLimiterName, type SignInLimitsConfig } from './effect/sign-in-limits.js'
import { originRefusal, securityHeaders, verifyOrigin, type SecurityHeadersConfig, type VerifyOriginConfig } from './security.js'
import type { WebConfig } from './types.js'
import { defaultPublicUserFor, loadUserMiddleware, shareAuthMiddleware, usersTableOf } from './effect/auth.js'
import { databaseDisposer, openWebContext } from './request-context.js'
import { readTestDatabase } from './effect/test-env.js'
import { observedRequestContext, pageCache, privateByDefault } from './page-cache.js'
import type {
  AuthService,
  DatabaseService,
  ReadDatabaseService,
  DatabaseType,
  AuthType,
  AuthUser,
  DefaultAuthUser,
} from './effect/services.js'
import type { DefaultPublicUserOf } from './effect/auth.js'
import type { WebDeclaration, WebTypes } from './effect/register.js'
import { checkEnv, EnvInvalid, validateEnvHosts, type EnvDeclaration } from './env.js'
import { POPCOMPUTER_OBSERVER_BINDING, emitRequestCompleted, observesRequests } from './effect/observer.js'
import { useSetup, webSetup } from './web-setup.js'
import {
  EffectRouteBuilder,
  applyRouteFactsByPath,
  assertUnsetApp,
  declareAppBindings,
  declareAppJobs,
  type BaseServices,
  type JobPreparation,
  type CoreServices,
} from './effect/routing.js'
import {
  cancelUnsentBodies,
  createEffectBridge,
  drainRequestBackground,
  getRequestExecutionContextClient,
  type EffectBridgeConfig,
} from './effect/bridge.js'
import {
  renderErrorResponse,
  type ErrorBoundaryConfig,
} from './effect/handler.js'
import { ForbiddenError, HttpError, NotFoundError } from './effect/errors.js'
import { discardUnreadBody } from './effect/body-limit.js'
import { assertBindingsConfig, type RouteBindingsConfig } from './effect/binding.js'
import type { PageSchemas } from './effect/pages.js'
import { getAppRouteRegistry } from './effect/route-registry.js'
import { keptFrom } from './privacy.js'
import { isFinished, replacingFinished } from './response-output.js'
import { withoutSharedCaching } from './effect/response-cache.js'
import {
  webJsonOf,
  type DeclaredAi,
  type DeclaredEventsJsonSource,
  type DeclaredMail,
  type DeclaredQueue,
  type WebJson,
} from './web-json.js'

/** Better Auth-compatible owner for deferred promise work. */
export interface AuthBackgroundTasks {
  readonly handler: (promise: Promise<unknown>) => void
}

/** Better Auth: the client, the signed-in user it decodes, and the user pages see. */
export interface WebAuthOptions<
  E extends Env,
  Auth,
  ClientServices,
  User,
  PublicUser extends object,
  SignInPath extends string = string,
> {
  /** Build the Better Auth server client at the request composition seam. */
  readonly client?: (c: Context<E>, services: ClientServices) => Auth
  /**
   * Decode Better Auth's session response into the signed-in user every action
   * sees (`authorize`, `currentUser`, `AuthUserService`). Defaults to Better
   * Auth's default user and session; an application that adds user fields
   * declares them here, and the user type follows.
   */
  readonly session?: S.Codec<User, unknown, never, never>
  /**
   * The user pages receive as `auth.user`, as an Effect Schema. The signed-in
   * user is encoded through it, so a field it does not name never reaches the
   * browser, and `WebPage` types `auth.user` from it. Defaults to `id`, `name`
   * and `image`, the id of `session`'s type when it is a number, as Better
   * Auth's serial ids are.
   */
  readonly share?: S.Codec<PublicUser, unknown, never, never>
  readonly sessionCookie?: string | readonly string[]
  /**
   * `'trusted'` reads a session from Better Auth's `session.cookieCache` for
   * its `maxAge`, and accepts that a session ended since still reads as
   * signed in. By default the session store is asked on every request, so a
   * sign-out, a ban or a password reset takes effect at once.
   */
  readonly sessionCookieCache?: 'trusted'
  /**
   * Where a signed-out visitor goes when a route needs a user: `authorize()`
   * and `RequireAuthLayer` redirect here. Defaults to `/login`.
   */
  readonly signInPath?: SignInPath
  /**
   * Where a signed-in visitor goes from a page for guests, such as the
   * sign-in page: `RequireGuestLayer` redirects here. Defaults to `/`.
   */
  readonly homePath?: SignInPath
  /**
   * Slow down password guessing: a Cloudflare Rate Limiting binding counts
   * each client address's sign-in, sign-up and password calls and each
   * account's sign-ins, and Better Auth's `rateLimit` table counts an
   * account's sign-ins before their passwords are checked, cooling it down
   * past `failures.max`.
   *
   * @example
   * signInLimits: { limiter: 'SIGN_IN_LIMITER', table: schema.rateLimit }
   */
  readonly signInLimits?: SignInLimitsConfig<RateLimiterName<E extends { Bindings: infer Bindings } ? Bindings : never>>
}

/** Security hardening: setupWeb's `security` option, and webDefaults'. */
export interface WebSecurityOptions {
  /**
   * CSRF defense in depth, on by default: a state-changing request whose
   * `Origin` (or `Referer`) names another site is refused with 403. A
   * request without either, such as a webhook or a server's, passes. List
   * other origins allowed to post, such as a native app's, in
   * `allowedOrigins` (see {@link VerifyOriginConfig}); `false` turns the
   * check off. It runs before the other framework middleware, so a refused
   * request costs no database or auth work.
   */
  readonly verifyOrigin?: VerifyOriginConfig | false
  /**
   * Headers every response gets unless it sets its own, on by default:
   * `X-Content-Type-Options: nosniff`, `Referrer-Policy:
   * strict-origin-when-cross-origin`, and framing refused
   * (`X-Frame-Options: DENY`, `frame-ancestors 'none'`), so another site
   * cannot frame a page to trick a visitor into clicking. `{ frames:
   * 'same-origin' }` lets the application frame its own pages; `false`
   * sends none of them.
   */
  readonly headers?: SecurityHeadersConfig | false
}

interface WebSetupOptions<E extends Env> extends WebConfig {

  /**
   * Additional middleware to run after the framework middleware.
   * These run in order after effectBridge. The page cache would answer
   * before them, so with any, pages are cached only with `pageCache: true`.
   * An error one throws, such as a `NotFoundError`, is answered with the
   * error page there, so it keeps the response policy: its Cache-Control,
   * security headers and the session's cookies.
   */
  middleware?: MiddlewareHandler<E>[]

  /** Security hardening. */
  security?: WebSecurityOptions

  /** Error component and environment policy for the shared error boundary. */
  errors?: ErrorHandlerConfig

  /**
   * The most bytes `validateRequest` and `betterAuthHandler` read of a
   * request body, 1 MiB unless set: a larger one is refused before it is
   * parsed, with a 413, or for a page's form, the form's `form` error. An
   * action that takes uploads raises it with `form(Schema, { bodyLimit })`,
   * or with `validateRequest(Schema, { bodyLimit })` after a check only some
   * visitors pass.
   */
  bodyLimit?: number

  /**
   * Cache static pages at the edge (default `true`, or `false` when
   * `middleware` is given, since a cached page is served before it runs).
   * Pages that read no bindings, headers or request state are served from
   * Cloudflare's Cache API until the next deploy; everything else renders
   * fresh. `false` turns the page cache off for the whole app.
   */
  pageCache?: boolean

  /**
   * Query parameter names permitted in edge page cache keys. Requests with any
   * other query string bypass the page cache (`X-Popweb-Cache: BYPASS`).
   */
  cacheQueryAllowlist?: ReadonlyArray<string> | ReadonlySet<string>

  /**
   * The Worker's vars and secrets, as `defineEnv` from
   * `@popcomputer/web/env` declares them. Each isolate checks its bindings
   * against it on its first request, Cron run or queue batch, before the
   * database and auth clients are made, and logs each failure once: a
   * missing or invalid value fails every request with `EnvInvalid`, naming
   * each one (outside development only that the server failed), and
   * `routes.scheduled`, `routes.queue` and `routes.run` reject with it.
   */
  env?: EnvDeclaration

  /**
   * Outbound hosts this application may call via `fetch()` without a
   * host-bound secret (e.g. unauthenticated public APIs or webhooks).
   */
  outbound?: {
    readonly hosts?: ReadonlyArray<string>
  }
}

/** The application's own services, which `web.services(...)` adds to every route. */
export interface WebServices<E extends Env, AppServices, RequestServices> {
  /**
   * Built once, on the first request an isolate serves, and shared by every
   * later request: configuration, clients that open no connection until
   * used, in-memory caches. Never request-bound I/O objects (D1, KV or
   * Hyperdrive handles, open sockets), which Workers forbid using from
   * another request. Effect `Config` reads the Worker's bindings, and a
   * missing one fails requests with a configuration error naming it. A
   * build that fails is retried by the next request.
   */
  readonly app?: Layer.Layer<AppServices, Config.ConfigError>
  /**
   * Built for each request, from its context and bindings, replacing an
   * application service with the same tag. Effect `Config` reads the
   * Worker's bindings here too.
   */
  readonly request?: (c: Context<E>) => Layer.Layer<RequestServices, Config.ConfigError>
}

/**
 * Flat configuration accepted by {@link setupWeb}.
 *
 * Every type the application uses is declared here once and inferred from
 * the values given: the database client, the Better Auth client, the
 * signed-in and public user, the Drizzle schema, route model bindings,
 * pages, shared props and flash data. `setupWeb`'s result carries them, and
 * registering it types the rest of the application.
 */
export interface WebSetupConfig<
  E extends Env = Env,
  DB extends object = never,
  Auth = never,
  User = DefaultAuthUser,
  PublicUser extends object = DefaultPublicUserOf<User>,
  Schema extends object = never,
  RouteBindings extends RouteBindingsConfig = never,
  Pages extends PageSchemas = never,
  SharedFields extends S.Struct.Fields = never,
  FlashFields extends S.Struct.Fields = never,
  Paths extends RoutePaths = RoutePaths,
> extends WebSetupOptions<E> {
  /**
   * Database factory function. Creates the database client for each request.
   * Leave it out for applications without persistence or with stateless auth.
   *
   * @example
   * ```typescript
   * database: (c) => createDb(c.env.DATABASE_URL)
   * ```
   */
  readonly database?: (c: Context<E>) => DB
  /**
   * Optional teardown for request-scoped databases returned by `database`.
   * When omitted, `setupWeb` calls `db[Symbol.asyncDispose]?.()` once the
   * request's background work, streamed responses, and runtime teardown have
   * settled. Externally owned databases supplied via `testEnv(..., { database })`
   * are not disposed.
   */
  readonly disposeDatabase?: (db: NoInfer<DB>) => Promise<void> | void
  /** Authentication. The client factory receives the request's database when one is configured. */
  // NoInfer: DB comes from `database` alone, never from the client's parameters.
  readonly auth?: WebAuthOptions<E, Auth, AuthClientServices<NoInfer<DB>>, User, PublicUser, NoInfer<RoutePath<Paths>>>
  /** The Drizzle schema route model binding reads tables and relations from. */
  readonly schema?: Schema
  /** Each route model binding's row parser, by route placeholder (`{project}`). */
  readonly bindings?: RouteBindings
  /** Each page component's props schema, which `render` checks and encodes props with. */
  readonly pages?: Pages
  /**
   * Every route's path, as `src/paths.ts` declares them. Routes registered on
   * `routes` must use one of them, so a path that is not declared is a type
   * error at its registration.
   */
  readonly paths?: Paths
  /**
   * Props shared with every page, besides `auth`, as an Effect Schema struct:
   * `share(key, value)` takes its fields, and `WebPage` types them.
   */
  readonly shared?: S.Struct<SharedFields>
  /**
   * The values `flash(key, value)` hands to the next page, as an Effect Schema
   * struct; the page's Inertia `flash` is typed from it.
   */
  readonly flash?: S.Struct<FlashFields>
  /**
   * The application's mail, as `defineMail` declares it. Declared here so
   * `web.toJson()` includes its binding, sender var and each kind of email.
   */
  readonly mail?: DeclaredMail
  /**
   * The application's AI tasks, as `defineAi` declares them. Declared here so
   * `web.toJson()` includes its binding, model var and each task.
   */
  readonly ai?: DeclaredAi
  /**
   * Queues the application sends to, as `queue(binding, Schema)` declares them.
   * Declared here so `web.toJson()` includes producer-only queues alongside
   * queues consumed via `routes.queue(...)`.
   */
  readonly queues?: ReadonlyArray<DeclaredQueue>
  /**
   * Custom product events, as `defineEvents` declares them. Declared here so
   * `web.toJson()` includes each event's name and payload schema.
   */
  readonly events?: DeclaredEventsJsonSource
}

/** The types a setup declares, as its result carries them for registration. */
export interface SetupTypes<
  E extends Env,
  DB,
  Auth,
  User,
  PublicUser,
  Schema,
  RouteBindings,
  Pages,
  SharedFields extends S.Struct.Fields,
  FlashFields extends S.Struct.Fields,
  Paths = never,
> extends WebTypes {
  readonly bindings: E extends { Bindings: infer Bindings } ? Bindings : never
  readonly database: DB
  readonly schema: Schema
  readonly auth: Auth
  readonly user: User
  readonly publicUser: PublicUser
  readonly routeBindings: RouteBindings
  readonly pages: Pages
  readonly shared: [SharedFields] extends [never] ? never : S.Struct.Type<SharedFields>
  readonly flash: [FlashFields] extends [never] ? never : S.Struct.Type<FlashFields>
  readonly paths: Paths
}

/** What the auth client factory receives: the database when one is configured. */
type AuthClientServices<DB> = [DB] extends [never]
  ? { readonly backgroundTasks: AuthBackgroundTasks }
  : { readonly db: DB; readonly backgroundTasks: AuthBackgroundTasks }

/**
 * The services routes can use under a setup: the core services, the database
 * and auth services when configured, and the services `web.services(...)` gives.
 */
export type WebRouteServices<HasDatabase extends boolean, Auth, CustomServices> =
  | CoreServices
  | (HasDatabase extends true ? DatabaseService | ReadDatabaseService : never)
  | ([Auth] extends [never] ? never : AuthService)
  | CustomServices

/** Route paths by name, as `src/paths.ts` declares them. */
export type RoutePaths = Readonly<Record<string, string>>

/** The paths `routes` registers on: the declared ones, or any path when none are. */
export type RoutePath<Paths extends RoutePaths> = [Paths] extends [never] ? string : Paths[keyof Paths]

/**
 * The configured application returned by {@link setupWeb}. It carries the
 * types its setup declares: register it once, and the rest of the
 * application is typed by them.
 *
 * @example
 * ```ts
 * declare module '@popcomputer/web' {
 *   interface Register {
 *     web: typeof web
 *   }
 * }
 * ```
 */
export interface WebApplication<
  E extends Env,
  Services = BaseServices,
  Types extends WebTypes = WebTypes,
  Path extends string = string,
> extends WebDeclaration<Types> {
  readonly app: Hono<E>
  /**
   * Registers the application's routes. An action registered here may use
   * exactly the services this setup provides; anything else is a type error
   * naming the missing service. `routes.toJson()` lists every route.
   */
  readonly routes: EffectRouteBuilder<E, Services, Path>
  /**
   * Give the application's own services, after the application is
   * registered, and receive the routes that may use them: an action
   * registered there may use them as it uses the database. Given here
   * rather than in `setupWeb`, a service layer's type is inferred even when
   * it reads `dbQuery`, `config` or `bound`, which `setupWeb`'s registration
   * types. Call it once.
   *
   * @example
   * export const { app, routes } = web.services({
   *   app: ProjectsLive,
   *   request: (c) => auditLogFor(c.env.KV),
   * })
   */
  services<AppServices = never, RequestServices = never>(
    services: WebServices<E, AppServices, RequestServices>
  ): {
    readonly app: Hono<E>
    readonly routes: EffectRouteBuilder<E, Services | AppServices | RequestServices, Path>
  }
  /**
   * What the application declares, as JSON: its vars, paths, pages, shared
   * props, flash values, mail, AI tasks, tables, queues, schedules, auth and
   * its route table as it stands, with every schema as JSON Schema.
   */
  toJson(): WebJson
}

/**
 * Configure an application with one flat, inferred setup object.
 *
 * Installs the framework middleware (page cache, database and auth clients,
 * Inertia rendering, session loading, the per-request Effect runtime) and the
 * shared error boundary on `app`, and returns the app, the routes to register
 * on, and the types the configuration declares.
 *
 * @example
 * ```ts
 * export const web = setupWeb(new Hono<Env>(), {
 *   version: createVersion(manifest),
 *   render: createTemplate({ title: 'My App' }),
 *   database: (c) => createDb(c.env.DATABASE_URL),
 *   schema,
 *   bindings: { workspace: schema.workspaces },
 *   pages,
 *   paths,
 *   auth: {
 *     client: (c, { db }) => createAuth({ db, secret: c.env.BETTER_AUTH_SECRET }),
 *     session: betterAuthSession(tableSchema(schema.user)),
 *   },
 * })
 *
 * declare module '@popcomputer/web' {
 *   interface Register {
 *     web: typeof web
 *   }
 * }
 *
 * // With services of the application's own; without, `export const { app, routes } = web`.
 * export const { app, routes } = web.services({ app: ClockLive })
 *
 * routes.get(paths.workspace, showWorkspace)
 * ```
 */
export function setupWeb<
  E extends Env = Env,
  DB extends object = never,
  Auth = never,
  User = DefaultAuthUser,
  PublicUser extends object = DefaultPublicUserOf<User>,
  Schema extends object = never,
  const RouteBindings extends RouteBindingsConfig = never,
  const Pages extends PageSchemas = never,
  SharedFields extends S.Struct.Fields = never,
  FlashFields extends S.Struct.Fields = never,
  const Paths extends RoutePaths = never,
>(
  app: Hono<E>,
  config: WebSetupConfig<
    E, DB, Auth, User, PublicUser, Schema, RouteBindings, Pages, SharedFields, FlashFields, Paths
  >
): WebApplication<
  E,
  WebRouteServices<[DB] extends [never] ? false : true, Auth, never>,
  SetupTypes<E, DB, Auth, User, PublicUser, Schema, RouteBindings, Pages, SharedFields, FlashFields, Paths>,
  RoutePath<Paths>
> {
  assertUnsetApp(app)
  assertSetupConfig(config)
  if (config.outbound?.hosts !== undefined) validateEnvHosts(config.outbound.hosts)
  if (config.auth?.signInLimits !== undefined) assertSignInLimitsConfig(config.auth.signInLimits)
  if (config.bindings !== undefined) {
    const users = usersTableOf(config.auth?.session, config.schema)

    assertBindingsConfig(config.bindings, config.schema, users, config.auth?.session !== undefined && users === undefined)
  }

  // The application's own services, which `web.services(...)` gives after
  // setup; requests read them from here.
  const services: ServiceSlots<E> = {}
  let servicesGiven = false

  const { middleware, prepareJob } = createSetupMiddleware(config, services, app)

  app.use('*', middleware)
  declareAppJobs(app, prepareJob)
  registerErrorHandlers(app, config.errors)

  declareAppBindings(app, { bindings: config.bindings, schema: config.schema })

  return {
    app,
    routes: new EffectRouteBuilder(app),
    toJson: () => webJsonOf(config, getAppRouteRegistry(app)),
    services: (given) => {
      if (servicesGiven) {
        throw new Error('web.services(...) was called twice: give every application service in one call.')
      }

      servicesGiven = true
      // SAFETY: the bridge provides these layers to every request, whose
      // services the returned routes' type adds.
      services.app = given.app as Layer.Layer<never, Config.ConfigError> | undefined
      services.request = given.request as ((c: Context<E>) => Layer.Layer<never, Config.ConfigError>) | undefined

      return { app, routes: new EffectRouteBuilder(app) }
    },
  }
}

/** What one application has checked: each bindings object once, and each different failure logged once. */
interface EnvChecks {
  readonly checked: WeakMap<object, EnvInvalid | null>
  readonly logged: Set<string>
}

function hasHostObserver(values: object): boolean {
  const value: unknown = Object.getOwnPropertyDescriptor(values, POPCOMPUTER_OBSERVER_BINDING)?.value

  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The failure for bindings the env declaration refuses, checked once per
 * bindings object. Each different failure is logged once, naming the vars
 * and secrets, since a production error page and its log line name none.
 */
function checkBindings(env: EnvDeclaration, bindings: unknown, { checked, logged }: EnvChecks): EnvInvalid | undefined {
  const values = typeof bindings === 'object' && bindings !== null ? bindings : {}
  const known = checked.get(values)

  if (known !== undefined) return known ?? undefined

  const problems = checkEnv(env, values, { acceptProxyHandles: hasHostObserver(values) })
  const result = problems.length === 0 ? null : EnvInvalid.of(problems)

  checked.set(values, result)
  if (result !== null && !logged.has(result.message)) {
    logged.add(result.message)
    Effect.runSync(Effect.logError(result.message))
  }

  return result ?? undefined
}

/** setupWeb's middleware, and how it readies a job's services with no request. */
interface SetupMiddleware<E extends Env> {
  readonly middleware: MiddlewareHandler<E>
  readonly prepareJob: (c: Context<E>) => Promise<JobPreparation>
}

/** Where `web.services(...)` puts the application's services for the bridge to read on each request. */
interface ServiceSlots<E extends Env> {
  app?: Layer.Layer<never, Config.ConfigError>
  request?: (c: Context<E>) => Layer.Layer<never, Config.ConfigError>
}

function createSetupMiddleware<
  E extends Env,
  DB extends object,
  Auth,
  User,
  PublicUser extends object,
  Schema extends object,
  RouteBindings extends RouteBindingsConfig,
  Pages extends PageSchemas,
  SharedFields extends S.Struct.Fields,
  FlashFields extends S.Struct.Fields,
>(
  config: WebSetupConfig<
    E, DB, Auth, User, PublicUser, Schema, RouteBindings, Pages, SharedFields, FlashFields
  >,
  services: ServiceSlots<E>,
  app: Hono<E>
): SetupMiddleware<E> {
  const webConfig: WebConfig = {
    version: config.version,
    render: config.render,
    ssr: config.ssr,
    history: config.history,
  }
  // Each application checks bindings against its own declaration, so another
  // application on the same bindings neither passes nor refuses them for it.
  const envChecks: EnvChecks = { checked: new WeakMap(), logged: new Set() }
  const envRefusal = (bindings: unknown): EnvInvalid | undefined =>
    config.env === undefined ? undefined : checkBindings(config.env, bindings, envChecks)

  /**
   * Give a request, or a job, its database, auth and sign-in limits, or the
   * failure that refuses every one: a Better Auth whose rate-limit storage
   * would delete the sign-in counts.
   */
  const prepareServices = (c: Context<E>): Error | undefined => {
    const requestCtx = openWebContext(c)
    const signInLimits = config.auth?.signInLimits
    requestCtx.signInLimits = signInLimits === undefined ? undefined : activeSignInLimits(signInLimits, c.env ?? {})
    const executionContext = getRequestExecutionContextClient(c)

    const backgroundTasks: AuthBackgroundTasks = {
      handler: executionContext.waitUntil,
    }

    // Set up database first (auth may depend on it). A test request may
    // bring its own database (testEnv's `database`).
    const testDatabase = readTestDatabase(c.env)
    // SAFETY: testEnv types the database as DatabaseType, which the
    // application's registration makes this setup's DB. A header the
    // factory reads keeps a route's own cache option from sharing responses.
    const db = testDatabase === undefined ? config.database?.(observedRequestContext(c, { reason: 'setup' })) : testDatabase as DB

    if (db !== undefined) {
      // SAFETY: Setup owns this request-scoped value and stores it under the matching private key, preserving the generic contract on retrieval.
      requestCtx.db = db as DatabaseType

      if (testDatabase === undefined) {
        const disposer = databaseDisposer(db, config.disposeDatabase)

        if (disposer !== undefined) {
          requestCtx.disposeDb = disposer
        }
      }
    }

    if (config.auth?.client !== undefined) {
      // SAFETY: AuthClientServices<DB> carries `db` exactly when `database`
      // is configured, which is when `db` is defined here; the conditional
      // type cannot be resolved for the generic DB inside this function.
      const createAuth = config.auth.client as (
        c: Context<E>,
        services: { readonly db?: DB; readonly backgroundTasks: AuthBackgroundTasks }
      ) => Auth

      const auth = createAuth(c, db === undefined ? { backgroundTasks } : { db, backgroundTasks })

      // Better Auth is built per request, from the request's bindings, so
      // this is the first point its options can be read: a rate-limit
      // storage that would delete the sign-in counts fails every request,
      // and every job, as a misconfigured env does.
      if (config.auth.signInLimits !== undefined) {
        const storageError = signInLimitsStorageError(Object.getOwnPropertyDescriptor(auth, 'options')?.value)

        if (storageError !== undefined) return storageError
      }

      // SAFETY: Setup owns this request-scoped value and stores it under the matching private key, preserving the generic contract on retrieval.
      requestCtx.auth = auth as AuthType
    }

    return undefined
  }

  // Middleware to wire db and auth into the typed request context
  // oxlint-disable-next-line effecttsgo/async-function -- Hono middleware and renderer contracts use native next()/Response promises; typed Effect work stays inside that request boundary.
  const setupServices: MiddlewareHandler<E> = createMiddleware<E>(async (c, next) => {
    reachedServices.add(c)
    try {
      const failure = prepareServices(c)

      if (failure !== undefined) throw failure

      await next()
    } finally {
      await drainRequestBackground(c)
    }
  })

  const reachedServices = new WeakSet<object>()

  const effectConfig: EffectBridgeConfig<E, never> = {
    // Read on each request, so services given after setup apply.
    get app() {
      return services.app
    },
    get services() {
      return services.request
    },
    schema: config.schema,
    bindings: config.bindings,
    pages: config.pages,
    shared: config.shared,
    flash: config.flash,
  }

  const bridge = createEffectBridge<E, never>(effectConfig)

  // The application's own middleware runs after a cached page is served, so
  // a page it would refuse is cached only when the application says so.
  const cachesPages = config.pageCache ?? (config.middleware ?? []).length === 0

  // The settings every request reads, resolved once.
  const setup = webSetup({
    errors: config.errors,
    signInPath: config.auth?.signInPath,
    homePath: config.auth?.homePath,
    bodyLimit: config.bodyLimit,
    sessionCookie: config.auth?.sessionCookie,
    schema: config.schema,
    bindings: config.bindings,
  })

  const middlewares: MiddlewareHandler<E>[] = [
    // First, so every member and the error page read the same settings, and
    // last to see the answer: a header the application's middleware read
    // after its route answered keeps that answer from shared caches too.
    // oxlint-disable-next-line effecttsgo/async-function -- Hono middleware and renderer contracts use native next()/Response promises; typed Effect work stays inside that request boundary.
    async (c, next) => {
      useSetup(c, setup)

      if (observesRequests(c.env)) {
        openWebContext(c).defenseObserved = true
      }

      // The route's facts, found by its path, for every member before the
      // route: the origin check answers a JSON route in JSON.
      applyRouteFactsByPath(app, c)

      await next()

      // A body the final answer will not send, as a HEAD request's or one a
      // later failure's answer replaced, would hold what it streams from forever.
      cancelUnsentBodies(c)

      if (keptFrom(c, 'route')) {
        const kept = withoutSharedCaching(c.res)

        // Hono's setter copies the old response's headers onto the new one,
        // so the shared headers would come back: clear it first.
        c.res = undefined
        c.res = kept
      }

      const webCtx = openWebContext(c)

      if (
        webCtx.defenseObserved === true &&
        webCtx.defenseEmitted !== true &&
        c.res !== undefined &&
        reachedServices.has(c)
      ) {
        await emitRequestCompleted(c.env, webCtx, c.req.method, c.res.status)
      }
    },
    // Before the rest, so every answer, whichever member gives it, waits for
    // the body nothing read.
    discardUnreadBodies<E>(),
    // Outermost, so they see every response, including the page cache's own.
    ...(config.security?.headers === false ? [] : [securityHeaders<E>(config.security?.headers ?? {})]),
    privateByDefault<E>(),
    // Before the page cache, whose copy of the bindings is new on every
    // request and whose hit would answer without them: a refused env fails
    // every request, a cached page's too.
    ...(config.env === undefined
      ? []
      : [
          ((c, next) => {
            const invalid = envRefusal(c.env)

            if (invalid !== undefined) throw invalid

            return next()
          }) satisfies MiddlewareHandler<E>,
        ]),
    // A cached page is served before db/auth setup, session lookup or rendering.
    ...(!cachesPages
      ? []
      : [
          pageCache<E>({
            version: config.version ?? '',
            cacheQueryAllowlist: config.cacheQueryAllowlist,
          }),
        ]),
    setupServices,
    web(webConfig),
    // Origin verification runs once the error page can render, before the
    // session lookup, so a refused request costs no database work and every
    // client gets the boundary's answer: an error page or the JSON envelope.
    ...(config.security?.verifyOrigin === false
      ? []
      : [refuseForeignOrigins<E>(config.security?.verifyOrigin ?? {}, config.errors)]),
    loadUserMiddleware<E>({
      sessionCookie: config.auth?.sessionCookie,
      sessionCookieCache: config.auth?.sessionCookieCache,
      // SAFETY: the registered AuthUser is this setup's User, the type
      // `auth.session` decodes; inside setupWeb the two are not yet related.
      session: config.auth?.session as S.Codec<AuthUser, unknown, never, never> | undefined,
    }),
    shareAuthMiddleware<E>({
      schema: config.auth?.share ?? defaultPublicUserFor(config.auth?.session),
    }),
    bridge.middleware,
    // A header the application's middleware reads keeps a route's own cache
    // option from sharing the response; `pageCache: true` still caches pages.
    ...(config.middleware ?? []).map((middleware): MiddlewareHandler<E> => (c, next) => middleware(observedRequestContext(c, { reason: 'setup' }), next)),
  ]

  // A job readies the services a request's middleware gives it, on a context
  // of its own: the settings, the database, auth, the Effect services. It
  // runs through no HTTP middleware, the application's included: it has no
  // request for them to answer.
  const prepareJob = (c: Context<E>): Promise<JobPreparation> => {
    useSetup(c, setup)

    const envError = envRefusal(c.env)

    if (envError !== undefined) return Promise.resolve({ failure: envError })

    let failure: Error | undefined

    try {
      failure = prepareServices(c)
    } catch (error) {
      return drainRequestBackground(c).then(() => {
        throw error
      })
    }

    if (failure !== undefined) {
      return drainRequestBackground(c).then(() => ({ failure }))
    }

    return bridge.prepare(c).then(
      (release) => ({
        // oxlint-disable-next-line effecttsgo/async-function -- JobPreparation.release settles native Worker/Effect promises at the Hono boundary.
        release: async () => {
          try {
            await release()
          } finally {
            await drainRequestBackground(c)
          }
        },
      }),
      (error: unknown) =>
        drainRequestBackground(c).then(() => {
          throw error
        })
    )
  }

  // A member's error is answered where it was thrown, so the members around
  // it, the response policy among them, still see the error page.
  return { middleware: sequence(middlewares, createErrorHandlers<E>(config.errors).onError), prepareJob }
}

/**
 * Middleware that runs `middlewares` in order, as one. Given `onError`, an
 * Error a member throws is answered through it at that member, as Hono
 * answers each middleware's, so the members before it see the answer.
 */
function sequence<E extends Env>(
  middlewares: readonly MiddlewareHandler<E>[],
  onError?: (error: Error, c: Context<E>) => Response | Promise<Response>
): MiddlewareHandler<E> {
  // oxlint-disable-next-line effecttsgo/async-function -- Hono middleware and renderer contracts use native next()/Response promises; typed Effect work stays inside that request boundary.
  return createMiddleware<E>(async (c, next) => {
    // Mirrors Hono's compose contract: next() resolves to void, wrapper
    // middleware observe downstream responses via c.res after awaiting it,
    // a middleware that returns a Response (without finalizing the context)
    // has that response adopted, and a thrown Error is answered at the
    // middleware that threw it — exactly like hono/compose.
    // oxlint-disable-next-line effecttsgo/async-function -- Hono middleware and renderer contracts use native next()/Response promises; typed Effect work stays inside that request boundary.
    const dispatch = async (i: number): Promise<void> => {
      if (i >= middlewares.length) {
        await next()

        return
      }

      let res: Response | void
      let failed = false
      let called = false

      try {
        // oxlint-disable-next-line effecttsgo/async-function -- Hono middleware and renderer contracts use native next()/Response promises; typed Effect work stays inside that request boundary.
        res = await middlewares[i](c, async () => {
          // As compose refuses it: the members after this one run once.
          if (called) throw new Error('next() called multiple times')

          called = true
          await dispatch(i + 1)
        })
      } catch (error) {
        if (!(error instanceof Error) || onError === undefined) throw error

        // oxlint-disable-next-line no-param-reassign -- Hono records the error a middleware threw on the context, as compose does.
        c.error = error

        // An error page replaces a finished answer whole. Hono builds a
        // response from the headers the context holds, and its setter copies
        // the current one's too: that answer's Location, and its cookies, the
        // flash cookie among them, which would show its messages twice. The
        // page starts from an empty response instead.
        const replacing = isFinished(c)

        if (replacing) {
          // oxlint-disable-next-line no-param-reassign -- Hono middleware replaces c.res to apply the framework's response policy.
          c.res = undefined
          // oxlint-disable-next-line no-param-reassign -- Hono middleware replaces c.res to apply the framework's response policy.
          c.res = new Response(null)
        }

        res = await onError(error, c)
        res = replacing ? replacingFinished(res) : res
        failed = true
      }

      if (res instanceof Response && (!c.finalized || failed)) {
        // oxlint-disable-next-line no-param-reassign -- Hono middleware replaces c.res to apply the framework's response policy.
        c.res = res
      }
    }

    await dispatch(0)

    // Return the response for proper propagation in forwarding/proxy scenarios
    return c.res
  })
}

/**
 * The response policy and security middleware setupWeb installs, for an
 * application that composes its own middleware stack: the security headers,
 * a Cache-Control for every response that states none (privateByDefault),
 * so Workers Cache never shares a page rendered for one visitor, and origin
 * verification, which refuses a cross-site request with a JSON 403. Register
 * it first, before web(), so it sees every response.
 *
 * @example
 * app.use('*', webDefaults({ verifyOrigin: { allowedOrigins: ['myapp://'] } }))
 * app.use('*', web({ version, render }))
 */
export function webDefaults<E extends Env>(options: WebSecurityOptions = {}): MiddlewareHandler<E> {
  return sequence([
    discardUnreadBodies<E>(),
    ...(options.headers === false ? [] : [securityHeaders<E>(options.headers ?? {})]),
    privateByDefault<E>(),
    ...(options.verifyOrigin === false ? [] : [verifyOrigin<E>(options.verifyOrigin ?? {})]),
  ])
}

/**
 * Read a request's body nothing read to its end before the answer goes, as
 * readBody does a refused one's. A client or proxy still sending the body
 * when the answer comes loses the connection: behind portless, Vite's dev
 * server answered a large post to a 404 with portless's 502 page, or never
 * finished.
 */
function discardUnreadBodies<E extends Env>(): MiddlewareHandler<E> {
  return (c, next) => next().then(() => discardUnreadBody(c.req.raw, c.res))
}

/** Origin verification answered through the error boundary. */
function refuseForeignOrigins<E extends Env>(
  verify: VerifyOriginConfig,
  errors: ErrorHandlerConfig | undefined
): MiddlewareHandler<E> {
  // oxlint-disable-next-line effecttsgo/async-function -- Hono middleware and renderer contracts use native next()/Response promises; typed Effect work stays inside that request boundary.
  return createMiddleware<E>(async (c, next) => {
    const refused = originRefusal(c, verify)

    if (refused === undefined) return next()

    const status = verify.status ?? 403
    const error = status === 403
      ? new ForbiddenError({ message: refused })
      : new HttpError({ status, message: refused })
    const webCtx = openWebContext(c)

    if (webCtx.defenseObserved === true || observesRequests(c.env)) {
      webCtx.defenseObserved = true
      webCtx.defenseRefusal = 'origin_refused'

      const response = await renderErrorResponse(error, c, errors)

      await emitRequestCompleted(c.env, webCtx, c.req.method, response.status)

      return response
    }

    return renderErrorResponse(error, c, errors)
  })
}

function assertSetupConfig(config: object): void {
  const auth: unknown = Object.getOwnPropertyDescriptor(config, 'auth')?.value

  if (auth instanceof Function) {
    throw new Error(
      'Invalid setupWeb configuration: pass the auth factory as auth.client.'
    )
  }

  if (Object.hasOwn(config, 'services')) {
    throw new Error(
      "Invalid setupWeb configuration: give the application's services after registering it, as `export const { app, routes } = web.services({ app, request })`."
    )
  }

  if (Object.hasOwn(config, 'effect')) {
    throw new Error(
      "Invalid setupWeb configuration: effect.services is now web.services({ request }), and schema and bindings are top-level options."
    )
  }
}

/**
 * Error handler configuration.
 */
export type ErrorHandlerConfig = ErrorBoundaryConfig

/**
 * The shared error boundary's `notFound` and `onError` handlers, which
 * `registerErrorHandlers` installs.
 *
 * @internal
 */
export function createErrorHandlers<E extends Env>(config: ErrorHandlerConfig = {}) {
  const notFound = (c: Context<E>) => {
    const webCtx = openWebContext(c)

    if (webCtx.defenseObserved === undefined && observesRequests(c.env)) {
      webCtx.defenseObserved = true
    }

    return renderErrorResponse(new NotFoundError({ resource: 'page' }), c, {
      ...config,
      log: false,
    }).then((response) =>
      webCtx.defenseObserved === true
        ? emitRequestCompleted(c.env, webCtx, c.req.method, response.status).then(() => response)
        : response
    )
  }

  const onError = (error: Error, c: Context<E>) => {
    const webCtx = openWebContext(c)

    if (webCtx.defenseObserved === undefined && observesRequests(c.env)) {
      webCtx.defenseObserved = true
    }

    return renderErrorResponse(error, c, config).then((response) =>
      webCtx.defenseObserved === true
        ? emitRequestCompleted(c.env, webCtx, c.req.method, response.status).then(() => response)
        : response
    )
  }

  return { notFound, onError }
}

/**
 * Registers error handlers on a Hono app.
 *
 * @example
 * ```ts
 * import { registerErrorHandlers } from '@popcomputer/web'
 *
 * registerErrorHandlers(app)
 * ```
 */
export function registerErrorHandlers<E extends Env>(
  app: Pick<Hono<E>, 'notFound' | 'onError'>,
  config: ErrorHandlerConfig = {}
): void {
  const { notFound, onError } = createErrorHandlers<E>(config)
  app.notFound(notFound)
  app.onError(onError)
}

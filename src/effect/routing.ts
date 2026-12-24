/**
 * Effect Route Builder
 *
 * Laravel-style routing with Effect handlers.
 */

import { Cause, Context as EffectContext, Duration, Effect, Exit, Layer, ManagedRuntime, Option, Predicate, Schema as S, Scope } from 'effect'
import { Context as HonoRequestContext } from 'hono'
import type { Context as HonoContext, ExecutionContext, Hono, MiddlewareHandler, Env } from 'hono'
import { renderErrorResponse, runEffectWithRuntime } from './handler.js'
import { observeOrLog } from './error-observer.js'
import { SharedComputations } from './responses.js'
import {
  bindingsConfiguration,
  buildContextLayer,
  disposeRequestRuntime,
  holdUntilSent,
  getEffectBridgeConfig,
  serviceRequestContext,
  setEffectBridgeConfig,
  type EffectBridgeConfig,
} from './bridge.js'
import {
  type AppError,
  NotFoundError,
  Redirect,
  RouteConfigurationError,
} from './errors.js'
import { openWebContext } from '../request-context.js'
import { handlerForAnyVisitor, isForAnyVisitor, Visitor } from '../visitor.js'
import { isDevelopment } from '../development.js'
import { setupOf } from '../web-setup.js'
import { finishResponse } from '../response-output.js'
import type { CookieService } from './cookies.js'
import type { Endpoint } from '../endpoint.js'
import type { EndpointAction } from './endpoint-action.js'
import type { ResponseHeaders } from './response-headers.js'
import { allowDefaultPageCache, defaultCacheControl, isPersonalRequest, observedRequestContext } from '../page-cache.js'
import { keptFrom, recordPrivacy } from '../privacy.js'
import {
  applyRouteCacheOption,
  isPartialReloadRequest,
  settlingPurges,
  type ResponseCachePurgeError,
  type ResponseCacheService,
  PendingPurges,
  makePendingPurges,
  PendingCacheTags,
  makePendingCacheTags,
  type CacheTag,
  type RouteCacheOptions,
} from './response-cache.js'
import { AuthUserService, DatabaseService, RequestMetaService, RequestService, type AuthUser, type DatabaseType, type ReadDatabaseService } from './services.js'
import { readOnlyDatabaseClient } from './database.js'
import { createGuestLayer, RequireAuthLayer, RequireGuestLayer } from './auth.js'
import { guard, isGuard, type GuardDecision } from './guard.js'
import { RouteRecords, routeModelsLayer, routeModelsOnce, type RouteModels } from './route-models.js'
import { workBeganLayer } from './work-began.js'
import {
  BindingsService,
  type AuthService,
  type BindingsType,
  type ExecutionContextService,
  type PageService,
  type RequestStateService,
  type ResponseFactoryService,
} from './services.js'
import { readTestLayer } from './test-env.js'
import {
  parseBindings,
  toHonoPath,
  bindingTableName,
  assertBindingColumns,
  assertRouteAccess,
  declaredModels,
  type BoundModelError,
  type BoundModels,
  type RouteBindingsConfig,
  type RouteModel,
} from './binding.js'
import type { PathParamName, PathTarget } from '../paths.js'
import type { RouteRegistry } from './route-registry.js'
import {
  accessOf,
  drawnOnServerByDefault,
  getAppRouteRegistry,
  getAppWorkflowRegistry,
  routeRowOf,
  type RouteAccess,
  type HttpMethod,
  type RouteMetadataJson,
  type RouteRow,
  type RouteVisitors,
  type WorkflowRegistry,
} from './route-registry.js'
import {
  executeWorkflowStep,
  type AnyWorkflowSpec,
  type ImplementedWorkflow,
  type WorkflowEffectRunner,
  type WorkflowStepCall,
  type WorkflowStepResult,
} from './workflow.js'
import { layerFactsOf } from './layer-facts.js'
import { actionInputOf } from './action.js'
import { isQueueDeclaration, type QueueDeclaration } from './queue.js'
import {
  ObservedDefenseHolder,
  ObservedFormHolder,
  ObservedValidationHolder,
  type ObservedFormHolderCell,
  type ObservedValidationHolderCell,
  emitRequestCompleted,
  notifyForeignRecord,
  observeFormCommitted,
  observesForeignRecords,
  observesForms,
  observesRequests,
} from './observer.js'
import {
  createObserverLogger,
  observerLoggerLayer,
  readRequestId,
  withObserverLogger,
} from './observer-logger.js'

/**
 * Type for Effect-based route handlers.
 * Expected failures must be one of the package's typed application errors.
 */
export type EffectHandler<R = never, E extends AppError = AppError> = Effect.Effect<
  Response | Redirect,
  E,
  R
>

/**
 * Services every route can use, whatever setupWeb configures.
 */
export type CoreServices =
  | RequestService
  | RequestMetaService
  | RequestStateService
  | ResponseCacheService
  | ResponseFactoryService
  | PageService
  | BindingsService
  | BoundModels
  | ExecutionContextService
  | PendingPurges
  | PendingCacheTags
  | CookieService
  | ResponseHeaders

/**
 * Every service the framework can provide to a route: the core services plus
 * the database and auth services. `effectRoutes(app)` assumes all of them;
 * the `routes` that setupWeb returns include only what it configures.
 */
export type BaseServices = CoreServices | DatabaseService | ReadDatabaseService | AuthService

/** The key a service tag declares, for naming it in a type error. */
type ServiceKey<Service> = Service extends { readonly key: infer Key extends string }
  ? Key
  : 'unnamed service'

/** The `_tag` of an error, for naming it in a type error. */
type ErrorTag<Failure> = Failure extends { readonly _tag: infer Tag extends string }
  ? Tag
  : 'untagged error'

/** The names of the route models among an Effect's requirements. */
type ModelName<Requirement> = Requirement extends RouteModel<infer K> ? K : never

/**
 * The route models a path provides, one for each `{placeholder}`, or every
 * model for a path the types cannot read.
 */
export type PathModels<Path extends string> = string extends Path
  ? RouteModel<string>
  : [PathParamName<Path>] extends [never]
    ? never
    : RouteModel<PathParamName<Path>>

/**
 * `unknown` when a route can run an action that needs `R` and fails with
 * `Err`; otherwise an object type naming what is wrong, which the action
 * cannot satisfy, so the compiler reports it at the registration.
 */
export type RouteActionCheck<R, Err, Services> = [ModelName<Exclude<R, Services>>] extends [never]
  ? [Exclude<R, Services>] extends [never]
    ? [Exclude<Err, AppError>] extends [never]
      ? unknown
      : {
          readonly unhandledErrors: ErrorTag<Exclude<Err, AppError>>
          readonly fix: "Answer each one in the action (Effect.catchTag), declare it in the endpoint's errors, or, for a failure the action cannot answer, such as another system being down, pipe that call through Effect.orDie, which answers 500 and reports it."
        }
    : {
        readonly missingServices: ServiceKey<Exclude<R, Services>>
        readonly fix: 'Configure the service: the database and auth in setupWeb, your own services with web.services({ app, request }), whose routes then accept it; or add it with routes.provide(layer).'
      }
  : {
      readonly missingRouteModels: ModelName<Exclude<R, Services>>
      readonly fix: "bound('name') reads the model a {name} placeholder in the route path loads: register the action, and any route a layer reading it guards, on a path, or under a prefix, that has one."
    }

/** A Cron Trigger's event, as the Worker's `scheduled` handler receives it. */
export interface ScheduledEvent {
  /** The cron expression that fired, as `wrangler.jsonc` lists it. */
  readonly cron: string
  /** When the run was scheduled, in milliseconds since the epoch. */
  readonly scheduledTime: number
}

/** One named Cron Trigger entry for `routes.scheduled({ ... })`. */
export interface ScheduleEntry<R = unknown, Err = unknown> {
  readonly cron: string
  readonly timeoutMs?: number
  readonly run: (event: ScheduledEvent) => Effect.Effect<unknown, Err, R>
}

/** Validates each named schedule entry individually against the builder's services. */
export type NamedSchedules<
  T extends Readonly<Record<string, ScheduleEntry>>,
  Services,
  Needs = never,
> = {
  readonly [K in keyof T]: T[K] extends {
    readonly cron: string
    readonly timeoutMs?: number
    readonly run: (event: ScheduledEvent) => Effect.Effect<unknown, infer Err, infer R>
  }
    ? {
        readonly cron: string
        readonly timeoutMs?: number
        readonly run: (event: ScheduledEvent) => Effect.Effect<unknown, Err, R> & RunCheck<R | Needs, Services>
      }
    : never
}

/** What a queue handler knows of the message it handles. */
export interface QueueMessageInfo {
  readonly id: string
  /** How many times the queue has delivered it, this time included. */
  readonly attempts: number
}

/** A message of a queue batch, as the Worker's `queue` handler receives it. */
export interface QueueMessage extends QueueMessageInfo {
  readonly body: unknown
  ack(): void
  retry(): void
}

/** A queue batch, as the Worker's `queue` handler receives it. */
export interface QueueBatch {
  readonly messages: ReadonlyArray<QueueMessage>
}

/**
 * The paths a prefixed group registers: the declared paths that start with
 * the prefix, or any path when the application declares none.
 */
export type PathsUnder<Path extends string, Prefix extends string> = string extends Path
  ? string
  : Extract<Path, Prefix | `${Prefix}/${string}`>

/**
 * The services only a request has: its input, its state, the page and the
 * response it answers with. A job, from `run`, `scheduled` or `queue`, has
 * none of them.
 */
type RequestOnlyServices =
  | RequestService
  | RequestStateService
  | PageService
  | ResponseFactoryService
  | CookieService
  | ResponseHeaders

/**
 * An Effect `routes.run`, `scheduled` and `queue` can run: one whose services
 * the routes provide, but for those only a request has.
 */
export type RunCheck<R, Services> = [ModelName<Exclude<R, Services>>] extends [never]
  ? [Extract<R, RequestOnlyServices>] extends [never]
    ? [Exclude<R, Services>] extends [never]
      ? unknown
      : {
          readonly missingServices: ServiceKey<Exclude<R, Services>>
          readonly fix: 'Configure the service: the database and auth in setupWeb, your own services with web.services({ app, request }), whose routes then accept it; or add it with routes.provide(layer).'
        }
    : {
        readonly requestOnlyServices: ServiceKey<Extract<R, RequestOnlyServices>>
        readonly fix: 'A job has no request: no input to validate, no cookies or headers, and no page or response to answer with. Pass what it needs as its input, from the route that sends it, and return a value.'
      }
  : {
      readonly missingRouteModels: ModelName<Exclude<R, Services>>
      readonly fix: 'routes.run has no route path, so it binds no models: load the record with dbQuery, or pass it to the Effect.'
    }

/**
 * Whether a Hono route pattern matches every request a later path would:
 * each of its `:param` segments matches any one segment, including the later
 * path's own placeholders, and a trailing `*` matches the rest.
 */
function patternMatches(pattern: string, path: string): boolean {
  const segments = pattern.split('/')
  const target = path.split('/')

  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i]

    if (segment === '*' && i === segments.length - 1) return target.length >= segments.length - 1
    if (i >= target.length) return false
    if (segment.startsWith(':')) {
      // A parameter with a pattern or that is optional may not match it.
      if (target[i] === '' || segment.includes('{') || segment.endsWith('?')) return false
      continue
    }
    if (segment !== target[i]) return false
  }

  return segments.length === target.length
}

/** The bindings and schema setupWeb declared for an app, which registration checks paths against. */
/** Whether a builder derived with provide, middleware, prefix or jsonApi, or one derived from it, registered anything. */
interface BuilderUse {
  used: boolean
  readonly parent: BuilderUse | undefined
  /** The call that derived it, as the error names it: `provide(...)`, `prefix('/api')`. */
  readonly how: string
}

/**
 * One application's routes: every row, whichever registry holds it, the
 * builders derived for it, and whether it has served a request. Hono builds
 * its router on the first request and takes no route after it, so the first
 * request seals the table, and checks that no derived builder was dropped.
 */
interface AppRoutes {
  readonly rows: RouteRow[]
  /** Each row's facts, in registration order, which setupWeb's members find by path. */
  readonly facts: Array<{ readonly row: RouteRow; readonly apply: RouteFacts }>
  readonly derived: BuilderUse[]
  served: boolean
  /** The dropped builder's error, null once the first request found none. */
  dropped: RouteConfigurationError | null | undefined
}

const appRoutes = new WeakMap<object, AppRoutes>()

/** The application's routes, sealed by its first request. */
function routesOfApp<E extends Env>(app: Hono<E>): AppRoutes {
  const existing = appRoutes.get(app)

  if (existing !== undefined) return existing

  const state: AppRoutes = { rows: [], facts: [], derived: [], served: false, dropped: undefined }

  appRoutes.set(app, state)
  app.use('*', (_c, next) => {
    state.served = true
    state.dropped ??= droppedBuilder(state.derived)

    if (state.dropped !== null) throw state.dropped

    return next()
  })

  return state
}

/**
 * What a request to a route needs known before the route's own middleware
 * runs, or anything before it fails: whether it answers JSON, the page its
 * form is on, and the most its body may have. Given the route's params.
 */
type RouteFacts = <E extends Env>(c: HonoContext<E>, params: Readonly<Record<string, string>>) => void


function routeFactsOf(route: RouteRow, registry: RouteRegistry): RouteFacts {
  // The page this route's form is on, which the first request looks up once
  // every route is registered, and keeps, none included.
  let formPage: { readonly page: string | null } | undefined

  return <E extends Env>(c: HonoContext<E>, params: Readonly<Record<string, string>>) => {
    const context = openWebContext(c)

    if (route.answers === 'json') context.jsonApi = true

    if (c.req.method !== 'GET') {
      formPage ??= { page: registry.formPageOf(route) ?? null }

      if (formPage.page !== null) context.formPage = fillPlaceholders(formPage.page, params)
    }

    context.routeBodyLimit = route.input?.options.bodyLimit
    context.routeSsr = route.ssr

    if (context.defenseObserved === true) {
      context.defenseRoute = {
        routeId: route.name ?? `${route.method} ${route.routePath}`,
        routePath: route.routePath,
        answers: route.answers,
        visitors: route.visitors,
        ...(route.sensitive === true && { sensitive: true }),
      }
      context.defenseRouteParams = params
    }
  }
}

/** Whether a route registered for `registered` answers a request's `method`. */
const answersMethod = (registered: string, method: string): boolean =>
  registered === method || registered === 'all' || (method === 'head' && registered === 'get')

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** A concrete path's params under a Hono pattern that `patternMatches` matched. */
function paramsOf(pattern: string, path: string): Record<string, string> {
  const target = path.split('/')

  return Object.fromEntries(pattern.split('/').flatMap((segment, index) =>
    segment.startsWith(':') ? [[segment.slice(1), safeDecodeURIComponent(target[index] ?? '')]] : []
  ))
}

/**
 * Set the facts of the route a request is for, found by matching its path
 * against the route table in registration order, as Hono does: for the
 * members of setupWeb's middleware, which run before the route is matched.
 *
 * @internal
 */
export function applyRouteFactsByPath<E extends Env>(app: Hono<E>, c: HonoContext<E>): void {
  const method = c.req.method.toLowerCase()
  const path = c.req.path
  const found = appRoutes.get(app)?.facts.find(({ row }) => answersMethod(row.method, method) && patternMatches(row.fullPath, path))

  found?.apply(c, paramsOf(found.row.fullPath, path))
}

/** The error for the first derived builder nothing registered on, or null. */
function droppedBuilder(derived: ReadonlyArray<BuilderUse>): RouteConfigurationError | null {
  const dropped = derived.find((use) => !use.used)

  return dropped === undefined ? null : RouteConfigurationError.builderDropped(dropped.how).atStartup()
}

/**
 * Refuse setupWeb on an app that has one, or whose routes were registered
 * before it, unchecked against the bindings it declares, before setupWeb
 * changes anything.
 *
 * @internal
 */
export function assertUnsetApp(app: object): void {
  if (appJobs.has(app)) {
    throw new Error('setupWeb was called on this app already: declare the application once, in one setupWeb, and register its routes on the routes it returns.')
  }

  const registered = appRoutes.get(app)?.rows.length ?? 0

  if (registered > 0) {
    throw new Error(`effectRoutes(app) registered ${registered === 1 ? 'a route' : `${registered} routes`} on this app before setupWeb, unchecked against the bindings it declares: register every route on the routes setupWeb returns.`)
  }
}

const declaredBindings = new WeakMap<object, { readonly bindings?: RouteBindingsConfig; readonly schema?: object }>()

/** Record setupWeb's bindings and schema, so routes registered on the app are checked against them. */
export function declareAppBindings(app: object, declared: { readonly bindings?: RouteBindingsConfig; readonly schema?: object }): void {
  declaredBindings.set(app, declared)
}

/**
 * What readying a job's services gave: the failure that refuses every job,
 * such as bindings the env declaration refuses, or what releases them once
 * the job's background work has settled.
 */
export type JobPreparation =
  | { readonly failure: Error }
  | { readonly release: () => Promise<void> }

type JobPreparer<E extends Env> = (c: HonoContext<E>) => Promise<JobPreparation>

/**
 * How each app's setupWeb readies a job's services on a context of the
 * job's own, kept for any app's Env: each is read back by that app's
 * builders, with its own.
 */
const appJobs = new WeakMap<object, (c: never) => Promise<JobPreparation>>()

/**
 * Record how setupWeb readies a job's services, so `run`, `scheduled` and
 * `queue` build them as a request's middleware would, with no request.
 */
export function declareAppJobs<E extends Env>(app: Hono<E>, prepare: JobPreparer<E>): void {
  appJobs.set(app, prepare)
}

/**
 * The path the route that `run` sends its Effects through answers on, for a
 * stack composed by hand, which has no setupWeb to ready a job's services.
 */
const RUN_PATH = '/__popweb/run'

/** An Effect waiting for `run`'s request, keyed by that request, with the builder's layers. */
interface RunJob {
  readonly effect: Effect.Effect<unknown, unknown, never>
  readonly layers: Layer.Layer<never, AppError, never>
  readonly done: (exit: Exit.Exit<unknown, unknown>) => void
}

/**
 * The services testEnv gave the route, which the runner gives its job over
 * the builder's layers, as a route gives them over its own.
 */
const GivenByTest = EffectContext.Reference<EffectContext.Context<never>>('@popcomputer/web/GivenByTest', {
  defaultValue: () => EffectContext.empty(),
})

/**
 * A job with the builder's layers, built for it and released after it, and
 * testEnv's services over them. A finalizer that dies is reported, and never
 * changes the job's result.
 */
function withJobLayers(job: RunJob): Effect.Effect<unknown, unknown> {
  return Effect.flatMap(GivenByTest, (tests) =>
    Effect.acquireUseRelease(
      Scope.make(),
      (scope) => Effect.flatMap(Layer.buildWithScope(job.layers, scope), (built) =>
        Effect.provide(job.effect, EffectContext.merge(built, tests))
      ),
      (scope, exit) => Scope.close(scope, exit).pipe(Effect.catchCause((cause) => observeOrLog({
        source: 'framework',
        handling: 'unhandled',
        kind: 'defect',
        error: Cause.squash(cause),
        metadata: { operation: 'release' },
      }, 'Releasing a service failed')))
    )
  )
}

const runJobs = new WeakMap<Request, RunJob>()
const appsWithRunner = new WeakSet<object>()

/**
 * The Worker's execution context, noting each promise handed to `waitUntil`
 * in `handed` as well, so a queue message is acknowledged after them.
 */
function noting(ctx: ExecutionContext, handed: Promise<unknown>[]): ExecutionContext {
  const noted = {
    waitUntil: (promise: Promise<unknown>) => {
      handed.push(promise)
      ctx.waitUntil(promise)
    },
    passThroughOnException: () => ctx.passThroughOnException(),
    get props(): unknown {
      return ctx.props
    },
    // The Workers Cache purge API, which the response cache reads from it.
    get cache(): unknown {
      return Reflect.get(ctx, 'cache')
    },
  }

  return noted
}

/** A job's value, or its failure thrown, as `run` rejects with it. */
function jobResult<A>(exit: Exit.Exit<A, unknown>): A {
  if (Exit.isFailure(exit)) throw Cause.squash(exit.cause)

  return exit.value
}

/**
 * Ends `run`'s job with a failure the framework found outside the job, such
 * as bindings the env declaration refuses before it or a failed purge of
 * what it changed after it, so `run` rejects with it rather than with the
 * error page's status. A no-op for any request that is not `run`'s.
 *
 * @internal
 */
export function failRun(request: Request, error: unknown): void {
  runJobs.get(request)?.done(Exit.fail(error))
}

/**
 * An action a route with `Services` can run, under layers that need the
 * route models `Needs`.
 */
export type RouteAction<R, Err, Services, Needs = never> = Effect.Effect<Response | Redirect, Err, R> &
  RouteActionCheck<R | Needs, Err, Services>

/** A route path with its placeholders filled from the request's parameters: `{project}` and `{project:slug}` by `project`. */
function fillPlaceholders(path: string, params: Readonly<Record<string, string>>): string {
  return path.replace(/\{(\w+)(?::\w+)?\}/g, (placeholder, name: string) => {
    const value = params[name]

    return value === undefined ? placeholder : encodeURIComponent(value)
  })
}

/**
 * The action as the route runs it. RouteActionCheck rejects, at the call
 * site, any action whose failures are not AppError, so registered actions
 * fail only with AppError.
 */
function checkedAction<R, Err, Services, Needs>(
  action: RouteAction<R, Err, Services, Needs>
): Effect.Effect<Response | Redirect, AppError, R> {
  // SAFETY: see above; an action with other failures does not compile.
  return action as Effect.Effect<Response | Redirect, AppError, R>
}

/**
 * A declared path whose placeholders the route's own path provides: a page
 * the route's form can be on.
 */
export type FormPage<RoutePath extends string, Paths extends string> = Paths extends unknown
  ? [PathParamName<Paths>] extends [never]
    ? Paths
    : [Exclude<PathParamName<Paths>, PathParamName<RoutePath>>] extends [never]
      ? Paths
      : never
  : never

/** A route's options, with its form's page one of the declared paths its placeholders fill. */
export type RouteOptionsFor<RoutePath extends string, Paths extends string> =
  Omit<EffectRouteOptions, 'form'> & { readonly form?: FormPage<RoutePath, Paths> }

/**
 * Route-level configuration options.
 */
export interface EffectRouteOptions {
  /**
   * Validate route params with the provided schema.
   * Invalid values will return a 404 before the handler runs.
   *
   * @example
   * ```typescript
   * effectRoutes(app).get(
   *   '/projects/{project}',
   *   showProject,
   *   { params: S.Struct({ project: uuid }) }
   * )
   * ```
   */
  params?: S.Codec<unknown, unknown, never, never>
  /**
   * The page this route's form is on, which a failed form goes back to when
   * the request names no page of this site as its Referer, as a test that
   * posts without visiting the page first does. Its placeholders come from
   * this route's own. Without it, a route whose path also has a page (a
   * GET route) goes back to that page, and any other goes to `/`. An action
   * that declares its input with `form(Schema)` gives its page there,
   * `form(Schema, { page })`; this option is for one that reads its input
   * with `validateRequest`.
   *
   * @example
   * ```typescript
   * routes.post(paths.bookSlot, bookSlot, { form: paths.slots })
   * ```
   */
  form?: string
  /**
   * Named route for reverse routing and test helpers.
   *
   * @example
   * ```typescript
   * effectRoutes(app).get(
   *   '/projects/{project}',
   *   showProject,
   *   { name: 'projects.show' }
   * )
   * ```
   */
  name?: string
  /**
   * Leave unset for the default page cache: a page that reads no bindings,
   * headers or request state is cached at the edge until the next deploy.
   *
   * `'private'` renders this route for every request, for pages whose
   * output changes without the framework seeing it (external fetches, the
   * current time): only the visitor's browser keeps the page, and checks
   * back each time (`Cache-Control: private, no-cache`). `'no-store'` keeps
   * it out of every cache, the browser's included, for a page only its link
   * should show, such as a signed preview.
   *
   * An object caches this route's responses for a fixed time via Cloudflare
   * Workers Cache instead, data reads included. Applied to successful
   * GET/HEAD responses only; partial reloads, signed-in requests and
   * responses that set a cookie are marked no-store, and stored responses
   * vary on X-Inertia and Cookie, so a visitor with cookies never receives
   * the copy visitors without cookies share. Requires
   * `"cache": { "enabled": true }` in wrangler config.
   */
  cache?: RouteCacheOptions | 'private' | 'no-store'
  /**
   * After this route's effect succeeds (any Redirect, including the one
   * `redirectNow` leaves with, or a Response below 400), purge these Workers
   * Cache tags. `true` purges the record of each
   * of the route's model bindings, the tag every cached page that reads it
   * carries (see recordCacheTag), and the table of its last binding:
   * PUT /projects/{project} purges `projects:{id}` and `projects`. Records
   * the action changes that the route does not name, it purges with
   * `purgeCache(...tags)`.
   */
  purges?: true | readonly CacheTag[]
  /**
   * Whether its pages are drawn on the server on a first load, when setupWeb
   * has an `ssr`. Left out, a page guests reach is drawn on the server and
   * one only signed-in visitors reach (`RequireAuthLayer`) in the browser.
   * `false` for a public page built around a library that needs the
   * browser, such as a map; `true` for a signed-in page whose first paint
   * matters.
   *
   * @example
   * ```typescript
   * routes.get(paths.storeMap, showStoreMap, { ssr: false })
   * ```
   */
  ssr?: boolean
  /**
   * Mark this route as sensitive (e.g. admin, billing, credential, or security
   * routes). Emitted in `web.toJson().routes[].sensitive` and included in
   * `POPCOMPUTER_OBSERVER.requestCompleted` events.
   */
  sensitive?: boolean
}

const BODYLESS_METHODS = new Set(['GET', 'HEAD'])

/** Methods that read and change nothing, whose forms, a search's, an observer is never told of. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * The action, and once a page it answers succeeds, the records its route read
 * and the tags it added with tagCache, handed to `record` for the page's
 * Cache-Tag.
 */
function recordingTags<A, Err, R>(
  effect: Effect.Effect<A, Err, R>,
  hasModels: boolean,
  record: (tags: readonly string[]) => void
): Effect.Effect<A, Err | BoundModelError, R | RouteRecords | PendingCacheTags> {
  return effect.pipe(
    Effect.tap((result) =>
      result instanceof Response && result.status >= 200 && result.status < 300
        ? Effect.gen(function* () {
            const records = hasModels ? yield* Effect.flatMap(RouteRecords, (route) => route.tags) : []
            const added = yield* Effect.flatMap(PendingCacheTags, (pending) => pending.take)

            record([...new Set([...records, ...added])])
          })
        : Effect.void
    )
  )
}

/**
 * The tags a route purges once its action succeeds: those it declares, or
 * for `purges: true` its records' and the table the last of them is in,
 * which a write to it changes.
 */
function routePurgesOf(
  purges: RouteRow['purges'],
  route: RouteModels
): Effect.Effect<readonly string[], BoundModelError, RouteRecords> {
  if (purges !== 'records') return Effect.succeed(purges)

  const written = route.modelBindings[route.modelBindings.length - 1]
  const writtenTable = written ? [bindingTableName(written, route.configuredBindings, route.schema)] : []

  return Effect.map(Effect.flatMap(RouteRecords, (records) => records.tags), (tags) => [...tags, ...writtenTable])
}

/** Whether an action's answer is a success: any redirect, or a response below 400. */
const answeredWithSuccess = (result: Response | Redirect): boolean =>
  result instanceof Redirect || result.status < 400

/** Whether the request's path parameters decode with the route's params schema, when it has one. */
function paramsMatch<E extends Env>(c: HonoContext<E>, schema: S.Codec<unknown, unknown, never, never> | undefined): boolean {
  if (schema === undefined) return true

  const params = c.req.param()

  return Exit.isSuccess(S.decodeUnknownExit(schema)(S.is(S.String)(params) ? {} : params))
}

/** The placeholders whose values `schema`'s fields refuse, or every placeholder when it has no fields to read. */
function malformedParamsOf(params: Readonly<Record<string, string>>, schema: S.Codec<unknown, unknown, never, never> | undefined): string[] {
  const fields: unknown = Predicate.hasProperty(schema, 'fields') ? schema.fields : undefined

  if (!Predicate.isObject(fields)) return Object.keys(params)

  return Object.keys(params).filter((name) => {
    const field: unknown = Predicate.hasProperty(fields, name) ? fields[name] : undefined

    // SAFETY: a field of the route's params schema, which decodes a placeholder's string with no services.
    return S.isSchema(field) && !Exit.isSuccess(S.decodeUnknownExit(field as S.Codec<unknown, unknown, never, never>)(params[name]))
  })
}

/**
 * Whether a route's response depends on what no shared cache's key holds:
 * it is someone's own, or producing it read a header, a cookie or request
 * state, such as an API key a route's own layer reads.
 */
function hasPrivateRequestState<E extends Env>(c: HonoContext<E>): boolean {
  return isPersonalRequest(c) || keptFrom(c, 'route')
}



/**
 * Effect Route Builder with layer composition.
 */
/**
 * Who the provided layers let reach a route's action, as the framework's
 * `RequireAuthLayer`, `RequireGuestLayer` or a `createGuestLayer` layer
 * among them says.
 */
/** Structural route access/caching policy tracked directly on `EffectRouteBuilder`. */
interface RouteBuilderPolicy {
  readonly visitors?: 'signed-in' | 'guests'
  readonly guards: number
  readonly sensitive: boolean
  readonly dbAccess?: 'none' | 'read' | 'write'
}

const EMPTY_ROUTE_POLICY: RouteBuilderPolicy = { guards: 0, sensitive: false }

function visitorsOf(
  layers: ReadonlyArray<Layer.Layer<never, unknown, unknown>>,
  policy: RouteBuilderPolicy = EMPTY_ROUTE_POLICY
): RouteVisitors {
  if (policy.visitors !== undefined) return policy.visitors

  for (const layer of layers) {
    const facts = layerFactsOf(layer)

    if (facts.has('signed-in')) return 'signed-in'
    if (facts.has('guests')) return 'guests'
  }

  return 'anyone'
}

export class EffectRouteBuilder<
  E extends Env,
  Services = BaseServices,
  /** The paths routes may be registered on: setupWeb's `paths`, or any path. */
  Path extends string = string,
  /** The route models the provided layers read with `bound()`, which each route's path must bind. */
  Needs = never
> {
  constructor(
    private readonly app: Hono<E>,
    private readonly layers: Layer.Layer<never, AppError, never>[] = [],
    private readonly pathPrefix: string = '',
    private readonly bridgeConfig?: EffectBridgeConfig<E, never>,
    private readonly registry: RouteRegistry = getAppRouteRegistry(app),
    private readonly middlewares: MiddlewareHandler<E>[] = [],
    /** Whether every request to these routes is a JSON client (`jsonApi()`). */
    private readonly answersJson: boolean = false,
    /** How this builder was derived, which a registration on it marks used; none for a root. */
    private readonly use: BuilderUse | undefined = undefined,
    /** Structural policy set via `authed()`, `guest()`, `guarded()`, `sensitive()`. */
    private readonly policy: RouteBuilderPolicy = EMPTY_ROUTE_POLICY
  ) {
    routesOfApp(app)
    this.installRunner()
  }

  /** Record a builder derived from this one, which the first request checks something registered on. */
  private derive(how: string): BuilderUse {
    const use: BuilderUse = { used: false, parent: this.use, how }

    routesOfApp(this.app).derived.push(use)

    return use
  }

  /** Mark this builder, and those it was derived from, used. */
  private markUsed(): void {
    for (let use = this.use; use !== undefined && !use.used; use = use.parent) use.used = true
  }

  /**
   * The route `run` sends its Effects through, registered once per app,
   * before any of the application's routes. It answers 404 to any request
   * but `run`'s own, which carries its Effect by identity.
   */
  private installRunner(): void {
    if (appsWithRunner.has(this.app) || appJobs.has(this.app)) return

    appsWithRunner.add(this.app)

    const runner = Effect.gen(function* () {
      const request = yield* RequestService
      const job = runJobs.get(request.raw())

      if (!job) return yield* new NotFoundError({ resource: 'page' })

      const exit = yield* Effect.exit(withJobLayers(job))
      job.done(exit)

      return new Response(null, { status: Exit.isSuccess(exit) ? 204 : 500 })
    })

    const base = new EffectRouteBuilder<E, Services, Path, Needs>(this.app, [], '', this.bridgeConfig, this.registry, [])

    // The runner's own row, which no listing of the application's routes holds.
    const route = routeRowOf({ method: 'get', path: RUN_PATH, honoPath: RUN_PATH, fullPath: RUN_PATH, bindings: [], prefix: '', cache: 'private', pageCache: false })

    this.app.get(RUN_PATH, base.createHandler(runner, route))
  }

  /**
   * Run an Effect with the application's services outside a request, such as
   * in a Cron Trigger or a Queue consumer: the database, `services`, `Config`
   * from the bindings and `background()` work as they do in an action, with
   * this builder's provided layers. Resolves with the Effect's value and
   * rejects with its failure, or with the failure of the purge it asked for
   * with `purgeCache`. A test passes `testEnv(layer, bindings)` as
   * `env`, so its fakes, clock and database apply.
   *
   * @example
   * export default {
   *   fetch: app.fetch,
   *   scheduled: async (_event, env, ctx) => {
   *     await routes.run(expireHolds, env, ctx)
   *   },
   * }
   */
  async run<A, Err, R>(
    effect: Effect.Effect<A, Err, R> & RunCheck<R | Needs, Services>,
    // Partial, so a test passes testEnv's bindings and its layer applies; a
    // binding the Effect reads that is missing fails as it does in a request.
    env: Partial<E['Bindings']>,
    executionCtx?: ExecutionContext
  ): Promise<A> {
    this.markUsed()

    return this.runWithLayers(effect, env, executionCtx, this.layers)
  }

  private async runWithLayers<A, Err, R>(
    effect: Effect.Effect<A, Err, R>,
    env: Partial<E['Bindings']>,
    executionCtx: ExecutionContext | undefined,
    layers: ReadonlyArray<Layer.Layer<never, AppError, never>>
  ): Promise<A> {
    // SAFETY: setupWeb declared it for this app, whose Env this builder has.
    const prepare = appJobs.get(this.app) as JobPreparer<E> | undefined

    if (prepare === undefined) return this.runThroughRequest(effect, env, executionCtx, layers)

    // A job has no request. Its context carries the bindings and the Worker's
    // execution context to the factories setupWeb builds services with.
    const c = new HonoRequestContext<E>(new Request('http://localhost/'), { env, executionCtx })
    const prepared = await prepare(c)

    if ('failure' in prepared) throw prepared.failure

    try {
      return await this.runPreparedWithLayers(c, effect, layers)
    } finally {
      await prepared.release()
    }
  }

  private async runPreparedWithLayers<A, Err, R>(
    c: HonoRequestContext<E>,
    effect: Effect.Effect<A, Err, R>,
    layers: ReadonlyArray<Layer.Layer<never, AppError, never>>
  ): Promise<A> {
    const observerLogger = createObserverLogger(c.env, { isRequest: false })
    const requestLayer = openWebContext(c).requestLayer ?? Layer.empty
    let fullLayer: Layer.Layer<never, AppError, never> = withObserverLogger(
      Layer.mergeAll(
        requestLayer,
        Layer.succeed(PendingPurges, makePendingPurges()),
        Layer.succeed(PendingCacheTags, makePendingCacheTags()),
        workBeganLayer(openWebContext(c).testServices)
      ),
      observerLogger
    )

    for (const layer of layers) {
      fullLayer = Layer.provideMerge(layer, fullLayer)
    }

    // testEnv's services replace those the builder provides, as in a route.
    const testServices = openWebContext(c).testServices

    if (testServices !== undefined) {
      fullLayer = Layer.provideMerge(Layer.succeedContext(testServices), fullLayer)
    }

    if (observerLogger !== undefined && (layers.length > 0 || testServices !== undefined)) {
      fullLayer = withObserverLogger(fullLayer, observerLogger)
    }

    // What the job names with purgeCache is purged once it succeeds, or once
    // it fails after a write committed; a failed purge after a success fails
    // its run, so the queue retries and the cron fails.
    const job = settlingPurges(effect, { succeeded: () => true })

    // One runtime holds the job's services, the builder's scoped layers
    // among them, until the background work it started has settled.
    // SAFETY: RunCheck admits only Effects whose services this builder's
    // routes provide, which the layers above are.
    const runtime = ManagedRuntime.make(fullLayer as Layer.Layer<R | PendingPurges | ResponseCacheService, unknown>)
    let exit: Exit.Exit<A, unknown>

    try {
      exit = await runtime.runPromiseExit(job)
    } finally {
      await disposeRequestRuntime(c, runtime)
    }

    return jobResult(exit)
  }

  /**
   * `run` on a stack composed by hand, which has no setupWeb to ready a
   * job's services: a request to a route of its own carries the job through
   * the application's middleware.
   */
  private async runThroughRequest<A, Err, R>(
    effect: Effect.Effect<A, Err, R>,
    env: Partial<E['Bindings']>,
    executionCtx?: ExecutionContext,
    layers: ReadonlyArray<Layer.Layer<never, AppError, never>> = this.layers
  ): Promise<A> {
    let provided: Layer.Layer<never, AppError, never> = Layer.empty

    for (const layer of layers) {
      provided = Layer.provideMerge(layer, provided)
    }

    const request = new Request(`http://localhost${RUN_PATH}`)
    let result: Exit.Exit<unknown, unknown> | undefined

    runJobs.set(request, {
      // SAFETY: RunCheck admits only Effects whose services this builder's
      // routes provide; the runner route runs with the setup's services and
      // gives it this builder's layers.
      effect: effect as Effect.Effect<unknown, unknown, never>,
      layers: provided,
      done: (exit) => {
        result = exit
      },
    })

    try {
      const response = await this.app.fetch(request, env, executionCtx)

      if (result === undefined) {
        throw new Error(`routes.run could not reach its route; the app answered ${response.status}. Register catch-all routes after setupWeb.`)
      }

      // The route answers 204 once the job and what follows it, such as its
      // purges, have succeeded; any other answer means something after the
      // job failed.
      if (Exit.isSuccess(result) && response.status !== 204) {
        throw new Error(`routes.run's Effect succeeded, but its route answered ${response.status}: the work after it, such as a cache purge, failed.`)
      }
    } finally {
      runJobs.delete(request)
    }

    // SAFETY: the job's exit is the exit of `effect`, whose success is A.
    return jobResult(result) as A
  }

  /**
   * The Worker's `scheduled` handler: runs the Effect `job` returns for each
   * Cron Trigger with the application's services, as `run` does, so a failed
   * run rejects and the platform records it. A test calls the handler with
   * the event and `testEnv`'s bindings.
   *
   * @example
   * export default {
   *   fetch: app.fetch,
   *   scheduled: routes.scheduled((event) => event.cron === '0 3 * * *' ? forgetAbandonedOrders : Effect.void),
   * }
   *
   * // In a test:
   * await worker.scheduled({ cron: '0 3 * * *', scheduledTime: Date.now() }, testEnv(time.layer, testBindings))
   */
  scheduled<Err, R>(
    job: (event: ScheduledEvent) => Effect.Effect<unknown, Err, R> & RunCheck<R | Needs, Services>
  ): (event: ScheduledEvent, env: Partial<E['Bindings']>, executionCtx?: ExecutionContext) => Promise<void>
  scheduled<const Schedules extends Readonly<Record<string, ScheduleEntry>>>(
    schedules: Schedules & NamedSchedules<Schedules, Services, Needs>
  ): (event: ScheduledEvent, env: Partial<E['Bindings']>, executionCtx?: ExecutionContext) => Promise<void>
  scheduled(
    jobOrSchedules:
      | ((event: ScheduledEvent) => Effect.Effect<unknown, unknown, unknown>)
      | Readonly<Record<string, ScheduleEntry>>
  ): (event: ScheduledEvent, env: Partial<E['Bindings']>, executionCtx?: ExecutionContext) => Promise<void> {
    this.markUsed()

    if (typeof jobOrSchedules === 'function') {
      return async (event, env, executionCtx) => {
        // SAFETY: the callback overload verified RunCheck<R | Needs, Services>.
        await this.run(
          jobOrSchedules(event) as Effect.Effect<unknown, unknown, never> & RunCheck<Needs, Services>,
          env,
          executionCtx
        )
      }
    }

    const entries = Object.entries(jobOrSchedules)

    for (const [name, entry] of entries) {
      this.registry.recordSchedule({ name, cron: entry.cron })
    }

    return async (event, env, executionCtx) => {
      const matching = entries.filter(([, entry]) => entry.cron === event.cron)

      if (matching.length === 0) return

      const prepare = appJobs.get(this.app) as JobPreparer<E> | undefined
      const failures: unknown[] = []

      const observeOutside = async (
        name: string,
        cron: string,
        error: unknown,
        testServices?: EffectContext.Context<never>
      ): Promise<void> => {
        const baseLayer = Layer.succeed(BindingsService, (env ?? {}) as BindingsType)
        const testLayer = testServices !== undefined ? Layer.succeedContext(testServices) : readTestLayer(env)
        const withTest = testLayer === undefined ? baseLayer : Layer.provideMerge(testLayer, baseLayer)
        const layer = withObserverLogger(withTest, createObserverLogger(env, { isRequest: false }))

        await Effect.runPromise(
          observeOrLog(
            {
              source: 'user',
              handling: 'unhandled',
              kind: 'defect',
              error,
              metadata: { job: name, cron },
            },
            `Scheduled job ${name} (${cron}) failed`
          ).pipe(Effect.provide(layer))
        )
      }

      const executeEntry = async (
        name: string,
        entry: ScheduleEntry<unknown, unknown>,
        runEffect: (effect: Effect.Effect<unknown, unknown, never>) => Promise<unknown>,
        getTestServices?: () => EffectContext.Context<never> | undefined
      ) => {
        let reported = false

        try {
          const base = entry.run(event) as Effect.Effect<unknown, unknown, never>
          const bounded = entry.timeoutMs === undefined ? base : base.pipe(Effect.timeout(Duration.millis(entry.timeoutMs)))
          const job = bounded.pipe(
            Effect.tapCause((cause) =>
              Effect.andThen(
                Effect.sync(() => {
                  reported = true
                }),
                observeOrLog(
                  {
                    source: 'user',
                    handling: 'unhandled',
                    kind: 'defect',
                    error: Cause.squash(cause),
                    metadata: { job: name, cron: entry.cron },
                  },
                  `Scheduled job ${name} (${entry.cron}) failed`
                )
              )
            )
          )
          await runEffect(job)
        } catch (error) {
          failures.push(error)
          if (!reported) {
            await observeOutside(name, entry.cron, error, getTestServices?.())
          }
        }
      }

      if (prepare === undefined) {
        for (const [name, entry] of matching) {
          await executeEntry(name, entry, (effect) =>
            this.runThroughRequest(effect, env, executionCtx, this.layers)
          )
        }
      } else {
        const c = new HonoRequestContext<E>(new Request('http://localhost/'), { env, executionCtx })
        let prepared: JobPreparation

        try {
          prepared = await prepare(c)
        } catch (error) {
          for (const [name, entry] of matching) {
            await observeOutside(name, entry.cron, error, openWebContext(c).testServices)
          }
          throw error
        }

        if ('failure' in prepared) {
          for (const [name, entry] of matching) {
            await observeOutside(name, entry.cron, prepared.failure, openWebContext(c).testServices)
          }
          throw prepared.failure
        }

        try {
          for (const [name, entry] of matching) {
            await executeEntry(
              name,
              entry,
              (effect) => this.runPreparedWithLayers(c, effect, this.layers),
              () => openWebContext(c).testServices
            )
          }
        } finally {
          await prepared.release()
        }
      }

      if (failures.length > 0) {
        throw new AggregateError(
          failures,
          `${failures.length} scheduled job(s) failed for cron ${event.cron}`
        )
      }
    }
  }

  /**
   * The Worker's `queue` handler: decodes each message's body with the
   * queue's declaration, from `queue(binding, Schema)`, whose `send` encoded
   * it as JSON, or with a schema for a queue something else sends to, and
   * runs the Effect `handle` returns for it with the application's services,
   * one message at a time. A message whose Effect succeeds is acknowledged;
   * one whose body does not decode, or whose Effect fails, is logged and
   * left for the queue to retry, and after its retries the queue drops it or
   * moves it to its dead-letter queue.
   *
   * @example
   * export const reminders = queue('REMINDERS', S.Struct({ orderId: S.String }))
   *
   * export default {
   *   fetch: app.fetch,
   *   queue: routes.queue(reminders, (reminder) => sendReminder(reminder.orderId)),
   * }
   *
   * // In a test, with testBatch from @popcomputer/web/testing:
   * const batch = testBatch([{ orderId: 'order-1' }])
   * await worker.queue(batch, testEnv(fakeMailer, testBindings))
   * expect(batch.acked()).toHaveLength(1)
   */
  queue<A, I, Err, R>(
    // One parameter rather than an overload, so a handler's missing service is named as for any job.
    source: QueueDeclaration<A, I> | S.Codec<A, I, never, never>,
    handle: (body: A, message: QueueMessageInfo) => Effect.Effect<unknown, Err, R> & RunCheck<R | Needs, Services>
  ): (batch: QueueBatch, env: Partial<E['Bindings']>, executionCtx?: ExecutionContext) => Promise<void> {
    this.markUsed()

    if (isQueueDeclaration(source)) {
      this.registry.recordQueue({
        binding: source.binding,
        schema: source.schema as S.Top,
        consumed: true,
      })
    }

    // A declared queue's messages left as JSON, encoded by its schema.
    const decode = isQueueDeclaration(source) ? S.decodeUnknownEffect(S.toCodecJson(source.schema)) : S.decodeUnknownEffect(source)

    return async (batch, env, executionCtx) => {
      for (const message of batch.messages) {
        const retrying = `Queue message ${message.id} failed; the queue will retry it.`
        // Its own failure is logged with the job's services, its logger
        // among them; one found outside it, such as a layer that failed to
        // build or a purge after it, is logged below.
        let logged = false
        const work = Effect.flatMap(decode(message.body), (body) => handle(body, message)).pipe(
          Effect.tapCause((cause) => Effect.andThen(Effect.sync(() => {
            logged = true
          }), Effect.logError(retrying, cause)))
        )

        // SAFETY: decoding adds only a SchemaError, which `run` reports like
        // the handler's own failures; the services are the handler's, which
        // RunCheck admitted.
        const checked = work as Effect.Effect<unknown, unknown, R> & RunCheck<R | Needs, Services>
        // The message is acknowledged once what its work handed waitUntil,
        // its background work among it, has settled: a Worker that stops
        // before then leaves it to be retried.
        const handed: Promise<unknown>[] = []
        const ran = await this.run(checked, env, executionCtx === undefined ? undefined : noting(executionCtx, handed)).then(
          () => undefined,
          (failure: unknown) => ({ failure })
        )

        while (handed.length > 0) await Promise.allSettled(handed.splice(0))

        if (ran === undefined) {
          message.ack()
          continue
        }

        if (!logged) {
          const logLayer = observerLoggerLayer(env, { isRequest: false })
          const logEffect = logLayer === Layer.empty
            ? Effect.logError(retrying, ran.failure)
            : Effect.logError(retrying, ran.failure).pipe(Effect.provide(logLayer))

          await Effect.runPromise(logEffect)
        }

        message.retry()
      }
    }
  }

  /**
   * Register an implemented workflow state machine on this application.
   * Validates that all handler requirements are satisfied by the builder's
   * services (forbidding request-only services) and refuses duplicate names.
   */
  workflow<Spec extends AnyWorkflowSpec, Err, R>(
    implemented: ImplementedWorkflow<Spec, Err, R> & RunCheck<R | Needs, Services>
  ): this {
    this.markUsed()

    const workflowRegistry = getAppWorkflowRegistry(this.app)
    const layers = [...this.layers]
    const runEffect: WorkflowEffectRunner = (effect, env, executionCtx) =>
      this.runWithLayers(
        effect,
        env as Partial<E['Bindings']>,
        executionCtx as ExecutionContext | undefined,
        layers
      )

    workflowRegistry.register({
      // SAFETY: RunCheck verified the handler requirements against Services.
      implemented: implemented as ImplementedWorkflow,
      layers,
      runEffect,
    })

    return this
  }

  /**
   * Export the Worker's `stepWorkflow` handler that executes one workflow
   * step inside the application's Effect runtime.
   *
   * @example
   * export const stepWorkflow = routes.workflowHandler()
   */
  workflowHandler(): (
    call: WorkflowStepCall,
    env: Partial<E['Bindings']>,
    executionCtx?: ExecutionContext
  ) => Promise<WorkflowStepResult> {
    this.markUsed()

    const workflowRegistry = getAppWorkflowRegistry(this.app)
    workflowRegistry.validateDependencies()

    let validatedCount = workflowRegistry.all().length
    const handlerLayers = [...this.layers]

    return async (call, env, executionCtx) => {
      const current = workflowRegistry.all()

      if (current.length !== validatedCount) {
        workflowRegistry.validateDependencies()
        validatedCount = current.length
      }

      const entry = workflowRegistry.get(call.workflow)

      if (entry === undefined) {
        return {
          outcome: 'error',
          retryable: false,
          message: `Workflow "${call.workflow}" is not registered.`,
        }
      }

      const runEffect: WorkflowEffectRunner =
        handlerLayers.length === 0
          ? entry.runEffect
          : (effect, stepEnv, stepCtx) => {
              const merged = [...new Set([...(entry.layers as Layer.Layer<never, AppError, never>[]), ...handlerLayers])]
              return this.runWithLayers(
                effect,
                stepEnv as Partial<E['Bindings']>,
                stepCtx as ExecutionContext | undefined,
                merged
              )
            }

      return executeWorkflowStep(
        entry.implemented,
        call,
        runEffect,
        (env ?? {}) as Record<string, unknown>,
        executionCtx
      )
    }
  }

  /**
   * Add a layer to provide services to all routes in this builder.
   * The layer may be self-contained (`R = never`) or consume services already
   * available in this route context (`BaseServices`, previously provided services,
   * and bridge-level custom services).
   * The layer's error type must be handled by the effect bridge (AppError or subtype).
   * A layer that reads route models with `bound()` guards only routes whose
   * paths bind them.
   */
  provide<
    S,
    LayerErr extends AppError,
    LayerReq extends Services | RouteModel<string>
  >(
    layer: Layer.Layer<S, LayerErr, LayerReq>
  ): EffectRouteBuilder<E, Services | S, Path, Needs | Exclude<LayerReq, Services>> {
    // SAFETY: The route builder established the matching Drizzle and Effect contracts; this adapter only restores generic information their public types erase.
    return new EffectRouteBuilder<E, Services | S, Path, Needs | Exclude<LayerReq, Services>>(
      this.app,
      [
        ...this.layers,
        // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- SAFETY: provide's LayerReq constraint only accepts base, bridge, or previously provided services; createHandler composes those before this private layer is built. Preserve LayerErr for the request error boundary.
        layer as Layer.Layer<S, LayerErr, never>,
      ],
      this.pathPrefix,
      this.bridgeConfig,
      this.registry,
      this.middlewares,
      this.answersJson,
      // A dropped layer that gives a service is a type error at any action
      // that needs it; one that decides who gets in, a guard or
      // RequireAuthLayer, is no type error, so the first request checks it.
      // A builder kept for a job's services may run it only later.
      layerFactsOf(layer).size === 0 ? this.use : this.derive('provide(...)'),
      this.policy
    )
  }

  /**
   * Require a signed-in visitor for every route on this builder.
   *
   * Structurally records the `'signed-in'` visitor policy (disabling default SSR
   * and making `routes.access()` immune to layer-composition erasure) and provides
   * `AuthUserService` so actions can read `yield* signedInUser` with compile-time proof.
   */
  authed(): EffectRouteBuilder<E, Services | AuthUserService, Path, Needs> {
    return new EffectRouteBuilder<E, Services | AuthUserService, Path, Needs>(
      this.app,
      [...this.layers, RequireAuthLayer as Layer.Layer<never, AppError, never>],
      this.pathPrefix,
      this.bridgeConfig,
      this.registry,
      this.middlewares,
      this.answersJson,
      this.derive('authed()'),
      { ...this.policy, visitors: 'signed-in' }
    )
  }

  /**
   * Restrict routes on this builder to guests (sending signed-in visitors to
   * `auth.homePath`, or `redirectTo` when given). Structurally records the
   * `'guests'` visitor policy.
   */
  guest<const RedirectPath extends string = string>(
    allowUser?: (authUser: AuthUser) => boolean,
    redirectTo?: RedirectPath & PathTarget<RedirectPath>
  ): EffectRouteBuilder<E, Services, Path, Needs> {
    const guestLayer = allowUser === undefined
      ? RequireGuestLayer
      : createGuestLayer<RedirectPath>(allowUser, redirectTo)

    return new EffectRouteBuilder<E, Services, Path, Needs>(
      this.app,
      [...this.layers, guestLayer as Layer.Layer<never, AppError, never>],
      this.pathPrefix,
      this.bridgeConfig,
      this.registry,
      this.middlewares,
      this.answersJson,
      this.derive('guest()'),
      { ...this.policy, visitors: this.policy.visitors ?? 'guests' }
    )
  }

  /**
   * Guard every route on this builder with a decision Effect, service-finding
   * guard, or guard Layer, recording the guard structurally on the route policy
   * so default page caching is always disabled and `routes.access()` stays exact.
   */
  guarded<X, GuardErr extends AppError, GuardReq extends Services | RouteModel<string> | Scope.Scope | GuardDecision>(
    decide: Effect.Effect<X, GuardErr, GuardReq>
  ): EffectRouteBuilder<E, Services, Path, Needs | Exclude<GuardReq, Services | Scope.Scope | GuardDecision>>
  guarded<I, S, GuardErr extends AppError, GuardReq extends Services | RouteModel<string> | Scope.Scope | GuardDecision>(
    service: EffectContext.Key<I, S>,
    find: Effect.Effect<NoInfer<S>, GuardErr, GuardReq>
  ): EffectRouteBuilder<E, Services | I, Path, Needs | Exclude<GuardReq, Services | Scope.Scope | GuardDecision>>
  guarded<S, GuardErr extends AppError, GuardReq extends Services | RouteModel<string> | GuardDecision>(
    layer: Layer.Layer<S, GuardErr, GuardReq>
  ): EffectRouteBuilder<E, Services | S, Path, Needs | Exclude<GuardReq, Services | GuardDecision>>
  guarded(
    first: Effect.Effect<unknown, unknown, unknown> | Layer.Layer<unknown, unknown, unknown> | EffectContext.Key<unknown, unknown>,
    find?: Effect.Effect<unknown, unknown, unknown>
  ): EffectRouteBuilder<E, Services, Path, Needs> {
    const wrapped = find !== undefined
      ? guard(first as EffectContext.Key<unknown, unknown>, find)
      : Layer.isLayer(first)
        ? (isGuard(first as Layer.Layer<never, unknown, unknown>) ? first : guard(first))
        : guard(first as Effect.Effect<unknown, unknown, unknown>)

    return new EffectRouteBuilder<E, Services, Path, Needs>(
      this.app,
      [...this.layers, wrapped as Layer.Layer<never, AppError, never>],
      this.pathPrefix,
      this.bridgeConfig,
      this.registry,
      this.middlewares,
      this.answersJson,
      this.derive('guarded(...)'),
      { ...this.policy, guards: this.policy.guards + 1 }
    )
  }

  /**
   * Structurally mark every route on this builder as `sensitive: true`
   * (disabling default page caching and flagging sensitive access in `web.toJson()`).
   */
  sensitive(): EffectRouteBuilder<E, Services, Path, Needs> {
    return new EffectRouteBuilder<E, Services, Path, Needs>(
      this.app,
      this.layers,
      this.pathPrefix,
      this.bridgeConfig,
      this.registry,
      this.middlewares,
      this.answersJson,
      this.derive('sensitive()'),
      { ...this.policy, sensitive: true }
    )
  }

  /**
   * Restrict routes on this builder to read-only database access:
   * - Removes `DatabaseService` from the builder's `Services` type so actions
   *   calling `dbMutation`, `dbTransaction`, `dbBatch`, or `dbQuery` fail at
   *   compile time (only `dbRead` / `ReadDatabaseService` compiles).
   * - Wraps the runtime database client in a write-refusing proxy for defense
   *   in depth.
   * - Emits `dbAccess: 'read'` in `web.toJson()` so Popcomputer's Deploy Gate
   *   and SQL runtime can enforce read-only execution automatically.
   */
  readOnly(): EffectRouteBuilder<E, Exclude<Services, DatabaseService>, Path, Needs> {
    return new EffectRouteBuilder<E, Exclude<Services, DatabaseService>, Path, Needs>(
      this.app,
      this.layers,
      this.pathPrefix,
      this.bridgeConfig,
      this.registry,
      this.middlewares,
      this.answersJson,
      this.derive('readOnly()'),
      { ...this.policy, dbAccess: 'read' }
    )
  }

  /**
   * Add Hono middleware that runs before the Effect handler.
   * Use this for middleware that needs to redirect or short-circuit requests
   * before the Effect computation runs (e.g., auth redirects, rate limiting).
   * A header or the raw request it reads keeps the route's response out of
   * shared caches, as one read through RequestService does.
   *
   * @example
   * ```typescript
   * effectRoutes(app)
   *   .middleware(ensureAuthMiddleware)  // Can redirect before Effect runs
   *   .provide(RequireAuthLayer)         // Provides services within Effect
   *   .group((route) => {
   *     route.get('/dashboard', showDashboard)
   *   })
   * ```
   */
  middleware(
    ...handlers: MiddlewareHandler<E>[]
  ): EffectRouteBuilder<E, Services, Path, Needs> {
    return new EffectRouteBuilder<E, Services, Path, Needs>(
      this.app,
      this.layers,
      this.pathPrefix,
      this.bridgeConfig,
      this.registry,
      [...this.middlewares, ...handlers],
      this.answersJson,
      this.derive('middleware(...)'),
      this.policy
    )
  }

  /**
   * Attach Hono middleware to the builder's whole prefix, including paths
   * that match no route. Use this for cross-cutting response policy (error
   * redaction, envelope shaping, security headers) that must also apply to
   * 404s — per-route `.middleware()` never runs when no route matches. A
   * cached page would be served before it runs, so pages under the prefix
   * are not cached by default.
   *
   * Registers immediately against the current prefix, so call it after
   * `.prefix()`:
   *
   * @example
   * ```typescript
   * effectRoutes(app)
   *   .prefix('/api')
   *   .prefixMiddleware(redactErrorDetails)  // wraps /api hits AND misses
   *   .group((route) => {
   *     route.get('/status', showStatus)
   *   })
   * ```
   */
  prefixMiddleware(
    ...handlers: MiddlewareHandler<E>[]
  ): this {
    const prefixPath = this.pathPrefix === '' ? '' : toHonoPath(this.pathPrefix)
    const skipped = routesOfApp(this.app).rows.find((row) =>
      prefixPath === '' || row.fullPath === prefixPath || row.fullPath.startsWith(`${prefixPath}/`)
    )

    // Hono runs middleware only for routes registered after it.
    if (skipped !== undefined) {
      throw RouteConfigurationError.prefixMiddlewareAfterRoute(this.pathPrefix, skipped.method, skipped.path).atStartup()
    }

    this.markUsed()

    // A cached page is served before this middleware runs, and it may turn
    // visitors away, so no page under the prefix is cached by default; a
    // header it reads keeps a route's own cache option from sharing the
    // response, as one read through RequestService does.
    const checked = handlers.map((handler): MiddlewareHandler<E> => (c, next) => {
      recordPrivacy(c, 'guard')

      return handler(observedRequestContext(c), next)
    })

    if (this.pathPrefix) {
      // One pattern: Hono's '/api/*' matches '/api' itself too, so a second
      // pattern for the prefix would run each handler twice there.
      this.app.use(`${toHonoPath(this.pathPrefix)}/*`, ...checked)
    } else {
      this.app.use('/*', ...checked)
    }

    return this
  }

  /**
   * Group routes under a path prefix. The prefix's `{placeholders}` bind
   * models for every route under it, so a guard layer provided here can read
   * them with `bound()`. In an application that declares its paths, the
   * routes under the prefix are registered with their whole declared paths,
   * which must start with it; without declared paths, a route's path may be
   * relative to the prefix.
   *
   * @example
   * routes.prefix('/orgs/{org}').provide(OrgMemberGuard)
   *   .get(paths.orgSettings, showSettings)   // '/orgs/{org}/settings'
   *   .get(paths.orgMembers, listMembers)     // '/orgs/{org}/members'
   */
  prefix<const Prefix extends string>(
    path: Prefix
  ): EffectRouteBuilder<E, Services | PathModels<Prefix>, PathsUnder<Path, Prefix>, Needs> {
    const normalizedPath = path.replace(/\/$/, '')

    return new EffectRouteBuilder<E, Services | PathModels<Prefix>, PathsUnder<Path, Prefix>, Needs>(
      this.app,
      this.layers,
      this.pathPrefix + normalizedPath,
      this.bridgeConfig,
      this.registry,
      this.middlewares,
      this.answersJson,
      this.derive(`prefix('${normalizedPath}')`),
      this.policy
    )
  }

  /**
   * Answer every request to these routes as a JSON client, whatever headers
   * it sends: a failure is the JSON error envelope, a signed-out request is a
   * 401 rather than a redirect to sign in, and invalid input is a 422. Use it
   * for an API whose clients may send neither `Accept` nor `Authorization`.
   *
   * @example
   * routes.jsonApi().provide(TillKeyAuth).post(paths.apiSales, recordSale)
   */
  jsonApi(): EffectRouteBuilder<E, Services, Path, Needs> {
    return new EffectRouteBuilder<E, Services, Path, Needs>(
      this.app,
      this.layers,
      this.pathPrefix,
      this.bridgeConfig,
      this.registry,
      this.middlewares,
      true,
      this.derive('jsonApi()'),
      this.policy
    )
  }

  /**
   * Register routes that share this builder's prefix, layers and middleware.
   * Returns the builder so registrations can continue after the group.
   */
  group(callback: (route: EffectRouteBuilder<E, Services, Path, Needs>) => void): this {
    callback(this)

    return this
  }

  /**
   * Resolve the full path.
   */
  private resolvePath(path: string): string {
    if (!this.pathPrefix) return path

    // A declared path under the prefix is whole; another is relative to it.
    if (path === this.pathPrefix || path.startsWith(`${this.pathPrefix}/`)) return path

    return path === '/' ? this.pathPrefix : `${this.pathPrefix}${path}`
  }

  /**
   * The route's handler, derived from its row of the route table, with the
   * layers and middleware the row counts.
   */
  private createHandler<R>(
    effect: Effect.Effect<Response | Redirect, AppError, R>,
    route: RouteRow
  ): MiddlewareHandler<E> {
    const layers = this.layers
    const bridgeConfig = this.bridgeConfig
    const bindings = [...route.bindings]
    const cacheOption = route.cache === 'default' ? undefined : route.cache
    // Dev-only observability for an ineffective `cache` option:
    // once per route (this handler closure), not once per request.
    let warnedIneffectiveCache = false

    const allowsDefaultPageCache = route.pageCache

    const routeModelsOf = routeModelsOnce<E>(bindings, route.params, bridgeConfig)

    // oxlint-disable-next-line effecttsgo/async-function -- This Hono adapter awaits request parsing and runtime completion, then maps the result to an HTTP response.
    return async (c) => {
      setEffectBridgeConfig(c, bridgeConfig)

      const webCtx = openWebContext(c)
      const defenseObserved = (webCtx.defenseObserved ??= observesRequests(c.env))
      const foreignObserved = observesForeignRecords(c.env)

      if (defenseObserved) {
        const rawParams = c.req.param()

        webCtx.defenseRoute = {
          routeId: route.name ?? `${route.method} ${route.routePath}`,
          routePath: route.routePath,
          answers: route.answers,
          visitors: route.visitors,
          ...(route.sensitive === true && { sensitive: true }),
        }
        webCtx.defenseRouteParams = S.is(S.String)(rawParams) ? {} : rawParams
      }

      if (allowsDefaultPageCache) {
        allowDefaultPageCache(c)
      }

      const routeModels = routeModelsOf(c)
      const { modelBindings } = routeModels
      // A parameter its column cannot hold names no record: the framework's
      // 404 answers it, as the page or the JSON envelope, before any guard
      // or the action runs.
      if (!paramsMatch(c, routeModels.paramsSchema)) {
        if (defenseObserved) {
          const malformed = malformedParamsOf(webCtx.defenseRouteParams ?? {}, routeModels.paramsSchema)

          if (malformed.length > 0) webCtx.defenseMalformedParams = malformed
        }

        const response = finishResponse(c, await renderErrorResponse(new NotFoundError({ resource: 'page' }), c, { ...setupOf(c).errors, log: false }))

        if (defenseObserved) {
          await emitRequestCompleted(c.env, webCtx, c.req.method, response.status)
        }

        return response
      }

      // The request's services, which effectBridge readied. A request
      // service that fails to build, such as one reading a missing binding
      // with Config, fails the action with its error.
      const requestLayer = webCtx.requestLayer
      let contextLayer = requestLayer ?? buildContextLayer(c, bridgeConfig ?? getEffectBridgeConfig(c))

      if (requestLayer !== undefined && bridgeConfig?.services) {
        contextLayer = Layer.merge(
          contextLayer,
          bridgeConfig.services(serviceRequestContext(c)).pipe(Layer.provide(bindingsConfiguration(c.env)))
        )
      }

      const routeId = route.name ?? `${route.method} ${route.routePath}`

      // The records the path names, which bound() loads, and the guards'
      // bookkeeping.
      const boundModelsLayer = Layer.effectContext(routeModelsLayer({
        bindings,
        models: routeModels,
        param: (name) => c.req.param(name),
        onGuard: Effect.sync(() => {
          recordPrivacy(c, 'guard')
          if (defenseObserved) {
            webCtx.defenseGuardDeciding = (webCtx.defenseGuardDeciding ?? 0) + 1
          }
        }),
        onGuardLetIn: defenseObserved
          ? Effect.sync(() => {
              webCtx.defenseGuardDeciding = Math.max(0, (webCtx.defenseGuardDeciding ?? 0) - 1)
            })
          : undefined,
        foreignRecords: foreignObserved
          ? {
              wanted: () => true,
              onFound: (userId) => {
                const rawParams = c.req.param()
                const paramsMap: Readonly<Record<string, string>> = S.is(S.String)(rawParams) ? {} : rawParams
                const key = `${route.method} ${route.routePath} ${Object.keys(paramsMap).sort().map((name) => `${name}=${paramsMap[name] ?? ''}`).join('&')}`

                return notifyForeignRecord({
                  routeId,
                  routePath: route.routePath,
                  method: c.req.method,
                  key,
                  userId,
                })
              },
            }
          : undefined,
      }))

      const observerLogger = createObserverLogger(
        c.env,
        route.routePath === RUN_PATH
          ? { isRequest: false }
          : {
              routeId,
              routePath: route.routePath,
              method: c.req.method,
              requestId: readRequestId(c.req.raw),
              webCtx,
            }
      )

      let fullLayer: Layer.Layer<never, AppError, never> = Layer.provideMerge(
        boundModelsLayer,
        withObserverLogger(
          Layer.mergeAll(
            contextLayer,
            Layer.succeed(PendingPurges, makePendingPurges()),
            Layer.succeed(PendingCacheTags, makePendingCacheTags()),
            Layer.succeed(SharedComputations, []),
            // Before the records load, on the clock the action reads.
            workBeganLayer(webCtx.testServices)
          ),
          observerLogger
        )
      )

      if (route.dbAccess === 'read') {
        const enforceReadOnlyDb = Layer.unwrap(
          Effect.map(Effect.serviceOption(DatabaseService), (dbOpt) =>
            Option.isSome(dbOpt)
              ? Layer.succeed(DatabaseService, readOnlyDatabaseClient(dbOpt.value) as DatabaseType)
              : Layer.empty
          )
        )
        fullLayer = Layer.provideMerge(enforceReadOnlyDb, fullLayer)
      }

      for (const layer of layers) {
        fullLayer = Layer.provideMerge(layer, fullLayer)
      }

      // The services a test gives with testEnv replace the route's own, as
      // they replace the request's: built once with the request, given last.
      const testServices = webCtx.testServices

      if (testServices !== undefined) {
        if (defenseObserved) {
          const testUser = EffectContext.getOption(testServices, AuthUserService)

          if (Option.isSome(testUser)) {
            const userObj: unknown = Reflect.get(testUser.value, 'user')
            const id: unknown = userObj instanceof Object ? Reflect.get(userObj, 'id') : undefined

            if (typeof id === 'string' || typeof id === 'number' || typeof id === 'bigint') {
              webCtx.defenseUserId = String(id)
            }
          }
        }

        fullLayer = Layer.provideMerge(
          Layer.merge(Layer.succeedContext(testServices), Layer.succeed(GivenByTest, testServices)),
          fullLayer
        )
      }

      if (observerLogger !== undefined && (layers.length > 0 || testServices !== undefined)) {
        fullLayer = withObserverLogger(fullLayer, observerLogger)
      }

      // Whether the action left with redirectNow rather than answering.
      let leftEarly = false

      let handlerEffect: Effect.Effect<
        Response | Redirect,
        AppError | ResponseCachePurgeError,
        R | ResponseCacheService | RouteRecords | PendingPurges | PendingCacheTags
      > = Effect.flatMap(
        // A layer may give the action its user, so a failure the boundary
        // answers goes to the same member its success would.
        Effect.serviceOption(AuthUserService),
        (user) => {
          if (Option.isSome(user)) openWebContext(c).visitor = Visitor.Member({ user: user.value })

          return effect
        }
      ).pipe(
        // redirectNow leaves the action with a Redirect failure. It ends the
        // action as redirect() does and keeps what the action wrote, so the
        // route answers it as the Redirect value: its purges run below, and
        // the boundary answers with the same redirect. The form it left was
        // not accepted, so no observer is told of it.
        Effect.catchIf(
          (error): error is Redirect => error instanceof Redirect,
          (redirect) =>
            Effect.sync(() => {
              leftEarly = true

              return redirect
            })
        )
      )

      // A guarded record no guard has decided stops the action before it
      // runs, though it reads nothing: nothing said who may reach it.
      handlerEffect = Effect.andThen(Effect.flatMap(RouteRecords, (records) => records.decided), handlerEffect)

      // A cacheable page is tagged with the records its route read, so a
      // write to any of them purges it.
      let recordTags: readonly string[] = []

      if (typeof route.cache === 'object' && BODYLESS_METHODS.has(c.req.method)) {
        handlerEffect = recordingTags(handlerEffect, modelBindings.length > 0, (tags) => {
          recordTags = tags
        })
      }

      // A form's input is kept for an observer's formCommitted only when the
      // bindings have one and the request may change something: a search's
      // GET form is never reported, and without an observer nothing is
      // kept or encoded.
      const observedForm: ObservedFormHolderCell | undefined =
        !SAFE_METHODS.has(c.req.method) && observesForms(c.env) ? {} : undefined
      const observedValidation: ObservedValidationHolderCell | undefined =
        defenseObserved ? {} : undefined

      // The route's purges and any the action asked for with purgeCache run
      // once, after the action succeeds, so a failed purge fails it, and
      // after it fails only once a write has committed. A job that
      // routes.run sent here fails its run, so the queue retries.
      handlerEffect = settlingPurges(handlerEffect, {
        succeeded: answeredWithSuccess,
        declared: routePurgesOf(route.purges, routeModels),
        onPurgeFailure: (error) => failRun(c.req.raw, error),
      }).pipe(
        Effect.provideService(ObservedFormHolder, observedForm),
        Effect.tap((result) =>
          !leftEarly && answeredWithSuccess(result) && observedForm?.recorded !== undefined
            ? observeFormCommitted(route, observedForm.recorded)
            : Effect.void
        )
      )

      if (defenseObserved) {
        handlerEffect = handlerEffect.pipe(
          Effect.provideService(ObservedValidationHolder, observedValidation),
          Effect.provideService(ObservedDefenseHolder, webCtx)
        )
      }

      // The route runtime owns every provided Layer until background work has
      // settled, including scoped services added with route.provide().
      // SAFETY: the route's Services type admits only actions whose
      // requirements setupWeb, effect.services and provide() supply, and the
      // composition above provides those services; acquisition failures remain
      // AppError. effectRoutes(app) assumes every framework service, so an
      // unconfigured one is still reported at runtime as a configuration error.
      const routeRuntime = ManagedRuntime.make(
        fullLayer as Layer.Layer<R | ResponseCacheService | RouteRecords | PendingPurges | PendingCacheTags, AppError>
      )

      let response: Response

      try {
        // A job routes.run sent here whose services failed before it ran
        // rejects with their failure, not with the error page's status.
        response = await runEffectWithRuntime(handlerEffect, c, routeRuntime, (exit) => {
          if (observedValidation !== undefined) {
            if (observedValidation.undeclaredFields !== undefined) {
              webCtx.defenseUndeclaredFields = observedValidation.undeclaredFields
            }
            if (observedValidation.input !== undefined) {
              webCtx.defenseInput = observedValidation.input
            }
          }
          if (Exit.isFailure(exit)) runJobs.get(c.req.raw)?.done(exit)
        })
        // The response with every cookie and header the request queued, so
        // the cache policy below reads what the browser will receive. It is
        // finished before the background work settles, in a Worker or not:
        // what that work writes to it after is refused, never dropped.
        response = holdUntilSent(c, finishResponse(c, response))
      } finally {
        if (observedValidation !== undefined) observedValidation.input = undefined
        webCtx.defenseInput = undefined
        await disposeRequestRuntime(c, routeRuntime)
      }

      const finalResponse = applyRouteCacheOption(response, cacheOption, {
        method: c.req.method,
        isPartialReload: isPartialReloadRequest((name) => c.req.header(name)),
        hasPrivateRequestState: () => hasPrivateRequestState(c),
        derivedTags: recordTags,
        defaultCacheControl: (setsCookie) => defaultCacheControl(c, setsCookie),
        warn: (warning) => {
          if (warnedIneffectiveCache || !isDevelopment(c, setupOf(c).errors)) return

          warnedIneffectiveCache = true
          // oxlint-disable-next-line effecttsgo/global-console -- This outer Hono adapter emits a once-per-route development configuration warning after the request runtime has been disposed.
          console.warn(`[@popcomputer/web] Route '${c.req.path}' ${warning}`)
        },
      })

      if (defenseObserved) {
        await emitRequestCompleted(c.env, webCtx, c.req.method, finalResponse.status)
      }

      return finalResponse
    }
  }

  /**
   * Register a route with the given HTTP method.
   * Parses Laravel-style bindings and converts to Hono path format.
   */
  private registerRoute<R>(
    method: HttpMethod,
    path: string,
    effect: Effect.Effect<Response | Redirect, AppError, R>,
    options?: EffectRouteOptions,
    endpoint?: Endpoint
  ): void {
    const appTable = routesOfApp(this.app)

    if (appTable.served) throw RouteConfigurationError.registeredAfterFirstRequest(method, path).atStartup()

    this.markUsed()

    // The prefix's placeholders are the route's too: /orgs/{org} as a prefix
    // binds org for every route under it.
    const routePath = this.resolvePath(path)
    const bindings = parseBindings(routePath)
    const honoPath = toHonoPath(path)
    const fullPath = toHonoPath(routePath)

    const configured = this.bridgeConfig?.bindings

    const declared = declaredBindings.get(this.app)
    const schema = this.bridgeConfig?.schema ?? declared?.schema
    assertBindingColumns(bindings, configured ?? declared?.bindings, schema)

    // A record that depends on who is visiting is someone's own: a shared
    // cache, which answers before the Worker runs, would hand it to the next.
    const personal = assertRouteAccess(bindings, configured ?? declared?.bindings)

    if (typeof options?.cache === 'object' && personal.size > 0) {
      throw RouteConfigurationError.cacheOnPersonalRoute(routePath, [...personal]).atStartup()
    }

    if (
      options?.purges === true &&
      !bindings.some((binding) => (configured ? Object.hasOwn(configured, binding.param) : true))
    ) {
      throw RouteConfigurationError.purgesWithoutBindings(path).atStartup()
    }

    // Routes answer in registration order, so a path an earlier route's
    // pattern matches, such as /products/new after /products/{product}, is
    // never reached, whichever registry holds it.
    const shadowing = appTable.rows.find((earlier) =>
      (earlier.method === method || earlier.method === 'all') && patternMatches(earlier.fullPath, fullPath)
    )

    if (shadowing) {
      throw (shadowing.fullPath === fullPath && shadowing.method === method
        ? RouteConfigurationError.routeRegisteredTwice(method, path)
        : RouteConfigurationError.routeShadowed(method, path, shadowing.method, shadowing.path)
      ).atStartup()
    }

    const guards = Math.max(this.policy.guards, this.layers.filter(isGuard).length)
    const input = actionInputOf(effect)
    const page = input?.options.page

    // The page a form is on: given once, on a route its form posts to, and
    // filled from the route's own placeholders.
    if (page !== undefined) {
      if (options?.form !== undefined) throw RouteConfigurationError.formPageTwice(routePath).atStartup()
      if (method === 'get' || this.answersJson) throw RouteConfigurationError.formPageNotPosted(method, routePath, this.answersJson ? 'json' : 'page').atStartup()

      const missing = parseBindings(page).map((binding) => binding.param).filter((name) => !bindings.some((binding) => binding.param === name))

      if (missing.length > 0) throw RouteConfigurationError.formPagePlaceholders(routePath, page, missing).atStartup()
    }

    this.registry.assertNameFree(options?.name)

    const visitors = visitorsOf(this.layers, this.policy)

    // The route's row: every fact its registration states, which its
    // handler is derived from. The registry holds it once Hono has accepted
    // the route, so the table lists no route that does not answer.
    const route = routeRowOf({
      method,
      path,
      honoPath,
      fullPath,
      bindings,
      prefix: this.pathPrefix,
      name: options?.name,
      routePath,
      models: declaredModels(bindings, configured ?? declared?.bindings, schema, personal),
      answers: this.answersJson ? 'json' : 'page',
      cache: options?.cache ?? (this.policy.sensitive ? 'no-store' : 'default'),
      // A bound route reads its model from the database, and an explicit
      // cache option owns this route's caching. A cached page is served
      // before any guard or route middleware runs, so a route either one
      // decides for is never cached by default: it may turn visitors away by
      // what no cache key holds, such as their address or country. Non-GET
      // methods, JSON routes, and signed-in-only routes are never default
      // cached pages either.
      pageCache:
        method === 'get' &&
        !this.answersJson &&
        visitors !== 'signed-in' &&
        options?.cache === undefined &&
        bindings.length === 0 &&
        this.middlewares.length === 0 &&
        guards === 0 &&
        !this.policy.sensitive,
      purges: options?.purges === true ? 'records' : options?.purges ?? [],
      form: options?.form,
      visitors,
      ssr: options?.ssr ?? drawnOnServerByDefault(this.answersJson ? 'json' : 'page', visitors),
      guards,
      middleware: this.middlewares.length,
      params: options?.params,
      endpoint,
      input,
      ...(options?.sensitive === true || this.policy.sensitive || this.layers.some((layer) => layerFactsOf(layer).has('sensitive'))
        ? { sensitive: true as const }
        : {}),
      ...(this.policy.dbAccess !== undefined ? { dbAccess: this.policy.dbAccess } : {}),
    })

    // Register with Hono - apply middlewares before the Effect handler
    const created = this.createHandler(effect, route)
    const handler = isForAnyVisitor(effect) ? handlerForAnyVisitor(created) : created
    const facts = routeFactsOf(route, this.registry)
    // The route's facts, before its own middleware: one that fails, as a
    // jsonApi route's key check or a form's, answers as the route does.
    const leading: MiddlewareHandler<E> = (c, next) => {
      facts(c, c.req.param())

      return next()
    }


    // SAFETY: The method is selected from the finite Hono routing-method union and every supplied handler uses the builder's Env.
    const register = this.app[method] as (
      path: string,
      ...handlers: MiddlewareHandler<E>[]
    ) => void

    // Route middleware reads the request through the observed context, so
    // a header it decides from, such as an API key, keeps a cached route's
    // response out of shared caches, as RequestService's reads do.
    const observed = this.middlewares.map(
      (middleware): MiddlewareHandler<E> => (c, next) => middleware(observedRequestContext(c), next)
    )

    register(fullPath, leading, ...observed, handler)

    this.registry.add(route)
    appTable.rows.push(route)
    appTable.facts.push({ row: route, apply: facts })
  }

  /** Register a GET route. Supports Laravel-style route model binding: /projects/{project} */
  get<const P extends Path, R, Err>(
    path: P,
    effect: RouteAction<R, Err, Services | PathModels<P>, Needs>,
    options?: RouteOptionsFor<P, Path>
  ): this {
    this.registerRoute('get', path, checkedAction(effect), options)

    return this
  }

  /** Register a POST route. Supports Laravel-style route model binding: /projects/{project} */
  post<const P extends Path, R, Err>(
    path: P,
    effect: RouteAction<R, Err, Services | PathModels<P>, Needs>,
    options?: RouteOptionsFor<P, Path>
  ): this {
    this.registerRoute('post', path, checkedAction(effect), options)

    return this
  }

  /** Register a PUT route. Supports Laravel-style route model binding: /projects/{project} */
  put<const P extends Path, R, Err>(
    path: P,
    effect: RouteAction<R, Err, Services | PathModels<P>, Needs>,
    options?: RouteOptionsFor<P, Path>
  ): this {
    this.registerRoute('put', path, checkedAction(effect), options)

    return this
  }

  /** Register a PATCH route. Supports Laravel-style route model binding: /projects/{project} */
  patch<const P extends Path, R, Err>(
    path: P,
    effect: RouteAction<R, Err, Services | PathModels<P>, Needs>,
    options?: RouteOptionsFor<P, Path>
  ): this {
    this.registerRoute('patch', path, checkedAction(effect), options)

    return this
  }

  /** Register a DELETE route. Supports Laravel-style route model binding: /projects/{project} */
  delete<const P extends Path, R, Err>(
    path: P,
    effect: RouteAction<R, Err, Services | PathModels<P>, Needs>,
    options?: RouteOptionsFor<P, Path>
  ): this {
    this.registerRoute('delete', path, checkedAction(effect), options)

    return this
  }

  /**
   * Register an OPTIONS route, such as a CORS preflight answering which
   * origins, methods and headers a browser may use.
   */
  options<const P extends Path, R, Err>(
    path: P,
    effect: RouteAction<R, Err, Services | PathModels<P>, Needs>,
    options?: RouteOptionsFor<P, Path>
  ): this {
    this.registerRoute('options', path, checkedAction(effect), options)

    return this
  }

  /** Register a route for all HTTP methods. Supports Laravel-style route model binding: /projects/{project} */
  all<const P extends Path, R, Err>(
    path: P,
    effect: RouteAction<R, Err, Services | PathModels<P>, Needs>,
    options?: RouteOptionsFor<P, Path>
  ): this {
    this.registerRoute('all', path, checkedAction(effect), options)

    return this
  }

  /**
   * Register the action implementing an endpoint on the endpoint's method and
   * path, which its contract declares. It answers JSON, failures included,
   * as `jsonApi()` routes do.
   *
   * @example
   * routes.provide(RequireAuthLayer)
   *   .endpoint(listPlaces)
   *   .endpoint(createPlace, { name: 'places.store', purges: ['places'] })
   */
  endpoint<Ep extends Endpoint, R, Err>(
    action: EndpointAction<Ep, Err, R> & RouteActionCheck<R | Needs, Err, Services | PathModels<Ep['path']>>,
    // An endpoint answers JSON, a failed form a 422: it has no form page.
    options?: Omit<EffectRouteOptions, 'form'>
  ): this {
    const path = action.endpoint.path

    if (this.pathPrefix !== '' && path !== this.pathPrefix && !path.startsWith(`${this.pathPrefix}/`)) {
      throw RouteConfigurationError.endpointUnderPrefix(path, this.pathPrefix).atStartup()
    }

    // SAFETY: RouteActionCheck rejects, at the call site, an action whose
    // failures are not AppError, as checkedAction does.
    const effect = action.effect as Effect.Effect<Response, AppError, R>
    const json = this.answersJson ? this : this.jsonApi()

    json.registerRoute(action.endpoint.method, action.endpoint.path, effect, options, action.endpoint)

    return this
  }

  /** Every route registered on this builder's application, as JSON. */
  toJson(): RouteMetadataJson[] {
    return this.registry.toJson()
  }

  /**
   * Who reaches each route: a signed-out visitor, a member who owns the
   * records its path names, and one who does not, as its layers, endpoint
   * contract and bindings declare it.
   */
  access(): RouteAccess[] {
    return this.registry.all().map(accessOf)
  }

  /** The application's route registry. */
  getRegistry(): RouteRegistry {
    return this.registry
  }
}

/**
 * Configuration for effectRoutes().
 */
export interface EffectRoutesConfig<E extends Env, CustomServices = never>
  extends EffectBridgeConfig<E, CustomServices> {
  /**
   * Route registry for storing route metadata.
   * Defaults to the registry owned by this Hono app.
   *
   * @example
   * ```typescript
   * const registry = new RouteRegistry()
   * effectRoutes(app, { registry })
   * ```
   */
  registry?: RouteRegistry
}

/**
 * Create a route builder for an app composed by hand.
 *
 * Applications using setupWeb register routes on the `routes` it returns,
 * whose type admits only the services setupWeb configures. This builder
 * assumes every framework service is available, plus `CustomServices`.
 *
 * @example
 * effectRoutes(app)
 *   .provide(RequireAuthLayer)
 *   .prefix('/dashboard')
 *   .group((route) => {
 *     route.get('/', showDashboard)
 *     route.get('/projects', listProjects)
 *     route.post('/projects', createProject)
 *   })
 */
export function effectRoutes<E extends Env, CustomServices = never>(
  app: Hono<E>,
  config?: EffectRoutesConfig<E, CustomServices>
): EffectRouteBuilder<E, BaseServices | CustomServices> {
  const registry = config?.registry ?? getAppRouteRegistry(app)

  return new EffectRouteBuilder<E, BaseServices | CustomServices>(app, [], '', config, registry)
}

/**
 * Build a `stepWorkflow` handler directly from a Hono app's registered workflow
 * registry, used by `testWorkflows(app, env)`.
 * @internal
 */
export function workflowStepHandlerForApp(app: object): (
  call: WorkflowStepCall,
  env: Record<string, unknown>,
  executionCtx?: ExecutionContext
) => Promise<WorkflowStepResult> {
  const workflowRegistry: WorkflowRegistry = getAppWorkflowRegistry(app)
  workflowRegistry.validateDependencies()

  let validatedCount = workflowRegistry.all().length

  return async (call, env, executionCtx) => {
    const current = workflowRegistry.all()

    if (current.length !== validatedCount) {
      workflowRegistry.validateDependencies()
      validatedCount = current.length
    }

    const entry = workflowRegistry.get(call.workflow)

    if (entry === undefined) {
      return {
        outcome: 'error',
        retryable: false,
        message: `Workflow "${call.workflow}" is not registered.`,
      }
    }

    return executeWorkflowStep(entry.implemented, call, entry.runEffect, env ?? {}, executionCtx)
  }
}

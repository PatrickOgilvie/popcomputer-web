/**
 * Route Registry
 *
 * The route table: one row for every route an application registers, holding
 * every fact its registration states, so the application, its tests and its
 * agents can list them, and the framework derives each route's handler and
 * startup checks from its row.
 */

import { Predicate, type Schema as S } from 'effect'
import type { FormInputDeclaration } from './action.js'
import type { ParsedBinding } from './binding.js'
import type { Endpoint } from '../endpoint.js'
import { RouteConfigurationError } from './errors.js'
import type { RouteCacheOptions } from './response-cache.js'
import {
  validateWorkflowDependencies,
  type ImplementedWorkflow,
  type WorkflowEffectRunner,
} from './workflow.js'

/**
 * HTTP methods supported by the router.
 */
export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete' | 'options' | 'all'

/**
 * Who may load a record a route's path names, as its binding in setupWeb's
 * `bindings` says: its owner, anyone when its columns hold these values,
 * anyone, whoever a guard lets in, or `'unsaid'` for a binding that gives
 * none, which loads any record for anyone.
 */
export type RouteModelAccess =
  | { readonly ownedBy: string }
  | { readonly publicWhen: Readonly<Record<string, unknown>> }
  | 'public'
  | 'guarded'
  | 'unsaid'

/** A record a route's path names, as its binding declares it. */
export interface RouteModelMetadata {
  /** The placeholder: 'project' in '/projects/{project}'. */
  readonly param: string
  /** The column the placeholder's value is looked up by. */
  readonly column: string
  /** The table its record is a row of: its key in the Drizzle schema, or its SQL name. */
  readonly table: string
  /** The property key of the table's primary key, or of the lookup column when it has no single one. */
  readonly primaryKey: string
  readonly access: RouteModelAccess
  /** Whether the record depends on who is visiting: someone's own, or under someone's own. */
  readonly personal: boolean
}

/**
 * Who a route's provided layers let reach its action: anyone, signed-in
 * visitors only (`RequireAuthLayer`), or visitors who are not signed in
 * (`RequireGuestLayer`, `createGuestLayer`).
 */
export type RouteVisitors = 'anyone' | 'signed-in' | 'guests'

/**
 * Metadata stored for each registered route. The fields after `name` are the
 * route table's other columns: the framework's registrations give them all,
 * and `register` fills a missing one with what a route without that option
 * has.
 */
export interface RouteMetadata {
  /** HTTP method */
  readonly method: HttpMethod
  /** Original Laravel-style path (e.g., '/projects/{project}') */
  readonly path: string
  /** Converted Hono-style path (e.g., '/projects/:project') */
  readonly honoPath: string
  /** Full path including prefix */
  readonly fullPath: string
  /** Parsed route model bindings */
  readonly bindings: readonly ParsedBinding[]
  /** Path prefix applied to this route */
  readonly prefix: string
  /** Optional route name for named routes */
  readonly name?: string
  /** The whole Laravel-style path, its prefix included: '/orgs/{org}/members'. */
  readonly routePath?: string
  /** The records its path names, as the bindings given to setupWeb or effectRoutes declare them. */
  readonly models?: readonly RouteModelMetadata[]
  /** Pages and redirects, or JSON whatever the client sends (`jsonApi()`, `endpoint()`). */
  readonly answers?: 'page' | 'json'
  /** Its `cache` option, or `'default'` without one. */
  readonly cache?: RouteCacheOptions | 'private' | 'no-store' | 'default'
  /**
   * Whether the default page cache may keep its pages: it has no `cache`
   * option, no placeholders, and no guard or route middleware that decides
   * before it. A page that reads request state is still not kept.
   */
  readonly pageCache?: boolean
  /**
   * Whether its pages are drawn on the server when setupWeb has an `ssr`:
   * its `ssr` option, or else whether guests reach it, so a page only
   * signed-in visitors reach is drawn in the browser.
   */
  readonly ssr?: boolean
  /** The Cache-Tags it purges once its action succeeds: `'records'` for its records' (`purges: true`). */
  readonly purges?: 'records' | readonly string[]
  /** Its `form` option: the page a failed form goes back to without a Referer. */
  readonly form?: string
  readonly visitors?: RouteVisitors
  /** How many `guard(...)` layers decide before its action. */
  readonly guards?: number
  /** How many Hono middleware run before its action. */
  readonly middleware?: number
  /** Its `params` option: the schema its placeholders are checked by. */
  readonly params?: S.Codec<unknown, unknown, never, never>
  /** The contract it implements, when registered with `endpoint()`. */
  readonly endpoint?: Endpoint
  /** The input its action declares with `action(form(Schema), handler)`: the schema and how it is read. */
  readonly input?: FormInputDeclaration<unknown, unknown>
  /** Whether this route is marked sensitive for platform security observation. */
  readonly sensitive?: boolean
  /** Declared database capability level for this route (`routes.readOnly()` emits `'read'`). */
  readonly dbAccess?: 'none' | 'read' | 'write'
}

/** A registered route: its row of the route table, every column filled. */
export type RouteRow = RouteMetadata & Required<Pick<
  RouteMetadata,
  'routePath' | 'models' | 'answers' | 'cache' | 'pageCache' | 'ssr' | 'purges' | 'visitors' | 'guards' | 'middleware'
>>

/**
 * JSON-serializable route metadata.
 */
export interface RouteMetadataJson {
  method: HttpMethod
  path: string
  fullPath: string
  bindings: Array<{ param: string; column: string }>
  name?: string
  routePath: string
  models: readonly RouteModelMetadata[]
  answers: 'page' | 'json'
  cache: RouteCacheOptions | 'private' | 'no-store' | 'default'
  pageCache: boolean
  /** Whether its pages are drawn on the server when the application has a server renderer (`WebJson.serverRendering`). */
  ssr: boolean
  purges: 'records' | readonly string[]
  /** The page a failed form goes back to without a Referer: its `form` option, or the page at its own path. */
  form?: string
  visitors: RouteVisitors
  guards: number
  middleware: number
  /** Whether it implements an endpoint contract. */
  endpoint?: true
  /** The fields its action's `form(Schema)` decodes, and the body limit it reads with when it sets one. */
  input?: { fields: readonly string[]; bodyLimit?: number }
  /** Whether this route is marked sensitive, omitted unless true. */
  sensitive?: boolean
  /** Declared database capability level for this route, omitted unless explicitly bounded. */
  dbAccess?: 'none' | 'read' | 'write'
}

/** The field names a schema decodes: a struct's, or those of every member of a union. */
function fieldNamesOf(schema: unknown): readonly string[] {
  if (Predicate.hasProperty(schema, 'fields') && Predicate.isObject(schema.fields)) return Object.keys(schema.fields)
  if (Predicate.hasProperty(schema, 'members') && Array.isArray(schema.members)) {
    return [...new Set(schema.members.flatMap((member: unknown) => fieldNamesOf(member)))]
  }

  return []
}

/**
 * What a visitor gets from a route before its action can use the records its
 * path names, as the route's layers, endpoint contract and bindings promise:
 *
 * - `'reaches'`: the action runs, with the records, and decides;
 * - `'sign-in'`: asked to sign in, a redirect to `auth.signInPath` or a 401;
 * - `'home'`: a signed-in visitor sent to `auth.homePath`, from a guests' page;
 * - `'not-found'`: a 404, as a missing record answers;
 * - `'when-public'`: records whose columns hold their binding's `publicWhen`
 *   values, and a 404 for any other;
 * - `'guard'`: a guard decides.
 *
 * The action may still refuse, with `authorize(rule)` or `forbidden`: the
 * table holds what is declared, not what the action does.
 */
export type AccessAnswer = 'reaches' | 'sign-in' | 'home' | 'not-found' | 'when-public' | 'guard'

/** Who reaches a route: a signed-out visitor, a member who owns the records its path names, and one who does not. */
export interface RouteAccess {
  readonly method: HttpMethod
  /** Its whole path, with its placeholders. */
  readonly path: string
  readonly name?: string
  readonly signedOut: AccessAnswer
  readonly owner: AccessAnswer
  readonly stranger: AccessAnswer
}

type Visitor = 'signedOut' | 'owner' | 'stranger'

/** What one kind of visitor gets from a route, by its layers, then its guards, then each record in path order. */
function answerFor(route: RouteRow, visitor: Visitor): AccessAnswer {
  const signedOut = visitor === 'signedOut'

  if (signedOut && (route.visitors === 'signed-in' || route.endpoint?.spec.auth === true)) return 'sign-in'
  if (!signedOut && route.visitors === 'guests') return 'home'
  if (route.guards > 0) return 'guard'

  let whenPublic = false

  for (const model of route.models) {
    if (model.access === 'guarded') return 'guard'

    if (Predicate.hasProperty(model.access, 'ownedBy')) {
      // A signed-out visitor is asked to sign in before the database is.
      if (signedOut) return 'sign-in'
      if (visitor === 'stranger') return 'not-found'
    }

    if (Predicate.hasProperty(model.access, 'publicWhen')) whenPublic = true
  }

  return whenPublic ? 'when-public' : 'reaches'
}

/** Who reaches a route, as its row declares it. */
export function accessOf(route: RouteRow): RouteAccess {
  return {
    method: route.method,
    path: route.routePath,
    ...(route.name !== undefined && { name: route.name }),
    signedOut: answerFor(route, 'signedOut'),
    owner: answerFor(route, 'owner'),
    stranger: answerFor(route, 'stranger'),
  }
}

/**
 * A route's row: a column its metadata leaves out holds what a route without
 * that option has, so every row reads the same way.
 */
export function routeRowOf(metadata: RouteMetadata): RouteRow {
  return Object.freeze({
    ssr: drawnOnServerByDefault(metadata.answers ?? 'page', metadata.visitors ?? 'anyone'),
    routePath: metadata.path,
    models: [],
    answers: 'page',
    cache: 'default',
    pageCache:
      metadata.method === 'get' &&
      (metadata.answers ?? 'page') === 'page' &&
      (metadata.visitors ?? 'anyone') !== 'signed-in' &&
      metadata.bindings.length === 0,
    purges: [],
    visitors: 'anyone',
    guards: 0,
    middleware: 0,
    ...metadata,
  })
}

/**
 * Whether a route without an `ssr` option has its pages drawn on the server:
 * one answering pages that guests reach, where crawlers and first visits
 * are. A page only signed-in visitors reach is drawn in the browser.
 */
export function drawnOnServerByDefault(answers: 'page' | 'json', visitors: RouteVisitors): boolean {
  return answers === 'page' && visitors !== 'signed-in'
}

/**
 * Options for finding routes.
 */
export interface FindRouteOptions {
  /** Filter by HTTP method */
  method?: HttpMethod
  /** Filter by path prefix */
  prefix?: string
  /** Filter by route name */
  name?: string
  /** Match path pattern (`*` matches anything, `{param}` one segment) */
  pathPattern?: string
}

/**
 * The routes registered on one application.
 *
 * @example
 * ```typescript
 * const { routes } = setupWeb(app, config)
 *
 * routes.toJson() // => [{ method: 'get', fullPath: '/projects/:project', ... }]
 * routes.findByName('projects.show')
 * ```
 */
export interface RecordedQueue {
  readonly binding: string
  readonly schema: S.Top
  readonly consumed: boolean
}

export interface RecordedSchedule {
  readonly name: string
  readonly cron: string
}

/** A workflow registered via `routes.workflow(...)` on an application. */
export interface RecordedWorkflow {
  readonly implemented: ImplementedWorkflow
  readonly layers: ReadonlyArray<unknown>
  readonly runEffect: WorkflowEffectRunner
}

/**
 * Per-application registry of workflow implementations, keyed by the Hono app
 * instance so chained `routes.provide(...)` builders share one registry.
 */
export class WorkflowRegistry {
  private readonly entries = new Map<string, RecordedWorkflow>()

  register(entry: RecordedWorkflow): void {
    const name = entry.implemented.spec.name

    if (this.entries.has(name)) {
      throw RouteConfigurationError.duplicateWorkflow(name).atStartup()
    }

    this.entries.set(name, entry)
  }

  get(name: string): RecordedWorkflow | undefined {
    return this.entries.get(name)
  }

  has(name: string): boolean {
    return this.entries.has(name)
  }

  all(): ReadonlyArray<RecordedWorkflow> {
    return Array.from(this.entries.values())
  }

  validateDependencies(): void {
    validateWorkflowDependencies(this.all())
  }
}

const appWorkflows = new WeakMap<object, WorkflowRegistry>()

/** Get the workflow registry owned by one Hono application. */
export function getAppWorkflowRegistry<App extends object>(app: App): WorkflowRegistry {
  const existing = appWorkflows.get(app)

  if (existing) return existing

  const registry = new WorkflowRegistry()
  appWorkflows.set(app, registry)

  return registry
}

export class RouteRegistry {
  private routes: RouteRow[] = []
  private readonly recordedQueues = new Map<string, RecordedQueue>()
  private readonly recordedSchedules = new Map<string, RecordedSchedule>()
  private readonly workflowRegistry: WorkflowRegistry

  constructor(workflowRegistry: WorkflowRegistry = new WorkflowRegistry()) {
    this.workflowRegistry = workflowRegistry
  }

  /**
   * Record a workflow registered via `routes.workflow(implementedFlow)`.
   * @internal
   */
  recordWorkflow(entry: RecordedWorkflow): void {
    this.workflowRegistry.register(entry)
  }

  /**
   * Workflows registered on this application.
   * @internal
   */
  workflows(): ReadonlyArray<RecordedWorkflow> {
    return this.workflowRegistry.all()
  }

  /**
   * Validate that every `starts.target` referenced by registered workflows is registered.
   * @internal
   */
  validateWorkflows(): void {
    this.workflowRegistry.validateDependencies()
  }

  /**
   * Record a queue consumer registered via `routes.queue(declaration, handle)`.
   * @internal
   */
  recordQueue(entry: RecordedQueue): void {
    const existing = this.recordedQueues.get(entry.binding)

    if (existing !== undefined && existing.consumed) return

    this.recordedQueues.set(entry.binding, entry)
  }

  /**
   * Queues registered on this application's route builder.
   * @internal
   */
  queues(): ReadonlyArray<RecordedQueue> {
    return Array.from(this.recordedQueues.values())
  }

  /**
   * Record a named cron schedule registered via `routes.scheduled({ ... })`.
   * @internal
   */
  recordSchedule(entry: RecordedSchedule): void {
    this.recordedSchedules.set(entry.name, entry)
  }

  /**
   * Named cron schedules registered on this application's route builder.
   * @internal
   */
  schedules(): ReadonlyArray<RecordedSchedule> {
    return Array.from(this.recordedSchedules.values())
  }

  /**
   * Register a new route.
   * Called internally by EffectRouteBuilder.
   * @throws Error if a route with the same name already exists
   */
  register(metadata: RouteMetadata): RouteRow {
    const row = routeRowOf(metadata)

    this.add(row)

    return row
  }

  /**
   * Add a row the route builder made, once Hono has accepted its route, so
   * the table never lists a route that does not answer.
   * @internal
   */
  add(row: RouteRow): void {
    this.assertNameFree(row.name)
    this.routes.push(row)
  }

  /**
   * Refuse a name another route has, before anything is registered.
   * @internal
   */
  assertNameFree(name: string | undefined): void {
    if (!name) return

    const existing = this.findByName(name)

    if (existing) {
      throw new Error(
        `Duplicate route name '${name}'. ` +
          `Already registered for ${existing.method.toUpperCase()} ${existing.fullPath}`
      )
    }
  }

  /**
   * Get all registered routes.
   */
  all(): readonly RouteRow[] {
    return this.routes
  }

  /**
   * The page a failed form on this route goes back to when the request names
   * no page of this site: its action's `form(Schema, { page })` or its
   * `form` option, else its own path when a page is registered there. A
   * JSON route has none.
   */
  formPageOf(route: RouteRow): string | undefined {
    // A JSON route answers a failed form with a 422, never a page.
    if (route.answers === 'json') return undefined

    // The page its action's form declares, or its form option: registration refuses both.
    const declared = route.input?.options.page ?? route.form

    if (declared !== undefined) return declared

    return this.routes.some((other) => other.method === 'get' && other.fullPath === route.fullPath)
      ? route.routePath
      : undefined
  }

  /**
   * Get routes filtered by criteria.
   */
  find(options: FindRouteOptions = {}): readonly RouteRow[] {
    const pattern = options.pathPattern === undefined
      ? undefined
      : new RegExp(
          `^${options.pathPattern
            .replace(/[.+?^$()|[\]\\]/g, '\\$&')
            .replace(/\*/g, '.*')
            .replace(/\{[^}]+\}/g, '[^/]+')}$`
        )

    return this.routes.filter((route) => {
      if (options.method && route.method !== options.method) return false

      if (options.prefix && !route.fullPath.startsWith(options.prefix)) return false

      if (options.name && route.name !== options.name) return false

      if (pattern && !pattern.test(route.fullPath)) return false

      return true
    })
  }

  /**
   * Find a route by name.
   */
  findByName(name: string): RouteRow | undefined {
    return this.routes.find((route) => route.name === name)
  }

  /**
   * Get total count of registered routes.
   */
  count(): number {
    return this.routes.length
  }

  /**
   * Check if a route exists.
   */
  has(path: string, method?: HttpMethod): boolean {
    return this.routes.some(
      (route) =>
        route.fullPath === path && (method === undefined || route.method === method)
    )
  }

  /**
   * Convert all routes to JSON-serializable format.
   */
  toJson(): RouteMetadataJson[] {
    return this.routes.map((route) => {
      const form = route.method === 'get' ? undefined : this.formPageOf(route)

      return {
        method: route.method,
        path: route.path,
        fullPath: route.fullPath,
        bindings: route.bindings.map((binding) => ({
          param: binding.param,
          column: binding.column,
        })),
        ...(route.name && { name: route.name }),
        routePath: route.routePath,
        models: route.models,
        answers: route.answers,
        cache: route.cache,
        pageCache: route.pageCache,
        ssr: route.ssr,
        purges: route.purges,
        ...(form !== undefined && { form }),
        visitors: route.visitors,
        guards: route.guards,
        middleware: route.middleware,
        ...(route.endpoint !== undefined && { endpoint: true as const }),
        ...(route.sensitive === true && { sensitive: true as const }),
        ...(route.dbAccess !== undefined && { dbAccess: route.dbAccess }),
        ...(route.input !== undefined && {
          input: {
            fields: fieldNamesOf(route.input.schema),
            ...(route.input.options.bodyLimit !== undefined && { bodyLimit: route.input.options.bodyLimit }),
          },
        }),
      }
    })
  }
}

const appRegistries = new WeakMap<object, RouteRegistry>()

/** Get the registry owned by one Hono application. */
export function getAppRouteRegistry<App extends object>(app: App): RouteRegistry {
  const existing = appRegistries.get(app)

  if (existing) return existing

  const registry = new RouteRegistry(getAppWorkflowRegistry(app))
  appRegistries.set(app, registry)

  return registry
}

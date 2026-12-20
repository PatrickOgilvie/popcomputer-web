/**
 * Default edge page cache.
 *
 * Pages that depend only on their URL and the deployed code are cached in
 * Cloudflare's Cache API (`caches.default`) and served from it until the next
 * deploy, without running database, auth or rendering work. A page becomes
 * dynamic, and renders on every request, as soon as producing it reads
 * anything request-specific:
 *
 * - the database, through any use of `DatabaseService`, whether its client
 *   reaches the database through a binding or a connection string;
 * - a Cloudflare binding on `c.env` it calls (D1, KV, R2, Durable Objects,
 *   service bindings, AI…), since looking at one reads nothing;
 * - request headers or the raw request through `RequestService`, or through
 *   the context a `web.services` request callback, route middleware or
 *   prefix middleware receives, or request state through
 *   `RequestStateService`;
 * - a route model binding (`{project}` placeholders).
 *
 * Signed-in requests, requests carrying app cookies or `Authorization`,
 * partial reloads, stale Inertia versions, an `X-Inertia` header other than
 * `true` (which web() answers with the HTML document), and development never
 * touch the cache. Cached pages are keyed by deploy, so a deploy never serves
 * pages rendered by the previous build, and browsers always revalidate them.
 */

import type { Context, Env, MiddlewareHandler } from 'hono'
import { createMiddleware } from 'hono/factory'
import {
  BROWSER_PAGE_CACHE_CONTROL,
  isPageResponse,
  isPartialReloadRequest,
} from './effect/response-cache.js'
import { copyTestState } from './effect/test-env.js'
import { openWebContext } from './request-context.js'
import { HEADERS } from './types.js'
import { isCurrentVersion } from './page-version.js'
import { cookieNames, sessionCookies, type SessionCookies } from './session-cookies.js'
import { isDevelopment } from './development.js'
import { setupOf } from './web-setup.js'
import { keptFrom, recordPrivacy, renderedSignedIn, type PrivacyReason } from './privacy.js'

/** Response header reporting what the page cache did: HIT, MISS, DYNAMIC or BYPASS. */
export const PAGE_CACHE_HEADER = 'X-Popweb-Cache'

/** Cache-Control for signed-in responses that set none: no cache may keep them. */
const PRIVATE_CACHE_CONTROL = 'no-store'

/**
 * Cache-Control for every other response that sets none: browsers revalidate
 * it, and no shared cache stores it.
 */
export const DEFAULT_CACHE_CONTROL = 'private, no-cache'

/**
 * Binding that identifies the deployed Worker version, from Wrangler's
 * `"version_metadata": { "binding": "CF_VERSION_METADATA" }`. With it, cached
 * pages live until the next deploy; without it, they are keyed by the asset
 * version and expire after a few minutes, so server-only changes still appear.
 */
export const VERSION_METADATA_BINDING = 'CF_VERSION_METADATA'

/** How long a cached page lives when the deploy is known. Deploys replace it sooner. */
const DEPLOY_KEYED_TTL_SECONDS = 86_400

/** How long a cached page lives when only the asset version is known. */
const ASSET_KEYED_TTL_SECONDS = 300

/**
 * Cookies that analytics, consent and Cloudflare tools set and pages do not
 * read. Any other cookie may personalize a page, so it bypasses the cache.
 */
const IGNORED_COOKIE_PREFIXES = [
  '_ga',
  '_gid',
  '_gat',
  '_gcl_',
  '_fbp',
  '_fbc',
  '_hj',
  '_pk_',
  'ph_',
  'ajs_',
  'mp_',
  '__cf_bm',
  '_cfuvid',
  'cf_clearance',
  '__cflb',
  '__pop_',
  '__Host-pop_',
]

/** The subset of Cloudflare's Cache API the page cache uses. */
export interface PageCacheStore {
  match(request: Request): Promise<Response | undefined>
  put(request: Request, response: Response): Promise<void>
}

/** What a cached page holds: the HTML document, or the Inertia page object. */
export type PageVariant = 'html' | 'inertia'

/** Per-request page-cache state, kept on the request context. */
export interface PageCacheState {
  readonly key: Request
  /** The variant the key names, which a response must be to be stored under it. */
  readonly variant: PageVariant
  readonly ttl: number
  /**
   * Whether producing the page read a binding, a header or request state.
   * @deprecated privacy.ts records why, which the page cache reads. Removed in 2.0.
   */
  readonly dynamic: boolean
  /** Set by the route handler when the route allows default caching. */
  routeAllowsDefault: boolean
}

export interface PageCacheOptions {
  /** The Inertia asset version, as passed to setupWeb. */
  readonly version: string | (() => string)
  /** A custom session cookie name, as passed to setupWeb's auth config. */
  readonly sessionCookie?: string
  /** The cache to use. Defaults to `caches.default` when the runtime has one. */
  readonly store?: PageCacheStore
  /** Query parameter names permitted in cache keys. Any other query string skips caching. */
  readonly cacheQueryAllowlist?: ReadonlyArray<string> | ReadonlySet<string>
}

/**
 * Record that the current page read request-specific data, so no cache may
 * keep it: neither the default page cache nor a route's `cache` option.
 */
export function markPageDynamic<E extends Env>(c: Context<E>): void {
  recordPrivacy(c, 'request')
}

/** Reads of a request that no cache key holds: its headers, and the raw request, which carries them and Cloudflare's `cf` data. */
export const HEADER_READS: ReadonlySet<PropertyKey> = new Set(['header', 'raw'])

/**
 * Hono's context, with each read of `reads` on its request recorded as
 * `reason`: the context the framework hands application code that runs
 * while a response is produced, such as route middleware, so a header that
 * code decides from keeps the response out of every cache that answers
 * before it runs, as a header read through RequestService does.
 */
export function observedRequestContext<E extends Env>(
  c: Context<E>,
  observe: {
    readonly reads?: ReadonlySet<PropertyKey>
    readonly reason?: PrivacyReason
  } = {}
): Context<E> {
  const reads = observe.reads ?? HEADER_READS
  const reason = observe.reason ?? 'request'
  const mark = () => recordPrivacy(c, reason)
  // Hono's Context and HonoRequest keep private fields, so every member is
  // read, called and written with the original as its receiver.
  const req = new Proxy(c.req, {
    get(target, key) {
      if (reads.has(key)) mark()

      const value: unknown = Reflect.get(target, key, target)

      return value instanceof Function ? value.bind(target) : value
    },
  })

  return new Proxy(c, {
    get(target, key) {
      if (key === 'req') return req

      const value: unknown = Reflect.get(target, key, target)

      return value instanceof Function ? value.bind(target) : value
    },
    set: (target, key, value) => Reflect.set(target, key, value, target),
  })
}

/**
 * Record that the route handling this request allows default page caching.
 * Effect routes call this; plain Hono handlers never do, so they are never
 * cached by default.
 */
export function allowDefaultPageCache<E extends Env>(c: Context<E>): void {
  const state = openWebContext(c).pageCache

  if (state) {
    state.routeAllowsDefault = true
  }
}

/**
 * Whether the request carries credentials: an `Authorization` header, or one
 * of the application's session cookies.
 */
export function carriesCredentials<E extends Env>(c: Context<E>, cookies: SessionCookies = setupOf(c).sessionCookies): boolean {
  return c.req.header('Authorization') !== undefined || cookies.sentIn(c.req.header('Cookie'))
}

/**
 * Whether the response is someone's own, which no shared cache may keep: the
 * request carries credentials, or its visitor is signed in, by the session
 * lookup or by a layer that gives the action its user, as an API key's does.
 */
export function isPersonalRequest<E extends Env>(c: Context<E>): boolean {
  return openWebContext(c).authUser !== undefined || renderedSignedIn(c) || carriesCredentials(c)
}

/**
 * The Cache-Control for a response that states none: `no-store` when it is
 * someone's own or sets a cookie, such as a new session, and
 * DEFAULT_CACHE_CONTROL otherwise.
 */
export function defaultCacheControl<E extends Env>(c: Context<E>, setsCookie: boolean): string {
  return isPersonalRequest(c) || setsCookie ? PRIVATE_CACHE_CONTROL : DEFAULT_CACHE_CONTROL
}

/**
 * Give the response the policy defaultCacheControl names, unless it states
 * its own.
 */
export function applyDefaultCacheControl<E extends Env>(c: Context<E>): void {
  if (c.res.headers.has('Cache-Control')) {
    return
  }

  const result = new Response(c.res.body, c.res)
  result.headers.set('Cache-Control', defaultCacheControl(c, result.headers.has('Set-Cookie')))
  // oxlint-disable-next-line no-param-reassign -- Hono middleware replaces c.res to apply the framework's response policy.
  c.res = result
}

/**
 * Middleware that gives every response without a Cache-Control header the
 * policy defaultCacheControl names. Workers Cache, once enabled, stores a
 * response without one for a heuristic lifetime and serves it to every
 * visitor, so a page rendered per request must say it is not shared.
 * setupWeb installs it outermost; a response that states its own policy
 * keeps it. web() applies the same policy to its responses when this does
 * not run around it.
 */
export function privateByDefault<E extends Env>(): MiddlewareHandler<E> {
  // oxlint-disable-next-line effecttsgo/async-function -- Hono middleware uses native next() promises.
  return createMiddleware<E>(async (c, next) => {
    openWebContext(c).cacheControlByDefault = true

    await next()

    applyDefaultCacheControl(c)
  })
}

/**
 * Middleware that serves cached static pages and stores new ones. setupWeb
 * installs it by default; lower-level compositions add it before
 * webServices() so database and auth setup is skipped on a hit.
 */
export function pageCache<E extends Env>(options: PageCacheOptions): MiddlewareHandler<E> {
  const allowedQueryParams: ReadonlySet<string> | undefined =
    options.cacheQueryAllowlist === undefined ? undefined : new Set(options.cacheQueryAllowlist)

  // oxlint-disable-next-line effecttsgo/async-function -- Hono middleware and the Cache API use native next()/Response promises.
  return createMiddleware<E>(async (c, next) => {
    // setupWeb's settings name the session cookie; a stack composed by hand
    // gives it here, since the page cache runs before the session lookup.
    if (carriesCredentials(c, options.sessionCookie === undefined ? setupOf(c).sessionCookies : sessionCookies([options.sessionCookie]))) {
      await next()
      markPrivate(c)
      markResponse(c, 'BYPASS')

      return
    }

    const store = options.store ?? defaultPageCacheStore()

    if (!store || isDevelopment(c, setupOf(c).errors) || c.req.method !== 'GET') {
      await next()

      // A request signed in without a session cookie, as testEnv's signedIn
      // signs it in, gets the signed-in policy a session cookie gets.
      if (openWebContext(c).authUser !== undefined) {
        markPrivate(c)
        markResponse(c, 'BYPASS')
      }

      return
    }

    const version = options.version instanceof Function ? options.version() : options.version
    const variant = requestVariant(c)

    if (variant === undefined || !isCacheableRequest(c, version, variant)) {
      await next()
      markResponse(c, 'BYPASS')

      return
    }

    const queryAllowed = hasAllowedQueryString(c.req.url, allowedQueryParams)

    if (!queryAllowed) {
      await next()
      markResponse(c, 'BYPASS')

      return
    }

    const deploy = deployIdentity(c, version)
    const state: PageCacheState = {
      key: cacheKey(c, deploy.id, variant),
      variant,
      ttl: deploy.ttl,
      get dynamic() {
        return keptFrom(c, 'page')
      },
      routeAllowsDefault: false,
    }

    const cached = await matchQuietly(store, state.key)

    if (cached) {
      return servedFromCache(cached)
    }

    openWebContext(c).pageCache = state
    // Downstream code sees bindings that report reads, so a page that queries
    // D1 or KV, or calls a Durable Object or service, renders dynamically.
    // oxlint-disable-next-line no-param-reassign -- The page cache swaps in an observed env for the rest of this request.
    c.env = trackBindings(c.env, () => recordPrivacy(c, 'data'))

    await next()

    // A request signed in without a session cookie, as testEnv's signedIn
    // signs it in, gets the signed-in policy once the user is known.
    if (openWebContext(c).authUser !== undefined) {
      markPrivate(c)
      markResponse(c, 'BYPASS')

      return
    }

    if (!shouldStore(c, state, queryAllowed)) {
      if (state.routeAllowsDefault && isPageResponse(c.res.headers)) {
        markResponse(c, 'DYNAMIC')
      }

      return
    }

    // oxlint-disable-next-line no-param-reassign -- Hono middleware replaces c.res to apply the framework's response policy.
    c.res = storeWhenComplete(c, store, state)
  })
}

/**
 * Return the response with a body that records itself as it streams. Once
 * the client has read all of it, every middleware has run, so the final
 * headers decide: the page is stored only if nothing outside the framework
 * marked it private, uncacheable or cookie-setting.
 */
function storeWhenComplete<E extends Env>(
  c: Context<E>,
  store: PageCacheStore,
  state: PageCacheState
): Response {
  const response = withBrowserPolicy(c.res, 'MISS')
  const source = response.body

  if (source === null) {
    return response
  }

  const reader = source.getReader()
  const chunks: Uint8Array[] = []
  let settle = () => {}
  waitUntil(c, new Promise<void>((resolve) => {
    settle = resolve
  }))

  // The body has been read to its end, or has failed or been cancelled. A
  // page is kept only once it is whole, and only if nothing reading it, to its
  // last chunk, made it someone's own: a binding read while it streamed counts.
  const finish = (complete: boolean) => {
    const final = c.res

    if (!complete || !finalHeadersAllowStore(final.headers) || keptFrom(c, 'page')) {
      settle()

      return
    }

    // A store that throws as it is called settles as one that rejects does.
    Promise.resolve()
      .then(() => store.put(state.key, storedCopy(new Response(concatenate(chunks), final), state.ttl)))
      .catch(() => {})
      .finally(settle)
  }

  const body = new ReadableStream<Uint8Array>({
    // oxlint-disable-next-line effecttsgo/async-function -- ReadableStream sources are promise-based.
    async pull(controller) {
      const { done, value } = await reader.read().catch((cause: unknown) => {
        finish(false)

        throw cause
      })

      if (done) {
        controller.close()
        finish(true)

        return
      }

      chunks.push(value)
      controller.enqueue(value)
    },
    cancel(reason) {
      finish(false)

      return reader.cancel(reason)
    },
  })

  return new Response(body, response)
}

function concatenate(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const body = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.byteLength, 0))
  let offset = 0

  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }

  return body
}

/** The final response still carries the page cache's own policy and no cookie. */
function finalHeadersAllowStore(headers: Headers): boolean {
  return (
    headers.get('Cache-Control') === BROWSER_PAGE_CACHE_CONTROL &&
    !headers.has('Set-Cookie')
  )
}

function defaultPageCacheStore(): PageCacheStore | undefined {
  const storage: unknown = Reflect.get(globalThis, 'caches')
  const store: unknown = storage instanceof Object ? Reflect.get(storage, 'default') : undefined

  return isPageCacheStore(store) ? store : undefined
}

function isPageCacheStore(value: unknown): value is PageCacheStore {
  return (
    value instanceof Object &&
    Reflect.get(value, 'match') instanceof Function &&
    Reflect.get(value, 'put') instanceof Function
  )
}


/**
 * The variant web() answers this request with: the Inertia page object only
 * for `X-Inertia: true`, the HTML document without the header. Any other
 * value (`1`, `false`, `TRUE`, empty, a repeated header) is neither, and
 * web() answers it with the HTML document, so it never reads or fills the
 * Inertia key.
 */
function requestVariant<E extends Env>(c: Context<E>): PageVariant | undefined {
  const inertia = c.req.header(HEADERS.INERTIA)

  if (inertia === undefined) {
    return 'html'
  }

  return inertia === 'true' ? 'inertia' : undefined
}

function isCacheableRequest<E extends Env>(c: Context<E>, version: string, variant: PageVariant): boolean {
  if (c.req.header('Upgrade') !== undefined) {
    return false
  }

  if (isPartialReloadRequest((name) => c.req.header(name))) {
    return false
  }

  // A stale Inertia client must reach web(), which answers 409 so the client
  // reloads with the current assets.
  if (variant === 'inertia' && !isCurrentVersion(c.req.header(HEADERS.VERSION) ?? '', version)) {
    return false
  }

  return cookieNames(c.req.header('Cookie')).every((name) =>
    IGNORED_COOKIE_PREFIXES.some((prefix) => name.startsWith(prefix))
  )
}

function deployIdentity<E extends Env>(
  c: Context<E>,
  version: string
): { readonly id: string; readonly ttl: number } {
  const env: object = c.env ?? {}
  const metadata: unknown = Object.getOwnPropertyDescriptor(env, VERSION_METADATA_BINDING)?.value
  const id: unknown = metadata instanceof Object ? Reflect.get(metadata, 'id') : undefined

  if (typeof id === 'string' && id.length > 0) {
    return { id: `deploy-${id}`, ttl: DEPLOY_KEYED_TTL_SECONDS }
  }

  return { id: `assets-${version}`, ttl: ASSET_KEYED_TTL_SECONDS }
}

/**
 * The cache key: the request URL under a prefix naming the deploy and the
 * page variant (HTML document or Inertia page object).
 */
function cacheKey<E extends Env>(c: Context<E>, deploy: string, variant: PageVariant): Request {
  const url = new URL(c.req.url)

  return new Request(
    `${url.origin}/__popweb/page/${encodeURIComponent(deploy)}/${variant}${url.pathname}${url.search}`
  )
}

// oxlint-disable-next-line effecttsgo/async-function -- The Cache API is promise-based; a failed lookup is a miss, never an error.
async function matchQuietly(store: PageCacheStore, key: Request): Promise<Response | undefined> {
  try {
    return await store.match(key)
  } catch {
    return undefined
  }
}

function hasAllowedQueryString(
  rawUrl: string,
  allowed: ReadonlySet<string> | undefined,
): boolean {
  const url = new URL(rawUrl)

  if (url.search === '') {
    return true
  }

  if (allowed === undefined || allowed.size === 0) {
    return false
  }

  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key)) {
      return false
    }
  }

  return true
}

function shouldStore<E extends Env>(c: Context<E>, state: PageCacheState, queryAllowed: boolean): boolean {
  const response = c.res
  const vary = response.headers.get('Vary')

  return (
    queryAllowed &&
    state.routeAllowsDefault &&
    !keptFrom(c, 'page') &&
    openWebContext(c).authUser === undefined &&
    response.status === 200 &&
    isPageResponse(response.headers) &&
    isVariantResponse(response.headers, state.variant) &&
    !response.headers.has('Set-Cookie') &&
    !response.headers.has('Cache-Control') &&
    // A page that varies on more than the Inertia variant depends on request
    // headers the key does not include.
    (vary === null ||
      vary.split(',').every((name) => name.trim().toLowerCase() === HEADERS.INERTIA.toLowerCase()))
  )
}

/**
 * Whether a response is the variant its key names: a page object answers
 * `X-Inertia: true`, and the HTML document answers no X-Inertia header.
 */
function isVariantResponse(headers: Headers, variant: PageVariant): boolean {
  const inertia = headers.get(HEADERS.INERTIA)

  return variant === 'inertia' ? inertia === 'true' : inertia === null
}

/** The copy kept in the Cache API: fresh for `ttl`, without per-response headers. */
function storedCopy(response: Response, ttl: number): Response {
  const stored = new Response(response.body, response)
  stored.headers.set('Cache-Control', `public, max-age=${ttl}`)
  stored.headers.delete('Vary')
  stored.headers.delete(PAGE_CACHE_HEADER)
  stored.headers.delete('Server-Timing')

  return stored
}

function servedFromCache(cached: Response): Response {
  // The stored copy's Cache-Control is the Cache API's TTL; browsers get the page policy.
  const response = new Response(cached.body, cached)
  response.headers.set('Vary', HEADERS.INERTIA)

  return withBrowserPolicy(response, 'HIT')
}

/** Browsers revalidate cached pages: a page belongs to the deploy that rendered it. */
function withBrowserPolicy(response: Response, status: 'HIT' | 'MISS'): Response {
  const result = new Response(response.body, response)
  result.headers.set('Cache-Control', BROWSER_PAGE_CACHE_CONTROL)
  result.headers.set(PAGE_CACHE_HEADER, status)

  return result
}

/** Signed-in responses that set no Cache-Control are kept out of every cache. */
function markPrivate<E extends Env>(c: Context<E>): void {
  if (c.res.headers.has('Cache-Control')) {
    return
  }

  const result = new Response(c.res.body, c.res)
  result.headers.set('Cache-Control', PRIVATE_CACHE_CONTROL)
  // oxlint-disable-next-line no-param-reassign -- Hono middleware replaces c.res to apply the framework's response policy.
  c.res = result
}

function markResponse<E extends Env>(c: Context<E>, status: 'DYNAMIC' | 'BYPASS'): void {
  if (!isPageResponse(c.res.headers) || c.res.headers.has(PAGE_CACHE_HEADER)) {
    return
  }

  const result = new Response(c.res.body, c.res)
  result.headers.set(PAGE_CACHE_HEADER, status)
  // oxlint-disable-next-line no-param-reassign -- Hono middleware replaces c.res to apply the framework's response policy.
  c.res = result
}

function waitUntil<E extends Env>(c: Context<E>, work: Promise<void>): void {
  try {
    c.executionCtx.waitUntil(work)
  } catch {
    // No execution context (tests, local tooling): the put settles on its own.
  }
}

/**
 * Copy an env whose bindings report each use through `onRead`, as
 * {@link trackBinding} says what one is. Plain values (vars and secrets) and
 * plain objects are copied unchanged; class instances, which is what
 * Cloudflare bindings are, are wrapped.
 */
export function trackBindings<T>(env: T, onRead: () => void): T {
  if (!(env instanceof Object)) {
    return env
  }

  const tracked: object = Object.create(Object.getPrototypeOf(env))

  for (const key of Reflect.ownKeys(env)) {
    const descriptor = Reflect.getOwnPropertyDescriptor(env, key)

    if (descriptor === undefined) {
      continue
    }

    if ('value' in descriptor && isBinding(descriptor.value)) {
      Reflect.defineProperty(tracked, key, {
        ...descriptor,
        value: trackBinding(descriptor.value, onRead),
      })
    } else {
      Reflect.defineProperty(tracked, key, descriptor)
    }
  }

  // The copy carries what testEnv attached, which it keys by the env object.
  copyTestState(env, tracked)

  // SAFETY: `tracked` copies every own property of `env` onto the same
  // prototype, substituting only behaviour-preserving binding proxies.
  return tracked as T
}

function isBinding(value: unknown): value is object {
  if (!(value instanceof Object) || Array.isArray(value)) {
    return false
  }

  const prototype: unknown = Object.getPrototypeOf(value)

  return prototype !== null && prototype !== Object.prototype && prototype !== Function.prototype
}

/**
 * The request's database client, reporting each use to the page cache, so a
 * page that reads data renders per request however its client reaches the
 * database: a client built from a connection string reads no binding. Only
 * the page cache's flag is set, so a route's own `cache` option, which keeps
 * data reads for a fixed time, still applies.
 */
export function trackDatabase<E extends Env, T>(c: Context<E>, db: T): T {
  if (!(db instanceof Object)) {
    return db
  }

  return trackBinding(db, () => recordPrivacy(c, 'data'))
}

/** A value with no members of its own, so nothing a binding holds can be reached through it. */
const isPrimitive = (value: unknown): boolean =>
  value === null || (typeof value !== 'object' && typeof value !== 'function')

/**
 * `binding`, reporting through `onRead` each use that can bring a page data:
 * calling a method, or taking out anything else that is not a primitive,
 * such as Drizzle's `db.query`, or an RPC method, which workerd makes callable
 * without making it a Function.
 *
 * Looking at a binding is no use of it, so a page reads nothing by a check
 * that a method exists, as the sign-in limits make of their binding on every
 * request, or by a setting such as the connection string a `database` factory
 * takes from Hyperdrive on every request. A method is handed out unreported
 * and reports when it is called.
 */
function trackBinding<T extends object>(binding: T, onRead: () => void): T {
  return new Proxy(binding, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target)

      if (typeof key === 'symbol' || key === 'then' || isPrimitive(value)) {
        return value
      }

      const own = Reflect.getOwnPropertyDescriptor(target, key)

      // Proxy invariant: a frozen own property must be returned as is.
      if (own && own.configurable === false && own.writable === false) {
        onRead()

        return value
      }

      // Bindings and clients are objects whose methods need the real
      // receiver; a class is returned as itself.
      if (value instanceof Function && key !== 'constructor') {
        return trackBinding(value.bind(target), onRead)
      }

      onRead()

      return value
    },
    // A client that is itself a function, as postgres.js's `sql` is, and each
    // method; the trap runs only for those.
    apply(target, receiver, args) {
      onRead()

      return target instanceof Function ? Reflect.apply(target, receiver, args) : undefined
    },
    // A class a binding holds, which is a method to the trap above.
    construct(target, args) {
      onRead()

      return target instanceof Function ? Reflect.construct(target, args) : target
    },
  })
}

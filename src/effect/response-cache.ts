/**
 * Workers Cache Integration
 *
 * The response-cache policy for Cloudflare Workers Cache. The `cache`
 * route option declares intent; this module owns every correctness rule:
 * only successful GET/HEAD responses qualify, HTML and JSON page objects are
 * distinct variants (Vary: X-Inertia), a request with cookies never receives
 * the cookieless copy (Vary: Cookie), and partial reloads are never stored.
 *
 * Pages (HTML documents and Inertia page objects) belong to the deploy that
 * rendered them: the document names that build's hashed assets and the page
 * object carries its props. Browsers therefore revalidate pages on every use,
 * only Cloudflare keeps them (Cloudflare-CDN-Cache-Control, which Cloudflare
 * strips before the response reaches the client), and every cached page
 * carries PAGE_CACHE_TAG. Workers Cache keys entries by Worker version, so a
 * deploy starts from an empty cache; with `cross_version_cache` enabled,
 * purge the tag after each deploy instead.
 *
 * This is the response cache in FRONT of the Worker (zero CPU on hit) —
 * distinct from CacheService, the KV-backed data cache inside actions.
 */

import { Predicate, Context, Data, Duration, Effect, Exit, Option, Schedule, Schema as S } from 'effect'
import { CacheService, type ExecutionContextClient } from './services.js'
import { writeTagGenerations } from '../cache.js'
import { cell, type Refused, type Table } from '../machine.js'
import { afterCommit } from './commit.js'
import { HEADERS } from '../types.js'
import { setsRecipientState } from '../response-output.js'
import { createStructuredError, ErrorCodes } from './error-catalog.js'
import { emptyContext } from './error-context.js'
import type { ErrorContext, StructuredError } from './error-types.js'
import type { Registered } from './register.js'

/**
 * Declarative caching for a route's responses via Workers Cache.
 * Applied to GET/HEAD responses with 2xx status only.
 *
 * Pages are kept only by Cloudflare (Cloudflare-CDN-Cache-Control) and are
 * tagged with PAGE_CACHE_TAG. Browsers revalidate pages, so they never load
 * assets a deploy removed. Other responses (JSON APIs, text) use these
 * values in Cache-Control for every cache.
 */
export interface RouteCacheOptions {
  /** max-age in seconds. */
  maxAge: number
  /** stale-while-revalidate in seconds. */
  staleWhileRevalidate?: number
  /**
   * Cache-Tag values for what the page reads besides its route's records,
   * such as `['posts']` for an index the posts' routes purge. A bound route
   * is always tagged with each of its records (see recordCacheTag); these
   * append after them.
   */
  tags?: readonly CacheTag[]
}

/**
 * Cache-Tag carried by every page the `cache` route option stores. Workers
 * Cache already starts each deploy from an empty cache; with
 * `cross_version_cache` enabled, purge this tag after each deploy with
 * ResponseCacheService.
 */
export const PAGE_CACHE_TAG = 'popweb:page'

/**
 * Cache-Control browsers receive for cached pages: revalidate on every use,
 * because a page belongs to the deploy that rendered it.
 */
export const BROWSER_PAGE_CACHE_CONTROL = 'public, max-age=0, must-revalidate'

const MAX_CACHE_TAG_LENGTH = 1024

const MAX_CACHE_TAG_COUNT = 1000

const MAX_CACHE_TAG_HEADER_LENGTH = 16 * 1024

const MAX_CACHE_PURGE_TAG_COUNT = 100

export type PreparedCacheTags =
  | { readonly _tag: 'valid'; readonly tags: readonly string[] }
  | { readonly _tag: 'invalid'; readonly reason: string }

const PreparedCacheTags = Data.taggedEnum<PreparedCacheTags>()

interface ResponseCacheHeaders {
  [header: string]: string
}

/**
 * Convert tags to Cloudflare's printable-ASCII wire format. Valid tag
 * characters remain unchanged; whitespace, Unicode, control characters, and
 * commas are percent-encoded so reads and purges use the same stable value.
 */
export function prepareCacheTagsWithLimits(
  tags: readonly string[],
  limits: {
    readonly maxLength: number
    readonly maxCount: number
    readonly maxAggregateLength?: number
  }
): PreparedCacheTags {
  const prepared: string[] = []
  const identities = new Set<string>()

  for (const [index, tag] of tags.entries()) {
    if (!S.is(S.String)(tag) || tag.length === 0) {
      return PreparedCacheTags.invalid({
        reason: `cache tag at index ${index} must be a non-empty string`
      })
    }

    let encoded = ''

    for (const character of tag) {
      const codePoint = character.codePointAt(0)

      if (
        codePoint !== undefined &&
        codePoint >= 0x21 &&
        codePoint <= 0x7e &&
        character !== ','
      ) {
        encoded += character
        continue
      }

      try {
        encoded += encodeURIComponent(character)
      } catch {
        return PreparedCacheTags.invalid({
          reason: `cache tag at index ${index} contains invalid Unicode`
        })
      }
    }

    if (encoded.length > limits.maxLength) {
      return PreparedCacheTags.invalid({
        reason:
          `cache tag at index ${index} exceeds Cloudflare's ` +
          `${limits.maxLength}-character limit after encoding`
      })
    }

    const identity = encoded.toLowerCase()

    if (!identities.has(identity)) {
      identities.add(identity)
      prepared.push(encoded)
    }
  }

  if (prepared.length > limits.maxCount) {
    return PreparedCacheTags.invalid({
      reason: `cache tag count exceeds Cloudflare's ${limits.maxCount}-tag limit`
    })
  }

  if (
    limits.maxAggregateLength !== undefined &&
    prepared.join(',').length > limits.maxAggregateLength
  ) {
    return PreparedCacheTags.invalid({
      reason:
        `Cache-Tag header exceeds Cloudflare's ` +
        `${limits.maxAggregateLength}-character aggregate limit`
    })
  }

  return PreparedCacheTags.valid({
    tags: prepared,
  })
}

export function prepareCacheTags(
  tags: readonly string[]
): PreparedCacheTags {
  return prepareCacheTagsWithLimits(tags, {
    maxLength: MAX_CACHE_TAG_LENGTH,
    maxCount: MAX_CACHE_TAG_COUNT,
    maxAggregateLength: MAX_CACHE_TAG_HEADER_LENGTH,
  })
}

export function prepareCachePurgeTags(
  tags: readonly string[]
): PreparedCacheTags {
  return prepareCacheTagsWithLimits(tags, {
    maxLength: MAX_CACHE_TAG_LENGTH,
    maxCount: MAX_CACHE_PURGE_TAG_COUNT,
  })
}

type DeclaredSchema = Registered<'schema', never>

/** A table of the application's registered Drizzle schema. */
export type TableName = [DeclaredSchema] extends [never] ? string : Extract<keyof DeclaredSchema, string>

/**
 * A Cache-Tag the application names: a table of its schema, by its key in the
 * schema (`planPrices`, not the SQL name `plan_prices`), which an index of the
 * table's records carries, or one record, `recordCacheTag(table, key)`. Any
 * string before the application registers its schema.
 */
export type CacheTag = [DeclaredSchema] extends [never] ? string : TableName | `${TableName}:${string}`

/**
 * The Cache-Tag that names one database record: `{table}:{primary key}`. A
 * cached page tags itself with the record of each of its route's bindings,
 * and `purges: true` purges the records its route's bindings name, so a page
 * read through `/posts/{post:slug}` is purged by `PUT /posts/{post}`. Purge
 * it yourself when a record changes elsewhere, such as in a queue consumer,
 * with `purgeCache`, which reaches the data cache and Workers Cache alike.
 *
 * @example
 * yield* purgeCache(recordCacheTag('posts', post.id))
 */
export function recordCacheTag<const Table extends TableName>(
  table: Table,
  key: string | number | bigint
): `${Table}:${string}` {
  // SAFETY: formatRecordTag writes `${table}:${key}`.
  return formatRecordTag(table, key) as `${Table}:${string}`
}

/** recordCacheTag for a table name the route's binding plan resolved. */
export function formatRecordTag(table: string, key: unknown): string {
  return `${table}:${String(key)}`
}

/**
 * Inputs to the pure cache-policy decision, extracted from the request,
 * the response, and the route configuration by the routing shell.
 */
export interface CachePolicyInput {
  readonly method: string
  readonly status: number
  /** True when the request carries X-Inertia-Partial-* headers. */
  readonly isPartialReload: boolean
  /**
   * True when the finished response sets a cookie (an application cookie,
   * Better Auth's, the session lookup's or the flash cookie) or Better
   * Auth's set-auth-token: never stored by any cache.
   */
  readonly setsCookie: boolean
  /**
   * True when the request carries authentication or other private state.
   * Workers Cache may serve a hit without running the Worker, so public cache
   * entries must not depend on Authorization/Cookie headers or auth props.
   */
  readonly hasPrivateRequestState: boolean
  /** Existing Cache-Control header from the handler response, if any. */
  readonly existingCacheControl?: string | null
  /** True when the response is a page (see isPageResponse). */
  readonly isPage: boolean
  /** The route's record tags (see recordCacheTag); static option tags append. */
  readonly derivedTags: readonly string[]
  readonly options: RouteCacheOptions
}

/**
 * The cache-policy decision for one response.
 * - apply: emit the given headers
 * - noStore: a partial reload, a signed-in request, or a response that sets
 *   a cookie; forbid storage
 * - skip: leave the response untouched; `warning` names a route
 *   misconfiguration worth surfacing in development
 */
export type CachePolicyDecision =
  | { readonly _tag: 'apply'; readonly headers: Readonly<Record<string, string>> }
  | { readonly _tag: 'noStore' }
  | { readonly _tag: 'skip'; readonly warning?: string }

const CachePolicyDecision = Data.taggedEnum<CachePolicyDecision>()

const CACHEABLE_METHODS = new Set(['GET', 'HEAD'])

/**
 * Workers Cache answers before the Worker runs, so a cached response must
 * name every request header it depends on: the Inertia variant, cookies, and
 * Authorization headers so a bearer-authenticated request never receives an
 * anonymous public entry. Workers Cache compares each named header exactly as
 * sent: requests without credentials share one copy, and a request carrying
 * credentials is served only an entry stored for the identical header.
 */
const CACHED_RESPONSE_VARY = `${HEADERS.INERTIA}, Cookie, Authorization`

/**
 * Decide the cache headers for a response. Pure: all request/response facts
 * arrive as inputs, making the policy directly testable.
 */
export function decideCachePolicy(input: CachePolicyInput): CachePolicyDecision {
  if (!CACHEABLE_METHODS.has(input.method.toUpperCase())) {
    return CachePolicyDecision.skip({})
  }

  // Partial reloads are keyed by unbounded X-Inertia-Partial-* combinations;
  // storing them would explode the variant space. Forbid storage outright.
  if (input.isPartialReload) {
    return CachePolicyDecision.noStore()
  }

  if (input.status < 200 || input.status >= 300) {
    return CachePolicyDecision.skip({})
  }

  // The handler's own directives win when they are stricter than the route
  // policy: no-store (never store), private (per-recipient), and no-cache
  // (revalidate every use) must not be replaced with `public, max-age`.
  if (
    hasCacheControlDirective(input.existingCacheControl, 'no-store') ||
    hasCacheControlDirective(input.existingCacheControl, 'private') ||
    hasCacheControlDirective(input.existingCacheControl, 'no-cache')
  ) {
    return CachePolicyDecision.skip({})
  }

  // A Set-Cookie response is per-recipient by definition: no cache may keep it.
  if (input.setsCookie) {
    return CachePolicyDecision.noStore()
  }

  // A signed-in visitor's response is their own. Cached responses vary on
  // Cookie, so this visitor never receives the guests' copy either.
  if (input.hasPrivateRequestState) {
    return CachePolicyDecision.noStore()
  }

  const directives = [`public`, `max-age=${input.options.maxAge}`]

  if (input.options.staleWhileRevalidate !== undefined) {
    directives.push(`stale-while-revalidate=${input.options.staleWhileRevalidate}`)
  }

  // A page names one deploy's hashed assets (HTML) or carries its props
  // (page object). A browser copy cannot be purged, so browsers revalidate
  // every use and only shared caches, which a deploy can purge by tag, keep it.
  const headers: ResponseCacheHeaders = input.isPage
    ? {
        'Cache-Control': BROWSER_PAGE_CACHE_CONTROL,
        'Cloudflare-CDN-Cache-Control': directives.join(', '),
        Vary: CACHED_RESPONSE_VARY,
      }
    : {
        'Cache-Control': directives.join(', '),
        Vary: CACHED_RESPONSE_VARY,
      }

  const preparedTags = prepareCacheTags([
    ...input.derivedTags,
    ...(input.options.tags ?? []),
    ...(input.isPage ? [PAGE_CACHE_TAG] : []),
  ])

  if (Predicate.isTagged(preparedTags, 'invalid')) {
    return CachePolicyDecision.skip({
      warning:
        `has an invalid Cache-Tag configuration (${preparedTags.reason}); ` +
        'public caching is disabled for it.'
    })
  }

  if (preparedTags.tags.length > 0) {
    headers['Cache-Tag'] = preparedTags.tags.join(',')
  }

  return CachePolicyDecision.apply({ headers })
}

function hasCacheControlDirective(
  header: string | null | undefined,
  directive: string
): boolean {
  if (!header) {
    return false
  }

  const expected = directive.toLowerCase()

  return header.split(',').some((part) => {
    const [name] = part.trim().toLowerCase().split('=', 1)

    return name === expected
  })
}

/**
 * Whether a response is a page: an HTML document, or an Inertia page object
 * (JSON marked with X-Inertia: true).
 */
export function isPageResponse(headers: Headers): boolean {
  const contentType = headers.get('Content-Type')?.toLowerCase() ?? ''

  return (
    headers.get(HEADERS.INERTIA) === 'true' ||
    contentType.startsWith('text/html')
  )
}

/**
 * Whether a request is an Inertia partial reload.
 */
export function isPartialReloadRequest(header: (name: string) => string | undefined): boolean {
  return (
    header(HEADERS.PARTIAL_COMPONENT) !== undefined ||
    header(HEADERS.PARTIAL_DATA) !== undefined ||
    header(HEADERS.PARTIAL_EXCEPT) !== undefined
  )
}

/** What a route's `cache` option decides from, beside its finished response. */
export interface RouteCacheFacts {
  readonly method: string
  readonly isPartialReload: boolean
  /** Whether the response depends on what no shared cache's key holds. */
  readonly hasPrivateRequestState: () => boolean
  /** The route's record tags, which its static option tags join. */
  readonly derivedTags: readonly string[]
  /** The Cache-Control a response that states none gets, given whether it sets something of the recipient's own. */
  readonly defaultCacheControl: (setsCookie: boolean) => string
  /** Tell the developer the option stores nothing on this route. */
  readonly warn: (warning: string) => void
}

/**
 * A route's finished response with its `cache` option applied, once every
 * cookie and header it carries is on it:
 *
 * - `'no-store'`: no cache keeps it, unless it says otherwise itself;
 * - `'private'`: only the visitor's browser keeps it, or nothing at all when
 *   it is someone's own or sets a cookie, as the default policy says, which
 *   holds in an application composed without setupWeb's privateByDefault;
 * - an object: the shared cache keeps it for that long, as decideCachePolicy
 *   decides, with the route's record tags;
 * - none: the response as it is, which the default policy answers later.
 */
export function applyRouteCacheOption(
  response: Response,
  option: RouteCacheOptions | 'private' | 'no-store' | undefined,
  facts: RouteCacheFacts
): Response {
  if (option === undefined) return response

  if (option === 'no-store' || option === 'private') {
    if (response.headers.has('Cache-Control')) return response

    const headers = new Headers(response.headers)
    headers.set('Cache-Control', option === 'no-store' ? 'no-store' : facts.defaultCacheControl(setsRecipientState(response)))

    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }

  const decision = decideCachePolicy({
    method: facts.method,
    status: response.status,
    isPartialReload: facts.isPartialReload,
    setsCookie: setsRecipientState(response),
    hasPrivateRequestState: facts.hasPrivateRequestState(),
    existingCacheControl: response.headers.get('Cache-Control'),
    isPage: isPageResponse(response.headers),
    derivedTags: facts.derivedTags,
    options: option,
  })

  if (Predicate.isTagged(decision, 'skip') && decision.warning) facts.warn(decision.warning)

  return applyCachePolicy(response, decision)
}

/**
 * A response a shared cache may no longer keep, because something read what
 * no cache key holds after its route had answered, such as an application's
 * middleware reading a header once `next()` returned: no shared cache keeps
 * it, as if the read had come first.
 */
export function withoutSharedCaching(response: Response): Response {
  if (!response.headers.has('Cloudflare-CDN-Cache-Control')) return response

  const result = new Response(response.body, response)

  result.headers.delete('Cloudflare-CDN-Cache-Control')
  result.headers.delete('Cache-Tag')
  result.headers.set('Cache-Control', 'no-store')

  return result
}

/**
 * Apply a cache-policy decision to a response. Returns the response with
 * headers applied (a copy when headers must change, since responses from
 * handlers may carry immutable header guards).
 */
export function applyCachePolicy(
  response: Response,
  decision: CachePolicyDecision
): Response {
  if (CachePolicyDecision.$is('skip')(decision)) {
    return response
  }

  const result = new Response(response.body, response)

  if (CachePolicyDecision.$is('noStore')(decision)) {
    result.headers.set('Cache-Control', 'no-store')

    return result
  }

  for (const [name, value] of Object.entries(decision.headers)) {
    const vary = result.headers.get('Vary')

    if (name.toLowerCase() === 'vary' && vary !== null) {
      const existing = vary.split(',').map((v) => v.trim())
      const added = value
        .split(',')
        .map((v) => v.trim())
        .filter((v) => !existing.some((present) => present.toLowerCase() === v.toLowerCase()))

      result.headers.set('Vary', [...existing, ...added].join(', '))
    } else {
      result.headers.set(name, value)
    }
  }

  return result
}

/**
 * Input to a Workers Cache purge.
 */
export interface ResponseCachePurgeInput {
  readonly tags?: readonly string[]
  readonly everything?: boolean
}

/**
 * A purge against Workers Cache failed. Purge failures must be observable —
 * a swallowed purge is a stale-forever bug — so this flows through the
 * standard error pipeline.
 */
export class ResponseCachePurgeError extends S.TaggedError<ResponseCachePurgeError>()('ResponseCachePurgeError', {
  input: S.Struct({ tags: S.optional(S.Array(S.String)), everything: S.optional(S.Boolean) }),
  cause: S.Unknown,
}) {
  get httpStatus(): number {
    return 500
  }

  toStructured(context: ErrorContext = emptyContext()): StructuredError {
    return createStructuredError(ErrorCodes.SVC_703_CACHE_PURGE_FAILED, {}, context)
  }
}

/**
 * Client interface for purging Workers Cache entries. It reaches Workers Cache
 * alone: purge a tag with `purgeCache`, which reaches the data cache too.
 *
 * @example
 * const cache = yield* ResponseCacheService
 * yield* cache.purge({ tags: [`project:${project.id}`] })
 */
export interface ResponseCacheClient {
  /**
   * Whether a Workers Cache purge API is present. False outside a Workers
   * runtime with `"cache": { "enabled": true }` (e.g. local tests), where
   * purge is a no-op.
   */
  readonly isAvailable: boolean
  purge(input: ResponseCachePurgeInput): Effect.Effect<void, ResponseCachePurgeError>
}

export class ResponseCacheService extends Context.Service<
  ResponseCacheService,
  ResponseCacheClient
>()('@popcomputer/web/ResponseCache') {}

/** The cache tags an action asked to purge once it succeeds. The route provides it per request. */
export class PendingPurges extends Context.Service<
  PendingPurges,
  {
    readonly add: (tags: readonly string[]) => Effect.Effect<void>
    /** A write committed, so the work owes its purges whatever it answers. */
    readonly wrote: Effect.Effect<void>
    /** The work succeeded: everything it asked to purge. */
    readonly take: Effect.Effect<readonly string[]>
    /** The work failed: what it asked to purge if a write committed, and none if none did. */
    readonly abandon: Effect.Effect<Option.Option<readonly string[]>>
  }
>()('@popcomputer/web/PendingPurges') {}

/** Tell the work's pending purges, if it has any, that a write committed. */
export const recordWrite: Effect.Effect<void> = Effect.flatMap(Effect.serviceOption(PendingPurges), (pending) =>
  Option.isSome(pending) ? pending.value.wrote : Effect.void
)

type PendingTags = Data.TaggedEnum<{
  /** Tags are added. */
  Open: { readonly tags: ReadonlySet<string> }
  /** What was added has been handed over, to tag a response with. */
  Taken: {}
}>

type PendingTagsEvent = Data.TaggedEnum<{
  Add: { readonly tags: ReadonlyArray<string> }
  Take: {}
}>

const PendingTags = Data.taggedEnum<PendingTags>()
const PendingTagsEvent = Data.taggedEnum<PendingTagsEvent>()

/** The tags a response a route stores carries. */
export const pendingCacheTagsTable: Table<PendingTags, PendingTagsEvent, ReadonlyArray<string>> = {
  Open: {
    Add: { to: 'Open', run: (state, event) => [PendingTags.Open({ tags: new Set([...state.tags, ...event.tags]) }), []] },
    Take: { to: 'Taken', run: (state) => [PendingTags.Taken(), [...state.tags]] },
  },
  Taken: {
    Add: { refuse: 'Its route has stored the response, so it would tag nothing. Tag the response in the action, before it answers.' },
    Take: { refuse: "A response's cache tags are taken once, when its route stores it." },
  },
}

type OwedPurges = Data.TaggedEnum<{
  /** Tags are added, and `wrote` says whether a write has committed. */
  Open: { readonly tags: ReadonlySet<string>; readonly wrote: boolean }
  /** The work has ended, and what it owed has been handed over to purge. */
  Settled: {}
}>

type OwedPurgesEvent = Data.TaggedEnum<{
  Add: { readonly tags: ReadonlyArray<string> }
  /** A write committed: after this the work owes its purges whatever it answers. */
  Wrote: {}
  /** The work succeeded. */
  Take: {}
  /** The work failed. */
  Abandon: {}
}>

const OwedPurges = Data.taggedEnum<OwedPurges>()
const OwedPurgesEvent = Data.taggedEnum<OwedPurgesEvent>()

/**
 * The purges a piece of work owes. A success purges everything it asked for.
 * A failure purges it too once a write has committed, since the write is in
 * the database whatever the answer says; before any, a purge would change
 * nothing. The output is the tags to purge, or none when nothing is owed.
 */
export const pendingPurgesTable: Table<OwedPurges, OwedPurgesEvent, Option.Option<ReadonlyArray<string>>> = {
  Open: {
    Add: { to: 'Open', run: (state, event) => [OwedPurges.Open({ ...state, tags: new Set([...state.tags, ...event.tags]) }), Option.none()] },
    Wrote: { to: 'Open', run: (state) => [OwedPurges.Open({ ...state, wrote: true }), Option.none()] },
    Take: { to: 'Settled', run: (state) => [OwedPurges.Settled(), Option.some([...state.tags])] },
    Abandon: { to: 'Settled', run: (state) => [OwedPurges.Settled(), state.wrote ? Option.some([...state.tags]) : Option.none()] },
  },
  Settled: {
    Add: { refuse: 'The work it belongs to has finished, so nothing would purge it. Give work that outlives its action to background().' },
    Wrote: { ignore: "the work's purges are settled; a write after them is no route's to purge", output: Option.none() },
    Take: { refuse: "A piece of work's purges are settled once, when it ends." },
    Abandon: { refuse: "A piece of work's purges are settled once, when it ends." },
  },
}

/**
 * An empty set of pending purges, for one request or one piece of detached
 * work. It is settled once, when the work it belongs to ends: a tag added
 * after that, by work that outlived it, would never be purged, so adding one
 * is a defect.
 */
export function makePendingPurges(): PendingPurges['Service'] {
  const owed = cell(pendingPurgesTable, OwedPurges.Open({ tags: new Set(), wrote: false }))
  const refusedIsADefect = (refused: Refused) => Effect.die(new Error(refused.because))

  return PendingPurges.of({
    add: (added) => owed.send(OwedPurgesEvent.Add({ tags: added })).pipe(
      Effect.asVoid,
      Effect.catchTag('Refused', (refused) => Effect.die(new Error(`purgeCache(${added.join(', ')}): ${refused.because}`)))
    ),
    wrote: owed.send(OwedPurgesEvent.Wrote()).pipe(Effect.asVoid, Effect.catchTag('Refused', refusedIsADefect)),
    take: owed.send(OwedPurgesEvent.Take()).pipe(
      Effect.map(Option.getOrElse((): ReadonlyArray<string> => [])),
      Effect.catchTag('Refused', refusedIsADefect)
    ),
    abandon: owed.send(OwedPurgesEvent.Abandon()).pipe(Effect.catchTag('Refused', refusedIsADefect)),
  })
}

/** The cache tags an action added to the response it caches. The route provides it per request. */
export class PendingCacheTags extends Context.Service<
  PendingCacheTags,
  {
    readonly add: (tags: readonly string[]) => Effect.Effect<void>
    readonly take: Effect.Effect<readonly string[]>
  }
>()('@popcomputer/web/PendingCacheTags') {}

/**
 * An empty set of added cache tags, for one request. It is taken once, when
 * the route stores its response: a tag added after that, by work that
 * outlived the action, would tag nothing, so adding one is a defect.
 */
export function makePendingCacheTags(): PendingCacheTags['Service'] {
  const pending = cell(pendingCacheTagsTable, PendingTags.Open({ tags: new Set() }))

  return PendingCacheTags.of({
    add: (added) => pending.send(PendingTagsEvent.Add({ tags: added })).pipe(
      Effect.asVoid,
      Effect.catchTag('Refused', (refused) => Effect.die(new Error(`tagCache(${added.join(', ')}): ${refused.because}`)))
    ),
    take: pending.send(PendingTagsEvent.Take()).pipe(Effect.catchTag('Refused', (refused) => Effect.die(new Error(refused.because)))),
  })
}

/**
 * Tag the response a route with the `cache` option stores with records the
 * action read beyond its route's bindings, such as the translation a fallback
 * page shows, so purging them refreshes it. A route without the `cache`
 * option stores nothing, and the tags go nowhere.
 *
 * @example
 * yield* tagCache(recordCacheTag('articles', fallback.id))
 */
export const tagCache = (...tags: readonly CacheTag[]): Effect.Effect<void, never, PendingCacheTags> =>
  Effect.flatMap(PendingCacheTags, (pending) => pending.add(tags))

/**
 * Purge cached responses with these tags once the action ends, with its
 * route's `purges`: what the action changed besides the records its route
 * names, such as the listing an accepted offer sold. A success purges them,
 * and so does a failure once a write has committed. Inside `dbTransaction`
 * they wait for its commit, so a rolled-back write leaves the cache alone.
 *
 * @example
 * yield* purgeCache(recordCacheTag('listings', offer.listingId), 'listings')
 */
export const purgeCache = (...tags: readonly CacheTag[]): Effect.Effect<void, never, PendingPurges> =>
  Effect.flatMap(PendingPurges, (pending) => afterCommit(pending.add(tags)))

/**
 * `work`, then the purges it owes, with those `declared` for it, such as its
 * route's `purges`. A success purges them, and a purge that fails fails the
 * work, so it is not left stale silently. A failure purges them only once a
 * write has committed, and a purge that fails then is reported, leaving the
 * work's own failure as its answer.
 *
 * @internal
 */
export const settlingPurges = <A, E, R, DE = never, DR = never>(
  work: Effect.Effect<A, E, R>,
  options: {
    readonly succeeded: (value: A) => boolean
    readonly declared?: Effect.Effect<readonly string[], DE, DR>
    readonly onPurgeFailure?: (error: DE | ResponseCachePurgeError) => void
  }
): Effect.Effect<A, E | DE | ResponseCachePurgeError, R | DR | PendingPurges | ResponseCacheService> =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(work)
    const pending = yield* PendingPurges
    const declared = options.declared ?? Effect.succeed<readonly string[]>([])
    const purge = (requested: readonly string[]) =>
      Effect.flatMap(declared, (tags) => purgeTags([...new Set([...tags, ...requested])])).pipe(
        Effect.tapError((error) => Effect.sync(() => options.onPurgeFailure?.(error)))
      )

    if (Exit.isSuccess(exit) && options.succeeded(exit.value)) {
      yield* purge(yield* pending.take)
    } else {
      const owed = yield* pending.abandon

      if (Option.isSome(owed)) {
        yield* purge(owed.value).pipe(
          Effect.catch((error) => Effect.logError('The purges a failed request owed for its committed writes failed.', error))
        )
      }
    }

    return yield* exit
  })

/**
 * Purge the cached data and the Workers Cache responses tagged with any of
 * `tags`: what a route sends once its action succeeds, and background work
 * once it does.
 *
 * @internal
 */
export const purgeTags = (tags: readonly string[]): Effect.Effect<void, ResponseCachePurgeError, ResponseCacheService> =>
  Effect.gen(function* () {
    if (tags.length === 0) return

    // Cached data first: its tags need fit no limit of Workers Cache's, and
    // the Workers Cache purge can fail. A refused generation fails the purge,
    // as a refused Workers Cache purge does, so a job's queue retries it.
    const data = yield* Effect.serviceOption(CacheService)

    if (Option.isSome(data)) {
      yield* writeTagGenerations(data.value, tags).pipe(
        Effect.mapError((cause) => new ResponseCachePurgeError({ input: { tags }, cause: ResponseCachePurgeFailure.DataCachePurgeFailed({ cause }) }))
      )
    }

    // Workers Cache takes a limited number of tags at once: the rest go after.
    const cache = yield* ResponseCacheService

    for (let start = 0; start < tags.length; start += MAX_CACHE_PURGE_TAG_COUNT) {
      const batch = tags.slice(start, start + MAX_CACHE_PURGE_TAG_COUNT)
      const prepared = prepareCachePurgeTags(batch)

      if (Predicate.isTagged(prepared, 'invalid')) {
        return yield* new ResponseCachePurgeError({
          input: { tags },
          cause: ResponseCachePurgeFailure.InvalidCacheTags({ reason: prepared.reason }),
        })
      }

      yield* cache.purge({ tags: prepared.tags })
    }
  })

/**
 * Detached work with pending purges of its own: what it names with
 * `purgeCache` is purged once it succeeds, whenever it runs, rather than
 * added to those of the action that started it, which the route has taken by
 * then. Every path that schedules work wraps it so. The Workers Cache client
 * is the scheduling route's; work scheduled outside a route purges only
 * cached data, as it would outside a Worker.
 *
 * @internal
 */
export const withOwnPurges = <A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<Effect.Effect<A, E | ResponseCachePurgeError, Exclude<R, PendingPurges>>> =>
  Effect.map(Effect.serviceOption(ResponseCacheService), (service) => {
    const pending = makePendingPurges()
    const responseCache = Option.getOrElse(service, createUnavailableResponseCacheClient)

    return settlingPurges(effect, { succeeded: () => true }).pipe(
      Effect.provideService(PendingPurges, pending),
      Effect.provideService(ResponseCacheService, responseCache)
    )
  })

/**
 * The purge surface Workers Cache exposes — on the execution context
 * (ctx.cache) or as the `cache` export of the `cloudflare:workers` module —
 * when caching is enabled in wrangler config.
 */
export interface WorkersCachePurgeApi {
  purge(input: { tags?: string[]; purgeEverything?: boolean }): Promise<object>
}

interface WorkersCachePurgeFailure {
  readonly code?: number
  readonly message?: string
}

const WorkersCachePurgeResponseSchema = S.Struct({
  success: S.Boolean,
  errors: S.optional(S.Array(S.Struct({
    code: S.optional(S.Finite),
    message: S.optional(S.String),
  }))),
})

type WorkersCachePurgeResponse = S.Schema.Type<typeof WorkersCachePurgeResponseSchema>

type WorkersCachePurgeResult =
  | { readonly _tag: 'accepted' }
  | {
      readonly _tag: 'rejected'
      readonly errors: readonly WorkersCachePurgeFailure[]
    }
  | { readonly _tag: 'invalid' }

const WorkersCachePurgeResult = Data.taggedEnum<WorkersCachePurgeResult>()

type ResponseCachePurgeFailure = Data.TaggedEnum<{
  InvalidCacheTags: { readonly reason: string }
  WorkersCachePurgeRejected: { readonly errors: readonly WorkersCachePurgeFailure[] }
  InvalidWorkersCachePurgeResult: {}
  /** The data cache refused a tag's new generation. */
  DataCachePurgeFailed: { readonly cause: unknown }
}>

/** Structured causes produced by response-cache validation and purge responses. */
export const ResponseCachePurgeFailure = Data.taggedEnum<ResponseCachePurgeFailure>()

function parseWorkersCachePurgeResult(result: WorkersCachePurgeResponse): WorkersCachePurgeResult {
  if (result.success) {
    return WorkersCachePurgeResult.accepted()
  }

  return WorkersCachePurgeResult.rejected({ errors: result.errors ?? [] })
}

/** Memoized once per isolate: the cloudflare:workers module never changes. */
let workersModuleCacheProbe: Promise<WorkersCachePurgeApi | null> | undefined

/**
 * Resolve a Workers Cache purge API, probing both documented surfaces:
 * `ctx.cache` first, then the `cache` export of `cloudflare:workers`.
 * Resolves null outside a Workers runtime with caching enabled (bun tests,
 * local tooling, or runtimes where the purge API has not shipped yet) —
 * never fails.
 */
export function resolveWorkersCachePurgeApi(
  executionCtx: { readonly cache?: WorkersCachePurgeApi } | undefined
): Effect.Effect<WorkersCachePurgeApi | null> {
  return Effect.suspend(() => {
    const ctxCache = executionCtx?.cache

    if (ctxCache?.purge instanceof Function) {
      return Effect.succeed(ctxCache)
    }

    return Effect.promise(() => {
      // Non-literal specifier: TypeScript must not try to resolve types for
      // this runtime-provided module (and an ambient declaration would
      // conflict with @cloudflare/workers-types in consumer apps). workerd
      // resolves non-literal dynamic imports of cloudflare:* at runtime —
      // verified empirically against wrangler 4.107 local and remote.
      const specifier = 'cloudflare:workers'
      workersModuleCacheProbe ??= import(specifier).then(
        (mod: { cache?: WorkersCachePurgeApi }) =>
          mod.cache?.purge instanceof Function ? mod.cache : null,
      ).catch(() => null)

      return workersModuleCacheProbe
    })
  })
}

/**
 * How long after a purge Workers Cache is purged again. A GET that read a
 * record before a write, and whose response Workers Cache stores only after
 * the write's purge, would keep the old page until its `maxAge`; the second
 * purge removes any such page whose response ends within this time.
 */
export const REPEAT_PURGE_AFTER = Duration.seconds(10)

/** How many times a Workers Cache purge the API refused or failed is tried again. */
const PURGE_RETRIES = 2

/**
 * Create a ResponseCacheClient over the Workers Cache purge API. Given
 * `schedule`, the request's or job's background work, each purge that
 * succeeds is repeated once, `REPEAT_PURGE_AFTER` later, in the background.
 */
export function createWorkersResponseCacheClient(
  cache: WorkersCachePurgeApi,
  options: { readonly schedule?: ExecutionContextClient['schedule'] } = {}
): ResponseCacheClient {
  const purgeOnce = (input: ResponseCachePurgeInput): Effect.Effect<void, ResponseCachePurgeError> => {
      // SAFETY: The surrounding adapter established this value's runtime invariant before restoring the precise TypeScript contract.
      const preparedTags = input.everything
        ? PreparedCacheTags.valid({ tags: [] })
        : prepareCachePurgeTags(input.tags ?? [])

      if (Predicate.isTagged(preparedTags, 'invalid')) {
        return Effect.fail(
          new ResponseCachePurgeError({
            input,
            cause: ResponseCachePurgeFailure.InvalidCacheTags({
              reason: preparedTags.reason
            }),
          })
        )
      }

      return Effect.tryPromise({
        try: () =>
          cache.purge(
            input.everything
              ? { purgeEverything: true }
              : { tags: [...preparedTags.tags] }
          ),
        catch: (cause) => new ResponseCachePurgeError({ input, cause }),
      }).pipe(
        Effect.flatMap((result) => {
          const decoded = S.decodeUnknownOption(WorkersCachePurgeResponseSchema)(result)

          const parsed = Option.isSome(decoded)
            ? parseWorkersCachePurgeResult(decoded.value)
            : WorkersCachePurgeResult.invalid()

          if (Predicate.isTagged(parsed, 'accepted')) {
            return Effect.void
          }

          return Effect.fail(
            new ResponseCachePurgeError({
              input,
              cause:
                Predicate.isTagged(parsed, 'rejected')
                  ? ResponseCachePurgeFailure.WorkersCachePurgeRejected({
                      errors: parsed.errors,
                    })
                  : ResponseCachePurgeFailure.InvalidWorkersCachePurgeResult(),
            })
          )
        }),
        // A refused or failed call is tried twice more before the purge fails,
        // which fails the work after its writes committed: a job then runs
        // again whole, and a request answers 500 though its write stands.
        Effect.retry({ times: PURGE_RETRIES, schedule: Schedule.exponential('200 millis') })
      )
  }
  const schedule = options.schedule

  return {
    isAvailable: true,
    purge: (input) =>
      schedule === undefined
        ? purgeOnce(input)
        : purgeOnce(input).pipe(
            Effect.tap(() => schedule('cache.purge.repeat', Effect.sleep(REPEAT_PURGE_AFTER).pipe(Effect.andThen(purgeOnce(input)))))
          ),
  }
}

/**
 * Fallback client for environments without Workers Cache (tests, non-Worker
 * runtimes). Purge is a successful no-op; check isAvailable to branch.
 */
export function createUnavailableResponseCacheClient(): ResponseCacheClient {
  return {
    isAvailable: false,
    purge: () => Effect.void,
  }
}

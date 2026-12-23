/**
 * Effect Response Helpers
 *
 * Utility functions for creating responses within Effect computations.
 */

import { isInertContentType, singleMediaType } from './schema.js'
import { wantsJson } from './negotiation.js'
import { Cause, Context, Effect, Layer, Option, Schema as S, Stream } from 'effect'
import { observeOrLog } from './error-observer.js'
import { streamsAsRead } from './body-limit.js'
import { href, type PathArguments, type PathTarget } from '../paths.js'
import {
  AuthUserService,
  PageService,
  ResponseFactoryService,
  RequestService,
} from './services.js'
import { Redirect, NotFoundError, ForbiddenError, HttpError, ValidationError } from './errors.js'
import { sameOriginReferer } from './referer.js'
import { userIdOf } from '../page-version.js'
import type { PageProps, PagePropValue, RenderOptions } from '../types.js'
import {
  encodeDeclaredField,
  encodePageProps,
  type FlashKey,
  type FlashValue,
  type PageName,
  type PagePropsArgument,
  type PagePropsShape,
  type SharedKey,
  type SharedValue,
} from './pages.js'

/**
 * Redirect (303) to a route path, filling its placeholders: the path the
 * route is registered with, so the URL follows it.
 *
 * @example
 * return yield* redirect(paths.project, { project: project.id })
 * return yield* redirect(paths.projects, {}, { page: 2 })
 */
export function redirect<const Path extends string>(
  path: Path & PathTarget<Path>,
  ...args: PathArguments<Path>
): Effect.Effect<Redirect, never, never> {
  return Effect.succeed(new Redirect({ url: fillPath(path, args), status: 303 }))
}

/**
 * The URL to a path its caller's signature already checked: `href` with the
 * path and arguments widened, so it does not check them again.
 */
function fillPath(path: string, args: readonly unknown[]): string {
  // SAFETY: the caller's PathTarget and PathArguments checked these values.
  return href(path, ...(args as PathArguments<string>))
}

/** How `render` answers, besides the page: its status, and how the client keeps it in history. */
export interface PageRenderOptions {
  /** 200 unless given: 404 for a page that says what is missing. */
  readonly status?: RenderOptions['status']
  /**
   * Whether the client encrypts this page in the browser's history. Unless
   * given, setupWeb's `history.encrypt` decides: pages rendered to a
   * signed-in request are encrypted.
   */
  readonly encryptHistory?: boolean
  /**
   * Whether the client forgets the key that encrypted its history, so Back
   * cannot show earlier pages again. Unless given, the first page after the
   * session ends clears it.
   */
  readonly clearHistory?: boolean
}

/**
 * Render a page component.
 *
 * Once the application registers its pages (setupWeb's `pages`), the
 * component must be a registered page and `props` must match its schema,
 * which encodes them as JSON for the client. A page answers 200 unless the
 * options give its status; they can also say how the client keeps the page
 * in its history.
 *
 * @example
 * return yield* render('Projects/Show', { project, canEdit })
 * return yield* render('Signing/LinkInvalid', {}, { status: 404 })
 * return yield* render('Account/Recovery', { codes }, { encryptHistory: true })
 */
export function render<Component extends PageName, Props extends PagePropsShape<Props> = PageProps>(
  component: Component,
  ...args: [...PagePropsArgument<Component, Props>, options?: PageRenderOptions]
): Effect.Effect<Response, never, PageService>
export function render(component: string, ...args: ReadonlyArray<unknown>): Effect.Effect<Response, never, PageService> {
  const [props, options] = args

  return renderPage(component, props instanceof Object ? props : undefined, pageRenderOptions(options))
}

/** The statuses a page can answer with: a response with a body, as Hono's `ContentfulStatusCode`. */
function isPageStatus(status: unknown): status is NonNullable<PageRenderOptions['status']> {
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 &&
    ![101, 204, 205, 304].includes(status)
}

/** The options `render`'s signature checked, read back from its arguments. */
function pageRenderOptions(options: unknown): PageRenderOptions | undefined {
  if (!(options instanceof Object)) return undefined

  const status: unknown = Reflect.get(options, 'status')
  const encryptHistory: unknown = Reflect.get(options, 'encryptHistory')
  const clearHistory: unknown = Reflect.get(options, 'clearHistory')

  return {
    status: isPageStatus(status) ? status : undefined,
    encryptHistory: typeof encryptHistory === 'boolean' ? encryptHistory : undefined,
    clearHistory: typeof clearHistory === 'boolean' ? clearHistory : undefined,
  }
}

/** Render a page whose name and props `render`'s signature has checked. */
function renderPage(
  component: string,
  props: object | undefined,
  options?: PageRenderOptions
): Effect.Effect<Response, never, PageService> {
  return Effect.gen(function* () {
    const page = yield* PageService
    const encoded = yield* encodePageProps(page.pages, component, props)
    const sharing = yield* Effect.serviceOption(PageSharing)
    // The user the action's runtime gives, whichever layer gave it: the
    // session lookup's, a route's own layer's, or web.services'.
    const user = yield* Effect.serviceOption(AuthUserService)

    if (Option.isSome(sharing)) {
      yield* sharing.value.share
    }

    return yield* Effect.promise(() => page.render(component, encoded, {
      ...options,
      signedIn: Option.isSome(user),
      userId: Option.isSome(user) ? userIdOf(user.value) : undefined,
    }))
  }).pipe(Effect.withSpan('Web.render', { attributes: { component } }))
}

/**
 * Hand a value to the page the user sees next, as Inertia's page `flash`.
 * After a redirect, that is the page the redirect renders.
 *
 * @example
 * yield* flash('success', 'Project created.')
 * return yield* redirect(paths.project, { project: project.id })
 */
export function flash<Key extends FlashKey>(key: Key, value: FlashValue<Key>): Effect.Effect<void, never, PageService> {
  return Effect.gen(function* () {
    const page = yield* PageService
    page.flash(key, yield* encodeDeclaredField(page.flashed, 'flash', key, value))
  })
}

/** A response's status and headers: a status alone, or both. */
export type ResponseOptions = number | {
  readonly status?: number
  readonly headers?: HeadersInit
  /**
   * The version of what the response holds, such as a counter its writes
   * bump: the response carries it as its `ETag`, and a request whose
   * `If-None-Match` names it is answered `304 Not Modified` with no body, so a
   * client polling for changes downloads only new ones.
   */
  readonly etag?: string
}

/**
 * Return a JSON response. Given a schema first, the value is checked against
 * it and encoded through its JSON form, as a page's props are, so the
 * response's shape is declared once: the action, a client and a test
 * (`readJson(res, Schema)`) use the same schema.
 *
 * @example
 * return yield* json({ success: true })
 * return yield* json({ error: 'Not found' }, 404)
 * return yield* json(FlagsResponse, { flags, evaluatedAt: new Date() })
 */
export function json<A, I>(
  schema: S.Codec<A, I, never, never>,
  data: NoInfer<A>,
  init?: ResponseOptions
): Effect.Effect<Response, never, ResponseFactoryService>
export function json<T>(data: T, init?: ResponseOptions): Effect.Effect<Response, never, ResponseFactoryService>
export function json(
  first: unknown,
  second?: unknown,
  third?: ResponseOptions
): Effect.Effect<Response, never, ResponseFactoryService> {
  const declared = S.isSchema(first)
  // SAFETY: the overloads put the options second when no schema comes first.
  const init: ResponseOptions = (declared ? third : (second as ResponseOptions | undefined)) ?? 200

  return Effect.gen(function* () {
    const factory = yield* ResponseFactoryService
    const data = declared
      // SAFETY: the schema overload takes only schemas without services.
      ? yield* S.encodeUnknownEffect(S.toCodecJson(first as S.Codec<unknown, unknown, never, never>))(second).pipe(
          Effect.mapError((issue) => new Error(`The JSON response does not match its schema: ${issue.message}`)),
          Effect.orDie
        )
      : first

    return yield* conditional(withHeaders(factory.json(data, statusOf(init)), init), init)
  })
}

/**
 * Answer `204 No Content`: a success with no body, such as a deletion or a
 * CORS preflight, carrying only the headers given.
 *
 * @example
 * return yield* noContent({ 'Access-Control-Allow-Origin': origin })
 */
export const noContent = (headers?: HeadersInit): Effect.Effect<Response> =>
  Effect.succeed(new Response(null, { status: 204, headers }))

/**
 * Return a text response.
 *
 * @example
 * return yield* text(feed, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } })
 */
export const text = (data: string, init: ResponseOptions = 200): Effect.Effect<Response, never, ResponseFactoryService> =>
  Effect.gen(function* () {
    const factory = yield* ResponseFactoryService

    return yield* conditional(withHeaders(factory.text(data, statusOf(init)), init), init)
  })

/** How `file` answers: the body's media type, and an optional download or inline file name. */
export interface FileOptions {
  /** The body's media type, such as `text/csv; charset=utf-8`. */
  readonly contentType: string
  /**
   * Offer the body with this file name. By default (`disposition` omitted),
   * naming a file sends `Content-Disposition: attachment` so browsers download
   * it. Pass `disposition: 'inline'` to suggest inline display with that name;
   * active browser media types (HTML, SVG, XML, JS) always fail closed to
   * `attachment` and `Content-Security-Policy: sandbox`.
   */
  readonly filename?: string
  /**
   * Suggested `Content-Disposition` when `filename` is set (`'attachment'` by
   * default). `'inline'` is honored only for inert media types (images other
   * than SVG, PDF, plain text, JSON, audio, video); active types fail closed
   * to `'attachment'`.
   */
  readonly disposition?: 'inline' | 'attachment'
  readonly status?: number
  readonly headers?: HeadersInit
}

/**
 * A file body: text, bytes, the `ArrayBuffer` an R2 object's or a `File`'s
 * `arrayBuffer()` reads, a web stream, such as an R2 object's `body`, or an
 * Effect Stream of text or bytes.
 */
export type FileBody<E, R> =
  | string
  | Uint8Array<ArrayBuffer>
  | ArrayBuffer
  | ReadableStream<Uint8Array>
  | Stream.Stream<string | Uint8Array<ArrayBuffer>, E, R>

/**
 * Return a file: an export, a feed or stored media. A Stream body is sent as
 * it is produced, with the action's services held until it ends or the
 * client stops reading; a failure after the response has started ends the
 * body and reaches the error observer.
 *
 * @example
 * return yield* file(Stream.fromIterable(rows).pipe(Stream.map(toCsvLine)), {
 *   contentType: 'text/csv; charset=utf-8',
 *   filename: 'claims.csv',
 * })
 */
export function file<E = never, R = never>(
  body: FileBody<E, R>,
  options: FileOptions
): Effect.Effect<Response, never, R> {
  return Effect.gen(function* () {
    const headers = new Headers(options.headers)
    // A type that is not one media type, such as a stored upload's
    // `image/png;x=,text/html`, which a browser reads by its last type, is
    // sent as bytes to download.
    const contentType = singleMediaType(options.contentType) ?? 'application/octet-stream'
    headers.set('Content-Type', contentType)
    // The browser keeps to the declared type, so an upload declared as an
    // image cannot be read as a page.
    headers.set('X-Content-Type-Options', 'nosniff')

    const inert = isInertContentType(contentType)

    if (options.filename !== undefined) {
      const disposition = options.disposition === 'inline' && inert ? 'inline' : 'attachment'

      headers.set('Content-Disposition', contentDisposition(options.filename, disposition))
    }

    // Only a type a browser shows without running script, such as an image
    // or a PDF, is served as it is. A page, an SVG, or a type a browser may
    // read as one, such as `text/rdf`, runs without script, forms or the
    // origin, a download too: a web view that shows an attachment in place
    // of downloading it would otherwise run it on the application's origin.
    if (!inert && !headers.has('Content-Security-Policy')) {
      headers.set('Content-Security-Policy', 'sandbox')
    }

    // A Stream's failure after the answer started can only end the body, so
    // it is reported; a client that stops reading is no failure.
    const content = Stream.isStream(body)
      ? yield* Stream.toReadableStreamEffect(body.pipe(
        Stream.map(toBytes),
        Stream.tapCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.void : observeOrLog({
          source: 'user',
          handling: 'unhandled',
          kind: Cause.hasFails(cause) ? 'failure' : 'defect',
          error: Cause.squash(cause),
          metadata: { operation: 'file' },
        }, 'A streamed body failed after its answer started'))
      ))
      : body

    // A stream may read the request's body as it is sent, so that is left to it.
    if (content instanceof ReadableStream) streamsAsRead(content)

    return new Response(content, { status: options.status ?? 200, headers })
  })
}

const encoder = new TextEncoder()

function toBytes(chunk: string | Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  return typeof chunk === 'string' ? encoder.encode(chunk) : chunk
}

/** A Content-Disposition header naming the file, safe for any characters in the name. */
function contentDisposition(filename: string, disposition: 'inline' | 'attachment' = 'attachment'): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, '_')

  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

function statusOf(init: ResponseOptions): number {
  return typeof init === 'number' ? init : init.status ?? 200
}

/** An entity tag as a header carries it: quoted, and weak when marked `W/`. */
const quotedETag = (etag: string): string => (/^(?:W\/)?"[^"]*"$/.test(etag) ? etag : `"${etag}"`)

/** Whether the request's `If-None-Match` names the entity tag, so its copy is current. */
const clientHas = (etag: string): Effect.Effect<boolean> =>
  Effect.map(Effect.serviceOption(RequestService), (request) => {
    const sent = Option.match(request, { onNone: () => undefined, onSome: (client) => client.header('If-None-Match') })

    return sent !== undefined && sent.split(',').some((tag) => {
      const candidate = tag.trim()

      return candidate === '*' || candidate.replace(/^W\//, '') === etag.replace(/^W\//, '')
    })
  })

/** `304 Not Modified` for a response the client already has, with its headers and no body. */
function notModifiedFrom(headers: Headers): Response {
  const kept = new Headers(headers)
  kept.delete('Content-Type')
  kept.delete('Content-Length')

  return new Response(null, { status: 304, headers: kept })
}

/**
 * The response with its `ETag`, or `304 Not Modified` when the request's
 * `If-None-Match` names it.
 */
function conditional(response: Response, init: ResponseOptions): Effect.Effect<Response> {
  if (typeof init === 'number' || init.etag === undefined || response.status !== 200) return Effect.succeed(response)

  const etag = quotedETag(init.etag)
  const headers = new Headers(response.headers)
  headers.set('ETag', etag)

  return Effect.map(clientHas(etag), (current) =>
    current
      ? notModifiedFrom(headers)
      : new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  )
}

/**
 * Answer `304 Not Modified` when the client already has `etag`, the version
 * of what the response holds, without running `response`; otherwise run it
 * and give its response that `ETag`. Use it when building the body costs a
 * query, so a client polling for changes costs only the version check.
 *
 * @example
 * return yield* ifChanged(`orders-${restaurant.ordersVersion}`, Effect.gen(function* () {
 *   const orders = yield* dbQuery((db) => ...)
 *   return yield* json(KitchenOrders, { orders })
 * }))
 */
export function ifChanged<E, R>(etag: string, response: Effect.Effect<Response, E, R>): Effect.Effect<Response, E, R> {
  const tag = quotedETag(etag)

  return Effect.flatMap(clientHas(tag), (current) => {
    if (current) {
      return Effect.succeed(notModifiedFrom(new Headers({ ETag: tag })))
    }

    return Effect.map(response, (built) => {
      if (built.status !== 200) return built

      const headers = new Headers(built.headers)
      headers.set('ETag', tag)

      return new Response(built.body, { status: built.status, statusText: built.statusText, headers })
    })
  })
}

function withHeaders(response: Response, init: ResponseOptions): Response {
  if (typeof init === 'number' || init.headers === undefined) return response

  const headers = new Headers(response.headers)
  new Headers(init.headers).forEach((value, name) => headers.set(name, value))

  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

/**
 * Fail with a not found error.
 *
 * @example
 * if (!project) return yield* notFound('Project')
 */
export const notFound = (resource: string, id?: string | number): Effect.Effect<never, NotFoundError, never> =>
  Effect.fail(new NotFoundError({ resource, id }))

/**
 * Redirect (303) from anywhere in an action, such as a helper or a guard
 * layer, by failing with the redirect: the rest of the action does not run,
 * and the boundary answers with the redirect. The helper's type says it may
 * leave. Values flashed before it reach the next page.
 *
 * @example
 * const sellerStore = Effect.gen(function* () {
 *   const auth = yield* authorize()
 *
 *   return auth.user.storeId ?? (yield* redirectNow(paths.newStore))
 * })
 */
export function redirectNow<const Path extends string>(
  path: Path & PathTarget<Path>,
  ...args: PathArguments<Path>
): Effect.Effect<never, Redirect, never> {
  return Effect.fail(new Redirect({ url: fillPath(path, args), status: 303 }))
}

/**
 * Fail the form with field errors, as `validateRequest` does: the form goes
 * back to its page, which receives them as `errors`, and a JSON client gets a
 * 422. Shows a domain error beside the field it concerns.
 *
 * @example
 * yield* placeOffer(input).pipe(
 *   Effect.catchTag('OfferTooLow', (error) => invalid({ amount: error.message }))
 * )
 */
export const invalid = (errors: Readonly<Record<string, string>>): Effect.Effect<never, ValidationError, never> =>
  Effect.fail(new ValidationError({ errors }))

/**
 * Redirect (303) back to the page the request came from, as a failed form
 * does, or to `fallback` when it came from another site or none.
 *
 * @example
 * Effect.catchTag('ListingNotOpen', (error) =>
 *   Effect.andThen(flash('error', error.message), back(paths.search))
 * )
 */
export function back<const Path extends string = '/'>(
  fallback?: Path & PathTarget<Path>,
  ...args: PathArguments<Path>
): Effect.Effect<Redirect, never, RequestService> {
  return Effect.gen(function* () {
    const request = yield* RequestService
    const previous = sameOriginReferer(request.header('Referer'), request.url)

    return new Redirect({ url: previous ?? fillPath(fallback ?? '/', args), status: 303 })
  })
}

/**
 * Fail with a forbidden error.
 *
 * @example
 * if (!canEdit) return yield* forbidden('You cannot edit this resource')
 */
export const forbidden = (message = 'Forbidden'): Effect.Effect<never, ForbiddenError, never> =>
  Effect.fail(new ForbiddenError({ message }))

/**
 * Fail with a custom HTTP error. A body a JSON client reads is declared by a
 * schema, as `json(Schema, value)` declares a response: the value is checked
 * against it and encoded through its JSON form, and the client decodes it
 * with `errorResponseWith(Schema)` (`readError(res, Schema)` in a test).
 *
 * @example
 * return yield* httpError(409, 'Some lines are short of stock.', InsufficientStock, { lines })
 * return yield* httpError(429, 'Slow down.', RateLimited, { retryAfter }, { headers: { 'Retry-After': String(retryAfter) } })
 */
export function httpError<A, I>(
  status: number,
  message: string,
  schema: S.Codec<A, I, never, never>,
  body: NoInfer<A>,
  options?: HttpErrorOptions
): Effect.Effect<never, HttpError>
export function httpError(
  status: number,
  message: string,
  body?: PagePropValue,
  options?: HttpErrorOptions
): Effect.Effect<never, HttpError>
export function httpError(
  status: number,
  message: string,
  third?: unknown,
  fourth?: unknown,
  fifth?: HttpErrorOptions
): Effect.Effect<never, HttpError> {
  const declared = S.isSchema(third)
  // SAFETY: the overloads put the options fourth when no schema comes third.
  const options = declared ? fifth : (fourth as HttpErrorOptions | undefined)
  const headers = options?.headers === undefined ? undefined : new Headers(options.headers)

  if (!declared) return Effect.fail(new HttpError({ status, message, body: third, headers }))

  // SAFETY: the schema overload takes only schemas without services.
  return S.encodeUnknownEffect(S.toCodecJson(third as S.Codec<unknown, unknown, never, never>))(fourth).pipe(
    Effect.mapError((issue) => new Error(`The ${status} error's body does not match its schema: ${issue.message}`)),
    Effect.orDie,
    Effect.flatMap((body) => Effect.fail(new HttpError({ status, message, body, headers })))
  )
}

/** Headers an `httpError` response carries, such as `Retry-After` on a 429. */
export interface HttpErrorOptions {
  readonly headers?: HeadersInit
}

/**
 * Whether the request comes from a client that reads JSON rather than pages:
 * it asks for or sends JSON, or it asks for no HTML while sending an `Accept`
 * header (`fetch`'s `*\/*`) or an `Authorization` header. Inertia visits and
 * browsers, which ask for HTML, read pages.
 */
export const prefersJson: Effect.Effect<boolean, never, RequestService> =
  Effect.gen(function* () {
    const request = yield* RequestService

    return wantsJson((name) => request.header(name))
  })

/**
 * Answer a JSON client with the page's props as JSON, and a page visit with
 * the rendered page. Both are encoded through the page's schema, and the
 * response varies on `Accept`, so a cache keeps the two apart.
 *
 * @example
 * return yield* jsonOrRender('Pages/Index', { pages, total })
 */
export function jsonOrRender<Component extends PageName>(
  component: Component,
  ...args: PagePropsArgument<Component>
): Effect.Effect<Response, never, RequestService | PageService | ResponseFactoryService> {
  return Effect.gen(function* () {
    const wantsJson = yield* prefersJson

    if (!wantsJson) {
      return varyOnAccept(yield* renderPage(component, args[0]))
    }

    const page = yield* PageService
    const props = yield* encodePageProps(page.pages, component, args[0])

    return varyOnAccept(yield* json(props ?? {}))
  })
}

function varyOnAccept(response: Response): Response {
  const headers = new Headers(response.headers)
  const vary = headers.get('Vary')

  headers.set('Vary', vary ? `${vary}, Accept` : 'Accept')

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

/**
 * Share a value with every page this request renders, under a key setupWeb's
 * `shared` declares; the value is encoded through its field.
 *
 * @example
 * yield* share('unreadCount', unread)
 */
export function share<Key extends SharedKey>(key: Key, value: SharedValue<Key>): Effect.Effect<void, never, PageService> {
  return Effect.gen(function* () {
    const page = yield* PageService
    page.share(key, yield* encodeDeclaredField(page.shared, 'shared', key, value))
  })
}

/** Shared props as `shareProps` computes them: any of setupWeb's `shared`. */
export type SharedPropsInput = { readonly [Key in SharedKey]?: SharedValue<Key> }

/** The shared props a request's pages compute when they render. Provided by `shareProps`. */
export class PageSharing extends Context.Service<
  PageSharing,
  { readonly share: Effect.Effect<void> }
>()('@popcomputer/web/PageSharing') {}

/**
 * The shared-prop computations a route's request was given, in the order
 * their layers were built: a route gives each request a list of its own,
 * which every `shareProps` adds to, however its layers were composed, as
 * two in one Layer.merge are built side by side.
 *
 * @internal
 */
export const SharedComputations = Context.Reference<Array<Effect.Effect<void>> | undefined>(
  '@popcomputer/web/SharedComputations',
  { defaultValue: () => undefined }
)

/**
 * Compute props every page shares, such as a header's unread count, when a
 * page renders: redirects and JSON responses never run it. Provide it on the
 * routes whose pages show them; each `shareProps` a route is given runs, in
 * order, however its layers were composed, two in one `Layer.merge` among
 * them. A failure, such as the database being unavailable, is reported to
 * `EffectErrorObserverService` and the page renders without the props it
 * computes: shared props are optional on the page, so it shows its defaults.
 *
 * @example
 * export const routes = web.routes.provide(shareProps(Effect.gen(function* () {
 *   const viewer = yield* currentUser
 *
 *   return viewer ? { unreadOffers: yield* countUnreadOffers(viewer.user.id) } : {}
 * })))
 */
export function shareProps<E, R>(
  compute: Effect.Effect<SharedPropsInput, E, R>
): Layer.Layer<PageSharing, never, R | PageService> {
  return Layer.effect(
    PageSharing,
    Effect.gen(function* () {
      const context = yield* Effect.context<R | PageService>()
      const earlier = yield* Effect.serviceOption(PageSharing)
      const own = compute.pipe(
        Effect.flatMap((values) =>
          Effect.gen(function* () {
            const page = yield* PageService

            for (const [key, value] of Object.entries(values)) {
              if (value !== undefined) {
                page.share(key, yield* encodeDeclaredField(page.shared, 'shared', key, value))
              }
            }
          })
        ),
        Effect.catchCause((cause) =>
          observeOrLog(
            {
              source: 'user',
              handling: 'handled',
              kind: Cause.hasFails(cause) ? 'failure' : 'defect',
              error: Cause.squash(cause),
              metadata: { operation: 'shareProps' },
            },
            'Shared props failed; the page renders without them'
          )
        ),
        Effect.provideContext(context)
      )

      const computations = yield* SharedComputations

      // In a route, every one the route was given runs, in order.
      if (computations !== undefined) {
        computations.push(own)

        return PageSharing.of({ share: Effect.suspend(() => computations.reduce((earlier, compute) => Effect.andThen(earlier, compute), Effect.void)) })
      }

      // Elsewhere, each runs after the one it was built on.
      return PageSharing.of({
        share: Option.match(earlier, {
          onNone: () => own,
          onSome: (previous) => Effect.andThen(previous.share, own),
        }),
      })
    })
  )
}

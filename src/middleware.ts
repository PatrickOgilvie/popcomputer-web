/** Inertia protocol middleware. */

import type { Context, MiddlewareHandler } from 'hono'
import { Option, Schema as S } from 'effect'
import type {
  LazyPageProp,
  PageProps,
  WebConfig,
  WebInstance,
  PageObject,
  RenderMode,
  RenderOptions,
  ServerRendered,
  ServerRenderer,
} from './types.js'
import { HEADERS, RENDER_MODE_HEADER } from './types.js'
import { observeOrLog } from './effect/error-observer.js'
import { reportThrough } from './effect/report.js'
import { openWebContext, visitorOf } from './request-context.js'
import { isPrefetchRequest, openFlash } from './flash.js'
import { applyDefaultCacheControl, observedRequestContext } from './page-cache.js'
import { recordPrivacy } from './privacy.js'
import { ConfigurationError } from './effect/errors.js'
import { isCurrentVersion, memberKey, pageVersion } from './page-version.js'
import { setupOf } from './web-setup.js'
import { CLEARING_PAGE, finishResponse, PAGE_MARK, SHOWN_PAGE, sessionLookupCookies } from './response-output.js'

declare module 'hono' {
  interface ContextVariableMap {
    /** Page rendering API for plain Hono handlers. */
    web: WebInstance
  }
}

interface ValidationErrorBag {
  [field: string]: string | Readonly<Record<string, string>>
}

/** How a page document was drawn, and the server's HTML when it drew it. */
interface Drawn {
  readonly mode: RenderMode
  readonly rendered?: ServerRendered
  /** How long drawing it on the server took, in milliseconds. */
  readonly ms?: number
}

/**
 * Draw a page document's HTML on the server when setupWeb has an `ssr` and
 * the page is one to draw there: its route's `ssr`, which says whether guests
 * reach it, or, where no route matched, as for an unknown path's error page,
 * whether the visitor is signed out. Drawing it is never what fails a page:
 * an error the renderer throws is reported, and the browser draws the page,
 * as it does without `ssr`.
 */
// oxlint-disable-next-line effecttsgo/async-function -- The renderer is a promise-returning React render inside the Hono render path; a failure is reported and answered with the client-drawn page.
async function drawOnServer(
  c: Context,
  ssr: ServerRenderer | undefined,
  page: PageObject,
  signedIn: boolean
): Promise<Drawn> {
  if (ssr === undefined) return { mode: 'client' }

  const drawHere = openWebContext(c).routeSsr ?? !signedIn

  if (!drawHere) return { mode: 'client' }

  const started = performance.now()

  try {
    const rendered = await ssr(page)

    return { mode: 'server', rendered, ms: performance.now() - started }
  } catch (error) {
    // A failed server draw still answers with the client document, but no
    // shared cache may keep that empty shell for later visitors.
    recordPrivacy(c, 'ssr-fallback')

    await reportThrough(c, observeOrLog({
      source: 'user',
      handling: 'handled',
      kind: 'defect',
      error,
      metadata: { operation: 'ssr', component: page.component },
    }, `Drawing ${page.component} on the server failed; the browser draws it`))

    return { mode: 'fallback' }
  }
}

// oxlint-disable-next-line effecttsgo/async-function -- Hono middleware and renderer contracts use native next()/Response promises; typed Effect work stays inside that request boundary.
async function resolveValue<T>(value: T | (() => T | Promise<T>)): Promise<T> {
  if (value instanceof Function) {
    return value()
  }

  return value
}

/**
 * Build a predicate deciding whether a prop key survives a partial reload.
 *
 * Mirrors Inertia's `only`/`except` semantics: `errors` is always retained so
 * validation feedback is never dropped from a partial response.
 */
function createPartialPredicate(
  include?: string,
  exclude?: string
): (key: string) => boolean {
  const includeKeys = include
    ? include.split(',').map((k) => k.trim())
    : undefined

  const excludeKeys = exclude
    ? exclude.split(',').map((k) => k.trim())
    : undefined

  return (key: string): boolean => {
    if (key === 'errors') return true

    if (includeKeys && !includeKeys.includes(key)) return false

    if (excludeKeys && excludeKeys.includes(key)) return false

    return true
  }
}

function filterPartialProps(
  props: PageProps,
  keep: (key: string) => boolean
): PageProps {
  return Object.fromEntries(
    Object.entries(props).filter(([key]) => keep(key))
  )
}

export function web(config: WebConfig): MiddlewareHandler {
  // oxlint-disable-next-line effecttsgo/async-function -- Hono middleware and renderer contracts use native next()/Response promises; typed Effect work stays inside that request boundary.
  return async (c: Context, next) => {
    const sharedProps: Record<string, LazyPageProp> = {}
    const errors: ValidationErrorBag = {}
    const flash = openFlash(c, { pages: config.render !== undefined })
    // An Inertia or browser prefetch, which the client keeps and shows only if that URL
    // is visited.
    const prefetch = isPrefetchRequest((headerName) => c.req.header(headerName))

    const getVersion = () =>
      config.version instanceof Function ? config.version() : config.version ?? ''

    // An application without a template answers only JSON, failures included.
    if (config.render === undefined) openWebContext(c).jsonApi = true

    const isInertia = c.req.header(HEADERS.INERTIA) === 'true'
    const clientVersion = c.req.header(HEADERS.VERSION)
    const version = getVersion()

    // Version mismatch - force full reload. A page's version also marks whom
    // it went to, which is no reason to reload.
    if (isInertia && clientVersion && !isCurrentVersion(clientVersion, version) && c.req.method === 'GET') {
      return c.body(null, {
        status: 409,
        headers: { [HEADERS.LOCATION]: c.req.url },
      })
    }

    const instance = {
      share(key: string, value: LazyPageProp) {
        sharedProps[key] = value
      },

      getShared() {
        return { ...sharedProps }
      },

      setErrors(newErrors: Record<string, string>) {
        Object.assign(errors, newErrors)
      },

      // oxlint-disable-next-line effecttsgo/async-function -- Hono middleware and renderer contracts use native next()/Response promises; typed Effect work stays inside that request boundary.
      async render<T extends PageProps>(
        component: string,
        props?: T,
        options: RenderOptions = {}
      ): Promise<Response> {
        const explicitProps: PageProps = props ?? {}
        // Determine whether this is an active partial reload for this component.
        // When it is, we can skip evaluating lazy shared props that the client
        // filtered out — that's the whole point of a partial reload.
        let partialKeep: ((key: string) => boolean) | undefined

        if (isInertia) {
          const partialComponent = c.req.header(HEADERS.PARTIAL_COMPONENT)
          const partialData = c.req.header(HEADERS.PARTIAL_DATA)
          const partialExcept = c.req.header(HEADERS.PARTIAL_EXCEPT)

          if (partialComponent === component && (partialData || partialExcept)) {
            partialKeep = createPartialPredicate(partialData, partialExcept)
          }
        }

        // Signed in by the session lookup, or by a layer the action's
        // runtime has, such as an application's own session.
        const visitor = visitorOf(c)
        const context = openWebContext(c)
        const member = visitor._tag === 'Member' ? visitor.user : context.authUser
        const signedIn = options.signedIn === true || member !== undefined
        // A signed-in page's version marks its member, so Back in a tab
        // whose page went to someone else asks the server for theirs.
        const pageVersionFor = await pageVersion(version, signedIn ? options.userId ?? memberKey(member) : undefined)

        // A partial reload's props are merged over the page the client holds,
        // so a page that went to someone else would keep their props under
        // this visitor's version, where Back shows them. It reloads in full.
        if (partialKeep !== undefined && clientVersion !== undefined && clientVersion !== pageVersionFor) {
          return c.body(null, { status: 409, headers: { [HEADERS.LOCATION]: c.req.url } })
        }

        // Resolve lazy shared props. Skip any shared prop that is overridden by
        // an explicitly passed prop (the passed value wins) or that a partial
        // reload would discard — avoiding wasted work for deferred/lazy props.
        const resolvedShared = new Map<string, PageProps[string]>()

        for (const [key, value] of Object.entries(sharedProps)) {
          if (key in explicitProps) continue

          if (partialKeep && !partialKeep(key)) continue
          resolvedShared.set(key, await resolveValue(value))
        }

        const mergedProps = new Map<string, PageProps[string]>(resolvedShared)

        for (const [key, value] of Object.entries(explicitProps)) {
          mergedProps.set(key, value)
        }

        // Field errors: flashed by a failed form submission, then set by this request.
        const flashed = flash.take()
        const pageErrors = { ...flashed.errors, ...errors }

        if (Object.keys(pageErrors).length > 0) {
          const decodedErrors = S.decodeUnknownOption(
            S.Record(S.String, S.String)
          )(mergedProps.get('errors'))

          const mergedErrors = Option.isSome(decodedErrors)
            ? { ...decodedErrors.value }
            : {}

          Object.assign(mergedErrors, pageErrors)
          mergedProps.set('errors', mergedErrors)
        }

        if (!mergedProps.has('errors')) {
          mergedProps.set('errors', {})
        }

        // Apply the partial filter to the full merged object so explicitly
        // passed props also honor `only`/`except`.
        const pageProps = partialKeep
          ? filterPartialProps(Object.fromEntries(mergedProps), partialKeep)
          : Object.fromEntries(mergedProps)

        const encrypt = config.history?.encrypt ?? 'signed-in'
        // A session the lookup found ended, or one ended or started since the
        // last page, leaves history the previous session's pages wrote.
        const sessionChanged = flashed.clearHistory || setupOf(c).sessionCookies.endsSession(sessionLookupCookies(c))
        // While signed-in pages are the encrypted ones, every page rendered to
        // a guest clears the history, however the session ended: in another
        // tab, by the cookie's expiry, or where a prefetch or a JSON answer saw
        // it end. A lookup that failed, or that a refusal came before for a
        // request that sent a session, has no guest: that tab's key stays.
        const guest = visitor._tag === 'Guest' ||
          (visitor._tag === 'Unread' && !setupOf(c).sessionCookies.sentIn(c.req.header('Cookie')))
        const signedOut = encrypt === 'signed-in' && !signedIn && guest
        const page: PageObject = {
          component,
          props: pageProps,
          url: new URL(c.req.url).pathname + new URL(c.req.url).search,
          version: pageVersionFor,
          clearHistory: options.clearHistory ?? ((sessionChanged || signedOut) || undefined),
          encryptHistory: options.encryptHistory ??
            ((encrypt === 'signed-in' ? signedIn : encrypt) || undefined),
          flash: flashed.flash,
        }

        if (signedIn) {
          // The page is the visitor's own, which no cache may keep.
          recordPrivacy(c, 'signed-in')
        }

        const status = options.status ?? 200
        // What finishing the response reads, once it is the answer.
        const mark = page.clearHistory === true && !prefetch ? CLEARING_PAGE : SHOWN_PAGE

        if (isInertia) {
          return c.json(page, status, {
            [HEADERS.INERTIA]: 'true',
            'Vary': HEADERS.INERTIA,
            [PAGE_MARK]: mark,
          })
        }

        if (config.render === undefined) {
          throw new ConfigurationError({
            message: `render('${page.component}') answers a page, but setupWeb has no render, so this application answers only JSON.`,
            hint: "Give setupWeb a render template to answer pages, or answer this route with json(...) or an endpoint's contract.",
          })
        }

        const drawn = await drawOnServer(c, config.ssr, page, signedIn)
        // A template that reads a request header, such as Accept-Language,
        // makes the document depend on what no cache key holds.
        const html = await config.render(page, observedRequestContext(c), drawn.rendered)

        return c.html(html, status, {
          'Vary': HEADERS.INERTIA,
          [PAGE_MARK]: mark,
          [RENDER_MODE_HEADER]: drawn.mode,
          ...(drawn.ms !== undefined && { 'Server-Timing': `ssr;dur=${drawn.ms.toFixed(1)}` }),
        })
      },
    } satisfies WebInstance

    const requestContext = openWebContext(c)
    requestContext.web = instance
    requestContext.flash = flash
    c.set('web', instance)
    await next()

    // A route finishes its own response, before its cache policy reads it;
    // any other, such as a plain Hono handler's or Better Auth's, is finished
    // here with what the request queued.
    const finished = c.res ? finishResponse(c, c.res) : undefined

    if (finished !== undefined && finished !== c.res) {
      // Assigning c.res copies the previous response's Set-Cookie headers over
      // the new one's, which would drop the flash cookie; the finished
      // response already carries every cookie.
      // oxlint-disable-next-line no-param-reassign -- Hono middleware replaces c.res to apply the framework's response policy.
      c.res = undefined
      // oxlint-disable-next-line no-param-reassign -- Hono middleware replaces c.res to apply the framework's response policy.
      c.res = finished
    }

    const context = openWebContext(c)

    // Without privateByDefault around it, as an application composed by hand
    // may be, web() says itself who may keep what it answers.
    if (c.res && context.cacheControlByDefault !== true) applyDefaultCacheControl(c)

    // Return the response to ensure proper propagation in forwarding scenarios
    return c.res
  }
}

export { HEADERS }


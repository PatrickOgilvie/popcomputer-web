/* oxlint-disable effecttsgo/async-function -- Test entrypoints call app.request, a native Promise contract. */
/**
 * setupWeb's `ssr`: a first load of a page guests reach arrives as HTML the
 * server drew, which the browser hydrates; a page only signed-in visitors
 * reach is drawn in the browser; a route's `ssr` changes either; drawing
 * on the server never fails a page; and the route table says which pages
 * are drawn where.
 */

import { afterEach, describe, expect, test } from 'bun:test'
import { Head, usePage, type ResolvedComponent } from '@inertiajs/react'
import { Effect, Layer } from 'effect'
import { Hono } from 'hono'
import { createElement, Fragment, type ReactElement } from 'react'
import { action } from '../src/effect/action.js'
import { RequireAuthLayer } from '../src/effect/auth.js'
import { EffectErrorObserverService, type EffectErrorEvent } from '../src/effect/error-observer.js'
import { render } from '../src/effect/responses.js'
import { createTemplate } from '../src/helpers.js'
import { PAGE_CACHE_HEADER, type PageCacheStore } from '../src/page-cache.js'
import { serverRenderer } from '../src/react-server.js'
import { setupWeb } from '../src/setup.js'
import { readDocument, signedIn, testEnv } from '../src/testing.js'
import { RENDER_MODE_HEADER } from '../src/types.js'

interface PricingProps {
  readonly plan: string
  readonly note: string
}

function Pricing({ plan, note }: PricingProps): ReactElement {
  return createElement(Fragment, null,
    createElement(Head, { title: 'Pricing' }),
    createElement('h1', null, `The ${plan} plan`),
    createElement('p', null, note))
}

function Dashboard(): ReactElement {
  const { url } = usePage()

  return createElement('h1', null, `Dashboard at ${url}`)
}

function Broken(): ReactElement {
  throw new Error('the map needs the browser')
}

function ErrorPage({ status }: { readonly status: number }): ReactElement {
  return createElement('h1', null, `Error ${status}`)
}

const components: Readonly<Record<string, ResolvedComponent>> = {
  Pricing,
  Dashboard,
  Broken,
  Error: ErrorPage,
}

/** What both sides draw, as an application's shared module gives it. */
const inertia = {
  title: (title: string) => (title ? `${title} · Acme` : 'Acme'),
  resolve: (name: string) => components[name] ?? ErrorPage,
  wrap: (app: ReactElement) => createElement('main', { className: 'shell' }, app),
}

function createApp(options: { readonly ssr?: boolean } = {}) {
  const app = new Hono()
  const web = setupWeb(app, {
    version: '1',
    render: createTemplate({ title: 'Acme', scripts: ['/main.js'] }),
    ...(options.ssr !== false && { ssr: serverRenderer(inertia) }),
  })
  const pricing = action(render('Pricing', { plan: 'Team', note: 'Pay </script><script>alert(1)</script> monthly' }))

  web.routes
    .get('/pricing', pricing)
    .get('/map', action(render('Broken')), { ssr: false })
    .get('/broken', action(render('Broken')))
  web.routes.provide(RequireAuthLayer)
    .get('/dashboard', action(render('Dashboard')))
    .get('/reports', action(render('Dashboard')), { ssr: true })

  return { app, web }
}

const member = () => testEnv(signedIn({ id: 'user-1' }))

describe('a page guests reach', () => {
  test('arrives as HTML the server drew, marked for the browser to hydrate', async () => {
    const res = await createApp().app.request('/pricing')
    const page = await readDocument(res)

    expect(res.status).toBe(200)
    expect(page.mode).toBe('server')
    expect(page.component).toBe('Pricing')
    expect(page.text).toContain('The Team plan')
    expect(page.html).toContain('<main class="shell"><h1>The Team plan</h1>')
    expect(page.document).toContain('data-server-rendered="true"')
    expect(res.headers.get('Server-Timing')).toMatch(/^ssr;dur=\d+(\.\d)?$/)
  })

  test("takes its <Head> title in place of the template's", async () => {
    const page = await readDocument(await createApp().app.request('/pricing'))

    expect(page.document.match(/<title/g)).toHaveLength(1)
    expect(page.document).toContain('Pricing · Acme</title>')
  })

  test('escapes what a visitor wrote in its props, in the page object and in the HTML', async () => {
    const page = await readDocument(await createApp().app.request('/pricing'))

    expect(page.document).not.toContain('</script><script>alert(1)')
    expect(page.html).toContain('Pay &lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt; monthly')
  })

  test('is drawn in the browser when its route says ssr: false', async () => {
    const page = await readDocument(await createApp().app.request('/map'))

    expect(page.mode).toBe('client')
    expect(page.html).toBe('')
    expect(page.document).not.toContain('data-server-rendered')
  })

  test('is drawn on the server for a signed-in visitor too, never kept by a shared cache', async () => {
    const res = await createApp().app.request('/pricing', {}, member())

    expect((await readDocument(res)).mode).toBe('server')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })
})

describe('a page only signed-in visitors reach', () => {
  test('is drawn in the browser', async () => {
    const page = await readDocument(await createApp().app.request('/dashboard', {}, member()))

    expect(page.mode).toBe('client')
    expect(page.html).toBe('')
  })

  test('is drawn on the server when its route says ssr: true', async () => {
    const page = await readDocument(await createApp().app.request('/reports', {}, member()))

    expect(page.mode).toBe('server')
    expect(page.text).toContain('Dashboard at /reports')
  })

  test('still sends a signed-out visitor to sign in before anything draws', async () => {
    const res = await createApp().app.request('/dashboard')

    expect(res.status).toBe(302)
    expect(res.headers.get(RENDER_MODE_HEADER)).toBeNull()
  })
})

describe('drawing on the server', () => {
  test('that fails is reported, and the browser draws the page, which still answers', async () => {
    const observed: EffectErrorEvent[] = []
    const observer = Layer.succeed(EffectErrorObserverService, {
      observe: (event) => Effect.sync(() => void observed.push(event)),
    })
    const res = await createApp().app.request('/broken', {}, testEnv(observer))
    const page = await readDocument(res)

    expect(res.status).toBe(200)
    expect(page.mode).toBe('fallback')
    expect(page.html).toBe('')
    expect(observed.map((event) => [event.kind, event.metadata?.operation, event.metadata?.component])).toEqual([
      ['defect', 'ssr', 'Broken'],
    ])
  })

  test('never answers an Inertia visit, which gets the page object', async () => {
    const res = await createApp().app.request('/pricing', { headers: { 'X-Inertia': 'true', 'X-Inertia-Version': '1' } })

    expect((await res.json()).component).toBe('Pricing')
    expect(res.headers.get(RENDER_MODE_HEADER)).toBeNull()
  })

  test("draws an unknown path's error page for a signed-out visitor, as a crawler would get it", async () => {
    const res = await createApp().app.request('/no-such-page')
    const page = await readDocument(res)

    expect(res.status).toBe(404)
    expect(page.mode).toBe('server')
    expect(page.text).toContain('Error 404')
  })

  test("leaves a signed-in member's error page on an unknown path to the browser", async () => {
    const res = await createApp().app.request('/no-such-page', {}, member())

    expect(res.status).toBe(404)
    expect((await readDocument(res)).mode).toBe('client')
  })

  test('is off without setupWeb’s ssr: every page is drawn in the browser', async () => {
    const page = await readDocument(await createApp({ ssr: false }).app.request('/pricing'))

    expect(page.mode).toBe('client')
    expect(page.document).not.toContain('data-server-rendered')
    expect(page.document).toContain('<title inertia>Acme</title>')
  })
})

describe('the route table', () => {
  test('says which pages are drawn on the server, and whether the application draws any', () => {
    const json = createApp().web.toJson()
    const ssrOf = Object.fromEntries(json.routes.map((route) => [route.path, route.ssr]))

    expect(json.serverRendering).toBe(true)
    expect(ssrOf).toEqual({ '/pricing': true, '/map': false, '/broken': true, '/dashboard': false, '/reports': true })
    expect(createApp({ ssr: false }).web.toJson().serverRendering).toBeUndefined()
  })
})

/** An in-memory stand-in for caches.default. */
class MemoryCache implements PageCacheStore {
  readonly entries = new Map<string, Response>()
  private readonly pending: Promise<void>[] = []

  async match(request: Request): Promise<Response | undefined> {
    return this.entries.get(request.url)?.clone()
  }

  put(request: Request, response: Response): Promise<void> {
    const stored = response.arrayBuffer().then((body) => {
      this.entries.set(request.url, new Response(body, response))
    })
    this.pending.push(stored)

    return stored
  }

  async settled(): Promise<void> {
    await Promise.all(this.pending)
  }
}

describe('caching server-rendered pages', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'caches')
  })

  test('keeps no fallback response in the page cache or in a route cache', async () => {
    const cache = new MemoryCache()
    Reflect.set(globalThis, 'caches', { default: cache })

    let fail = true
    const Flaky = () => {
      if (fail) throw new Error('transient render failure')

      return createElement('h1', null, 'Recovered on the server')
    }
    const app = new Hono()
    const web = setupWeb(app, {
      version: '1',
      render: createTemplate({ title: 'Acme', scripts: ['/main.js'] }),
      ssr: serverRenderer({ resolve: () => Flaky }),
    })
    web.routes
      .get('/flaky', action(render('Flaky')))
      .get('/cached-flaky', action(render('Flaky')), { cache: { maxAge: 300, tags: ['flaky'] } })

    const observer = Layer.succeed(EffectErrorObserverService, { observe: () => Effect.void })

    // First request fails SSR: answered as 200 fallback, never cached by page cache or CDN cache.
    const first = await app.request('/flaky', {}, testEnv(observer))
    const firstDoc = await readDocument(first)
    await cache.settled()

    expect(first.status).toBe(200)
    expect(firstDoc.mode).toBe('fallback')
    expect(first.headers.get(PAGE_CACHE_HEADER)).toBe('DYNAMIC')
    expect(cache.entries.size).toBe(0)

    const cachedRouteFirst = await app.request('/cached-flaky', {}, testEnv(observer))
    const cachedRouteDoc = await readDocument(cachedRouteFirst)

    expect(cachedRouteFirst.status).toBe(200)
    expect(cachedRouteDoc.mode).toBe('fallback')
    expect(cachedRouteFirst.headers.get('Cloudflare-CDN-Cache-Control')).toBeNull()

    // Once rendering recovers, the next request draws on the server and caches normally.
    fail = false
    const second = await app.request('/flaky', {}, testEnv(observer))
    const secondDoc = await readDocument(second)
    await cache.settled()

    expect(secondDoc.mode).toBe('server')
    expect(secondDoc.text).toContain('Recovered on the server')
    expect(second.headers.get(PAGE_CACHE_HEADER)).toBe('MISS')
    expect(cache.entries.size).toBe(1)
  })

  test('keeps X-Popweb-Render: server on a cache HIT and omits stale Server-Timing', async () => {
    const cache = new MemoryCache()
    Reflect.set(globalThis, 'caches', { default: cache })

    const { app } = createApp()

    const miss = await app.request('/pricing')
    const missDoc = await readDocument(miss)
    await cache.settled()

    expect(miss.headers.get(PAGE_CACHE_HEADER)).toBe('MISS')
    expect(missDoc.mode).toBe('server')
    expect(miss.headers.get('Server-Timing')).toMatch(/^ssr;dur=\d+(\.\d)?$/)

    const hit = await app.request('/pricing')
    const hitDoc = await readDocument(hit)

    expect(hit.headers.get(PAGE_CACHE_HEADER)).toBe('HIT')
    expect(hitDoc.mode).toBe('server')
    expect(hitDoc.text).toContain('The Team plan')
    expect(hit.headers.get('Server-Timing')).toBeNull()
  })
})

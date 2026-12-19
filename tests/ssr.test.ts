/* oxlint-disable effecttsgo/async-function -- Test entrypoints call app.request, a native Promise contract. */
/**
 * setupWeb's `ssr`: a first load of a page guests reach arrives as HTML the
 * server drew, which the browser hydrates; a page only signed-in visitors
 * reach is drawn in the browser; a route's `ssr` changes either; drawing
 * on the server never fails a page; and the route table says which pages
 * are drawn where.
 */

import { describe, expect, test } from 'bun:test'
import { Head, usePage, type ResolvedComponent } from '@inertiajs/react'
import { Effect, Layer } from 'effect'
import { Hono } from 'hono'
import { createElement, Fragment, type ReactElement } from 'react'
import { action } from '../src/effect/action.js'
import { RequireAuthLayer } from '../src/effect/auth.js'
import { EffectErrorObserverService, type EffectErrorEvent } from '../src/effect/error-observer.js'
import { render } from '../src/effect/responses.js'
import { createTemplate } from '../src/helpers.js'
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

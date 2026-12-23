/* oxlint-disable effecttsgo/async-function -- Test entrypoints and Hono/SDK fixtures retain native Promise contracts; inner Effect programs remain composable. */
/**
 * Flash Tests
 *
 * A failed form submission goes back to the form, whose next render shows the
 * field errors; `flash(key, value)` reaches the next page's Inertia `flash`.
 * Both travel in a cookie that the next visit reads and clears.
 */

import { describe, expect, test } from 'bun:test'
import { Effect, Layer, Schema as S } from 'effect'
import { Hono } from 'hono'
import { setupWeb } from '../src/setup.js'
import { action } from '../src/effect/action.js'
import { back, flash, invalid, redirect, redirectNow, render } from '../src/effect/responses.js'
import { positiveInt, requiredString } from '../src/effect/schema.js'
import { validateRequest } from '../src/effect/validation.js'
import { ValidationError } from '../src/effect/errors.js'
import { readError, readErrorPage, readPage, testBrowser, testClock, testEnv } from '../src/testing.js'

const CreateProject = S.Struct({ name: requiredString })

function createApp() {
  const app = new Hono()
  const { routes } = setupWeb(app, {
    version: '1',
    render: (page) => JSON.stringify(page),
    errors: { component: 'Error' },
  })

  routes
    .get('/projects/new', action(render('Projects/New', { title: 'New project' })))
    .get('/projects', action(render('Projects/Index')))
    .post('/projects', action(Effect.gen(function* () {
      const input = yield* validateRequest(CreateProject)
      yield* flash('success', `Created ${input.name}.`)

      return yield* redirect('/projects')
    })))
    .post('/quick-add', action(Effect.gen(function* () {
      yield* validateRequest(S.Struct({ name: requiredString }))

      return yield* redirect('/projects')
    })))
    .post('/notes', action(Effect.gen(function* () {
      yield* flash('saved', true)

      return yield* render('Notes/Show')
    })))
    .post('/claims/1/submit', action(Effect.fail(new ValidationError({
      errors: { 'items.0.amount': 'The items add up to more than the claim.' },
      redirectTo: '/claims/1/items',
    }))))
    .get('/claims/1/items', action(render('Claims/Items')))
    // Home sends visitors on, as a site whose home is a dashboard does.
    .get('/', action(redirect('/projects')))
    // Flashes, then sends the visitor home, which redirects again.
    .post('/projects/import', action(Effect.gen(function* () {
      yield* flash('success', 'Imported 3 projects.')

      return yield* redirect('/')
    })))
    .post('/sessions', action(Effect.gen(function* () {
      yield* flash('success', 'Signed in.')

      return new Response(null, {
        status: 303,
        headers: { Location: '/projects', 'Set-Cookie': 'session=s1; Path=/; HttpOnly' },
      })
    })))
    .get('/search', action(Effect.gen(function* () {
      const query = yield* validateRequest(S.Struct({ page: positiveInt }))

      return yield* render('Search', { page: query.page })
    })))

  return app
}

const page = { 'X-Inertia': 'true', 'X-Inertia-Version': '1' }

const submit = (app: Hono, body: object, headers: Record<string, string> = {}) =>
  app.request('/projects', {
    method: 'POST',
    headers: { ...page, 'Content-Type': 'application/json', Referer: 'http://localhost/projects/new', ...headers },
    body: JSON.stringify(body),
  })

/** The `name=value` pair a browser sends back for the response's flash cookie. */
const flashCookie = (res: Response) =>
  res.headers.getSetCookie().find((cookie) => cookie.includes('popweb-flash'))?.split(';')[0] ?? ''

describe('a failed form submission', () => {
  test('goes back to the form, whose next render shows the errors once', async () => {
    const app = createApp()
    const failed = await submit(app, { name: '' })

    expect(failed.status).toBe(303)
    expect(failed.headers.get('Location')).toBe('/projects/new')
    expect(failed.headers.getSetCookie()[0]).toMatch(/^popweb-flash=.+; Max-Age=60; Path=\/; HttpOnly; SameSite=Lax$/)

    const form = await app.request('/projects/new', { headers: { ...page, Cookie: flashCookie(failed) } })
    const formPage = await form.json()

    expect(formPage.props.title).toBe('New project')
    expect(Object.keys(formPage.props.errors)).toEqual(['name'])
    expect(form.headers.getSetCookie()[0]).toMatch(/^popweb-flash=; Max-Age=0/)

    const again = await app.request('/projects/new', { headers: page })
    expect((await again.json()).props.errors).toEqual({})
  })

  test('goes to the page the errors belong on when the failure names one', async () => {
    const app = createApp()
    const failed = await app.request('/claims/1/submit', {
      method: 'POST',
      headers: { ...page, Referer: 'http://localhost/claims/1/review' },
    })
    const items = await app.request('/claims/1/items', { headers: { ...page, Cookie: flashCookie(failed) } })

    expect(failed.headers.get('Location')).toBe('/claims/1/items')
    expect((await items.json()).props.errors).toEqual({ 'items.0.amount': 'The items add up to more than the claim.' })
  })

  test('nests the errors under the error bag the form names', async () => {
    const app = createApp()
    const failed = await submit(app, { name: '' }, { 'X-Inertia-Error-Bag': 'createProject' })
    const form = await app.request('/projects/new', { headers: { ...page, Cookie: flashCookie(failed) } })

    expect(Object.keys((await form.json()).props.errors.createProject)).toEqual(['name'])
  })

  test("ignores a referring page on another site, and goes back to the form's own page", async () => {
    // A same-origin Origin passes origin verification; the Referer still names another site.
    const failed = await submit(createApp(), { name: '' }, { Origin: 'http://localhost', Referer: 'https://elsewhere.example/form' })

    expect(failed.headers.get('Location')).toBe('/projects')
  })

  test('leaves the errors for the visit when Inertia prefetches the page', async () => {
    const app = createApp()
    const cookie = flashCookie(await submit(app, { name: '' }))

    const prefetch = await app.request('/projects/new', { headers: { ...page, Purpose: 'prefetch', Cookie: cookie } })
    const visit = await app.request('/projects/new', { headers: { ...page, Cookie: cookie } })

    expect((await prefetch.json()).props.errors).toEqual({})
    expect(prefetch.headers.getSetCookie()).toEqual([])
    expect(Object.keys((await visit.json()).props.errors)).toEqual(['name'])
  })

  test('leaves the errors for the visit when a browser sends Sec-Purpose: prefetch', async () => {
    const app = createApp()
    const cookie = flashCookie(await submit(app, { name: '' }))

    const prefetch = await app.request('/projects/new', { headers: { ...page, 'Sec-Purpose': 'prefetch', Cookie: cookie } })
    const prerender = await app.request('/projects/new', { headers: { ...page, 'Sec-Purpose': 'prefetch;prerender', Cookie: cookie } })
    const visit = await app.request('/projects/new', { headers: { ...page, Cookie: cookie } })

    expect((await prefetch.json()).props.errors).toEqual({})
    expect(prefetch.headers.getSetCookie()).toEqual([])
    expect((await prerender.json()).props.errors).toEqual({})
    expect(prerender.headers.getSetCookie()).toEqual([])
    expect(Object.keys((await visit.json()).props.errors)).toEqual(['name'])
  })

  test('keeps the encoded flash cookie within the 3800-byte budget after adding until', async () => {
    const app = new Hono()
    const { routes } = setupWeb(app, { version: '1', render: (p) => JSON.stringify(p) })
    routes
      .get('/form', action(render('Form')))
      .post('/form', action(Effect.fail(new ValidationError({
        // 2795 chars fits <= 3800 bytes before `until` is appended (3799 bytes),
        // and would overflow to 3828 bytes unless withinBudget accounts for `until`.
        errors: { a: 'x'.repeat(2795) },
        redirectTo: '/form',
      }))))

    const failed = await app.request('/form', { method: 'POST', headers: page })
    const cookieValue = flashCookie(failed).split('=').slice(1).join('=')

    expect(cookieValue.length).toBeGreaterThan(0)
    expect(cookieValue.length).toBeLessThanOrEqual(3800)
  })

  test('expires flashed data according to testClock()', async () => {
    const app = createApp()
    const time = await testClock(new Date('2026-03-01T09:00:00Z'))
    const env = testEnv(time.layer)

    const created = await app.request('/projects', {
      method: 'POST',
      headers: { ...page, 'Content-Type': 'application/json', Referer: 'http://localhost/projects/new' },
      body: JSON.stringify({ name: 'Apollo' }),
    }, env)
    const cookie = flashCookie(created)

    await time.advance('2 minutes')

    const index = await app.request('/projects', { headers: { ...page, Cookie: cookie } }, env)
    expect((await index.json()).flash).toEqual({})
  })

  test('uses a __Host- cookie over HTTPS, which subdomains cannot set', async () => {
    const app = createApp()
    const failed = await app.request('https://example.com/projects', {
      method: 'POST',
      headers: { ...page, 'Content-Type': 'application/json', Referer: 'https://example.com/projects/new' },
      body: JSON.stringify({ name: '' }),
    })

    expect(failed.headers.getSetCookie()[0]).toMatch(/^__Host-popweb-flash=.+; Path=\/; HttpOnly; Secure; SameSite=Lax$/)
  })
})

describe('flash', () => {
  test('reaches the page the redirect renders', async () => {
    const app = createApp()
    const created = await submit(app, { name: 'Apollo' })
    const index = await app.request('/projects', { headers: { ...page, Cookie: flashCookie(created) } })

    expect(created.headers.get('Location')).toBe('/projects')
    expect((await index.json()).flash).toEqual({ success: 'Created Apollo.' })
  })

  test('reaches the next page when the response sets its own cookies', async () => {
    const res = await createApp().request('/sessions', { method: 'POST', headers: page })
    const cookies = res.headers.getSetCookie()

    expect(cookies).toContain('session=s1; Path=/; HttpOnly')
    expect(cookies.some((cookie) => cookie.startsWith('popweb-flash='))).toBe(true)
  })

  test('reaches the page the same request renders, without a cookie', async () => {
    const res = await createApp().request('/notes', { method: 'POST', headers: page })

    expect((await res.json()).flash).toEqual({ saved: true })
    expect(res.headers.getSetCookie()).toEqual([])
  })

  // The cookie is unsigned: one a visitor writes that decodes is read as any
  // other, and shows only on that visitor's own page.
  test('ignores a cookie that does not decode', async () => {
    const res = await createApp().request('/projects', {
      headers: { ...page, Cookie: 'popweb-flash=bm90LWpzb24' },
    })
    const body = await res.json()

    expect(body.props.errors).toEqual({})
    expect(body.flash).toEqual({})
  })
})

describe('invalid query parameters on a page visit', () => {
  test('render the error page with 422, which readErrorPage reads with the invalid fields', async () => {
    const res = await createApp().request('/search?page=first', { headers: page })

    expect(res.status).toBe(422)

    const errorPage = await readErrorPage(res)
    expect(errorPage.component).toBe('Error')
    expect(errorPage.props.status).toBe(422)
    expect(typeof errorPage.props.errors.page).toBe('string')
  })
})

describe('domain failures on a form', () => {
  class OfferTooLow extends S.TaggedError<OfferTooLow>()('OfferTooLow', { minimum: S.Number }) {}
  class ListingClosed extends S.TaggedError<ListingClosed>()('ListingClosed', {}) {}

  function offersApp() {
    const app = new Hono()
    const { routes } = setupWeb(app, { version: '1', render: (page) => JSON.stringify(page) })
    const placeOffer = (amount: number): Effect.Effect<void, OfferTooLow | ListingClosed> =>
      amount < 0 ? Effect.fail(new ListingClosed()) : amount < 10 ? Effect.fail(new OfferTooLow({ minimum: 10 })) : Effect.void

    routes
      .get('/listings/1', action(render('Listings/Show')))
      .post('/listings/1/offers', action(Effect.gen(function* () {
        const { amount } = yield* validateRequest(S.Struct({ amount: S.Number }))

        return yield* placeOffer(amount).pipe(
          Effect.andThen(redirect('/listings/1')),
          Effect.catchTags({
            OfferTooLow: (error) => invalid({ amount: `Offers start at ${error.minimum}.` }),
            ListingClosed: () => Effect.andThen(flash('notice', 'This listing has closed.'), back('/listings')),
          })
        )
      })))

    return app
  }

  const offer = (app: Hono, amount: number, headers: Record<string, string> = {}) =>
    app.request('/listings/1/offers', {
      method: 'POST',
      headers: { ...page, 'Content-Type': 'application/json', Referer: 'http://localhost/listings/1', ...headers },
      body: JSON.stringify({ amount }),
    })

  test('invalid() shows a domain error beside its field', async () => {
    const app = offersApp()
    const failed = await offer(app, 5)

    expect(failed.status).toBe(303)
    expect(failed.headers.get('Location')).toBe('/listings/1')

    const form = await app.request('/listings/1', { headers: { ...page, Cookie: flashCookie(failed) } })
    expect((await form.json()).props.errors).toEqual({ amount: 'Offers start at 10.' })
  })

  test('invalid() answers a JSON client with 422 and each field\'s message', async () => {
    const res = await offer(offersApp(), 5, { 'X-Inertia': '', Accept: 'application/json' })

    expect(res.status).toBe(422)

    const error = await readError(res)
    expect(error.code).toBe('WEB_VAL_004_SCHEMA_MISMATCH')
    expect(error.errors).toEqual({ amount: 'Offers start at 10.' })
  })

  test('back() returns to the page the request came from', async () => {
    const res = await offer(offersApp(), -1)

    expect(res.status).toBe(303)
    expect(res.headers.get('Location')).toBe('/listings/1')
  })

  test('back() uses its fallback for another site\'s page', async () => {
    const res = await offer(offersApp(), -1, { Origin: 'http://localhost', Referer: 'https://elsewhere.example/listings/1' })

    expect(res.headers.get('Location')).toBe('/listings')
  })
})

describe('flash through redirects', () => {
  test("a failed form's errors pass through a redirect that renders no page", async () => {
    const app = createApp()
    const browser = testBrowser(app)
    // Without a Referer, a form whose route has no page and names none goes back to `/`, which redirects again.
    const failed = await browser.request('/quick-add', {
      method: 'POST',
      headers: { ...page, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '' }),
    })
    const home = await browser.follow(failed)

    expect(home.status).toBe(303)

    const projects = await readPage(await browser.follow(home), 'Projects/Index')

    expect(projects.props.errors.name).toBe('This field is required')
    expect(browser.cookies.has('popweb-flash')).toBe(false)
  })

  test('flash values pass through a redirect that renders no page, and show once', async () => {
    const app = createApp()
    const browser = testBrowser(app)
    // The import redirects to `/`, which redirects again to the projects page.
    const imported = await browser.request('/projects/import', { method: 'POST', headers: page })
    const home = await browser.follow(imported)

    expect(home.status).toBe(303)
    expect(home.headers.get('Location')).toBe('/projects')

    const index = await readPage(await browser.follow(home), 'Projects/Index')
    const again = await readPage(await browser.request('/projects', { headers: page }), 'Projects/Index')

    expect(index.flash).toEqual({ success: 'Imported 3 projects.' })
    expect(again.flash).toEqual({})
  })
})

describe('testBrowser.follow', () => {
  test('carries a failed form\'s errors, and flash, to the page the redirect renders', async () => {
    const app = createApp()
    const browser = testBrowser(app)
    const failed = await submit(app, { name: '' })
    const form = await readPage(await browser.follow(failed), 'Projects/New')
    const created = await submit(app, { name: 'Apollo' })
    const index = await readPage(await browser.follow(created), 'Projects/Index')

    expect(form.props.errors.name).toBe('This field is required')
    expect(index.flash).toEqual({ success: 'Created Apollo.' })
  })

  test('keeps the cookies the browser already holds', async () => {
    const app = createApp()
    const signedIn = await app.request('/sessions', { method: 'POST', headers: page })
    const browser = testBrowser(app)
    browser.setCookie('theme', 'dark')
    const next = await browser.follow(signedIn)

    expect(next.status).toBe(200)
    expect(browser.cookies.get('theme')).toBe('dark')
  })

  test('rejects a response that is not a redirect', async () => {
    const app = createApp()
    const res = await app.request('/projects', { headers: page })

    await expect(testBrowser(app).follow(res)).rejects.toThrow('Expected a redirect')
  })
})

describe('redirectNow', () => {
  function storeApp() {
    const app = new Hono()
    const { routes } = setupWeb(app, { version: '1', render: (page) => JSON.stringify(page) })
    // A helper that leaves for onboarding when the seller has no store.
    const sellerStore = (storeId: string | null) =>
      storeId === null
        ? Effect.andThen(flash('notice', 'Set up your store first.'), redirectNow('/stores/new'))
        : Effect.succeed(storeId)

    routes
      .get('/stores/new', action(render('Stores/New')))
      .get('/dashboard', action(Effect.gen(function* () {
        const store = yield* sellerStore(null)

        return yield* render('Dashboard', { store })
      })))
      .provide(Layer.effectDiscard(redirectNow('/maintenance')))
      .get('/admin', action(render('Admin')))

    return app
  }

  test('leaves the action from a helper, with what it flashed', async () => {
    const app = storeApp()
    const res = await app.request('/dashboard', { headers: page })

    expect(res.status).toBe(303)
    expect(res.headers.get('Location')).toBe('/stores/new')

    const next = await readPage(await testBrowser(app).follow(res), 'Stores/New')
    expect(next.flash).toEqual({ notice: 'Set up your store first.' })
  })

  test('leaves from a guard layer', async () => {
    const res = await storeApp().request('/admin', { headers: page })

    expect(res.status).toBe(303)
    expect(res.headers.get('Location')).toBe('/maintenance')
  })
})

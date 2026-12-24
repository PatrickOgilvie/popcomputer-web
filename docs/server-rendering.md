# Server rendering

Without it, a first load is an empty root element and the page's data: the
browser draws the page once the JavaScript arrives. Crawlers that run no
JavaScript (most AI search, link previews) read nothing, and phones wait for
the script before they show anything. With setupWeb's `ssr`, the server draws
the page's HTML on a first load, and the browser hydrates it. Visits after the
first are Inertia's JSON, as before.

## Which pages

Who can reach a page decides, so an application lists none:

| Route reached by | Drawn on the server | Typical pages |
|---|---|---|
| anyone | yes | home, pricing, posts, public records |
| guests (`RequireGuestLayer`) | yes | sign in, sign up |
| signed-in visitors (`RequireAuthLayer`) | no, in the browser | dashboards, settings, editors |

A route's `ssr` option changes either: `ssr: false` for a public page built
around a library that needs the browser, such as a map, and `ssr: true` for a
signed-in page whose first paint matters:

```ts
routes.get(paths.dashboard, action(render('Dashboard')), { ssr: true })
```

An unknown path's error page is drawn on the server for a signed-out visitor,
so a crawler's 404 reads as one, and in the browser for a member. Drawing on
the server decides nothing about access or caching: a signed-in page is never
kept by a shared cache, drawn wherever it is.

`web.toJson()` says which: each route's `ssr`, and `serverRendering: true`
when the application has an `ssr`.

## Setting it up

The server and the browser must draw the same page, so they take the same
options from one module. It imports no CSS, which the Worker's bundle cannot
take:

```tsx
// src/inertia-options.tsx
import type { ReactElement } from 'react'
import type { PageName } from '@popcomputer/web/effect'
import type { WebPage } from '@popcomputer/web/react'
import type { ServerRendererOptions } from '@popcomputer/web/react-server'
import Login from './pages/Auth/Login'
import VerifyEmail from './pages/Auth/VerifyEmail'
import Dashboard from './pages/Dashboard'
import ErrorPage from './pages/Error'
import ProjectsIndex from './pages/Projects/Index'
import ProjectsShow from './pages/Projects/Show'

const components: { readonly [Name in PageName]: WebPage<Name> } = {
  'Projects/Index': ProjectsIndex,
  'Projects/Show': ProjectsShow,
  'Auth/Login': Login,
  'Auth/VerifyEmail': VerifyEmail,
  Dashboard,
}

const isPage = (name: string): name is PageName => name in components

/** What the server and the browser both draw a page with. */
export const inertia: Required<ServerRendererOptions> = {
  title: (title: string) => (title ? `${title} · Acme` : 'Acme'),
  resolve: (name: string) => (isPage(name) ? components[name] : ErrorPage),
  // What every page sits in: providers, or a component beside every page.
  wrap: (app: ReactElement) => <div className="app">{app}</div>,
}
```

Its type is written out, not inferred: the pages' types read setupWeb's
registration, so an inferred `inertia` makes `web`'s type read itself
(`'web' implicitly has type 'any'`, TS7022).

Give setupWeb the renderer `serverRenderer` makes from it.
`@popcomputer/web/react-server` loads `react-dom/server`, so only the Worker
imports it:

```ts
import { Hono } from 'hono'
import { createTemplate, setupWeb } from '@popcomputer/web'
import { serverRenderer } from '@popcomputer/web/react-server'
import { inertia } from '../inertia-options'

export const site = setupWeb(new Hono(), {
  render: createTemplate({ title: 'Acme', scripts: ['/main.js'] }),
  ssr: serverRenderer(inertia),
})
```

The browser hydrates what the server drew, and draws what it did not. The
template marks a page the server drew `data-server-rendered`. In the module
`createTemplate`'s `scripts` loads (`src/main.tsx` in [Pages](pages.md#the-page-map)):

```tsx
// src/client.tsx
import { createInertiaApp } from '@inertiajs/react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { inertia } from './inertia-options'

void createInertiaApp({
  title: inertia.title,
  resolve: inertia.resolve,
  setup({ el, App, props }) {
    const app = inertia.wrap(<App {...props} />)

    if (el.hasAttribute('data-server-rendered')) hydrateRoot(el, app)
    else createRoot(el).render(app)
  },
})
```

The template writes the server's HTML inside the root element, and each tag
the page's `<Head>` gives after its own head; a `<Head title>` takes the place
of the template's title. The page object is written as without `ssr`, with
every `<`, `>` and `&` escaped.

## Stylesheets without a flash

Because the server's HTML paints before the client script runs, its
stylesheets must be render-blocking `<link rel="stylesheet">` tags in `<head>`,
never deferred (`media="print"`) or left solely to JS imports:

- **In production,** spread `manifestAssets(manifest)` into `createTemplate`:
  it walks `entry.css` and every transitively imported chunk's CSS from Vite's
  `manifest.json` (plus `extraEntries` for code-split pages):

```ts
import { createTemplate, manifestAssets, vite } from '@popcomputer/web'

export const template = createTemplate((c, page) =>
  c.env.ENVIRONMENT === 'development'
    ? {
        title: 'Acme',
        scripts: [vite.script('/src/main.tsx', new URL(c.req.url).origin)],
        head: vite.hmrHead(new URL(c.req.url).origin, { styles: ['/src/styles.css'] }),
      }
    : {
        title: 'Acme',
        ...manifestAssets(manifest, 'src/main.tsx', {
          extraEntries: [`src/pages/${page.component}.tsx`],
        }),
      }
)
```

- **In development,** `reloadWorkerModules()` in `@popcomputer/web/vite`
  automatically links the client entry's compiled stylesheets (`?direct`) into
  `X-Popweb-Render: server` HTML responses before first paint. Applications
  running Wrangler beside a separate Vite server pass `{ styles }` to
  `vite.hmrHead(...)` (or `vite.styleLinks(...)`). In both setups,
  `vite.hmrHead()` removes each initial `<link>` as soon as Vite injects its
  HMR `<style data-vite-dev-id>` so live CSS edits and deletions stay clean.

## When drawing fails

A page that throws while the server draws it is never a failed request:
setupWeb reports the error to the error observer, with the operation `ssr`
and the page's component, and answers the page for the browser to draw, as
without `ssr`. `brokenPromises` reports it in fuzzing, since the visitor never
sees it.

Every page document says how it was drawn in `X-Popweb-Render`: `server`,
`client` or `fallback`, and one the server drew carries `Server-Timing:
ssr;dur=…`.

## Code that draws on both sides

A page's and a component's code now runs on the server as well, so:

- **Read browser globals in effects and handlers.** `window`, `document`,
  `localStorage`, `sessionStorage`, `navigator` and `matchMedia` exist only
  in the browser. Read them in `useEffect` or an event handler, or check
  `typeof window !== 'undefined'` first. The lint rule
  `no-browser-globals-in-render` reports one read at a module's top level or
  in a component's or a hook's body.
- **Draw the same on both sides.** The current time, `Math.random()`,
  `crypto.randomUUID()` and `toLocaleString()` without a fixed locale draw
  differently in the browser, and React draws the page again. Take the time
  and ids from props, and give dates a locale and a time zone.
- **Keep no visitor's data in a module.** A page's module lives as long as
  the Worker's isolate, which draws page after page for visitor after visitor.

## Testing

`readDocument(response)` from `@popcomputer/web/testing` reads a first load's
document: how it was drawn, the component, the HTML the server drew and the
text a crawler reads:

```ts
import { expect, test } from 'bun:test'
import { readDocument } from '@popcomputer/web/testing'

test('the pricing page reaches crawlers', async () => {
  const page = await readDocument(await app.request('/pricing'))

  expect(page.mode).toBe('server')
  expect(page.text).toContain('Pricing')
})
```

## Caching

A page the server draws is cached as any page is (see
[Page caching](page-cache.md)): one that reads nothing request-specific is
drawn once per deploy, and a route with a `cache` option once per purge, so
give public record pages one: `{ cache: { maxAge: 300, tags: ['posts'] } }`.

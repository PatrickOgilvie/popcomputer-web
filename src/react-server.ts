/**
 * Drawing pages on the server, for @popcomputer/web applications.
 *
 * `serverRenderer` makes setupWeb's `ssr` from the same options the browser's
 * `createInertiaApp` takes, so the page the server draws is the page the
 * browser hydrates. Keep those options in one module both import, without
 * CSS, so the Worker's bundle takes none:
 *
 * @example
 * ```tsx
 * // src/inertia-options.tsx — what both sides draw (not src/inertia.tsx, which would hide src/inertia.d.ts)
 * export const inertia = {
 *   title: (title: string) => (title ? `${title} · Acme` : 'Acme'),
 *   resolve: (name: string) => components[name],
 *   wrap: (app: ReactElement) => <Providers>{app}</Providers>,
 * }
 *
 * // src/app.ts
 * import { serverRenderer } from '@popcomputer/web/react-server'
 * setupWeb(app, { ..., ssr: serverRenderer(inertia) })
 *
 * // src/main.tsx
 * createInertiaApp({
 *   title: inertia.title,
 *   resolve: inertia.resolve,
 *   setup({ el, App, props }) {
 *     const app = inertia.wrap(<App {...props} />)
 *     if (el.hasAttribute('data-server-rendered')) hydrateRoot(el, app)
 *     else createRoot(el).render(app)
 *   },
 * })
 * ```
 *
 * This entrypoint loads `react-dom/server`, so only the Worker imports it.
 */

import { createInertiaApp, type ResolvedComponent } from '@inertiajs/react'
import type { Page } from '@inertiajs/core'
import { createElement, type ReactElement } from 'react'
import { renderToString } from 'react-dom/server'
import type { PageObject, ServerRendered, ServerRenderer } from './types.js'

/** What the server draws a page with: the options the browser's `createInertiaApp` is given. */
export interface ServerRendererOptions {
  /** The component for a page's name, as `createInertiaApp`'s `resolve`. */
  readonly resolve: (name: string) => ResolvedComponent | Promise<ResolvedComponent> | { readonly default: ResolvedComponent }
  /** The document's title for a page's `<Head title>`, as `createInertiaApp`'s `title`. */
  readonly title?: (title: string) => string
  /**
   * What the application draws around Inertia's `<App>`, such as providers
   * or a component beside every page. The browser must draw the same around
   * it, or React finds the HTML different and draws the page again.
   */
  readonly wrap?: (app: ReactElement) => ReactElement
}

/**
 * Make setupWeb's `ssr`: a renderer that draws a page object's HTML with
 * React's `renderToString`, through Inertia's own server rendering, so
 * `<Head>`, layouts and `usePage` work as they do in the browser.
 *
 * Inertia's server body is not used: the template writes the page object
 * with popweb's `serializePage`, which escapes what Inertia's leaves.
 */
export function serverRenderer(options: ServerRendererOptions): ServerRenderer {
  return async (page: PageObject): Promise<ServerRendered> => {
    let html = ''
    const drawn = await createInertiaApp({
      page: inertiaPage(page),
      render: (node, renderOptions) => {
        html = renderToString(node, renderOptions)

        return html
      },
      resolve: options.resolve,
      ...(options.title !== undefined && { title: options.title }),
      setup: ({ App, props }) => {
        const app = createElement(App, props)

        return options.wrap === undefined ? app : options.wrap(app)
      },
    })

    return { html, head: drawn.head }
  }
}

/**
 * The page object as Inertia's server rendering types it. It is the object
 * the browser reads from the document, so the two draw the same page.
 */
function inertiaPage(page: PageObject): Page {
  // SAFETY: PageObject is the page object popweb sends Inertia's client; Inertia's Page names the same fields with optional ones the server leaves out.
  return page as unknown as Page
}

/** Rendering and asset helpers for @popcomputer/web. */

import type { Context } from 'hono'
import { Schema as S } from 'effect'
import type { PageObject, ServerRendered } from './types.js'
import { ConfigurationError } from './effect/errors.js'

export interface AssetManifestEntry {
  file?: string
  css?: readonly string[]
  assets?: readonly string[]
  imports?: readonly string[]
  dynamicImports?: readonly string[]
  isEntry?: boolean
  isDynamicEntry?: boolean
  src?: string
}

export type AssetManifest = Record<string, string | AssetManifestEntry>

export interface ManifestAssetsOptions {
  /** URL prefix prepended to manifest asset paths (default: `'/'`). */
  readonly base?: string
  /**
   * Additional manifest keys whose stylesheets and chunks should load with the
   * entry, such as a code-split page module (`src/pages/${page.component}.tsx`).
   */
  readonly extraEntries?: readonly string[]
}

export interface ManifestAssets {
  /** Entry script URLs for `createTemplate`'s `scripts`. */
  readonly scripts: string[]
  /** Render-blocking stylesheet URLs (entry, transitive imports, and `extraEntries`) for `createTemplate`'s `styles`. */
  readonly styles: string[]
  /** Imported JS chunk URLs (excluding the entry scripts) for `createTemplate`'s `modulePreloads`. */
  readonly modulePreloads: string[]
}

export interface TemplateOptions {
  title?: string
  scripts?: readonly string[]
  styles?: readonly string[]
  modulePreloads?: readonly string[]
  head?: string
  rootId?: string
}

export interface ViteHmrHeadOptions {
  /**
   * Source stylesheets to link directly from Vite in `<head>` before first
   * paint so SSR HTML never flashes unstyled while the client module graph
   * loads. Each link is removed automatically once Vite injects its HMR
   * `<style data-vite-dev-id>` tag.
   */
  readonly styles?: readonly string[]
}

/**
 * The script `createTemplate` puts first in every page's head.
 *
 * A deploy replaces the application's built scripts and stylesheets, whose
 * names carry their content's hash. For a few seconds after `wrangler
 * deploy`, the previous version can still answer at some edge locations,
 * with a page naming the previous build's files, which the new deploy no
 * longer serves: without them the page stays blank. The script reloads the
 * page when one of the template's own scripts or stylesheets
 * (`data-popweb-asset`) fails to load, or a chunk Vite loads does
 * (`vite:preloadError`), so the next request gets the new deploy's page. It
 * reloads at once, then after 2 and 4 seconds, and no more than three times
 * a minute in a tab, so a file missing for another reason never reloads the
 * page in a loop; where it cannot count, in a browser without
 * `sessionStorage`, it never reloads. A reload the visitor cancels, at a
 * prompt the page shows before leaving, leaves the page here, so a later
 * failure may ask again.
 */
export const ASSET_RELOAD_SCRIPT =
  "(()=>{let pending=false;const reload=()=>{if(pending)return true;try{const now=Date.now();const stored=JSON.parse(sessionStorage.getItem('popweb:reloads')||'[]');const recent=Array.isArray(stored)?stored.filter((at)=>now-at<60000):[];if(recent.length>=3)return false;sessionStorage.setItem('popweb:reloads',JSON.stringify([...recent,now]));setTimeout(()=>{location.reload();setTimeout(()=>{pending=false},5000)},recent.length*2000);return pending=true}catch{return false}};addEventListener('vite:preloadError',(event)=>{if(reload())event.preventDefault()});addEventListener('error',(event)=>{if(event.target instanceof Element&&event.target.hasAttribute('data-popweb-asset'))reload()},true)})()"

/**
 * The Content-Security-Policy source that allows the script `createTemplate`
 * inlines in every page: an application that sends its own `script-src` adds
 * it, as in `script-src 'self' ${TEMPLATE_SCRIPT_HASH}`. Without it, the
 * browser refuses the script and a page loaded during a deploy stays blank.
 */
export const TEMPLATE_SCRIPT_HASH = "'sha256-KdtOdlgQLs0iUD2pwIqOZYKY+rifKjOEkwW68GfL2sg='"

/** The characters escaped in page data, as JSON's own `\\u` escapes, which `JSON.parse` reads back. */
const SCRIPT_UNSAFE: Readonly<Record<string, string>> = {
  '<': '\\u003c',
  '>': '\\u003e',
  '&': '\\u0026',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029',
}

/**
 * Serialize an Inertia page object for embedding in a
 * `<script type="application/json">` initial page payload.
 *
 * Every `<`, `>` and `&` in the data is written as a JSON `\\u` escape, so no
 * value a visitor wrote can form markup the HTML parser acts on inside the
 * script element: not a `</script>` that would close it early, nor a `<!--`
 * and `<script` that would make the parser read past its real end and take
 * the rest of the page with it.
 */
export function serializePage(page: PageObject): string {
  return JSON.stringify(page).replace(/[<>&\u2028\u2029]/g, (character) => SCRIPT_UNSAFE[character] ?? character)
}

/**
 * Creates a template renderer function.
 *
 * Given a page drawn on the server (setupWeb's `ssr`), the template writes its
 * HTML inside the root element, marked `data-server-rendered` so the client
 * hydrates it, and its `<Head>` tags after the template's own head; a title
 * among them takes the place of the template's.
 * 
 * Can accept either static options or a function that receives context
 * for environment-aware configuration.
 * 
 * @example Static config
 * ```ts
 * createTemplate({ title: 'App', scripts: ['/main.js'] })
 * ```
 * 
 * @example Dynamic config based on environment
 * ```ts
 * createTemplate((ctx) => ({
 *   title: 'App',
 *   ...(ctx.env.ENVIRONMENT === 'production'
 *     ? manifestAssets(manifest)
 *     : {
 *         scripts: [vite.script()],
 *         head: vite.hmrHead(5173, { styles: ['/src/styles.css'] }),
 *       }),
 * }))
 * ```
 */
export function createTemplate(
  options: TemplateOptions | ((ctx: Context, page: PageObject) => TemplateOptions)
): (page: PageObject, ctx?: Context, rendered?: ServerRendered) => string {
  return (page: PageObject, ctx?: Context, rendered?: ServerRendered) => {
    // If options is a function but no context provided, throw helpful error
    let resolvedOptions: TemplateOptions

    if (options instanceof Function) {
      if (!ctx) {
        throw new ConfigurationError({
          message: 'createTemplate requires context when using dynamic options function.',
          hint: 'Pass the Hono context to the render function, or use static options.',
        })
      }

      resolvedOptions = options(ctx, page)
    } else {
      resolvedOptions = options
    }
    
    const {
      title = 'App',
      scripts = [],
      styles = [],
      modulePreloads = [],
      head = '',
      rootId = 'app',
    } = resolvedOptions

    // Marked, so the inlined script reloads the page when one fails to load.
    const scriptTags = scripts
      .map(src => `<script type="module" src="${escapeHtml(src)}" data-popweb-asset></script>`)
      .join('\n    ')

    const styleTags = styles
      .map(href => `<link rel="stylesheet" href="${escapeHtml(href)}" data-popweb-asset>`)
      .join('\n    ')

    const modulePreloadTags = modulePreloads
      .map(href => `<link rel="modulepreload" href="${escapeHtml(href)}">`)
      .join('\n    ')

    const pageJson = serializePage(page)
    const renderedHead = rendered?.head.join('\n    ') ?? ''
    // The page's own <Head> title is the document's: the template's is its default.
    const titleTag = rendered !== undefined && rendered.head.some(isTitleTag)
      ? ''
      : `<title inertia>${escapeHtml(title)}</title>`
    const root = rendered === undefined
      ? `<div id="${escapeHtml(rootId)}"></div>`
      : `<div id="${escapeHtml(rootId)}" data-server-rendered="true">${rendered.html}</div>`
    const headParts = [titleTag, styleTags, modulePreloadTags, head, renderedHead].filter((part) => part !== '')
    const headContent = headParts.length > 0 ? `\n    ${headParts.join('\n    ')}` : ''

    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <script>${ASSET_RELOAD_SCRIPT}</script>${headContent}
  </head>
  <body>
    <script data-page="${escapeHtml(rootId)}" type="application/json">${pageJson}</script>
    ${root}
    ${scriptTags}
  </body>
</html>`
  }
}

/** Whether a head tag Inertia's `<Head>` drew on the server is the page's title. */
function isTitleTag(tag: string): boolean {
  return /^\s*<title[\s>]/i.test(tag)
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function createVersion(manifest: AssetManifest): string {
  const assetFiles: string[] = []

  for (const value of Object.values(manifest)) {
    if (S.is(S.String)(value)) {
      assetFiles.push(value)
      continue
    }

    if (value.file !== undefined) {
      assetFiles.push(value.file)
    }

    if (Array.isArray(value.css)) {
      assetFiles.push(...value.css)
    }

    if (Array.isArray(value.assets)) {
      assetFiles.push(...value.assets)
    }
  }

  const combined = assetFiles.sort().join('')
  let hash = 0

  for (let i = 0; i < combined.length; i++) {
    const char = combined.charCodeAt(i)
    hash = ((hash << 5) - hash) + char
    hash = hash & hash
  }

  return Math.abs(hash).toString(36)
}

function prefixAssetPath(path: string, base: string): string {
  if (/^https?:\/\//i.test(path)) return path
  const normalizedBase = base.endsWith('/') ? base : `${base}/`
  const normalizedPath = path.replace(/^\/+/, '')

  return `${normalizedBase}${normalizedPath}`
}

/**
 * Collect the production scripts, render-blocking stylesheets, and module
 * preloads for an entry from a Vite `manifest.json`, walking transitive
 * `imports` so CSS split into shared or page chunks blocks first paint
 * alongside the entry stylesheet.
 *
 * Spread directly into `createTemplate(...)`:
 * ```ts
 * createTemplate({ title: 'App', ...manifestAssets(manifest) })
 * ```
 */
export function manifestAssets(
  manifest: AssetManifest,
  entry = 'src/main.tsx',
  options: ManifestAssetsOptions = {}
): ManifestAssets {
  const base = options.base ?? '/'
  const scripts: string[] = []
  const scriptSet = new Set<string>()
  const styles: string[] = []
  const styleSet = new Set<string>()
  const preloads: string[] = []
  const preloadSet = new Set<string>()
  const visited = new Set<string>()

  const addStyle = (file: string): void => {
    const href = prefixAssetPath(file, base)
    if (!styleSet.has(href)) {
      styleSet.add(href)
      styles.push(href)
    }
  }

  const addPreload = (file: string): void => {
    const href = prefixAssetPath(file, base)
    if (!scriptSet.has(href) && !preloadSet.has(href)) {
      preloadSet.add(href)
      preloads.push(href)
    }
  }

  const visit = (key: string, isPrimaryEntry: boolean): void => {
    if (visited.has(key) || !Object.hasOwn(manifest, key)) return
    visited.add(key)

    const chunk = manifest[key]
    if (chunk === undefined) return

    if (S.is(S.String)(chunk)) {
      const href = prefixAssetPath(chunk, base)
      if (isPrimaryEntry) {
        if (!scriptSet.has(href)) {
          scriptSet.add(href)
          scripts.push(href)
        }
      } else {
        addPreload(chunk)
      }
      return
    }

    if (chunk.file !== undefined) {
      if (isPrimaryEntry) {
        const href = prefixAssetPath(chunk.file, base)
        if (!scriptSet.has(href)) {
          scriptSet.add(href)
          scripts.push(href)
        }
      } else {
        addPreload(chunk.file)
      }
    }

    if (Array.isArray(chunk.css)) {
      for (const css of chunk.css) addStyle(css)
    }

    if (Array.isArray(chunk.imports)) {
      for (const importedKey of chunk.imports) {
        visit(importedKey, false)
      }
    }
  }

  visit(entry, true)

  for (const extra of options.extraEntries ?? []) {
    visit(extra, false)
  }

  return { scripts, styles, modulePreloads: preloads }
}

/**
 * Where the Vite dev server listens: a port on `localhost`, or an exact
 * HTTP(S) origin such as `https://vite.myapp.localhost` when a local proxy
 * (for example portless) serves Vite under its own hostname.
 */
export type ViteDevServer = number | string | URL

const DEFAULT_VITE_PORT = 5173

const VitePort = S.Int.check(S.isBetween({ minimum: 1, maximum: 65_535 }))

function viteOrigin(server: ViteDevServer): string {
  if (S.is(S.Number)(server)) {
    if (!S.is(VitePort)(server)) {
      throw new ConfigurationError({
        message: `Vite dev server port must be an integer from 1 to 65535, received ${String(server)}.`,
        hint: 'vite.script(\'/src/main.tsx\', 5173)',
      })
    }
    return `http://localhost:${server}`
  }

  let url: URL
  try {
    url = new URL(server)
  } catch {
    throw new ConfigurationError({
      message: 'Vite dev server origin must be an absolute HTTP(S) URL.',
      hint: "vite.script('/src/main.tsx', 'https://vite.myapp.localhost')",
    })
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigurationError({
      message: `Vite dev server origin must use http or https, received ${url.protocol}`,
      hint: "vite.script('/src/main.tsx', 'https://vite.myapp.localhost')",
    })
  }

  return url.origin
}

function viteAssetUrl(path: string, server: ViteDevServer): string {
  return new URL(path, viteOrigin(server)).href
}

/** Append `?direct` (or `&direct`) so Vite always serves compiled CSS rather than a JS HMR wrapper. */
export function withDirectCssQuery(href: string): string {
  const hashIndex = href.indexOf('#')
  const withoutHash = hashIndex === -1 ? href : href.slice(0, hashIndex)
  const hash = hashIndex === -1 ? '' : href.slice(hashIndex)
  const queryIndex = withoutHash.indexOf('?')

  if (queryIndex === -1) return `${withoutHash}?direct${hash}`

  const query = withoutHash.slice(queryIndex + 1)
  if (/(?:^|&)direct(?:=|&|$)/.test(query)) return href

  return `${withoutHash}&direct${hash}`
}

/** Canonical stylesheet path stored in `data-popweb-dev-style` for HMR handoff matching. */
export function normalizeDevStylePath(path: string): string {
  const withoutQuery = path.replace(/[?#].*$/, '').replaceAll('\\', '/')

  return withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`
}

/**
 * Inline browser snippet that removes initial dev `<link rel="stylesheet">`
 * tags once Vite injects the corresponding HMR `<style data-vite-dev-id>`
 * element, so CSS edits and rule deletions work without stale cascade rules.
 */
export function devStyleHandoffBody(origin?: string): string {
  const originLiteral = origin === undefined ? 'location.origin' : JSON.stringify(origin)

  return [
    `if (!window.__popwebDevStyleObserver && document.head) {`,
    `  const devOrigin = ${originLiteral}`,
    `  const norm = (value) => value.replace(/\\\\/g, '/').replace(/[?#].*$/, '')`,
    `  const stripFs = (path) => {`,
    `    const clean = norm(path)`,
    `    if (!clean.startsWith('/@fs/')) return clean`,
    `    const rest = clean.slice(4)`,
    `    return /^\\/[A-Za-z]:\\//.test(rest) ? rest.slice(1) : rest`,
    `  }`,
    `  const pruneDevStyles = () => {`,
    `    const injected = Array.from(document.head.querySelectorAll('style[data-vite-dev-id]'))`,
    `      .map((el) => norm(el.getAttribute('data-vite-dev-id') || ''))`,
    `      .filter(Boolean)`,
    `    if (injected.length === 0) return`,
    `    for (const link of document.head.querySelectorAll('link[rel="stylesheet"]')) {`,
    `      let target = link.getAttribute('data-popweb-dev-style')`,
    `      if (!target) {`,
    `        const href = link.getAttribute('href')`,
    `        if (!href) continue`,
    `        try {`,
    `          const url = new URL(href, location.href)`,
    `          if (url.origin !== devOrigin) continue`,
    `          target = url.pathname`,
    `        } catch {`,
    `          continue`,
    `        }`,
    `      }`,
    `      const suffix = stripFs(target)`,
    `      if (suffix && injected.some((id) => id === suffix || id.endsWith(suffix))) {`,
    `        link.remove()`,
    `      }`,
    `    }`,
    `  }`,
    `  pruneDevStyles()`,
    `  const observer = new MutationObserver(pruneDevStyles)`,
    `  observer.observe(document.head, { childList: true })`,
    `  window.__popwebDevStyleObserver = observer`,
    `}`,
  ].join('\n        ')
}

/**
 * Vite development configuration helpers.
 */
export const vite = {
  /**
   * Returns the HMR (Hot Module Replacement) head tags for Vite dev server,
   * optionally preceded by render-blocking dev stylesheet links so SSR HTML
   * paints styled before Vite downloads the client module graph. Includes an
   * observer that removes each dev stylesheet `<link>` once Vite injects its
   * HMR `<style data-vite-dev-id>` tag.
   *
   * @param server - Vite dev server port, or its origin (default: 5173)
   * @param options - Optional dev stylesheets to link before first paint
   * @example
   * ```ts
   * head: isProd ? '' : vite.hmrHead(5173, { styles: ['/src/styles.css'] })
   * head: isProd ? '' : vite.hmrHead('https://vite.myapp.localhost', { styles: ['/src/styles.css'] })
   * ```
   */
  hmrHead(server: ViteDevServer = DEFAULT_VITE_PORT, options?: ViteHmrHeadOptions): string {
    const origin = viteOrigin(server)
    const refreshRuntime = JSON.stringify(viteAssetUrl('/@react-refresh', origin))
    const client = escapeHtml(viteAssetUrl('/@vite/client', origin))
    const styleLinks = options?.styles !== undefined && options.styles.length > 0
      ? `${vite.styleLinks(options.styles, origin)}\n      `
      : ''
    const handoff = devStyleHandoffBody(origin)

    return `
      ${styleLinks}<script type="module">
        import RefreshRuntime from ${refreshRuntime}
        RefreshRuntime.injectIntoGlobalHook(window)
        window.$RefreshReg$ = () => {}
        window.$RefreshSig$ = () => (type) => type
        window.__vite_plugin_react_preamble_installed__ = true
        ${handoff}
      </script>
      <script type="module" src="${client}"></script>
    `
  },

  /**
   * Returns the main entry script URL for Vite dev server.
   *
   * @param entry - Entry file path (default: '/src/main.tsx')
   * @param server - Vite dev server port, or its origin (default: 5173)
   * @example
   * ```ts
   * scripts: isProd ? [manifest['src/main.tsx'].file] : [vite.script()]
   * scripts: [vite.script('/src/main.tsx', 'https://vite.myapp.localhost')]
   * ```
   */
  script(entry = '/src/main.tsx', server: ViteDevServer = DEFAULT_VITE_PORT): string {
    return viteAssetUrl(entry, server)
  },

  /**
   * Returns a direct CSS URL from Vite dev server (`?direct`), so Vite always
   * serves compiled `text/css` without colliding with ESM CSS module imports.
   *
   * @param path - Source stylesheet path (default: '/src/styles.css')
   * @param server - Vite dev server port, or its origin (default: 5173)
   */
  style(path = '/src/styles.css', server: ViteDevServer = DEFAULT_VITE_PORT): string {
    return withDirectCssQuery(viteAssetUrl(path, server))
  },

  /**
   * Returns render-blocking `<link rel="stylesheet">` tags for Vite dev
   * stylesheets, marked for automatic removal once Vite injects its HMR
   * `<style data-vite-dev-id>` tags.
   *
   * @param paths - Source stylesheet paths (default: `['/src/styles.css']`)
   * @param server - Vite dev server port, or its origin (default: 5173)
   */
  styleLinks(paths: readonly string[] = ['/src/styles.css'], server: ViteDevServer = DEFAULT_VITE_PORT): string {
    const origin = viteOrigin(server)

    return paths
      .map((path) => {
        const href = vite.style(path, origin)
        const devPath = normalizeDevStylePath(new URL(href).pathname)

        return `<link rel="stylesheet" href="${escapeHtml(href)}" data-popweb-dev-style="${escapeHtml(devPath)}">`
      })
      .join('\n    ')
  },
}

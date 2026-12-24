/**
 * The Vite plugin for an application whose Worker runs inside Vite's dev
 * server, as Cloudflare's Vite plugin runs it.
 *
 * @example
 * ```ts
 * // vite.config.ts
 * import { cloudflare } from '@cloudflare/vite-plugin'
 * import { defineConfig } from 'vite'
 * import { reloadWorkerModules } from '@popcomputer/web/vite'
 *
 * export default defineConfig({ plugins: [reloadWorkerModules(), cloudflare()] })
 * ```
 */

import { readFileSync } from 'node:fs'
import type { IncomingMessage, OutgoingHttpHeader, OutgoingHttpHeaders, ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join, posix } from 'node:path'
import type { Plugin, ViteDevServer } from 'vite'
import { devStyleHandoffBody, normalizeDevStylePath, withDirectCssQuery } from './helpers.js'
import {
  type DynamicRuntimeBuildMetadata,
  isRuntimeSingletonFamily,
  RUNTIME_ABI_METADATA_FILE,
  RUNTIME_ABI_SLOTS,
  RUNTIME_ABI_VERSION,
  runtimeSlotForSpecifier,
} from './runtime-abi.js'
import { RENDER_MODE_HEADER } from './types.js'

/**
 * The package's entries a Worker imports. Its others run in the browser
 * (`react`), or in Node and Bun alone (`lint`, `lint/*`, `audit`, `fence`,
 * `testing`, `fuzz`, `vite`, `runtime-abi`, `verify`), and fail to bundle for a Worker.
 */
const WORKER_ENTRIES = ['', '/effect', '/schema', '/auth', '/react-server', '/paths', '/endpoint', '/drizzle', '/cache', '/env']
  .map((entry) => `@popcomputer/web${entry}`)

/**
 * Each entry that imports optional peers, and the peers it imports: where one
 * does not resolve from here, as Vite would resolve it, the entry cannot
 * bundle. The others load drizzle-orm only when a route binding runs.
 */
const PEERS_OF: Readonly<Record<string, ReadonlyArray<string>>> = {
  '@popcomputer/web/drizzle': ['drizzle-orm'],
  '@popcomputer/web/react-server': ['@inertiajs/react', 'react', 'react-dom/server'],
}

const resolves = (specifier: string): boolean => {
  try {
    import.meta.resolve(specifier)

    return true
  } catch {
    return false
  }
}

/** The entries a Worker imports that Vite can bundle where this package is installed. */
function bundledWorkerEntries(): ReadonlyArray<string> {
  return WORKER_ENTRIES.filter((entry) => (PEERS_OF[entry] ?? []).every(resolves))
}

export interface ReloadWorkerModulesOptions {
  /**
   * Inject render-blocking `<link rel="stylesheet" href="...?direct">` tags
   * into server-rendered HTML documents (`X-Popweb-Render: server`) in
   * development so SSR pages paint styled before Vite downloads the client
   * module graph. Defaults to `true`.
   */
  readonly ssrStyles?: boolean
}

const CSS_MODULE_RE = /\.(?:css|scss|sass|less|styl|stylus|pcss|postcss)(?:$|\?)/i
const NON_STYLESHEET_QUERY_RE = /[?&](?:url|raw|inline)(?:=|&|$)/i
const SOURCE_MODULE_RE = /\.(?:[cm]?[jt]sx?)(?:$|\?)/i
const MAX_GRAPH_WALK_MODULES = 250
const RENDER_MODE_HEADER_LOWER = RENDER_MODE_HEADER.toLowerCase()

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function unescapeHtmlAttr(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

function stripImportQuery(url: string): string {
  return url
    .replace(/([?&])import(?:=[^&]*)?(?:&|$)/, '$1')
    .replace(/[?&]$/, '')
}

function isLocalDevHost(host: string, requestHost?: string): boolean {
  const lower = host.toLowerCase()
  if (requestHost !== undefined && lower === requestHost.toLowerCase()) return true
  const hostname = lower.startsWith('[') ? lower.slice(0, lower.indexOf(']') + 1) : lower.split(':')[0] ?? ''

  return (
    hostname === 'localhost'
    || hostname.endsWith('.localhost')
    || hostname === '127.0.0.1'
    || hostname === '[::1]'
  )
}

function isViteInternalPath(path: string): boolean {
  return path.startsWith('/@vite/') || path.startsWith('/@react-refresh') || path.startsWith('/@id/')
}

function extractModuleScriptPaths(html: string, requestHost?: string): string[] {
  const entries: string[] = []
  const seen = new Set<string>()
  const scriptRe = /<script\b([^>]*)>/gi

  for (const match of html.matchAll(scriptRe)) {
    const attrs = match[1] ?? ''
    if (!/\btype\s*=\s*(?:"module"|'module'|module(?=[\s/>]|$))/i.test(attrs)) continue

    const srcMatch = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs)
    const rawSrc = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3]
    if (rawSrc === undefined || rawSrc === '') continue

    const src = unescapeHtmlAttr(rawSrc)
    let path: string | undefined

    if (src.startsWith('/')) {
      path = src.replace(/[?#].*$/, '')
    } else if (/^https?:\/\//i.test(src)) {
      try {
        const parsed = new URL(src)
        const isPopwebAsset = /\bdata-popweb-asset\b/i.test(attrs)
        if (isPopwebAsset || isLocalDevHost(parsed.host, requestHost)) {
          path = parsed.pathname
        }
      } catch {
        continue
      }
    }

    if (path === undefined || path === '' || isViteInternalPath(path)) continue
    if (!seen.has(path)) {
      seen.add(path)
      entries.push(path)
    }
  }

  return entries
}

function extractExistingStylesheetPaths(headHtml: string): Set<string> {
  const existing = new Set<string>()
  const linkRe = /<link\b([^>]*)>/gi

  for (const match of headHtml.matchAll(linkRe)) {
    const attrs = match[1] ?? ''
    if (!/\brel\s*=\s*(?:"[^"]*\bstylesheet\b[^"]*"|'[^']*\bstylesheet\b[^']*'|stylesheet(?=[\s/>]|$))/i.test(attrs)) {
      continue
    }

    const explicitMatch = /\bdata-popweb-dev-style\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs)
    const explicit = explicitMatch?.[1] ?? explicitMatch?.[2] ?? explicitMatch?.[3]
    if (explicit !== undefined && explicit !== '') {
      existing.add(normalizeDevStylePath(unescapeHtmlAttr(explicit)))
    }

    const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs)
    const rawHref = hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3]
    if (rawHref === undefined || rawHref === '') continue

    const href = unescapeHtmlAttr(rawHref)
    if (href.startsWith('/')) {
      existing.add(normalizeDevStylePath(href))
    } else if (/^https?:\/\//i.test(href)) {
      try {
        existing.add(normalizeDevStylePath(new URL(href).pathname))
      } catch {
        // Ignore malformed URLs in existing link tags.
      }
    }
  }

  return existing
}

function collectDevStylesheets(server: ViteDevServer, entryPaths: ReadonlyArray<string>): Promise<string[]> {
  const client = server.environments.client
  if (client === undefined || entryPaths.length === 0) return Promise.resolve([])

  const queue = [...entryPaths]
  const visited = new Set<string>()
  const styles: string[] = []
  const seenStyles = new Set<string>()

  const step = (): Promise<string[]> => {
    const url = queue.shift()
    if (url === undefined || visited.size >= MAX_GRAPH_WALK_MODULES) {
      return Promise.resolve(styles)
    }
    if (visited.has(url)) return step()
    visited.add(url)

    const isLocalSource = !url.includes('/node_modules/') && !url.startsWith('/@')

    return client.moduleGraph.getModuleByUrl(url)
      .then((existing) => {
        if (existing !== undefined && (existing.transformResult !== null || !isLocalSource)) {
          return existing
        }
        return client.transformRequest(url)
          .catch(() => null)
          .then(() => client.moduleGraph.getModuleByUrl(url))
      })
      .then((mod) => {
        if (mod !== undefined) {
          for (const imported of mod.importedModules) {
            const importedUrl = imported.url
            if (CSS_MODULE_RE.test(importedUrl) && !NON_STYLESHEET_QUERY_RE.test(importedUrl)) {
              const clean = stripImportQuery(importedUrl)
              const normalized = normalizeDevStylePath(clean)
              if (!seenStyles.has(normalized)) {
                seenStyles.add(normalized)
                styles.push(clean)
              }
            } else if (
              SOURCE_MODULE_RE.test(importedUrl)
              && !importedUrl.includes('/node_modules/')
              && !importedUrl.startsWith('/@')
              && !visited.has(importedUrl)
            ) {
              queue.push(importedUrl)
            }
          }
        }
        return step()
      })
  }

  return step()
}

function injectDevStylesheets(server: ViteDevServer, html: string, requestHost?: string): Promise<string> {
  const headCloseMatch = /<\/head>/i.exec(html)
  if (headCloseMatch === null) return Promise.resolve(html)

  const entryPaths = extractModuleScriptPaths(html, requestHost)
  if (entryPaths.length === 0) return Promise.resolve(html)

  return collectDevStylesheets(server, entryPaths)
    .then((discovered) => {
      if (discovered.length === 0) return html

      const headHtml = html.slice(0, headCloseMatch.index)
      const existing = extractExistingStylesheetPaths(headHtml)
      const missing = discovered.filter((styleUrl) => !existing.has(normalizeDevStylePath(styleUrl)))
      if (missing.length === 0) return html

      const linkTags = missing.map((styleUrl) => {
        const href = withDirectCssQuery(styleUrl)
        const devPath = normalizeDevStylePath(styleUrl)

        return `<link rel="stylesheet" href="${escapeHtmlAttr(href)}" data-popweb-dev-style="${escapeHtmlAttr(devPath)}">`
      })

      const hasHandoff = html.includes('__popwebDevStyleObserver')
      const handoffTag = hasHandoff
        ? ''
        : `\n    <script type="module">\n        ${devStyleHandoffBody()}\n      </script>`
      const injection = `    ${linkTags.join('\n    ')}${handoffTag}\n  `

      return `${headHtml}${injection}${html.slice(headCloseMatch.index)}`
    })
    .catch(() => html)
}

type RawHeaders = OutgoingHttpHeaders | OutgoingHttpHeader[]

function headerValueAsString(value: OutgoingHttpHeader | undefined): string | undefined {
  if (value === undefined) return undefined
  if (Array.isArray(value)) return value.join(', ')

  return String(value)
}

function readResponseHeader(res: ServerResponse, headers: RawHeaders | undefined, lowerName: string): string | undefined {
  if (headers !== undefined) {
    if (Array.isArray(headers)) {
      for (let i = 0; i + 1 < headers.length; i += 2) {
        if (String(headers[i]).toLowerCase() === lowerName) {
          return String(headers[i + 1])
        }
      }
    } else {
      for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === lowerName) return headerValueAsString(value)
      }
    }
  }

  return headerValueAsString(res.getHeader(lowerName))
}

function updateResponseContentLength(res: ServerResponse, headers: RawHeaders | undefined, byteLength: number): void {
  if (headers !== undefined) {
    if (Array.isArray(headers)) {
      for (let i = 0; i + 1 < headers.length; i += 2) {
        if (String(headers[i]).toLowerCase() === 'content-length') {
          headers[i + 1] = String(byteLength)
        }
      }
    } else {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'content-length') {
          headers[key] = String(byteLength)
        }
      }
    }
  }

  if (res.getHeader('content-length') !== undefined) {
    res.setHeader('content-length', byteLength)
  }
}

function chunkToBuffer(chunk: unknown, encoding?: BufferEncoding): Buffer {
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)

  return Buffer.from(String(chunk), encoding ?? 'utf8')
}

function attachSsrStyleMiddleware(server: ViteDevServer): void {
  server.middlewares.use((req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (req.method !== 'GET') {
      next()
      return
    }

    const accept = req.headers.accept
    if (typeof accept !== 'string' || !accept.includes('text/html')) {
      next()
      return
    }
    if (req.headers['x-inertia'] === 'true') {
      next()
      return
    }

    const origWriteHead = res.writeHead.bind(res)
    const origWrite = res.write.bind(res)
    const origEnd = res.end.bind(res)

    let decided = false
    let buffering = false
    let capturedHead:
      | { readonly statusCode: number; readonly statusMessage?: string; readonly headers?: RawHeaders }
      | undefined
    const chunks: Buffer[] = []

    const restore = (): void => {
      res.writeHead = origWriteHead
      res.write = origWrite
      res.end = origEnd
    }

    const shouldBufferSsrHtml = (headers?: RawHeaders): boolean => {
      const renderMode = readResponseHeader(res, headers, RENDER_MODE_HEADER_LOWER)
      if (renderMode?.toLowerCase() !== 'server') return false

      const contentType = readResponseHeader(res, headers, 'content-type')
      if (contentType === undefined || !contentType.toLowerCase().includes('text/html')) return false

      const contentEncoding = readResponseHeader(res, headers, 'content-encoding')
      if (contentEncoding !== undefined && contentEncoding.trim() !== '') return false

      return true
    }

    const commitWriteHead = (head: NonNullable<typeof capturedHead>): void => {
      if (head.statusMessage !== undefined && head.headers !== undefined) {
        origWriteHead(head.statusCode, head.statusMessage, head.headers)
      } else if (head.statusMessage !== undefined) {
        origWriteHead(head.statusCode, head.statusMessage)
      } else if (head.headers !== undefined) {
        origWriteHead(head.statusCode, head.headers)
      } else {
        origWriteHead(head.statusCode)
      }
    }

    res.writeHead = ((
      statusCode: number,
      statusMessageOrHeaders?: string | RawHeaders,
      maybeHeaders?: RawHeaders
    ): ServerResponse => {
      const statusMessage = typeof statusMessageOrHeaders === 'string' ? statusMessageOrHeaders : undefined
      const headers = typeof statusMessageOrHeaders === 'string' ? maybeHeaders : statusMessageOrHeaders

      if (!decided) {
        decided = true
        buffering = shouldBufferSsrHtml(headers)
      }

      if (buffering) {
        capturedHead = { statusCode, statusMessage, headers }
        return res
      }

      restore()
      commitWriteHead({ statusCode, statusMessage, headers })
      return res
    }) as ServerResponse['writeHead']

    res.write = ((
      chunk: unknown,
      encodingOrCb?: BufferEncoding | ((error?: Error | null) => void),
      maybeCb?: (error?: Error | null) => void
    ): boolean => {
      if (!decided) {
        decided = true
        buffering = shouldBufferSsrHtml(undefined)
      }

      if (!buffering) {
        restore()
        if (typeof encodingOrCb === 'function') return origWrite(chunk as string | Uint8Array, encodingOrCb)
        if (encodingOrCb !== undefined) return origWrite(chunk as string | Uint8Array, encodingOrCb, maybeCb)
        return origWrite(chunk as string | Uint8Array)
      }

      const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : undefined
      const cb = typeof encodingOrCb === 'function' ? encodingOrCb : maybeCb
      if (chunk !== undefined && chunk !== null) chunks.push(chunkToBuffer(chunk, encoding))
      if (cb !== undefined) cb(null)
      return true
    }) as ServerResponse['write']

    res.end = ((
      chunkOrCb?: unknown,
      encodingOrCb?: BufferEncoding | (() => void),
      maybeCb?: () => void
    ): ServerResponse => {
      if (!decided) {
        decided = true
        buffering = shouldBufferSsrHtml(undefined)
      }

      if (!buffering) {
        restore()
        if (typeof chunkOrCb === 'function') return origEnd(chunkOrCb as () => void)
        if (typeof encodingOrCb === 'function') return origEnd(chunkOrCb as string | Uint8Array, encodingOrCb)
        if (encodingOrCb !== undefined) return origEnd(chunkOrCb as string | Uint8Array, encodingOrCb, maybeCb)
        if (chunkOrCb !== undefined) return origEnd(chunkOrCb as string | Uint8Array)
        return origEnd()
      }

      const hasChunk = chunkOrCb !== undefined && chunkOrCb !== null && typeof chunkOrCb !== 'function'
      const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : undefined
      const cb = typeof chunkOrCb === 'function'
        ? (chunkOrCb as () => void)
        : typeof encodingOrCb === 'function'
          ? encodingOrCb
          : maybeCb

      if (hasChunk) chunks.push(chunkToBuffer(chunkOrCb, encoding))

      const rawHtml = Buffer.concat(chunks).toString('utf8')
      const forwardedHost = req.headers['x-forwarded-host']
      const requestHost = typeof forwardedHost === 'string'
        ? forwardedHost.split(',')[0]?.trim()
        : req.headers.host

      void injectDevStylesheets(server, rawHtml, requestHost).then((finalHtml) => {
        restore()
        if (res.destroyed || res.writableEnded) return
        const byteLength = Buffer.byteLength(finalHtml, 'utf8')
        updateResponseContentLength(res, capturedHead?.headers, byteLength)
        if (capturedHead !== undefined) commitWriteHead(capturedHead)
        if (cb !== undefined) {
          origEnd(finalHtml, 'utf8', cb)
        } else {
          origEnd(finalHtml, 'utf8')
        }
      })

      return res
    }) as ServerResponse['end']

    next()
  })
}

/**
 * Runs the Worker's modules afresh when one of them changes in development,
 * pre-bundles the package's Worker entries, and links compiled dev stylesheets
 * into server-rendered HTML documents before first paint so SSR pages never
 * flash unstyled while Vite downloads the client module graph.
 *
 * The routes register once, when src/routes.ts runs, on the `routes` that
 * src/app.ts made. A hot update runs again only the module that changed and
 * the modules that import it, up to the Cloudflare plugin's Worker entry,
 * which accepts it: a change to an action or to src/routes.ts would run
 * src/routes.ts again on the routes already loaded, and every request would
 * then fail with "GET /login is registered twice" until the dev server
 * restarted. In place of the hot update, this sends the Worker a full reload,
 * which clears its modules and runs them all again, on a new app.
 *
 * The Worker's main module, the one the accepting entry imports, keeps the
 * hot update: it runs again alone, on the app and routes already loaded, and
 * the Cloudflare plugin restarts the dev server when what it exports changes.
 * The browser's modules update as before.
 *
 * It also pre-bundles each of the package's entries a Worker imports when the
 * dev server starts, in the Worker's environment, where the Cloudflare plugin
 * has Vite pre-bundle each dependency as the Worker first imports it. Without
 * that, an application's first import of another entry, such as
 * `@popcomputer/web/drizzle`, has Vite pre-bundle its dependencies again
 * while the Worker's modules load and invalidate every module they loaded,
 * which runs src/routes.ts a second time on the app already loaded.
 */
export function reloadWorkerModules(options?: ReloadWorkerModulesOptions): Plugin {
  const ssrStyles = options?.ssrStyles !== false

  return {
    name: '@popcomputer/web:reload-worker-modules',
    configEnvironment(name, config) {
      // The Cloudflare plugin turns discovery on for the Worker's environment;
      // Vite's own server environment, which a Worker does not run in, has it off.
      if (name === 'client' || config.optimizeDeps?.noDiscovery !== false) return

      return { optimizeDeps: { include: [...bundledWorkerEntries()] } }
    },
    configureServer(server) {
      if (ssrStyles) attachSsrStyleMiddleware(server)
    },
    hotUpdate({ modules }) {
      // The browser's modules update as usual, and a file the Worker never
      // loaded changes nothing in it.
      if (this.environment.config.consumer === 'client' || modules.length === 0) return

      const main = modules.some((module) => [...module.importers].some((importer) => importer.isSelfAccepting === true))
      if (main) return

      this.environment.hot.send({ type: 'full-reload' })
      return []
    },
  }
}

export interface PopwebDynamicRuntimeOptions {
  /** ABI track version (defaults to `RUNTIME_ABI_VERSION`, e.g. `'popweb-1'`). */
  readonly abiVersion?: string
  /** Optional custom slot table override (defaults to `RUNTIME_ABI_SLOTS`). */
  readonly slots?: Readonly<Record<string, string>>
  /**
   * Toggle dynamic runtime externalization (defaults to `true`).
   * Set to `false` to emit a standalone static bundle without removing the plugin.
   */
  readonly enabled?: boolean
}

const ABI_SLOT_SENTINEL_PREFIX = '__POPWEB_ABI_SLOT__/'
const ABI_SLOT_REPLACE_RE = /(['"])__POPWEB_ABI_SLOT__\/([^'"]+)\1/g

function readLocalPopwebVersion(): string {
  try {
    const req = createRequire(import.meta.url)
    const pkgPath = join(dirname(req.resolve('../package.json')), 'package.json')
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { readonly version?: unknown }
    if (typeof parsed.version === 'string' && parsed.version.length > 0) return parsed.version
  } catch {
    // Ignore when package.json cannot be read.
  }
  return 'unknown'
}

/**
 * Vite build plugin that dynamically links a Worker bundle against a host-provided
 * `@popcomputer/web` Dynamic Platform Runtime slice (`__platform/runtime/popweb-1/e/*`).
 *
 * - Runs ONLY during `build` for non-`client` (Worker) environments — `vite dev`
 *   and client browser bundles are completely untouched.
 * - Rewrites both direct and transitive (`node_modules`) imports of every specifier
 *   in `RUNTIME_ABI_SLOTS` to chunk-relative `__platform/runtime/<abi>/e/<slot>`
 *   paths, keeping every stateful peer (`effect`, `hono`, `drizzle-orm`,
 *   `better-auth`, `react`, `react-dom`, `@inertiajs/react`) on one singleton cohort.
 * - Refuses partial externalization: if a Worker module imports an unlisted subpath
 *   of any singleton family (e.g. an unsupported `better-auth/plugins/*` subpath),
 *   the build fails with a `POPWEB_DYNAMIC_RUNTIME_FALLBACK:` error so the host
 *   builder can cleanly retry with `enabled: false` (pure static bundle).
 * - Emits `.popweb-runtime.json` in the Worker output directory for build packaging.
 */
export function popwebDynamicRuntime(options?: PopwebDynamicRuntimeOptions): Plugin {
  const enabled = options?.enabled ?? true
  const abiVersion = options?.abiVersion ?? RUNTIME_ABI_VERSION
  const slots = options?.slots ?? RUNTIME_ABI_SLOTS
  const abiPrefix = `__platform/runtime/${abiVersion}`
  const externalizedSpecifiers = new Set<string>()
  const externalizedSlots = new Set<string>()
  const unlistedSingletons = new Set<string>()

  return {
    name: '@popcomputer/web:dynamic-runtime',
    enforce: 'pre',
    apply: 'build',
    resolveId(source) {
      if (!enabled) return null
      if (this.environment?.name === 'client') return null
      const slot = runtimeSlotForSpecifier(source, slots)
      if (slot !== undefined) {
        externalizedSpecifiers.add(source)
        externalizedSlots.add(slot)
        return { id: `${ABI_SLOT_SENTINEL_PREFIX}${slot}`, external: true }
      }
      if (isRuntimeSingletonFamily(source)) {
        unlistedSingletons.add(source)
      }
      return null
    },
    renderChunk(code, chunk) {
      if (!enabled) return null
      if (this.environment?.name === 'client') return null
      if (!code.includes(ABI_SLOT_SENTINEL_PREFIX)) return null
      const chunkDir = posix.dirname(chunk.fileName)
      return code.replaceAll(ABI_SLOT_REPLACE_RE, (_match, quote: string, slot: string) => {
        const target = `${abiPrefix}/e/${slot}`
        let rel = posix.relative(chunkDir === '.' ? '' : chunkDir, target)
        if (!rel.startsWith('.')) rel = `./${rel}`
        return `${quote}${rel}${quote}`
      })
    },
    generateBundle() {
      if (!enabled) return
      if (this.environment?.name === 'client') return
      if (unlistedSingletons.size > 0) {
        const list = Array.from(unlistedSingletons).sort().join(', ')
        this.error(
          `POPWEB_DYNAMIC_RUNTIME_FALLBACK: Unlisted singleton runtime subpath(s) (${list}) cannot be safely mixed with ${abiVersion}; retry with static bundling.`,
        )
      }
      if (externalizedSlots.size === 0) return
      const metadata: DynamicRuntimeBuildMetadata = {
        abi: abiVersion,
        builtWithPopwebVersion: readLocalPopwebVersion(),
        externalizedSpecifiers: Array.from(externalizedSpecifiers).sort(),
        externalizedSlots: Array.from(externalizedSlots).sort(),
      }
      this.emitFile({
        type: 'asset',
        fileName: RUNTIME_ABI_METADATA_FILE,
        source: `${JSON.stringify(metadata, null, 2)}\n`,
      })
    },
  }
}

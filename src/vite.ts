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
import { createRequire } from 'node:module'
import { dirname, join, posix } from 'node:path'
import type { Plugin } from 'vite'
import {
  type DynamicRuntimeBuildMetadata,
  isRuntimeSingletonFamily,
  RUNTIME_ABI_METADATA_FILE,
  RUNTIME_ABI_SLOTS,
  RUNTIME_ABI_VERSION,
  runtimeSlotForSpecifier,
} from './runtime-abi.js'

/**
 * The package's entries a Worker imports. Its others run in the browser
 * (`react`), or in Node and Bun alone (`lint`, `lint/*`, `audit`, `fence`,
 * `testing`, `fuzz`, `vite`, `runtime-abi`), and fail to bundle for a Worker.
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

/**
 * Runs the Worker's modules afresh when one of them changes in development.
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
export function reloadWorkerModules(): Plugin {
  return {
    name: '@popcomputer/web:reload-worker-modules',
    configEnvironment(name, config) {
      // The Cloudflare plugin turns discovery on for the Worker's environment;
      // Vite's own server environment, which a Worker does not run in, has it off.
      if (name === 'client' || config.optimizeDeps?.noDiscovery !== false) return

      return { optimizeDeps: { include: [...bundledWorkerEntries()] } }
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

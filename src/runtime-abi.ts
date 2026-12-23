/**
 * Dynamic Platform Runtime ABI (`@popcomputer/web/runtime-abi`).
 *
 * Defines the canonical versioned runtime slice (`popweb-1`) shared between
 * `@popcomputer/web` applications and a host Worker Loader runtime:
 *
 * - Build time (`popwebDynamicRuntime()` in `@popcomputer/web/vite`):
 *   externalizes every specifier in `RUNTIME_ABI_SLOTS` from the server Worker
 *   bundle and rewrites imports to relative `__platform/runtime/popweb-1/e/*`
 *   paths, shrinking per-app server bundles by 60–97% while keeping every
 *   stateful peer (`effect`, `hono`, `drizzle-orm`, `better-auth`, `react`,
 *   `react-dom`, `@inertiajs/react`) on a single coherent singleton cohort.
 * - Runtime (`buildRuntimeSlice()`): pre-bundles the coherent code-split ESM
 *   slice once per host runtime deploy, with explicit named exports for CJS
 *   peers (`react`, `react-dom`) and a static dependency adjacency graph so
 *   hosts inject only the chunks reachable by each app's imported slots.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, posix, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'

/** Current additive server-runtime ABI track. Bump only on breaking runtime changes. */
export const RUNTIME_ABI_VERSION = 'popweb-1' as const

/** Virtual module path prefix reserved for dynamically linked platform runtime slices. */
export const RUNTIME_ABI_PATH_PREFIX = `__platform/runtime/${RUNTIME_ABI_VERSION}` as const

/** Build metadata filename emitted alongside the Worker bundle when dynamic linking is active. */
export const RUNTIME_ABI_METADATA_FILE = '.popweb-runtime.json' as const

/**
 * Canonical mapping from npm import specifier -> deterministic ABI entry slot filename
 * under `${RUNTIME_ABI_PATH_PREFIX}/e/<slot>`.
 *
 * Within an ABI track (`popweb-1`), entries may only be added — never removed or renamed.
 */
export const RUNTIME_ABI_SLOTS = {
  // @popcomputer/web Worker runtime entrypoints (11)
  '@popcomputer/web': 'popweb.js',
  '@popcomputer/web/effect': 'popweb-effect.js',
  '@popcomputer/web/schema': 'popweb-schema.js',
  '@popcomputer/web/auth': 'popweb-auth.js',
  '@popcomputer/web/react': 'popweb-react.js',
  '@popcomputer/web/react-server': 'popweb-react-server.js',
  '@popcomputer/web/paths': 'popweb-paths.js',
  '@popcomputer/web/endpoint': 'popweb-endpoint.js',
  '@popcomputer/web/drizzle': 'popweb-drizzle.js',
  '@popcomputer/web/cache': 'popweb-cache.js',
  '@popcomputer/web/env': 'popweb-env.js',

  // Effect v4 core + idiomatic subpath exports (share one split chunk graph)
  effect: 'effect.js',
  'effect/Array': 'effect-array.js',
  'effect/Clock': 'effect-clock.js',
  'effect/Context': 'effect-context.js',
  'effect/Data': 'effect-data.js',
  'effect/DateTime': 'effect-datetime.js',
  'effect/Duration': 'effect-duration.js',
  'effect/Effect': 'effect-effect.js',
  'effect/Function': 'effect-function.js',
  'effect/Layer': 'effect-layer.js',
  'effect/Match': 'effect-match.js',
  'effect/Number': 'effect-number.js',
  'effect/Option': 'effect-option.js',
  'effect/Predicate': 'effect-predicate.js',
  'effect/Record': 'effect-record.js',
  'effect/Redacted': 'effect-redacted.js',
  'effect/Result': 'effect-result.js',
  'effect/Schedule': 'effect-schedule.js',
  'effect/Schema': 'effect-schema.js',
  'effect/Stream': 'effect-stream.js',
  'effect/String': 'effect-string.js',
  'effect/Struct': 'effect-struct.js',

  // Hono
  hono: 'hono.js',
  'hono/cookie': 'hono-cookie.js',
  'hono/cors': 'hono-cors.js',
  'hono/http-exception': 'hono-http-exception.js',

  // Drizzle ORM (D1 / SQLite)
  'drizzle-orm': 'drizzle-orm.js',
  'drizzle-orm/d1': 'drizzle-orm-d1.js',
  'drizzle-orm/sqlite-core': 'drizzle-orm-sqlite-core.js',
  'drizzle-orm/sql': 'drizzle-orm-sql.js',

  // Better Auth core + official plugins
  'better-auth': 'better-auth.js',
  'better-auth/adapters/drizzle': 'better-auth-drizzle.js',
  'better-auth/api': 'better-auth-api.js',
  'better-auth/crypto': 'better-auth-crypto.js',
  'better-auth/plugins': 'better-auth-plugins.js',
  'better-auth/plugins/organization': 'better-auth-org.js',
  'better-auth/plugins/two-factor': 'better-auth-2fa.js',
  'better-auth/plugins/magic-link': 'better-auth-magic-link.js',
  'better-auth/plugins/generic-oauth': 'better-auth-generic-oauth.js',
  'better-auth/plugins/username': 'better-auth-username.js',
  'better-auth/plugins/phone-number': 'better-auth-phone.js',

  // React SSR + Inertia
  react: 'react.js',
  'react/jsx-runtime': 'react-jsx-runtime.js',
  'react/jsx-dev-runtime': 'react-jsx-dev-runtime.js',
  'react-dom': 'react-dom.js',
  'react-dom/server': 'react-dom-server.js',
  'react-dom/server.edge': 'react-dom-server-edge.js',
  '@inertiajs/react': 'inertia-react.js',
} as const satisfies Readonly<Record<string, string>>

export type RuntimeAbiSpecifier = keyof typeof RUNTIME_ABI_SLOTS
export type RuntimeAbiSlotFile = (typeof RUNTIME_ABI_SLOTS)[RuntimeAbiSpecifier]

/**
 * Package families sharing runtime singleton state (symbols, Context tags,
 * React hooks dispatcher, Drizzle table metadata, Hono context).
 *
 * Any bare specifier belonging to one of these families that is NOT listed in
 * `RUNTIME_ABI_SLOTS` must trigger a clean static-bundle fallback rather than
 * partially externalizing the package family.
 */
export const RUNTIME_SINGLETON_FAMILIES = [
  '@popcomputer/web',
  'effect',
  'hono',
  'drizzle-orm',
  'better-auth',
  'react',
  'react-dom',
  '@inertiajs/react',
] as const

export type RuntimeSingletonFamily = (typeof RUNTIME_SINGLETON_FAMILIES)[number]

/**
 * CommonJS peer packages where esbuild cannot statically forward named exports
 * via `export * from ...`; `buildRuntimeSlice` emits explicit named re-exports
 * for these families so `workerd` ESM resolution sees every named symbol.
 */
export const CJS_EXPLICIT_EXPORT_FAMILIES: ReadonlyArray<string> = ['react', 'react-dom']

export interface DynamicRuntimeBuildMetadata {
  readonly abi: string
  readonly builtWithPopwebVersion: string
  readonly externalizedSpecifiers: ReadonlyArray<string>
  readonly externalizedSlots: ReadonlyArray<string>
}

export interface RuntimeSliceManifest {
  readonly abi: string
  readonly rev: string
  readonly builtAt: string
  readonly popwebVersion: string
  readonly packageVersions: Readonly<Record<string, string>>
  /** Slot filename (e.g. `popweb.js`) -> relative runtime module key (e.g. `e/popweb.js`). */
  readonly slots: Readonly<Record<string, string>>
  /** Relative runtime module key (e.g. `e/popweb.js`) -> direct relative dependencies within the slice. */
  readonly deps: Readonly<Record<string, ReadonlyArray<string>>>
  /** Relative runtime module key -> SHA-256 hex digest of its JS content. */
  readonly hashes: Readonly<Record<string, string>>
  readonly stats: {
    readonly fileCount: number
    readonly rawBytes: number
    readonly gzipBytes: number
  }
}

export interface BuildRuntimeSliceOptions {
  /** Directory to write `e/*.js` (or `*.app.js`), `c/*.js`, and `manifest.json`. */
  readonly outDir: string
  /** Project root whose `node_modules` resolves `@popcomputer/web` and its peers. */
  readonly resolveFrom: string
  /** Optional directory where gzipped `.map.gz` source maps are written. */
  readonly sourceMapOutDir?: string
  /** Optional ABI version override (defaults to `RUNTIME_ABI_VERSION`). */
  readonly abiVersion?: string
  /** Optional custom slot table override (defaults to `RUNTIME_ABI_SLOTS`). */
  readonly slots?: Readonly<Record<string, string>>
  /**
   * File extension suffix written to disk for emitted JS modules.
   * Defaults to `'.js'`; pass `'.app.js'` when bundling as Wrangler Text assets.
   * Note: logical keys in `manifest.json` and internal ESM import paths ALWAYS use `.js`.
   */
  readonly diskExtension?: '.js' | '.app.js'
  /** Emit source maps alongside the slice (required when `sourceMapOutDir` is set). */
  readonly sourcemap?: boolean
}

export interface BuildRuntimeSliceResult {
  readonly manifest: RuntimeSliceManifest
  /** Logical relative module key (`e/popweb.js`, `c/chunk-xxx.js`) -> minified ESM source. */
  readonly modules: Readonly<Record<string, string>>
  readonly outDir: string
}

const SINGLETON_FAMILY_SET: ReadonlySet<string> = new Set(RUNTIME_SINGLETON_FAMILIES)
const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const REL_IMPORT_RE = /(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g

/** Extracts the npm package name (`@scope/pkg` or `pkg`) from a bare specifier. */
export function packageNameOfSpecifier(specifier: string): string | undefined {
  if (
    specifier.length === 0 ||
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('\0') ||
    specifier.startsWith('node:') ||
    specifier.startsWith('cloudflare:') ||
    specifier.includes(':')
  ) {
    return undefined
  }
  const clean = specifier.split('?')[0]?.split('#')[0] ?? ''
  if (clean.startsWith('@')) {
    const parts = clean.split('/')
    return parts.length >= 2 && parts[1] !== '' ? `${parts[0]}/${parts[1]}` : undefined
  }
  const slash = clean.indexOf('/')
  return slash === -1 ? clean : clean.slice(0, slash)
}

/** Whether `specifier` belongs to one of the shared runtime singleton package families. */
export function isRuntimeSingletonFamily(specifier: string): boolean {
  const pkg = packageNameOfSpecifier(specifier)
  return pkg !== undefined && SINGLETON_FAMILY_SET.has(pkg)
}

/** Returns the deterministic ABI slot filename (e.g. `'popweb-effect.js'`) for a specifier, if supported. */
export function runtimeSlotForSpecifier(
  specifier: string,
  slots: Readonly<Record<string, string>> = RUNTIME_ABI_SLOTS,
): string | undefined {
  return Object.hasOwn(slots, specifier) ? slots[specifier] : undefined
}

/**
 * Computes the closed set of slice module keys reachable from `seedKeys` using
 * the precomputed static `deps` adjacency graph in `RuntimeSliceManifest`.
 */
export function computeReachableSliceFiles(
  seedKeys: ReadonlyArray<string>,
  deps: Readonly<Record<string, ReadonlyArray<string>>>,
): ReadonlyArray<string> {
  const visited = new Set<string>()
  const queue: string[] = []
  for (const key of seedKeys) {
    if (Object.hasOwn(deps, key) && !visited.has(key)) {
      visited.add(key)
      queue.push(key)
    }
  }
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const next of deps[current] ?? []) {
      if (Object.hasOwn(deps, next) && !visited.has(next)) {
        visited.add(next)
        queue.push(next)
      }
    }
  }
  return Array.from(visited).sort()
}

function resolvePosixRelative(fromFile: string, specifier: string): string {
  const fromDir = posix.dirname(fromFile)
  return posix.normalize(fromDir === '.' ? specifier : posix.join(fromDir, specifier))
}

/**
 * Scans a workspace's compiled server modules to find:
 * - `slotKeys`: valid relative ABI slot keys (`e/<slot>.js`) referenced under `abiPrefix`
 * - `forbiddenPlatformImports`: any illegal references to `__platform/` outside `${abiPrefix}/e/*`
 *   (e.g. direct imports of `__platform/front.app.js`, `__platform/d1.app.js`, or internal `c/*` chunks)
 */
export function inspectWorkspaceRuntimeImports(
  modules: Readonly<Record<string, string>>,
  abiVersion: string = RUNTIME_ABI_VERSION,
): {
  readonly slotKeys: ReadonlyArray<string>
  readonly forbiddenPlatformImports: ReadonlyArray<string>
} {
  const allowedPrefix = `__platform/runtime/${abiVersion}/e/`
  const slotKeys = new Set<string>()
  const forbidden = new Set<string>()

  for (const [modName, source] of Object.entries(modules)) {
    for (const match of source.matchAll(REL_IMPORT_RE)) {
      const rawSpec = match[1]
      if (rawSpec === undefined) continue
      const resolved =
        rawSpec.startsWith('./') || rawSpec.startsWith('../')
          ? resolvePosixRelative(modName, rawSpec)
          : rawSpec.replace(/^\/+/, '')

      if (!resolved.startsWith('__platform/')) continue
      if (resolved.startsWith(allowedPrefix)) {
        const slotFile = resolved.slice(allowedPrefix.length)
        if (/^[a-z0-9._-]+\.js$/i.test(slotFile)) {
          slotKeys.add(`e/${slotFile}`)
          continue
        }
      }
      forbidden.add(`${modName} -> ${rawSpec}`)
    }
  }

  return {
    slotKeys: Array.from(slotKeys).sort(),
    forbiddenPlatformImports: Array.from(forbidden).sort(),
  }
}

function resolveSpecifierForIntrospection(specifier: string, resolveFrom: string): string {
  const req = createRequire(join(resolve(resolveFrom), 'package.json'))
  try {
    return req.resolve(specifier)
  } catch {
    // ESM-only packages (e.g. `@inertiajs/react`) lack a `require` export condition;
    // locate package.json and resolve its `exports` / `module` / `main` entry manually.
    const pkgName = packageNameOfSpecifier(specifier)
    if (pkgName === undefined) {
      throw new Error(`Cannot resolve specifier "${specifier}" from "${resolveFrom}".`)
    }
    const pkgJsonPath = findPackageJson(resolveFrom, pkgName)
    if (pkgJsonPath === undefined) {
      throw new Error(`Package "${pkgName}" not found from "${resolveFrom}".`)
    }
    const pkgDir = dirname(pkgJsonPath)
    const subpath = specifier === pkgName ? '.' : `./${specifier.slice(pkgName.length + 1)}`
    const pkg = JSON.parse(readFileSyncUtf8(pkgJsonPath)) as {
      readonly exports?: unknown
      readonly module?: string
      readonly main?: string
    }
    const target = resolveExportTarget(pkg.exports, subpath) ?? (subpath === '.' ? (pkg.module ?? pkg.main) : undefined)
    if (typeof target !== 'string') {
      throw new Error(`Package "${pkgName}" does not export "${subpath}".`)
    }
    return resolve(pkgDir, target)
  }
}

function readFileSyncUtf8(filePath: string): string {
  // Synchronous read via createRequire-adjacent fs without top-level import bloat.
  const req = createRequire(import.meta.url)
  const fs = req('node:fs') as typeof import('node:fs')
  return fs.readFileSync(filePath, 'utf8')
}

function findPackageJson(startDir: string, pkgName: string): string | undefined {
  let cur = resolve(startDir)
  while (true) {
    const candidate = join(cur, 'node_modules', pkgName, 'package.json')
    if (existsSync(candidate)) return candidate
    // Also support resolving `@popcomputer/web` from inside its own repository root.
    const selfPkg = join(cur, 'package.json')
    if (existsSync(selfPkg)) {
      try {
        const parsed = JSON.parse(readFileSyncUtf8(selfPkg)) as { readonly name?: unknown }
        if (parsed.name === pkgName) return selfPkg
      } catch {
        // Ignore malformed package.json while walking up.
      }
    }
    const parent = dirname(cur)
    if (parent === cur) return undefined
    cur = parent
  }
}

function resolveExportTarget(exportsField: unknown, subpath: string): string | undefined {
  if (typeof exportsField === 'string') return subpath === '.' ? exportsField : undefined
  if (typeof exportsField !== 'object' || exportsField === null) return undefined
  const record = exportsField as Record<string, unknown>

  const pickCondition = (node: unknown): string | undefined => {
    if (typeof node === 'string') return node
    if (typeof node !== 'object' || node === null) return undefined
    const obj = node as Record<string, unknown>
    for (const key of ['workerd', 'worker', 'browser', 'import', 'module', 'default', 'require']) {
      const candidate = pickCondition(obj[key])
      if (candidate !== undefined) return candidate
    }
    return undefined
  }

  if (Object.hasOwn(record, subpath)) {
    return pickCondition(record[subpath])
  }
  if (subpath === '.' && !Object.keys(record).some((k) => k.startsWith('.'))) {
    return pickCondition(record)
  }
  return undefined
}

async function introspectExports(
  specifier: string,
  resolveFrom: string,
): Promise<{ readonly hasDefault: boolean; readonly named: ReadonlyArray<string> }> {
  const resolved = resolveSpecifierForIntrospection(specifier, resolveFrom)
  const mod = (await import(pathToFileURL(resolved).href)) as Record<string, unknown>
  const keys = new Set<string>()
  for (const k of Object.keys(mod)) {
    if (k !== 'default' && k !== '__esModule' && IDENT_RE.test(k)) {
      keys.add(k)
    }
  }
  const def = mod.default
  const hasDefault = 'default' in mod
  const pkg = packageNameOfSpecifier(specifier)
  if (
    pkg !== undefined &&
    CJS_EXPLICIT_EXPORT_FAMILIES.includes(pkg) &&
    def !== null &&
    def !== undefined &&
    (typeof def === 'object' || typeof def === 'function')
  ) {
    for (const k of Object.keys(def as Record<string, unknown>)) {
      if (k !== 'default' && k !== '__esModule' && IDENT_RE.test(k)) {
        keys.add(k)
      }
    }
  }
  return {
    hasDefault,
    named: Array.from(keys).sort(),
  }
}

/**
 * Introspects the exported symbol surface of every slot in `slots`.
 * Used by ABI compatibility tests to guarantee no export is removed or renamed
 * within a live ABI track (`popweb-1`).
 */
export async function snapshotRuntimeAbiExports(
  resolveFrom: string,
  slots: Readonly<Record<string, string>> = RUNTIME_ABI_SLOTS,
): Promise<Readonly<Record<string, { readonly default: boolean; readonly named: ReadonlyArray<string> }>>> {
  const out: Record<string, { readonly default: boolean; readonly named: ReadonlyArray<string> }> = {}
  for (const specifier of Object.keys(slots).sort()) {
    const info = await introspectExports(specifier, resolveFrom)
    out[specifier] = { default: info.hasDefault, named: info.named }
  }
  return out
}

function readPinnedPackageVersions(
  resolveFrom: string,
  families: ReadonlyArray<string>,
): Readonly<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const pkg of [...families].sort()) {
    const pkgPath = findPackageJson(resolveFrom, pkg)
    if (pkgPath === undefined) continue
    try {
      const parsed = JSON.parse(readFileSyncUtf8(pkgPath)) as { readonly version?: unknown }
      if (typeof parsed.version === 'string' && parsed.version.length > 0) {
        out[pkg] = parsed.version
      }
    } catch {
      // Skip unreadable package.json.
    }
  }
  return out
}

interface EsbuildModule {
  readonly build: (options: Record<string, unknown>) => Promise<unknown>
}

async function loadEsbuild(resolveFrom: string): Promise<EsbuildModule> {
  const req = createRequire(join(resolve(resolveFrom), 'package.json'))
  let esbuildPath: string
  try {
    esbuildPath = req.resolve('esbuild')
  } catch {
    const ownReq = createRequire(import.meta.url)
    esbuildPath = ownReq.resolve('esbuild')
  }
  const mod = (await import(pathToFileURL(esbuildPath).href)) as EsbuildModule & {
    readonly default?: EsbuildModule
  }
  return typeof mod.build === 'function' ? mod : mod.default!
}

/**
 * Pre-bundles the coherent, code-split ESM runtime slice (`popweb-1`) for
 * injection into Cloudflare Dynamic Workers via `LOADER.get()`.
 */
export async function buildRuntimeSlice(options: BuildRuntimeSliceOptions): Promise<BuildRuntimeSliceResult> {
  const abiVersion = options.abiVersion ?? RUNTIME_ABI_VERSION
  const slots = options.slots ?? RUNTIME_ABI_SLOTS
  const resolveRoot = resolve(options.resolveFrom)
  const outDir = resolve(options.outDir)
  const diskExt = options.diskExtension ?? '.js'
  const emitSourcemaps = options.sourcemap === true || options.sourceMapOutDir !== undefined

  const stagingDir = join(outDir, '.popweb-slice-staging')
  const entryDir = join(stagingDir, 'entries')
  const buildOutDir = join(stagingDir, 'built')

  await rm(outDir, { recursive: true, force: true })
  await mkdir(entryDir, { recursive: true })
  await mkdir(buildOutDir, { recursive: true })

  try {
    const entryPoints: Record<string, string> = {}
    const slotKeyMap: Record<string, string> = {}

    for (const [specifier, slotFile] of Object.entries(slots)) {
      const slotBase = slotFile.replace(/\.js$/, '')
      const shimPath = join(entryDir, `${slotBase}.mjs`)
      const pkg = packageNameOfSpecifier(specifier)
      const isCjs = pkg !== undefined && CJS_EXPLICIT_EXPORT_FAMILIES.includes(pkg)
      const info = await introspectExports(specifier, resolveRoot)

      if (isCjs) {
        const lines = [
          `import __def from ${JSON.stringify(specifier)};`,
          'export default __def;',
          ...info.named.map((name) => `export const ${name} = __def.${name};`),
        ]
        await writeFile(shimPath, `${lines.join('\n')}\n`, 'utf8')
      } else {
        const lines = [`export * from ${JSON.stringify(specifier)};`]
        if (info.hasDefault) {
          lines.push(`export { default } from ${JSON.stringify(specifier)};`)
        }
        await writeFile(shimPath, `${lines.join('\n')}\n`, 'utf8')
      }

      entryPoints[`e/${slotBase}`] = shimPath
      slotKeyMap[slotFile] = `e/${slotFile}`
    }

    // If resolving from inside `popcomputer-web` itself (local development), alias
    // `@popcomputer/web` and its subpaths cleanly via an esbuild plugin.
    const selfPkgPath = join(resolveRoot, 'package.json')
    let selfPopwebExports: Record<string, unknown> | undefined
    if (existsSync(selfPkgPath)) {
      try {
        const selfPkg = JSON.parse(readFileSyncUtf8(selfPkgPath)) as {
          readonly name?: unknown
          readonly exports?: Record<string, unknown>
        }
        if (selfPkg.name === '@popcomputer/web' && selfPkg.exports !== undefined) {
          selfPopwebExports = selfPkg.exports
        }
      } catch {
        // Ignore.
      }
    }

    const selfAliasPlugin =
      selfPopwebExports !== undefined
        ? {
            name: 'popweb-self-resolve',
            setup(build: {
              onResolve: (
                opts: { filter: RegExp },
                cb: (args: { path: string }) => { path: string } | undefined,
              ) => void
            }) {
              build.onResolve({ filter: /^@popcomputer\/web(?:\/.*)?$/ }, (args) => {
                const sub = args.path === '@popcomputer/web' ? '.' : `./${args.path.slice('@popcomputer/web/'.length)}`
                const target = resolveExportTarget(selfPopwebExports, sub)
                if (typeof target === 'string') {
                  return { path: resolve(resolveRoot, target) }
                }
                return undefined
              })
            },
          }
        : undefined

    const esbuild = await loadEsbuild(resolveRoot)
    await esbuild.build({
      entryPoints,
      outdir: buildOutDir,
      bundle: true,
      splitting: true,
      format: 'esm',
      platform: 'neutral',
      target: 'es2022',
      conditions: ['workerd', 'worker', 'browser', 'module', 'import', 'default'],
      mainFields: ['module', 'main'],
      nodePaths: [join(resolveRoot, 'node_modules')],
      absWorkingDir: resolveRoot,
      minify: true,
      treeShaking: true,
      sourcemap: emitSourcemaps,
      chunkNames: 'c/[name]-[hash]',
      external: [
        'cloudflare:*',
        'node:*',
        'async_hooks',
        'crypto',
        'buffer',
        'events',
        'stream',
        'util',
        'path',
        'url',
        'string_decoder',
        'diagnostics_channel',
      ],
      define: {
        'process.env.NODE_ENV': '"production"',
      },
      ...(selfAliasPlugin !== undefined ? { plugins: [selfAliasPlugin] } : {}),
      logLevel: 'warning',
    })

    // Collect emitted JS modules and optional source maps.
    const modules: Record<string, string> = {}
    const sourceMaps: Record<string, string> = {}

    async function walk(dir: string): Promise<void> {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
          await walk(full)
        } else if (entry.name.endsWith('.js')) {
          const rel = relative(buildOutDir, full).replace(/\\/g, '/')
          modules[rel] = await readFile(full, 'utf8')
        } else if (entry.name.endsWith('.js.map')) {
          const rel = relative(buildOutDir, full).replace(/\\/g, '/')
          sourceMaps[rel] = await readFile(full, 'utf8')
        }
      }
    }
    await walk(buildOutDir)

    const sortedKeys = Object.keys(modules).sort()
    const deps: Record<string, ReadonlyArray<string>> = {}
    const hashes: Record<string, string> = {}
    const revHasher = createHash('sha256')
    revHasher.update(`${abiVersion}\0`)

    let rawBytes = 0
    let combinedRaw = ''

    for (const relKey of sortedKeys) {
      const content = modules[relKey]!
      rawBytes += Buffer.byteLength(content, 'utf8')
      combinedRaw += content

      const fileHash = createHash('sha256').update(content, 'utf8').digest('hex')
      hashes[relKey] = fileHash
      revHasher.update(`${relKey}\0${fileHash}\n`)

      // Extract internal relative dependencies within the slice for O(1) reachable-chunk lookup.
      const directDeps = new Set<string>()
      for (const match of content.matchAll(REL_IMPORT_RE)) {
        const rawSpec = match[1]
        if (rawSpec === undefined || (!rawSpec.startsWith('./') && !rawSpec.startsWith('../'))) continue
        const target = resolvePosixRelative(relKey, rawSpec)
        if (Object.hasOwn(modules, target)) {
          directDeps.add(target)
        }
      }
      deps[relKey] = Array.from(directDeps).sort()

      // Write file to final output directory using requested diskExtension (`.js` or `.app.js`).
      const diskRel = diskExt === '.js' ? relKey : relKey.replace(/\.js$/, diskExt)
      const destPath = join(outDir, diskRel)
      await mkdir(dirname(destPath), { recursive: true })
      await writeFile(destPath, content, 'utf8')
    }

    const gzipBytes = gzipSync(combinedRaw).byteLength
    const rev = revHasher.digest('hex').slice(0, 12)
    const packageVersions = readPinnedPackageVersions(resolveRoot, RUNTIME_SINGLETON_FAMILIES)
    const popwebVersion = packageVersions['@popcomputer/web'] ?? 'unknown'

    const manifest: RuntimeSliceManifest = {
      abi: abiVersion,
      rev,
      builtAt: new Date().toISOString(),
      popwebVersion,
      packageVersions,
      slots: slotKeyMap,
      deps,
      hashes,
      stats: {
        fileCount: sortedKeys.length,
        rawBytes,
        gzipBytes,
      },
    }

    await writeFile(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

    if (options.sourceMapOutDir !== undefined && Object.keys(sourceMaps).length > 0) {
      const mapRoot = resolve(options.sourceMapOutDir)
      await mkdir(mapRoot, { recursive: true })
      for (const [mapRel, mapJson] of Object.entries(sourceMaps)) {
        const mapDest = join(mapRoot, `${mapRel}.gz`)
        await mkdir(dirname(mapDest), { recursive: true })
        await writeFile(mapDest, gzipSync(mapJson))
      }
    }

    return { manifest, modules, outDir }
  } finally {
    await rm(stagingDir, { recursive: true, force: true })
  }
}

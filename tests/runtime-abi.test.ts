import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  buildRuntimeSlice,
  computeReachableSliceFiles,
  inspectWorkspaceRuntimeImports,
  isRuntimeSingletonFamily,
  packageNameOfSpecifier,
  RUNTIME_ABI_SLOTS,
  RUNTIME_ABI_VERSION,
  RUNTIME_SINGLETON_FAMILIES,
  runtimeSlotForSpecifier,
  snapshotRuntimeAbiExports,
} from '../src/runtime-abi.js'

const POPWEB_ROOT = resolve(import.meta.dir, '..')

describe('@popcomputer/web/runtime-abi', () => {
  test('every slot filename is unique, valid, and belongs to a singleton family', () => {
    const seenFiles = new Set<string>()
    for (const [spec, slotFile] of Object.entries(RUNTIME_ABI_SLOTS)) {
      expect(slotFile).toMatch(/^[a-z0-9-]+\.js$/)
      expect(seenFiles.has(slotFile)).toBe(false)
      seenFiles.add(slotFile)
      expect(isRuntimeSingletonFamily(spec)).toBe(true)
      expect(runtimeSlotForSpecifier(spec)).toBe(slotFile)
    }
    expect(RUNTIME_ABI_VERSION).toBe('popweb-1')
    expect(RUNTIME_SINGLETON_FAMILIES).toContain('@popcomputer/web')
    expect(RUNTIME_SINGLETON_FAMILIES).toContain('effect')
    expect(RUNTIME_SINGLETON_FAMILIES).toContain('react')
  })

  test('packageNameOfSpecifier classifies bare, scoped, relative, and builtin imports', () => {
    expect(packageNameOfSpecifier('@popcomputer/web/effect')).toBe('@popcomputer/web')
    expect(packageNameOfSpecifier('@inertiajs/react')).toBe('@inertiajs/react')
    expect(packageNameOfSpecifier('drizzle-orm/sqlite-core')).toBe('drizzle-orm')
    expect(packageNameOfSpecifier('effect/Schema')).toBe('effect')
    expect(packageNameOfSpecifier('react/jsx-runtime')).toBe('react')
    expect(packageNameOfSpecifier('./local')).toBeUndefined()
    expect(packageNameOfSpecifier('../parent')).toBeUndefined()
    expect(packageNameOfSpecifier('node:crypto')).toBeUndefined()
    expect(packageNameOfSpecifier('cloudflare:workers')).toBeUndefined()
  })

  test('computeReachableSliceFiles performs closed BFS over static deps', () => {
    const deps = {
      'e/popweb.js': ['c/shared.js'],
      'e/better-auth.js': ['c/auth.js', 'c/shared.js'],
      'c/shared.js': ['c/core.js'],
      'c/auth.js': ['c/crypto.js'],
      'c/core.js': [],
      'c/crypto.js': [],
    }
    expect(computeReachableSliceFiles(['e/popweb.js'], deps)).toEqual(['c/core.js', 'c/shared.js', 'e/popweb.js'])
    expect(computeReachableSliceFiles(['e/better-auth.js'], deps)).toEqual([
      'c/auth.js',
      'c/core.js',
      'c/crypto.js',
      'c/shared.js',
      'e/better-auth.js',
    ])
  })

  test('inspectWorkspaceRuntimeImports separates valid ABI slot imports from forbidden __platform imports', () => {
    const result = inspectWorkspaceRuntimeImports(
      {
        'index.js': [
          `import { setupWeb } from './__platform/runtime/popweb-1/e/popweb.js'`,
          `import { Effect } from './__platform/runtime/popweb-1/e/effect.js'`,
        ].join('\n'),
        'assets/chunk.js': [
          `import { jsx } from '../__platform/runtime/popweb-1/e/react-jsx-runtime.js'`,
          `import { d1Over } from '../__platform/d1.app.js'`,
          `import x from '../__platform/runtime/popweb-1/c/chunk-secret.js'`,
        ].join('\n'),
      },
      'popweb-1',
    )

    expect(result.slotKeys).toEqual(['e/effect.js', 'e/popweb.js', 'e/react-jsx-runtime.js'])
    expect(result.forbiddenPlatformImports).toEqual([
      'assets/chunk.js -> ../__platform/d1.app.js',
      'assets/chunk.js -> ../__platform/runtime/popweb-1/c/chunk-secret.js',
    ])
  })

  test('snapshotRuntimeAbiExports verifies core @popcomputer/web Worker entry exports are present', async () => {
    const coreSlots = {
      '@popcomputer/web': 'popweb.js',
      '@popcomputer/web/effect': 'popweb-effect.js',
      '@popcomputer/web/schema': 'popweb-schema.js',
      '@popcomputer/web/auth': 'popweb-auth.js',
      '@popcomputer/web/paths': 'popweb-paths.js',
      '@popcomputer/web/endpoint': 'popweb-endpoint.js',
      '@popcomputer/web/drizzle': 'popweb-drizzle.js',
      '@popcomputer/web/cache': 'popweb-cache.js',
      '@popcomputer/web/env': 'popweb-env.js',
      react: 'react.js',
      'react/jsx-runtime': 'react-jsx-runtime.js',
    } as const

    const snap = await snapshotRuntimeAbiExports(POPWEB_ROOT, coreSlots)
    expect(snap['@popcomputer/web']?.named).toContain('setupWeb')
    expect(snap['@popcomputer/web/effect']?.named).toContain('action')
    expect(snap['@popcomputer/web/effect']?.named).toContain('dbQuery')
    expect(snap['@popcomputer/web/schema']?.named).toContain('requiredString')
    expect(snap['@popcomputer/web/auth']?.named).toContain('betterAuthRedirect')
    expect(snap['react']?.default).toBe(true)
    expect(snap['react']?.named).toContain('useState')
    expect(snap['react/jsx-runtime']?.named).toContain('Fragment')
    expect(snap['react/jsx-runtime']?.named).toContain('jsx')
    expect(snap['react/jsx-runtime']?.named).toContain('jsxs')
  })

  test('buildRuntimeSlice emits valid ESM shims with explicit CJS exports and manifest', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'popweb-slice-test-'))
    try {
      const subset = {
        '@popcomputer/web/paths': 'popweb-paths.js',
        '@popcomputer/web/env': 'popweb-env.js',
        react: 'react.js',
        'react/jsx-runtime': 'react-jsx-runtime.js',
      } as const
      const built = await buildRuntimeSlice({
        outDir,
        resolveFrom: POPWEB_ROOT,
        slots: subset,
        diskExtension: '.app.js',
      })

      expect(built.manifest.abi).toBe('popweb-1')
      expect(built.manifest.rev).toMatch(/^[0-9a-f]{12}$/)
      expect(built.manifest.packageVersions['@popcomputer/web']).toBeDefined()
      expect(built.manifest.packageVersions.react).toBeDefined()
      expect(built.manifest.stats.fileCount).toBeGreaterThanOrEqual(4)
      expect(built.manifest.stats.gzipBytes).toBeGreaterThan(0)

      // Disk files use `.app.js` for Wrangler Text bundling while logical keys use `.js`
      const jsxRuntimeDisk = readFileSync(join(outDir, 'e/react-jsx-runtime.app.js'), 'utf8')
      expect(jsxRuntimeDisk).toContain('Fragment')
      expect(jsxRuntimeDisk).toContain('jsx')
      expect(jsxRuntimeDisk).toContain('jsxs')

      const manifestDisk = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8'))
      expect(manifestDisk.rev).toBe(built.manifest.rev)
      expect(manifestDisk.slots['react-jsx-runtime.js']).toBe('e/react-jsx-runtime.js')
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})

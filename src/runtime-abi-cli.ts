#!/usr/bin/env node
/**
 * CLI (`popweb-build-runtime`) to pre-bundle a versioned `@popcomputer/web`
 * Dynamic Platform Runtime slice (`popweb-1`) for host Worker Loaders.
 */
import { resolve } from 'node:path'
import { buildRuntimeSlice, RUNTIME_ABI_VERSION } from './runtime-abi.js'

function parseArgs(argv: ReadonlyArray<string>): {
  readonly outDir: string
  readonly resolveFrom: string
  readonly sourceMapOutDir?: string
  readonly abiVersion: string
  readonly diskExtension: '.js' | '.app.js'
} {
  let outDir: string | undefined
  let resolveFrom = process.cwd()
  let sourceMapOutDir: string | undefined
  let abiVersion: string = RUNTIME_ABI_VERSION
  let diskExtension: '.js' | '.app.js' = '.js'

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    const next = argv[i + 1]
    if (arg === '--out' && next !== undefined) {
      outDir = next
      i += 1
    } else if (arg.startsWith('--out=')) {
      outDir = arg.slice('--out='.length)
    } else if (arg === '--from' && next !== undefined) {
      resolveFrom = next
      i += 1
    } else if (arg.startsWith('--from=')) {
      resolveFrom = arg.slice('--from='.length)
    } else if (arg === '--sourcemaps' && next !== undefined) {
      sourceMapOutDir = next
      i += 1
    } else if (arg.startsWith('--sourcemaps=')) {
      sourceMapOutDir = arg.slice('--sourcemaps='.length)
    } else if (arg === '--abi' && next !== undefined) {
      abiVersion = next
      i += 1
    } else if (arg.startsWith('--abi=')) {
      abiVersion = arg.slice('--abi='.length)
    } else if (arg === '--ext' && next !== undefined) {
      if (next !== '.js' && next !== '.app.js') {
        throw new Error(`Unsupported --ext "${next}". Expected ".js" or ".app.js".`)
      }
      diskExtension = next
      i += 1
    } else if (arg.startsWith('--ext=')) {
      const v = arg.slice('--ext='.length)
      if (v !== '.js' && v !== '.app.js') {
        throw new Error(`Unsupported --ext "${v}". Expected ".js" or ".app.js".`)
      }
      diskExtension = v
    }
  }

  if (outDir === undefined || outDir.trim() === '') {
    throw new Error(
      'Usage: popweb-build-runtime --out <dir> [--from <project-dir>] [--sourcemaps <dir>] [--abi popweb-1] [--ext .js|.app.js]',
    )
  }

  return {
    outDir: resolve(outDir),
    resolveFrom: resolve(resolveFrom),
    ...(sourceMapOutDir !== undefined ? { sourceMapOutDir: resolve(sourceMapOutDir) } : {}),
    abiVersion,
    diskExtension,
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const result = await buildRuntimeSlice({
    outDir: args.outDir,
    resolveFrom: args.resolveFrom,
    ...(args.sourceMapOutDir !== undefined ? { sourceMapOutDir: args.sourceMapOutDir } : {}),
    abiVersion: args.abiVersion,
    diskExtension: args.diskExtension,
  })
  const { manifest } = result
  const rawMiB = (manifest.stats.rawBytes / (1024 * 1024)).toFixed(2)
  const gzipKiB = (manifest.stats.gzipBytes / 1024).toFixed(1)
  console.log(
    `[popweb-build-runtime] Built ${manifest.abi}@${manifest.rev} (@popcomputer/web ${manifest.popwebVersion}): ` +
      `${manifest.stats.fileCount} files, ${rawMiB} MiB raw, ${gzipKiB} KiB gzip -> ${result.outDir}`,
  )
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})

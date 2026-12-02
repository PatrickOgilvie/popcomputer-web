/**
 * Type-check every test file.
 *
 * Bun strips types without checking them, so a test can compile in Bun and
 * still contradict the package's types, and agents copy patterns from tests.
 * Test files that augment `Register` (or declare a module/global) — and any
 * test file that imports one — are each checked in their own `tsc` program
 * with the sources alone so their augmentations stay isolated; every other
 * test file shares the unaugmented package types and is checked together in
 * one `tsc` batch.
 *
 * Run: bun tests/typecheck-tests.ts [test files...]
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'

const repoRoot = join(import.meta.dir, '..')
const configDir = join(import.meta.dir, '.typecheck')
const tsc = join(repoRoot, 'node_modules', '.bin', 'tsc')

const requested = process.argv.slice(2)

const files = requested.length > 0
  ? requested
  : (await Array.fromAsync(new Bun.Glob('tests/**/*.ts').scan({ cwd: repoRoot })))
      // Lint fixtures are source text for the lint rules, not programs.
      .filter((file) => !file.startsWith('tests/docs/') && !file.startsWith('tests/.') && !file.startsWith('tests/lint/fixtures/'))
      .sort()

/** Relative import specifiers (`from './...'`, `import './...'`, `import('./...')`) in a TypeScript file. */
function relativeImports(source: string): string[] {
  const found: string[] = []
  for (const match of source.matchAll(/(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g)) {
    const spec = match[1]
    if (spec !== undefined) found.push(spec)
  }
  return found
}

/** Resolve a relative import specifier from `fromFile` to a repo-relative `.ts` path if it exists. */
function resolveTsImport(fromFile: string, specifier: string): string | undefined {
  const base = resolve(repoRoot, dirname(fromFile), specifier.replace(/\.[cm]?[jt]sx?$/, ''))
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    if (existsSync(candidate)) return relative(repoRoot, candidate).replaceAll('\\', '/')
  }
  return undefined
}

/**
 * Partition test files into those needing their own `tsc` program (because
 * they, or a file they import, declare a module/global augmentation, or they
 * are non-module scripts) and those safe to check together in one batch.
 */
function partitionFiles(allFiles: ReadonlyArray<string>): { readonly shared: string[]; readonly isolated: string[] } {
  if (allFiles.length <= 1) return { shared: [], isolated: [...allFiles] }

  const sources = new Map<string, string>()
  const read = (file: string): string => {
    let text = sources.get(file)
    if (text === undefined) {
      text = readFileSync(join(repoRoot, file), 'utf8')
      sources.set(file, text)
    }
    return text
  }

  // Detect files that directly declare a module or global augmentation.
  const augmentedMemo = new Map<string, boolean>()
  const hasAugmentation = (file: string, visiting = new Set<string>()): boolean => {
    const cached = augmentedMemo.get(file)
    if (cached !== undefined) return cached
    if (visiting.has(file)) return false
    visiting.add(file)

    const text = read(file)
    let result = /\bdeclare\s+(?:module|global)\b/.test(text)
    if (!result) {
      for (const spec of relativeImports(text)) {
        const target = resolveTsImport(file, spec)
        if (target !== undefined && target.startsWith('tests/') && hasAugmentation(target, visiting)) {
          result = true
          break
        }
      }
    }
    augmentedMemo.set(file, result)
    return result
  }

  const shared: string[] = []
  const isolated: string[] = []

  for (const file of allFiles) {
    const text = read(file)
    const isModule = /\b(?:import|export)\b/.test(text)
    if (!isModule || hasAugmentation(file)) isolated.push(file)
    else shared.push(file)
  }

  return { shared, isolated }
}

interface CheckJob {
  readonly label: string
  readonly count: number
  readonly includes: ReadonlyArray<string>
  readonly configName: string
}

function runJob(job: CheckJob): Promise<{ readonly label: string; readonly count: number; readonly ok: boolean; readonly output: string }> {
  const config = join(configDir, `${job.configName}.json`)

  writeFileSync(config, JSON.stringify({
    extends: join(repoRoot, 'tsconfig.type-tests.json'),
    compilerOptions: { rootDir: repoRoot, typeRoots: [join(repoRoot, 'node_modules', '@types')] },
    include: [join(repoRoot, 'src', '**', '*'), ...job.includes.map((file) => join(repoRoot, file))],
    exclude: [],
  }))

  return new Promise((resolvePromise) => {
    const child = spawn(tsc, ['-p', config, '--pretty', 'false'], { cwd: repoRoot })
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    child.on('close', (code) => resolvePromise({ label: job.label, count: job.count, ok: code === 0, output: output.trim() }))
  })
}

rmSync(configDir, { recursive: true, force: true })
mkdirSync(configDir, { recursive: true })

const { shared, isolated } = partitionFiles(files)
const jobs: CheckJob[] = [
  ...(shared.length > 0 ? [{ label: `shared batch (${shared.length} files)`, count: shared.length, includes: shared, configName: '_shared_batch' }] : []),
  ...isolated.map((file) => ({ label: file, count: 1, includes: [file], configName: file.replaceAll('/', '_') })),
]

const width = Math.max(1, Math.min(jobs.length, availableParallelism() - 1))
const results: Array<{ readonly label: string; readonly count: number; readonly ok: boolean; readonly output: string }> = []
let next = 0

await Promise.all(
  Array.from({ length: width }, async () => {
    for (let job = jobs[next++]; job !== undefined; job = jobs[next++]) {
      results.push(await runJob(job))
    }
  })
)

rmSync(configDir, { recursive: true, force: true })

const failed = results.filter((result) => !result.ok)

for (const result of failed) {
  console.error(`\n${result.label}\n${result.output}`)
}

const passedFiles = results.filter((result) => result.ok).reduce((sum, result) => sum + result.count, 0)
const summary = shared.length > 0 ? ` (${shared.length} batched + ${isolated.length} isolated)` : ''
console.log(`${passedFiles}/${files.length} test files type-check${summary}.`)
process.exit(failed.length === 0 ? 0 : 1)

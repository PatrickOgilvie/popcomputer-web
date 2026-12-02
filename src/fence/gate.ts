/**
 * `popweb-fence gate`: parallel commit gate for applications built on
 * `@popcomputer/web`.
 *
 * Runs the checks `AGENTS.md` requires — `tsc --noEmit`, `oxlint`,
 * `popweb-fence debt --check`, and `bun test` sharded across worker
 * processes — concurrently, killing every running child as soon as any check
 * fails. Shards are packed with Longest Processing Time first using per-file
 * timings cached in the system's temporary directory, pass `--timeout` from
 * `bunfig.toml` (which `bun test` ignores when given explicit file paths),
 * and share a machine-wide slot pool so concurrent commits in separate
 * worktrees do not starve `workerd`.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { availableParallelism, hostname, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { debtCommand } from './debt.js'

/** Test file names Bun discovers by default (`*.test.*`, `*.spec.*`, `*_test.*`, `*_spec.*`). */
const TEST_FILE = /(?:^|\/)(?:[^/]+\.(?:test|spec)|[^/]+_(?:test|spec))\.[cm]?[jt]sx?$/
const WALK_IGNORED = new Set(['node_modules', 'dist', '.git', '.wrangler', '.repos'])
const FOREIGN_SLOT_MILLIS = 30 * 60 * 1000
const SLOT_POLL_MILLIS = 150

export interface BunfigTestConfig {
  readonly timeout?: number
  readonly root?: string
  readonly pathIgnorePatterns?: ReadonlyArray<string>
}

export interface GateOptions {
  /** Application root directory. Default `process.cwd()`. */
  readonly cwd?: string
  /** Directory shared across runs on this machine for test worker slots. */
  readonly slots?: string
  /** File storing per-test-file duration weights between runs. */
  readonly timingsPath?: string
  /** Environment passed to child processes. Default `process.env`. */
  readonly env?: NodeJS.ProcessEnv
  /** Override test runner command (`bun` by default), for tests. */
  readonly bunBin?: string
  /** Override static check commands, for tests. */
  readonly commands?: {
    readonly tsc?: ReadonlyArray<string>
    readonly oxlint?: ReadonlyArray<string>
    readonly debt?: () => { readonly stdout: string; readonly stderr: string; readonly exitCode: number }
  }
}

export interface GateAnswer {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

/**
 * Read `[test]` settings (`timeout`, `root`, `pathIgnorePatterns`) from
 * `bunfig.toml` text. Only the `[test]` table is inspected so keys of the
 * same name in other sections are ignored.
 */
export function parseBunfigTest(source: string): BunfigTestConfig {
  let inTest = false
  let timeout: number | undefined
  let root: string | undefined
  let pathIgnorePatterns: Array<string> | undefined

  for (const raw of source.split('\n')) {
    const line = stripTomlComment(raw).trim()
    if (line === '') continue
    const section = /^\[([^\]]+)\]$/.exec(line)
    if (section !== null) {
      inTest = section[1]?.trim() === 'test'
      continue
    }
    if (!inTest) continue

    const eq = line.indexOf('=')
    if (eq === -1) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim()

    if (key === 'timeout') {
      const parsed = Number(value.replaceAll('_', ''))
      if (Number.isFinite(parsed) && parsed > 0) timeout = Math.round(parsed)
    } else if (key === 'root') {
      const unquoted = parseTomlString(value)
      if (unquoted !== undefined) root = unquoted
    } else if (key === 'pathIgnorePatterns') {
      const list = parseTomlStringArray(value)
      if (list !== undefined) pathIgnorePatterns = list
    }
  }

  return {
    ...(timeout === undefined ? {} : { timeout }),
    ...(root === undefined ? {} : { root }),
    ...(pathIgnorePatterns === undefined ? {} : { pathIgnorePatterns }),
  }
}

function stripTomlComment(line: string): string {
  let quote: string | undefined
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (quote !== undefined) {
      if (ch === '\\' && quote === '"') {
        i += 1
        continue
      }
      if (ch === quote) quote = undefined
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '#') return line.slice(0, i)
  }
  return line
}

function parseTomlString(value: string): string | undefined {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value)
      return typeof parsed === 'string' ? parsed : undefined
    } catch {
      return undefined
    }
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1)
  }
  return undefined
}

function parseTomlStringArray(value: string): Array<string> | undefined {
  if (!value.startsWith('[') || !value.endsWith(']')) return undefined
  const inner = value.slice(1, -1).trim()
  if (inner === '') return []
  const items: Array<string> = []
  let current = ''
  let quote: string | undefined
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i] ?? ''
    if (quote !== undefined) {
      current += ch
      if (ch === '\\' && quote === '"' && i + 1 < inner.length) {
        current += inner[i + 1] ?? ''
        i += 1
      } else if (ch === quote) {
        quote = undefined
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === ',') {
      const parsed = parseTomlString(current.trim())
      if (parsed === undefined) return undefined
      items.push(parsed)
      current = ''
    } else {
      current += ch
    }
  }
  if (current.trim() !== '') {
    const parsed = parseTomlString(current.trim())
    if (parsed === undefined) return undefined
    items.push(parsed)
  }
  return items
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replaceAll('\\', '/')
    .replace(/[.+^${}()|[\]]/g, '\\$&')
    .replaceAll('**/', '(?:.+/)?')
    .replaceAll('**', '.*')
    .replaceAll('*', '[^/]*')
    .replaceAll('?', '[^/]')
  return new RegExp(`^${escaped}$`)
}

/** Discover every test file in `cwd`, respecting git ignore rules and `bunfig.toml`'s `[test]` section. */
export function discoverTestFiles(cwd: string, config: BunfigTestConfig = {}): Array<string> {
  const rootPrefix = config.root === undefined || config.root === '' || config.root === '.'
    ? undefined
    : config.root.replace(/^\.\//, '').replace(/\/+$/, '')
  const ignoreMatchers = (config.pathIgnorePatterns ?? []).map(globToRegex)
  const accepts = (rel: string): boolean => {
    const normalized = rel.replaceAll('\\', '/')
    if (normalized.split('/').some((segment) => segment.startsWith('.'))) return false
    if (!TEST_FILE.test(normalized)) return false
    if (rootPrefix !== undefined && normalized !== rootPrefix && !normalized.startsWith(`${rootPrefix}/`)) return false
    if (ignoreMatchers.some((re) => re.test(normalized))) return false
    return true
  }

  const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  if (listed.status === 0 && typeof listed.stdout === 'string') {
    return listed.stdout
      .split('\0')
      .filter((entry) => entry !== '' && accepts(entry) && existsSync(join(cwd, entry)))
      .sort()
  }

  const found: Array<string> = []
  const start = rootPrefix === undefined ? cwd : join(cwd, rootPrefix)
  if (!existsSync(start)) return found

  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      if (WALK_IGNORED.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile()) {
        const rel = relative(cwd, full).replaceAll('\\', '/')
        if (accepts(rel)) found.push(rel)
      }
    }
  }
  walk(start)
  return found.sort()
}

/** Weight (in ms-like units) used for LPT shard packing. */
function weightOf(cwd: string, file: string, recorded: Readonly<Record<string, number>>): number {
  const measured = recorded[file]
  if (measured !== undefined && Number.isFinite(measured) && measured >= 0) return Math.max(20, measured)
  let size = 1_000
  try {
    size = statSync(join(cwd, file)).size
  } catch {
    // Missing or unreadable: keep default weight.
  }
  // Top-level integration suites under `test/` or `tests/` typically run Miniflare/D1 and weigh much more per byte than pure unit tests.
  const topIntegration = /^(?:test|tests)\/[^/]+$/.test(file)
  return topIntegration ? Math.max(200, Math.round(size * 0.35)) : Math.max(20, Math.round(size * 0.02))
}

/** Pack test files across `workerCount` shards using Longest Processing Time first. */
export function shardTestFiles(
  files: ReadonlyArray<string>,
  workerCount: number,
  recorded: Readonly<Record<string, number>> = {},
  cwd = process.cwd()
): Array<Array<string>> {
  const count = Math.max(1, Math.min(workerCount, files.length))
  const shards: Array<{ files: Array<string>; load: number }> = Array.from({ length: count }, () => ({ files: [], load: 0 }))
  const weighted = files
    .map((file) => ({ file, weight: weightOf(cwd, file, recorded) }))
    .sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file))

  for (const item of weighted) {
    let lightest = shards[0]
    if (lightest === undefined) break
    for (const shard of shards) {
      if (shard.load < lightest.load) lightest = shard
    }
    lightest.files.push(item.file)
    lightest.load += item.weight
  }
  return shards.map((shard) => shard.files).filter((list) => list.length > 0)
}

/** Parse pass/fail/expect totals printed by `bun test`. */
export function parseTestCounts(output: string): { readonly pass: number; readonly fail: number; readonly expects: number } {
  let pass = 0
  let fail = 0
  let expects = 0
  for (const match of output.matchAll(/^\s*(\d+)\s+pass$/gm)) pass += Number(match[1])
  for (const match of output.matchAll(/^\s*(\d+)\s+fail$/gm)) fail += Number(match[1])
  for (const match of output.matchAll(/^\s*(\d+)\s+expect\(\)\s+calls$/gm)) expects += Number(match[1])
  return { pass, fail, expects }
}

/** Sum per-test `[12.34ms]` durations under each file header in `bun test` output. */
export function parseTestFileTimings(output: string, knownFiles: ReadonlySet<string>): Record<string, number> {
  const totals: Record<string, number> = {}
  let currentFile: string | undefined
  for (const line of output.split('\n')) {
    const trimmed = line.trim()
    const fileMatch = /^(\S+\.(?:test|spec)\.[cm]?[jt]sx?|\S+_(?:test|spec)\.[cm]?[jt]sx?):$/.exec(trimmed)
    if (fileMatch !== null) {
      const candidate = fileMatch[1]?.replace(/^\.\//, '')
      currentFile = candidate !== undefined && knownFiles.has(candidate) ? candidate : undefined
      if (currentFile !== undefined && totals[currentFile] === undefined) totals[currentFile] = 0
      continue
    }
    if (currentFile === undefined) continue
    const timeMatch = /\[(\d+(?:\.\d+)?)ms\]$/.exec(trimmed)
    if (timeMatch !== null) {
      totals[currentFile] = (totals[currentFile] ?? 0) + Number(timeMatch[1])
    }
  }
  return totals
}

function readTimings(path: string): Record<string, number> {
  try {
    if (!existsSync(path)) return {}
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [file, ms] of Object.entries(parsed)) {
      if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) out[file] = ms
    }
    return out
  } catch {
    return {}
  }
}

function writeTimings(path: string, timings: Record<string, number>): void {
  try {
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(timings, null, 2))
    renameSync(tmp, path)
  } catch {
    // Timing cache is best-effort; never fail the gate if tmpdir is unwritable.
  }
}

/** Whether a process on this host is still running. */
function isPidRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
  }
}

interface SlotPool {
  readonly acquire: (isAborted: () => boolean) => Promise<(() => void) | undefined>
  readonly releaseAll: () => void
}

/**
 * Machine-wide lock-file slot pool so concurrent commit gates across worktrees
 * share the machine's test workers rather than oversubscribing `workerd`.
 */
function createSlotPool(directory: string, count: number): SlotPool {
  const host = hostname()
  const held = new Map<string, string>()
  let nonce = 0

  try {
    mkdirSync(directory, { recursive: true })
  } catch {
    return {
      acquire: async () => () => undefined,
      releaseAll: () => undefined,
    }
  }

  const isStale = (path: string): boolean => {
    let holder: string
    try {
      holder = readFileSync(path, 'utf8')
    } catch {
      return true
    }
    const [pid, from] = holder.split(' ')
    if (from === host) return !isPidRunning(Number(pid))
    try {
      return Date.now() - lstatSync(path).mtimeMs > FOREIGN_SLOT_MILLIS
    } catch {
      return true
    }
  }

  const release = (path: string, mine: string) => {
    held.delete(path)
    try {
      if (readFileSync(path, 'utf8') === mine) rmSync(path, { force: true })
    } catch {
      // Already gone.
    }
  }

  const tryTake = (): (() => void) | undefined => {
    for (let slot = 0; slot < count; slot += 1) {
      const path = join(directory, String(slot))
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const mine = `${process.pid} ${host} ${nonce++}`
        try {
          writeFileSync(path, mine, { flag: 'wx' })
          held.set(path, mine)
          return () => release(path, mine)
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
          if (!isStale(path)) break
          rmSync(path, { force: true })
        }
      }
    }
    return undefined
  }

  return {
    acquire: async (isAborted) => {
      for (;;) {
        if (isAborted()) return undefined
        const releaseSlot = tryTake()
        if (releaseSlot !== undefined) return releaseSlot
        await new Promise((resolvePromise) => setTimeout(resolvePromise, SLOT_POLL_MILLIS))
      }
    },
    releaseAll: () => {
      for (const [path, mine] of [...held]) release(path, mine)
    },
  }
}

/** Resolve a binary from the nearest `node_modules/.bin` walking up from `cwd`, falling back to `PATH`. */
function resolveBin(cwd: string, name: string): string {
  let dir = resolve(cwd)
  for (let depth = 0; depth < 16; depth += 1) {
    const candidate = join(dir, 'node_modules', '.bin', name)
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return name
}

interface StepResult {
  readonly label: string
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
  readonly ms: number
  readonly aborted: boolean
}

function killChild(child: ChildProcess): void {
  if (child.pid === undefined) return
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, 'SIGTERM')
      return
    } catch {
      // Fall back to direct kill if process group no longer exists.
    }
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // Already exited.
  }
}

function parseGateArgs(argv: ReadonlyArray<string>, env: NodeJS.ProcessEnv):
  | { readonly kind: 'help' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'run'; readonly testsOnly: boolean; readonly workers: number } {
  let testsOnly = false
  let requested: number | undefined

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? ''
    if (arg === '--help' || arg === '-h') return { kind: 'help' }
    if (arg === '--tests-only') {
      testsOnly = true
      continue
    }
    if (arg === '--workers' || arg.startsWith('--workers=')) {
      const raw = arg === '--workers' ? argv[++i] : arg.slice('--workers='.length)
      const parsed = Number(raw)
      if (!Number.isInteger(parsed) || parsed < 1) {
        return { kind: 'error', message: `Invalid --workers value: ${raw ?? '(missing)'}. Pass a positive integer.` }
      }
      requested = parsed
      continue
    }
    return { kind: 'error', message: `Unknown option for popweb-fence gate: ${arg}` }
  }

  const envWorkers = Number(env.POPWEB_WORKERS ?? env.TEST_WORKERS)
  const defaultWorkers = Math.min(6, Math.max(2, Math.floor(availableParallelism() / 2)))
  const workers = requested ?? (Number.isInteger(envWorkers) && envWorkers > 0 ? envWorkers : defaultWorkers)
  return { kind: 'run', testsOnly, workers }
}

const USAGE = 'Usage: popweb-fence gate [--workers <n>] [--tests-only]\n'

/**
 * Run the parallel commit gate in `options.cwd` (default `process.cwd()`).
 * Returns captured stdout/stderr and the process exit code (0 on pass, 1 on failure).
 */
export async function gateCommand(argv: ReadonlyArray<string>, options: GateOptions = {}): Promise<GateAnswer> {
  const cwd = resolve(options.cwd ?? process.cwd())
  const env = options.env ?? process.env
  const parsed = parseGateArgs(argv, env)

  if (parsed.kind === 'help') return { stdout: USAGE, stderr: '', exitCode: 0 }
  if (parsed.kind === 'error') return { stdout: '', stderr: `${parsed.message}\n${USAGE}`, exitCode: 1 }

  const started = performance.now()
  const bunfigPath = join(cwd, 'bunfig.toml')
  const bunfig = existsSync(bunfigPath) ? parseBunfigTest(readFileSync(bunfigPath, 'utf8')) : {}
  const timingsPath =
    options.timingsPath ??
    join(tmpdir(), `popweb-gate-timings-${createHash('sha256').update(cwd).digest('hex').slice(0, 12)}.json`)
  const slotsDir = options.slots ?? join(tmpdir(), 'popweb-gate.slots')

  const files = discoverTestFiles(cwd, bunfig)
  const knownFiles = new Set(files)
  const recorded = readTimings(timingsPath)
  const shards = files.length === 0 ? [[]] : shardTestFiles(files, parsed.workers, recorded, cwd)
  const slots = createSlotPool(slotsDir, parsed.workers)
  const active = new Set<ChildProcess>()
  let aborted = false

  const killAll = () => {
    if (aborted) return
    aborted = true
    for (const child of active) killChild(child)
  }

  const onSignal = (signal: NodeJS.Signals) => {
    killAll()
    slots.releaseAll()
    process.exit(signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 129)
  }
  const signals: ReadonlyArray<NodeJS.Signals> = ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const sig of signals) process.on(sig, onSignal)

  const spawnStep = (label: string, cmd: ReadonlyArray<string>): Promise<StepResult> => {
    const [bin, ...args] = cmd
    if (bin === undefined) return Promise.resolve({ label, exitCode: 1, stdout: '', stderr: 'Missing command', ms: 0, aborted: false })
    if (aborted) return Promise.resolve({ label, exitCode: 1, stdout: '', stderr: '', ms: 0, aborted: true })

    const stepStart = performance.now()
    return new Promise((resolvePromise) => {
      let stdout = ''
      let stderr = ''
      let settled = false
      const child = spawn(bin, [...args], {
        cwd,
        env,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      active.add(child)

      const finish = (exitCode: number) => {
        if (settled) return
        settled = true
        active.delete(child)
        const wasAborted = aborted
        if (exitCode !== 0 && !aborted) killAll()
        resolvePromise({ label, exitCode, stdout, stderr, ms: performance.now() - stepStart, aborted: wasAborted })
      }

      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })
      child.on('error', (error) => {
        stderr += error.message
        finish(1)
      })
      child.on('close', (code) => {
        finish(code ?? 1)
      })
    })
  }

  try {
    const tscCmd = options.commands?.tsc ?? [resolveBin(cwd, 'tsc'), '--noEmit']
    const oxlintCmd = options.commands?.oxlint ?? [resolveBin(cwd, 'oxlint')]
    const bunBin = options.bunBin ?? 'bun'
    const timeoutArgs = bunfig.timeout === undefined ? [] : [`--timeout=${bunfig.timeout}`]

    const staticPromises: Array<Promise<StepResult>> = parsed.testsOnly
      ? []
      : [spawnStep('tsc', tscCmd), spawnStep('oxlint', oxlintCmd)]

    const shardPromises = shards.map(async (shard, index): Promise<StepResult> => {
      const label = `tests[${index + 1}/${shards.length}]`
      const releaseSlot = await slots.acquire(() => aborted)
      if (releaseSlot === undefined) {
        return { label, exitCode: 1, stdout: '', stderr: '', ms: 0, aborted: true }
      }
      try {
        return await spawnStep(label, [bunBin, 'test', ...timeoutArgs, ...shard])
      } finally {
        releaseSlot()
      }
    })

    // Run `debt --check` after launching child processes so it overlaps with their startup.
    let debtResult: StepResult | undefined
    if (!parsed.testsOnly) {
      const debtStart = performance.now()
      const debt = options.commands?.debt ? options.commands.debt() : debtCommand(['--check'], cwd)
      debtResult = {
        label: 'debt',
        exitCode: debt.exitCode,
        stdout: debt.stdout,
        stderr: debt.stderr,
        ms: performance.now() - debtStart,
        aborted: false,
      }
      if (debt.exitCode !== 0) killAll()
    }

    const staticResults = await Promise.all(staticPromises)
    if (debtResult !== undefined) staticResults.push(debtResult)
    const shardResults = await Promise.all(shardPromises)

    const allResults = [...staticResults, ...shardResults]
    const failed = allResults.filter((result) => result.exitCode !== 0)

    if (failed.length > 0) {
      const realFailures = failed.filter((result) => !result.aborted)
      const primary = (realFailures.length > 0 ? realFailures : failed).sort((a, b) => a.ms - b.ms)[0]
      const lines: Array<string> = []
      if (primary !== undefined) {
        lines.push(`Commit gate failed in ${primary.label} (${(primary.ms / 1000).toFixed(2)}s):`)
        if (primary.stdout.trim()) lines.push(primary.stdout.trimEnd())
        if (primary.stderr.trim()) lines.push(primary.stderr.trimEnd())
      }
      return { stdout: '', stderr: `${lines.join('\n')}\n`, exitCode: 1 }
    }

    let totalPass = 0
    let totalFail = 0
    let totalExpects = 0
    let fastestShardMs = Number.POSITIVE_INFINITY
    let slowestShardMs = 0
    const updatedTimings: Record<string, number> = { ...recorded }

    for (const res of shardResults) {
      const combined = `${res.stdout}\n${res.stderr}`
      const counts = parseTestCounts(combined)
      totalPass += counts.pass
      totalFail += counts.fail
      totalExpects += counts.expects
      if (res.ms < fastestShardMs) fastestShardMs = res.ms
      if (res.ms > slowestShardMs) slowestShardMs = res.ms
      for (const [file, ms] of Object.entries(parseTestFileTimings(combined, knownFiles))) {
        const prev = updatedTimings[file]
        updatedTimings[file] = prev === undefined ? Math.round(ms) : Math.round(prev * 0.4 + ms * 0.6)
      }
    }
    if (files.length > 0) writeTimings(timingsPath, updatedTimings)

    const elapsedSec = ((performance.now() - started) / 1000).toFixed(2)
    const outLines: Array<string> = []
    if (!parsed.testsOnly) {
      const summary = staticResults.map((result) => `${result.label} ${(result.ms / 1000).toFixed(1)}s`).join(', ')
      outLines.push(`Checks passed (${summary})`)
    }
    const range =
      shardResults.length > 1
        ? `${(fastestShardMs / 1000).toFixed(1)}s-${(slowestShardMs / 1000).toFixed(1)}s`
        : `${(slowestShardMs / 1000).toFixed(1)}s`
    const fileCount = files.length > 0 ? files.length : 0
    outLines.push(
      `Tests passed: ${totalPass} pass, ${totalFail} fail, ${totalExpects} expect() calls across ${fileCount} files (${shards.length} shards, ${range}) in ${elapsedSec}s`
    )
    return { stdout: `${outLines.join('\n')}\n`, stderr: '', exitCode: 0 }
  } finally {
    slots.releaseAll()
    for (const sig of signals) process.off(sig, onSignal)
  }
}

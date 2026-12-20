/**
 * Oxlint per-file burndown ratchet baseline generator & verifier.
 *
 * Runs `oxlint --format json` with `POPWEB_LINT_BASELINE=off` so every ratcheted rule reports
 * its true count per file, compares against the existing baseline JSON, refuses any increase
 * unless `--allow-increase` is passed, and fails `--check` if any file's count either grew
 * or dropped without lowering the baseline.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  compareRatchetBaseline,
  writeRatchetBaseline,
  type RatchetBaseline,
  type RatchetComparison,
} from '../lint/ratchet.js'

export interface RatchetRunOptions {
  readonly cwd: string
  readonly baselineFile: string
  /** Rule prefixes to include in the ratchet (default: `['anti-slop/', 'test-slop/', 'effect-strict/', 'ui-craft/']`). */
  readonly rulePrefixes?: ReadonlyArray<string>
  /** Path to oxlint config file, if not default. */
  readonly config?: string
  /** Paths/globs passed to oxlint. Default: current directory. */
  readonly targets?: ReadonlyArray<string>
  /** Check-only mode (fails on growth OR stale counts that dropped). */
  readonly check?: boolean
  /** Allow the baseline to rise (used when first adopting a rule or by explicit owner sign-off). */
  readonly allowIncrease?: boolean
  /** Env var disabled during counting. Default `POPWEB_LINT_BASELINE`. */
  readonly envDisableVar?: string
  /** Command hint printed in check failure messages. */
  readonly updateCommand?: string
}

export interface RatchetRunResult {
  readonly ok: boolean
  readonly comparison: RatchetComparison
  readonly output: string
}

const DEFAULT_PREFIXES = ['anti-slop/', 'test-slop/', 'effect-strict/', 'ui-craft/']

function findOxlintBin(cwd: string): string {
  const local = join(cwd, 'node_modules', '.bin', 'oxlint')
  return existsSync(local) ? local : 'oxlint'
}

function normalizeRuleCode(code: string): string {
  // Oxlint JSON formats JS plugin codes like `anti-slop(no-runtime-typeof)` -> `anti-slop/no-runtime-typeof`.
  const match = /^([^(]+)\(([^)]+)\)$/.exec(code)
  return match !== null ? `${match[1]}/${match[2]}` : code
}

function normalizeFile(cwd: string, filename: string): string {
  const rel = isAbsolute(filename) ? relative(cwd, filename) : filename
  return rel.split(sep).join('/').replace(/^\.\//, '')
}

function readExistingBaseline(path: string): RatchetBaseline {
  if (!existsSync(path)) return {}
  // SAFETY: JSON baseline file holds `{ [rule]: { [file]: number } }`.
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: Record<string, Record<string, number>> = {}
  for (const [rule, files] of Object.entries(raw)) {
    if (typeof files !== 'object' || files === null || Array.isArray(files)) continue
    const map: Record<string, number> = {}
    for (const [file, count] of Object.entries(files)) {
      if (typeof count === 'number' && Number.isFinite(count) && count > 0) map[file] = Math.floor(count)
    }
    out[rule] = map
  }
  return out
}

export function runLintRatchet(options: RatchetRunOptions): RatchetRunResult {
  const prefixes = options.rulePrefixes ?? DEFAULT_PREFIXES
  const envDisableVar = options.envDisableVar ?? 'POPWEB_LINT_BASELINE'
  const baselinePath = isAbsolute(options.baselineFile)
    ? options.baselineFile
    : resolve(options.cwd, options.baselineFile)
  const oxlintBin = findOxlintBin(options.cwd)

  const args = ['--format', 'json']
  if (options.config !== undefined) args.push('--config', options.config)
  if (options.targets !== undefined && options.targets.length > 0) args.push(...options.targets)

  const run = spawnSync(oxlintBin, args, {
    cwd: options.cwd,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, [envDisableVar]: 'off' },
  })

  const stdout = run.stdout.trim()
  if (stdout === '') {
    const err = run.stderr.trim() || `oxlint exited with status ${String(run.status)} and produced no JSON output.`
    return {
      ok: false,
      comparison: { grew: [], shrank: [], next: {}, previousTotal: 0, currentTotal: 0 },
      output: err,
    }
  }

  let parsed: { diagnostics?: ReadonlyArray<{ code?: string; filename?: string; severity?: string }> }
  try {
    // SAFETY: oxlint `--format json` emits `{ diagnostics: [...] }`.
    parsed = JSON.parse(stdout) as typeof parsed
  } catch (error) {
    return {
      ok: false,
      comparison: { grew: [], shrank: [], next: {}, previousTotal: 0, currentTotal: 0 },
      output: `Failed to parse oxlint JSON output: ${error instanceof Error ? error.message : String(error)}\n${run.stderr}`,
    }
  }

  const current: Record<string, Record<string, number>> = {}
  for (const diag of parsed.diagnostics ?? []) {
    if (typeof diag.code !== 'string' || typeof diag.filename !== 'string') continue
    const rule = normalizeRuleCode(diag.code)
    if (!prefixes.some((prefix) => rule.startsWith(prefix))) continue
    const file = normalizeFile(options.cwd, diag.filename)
    const files = current[rule] ?? {}
    files[file] = (files[file] ?? 0) + 1
    current[rule] = files
  }

  const previous = readExistingBaseline(baselinePath)
  const comparison = compareRatchetBaseline(previous, current)
  const lines: string[] = []

  if (comparison.grew.length > 0 && options.allowIncrease !== true) {
    lines.push(`Lint ratchet grew (${comparison.grew.length} entries increased):`)
    for (const entry of comparison.grew.slice(0, 40)) {
      lines.push(`  [${entry.rule}] ${entry.file}: ${entry.previous} -> ${entry.current}`)
    }
    if (comparison.grew.length > 40) lines.push(`  ... and ${comparison.grew.length - 40} more`)
    return { ok: false, comparison, output: lines.join('\n') }
  }

  if (options.check === true) {
    if (comparison.shrank.length > 0) {
      const cmd = options.updateCommand ?? 'bun run lint:ratchet'
      lines.push(`Lint debt shrank in ${comparison.shrank.length} entries. Lower the baseline with \`${cmd}\`:`)
      for (const entry of comparison.shrank.slice(0, 30)) {
        lines.push(`  [${entry.rule}] ${entry.file}: ${entry.previous} -> ${entry.current}`)
      }
      if (comparison.shrank.length > 30) lines.push(`  ... and ${comparison.shrank.length - 30} more`)
      return { ok: false, comparison, output: lines.join('\n') }
    }
    return {
      ok: true,
      comparison,
      output: `lint-ratchet: OK (${Object.keys(comparison.next).length} rules, ${comparison.currentTotal} total ratcheted items)`,
    }
  }

  writeRatchetBaseline(baselinePath, comparison.next)
  return {
    ok: true,
    comparison,
    output: `lint-ratchet: wrote ${options.baselineFile} (${comparison.previousTotal} -> ${comparison.currentTotal} total items across ${Object.keys(comparison.next).length} rules)`,
  }
}

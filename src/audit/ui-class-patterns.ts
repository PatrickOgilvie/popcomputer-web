/**
 * Repeated Tailwind utility cluster ratchet.
 *
 * Adapted from Maple's `scripts/ui-class-patterns.ts`:
 * Finds any normalized Tailwind utility cluster (tokens sorted so order cannot hide copies)
 * repeated across `>= minFiles` page/feature files outside kit directories (3+ utilities, or
 * 2+ typography utilities), and enforces a shrinking JSON baseline so repeated UI migrates
 * into shared kit components.
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

export interface ClassPatternSource {
  readonly dir: string
  readonly exempt?: RegExp
}

export interface ClassPatternOptions {
  readonly root: string
  readonly sources: ReadonlyArray<ClassPatternSource>
  readonly baselineFile: string
  readonly minFiles?: number
  readonly check?: boolean
  readonly allowIncrease?: boolean
  readonly updateCommand?: string
}

export interface ClassPatternDelta {
  readonly pattern: string
  readonly previous: number
  readonly current: number
  readonly files: ReadonlyArray<string>
}

export interface ClassPatternResult {
  readonly ok: boolean
  readonly patternCount: number
  readonly previousPatternCount: number
  readonly totalUses: number
  readonly previousTotalUses: number
  readonly grew: ReadonlyArray<ClassPatternDelta>
  readonly shrank: ReadonlyArray<ClassPatternDelta>
  readonly output: string
}

const UTILITY =
  /^(?:[a-z0-9-]+:)*-?(?:flex|inline-flex|grid|block|inline|hidden|contents|items|justify|self|place|content|gap|space|p[xytrbl]?|m[xytrbl]?|w|h|size|min|max|text|font|leading|tracking|truncate|uppercase|lowercase|capitalize|tabular|italic|underline|whitespace|break|line|bg|border|rounded|shadow|ring|outline|opacity|overflow|relative|absolute|fixed|sticky|inset|top|left|right|bottom|z|shrink|grow|basis|order|col|row|divide|cursor|select|pointer|transition|duration|ease|animate|object|aspect|fill|stroke|sr|group|peer|antialiased|wrap|list|decoration|scroll|snap|touch|will|transform|translate|rotate|scale|origin|backdrop|blur|filter|isolate|mix|table)(?:-|$)/
const TYPE_UTILITY = /^(?:text|font|leading|tracking|truncate|uppercase|tabular|italic)/

function* walkSourceFiles(dir: string, isExempt: (relPath: string) => boolean, baseDir = dir): Generator<string> {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      yield* walkSourceFiles(full, isExempt, baseDir)
    } else if (/\.[cm]?[jt]sx?$/.test(full) && !/\.(test|spec|tear|generated)\.[cm]?[jt]sx?$/.test(full)) {
      const rel = relative(baseDir, full).split(sep).join('/')
      if (!isExempt(rel)) yield full
    }
  }
}

/** Normalize a class string into a sorted Tailwind pattern key, or undefined if not a repeated-UI candidate. */
export function classPatternKey(raw: string): string | undefined {
  const tokens = [...new Set(raw.trim().split(/\s+/).filter(Boolean))]
  if (tokens.length < 2 || !tokens.every((t) => UTILITY.test(t))) return undefined
  const typeOnly = tokens.every((t) => TYPE_UTILITY.test(t.replace(/^(?:[a-z0-9-]+:)*/, '')))
  if (tokens.length < 3 && !typeOnly) return undefined
  return tokens.sort().join(' ')
}

function hintForPattern(pattern: string): string {
  const tokens = pattern.split(' ')
  if (tokens.every((t) => TYPE_UTILITY.test(t.replace(/^(?:[a-z0-9-]+:)*/, '')))) return 'a shared typography primitive'
  if (tokens.includes('flex-col')) return 'a shared vertical stack / layout component'
  if (tokens.includes('flex') || tokens.includes('inline-flex')) return 'a shared horizontal stack / row component'
  return 'a shared UI kit component'
}

function readBaseline(path: string): Map<string, number> {
  if (!existsSync(path)) return new Map()
  // SAFETY: JSON baseline holds Record<string, number>; validated per entry below.
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'))
  const map = new Map<string, number>()
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    for (const [key, val] of Object.entries(raw)) {
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) map.set(key, Math.floor(val))
    }
  }
  return map
}

export function auditClassPatterns(options: ClassPatternOptions): ClassPatternResult {
  const minFiles = options.minFiles ?? 3
  const filesByPattern = new Map<string, Set<string>>()

  for (const source of options.sources) {
    const absDir = join(options.root, source.dir)
    const isExempt = (rel: string) => source.exempt?.test(rel) ?? false
    for (const file of walkSourceFiles(absDir, isExempt)) {
      const rel = relative(options.root, file).split(sep).join('/')
      const content = readFileSync(file, 'utf8')
      for (const match of content.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`$\n]*)`/g)) {
        const key = classPatternKey(match[1] ?? match[2] ?? match[3] ?? '')
        if (key === undefined) continue
        const files = filesByPattern.get(key) ?? new Set<string>()
        files.add(rel)
        filesByPattern.set(key, files)
      }
    }
  }

  const current = new Map<string, number>()
  for (const [pattern, files] of filesByPattern) {
    if (files.size >= minFiles) current.set(pattern, files.size)
  }

  const previous = readBaseline(options.baselineFile)
  const grew: ClassPatternDelta[] = []
  const shrank: ClassPatternDelta[] = []

  for (const [pattern, count] of current) {
    const prev = previous.get(pattern)
    const limit = prev ?? minFiles - 1
    if (count > limit) {
      grew.push({
        pattern,
        previous: prev ?? 0,
        current: count,
        files: [...(filesByPattern.get(pattern) ?? [])].sort(),
      })
    }
  }

  for (const [pattern, prev] of previous) {
    const curr = current.get(pattern) ?? 0
    if (curr < prev) {
      shrank.push({
        pattern,
        previous: prev,
        current: curr,
        files: [...(filesByPattern.get(pattern) ?? [])].sort(),
      })
    }
  }

  grew.sort((a, b) => b.current - b.previous - (a.current - a.previous) || a.pattern.localeCompare(b.pattern))
  shrank.sort((a, b) => b.previous - b.current - (a.previous - a.current) || a.pattern.localeCompare(b.pattern))

  const totalUses = [...current.values()].reduce((s, n) => s + n, 0)
  const previousTotalUses = [...previous.values()].reduce((s, n) => s + n, 0)
  const lines: string[] = []

  const formatRows = (title: string, rows: ReadonlyArray<ClassPatternDelta>) => {
    lines.push(title)
    for (const row of rows.slice(0, 30)) {
      lines.push(`  "${row.pattern}": ${row.previous} -> ${row.current} files. Consider ${hintForPattern(row.pattern)}.`)
      for (const file of row.files.slice(0, 5)) lines.push(`      ${file}`)
    }
    if (rows.length > 30) lines.push(`  ... and ${rows.length - 30} more`)
  }

  if (grew.length > 0 && options.allowIncrease !== true) {
    formatRows(
      'Repeated Tailwind class strings grew across page files. Extract shared components into your UI kit instead:',
      grew,
    )
    return {
      ok: false,
      patternCount: current.size,
      previousPatternCount: previous.size,
      totalUses,
      previousTotalUses,
      grew,
      shrank,
      output: lines.join('\n'),
    }
  }

  if (options.check === true) {
    if (shrank.length > 0) {
      const cmd = options.updateCommand ?? 'bun run ui:patterns'
      formatRows(`Fewer files repeat these class strings. Lower the baseline with \`${cmd}\`:`, shrank)
      return {
        ok: false,
        patternCount: current.size,
        previousPatternCount: previous.size,
        totalUses,
        previousTotalUses,
        grew,
        shrank,
        output: lines.join('\n'),
      }
    }
    return {
      ok: true,
      patternCount: current.size,
      previousPatternCount: previous.size,
      totalUses,
      previousTotalUses,
      grew,
      shrank,
      output: `ui-class-patterns: OK (${current.size} patterns, ${totalUses} file uses)`,
    }
  }

  const sorted = Object.fromEntries([...current.entries()].sort(([a], [b]) => a.localeCompare(b)))
  writeFileSync(options.baselineFile, `${JSON.stringify(sorted, null, 2)}\n`)
  return {
    ok: true,
    patternCount: current.size,
    previousPatternCount: previous.size,
    totalUses,
    previousTotalUses,
    grew,
    shrank,
    output: `ui-class-patterns: ${previous.size} -> ${current.size} patterns, ${previousTotalUses} -> ${totalUses} file uses`,
  }
}

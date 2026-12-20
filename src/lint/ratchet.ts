/**
 * Per-file burndown ratchet for Oxlint JS rules.
 *
 * A file listed in a ratchet JSON file (`{ [ruleName]: { [relPath]: count } }`)
 * may keep at most the violations it had when the rule landed, never more.
 * Dropping below the recorded count is also reported (`staleBaseline`) so the
 * baseline only shrinks.
 *
 * Set `POPWEB_LINT_BASELINE=off` (or a custom `envDisableVar`) to disable all
 * allowances and report every violation — which is how the baseline updater
 * counts current debt.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { AstNode, Comment, LintRule, Report, RuleContext, SourceLocation } from './ast.js'

/** Per-rule, per-relative-file violation allowance map. */
export type RatchetBaseline = Readonly<Record<string, Readonly<Record<string, number>>>>

/** Options for loading a ratchet baseline from disk. */
export interface RatchetConfig {
  /** Path to the baseline JSON file (relative to `cwd` or absolute). */
  readonly file: string
  /** Command hint printed in stale-baseline messages (e.g. `bun run lint:ratchet`). */
  readonly updateCommand?: string
  /** Environment variable that disables the baseline when set to `'off'`. Default `POPWEB_LINT_BASELINE`. */
  readonly envDisableVar?: string
}

/** Options accepted directly inside a rule's first option object. */
export type RatchetOption = string | RatchetConfig

const baselineCache = new Map<string, RatchetBaseline>()

function normalizeRelPath(root: string, filename: string): string {
  const rel = relative(root, filename)
  const inside = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  return (inside ? rel : filename).split(sep).join('/')
}

/** Clear the in-process ratchet baseline cache (useful in tests). */
export function clearRatchetCache(): void {
  baselineCache.clear()
}

/** Read and cache a ratchet baseline JSON file; returns `{}` when missing or disabled. */
export function loadRatchetBaseline(config: RatchetConfig, cwd: string): RatchetBaseline {
  const envVar = config.envDisableVar ?? 'POPWEB_LINT_BASELINE'
  if (process.env[envVar] === 'off') return {}

  const fullPath = isAbsolute(config.file) ? config.file : resolve(cwd, config.file)
  const cached = baselineCache.get(fullPath)
  if (cached !== undefined) return cached

  if (!existsSync(fullPath)) {
    baselineCache.set(fullPath, {})
    return {}
  }

  // SAFETY: JSON.parse returns `unknown`; validated structurally below.
  const raw: unknown = JSON.parse(readFileSync(fullPath, 'utf8'))
  const parsed: Record<string, Record<string, number>> = {}
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    for (const [ruleName, files] of Object.entries(raw)) {
      if (typeof files !== 'object' || files === null || Array.isArray(files)) continue
      const fileMap: Record<string, number> = {}
      for (const [file, count] of Object.entries(files)) {
        if (typeof count === 'number' && Number.isFinite(count) && count > 0) {
          fileMap[file] = Math.floor(count)
        }
      }
      parsed[ruleName] = fileMap
    }
  }
  baselineCache.set(fullPath, parsed)
  return parsed
}

const DIRECTIVE_RE = /^\s*oxlint-(disable-next-line|disable-line|disable|enable)(?=\s|$)([\s\S]*)$/

function rangeOf(node: AstNode | Comment): readonly [number, number] | undefined {
  if ('range' in node && Array.isArray(node.range) && node.range.length === 2) {
    return [Number(node.range[0]), Number(node.range[1])]
  }
  if ('start' in node && 'end' in node && typeof node.start === 'number' && typeof node.end === 'number') {
    return [node.start, node.end]
  }
  return undefined
}

type DisabledSpan = readonly [number, number, 'line' | 'region']

function disabledSpans(sourceCode: RuleContext['sourceCode'], ruleId: string | undefined): DisabledSpan[] {
  const text = sourceCode.text ?? ''
  const spans: DisabledSpan[] = []
  let openAll: number | undefined
  let openRule: number | undefined

  for (const comment of sourceCode.getAllComments()) {
    const match = DIRECTIVE_RE.exec(comment.value)
    if (match === null) continue
    const kind = match[1]
    const body = match[2] ?? ''
    const names = body
      .split('--')[0]
      ?.split(/[\s,]+/)
      .filter((name) => name !== '') ?? []
    const scope = names.length === 0 ? 'all' : ruleId !== undefined && names.includes(ruleId) ? 'rule' : undefined
    if (scope === undefined) continue
    const range = rangeOf(comment)
    if (range === undefined) continue
    const [start, end] = range

    if (kind === 'disable') {
      if (scope === 'all') openAll ??= end
      else openRule ??= end
    } else if (kind === 'enable') {
      if (scope === 'all' && openAll !== undefined) {
        spans.push([openAll, start, 'region'])
        openAll = undefined
      } else if (scope === 'rule' && openRule !== undefined) {
        spans.push([openRule, start, 'region'])
        openRule = undefined
      }
    } else if (kind === 'disable-line') {
      spans.push([text.lastIndexOf('\n', start - 1) + 1, start, 'line'])
    } else if (kind === 'disable-next-line') {
      const lineEnd = text.indexOf('\n', end)
      const nextEnd = lineEnd === -1 ? -1 : text.indexOf('\n', lineEnd + 1)
      spans.push([end, nextEnd === -1 ? text.length : nextEnd, 'line'])
    }
  }

  if (openAll !== undefined) spans.push([openAll, text.length, 'region'])
  if (openRule !== undefined) spans.push([openRule, text.length, 'region'])
  return spans
}

function isSuppressed(node: AstNode | Comment | undefined, spans: ReadonlyArray<DisabledSpan>): boolean {
  if (node === undefined || spans.length === 0) return false
  const range = rangeOf(node)
  if (range === undefined) return false
  const [start, end] = range
  return spans.some(([from, to, kind]) => (kind === 'line' ? from <= start && start < to : from < end && to > start))
}

const FILE_START: SourceLocation = { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } }

function extractRatchetConfig(options: ReadonlyArray<unknown> | undefined): RatchetConfig | undefined {
  const first = options?.[0]
  if (typeof first !== 'object' || first === null || Array.isArray(first)) return undefined
  if (!('ratchet' in first)) return undefined
  const raw = (first as Record<string, unknown>).ratchet
  if (typeof raw === 'string' && raw.length > 0) return { file: raw }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw) && 'file' in raw) {
    const file = (raw as Record<string, unknown>).file
    if (typeof file !== 'string' || file.length === 0) return undefined
    const updateCommand = (raw as Record<string, unknown>).updateCommand
    const envDisableVar = (raw as Record<string, unknown>).envDisableVar
    return {
      file,
      ...(typeof updateCommand === 'string' ? { updateCommand } : {}),
      ...(typeof envDisableVar === 'string' ? { envDisableVar } : {}),
    }
  }
  return undefined
}

/**
 * Wrap any `LintRule` so it honours an optional `{ ratchet: 'path/to/baseline.json' }`
 * (or `{ ratchet: { file, updateCommand } }`) in its rule options.
 *
 * Without `ratchet` configured, the rule behaves identically to the unwrapped rule.
 * With `ratchet` configured:
 * - Violations inside disable comments are still forwarded so unused-disable checks stay accurate.
 * - Active violations `<= allowed` are absorbed.
 * - Active violations `> allowed` report every violation.
 * - Active violations `< allowed` report one `staleRatchetBaseline` error so the baseline only shrinks.
 */
export function withRatchet(ruleKey: string, rule: LintRule): LintRule {
  const messages: Record<string, string> = {
    ...rule.meta.messages,
    staleRatchetBaseline:
      'This file is on the burndown ratchet ({{file}}) with {{allowed}} allowed for `{{rule}}` and now has {{count}}. Lower the baseline{{hint}}.',
  }

  const ratchetSchema = {
    oneOf: [
      { type: 'string' },
      {
        type: 'object',
        properties: {
          file: { type: 'string' },
          updateCommand: { type: 'string' },
          envDisableVar: { type: 'string' },
        },
        required: ['file'],
        additionalProperties: false,
      },
    ],
  }

  const schema =
    rule.meta.schema !== undefined
      ? rule.meta.schema.map((entry, idx) => {
          if (idx !== 0 || typeof entry !== 'object' || entry === null || Array.isArray(entry)) return entry
          const record = entry as Record<string, unknown>
          if (record.type !== 'object') return entry
          const props =
            typeof record.properties === 'object' && record.properties !== null && !Array.isArray(record.properties)
              ? (record.properties as Record<string, unknown>)
              : {}
          return {
            ...record,
            properties: { ...props, ratchet: ratchetSchema },
          }
        })
      : [
          {
            type: 'object',
            properties: { ratchet: ratchetSchema },
            additionalProperties: false,
          },
        ]

  return {
    meta: {
      ...rule.meta,
      messages,
      schema,
    },
    create(context: RuleContext) {
      const config = extractRatchetConfig(context.options)
      if (config === undefined) return rule.create(context)

      const baseline = loadRatchetBaseline(config, context.cwd)
      const relPath = normalizeRelPath(context.cwd, context.filename)
      const fullId = context.id ?? ruleKey
      const allowed = baseline[fullId]?.[relPath] ?? baseline[ruleKey]?.[relPath] ?? 0
      const buffered: Report[] = []

      const proxyContext: RuleContext = {
        get id() {
          return context.id
        },
        get filename() {
          return context.filename
        },
        get cwd() {
          return context.cwd
        },
        get options() {
          return context.options
        },
        get sourceCode() {
          return context.sourceCode
        },
        report(report: Report) {
          buffered.push(report)
        },
      }

      const innerVisitors = rule.create(proxyContext)
      const innerExit = innerVisitors['Program:exit']

      return {
        ...innerVisitors,
        'Program:exit'(program: AstNode) {
          if (innerExit !== undefined) {
            // SAFETY: Oxlint invokes `Program:exit` with the Program AST node.
            innerExit(program as never)
          }

          if (buffered.length === 0 && allowed === 0) return

          const spans = disabledSpans(context.sourceCode, context.id)
          const suppressed: Report[] = []
          const active: Report[] = []
          for (const report of buffered) {
            if (isSuppressed(report.node, spans)) suppressed.push(report)
            else active.push(report)
          }

          // Forward suppressed reports so Oxlint's unused-disable check counts them as used.
          for (const report of suppressed) context.report(report)

          if (active.length > allowed) {
            for (const report of active) context.report(report)
          } else if (active.length < allowed) {
            const hint = config.updateCommand !== undefined ? `: run \`${config.updateCommand}\`` : ''
            context.report({
              loc: FILE_START,
              messageId: 'staleRatchetBaseline',
              data: {
                file: config.file,
                rule: fullId,
                allowed,
                count: active.length,
                hint,
              },
            })
          }
        },
      }
    },
  }
}

/**
 * Factory for building a standalone ratcheted rule directly (Maple's `ratcheted` pattern).
 */
export function ratcheted(
  name: string,
  spec: {
    readonly description: string
    readonly message: string
    readonly baseline: RatchetConfig
    readonly collect: (
      context: RuleContext,
      push: (node: AstNode, data?: Readonly<Record<string, string | number>>) => void,
    ) => Readonly<Record<string, (node: never) => void>>
  },
): LintRule {
  const hint =
    spec.baseline.updateCommand !== undefined ? ` Lower it: run \`${spec.baseline.updateCommand}\`.` : ''
  const burndownHint = `This file is on the burndown ratchet (${spec.baseline.file}) with {{allowed}} of these and now has {{count}}.`

  return {
    meta: {
      type: 'problem',
      docs: { description: spec.description },
      messages: {
        bad: spec.message,
        overBaseline: `${spec.message} ${burndownHint} Fix the ones you added, or more.`,
        staleBaseline: `${burndownHint}${hint}`,
      },
    },
    create(context: RuleContext) {
      const baseline = loadRatchetBaseline(spec.baseline, context.cwd)
      const relPath = normalizeRelPath(context.cwd, context.filename)
      const allowed = baseline[context.id ?? name]?.[relPath] ?? baseline[name]?.[relPath] ?? 0
      const found: Array<{ readonly node: AstNode; readonly data: Readonly<Record<string, string | number>> }> = []
      const visitors = spec.collect(context, (node, data = {}) => {
        found.push({ node, data })
      })

      return {
        ...visitors,
        'Program:exit'(program: AstNode) {
          const spans = disabledSpans(context.sourceCode, context.id)
          const active: typeof found = []
          for (const item of found) {
            if (isSuppressed(item.node, spans)) {
              context.report({ node: item.node, messageId: 'bad', data: item.data })
            } else {
              active.push(item)
            }
          }
          if (active.length > allowed) {
            const messageId = allowed === 0 ? 'bad' : 'overBaseline'
            for (const { node, data } of active) {
              context.report({
                node,
                messageId,
                data: { ...data, allowed, count: active.length },
              })
            }
          } else if (active.length < allowed) {
            context.report({
              node: program,
              messageId: 'staleBaseline',
              data: { allowed, count: active.length },
            })
          }
        },
      }
    },
  }
}

export interface RatchetDiffEntry {
  readonly rule: string
  readonly file: string
  readonly previous: number
  readonly current: number
}

export interface RatchetComparison {
  readonly grew: ReadonlyArray<RatchetDiffEntry>
  readonly shrank: ReadonlyArray<RatchetDiffEntry>
  readonly next: Record<string, Record<string, number>>
  readonly previousTotal: number
  readonly currentTotal: number
}

/** Compare current per-rule/per-file counts against a previous baseline. */
export function compareRatchetBaseline(
  previous: RatchetBaseline,
  current: RatchetBaseline,
): RatchetComparison {
  const allRules = new Set([...Object.keys(previous), ...Object.keys(current)])
  const grew: RatchetDiffEntry[] = []
  const shrank: RatchetDiffEntry[] = []
  const next: Record<string, Record<string, number>> = {}
  let previousTotal = 0
  let currentTotal = 0

  for (const rule of [...allRules].sort()) {
    const prevFiles = previous[rule] ?? {}
    const currFiles = current[rule] ?? {}
    const allFiles = new Set([...Object.keys(prevFiles), ...Object.keys(currFiles)])
    const sortedFiles: Record<string, number> = {}

    for (const file of [...allFiles].sort()) {
      const prevCount = prevFiles[file] ?? 0
      const currCount = currFiles[file] ?? 0
      previousTotal += prevCount
      currentTotal += currCount
      if (currCount > prevCount) grew.push({ rule, file, previous: prevCount, current: currCount })
      else if (currCount < prevCount) shrank.push({ rule, file, previous: prevCount, current: currCount })
      if (currCount > 0) sortedFiles[file] = currCount
    }

    if (Object.keys(sortedFiles).length > 0) next[rule] = sortedFiles
  }

  return { grew, shrank, next, previousTotal, currentTotal }
}

/** Write a deterministically sorted ratchet baseline file to disk. */
export function writeRatchetBaseline(path: string, baseline: RatchetBaseline): void {
  const sorted: Record<string, Record<string, number>> = {}
  for (const rule of Object.keys(baseline).sort()) {
    const files = baseline[rule]
    if (files === undefined) continue
    const sortedFiles: Record<string, number> = {}
    for (const file of Object.keys(files).sort()) {
      const count = files[file]
      if (count !== undefined && count > 0) sortedFiles[file] = count
    }
    if (Object.keys(sortedFiles).length > 0) sorted[rule] = sortedFiles
  }
  writeFileSync(path, `${JSON.stringify(sorted, null, 2)}\n`)
}

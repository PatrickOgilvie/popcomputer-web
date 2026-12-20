#!/usr/bin/env node
/**
 * `popweb-audit`: Effect service-composition analyzer, lint ratchet manager,
 * and UI CSS/token/class-pattern auditor for `@popcomputer/web` applications.
 *
 * Subcommands:
 *   popweb-audit effect [flags]      Scan Effect services, layers, and Drizzle/SQL writes
 *     --config <tsconfig>            Tsconfig path (default: tsconfig.effect-audit.json or tsconfig.json)
 *     --score [--check]              3-axis score, stopping rule (continue/review/stop), optional CI gate
 *     --baseline <file>              Anti-gaming diff against a saved --score --json or --json baseline
 *     --graph <split|cross|issues|writes|all>  Query the service graph
 *     --focus <service>              Inspect one service's neighborhood and writes
 *     --from <domain> --to <domain> --search <term> --min-deps <n> --min-lines <n> --limit <n>
 *     --tree <service>               Expand dependency tree for one service
 *     --snapshot <file>              Read a saved --json snapshot instead of scanning
 *     --json                         Output JSON
 *     --html [file]                  Emit self-contained interactive HTML explorer
 *     --serve [--port 4545]          Serve live HTML explorer on 127.0.0.1 with POST /rescan
 *
 *   popweb-audit ratchet [flags]     Generate or verify per-file Oxlint burndown baseline
 *     --out <file>                   Baseline file (default: scripts/lint-ratchet.json)
 *     --check                        Fail on growth OR stale counts that dropped
 *     --allow-increase               Permit higher baseline counts (initial setup / owner sign-off)
 *     --config <file>                Oxlint config path
 *
 *   popweb-audit ui-patterns [flags] Check/update repeated Tailwind utility class baseline
 *     --out <file>                   Baseline file (default: scripts/ui-class-patterns.json)
 *     --dir <dir>                    Source directory (repeatable; default: src/pages, src/components)
 *     --exempt <regex>               Regex for exempt paths inside --dir (default: ^console/)
 *     --min-files <n>                Minimum file repetition threshold (default: 3)
 *     --check / --allow-increase
 *
 *   popweb-audit ui-css [flags]      Check stylesheets for raw colors, 100vh, transition:all, slow motion, and token drift
 *     --dir <dir>                    Directory to scan (repeatable; default: src)
 *     --token-file <file>            Canonical token stylesheet (default: src/styles.css)
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Effect, Graph } from 'effect'
import { loadAuditConfig, resolveAuditConfig } from './config.js'
import type { GraphQueryMode } from './effect-graph.js'
import {
  buildGraphReport,
  buildJsonReport,
  buildScoreReport,
  formatDependencyTree,
  formatGraphReport,
  generateEffectAuditHtml,
  restoreAuditSnapshot,
  scoreCheckFailures,
  type AuditInput,
} from './effect-report.js'
import { scanEffectWorkspace } from './effect-scan.js'
import { formatScoreReport, parseBaselineReport } from './effect-score.js'
import { runLintRatchet } from './ratchet-cli.js'
import { auditClassPatterns } from './ui-class-patterns.js'
import { auditCssFiles, auditTokenDrift } from './ui-css.js'

const SUBCOMMANDS = new Set(['effect', 'ratchet', 'ui-patterns', 'ui-css'])
const rawArgs = process.argv.slice(2)
const first = rawArgs[0]
const subcommand = first !== undefined && SUBCOMMANDS.has(first) ? first : first === '--help' || first === '-h' ? 'help' : 'effect'
const args = first !== undefined && SUBCOMMANDS.has(first) ? rawArgs.slice(1) : rawArgs
const cwd = process.cwd()

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

function parsePositiveInt(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) fail(`${flag} must be a positive integer`)
  return n
}

async function runEffect(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      config: { type: 'string' },
      graph: { type: 'string' },
      focus: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      search: { type: 'string' },
      'min-deps': { type: 'string' },
      'min-lines': { type: 'string' },
      limit: { type: 'string' },
      score: { type: 'boolean', default: false },
      check: { type: 'boolean', default: false },
      snapshot: { type: 'string' },
      baseline: { type: 'string' },
      tree: { type: 'string' },
      json: { type: 'boolean', default: false },
      html: { type: 'boolean', default: false },
      out: { type: 'string' },
      serve: { type: 'boolean', default: false },
      port: { type: 'string' },
    },
  })

  const fileConfig = await loadAuditConfig(cwd)
  const config = resolveAuditConfig(cwd, {
    ...fileConfig,
    ...(values.config !== undefined ? { tsconfig: values.config } : {}),
  })

  const loadInput = async (): Promise<AuditInput> => {
    if (values.snapshot !== undefined) {
      const raw: unknown = JSON.parse(readFileSync(resolve(cwd, values.snapshot), 'utf8'))
      return Effect.runPromise(restoreAuditSnapshot(raw, values.snapshot))
    }
    return Effect.runPromise(scanEffectWorkspace(config.tsconfig, cwd))
  }

  const limit = parsePositiveInt(values.limit, '--limit')
  const minDeps = parsePositiveInt(values['min-deps'], '--min-deps')
  const minLines = parsePositiveInt(values['min-lines'], '--min-lines')

  if (values.serve) {
    const port = values.port !== undefined ? Number(values.port) : 4545
    if (!Number.isInteger(port) || port < 0 || port > 65535) fail('--port must be between 0 and 65535')
    console.log('Scanning workspace…')
    let html = generateEffectAuditHtml(await loadInput(), config, { served: true })
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url === '/rescan') {
        try {
          html = generateEffectAuditHtml(await loadInput(), config, { served: true })
          res.writeHead(204)
          res.end()
        } catch (error) {
          res.writeHead(500, { 'content-type': 'text/plain' })
          res.end(error instanceof Error ? error.message : String(error))
        }
        return
      }
      if (req.url !== '/' || (req.method !== 'GET' && req.method !== 'HEAD')) {
        res.writeHead(404)
        res.end()
        return
      }
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-frame-options': 'DENY',
      })
      res.end(html)
    })
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address()
      const boundPort = typeof addr === 'object' && addr !== null ? addr.port : port
      console.log(`Effect audit dashboard running at http://127.0.0.1:${boundPort}`)
    })
    return
  }

  if (values.score) {
    let baseline: { readonly path: string; readonly report: ReturnType<typeof buildScoreReport> } | undefined
    if (values.baseline !== undefined) {
      const raw: unknown = JSON.parse(readFileSync(resolve(cwd, values.baseline), 'utf8'))
      const parsed = parseBaselineReport(raw, config)
      if (!parsed.ok) fail(`Baseline ${values.baseline}: ${parsed.message}`)
      baseline = { path: values.baseline, report: parsed.report }
    }
    const result = await loadInput()
    const report = buildScoreReport(result, { limit, snapshot: values.snapshot, baseline, config })
    console.log(values.json ? JSON.stringify(report, null, 2) : formatScoreReport(report, limit))
    if (values.check) {
      const failures = scoreCheckFailures(report)
      if (failures.length > 0) fail(`Effect architecture check failed:\n${failures.join('\n')}`)
    }
    return
  }

  if (values.graph !== undefined || values.focus !== undefined) {
    const mode = (values.graph ?? 'all') as GraphQueryMode
    if (!['split', 'cross', 'issues', 'writes', 'all'].includes(mode)) {
      fail('--graph must be one of split, cross, issues, writes, all')
    }
    const result = await loadInput()
    const report = await Effect.runPromise(
      buildGraphReport(
        result,
        { mode, focus: values.focus, from: values.from, to: values.to, search: values.search, minDeps, minLines, limit },
        config,
      ),
    )
    console.log(values.json ? JSON.stringify(report, null, 2) : formatGraphReport(report))
    return
  }

  if (values.tree !== undefined) {
    const result = await loadInput()
    console.log(await Effect.runPromise(formatDependencyTree(result.graph, values.tree)))
    return
  }

  const result = await loadInput()
  if (values.html) {
    const html = generateEffectAuditHtml(result, config)
    if (values.out !== undefined) {
      writeFileSync(resolve(cwd, values.out), html)
      console.log(`Wrote Effect audit explorer to ${values.out}`)
    } else {
      console.log(html)
    }
    return
  }

  const report = buildJsonReport(result, config)
  if (values.json) {
    console.log(JSON.stringify(report, null, 2))
    return
  }

  let edges = 0
  for (const [nodeIdx] of result.graph) edges += Graph.successors(result.graph, nodeIdx).length
  const reviewTables = report.sharedTables.filter((t) => t.severity === 'review')
  const violationTables = report.sharedTables.filter((t) => t.severity === 'violation')
  const lines = [
    `${report.files} source files, ${Graph.nodeCount(result.graph)} Effect services, ${edges} direct dependencies. ${report.findings.length} hard violation(s).`,
  ]
  if (report.provisionOnlyLinkCount > 0 || report.sharedTables.length > 0 || report.writes.length > 0) {
    const crossCount = reviewTables.filter((t) => t.classification === 'cross-domain-review').length
    const sameCount = reviewTables.filter((t) => t.classification === 'same-domain-review').length
    lines.push(
      `Additional evidence: ${report.provisionOnlyLinkCount} layer-provision-only links, ${report.writeSiteCount} write sites (${report.limitations.unattributedWrites} unattributed), ${report.sharedTables.length} multi-writer tables (${violationTables.length} repository violations, ${crossCount} cross-domain review, ${sameCount} same-domain).`,
    )
  }
  if (report.findings.length > 0) {
    lines.push('')
    for (const f of report.findings) lines.push(`[${f.rule}] ${f.file}:${f.line}  ${f.message}`)
  }
  if (reviewTables.length > 0) {
    lines.push('', 'Multi-writer tables (run `--graph writes` for full details):')
    for (const t of reviewTables.slice(0, 12)) {
      lines.push(`  [${t.classification}] ${t.table} — ${t.writers.map((w) => w.serviceName).join(', ')}`)
    }
    if (reviewTables.length > 12) lines.push(`  … and ${reviewTables.length - 12} more`)
  }
  console.log(lines.join('\n'))
}

function runRatchet(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: 'string', default: 'scripts/lint-ratchet.json' },
      config: { type: 'string' },
      check: { type: 'boolean', default: false },
      'allow-increase': { type: 'boolean', default: false },
      prefix: { type: 'string', multiple: true },
    },
  })
  const res = runLintRatchet({
    cwd,
    baselineFile: values.out ?? 'scripts/lint-ratchet.json',
    ...(values.config !== undefined ? { config: values.config } : {}),
    ...(values.prefix !== undefined && values.prefix.length > 0 ? { rulePrefixes: values.prefix } : {}),
    ...(positionals.length > 0 ? { targets: positionals } : {}),
    check: values.check,
    allowIncrease: values['allow-increase'],
  })
  if (res.ok) console.log(res.output)
  else fail(res.output)
}

function runUiPatterns(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: 'string', default: 'scripts/ui-class-patterns.json' },
      dir: { type: 'string', multiple: true },
      exempt: { type: 'string', default: '^console/' },
      'min-files': { type: 'string', default: '3' },
      check: { type: 'boolean', default: false },
      'allow-increase': { type: 'boolean', default: false },
    },
  })
  const dirs = values.dir !== undefined && values.dir.length > 0 ? values.dir : ['src/pages', 'src/components']
  const exemptRe = values.exempt !== undefined && values.exempt !== '' ? new RegExp(values.exempt) : undefined
  const res = auditClassPatterns({
    root: cwd,
    sources: dirs.map((dir) => ({ dir, ...(exemptRe !== undefined ? { exempt: exemptRe } : {}) })),
    baselineFile: resolve(cwd, values.out ?? 'scripts/ui-class-patterns.json'),
    minFiles: parsePositiveInt(values['min-files'], '--min-files') ?? 3,
    check: values.check,
    allowIncrease: values['allow-increase'],
  })
  if (res.ok) console.log(res.output)
  else fail(res.output)
}

function runUiCss(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      dir: { type: 'string', multiple: true },
      'token-file': { type: 'string', default: 'src/styles.css' },
      'max-duration': { type: 'string', default: '300' },
    },
  })
  const dirs = values.dir !== undefined && values.dir.length > 0 ? values.dir : ['src']
  const tokenFile = values['token-file'] ?? 'src/styles.css'
  const cssRes = auditCssFiles({
    root: cwd,
    dirs,
    tokenFiles: [tokenFile],
    maxDurationMs: parsePositiveInt(values['max-duration'], '--max-duration') ?? 300,
  })
  const driftRes = auditTokenDrift({ root: cwd, tokenFile, scanDirs: dirs })
  const errors: string[] = []
  for (const v of cssRes.violations) errors.push(`${v.file ?? ''}:${v.line}  [${v.rule}] ${v.message}`)
  for (const d of driftRes.violations) errors.push(`[token-drift] ${d}`)
  if (errors.length > 0) fail(errors.join('\n'))
  console.log(`ui-css: OK (${cssRes.filesChecked} stylesheet(s), ${driftRes.tokenCount} shared tokens, 0 violations)`)
}

if (subcommand === 'help') {
  console.log(
    [
      'Usage:',
      '  popweb-audit effect [--score [--check] [--baseline <file>] | --graph <mode> | --focus <svc> | --tree <svc> | --html [--out <file>] | --serve] [--json]',
      '  popweb-audit ratchet [--out scripts/lint-ratchet.json] [--check] [--allow-increase]',
      '  popweb-audit ui-patterns [--out scripts/ui-class-patterns.json] [--dir <dir>] [--exempt <regex>] [--check] [--allow-increase]',
      '  popweb-audit ui-css [--dir src] [--token-file src/styles.css]',
    ].join('\n'),
  )
} else if (subcommand === 'effect') {
  await runEffect(args)
} else if (subcommand === 'ratchet') {
  runRatchet(args)
} else if (subcommand === 'ui-patterns') {
  runUiPatterns(args)
} else if (subcommand === 'ui-css') {
  runUiCss(args)
}

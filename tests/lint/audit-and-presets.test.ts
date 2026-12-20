/* oxlint-disable effecttsgo/async-function -- Runs Oxlint child process for plugin verification. */
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Schema as S } from 'effect'
import {
  analyzeReplay,
  checkCss,
  classPatternKey,
  compareScoreReports,
  diffToolTokens,
  drawChangedReplayPairs,
  drawReplayPairs,
  measureToolTokens,
  scoreAudit,
  variantId,
} from '../../src/audit/index.js'
import { checkSecretDrift, defineEnv, secret, variable } from '../../src/env.js'
import {
  antiSlopLint,
  composeLint,
  effectStrictLint,
  testSlopLint,
  uiCraftLint,
  webLint,
} from '../../src/lint/index.js'

const repoRoot = join(import.meta.dir, '..', '..')
const oxlintBin = join(repoRoot, 'node_modules', '.bin', 'oxlint')

function runOxlint(cwd: string, config: object, files: ReadonlyArray<string>, env: NodeJS.ProcessEnv = process.env) {
  const configPath = join(cwd, 'oxlintrc.json')
  writeFileSync(configPath, JSON.stringify(config))
  const result = spawnSync(
    oxlintBin,
    ['--disable-nested-config', '--no-ignore', '--config', configPath, '--format', 'json', ...files],
    { cwd, encoding: 'utf8', env },
  )
  const report = JSON.parse(result.stdout || '{}') as {
    diagnostics?: ReadonlyArray<{ code: string; message: string; filename: string }>
  }
  if (result.stderr.trim() !== '' && report.diagnostics === undefined) {
    throw new Error(result.stderr)
  }
  return (report.diagnostics ?? []).map((d) => ({
    code: d.code,
    message: d.message,
    file: d.filename,
  }))
}

describe('folded lint presets & ratchet', () => {
  test('anti-slop, test-slop, effect-strict, and ui-craft fire in Oxlint and respect per-file ratchets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'popweb-presets-'))
    const baselineFile = join(dir, 'ratchet.json')
    writeFileSync(
      join(dir, 'bad.ts'),
      [
        'import { Effect } from "effect"',
        'export const f = (x: object) => {',
        '  try {',
        '    return Date.parse("2026-01-01")',
        '  } catch {',
        '    return Effect.die("boom")',
        '  }',
        '}',
        'export const g = Effect.gen(function* () {',
        '  throw new Error("bad")',
        '})',
      ].join('\n'),
    )
    writeFileSync(
      join(dir, 'bad.test.ts'),
      [
        'import { FOO_BAR } from "./consts"',
        'test("weak", () => {',
        '  expect(FOO_BAR).toBe(42)',
        '  expect(el).toHaveClass("p-4")',
        '})',
      ].join('\n'),
    )
    writeFileSync(
      join(dir, 'bad.tear.ts'),
      'test.skip("never skip oracle", () => { expect(1).toBe(1) })\n',
    )
    writeFileSync(
      join(dir, 'ui.tsx'),
      'export const Box = () => <div className="h-screen focus:ring-2 blur-2xl transition-all">Failed to save</div>\n',
    )

    const dist = join(repoRoot, 'dist', 'lint')
    const baseConfig = {
      categories: { correctness: 'off' },
      jsPlugins: [
        { name: 'anti-slop', specifier: join(dist, 'anti-slop.js') },
        { name: 'test-slop', specifier: join(dist, 'test-slop.js') },
        { name: 'effect-strict', specifier: join(dist, 'effect-strict.js') },
        { name: 'ui-craft', specifier: join(dist, 'ui-craft.js') },
      ],
      rules: {
        'anti-slop/no-object-parameters': ['error', { ratchet: baselineFile }],
        'effect-strict/no-try-catch': ['error', { ratchet: baselineFile }],
        'effect-strict/no-date-parse': ['error', { ratchet: baselineFile }],
        'effect-strict/no-effect-die': ['error', { ratchet: baselineFile }],
        'effect-strict/no-throw-in-effect': ['error', { ratchet: baselineFile }],
        'test-slop/no-constant-pin': 'error',
        'test-slop/no-classname-assertions': 'error',
        'test-slop/no-weakened-oracle': 'error',
        'ui-craft/prefer-dvh': 'error',
        'ui-craft/focus-visible': 'error',
        'ui-craft/max-blur': 'error',
        'ui-craft/no-transition-all': 'error',
        'ui-craft/couldnt-copy': 'error',
      },
    }

    const strictHits = runOxlint(dir, baseConfig, ['bad.ts', 'bad.test.ts', 'bad.tear.ts', 'ui.tsx'])
    const codes = strictHits.map((h) => h.code).sort()
    expect(codes).toContain('anti-slop(no-object-parameters)')
    expect(codes).toContain('effect-strict(no-try-catch)')
    expect(codes).toContain('effect-strict(no-date-parse)')
    expect(codes).toContain('effect-strict(no-effect-die)')
    expect(codes).toContain('effect-strict(no-throw-in-effect)')
    expect(codes).toContain('test-slop(no-constant-pin)')
    expect(codes).toContain('test-slop(no-classname-assertions)')
    expect(codes).toContain('test-slop(no-weakened-oracle)')
    expect(codes).toContain('ui-craft(prefer-dvh)')
    expect(codes).toContain('ui-craft(focus-visible)')
    expect(codes).toContain('ui-craft(max-blur)')
    expect(codes).toContain('ui-craft(no-transition-all)')
    expect(codes).toContain('ui-craft(couldnt-copy)')

    // Exact baseline absorbs existing debt on bad.ts.
    writeFileSync(
      baselineFile,
      JSON.stringify({
        'anti-slop/no-object-parameters': { 'bad.ts': 1 },
        'effect-strict/no-try-catch': { 'bad.ts': 1 },
        'effect-strict/no-date-parse': { 'bad.ts': 1 },
        'effect-strict/no-effect-die': { 'bad.ts': 1 },
        'effect-strict/no-throw-in-effect': { 'bad.ts': 1 },
      }),
    )
    expect(runOxlint(dir, baseConfig, ['bad.ts'])).toEqual([])

    // Stale baseline (allowance higher than actual) must report staleRatchetBaseline.
    writeFileSync(
      baselineFile,
      JSON.stringify({
        'anti-slop/no-object-parameters': { 'bad.ts': 2 },
        'effect-strict/no-try-catch': { 'bad.ts': 1 },
        'effect-strict/no-date-parse': { 'bad.ts': 1 },
        'effect-strict/no-effect-die': { 'bad.ts': 1 },
        'effect-strict/no-throw-in-effect': { 'bad.ts': 1 },
      }),
    )
    const stale = runOxlint(dir, baseConfig, ['bad.ts'])
    expect(stale.length).toBe(1)
    expect(stale[0]?.message).toContain('Lower the baseline')
  })

  test('no-source-text-assertions allows temp-dir reads and flags repo source reads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'popweb-temp-read-'))
    writeFileSync(
      join(dir, 'temp-read.test.ts'),
      [
        'import { mkdtemp, readFile } from "node:fs/promises"',
        'import { readFileSync } from "node:fs"',
        'import { tmpdir } from "node:os"',
        'import { join } from "node:path"',
        'test("reads generated files in temp dir", async () => {',
        '  const workDir = await mkdtemp(join(tmpdir(), "test-"))',
        '  const subDir = join(workDir, "app")',
        '  await readFile(join(subDir, "src/worker.ts"), "utf8")',
        '})',
        'test("reads repo source file", () => {',
        '  readFileSync(join(import.meta.dir, "../src/worker.ts"), "utf8")',
        '})',
      ].join('\n'),
    )
    const dist = join(repoRoot, 'dist', 'lint')
    const cfg = {
      categories: { correctness: 'off' },
      jsPlugins: [{ name: 'test-slop', specifier: join(dist, 'test-slop.js') }],
      rules: { 'test-slop/no-source-text-assertions': 'error' },
    }
    const hits = runOxlint(dir, cfg, ['temp-read.test.ts'])
    expect(hits.length).toBe(1)
    expect(hits[0]?.code).toBe('test-slop(no-source-text-assertions)')
  })

  test('composeLint merges presets cleanly without duplicating jsPlugins', () => {
    const cfg = composeLint(webLint(), antiSlopLint(), testSlopLint(), effectStrictLint(), uiCraftLint())
    expect(cfg.jsPlugins?.map((p) => p.name).sort()).toEqual([
      'anti-slop',
      'effect-strict',
      'popcomputer-web',
      'test-slop',
      'ui-craft',
    ])
    // Low-ROI anti-slop rules default off; high-signal rules stay strict
    expect(cfg.rules?.['anti-slop/no-shape-in-symbol-names']).toBe('off')
    expect(cfg.rules?.['anti-slop/no-conditional-empty-object-spread']).toBe('off')
    expect(cfg.rules?.['anti-slop/no-unsafe-dictionary-type']).toBe('error')
    expect(cfg.rules?.['anti-slop/no-widen-then-assert']).toBe('error')
    // Both effectStrictLint and antiSlopLint relax noisy rules in test files while keeping test-slop strict
    const testEffectOverride = cfg.overrides?.find(
      (o) => o.rules?.['effect-strict/no-try-catch'] === 'off' && o.rules?.['effect-strict/no-date-parse'] === 'off',
    )
    expect(testEffectOverride?.files).toContain('**/*.test.ts')
    expect(testEffectOverride?.files).toContain('**/test/**')
    const testAntiSlopOverride = cfg.overrides?.find(
      (o) =>
        o.rules?.['anti-slop/no-chained-type-assertions'] === 'off' &&
        o.rules?.['anti-slop/require-safety-comment-for-type-assertion'] === 'off',
    )
    expect(testAntiSlopOverride?.files).toContain('**/*.test.ts')
  })
})

describe('folded audit utilities', () => {
  test('checkCss catches raw colors, 100vh, transition:all, and slow motion while allowing @theme and infinite loops', () => {
    const css = [
      '@theme { --color-brand: #4252cd; }',
      '.pulse { animation: blink 6.5s infinite; }',
      '.bad { color: #ff0000; height: 100vh; transition: all 500ms; }',
    ].join('\n')
    const violations = checkCss(css)
    const rules = violations.map((v) => v.rule).sort()
    expect(rules).toEqual(['max-animation-duration', 'no-raw-color', 'no-transition-all', 'prefer-dvh'])
  })

  test('classPatternKey normalizes token order and rejects non-utility strings', () => {
    expect(classPatternKey('text-muted text-xs')).toBe('text-muted text-xs')
    expect(classPatternKey('text-xs text-muted')).toBe('text-muted text-xs')
    expect(classPatternKey('hello world today')).toBeUndefined()
  })

  test('errors-replay analyzes merges and scores precision/recall/F1', () => {
    const events = [
      { serviceName: 'api', exceptionType: 'Err', statusMessage: 'Timeout on 123', exceptionStacktrace: 'a.ts:1' },
      { serviceName: 'api', exceptionType: 'Err', statusMessage: 'Timeout on 456', exceptionStacktrace: 'a.ts:1' },
      { serviceName: 'api', exceptionType: 'Err', statusMessage: 'Auth denied', exceptionStacktrace: 'b.ts:9' },
    ]
    const currentKey = (e: (typeof events)[number]) => `${e.serviceName}:${e.statusMessage}`
    const candidateKey = (e: (typeof events)[number]) => `${e.serviceName}:${e.exceptionStacktrace}`
    const labels = [
      { a: variantId(events[0]!), b: variantId(events[1]!), same: true },
      { a: variantId(events[0]!), b: variantId(events[2]!), same: false },
    ]
    const analysis = analyzeReplay(events, { currentKey, candidateKey }, labels)
    expect(analysis.currentIssues).toBe(3)
    expect(analysis.candidateIssues).toBe(2)
    expect(analysis.scored?.current.recall).toBe(0)
    expect(analysis.scored?.candidate.f1).toBe(1)
    expect(drawReplayPairs(events, currentKey, { within: 2, across: 2 }).length).toBeGreaterThan(0)
    expect(drawChangedReplayPairs(events, currentKey, candidateKey, 10).length).toBe(1)
  })

  test('measureToolTokens ranks tools and diffs baselines', () => {
    const small = { name: 'small', description: 'List items', inputSchema: { type: 'object', properties: {} } }
    const big = {
      name: 'big',
      description: 'A much longer description explaining multiple parameters and constraints',
      inputSchema: { type: 'object', properties: { workspace: { type: 'string' }, limit: { type: 'number' } } },
    }
    const a = measureToolTokens([small, big])
    expect(a.tools[0]?.name).toBe('big')
    expect(a.total).toBeGreaterThan(0)
    const b = measureToolTokens([small])
    const diff = diffToolTokens(a, b)
    expect(diff.delta).toBeLessThan(0)
    expect(diff.removed.map((t) => t.name)).toEqual(['big'])
  })

  test('checkSecretDrift catches undeclared, shared-with-prod, placeholder, and unread keys', () => {
    const env = defineEnv({
      API_KEY: secret(S.String),
      UNUSED_VAR: variable(S.String, { optional: true }),
    })
    const drift = checkSecretDrift(
      env,
      [
        { environment: 'prod', isProduction: true, fingerprints: new Map([['API_KEY', 'h1']]) },
        {
          environment: 'dev',
          isProduction: false,
          fingerprints: new Map([
            ['API_KEY', 'h1'],
            ['EXTRA_SECRET', 'placeholder-hash'],
          ]),
        },
      ],
      {
        isRead: (k) => k === 'API_KEY',
        placeholderFingerprints: new Set(['placeholder-hash']),
      },
    )
    expect(drift.map((d) => `${d.kind}:${d.key}`).sort()).toEqual([
      'placeholder:EXTRA_SECRET',
      'shared:API_KEY',
      'undeclared:EXTRA_SECRET',
      'unread:EXTRA_SECRET',
      'unread:UNUSED_VAR',
    ])
  })

  test('scoreAudit and compareScoreReports detect anti-gaming Layer.provide shifts', () => {
    const makeInput = (direct: boolean) => ({
      files: 2,
      services: [
        {
          id: 'src/platform/a.ts#ServiceA',
          name: 'ServiceA',
          key: 'app/ServiceA',
          file: 'src/platform/a.ts',
          line: 1,
          implementations: [{ file: 'src/platform/a.ts', line: 5, lines: 100 }],
          accesses: direct ? [{ file: 'src/platform/a.ts', line: 10, target: 'src/platform/b.ts#ServiceB', via: 'yield*' }] : [],
          provisions: direct
            ? []
            : [{ file: 'src/platform/layers.ts', line: 10, source: 'src/platform/a.ts#ServiceA', target: 'src/platform/b.ts#ServiceB', via: 'Layer.provide' as const }],
        },
        {
          id: 'src/platform/b.ts#ServiceB',
          name: 'ServiceB',
          key: 'app/ServiceB',
          file: 'src/platform/b.ts',
          line: 1,
          implementations: [{ file: 'src/platform/b.ts', line: 5, lines: 50 }],
          accesses: [],
          provisions: [],
        },
      ],
      consumers: [],
      writes: [],
      findings: [],
      limitations: { helperWriteMaxDepth: 6, unattributedWrites: 0, notes: [] },
    })

    const before = scoreAudit(makeInput(true))
    const after = scoreAudit(makeInput(false))
    const cmp = compareScoreReports(before, after, 'before.json')
    expect(cmp.verdict).toBe('regressed')
    expect(cmp.regressions.some((r) => r.kind === 'layer-provision-shift')).toBe(true)
  })
})

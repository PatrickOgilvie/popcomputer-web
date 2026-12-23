/**
 * `@popcomputer/web/lint`: the framework's rules, as an Oxlint (and ESLint)
 * plugin, versioned with the API they check.
 *
 * The type checker reports what the framework can see in types: a service
 * the setup does not provide, a failure an action leaves unhandled, a path
 * that is not declared. These rules report what types cannot: a write
 * without a `where`, a transaction that calls the network, SQL built from a
 * string, request input read around validation. Each message names the API
 * to use instead and why, so a rule teaches the pattern it enforces.
 *
 * A rule applies where a file uses the framework, with nothing to configure:
 * the action rules to files that import `action`, the database rules inside
 * `dbQuery`, `dbMutation`, `dbTransaction` and `dbBatch`, the binding rule
 * to `setupWeb`'s `bindings` and `routeBinding`, and the rules about where
 * code runs by where a file sits: a test, a script, a page.
 *
 * @example
 * // oxlint.config.ts
 * import { defineConfig } from 'oxlint'
 * import { webLint } from '@popcomputer/web/lint'
 *
 * export default defineConfig(webLint())
 */

import { antiSlopRules, ANTI_SLOP_PLUGIN_NAME } from './anti-slop.js'
import type { LintRule } from './ast.js'
import {
  noAuthApiInAction,
  noCatchAllInAction,
  noEffectRunnerInAction,
  noHonoContextInAction,
  noProvisionInAction,
  noRawRequestInput,
  noRequestEnv,
  noRawResponseInAction,
  noValidationInEndpoint,
  noRawAiBinding,
  noRawMailBinding,
  preferCheckedConfig,
  requireBackground,
} from './actions.js'
import { requireBindingAccess } from './bindings.js'
import {
  noHttpInServices,
  noModuleLevelMutableState,
  noRequestIoInAppLayer,
  noServerImportsInPages,
  noTestingInProduction,
} from './boundaries.js'
import {
  noDatabaseServiceInAction,
  noExternalWorkInTransaction,
  noSqlInterpolation,
  noUnscopedWrite,
  noWriteInDbQuery,
} from './database.js'
import { requireDisableReason } from './directives.js'
import { effectStrictRules, EFFECT_STRICT_PLUGIN_NAME } from './effect-strict.js'
import { noFloatingEffect } from './effects.js'
import { noUndeclaredOutbound, requireBoundModel } from './outbound.js'
import type { RatchetOption } from './ratchet.js'
import { explainSecurityLoosening } from './security.js'
import { noBrowserGlobalsInRender } from './rendering.js'
import { noComposedFrameworkLayer, noDroppedRouteBuilder } from './routes.js'
import { testSlopRules, TEST_SLOP_PLUGIN_NAME } from './test-slop.js'
import { uiCraftRules, UI_CRAFT_PLUGIN_NAME } from './ui-craft.js'
import { noStubWorkflowHandler, noUnregisteredWorkflowStart } from './workflows.js'

export type { LintRule } from './ast.js'
export {
  clearRatchetCache,
  compareRatchetBaseline,
  loadRatchetBaseline,
  ratcheted,
  withRatchet,
  writeRatchetBaseline,
  type RatchetBaseline,
  type RatchetComparison,
  type RatchetConfig,
  type RatchetDiffEntry,
  type RatchetOption,
} from './ratchet.js'
export { ANTI_SLOP_PLUGIN_NAME, antiSlopRules } from './anti-slop.js'
export { EFFECT_STRICT_PLUGIN_NAME, effectStrictRules, noManualUndefinedMap } from './effect-strict.js'
export { TEST_SLOP_PLUGIN_NAME, testSlopRules } from './test-slop.js'
export { UI_CRAFT_PLUGIN_NAME, uiCraftRules, splitTailwindToken, isOverBlur } from './ui-craft.js'

/** The plugin's name, which prefixes its rules: `popcomputer-web/no-unscoped-write`. */
export const PLUGIN_NAME = 'popcomputer-web'

/** Every rule, by name. */
export const rules: Readonly<Record<string, LintRule>> = {
  'no-unscoped-write': noUnscopedWrite,
  'no-write-in-db-query': noWriteInDbQuery,
  'no-external-work-in-transaction': noExternalWorkInTransaction,
  'no-sql-interpolation': noSqlInterpolation,
  'no-database-service-in-action': noDatabaseServiceInAction,
  'no-raw-request-input': noRawRequestInput,
  'no-request-env': noRequestEnv,
  'no-hono-context-in-action': noHonoContextInAction,
  'no-effect-runner-in-action': noEffectRunnerInAction,
  'no-catch-all-in-action': noCatchAllInAction,
  'no-raw-response-in-action': noRawResponseInAction,
  'no-provision-in-action': noProvisionInAction,
  'require-background': requireBackground,
  'no-validation-in-endpoint': noValidationInEndpoint,
  'no-auth-api-in-action': noAuthApiInAction,
  'prefer-checked-config': preferCheckedConfig,
  'no-raw-mail-binding': noRawMailBinding,
  'no-raw-ai-binding': noRawAiBinding,
  'require-binding-access': requireBindingAccess,
  'no-floating-effect': noFloatingEffect,
  'no-dropped-route-builder': noDroppedRouteBuilder,
  'no-composed-framework-layer': noComposedFrameworkLayer,
  'no-module-level-mutable-state': noModuleLevelMutableState,
  'no-testing-in-production': noTestingInProduction,
  'no-server-imports-in-pages': noServerImportsInPages,
  'no-http-in-services': noHttpInServices,
  'no-request-io-in-app-layer': noRequestIoInAppLayer,
  'no-browser-globals-in-render': noBrowserGlobalsInRender,
  'require-disable-reason': requireDisableReason,
  'explain-security-loosening': explainSecurityLoosening,
  'no-stub-workflow-handler': noStubWorkflowHandler,
  'no-unregistered-workflow-start': noUnregisteredWorkflowStart,
  'no-undeclared-outbound': noUndeclaredOutbound,
  'require-bound-model': requireBoundModel,
}

/** The plugin Oxlint's `jsPlugins` or ESLint's `plugins` loads. */
const plugin = { meta: { name: PLUGIN_NAME }, rules }

export default plugin

/** A rule's severity in an Oxlint or ESLint configuration. */
export type RuleSeverity = 'error' | 'warn' | 'off'

/**
 * What `webLint` adds to an Oxlint configuration. Each call builds a new
 * one, so its lists are Oxlint's own mutable types.
 */
export interface WebLintConfig {
  jsPlugins: Array<{ name: string; specifier: string }>
  rules: Record<string, RuleSeverity>
}

/**
 * An Oxlint configuration with every rule on, as an error. A setting that
 * weakens a protection may be meant: `explain-security-loosening` is an error
 * too, so the gate fails it until a reasoned disable comment acknowledges it
 * where it is set, as debt only the owner raises. Pass the severity of a rule
 * to change it, as `{ 'no-catch-all-in-action': 'warn' }`.
 *
 * @example
 * export default defineConfig({ ...webLint(), ignorePatterns: ['dist'] })
 */
export function webLint(severities: Readonly<Record<string, RuleSeverity>> = {}): WebLintConfig {
  const configured: Record<string, RuleSeverity> = {}

  for (const name of Object.keys(rules)) {
    configured[`${PLUGIN_NAME}/${name}`] = Object.hasOwn(severities, name) ? severities[name] : 'error'
  }

  return { jsPlugins: [{ name: PLUGIN_NAME, specifier: '@popcomputer/web/lint' }], rules: configured }
}

/** A rule entry in an Oxlint configuration: a severity or `[severity, ...options]`. */
export type RuleEntry = RuleSeverity | [RuleSeverity, ...unknown[]]

/** An Oxlint override entry. */
export type OxlintPluginName =
  | 'eslint'
  | 'react'
  | 'unicorn'
  | 'typescript'
  | 'oxc'
  | 'import'
  | 'jsdoc'
  | 'jest'
  | 'vitest'
  | 'jsx-a11y'
  | 'nextjs'
  | 'react-perf'
  | 'promise'
  | 'node'
  | 'vue'

export interface LintOptions {
  denyWarnings?: boolean
  maxWarnings?: number
  reportUnusedDisableDirectives?: 'off' | 'allow' | 'warn' | 'error' | 'deny'
  respectEslintDisableDirectives?: boolean
  typeAware?: boolean
  typeCheck?: boolean
}

export interface LintOverride {
  files: string[]
  plugins?: OxlintPluginName[]
  rules?: Record<string, RuleEntry>
}

/** Composable Oxlint configuration fragment returned by preset helpers. */
export interface LintConfigFragment {
  plugins?: OxlintPluginName[]
  jsPlugins?: Array<{ name: string; specifier: string }>
  options?: LintOptions
  rules?: Record<string, RuleEntry>
  overrides?: LintOverride[]
  ignorePatterns?: string[]
}

function attachRatchet(entry: RuleEntry, ratchet: RatchetOption | undefined): RuleEntry {
  if (ratchet === undefined) return entry
  if (typeof entry === 'string') return entry === 'off' ? 'off' : [entry, { ratchet }]
  const [severity, first, ...rest] = entry
  if (severity === 'off') return 'off'
  if (typeof first === 'object' && first !== null && !Array.isArray(first)) {
    return [severity, { ...(first as Record<string, unknown>), ratchet }, ...rest]
  }
  return [severity, { ratchet }, ...(first === undefined ? [] : [first, ...rest])]
}

export interface PresetOptions {
  /** Override severity (or full rule entry) per unprefixed rule name. */
  readonly rules?: Readonly<Record<string, RuleEntry>>
  /** Optional ratchet baseline JSON path or config applied to every active rule in this preset. */
  readonly ratchet?: RatchetOption
}

/** Built-in Oxlint correctness picks (adapted from Maple's `base.json`). */
export function baseCorrectnessLint(overrides: Readonly<Record<string, RuleEntry>> = {}): LintConfigFragment {
  return {
    plugins: ['eslint', 'unicorn', 'typescript', 'oxc'],
    options: {
      reportUnusedDisableDirectives: 'deny',
    },
    rules: {
      'typescript/no-explicit-any': 'error',
      'typescript/no-non-null-assertion': 'error',
      'typescript/no-non-null-asserted-optional-chain': 'error',
      'typescript/prefer-as-const': 'error',
      'no-alert': 'error',
      'no-loss-of-precision': 'error',
      'no-extra-boolean-cast': 'error',
      'no-unsafe-optional-chaining': 'error',
      'no-unused-expressions': 'error',
      'no-useless-escape': 'error',
      'oxc/double-comparisons': 'error',
      'oxc/approx-constant': 'error',
      'unicorn/no-new-array': 'error',
      'unicorn/no-thenable': 'error',
      'unicorn/no-useless-fallback-in-spread': 'error',
      'unicorn/prefer-string-starts-ends-with': 'error',
      // Generators that only `yield*` or return are normal in Effect.gen helpers.
      'require-yield': 'off',
      ...overrides,
    },
  }
}

const DEFAULT_RELAXED_TEST_FILES = [
  '**/*.test.ts',
  '**/*.test.tsx',
  '**/*.spec.ts',
  '**/*.spec.tsx',
  '**/*.tear.ts',
  '**/*.tear.tsx',
  '**/test/**',
  '**/tests/**',
  '**/__tests__/**',
  '**/*test-support*',
] as const

export interface AntiSlopLintOptions extends PresetOptions {
  /** Globs for test files where mock-cast rules (`no-chained-type-assertions`, `require-safety-comment-for-type-assertion`, `no-unknown-parameters`, `no-unknown-returns`) are relaxed. */
  readonly testFiles?: ReadonlyArray<string>
}

/**
 * The `anti-slop` TypeScript rules (with `SAFETY:`, `BOUNDARY:`, `TEST-SEAM:` support).
 * Pass `{ ratchet: 'scripts/lint-ratchet.json' }` to ratchet existing debt to zero without regressions.
 */
export function antiSlopLint(options: AntiSlopLintOptions = {}): LintConfigFragment {
  const defaults: Record<string, RuleEntry> = {
    'no-chained-type-assertions': 'error',
    'no-conditional-empty-object-spread': 'off',
    'no-known-value-widening': 'error',
    'no-module-mocking': ['error', { allowWithTestSeamComment: true }],
    'no-object-parameters': 'error',
    'no-reflect-apply': 'error',
    'no-reflect-get': 'error',
    'no-runtime-typeof': ['error', { allowInTypeGuards: true, allowInBoundaryFunctions: true, checkUnknownOnly: true }],
    'no-shape-in-symbol-names': 'off',
    'no-unknown-parameters': ['error', { allowInBoundaryFunctions: true, allowWithBoundaryComment: true }],
    'no-unknown-returns': ['error', { allowWithBoundaryComment: true }],
    'no-unknown-type-aliases': 'error',
    'no-unsafe-dictionary-type': 'error',
    'no-widen-then-assert': 'error',
    'require-safety-comment-for-type-assertion': ['error', { check: 'unsafe', allowFileSafetyComment: true }],
  }

  const configured: Record<string, RuleEntry> = {}
  for (const name of Object.keys(antiSlopRules)) {
    const base = Object.hasOwn(options.rules ?? {}, name) ? options.rules![name]! : (defaults[name] ?? 'error')
    configured[`${ANTI_SLOP_PLUGIN_NAME}/${name}`] = attachRatchet(base, options.ratchet)
  }

  const testFiles = [...(options.testFiles ?? DEFAULT_RELAXED_TEST_FILES)]
  return {
    jsPlugins: [{ name: ANTI_SLOP_PLUGIN_NAME, specifier: '@popcomputer/web/lint/anti-slop' }],
    rules: configured,
    overrides: [
      {
        files: testFiles,
        rules: {
          [`${ANTI_SLOP_PLUGIN_NAME}/no-chained-type-assertions`]: 'off',
          [`${ANTI_SLOP_PLUGIN_NAME}/require-safety-comment-for-type-assertion`]: 'off',
          [`${ANTI_SLOP_PLUGIN_NAME}/no-unknown-parameters`]: 'off',
          [`${ANTI_SLOP_PLUGIN_NAME}/no-unknown-returns`]: 'off',
        },
      },
    ],
  }
}

export interface TestSlopLintOptions extends PresetOptions {
  /** Globs for regular test files. Default: `['**\/*.test.ts', '**\/*.test.tsx', '**\/*.spec.ts', '**\/*.spec.tsx']`. */
  readonly testFiles?: ReadonlyArray<string>
  /** Globs for oracle/tear/fuzz/property test files guarded by `no-weakened-oracle`. */
  readonly oracleFiles?: ReadonlyArray<string>
}

/**
 * The 7 `test-slop` rules scoped to test and oracle/tear/fuzz suites.
 */
export function testSlopLint(options: TestSlopLintOptions = {}): LintConfigFragment {
  const testFiles = [...(options.testFiles ?? ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/*.spec.tsx'])]
  const oracleFiles = [
    ...(options.oracleFiles ?? [
      '**/*.tear.ts',
      '**/*.tear.tsx',
      '**/*.fuzz.ts',
      '**/*.oracle.ts',
      '**/*.property.ts',
    ]),
  ]

  const testRules: Record<string, RuleEntry> = {}
  for (const name of Object.keys(testSlopRules)) {
    if (name === 'no-weakened-oracle') continue
    const base = Object.hasOwn(options.rules ?? {}, name) ? options.rules![name]! : 'error'
    testRules[`${TEST_SLOP_PLUGIN_NAME}/${name}`] = attachRatchet(base, options.ratchet)
  }

  const oracleEntry = Object.hasOwn(options.rules ?? {}, 'no-weakened-oracle')
    ? options.rules!['no-weakened-oracle']!
    : 'error'

  return {
    jsPlugins: [{ name: TEST_SLOP_PLUGIN_NAME, specifier: '@popcomputer/web/lint/test-slop' }],
    overrides: [
      { files: testFiles, rules: testRules },
      {
        files: oracleFiles,
        rules: {
          [`${TEST_SLOP_PLUGIN_NAME}/no-weakened-oracle`]: attachRatchet(oracleEntry, options.ratchet),
        },
      },
    ],
  }
}

export interface EffectStrictLintOptions extends PresetOptions {
  /** Allowed file suffixes for `no-react-use-effect`. Default: `['src/hooks/use-mount-effect.ts']`. */
  readonly mountEffectFiles?: ReadonlyArray<string>
  /** Globs for scripts/tooling where `no-try-catch` and `no-manual-undefined-map` are relaxed. */
  readonly scriptFiles?: ReadonlyArray<string>
  /** Globs for test files where Effect-runtime strictness rules (`no-try-catch`, `no-date-parse`, `no-effect-die`, `no-effect-or-die`, `no-yield-in-loop`, `no-throw-in-effect`) are relaxed. */
  readonly testFiles?: ReadonlyArray<string>
}

/**
 * Syntax-level Effect strictness rules (`no-try-catch`, `no-throw-in-effect`, `no-yield-in-loop`,
 * `no-effect-die`, `no-effect-or-die`, `no-date-parse`, `no-record-string-any`, `no-react-use-effect`,
 * autofixable `no-manual-undefined-map`).
 */
export function effectStrictLint(options: EffectStrictLintOptions = {}): LintConfigFragment {
  const defaults: Record<string, RuleEntry> = {
    'no-date-parse': 'error',
    'no-effect-die': 'error',
    'no-effect-or-die': 'off',
    'no-manual-undefined-map': 'error',
    'no-react-use-effect':
      options.mountEffectFiles !== undefined ? ['error', { allowFiles: [...options.mountEffectFiles] }] : 'error',
    'no-record-string-any': 'error',
    'no-throw-in-effect': 'error',
    'no-try-catch': 'error',
    'no-yield-in-loop': 'error',
  }

  const configured: Record<string, RuleEntry> = {}
  for (const name of Object.keys(effectStrictRules)) {
    const base = Object.hasOwn(options.rules ?? {}, name) ? options.rules![name]! : (defaults[name] ?? 'error')
    configured[`${EFFECT_STRICT_PLUGIN_NAME}/${name}`] = attachRatchet(base, options.ratchet)
  }

  const scriptFiles = [...(options.scriptFiles ?? ['scripts/**', '**/scripts/**', '**/*.config.ts', '**/*.config.mts'])]
  const testFiles = [...(options.testFiles ?? DEFAULT_RELAXED_TEST_FILES)]
  return {
    jsPlugins: [{ name: EFFECT_STRICT_PLUGIN_NAME, specifier: '@popcomputer/web/lint/effect-strict' }],
    rules: configured,
    overrides: [
      {
        files: scriptFiles,
        rules: {
          [`${EFFECT_STRICT_PLUGIN_NAME}/no-try-catch`]: 'off',
          [`${EFFECT_STRICT_PLUGIN_NAME}/no-manual-undefined-map`]: 'off',
        },
      },
      {
        files: testFiles,
        rules: {
          [`${EFFECT_STRICT_PLUGIN_NAME}/no-try-catch`]: 'off',
          [`${EFFECT_STRICT_PLUGIN_NAME}/no-date-parse`]: 'off',
          [`${EFFECT_STRICT_PLUGIN_NAME}/no-effect-die`]: 'off',
          [`${EFFECT_STRICT_PLUGIN_NAME}/no-effect-or-die`]: 'off',
          [`${EFFECT_STRICT_PLUGIN_NAME}/no-yield-in-loop`]: 'off',
          [`${EFFECT_STRICT_PLUGIN_NAME}/no-throw-in-effect`]: 'off',
          'typescript/no-non-null-assertion': 'off',
        },
      },
    ],
  }
}

export interface UiCraftLintOptions extends PresetOptions {
  /** Globs where UI craft rules run. Default: `['src/pages/**\/*.{ts,tsx}', 'src/components/**\/*.{ts,tsx}']`. */
  readonly files?: ReadonlyArray<string>
}

/**
 * Portable Tailwind + React UI design-craft rules (`focus-visible`, `prefer-dvh`, `max-blur`,
 * `no-transition-all`, `instant-state`, `hover-needs-active`, `max-animation-duration`, `couldnt-copy`).
 */
export function uiCraftLint(options: UiCraftLintOptions = {}): LintConfigFragment {
  const files = [...(options.files ?? ['src/pages/**/*.ts', 'src/pages/**/*.tsx', 'src/components/**/*.ts', 'src/components/**/*.tsx'])]
  const configured: Record<string, RuleEntry> = {}
  for (const name of Object.keys(uiCraftRules)) {
    const base = Object.hasOwn(options.rules ?? {}, name) ? options.rules![name]! : 'error'
    configured[`${UI_CRAFT_PLUGIN_NAME}/${name}`] = attachRatchet(base, options.ratchet)
  }
  return {
    jsPlugins: [{ name: UI_CRAFT_PLUGIN_NAME, specifier: '@popcomputer/web/lint/ui-craft' }],
    overrides: [{ files, rules: configured }],
  }
}

/**
 * Merge multiple Oxlint configuration fragments (`webLint()`, `antiSlopLint()`, `testSlopLint()`,
 * `effectStrictLint()`, `uiCraftLint()`, and custom overrides) into a single `defineConfig(...)` input.
 */
export function composeLint(...configs: ReadonlyArray<LintConfigFragment | WebLintConfig>): LintConfigFragment {
  const plugins = new Set<OxlintPluginName>()
  const jsPlugins = new Map<string, { name: string; specifier: string }>()
  const options: LintOptions = {}
  const rules: Record<string, RuleEntry> = {}
  const overrides: LintOverride[] = []
  const ignorePatterns = new Set<string>()

  for (const config of configs) {
    if ('plugins' in config && config.plugins !== undefined) {
      for (const p of config.plugins) plugins.add(p)
    }
    if (config.jsPlugins !== undefined) {
      for (const jp of config.jsPlugins) jsPlugins.set(jp.name, jp)
    }
    if ('options' in config && config.options !== undefined) {
      Object.assign(options, config.options)
    }
    if (config.rules !== undefined) {
      Object.assign(rules, config.rules)
    }
    if ('overrides' in config && config.overrides !== undefined) {
      overrides.push(...config.overrides)
    }
    if ('ignorePatterns' in config && config.ignorePatterns !== undefined) {
      for (const pattern of config.ignorePatterns) ignorePatterns.add(pattern)
    }
  }

  return {
    ...(plugins.size > 0 ? { plugins: [...plugins] } : {}),
    ...(jsPlugins.size > 0 ? { jsPlugins: [...jsPlugins.values()] } : {}),
    ...(Object.keys(options).length > 0 ? { options } : {}),
    ...(Object.keys(rules).length > 0 ? { rules } : {}),
    ...(overrides.length > 0 ? { overrides } : {}),
    ...(ignorePatterns.size > 0 ? { ignorePatterns: [...ignorePatterns] } : {}),
  }
}

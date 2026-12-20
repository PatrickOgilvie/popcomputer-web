/**
 * Workspace env & secret drift auditor.
 *
 * Adapted from Maple's `scripts/secret-drift.ts`:
 * - Cross-checks `defineEnv(...)` declarations against `.dev.vars`, `.dev.vars.example`,
 *   `wrangler.jsonc` vars, and `git grep` source references.
 * - Hashes secret values with SHA-256 in memory and never prints or writes secret values.
 * - Catches undeclared secrets, unread/dead declared secrets & vars, missing `.dev.vars.example`
 *   entries, and accidental placeholder values in `.dev.vars`.
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkSecretDrift, type EnvDeclaration, type SecretDriftEntry, type SecretEnvironmentSnapshot } from '../env.js'

const hashValue = (value: string) => createHash('sha256').update(value).digest('hex')

/** Parse a dotenv / `.dev.vars` file into key -> trimmed value without logging values. */
export function parseDotEnv(content: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1)
    }
    if (key.length > 0 && value.length > 0) out.set(key, value)
  }
  return out
}

export interface EnvDriftOptions {
  readonly root: string
  readonly declaration: EnvDeclaration
  /** Relative path to local secrets file. Default `.dev.vars`. */
  readonly devVarsFile?: string
  /** Relative path to example secrets file. Default `.dev.vars.example`. */
  readonly exampleVarsFile?: string
  /** Extra environment snapshots (e.g. from remote secret stores). */
  readonly extraSnapshots?: ReadonlyArray<SecretEnvironmentSnapshot>
  /** Pathspecs excluded from `git grep` reference checks. */
  readonly ignorePathspecs?: ReadonlyArray<string>
  /** Known framework/runtime env keys consumed indirectly by `@popcomputer/web` or Wrangler. */
  readonly frameworkKeys?: ReadonlyArray<string>
}

export interface EnvDriftReport {
  readonly ok: boolean
  readonly declaredCount: number
  readonly secretCount: number
  readonly variableCount: number
  readonly drift: ReadonlyArray<SecretDriftEntry>
  readonly missingFromExample: ReadonlyArray<string>
  readonly output: string
}

const DEFAULT_FRAMEWORK_KEYS = ['BETTER_AUTH_SECRET', 'APP_URL', 'EMAIL_FROM', 'AI_MODEL', 'ENVIRONMENT']

export function auditEnvDrift(options: EnvDriftOptions): EnvDriftReport {
  const devVarsPath = join(options.root, options.devVarsFile ?? '.dev.vars')
  const examplePath = join(options.root, options.exampleVarsFile ?? '.dev.vars.example')
  const frameworkKeys = new Set(options.frameworkKeys ?? DEFAULT_FRAMEWORK_KEYS)
  const ignorePathspecs = options.ignorePathspecs ?? [
    ':!docs',
    ':!*.md',
    ':!.dev.vars*',
    ':!.env*',
    ':!test/**',
    ':!tests/**',
    ':!*.test.ts',
    ':!*.test.tsx',
    ':!src/env.ts',
  ]

  const isReadInRepo = (key: string): boolean => {
    if (frameworkKeys.has(key)) return true
    const grep = spawnSync('git', ['grep', '-q', '-w', '-e', key, '--', 'src', 'scripts', ...ignorePathspecs], {
      cwd: options.root,
    })
    return grep.status === 0
  }

  const exampleEntries = existsSync(examplePath) ? parseDotEnv(readFileSync(examplePath, 'utf8')) : new Map<string, string>()
  const placeholderFingerprints = new Set<string>([...exampleEntries.values()].map(hashValue))

  const snapshots: SecretEnvironmentSnapshot[] = [...(options.extraSnapshots ?? [])]
  if (existsSync(devVarsPath)) {
    const devEntries = parseDotEnv(readFileSync(devVarsPath, 'utf8'))
    snapshots.push({
      environment: options.devVarsFile ?? '.dev.vars',
      isProduction: false,
      fingerprints: new Map([...devEntries.entries()].map(([k, v]) => [k, hashValue(v)])),
    })
  }

  const drift = checkSecretDrift(options.declaration, snapshots, {
    isRead: isReadInRepo,
    placeholderFingerprints,
  })

  const missingFromExample: string[] = []
  if (existsSync(examplePath)) {
    for (const [name, entry] of Object.entries(options.declaration.entries).sort(([a], [b]) => a.localeCompare(b))) {
      if (entry.kind === 'secret' && !entry.optional && entry.generate === undefined && !exampleEntries.has(name)) {
        missingFromExample.push(name)
      }
    }
  }

  const entries = Object.values(options.declaration.entries)
  const secretCount = entries.filter((e) => e.kind === 'secret').length
  const variableCount = entries.length - secretCount

  const describe = (item: SecretDriftEntry): string => {
    switch (item.kind) {
      case 'undeclared':
        return `${item.key}: present in ${item.environments.join(', ')}, but not declared in src/env.ts`
      case 'shared':
        return `${item.key}: ${item.environment} shares a secret value with production (${item.prodEnvironments.join(', ')})`
      case 'unread':
        return `${item.key}: declared/present (${item.environments.join(', ')}), but never referenced in src/ or scripts/`
      case 'placeholder':
        return `${item.key}: ${item.environment} still holds the placeholder value from .dev.vars.example`
    }
  }

  const lines: string[] = []
  if (drift.length === 0 && missingFromExample.length === 0) {
    lines.push(`env-drift: OK (${entries.length} declared: ${secretCount} secrets, ${variableCount} vars; 0 drift)`)
  } else {
    if (drift.length > 0) {
      lines.push(`Found ${drift.length} env/secret drift issue(s):`)
      for (const item of drift) lines.push(`  - [${item.kind}] ${describe(item)}`)
    }
    if (missingFromExample.length > 0) {
      lines.push(`Required non-generated secrets missing from ${options.exampleVarsFile ?? '.dev.vars.example'}:`)
      for (const name of missingFromExample) lines.push(`  - ${name}`)
    }
  }

  return {
    ok: drift.length === 0 && missingFromExample.length === 0,
    declaredCount: entries.length,
    secretCount,
    variableCount,
    drift,
    missingFromExample,
    output: lines.join('\n'),
  }
}

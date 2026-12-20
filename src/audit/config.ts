/**
 * Configuration and default heuristics for `@popcomputer/web/audit` Effect service audits.
 *
 * Applications can customize domain classification, handler detection, repository naming,
 * and infrastructure domains by placing `popweb-audit.config.ts` (or `.mjs`/`.js`) in the
 * project root, or passing an `EffectAuditConfig` directly to programmatic APIs.
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export interface EffectAuditConfig {
  /** Path to the tsconfig used for scanning. Default auto-detects `tsconfig.effect-audit.json` then `tsconfig.json`. */
  readonly tsconfig?: string
  /** Map a workspace-relative source file path to its domain name. */
  readonly domainOf?: (file: string) => string
  /** Identify route/action/MCP/handler files checked by the `direct-storage` rule. */
  readonly isHandlerFile?: (file: string) => boolean
  /** Identify repository/store service names whose tables may not be written directly by other services. */
  readonly isRepositoryName?: (name: string) => boolean
  /** Identify shared infrastructure domains exempted from cross-domain sprawl penalties. */
  readonly isInfraDomain?: (domain: string) => boolean
  /** Identify top-level composition root domains (e.g. `apps/*`, `actions`) exempted from hotspot sprawl. */
  readonly isAppRootDomain?: (domain: string) => boolean
  /** Service names treated as raw storage handles for `direct-storage` checks (default: `Database`, `DatabaseService`). */
  readonly storageServiceNames?: ReadonlyArray<string>
  /** CLI command prefix printed in follow-up hints. Default: `bun run audit:effect`. */
  readonly cliCommand?: string
}

export interface ResolvedEffectAuditConfig {
  readonly tsconfig: string
  readonly domainOf: (file: string) => string
  readonly isHandlerFile: (file: string) => boolean
  readonly isRepositoryName: (name: string) => boolean
  readonly isInfraDomain: (domain: string) => boolean
  readonly isAppRootDomain: (domain: string) => boolean
  readonly storageServiceNames: ReadonlySet<string>
  readonly cliCommand: string
}

/**
 * Default domain classifier supporting both `@popcomputer/web` single-app layouts
 * (`src/platform/<subDir>/...`, `src/<area>/...`) and monorepos (`packages/<pkg>/...`, `apps/<app>/...`).
 */
export function defaultDomainOf(file: string): string {
  const normalized = file.replaceAll('\\', '/')
  const parts = normalized.split('/')
  if (parts[0] === 'src') {
    if (parts[1] === 'platform') {
      if (parts.length >= 4) return `platform/${parts[2]}`
      const stem = (parts[2] ?? 'platform').replace(/\.[cm]?[jt]sx?$/, '')
      return stem === 'layers' || stem === 'index' ? 'platform' : `platform/${stem}`
    }
    return parts[1] ?? 'src'
  }
  const workspace = parts.slice(0, 2).join('/')
  if (workspace === 'packages/backend') {
    return `backend/${parts[3] === 'services' ? (parts[4] ?? 'services') : (parts[3] ?? 'backend')}`
  }
  return workspace || normalized
}

export function defaultIsHandlerFile(file: string): boolean {
  const normalized = file.replaceAll('\\', '/')
  return (
    /^(?:apps\/[^/]+\/)?src\/(actions|routes|mcp|handlers)\//.test(normalized) ||
    /^(?:apps\/[^/]+\/)?src\/routes\.[cm]?[jt]sx?$/.test(normalized)
  )
}

export function defaultIsRepositoryName(name: string): boolean {
  return /(?:Repository|Repo|Store)$/.test(name)
}

export function defaultIsInfraDomain(domain: string): boolean {
  return domain === 'platform' || domain === 'backend/platform' || domain.startsWith('lib/')
}

export function defaultIsAppRootDomain(domain: string): boolean {
  return domain.startsWith('apps/') || domain === 'actions' || domain === 'mcp'
}

export function resolveAuditConfig(
  cwd: string,
  overrides: EffectAuditConfig = {},
): ResolvedEffectAuditConfig {
  const defaultTsconfig = existsSync(join(cwd, 'tsconfig.effect-audit.json'))
    ? 'tsconfig.effect-audit.json'
    : 'tsconfig.json'

  return {
    tsconfig: overrides.tsconfig ?? defaultTsconfig,
    domainOf: overrides.domainOf ?? defaultDomainOf,
    isHandlerFile: overrides.isHandlerFile ?? defaultIsHandlerFile,
    isRepositoryName: overrides.isRepositoryName ?? defaultIsRepositoryName,
    isInfraDomain: overrides.isInfraDomain ?? defaultIsInfraDomain,
    isAppRootDomain: overrides.isAppRootDomain ?? defaultIsAppRootDomain,
    storageServiceNames: new Set(overrides.storageServiceNames ?? ['Database', 'DatabaseService']),
    cliCommand: overrides.cliCommand ?? 'bun run audit:effect',
  }
}

const CONFIG_FILENAMES = [
  'popweb-audit.config.ts',
  'popweb-audit.config.mts',
  'popweb-audit.config.mjs',
  'popweb-audit.config.js',
]

/** Load an optional `popweb-audit.config.{ts,mts,mjs,js}` from `cwd`, if present. */
export async function loadAuditConfig(cwd: string): Promise<EffectAuditConfig> {
  for (const name of CONFIG_FILENAMES) {
    const full = join(cwd, name)
    if (!existsSync(full)) continue
    try {
      const mod: unknown = await import(pathToFileURL(full).href)
      if (typeof mod === 'object' && mod !== null) {
        const candidate = 'default' in mod ? (mod as { default: unknown }).default : mod
        if (typeof candidate === 'object' && candidate !== null) {
          // SAFETY: config file exports an EffectAuditConfig object.
          return candidate as EffectAuditConfig
        }
      }
    } catch {
      // Fall back to defaults when running in a runtime that cannot import `.ts` configs directly.
      return {}
    }
  }
  return {}
}

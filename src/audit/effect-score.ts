/**
 * 3-axis Effect architecture scorer + anti-gaming `--baseline` diff engine.
 *
 * Adapted from Maple's `effect-score.ts` and generalized for `@popcomputer/web` apps:
 * - Axis 1 (`hard`): 0-100 score over the 5 hard architectural violations
 *   (`cycle`, `shared-write`, `repository-dependency`, `split`, `direct-storage`).
 * - Axis 2 (`advisory`): 0-100 score over unmediated cross-domain writes, near-cliff
 *   service hotspots, and broad cross-domain coupling (giving 0 penalty to intentional
 *   cohesive/read-only coordinators and app-root composition layers).
 * - Axis 3 (`coverage`): write-attribution confidence (`high | medium | low`), kept
 *   separate so unattributed writes never look like clean architecture.
 * - Deterministic stopping signal: `continue | review | stop`.
 * - Anti-gaming `--baseline` comparison: catches hiding direct deps inside `Layer.provide`,
 *   shuffling cross-domain writers, degrading attribution, or moving code sideways into
 *   new sibling services while shrinking a hotspot.
 */

import { Result, Schema } from 'effect'
import {
  defaultDomainOf,
  defaultIsAppRootDomain,
  defaultIsInfraDomain,
  defaultIsRepositoryName,
  type ResolvedEffectAuditConfig,
} from './config.js'
import { indexGraph, type AuditFinding, type MultiWriterTable, type ServiceReportNode } from './effect-graph.js'
import type { Access, Site, Write } from './effect-scan.js'

export const SCORE_POLICY = {
  schemaVersion: 1,
  hardWeights: {
    cycle: 25,
    'shared-write': 20,
    'repository-dependency': 15,
    'direct-storage': 10,
    split: 12,
    other: 10,
  },
  advisoryCaps: {
    directCrossDomainWrites: 45,
    serviceHotspots: 35,
    crossDomainCoupling: 20,
  },
  thresholds: {
    exploratoryMinDeps: 8,
    exploratoryMinLines: 900,
    nearCliffLines: 950,
    broadCrossDomainMinDomains: 4,
    stopMinAdvisoryScore: 85,
    continueMaxAdvisoryScore: 59,
    lowConfidenceMinWriteAttributionRate: 0.75,
    mediumConfidenceMinWriteAttributionRate: 0.92,
    mediumConfidenceMaxUnattributedWrites: 25,
    mediumConfidenceMaxProvisionOnlyShare: 0.4,
  },
} as const

export type HardRule = keyof typeof SCORE_POLICY.hardWeights
export type ActionSignal = 'continue' | 'review' | 'stop'
export type ConfidenceLevel = 'high' | 'medium' | 'low'
export type ReasonTier = 'hard' | 'advisory' | 'coverage'
export type ReasonPriority = 'critical' | 'high' | 'medium' | 'low'
export type ComparisonVerdict = 'improved' | 'mixed' | 'unchanged' | 'regressed'

export type ReasonCategory =
  | 'cycle'
  | 'shared-write'
  | 'repository-dependency'
  | 'direct-storage'
  | 'strict-split'
  | 'other-hard-rule'
  | 'direct-cross-domain-write'
  | 'service-hotspot'
  | 'cross-domain-coupling'
  | 'scan-coverage'

export interface ScoreFindingInput extends Site {
  readonly rule: string
  readonly message: string
  readonly serviceId?: string
  readonly targetServiceId?: string
  readonly cycleServiceIds?: ReadonlyArray<string>
}

export interface ScoreAuditInput {
  readonly files: number
  readonly services: ReadonlyArray<ServiceReportNode>
  readonly consumers?: ReadonlyArray<Access>
  readonly writes: ReadonlyArray<Write>
  readonly findings: ReadonlyArray<ScoreFindingInput>
  readonly limitations: {
    readonly helperWriteMaxDepth: number
    readonly unattributedWrites: number
    readonly notes: ReadonlyArray<string>
  }
}

export interface HardFindingSnapshot {
  readonly fingerprint: string
  readonly rule: HardRule
  readonly rawRule: string
  readonly serviceId: string | null
  readonly file: string
  readonly line: number
  readonly subject: string
  readonly message: string
}

export interface ReasonEvidence {
  readonly file?: string
  readonly line?: number
  readonly serviceId?: string
  readonly table?: string
  readonly domains?: ReadonlyArray<string>
  readonly sites?: ReadonlyArray<string>
  readonly followUpCommand: string
}

export interface ScoreReason {
  readonly id: string
  readonly tier: ReasonTier
  readonly category: ReasonCategory
  readonly priority: ReasonPriority
  readonly points: number
  readonly subject: string
  readonly summary: string
  readonly guidance: string
  readonly evidence: ReasonEvidence
}

export interface StoppingRuleCheck {
  readonly id: 'hard-guardrails' | 'advisory-threshold' | 'high-priority-advisory' | 'scan-confidence'
  readonly label: string
  readonly passed: boolean
  readonly actual: string
  readonly target: string
}

export interface DirectCrossDomainTableSummary {
  readonly table: string
  readonly directDomains: ReadonlyArray<string>
  readonly directWriters: ReadonlyArray<{
    readonly serviceId: string
    readonly serviceName: string
    readonly domain: string
    readonly usesRawSql: boolean
    readonly site: string
  }>
  readonly totalWriters: number
  readonly penalty: number
  readonly priority: ReasonPriority
}

export interface ServiceHotspotSummary {
  readonly id: string
  readonly name: string
  readonly domain: string
  readonly file: string
  readonly line: number
  readonly directDeps: number
  readonly provisionOnlyDeps: number
  readonly lines: number
  readonly callers: number
  readonly directWrites: number
  readonly writes: number
  readonly crossBusinessDomains: ReadonlyArray<string>
  readonly crossDomainSharedTables: number
  readonly penalty: number
  readonly priority: ReasonPriority
  readonly kind: 'near-cliff-size' | 'broad-fanout' | 'combined'
}

export interface RetainedCoordinatorSummary {
  readonly id: string
  readonly name: string
  readonly domain: string
  readonly directDeps: number
  readonly provisionOnlyDeps: number
  readonly lines: number
  readonly directWrites: number
  readonly writes: number
  readonly crossBusinessDomains: ReadonlyArray<string>
  readonly reason: string
}

export interface CrossDomainSprawlSummary {
  readonly id: string
  readonly name: string
  readonly domain: string
  readonly file: string
  readonly line: number
  readonly directDeps: number
  readonly provisionOnlyDeps: number
  readonly lines: number
  readonly directWrites: number
  readonly writes: number
  readonly crossBusinessDomains: ReadonlyArray<string>
  readonly penalty: number
  readonly priority: ReasonPriority
}

export interface UnattributedWriteSite {
  readonly table: string
  readonly operation: string
  readonly source: 'orm' | 'raw-sql'
  readonly file: string
  readonly line: number
  readonly touchesRepositoryTable: boolean
}

export interface TrackedServiceSnapshot {
  readonly id: string
  readonly key?: string
  readonly name: string
  readonly domain: string
  readonly file: string
  readonly directDeps: number
  readonly provisionOnlyDeps: number
  readonly directTargets: ReadonlyArray<string>
  readonly provisionOnlyTargets: ReadonlyArray<string>
  readonly lines: number
  readonly directWrites: number
  readonly writes: number
}

export interface ComparisonItem {
  readonly axis: 'hard' | 'advisory' | 'coverage' | 'anti-gaming'
  readonly kind: string
  readonly subject: string
  readonly detail: string
}

export interface ScoreComparison {
  readonly baselinePath: string
  readonly verdict: ComparisonVerdict
  readonly summary: string
  readonly deltas: {
    readonly overall: number
    readonly hard: number
    readonly advisory: number
    readonly hardViolations: number
    readonly directCrossDomainTables: number
    readonly serviceHotspots: number
    readonly crossDomainSprawl: number
    readonly crossDomainNonInfraLinks: number
    readonly bidirectionalDomainPairs: number
    readonly unattributedWrites: number
    readonly provisionOnlyLinks: number
  }
  readonly confidenceChange: {
    readonly before: ConfidenceLevel
    readonly after: ConfidenceLevel
  }
  readonly improvements: ReadonlyArray<ComparisonItem>
  readonly regressions: ReadonlyArray<ComparisonItem>
  readonly notes: ReadonlyArray<ComparisonItem>
}

export interface ScoreReport {
  readonly schemaVersion: number
  readonly action: ActionSignal
  readonly headline: string
  readonly scores: {
    readonly overall: number
    readonly hard: number
    readonly advisory: number
  }
  readonly stoppingRule: {
    readonly canAutoStop: boolean
    readonly summary: string
    readonly checks: ReadonlyArray<StoppingRuleCheck>
  }
  readonly hard: {
    readonly score: number
    readonly passed: boolean
    readonly violationCount: number
    readonly boundaryViolationCount: number
    readonly strictSplitCount: number
    readonly strictSplitServiceIds: ReadonlyArray<string>
    readonly rawPenalty: number
    readonly byRule: Record<HardRule, number>
    readonly findings: ReadonlyArray<HardFindingSnapshot>
  }
  readonly advisory: {
    readonly score: number
    readonly totalPenalty: number
    readonly highPriorityCount: number
    readonly categories: {
      readonly directCrossDomainWrites: {
        readonly count: number
        readonly rawPenalty: number
        readonly cappedPenalty: number
        readonly cap: number
      }
      readonly serviceHotspots: {
        readonly count: number
        readonly rawPenalty: number
        readonly cappedPenalty: number
        readonly cap: number
      }
      readonly crossDomainCoupling: {
        readonly count: number
        readonly rawPenalty: number
        readonly cappedPenalty: number
        readonly cap: number
      }
    }
    readonly signals: {
      readonly directCrossDomainTables: ReadonlyArray<DirectCrossDomainTableSummary>
      readonly serviceHotspots: ReadonlyArray<ServiceHotspotSummary>
      readonly crossDomainSprawl: ReadonlyArray<CrossDomainSprawlSummary>
    }
    readonly context: {
      readonly sameDomainSharedTables: number
      readonly helperMediatedCrossDomainTables: number
      readonly retainedCoordinators: ReadonlyArray<RetainedCoordinatorSummary>
      readonly crossDomainNonInfraLinks: number
      readonly bidirectionalDomainPairs: number
    }
  }
  readonly coverage: {
    readonly confidence: ConfidenceLevel
    readonly files: number
    readonly services: number
    readonly directLinks: number
    readonly provisionOnlyLinks: number
    readonly provisionOnlyShare: number
    readonly totalWrites: number
    readonly attributedWrites: number
    readonly unattributedWrites: number
    readonly writeAttributionRate: number
    readonly unattributedWritesOnRepoTables: number
    readonly servicesWithoutImplementation: number
    readonly unattributedSample: ReadonlyArray<UnattributedWriteSite>
    readonly topLayerWiringHubs: ReadonlyArray<{
      readonly id: string
      readonly name: string
      readonly domain: string
      readonly directDeps: number
      readonly provisionOnlyDeps: number
    }>
    readonly notes: ReadonlyArray<string>
  }
  readonly totalReasons: number
  readonly reasons: ReadonlyArray<ScoreReason>
  readonly trackedServices: ReadonlyArray<TrackedServiceSnapshot>
  readonly comparison?: ScoreComparison
}

const TIER_RANK: Readonly<Record<ReasonTier, number>> = { hard: 3, advisory: 2, coverage: 1 }
const PRIORITY_RANK: Readonly<Record<ReasonPriority, number>> = { critical: 4, high: 3, medium: 2, low: 1 }
const CONFIDENCE_RANK: Readonly<Record<ConfidenceLevel, number>> = { high: 3, medium: 2, low: 1 }

const location = (site: Site) => `${site.file}:${site.line}`
const shellQuote = (arg: string) => (/^[A-Za-z0-9_./:#-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`)
const round3 = (n: number) => Math.round(n * 1000) / 1000
const roundRatio = (num: number, den: number) => (den <= 0 ? 1 : round3(num / den))
const roundShare = (num: number, den: number) => (den <= 0 ? 0 : round3(num / den))
const plural = (count: number, singular: string, pluralForm = `${singular}s`) =>
  `${count} ${count === 1 ? singular : pluralForm}`
const formatPercent = (ratio: number) => `${(ratio * 100).toFixed(1)}%`
const formatSigned = (value: number) => (value > 0 ? `+${value}` : `${value}`)

function firstNonZero(...deltas: ReadonlyArray<number>): number {
  for (const d of deltas) if (d !== 0) return d
  return 0
}

function classifyHardRule(rule: string): HardRule {
  if (
    rule === 'cycle' ||
    rule === 'shared-write' ||
    rule === 'repository-dependency' ||
    rule === 'direct-storage' ||
    rule === 'split'
  ) {
    return rule
  }
  return 'other'
}

function hardPriority(rule: HardRule): ReasonPriority {
  return rule === 'cycle' || rule === 'shared-write' ? 'critical' : 'high'
}

function hardCategory(rule: HardRule): ReasonCategory {
  if (rule === 'split') return 'strict-split'
  if (rule === 'other') return 'other-hard-rule'
  return rule
}

function hardGuidance(rule: HardRule, subject: string): string {
  switch (rule) {
    case 'cycle':
      return 'Break the dependency cycle by extracting shared logic into a lower-level service or inverting the dependency.'
    case 'shared-write':
      return "Route mutations through the owning Repository/Store or an explicit transactional helper in the repository's file."
    case 'repository-dependency':
      return `Invert the dependency so the service calls ${subject} rather than the repository depending on a service.`
    case 'direct-storage':
      return 'Move storage access behind a domain service instead of querying Database or repositories directly in routes/actions/MCP.'
    case 'split':
      return `Inspect ${subject} for separable responsibilities (e.g. runtime vs admin or read vs write) before splitting.`
    case 'other':
      return `Inspect ${subject} and resolve this strict audit finding before stopping.`
  }
}

function canonicalCycleIdentity(ids: ReadonlyArray<string>): string | null {
  if (ids.length === 0) return null
  const ring = ids.length > 1 && ids[0] === ids[ids.length - 1] ? ids.slice(0, -1) : [...ids]
  if (ring.length === 0) return null
  let minIdx = 0
  for (let i = 1; i < ring.length; i += 1) {
    if (ring[i]!.localeCompare(ring[minIdx]!) < 0) minIdx = i
  }
  return `cycle:${[...ring.slice(minIdx), ...ring.slice(0, minIdx)].join('->')}`
}

function findingBaseIdentity(
  rawRule: string,
  serviceId: string | null,
  targetServiceId: string | null,
  cycleServiceIds: ReadonlyArray<string> | undefined,
  file: string,
  message: string,
): string {
  if (rawRule === 'split') return `split:${serviceId ?? file}`
  if (rawRule === 'cycle' && cycleServiceIds !== undefined && cycleServiceIds.length > 0) {
    const canonical = canonicalCycleIdentity(cycleServiceIds)
    if (canonical !== null) return canonical
  }
  if (rawRule === 'shared-write') {
    const match = /^.+? calls .+ on (\S+?)(?: via .+)?\. (\S+) also writes it at /.exec(message)
    if (match?.[1] !== undefined && match[2] !== undefined) {
      return `shared-write:${serviceId ?? file}:${match[1]}:${targetServiceId ?? match[2]}`
    }
  }
  if (rawRule === 'repository-dependency' && targetServiceId !== null) {
    return `repository-dependency:${serviceId ?? file}:${targetServiceId}`
  }
  return `${rawRule}:${serviceId ?? ''}:${file}:${message.replace(/:\d+\b/g, '')}`
}

function compareReasons(a: ScoreReason, b: ScoreReason): number {
  return firstNonZero(
    TIER_RANK[b.tier] - TIER_RANK[a.tier],
    PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority],
    b.points - a.points,
    a.subject.localeCompare(b.subject),
    a.id.localeCompare(b.id),
  )
}

function summarizeUnmediatedCrossDomainTable(
  table: MultiWriterTable,
  domainOf: (file: string) => string,
): DirectCrossDomainTableSummary | null {
  if (table.classification !== 'cross-domain-review') return null
  const helperMutationKey = (write: Write) =>
    `${write.file}:${write.line}:${write.offset ?? ''}:${write.helper ?? ''}:${write.operation}`

  const helperMutationUsers = new Map<string, Set<string>>()
  const ownerDomains = new Set<string>()
  for (const writer of table.writers) {
    for (const write of writer.writes) {
      if (write.helper === undefined || domainOf(write.file) === writer.domain) {
        ownerDomains.add(writer.domain)
      }
      if (write.helper === undefined) continue
      const key = helperMutationKey(write)
      const users = helperMutationUsers.get(key) ?? new Set<string>()
      users.add(writer.serviceId)
      helperMutationUsers.set(key, users)
    }
  }

  const isUnmediated = (writerDomain: string, write: Write) => {
    if (write.helper === undefined) return true
    const helperDomain = domainOf(write.file)
    const sharedAcrossWriters = (helperMutationUsers.get(helperMutationKey(write))?.size ?? 0) >= 2
    const mediatedByOwner = helperDomain !== writerDomain && ownerDomains.has(helperDomain)
    return !sharedAcrossWriters && !mediatedByOwner
  }

  const unmediatedWriters = table.writers.filter((writer) =>
    writer.writes.some((write) => isUnmediated(writer.domain, write)),
  )
  const directDomains = [...new Set(unmediatedWriters.map((w) => w.domain))].sort((a, b) => a.localeCompare(b))
  if (directDomains.length < 2) return null

  const writerEntries = unmediatedWriters
    .map((writer) => {
      const unmediated = writer.writes.filter((w) => isUnmediated(writer.domain, w))
      const firstWrite = unmediated.find((w) => w.helper === undefined) ?? unmediated[0] ?? writer.writes[0]
      const usesRawSql = unmediated.some((w) => w.source === 'raw-sql')
      const helperNote = firstWrite?.helper !== undefined ? ` via ${firstWrite.helper}` : ''
      return {
        serviceId: writer.serviceId,
        serviceName: writer.serviceName,
        domain: writer.domain,
        usesRawSql,
        site: firstWrite !== undefined ? `${firstWrite.operation} ${location(firstWrite)}${helperNote}` : writer.serviceId,
      }
    })
    .sort((a, b) => firstNonZero(a.domain.localeCompare(b.domain), a.serviceId.localeCompare(b.serviceId)))

  const hasDirectRawSql = writerEntries.some((w) => w.usesRawSql)
  const penalty = Math.min(
    4,
    directDomains.length - 1 + (writerEntries.length >= 3 ? 1 : 0) + (hasDirectRawSql ? 1 : 0),
  )
  const priority: ReasonPriority =
    directDomains.length >= 3 || writerEntries.length >= 4
      ? 'high'
      : writerEntries.length >= 3 || hasDirectRawSql
        ? 'medium'
        : 'low'

  return {
    table: table.table,
    directDomains,
    directWriters: writerEntries,
    totalWriters: table.writerCount,
    penalty,
    priority,
  }
}

export interface ScoreOptions {
  readonly limit?: number
  readonly snapshot?: string
  readonly config?: Partial<ResolvedEffectAuditConfig>
}

export function scoreAudit(input: ScoreAuditInput, options: ScoreOptions = {}): ScoreReport {
  const domainOf = options.config?.domainOf ?? defaultDomainOf
  const isRepo = options.config?.isRepositoryName ?? defaultIsRepositoryName
  const isInfra = options.config?.isInfraDomain ?? defaultIsInfraDomain
  const isAppRoot = options.config?.isAppRootDomain ?? defaultIsAppRootDomain
  const cliCommand = options.config?.cliCommand ?? 'bun run audit:effect'
  const inspect =
    options.snapshot === undefined ? cliCommand : `${cliCommand} --snapshot ${shellQuote(options.snapshot)}`

  const rawIndex = indexGraph(input.services, [], input.writes, { domainOf, isRepositoryName: isRepo })
  const consumers = input.consumers ?? []

  const resolvedFindings = input.findings
    .map((finding) => {
      let serviceId: string | null = finding.serviceId !== undefined && rawIndex.byId.has(finding.serviceId)
        ? finding.serviceId
        : null
      if (serviceId === null && finding.rule === 'direct-storage') {
        const match = /^Handler accesses (\S+) via (\S+)\./.exec(finding.message)
        const targetName = match?.[1]
        const exact = consumers.find(
          (c) =>
            c.file === finding.file &&
            c.line === finding.line &&
            (targetName === undefined || rawIndex.byId.get(c.target)?.name === targetName),
        )
        if (exact !== undefined) serviceId = exact.target
      }
      if (serviceId === null) {
        const sameFile = rawIndex.services.filter((s) => s.file === finding.file)
        if (sameFile.length === 1) serviceId = sameFile[0]!.id
        else serviceId = finding.serviceId ?? null
      }

      const targetServiceId =
        finding.targetServiceId !== undefined && rawIndex.byId.has(finding.targetServiceId)
          ? finding.targetServiceId
          : null

      return {
        ...finding,
        serviceId,
        baseId: findingBaseIdentity(
          finding.rule,
          serviceId,
          targetServiceId,
          finding.cycleServiceIds,
          finding.file,
          finding.message,
        ),
      }
    })
    .sort((a, b) => firstNonZero(a.baseId.localeCompare(b.baseId), a.file.localeCompare(b.file), a.line - b.line))

  const byRule: Record<HardRule, number> = {
    cycle: 0,
    'shared-write': 0,
    'repository-dependency': 0,
    'direct-storage': 0,
    split: 0,
    other: 0,
  }
  const strictSplitServiceIds = new Set<string>()
  const hardFindings: HardFindingSnapshot[] = []
  const baseIdCounts = new Map<string, number>()
  let hardRawPenalty = 0
  const reasons: ScoreReason[] = []

  for (const finding of resolvedFindings) {
    const rule = classifyHardRule(finding.rule)
    const weight = SCORE_POLICY.hardWeights[rule]
    byRule[rule] += 1
    hardRawPenalty += weight
    if (rule === 'split' && finding.serviceId !== null) strictSplitServiceIds.add(finding.serviceId)
    const resolvedService = finding.serviceId !== null ? rawIndex.byId.get(finding.serviceId) : undefined
    const subject = resolvedService?.name ?? finding.serviceId ?? location(finding)
    const occurrence = (baseIdCounts.get(finding.baseId) ?? 0) + 1
    baseIdCounts.set(finding.baseId, occurrence)
    const fingerprint = occurrence === 1 ? finding.baseId : `${finding.baseId}#${occurrence}`
    hardFindings.push({
      fingerprint,
      rule,
      rawRule: finding.rule,
      serviceId: finding.serviceId,
      file: finding.file,
      line: finding.line,
      subject,
      message: finding.message,
    })
    const followUpCommand =
      rule === 'direct-storage'
        ? `${inspect} --graph issues`
        : resolvedService !== undefined
          ? `${inspect} --focus ${shellQuote(resolvedService.id)}`
          : `${inspect} --graph issues`
    reasons.push({
      id: `hard:${finding.rule}:${finding.serviceId ?? finding.file}:${finding.line}`,
      tier: 'hard',
      category: hardCategory(rule),
      priority: hardPriority(rule),
      points: weight,
      subject,
      summary: `[${finding.rule}] ${finding.message}`,
      guidance: hardGuidance(rule, subject),
      evidence: {
        file: finding.file,
        line: finding.line,
        ...(finding.serviceId !== null ? { serviceId: finding.serviceId } : {}),
        sites: [location(finding)],
        followUpCommand,
      },
    })
  }

  hardFindings.sort((a, b) =>
    firstNonZero(a.fingerprint.localeCompare(b.fingerprint), a.file.localeCompare(b.file), a.line - b.line),
  )

  const hardViolationCount = resolvedFindings.length
  const strictSplitCount = byRule.split
  const boundaryViolationCount = hardViolationCount - strictSplitCount
  const hardScore = Math.max(0, 100 - hardRawPenalty)

  const directCrossDomainTables: DirectCrossDomainTableSummary[] = []
  let sameDomainSharedTables = 0
  let helperMediatedCrossDomainTables = 0

  for (const table of rawIndex.sharedTables) {
    if (table.classification === 'same-domain-review') {
      sameDomainSharedTables += 1
      continue
    }
    if (table.classification === 'cross-domain-review') {
      const summary = summarizeUnmediatedCrossDomainTable(table, domainOf)
      if (summary === null) helperMediatedCrossDomainTables += 1
      else directCrossDomainTables.push(summary)
    }
  }

  directCrossDomainTables.sort((a, b) =>
    firstNonZero(
      b.penalty - a.penalty,
      b.directDomains.length - a.directDomains.length,
      b.directWriters.length - a.directWriters.length,
      a.table.localeCompare(b.table),
    ),
  )

  let directWritesRawPenalty = 0
  for (const entry of directCrossDomainTables) {
    directWritesRawPenalty += entry.penalty
    reasons.push({
      id: `advisory:direct-cross-domain-write:${entry.table}`,
      tier: 'advisory',
      category: 'direct-cross-domain-write',
      priority: entry.priority,
      points: entry.penalty,
      subject: entry.table,
      summary: `${plural(entry.directWriters.length, 'service')} write ${entry.table} without cross-domain mediation across ${plural(entry.directDomains.length, 'domain')} (${entry.directDomains.join(', ')}); ${entry.totalWriters} total writers.`,
      guidance:
        'Inspect whether one domain should own writes to this table (via a service or shared owner-domain helper) or whether the updates touch disjoint, intentional columns.',
      evidence: {
        table: entry.table,
        domains: entry.directDomains,
        sites: entry.directWriters.map((w) => `${w.serviceName} (${w.domain}): ${w.site}`),
        followUpCommand: `${inspect} --graph writes --search ${shellQuote(entry.table)}`,
      },
    })
  }
  const directWritesCappedPenalty = Math.min(SCORE_POLICY.advisoryCaps.directCrossDomainWrites, directWritesRawPenalty)

  const serviceHotspots: ServiceHotspotSummary[] = []
  const retainedCoordinators: RetainedCoordinatorSummary[] = []
  const crossDomainSprawl: CrossDomainSprawlSummary[] = []

  for (const service of rawIndex.services) {
    const directDeps = service.dependencies.size
    const provisionOnlyDeps = service.provisionOnlyDependencies.size
    const lines = service.largest?.lines ?? 0
    const writesCount = service.writes.length
    const directWritesCount = service.writes.filter((w) => w.helper === undefined).length
    const outgoingDirect = (rawIndex.outgoing.get(service) ?? []).filter((e) => e.kind !== 'layer-provision')
    const crossBusinessDomains = [
      ...new Set(
        outgoingDirect
          .filter((edge) => edge.cross && !isInfra(edge.target.domain))
          .map((edge) => edge.target.domain),
      ),
    ].sort((a, b) => a.localeCompare(b))
    const crossDomainSharedTableCount = service.sharedTables.filter(
      (t) => t.classification === 'cross-domain-review',
    ).length
    const isRoot = isAppRoot(service.domain)

    if (strictSplitServiceIds.has(service.id)) continue

    const inExploratoryWindow =
      directDeps >= SCORE_POLICY.thresholds.exploratoryMinDeps || lines >= SCORE_POLICY.thresholds.exploratoryMinLines

    if (inExploratoryWindow) {
      const isNearCliffSize = lines >= SCORE_POLICY.thresholds.exploratoryMinLines
      const isHighFanout = directDeps >= SCORE_POLICY.thresholds.exploratoryMinDeps

      if (isNearCliffSize) {
        const domainBase =
          !isRoot && crossBusinessDomains.length >= 6
            ? 3
            : !isRoot && crossBusinessDomains.length >= SCORE_POLICY.thresholds.broadCrossDomainMinDomains
              ? 2
              : !isRoot && crossBusinessDomains.length >= 2
                ? 1
                : 0
        const qualifiesBroadFanout =
          isHighFanout && !isRoot && crossBusinessDomains.length >= 2 && (directWritesCount > 0 || lines >= 500)
        const broadFanoutFloor = qualifiesBroadFanout
          ? Math.min(5, domainBase + (lines >= 600 ? 1 : 0) + (directWritesCount >= 10 ? 1 : 0))
          : 0
        let penalty = lines >= SCORE_POLICY.thresholds.nearCliffLines ? 2 : 1
        if (!isRoot && (crossBusinessDomains.length >= 2 || crossDomainSharedTableCount > 0)) penalty += 1
        if (directWritesCount >= 10) penalty += 1
        if (isHighFanout) penalty += 1
        penalty = Math.min(5, Math.max(penalty, domainBase, broadFanoutFloor))
        const priority: ReasonPriority =
          (isHighFanout && penalty >= 4) || penalty >= 5 ? 'high' : penalty >= 2 ? 'medium' : 'low'
        const largestSite = service.largest ?? service
        serviceHotspots.push({
          id: service.id,
          name: service.name,
          domain: service.domain,
          file: largestSite.file,
          line: largestSite.line,
          directDeps,
          provisionOnlyDeps,
          lines,
          callers: service.callers.size,
          directWrites: directWritesCount,
          writes: writesCount,
          crossBusinessDomains,
          crossDomainSharedTables: crossDomainSharedTableCount,
          penalty,
          priority,
          kind: isHighFanout ? 'combined' : 'near-cliff-size',
        })
        continue
      }

      if (isRoot) {
        retainedCoordinators.push({
          id: service.id,
          name: service.name,
          domain: service.domain,
          directDeps,
          provisionOnlyDeps,
          lines,
          directWrites: directWritesCount,
          writes: writesCount,
          crossBusinessDomains,
          reason: 'App-layer composition root; kept intact.',
        })
        continue
      }
      if (crossBusinessDomains.length <= 1) {
        retainedCoordinators.push({
          id: service.id,
          name: service.name,
          domain: service.domain,
          directDeps,
          provisionOnlyDeps,
          lines,
          directWrites: directWritesCount,
          writes: writesCount,
          crossBusinessDomains,
          reason: 'Mostly same-domain coordinator/registry; kept intact to avoid arbitrary splits.',
        })
        continue
      }
      if (directWritesCount === 0 && lines < 500) {
        retainedCoordinators.push({
          id: service.id,
          name: service.name,
          domain: service.domain,
          directDeps,
          provisionOnlyDeps,
          lines,
          directWrites: directWritesCount,
          writes: writesCount,
          crossBusinessDomains,
          reason:
            writesCount === 0
              ? 'Compact read-only cross-domain aggregator; kept intact.'
              : 'Compact cross-domain coordinator with zero direct writes; kept intact.',
        })
        continue
      }

      const domainBase =
        crossBusinessDomains.length >= 6
          ? 3
          : crossBusinessDomains.length >= SCORE_POLICY.thresholds.broadCrossDomainMinDomains
            ? 2
            : 1
      const penalty = Math.min(5, domainBase + (lines >= 600 ? 1 : 0) + (directWritesCount >= 10 ? 1 : 0))
      const priority: ReasonPriority = penalty >= 4 ? 'high' : penalty >= 2 ? 'medium' : 'low'
      const largestSite = service.largest ?? service
      serviceHotspots.push({
        id: service.id,
        name: service.name,
        domain: service.domain,
        file: largestSite.file,
        line: largestSite.line,
        directDeps,
        provisionOnlyDeps,
        lines,
        callers: service.callers.size,
        directWrites: directWritesCount,
        writes: writesCount,
        crossBusinessDomains,
        crossDomainSharedTables: crossDomainSharedTableCount,
        penalty,
        priority,
        kind: 'broad-fanout',
      })
      continue
    }

    if (
      !isRoot &&
      crossBusinessDomains.length >= SCORE_POLICY.thresholds.broadCrossDomainMinDomains &&
      (directWritesCount > 0 || lines >= 500)
    ) {
      const penalty = crossBusinessDomains.length >= 6 ? 3 : 2
      const largestSite = service.largest ?? service
      crossDomainSprawl.push({
        id: service.id,
        name: service.name,
        domain: service.domain,
        file: largestSite.file,
        line: largestSite.line,
        directDeps,
        provisionOnlyDeps,
        lines,
        directWrites: directWritesCount,
        writes: writesCount,
        crossBusinessDomains,
        penalty,
        priority: penalty >= 3 ? 'medium' : 'low',
      })
    }
  }

  serviceHotspots.sort((a, b) =>
    firstNonZero(b.penalty - a.penalty, b.lines - a.lines, b.directDeps - a.directDeps, a.id.localeCompare(b.id)),
  )
  retainedCoordinators.sort((a, b) => firstNonZero(b.directDeps - a.directDeps, a.id.localeCompare(b.id)))
  crossDomainSprawl.sort((a, b) =>
    firstNonZero(b.penalty - a.penalty, b.crossBusinessDomains.length - a.crossBusinessDomains.length, a.id.localeCompare(b.id)),
  )

  let hotspotsRawPenalty = 0
  for (const hotspot of serviceHotspots) {
    hotspotsRawPenalty += hotspot.penalty
    const details = [plural(hotspot.lines, 'line'), plural(hotspot.directDeps, 'direct dep')]
    if (hotspot.crossBusinessDomains.length > 0) details.push(plural(hotspot.crossBusinessDomains.length, 'external domain'))
    if (hotspot.directWrites > 0) details.push(plural(hotspot.directWrites, 'direct write'))
    else if (hotspot.writes > 0) details.push(plural(hotspot.writes, 'helper-attributed write'))
    if (hotspot.crossDomainSharedTables > 0) details.push(plural(hotspot.crossDomainSharedTables, 'cross-domain shared table'))
    reasons.push({
      id: `advisory:service-hotspot:${hotspot.id}`,
      tier: 'advisory',
      category: 'service-hotspot',
      priority: hotspot.priority,
      points: hotspot.penalty,
      subject: hotspot.name,
      summary: `${hotspot.name} (${hotspot.domain}) is near split thresholds: ${details.join(', ')}.`,
      guidance:
        hotspot.kind === 'near-cliff-size'
          ? 'Near the 1,000-line strict threshold. Split only if distinct lifecycles can be isolated without adding reverse coupling.'
          : 'Inspect whether callers need only a narrower read/write contract or whether this service intentionally coordinates multiple domains.',
      evidence: {
        file: hotspot.file,
        line: hotspot.line,
        serviceId: hotspot.id,
        ...(hotspot.crossBusinessDomains.length > 0 ? { domains: hotspot.crossBusinessDomains } : {}),
        sites: [`${hotspot.file}:${hotspot.line}`],
        followUpCommand: `${inspect} --focus ${shellQuote(hotspot.id)}`,
      },
    })
  }

  let sprawlRawPenalty = 0
  for (const sprawl of crossDomainSprawl) {
    sprawlRawPenalty += sprawl.penalty
    reasons.push({
      id: `advisory:cross-domain-coupling:${sprawl.id}`,
      tier: 'advisory',
      category: 'cross-domain-coupling',
      priority: sprawl.priority,
      points: sprawl.penalty,
      subject: sprawl.name,
      summary: `${sprawl.name} (${sprawl.domain}) depends directly on ${plural(sprawl.crossBusinessDomains.length, 'external domain')} (${sprawl.crossBusinessDomains.join(', ')}) with ${plural(sprawl.directWrites, 'direct write')} and ${plural(sprawl.lines, 'line')}.`,
      guidance: 'Check whether narrow read-only facades or domain-owned helpers can reduce cross-domain fan-out.',
      evidence: {
        file: sprawl.file,
        line: sprawl.line,
        serviceId: sprawl.id,
        domains: sprawl.crossBusinessDomains,
        sites: [`${sprawl.file}:${sprawl.line}`],
        followUpCommand: `${inspect} --focus ${shellQuote(sprawl.id)}`,
      },
    })
  }

  const combinedServiceCap =
    SCORE_POLICY.advisoryCaps.serviceHotspots + SCORE_POLICY.advisoryCaps.crossDomainCoupling
  const hotspotsCappedPenalty = Math.min(combinedServiceCap, hotspotsRawPenalty)
  const sprawlCappedPenalty = Math.min(combinedServiceCap - hotspotsCappedPenalty, sprawlRawPenalty)
  const advisoryTotalPenalty = directWritesCappedPenalty + hotspotsCappedPenalty + sprawlCappedPenalty
  const advisoryScore = Math.max(0, 100 - advisoryTotalPenalty)

  const crossDomainNonInfraLinks = rawIndex.links.filter(
    (edge) => edge.kind !== 'layer-provision' && edge.cross && !isInfra(edge.target.domain) && !isInfra(edge.source.domain),
  ).length

  const directedDomains = new Set<string>()
  for (const link of rawIndex.links) {
    if (link.kind === 'layer-provision' || !link.cross) continue
    if (isInfra(link.source.domain) || isInfra(link.target.domain)) continue
    directedDomains.add(`${link.source.domain}=>${link.target.domain}`)
  }
  const bidirPairs = new Set<string>()
  for (const entry of directedDomains) {
    const [from, to] = entry.split('=>')
    if (from !== undefined && to !== undefined && directedDomains.has(`${to}=>${from}`)) {
      bidirPairs.add(from.localeCompare(to) <= 0 ? `${from}<->${to}` : `${to}<->${from}`)
    }
  }
  const bidirectionalDomainPairs = bidirPairs.size

  const repositoryTables = new Set<string>()
  for (const write of input.writes) {
    if (write.owner === undefined || write.helper !== undefined) continue
    const owner = rawIndex.byId.get(write.owner)
    if (owner !== undefined && isRepo(owner.name)) repositoryTables.add(write.table)
  }

  const totalWrites = rawIndex.writeSites.length
  const unattributedList: UnattributedWriteSite[] = rawIndex.writeSites
    .filter((site) => site.attributions.every((w) => w.owner === undefined))
    .map((site) => ({
      table: site.table,
      operation: site.operation,
      source: site.source ?? 'orm',
      file: site.file,
      line: site.line,
      touchesRepositoryTable: repositoryTables.has(site.table),
    }))
    .sort((a, b) =>
      firstNonZero(
        Number(b.touchesRepositoryTable) - Number(a.touchesRepositoryTable),
        a.file.localeCompare(b.file),
        a.line - b.line,
      ),
    )

  const unattributedWrites = unattributedList.length
  const attributedWrites = totalWrites - unattributedWrites
  const rawWriteAttributionRate = totalWrites === 0 ? 1 : attributedWrites / totalWrites
  const writeAttributionRate = roundRatio(attributedWrites, totalWrites)
  const unattributedWritesOnRepoTables = unattributedList.filter((w) => w.touchesRepositoryTable).length
  const totalLinks = rawIndex.directLinkCount + rawIndex.provisionOnlyLinkCount
  const rawProvisionOnlyShare = totalLinks === 0 ? 0 : rawIndex.provisionOnlyLinkCount / totalLinks
  const provisionOnlyShare = roundShare(rawIndex.provisionOnlyLinkCount, totalLinks)
  const servicesWithoutImplementation = rawIndex.services.filter((s) => s.implementations.length === 0).length
  const rawMissingImplShare =
    rawIndex.services.length === 0 ? 0 : servicesWithoutImplementation / rawIndex.services.length

  let confidence: ConfidenceLevel = 'high'
  const coverageCaveats: string[] = []
  if (input.files === 0 || rawIndex.services.length === 0) {
    confidence = 'low'
    coverageCaveats.push('Audit scanned 0 files or 0 Effect services; verify tsconfig and working directory.')
  }
  if (unattributedWritesOnRepoTables > 0) {
    confidence = 'low'
    coverageCaveats.push(
      `${unattributedWritesOnRepoTables} unattributed ${unattributedWritesOnRepoTables === 1 ? 'write targets' : 'writes target'} a repository-owned table and could mask a shared-write violation.`,
    )
  }
  if (totalWrites >= 5 && rawWriteAttributionRate < SCORE_POLICY.thresholds.lowConfidenceMinWriteAttributionRate) {
    confidence = 'low'
    coverageCaveats.push(
      `Only ${formatPercent(rawWriteAttributionRate)} of writes (${attributedWrites}/${totalWrites}) were statically attributed to an Effect service.`,
    )
  }
  if (rawIndex.services.length >= 10 && rawMissingImplShare >= 0.6) {
    confidence = 'low'
    coverageCaveats.push(
      `${servicesWithoutImplementation}/${rawIndex.services.length} Effect services have no statically resolved factory implementation.`,
    )
  }
  if (confidence === 'high') {
    if (totalWrites >= 5 && rawWriteAttributionRate < SCORE_POLICY.thresholds.mediumConfidenceMinWriteAttributionRate) {
      confidence = 'medium'
      coverageCaveats.push(
        `${formatPercent(rawWriteAttributionRate)} of writes (${attributedWrites}/${totalWrites}) were statically attributed; ${unattributedWrites} remain unattributed.`,
      )
    }
    if (unattributedWrites >= SCORE_POLICY.thresholds.mediumConfidenceMaxUnattributedWrites) {
      confidence = 'medium'
      coverageCaveats.push(
        `${unattributedWrites} writes remain unattributed (actions, background scripts, dynamic callbacks, or >${input.limitations.helperWriteMaxDepth}-hop helpers).`,
      )
    }
    if (
      rawIndex.provisionOnlyLinkCount >= 10 &&
      rawProvisionOnlyShare >= SCORE_POLICY.thresholds.mediumConfidenceMaxProvisionOnlyShare
    ) {
      confidence = 'medium'
      coverageCaveats.push(
        `${formatPercent(rawProvisionOnlyShare)} of links (${rawIndex.provisionOnlyLinkCount}/${totalLinks}) are only visible through Layer.provide/provideMerge.`,
      )
    }
  }

  if (confidence !== 'high') {
    reasons.push({
      id: `coverage:confidence:${confidence}`,
      tier: 'coverage',
      category: 'scan-coverage',
      priority: confidence === 'low' ? 'high' : 'medium',
      points: 0,
      subject: 'Scan coverage',
      summary: `Static audit confidence is ${confidence}: ${coverageCaveats.join(' ')}`,
      guidance: 'Review scan coverage and unattributed write sites before relying on a clean score to stop.',
      evidence: {
        sites: unattributedList.slice(0, 6).map((w) => `${w.operation} ${w.table} at ${w.file}:${w.line}`),
        followUpCommand: options.snapshot === undefined ? `${cliCommand} --json` : `cat -- ${shellQuote(options.snapshot)}`,
      },
    })
  }

  const topLayerWiringHubs = rawIndex.services
    .filter((s) => s.provisionOnlyDependencies.size > 0)
    .map((s) => ({
      id: s.id,
      name: s.name,
      domain: s.domain,
      directDeps: s.dependencies.size,
      provisionOnlyDeps: s.provisionOnlyDependencies.size,
    }))
    .sort((a, b) => firstNonZero(b.provisionOnlyDeps - a.provisionOnlyDeps, a.id.localeCompare(b.id)))
    .slice(0, 8)

  const overallScore =
    hardViolationCount === 0
      ? Math.round(50 + advisoryScore * 0.5)
      : Math.min(49, Math.max(0, Math.round(50 - (hardRawPenalty * 0.4 + advisoryTotalPenalty * 0.1))))

  const highPriorityAdvisoryCount = reasons.filter(
    (r) => r.tier === 'advisory' && (r.priority === 'critical' || r.priority === 'high'),
  ).length

  const stoppingChecks: StoppingRuleCheck[] = [
    {
      id: 'hard-guardrails',
      label: 'Hard architectural guardrails',
      passed: hardViolationCount === 0,
      actual: `${plural(hardViolationCount, 'violation')} (${hardScore}/100)`,
      target: '0 violations (100/100)',
    },
    {
      id: 'advisory-threshold',
      label: 'Advisory architecture health',
      passed: advisoryScore >= SCORE_POLICY.thresholds.stopMinAdvisoryScore,
      actual: `${advisoryScore}/100`,
      target: `>= ${SCORE_POLICY.thresholds.stopMinAdvisoryScore}/100`,
    },
    {
      id: 'high-priority-advisory',
      label: 'High-priority advisory items',
      passed: highPriorityAdvisoryCount === 0,
      actual: `${highPriorityAdvisoryCount} high-priority`,
      target: '0 high-priority',
    },
    {
      id: 'scan-confidence',
      label: 'Static scan coverage confidence',
      passed: confidence !== 'low',
      actual: `${confidence} (${formatPercent(writeAttributionRate)} writes attributed)`,
      target: 'high or medium',
    },
  ]

  const canAutoStop = stoppingChecks.every((c) => c.passed)
  let action: ActionSignal
  let headline: string
  let stoppingSummary: string

  if (hardViolationCount > 0) {
    action = 'continue'
    headline = 'Hard guardrail violations detected; fix them before stopping.'
    stoppingSummary = `Cannot stop: ${plural(hardViolationCount, 'hard guardrail violation')} remain (${boundaryViolationCount} boundary, ${strictSplitCount} strict split).`
  } else if (advisoryScore <= SCORE_POLICY.thresholds.continueMaxAdvisoryScore) {
    action = 'continue'
    headline = 'Hard guardrails pass, but advisory pressure is high; address top cross-domain boundaries before stopping.'
    stoppingSummary = `Continue improving: advisory score is ${advisoryScore}/100 (below ${SCORE_POLICY.thresholds.continueMaxAdvisoryScore + 1}/100).`
  } else if (canAutoStop) {
    action = 'stop'
    headline = 'Hard guardrails pass and advisory pressure is low; stop refactoring.'
    stoppingSummary = 'Automatic stop criteria met: 0 hard violations, advisory >= 85/100, 0 high-priority advisory items, and acceptable scan coverage.'
  } else if (confidence === 'low') {
    action = 'review'
    headline = 'Inspect scan coverage gaps and top advisory items before stopping.'
    stoppingSummary = `Review gate: scan confidence is low and advisory is ${advisoryScore}/100 with ${highPriorityAdvisoryCount} high-priority advisory items.`
  } else {
    action = 'review'
    headline = 'Hard guardrails pass; inspect top advisory items against source and stop without editing if intentional.'
    stoppingSummary = `Review gate: advisory is ${advisoryScore}/100 with ${highPriorityAdvisoryCount} high-priority advisory items.`
  }

  reasons.sort(compareReasons)
  const limitedReasons = options.limit !== undefined ? reasons.slice(0, options.limit) : reasons

  const trackedServices: TrackedServiceSnapshot[] = rawIndex.services
    .map((s) => ({
      id: s.id,
      key: s.key,
      name: s.name,
      domain: s.domain,
      file: s.file,
      directDeps: s.dependencies.size,
      provisionOnlyDeps: s.provisionOnlyDependencies.size,
      directTargets: [...s.dependencies.keys()].sort((a, b) => a.localeCompare(b)),
      provisionOnlyTargets: [...s.provisionOnlyDependencies.keys()].sort((a, b) => a.localeCompare(b)),
      lines: s.largest?.lines ?? 0,
      directWrites: s.writes.filter((w) => w.helper === undefined).length,
      writes: s.writes.length,
    }))
    .sort((a, b) => a.id.localeCompare(b.id))

  return {
    schemaVersion: SCORE_POLICY.schemaVersion,
    action,
    headline,
    scores: { overall: overallScore, hard: hardScore, advisory: advisoryScore },
    stoppingRule: { canAutoStop, summary: stoppingSummary, checks: stoppingChecks },
    hard: {
      score: hardScore,
      passed: hardViolationCount === 0,
      violationCount: hardViolationCount,
      boundaryViolationCount,
      strictSplitCount,
      strictSplitServiceIds: [...strictSplitServiceIds].sort((a, b) => a.localeCompare(b)),
      rawPenalty: hardRawPenalty,
      byRule,
      findings: hardFindings,
    },
    advisory: {
      score: advisoryScore,
      totalPenalty: advisoryTotalPenalty,
      highPriorityCount: highPriorityAdvisoryCount,
      categories: {
        directCrossDomainWrites: {
          count: directCrossDomainTables.length,
          rawPenalty: directWritesRawPenalty,
          cappedPenalty: directWritesCappedPenalty,
          cap: SCORE_POLICY.advisoryCaps.directCrossDomainWrites,
        },
        serviceHotspots: {
          count: serviceHotspots.length,
          rawPenalty: hotspotsRawPenalty,
          cappedPenalty: hotspotsCappedPenalty,
          cap: combinedServiceCap,
        },
        crossDomainCoupling: {
          count: crossDomainSprawl.length,
          rawPenalty: sprawlRawPenalty,
          cappedPenalty: sprawlCappedPenalty,
          cap: combinedServiceCap,
        },
      },
      signals: { directCrossDomainTables, serviceHotspots, crossDomainSprawl },
      context: {
        sameDomainSharedTables,
        helperMediatedCrossDomainTables,
        retainedCoordinators,
        crossDomainNonInfraLinks,
        bidirectionalDomainPairs,
      },
    },
    coverage: {
      confidence,
      files: input.files,
      services: rawIndex.services.length,
      directLinks: rawIndex.directLinkCount,
      provisionOnlyLinks: rawIndex.provisionOnlyLinkCount,
      provisionOnlyShare,
      totalWrites,
      attributedWrites,
      unattributedWrites,
      writeAttributionRate,
      unattributedWritesOnRepoTables,
      servicesWithoutImplementation,
      unattributedSample: unattributedList.slice(0, 12),
      topLayerWiringHubs,
      notes: input.limitations.notes,
    },
    totalReasons: reasons.length,
    reasons: limitedReasons,
    trackedServices,
  }
}

export function compareScoreReports(
  baseline: ScoreReport,
  current: ScoreReport,
  baselinePath: string,
): ScoreComparison {
  const improvements: ComparisonItem[] = []
  const regressions: ComparisonItem[] = []
  const notes: ComparisonItem[] = []

  const prevFindings = new Map(baseline.hard.findings.map((f) => [f.fingerprint, f]))
  const currFindings = new Map(current.hard.findings.map((f) => [f.fingerprint, f]))
  for (const [fp, finding] of currFindings) {
    if (!prevFindings.has(fp)) {
      regressions.push({
        axis: 'hard',
        kind: 'hard-violation-added',
        subject: finding.rawRule,
        detail: `New hard "${finding.rawRule}" violation on ${finding.subject} (${finding.file}:${finding.line}): ${finding.message}`,
      })
    }
  }
  for (const [fp, finding] of prevFindings) {
    if (!currFindings.has(fp)) {
      improvements.push({
        axis: 'hard',
        kind: 'hard-violation-resolved',
        subject: finding.rawRule,
        detail: `Resolved hard "${finding.rawRule}" violation on ${finding.subject} (${finding.file}).`,
      })
    }
  }

  const prevServices = new Map(baseline.trackedServices.map((s) => [s.id, s]))
  const currServices = new Map(current.trackedServices.map((s) => [s.id, s]))
  const prevByKey = new Map<string, TrackedServiceSnapshot[]>()
  const currByKey = new Map<string, TrackedServiceSnapshot[]>()
  for (const svc of baseline.trackedServices) {
    if (svc.key !== undefined && svc.key.length > 0) {
      const list = prevByKey.get(svc.key) ?? []
      list.push(svc)
      prevByKey.set(svc.key, list)
    }
  }
  for (const svc of current.trackedServices) {
    if (svc.key !== undefined && svc.key.length > 0) {
      const list = currByKey.get(svc.key) ?? []
      list.push(svc)
      currByKey.set(svc.key, list)
    }
  }

  const movedServiceId = new Map<string, string>()
  const movedFromId = new Map<string, string>()
  for (const [id, prev] of prevServices) {
    if (currServices.has(id) || prev.key === undefined) continue
    const pg = prevByKey.get(prev.key)
    const cg = currByKey.get(prev.key)
    if (pg?.length === 1 && cg?.length === 1 && cg[0] !== undefined && !prevServices.has(cg[0].id) && !movedFromId.has(cg[0].id)) {
      movedServiceId.set(id, cg[0].id)
      movedFromId.set(cg[0].id, id)
    }
  }

  // Anti-gaming: detect shifting direct deps into Layer.provide without removing them.
  const layerShiftedServices = new Set<string>()
  for (const [id, prev] of prevServices) {
    const curr = currServices.get(movedServiceId.get(id) ?? id)
    if (curr === undefined) continue
    const currDirect = new Set(curr.directTargets)
    const currProvOnly = new Set(curr.provisionOnlyTargets)
    const shiftedTargets = prev.directTargets.filter((target) => {
      const mapped = movedServiceId.get(target) ?? target
      return !currDirect.has(mapped) && currProvOnly.has(mapped)
    })
    if (shiftedTargets.length > 0) {
      layerShiftedServices.add(id)
      layerShiftedServices.add(curr.id)
      const names = shiftedTargets.slice(0, 4).map((t) => t.split('#')[1] ?? t)
      regressions.push({
        axis: 'anti-gaming',
        kind: 'layer-provision-shift',
        subject: curr.name,
        detail: `${curr.name} moved ${plural(shiftedTargets.length, 'direct dependency', 'direct dependencies')} into Layer.provide without removing them (${names.join(', ')}).`,
      })
    }
  }

  const addedServicesByDomain = new Map<string, string[]>()
  for (const [id, curr] of currServices) {
    if (prevServices.has(id) || movedFromId.has(id)) continue
    const list = addedServicesByDomain.get(curr.domain) ?? []
    list.push(curr.name)
    addedServicesByDomain.set(curr.domain, list)
  }

  // Cross-domain writes comparison.
  const prevTables = new Map(baseline.advisory.signals.directCrossDomainTables.map((t) => [t.table, t]))
  const currTables = new Map(current.advisory.signals.directCrossDomainTables.map((t) => [t.table, t]))
  for (const [table, curr] of currTables) {
    const prev = prevTables.get(table)
    if (prev === undefined) {
      regressions.push({
        axis: 'advisory',
        kind: 'direct-cross-domain-write-added',
        subject: table,
        detail: `New unmediated cross-domain write table ${table} (${curr.directWriters.length} writers across ${curr.directDomains.join(', ')}).`,
      })
      continue
    }
    const prevWriterIds = new Set(prev.directWriters.map((w) => movedServiceId.get(w.serviceId) ?? w.serviceId))
    const addedWriters = curr.directWriters.filter((w) => !prevWriterIds.has(w.serviceId))
    if (curr.penalty > prev.penalty || curr.directDomains.length > prev.directDomains.length || curr.directWriters.length > prev.directWriters.length) {
      regressions.push({
        axis: 'advisory',
        kind: 'direct-cross-domain-write-worsened',
        subject: table,
        detail: `${table} unmediated cross-domain write surface grew (${prev.directWriters.length} -> ${curr.directWriters.length} writers).`,
      })
    } else if (curr.penalty < prev.penalty || curr.directDomains.length < prev.directDomains.length || curr.directWriters.length < prev.directWriters.length) {
      if (addedWriters.length > 0) {
        regressions.push({
          axis: 'advisory',
          kind: 'direct-cross-domain-writer-added',
          subject: table,
          detail: `${table} gained new unmediated writer(s): ${addedWriters.map((w) => w.serviceName).join(', ')}.`,
        })
      }
      improvements.push({
        axis: 'advisory',
        kind: 'direct-cross-domain-write-narrowed',
        subject: table,
        detail: `${table} unmediated cross-domain write surface narrowed (${prev.directWriters.length} -> ${curr.directWriters.length} writers).`,
      })
    } else if (addedWriters.length > 0) {
      regressions.push({
        axis: 'advisory',
        kind: 'direct-cross-domain-writer-swapped',
        subject: table,
        detail: `${table} swapped unmediated writer(s) to ${addedWriters.map((w) => w.serviceName).join(', ')}.`,
      })
    }
  }
  for (const [table] of prevTables) {
    if (!currTables.has(table)) {
      improvements.push({
        axis: 'advisory',
        kind: 'direct-cross-domain-write-resolved',
        subject: table,
        detail: `${table} no longer has unmediated writes across multiple domains.`,
      })
    }
  }

  // Hotspots & sibling-split detection.
  const prevHotspots = new Map(baseline.advisory.signals.serviceHotspots.map((s) => [s.id, s]))
  const currHotspots = new Map(current.advisory.signals.serviceHotspots.map((s) => [s.id, s]))
  for (const [id, curr] of currHotspots) {
    const prev = prevHotspots.get(movedFromId.get(id) ?? id)
    if (prev === undefined) {
      regressions.push({
        axis: 'advisory',
        kind: 'service-hotspot-added',
        subject: curr.name,
        detail: `${curr.name} entered the split hotspot watchlist (${curr.lines} lines, ${curr.directDeps} direct deps).`,
      })
    } else if (curr.penalty > prev.penalty) {
      regressions.push({
        axis: 'advisory',
        kind: 'service-hotspot-worsened',
        subject: curr.name,
        detail: `${curr.name} hotspot penalty increased (${prev.penalty} -> ${curr.penalty}).`,
      })
    } else if (curr.penalty < prev.penalty && !layerShiftedServices.has(id)) {
      improvements.push({
        axis: 'advisory',
        kind: 'service-hotspot-improved',
        subject: curr.name,
        detail: `${curr.name} hotspot penalty decreased (${prev.penalty} -> ${curr.penalty}).`,
      })
      const newSiblings = addedServicesByDomain.get(curr.domain)
      if (newSiblings !== undefined && newSiblings.length > 0) {
        notes.push({
          axis: 'anti-gaming',
          kind: 'same-domain-service-added-on-shrink',
          subject: curr.name,
          detail: `New same-domain service(s) appeared while ${curr.name} shrank (${newSiblings.join(', ')}); verify this isolated a real lifecycle.`,
        })
      }
    }
  }
  for (const [id, prev] of prevHotspots) {
    const currId = movedServiceId.get(id) ?? id
    if (!currHotspots.has(currId) && !layerShiftedServices.has(id)) {
      improvements.push({
        axis: 'advisory',
        kind: 'service-hotspot-resolved',
        subject: prev.name,
        detail: `${prev.name} left the split hotspot watchlist.`,
      })
    }
  }

  // Coverage regressions.
  const isEmpty = (current.coverage.files === 0 || current.coverage.services === 0) && baseline.coverage.services > 0
  if (isEmpty) {
    regressions.push({
      axis: 'coverage',
      kind: 'empty-scan',
      subject: 'Scan coverage',
      detail: `Current scan resolved 0 files or 0 Effect services against baseline (${baseline.coverage.services}).`,
    })
  }
  const unattributedDelta = current.coverage.unattributedWrites - baseline.coverage.unattributedWrites
  if (unattributedDelta > 0) {
    regressions.push({
      axis: 'coverage',
      kind: 'unattributed-writes-increased',
      subject: 'Scan coverage',
      detail: `Unattributed writes increased (${baseline.coverage.unattributedWrites} -> ${current.coverage.unattributedWrites}).`,
    })
  } else if (unattributedDelta < 0) {
    improvements.push({
      axis: 'coverage',
      kind: 'unattributed-writes-decreased',
      subject: 'Scan coverage',
      detail: `Unattributed writes decreased (${baseline.coverage.unattributedWrites} -> ${current.coverage.unattributedWrites}).`,
    })
  }
  if (CONFIDENCE_RANK[current.coverage.confidence] < CONFIDENCE_RANK[baseline.coverage.confidence]) {
    regressions.push({
      axis: 'coverage',
      kind: 'confidence-degraded',
      subject: 'Scan coverage',
      detail: `Scan confidence degraded from ${baseline.coverage.confidence} to ${current.coverage.confidence}.`,
    })
  }

  const deltas = {
    overall: current.scores.overall - baseline.scores.overall,
    hard: current.scores.hard - baseline.scores.hard,
    advisory: current.scores.advisory - baseline.scores.advisory,
    hardViolations: current.hard.violationCount - baseline.hard.violationCount,
    directCrossDomainTables:
      current.advisory.categories.directCrossDomainWrites.count -
      baseline.advisory.categories.directCrossDomainWrites.count,
    serviceHotspots:
      current.advisory.categories.serviceHotspots.count - baseline.advisory.categories.serviceHotspots.count,
    crossDomainSprawl:
      current.advisory.categories.crossDomainCoupling.count - baseline.advisory.categories.crossDomainCoupling.count,
    crossDomainNonInfraLinks:
      current.advisory.context.crossDomainNonInfraLinks - baseline.advisory.context.crossDomainNonInfraLinks,
    bidirectionalDomainPairs:
      current.advisory.context.bidirectionalDomainPairs - baseline.advisory.context.bidirectionalDomainPairs,
    unattributedWrites: unattributedDelta,
    provisionOnlyLinks: current.coverage.provisionOnlyLinks - baseline.coverage.provisionOnlyLinks,
  }

  const hasHardRegression = regressions.some((item) => item.axis === 'hard')
  let verdict: ComparisonVerdict
  let summary: string
  if (isEmpty || hasHardRegression || (regressions.length > 0 && improvements.length === 0)) {
    verdict = 'regressed'
    summary = `Regressed against baseline (${plural(regressions.length, 'regression')}, ${plural(improvements.length, 'improvement')}).`
  } else if (regressions.length > 0 && improvements.length > 0) {
    verdict = 'mixed'
    summary = `Mixed change: ${plural(improvements.length, 'improvement')}, but ${plural(regressions.length, 'regression')} detected.`
  } else if (improvements.length > 0) {
    verdict = 'improved'
    summary = `Improved against baseline with zero regressions (${plural(improvements.length, 'improvement')}).`
  } else {
    verdict = 'unchanged'
    summary = 'No material architectural score or boundary changes relative to baseline.'
  }

  return {
    baselinePath,
    verdict,
    summary,
    deltas,
    confidenceChange: { before: baseline.coverage.confidence, after: current.coverage.confidence },
    improvements,
    regressions,
    notes,
  }
}

const SiteSchema = Schema.Struct({ file: Schema.String, line: Schema.Number })
const AccessSchema = Schema.Struct({ file: Schema.String, line: Schema.Number, target: Schema.String, via: Schema.String })
const ProvisionSchema = Schema.Struct({
  file: Schema.String,
  line: Schema.Number,
  source: Schema.String,
  target: Schema.String,
  via: Schema.Literals(['Layer.provide', 'Layer.provideMerge']),
})
const WriteSchema = Schema.Struct({
  file: Schema.String,
  line: Schema.Number,
  offset: Schema.optionalKey(Schema.Number),
  table: Schema.String,
  operation: Schema.String,
  owner: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.Literals(['orm', 'raw-sql'])),
  helper: Schema.optionalKey(Schema.String),
  callChain: Schema.optionalKey(Schema.Array(SiteSchema)),
})

export const AuditReportSchema = Schema.Struct({
  files: Schema.Number,
  services: Schema.Array(
    Schema.Struct({
      file: Schema.String,
      line: Schema.Number,
      id: Schema.String,
      name: Schema.String,
      key: Schema.String,
      implementations: Schema.Array(Schema.Struct({ file: Schema.String, line: Schema.Number, lines: Schema.Number })),
      accesses: Schema.Array(AccessSchema),
      provisions: Schema.optionalKey(Schema.Array(ProvisionSchema)),
    }),
  ),
  consumers: Schema.optionalKey(Schema.Array(AccessSchema)),
  writes: Schema.Array(WriteSchema),
  findings: Schema.Array(
    Schema.Struct({
      file: Schema.String,
      line: Schema.Number,
      rule: Schema.String,
      message: Schema.String,
      serviceId: Schema.optionalKey(Schema.String),
      targetServiceId: Schema.optionalKey(Schema.String),
      cycleServiceIds: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  limitations: Schema.Struct({
    helperWriteMaxDepth: Schema.Number,
    unattributedWrites: Schema.Number,
    notes: Schema.Array(Schema.String),
  }),
})

const decodeAuditBaseline = Schema.decodeUnknownResult(AuditReportSchema)

export type ParseBaselineOutcome =
  | { readonly ok: true; readonly report: ScoreReport }
  | { readonly ok: false; readonly message: string }

export function parseBaselineReport(
  raw: unknown,
  config?: Partial<ResolvedEffectAuditConfig>,
): ParseBaselineOutcome {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, message: 'Baseline JSON must be an object from `popweb-audit effect --score --json` or `--json`.' }
  }
  const obj = raw as Record<string, unknown>
  if ('schemaVersion' in obj && 'scores' in obj && 'hard' in obj && 'advisory' in obj && 'coverage' in obj && 'trackedServices' in obj) {
    if (obj.schemaVersion !== SCORE_POLICY.schemaVersion) {
      return { ok: false, message: `Unsupported baseline schemaVersion ${String(obj.schemaVersion)}.` }
    }
    // SAFETY: baseline JSON produced by `scoreAudit` with matching schemaVersion.
    return { ok: true, report: raw as ScoreReport }
  }
  const decodedAudit = decodeAuditBaseline(raw)
  if (Result.isSuccess(decodedAudit)) {
    const a = decodedAudit.success
    return {
      ok: true,
      report: scoreAudit(
        {
          files: a.files,
          services: a.services.map((s) => ({
            ...s,
            implementations: [...s.implementations],
            accesses: [...s.accesses],
            ...(s.provisions !== undefined ? { provisions: [...s.provisions] } : {}),
          })),
          ...(a.consumers !== undefined ? { consumers: [...a.consumers] } : {}),
          writes: a.writes.map((w) => ({
            file: w.file,
            line: w.line,
            ...(w.offset !== undefined ? { offset: w.offset } : {}),
            table: w.table,
            operation: w.operation,
            ...(w.owner !== undefined ? { owner: w.owner } : {}),
            ...(w.source !== undefined ? { source: w.source } : {}),
            ...(w.helper !== undefined ? { helper: w.helper } : {}),
            ...(w.callChain !== undefined ? { callChain: [...w.callChain] } : {}),
          })),
          findings: a.findings,
          limitations: a.limitations,
        },
        { config },
      ),
    }
  }
  return { ok: false, message: `Invalid baseline JSON: ${decodedAudit.failure.message}` }
}

export function formatScoreReport(report: ScoreReport, displayLimit?: number): string {
  const lines: string[] = [
    `Action: ${report.action.toUpperCase()}  |  Overall: ${report.scores.overall}/100  |  Hard guardrails: ${report.scores.hard}/100 (${plural(report.hard.violationCount, 'violation')})  |  Advisory: ${report.scores.advisory}/100  |  Coverage: ${report.coverage.confidence}`,
    report.headline,
    '',
    `Stopping rule (${report.stoppingRule.canAutoStop ? 'AUTO-STOP MET' : report.action === 'review' ? 'REVIEW BEFORE STOPPING' : 'NOT MET'}): ${report.stoppingRule.summary}`,
  ]
  for (const check of report.stoppingRule.checks) {
    lines.push(`  [${check.passed ? 'PASS' : 'FAIL'}] ${check.label}: ${check.actual} (target: ${check.target})`)
  }

  lines.push('')
  lines.push('Breakdown:')
  lines.push(
    `  Hard guardrails: ${report.hard.score}/100, ${plural(report.hard.violationCount, 'violation')} (cycle: ${report.hard.byRule.cycle}, shared-write: ${report.hard.byRule['shared-write']}, repository-dependency: ${report.hard.byRule['repository-dependency']}, direct-storage: ${report.hard.byRule['direct-storage']}, strict-split: ${report.hard.byRule.split})`,
  )
  lines.push(`  Advisory health: ${report.advisory.score}/100 (-${plural(report.advisory.totalPenalty, 'pt')})`)
  lines.push(
    `    - Unmediated cross-domain table writes: ${plural(report.advisory.categories.directCrossDomainWrites.count, 'table')} (-${report.advisory.categories.directCrossDomainWrites.cappedPenalty}/${report.advisory.categories.directCrossDomainWrites.cap} pts)`,
  )
  lines.push(
    `    - Near-threshold service hotspots: ${plural(report.advisory.categories.serviceHotspots.count, 'service')} (-${report.advisory.categories.serviceHotspots.cappedPenalty} pts)`,
  )
  lines.push(
    `    - Broad cross-domain sprawl: ${plural(report.advisory.categories.crossDomainCoupling.count, 'service')} (-${report.advisory.categories.crossDomainCoupling.cappedPenalty} pts)`,
  )
  lines.push(
    `    - Exempted collaboration/coordinators (0 pts): ${plural(report.advisory.context.sameDomainSharedTables, 'same-domain shared table')}, ${plural(report.advisory.context.helperMediatedCrossDomainTables, 'mediated cross-domain table')}, ${plural(report.advisory.context.retainedCoordinators.length, 'retained coordinator')}`,
  )
  lines.push(
    `  Scan coverage (${report.coverage.confidence}): ${report.coverage.files} files, ${report.coverage.services} Effect services (${report.coverage.servicesWithoutImplementation} without static impl), ${report.coverage.directLinks} direct links, ${report.coverage.provisionOnlyLinks} layer-provision-only links (${formatPercent(report.coverage.provisionOnlyShare)}), ${report.coverage.attributedWrites}/${report.coverage.totalWrites} writes attributed (${formatPercent(report.coverage.writeAttributionRate)}, ${report.coverage.unattributedWrites} unattributed)`,
  )

  if (report.comparison !== undefined) {
    const cmp = report.comparison
    lines.push('')
    lines.push(`Baseline comparison (${cmp.verdict.toUpperCase()}) vs ${cmp.baselinePath}: ${cmp.summary}`)
    lines.push(
      `  Deltas: overall ${formatSigned(cmp.deltas.overall)}, hard ${formatSigned(cmp.deltas.hard)} (${formatSigned(cmp.deltas.hardViolations)} violations), advisory ${formatSigned(cmp.deltas.advisory)}, cross-domain write tables ${formatSigned(cmp.deltas.directCrossDomainTables)}, hotspots ${formatSigned(cmp.deltas.serviceHotspots)}, sprawl ${formatSigned(cmp.deltas.crossDomainSprawl)}, unattributed writes ${formatSigned(cmp.deltas.unattributedWrites)}`,
    )
    if (cmp.regressions.length > 0) {
      lines.push('  Regressions:')
      for (const item of cmp.regressions) lines.push(`    - [${item.axis}] ${item.detail}`)
    }
    if (cmp.improvements.length > 0) {
      lines.push('  Improvements:')
      for (const item of cmp.improvements) lines.push(`    - [${item.axis}] ${item.detail}`)
    }
    if (cmp.notes.length > 0) {
      lines.push('  Notes:')
      for (const item of cmp.notes) lines.push(`    - [${item.axis}] ${item.detail}`)
    }
  }

  const shown = displayLimit !== undefined ? report.reasons.slice(0, displayLimit) : report.reasons.slice(0, 12)
  if (shown.length > 0) {
    lines.push('')
    lines.push(`Ranked reasons (${shown.length} of ${report.totalReasons}):`)
    for (const reason of shown) {
      const pts = reason.points > 0 ? ` (-${plural(reason.points, 'pt')})` : ''
      lines.push(`  [${reason.tier}/${reason.priority}] ${reason.subject}${pts}: ${reason.summary}`)
      if (reason.evidence.sites !== undefined && reason.evidence.sites.length > 0) {
        const preview = reason.evidence.sites.slice(0, 3).join('; ')
        const extra = reason.evidence.sites.length > 3 ? ` (+${reason.evidence.sites.length - 3} more)` : ''
        lines.push(`    Evidence: ${preview}${extra}`)
      }
      lines.push(`    Next: ${reason.guidance}`)
      lines.push(`    Inspect: ${reason.evidence.followUpCommand}`)
    }
    if (report.totalReasons > shown.length) {
      lines.push(`  … and ${report.totalReasons - shown.length} more (pass --limit ${report.totalReasons} or --json)`)
    }
  } else {
    lines.push('')
    lines.push('Ranked reasons: none (no hard violations, advisory hotspots, or coverage warnings).')
  }

  if (report.advisory.context.retainedCoordinators.length > 0) {
    lines.push('')
    lines.push(
      `Retained coordinators (0 pts): ${report.advisory.context.retainedCoordinators.map((c) => `${c.name} (${c.directDeps} deps, ${c.lines}L)`).join(', ')}`,
    )
  }

  return lines.join('\n')
}

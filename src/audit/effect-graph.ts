/**
 * Service graph indexing and querying for `@popcomputer/web/audit`.
 *
 * Service identity is `file#name`. Direct `yield*` / `Effect.service` reads and
 * `Layer.provide` / `Layer.provideMerge` provisions are tracked separately so
 * layer wiring never falsely inflates direct-dependency split thresholds.
 */

import { defaultDomainOf, defaultIsRepositoryName } from './config.js'
import type { Access, Provision, Service, Site, Write } from './effect-scan.js'

export interface AuditFinding extends Site {
  readonly serviceId: string
  readonly targetServiceId?: string
  readonly cycleServiceIds?: ReadonlyArray<string>
  readonly rule: string
  readonly message: string
}

export interface ServiceReportNode extends Service {
  readonly accesses: ReadonlyArray<Access>
  readonly provisions?: ReadonlyArray<Provision>
}

export interface TableWriterSummary {
  readonly serviceId: string
  readonly serviceName: string
  readonly domain: string
  readonly isRepository: boolean
  readonly hasDirectWrite: boolean
  readonly operations: ReadonlyArray<string>
  readonly sources: ReadonlyArray<string>
  readonly writes: ReadonlyArray<Write>
}

export type SharedTableClassification = 'repository-violation' | 'cross-domain-review' | 'same-domain-review'

export interface MultiWriterTable {
  readonly table: string
  readonly classification: SharedTableClassification
  readonly severity: 'violation' | 'review'
  readonly domains: ReadonlyArray<string>
  readonly writerCount: number
  readonly siteCount: number
  readonly writers: ReadonlyArray<TableWriterSummary>
  readonly unattributedWrites: ReadonlyArray<Write>
}

export interface IndexedWriteSite extends Write {
  readonly attributions: ReadonlyArray<Write>
}

export interface IndexedService extends Service {
  readonly accesses: ReadonlyArray<Access>
  readonly provisions: ReadonlyArray<Provision>
  readonly domain: string
  readonly callers: Map<string, Access>
  readonly dependencies: Map<string, Access>
  readonly layerCallers: Map<string, Provision>
  readonly layerDependencies: Map<string, Provision>
  readonly provisionOnlyCallers: Map<string, Provision>
  readonly provisionOnlyDependencies: Map<string, Provision>
  readonly writes: Write[]
  readonly sharedTables: MultiWriterTable[]
  readonly largest: (Site & { readonly lines: number }) | undefined
  readonly issues: ReadonlyArray<AuditFinding>
}

export interface IndexedLink {
  readonly source: IndexedService
  readonly target: IndexedService
  readonly kind: 'direct' | 'layer-provision' | 'both'
  readonly site: Access | Provision
  readonly sites: ReadonlyArray<Access>
  readonly provisionSites: ReadonlyArray<Provision>
  readonly cross: boolean
}

export interface IndexedGraph {
  readonly services: ReadonlyArray<IndexedService>
  readonly byId: ReadonlyMap<string, IndexedService>
  readonly links: ReadonlyArray<IndexedLink>
  readonly directLinkCount: number
  readonly provisionOnlyLinkCount: number
  readonly sharedTables: ReadonlyArray<MultiWriterTable>
  readonly writeSites: ReadonlyArray<IndexedWriteSite>
  readonly outgoing: ReadonlyMap<IndexedService, ReadonlyArray<IndexedLink>>
  readonly incoming: ReadonlyMap<IndexedService, ReadonlyArray<IndexedLink>>
}

export type GraphQueryMode = 'split' | 'cross' | 'issues' | 'writes' | 'all'

export interface GraphQuery {
  readonly mode: GraphQueryMode
  readonly focus?: string
  readonly from?: string
  readonly to?: string
  readonly search?: string
  readonly minDeps?: number
  readonly minLines?: number
  readonly limit?: number
}

export interface GraphIndexOptions {
  readonly domainOf?: (file: string) => string
  readonly isRepositoryName?: (name: string) => boolean
}

const SEVERITY_RANK: Readonly<Record<SharedTableClassification, number>> = {
  'repository-violation': 3,
  'cross-domain-review': 2,
  'same-domain-review': 1,
}

function groupByMap<T, K>(items: ReadonlyArray<T>, keyFn: (item: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>()
  for (const item of items) {
    const key = keyFn(item)
    const list = map.get(key)
    if (list === undefined) map.set(key, [item])
    else list.push(item)
  }
  return map
}

function summarizeSharedTables(
  byId: ReadonlyMap<string, IndexedService>,
  writes: ReadonlyArray<Write>,
  writeSites: ReadonlyArray<IndexedWriteSite>,
  isRepo: (name: string) => boolean,
): MultiWriterTable[] {
  const sitesByTable = groupByMap(writeSites, (site) => site.table)
  const ownedByTable = new Map<string, Write[]>()
  const unattributedByTable = new Map<string, Write[]>()

  for (const write of writes) {
    if (write.owner !== undefined && byId.has(write.owner)) {
      const list = ownedByTable.get(write.table) ?? []
      list.push(write)
      ownedByTable.set(write.table, list)
    } else if (write.owner === undefined) {
      const list = unattributedByTable.get(write.table) ?? []
      list.push(write)
      unattributedByTable.set(write.table, list)
    }
  }

  const sharedTables: MultiWriterTable[] = []
  for (const [table, tableWrites] of ownedByTable) {
    const byOwner = groupByMap(tableWrites, (w) => w.owner ?? '')
    if (byOwner.size < 2) continue
    const writers: TableWriterSummary[] = []
    for (const [serviceId, ownerWrites] of byOwner) {
      const service = byId.get(serviceId)
      if (service === undefined) continue
      const sorted = [...ownerWrites].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
      writers.push({
        serviceId,
        serviceName: service.name,
        domain: service.domain,
        isRepository: isRepo(service.name),
        hasDirectWrite: sorted.some((w) => w.helper === undefined),
        operations: [...new Set(sorted.map((w) => w.operation))].sort((a, b) => a.localeCompare(b)),
        sources: [...new Set(sorted.map((w) => w.source ?? 'orm'))].sort((a, b) => a.localeCompare(b)),
        writes: sorted,
      })
    }

    writers.sort((a, b) => {
      const directRepo = Number(b.isRepository && b.hasDirectWrite) - Number(a.isRepository && a.hasDirectWrite)
      if (directRepo !== 0) return directRepo
      const repo = Number(b.isRepository) - Number(a.isRepository)
      if (repo !== 0) return repo
      const domain = a.domain.localeCompare(b.domain)
      if (domain !== 0) return domain
      return a.serviceId.localeCompare(b.serviceId)
    })

    const domains = [...new Set(writers.map((w) => w.domain))].sort((a, b) => a.localeCompare(b))
    const directRepoWriters = writers.filter((w) => w.isRepository && w.hasDirectWrite)
    const hasRepositoryViolation = directRepoWriters.some((repo) => {
      const repoFile = byId.get(repo.serviceId)?.file
      return writers.some(
        (other) =>
          other.serviceId !== repo.serviceId &&
          other.writes.some((w) => w.helper === undefined || w.file !== repoFile),
      )
    })

    const classification: SharedTableClassification = hasRepositoryViolation
      ? 'repository-violation'
      : domains.length > 1
        ? 'cross-domain-review'
        : 'same-domain-review'

    sharedTables.push({
      table,
      classification,
      severity: hasRepositoryViolation ? 'violation' : 'review',
      domains,
      writerCount: writers.length,
      siteCount: sitesByTable.get(table)?.length ?? 0,
      writers,
      unattributedWrites: unattributedByTable.get(table) ?? [],
    })
  }

  sharedTables.sort((a, b) => {
    const rank = SEVERITY_RANK[b.classification] - SEVERITY_RANK[a.classification]
    if (rank !== 0) return rank
    const count = b.writerCount - a.writerCount
    if (count !== 0) return count
    return a.table.localeCompare(b.table)
  })
  return sharedTables
}

export function indexGraph(
  raw: ReadonlyArray<ServiceReportNode>,
  findings: ReadonlyArray<AuditFinding>,
  writes: ReadonlyArray<Write> = [],
  options: GraphIndexOptions = {},
): IndexedGraph {
  const domainOf = options.domainOf ?? defaultDomainOf
  const isRepo = options.isRepositoryName ?? defaultIsRepositoryName

  const services: IndexedService[] = raw.map((s) => ({
    ...s,
    provisions: s.provisions ?? [],
    domain: domainOf(s.file),
    callers: new Map(),
    dependencies: new Map(),
    layerCallers: new Map(),
    layerDependencies: new Map(),
    provisionOnlyCallers: new Map(),
    provisionOnlyDependencies: new Map(),
    writes: [],
    sharedTables: [],
    largest: [...s.implementations].sort((a, b) => b.lines - a.lines)[0],
    issues: findings.filter((f) => f.serviceId === s.id),
  }))

  const byId = new Map(services.map((s) => [s.id, s]))

  for (const write of writes) {
    if (write.owner !== undefined) {
      byId.get(write.owner)?.writes.push(write)
    }
  }

  const bySite = groupByMap(writes, (w) => JSON.stringify([w.file, w.line, w.offset, w.table, w.operation]))
  const writeSites: IndexedWriteSite[] = Array.from(bySite.values(), (attributions) => ({
    ...attributions[0]!,
    attributions,
  }))
  const sharedTables = summarizeSharedTables(byId, writes, writeSites, isRepo)

  for (const entry of sharedTables) {
    for (const writer of entry.writers) {
      byId.get(writer.serviceId)?.sharedTables.push(entry)
    }
  }

  const links: IndexedLink[] = []
  let directLinkCount = 0
  let provisionOnlyLinkCount = 0

  for (const source of services) {
    const directByTarget = groupByMap(source.accesses, (a) => a.target)
    const provByTarget = groupByMap(source.provisions, (p) => p.target)
    const targetIds = new Set([...directByTarget.keys(), ...provByTarget.keys()])

    for (const id of targetIds) {
      const target = byId.get(id)
      if (target === undefined) continue
      const sites = directByTarget.get(id) ?? []
      const provisionSites = provByTarget.get(id) ?? []
      const hasDirect = sites.length > 0
      const hasProvision = provisionSites.length > 0
      const kind: IndexedLink['kind'] = hasDirect && hasProvision ? 'both' : hasDirect ? 'direct' : 'layer-provision'

      if (hasDirect) {
        directLinkCount += 1
        source.dependencies.set(id, sites[0]!)
        target.callers.set(source.id, sites[0]!)
      } else if (hasProvision) {
        provisionOnlyLinkCount += 1
        source.provisionOnlyDependencies.set(id, provisionSites[0]!)
        target.provisionOnlyCallers.set(source.id, provisionSites[0]!)
      }
      if (hasProvision) {
        source.layerDependencies.set(id, provisionSites[0]!)
        target.layerCallers.set(source.id, provisionSites[0]!)
      }
      links.push({
        source,
        target,
        kind,
        site: sites[0] ?? provisionSites[0]!,
        sites,
        provisionSites,
        cross: source.domain !== target.domain,
      })
    }
  }

  return {
    services,
    byId,
    links,
    directLinkCount,
    provisionOnlyLinkCount,
    sharedTables,
    writeSites,
    outgoing: groupByMap(links, (e) => e.source),
    incoming: groupByMap(links, (e) => e.target),
  }
}

export function queryGraph(
  { services, byId, links, outgoing, sharedTables }: IndexedGraph,
  { mode, focus, from, to, search = '', minDeps = 8, minLines = 900, limit }: GraphQuery,
): {
  readonly results: ReadonlyArray<IndexedService>
  readonly connections: ReadonlyArray<IndexedLink>
  readonly sharedTables: ReadonlyArray<MultiWriterTable>
  readonly total: number
} {
  if (focus !== undefined) {
    const s = byId.get(focus)
    if (s === undefined) return { results: [], connections: [], sharedTables: [], total: 0 }
    const ids = new Set([
      s.id,
      ...s.callers.keys(),
      ...s.dependencies.keys(),
      ...s.layerCallers.keys(),
      ...s.layerDependencies.keys(),
    ])
    const connections = links.filter((e) => ids.has(e.source.id) && ids.has(e.target.id))
    return { results: [s], connections, sharedTables: s.sharedTables, total: 1 }
  }

  const term = search.trim().toLowerCase()
  const relevant = (e: IndexedLink) => mode !== 'cross' || (e.cross && (to === undefined || e.target.domain === to))
  const candidates: Array<{ readonly s: IndexedService; readonly score: number; readonly secondary: number }> = []

  for (const s of services) {
    if (from !== undefined && s.domain !== from) continue
    const matchesService = term === '' || [s.id, s.key, s.name].some((v) => v.toLowerCase().includes(term))
    const matchingTables =
      mode === 'writes'
        ? s.sharedTables.filter((t) => matchesService || t.table.toLowerCase().includes(term))
        : s.sharedTables
    if (mode === 'writes') {
      if (matchingTables.length === 0) continue
    } else if (!matchesService) {
      continue
    }

    const lines = s.largest?.lines ?? 0
    if (mode === 'split' && s.dependencies.size < minDeps && lines < minLines) continue
    if (mode === 'issues' && s.issues.length === 0) continue
    const selected = (outgoing.get(s) ?? []).filter(relevant)
    if (mode === 'cross' && selected.length === 0) continue

    let score: number
    let secondary: number
    if (mode === 'cross') {
      score = new Set(selected.map((e) => e.target.domain)).size
      secondary = selected.length
    } else if (mode === 'issues') {
      score = s.issues.length
      secondary = lines
    } else if (mode === 'writes') {
      score = Math.max(...matchingTables.map((t) => SEVERITY_RANK[t.classification]))
      secondary = matchingTables.length * 1000 + s.writes.length
    } else {
      score = s.dependencies.size
      secondary = lines
    }
    candidates.push({ s, score, secondary })
  }

  candidates.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score
    if (a.secondary !== b.secondary) return b.secondary - a.secondary
    return a.s.id.localeCompare(b.s.id)
  })

  const results = (limit === undefined ? candidates : candidates.slice(0, limit)).map(({ s }) => s)
  const roots = new Set(results)

  if (mode === 'writes') {
    const matchedTables = sharedTables.filter((t) =>
      t.writers.some((w) => {
        const s = byId.get(w.serviceId)
        if (s === undefined || !roots.has(s)) return false
        if (term === '') return true
        const matchesService = [s.id, s.key, s.name].some((v) => v.toLowerCase().includes(term))
        return matchesService || t.table.toLowerCase().includes(term)
      }),
    )
    const coWriters = new Set(results)
    for (const t of matchedTables) {
      for (const w of t.writers) {
        const node = byId.get(w.serviceId)
        if (node !== undefined) coWriters.add(node)
      }
    }
    const connections = links.filter((e) => coWriters.has(e.source) && coWriters.has(e.target))
    return { results, connections, sharedTables: matchedTables, total: candidates.length }
  }

  return {
    results,
    connections: links.filter((e) => roots.has(e.source) && relevant(e)),
    sharedTables: [],
    total: candidates.length,
  }
}

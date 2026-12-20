/**
 * Review rules, graph queries, tree formatting, snapshot restoration, and interactive HTML explorer
 * for `@popcomputer/web/audit`.
 */

import { Effect, Graph, Option, Schema } from 'effect'
import { resolveAuditConfig, type EffectAuditConfig, type ResolvedEffectAuditConfig } from './config.js'
import { indexGraph, queryGraph, type AuditFinding, type GraphQuery, type ServiceReportNode } from './effect-graph.js'
import { MAX_HELPER_DEPTH, type Access, type Audit, type Provision, type Service, type Site, type Write } from './effect-scan.js'
import { AuditReportSchema, compareScoreReports, scoreAudit, type ScoreReport } from './effect-score.js'

const location = (site: Site) => `${site.file}:${site.line}`
const nodeAt = (graph: Audit['graph'], index: Graph.NodeIndex) => Option.getOrThrow(Graph.getNode(graph, index))
const edgeAt = (graph: Audit['graph'], index: Graph.EdgeIndex) => Option.getOrThrow(Graph.getEdge(graph, index))

export type AuditInput = Omit<Audit, 'provisions' | 'sourceFiles'> & {
  readonly provisions?: ReadonlyArray<Provision>
  readonly sourceFiles?: ReadonlyArray<string>
}

export class AuditInputError extends Schema.TaggedError<AuditInputError>()('AuditInputError', {
  message: Schema.String,
}) {}

export function auditLimitations(writes: ReadonlyArray<Write>) {
  const unattributedWrites = writes.filter((w) => w.owner === undefined).length
  return {
    helperWriteMaxDepth: MAX_HELPER_DEPTH,
    unattributedWrites,
    notes: [
      `Top-level helper writes are attributed across static calls and yield* references up to ${MAX_HELPER_DEPTH} hops; dynamic/polymorphic callbacks and deeper chains remain unattributed rather than guessed.`,
      'Drizzle ORM writes match .insert/.update/.delete calls against pgTable/sqliteTable/mysqlTable declarations, including inside dbMutation/dbTransaction/dbBatch.',
      'Raw SQL detection matches static sql`...` INSERT/UPDATE/DELETE statements targeting declared Drizzle table names.',
      'Layer composition edges use TypeScript Layer<ROut, E, RIn> types across Layer.provide/provideMerge/merge/mergeAll; sibling merges do not add dependencies and provision-only edges do not inflate split counts.',
    ],
  }
}

function formatWriteDetail(write: Write): string {
  const op = write.source === 'raw-sql' ? `raw-sql ${write.operation}` : write.operation
  const helper =
    write.helper !== undefined
      ? ` via ${write.helper}${write.callChain !== undefined && write.callChain.length > 0 ? ` (${write.callChain.map(location).join(' → ')})` : ''}`
      : ''
  return `${op} ${write.table} at ${location(write)}${helper}`
}

/** Run the 5 hard architectural rules (`cycle`, `shared-write`, `repository-dependency`, `split`, `direct-storage`). */
export function reviewEffectAudit(
  { graph, consumers, writes }: AuditInput,
  config: ResolvedEffectAuditConfig = resolveAuditConfig(process.cwd()),
): AuditFinding[] {
  const findings: AuditFinding[] = []
  const byId = new Map(Array.from(graph, ([, service]) => [service.id, service]))

  const report = (
    rule: string,
    serviceId: string,
    site: Site,
    message: string,
    extra?: { readonly targetServiceId?: string; readonly cycleServiceIds?: ReadonlyArray<string> },
  ) => {
    findings.push({
      rule,
      serviceId,
      ...(extra?.targetServiceId !== undefined ? { targetServiceId: extra.targetServiceId } : {}),
      ...(extra?.cycleServiceIds !== undefined ? { cycleServiceIds: extra.cycleServiceIds } : {}),
      file: site.file,
      line: site.line,
      message,
    })
  }

  for (const access of consumers) {
    const target = byId.get(access.target)
    if (target === undefined || !config.isHandlerFile(access.file)) continue
    if (config.storageServiceNames.has(target.name) || config.isRepositoryName(target.name)) {
      report(
        'direct-storage',
        target.id,
        access,
        `Handler accesses ${target.name} via ${access.via}. Check whether a domain service should own this operation.`,
      )
    }
  }

  for (const [index, service] of graph) {
    const count = Graph.successors(graph, index).length
    const largest = [...service.implementations].sort((a, b) => b.lines - a.lines)[0]
    if (largest !== undefined && (count >= 10 || largest.lines >= 1000)) {
      report(
        'split',
        service.id,
        largest,
        `${service.name} — ${count} direct ${count === 1 ? 'dependency' : 'dependencies'}, ${largest.lines} lines in its largest implementation.`,
      )
    }
    if (config.isRepositoryName(service.name)) {
      for (const edge of Graph.outgoingEdges(graph, index)) {
        const { data: access, target: next } = edgeAt(graph, edge)
        const target = nodeAt(graph, next)
        if (target.name.endsWith('Service')) {
          report(
            'repository-dependency',
            service.id,
            access,
            `${service.name} depends on ${target.name}. Check the direction of this dependency.`,
            { targetServiceId: target.id },
          )
        }
      }
    }
  }

  const repositoryWrites = new Map<string, Write>()
  for (const write of writes) {
    if (
      write.owner !== undefined &&
      write.helper === undefined &&
      config.isRepositoryName(byId.get(write.owner)?.name ?? '') &&
      !repositoryWrites.has(write.table)
    ) {
      repositoryWrites.set(write.table, write)
    }
  }

  const seen = new Set<string>()
  for (const write of writes) {
    const other = repositoryWrites.get(write.table)
    if (write.owner === undefined || other?.owner === undefined || other.owner === write.owner) continue
    const repo = byId.get(other.owner)
    if (write.helper !== undefined && repo !== undefined && write.file === repo.file) continue
    const key = `${write.owner}#${write.table}`
    if (seen.has(key)) continue
    seen.add(key)
    const caller = byId.get(write.owner)?.name ?? write.owner
    const op = write.source === 'raw-sql' ? `raw SQL ${write.operation}` : write.operation
    const via = write.helper !== undefined ? ` via ${write.helper}` : ''
    report(
      'shared-write',
      write.owner,
      write,
      `${caller} calls ${op} on ${write.table}${via}. ${repo?.name ?? other.owner} also writes it at ${location(other)}.`,
      { targetServiceId: other.owner },
    )
  }

  for (const component of Graph.stronglyConnectedComponents(graph)) {
    const first = component[0]
    if (first === undefined || (component.length === 1 && !Graph.hasEdge(graph, first, first))) continue
    const cycle = Graph.findCycle(Graph.inducedSubgraph(graph, component))
    if (Option.isNone(cycle)) continue
    const closing = cycle.value.edges.at(-1)
    if (closing !== undefined) {
      const edge = edgeAt(graph, closing)
      report(
        'cycle',
        nodeAt(graph, edge.source).id,
        edge.data,
        cycle.value.path.map((index) => nodeAt(graph, index).name).join(' → '),
        { cycleServiceIds: cycle.value.path.map((index) => nodeAt(graph, index).id) },
      )
    }
  }

  return findings
}

const resolveRoot = (graph: Audit['graph'], name: string) =>
  Effect.gen(function* () {
    const matches = Graph.findNodes(graph, (service) => service.name === name || service.id === name)
    const root = matches[0]
    if (root === undefined) return yield* new AuditInputError({ message: `Unknown service ${name}` })
    if (matches.length > 1) {
      const ids = matches.map((index) => nodeAt(graph, index).id)
      return yield* new AuditInputError({ message: `Choose a qualified service ID from ${ids.join(', ')}` })
    }
    return root
  })

export const formatDependencyTree = (graph: Audit['graph'], name: string) =>
  Effect.gen(function* () {
    const root = yield* resolveRoot(graph, name)
    const expanded = new Set<Graph.NodeIndex>()
    const service = nodeAt(graph, root)
    const lines = [`${service.name} at ${location(service)}`]
    const renderChildren = (parent: Graph.NodeIndex, indent: string) => {
      expanded.add(parent)
      for (const child of Graph.successors(graph, parent)) {
        const first = Graph.edgesBetween(graph, parent, child)[0]
        if (first === undefined) continue
        const access = edgeAt(graph, first).data
        const repeated = expanded.has(child)
        lines.push(`${indent}${nodeAt(graph, child).name} (${access.via} at ${location(access)})${repeated ? ' [see above]' : ''}`)
        if (!repeated) renderChildren(child, `${indent}  `)
      }
    }
    renderChildren(root, '  ')
    return lines.join('\n')
  })

export function buildReportData(
  result: AuditInput,
  config: ResolvedEffectAuditConfig = resolveAuditConfig(process.cwd()),
) {
  const { files, graph, consumers, writes, provisions = [] } = result
  const provisionsBySource = new Map<string, Provision[]>()
  for (const provision of provisions) {
    const list = provisionsBySource.get(provision.source) ?? []
    list.push(provision)
    provisionsBySource.set(provision.source, list)
  }
  const services: ServiceReportNode[] = Array.from(graph, ([index, service]) => ({
    ...service,
    accesses: Graph.outgoingEdges(graph, index).map((edge) => edgeAt(graph, edge).data),
    provisions: provisionsBySource.get(service.id) ?? [],
  }))
  return {
    files,
    services,
    consumers,
    writes,
    findings: reviewEffectAudit(result, config),
    limitations: auditLimitations(writes),
  }
}

export function buildJsonReport(
  result: AuditInput,
  config: ResolvedEffectAuditConfig = resolveAuditConfig(process.cwd()),
) {
  const data = buildReportData(result, config)
  const { sharedTables, writeSites, provisionOnlyLinkCount } = indexGraph(
    data.services,
    data.findings,
    data.writes,
    { domainOf: config.domainOf, isRepositoryName: config.isRepositoryName },
  )
  return {
    ...data,
    provisions: result.provisions ?? [],
    sharedTables,
    writeSiteCount: writeSites.length,
    provisionOnlyLinkCount,
  }
}

export const buildGraphReport = (
  result: AuditInput,
  query: GraphQuery,
  config: ResolvedEffectAuditConfig = resolveAuditConfig(process.cwd()),
) =>
  Effect.gen(function* () {
    const { services, files, consumers, writes, limitations, findings } = buildReportData(result, config)
    const index = indexGraph(services, findings, writes, {
      domainOf: config.domainOf,
      isRepositoryName: config.isRepositoryName,
    })
    const focus =
      query.focus === undefined
        ? undefined
        : nodeAt(result.graph, yield* resolveRoot(result.graph, query.focus)).id
    const { results, connections, sharedTables, total } = queryGraph(index, { ...query, focus })
    const coWriters =
      query.mode === 'writes'
        ? sharedTables.flatMap((t) =>
            t.writers.flatMap((w) => {
              const s = index.byId.get(w.serviceId)
              return s === undefined ? [] : [s]
            }),
          )
        : []
    const included = new Set([...results, ...connections.flatMap((e) => [e.source, e.target]), ...coWriters])

    return {
      files,
      mode: focus !== undefined ? ('focus' as const) : query.mode,
      totalMatches: total,
      matches: results.map((s) => s.id),
      nodes: [...included].map((s) => ({
        id: s.id,
        name: s.name,
        domain: s.domain,
        file: s.file,
        line: s.line,
        callers: s.callers.size,
        dependencies: s.dependencies.size,
        layerCallers: s.layerCallers.size,
        layerDependencies: s.layerDependencies.size,
        provisionOnlyDependencies: s.provisionOnlyDependencies.size,
        writes: s.writes.length,
        sharedTables: s.sharedTables.map((t) => ({
          table: t.table,
          classification: t.classification,
          severity: t.severity,
          writerCount: t.writerCount,
          siteCount: t.siteCount,
        })),
        largest: s.largest ?? null,
        findings: s.issues,
      })),
      edges: connections.map(({ source, target, sites, provisionSites, kind, cross }) => ({
        source: source.id,
        target: target.id,
        cross,
        kind,
        sites: sites.map(({ file, line, via }) => ({ file, line, via })),
        provisionSites: provisionSites.map(({ file, line, via }) => ({ file, line, via })),
      })),
      ...(focus !== undefined
        ? {
            consumers: consumers.filter((access) => access.target === focus),
            writes: writes.filter((write) => write.owner === focus),
          }
        : {}),
      ...(focus !== undefined || query.mode === 'writes' ? { sharedTables } : {}),
      limitations,
    }
  })

export function formatGraphReport(report: Effect.Success<ReturnType<typeof buildGraphReport>>): string {
  const summary = [
    `${report.matches.length} of ${report.totalMatches} matches, ${report.nodes.length} nodes, ${report.edges.length} links`,
  ]
  const names = new Map(report.nodes.map((s) => [s.id, s.name]))
  for (const s of report.nodes.slice(0, report.matches.length)) {
    const layerNote = s.provisionOnlyDependencies > 0 ? ` (+${s.provisionOnlyDependencies} layer)` : ''
    const writesNote = s.writes > 0 ? ` · ${s.writes} ${s.writes === 1 ? 'write' : 'writes'}` : ''
    summary.push(
      `${s.id}  ${s.dependencies} deps${layerNote} · ${s.callers} ${s.callers === 1 ? 'caller' : 'callers'} · ${s.largest?.lines ?? '—'} lines${writesNote}`,
    )
    for (const issue of s.findings) summary.push(`  [${issue.rule}] ${location(issue)}  ${issue.message}`)
  }
  if (report.mode === 'focus' || report.mode === 'cross') {
    for (const { source, target, kind, sites, provisionSites } of report.edges) {
      const parts: string[] = []
      if (sites.length > 0) parts.push(sites.map((s) => `${s.via} ${location(s)}`).join(', '))
      if (provisionSites.length > 0) parts.push(provisionSites.map((s) => `${s.via} ${location(s)}`).join(', '))
      const tag = kind === 'direct' ? '' : ` [${kind}]`
      summary.push(`  ${names.get(source)} → ${names.get(target)}${tag}  ${parts.join(' ; ')}`)
    }
  }
  if (report.mode === 'focus' && report.consumers !== undefined && report.consumers.length > 0) {
    summary.push(`External consumers (${report.consumers.length}):`)
    for (const consumer of report.consumers) summary.push(`  ${consumer.via} ${location(consumer)}`)
  }
  if (report.mode === 'focus' && report.writes !== undefined && report.writes.length > 0) {
    summary.push(`Writes (${report.writes.length}):`)
    for (const write of report.writes) summary.push(`  ${formatWriteDetail(write)}`)
  }
  if ((report.mode === 'focus' || report.mode === 'writes') && report.sharedTables !== undefined && report.sharedTables.length > 0) {
    summary.push(`Shared tables (${report.sharedTables.length}):`)
    for (const table of report.sharedTables) {
      summary.push(
        `  [${table.classification}] ${table.table} (${table.siteCount} ${table.siteCount === 1 ? 'site' : 'sites'}, ${table.writerCount} writers across ${table.domains.join(', ')})`,
      )
      for (const writer of table.writers) {
        const sites = writer.writes.map((w) => {
          const prefix = w.source === 'raw-sql' ? 'raw-sql ' : ''
          const helper = w.helper !== undefined ? ` via ${w.helper}` : ''
          return `${prefix}${w.operation} ${location(w)}${helper}`
        })
        summary.push(`    ${writer.serviceName} (${writer.domain}): ${sites.join(', ')}`)
      }
    }
  }
  return summary.join('\n')
}

export function buildScoreReport(
  result: AuditInput,
  options: {
    readonly limit?: number
    readonly snapshot?: string
    readonly baseline?: { readonly path: string; readonly report: ScoreReport }
    readonly config?: ResolvedEffectAuditConfig
  } = {},
): ScoreReport {
  const config = options.config ?? resolveAuditConfig(process.cwd())
  const { files, services, consumers, writes, findings, limitations } = buildReportData(result, config)
  const report = scoreAudit(
    { files, services, consumers, writes, findings, limitations },
    { limit: options.limit, snapshot: options.snapshot, config },
  )
  if (options.baseline === undefined) return report
  return {
    ...report,
    comparison: compareScoreReports(options.baseline.report, report, options.baseline.path),
  }
}

export function scoreCheckFailures({ scores, coverage }: ScoreReport): string[] {
  const failures: string[] = []
  for (const axis of ['overall', 'hard', 'advisory'] as const) {
    if (scores[axis] !== 100) failures.push(`${axis} score is ${scores[axis]}/100 (required 100)`)
  }
  if (coverage.confidence !== 'high') failures.push(`scan confidence is ${coverage.confidence} (required high)`)
  if (coverage.totalWrites === 0) failures.push('scan found no write sites')
  if (coverage.unattributedWrites > 0) {
    failures.push(`unattributed writes: ${coverage.unattributedWrites} (required 0)`)
    for (const site of coverage.unattributedSample) {
      failures.push(`  ${location(site)} ${site.operation} ${site.table}`)
    }
  }
  return failures
}

const decodeSnapshot = Schema.decodeUnknownEffect(AuditReportSchema)

export const restoreAuditSnapshot = (raw: unknown, path: string) =>
  Effect.gen(function* () {
    const invalid = (detail: string) =>
      new AuditInputError({ message: `Invalid snapshot ${path}. Use \`popweb-audit effect --json\`. ${detail}` })
    const data = yield* decodeSnapshot(raw).pipe(Effect.mapError((error) => invalid(error.message)))
    if (data.consumers === undefined) return yield* invalid('Missing consumers')
    if (data.services.length === 0) return yield* invalid('No Effect services resolved')
    const graph = Graph.beginMutation(Graph.directed<Service, Access>())
    const ids = new Map<string, Graph.NodeIndex>()
    const provisions: Provision[] = []
    for (const { id, name, key, file, line, implementations } of data.services) {
      if (ids.has(id)) return yield* invalid(`Duplicate service ${id}`)
      ids.set(id, Graph.addNode(graph, { id, name, key, file, line, implementations: [...implementations] }))
    }
    for (const service of data.services) {
      const source = ids.get(service.id)!
      for (const access of service.accesses) {
        const target = ids.get(access.target)
        if (target === undefined) return yield* invalid(`Unknown target ${access.target}`)
        Graph.addEdge(graph, source, target, access)
      }
      for (const provision of service.provisions ?? []) {
        if (provision.source !== service.id || !ids.has(provision.target)) {
          return yield* invalid(`Invalid provision for ${service.id}`)
        }
        provisions.push(provision)
      }
    }
    const writes: Write[] = data.writes.map(({ callChain, ...w }) => ({
      ...w,
      ...(callChain !== undefined ? { callChain: [...callChain] } : {}),
    }))
    return {
      files: data.files,
      graph: Graph.endMutation(graph),
      consumers: [...data.consumers],
      writes,
      provisions,
    } satisfies AuditInput
  })

/** Generate a self-contained offline HTML service-graph explorer. */
export function generateEffectAuditHtml(
  result: AuditInput,
  config: ResolvedEffectAuditConfig = resolveAuditConfig(process.cwd()),
  options: { readonly title?: string; readonly served?: boolean } = {},
): string {
  const report = buildJsonReport(result, config)
  const score = buildScoreReport(result, { config })
  const payload = JSON.stringify({
    title: options.title ?? 'Effect Architecture Audit',
    served: options.served ?? false,
    scannedAt: new Date().toISOString(),
    score,
    report,
    domains: Object.fromEntries(report.services.map((s) => [s.id, config.domainOf(s.file)])),
  }).replaceAll('<', '\\u003c')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${options.title ?? 'Effect Architecture Audit'}</title>
<style>
  :root { color-scheme: light dark; --bg: light-dark(#f7f6f2, #15171c); --card: light-dark(#ffffff, #1e2129); --ink: light-dark(#171717, #ebedf2); --sub: light-dark(#64615b, #9aa1b0); --line: light-dark(#e3e0d8, #2e323d); --accent: light-dark(#4252cd, #8c9bff); --ok: light-dark(#2a6540, #6bd292); --warn: light-dark(#9a5300, #f5b963); --bad: light-dark(#a12037, #f47c8e); font-family: system-ui, -apple-system, sans-serif; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--ink); font-size: 14px; line-height: 1.45; font-variant-numeric: tabular-nums; }
  header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 24px; border-bottom: 1px solid var(--line); background: var(--card); }
  h1 { margin: 0; font-size: 18px; }
  .pills { display: flex; flex-wrap: wrap; gap: 8px; }
  .pill { padding: 4px 10px; border-radius: 999px; border: 1px solid var(--line); font-size: 12px; font-weight: 600; }
  .pill.ok { color: var(--ok); } .pill.warn { color: var(--warn); } .pill.bad { color: var(--bad); }
  main { display: grid; grid-template-columns: 320px 1fr; min-height: calc(100dvh - 64px); }
  aside { border-right: 1px solid var(--line); padding: 16px; background: var(--card); overflow-y: auto; max-height: calc(100dvh - 64px); }
  section { padding: 20px 24px; overflow-y: auto; max-height: calc(100dvh - 64px); }
  input, select, button { font: inherit; color: inherit; background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 6px 10px; }
  .controls { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
  .svc { padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; margin-bottom: 6px; cursor: pointer; }
  .svc:hover, .svc.active { border-color: var(--accent); }
  .svc-name { font-weight: 600; display: flex; justify-content: space-between; gap: 6px; }
  .muted { color: var(--sub); font-size: 12px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; margin-bottom: 14px; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  ul { margin: 8px 0 0; padding-left: 18px; }
  @media (max-width: 820px) { main { grid-template-columns: 1fr; } aside, section { max-height: none; } }
</style>
</head>
<body>
<header>
  <div>
    <h1 id="title">Effect Architecture Audit</h1>
    <div class="muted" id="subtitle"></div>
  </div>
  <div class="pills" id="scores"></div>
</header>
<main>
  <aside>
    <div class="controls">
      <input id="search" placeholder="Filter services or domains..." style="flex:1" />
      <select id="mode">
        <option value="all">All services</option>
        <option value="issues">Issues</option>
        <option value="writes">Shared writes</option>
        <option value="split">Large / High fanout</option>
      </select>
    </div>
    <div id="list"></div>
  </aside>
  <section id="detail"></section>
</main>
<script id="audit-data" type="application/json">${payload}</script>
<script>
const data = JSON.parse(document.getElementById('audit-data').textContent);
const { score, report, domains } = data;
const byId = new Map(report.services.map(s => [s.id, s]));
document.getElementById('title').textContent = data.title;
document.getElementById('subtitle').textContent = report.files + ' files · ' + report.services.length + ' Effect services · ' + report.writes.length + ' write attributions · ' + data.scannedAt;
const cls = (n) => n >= 85 ? 'ok' : n >= 60 ? 'warn' : 'bad';
const pills = [
  ['Action: ' + score.action.toUpperCase(), score.action === 'stop' ? 'ok' : score.action === 'review' ? 'warn' : 'bad'],
  ['Overall ' + score.scores.overall + '/100', cls(score.scores.overall)],
  ['Hard ' + score.scores.hard + '/100', cls(score.scores.hard)],
  ['Advisory ' + score.scores.advisory + '/100', cls(score.scores.advisory)],
  ['Coverage: ' + score.coverage.confidence, score.coverage.confidence === 'high' ? 'ok' : score.coverage.confidence === 'medium' ? 'warn' : 'bad'],
];
const scoresEl = document.getElementById('scores');
for (const [label, c] of pills) {
  const el = document.createElement('span');
  el.className = 'pill ' + c;
  el.textContent = label;
  scoresEl.appendChild(el);
}
if (data.served) {
  const btn = document.createElement('button');
  btn.textContent = 'Rescan';
  btn.onclick = async () => { btn.disabled = true; btn.textContent = 'Scanning…'; await fetch('/rescan', { method: 'POST' }); location.reload(); };
  scoresEl.appendChild(btn);
}

let selectedId = null;
const listEl = document.getElementById('list');
const detailEl = document.getElementById('detail');
const searchEl = document.getElementById('search');
const modeEl = document.getElementById('mode');

function renderOverview() {
  detailEl.innerHTML = '';
  const summary = document.createElement('div');
  summary.className = 'card';
  summary.innerHTML = '<strong>' + score.headline + '</strong><p class="muted">' + score.stoppingRule.summary + '</p>';
  detailEl.appendChild(summary);

  if (score.reasons.length > 0) {
    const reasonsCard = document.createElement('div');
    reasonsCard.className = 'card';
    reasonsCard.innerHTML = '<strong>Ranked reasons (' + score.totalReasons + ')</strong>';
    const ul = document.createElement('ul');
    for (const r of score.reasons) {
      const li = document.createElement('li');
      li.innerHTML = '<code>[' + r.tier + '/' + r.priority + ']</code> <strong>' + r.subject + '</strong>: ' + r.summary;
      ul.appendChild(li);
    }
    reasonsCard.appendChild(ul);
    detailEl.appendChild(reasonsCard);
  }

  if (report.sharedTables.length > 0) {
    const tablesCard = document.createElement('div');
    tablesCard.className = 'card';
    tablesCard.innerHTML = '<strong>Multi-writer tables (' + report.sharedTables.length + ')</strong>';
    const ul = document.createElement('ul');
    for (const t of report.sharedTables) {
      const li = document.createElement('li');
      li.innerHTML = '<code>[' + t.classification + ']</code> <strong>' + t.table + '</strong> — ' + t.writers.map(w => w.serviceName + ' (' + w.domain + ')').join(', ');
      ul.appendChild(li);
    }
    tablesCard.appendChild(ul);
    detailEl.appendChild(tablesCard);
  }
}

function renderService(s) {
  detailEl.innerHTML = '';
  const card = document.createElement('div');
  card.className = 'card';
  const largest = [...s.implementations].sort((a,b) => b.lines - a.lines)[0];
  card.innerHTML = '<h2 style="margin:0 0 4px">' + s.name + '</h2><div class="muted">' + s.id + ' · domain: ' + (domains[s.id] || '') + ' · ' + (largest ? largest.lines + ' lines' : 'no static impl') + '</div>';
  detailEl.appendChild(card);

  const deps = [...new Set(s.accesses.map(a => a.target))];
  const callers = report.services.filter(other => other.accesses.some(a => a.target === s.id));
  const writes = report.writes.filter(w => w.owner === s.id);
  const issues = report.findings.filter(f => f.serviceId === s.id);

  const addList = (title, items) => {
    const c = document.createElement('div');
    c.className = 'card';
    c.innerHTML = '<strong>' + title + ' (' + items.length + ')</strong>';
    if (items.length === 0) { c.innerHTML += '<div class="muted">None</div>'; }
    else {
      const ul = document.createElement('ul');
      for (const item of items) { const li = document.createElement('li'); li.innerHTML = item; ul.appendChild(li); }
      c.appendChild(ul);
    }
    detailEl.appendChild(c);
  };

  addList('Findings', issues.map(f => '<code>[' + f.rule + ']</code> ' + f.file + ':' + f.line + ' — ' + f.message));
  addList('Direct dependencies', deps.map(id => '<code>' + (byId.get(id)?.name || id) + '</code> (' + (domains[id] || '') + ')'));
  addList('Direct callers', callers.map(c => '<code>' + c.name + '</code> (' + (domains[c.id] || '') + ')'));
  addList('Database writes', writes.map(w => '<code>' + w.operation + ' ' + w.table + '</code> at ' + w.file + ':' + w.line + (w.helper ? ' via ' + w.helper : '')));
}

function renderList() {
  const q = searchEl.value.trim().toLowerCase();
  const mode = modeEl.value;
  listEl.innerHTML = '';
  const sharedWriters = new Set(report.sharedTables.flatMap(t => t.writers.map(w => w.serviceId)));
  const issueIds = new Set(report.findings.map(f => f.serviceId));

  const filtered = report.services.filter(s => {
    const dom = domains[s.id] || '';
    if (q && !(s.name.toLowerCase().includes(q) || s.id.toLowerCase().includes(q) || dom.toLowerCase().includes(q))) return false;
    if (mode === 'issues') return issueIds.has(s.id);
    if (mode === 'writes') return sharedWriters.has(s.id);
    if (mode === 'split') {
      const largest = Math.max(0, ...s.implementations.map(i => i.lines));
      const deps = new Set(s.accesses.map(a => a.target)).size;
      return deps >= 8 || largest >= 900;
    }
    return true;
  }).sort((a,b) => new Set(b.accesses.map(x => x.target)).size - new Set(a.accesses.map(x => x.target)).size || a.name.localeCompare(b.name));

  for (const s of filtered) {
    const div = document.createElement('div');
    div.className = 'svc' + (selectedId === s.id ? ' active' : '');
    const deps = new Set(s.accesses.map(a => a.target)).size;
    const lines = Math.max(0, ...s.implementations.map(i => i.lines));
    div.innerHTML = '<div class="svc-name"><span>' + s.name + '</span><span class="muted">' + deps + 'd · ' + lines + 'L</span></div><div class="muted">' + (domains[s.id] || '') + '</div>';
    div.onclick = () => { selectedId = s.id; renderList(); renderService(s); };
    listEl.appendChild(div);
  }
}

searchEl.oninput = renderList;
modeEl.onchange = renderList;
renderList();
renderOverview();
</script>
</body>
</html>`
}

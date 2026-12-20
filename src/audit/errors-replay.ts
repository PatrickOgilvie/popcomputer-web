/**
 * Blind-labelled offline error-grouping replay harness.
 *
 * Adapted from Maple's `scripts/errors-replay.ts` + `scripts/errors-replay/labels.ts`:
 * Replay sampled error events through current vs candidate fingerprinting/grouping functions,
 * draw blind pairs to label (`--draw` / `--changed`), and compute pairwise precision, recall,
 * F1, false merges, and false splits before shipping fingerprint changes to production.
 */

import { createHash } from 'node:crypto'

export interface ReplayEventBase {
  readonly orgId?: string
  readonly serviceName: string
  readonly exceptionType: string
  readonly statusMessage: string
  readonly exceptionStacktrace: string
  readonly count?: number
  readonly fingerprintHash?: string
  readonly extra?: unknown
}

export interface PairLabel {
  readonly a: string
  readonly b: string
  readonly same: boolean
}

export interface ReplayPair<E extends ReplayEventBase> {
  readonly a: E
  readonly b: E
  readonly why: string
}

export interface GroupingScore {
  readonly precision: number
  readonly recall: number
  readonly f1: number
  readonly falseMerges: number
  readonly falseSplits: number
  readonly labelled: number
}

export function variantId(event: ReplayEventBase): string {
  return createHash('sha1')
    .update(
      [
        event.orgId ?? '',
        event.serviceName,
        event.exceptionType,
        event.statusMessage,
        event.exceptionStacktrace,
        ...(event.extra === undefined ? [] : [JSON.stringify(event.extra)]),
      ].join('\u0000'),
    )
    .digest('hex')
    .slice(0, 16)
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

function seededSort<A>(items: ReadonlyArray<A>, id: (item: A) => string, seed: string): A[] {
  return [...items].sort((left, right) => {
    const hl = createHash('sha1').update(`${seed}${id(left)}`).digest('hex')
    const hr = createHash('sha1').update(`${seed}${id(right)}`).digest('hex')
    return hl.localeCompare(hr)
  })
}

const wordTokens = (text: string) =>
  new Set(text.toLowerCase().split(/[^a-z]+/).filter((t) => t.length > 2))

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let inter = 0
  for (const t of a) if (b.has(t)) inter += 1
  const union = a.size + b.size - inter
  return union === 0 ? 1 : inter / union
}

function groupBy<T>(items: ReadonlyArray<T>, keyFn: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const item of items) {
    const k = keyFn(item)
    const list = map.get(k)
    if (list === undefined) map.set(k, [item])
    else list.push(item)
  }
  return map
}

/**
 * Draw baseline pairs for blind labelling: `within` pairs from multi-variant issues and
 * `across` pairs from one org/service/type split across issues (half prioritizing high text similarity).
 */
export function drawReplayPairs<E extends ReplayEventBase>(
  events: ReadonlyArray<E>,
  keyFn: (event: E) => string,
  counts: { readonly within: number; readonly across: number },
): Array<ReplayPair<E>> {
  const byKey = groupBy(events, keyFn)
  const withinPairs: Array<ReplayPair<E>> = []
  for (const group of byKey.values()) {
    if (group.length > 1) withinPairs.push({ a: group[0]!, b: group.at(-1)!, why: 'within' })
  }

  const byType = groupBy(events, (e) => `${e.orgId ?? ''}\u0000${e.serviceName}\u0000${e.exceptionType}`)
  const acrossPairs: Array<ReplayPair<E>> = []
  for (const group of byType.values()) {
    const heads = [...groupBy(group, keyFn).values()].map((g) => g[0]!)
    if (heads.length < 2) continue
    const scored: Array<{ readonly a: E; readonly b: E; readonly sim: number }> = []
    for (let i = 0; i < heads.length; i += 1) {
      const a = heads[i]!
      const ta = wordTokens(a.statusMessage)
      for (const b of heads.slice(i + 1, i + 6)) {
        scored.push({ a, b, sim: jaccard(ta, wordTokens(b.statusMessage)) })
      }
    }
    scored.sort((x, y) => y.sim - x.sim)
    for (const { a, b, sim } of scored.slice(0, 2)) {
      acrossPairs.push({ a, b, why: sim >= 0.5 ? 'across-similar' : 'across' })
    }
  }

  const pick = (pairs: ReadonlyArray<ReplayPair<E>>, n: number, seed: string) =>
    seededSort(pairs, (p) => pairKey(variantId(p.a), variantId(p.b)), seed).slice(0, n)

  const similar = acrossPairs.filter((p) => p.why === 'across-similar')
  const rest = acrossPairs.filter((p) => p.why === 'across')
  return [
    ...pick(withinPairs, counts.within, 'within'),
    ...pick(similar, Math.ceil(counts.across / 2), 'similar'),
    ...pick(rest, Math.floor(counts.across / 2), 'across'),
  ]
}

/** Draw pairs that `candidateKey` groups differently from `currentKey` (merges and splits balanced). */
export function drawChangedReplayPairs<E extends ReplayEventBase>(
  events: ReadonlyArray<E>,
  currentKey: (event: E) => string,
  candidateKey: (event: E) => string,
  limit: number,
): Array<ReplayPair<E>> {
  const mergedPairs: Array<ReplayPair<E>> = []
  for (const group of groupBy(events, candidateKey).values()) {
    const currentHeads = [...groupBy(group, currentKey).values()].map((g) => g[0]!)
    for (let i = 1; i < currentHeads.length; i += 1) {
      mergedPairs.push({ a: currentHeads[0]!, b: currentHeads[i]!, why: 'merged' })
    }
  }

  const splitPairs: Array<ReplayPair<E>> = []
  for (const group of groupBy(events, currentKey).values()) {
    const candHeads = [...groupBy(group, candidateKey).values()].map((g) => g[0]!)
    for (let i = 1; i < candHeads.length; i += 1) {
      splitPairs.push({ a: candHeads[0]!, b: candHeads[i]!, why: 'split' })
    }
  }

  const half = Math.ceil(limit / 2)
  const merges = seededSort(mergedPairs, (p) => pairKey(variantId(p.a), variantId(p.b)), 'merged').slice(0, half)
  const splits = seededSort(splitPairs, (p) => pairKey(variantId(p.a), variantId(p.b)), 'split').slice(
    0,
    Math.max(0, limit - merges.length),
  )
  return [...merges, ...splits]
}

/** Compute pairwise precision, recall, and F1 of `keyFn` against ground-truth blind labels. */
export function scoreGrouping<E extends ReplayEventBase>(
  labels: ReadonlyArray<PairLabel>,
  byId: ReadonlyMap<string, E>,
  keyFn: (event: E) => string,
): GroupingScore {
  let tp = 0
  let fp = 0
  let fn = 0
  let labelled = 0

  for (const label of labels) {
    const a = byId.get(label.a)
    const b = byId.get(label.b)
    if (a === undefined || b === undefined) continue
    labelled += 1
    const grouped = keyFn(a) === keyFn(b)
    if (grouped && label.same) tp += 1
    else if (grouped && !label.same) fp += 1
    else if (!grouped && label.same) fn += 1
  }

  const precision = tp + fp === 0 ? 1 : tp / (tp + fp)
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn)
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall)
  return { precision, recall, f1, falseMerges: fp, falseSplits: fn, labelled }
}

export interface ReplayAnalysis<E extends ReplayEventBase> {
  readonly variants: number
  readonly events: number
  readonly currentIssues: number
  readonly candidateIssues: number
  readonly reductionPercent: number
  readonly parity?: { readonly productionHashes: number; readonly split: number; readonly merged: number }
  readonly largestMerges: ReadonlyArray<{
    readonly serviceName: string
    readonly exceptionType: string
    readonly mergedIssues: number
    readonly sampleMessages: ReadonlyArray<string>
  }>
  readonly splits: ReadonlyArray<{
    readonly serviceName: string
    readonly exceptionType: string
    readonly splitInto: number
  }>
  readonly byType: ReadonlyArray<{
    readonly label: string
    readonly before: number
    readonly after: number
  }>
  readonly scored?: {
    readonly totalLabels: number
    readonly current: GroupingScore
    readonly candidate: GroupingScore
    readonly changedUnlabelled: number
  }
  readonly raw: ReadonlyArray<E>
}

export function analyzeReplay<E extends ReplayEventBase>(
  rows: ReadonlyArray<E>,
  fns: {
    readonly currentKey: (event: E) => string
    readonly candidateKey: (event: E) => string
    readonly hashKey?: (event: E) => string
  },
  labels?: ReadonlyArray<PairLabel>,
): ReplayAnalysis<E> {
  const keyed = rows.map((row) => ({
    row,
    hash: (fns.hashKey ?? fns.currentKey)(row),
    current: fns.currentKey(row),
    candidate: fns.candidateKey(row),
  }))

  const events = rows.reduce((sum, row) => sum + (row.count ?? 1), 0)
  const currentIssues = new Set(keyed.map((k) => k.current)).size
  const candidateIssues = new Set(keyed.map((k) => k.candidate)).size
  const reductionPercent =
    currentIssues === 0 ? 0 : Math.round(((currentIssues - candidateIssues) / currentIssues) * 100)

  const hashed = keyed.filter((k) => k.row.fingerprintHash !== undefined)
  let parity: ReplayAnalysis<E>['parity']
  if (hashed.length > 0) {
    const byProd = groupBy(hashed, (k) => k.row.fingerprintHash ?? '')
    const byHash = groupBy(hashed, (k) => k.hash)
    const split = [...byProd.values()].filter((ks) => new Set(ks.map((k) => k.hash)).size > 1).length
    const merged = [...byHash.values()].filter((ks) => new Set(ks.map((k) => k.row.fingerprintHash)).size > 1).length
    parity = { productionHashes: byProd.size, split, merged }
  }

  const byType = [...groupBy(keyed, (k) => `${k.row.serviceName} · ${k.row.exceptionType || '(no type)'}`)]
    .map(([label, items]) => ({
      label,
      before: new Set(items.map((k) => k.current)).size,
      after: new Set(items.map((k) => k.candidate)).size,
    }))
    .filter((entry) => entry.before !== entry.after)
    .sort((a, b) => b.before - b.after - (a.before - a.after))

  const largestMerges = [...groupBy(keyed, (k) => k.candidate).values()]
    .map((items) => ({
      items,
      mergedIssues: new Set(items.map((k) => k.current)).size,
    }))
    .filter((entry) => entry.mergedIssues > 1)
    .sort((a, b) => b.mergedIssues - a.mergedIssues)
    .map(({ items, mergedIssues }) => ({
      serviceName: items[0]!.row.serviceName,
      exceptionType: items[0]!.row.exceptionType,
      mergedIssues,
      sampleMessages: [...new Set(items.map((k) => k.row.statusMessage.replace(/\s+/g, ' ').trim()))].slice(0, 3),
    }))

  const splits = [...groupBy(keyed, (k) => k.current).values()]
    .map((items) => ({
      serviceName: items[0]!.row.serviceName,
      exceptionType: items[0]!.row.exceptionType,
      splitInto: new Set(items.map((k) => k.candidate)).size,
    }))
    .filter((entry) => entry.splitInto > 1)

  let scored: ReplayAnalysis<E>['scored']
  if (labels !== undefined) {
    const byId = new Map(rows.map((row) => [variantId(row), row] as const))
    const changedUnlabelled = drawChangedReplayPairs(rows, fns.currentKey, fns.candidateKey, 1_000_000).filter((p) => {
      const a = variantId(p.a)
      const b = variantId(p.b)
      return !labels.some((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a))
    }).length
    scored = {
      totalLabels: labels.length,
      current: scoreGrouping(labels, byId, fns.currentKey),
      candidate: scoreGrouping(labels, byId, fns.candidateKey),
      changedUnlabelled,
    }
  }

  return {
    variants: rows.length,
    events,
    currentIssues,
    candidateIssues,
    reductionPercent,
    ...(parity !== undefined ? { parity } : {}),
    largestMerges,
    splits,
    byType,
    ...(scored !== undefined ? { scored } : {}),
    raw: rows,
  }
}

export function formatReplayReport<E extends ReplayEventBase>(
  analysis: ReplayAnalysis<E>,
  options: { readonly sourceLabel?: string; readonly top?: number } = {},
): string {
  const top = options.top ?? 12
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
  const lines: string[] = [
    `${analysis.variants} sampled variants, ${analysis.events.toLocaleString()} events${options.sourceLabel !== undefined ? ` (${options.sourceLabel})` : ''}`,
    '',
    `  issues today      ${analysis.currentIssues}`,
    `  issues proposed   ${analysis.candidateIssues}   (${analysis.reductionPercent}% fewer)`,
  ]

  if (analysis.parity !== undefined) {
    const { productionHashes, split, merged } = analysis.parity
    lines.push(
      `  production hashes ${productionHashes}   (mirror: ${split} split, ${merged} merged${split + merged === 0 ? ', in parity' : ', NOT in parity'})`,
    )
  }

  lines.push('', 'Where the change lands (service · type: issues today -> proposed)', '')
  if (analysis.byType.length === 0) {
    lines.push('  (no change)')
  } else {
    for (const entry of analysis.byType.slice(0, top)) {
      lines.push(`  ${String(entry.before).padStart(4)} -> ${String(entry.after).padEnd(4)} ${clip(entry.label, 90)}`)
    }
  }

  lines.push('', 'Largest merges (verify these are one bug)', '')
  if (analysis.largestMerges.length === 0) {
    lines.push('  (none)')
  } else {
    for (const merge of analysis.largestMerges.slice(0, top)) {
      lines.push(`  ${merge.mergedIssues} issues -> 1   ${merge.serviceName} · ${merge.exceptionType || '(no type)'}`)
      for (const msg of merge.sampleMessages) lines.push(`      ${clip(msg || '(empty message)', 110)}`)
    }
  }

  lines.push('', `Issues the proposal would split: ${analysis.splits.length}`)
  for (const s of analysis.splits.slice(0, top)) {
    lines.push(`  ${s.serviceName} · ${s.exceptionType || '(no type)'} -> ${s.splitInto}`)
  }

  if (analysis.scored !== undefined) {
    const fmt = (n: number) => n.toFixed(3)
    lines.push('', `Against ${analysis.scored.totalLabels} labelled pairs`, '')
    lines.push('                 precision  recall   F1      false merges  false splits')
    for (const [name, s] of [
      ['today', analysis.scored.current],
      ['proposed', analysis.scored.candidate],
    ] as const) {
      lines.push(
        `  ${name.padEnd(14)} ${fmt(s.precision).padEnd(10)} ${fmt(s.recall).padEnd(8)} ${fmt(s.f1).padEnd(7)} ${String(s.falseMerges).padEnd(13)} ${s.falseSplits}   (${s.labelled} pairs)`,
      )
    }
    if (analysis.scored.changedUnlabelled > 0) {
      lines.push(
        `\n  ${analysis.scored.changedUnlabelled} changed pairs are unlabelled: run --changed to label them before trusting the delta.`,
      )
    }
  }

  return lines.join('\n')
}

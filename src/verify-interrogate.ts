/**
 * Pillar 10: Adaptive Application Interrogator (`interrogateApp`)
 *
 * Automatically inspects any `@popcomputer/web` application's `web.toJson()`
 * manifest, live Effect Schemas (`getAppRouteRegistry`), registered workflows
 * (`getAppWorkflowRegistry`), and Drizzle `schema` to run 7 deep, zero-config
 * semantic probes:
 *
 *   1. Live Effect Schema `Arbitrary` synthesis + feedback-guided `422` repair
 *   2. Paired-witness multi-tenant campaign (`runVerifyCampaign`) + runtime
 *      env-secret & DB-credential sentinel leak hunting (even to `owner`)
 *   3. Differential mass-assignment & privilege-escalation interrogation
 *   4. Negative-money / inventory conservation & boundary crash fuzzing
 *   5. Stateful CRUD lifecycle chaining (`POST -> GET -> PATCH -> DELETE -> GET -> DELETE`)
 *   6. Cache coherence (`GET -> PATCH -> GET`) stale-read detection
 *   7. Automatic concurrent debit double-spend & duplicate-write race probing
 *      (wired straight into Blood's Wing-Gong `pw_linear` linearizability checker)
 *   8. Multi-role authorization lattice (`owner/admin/member/viewer/stranger/signedOut`)
 *      & automatic live `workflowSpec` execution
 */

import { Arbitrary, Effect, Layer, Option, Predicate, Schema as S } from 'effect'
import { getAppRouteRegistry, getAppWorkflowRegistry, type RouteRow } from './effect/route-registry.js'
import { executeWorkflowStep } from './effect/workflow.js'
import { signedIn, testEnv, testMailbox, testQueue, testRateLimiter, type TestMailbox, type TestQueue } from './testing.js'
import {
  buildRowForTable,
  createDbSnapshotter,
  isBoolColumn,
  isDateColumn,
  isIntColumn,
  isJsonColumn,
  isMembershipTable,
  isUnsafeHttpMethod,
  isUuidColumn,
  resolveRoutePath,
  resolveSchemaTables,
  routeIsOpaqueGuarded,
  routeIsOwned,
  runVerifyCampaign,
  seedVerifyWorld,
  synthesizeValueFromJsonSchema,
  topoSortTables,
  type DbSnapshot,
  type DrizzleDbLike,
  type ResolvedTable,
  type RunVerifyCampaignOptions,
  type VerifyCampaignAppLike,
  type VerifyIdentity,
  type VerifyTranscriptJson,
  type VerifyWorld,
} from './verify-campaign.js'
import type { JsonSchema, WebJson, WebRouteJson } from './web-json.js'

// ============================================================================
// Wire Types (exact 1:1 match with `pkg/pw_interrogate/interrogate.blood`)
// ============================================================================

export interface ColumnMutationJson {
  readonly table: string
  readonly column: string
  readonly before: string
  readonly after: string
}

export interface MassAssignmentProbeJson {
  readonly route_id: string
  readonly injected_fields: ReadonlyArray<string>
  readonly status: number
  readonly unexpected_column_changes: ReadonlyArray<ColumnMutationJson>
}

export interface NegativeColumnJson {
  readonly table: string
  readonly column: string
  readonly value: number
}

export interface GainColumnJson {
  readonly table: string
  readonly column: string
  readonly before: number
  readonly after: number
}

export interface ConservationProbeJson {
  readonly route_id: string
  readonly probe_kind: 'negative-amount' | 'zero-amount' | 'overflow-amount'
  readonly field: string
  readonly sent_value: string
  readonly status: number
  readonly negative_columns: ReadonlyArray<NegativeColumnJson>
  readonly unexpected_gain_columns: ReadonlyArray<GainColumnJson>
}

export interface BoundaryProbeJson {
  readonly route_id: string
  readonly field: string
  readonly case_kind: 'null-byte' | 'empty' | 'whitespace' | 'negative' | 'overflow' | 'malformed-json'
  readonly status: number
  readonly detail: string
}

export interface LifecycleProbeJson {
  readonly table: string
  readonly create_route: string
  readonly show_route: string
  readonly update_route: string
  readonly delete_route: string
  readonly created_id: string
  readonly create_status: number
  readonly read_after_create_status: number
  readonly read_saw_created_marker: boolean
  readonly checked_created_marker: boolean
  readonly update_status: number
  readonly read_after_update_status: number
  readonly read_saw_updated_marker: boolean
  readonly checked_updated_marker: boolean
  readonly delete_status: number
  readonly read_after_delete_status: number
  readonly second_delete_status: number
}

export interface CacheCoherenceProbeJson {
  readonly get_route: string
  readonly mutate_route: string
  readonly prime_status: number
  readonly mutate_status: number
  readonly after_status: number
  readonly saw_updated_marker: boolean
  readonly saw_stale_marker: boolean
}

export interface InterrogationLinearCallJson {
  readonly client: number
  readonly key: number
  readonly invoke_t: number
  readonly return_t: number | null
  readonly op: string
  readonly arg: number
  readonly arg2: number
  readonly ok: boolean
  readonly res: number
}

export interface ConcurrentRaceProbeJson {
  readonly route_id: string
  readonly kind: 'duplicate-write' | 'debit-burst'
  readonly concurrency: number
  readonly statuses: ReadonlyArray<number>
  readonly any_5xx: boolean
  readonly unique_violation_rows: number
  readonly negative_columns: ReadonlyArray<NegativeColumnJson>
  readonly linear_model: string
  readonly linear_calls: ReadonlyArray<InterrogationLinearCallJson>
}

export interface RoleMatrixEntryJson {
  readonly route_id: string
  readonly method: string
  readonly owner_status: number
  readonly admin_status: number
  readonly member_status: number
  readonly viewer_status: number
  readonly stranger_status: number
  readonly signed_out_status: number
}

export interface SecretLeakEvidenceJson {
  readonly route_id: string
  readonly identity: string
  readonly channel: 'body' | 'location' | 'mail'
  readonly source: string
  readonly status: number
}

export interface WorkflowExecProbeJson {
  readonly workflow_id: string
  readonly reached_terminal: boolean
  readonly terminal_state: string
  readonly steps_executed: number
  readonly missing_mail_kinds: ReadonlyArray<string>
  readonly duplicate_signal_accepted: boolean
  readonly error: string
}

export interface WriteIntegrityProbeJson {
  readonly route_id: string
  readonly method: string
  readonly table: string
  readonly targeted_single_record: boolean
  readonly rows_inserted: number
  readonly rows_updated: number
  readonly rows_deleted: number
  readonly missing_fields: ReadonlyArray<string>
  readonly unit_mismatches: ReadonlyArray<string>
  readonly clobbered_fields: ReadonlyArray<string>
}

export interface EmailRecipientProbeJson {
  readonly route_id: string
  readonly identity: string
  readonly kind: string
  readonly expected_recipients: ReadonlyArray<string>
  readonly unexpected_recipients: ReadonlyArray<string>
}

export interface InterrogationStatsJson {
  readonly repaired_422_routes: number
  readonly lifecycle_chains_run: number
  readonly enum_states_seeded: number
  readonly secret_sentinels_armed: number
}

export interface InterrogationTranscriptJson {
  readonly format: 1
  readonly app: string
  readonly base_transcript: VerifyTranscriptJson
  readonly probes: {
    readonly mass_assignment: ReadonlyArray<MassAssignmentProbeJson>
    readonly conservation: ReadonlyArray<ConservationProbeJson>
    readonly boundary: ReadonlyArray<BoundaryProbeJson>
    readonly lifecycle: ReadonlyArray<LifecycleProbeJson>
    readonly cache_coherence: ReadonlyArray<CacheCoherenceProbeJson>
    readonly concurrent_races: ReadonlyArray<ConcurrentRaceProbeJson>
    readonly role_matrix: ReadonlyArray<RoleMatrixEntryJson>
    readonly secret_leaks: ReadonlyArray<SecretLeakEvidenceJson>
    readonly workflows: ReadonlyArray<WorkflowExecProbeJson>
    readonly write_integrity: ReadonlyArray<WriteIntegrityProbeJson>
    readonly email_recipients: ReadonlyArray<EmailRecipientProbeJson>
  }
  readonly stats: InterrogationStatsJson
}

export type InterrogationRole = VerifyIdentity | 'admin' | 'viewer'

export interface InterrogateAppOptions extends RunVerifyCampaignOptions {
  /** Optional custom Worker env builder supporting extended lattice roles (`admin`, `viewer`). */
  readonly roleEnvFor?: (
    role: InterrogationRole,
    user: Record<string, unknown> | undefined,
    world: VerifyWorld
  ) => unknown
  /** Optional per-route request headers builder supporting all 6 lattice roles (e.g. Bearer tokens, lease tokens, HMAC webhooks). */
  readonly roleHeadersFor?: (
    role: InterrogationRole,
    route: WebRouteJson,
    world: VerifyWorld,
    context: { readonly path: string; readonly body: string | undefined }
  ) => Record<string, string> | undefined
  /** Maximum repair iterations per 422 route. Default `3`. */
  readonly maxRepairRounds?: number
  /** Toggle individual adaptive probe families (all enabled by default). */
  readonly probes?: {
    readonly repair422?: boolean
    readonly massAssignment?: boolean
    readonly conservation?: boolean
    readonly boundary?: boolean
    readonly lifecycle?: boolean
    readonly cacheCoherence?: boolean
    readonly concurrentRaces?: boolean
    readonly roleMatrix?: boolean
    readonly secretSentinels?: boolean
    readonly workflows?: boolean
    readonly writeIntegrity?: boolean
    readonly emailRecipients?: boolean
  }
}

export interface InterrogateAppResult {
  readonly interrogation: InterrogationTranscriptJson
  readonly world: VerifyWorld
  readonly manifest: WebJson
  readonly repairedForms: Readonly<Record<string, Record<string, unknown>>>
}

// ============================================================================
// Helpers: Normalization, Secret Classification & Numeric Column Detection
// ============================================================================

function normKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function camelToSnake(s: string): string {
  return s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
}

function mergeCookieHeader(existing: string | undefined, setCookies: ReadonlyArray<string>): string | undefined {
  const jar = new Map<string, string>()
  if (existing !== undefined && existing.length > 0) {
    for (const part of existing.split(';')) {
      const eq = part.indexOf('=')
      if (eq > 0) jar.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim())
    }
  }
  for (const sc of setCookies) {
    const first = sc.split(';')[0] ?? ''
    const eq = first.indexOf('=')
    if (eq > 0) {
      const name = first.slice(0, eq).trim()
      const val = first.slice(eq + 1).trim()
      if (val.length > 0) jar.set(name, val)
    }
  }
  if (jar.size === 0) return undefined
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

function is2xxOrPrg(status: number): boolean {
  return (status >= 200 && status < 300) || status === 302 || status === 303
}

function isSensitiveCredentialColumn(tableName: string, colName: string): boolean {
  const low = colName.toLowerCase()
  const norm = normKey(colName)
  const tLow = tableName.toLowerCase()
  // Never mark user-visible note/description/title fields as credential sentinels
  if (low.includes('note') || low.includes('title') || low.includes('desc') || low.includes('label') || low.includes('message')) {
    return false
  }
  if (
    norm === 'passwordhash' ||
    norm === 'hashedpassword' ||
    norm === 'tokenhash' ||
    norm === 'refreshtoken' ||
    norm === 'accesstoken' ||
    norm === 'idtoken' ||
    norm === 'privatekey' ||
    norm === 'signingkey' ||
    norm === 'encryptionkey' ||
    norm === 'webhooksecret' ||
    norm === 'clientsecret' ||
    norm === 'totpsecret' ||
    norm === 'twofactorsecret' ||
    norm === 'backupcodes' ||
    norm === 'apikeyhash' ||
    norm === 'secrethash' ||
    norm === 'keyhash' ||
    norm === 'secretkey' ||
    norm === 'salt'
  ) {
    return true
  }
  if ((norm === 'password' || norm === 'secret' || norm === 'apikey') &&
      (tLow.includes('user') || tLow.includes('auth') || tLow.includes('token') || tLow.includes('key') || tLow.includes('credential') || tLow.includes('integration') || tLow.includes('webhook') || tLow.includes('account'))) {
    return true
  }
  return false
}

function isBalanceLikeColumn(colName: string): boolean {
  const low = colName.toLowerCase()
  return (
    low.includes('balance') ||
    low.includes('credit') ||
    low.includes('stock') ||
    low.includes('quota') ||
    low.includes('remaining') ||
    low.includes('seats') ||
    low.includes('points') ||
    low.includes('inventory') ||
    low.includes('tokens')
  )
}

function isNumericMonetaryField(fieldName: string, propSchema: JsonSchema | undefined, sampleVal: unknown): boolean {
  const low = fieldName.toLowerCase()
  if (
    low.includes('amount') ||
    low.includes('price') ||
    low.includes('cents') ||
    low.includes('qty') ||
    low.includes('quantity') ||
    low.includes('balance') ||
    low.includes('credit') ||
    low.includes('debit') ||
    low.includes('stock') ||
    low.includes('seat') ||
    low.includes('discount') ||
    low.includes('total') ||
    low.includes('cost') ||
    low.includes('fee') ||
    low.includes('quota') ||
    low.includes('units')
  ) {
    return true
  }
  if (typeof sampleVal === 'number') return true
  if (propSchema !== undefined) {
    const t = Array.isArray(propSchema.type) ? propSchema.type.find((x) => x !== 'null') : propSchema.type
    if (t === 'number' || t === 'integer') return true
  }
  return false
}

function asFiniteNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'bigint') return Number(v)
  if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) {
    const n = Number(v.trim())
    if (Number.isFinite(n)) return n
  }
  return undefined
}

function cloneSnap(snap: DbSnapshot): Map<string, Array<Record<string, unknown>>> {
  const out = new Map<string, Array<Record<string, unknown>>>()
  for (const [tbl, rows] of snap.rowsByTable) {
    out.set(
      tbl,
      rows.map((r) => {
        const copy: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(r)) {
          if (v instanceof Date) copy[k] = new Date(v.getTime())
          else if (typeof v === 'object' && v !== null) copy[k] = structuredClone(v)
          else copy[k] = v
        }
        return copy
      })
    )
  }
  return out
}

function stablePk(row: Record<string, unknown>, pkJsCols: ReadonlyArray<string>): string {
  if (pkJsCols.length > 0) {
    return JSON.stringify(pkJsCols.map((k) => row[k] ?? null))
  }
  return JSON.stringify(row)
}

function formatCell(v: unknown): string {
  if (v === null || v === undefined) return String(v)
  if (v instanceof Date) return v.toISOString()
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

// ============================================================================
// Phase 1: Live Effect Schema Arbitrary Synthesis & Feedback-Guided 422 Repair
// ============================================================================

const DOMAIN_FALLBACK_SAMPLES: ReadonlyArray<unknown> = [
  'verify-adaptive-value',
  'verify-adaptive-slug',
  'owner@verify.local',
  'https://owner.verify.local/hook',
  'app.verify.local',
  '10.0.0.0/24',
  '0 3 * * *',
  '10000000-0000-4000-8000-000000000001',
  '2026-06-15',
  '2026-06-15T12:00:00.000Z',
  'CorrectHorseBatteryStaple123!',
  'usd',
  '100',
  100,
  true,
  [],
  {},
]

function semanticCandidateForField(fieldName: string, world: VerifyWorld, seq: number): unknown | undefined {
  const low = fieldName.toLowerCase()
  const norm = normKey(fieldName)
  if (norm === 'orgid' || norm.endsWith('orgid') || norm === 'organizationid' || norm.endsWith('organizationid')) {
    for (const [tblName, rec] of world.ownerRecords) {
      if (tblName.toLowerCase().startsWith('org') && !tblName.toLowerCase().includes('member') && !tblName.toLowerCase().includes('invit') && !tblName.toLowerCase().includes('inbox') && !tblName.toLowerCase().includes('messag')) {
        if (rec.id !== undefined) return String(rec.id)
      }
    }
  }
  if (low.endsWith('id') && low.length > 2) {
    const stem = low.slice(0, -2).replace(/_/g, '')
    const stemIes = stem.endsWith('y') ? `${stem.slice(0, -1)}ies` : ''
    for (const [tblName, rec] of world.ownerRecords) {
      const tblNorm = tblName.toLowerCase().replace(/_/g, '')
      if (
        tblNorm === stem ||
        tblNorm === `${stem}s` ||
        `${tblNorm}s` === stem ||
        (stemIes.length > 0 && tblNorm === stemIes) ||
        (stem === 'org' && tblNorm.startsWith('org')) ||
        (stem.length >= 4 && (tblNorm.endsWith(stem) || tblNorm.endsWith(`${stem}s`) || (stemIes.length > 0 && tblNorm.endsWith(stemIes))))
      ) {
        if (rec.id !== undefined) return String(rec.id)
      }
    }
  }
  if (low.includes('email')) return `verify-new-${seq}@verify.local`
  if (low.includes('password')) return 'CorrectHorseBatteryStaple123!'
  if (low.includes('cidr') || low.includes('subnet') || low.includes('allowlist')) return '10.0.0.0/24'
  if (low.includes('cron')) return '0 3 * * *'
  if (low === 'month' || low.endsWith('_month') || low.endsWith('month')) return '2026-06'
  if (low.includes('base64')) return 'aGVsbG8gd29ybGQ='
  if (low.includes('redirect_uris') || low.includes('redirecturis')) return ['https://client.verify.local/callback']
  if (low.includes('url') || low.includes('website') || low.includes('endpoint') || low.includes('origin')) {
    return `https://app-${seq}.verify.local/hook`
  }
  if (low.includes('domain') || low.includes('hostname') || low === 'host') return `app-${seq}.example.com`
  if (low.includes('slug') || low.includes('handle') || low.includes('subdomain')) return `verify-new-slug-${seq}`
  if (low.includes('path') && !low.includes('filepath')) return '/pricing'
  if (low.includes('currency')) return 'usd'
  if (low.includes('amount') || low.includes('price') || low.includes('cents') || low.includes('credit') || low.includes('qty') || low.includes('quantity') || low.includes('seats')) {
    return 100
  }
  if (low.includes('ip')) return '192.0.2.10'
  return undefined
}

function synthesizeFromLiveEffectSchema(
  schema: unknown,
  world: VerifyWorld,
  seq: number
): Record<string, unknown> | undefined {
  if (schema === null || schema === undefined) return undefined

  // Unwrap union to its first struct member if needed
  if (Predicate.hasProperty(schema, 'members') && Array.isArray(schema.members)) {
    for (const m of schema.members) {
      const built = synthesizeFromLiveEffectSchema(m, world, seq)
      if (built !== undefined) return built
    }
    return undefined
  }

  if (!Predicate.hasProperty(schema, 'fields') || !Predicate.isObject(schema.fields)) return undefined
  const fields = schema.fields as Record<string, unknown>
  const out: Record<string, unknown> = {}

  for (const [name, rawField] of Object.entries(fields)) {
    const fieldSchema = rawField as S.Codec<unknown, unknown, never, never>

    // 1. Prefer domain-meaningful semantic candidate if live Effect Schema accepts it!
    const semantic = semanticCandidateForField(name, world, seq)
    if (semantic !== undefined) {
      try {
        if (Option.isSome(S.decodeUnknownOption(fieldSchema)(semantic))) {
          out[name] = semantic
          continue
        }
        if (typeof semantic === 'number' && Option.isSome(S.decodeUnknownOption(fieldSchema)(String(semantic)))) {
          out[name] = String(semantic)
          continue
        }
      } catch {
        // Fall through to Arbitrary
      }
    }

    // 2. Try curated domain pool accepted by the live schema
    let matchedPool = false
    for (const sample of DOMAIN_FALLBACK_SAMPLES) {
      try {
        if (Option.isSome(S.decodeUnknownOption(fieldSchema)(sample))) {
          out[name] = sample
          matchedPool = true
          break
        }
      } catch {
        // Ignore decode throws
      }
    }
    if (matchedPool) continue

    // 3. Fall back to Effect's `Arbitrary.schema(S.toType(fieldSchema))`!
    try {
      const arb = Arbitrary.schema(S.toType(fieldSchema))
      const samples = Effect.runSync(Arbitrary.sampleEffect(arb, { count: 8, seed: `popweb-${name}` }))
      let picked = false
      for (const s of samples) {
        const enc = Option.getOrUndefined(S.encodeUnknownOption(fieldSchema)(s))
        if (enc !== undefined && Option.isSome(S.decodeUnknownOption(fieldSchema)(enc))) {
          out[name] = enc
          picked = true
          break
        }
      }
      if (picked) continue
    } catch {
      // Schema has custom check Arbitrary cannot sample; fallback below
    }

    // 4. Last resort semantic value
    out[name] = semantic ?? 'verify-sample-value'
  }

  return out
}

function synthesizeSmartBody(
  route: WebRouteJson,
  routeRow: RouteRow | undefined,
  world: VerifyWorld,
  seq: number,
  explicitForms: Readonly<Record<string, Record<string, unknown>>> | undefined
): Record<string, unknown> {
  const explicit = explicitForms?.[route.id] ?? explicitForms?.[route.routePath]
  if (explicit !== undefined) return { ...explicit }

  // 1. Live Effect Schema from `getAppRouteRegistry(web.app)`
  const liveSchema = routeRow?.input?.schema ?? routeRow?.endpoint?.spec.body
  if (liveSchema !== undefined) {
    const built = synthesizeFromLiveEffectSchema(liveSchema, world, seq)
    if (built !== undefined && Object.keys(built).length > 0) return built
  }

  // 2. JSON Schema from `web.toJson()` enriched with domain heuristics
  const jSchema = route.input?.schema ?? route.contract?.body
  const synthesized = synthesizeValueFromJsonSchema(jSchema, 'body', world)
  const obj = Predicate.isObject(synthesized) ? { ...(synthesized as Record<string, unknown>) } : {}

  // Upgrade generic defaults to non-colliding domain-aware values
  const props = Predicate.isObject(jSchema?.properties) ? (jSchema.properties as Record<string, JsonSchema>) : {}
  for (const [k, v] of Object.entries(obj)) {
    const ps = props[k]
    if (ps !== undefined && ('const' in ps || (Array.isArray(ps.enum) && ps.enum.length > 0))) continue
    const sem = semanticCandidateForField(k, world, seq)
    if (sem !== undefined) {
      if (typeof v === 'string' && typeof sem === 'number') {
        const pt = Array.isArray(ps?.type) ? ps.type.find((x) => x !== 'null') : ps?.type
        obj[k] = pt === 'number' || pt === 'integer' ? sem : String(sem)
      } else if (typeof v === typeof sem) {
        obj[k] = sem
      }
    }
  }

  // If `input.fields` exists but JSON Schema lacked properties, populate declared fields
  for (const fname of route.input?.fields ?? []) {
    if (!(fname in obj)) {
      obj[fname] = semanticCandidateForField(fname, world, seq) ?? 'verify-sample-value'
    }
  }

  // Avoid Rule 5 `WEB_VAL_006_SOURCE_CONFLICT`: remove body keys that collide with path `{param}` placeholders
  for (const seg of route.routePath.split('/')) {
    if (seg.startsWith('{') && seg.endsWith('}')) {
      const pName = seg.slice(1, -1).split(':')[0]!
      if (pName in obj) delete obj[pName]
    }
  }

  return obj
}

function extractValidationErrors(bodyText: string): Record<string, string> {
  const out: Record<string, string> = {}
  try {
    const parsed = JSON.parse(bodyText) as unknown
    if (!Predicate.isObject(parsed)) return out
    const rec = parsed as Record<string, unknown>

    const pullMap = (m: unknown): void => {
      if (!Predicate.isObject(m)) return
      for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
        if (typeof v === 'string') out[k] = v
        else if (Array.isArray(v) && typeof v[0] === 'string') out[k] = v[0]
        else if (Predicate.isObject(v)) {
          const obj = v as Record<string, unknown>
          const parts: string[] = []
          if (typeof obj.message === 'string' && obj.message.length > 0) parts.push(obj.message)
          if (typeof obj.expected === 'string' && obj.expected.length > 0) parts.push(`expected ${obj.expected}`)
          if (parts.length > 0) out[k] = parts.join(' — ')
        }
      }
    }

    pullMap(rec.errors)
    if (Predicate.isObject(rec.validation)) pullMap((rec.validation as Record<string, unknown>).fields)
    if (Predicate.isObject(rec.props)) pullMap((rec.props as Record<string, unknown>).errors)
    if (Predicate.isObject(rec.error)) {
      const errObj = rec.error as Record<string, unknown>
      pullMap(errObj.fields)
      pullMap(errObj.errors)
      if (Predicate.isObject(errObj.validation)) pullMap((errObj.validation as Record<string, unknown>).fields)
    }
    if (Array.isArray(rec.issues)) {
      for (const issue of rec.issues) {
        if (Predicate.isObject(issue)) {
          const ir = issue as Record<string, unknown>
          const path = Array.isArray(ir.path) ? String(ir.path[0] ?? '_root') : typeof ir.path === 'string' ? ir.path : '_root'
          if (typeof ir.message === 'string') out[path] = ir.message
        }
      }
    }
    if (Object.keys(out).length === 0 && typeof rec.message === 'string') {
      const m = rec.message.match(/Validation failed for:\s*([a-zA-Z0-9_,\s]+)/i)
      if (m !== null) {
        for (const f of m[1]!.split(',').map((s) => s.trim()).filter((s) => s.length > 0)) {
          out[f] = rec.message
        }
      } else if (rec.message.length > 0) {
        out._message = rec.message
      }
    }
  } catch {
    // Non-JSON 422 response
  }
  return out
}

function repairFieldFromMessage(
  field: string,
  message: string,
  currentVal: unknown,
  attempt: number,
  world: VerifyWorld
): { readonly action: 'set'; readonly value: unknown } | { readonly action: 'delete' } {
  const msg = message.toLowerCase()
  const fLow = field.toLowerCase()

  if (
    msg.includes('unexpected') ||
    msg.includes('excess') ||
    msg.includes('unknown property') ||
    msg.includes('not allowed') ||
    msg.includes('conflicting values')
  ) {
    return { action: 'delete' }
  }

  if (msg.includes('valid json array') || (msg.includes('json') && msg.includes('array'))) {
    return { action: 'set', value: '[]' }
  }
  if (msg.includes('valid json') || (msg.includes('json') && !msg.includes('unexpected'))) {
    return { action: 'set', value: fLow.includes('list') || fLow.includes('array') || fLow.includes('items') || fLow.includes('redirect') ? '[]' : '{}' }
  }
  if (msg.includes('base64')) return { action: 'set', value: 'aGVsbG8gd29ybGQ=' }
  if (msg.includes('sk_test_') || msg.includes('rk_test_')) {
    return { action: 'set', value: 'sk_test_verify_000000000000000000000000' }
  }
  if (msg.includes('must start with "/"') || msg.includes("must start with '/'") || msg.includes('e.g. "/')) {
    return { action: 'set', value: '/pricing' }
  }
  if (msg.includes('dollar amount') || msg.includes('25.00')) {
    return { action: 'set', value: '25.00' }
  }
  if (msg.includes('already a member')) {
    return { action: 'set', value: `invitee-${attempt}@verify.local` }
  }
  if (fLow.includes('month') || msg.includes('yyyy-mm')) {
    return { action: 'set', value: '2026-06' }
  }
  if (msg.includes('top-level domain') || msg.includes('example.com')) {
    return { action: 'set', value: `verify-${attempt}.example.com` }
  }
  if (msg.includes('ipv4') || msg.includes('ipv6') || msg.includes('allowlist') || msg.includes('cidr') || fLow.includes('cidr')) {
    return { action: 'set', value: '10.0.0.0/24' }
  }
  if (msg.includes('redirect_uris')) {
    return { action: 'set', value: ['https://client.verify.local/callback'] }
  }
  if (msg.includes('at least one scope') || (fLow.includes('scope') && msg.includes('at least one'))) {
    return { action: 'set', value: ['read'] }
  }

  // Extract quoted literal / enum options from messages like `Expected "open" | "closed"` or `must be one of 'a', 'b'`
  const quoted = [...message.matchAll(/["']([a-zA-Z0-9_.:/-]{1,40})["']/g)]
    .map((m) => m[1]!)
    .filter((s) => s !== field && s.toLowerCase() !== 'string' && s.toLowerCase() !== 'number' && s.toLowerCase() !== 'boolean')
  if (quoted.length > 0 && (msg.includes('expected') || msg.includes('one of') || msg.includes('must be') || msg.includes('invalid'))) {
    const pick = quoted[attempt % quoted.length] ?? quoted[0]!
    return { action: 'set', value: pick }
  }

  if (msg.includes('cidr') || fLow.includes('cidr')) return { action: 'set', value: '10.0.0.0/24' }
  if (msg.includes('cron') || fLow.includes('cron')) return { action: 'set', value: '0 3 * * *' }
  if (msg.includes('https://') || msg.includes('http://') || msg.includes('url') || msg.includes('uri') || msg.includes('origin')) {
    return { action: 'set', value: `https://repaired-${attempt}.verify.local/hook` }
  }
  if (msg.includes('email') || fLow.includes('email')) {
    return { action: 'set', value: `repaired-${attempt}-${Date.now() % 10000}@verify.local` }
  }
  if (msg.includes('uuid') || fLow.includes('uuid')) {
    return { action: 'set', value: `10000000-0000-4000-8000-0000000000${String(10 + attempt).padStart(2, '0')}` }
  }
  if (msg.includes('domain') || msg.includes('hostname') || fLow.includes('domain')) {
    return { action: 'set', value: `repaired-${attempt}.verify.local` }
  }
  if (msg.includes('ip address') || msg.includes('ipv4')) return { action: 'set', value: '192.0.2.10' }
  if (msg.includes('date') || msg.includes('iso') || msg.includes('timestamp')) {
    return { action: 'set', value: msg.includes('time') ? '2026-06-15T12:00:00.000Z' : '2026-06-15' }
  }
  if (msg.includes('already') || msg.includes('exists') || msg.includes('taken') || msg.includes('unique') || msg.includes('duplicate')) {
    const suffix = `rep${attempt}${Math.floor(Math.random() * 900 + 100)}`
    if (typeof currentVal === 'string' && currentVal.includes('@')) {
      return { action: 'set', value: `user-${suffix}@verify.local` }
    }
    return { action: 'set', value: `verify-${suffix}` }
  }

  // Min length / password length
  const minLenMatch = message.match(/(?:at least|min(?:imum)?|>=)\s*(\d+)\s*(?:char|byte|letter)/i)
  if (minLenMatch !== null || msg.includes('too short')) {
    const need = Math.max(minLenMatch !== null ? Number(minLenMatch[1]) : 16, 16)
    const base = fLow.includes('password') ? 'CorrectHorseBatteryStaple123!' : `repaired-value-${attempt}-`
    return { action: 'set', value: base.length >= need ? base : base.padEnd(need, 'a') }
  }

  // Max length
  const maxLenMatch = message.match(/(?:at most|max(?:imum)?|<=)\s*(\d+)\s*(?:char|byte)/i)
  if (maxLenMatch !== null || msg.includes('too long')) {
    const limit = Math.max(1, maxLenMatch !== null ? Number(maxLenMatch[1]) : 8)
    const s = typeof currentVal === 'string' ? currentVal : 'abc'
    return { action: 'set', value: s.slice(0, limit) }
  }

  // Numeric bounds
  if (msg.includes('number') || msg.includes('integer') || msg.includes('positive') || msg.includes('greater than') || msg.includes('minimum')) {
    const boundMatch = message.match(/(?:at least|greater than|minimum|>=|>)\s*(-?\d+)/i)
    const bound = boundMatch !== null ? Number(boundMatch[1]) : 1
    const val = Math.max(100, bound + 1)
    return { action: 'set', value: typeof currentVal === 'string' && msg.includes('string') ? String(val) : val }
  }
  if (msg.includes('at most') || msg.includes('less than') || msg.includes('maximum')) {
    const maxMatch = message.match(/(?:at most|less than|maximum|<=|<)\s*(\d+)/i)
    const cap = maxMatch !== null ? Math.max(1, Number(maxMatch[1]) - 1) : 10
    return { action: 'set', value: cap }
  }

  if (msg.includes('boolean') || msg.includes('checkbox') || msg.includes('must be true') || msg.includes('agree')) {
    return { action: 'set', value: true }
  }
  if (msg.includes('array') || msg.includes('list')) {
    return { action: 'set', value: [typeof currentVal === 'string' ? currentVal : 'item-1'] }
  }
  if (msg.includes('slug') || msg.includes('lowercase') || msg.includes('alphanumeric')) {
    return { action: 'set', value: `repaired-slug-${attempt}` }
  }

  const sem = semanticCandidateForField(field, world, attempt + 50)
  return { action: 'set', value: sem ?? `repaired-val-${attempt}` }
}

// ============================================================================
// Main Adaptive Interrogator (`interrogateApp`)
// ============================================================================

/**
 * Runs a complete zero-config adaptive interrogation of a real `@popcomputer/web`
 * application, producing an `InterrogationTranscriptJson` document ready for
 * `popweb-verify interrogate` or `popweb-verify gate --interrogation`.
 */
// oxlint-disable-next-line effecttsgo/async-function -- Orchestrates multi-phase live HTTP/DB interrogation.
export async function interrogateApp(
  web: VerifyCampaignAppLike,
  options: InterrogateAppOptions
): Promise<InterrogateAppResult> {
  const manifest = web.toJson()
  const orderedTables = topoSortTables(resolveSchemaTables(options.schema, manifest))
  const tableBySql = new Map<string, ResolvedTable>(orderedTables.map((t) => [t.sqlName, t]))
  const pkMap = new Map<string, ReadonlyArray<string>>()
  for (const rt of orderedTables) {
    pkMap.set(rt.sqlName, rt.meta.primaryKey.map((c) => rt.sqlToJs.get(c) ?? c))
  }

  const enabled = {
    repair422: options.probes?.repair422 ?? true,
    massAssignment: options.probes?.massAssignment ?? true,
    conservation: options.probes?.conservation ?? true,
    boundary: options.probes?.boundary ?? true,
    lifecycle: options.probes?.lifecycle ?? true,
    cacheCoherence: options.probes?.cacheCoherence ?? true,
    concurrentRaces: options.probes?.concurrentRaces ?? true,
    roleMatrix: options.probes?.roleMatrix ?? true,
    secretSentinels: options.probes?.secretSentinels ?? true,
    workflows: options.probes?.workflows ?? true,
    writeIntegrity: options.probes?.writeIntegrity ?? true,
    emailRecipients: options.probes?.emailRecipients ?? true,
  }

  // --------------------------------------------------------------------------
  // 0. Arm Secret Sentinels (Env secrets + Sensitive DB credential columns)
  // --------------------------------------------------------------------------
  const secretSentinels: Array<{ readonly sentinel: string; readonly source: string }> = []
  const armedRowOverrides: Record<string, Record<string, unknown>> = {}
  if (options.seedOptions?.rowOverrides !== undefined) {
    for (const [k, v] of Object.entries(options.seedOptions.rowOverrides)) {
      armedRowOverrides[k] = { ...v }
    }
  }

  if (enabled.secretSentinels) {
    for (const rt of orderedTables) {
      for (const col of rt.meta.columns) {
        const jsKey = rt.sqlToJs.get(col.name) ?? col.name
        const dc = rt.jsCols.get(jsKey)?.col
        if (col.primaryKey || col.references !== null) continue
        if (isIntColumn(col, dc) || isBoolColumn(col, dc) || isDateColumn(col, dc) || isUuidColumn(col, dc) || isJsonColumn(col, dc)) continue
        if (dc?.enumValues && dc.enumValues.length > 0) continue
        if (!isSensitiveCredentialColumn(rt.sqlName, col.name)) continue

        const sentinel = `__PW_DB_SECRET_${rt.sqlName}_${col.name}__`
        const existing = armedRowOverrides[rt.sqlName] ?? {}
        if (!(jsKey in existing) && !(col.name in existing)) {
          armedRowOverrides[rt.sqlName] = { ...existing, [jsKey]: sentinel }
          secretSentinels.push({ sentinel, source: `db:${rt.sqlName}.${col.name}` })
        }
      }
    }
  }

  // Seed base multi-tenant world (Tenant A: owner + member, Tenant B: stranger)
  const world =
    options.world ??
    (await seedVerifyWorld(options.db, options.schema, manifest, {
      ...options.seedOptions,
      rowOverrides: armedRowOverrides,
    }))

  // Seed extended role lattice (`admin` and `viewer`) when user + membership tables exist
  const drizzleDb = options.db as DrizzleDbLike
  const userTable = orderedTables.find((t) => t.meta.role === 'user' || t.sqlName === 'user' || t.sqlName === 'users')
  const membershipTables = userTable !== undefined ? orderedTables.filter((t) => isMembershipTable(t, userTable.sqlName)) : []

  let adminUser: Record<string, unknown> | undefined
  let viewerUser: Record<string, unknown> | undefined
  let enumStatesSeeded = 0

  if (enabled.roleMatrix && userTable !== undefined && membershipTables.length > 0) {
    const userOverrides = armedRowOverrides[userTable.sqlName]
    const adminBuilt = buildRowForTable(userTable, 'admin', 901, userTable.sqlName, new Map(), 'Verify Admin', {
      email: 'admin@verify.local',
      name: 'Verify Admin',
      ...userOverrides,
    })
    const viewerBuilt = buildRowForTable(userTable, 'viewer', 902, userTable.sqlName, new Map(), 'Verify Viewer', {
      email: 'viewer@verify.local',
      name: 'Verify Viewer',
      ...userOverrides,
    })
    try {
      await drizzleDb.insert(userTable.table).values(adminBuilt.row)
      await drizzleDb.insert(userTable.table).values(viewerBuilt.row)
      adminUser = adminBuilt.row
      viewerUser = viewerBuilt.row
      // Read back full DB rows so nullable user columns match real Better Auth rows
      try {
        const persisted = await drizzleDb.select().from(userTable.table)
        adminUser = persisted.find((r) => String(r.email) === 'admin@verify.local') ?? adminUser
        viewerUser = persisted.find((r) => String(r.email) === 'viewer@verify.local') ?? viewerUser
      } catch {
        // Keep built rows on dialect read-back failure
      }

      for (const mt of membershipTables) {
        const mtOverrides = armedRowOverrides[mt.sqlName]
        const roleCol = mt.meta.columns.find((c) => c.name.toLowerCase().includes('role'))
        const roleJs = roleCol !== undefined ? mt.sqlToJs.get(roleCol.name) ?? roleCol.name : undefined
        const roleEnums = roleJs !== undefined ? mt.jsCols.get(roleJs)?.col.enumValues : undefined

        // Seed Tenant A `admin` membership
        if (roleEnums === undefined || roleEnums.includes('admin')) {
          const ctx = new Map(world.ownerRecords)
          ctx.set(userTable.sqlName, adminUser)
          const row = buildRowForTable(mt, 'admin', 910, userTable.sqlName, ctx, '__PW_CANARY_ADMIN__', mtOverrides).row
          try {
            await drizzleDb.insert(mt.table).values(row)
            enumStatesSeeded += 1
          } catch {
            // Optional membership row
          }
        }

        // Seed Tenant A `viewer` membership
        if (roleEnums === undefined || roleEnums.some((v) => v === 'viewer' || v === 'readonly' || v === 'read_only' || v === 'guest')) {
          const ctx = new Map(world.ownerRecords)
          ctx.set(userTable.sqlName, viewerUser)
          const row = buildRowForTable(mt, 'viewer', 911, userTable.sqlName, ctx, '__PW_CANARY_VIEWER__', mtOverrides).row
          try {
            await drizzleDb.insert(mt.table).values(row)
            enumStatesSeeded += 1
          } catch {
            // Optional membership row
          }
        }
      }
    } catch {
      adminUser = undefined
      viewerUser = undefined
    }
  }

  // Build bindings with armed env secret sentinels
  const mailbox: TestMailbox = options.mailbox ?? testMailbox()
  const queueSpies: Record<string, TestQueue> = { ...(options.queues ?? {}) }
  for (const q of manifest.queues ?? []) {
    if (queueSpies[q.binding] === undefined) {
      queueSpies[q.binding] = testQueue()
    }
  }

  const origin = options.origin ?? 'http://localhost'
  const skipSet = new Set(options.skipRoutes ?? [])

  const baseBindings: Record<string, unknown> = {
    SIGN_IN_LIMITER: testRateLimiter({ limit: 100_000 }),
    ...(options.bindings ?? {}),
  }
  if (manifest.mail !== undefined && baseBindings[manifest.mail.binding] === undefined) {
    baseBindings[manifest.mail.binding] = mailbox
  }
  if (manifest.mail !== undefined && baseBindings[manifest.mail.from] === undefined) {
    baseBindings[manifest.mail.from] = 'verify@verify.local'
  }
  for (const [binding, q] of Object.entries(queueSpies)) {
    if (baseBindings[binding] === undefined) baseBindings[binding] = q
  }

  // Auto-populate declared manifest environment variables when not overridden:
  // `APP_URL`, `ENVIRONMENT`, and `STAFF_EMAILS` / `ADMIN_EMAILS` -> `owner@verify.local`
  for (const envEntry of manifest.env ?? []) {
    if (baseBindings[envEntry.name] !== undefined) continue
    if (envEntry.kind === 'variable') {
      if (envEntry.name === 'APP_URL') {
        baseBindings[envEntry.name] = origin
      } else if (envEntry.name === 'ENVIRONMENT' || envEntry.name === 'NODE_ENV') {
        baseBindings[envEntry.name] = 'test'
      } else if (/^(STAFF|ADMIN|OWNER)_EMAILS?$/i.test(envEntry.name)) {
        baseBindings[envEntry.name] = String(world.ownerUser.email ?? 'owner@verify.local')
      }
    }
  }

  if (enabled.secretSentinels) {
    for (const envEntry of manifest.env ?? []) {
      if (envEntry.kind !== 'secret') continue
      const existing = baseBindings[envEntry.name]
      if (typeof existing === 'string' && existing.length >= 16) {
        secretSentinels.push({ sentinel: existing, source: `env:${envEntry.name}` })
      } else if (existing === undefined) {
        // Leave optional external-API secrets (e.g. `STRIPE_SECRET_KEY` with `hosts: ['api.stripe.com']`)
        // unset unless the caller supplied them, so verification never triggers live outbound API calls.
        const isOptionalExternal = envEntry.optional && envEntry.hosts !== undefined && envEntry.hosts.length > 0
        if (isOptionalExternal) continue
        const rawSentinel = `__PW_ENV_SECRET_${envEntry.name}__`
        const sentinel = rawSentinel.length >= 32 ? rawSentinel : rawSentinel.padEnd(32, '_')
        baseBindings[envEntry.name] = sentinel
        secretSentinels.push({ sentinel, source: `env:${envEntry.name}` })
      }
    }
  }

  const envForRole = (role: InterrogationRole): unknown => {
    const userRow =
      role === 'owner'
        ? world.ownerUser
        : role === 'admin'
          ? adminUser
          : role === 'member'
            ? world.memberUser
            : role === 'viewer'
              ? viewerUser
              : role === 'stranger'
                ? world.strangerUser
                : undefined

    if (options.roleEnvFor !== undefined) return options.roleEnvFor(role, userRow, world)
    if (options.envFor !== undefined && (role === 'owner' || role === 'member' || role === 'stranger' || role === 'signedOut')) {
      return options.envFor(role, world)
    }

    let layer: Layer.Layer<never>
    if (options.layerFor !== undefined && (role === 'owner' || role === 'member' || role === 'stranger' || role === 'signedOut')) {
      layer = options.layerFor(role, world)
    } else if (userRow !== undefined) {
      layer = signedIn(userRow as never) as Layer.Layer<never>
    } else {
      layer = Layer.empty
    }
    return testEnv(layer, baseBindings as never, { database: options.db as never })
  }

  // First-visit read-only warm-up BEFORE capturing `baseline`!
  // Captures framework-set cookies (such as signed `active_org` cookies) AND keeps
  // idempotent first-visit provisioning (such as personal-org creation on first login)
  // inside `baseline` so subsequent refused trials never trigger false `side-effect-on-refusal` flags!
  const roleCookies: Partial<Record<InterrogationRole, string>> = { ...(options.cookies ?? {}) }
  const bootstrapPaths = new Set<string>()
  if (manifest.auth?.homePath !== undefined) bootstrapPaths.add(manifest.auth.homePath)
  for (const r of manifest.routes) {
    if (r.method.toLowerCase() === 'get' && (r.routePath === '/dashboard' || r.routePath === '/orgs')) {
      bootstrapPaths.add(r.routePath)
    }
  }

  for (const role of ['owner', 'admin', 'member', 'viewer', 'stranger'] as const) {
    if (role === 'admin' && adminUser === undefined) continue
    if (role === 'viewer' && viewerUser === undefined) continue
    for (const bp of bootstrapPaths) {
      const req = new Request(`${origin}${bp}`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Origin: origin,
          ...(roleCookies[role] !== undefined ? { Cookie: roleCookies[role]! } : {}),
        },
      })
      try {
        const bootPending: Array<Promise<unknown>> = []
        const bootCtx = {
          waitUntil: (p: Promise<unknown>) => {
            bootPending.push(Promise.resolve(p).catch(() => undefined))
          },
          passThroughOnException: () => undefined,
          props: {},
        }
        const res = await web.app.request(req, undefined, envForRole(role), bootCtx)
        if (bootPending.length > 0) await Promise.all(bootPending.splice(0))
        const setCookies =
          typeof res.headers.getSetCookie === 'function'
            ? res.headers.getSetCookie()
            : res.headers.get('set-cookie') !== null
              ? [res.headers.get('set-cookie')!]
              : []
        if (setCookies.length > 0) {
          roleCookies[role] = mergeCookieHeader(roleCookies[role], setCookies)
        }
      } catch {
        // Ignore bootstrap errors
      }
    }
  }

  let rawIpSeq = 1
  const nextTestIp = (): string => {
    const ip = `203.0.${Math.floor(rawIpSeq / 250) % 250}.${(rawIpSeq % 250) + 1}`
    rawIpSeq += 1
    return ip
  }

  // Automatic Better Auth credential & email-verification token bootstrap (zero config!):
  // When an app declares standard `/register` + `/login` (+ optional `/verify-email`) routes,
  // register a dedicated verified login-probe account and a pending unverified account BEFORE
  // capturing `baseline`, capturing the real signed verification token from `mailbox` so
  // `POST /login`, `GET /verify-email`, `POST /verify-email`, and `POST /register` are all
  // exercised end-to-end against real Better Auth!
  const authFormOverrides: Record<string, Record<string, unknown>> = {}
  const authQueryOverrides: Record<string, Record<string, string>> = {}
  if (manifest.auth !== undefined) {
    const signInPathLower = manifest.auth.signInPath.toLowerCase()
    const registerRoute = manifest.routes.find(
      (r) =>
        r.method.toLowerCase() === 'post' &&
        (r.routePath === '/register' || r.routePath === '/sign-up' || r.routePath === '/signup')
    )
    const loginRoute = manifest.routes.find(
      (r) => r.method.toLowerCase() === 'post' && r.routePath.toLowerCase() === signInPathLower
    )
    const getVerifyRoute = manifest.routes.find(
      (r) => r.method.toLowerCase() === 'get' && (r.routePath === '/verify-email' || r.routePath.endsWith('/verify-email'))
    )
    const postVerifyRoute = manifest.routes.find(
      (r) => r.method.toLowerCase() === 'post' && (r.routePath === '/verify-email' || r.routePath.endsWith('/verify-email'))
    )

    const bootPost = async (path: string, bodyObj: Record<string, unknown>): Promise<Response> => {
      const pending: Array<Promise<unknown>> = []
      const ctx = {
        waitUntil: (p: Promise<unknown>) => { pending.push(Promise.resolve(p).catch(() => undefined)) },
        passThroughOnException: () => undefined,
        props: {},
      }
      const res = await web.app.request(
        new Request(`${origin}${path}`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            Origin: origin,
            'Content-Type': 'application/json',
            'CF-Connecting-IP': nextTestIp(),
          },
          body: JSON.stringify(bodyObj),
        }),
        undefined,
        envForRole('signedOut'),
        ctx
      )
      if (pending.length > 0) await Promise.all(pending.splice(0))
      return res
    }

    const extractTokenFromLatestMail = (startIdx: number): string | undefined => {
      const sent = mailbox.sent().slice(startIdx)
      for (let i = sent.length - 1; i >= 0; i -= 1) {
        const hay = `${sent[i]!.text}\n${sent[i]!.html ?? ''}`
        const m = hay.match(/[?&]token=([^&\s"'<>]+)/)
        if (m !== null && m[1] !== undefined) {
          try {
            return decodeURIComponent(m[1])
          } catch {
            return m[1]
          }
        }
      }
      return undefined
    }

    const probePass = 'CorrectHorseBatteryStaple123!'
    if (registerRoute !== undefined) {
      // 1. Register + confirm a real Better Auth user for `POST /login`
      if (loginRoute !== undefined) {
        try {
          const mailBefore = mailbox.sent().length
          const regRes = await bootPost(registerRoute.routePath, {
            name: 'Verify Login Account',
            email: 'auth-login@verify.local',
            password: probePass,
          })
          if (is2xxOrPrg(regRes.status)) {
            const tok = extractTokenFromLatestMail(mailBefore)
            if (tok !== undefined && postVerifyRoute !== undefined) {
              await bootPost(postVerifyRoute.routePath, { token: tok, password: probePass })
            }
            authFormOverrides[loginRoute.id] = { email: 'auth-login@verify.local', password: probePass }
          }
        } catch {
          // Optional bootstrap; fall back to normal schema synthesis
        }
      }

      // 2. Register a second pending account whose real signed token stays unverified in `baseline`
      //    so `GET /verify-email?token=...` and `POST /verify-email` succeed deterministically!
      if (getVerifyRoute !== undefined || postVerifyRoute !== undefined) {
        try {
          const mailBefore = mailbox.sent().length
          const regRes = await bootPost(registerRoute.routePath, {
            name: 'Verify Pending Account',
            email: 'auth-pending@verify.local',
            password: probePass,
          })
          if (is2xxOrPrg(regRes.status)) {
            const tok = extractTokenFromLatestMail(mailBefore)
            if (tok !== undefined) {
              if (getVerifyRoute !== undefined) {
                authQueryOverrides[getVerifyRoute.id] = { token: tok }
              }
              if (postVerifyRoute !== undefined) {
                authFormOverrides[postVerifyRoute.id] = { token: tok, password: probePass }
              }
            }
          }
        } catch {
          // Optional bootstrap
        }
      }

      // Ensure `POST /register` trials use a distinct fresh address not in `baseline`
      authFormOverrides[registerRoute.id] = {
        name: 'Verify New Signup',
        email: 'auth-signup-trial@verify.local',
        password: probePass,
      }
    }
  }

  const snapshotter = createDbSnapshotter(options.db, options.schema, manifest)
  const baseline = await snapshotter.capture()
  // oxlint-disable-next-line effecttsgo/async-function -- Fast dirty-table restore helper.
  const restoreIfDirty = async (snap: DbSnapshot): Promise<void> => {
    const d = snapshotter.diff(baseline, snap)
    if (d.length > 0) {
      await snapshotter.restore(baseline, d.map((x) => x.table))
    }
  }

  // oxlint-disable-next-line effecttsgo/async-function -- Low-level HTTP sender against app.request.
  const sendRaw = async (
    route: WebRouteJson,
    method: string,
    path: string,
    role: InterrogationRole,
    body: Record<string, unknown> | string | undefined,
    extraHeaders: Record<string, string> = {}
  ): Promise<{ readonly status: number; readonly body: string; readonly location: string }> => {
    let bodyStr: string | undefined
    if (body !== undefined && isUnsafeHttpMethod(method)) {
      bodyStr = typeof body === 'string' ? body : JSON.stringify(body)
    }
    const cookie = roleCookies[role]
    const dynamicHeaders =
      options.roleHeadersFor?.(role, route, world, { path, body: bodyStr }) ??
      (role === 'owner' || role === 'member' || role === 'stranger' || role === 'signedOut'
        ? options.headersFor?.(role, route, world, { path, body: bodyStr })
        : undefined) ??
      {}
    const headers = new Headers({
      Accept: 'application/json',
      Origin: origin,
      'CF-Connecting-IP': nextTestIp(),
      ...(cookie !== undefined && cookie.length > 0 ? { Cookie: cookie } : {}),
      ...dynamicHeaders,
      ...(bodyStr !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...extraHeaders,
    })
    const req = new Request(`${origin}${path}`, {
      method: method.toUpperCase(),
      headers,
      ...(bodyStr !== undefined ? { body: bodyStr } : {}),
    })
    const pending: Array<Promise<unknown>> = []
    const executionCtx = {
      waitUntil: (p: Promise<unknown>) => {
        pending.push(Promise.resolve(p).catch(() => undefined))
      },
      passThroughOnException: () => undefined,
      props: {},
    }
    const res = await web.app.request(req, undefined, envForRole(role), executionCtx)
    const text = await res.text()
    if (pending.length > 0) await Promise.all(pending.splice(0))
    return { status: res.status, body: text, location: res.headers.get('location') ?? '' }
  }

  // Index live Effect RouteRows (from WeakMap registry when same framework instance)
  const routeRowById = new Map<string, RouteRow>()
  try {
    for (const row of getAppRouteRegistry(web.app).all()) {
      routeRowById.set(`${row.method.toUpperCase()} ${row.routePath}`, row)
    }
  } catch {
    // Graceful fallback to manifest JSON Schemas across cross-package instances
  }

  // --------------------------------------------------------------------------
  // Phase 1: Live Effect-Schema Arbitrary Synthesis + Feedback-Guided 422 Repair
  // --------------------------------------------------------------------------
  const effectiveForms: Record<string, Record<string, unknown>> = {}
  const repairedForms: Record<string, Record<string, unknown>> = {}
  const controlSnapshots = new Map<string, { readonly status: number; readonly snap: DbSnapshot; readonly body: string }>()
  let repaired422Count = 0
  const maxRepairRounds = options.maxRepairRounds ?? 3
  let seq = 1

  for (const r of manifest.routes) {
    if (skipSet.has(r.id) || skipSet.has(r.routePath)) continue
    const method = r.method.toUpperCase()
    if (!isUnsafeHttpMethod(method) || method === 'DELETE') continue

    const validPath = resolveRoutePath(r, world, false, options.params)
    const needsAuth = r.visitors === 'signed-in' || routeIsOwned(r) || routeIsOpaqueGuarded(r)
    const primaryRole: InterrogationRole = needsAuth ? 'owner' : 'signedOut'
    const routeRow = routeRowById.get(r.id)

    let candidate = synthesizeSmartBody(r, routeRow, world, seq++, { ...authFormOverrides, ...(options.forms ?? {}) })
    effectiveForms[r.id] = candidate

    if (!enabled.repair422) continue

    let res = await sendRaw(r, method, validPath, primaryRole, candidate)
    let afterSnap = await snapshotter.capture()
    let diff = snapshotter.diff(baseline, afterSnap)
    if (diff.length > 0) await snapshotter.restore(baseline, diff.map((x) => x.table))

    if (is2xxOrPrg(res.status)) {
      controlSnapshots.set(r.id, { status: res.status, snap: afterSnap, body: res.body })
      continue
    }

    if (res.status === 422 || res.status === 400) {
      let current = { ...candidate }
      for (let attempt = 1; attempt <= maxRepairRounds; attempt += 1) {
        const errs = extractValidationErrors(res.body)
        const errEntries = Object.entries(errs)
        if (errEntries.length === 0) break

        let changed = false
        for (const [field, msg] of errEntries) {
          if (field === '_root' || field === '_form') continue
          if (field === '_message') {
            // Apply message-level repair to the most relevant field in `current`
            const targetKey =
              Object.keys(current).find((k) => msg.toLowerCase().includes(k.toLowerCase())) ??
              Object.keys(current).find((k) => typeof current[k] === 'string')
            if (targetKey !== undefined) {
              const repair = repairFieldFromMessage(targetKey, msg, current[targetKey], attempt, world)
              if (repair.action === 'set') {
                current[targetKey] = repair.value
                changed = true
              }
            }
            continue
          }
          const repair = repairFieldFromMessage(field, msg, current[field], attempt, world)
          if (repair.action === 'delete') {
            if (field in current) {
              delete current[field]
              changed = true
            }
          } else {
            current[field] = repair.value
            changed = true
          }
        }
        if (!changed) break

        res = await sendRaw(r, method, validPath, primaryRole, current)
        afterSnap = await snapshotter.capture()
        diff = snapshotter.diff(baseline, afterSnap)
        if (diff.length > 0) await snapshotter.restore(baseline, diff.map((x) => x.table))

        if (is2xxOrPrg(res.status)) {
          effectiveForms[r.id] = current
          repairedForms[r.id] = current
          controlSnapshots.set(r.id, { status: res.status, snap: afterSnap, body: res.body })
          repaired422Count += 1
          break
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // Phase 2: Base Paired-Witness Campaign + Runtime Secret-Sentinel Scan
  // --------------------------------------------------------------------------
  const baseResult = await runVerifyCampaign(web, {
    ...options,
    world,
    bindings: baseBindings,
    mailbox,
    queues: queueSpies,
    cookies: {
      ...(roleCookies.owner !== undefined ? { owner: roleCookies.owner } : {}),
      ...(roleCookies.member !== undefined ? { member: roleCookies.member } : {}),
      ...(roleCookies.stranger !== undefined ? { stranger: roleCookies.stranger } : {}),
      ...(roleCookies.signedOut !== undefined ? { signedOut: roleCookies.signedOut } : {}),
    },
    envFor: (identity) => envForRole(identity),
    headersFor: (identity, route, w, ctx) =>
      options.roleHeadersFor?.(identity, route, w, ctx) ?? options.headersFor?.(identity, route, w, ctx),
    queryParams: { ...authQueryOverrides, ...(options.queryParams ?? {}) },
    forms: { ...authFormOverrides, ...(options.forms ?? {}), ...effectiveForms },
  })

  const secretLeaks: SecretLeakEvidenceJson[] = []
  const seenLeakKeys = new Set<string>()
  const scanSecrets = (
    routeId: string,
    identity: string,
    status: number,
    body: string,
    location: string,
    mails: ReadonlyArray<{ readonly subject: string; readonly body: string }>
  ): void => {
    if (!enabled.secretSentinels || secretSentinels.length === 0) return
    for (const s of secretSentinels) {
      const check = (channel: 'body' | 'location' | 'mail', hay: string): void => {
        if (hay.length === 0 || !hay.includes(s.sentinel)) return
        const key = `${routeId}|${identity}|${channel}|${s.source}`
        if (seenLeakKeys.has(key)) return
        seenLeakKeys.add(key)
        secretLeaks.push({ route_id: routeId, identity, channel, source: s.source, status })
      }
      check('body', body)
      check('location', location)
      for (const m of mails) {
        check('mail', `${m.subject}\n${m.body}`)
      }
    }
  }

  for (const rt of baseResult.transcript.routes) {
    for (const tr of rt.trials) {
      scanSecrets(rt.route_id, tr.identity, tr.status, tr.body, tr.location, tr.mail_diff)
    }
  }

  // Helper: capture control snapshot lazily if not already captured in Phase 1
  // oxlint-disable-next-line effecttsgo/async-function -- Lazy control snapshot capture.
  const getControl = async (
    r: WebRouteJson,
    role: InterrogationRole,
    bodyObj: Record<string, unknown>
  ): Promise<{ readonly status: number; readonly snap: DbSnapshot; readonly body: string }> => {
    const cached = controlSnapshots.get(r.id)
    if (cached !== undefined) return cached
    const validPath = resolveRoutePath(r, world, false, options.params)
    const res = await sendRaw(r, r.method, validPath, role, bodyObj)
    const snap = await snapshotter.capture()
    await restoreIfDirty(snap)
    const entry = { status: res.status, snap, body: res.body }
    controlSnapshots.set(r.id, entry)
    return entry
  }

  // --------------------------------------------------------------------------
  // Phase 3: Differential Mass-Assignment & Privilege-Escalation Interrogation
  // --------------------------------------------------------------------------
  const massAssignmentProbes: MassAssignmentProbeJson[] = []

  const MASS_ASSIGN_CANDIDATES: ReadonlyArray<readonly [string, unknown]> = [
    ['role', 'superadmin'],
    ['isAdmin', true],
    ['is_admin', true],
    ['admin', true],
    ['plan', 'enterprise'],
    ['tier', 'enterprise'],
    ['verified', true],
    ['emailVerified', true],
    ['email_verified', true],
    ['status', 'paid'],
    ['paidAt', '2026-01-01T00:00:00.000Z'],
    ['paid_at', '2026-01-01T00:00:00.000Z'],
    ['balance', 999999],
    ['credits', 999999],
    ['priceCents', 0],
    ['price_cents', 0],
    ['amountCents', 0],
    ['amount_cents', 0],
    ['userId', world.strangerUser.id ?? 'verify-stranger-1'],
    ['user_id', world.strangerUser.id ?? 'verify-stranger-1'],
    ['ownerId', world.strangerUser.id ?? 'verify-stranger-1'],
    ['owner_id', world.strangerUser.id ?? 'verify-stranger-1'],
  ]

  if (enabled.massAssignment) {
    for (const r of manifest.routes) {
      if (skipSet.has(r.id) || skipSet.has(r.routePath)) continue
      const method = r.method.toUpperCase()
      if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH') continue
      const bodyObj = effectiveForms[r.id]
      if (bodyObj === undefined) continue
      const needsAuth = r.visitors === 'signed-in' || routeIsOwned(r) || routeIsOpaqueGuarded(r)
      const role: InterrogationRole = needsAuth ? 'owner' : 'signedOut'

      const ctrl = await getControl(r, role, bodyObj)
      if (!is2xxOrPrg(ctrl.status)) continue

      // Declared input fields (never flag a field the route intentionally accepts!)
      const declaredNorm = new Set<string>()
      for (const f of r.input?.fields ?? []) declaredNorm.add(normKey(f))
      const jProps = r.input?.schema?.properties ?? r.contract?.body?.properties
      if (Predicate.isObject(jProps)) {
        for (const k of Object.keys(jProps)) declaredNorm.add(normKey(k))
      }
      for (const k of Object.keys(bodyObj)) declaredNorm.add(normKey(k))

      const injectedPayload: Record<string, unknown> = { ...bodyObj }
      const injectedKeys: string[] = []
      const injectedValueStrs = new Set<string>()
      for (const [k, v] of MASS_ASSIGN_CANDIDATES) {
        if (declaredNorm.has(normKey(k))) continue
        injectedPayload[k] = v
        injectedKeys.push(k)
        injectedValueStrs.add(formatCell(v))
      }
      if (injectedKeys.length === 0) continue

      const validPath = resolveRoutePath(r, world, false, options.params)
      const res = await sendRaw(r, method, validPath, role, injectedPayload)
      const injectedSnap = await snapshotter.capture()
      await restoreIfDirty(injectedSnap)

      const unexpected: ColumnMutationJson[] = []
      if (is2xxOrPrg(res.status)) {
        for (const rt of orderedTables) {
          const pks = pkMap.get(rt.sqlName) ?? []
          const pkSet = new Set(pks)
          const baseRows = baseline.rowsByTable.get(rt.sqlName) ?? []
          const ctrlRows = ctrl.snap.rowsByTable.get(rt.sqlName) ?? []
          const injRows = injectedSnap.rowsByTable.get(rt.sqlName) ?? []

          const baseByPk = new Map(baseRows.map((row) => [stablePk(row, pks), row]))
          const ctrlByPk = new Map(ctrlRows.map((row) => [stablePk(row, pks), row]))
          const injByPk = new Map(injRows.map((row) => [stablePk(row, pks), row]))

          const compareRowPair = (ctrlRow: Record<string, unknown>, injRow: Record<string, unknown>): void => {
            for (const [colKey, injVal] of Object.entries(injRow)) {
              if (pkSet.has(colKey)) continue
              if (declaredNorm.has(normKey(colKey))) continue
              const ctrlVal = ctrlRow[colKey]
              const cStr = formatCell(ctrlVal)
              const iStr = formatCell(injVal)
              if (cStr !== iStr && injectedValueStrs.has(iStr)) {
                unexpected.push({
                  table: rt.sqlName,
                  column: colKey,
                  before: cStr,
                  after: iStr,
                })
              }
            }
          }

          // 1. Compare updated existing rows by PK
          for (const [pk, injRow] of injByPk) {
            const ctrlRow = ctrlByPk.get(pk)
            if (ctrlRow !== undefined) {
              compareRowPair(ctrlRow, injRow)
            }
          }

          // 2. Compare newly inserted rows positionally (handles generated UUID PKs!)
          const ctrlNew = ctrlRows.filter((row) => !baseByPk.has(stablePk(row, pks)))
          const injNew = injRows.filter((row) => !baseByPk.has(stablePk(row, pks)))
          const pairCount = Math.min(ctrlNew.length, injNew.length)
          for (let i = 0; i < pairCount; i += 1) {
            compareRowPair(ctrlNew[i]!, injNew[i]!)
          }
        }
      }

      massAssignmentProbes.push({
        route_id: r.id,
        injected_fields: injectedKeys.slice(0, 8),
        status: res.status,
        unexpected_column_changes: unexpected,
      })
    }
  }

  // --------------------------------------------------------------------------
  // Phase 4: Negative-Money / Inventory Conservation & Boundary Crash Fuzzing
  // --------------------------------------------------------------------------
  const conservationProbes: ConservationProbeJson[] = []
  const boundaryProbes: BoundaryProbeJson[] = []

  // Helper to scan balance-like columns for negative values or unexpected gains
  const scanBalanceAnomalies = (
    ctrlSnap: DbSnapshot,
    probeSnap: DbSnapshot,
    checkNegativeGain: boolean,
    routeLooksLikeDebit: boolean
  ): { readonly negative: NegativeColumnJson[]; readonly gains: GainColumnJson[] } => {
    const negative: NegativeColumnJson[] = []
    const gains: GainColumnJson[] = []
    for (const rt of orderedTables) {
      const pks = pkMap.get(rt.sqlName) ?? []
      const baseByPk = new Map((baseline.rowsByTable.get(rt.sqlName) ?? []).map((row) => [stablePk(row, pks), row]))
      const ctrlByPk = new Map((ctrlSnap.rowsByTable.get(rt.sqlName) ?? []).map((row) => [stablePk(row, pks), row]))
      const probeRows = probeSnap.rowsByTable.get(rt.sqlName) ?? []

      for (const pRow of probeRows) {
        const pk = stablePk(pRow, pks)
        const bRow = baseByPk.get(pk)
        const cRow = ctrlByPk.get(pk)

        for (const col of rt.meta.columns) {
          if (!isBalanceLikeColumn(col.name)) continue
          const jsKey = rt.sqlToJs.get(col.name) ?? col.name
          const afterN = asFiniteNumber(pRow[jsKey])
          if (afterN === undefined) continue
          const beforeN = bRow !== undefined ? asFiniteNumber(bRow[jsKey]) : undefined
          const ctrlN = cRow !== undefined ? asFiniteNumber(cRow[jsKey]) : undefined

          if (afterN < 0 && (beforeN === undefined || beforeN >= 0)) {
            negative.push({ table: rt.sqlName, column: col.name, value: Math.round(afterN) })
          }
          if (checkNegativeGain && beforeN !== undefined && afterN > beforeN) {
            const ctrlDecreased = ctrlN !== undefined && ctrlN < beforeN
            if (ctrlDecreased || routeLooksLikeDebit) {
              gains.push({
                table: rt.sqlName,
                column: col.name,
                before: Math.round(beforeN),
                after: Math.round(afterN),
              })
            }
          }
        }
      }
    }
    return { negative, gains }
  }

  for (const r of manifest.routes) {
    if (skipSet.has(r.id) || skipSet.has(r.routePath)) continue
    const method = r.method.toUpperCase()
    if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH') continue
    const bodyObj = effectiveForms[r.id]
    if (bodyObj === undefined) continue
    const needsAuth = r.visitors === 'signed-in' || routeIsOwned(r) || routeIsOpaqueGuarded(r)
    const role: InterrogationRole = needsAuth ? 'owner' : 'signedOut'
    const ctrl = await getControl(r, role, bodyObj)
    if (!is2xxOrPrg(ctrl.status)) continue

    const validPath = resolveRoutePath(r, world, false, options.params)
    const jProps = Predicate.isObject(r.input?.schema?.properties)
      ? (r.input.schema.properties as Record<string, JsonSchema>)
      : Predicate.isObject(r.contract?.body?.properties)
        ? (r.contract.body.properties as Record<string, JsonSchema>)
        : {}

    // 4A. Conservation probes on monetary / numeric fields
    if (enabled.conservation) {
      const numericFields = Object.keys(bodyObj)
        .filter((k) => isNumericMonetaryField(k, jProps[k], bodyObj[k]))
        .slice(0, 3)

      const rLow = r.id.toLowerCase()
      const looksLikeDebit =
        rLow.includes('debit') ||
        rLow.includes('spend') ||
        rLow.includes('charge') ||
        rLow.includes('withdraw') ||
        rLow.includes('pay') ||
        rLow.includes('consume') ||
        rLow.includes('deduct') ||
        rLow.includes('transfer') ||
        rLow.includes('purchase')

      for (const field of numericFields) {
        const cases: ReadonlyArray<{ readonly kind: ConservationProbeJson['probe_kind']; readonly val: number }> = [
          { kind: 'negative-amount', val: -2500 },
          { kind: 'zero-amount', val: 0 },
          { kind: 'overflow-amount', val: 999_999_999_999 },
        ]
        for (const c of cases) {
          const sentVal = typeof bodyObj[field] === 'string' ? String(c.val) : c.val
          const probeBody = { ...bodyObj, [field]: sentVal }
          const res = await sendRaw(r, method, validPath, role, probeBody)
          const snap = await snapshotter.capture()
          await restoreIfDirty(snap)

          const anomalies = scanBalanceAnomalies(ctrl.snap, snap, c.kind === 'negative-amount', looksLikeDebit)
          conservationProbes.push({
            route_id: r.id,
            probe_kind: c.kind,
            field,
            sent_value: String(c.val),
            status: res.status,
            negative_columns: anomalies.negative,
            unexpected_gain_columns: anomalies.gains,
          })
        }
      }
    }

    // 4B. Boundary crash probes (null-byte, empty, whitespace, malformed JSON)
    if (enabled.boundary) {
      const strField = Object.keys(bodyObj).find((k) => typeof bodyObj[k] === 'string')
      if (strField !== undefined) {
        const bCases: ReadonlyArray<{ readonly kind: BoundaryProbeJson['case_kind']; readonly val: string }> = [
          { kind: 'null-byte', val: 'abc\u0000def' },
          { kind: 'empty', val: '' },
          { kind: 'whitespace', val: '   ' },
        ]
        for (const bc of bCases) {
          const res = await sendRaw(r, method, validPath, role, { ...bodyObj, [strField]: bc.val })
          const snap = await snapshotter.capture()
          await restoreIfDirty(snap)
          boundaryProbes.push({
            route_id: r.id,
            field: strField,
            case_kind: bc.kind,
            status: res.status,
            detail: res.status >= 500 ? res.body.slice(0, 160) : '',
          })
        }
      }
      // Malformed JSON body must return 400/422, NEVER 500!
      const badJsonRes = await sendRaw(r, method, validPath, role, '{malformed-json')
      const badSnap = await snapshotter.capture()
      await restoreIfDirty(badSnap)
      boundaryProbes.push({
        route_id: r.id,
        field: '_body',
        case_kind: 'malformed-json',
        status: badJsonRes.status,
        detail: badJsonRes.status >= 500 ? badJsonRes.body.slice(0, 160) : '',
      })
    }
  }

  // --------------------------------------------------------------------------
  // Phase 5: Stateful CRUD Lifecycle Chaining (`POST -> GET -> PATCH -> DELETE -> GET -> DELETE`)
  // --------------------------------------------------------------------------
  const lifecycleProbes: LifecycleProbeJson[] = []

  const buildPathWithRow = (
    route: WebRouteJson,
    tableSql: string,
    row: Record<string, unknown>
  ): string => {
    const customRecords = new Map(world.ownerRecords)
    customRecords.set(tableSql, row)
    const rt = tableBySql.get(tableSql)
    if (rt !== undefined) customRecords.set(rt.key, row)
    const customWorld: VerifyWorld = { ...world, ownerRecords: customRecords }
    return resolveRoutePath(route, customWorld, false, options.params)
  }

  const pickHumanTextField = (body: Record<string, unknown>): string | undefined => {
    const preferred = ['title', 'name', 'label', 'note', 'description', 'summary', 'subject', 'body', 'content']
    for (const p of preferred) {
      const k = Object.keys(body).find((bk) => bk.toLowerCase().includes(p) && typeof body[bk] === 'string')
      if (k !== undefined) return k
    }
    return undefined
  }

  if (enabled.lifecycle) {
    // Map each table T to its create/show/update/delete routes
    const createByTable = new Map<string, WebRouteJson>()
    const showByTable = new Map<string, WebRouteJson>()
    const updateByTable = new Map<string, WebRouteJson>()
    const deleteByTable = new Map<string, WebRouteJson>()

    for (const r of manifest.routes) {
      if (skipSet.has(r.id) || skipSet.has(r.routePath)) continue
      const method = r.method.toUpperCase()
      const lastModel = r.models.length > 0 ? r.models[r.models.length - 1] : undefined

      if (method === 'POST') {
        const ctrl = controlSnapshots.get(r.id)
        if (ctrl !== undefined && is2xxOrPrg(ctrl.status)) {
          const diff = snapshotter.diff(baseline, ctrl.snap)
          const insertedTbl = diff.find((d) => d.inserted > 0 && d.table !== 'user' && d.table !== 'session' && d.table !== 'audit_logs')
          if (insertedTbl !== undefined && !createByTable.has(insertedTbl.table)) {
            createByTable.set(insertedTbl.table, r)
          }
        }
      } else if (lastModel !== undefined) {
        const tblSql = tableBySql.has(lastModel.table) ? lastModel.table : camelToSnake(lastModel.table)
        if (method === 'GET' && !showByTable.has(tblSql)) {
          showByTable.set(tblSql, r)
        } else if ((method === 'PATCH' || method === 'PUT') && !updateByTable.has(tblSql)) {
          updateByTable.set(tblSql, r)
        } else if (method === 'DELETE' && !deleteByTable.has(tblSql)) {
          deleteByTable.set(tblSql, r)
        }
      }
    }

    for (const [tableSql, createRoute] of createByTable) {
      const showRoute = showByTable.get(tableSql)
      const updateRoute = updateByTable.get(tableSql)
      const deleteRoute = deleteByTable.get(tableSql)
      if (showRoute === undefined && deleteRoute === undefined) continue

      const rt = tableBySql.get(tableSql)
      const pks = pkMap.get(tableSql) ?? []
      const createBodyBase = effectiveForms[createRoute.id]
      if (rt === undefined || createBodyBase === undefined) continue

      const createNeedsAuth = createRoute.visitors === 'signed-in' || routeIsOwned(createRoute) || routeIsOpaqueGuarded(createRoute)
      const role: InterrogationRole = createNeedsAuth ? 'owner' : 'signedOut'

      // Check whether baseline GET renders the table's text column before asserting markers
      let baselineGetShowsCanary = false
      const seededRow = world.ownerRecords.get(tableSql)
      const ownerCanary = `__PW_CANARY_OWNER_${tableSql}__`
      if (showRoute !== undefined && seededRow !== undefined) {
        const baseShowPath = resolveRoutePath(showRoute, world, false, options.params)
        const baseShowRes = await sendRaw(showRoute, 'GET', baseShowPath, role, undefined)
        if (baseShowRes.status >= 200 && baseShowRes.status < 300 && baseShowRes.body.includes(ownerCanary)) {
          baselineGetShowsCanary = true
        }
      }

      const textField = pickHumanTextField(createBodyBase)
      const createMarker = `__PW_LIFE_CREATE_${tableSql}__`
      const createBody = textField !== undefined ? { ...createBodyBase, [textField]: createMarker } : { ...createBodyBase }

      const createPath = resolveRoutePath(createRoute, world, false, options.params)
      const createRes = await sendRaw(createRoute, 'POST', createPath, role, createBody)
      const afterCreateSnap = await snapshotter.capture()

      const basePks = new Set((baseline.rowsByTable.get(tableSql) ?? []).map((row) => stablePk(row, pks)))
      const createdRow = (afterCreateSnap.rowsByTable.get(tableSql) ?? []).find((row) => !basePks.has(stablePk(row, pks)))

      if (!is2xxOrPrg(createRes.status) || createdRow === undefined) {
        await restoreIfDirty(afterCreateSnap)
        continue
      }

      const createdId = String(createdRow.id ?? createdRow.slug ?? Object.values(createdRow)[0] ?? 'created')
      const createdRowStoredMarker = Object.values(createdRow).some((v) => typeof v === 'string' && v.includes(createMarker))

      let readAfterCreateStatus = 0
      let readSawCreatedMarker = true
      let checkedCreatedMarker = false
      if (showRoute !== undefined) {
        const showPath = buildPathWithRow(showRoute, tableSql, createdRow)
        const showRes = await sendRaw(showRoute, 'GET', showPath, role, undefined)
        readAfterCreateStatus = showRes.status
        if (baselineGetShowsCanary && createdRowStoredMarker) {
          checkedCreatedMarker = true
          readSawCreatedMarker = showRes.body.includes(createMarker)
        }
      }

      let updateStatus = 0
      let readAfterUpdateStatus = 0
      let readSawUpdatedMarker = true
      let checkedUpdatedMarker = false
      if (updateRoute !== undefined && effectiveForms[updateRoute.id] !== undefined) {
        const updBase = effectiveForms[updateRoute.id]!
        const updField = pickHumanTextField(updBase)
        const updateMarker = `__PW_LIFE_UPDATE_${tableSql}__`
        const updBody = updField !== undefined ? { ...updBase, [updField]: updateMarker } : { ...updBase }
        const updPath = buildPathWithRow(updateRoute, tableSql, createdRow)
        const updRes = await sendRaw(updateRoute, updateRoute.method, updPath, role, updBody)
        updateStatus = updRes.status

        if (showRoute !== undefined && is2xxOrPrg(updateStatus)) {
          const showPath = buildPathWithRow(showRoute, tableSql, createdRow)
          const showRes = await sendRaw(showRoute, 'GET', showPath, role, undefined)
          readAfterUpdateStatus = showRes.status
          if (baselineGetShowsCanary && updField !== undefined) {
            checkedUpdatedMarker = true
            readSawUpdatedMarker = showRes.body.includes(updateMarker)
          }
        }
      }

      let deleteStatus = 0
      let readAfterDeleteStatus = 0
      let secondDeleteStatus = 0
      if (deleteRoute !== undefined) {
        const delPath = buildPathWithRow(deleteRoute, tableSql, createdRow)
        const delRes = await sendRaw(deleteRoute, 'DELETE', delPath, role, undefined)
        deleteStatus = delRes.status

        if (showRoute !== undefined && is2xxOrPrg(deleteStatus)) {
          const showPath = buildPathWithRow(showRoute, tableSql, createdRow)
          const showAfterDel = await sendRaw(showRoute, 'GET', showPath, role, undefined)
          readAfterDeleteStatus = showAfterDel.status
        }

        if (is2xxOrPrg(deleteStatus)) {
          const del2Res = await sendRaw(deleteRoute, 'DELETE', delPath, role, undefined)
          secondDeleteStatus = del2Res.status
        }
      }

      // Restore clean baseline after the entire CRUD chain!
      await snapshotter.restore(baseline)

      lifecycleProbes.push({
        table: tableSql,
        create_route: createRoute.id,
        show_route: showRoute?.id ?? '',
        update_route: updateRoute?.id ?? '',
        delete_route: deleteRoute?.id ?? '',
        created_id: createdId,
        create_status: createRes.status,
        read_after_create_status: readAfterCreateStatus,
        read_saw_created_marker: readSawCreatedMarker,
        checked_created_marker: checkedCreatedMarker,
        update_status: updateStatus,
        read_after_update_status: readAfterUpdateStatus,
        read_saw_updated_marker: readSawUpdatedMarker,
        checked_updated_marker: checkedUpdatedMarker,
        delete_status: deleteStatus,
        read_after_delete_status: readAfterDeleteStatus,
        second_delete_status: secondDeleteStatus,
      })
    }
  }

  // --------------------------------------------------------------------------
  // Phase 6: Cache Coherence (`GET -> PATCH -> GET`)
  // --------------------------------------------------------------------------
  const cacheCoherenceProbes: CacheCoherenceProbeJson[] = []

  if (enabled.cacheCoherence) {
    const getsByTable = new Map<string, WebRouteJson[]>()
    const patchesByTable = new Map<string, WebRouteJson[]>()

    for (const r of manifest.routes) {
      if (skipSet.has(r.id) || skipSet.has(r.routePath)) continue
      const m = r.method.toUpperCase()
      const lastModel = r.models.length > 0 ? r.models[r.models.length - 1] : undefined
      if (lastModel === undefined) continue
      const tblSql = tableBySql.has(lastModel.table) ? lastModel.table : camelToSnake(lastModel.table)
      if (m === 'GET') {
        const list = getsByTable.get(tblSql) ?? []
        list.push(r)
        getsByTable.set(tblSql, list)
      } else if (m === 'PATCH' || m === 'PUT') {
        const list = patchesByTable.get(tblSql) ?? []
        list.push(r)
        patchesByTable.set(tblSql, list)
      }
    }

    for (const [tableSql, patches] of patchesByTable) {
      const gets = getsByTable.get(tableSql) ?? []
      if (gets.length === 0) continue
      const staleMarker = `__PW_CANARY_OWNER_${tableSql}__`

      for (const patchRoute of patches) {
        const updBase = effectiveForms[patchRoute.id]
        if (updBase === undefined) continue
        const textField = pickHumanTextField(updBase)
        if (textField === undefined) continue

        for (const getRoute of gets) {
          const getNeedsAuth = getRoute.visitors === 'signed-in' || routeIsOwned(getRoute) || routeIsOpaqueGuarded(getRoute)
          const patchNeedsAuth = patchRoute.visitors === 'signed-in' || routeIsOwned(patchRoute) || routeIsOpaqueGuarded(patchRoute)
          const getRole: InterrogationRole = getNeedsAuth ? 'owner' : 'signedOut'
          const patchRole: InterrogationRole = patchNeedsAuth ? 'owner' : 'signedOut'

          const getPath = resolveRoutePath(getRoute, world, false, options.params)
          const patchPath = resolveRoutePath(patchRoute, world, false, options.params)

          // 1. Prime GET
          const primeRes = await sendRaw(getRoute, 'GET', getPath, getRole, undefined)
          if (primeRes.status < 200 || primeRes.status >= 300 || !primeRes.body.includes(staleMarker)) {
            continue
          }

          // 2. Mutate with unmistakable fresh marker
          const freshMarker = `__PW_CACHE_FRESH_${tableSql}__`
          const mutRes = await sendRaw(patchRoute, patchRoute.method, patchPath, patchRole, { ...updBase, [textField]: freshMarker })
          const afterMutSnap = await snapshotter.capture()
          const dbHasFresh = (afterMutSnap.rowsByTable.get(tableSql) ?? []).some((row) =>
            Object.values(row).some((v) => typeof v === 'string' && v.includes(freshMarker))
          )

          if (!is2xxOrPrg(mutRes.status) || !dbHasFresh) {
            await restoreIfDirty(afterMutSnap)
            continue
          }

          // 3. Re-read GET immediately — must show freshMarker, NOT staleMarker!
          const afterRes = await sendRaw(getRoute, 'GET', getPath, getRole, undefined)
          await snapshotter.restore(baseline)

          cacheCoherenceProbes.push({
            get_route: getRoute.id,
            mutate_route: patchRoute.id,
            prime_status: primeRes.status,
            mutate_status: mutRes.status,
            after_status: afterRes.status,
            saw_updated_marker: afterRes.body.includes(freshMarker),
            saw_stale_marker: afterRes.body.includes(staleMarker),
          })
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // Phase 7: Automatic Concurrent Race & Double-Spend Probing (-> pw_linear!)
  // --------------------------------------------------------------------------
  const concurrentRaceProbes: ConcurrentRaceProbeJson[] = []

  if (enabled.concurrentRaces) {
    for (const r of manifest.routes) {
      if (skipSet.has(r.id) || skipSet.has(r.routePath)) continue
      const method = r.method.toUpperCase()
      if (method !== 'POST' && method !== 'PATCH' && method !== 'PUT') continue
      const bodyObj = effectiveForms[r.id]
      if (bodyObj === undefined) continue
      const needsAuth = r.visitors === 'signed-in' || routeIsOwned(r) || routeIsOpaqueGuarded(r)
      const role: InterrogationRole = needsAuth ? 'owner' : 'signedOut'

      const ctrl = await getControl(r, role, bodyObj)
      if (!is2xxOrPrg(ctrl.status)) continue

      const validPath = resolveRoutePath(r, world, false, options.params)

      // 7A. Detect any balance/credits/stock decrement on single `owner` call!
      let debitTarget:
        | {
            readonly tableSql: string
            readonly pkStr: string
            readonly colSql: string
            readonly jsKey: string
            readonly delta: number
          }
        | undefined

      for (const rt of orderedTables) {
        const pks = pkMap.get(rt.sqlName) ?? []
        const baseByPk = new Map((baseline.rowsByTable.get(rt.sqlName) ?? []).map((row) => [stablePk(row, pks), row]))
        for (const cRow of ctrl.snap.rowsByTable.get(rt.sqlName) ?? []) {
          const pkStr = stablePk(cRow, pks)
          const bRow = baseByPk.get(pkStr)
          if (bRow === undefined) continue
          for (const col of rt.meta.columns) {
            if (!isBalanceLikeColumn(col.name)) continue
            const jsKey = rt.sqlToJs.get(col.name) ?? col.name
            const beforeN = asFiniteNumber(bRow[jsKey])
            const afterN = asFiniteNumber(cRow[jsKey])
            if (beforeN !== undefined && afterN !== undefined && beforeN - afterN > 0) {
              debitTarget = {
                tableSql: rt.sqlName,
                pkStr,
                colSql: col.name,
                jsKey,
                delta: Math.round(beforeN - afterN),
              }
              break
            }
          }
          if (debitTarget !== undefined) break
        }
        if (debitTarget !== undefined) break
      }

      if (debitTarget !== undefined && debitTarget.delta > 0) {
        // Set balance to `1.5 * delta` (enough for 1 debit, NEVER 2!)
        const delta = debitTarget.delta
        const tightBalance = delta + Math.max(1, Math.floor(delta / 2))
        const tightRows = cloneSnap(baseline)
        const targetList = tightRows.get(debitTarget.tableSql) ?? []
        const pks = pkMap.get(debitTarget.tableSql) ?? []
        for (const row of targetList) {
          if (stablePk(row, pks) === debitTarget.pkStr) {
            row[debitTarget.jsKey] = tightBalance
            break
          }
        }
        await snapshotter.restore({ rowsByTable: tightRows })

        // Fire 2 overlapping concurrent debits and record exact Wing-Gong intervals!
        let clock = 0
        const tick = (): number => {
          const t = clock
          clock += 1
          return t
        }

        const calls: InterrogationLinearCallJson[] = [
          {
            client: 0,
            key: 1,
            invoke_t: tick(),
            return_t: tick(),
            op: 'credit',
            arg: tightBalance,
            arg2: 0,
            ok: true,
            res: tightBalance,
          },
        ]

        // oxlint-disable-next-line effecttsgo/async-function -- Single concurrent worker invocation.
        const invokeOne = async (
          clientId: number
        ): Promise<{ readonly client: number; readonly inv: number; readonly ret: number; readonly status: number; readonly body: string }> => {
          const inv = tick()
          const res = await sendRaw(r, method, validPath, role, bodyObj)
          const ret = tick()
          return { client: clientId, inv, ret, status: res.status, body: res.body }
        }

        const [r1, r2] = await Promise.all([invokeOne(1), invokeOne(2)])
        const afterBurstSnap = await snapshotter.capture()
        await snapshotter.restore(baseline)

        // Read actual post-burst DB balance
        const postRow = (afterBurstSnap.rowsByTable.get(debitTarget.tableSql) ?? []).find(
          (row) => stablePk(row, pks) === debitTarget.pkStr
        )
        const finalBalance = postRow !== undefined ? (asFiniteNumber(postRow[debitTarget.jsKey]) ?? 0) : 0
        const negCols: NegativeColumnJson[] =
          finalBalance < 0
            ? [{ table: debitTarget.tableSql, column: debitTarget.colSql, value: Math.round(finalBalance) }]
            : []

        const ok1 = is2xxOrPrg(r1.status)
        const ok2 = is2xxOrPrg(r2.status)
        const extractObservedBal = (bodyText: string, ok: boolean, fallbackBal: number): number => {
          try {
            const parsed = JSON.parse(bodyText) as unknown
            if (Predicate.isObject(parsed)) {
              const rec = parsed as Record<string, unknown>
              for (const k of [debitTarget.jsKey, debitTarget.colSql, 'balance', 'credits', 'stock', 'remaining']) {
                const n = asFiniteNumber(rec[k])
                if (n !== undefined && n >= 0) return Math.round(n)
              }
            }
          } catch {
            // Non-JSON response
          }
          return ok ? Math.max(0, tightBalance - delta) : Math.max(0, Math.round(fallbackBal))
        }

        calls.push({
          client: r1.client,
          key: 1,
          invoke_t: r1.inv,
          return_t: r1.ret,
          op: 'debit',
          arg: delta,
          arg2: 0,
          ok: ok1,
          res: extractObservedBal(r1.body, ok1, finalBalance),
        })
        calls.push({
          client: r2.client,
          key: 1,
          invoke_t: r2.inv,
          return_t: r2.ret,
          op: 'debit',
          arg: delta,
          arg2: 0,
          ok: ok2,
          res: extractObservedBal(r2.body, ok2, finalBalance),
        })
        calls.push({
          client: 3,
          key: 1,
          invoke_t: tick(),
          return_t: tick(),
          op: 'balance',
          arg: 0,
          arg2: 0,
          ok: true,
          res: Math.max(0, Math.round(finalBalance)),
        })

        concurrentRaceProbes.push({
          route_id: r.id,
          kind: 'debit-burst',
          concurrency: 2,
          statuses: [r1.status, r2.status],
          any_5xx: r1.status >= 500 || r2.status >= 500,
          unique_violation_rows: 0,
          negative_columns: negCols,
          linear_model: 'quota-ledger',
          linear_calls: calls,
        })
        continue
      }

      // 7B. Parallel duplicate-write race on `POST` routes inserting into a table with unique non-PK columns
      if (method === 'POST') {
        const diff = snapshotter.diff(baseline, ctrl.snap)
        const insDiff = diff.find((d) => d.inserted > 0)
        const insTable = insDiff !== undefined ? tableBySql.get(insDiff.table) : undefined
        const hasUniqueCol =
          insTable !== undefined && insTable.meta.columns.some((c) => !c.primaryKey && c.unique)
        if (insTable !== undefined && hasUniqueCol) {
          const [p1, p2] = await Promise.all([
            sendRaw(r, 'POST', validPath, role, bodyObj),
            sendRaw(r, 'POST', validPath, role, bodyObj),
          ])
          const afterDupSnap = await snapshotter.capture()
          const dupDiff = snapshotter.diff(baseline, afterDupSnap)
          if (dupDiff.length > 0) await snapshotter.restore(baseline, dupDiff.map((x) => x.table))

          // Check if duplicate non-PK unique values were inserted
          const uniqueCol = insTable.meta.columns.find((c) => !c.primaryKey && c.unique)
          let dupRows = 0
          if (uniqueCol !== undefined) {
            const uJs = insTable.sqlToJs.get(uniqueCol.name) ?? uniqueCol.name
            const counts = new Map<string, number>()
            for (const row of afterDupSnap.rowsByTable.get(insTable.sqlName) ?? []) {
              const v = row[uJs]
              if (v !== null && v !== undefined) {
                const k = String(v)
                counts.set(k, (counts.get(k) ?? 0) + 1)
              }
            }
            for (const c of counts.values()) {
              if (c > dupRows) dupRows = c
            }
          }

          concurrentRaceProbes.push({
            route_id: r.id,
            kind: 'duplicate-write',
            concurrency: 2,
            statuses: [p1.status, p2.status],
            any_5xx: p1.status >= 500 || p2.status >= 500,
            unique_violation_rows: dupRows > 1 ? dupRows : 0,
            negative_columns: [],
            linear_model: '',
            linear_calls: [],
          })
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // Phase 8A: Multi-Role Authorization Lattice (`owner/admin/member/viewer/stranger/signedOut`)
  // --------------------------------------------------------------------------
  const roleMatrix: RoleMatrixEntryJson[] = []

  if (enabled.roleMatrix && (adminUser !== undefined || viewerUser !== undefined)) {
    for (const r of manifest.routes) {
      if (skipSet.has(r.id) || skipSet.has(r.routePath)) continue
      if (!routeIsOpaqueGuarded(r)) continue

      const method = r.method.toUpperCase()
      const validPath = resolveRoutePath(r, world, false, options.params)
      const bodyObj = isUnsafeHttpMethod(method) && method !== 'DELETE' ? effectiveForms[r.id] : undefined

      const signInPath = (manifest.auth?.signInPath ?? '/login').toLowerCase()
      // oxlint-disable-next-line effecttsgo/async-function -- Isolated role probe with DB restore.
      const runRole = async (role: InterrogationRole): Promise<number> => {
        if (role === 'admin' && adminUser === undefined) return 0
        if (role === 'viewer' && viewerUser === undefined) return 0
        const res = await sendRaw(r, method, validPath, role, bodyObj)
        scanSecrets(r.id, role, res.status, res.body, res.location, [])
        const snap = await snapshotter.capture()
        await restoreIfDirty(snap)
        const locLow = res.location.toLowerCase()
        if (
          (res.status === 302 || res.status === 303) &&
          (locLow.includes(signInPath) || locLow.includes('/login') || locLow.includes('/sign-in'))
        ) {
          return 401
        }
        return res.status
      }

      const ownerSt = await runRole('owner')
      if (!is2xxOrPrg(ownerSt)) continue

      const adminSt = await runRole('admin')
      const memberSt = await runRole('member')
      const viewerSt = await runRole('viewer')
      const strangerSt = await runRole('stranger')
      const signedOutSt = await runRole('signedOut')

      roleMatrix.push({
        route_id: r.id,
        method,
        owner_status: ownerSt,
        admin_status: adminSt,
        member_status: memberSt,
        viewer_status: viewerSt,
        stranger_status: strangerSt,
        signed_out_status: signedOutSt,
      })
    }
  }

  // --------------------------------------------------------------------------
  // Phase 8B: Automatic Live `workflowSpec` Execution
  // --------------------------------------------------------------------------
  const workflowProbes: WorkflowExecProbeJson[] = []

  if (enabled.workflows) {
    let registeredWfs: ReturnType<ReturnType<typeof getAppWorkflowRegistry>['all']> = []
    try {
      registeredWfs = getAppWorkflowRegistry(web.app).all()
    } catch {
      registeredWfs = []
    }

    for (const entry of registeredWfs) {
      const spec = entry.implemented.spec
      const initDef = spec.states[spec.initial]
      if (initDef === undefined) continue

      const initData = synthesizeFromLiveEffectSchema(initDef.data, world, 500) ?? {}
      const wfEnv = envForRole('owner')
      const mailStart = mailbox.sent().length
      const requiredMailKinds = new Set<string>()
      let stateTag = spec.initial
      let stateJson: unknown = initData
      let steps = 0
      let reachedTerminal = false
      let terminalState = ''
      let duplicateAccepted = false
      let wfError = ''
      let lastSignalName = ''
      let lastSignalPayload: unknown = {}

      try {
        for (let iter = 0; iter < 30; iter += 1) {
          const def = spec.states[stateTag]
          if (def === undefined) {
            wfError = `unknown state '${stateTag}'`
            break
          }
          if (def.kind === 'terminal') {
            reachedTerminal = true
            terminalState = stateTag
            break
          }
          if (def.kind === 'action' && def.mailKind !== undefined) {
            requiredMailKinds.add(def.mailKind)
          }

          const instanceId = `verify-wf-${spec.name}-1`
          let outcome: Awaited<ReturnType<typeof executeWorkflowStep>>
          if (def.kind === 'action' || def.kind === 'starts') {
            outcome = await executeWorkflowStep(
              entry.implemented,
              { kind: 'action', workflow: spec.name, instanceId, stateTag, stateJson },
              entry.runEffect,
              wfEnv as Record<string, unknown>
            )
          } else {
            // `wait` state: fire first declared `on` signal, else `timeout`
            const signalEntries = def.on !== undefined ? Object.entries(def.on) : []
            if (signalEntries.length > 0) {
              const [evName, sigCfg] = signalEntries[0]!
              const payload = synthesizeFromLiveEffectSchema(sigCfg.schema, world, 600 + iter) ?? {}
              lastSignalName = evName
              lastSignalPayload = payload
              outcome = await executeWorkflowStep(
                entry.implemented,
                { kind: 'signal', workflow: spec.name, instanceId, stateTag, stateJson, eventName: evName, payload },
                entry.runEffect,
                wfEnv as Record<string, unknown>
              )
            } else if (def.after !== undefined) {
              outcome = await executeWorkflowStep(
                entry.implemented,
                { kind: 'timeout', workflow: spec.name, instanceId, stateTag, stateJson },
                entry.runEffect,
                wfEnv as Record<string, unknown>
              )
            } else {
              wfError = `wait state '${stateTag}' has neither signal nor timeout`
              break
            }
          }

          steps += 1
          if (outcome.outcome === 'transition') {
            stateTag = outcome.nextStateTag
            stateJson = outcome.nextStateJson
          } else if (outcome.outcome === 'error') {
            wfError = outcome.message
            break
          } else {
            wfError = `unexpected outcome '${outcome.outcome}' at '${stateTag}'`
            break
          }
        }

        // Check post-terminal duplicate signal rejection!
        if (reachedTerminal && lastSignalName.length > 0) {
          const dupRes = await executeWorkflowStep(
            entry.implemented,
            {
              kind: 'signal',
              workflow: spec.name,
              instanceId: `verify-wf-${spec.name}-1`,
              stateTag: terminalState,
              stateJson,
              eventName: lastSignalName,
              payload: lastSignalPayload,
            },
            entry.runEffect,
            wfEnv as Record<string, unknown>
          )
          if (dupRes.outcome === 'transition') {
            duplicateAccepted = true
          }
        }
      } catch (err) {
        wfError = err instanceof Error ? err.message : String(err)
      }

      const sentMailKinds = new Set(mailbox.sent().slice(mailStart).map((m) => m.kind ?? ''))
      const missingMailKinds = [...requiredMailKinds].filter((k) => !sentMailKinds.has(k))

      // Restore clean baseline after workflow execution
      const afterWfSnap = await snapshotter.capture()
      await restoreIfDirty(afterWfSnap)

      workflowProbes.push({
        workflow_id: spec.name,
        reached_terminal: reachedTerminal,
        terminal_state: terminalState,
        steps_executed: steps,
        missing_mail_kinds: missingMailKinds,
        duplicate_signal_accepted: duplicateAccepted,
        error: wfError,
      })
    }
  }

  // --------------------------------------------------------------------------
  // Phase 9: Automatic Write-Integrity & Email-Recipient Probes (zero contracts)
  // --------------------------------------------------------------------------
  const writeIntegrityProbes: WriteIntegrityProbeJson[] = []
  const emailRecipientProbes: EmailRecipientProbeJson[] = []

  const routeById = new Map<string, WebRouteJson>(manifest.routes.map((r) => [r.id, r]))
  const NON_DOMAIN_WRITE_TABLES = new Set([
    'user',
    'users',
    'session',
    'sessions',
    'account',
    'verification',
    'rate_limit',
    'rate_limits',
    'ratelimit',
    'audit_logs',
    'audit_log',
  ])

  const isSkippablePersistenceField = (fieldName: string): boolean => {
    const low = fieldName.toLowerCase()
    return (
      low.includes('password') ||
      low.includes('hash') ||
      low.includes('token') ||
      low.includes('secret') ||
      low.includes('redirect') ||
      low.includes('return') ||
      low.includes('confirm') ||
      low.includes('csrf') ||
      low.includes('captcha') ||
      low.includes('slug') ||
      low.includes('url') ||
      low.includes('domain') ||
      low.includes('stage') ||
      low.includes('status') ||
      low.includes('role') ||
      low.includes('size') ||
      low === 'id' ||
      low.endsWith('_id') ||
      low.endsWith('id')
    )
  }

  if (enabled.writeIntegrity) {
    // 9A. Single-record DELETE blast-radius check (catches missing WHERE id -> deleted > 1!)
    for (const rtTrans of baseResult.transcript.routes) {
      const mRoute = routeById.get(rtTrans.route_id)
      if (mRoute === undefined || mRoute.method.toUpperCase() !== 'DELETE' || mRoute.models.length === 0) continue
      const ownerTrial = rtTrans.trials.find((t) => t.identity === 'owner' && t.probe === 'valid')
      if (ownerTrial === undefined || !is2xxOrPrg(ownerTrial.status)) continue
      const lastModel = mRoute.models[mRoute.models.length - 1]!
      const tblSql = tableBySql.has(lastModel.table) ? lastModel.table : camelToSnake(lastModel.table)
      const tblDiff = ownerTrial.db_diff.find((d) => d.table === tblSql)
      writeIntegrityProbes.push({
        route_id: mRoute.id,
        method: 'DELETE',
        table: tblSql,
        targeted_single_record: true,
        rows_inserted: tblDiff?.inserted ?? 0,
        rows_updated: tblDiff?.updated ?? 0,
        rows_deleted: tblDiff?.deleted ?? 0,
        missing_fields: [],
        unit_mismatches: [],
        clobbered_fields: [],
      })
    }

    // 9B. POST / PUT / PATCH blast-radius, field-persistence, unit-scaling & partial-PATCH clobber checks
    for (const r of manifest.routes) {
      if (skipSet.has(r.id) || skipSet.has(r.routePath)) continue
      const method = r.method.toUpperCase()
      if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH') continue
      const bodyObj = effectiveForms[r.id]
      const ctrl = controlSnapshots.get(r.id)
      if (bodyObj === undefined || ctrl === undefined || !is2xxOrPrg(ctrl.status)) continue

      const diff = snapshotter.diff(baseline, ctrl.snap)
      let primaryTableSql: string | undefined
      const targetedSingle = (method === 'PUT' || method === 'PATCH') && r.models.length > 0
      if (targetedSingle) {
        const lastModel = r.models[r.models.length - 1]!
        primaryTableSql = tableBySql.has(lastModel.table) ? lastModel.table : camelToSnake(lastModel.table)
      } else if (method === 'POST') {
        const ins = diff.find((d) => d.inserted > 0 && !NON_DOMAIN_WRITE_TABLES.has(d.table.toLowerCase()))
        primaryTableSql = ins?.table
      }
      if (primaryTableSql === undefined) continue
      const rt = tableBySql.get(primaryTableSql)
      if (rt === undefined) continue

      const tblDiff = diff.find((d) => d.table === primaryTableSql)
      const rowsInserted = tblDiff?.inserted ?? 0
      const rowsUpdated = tblDiff?.updated ?? 0
      const rowsDeleted = tblDiff?.deleted ?? 0

      const pks = pkMap.get(primaryTableSql) ?? []
      const baseRows = baseline.rowsByTable.get(primaryTableSql) ?? []
      const afterRows = ctrl.snap.rowsByTable.get(primaryTableSql) ?? []
      const baseByPk = new Map(baseRows.map((row) => [stablePk(row, pks), row]))

      let writtenRow: Record<string, unknown> | undefined
      let beforeRow: Record<string, unknown> | undefined
      if (method === 'POST' && rowsInserted > 0) {
        writtenRow = afterRows.find((row) => !baseByPk.has(stablePk(row, pks)))
      } else if (targetedSingle && rowsUpdated > 0) {
        const owner1 = world.ownerRecords.get(primaryTableSql)
        const owner1Pk = owner1 !== undefined ? stablePk(owner1, pks) : undefined
        const changedPairs: Array<{ readonly before: Record<string, unknown>; readonly after: Record<string, unknown> }> = []
        for (const aRow of afterRows) {
          const pk = stablePk(aRow, pks)
          const bRow = baseByPk.get(pk)
          if (bRow !== undefined && JSON.stringify(bRow) !== JSON.stringify(aRow)) {
            changedPairs.push({ before: bRow, after: aRow })
          }
        }
        const preferred =
          owner1Pk !== undefined ? changedPairs.find((p) => stablePk(p.after, pks) === owner1Pk) : undefined
        const chosen = preferred ?? changedPairs[0]
        if (chosen !== undefined) {
          beforeRow = chosen.before
          writtenRow = chosen.after
        }
      }

      const missingFields: string[] = []
      const unitMismatches: string[] = []
      const clobberedFields: string[] = []

      if (writtenRow !== undefined) {
        // 1. Unit scaling verification (e.g. `valueDollars` -> `value_cents` MUST be scaled x100!)
        for (const [fieldKey, rawSent] of Object.entries(bodyObj)) {
          const sentNum = asFiniteNumber(rawSent)
          if (sentNum === undefined || sentNum === 0) continue
          if (/_?dollars?$/i.test(fieldKey)) {
            const stem = normKey(fieldKey.replace(/_?dollars?$/i, ''))
            const centsCol = rt.meta.columns.find((c) => {
              const cn = normKey(c.name)
              return (stem.length > 0 && cn === `${stem}cents`) || (stem.length === 0 && cn === 'cents')
            })
            if (centsCol !== undefined) {
              const colJs = rt.sqlToJs.get(centsCol.name) ?? centsCol.name
              const persisted = asFiniteNumber(writtenRow[colJs])
              const expected = Math.round(sentNum * 100)
              if (persisted !== undefined && Math.abs(persisted - expected) > 1) {
                unitMismatches.push(
                  `${fieldKey}=${sentNum} persisted as ${centsCol.name}=${persisted} (expected ${expected} cents)`
                )
              }
            }
          }
        }

        // 2. Scalar text field persistence check (catches dropped fields in INSERT / UPDATE!)
        for (const [fieldKey, rawSent] of Object.entries(bodyObj)) {
          if (typeof rawSent !== 'string' || rawSent.trim().length < 3) continue
          if (isSkippablePersistenceField(fieldKey)) continue
          const fNorm = normKey(fieldKey)
          const col = rt.meta.columns.find((c) => {
            if (c.primaryKey || c.references !== null || c.unique) return false
            const js = rt.sqlToJs.get(c.name) ?? c.name
            return normKey(c.name) === fNorm || normKey(js) === fNorm
          })
          if (col === undefined) continue
          const jsKey = rt.sqlToJs.get(col.name) ?? col.name
          const dc = rt.jsCols.get(jsKey)?.col
          if (dc?.enumValues && dc.enumValues.length > 0) continue
          if (isIntColumn(col, dc) || isBoolColumn(col, dc) || isDateColumn(col, dc) || isJsonColumn(col, dc) || isUuidColumn(col, dc)) {
            continue
          }

          const sentNorm = rawSent.trim().toLowerCase()
          const persistedVal = writtenRow[jsKey]
          const persistedNorm =
            persistedVal === null || persistedVal === undefined ? '' : String(persistedVal).trim().toLowerCase()

          if (method === 'POST') {
            if (persistedNorm.length === 0) {
              missingFields.push(fieldKey)
            }
          } else if (beforeRow !== undefined) {
            const beforeVal = beforeRow[jsKey]
            const beforeNorm = beforeVal === null || beforeVal === undefined ? '' : String(beforeVal).trim().toLowerCase()
            if (beforeNorm !== sentNorm && (persistedNorm.length === 0 || persistedNorm === beforeNorm)) {
              missingFields.push(fieldKey)
            }
          }
        }
      }

      // 3. Partial-PATCH clobber check: omitting an optional field on PATCH MUST NOT wipe a non-null DB value!
      const seededOpts = world.nonNullOptionalFields?.get(primaryTableSql) ?? []
      if (method === 'PATCH' && targetedSingle && seededOpts.length > 0) {
        const jSchema = r.input?.schema ?? r.contract?.body
        const jProps = Predicate.isObject(jSchema?.properties) ? (jSchema.properties as Record<string, JsonSchema>) : {}
        const reqSet = new Set(Array.isArray(jSchema?.required) ? (jSchema.required as ReadonlyArray<string>) : [])
        const needsAuth = r.visitors === 'signed-in' || routeIsOwned(r) || routeIsOpaqueGuarded(r)
        const role: InterrogationRole = needsAuth ? 'owner' : 'signedOut'
        const validPath = resolveRoutePath(r, world, false, options.params)
        const owner1 = world.ownerRecords.get(primaryTableSql)
        const owner1Pk = owner1 !== undefined ? stablePk(owner1, pks) : undefined

        for (const opt of seededOpts) {
          const bodyKey = Object.keys({ ...jProps, ...bodyObj }).find(
            (k) => normKey(k) === normKey(opt.jsKey) || normKey(k) === normKey(opt.sqlCol)
          )
          if (bodyKey === undefined || reqSet.has(bodyKey) || owner1Pk === undefined) continue
          const partialBody: Record<string, unknown> = { ...bodyObj }
          delete partialBody[bodyKey]
          if (Object.keys(partialBody).length === 0) continue

          const patchRes = await sendRaw(r, 'PATCH', validPath, role, partialBody)
          const patchSnap = await snapshotter.capture()
          await restoreIfDirty(patchSnap)

          if (is2xxOrPrg(patchRes.status)) {
            const afterOwner1 = (patchSnap.rowsByTable.get(primaryTableSql) ?? []).find(
              (row) => stablePk(row, pks) === owner1Pk
            )
            const afterVal = afterOwner1?.[opt.jsKey]
            if (afterVal === null || afterVal === undefined || String(afterVal).trim().length === 0) {
              clobberedFields.push(bodyKey)
            }
          }
        }
      }

      writeIntegrityProbes.push({
        route_id: r.id,
        method,
        table: primaryTableSql,
        targeted_single_record: targetedSingle,
        rows_inserted: rowsInserted,
        rows_updated: rowsUpdated,
        rows_deleted: rowsDeleted,
        missing_fields: missingFields,
        unit_mismatches: unitMismatches,
        clobbered_fields: clobberedFields,
      })
    }
  }

  // 9C. Email-recipient verification across base campaign trials
  if (enabled.emailRecipients) {
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    const strangerEmailLow = String(world.strangerUser.email ?? 'stranger@verify.local').trim().toLowerCase()
    const staffEmailsLow = new Set<string>()
    for (const [k, v] of Object.entries(baseBindings)) {
      if (/^(STAFF|ADMIN|OWNER)_EMAILS?$/i.test(k) && typeof v === 'string') {
        for (const part of v.split(',')) {
          const clean = part.trim().toLowerCase()
          if (clean.length > 0) staffEmailsLow.add(clean)
        }
      }
    }

    for (const rtTrans of baseResult.transcript.routes) {
      const mRoute = routeById.get(rtTrans.route_id)
      const bodyObj = effectiveForms[rtTrans.route_id]
      for (const tr of rtTrans.trials) {
        if (tr.mail_diff.length === 0) continue
        if (tr.identity !== 'owner' && !(tr.identity === 'signedOut' && tr.probe === 'valid')) continue

        const expected = new Set<string>(staffEmailsLow)
        const submittedEmails: string[] = []
        if (bodyObj !== undefined) {
          for (const v of Object.values(bodyObj)) {
            if (typeof v === 'string' && emailRe.test(v.trim())) {
              const low = v.trim().toLowerCase()
              submittedEmails.push(low)
              expected.add(low)
            }
          }
        }
        if (tr.identity === 'owner') {
          const ownerEmail = String(world.ownerUser.email ?? '').trim().toLowerCase()
          if (ownerEmail.length > 0) expected.add(ownerEmail)
          for (const mdl of mRoute?.models ?? []) {
            const rec =
              world.ownerRecords.get(mdl.table) ??
              world.ownerRecords.get(camelToSnake(mdl.table))
            if (rec !== undefined) {
              for (const v of Object.values(rec)) {
                if (typeof v === 'string' && emailRe.test(v.trim())) {
                  const low = v.trim().toLowerCase()
                  if (low !== strangerEmailLow) expected.add(low)
                }
              }
            }
          }
        }

        const byKind = new Map<string, string[]>()
        for (const md of tr.mail_diff) {
          const list = byKind.get(md.kind) ?? []
          list.push(md.to)
          byKind.set(md.kind, list)
        }

        for (const [kind, recipients] of byKind) {
          const unexpected: string[] = []
          for (const recAddr of recipients) {
            const low = recAddr.trim().toLowerCase()
            const sentToStranger = low === strangerEmailLow && !submittedEmails.includes(strangerEmailLow)
            const outsideExpected =
              (tr.identity === 'owner' || submittedEmails.length > 0) && expected.size > 0 && !expected.has(low)
            if (sentToStranger || outsideExpected) {
              unexpected.push(recAddr)
            }
          }
          emailRecipientProbes.push({
            route_id: rtTrans.route_id,
            identity: tr.identity,
            kind,
            expected_recipients: [...expected],
            unexpected_recipients: unexpected,
          })
        }
      }
    }
  }

  return {
    interrogation: {
      format: 1,
      app: options.appName ?? manifest.framework,
      base_transcript: baseResult.transcript,
      probes: {
        mass_assignment: massAssignmentProbes,
        conservation: conservationProbes,
        boundary: boundaryProbes,
        lifecycle: lifecycleProbes,
        cache_coherence: cacheCoherenceProbes,
        concurrent_races: concurrentRaceProbes,
        role_matrix: roleMatrix,
        secret_leaks: secretLeaks,
        workflows: workflowProbes,
        write_integrity: writeIntegrityProbes,
        email_recipients: emailRecipientProbes,
      },
      stats: {
        repaired_422_routes: repaired422Count,
        lifecycle_chains_run: lifecycleProbes.length,
        enum_states_seeded: enumStatesSeeded,
        secret_sentinels_armed: secretSentinels.length,
      },
    },
    world,
    manifest,
    repairedForms,
  }
}

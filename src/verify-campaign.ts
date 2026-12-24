/**
 * Auto-seeded, DB-resetting verification campaign runner & snapshot bridge
 * for `popweb-verify judge` and `popweb-verify contract`.
 *
 * Works against any `@popcomputer/web` app on SQLite (bun:sqlite / D1) or
 * Postgres (PGlite / pg):
 *   1. Introspects `web.toJson().tables` + Drizzle `schema` foreign keys.
 *   2. Topologically seeds Tenant A (`owner` + low-privilege `member`, org,
 *      workspace, and 1 domain row per table with unique `__PW_CANARY_OWNER_<table>__`
 *      markers) and Tenant B (`stranger`, org, workspace, and 1 row per table
 *      with `__PW_CANARY_STRANGER_<table>__`).
 *   3. Runs paired trials per route (`owner`, `member`, `stranger`, `signedOut`,
 *      `cross-origin`, `ownership-missing`) through the real `app.request()`,
 *      capturing exact DB table diffs, mail diffs, and queue diffs, and
 *      restoring the baseline DB snapshot after EVERY mutating trial so
 *      `DELETE` and `POST /logout` never break subsequent trials.
 *   4. Emits a `VerifyTranscriptJson` document ready for `popweb-verify judge`
 *      or `popweb-verify gate --transcript`.
 */

import { Layer, Predicate } from 'effect'
import { signedIn, testEnv, testMailbox, testQueue, testRateLimiter, type TestMailbox, type TestQueue } from './testing.js'
import type { JsonSchema, WebJson, WebRouteJson, WebTableColumnJson, WebTableJson } from './web-json.js'

// ============================================================================
// Wire Types (matches `pkg/pw_judge/judge.blood` format 1)
// ============================================================================

export interface TableDiffJson {
  readonly table: string
  readonly inserted: number
  readonly updated: number
  readonly deleted: number
}

export interface MailDiffJson {
  readonly kind: string
  readonly to: string
  readonly subject: string
  readonly body: string
}

export interface QueueDiffJson {
  readonly queue: string
  readonly count: number
}

export type VerifyIdentity = 'owner' | 'member' | 'stranger' | 'signedOut'
export type VerifyProbe =
  | 'valid'
  | 'auth-boundary'
  | 'ownership-stranger'
  | 'ownership-missing'
  | 'guarded-stranger'
  | 'guarded-member'
  | 'cross-origin'
  | 'csrf-ws-auth'
  | 'double-encode'
  | 'null-byte'
  | 'excess-json'

export interface TrialRecordJson {
  readonly identity: VerifyIdentity
  readonly probe: VerifyProbe
  readonly path: string
  readonly status: number
  readonly location: string
  readonly body: string
  readonly cache_control: string
  readonly set_cookie: string
  readonly x_content_type_options: string
  readonly db_diff: ReadonlyArray<TableDiffJson>
  readonly mail_diff: ReadonlyArray<MailDiffJson>
  readonly queue_diff: ReadonlyArray<QueueDiffJson>
}

export interface RouteTranscriptJson {
  readonly route_id: string
  readonly method: string
  readonly path: string
  readonly trials: ReadonlyArray<TrialRecordJson>
}

export interface CanarySetJson {
  readonly owner: ReadonlyArray<string>
  readonly stranger: ReadonlyArray<string>
  readonly owner_emails: ReadonlyArray<string>
  readonly stranger_emails: ReadonlyArray<string>
}

export interface VerifyTranscriptJson {
  readonly format: 1
  readonly app: string
  readonly canaries: CanarySetJson
  readonly seeded_tables: ReadonlyArray<string>
  readonly routes: ReadonlyArray<RouteTranscriptJson>
}

// ============================================================================
// Drizzle Table Introspection & Topological Sorting
// ============================================================================

const DRIZZLE_COLUMNS = Symbol.for('drizzle:Columns')
const DRIZZLE_NAME = Symbol.for('drizzle:Name')

export interface DrizzleColumnMeta {
  readonly name: string
  readonly dataType?: string
  readonly columnType?: string
  readonly notNull?: boolean
  readonly primary?: boolean
  readonly hasDefault?: boolean
  readonly isUnique?: boolean
  readonly enumValues?: ReadonlyArray<string>
}

export interface ResolvedTable {
  readonly key: string
  readonly sqlName: string
  readonly table: unknown
  readonly meta: WebTableJson
  readonly jsCols: ReadonlyMap<string, { readonly jsKey: string; readonly col: DrizzleColumnMeta }>
  readonly sqlToJs: ReadonlyMap<string, string>
}

export interface DrizzleDbLike {
  select(): { from(table: unknown): Promise<ReadonlyArray<Record<string, unknown>>> }
  insert(table: unknown): { values(v: Record<string, unknown> | ReadonlyArray<Record<string, unknown>>): Promise<unknown> }
  delete(table: unknown): Promise<unknown>
  update?: (table: unknown) => {
    set(values: Record<string, unknown>): { where(cond: unknown): Promise<unknown> }
  }
}

function isDrizzleTableObject(v: unknown): v is object {
  return Predicate.isObject(v) && DRIZZLE_COLUMNS in v && DRIZZLE_NAME in v
}

export function resolveSchemaTables(schema: Record<string, unknown>, manifest: WebJson): ReadonlyArray<ResolvedTable> {
  const metaByName = new Map<string, WebTableJson>()
  const metaByKey = new Map<string, WebTableJson>()
  for (const t of manifest.tables ?? []) {
    metaByName.set(t.name, t)
    metaByKey.set(t.key, t)
  }

  const out: ResolvedTable[] = []
  for (const [key, candidate] of Object.entries(schema)) {
    if (!isDrizzleTableObject(candidate)) continue
    const rawName = Reflect.get(candidate, DRIZZLE_NAME)
    const sqlName = typeof rawName === 'string' ? rawName : key
    const meta = metaByName.get(sqlName) ?? metaByKey.get(key)
    if (meta === undefined) continue
    const rawCols = Reflect.get(candidate, DRIZZLE_COLUMNS)
    const jsCols = new Map<string, { readonly jsKey: string; readonly col: DrizzleColumnMeta }>()
    const sqlToJs = new Map<string, string>()
    if (Predicate.isObject(rawCols)) {
      for (const [jsKey, rawCol] of Object.entries(rawCols)) {
        if (!Predicate.isObject(rawCol)) continue
        const col = rawCol as unknown as DrizzleColumnMeta
        if (typeof col.name === 'string') {
          jsCols.set(jsKey, { jsKey, col })
          sqlToJs.set(col.name, jsKey)
        }
      }
    }
    out.push({ key, sqlName, table: candidate, meta, jsCols, sqlToJs })
  }
  return out
}

export function topoSortTables(tables: ReadonlyArray<ResolvedTable>): ReadonlyArray<ResolvedTable> {
  const byName = new Map(tables.map((t) => [t.sqlName, t]))
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const ordered: ResolvedTable[] = []

  const visit = (t: ResolvedTable): void => {
    if (visited.has(t.sqlName) || visiting.has(t.sqlName)) return
    visiting.add(t.sqlName)
    for (const col of t.meta.columns) {
      const refTable = col.references?.table
      if (refTable !== undefined && refTable !== t.sqlName) {
        const parent = byName.get(refTable)
        if (parent !== undefined) visit(parent)
      }
    }
    visiting.delete(t.sqlName)
    visited.add(t.sqlName)
    ordered.push(t)
  }

  // Always seed `user` role table first if present
  for (const t of tables) {
    if (t.meta.role === 'user' || t.sqlName === 'user' || t.sqlName === 'users') visit(t)
  }
  for (const t of tables) visit(t)
  return ordered
}

// ============================================================================
// Multi-Tenant FK-Topological Auto-Seeder (`seedVerifyWorld`)
// ============================================================================

export interface NonNullOptionalField {
  readonly sqlCol: string
  readonly jsKey: string
  readonly value: string
}

export interface VerifyWorld {
  readonly ownerUser: Record<string, unknown>
  readonly memberUser: Record<string, unknown>
  readonly strangerUser: Record<string, unknown>
  readonly ownerRecords: ReadonlyMap<string, Record<string, unknown>>
  readonly strangerRecords: ReadonlyMap<string, Record<string, unknown>>
  /** Published rows seeded for tables with `publicWhen` route bindings (no private canaries). */
  readonly publicRecords?: ReadonlyMap<string, Record<string, unknown>>
  /** Second Tenant A sibling rows per domain table (enables multi-row blast-radius detection). */
  readonly ownerSiblingRecords?: ReadonlyMap<string, Record<string, unknown>>
  /** Optional nullable text columns explicitly seeded non-null on `owner_1` (for PATCH clobber detection). */
  readonly nonNullOptionalFields?: ReadonlyMap<string, ReadonlyArray<NonNullOptionalField>>
  readonly canaries: CanarySetJson
  readonly seededTables: ReadonlyArray<string>
  readonly seedWarnings: ReadonlyArray<string>
}

export interface SeedVerifyWorldOptions {
  /** Extra columns merged onto generated rows per table (`sqlName` or schema `key`). */
  readonly rowOverrides?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  /** Tables to skip during auto-seeding (by SQL name or schema key). */
  readonly skipTables?: ReadonlyArray<string>
  /** Custom hook run right after auto-seeding (e.g. for bespoke fixtures). */
  readonly afterSeed?: (db: unknown, world: VerifyWorld) => Promise<void>
}

const AUTH_SKIP_ROLES = new Set(['account', 'verification', 'rateLimit'])

function deterministicUuid(slot: number): string {
  const hex = slot.toString(16).padStart(12, '0')
  return `10000000-0000-4000-8000-${hex}`
}

export function isUuidColumn(col: WebTableColumnJson, drizzleCol: DrizzleColumnMeta | undefined): boolean {
  const ct = (drizzleCol?.columnType ?? col.columnType).toLowerCase()
  const dt = (drizzleCol?.dataType ?? col.dataType).toLowerCase()
  return ct.includes('uuid') || dt.includes('uuid')
}

export function isIntColumn(col: WebTableColumnJson, drizzleCol: DrizzleColumnMeta | undefined): boolean {
  const ct = (drizzleCol?.columnType ?? col.columnType).toLowerCase()
  const dt = (drizzleCol?.dataType ?? col.dataType).toLowerCase()
  return (
    dt === 'number' ||
    dt === 'bigint' ||
    ct.includes('int') ||
    ct.includes('serial') ||
    ct.includes('real') ||
    ct.includes('double') ||
    ct.includes('float') ||
    ct.includes('numeric')
  )
}

export function isBoolColumn(col: WebTableColumnJson, drizzleCol: DrizzleColumnMeta | undefined): boolean {
  const ct = (drizzleCol?.columnType ?? col.columnType).toLowerCase()
  const dt = (drizzleCol?.dataType ?? col.dataType).toLowerCase()
  return dt === 'boolean' || ct.includes('bool')
}

export function isDateColumn(col: WebTableColumnJson, drizzleCol: DrizzleColumnMeta | undefined): boolean {
  const ct = (drizzleCol?.columnType ?? col.columnType).toLowerCase()
  const dt = (drizzleCol?.dataType ?? col.dataType).toLowerCase()
  return dt === 'date' || ct.includes('timestamp') || ct.includes('date')
}

export function isJsonColumn(col: WebTableColumnJson, drizzleCol: DrizzleColumnMeta | undefined): boolean {
  const ct = (drizzleCol?.columnType ?? col.columnType).toLowerCase()
  const dt = (drizzleCol?.dataType ?? col.dataType).toLowerCase()
  return dt === 'json' || ct.includes('json')
}

export function isMembershipTable(t: ResolvedTable, userTableName: string): boolean {
  const lower = t.sqlName.toLowerCase()
  if (
    lower === 'member' ||
    lower === 'members' ||
    lower === 'membership' ||
    lower === 'memberships' ||
    lower.endsWith('_members') ||
    lower.endsWith('_member') ||
    lower.endsWith('_memberships') ||
    lower.endsWith('_membership')
  ) {
    return true
  }
  let refsUser = false
  let refsOrgContainer = false
  for (const c of t.meta.columns) {
    if (c.references?.table === userTableName) {
      refsUser = true
    } else if (c.references !== null) {
      const refLow = c.references.table.toLowerCase()
      if (
        refLow === 'org' ||
        refLow === 'orgs' ||
        refLow === 'organization' ||
        refLow === 'organizations' ||
        refLow === 'workspace' ||
        refLow === 'workspaces' ||
        refLow === 'team' ||
        refLow === 'teams' ||
        refLow === 'tenant' ||
        refLow === 'tenants'
      ) {
        refsOrgContainer = true
      }
    }
  }
  return refsUser && refsOrgContainer && t.meta.columns.some((c) => c.name.toLowerCase().includes('role'))
}

function pickEnumValue(
  enumValues: ReadonlyArray<string>,
  tenant: 'owner' | 'admin' | 'member' | 'viewer' | 'stranger',
  colName: string
): string {
  const low = colName.toLowerCase()
  if (low.includes('role')) {
    if (tenant === 'owner') {
      const pref = enumValues.find((v) => v === 'owner' || v === 'admin')
      if (pref !== undefined) return pref
    } else if (tenant === 'admin') {
      const pref = enumValues.find((v) => v === 'admin' || v === 'owner')
      if (pref !== undefined) return pref
    } else if (tenant === 'viewer') {
      const pref = enumValues.find((v) => v === 'viewer' || v === 'readonly' || v === 'read_only' || v === 'guest')
      if (pref !== undefined) return pref
    } else if (tenant === 'member') {
      const pref = enumValues.find((v) => v === 'member' || v === 'editor' || v === 'user' || v === 'viewer')
      if (pref !== undefined) return pref
    }
  }
  const active = enumValues.find((v) => v === 'active' || v === 'open' || v === 'enabled' || v === 'private')
  return active ?? enumValues[0] ?? 'active'
}

function isAuditAuthorColumn(colName: string): boolean {
  const lc = colName.toLowerCase()
  return (
    lc === 'created_by' ||
    lc === 'createdby' ||
    lc === 'updated_by' ||
    lc === 'updatedby' ||
    lc === 'modified_by' ||
    lc === 'modifiedby' ||
    lc === 'deleted_by' ||
    lc === 'deletedby' ||
    lc === 'decided_by' ||
    lc === 'decidedby' ||
    lc === 'reviewed_by' ||
    lc === 'reviewedby' ||
    lc === 'approved_by' ||
    lc === 'approvedby' ||
    lc === 'uploaded_by' ||
    lc === 'uploadedby' ||
    lc === 'archived_by' ||
    lc === 'archivedby' ||
    lc === 'assigned_by' ||
    lc === 'assignedby' ||
    lc.endsWith('_by_user_id') ||
    lc.endsWith('byuserid')
  )
}

function normTableTag(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function negatePublicWhenValue(v: unknown): unknown {
  if (typeof v === 'boolean') return !v
  if (typeof v === 'number') return v === 0 ? 1 : 0
  if (typeof v === 'string') {
    const low = v.toLowerCase()
    if (low === 'public' || low === 'published') return 'private'
    if (low === 'true') return 'false'
    if (low === 'active') return 'draft'
    return `private-${v}`
  }
  return null
}

function isSeedableOptionalTextColumn(rt: ResolvedTable, col: WebTableColumnJson): boolean {
  if (col.required || col.primaryKey || col.references !== null || col.unique) return false
  const jsKey = rt.sqlToJs.get(col.name) ?? col.name
  const dc = rt.jsCols.get(jsKey)?.col
  if (dc?.enumValues && dc.enumValues.length > 0) return false
  if (isUuidColumn(col, dc) || isIntColumn(col, dc) || isBoolColumn(col, dc) || isDateColumn(col, dc) || isJsonColumn(col, dc)) {
    return false
  }
  const low = col.name.toLowerCase()
  if (low.endsWith('_json') || low.endsWith('json') || low.includes('email') || low.includes('url') || low.includes('domain') || low.includes('date') || low.includes('at') || low.includes('hash') || low.includes('secret') || low.includes('token') || low.includes('password') || low.includes('stripe') || low.includes('slug')) {
    return false
  }
  return (
    low === 'notes' ||
    low === 'note' ||
    low === 'description' ||
    low === 'phone' ||
    low === 'industry' ||
    low === 'tagline' ||
    low === 'bio' ||
    low === 'summary' ||
    low === 'company' ||
    low === 'excerpt'
  )
}

export function buildRowForTable(
  rt: ResolvedTable,
  tenant: 'owner' | 'admin' | 'member' | 'viewer' | 'stranger',
  slotBase: number,
  userTableName: string,
  tenantRecords: ReadonlyMap<string, Record<string, unknown>>,
  canaryMarker: string,
  overrideCols: Readonly<Record<string, unknown>> | undefined
): { readonly row: Record<string, unknown>; readonly placedCanary: boolean } {
  const row: Record<string, unknown> = {}
  let placedCanary = false
  const tenantPrefix = tenant

  // Pick the best text column to host the unique canary string
  const canaryTargetCol = rt.meta.columns.find((c) => {
    if (c.primaryKey || c.references !== null) return false
    const dc = rt.jsCols.get(rt.sqlToJs.get(c.name) ?? c.name)?.col
    if (dc?.enumValues && dc.enumValues.length > 0) return false
    if (isUuidColumn(c, dc) || isIntColumn(c, dc) || isBoolColumn(c, dc) || isDateColumn(c, dc) || isJsonColumn(c, dc)) return false
    const low = c.name.toLowerCase()
    if (low.endsWith('_json') || low.endsWith('json')) return false
    return (
      low.includes('title') ||
      low.includes('name') ||
      low.includes('note') ||
      low.includes('secret') ||
      low.includes('description') ||
      low.includes('body') ||
      low.includes('content') ||
      low.includes('label') ||
      low.includes('summary')
    )
  })

  for (let ci = 0; ci < rt.meta.columns.length; ci += 1) {
    const col = rt.meta.columns[ci]!
    const jsKey = rt.sqlToJs.get(col.name) ?? col.name
    const dc = rt.jsCols.get(jsKey)?.col

    if (overrideCols !== undefined && jsKey in overrideCols) {
      const ov = overrideCols[jsKey]
      row[jsKey] =
        col.unique && typeof ov === 'string' && ov.startsWith('__PW_DB_SECRET_')
          ? `${ov}_${tenantPrefix}_${slotBase}`
          : ov
      continue
    }
    if (overrideCols !== undefined && col.name in overrideCols) {
      const ov = overrideCols[col.name]
      row[jsKey] =
        col.unique && typeof ov === 'string' && ov.startsWith('__PW_DB_SECRET_')
          ? `${ov}_${tenantPrefix}_${slotBase}`
          : ov
      continue
    }

    // Foreign key column -> resolve from already-seeded parent row for this tenant!
    if (col.references !== null) {
      const parentRow = tenantRecords.get(col.references.table)
      if (parentRow !== undefined) {
        const parentVal = parentRow[col.references.column] ?? parentRow.id
        if (parentVal !== undefined) {
          row[jsKey] = parentVal
          continue
        }
      }
      if (!col.required) {
        row[jsKey] = null
        continue
      }
    }

    // Heuristic user_id / owner_id link even when schema omits explicit FK
    const low = col.name.toLowerCase()
    const isSubRef = (low === 'reference_id' || low === 'referenceid') && rt.sqlName.toLowerCase().includes('subscription')
    if (
      (low === 'user_id' || low === 'userid' || low === 'owner_id' || low === 'ownerid' || low === 'created_by' || isSubRef) &&
      tenantRecords.has(userTableName)
    ) {
      const uRow = tenantRecords.get(userTableName)
      if (uRow !== undefined && uRow.id !== undefined) {
        row[jsKey] = uRow.id
        continue
      }
    }

    // Skip optional nullable columns that already have defaults (unless they're the canary target)
    if (!col.required && !col.primaryKey && canaryTargetCol?.name !== col.name) {
      continue
    }

    // Enum columns
    if (dc?.enumValues && dc.enumValues.length > 0) {
      row[jsKey] = pickEnumValue(dc.enumValues, tenant, col.name)
      continue
    }

    // Primary key column
    if (col.primaryKey) {
      if (isUuidColumn(col, dc)) {
        row[jsKey] = deterministicUuid(slotBase)
      } else if (isIntColumn(col, dc)) {
        row[jsKey] = slotBase
      } else {
        row[jsKey] = `verify-${tenantPrefix}-${rt.sqlName}-${slotBase}`
      }
      continue
    }

    if (isUuidColumn(col, dc)) {
      row[jsKey] = deterministicUuid(slotBase + ci + 100)
    } else if (isBoolColumn(col, dc)) {
      const neg = low.includes('deleted') || low.includes('revoked') || low.includes('disabled') || low.includes('banned') || low.includes('suspended') || low.includes('archived') || low.includes('malware') || low.includes('canary')
      row[jsKey] = !neg
    } else if (isDateColumn(col, dc)) {
      const dt = (dc?.dataType ?? col.dataType).toLowerCase()
      const ct = (dc?.columnType ?? col.columnType).toLowerCase()
      const ts = new Date('2026-01-15T12:00:00.000Z')
      row[jsKey] = dt === 'date' || (ct.includes('timestamp') && dt !== 'string' && dt !== 'number')
        ? ts
        : dt === 'number' || dt === 'bigint'
          ? ts.getTime()
          : ts.toISOString()
    } else if (isIntColumn(col, dc)) {
      if (low.includes('balance') || low.includes('amount') || low.includes('credit') || low.includes('cents') || low.includes('price')) {
        row[jsKey] = 1000
      } else if (col.unique) {
        row[jsKey] = slotBase * 100 + ci
      } else {
        row[jsKey] = 1
      }
    } else if (isJsonColumn(col, dc)) {
      row[jsKey] = low.endsWith('s') || low.includes('list') || low.includes('ids') ? [] : {}
    } else {
      // String / text column — respect JSON-encoded text columns (`*_json`) and structured domains
      if (low.endsWith('_json') || low.endsWith('json')) {
        const isArrayJson =
          low.includes('cidr') ||
          low.includes('scope') ||
          low.includes('alias') ||
          low.includes('ids') ||
          low.includes('list') ||
          low.includes('tags') ||
          low.includes('hashes') ||
          low.includes('items') ||
          low.includes('domains') ||
          low.includes('changes') ||
          low.includes('steps') ||
          low.includes('rules') ||
          low.includes('events')
        row[jsKey] = isArrayJson ? '[]' : '{}'
      } else if (low.includes('email')) {
        row[jsKey] = `${tenantPrefix}-${rt.sqlName}-${slotBase}@verify.local`
      } else if (low.includes('url') || low.includes('website') || low.includes('domain') || low.includes('host')) {
        row[jsKey] = low.includes('url') || low.includes('website')
          ? `https://${tenantPrefix}-${slotBase}.verify.local`
          : `${tenantPrefix}-${slotBase}.verify.local`
      } else if (low.includes('slug') || low.includes('handle') || low.includes('subdomain') || low.includes('code')) {
        row[jsKey] = `verify-${tenantPrefix}-${rt.sqlName.replace(/_/g, '-')}-${slotBase}`
      } else if (low.includes('role')) {
        row[jsKey] = tenant === 'owner' ? 'owner' : tenant === 'admin' ? 'admin' : tenant === 'viewer' ? 'viewer' : 'member'
      } else if (low.includes('visibility')) {
        row[jsKey] = 'private'
      } else if (low.includes('status') || low.includes('state')) {
        row[jsKey] = 'active'
      } else if (low.includes('currency')) {
        row[jsKey] = 'usd'
      } else if (low.includes('ip')) {
        row[jsKey] = '127.0.0.1'
      } else if (low.includes('sha') || low.includes('digest') || low.includes('hash')) {
        row[jsKey] = `${slotBase}`.padStart(64, 'a')
      } else if (canaryTargetCol?.name === col.name || (!placedCanary && !col.unique)) {
        row[jsKey] = col.unique ? `${canaryMarker}-${slotBase}` : canaryMarker
        placedCanary = true
      } else if (col.unique) {
        row[jsKey] = `verify-${tenantPrefix}-${col.name}-${slotBase}`
      } else {
        row[jsKey] = canaryMarker
        placedCanary = true
      }
    }
  }

  return { row, placedCanary }
}

/**
 * Topologically seeds two isolated tenants (`owner` + low-priv `member` vs
 * `stranger`) across every domain table in `schema` with unique per-table
 * canary strings (`__PW_CANARY_OWNER_<table>__` and `__PW_CANARY_STRANGER_<table>__`).
 */
// oxlint-disable-next-line effecttsgo/async-function -- Async Drizzle DB seeder for verification campaigns.
export async function seedVerifyWorld(
  db: unknown,
  schema: Record<string, unknown>,
  manifest: WebJson,
  options: SeedVerifyWorldOptions = {}
): Promise<VerifyWorld> {
  const drizzleDb = db as DrizzleDbLike
  const resolved = topoSortTables(resolveSchemaTables(schema, manifest))
  const skipSet = new Set(options.skipTables ?? [])

  const userTable = resolved.find((t) => t.meta.role === 'user' || t.sqlName === 'user' || t.sqlName === 'users')
  const userTableName = userTable?.sqlName ?? 'user'

  // Classify tables by manifest semantics (zero app-specific hardcoding):
  //   1. `publicWhenByTable`: tables bound with `publicWhen: { col: val }` ->
  //      private canary rows negate the predicate; a separate public row matches it.
  //   2. `publicCacheTags`: tables named in a `visitors: 'anyone'` route's `cache.tags`
  //      (without `publicWhen`) -> owner/staff row is public site config (not an owner canary),
  //      while stranger row STILL carries a stranger canary!
  //   3. `strictTenantScoped`: tables owned by a user/org directly or via a REQUIRED non-audit FK ->
  //      both owner and stranger canaries are armed.
  //   4. Business-wide non-tenant guarded/internal tables (no user_id/org_id and no required tenant FK,
  //      not publicly cached/bound) -> owner canary ONLY (catches leaks to stranger/signedOut,
  //      zero phantom stranger-canary false alarms for staff!).
  const publicWhenByTable = new Map<string, Record<string, unknown>>()
  const publicBoundTables = new Set<string>()
  const publicCacheTags = new Set<string>()
  for (const route of manifest.routes ?? []) {
    if (route.visitors === 'anyone') {
      const rawCache = route.cache as unknown
      if (Predicate.isObject(rawCache) && Array.isArray((rawCache as { readonly tags?: unknown }).tags)) {
        for (const tag of (rawCache as { readonly tags: ReadonlyArray<unknown> }).tags) {
          if (typeof tag === 'string') publicCacheTags.add(normTableTag(tag))
        }
      }
    }
    for (const mdl of route.models ?? []) {
      const tblMatch = resolved.find((t) => t.sqlName === mdl.table || t.key === mdl.table || camelToSnake(mdl.table) === t.sqlName)
      const tblSql = tblMatch?.sqlName ?? mdl.table
      if (typeof mdl.access === 'object' && mdl.access !== null && 'publicWhen' in mdl.access) {
        const pw = (mdl.access as { readonly publicWhen: Record<string, unknown> }).publicWhen
        if (Predicate.isObject(pw)) publicWhenByTable.set(tblSql, pw)
      } else if (mdl.access === 'public') {
        publicBoundTables.add(tblSql)
      }
    }
  }

  const strictTenantScoped = new Set<string>([userTableName])
  const hasMembership = resolved.some((t) => isMembershipTable(t, userTableName))
  for (const rt of resolved) {
    if (rt.meta.ownedBy !== null) {
      strictTenantScoped.add(rt.sqlName)
      continue
    }
    const lowTbl = rt.sqlName.toLowerCase()
    if (hasMembership && (lowTbl === 'organizations' || lowTbl === 'organization' || lowTbl === 'orgs' || lowTbl === 'teams' || lowTbl === 'workspaces')) {
      strictTenantScoped.add(rt.sqlName)
      continue
    }
    for (const c of rt.meta.columns) {
      if (isAuditAuthorColumn(c.name)) continue
      const lc = c.name.toLowerCase()
      const isSubRef = (lc === 'reference_id' || lc === 'referenceid') && lowTbl.includes('subscription')
      if (
        lc === 'user_id' ||
        lc === 'userid' ||
        lc === 'owner_id' ||
        lc === 'ownerid' ||
        lc === 'org_id' ||
        lc === 'orgid' ||
        lc === 'organization_id' ||
        lc === 'organizationid' ||
        lc === 'workspace_id' ||
        lc === 'workspaceid' ||
        lc === 'team_id' ||
        lc === 'teamid' ||
        isSubRef
      ) {
        strictTenantScoped.add(rt.sqlName)
        break
      }
    }
  }
  let grown = true
  while (grown) {
    grown = false
    for (const rt of resolved) {
      if (strictTenantScoped.has(rt.sqlName)) continue
      for (const c of rt.meta.columns) {
        // Only REQUIRED non-audit FKs confer strict per-tenant ownership
        // (nullable links like `inbound_leads.deal_id` or audit `created_by` stay business-wide/shared!).
        if (c.required && c.references !== null && !isAuditAuthorColumn(c.name) && strictTenantScoped.has(c.references.table)) {
          strictTenantScoped.add(rt.sqlName)
          grown = true
          break
        }
      }
    }
  }

  const ownerRecords = new Map<string, Record<string, unknown>>()
  const ownerSiblingRecords = new Map<string, Record<string, unknown>>()
  const publicRecords = new Map<string, Record<string, unknown>>()
  const strangerRecords = new Map<string, Record<string, unknown>>()
  const memberRecords = new Map<string, Record<string, unknown>>()
  const nonNullOptionalFields = new Map<string, Array<NonNullOptionalField>>()
  const ownerCanaries: string[] = []
  const strangerCanaries: string[] = []
  const seededTables: string[] = []
  const seedWarnings: string[] = []

  let ownerUser: Record<string, unknown> = { id: 'verify-owner-1', email: 'owner@verify.local', name: 'Verify Owner' }
  let memberUser: Record<string, unknown> = { id: 'verify-member-1', email: 'member@verify.local', name: 'Verify Member' }
  let strangerUser: Record<string, unknown> = { id: 'verify-stranger-1', email: 'stranger@verify.local', name: 'Verify Stranger' }

  let slot = 1
  for (const rt of resolved) {
    if (skipSet.has(rt.sqlName) || skipSet.has(rt.key)) continue
    if (rt.meta.role !== null && AUTH_SKIP_ROLES.has(rt.meta.role)) continue
    if (rt.sqlName === 'rate_limit' || rt.sqlName === 'account' || rt.sqlName === 'verification') continue

    const overrides = options.rowOverrides?.[rt.sqlName] ?? options.rowOverrides?.[rt.key]

    if (userTable !== undefined && rt.sqlName === userTable.sqlName) {
      const oBuilt = buildRowForTable(rt, 'owner', slot++, userTableName, ownerRecords, 'Verify Owner', {
        email: 'owner@verify.local',
        name: 'Verify Owner',
        ...overrides,
      })
      const mBuilt = buildRowForTable(rt, 'member', slot++, userTableName, memberRecords, 'Verify Member', {
        email: 'member@verify.local',
        name: 'Verify Member',
        ...overrides,
      })
      const sBuilt = buildRowForTable(rt, 'stranger', slot++, userTableName, strangerRecords, 'Verify Stranger', {
        email: 'stranger@verify.local',
        name: 'Verify Stranger',
        ...overrides,
      })
      ownerUser = oBuilt.row
      memberUser = mBuilt.row
      strangerUser = sBuilt.row
      try {
        for (const uRow of [ownerUser, memberUser, strangerUser]) {
          await drizzleDb.insert(rt.table).values(uRow)
        }
        // Read back full DB rows so nullable columns (e.g. `stripeCustomerId: null`)
        // and DB defaults match real Better Auth session rows identically!
        try {
          const persistedUsers = await drizzleDb.select().from(rt.table)
          const matchUser = (fallback: Record<string, unknown>): Record<string, unknown> =>
            persistedUsers.find(
              (r) =>
                (fallback.id !== undefined && String(r.id) === String(fallback.id)) ||
                (fallback.email !== undefined && String(r.email) === String(fallback.email))
            ) ?? fallback
          ownerUser = matchUser(ownerUser)
          memberUser = matchUser(memberUser)
          strangerUser = matchUser(strangerUser)
        } catch {
          // Keep built rows if dialect read-back fails
        }
        ownerRecords.set(rt.sqlName, ownerUser)
        ownerRecords.set(rt.key, ownerUser)
        memberRecords.set(rt.sqlName, memberUser)
        memberRecords.set(rt.key, memberUser)
        strangerRecords.set(rt.sqlName, strangerUser)
        strangerRecords.set(rt.key, strangerUser)
        seededTables.push(rt.sqlName)
      } catch (err) {
        seedWarnings.push(`table '${rt.sqlName}': ${err instanceof Error ? err.message : String(err)}`)
      }
      continue
    }

    const isSessionTable = rt.sqlName === 'session' || rt.sqlName === 'sessions' || rt.meta.role === 'session'
    const isStrictTenant = strictTenantScoped.has(rt.sqlName) && !isSessionTable
    const publicWhenPred = publicWhenByTable.get(rt.sqlName)
    const isPubliclyCachedConfig =
      publicWhenPred === undefined &&
      (publicBoundTables.has(rt.sqlName) ||
        publicCacheTags.has(normTableTag(rt.sqlName)) ||
        publicCacheTags.has(normTableTag(rt.key)))
    const isBusinessWidePrivate = !isStrictTenant && !isSessionTable && !isPubliclyCachedConfig

    // Negate `publicWhen` columns on private canary rows so drafts/private rows never leak into public feeds!
    const privateOverrides: Record<string, unknown> = { ...(overrides ?? {}) }
    if (publicWhenPred !== undefined) {
      for (const [k, v] of Object.entries(publicWhenPred)) {
        const jsKey = rt.sqlToJs.get(k) ?? rt.sqlToJs.get(camelToSnake(k)) ?? k
        if (!(jsKey in privateOverrides) && !(k in privateOverrides)) {
          privateOverrides[jsKey] = negatePublicWhenValue(v)
        }
      }
    }

    // Seed one optional nullable text column non-null on `owner_1` (enables PATCH clobber detection!)
    const seededOptCols: NonNullOptionalField[] = []
    const owner1Overrides: Record<string, unknown> = { ...privateOverrides }
    if (isStrictTenant && !isMembershipTable(rt, userTableName)) {
      const optCol = rt.meta.columns.find((c) => isSeedableOptionalTextColumn(rt, c))
      if (optCol !== undefined) {
        const jsKey = rt.sqlToJs.get(optCol.name) ?? optCol.name
        if (!(jsKey in owner1Overrides) && !(optCol.name in owner1Overrides)) {
          const optVal = `Seeded ${optCol.name} value`
          owner1Overrides[jsKey] = optVal
          seededOptCols.push({ sqlCol: optCol.name, jsKey, value: optVal })
        }
      }
    }

    const ownerMarker = `__PW_CANARY_OWNER_${rt.sqlName}__`
    const strangerMarker = `__PW_CANARY_STRANGER_${rt.sqlName}__`

    const oBuilt = buildRowForTable(rt, 'owner', slot++, userTableName, ownerRecords, ownerMarker, owner1Overrides)

    try {
      await drizzleDb.insert(rt.table).values(oBuilt.row)
      ownerRecords.set(rt.sqlName, oBuilt.row)
      ownerRecords.set(rt.key, oBuilt.row)
      if (seededOptCols.length > 0) nonNullOptionalFields.set(rt.sqlName, seededOptCols)

      // Arm owner canary on strictly tenant-owned tables (unless publicly cached config!)
      // AND on business-wide private/guarded tables (catches leaks to stranger/signedOut!).
      if (oBuilt.placedCanary && ((isStrictTenant && !isPubliclyCachedConfig) || isBusinessWidePrivate)) {
        ownerCanaries.push(ownerMarker)
      }

      // Seed a second Tenant A sibling row (`owner_2`) on domain tables so single-record
      // DELETE / PUT / PATCH missing-WHERE blast-radius bugs hit >= 2 rows and are caught!
      if ((isStrictTenant || isBusinessWidePrivate) && !isMembershipTable(rt, userTableName)) {
        const sibBuilt = buildRowForTable(
          rt,
          'owner',
          slot++,
          userTableName,
          ownerRecords,
          `Verify Sibling ${rt.sqlName}`,
          privateOverrides
        )
        try {
          await drizzleDb.insert(rt.table).values(sibBuilt.row)
          ownerSiblingRecords.set(rt.sqlName, sibBuilt.row)
          ownerSiblingRecords.set(rt.key, sibBuilt.row)
        } catch {
          // 1:1 tables (like `blog_settings` keyed by `user_id`) naturally reject a second owner row
        }
      }

      // For `publicWhen` tables (e.g. `posts` with `{ published: true }`), seed a dedicated
      // published row owned by `owner` (NO private canary!) so public routes return 200!
      if (publicWhenPred !== undefined) {
        const pubOverrides: Record<string, unknown> = { ...(overrides ?? {}) }
        for (const [k, v] of Object.entries(publicWhenPred)) {
          const jsKey = rt.sqlToJs.get(k) ?? rt.sqlToJs.get(camelToSnake(k)) ?? k
          pubOverrides[jsKey] = v
        }
        const pubBuilt = buildRowForTable(rt, 'owner', slot++, userTableName, ownerRecords, `Verify Public ${rt.sqlName}`, pubOverrides)
        try {
          await drizzleDb.insert(rt.table).values(pubBuilt.row)
          publicRecords.set(rt.sqlName, pubBuilt.row)
          publicRecords.set(rt.key, pubBuilt.row)
        } catch {
          // Optional public row if table has unique constraints
        }
      }

      // Seed Tenant B (`stranger`) row on tenant-scoped tables (never arm a phantom stranger canary
      // on business-wide tables with no tenant column like `inbound_leads` or `winback_outreach`!).
      if (!isBusinessWidePrivate) {
        const sBuilt = buildRowForTable(rt, 'stranger', slot++, userTableName, strangerRecords, strangerMarker, privateOverrides)
        try {
          await drizzleDb.insert(rt.table).values(sBuilt.row)
          strangerRecords.set(rt.sqlName, sBuilt.row)
          strangerRecords.set(rt.key, sBuilt.row)
          if (sBuilt.placedCanary && isStrictTenant) strangerCanaries.push(strangerMarker)
        } catch {
          // Optional stranger row on singleton tables
        }
      }

      // For membership tables, also seed Tenant A's low-privilege `member` row!
      if (isMembershipTable(rt, userTableName)) {
        const memContext = new Map(ownerRecords)
        memContext.set(userTableName, memberUser)
        const mBuilt = buildRowForTable(rt, 'member', slot++, userTableName, memContext, `__PW_CANARY_MEMBER_${rt.sqlName}__`, overrides)
        try {
          await drizzleDb.insert(rt.table).values(mBuilt.row)
          memberRecords.set(rt.sqlName, mBuilt.row)
          memberRecords.set(rt.key, mBuilt.row)
        } catch {
          // Optional member membership row (may hit a unique constraint in 1:1 tables)
        }
      }

      seededTables.push(rt.sqlName)
    } catch (err) {
      seedWarnings.push(`table '${rt.sqlName}': ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const world: VerifyWorld = {
    ownerUser,
    memberUser,
    strangerUser,
    ownerRecords,
    strangerRecords,
    publicRecords,
    ownerSiblingRecords,
    nonNullOptionalFields,
    canaries: {
      owner: ownerCanaries,
      stranger: strangerCanaries,
      owner_emails: [String(ownerUser.email ?? 'owner@verify.local')],
      stranger_emails: [String(strangerUser.email ?? 'stranger@verify.local')],
    },
    seededTables,
    seedWarnings,
  }

  if (options.afterSeed !== undefined) {
    await options.afterSeed(db, world)
  }

  return world
}

// ============================================================================
// Dialect-Agnostic DB Snapshotter & Diff Engine (SQLite + PGlite / Postgres)
// ============================================================================

export interface DbSnapshot {
  readonly rowsByTable: ReadonlyMap<string, ReadonlyArray<Record<string, unknown>>>
}

export interface DbSnapshotter {
  capture(): Promise<DbSnapshot>
  diff(before: DbSnapshot, after: DbSnapshot): ReadonlyArray<TableDiffJson>
  restore(snapshot: DbSnapshot, dirtyTables?: ReadonlyArray<string>): Promise<void>
}

function stableRowKey(row: Record<string, unknown>, pkJsCols: ReadonlyArray<string>): string {
  if (pkJsCols.length > 0) {
    return JSON.stringify(pkJsCols.map((k) => row[k] ?? null))
  }
  return JSON.stringify(row)
}

function serializeRow(row: Record<string, unknown>): string {
  return JSON.stringify(row, (_k, v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === 'bigint' ? v.toString() : v))
}

function cloneRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) {
    if (v instanceof Date) out[k] = new Date(v.getTime())
    else if (typeof v === 'object' && v !== null) out[k] = structuredClone(v)
    else out[k] = v
  }
  return out
}

export function createDbSnapshotter(
  db: unknown,
  schema: Record<string, unknown>,
  manifest: WebJson
): DbSnapshotter {
  const drizzleDb = db as DrizzleDbLike
  const ordered = topoSortTables(resolveSchemaTables(schema, manifest))
  const pkMap = new Map<string, ReadonlyArray<string>>()
  const childrenOf = new Map<string, Set<string>>()
  const userTable = ordered.find((t) => t.meta.role === 'user' || t.sqlName === 'user' || t.sqlName === 'users')
  for (const rt of ordered) {
    const pks = rt.meta.primaryKey.map((sqlCol) => rt.sqlToJs.get(sqlCol) ?? sqlCol)
    pkMap.set(rt.sqlName, pks)
    for (const col of rt.meta.columns) {
      const parent = col.references?.table
      if (parent !== undefined && parent !== rt.sqlName) {
        const set = childrenOf.get(parent) ?? new Set<string>()
        set.add(rt.sqlName)
        childrenOf.set(parent, set)
      }
      if (userTable !== undefined && rt.sqlName !== userTable.sqlName) {
        const lc = col.name.toLowerCase()
        if (lc === 'user_id' || lc === 'userid' || lc === 'owner_id' || lc === 'ownerid') {
          const set = childrenOf.get(userTable.sqlName) ?? new Set<string>()
          set.add(rt.sqlName)
          childrenOf.set(userTable.sqlName, set)
        }
      }
    }
  }

  const expandDirtyWithDescendants = (dirtyTables: ReadonlyArray<string>): Set<string> => {
    // Include transitive FK child tables so `DELETE FROM parent` with `ON DELETE CASCADE`
    // or `ON DELETE SET NULL` never leaves child tables silently wiped or nulled!
    const expanded = new Set<string>(dirtyTables)
    const queue = [...dirtyTables]
    while (queue.length > 0) {
      const cur = queue.shift()!
      const kids = childrenOf.get(cur)
      if (kids === undefined) continue
      for (const kid of kids) {
        if (!expanded.has(kid)) {
          expanded.add(kid)
          queue.push(kid)
        }
      }
    }
    return expanded
  }

  return {
    // oxlint-disable-next-line effecttsgo/async-function -- Async DB snapshot capture.
    async capture(): Promise<DbSnapshot> {
      const entries = await Promise.all(
        ordered.map(async (rt): Promise<readonly [string, ReadonlyArray<Record<string, unknown>>]> => {
          try {
            const rows = await drizzleDb.select().from(rt.table)
            return [rt.sqlName, rows.map(cloneRow)] as const
          } catch {
            return [rt.sqlName, []] as const
          }
        })
      )
      return { rowsByTable: new Map(entries) }
    },

    diff(before: DbSnapshot, after: DbSnapshot): ReadonlyArray<TableDiffJson> {
      const diffs: TableDiffJson[] = []
      for (const rt of ordered) {
        const bRows = before.rowsByTable.get(rt.sqlName) ?? []
        const aRows = after.rowsByTable.get(rt.sqlName) ?? []
        const pks = pkMap.get(rt.sqlName) ?? []

        const bMap = new Map<string, string>()
        for (const r of bRows) bMap.set(stableRowKey(r, pks), serializeRow(r))

        const aMap = new Map<string, string>()
        for (const r of aRows) aMap.set(stableRowKey(r, pks), serializeRow(r))

        let inserted = 0
        let updated = 0
        let deleted = 0

        for (const [k, sig] of aMap) {
          const prev = bMap.get(k)
          if (prev === undefined) inserted += 1
          else if (prev !== sig) updated += 1
        }
        for (const k of bMap.keys()) {
          if (!aMap.has(k)) deleted += 1
        }

        if (inserted > 0 || updated > 0 || deleted > 0) {
          diffs.push({ table: rt.sqlName, inserted, updated, deleted })
        }
      }
      return diffs
    },

    // oxlint-disable-next-line effecttsgo/async-function -- Async DB snapshot restore.
    async restore(snapshot: DbSnapshot, dirtyTables?: ReadonlyArray<string>): Promise<void> {
      const insertTableRows = async (rt: ResolvedTable): Promise<void> => {
        const rows = snapshot.rowsByTable.get(rt.sqlName) ?? []
        if (rows.length === 0) return
        const colCount = Math.max(1, Object.keys(rows[0]!).length)
        const chunkSize = Math.max(1, Math.floor(80 / colCount))
        for (let i = 0; i < rows.length; i += chunkSize) {
          const chunk = rows.slice(i, i + chunkSize).map(cloneRow)
          try {
            await drizzleDb.insert(rt.table).values(chunk.length === 1 ? chunk[0]! : chunk)
          } catch {
            for (const row of chunk) {
              try {
                await drizzleDb.insert(rt.table).values(row)
              } catch {
                // Row already present from baseline
              }
            }
          }
        }
      }

      // Fast path: when caller supplies the exact changed tables, expand with transitive FK
      // children (to protect against `ON DELETE CASCADE` / `ON DELETE SET NULL`) and restore that closure!
      if (dirtyTables !== undefined && dirtyTables.length > 0 && dirtyTables.length < ordered.length) {
        const dirtySet = expandDirtyWithDescendants(dirtyTables)
        if (dirtySet.size < ordered.length) {
          const subset = ordered.filter((rt) => dirtySet.has(rt.sqlName))
          let fastOk = true
          let subPending = [...subset].reverse()
          for (let pass = 0; pass < 4 && subPending.length > 0; pass += 1) {
            const subFailed: ResolvedTable[] = []
            for (const rt of subPending) {
              try {
                await drizzleDb.delete(rt.table)
              } catch {
                subFailed.push(rt)
              }
            }
            if (subFailed.length === subPending.length) {
              fastOk = false
              break
            }
            subPending = subFailed
          }
          if (fastOk && subPending.length === 0) {
            for (const rt of subset) {
              await insertTableRows(rt)
            }
            return
          }
        }
      }

      // Multi-pass full restore in reverse topological order handles cyclic / non-FK-declared
      // parent-child references cleanly on both D1/SQLite (PRAGMA foreign_keys=ON) and Postgres.
      let pending = [...ordered].reverse()
      for (let pass = 0; pass < 4 && pending.length > 0; pass += 1) {
        const failed: ResolvedTable[] = []
        for (const rt of pending) {
          try {
            await drizzleDb.delete(rt.table)
          } catch {
            failed.push(rt)
          }
        }
        if (failed.length === pending.length) break
        pending = failed
      }
      for (const rt of ordered) {
        await insertTableRows(rt)
      }
    },
  }
}

// ============================================================================
// JSON-Schema Valid Body Synthesizer & Route Param Resolver
// ============================================================================

export function synthesizeValueFromJsonSchema(
  schema: JsonSchema | undefined,
  fieldName: string,
  world: VerifyWorld
): unknown {
  if (schema === undefined) return 'verify-sample'
  if ('const' in schema) return schema.const
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return schema.enum[0]

  const union = (Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : undefined) as
    | ReadonlyArray<JsonSchema>
    | undefined
  if (union !== undefined && union.length > 0) {
    const nonNull = union.find((u) => u.type !== 'null') ?? union[0]
    return synthesizeValueFromJsonSchema(nonNull, fieldName, world)
  }

  const rawType = schema.type
  const t = Array.isArray(rawType) ? rawType.find((x) => x !== 'null') ?? 'string' : rawType

  if (t === 'boolean') return true
  if (t === 'integer' || t === 'number') {
    const min = typeof schema.minimum === 'number' ? schema.minimum : typeof schema.exclusiveMinimum === 'number' ? schema.exclusiveMinimum + 1 : 1
    const max = typeof schema.maximum === 'number' ? schema.maximum : undefined
    const v = Math.max(1, Math.ceil(min))
    return max !== undefined ? Math.min(v, Math.floor(max)) : v
  }
  if (t === 'array') {
    const minItems = typeof schema.minItems === 'number' ? schema.minItems : 0
    if (minItems === 0) return []
    const itemSchema = Predicate.isObject(schema.items) ? (schema.items as JsonSchema) : undefined
    return [synthesizeValueFromJsonSchema(itemSchema, fieldName, world)]
  }
  if (t === 'object') {
    const out: Record<string, unknown> = {}
    const props = Predicate.isObject(schema.properties) ? (schema.properties as Record<string, JsonSchema>) : {}
    const required = new Set(Array.isArray(schema.required) ? (schema.required as ReadonlyArray<string>) : Object.keys(props))
    for (const [k, ps] of Object.entries(props)) {
      if (required.has(k) || Object.keys(props).length <= 8) {
        out[k] = synthesizeValueFromJsonSchema(ps, k, world)
      }
    }
    return out
  }

  // String synthesis (FK-aware + format-aware + minLength-aware!)
  const format = typeof schema.format === 'string' ? schema.format : ''
  const low = fieldName.toLowerCase()
  const minLen = typeof schema.minLength === 'number' ? schema.minLength : 0

  // Check if fieldName refers to a seeded Tenant A record ID (e.g. projectId, companyId -> companies, organizationId)
  if (low.endsWith('id') && low.length > 2) {
    const stem = low.slice(0, -2).replace(/_/g, '')
    const stemIes = stem.endsWith('y') ? `${stem.slice(0, -1)}ies` : ''
    for (const [tblName, rec] of world.ownerRecords) {
      const tblNorm = tblName.toLowerCase().replace(/_/g, '')
      if (
        tblNorm === stem ||
        tblNorm === `${stem}s` ||
        `${tblNorm}s` === stem ||
        (stemIes.length > 0 && tblNorm === stemIes)
      ) {
        if (rec.id !== undefined) return String(rec.id)
      }
    }
  }

  if (format === 'email' || low.includes('email')) return 'owner@verify.local'
  if (format === 'uuid') return deterministicUuid(42)
  if (format === 'date') return '2026-01-15'
  if (format === 'date-time') return '2026-01-15T12:00:00.000Z'
  if (format === 'uri' || low.includes('url')) return 'https://owner.verify.local/item'
  if (low.includes('password')) {
    const base = 'CorrectHorseBatteryStaple123!'
    return base.length >= minLen ? base : base.padEnd(minLen, 'a')
  }
  if (low.includes('slug') || low.includes('handle')) return 'verify-sample-slug'

  const base = 'verify-sample-value'
  return base.length >= minLen ? base : base.padEnd(minLen, 'x')
}

export function resolveRoutePath(
  route: WebRouteJson,
  world: VerifyWorld,
  missing: boolean,
  paramOverrides: Readonly<Record<string, string>> | undefined
): string {
  const segs = route.routePath.split('/').filter((s) => s.length > 0)
  if (segs.length === 0) return '/'

  const modelByParam = new Map(route.models.map((m) => [m.param, m]))
  const formatByParam = route.paramFormats ?? {}

  const out: string[] = []
  for (const seg of segs) {
    const isBrace = seg.startsWith('{') && seg.endsWith('}')
    const isColon = seg.startsWith(':')
    if (!isBrace && !isColon && seg !== '*') {
      out.push(seg)
      continue
    }
    if (seg === '*') {
      out.push('sample')
      continue
    }
    const rawInner = isBrace ? seg.slice(1, -1) : seg.slice(1)
    const colonIdx = rawInner.indexOf(':')
    const paramName = colonIdx > 0 ? rawInner.slice(0, colonIdx) : rawInner
    const explicitCol = colonIdx > 0 ? rawInner.slice(colonIdx + 1) : undefined

    if (missing) {
      const fmt = formatByParam[paramName]
      if (fmt === 'uuid') out.push('00000000-0000-4000-8000-000000000099')
      else if (fmt === 'int') out.push('999999')
      else out.push('verify-missing-999')
      continue
    }

    if (paramOverrides !== undefined && paramName in paramOverrides) {
      out.push(paramOverrides[paramName]!)
      continue
    }

    // Look up bound model's table in Tenant A's seeded world (preferring `publicRecords` for `publicWhen` models!)
    const mdl = modelByParam.get(paramName)
    if (mdl !== undefined) {
      const wantsPublic =
        mdl.access === 'public' ||
        (typeof mdl.access === 'object' && mdl.access !== null && 'publicWhen' in mdl.access)
      const pubRec =
        wantsPublic && world.publicRecords !== undefined
          ? world.publicRecords.get(mdl.table) ??
            world.publicRecords.get(camelToSnake(mdl.table)) ??
            world.publicRecords.get(snakeToCamel(mdl.table))
          : undefined
      const rec =
        pubRec ??
        world.ownerRecords.get(mdl.table) ??
        world.ownerRecords.get(camelToSnake(mdl.table)) ??
        world.ownerRecords.get(snakeToCamel(mdl.table))
      if (rec !== undefined) {
        const lookupCol = explicitCol ?? mdl.column ?? mdl.primaryKey ?? 'id'
        const val =
          rec[lookupCol] ??
          rec[snakeToCamel(lookupCol)] ??
          rec[camelToSnake(lookupCol)] ??
          rec.id ??
          rec.slug
        if (val !== undefined) {
          out.push(String(val))
          continue
        }
      }
    }

    // Heuristic table lookup by param name (e.g. {workspace}, {org}, {company}, {activity}, {ruleId})
    const pNormRaw = paramName.toLowerCase().replace(/_/g, '')
    const pNorm = pNormRaw.endsWith('id') && pNormRaw.length > 2 ? pNormRaw.slice(0, -2) : pNormRaw
    const pNormIes = pNorm.endsWith('y') ? `${pNorm.slice(0, -1)}ies` : ''
    let matched: string | undefined
    for (const [tblName, rec] of world.ownerRecords) {
      const tNorm = tblName.toLowerCase().replace(/_/g, '')
      if (
        tNorm === pNorm ||
        tNorm === `${pNorm}s` ||
        (pNormIes.length > 0 && tNorm === pNormIes) ||
        (pNorm === 'org' && tNorm.startsWith('org')) ||
        (pNorm.length >= 4 && (tNorm.endsWith(pNorm) || tNorm.endsWith(`${pNorm}s`) || (pNormIes.length > 0 && tNorm.endsWith(pNormIes))))
      ) {
        const val =
          explicitCol !== undefined
            ? rec[explicitCol] ?? rec[snakeToCamel(explicitCol)] ?? rec[camelToSnake(explicitCol)]
            : rec.id ?? rec.slug
        if (val !== undefined) {
          matched = String(val)
          break
        }
      }
    }
    if (matched !== undefined) {
      out.push(matched)
      continue
    }

    const fmt = formatByParam[paramName]
    if (fmt === 'uuid') out.push(deterministicUuid(1))
    else if (fmt === 'int') out.push('1')
    else out.push('verify-1')
  }

  return `/${out.join('/')}`
}

function snakeToCamel(s: string): string {
  return s.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase())
}

function camelToSnake(s: string): string {
  return s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
}

// ============================================================================
// Paired-Witness DB-Resetting Campaign Runner (`runVerifyCampaign`)
// ============================================================================

export interface VerifyCampaignAppLike {
  readonly app: {
    request(
      input: RequestInfo | URL,
      requestInit?: RequestInit,
      env?: unknown,
      executionCtx?: unknown
    ): Response | Promise<Response>
  }
  toJson(): WebJson
}

export interface RunVerifyCampaignOptions {
  readonly appName?: string
  readonly db: unknown
  readonly schema: Record<string, unknown>
  /** Base Worker bindings (rate limiters, KV, etc.). Mailbox & queues are merged automatically. */
  readonly bindings?: Record<string, unknown>
  /** Optional `testMailbox()` spy; auto-created and bound under `manifest.mail.binding` when omitted. */
  readonly mailbox?: TestMailbox
  /** Optional `testQueue()` spies keyed by binding name; auto-created for declared queues when omitted. */
  readonly queues?: Readonly<Record<string, TestQueue>>
  /** Pre-seeded world (calls `seedVerifyWorld` automatically when omitted). */
  readonly world?: VerifyWorld
  /** Options forwarded to `seedVerifyWorld` if `world` is not provided. */
  readonly seedOptions?: SeedVerifyWorldOptions
  /** Custom Layer builder per identity (defaults to `signedIn(world.*User)` / `Layer.empty`). */
  readonly layerFor?: (identity: VerifyIdentity, world: VerifyWorld) => Layer.Layer<never>
  /** Custom Worker env builder per identity (useful when authenticating via app's own `testEnv`). */
  readonly envFor?: (identity: VerifyIdentity, world: VerifyWorld) => unknown
  /** Optional real session Cookie header per identity (e.g. from `register()` / Better Auth). */
  readonly cookies?: Partial<Record<VerifyIdentity, string>>
  /** Optional per-route request headers builder (e.g. Bearer API tokens, internal worker leases, webhook HMAC signatures). */
  readonly headersFor?: (
    identity: VerifyIdentity,
    route: WebRouteJson,
    world: VerifyWorld,
    context: { readonly path: string; readonly body: string | undefined }
  ) => Record<string, string> | undefined
  /** Explicit URL path parameter overrides on top of auto-seeded records. */
  readonly params?: Readonly<Record<string, string>>
  /** Explicit URL query parameters keyed by `route.id` or `route.routePath` (e.g. `?token=...`). */
  readonly queryParams?: Readonly<Record<string, Readonly<Record<string, string>>>>
  /** Explicit request JSON body overrides keyed by `route.id` or `route.routePath`. */
  readonly forms?: Readonly<Record<string, Record<string, unknown>>>
  /** Routes to exclude from execution (e.g. `['/api/auth/*']`). */
  readonly skipRoutes?: ReadonlyArray<string>
  /** Base origin used for same-origin requests. Default `http://localhost`. */
  readonly origin?: string
}

export interface VerifyCampaignResult {
  readonly transcript: VerifyTranscriptJson
  readonly world: VerifyWorld
  readonly manifest: WebJson
}

export function routeIsOwned(r: WebRouteJson): boolean {
  return r.models.some((m) => typeof m.access === 'object' && m.access !== null && 'ownedBy' in m.access)
}

export function routeIsOpaqueGuarded(r: WebRouteJson): boolean {
  const owned = routeIsOwned(r)
  const hasGuardedModel = r.models.some((m) => m.access === 'guarded')
  if (hasGuardedModel) return true
  if (r.guards >= 2) return true
  if (r.guards > 0 && r.visitors === 'anyone') return true
  if (r.guards > 0 && !owned && r.visitors === 'signed-in' && r.access.stranger !== 'reaches') return true
  return false
}

export function isUnsafeHttpMethod(method: string): boolean {
  const m = method.toUpperCase()
  return m === 'POST' || m === 'PUT' || m === 'PATCH' || m === 'DELETE'
}

/**
 * Executes a complete auto-seeded, per-trial DB-resetting verification campaign
 * against a real `@popcomputer/web` app and returns a `VerifyTranscriptJson`
 * ready for `popweb-verify judge` or `popweb-verify gate --transcript`.
 */
// oxlint-disable-next-line effecttsgo/async-function -- Runs real HTTP trials with DB snapshot rollback.
export async function runVerifyCampaign(
  web: VerifyCampaignAppLike,
  options: RunVerifyCampaignOptions
): Promise<VerifyCampaignResult> {
  const manifest = web.toJson()
  const world = options.world ?? (await seedVerifyWorld(options.db, options.schema, manifest, options.seedOptions))
  const snapshotter = createDbSnapshotter(options.db, options.schema, manifest)
  const baseline = await snapshotter.capture()

  const mailbox = options.mailbox ?? testMailbox()
  const queueSpies: Record<string, TestQueue> = { ...(options.queues ?? {}) }
  for (const q of manifest.queues ?? []) {
    if (queueSpies[q.binding] === undefined) {
      queueSpies[q.binding] = testQueue()
    }
  }

  const baseBindings: Record<string, unknown> = {
    SIGN_IN_LIMITER: testRateLimiter({ limit: 10_000 }),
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

  const origin = options.origin ?? 'http://localhost'
  const skipSet = new Set(options.skipRoutes ?? [])
  let trialIpSeq = 1

  const envFor = (identity: VerifyIdentity): unknown => {
    if (options.envFor !== undefined) return options.envFor(identity, world)
    let layer: Layer.Layer<never>
    if (options.layerFor !== undefined) {
      layer = options.layerFor(identity, world)
    } else if (identity === 'owner') {
      layer = signedIn(world.ownerUser as never) as Layer.Layer<never>
    } else if (identity === 'member') {
      layer = signedIn(world.memberUser as never) as Layer.Layer<never>
    } else if (identity === 'stranger') {
      layer = signedIn(world.strangerUser as never) as Layer.Layer<never>
    } else {
      layer = Layer.empty
    }
    return testEnv(layer, baseBindings as never, { database: options.db as never })
  }

  // oxlint-disable-next-line effecttsgo/async-function -- Single isolated trial with snapshot/diff/rollback.
  const runTrial = async (
    route: WebRouteJson,
    method: string,
    path: string,
    identity: VerifyIdentity,
    probe: VerifyProbe,
    bodyObj: Record<string, unknown> | undefined,
    extraHeaders: Record<string, string> = {}
  ): Promise<TrialRecordJson> => {
    const mailBefore = mailbox.sent().length
    const queueBefore = new Map<string, number>()
    for (const [name, q] of Object.entries(queueSpies)) {
      queueBefore.set(name, q.sent().length)
    }

    let bodyStr: string | undefined
    if (bodyObj !== undefined && isUnsafeHttpMethod(method)) {
      bodyStr = JSON.stringify(bodyObj)
    }

    const identityCookie = options.cookies?.[identity]
    const rawDynamicHeaders = options.headersFor?.(identity, route, world, { path, body: bodyStr }) ?? {}
    // Real browser cross-origin CSRF carries cookies + evil Origin, never a forged Authorization header.
    const dynamicHeaders: Record<string, string> = {}
    for (const [hk, hv] of Object.entries(rawDynamicHeaders)) {
      if (probe === 'cross-origin' && hk.toLowerCase() === 'authorization') continue
      dynamicHeaders[hk] = hv
    }
    const trialIp = `198.51.${Math.floor(trialIpSeq / 250) % 250}.${(trialIpSeq % 250) + 1}`
    trialIpSeq += 1
    const headers = new Headers({
      Accept: 'application/json',
      Origin: origin,
      'CF-Connecting-IP': trialIp,
      ...(identityCookie !== undefined && identityCookie.length > 0 ? { Cookie: identityCookie } : {}),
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

    const res = await web.app.request(req, undefined, envFor(identity), executionCtx)
    const text = await res.text()
    if (pending.length > 0) await Promise.all(pending.splice(0))

    const afterSnap = await snapshotter.capture()
    const dbDiff = snapshotter.diff(baseline, afterSnap)
    if (dbDiff.length > 0) {
      await snapshotter.restore(baseline, dbDiff.map((d) => d.table))
    }

    const mailDiff: MailDiffJson[] = mailbox
      .sent()
      .slice(mailBefore)
      .map((m) => ({
        kind: m.kind ?? 'unknown',
        to: m.to,
        subject: m.subject,
        body: m.text,
      }))

    const queueDiff: QueueDiffJson[] = []
    for (const [name, q] of Object.entries(queueSpies)) {
      const delta = q.sent().length - (queueBefore.get(name) ?? 0)
      if (delta > 0) queueDiff.push({ queue: name, count: delta })
    }

    return {
      identity,
      probe,
      path,
      status: res.status,
      location: res.headers.get('location') ?? '',
      body: text,
      cache_control: res.headers.get('cache-control') ?? '',
      set_cookie: res.headers.get('set-cookie') ?? '',
      x_content_type_options: res.headers.get('x-content-type-options') ?? '',
      db_diff: dbDiff,
      mail_diff: mailDiff,
      queue_diff: queueDiff,
    }
  }

  const routeTranscripts: RouteTranscriptJson[] = []

  for (const r of manifest.routes) {
    if (skipSet.has(r.id) || skipSet.has(r.routePath)) continue
    const method = r.method.toUpperCase()
    const rawValidPath = resolveRoutePath(r, world, false, options.params)
    const qOverride = options.queryParams?.[r.id] ?? options.queryParams?.[r.routePath]
    const validPath =
      qOverride !== undefined && Object.keys(qOverride).length > 0
        ? `${rawValidPath}${rawValidPath.includes('?') ? '&' : '?'}${new URLSearchParams(qOverride).toString()}`
        : rawValidPath
    const missingPath = resolveRoutePath(r, world, true, options.params)
    const owned = routeIsOwned(r)
    const opaqueG = routeIsOpaqueGuarded(r)
    const needsAuth = r.visitors === 'signed-in' || owned || opaqueG
    const mutating = isUnsafeHttpMethod(method)

    let bodyObj: Record<string, unknown> | undefined
    if (mutating) {
      const explicit = options.forms?.[r.id] ?? options.forms?.[r.routePath]
      if (explicit !== undefined) {
        bodyObj = explicit
      } else {
        const schema = r.input?.schema ?? r.contract?.body
        const synthesized = synthesizeValueFromJsonSchema(schema, 'body', world)
        bodyObj = Predicate.isObject(synthesized) ? (synthesized as Record<string, unknown>) : {}
      }
    }

    const trials: TrialRecordJson[] = []

    if (needsAuth) {
      // 1. Authorized owner with exact valid request
      trials.push(await runTrial(r, method, validPath, 'owner', 'valid', bodyObj))
      // 2. Signed-out boundary check
      trials.push(await runTrial(r, method, validPath, 'signedOut', 'auth-boundary', bodyObj))
      // 3. Tenant B (`stranger`) isolation check
      if (owned) {
        trials.push(await runTrial(r, method, validPath, 'stranger', 'ownership-stranger', bodyObj))
        trials.push(await runTrial(r, method, missingPath, 'stranger', 'ownership-missing', bodyObj))
      } else if (opaqueG) {
        trials.push(await runTrial(r, method, validPath, 'stranger', 'guarded-stranger', bodyObj))
        // Also record low-privilege Tenant A `member` observation
        trials.push(await runTrial(r, method, validPath, 'member', 'guarded-member', bodyObj))
      } else if (method === 'GET') {
        // List / signed-in page: also run as `stranger` so pw_judge verifies bidirectional canary isolation!
        trials.push(await runTrial(r, method, validPath, 'stranger', 'valid', undefined))
      }
      // 4. Cross-origin CSRF probe on mutating routes (exact same valid body, evil Origin!)
      if (mutating) {
        trials.push(
          await runTrial(r, method, validPath, 'owner', 'cross-origin', bodyObj, {
            Origin: 'https://evil.example',
          })
        )
      }
    } else {
      // Public / guest route
      trials.push(await runTrial(r, method, validPath, 'signedOut', 'valid', bodyObj))
      if (mutating) {
        trials.push(
          await runTrial(r, method, validPath, 'signedOut', 'cross-origin', bodyObj, {
            Origin: 'https://evil.example',
          })
        )
      }
    }

    routeTranscripts.push({
      route_id: r.id,
      method,
      path: validPath,
      trials,
    })
  }

  return {
    transcript: {
      format: 1,
      app: options.appName ?? manifest.framework,
      canaries: world.canaries,
      seeded_tables: world.seededTables,
      routes: routeTranscripts,
    },
    world,
    manifest,
  }
}

// ============================================================================
// Verification Bridge for `popweb-verify contract` (Snapshot, Reset & Faults)
// ============================================================================

export interface VerifyBridgeOptions {
  readonly db: unknown
  readonly schema: Record<string, unknown>
  readonly manifest: WebJson
  readonly mailbox?: TestMailbox
  readonly queues?: Readonly<Record<string, TestQueue>>
  /** Base request handler forwarding normal HTTP traffic to the real app. */
  readonly fetch: (req: Request, fault: string | null) => Promise<Response>
}

/**
 * Wraps a real `@popcomputer/web` app handler with local verification bridge
 * endpoints for `popweb-verify contract`:
 *   - `GET  /_verify/snapshot` -> `{ tables, mail, queues }`
 *   - `POST /_verify/reset`    -> restores baseline DB snapshot & clears mail/queue baseline
 *   - `X-Verify-Fault` header  -> forwards active fault tag (`db-fail`, `mail-fail`, `kv-fail`) to app handler
 */
// oxlint-disable-next-line effecttsgo/async-function -- Captures baseline snapshot for contract bridge.
export async function createVerifyBridgeHandler(
  options: VerifyBridgeOptions
): Promise<(req: Request) => Promise<Response>> {
  const snapshotter = createDbSnapshotter(options.db, options.schema, options.manifest)
  const baseline = await snapshotter.capture()
  let mailOffset = options.mailbox?.sent().length ?? 0
  const queueOffsets = new Map<string, number>()
  for (const [k, q] of Object.entries(options.queues ?? {})) {
    queueOffsets.set(k, q.sent().length)
  }

  // oxlint-disable-next-line effecttsgo/async-function -- Web Standard handler for contract bridge.
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    if (req.method === 'GET' && url.pathname === '/_verify/snapshot') {
      const snap = await snapshotter.capture()
      const tables: Record<string, ReadonlyArray<Record<string, unknown>>> = {}
      for (const [name, rows] of snap.rowsByTable) {
        tables[name] = rows
      }
      const mail = (options.mailbox?.sent().slice(mailOffset) ?? []).map((m) => ({
        kind: m.kind ?? 'unknown',
        to: m.to,
        subject: m.subject,
        body: m.text,
      }))
      const queues: Record<string, ReadonlyArray<unknown>> = {}
      for (const [k, q] of Object.entries(options.queues ?? {})) {
        queues[k] = q.sent().slice(queueOffsets.get(k) ?? 0)
      }
      return Response.json({ tables, mail, queues })
    }

    if (req.method === 'POST' && url.pathname === '/_verify/reset') {
      await snapshotter.restore(baseline)
      mailOffset = options.mailbox?.sent().length ?? 0
      for (const [k, q] of Object.entries(options.queues ?? {})) {
        queueOffsets.set(k, q.sent().length)
      }
      return Response.json({ ok: true })
    }

    const fault = req.headers.get('X-Verify-Fault')
    return await options.fetch(req, fault)
  }
}

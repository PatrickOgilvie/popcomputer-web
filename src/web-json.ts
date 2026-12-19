/**
 * The application as JSON.
 *
 * What `setupWeb` is given and what each registration states, with every
 * schema as JSON Schema: the one description of an application that
 * something outside it reads, such as the platform that hosts it, a review
 * or an agent, without importing its modules. It holds what is declared, so
 * no value of a var or a secret, and nothing an action decides.
 */

import { Predicate, type Schema as S } from 'effect'
import { isNumber, isObjects, isString, isSuspend, type AST } from 'effect/SchemaAST'
import { usersTableOf } from './effect/auth.js'
import { inferBoundParamFormats, type ParamFormat, type RouteBindingsConfig } from './effect/binding.js'
import type { PageSchemas } from './effect/pages.js'
import { accessOf, type AccessAnswer, type RouteMetadataJson, type RouteRegistry, type RouteRow } from './effect/route-registry.js'
import { sensitiveFieldNamesOf } from './effect/schema.js'
import type { EndpointSpec } from './endpoint.js'
import { validateEnvHosts, type EnvDeclaration } from './env.js'
import { documentOf, inputDocument, type JsonObject, schemaTag, standalone } from './json-schema.js'
import { FRAMEWORK_VERSION } from './version.js'

/** A JSON Schema, draft 2020-12. The definitions its `$ref`s name lie under its own `$defs`. */
export type JsonSchema = JsonObject

/** One var or secret, as `defineEnv` declares it. */
export interface WebEnvJson {
  readonly name: string
  readonly kind: 'secret' | 'variable'
  /** The Worker runs without it. */
  readonly optional: boolean
  /** A secret the application makes a value for, so nobody has to choose one. */
  readonly generated: boolean
  /** What its value must be, as the string the Worker receives. */
  readonly schema: JsonSchema
  /** Human-readable description of what this var or secret is for. */
  readonly description?: string
  /** Hostnames this secret may be sent to through the outbound proxy. */
  readonly hosts?: ReadonlyArray<string>
  /** Whether the outbound proxy may substitute this secret inside URL query parameters. */
  readonly allowQueryParam?: boolean
  /** Whether the outbound proxy may substitute this secret inside request bodies. */
  readonly allowBody?: boolean
}

/** One kind of email the application sends: its name, and what it takes, as JSON. */
export interface WebMailKindJson {
  readonly name: string
  readonly input: JsonSchema
  /** Field paths in `input` marked sensitive, omitted when none are sensitive. */
  readonly sensitiveFields?: ReadonlyArray<string>
}

/** The application's mail, as `defineMail` declares it. */
export interface WebMailJson {
  /** The Worker's binding the mail is sent through. */
  readonly binding: string
  /** The var that holds the sender's address. */
  readonly from: string
  readonly kinds: ReadonlyArray<WebMailKindJson>
}

/** One AI task the application runs: its name, what it takes and what it gives back, as JSON. */
export interface WebAiTaskJson {
  readonly name: string
  readonly input: JsonSchema
  readonly output: JsonSchema
  /** Field paths in `input` marked sensitive, omitted when none are sensitive. */
  readonly inputSensitiveFields?: ReadonlyArray<string>
  /** Field paths in `output` marked sensitive, omitted when none are sensitive. */
  readonly outputSensitiveFields?: ReadonlyArray<string>
}

/** The application's AI tasks, as `defineAi` declares them. */
export interface WebAiJson {
  /** The Worker's binding the tasks are asked through. */
  readonly binding: string
  /** The var that holds the model the tasks ask. */
  readonly model: string
  /** The AI Gateway the tasks go through, when the application names one. */
  readonly gateway?: string
  readonly tasks: ReadonlyArray<WebAiTaskJson>
}

/** A column of a Drizzle table declared in `setupWeb`'s `schema`. */
export interface WebTableColumnJson {
  readonly name: string
  readonly dataType: string
  readonly columnType: string
  readonly required: boolean
  readonly primaryKey: boolean
  readonly unique: boolean
  readonly references: { readonly table: string; readonly column: string } | null
}

/** Better Auth table roles recognized on declared tables. */
export type WebTableRole = 'user' | 'session' | 'account' | 'verification' | 'rateLimit'

/** A Drizzle table declared in `setupWeb`'s `schema`. */
export interface WebTableJson {
  readonly key: string
  readonly name: string
  readonly dialect: 'sqlite' | 'pg' | 'unknown'
  readonly columns: ReadonlyArray<WebTableColumnJson>
  readonly primaryKey: ReadonlyArray<string>
  readonly unique: ReadonlyArray<ReadonlyArray<string>>
  readonly ownedBy: string | null
  readonly role: WebTableRole | null
}

/** A queue bound to the application via `routes.queue(...)` or `setupWeb`'s `queues`. */
export interface WebQueueJson {
  readonly binding: string
  readonly schema: JsonSchema
  readonly consumed: boolean
}

/** A named cron schedule registered via `routes.scheduled({ ... })`. */
export interface WebScheduleJson {
  readonly name: string
  readonly cron: string
}

/** Authentication metadata declared on `setupWeb`'s `auth`. */
export interface WebAuthJson {
  readonly signInPath: string
  readonly homePath: string
  readonly signInLimits: boolean
  readonly usersTable?: string
  readonly sessionCookies?: ReadonlyArray<string>
}

/** A registered workflow state machine (populated when workflows are registered). */
export interface WebWorkflowJson {
  readonly id: string
  readonly initial: string
  readonly input: JsonSchema
  readonly states: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly kind: 'action' | 'wait' | 'starts' | 'terminal'
    readonly data: JsonSchema
    readonly mailKind?: string
    readonly aiTask?: string
    readonly after?: { readonly duration: string; readonly durationMs: number; readonly to: string }
    readonly on?: ReadonlyArray<{ readonly event: string; readonly schema: JsonSchema; readonly to: string }>
    readonly starts?: { readonly workflow: string; readonly to: string }
    readonly next?: ReadonlyArray<string>
  }>
  readonly edges: ReadonlyArray<{
    readonly from: string
    readonly to: string
    readonly kind: 'then' | 'branch' | 'after' | 'on' | 'starts'
    readonly label: string
  }>
}

/** A page, and its props as the browser receives them. */
export interface WebPageJson {
  readonly name: string
  readonly props: JsonSchema
}

/** A failure an endpoint declares: the status it answers, its `_tag`, and its fields. */
export interface WebFailureJson {
  readonly status: number
  readonly tag: string
  readonly schema: JsonSchema
}

/** An endpoint's contract: each input as a JSON client sends it, its success and its failures. */
export interface WebContractJson {
  readonly summary?: string
  /** Whether it answers only a signed-in user. */
  readonly auth: boolean
  readonly query?: JsonSchema
  readonly body?: JsonSchema
  readonly headers?: JsonSchema
  /** The body of a success. Without one, a success has no body. */
  readonly success?: JsonSchema
  /** The status of a success. */
  readonly status: number
  readonly errors: ReadonlyArray<WebFailureJson>
}

/**
 * A route's row as `routes.toJson()` gives it, and what that row leaves to
 * other calls: a name to keep it by, who reaches it, its form's fields as
 * JSON Schema and its endpoint's contract.
 */
export interface WebRouteJson extends RouteMetadataJson {
  /** Its name, or its method and path, `put /projects/{project}`, without one. */
  readonly id: string
  /** What each kind of visitor gets before the action runs, as `routes.access()` says. */
  readonly access: {
    readonly signedOut: AccessAnswer
    readonly owner: AccessAnswer
    readonly stranger: AccessAnswer
  }
  /** The row's `input`, with `schema`: the fields as a JSON client sends them. */
  input?: NonNullable<RouteMetadataJson['input']> & {
    readonly sensitiveFields?: ReadonlyArray<string>
    readonly schema: JsonSchema
  }
  /** Strict wire formats (`'uuid'` or `'int'`) for route path parameters, omitted when empty. */
  readonly paramFormats?: Readonly<Record<string, ParamFormat>>
  /** The contract of a route registered with `routes.endpoint(...)`. */
  readonly contract?: WebContractJson
}

/**
 * What an application declares. A vocabulary it does not declare is left
 * out, as it is left open: no `pages` means `render` takes any page.
 */
export interface WebJson {
  /** This format's version, which rises when a field goes or changes what it means. */
  readonly format: 1
  /** The `@popcomputer/web` framework version that emitted this manifest. */
  readonly framework: string
  /** setupWeb's `env`: the Worker's vars and secrets, by name. */
  readonly env?: ReadonlyArray<WebEnvJson>
  /** setupWeb's `paths`: each path by its name, with its placeholders. */
  readonly paths?: Readonly<Record<string, string>>
  /** setupWeb's `pages`. */
  readonly pages?: ReadonlyArray<WebPageJson>
  /** setupWeb's `shared`: the props every page receives besides `auth`. */
  readonly shared?: JsonSchema
  /** setupWeb's `flash`: the values handed to the next page. */
  readonly flash?: JsonSchema
  /** setupWeb's `mail`: where the application's mail goes out, and each kind of email it sends. */
  readonly mail?: WebMailJson
  /** setupWeb's `ai`: where the application's AI tasks are asked, and each task it runs. */
  readonly ai?: WebAiJson
  /** setupWeb's `events`: custom product events declared with `defineEvents`. */
  readonly events?: ReadonlyArray<WebEventJson>
  /** Drizzle tables declared in `setupWeb`'s `schema`. */
  readonly tables?: ReadonlyArray<WebTableJson>
  /** Queues consumed via `routes.queue(...)` or declared in `setupWeb`'s `queues`. */
  readonly queues?: ReadonlyArray<WebQueueJson>
  /** Named cron schedules registered via `routes.scheduled({ ... })`. */
  readonly schedules?: ReadonlyArray<WebScheduleJson>
  /** Authentication metadata from `setupWeb`'s `auth`. */
  readonly auth?: WebAuthJson
  /** Outbound hosts the Worker may fetch without a host-bound secret. */
  readonly outbound?: {
    readonly hosts: ReadonlyArray<string>
  }
  /** Registered workflow state machines. */
  readonly workflows?: ReadonlyArray<WebWorkflowJson>
  /** True when non-Better-Auth catch-all or wildcard routes are registered. */
  readonly hasWildcardRoutes?: boolean
  /**
   * True when setupWeb has an `ssr`: a route whose `ssr` is true then has its
   * first loads drawn on the server. Left out, every page is drawn in the browser.
   */
  readonly serverRendering?: true
  /** Every registered route, in the order registered. */
  readonly routes: ReadonlyArray<WebRouteJson>
}

/** A `defineMail` declaration, as far as `setupWeb` reads it. */
export interface DeclaredMail {
  readonly binding: string
  readonly from: string
  readonly kinds: Readonly<Record<string, { readonly schema: S.Top }>>
}

/** A `defineAi` declaration, as far as `setupWeb` reads it. */
export interface DeclaredAi {
  readonly binding: string
  readonly model: string
  readonly gateway?: string
  readonly tasks: Readonly<Record<string, { readonly takes: S.Top; readonly gives: S.Top }>>
}

/** A `queue(...)` declaration, as far as `setupWeb` reads it. */
export interface DeclaredQueue {
  readonly binding: string
  readonly schema: S.Top
}

/** One custom product event declared with `defineEvents`. */
export interface WebEventJson {
  readonly name: string
  readonly payload: JsonSchema
  readonly sensitiveFields?: ReadonlyArray<string>
}

/** A `defineEvents` declaration, as far as `setupWeb` reads it. */
export interface DeclaredEventsJsonSource {
  readonly toJson: () => ReadonlyArray<WebEventJson>
}

/** Authentication options read by `webJsonOf` without retaining runtime closures or secrets. */
export interface DeclaredAuth {
  readonly session?: unknown
  readonly sessionCookie?: string | readonly string[]
  readonly signInPath?: string
  readonly homePath?: string
  readonly signInLimits?: {
    readonly table?: unknown
  }
}

/** What setupWeb is given that declares something. */
interface Declared {
  readonly env?: EnvDeclaration
  readonly paths?: Readonly<Record<string, string>>
  readonly pages?: PageSchemas
  readonly shared?: S.Top
  readonly flash?: S.Top
  readonly mail?: DeclaredMail
  readonly ai?: DeclaredAi
  readonly events?: DeclaredEventsJsonSource
  readonly schema?: object
  readonly bindings?: RouteBindingsConfig
  readonly auth?: DeclaredAuth
  readonly queues?: ReadonlyArray<DeclaredQueue>
  readonly outbound?: {
    readonly hosts?: ReadonlyArray<string>
  }
  /** setupWeb's `ssr`: whether pages are drawn on the server, not how. */
  readonly ssr?: unknown
}

/** A schema's values as they leave the server. */
const sent = (schema: S.Top): JsonSchema => standalone(documentOf(schema))

/** A schema's values as a JSON client sends them. */
const received = (schema: S.Top): JsonSchema => standalone(inputDocument(schema))

const drizzleSymbol = (key: string): symbol => Symbol.for(`drizzle:${key}`)

const DRIZZLE_IS_TABLE = drizzleSymbol('IsDrizzleTable')
const DRIZZLE_NAME = drizzleSymbol('Name')
const DRIZZLE_COLUMNS = drizzleSymbol('Columns')
const DRIZZLE_EXTRA_BUILDER = drizzleSymbol('ExtraConfigBuilder')
const DRIZZLE_EXTRA_COLUMNS = drizzleSymbol('ExtraConfigColumns')
const DRIZZLE_ENTITY_KIND = drizzleSymbol('entityKind')

interface DrizzleColumnLike {
  readonly name: string
  readonly dataType?: string
  readonly columnType?: string
  readonly notNull?: boolean
  readonly primary?: boolean
  readonly isUnique?: boolean
}

interface DrizzleForeignKeyReference {
  readonly columns?: ReadonlyArray<{ readonly name?: string }>
  readonly foreignTable?: unknown
  readonly foreignColumns?: ReadonlyArray<{ readonly name?: string }>
}

function isDrizzleTable(value: unknown): value is Record<PropertyKey, unknown> {
  return Predicate.isObject(value) && Reflect.get(value, DRIZZLE_IS_TABLE) === true
}

function entityKindOf(value: unknown): string | undefined {
  if (!Predicate.isObject(value)) return undefined

  const own = Reflect.get(value, DRIZZLE_ENTITY_KIND)

  if (typeof own === 'string') return own

  const proto = Object.getPrototypeOf(value)
  const ctor = proto && typeof proto === 'object' ? Reflect.get(proto, 'constructor') : undefined
  const ctorKind = Predicate.isObject(ctor) || typeof ctor === 'function' ? Reflect.get(ctor, DRIZZLE_ENTITY_KIND) : undefined

  return typeof ctorKind === 'string' ? ctorKind : undefined
}

function tableDialectOf(table: object): 'sqlite' | 'pg' | 'unknown' {
  const kind = entityKindOf(table)

  if (kind?.startsWith('SQLite')) return 'sqlite'
  if (kind?.startsWith('Pg')) return 'pg'

  return 'unknown'
}

function tableNameOf(table: object): string | undefined {
  const name = Reflect.get(table, DRIZZLE_NAME)

  return typeof name === 'string' ? name : undefined
}

function tableRoleOf(
  key: string,
  name: string,
  table: object,
  declaredAuth: DeclaredAuth | undefined,
  usersTable: object | undefined
): WebTableRole | null {
  if (usersTable === table) return 'user'
  if (declaredAuth?.signInLimits?.table === table) return 'rateLimit'

  const candidates = [key, name]

  for (const candidate of candidates) {
    if (candidate === 'user' || candidate === 'users') return 'user'
    if (candidate === 'session' || candidate === 'sessions') return 'session'
    if (candidate === 'account' || candidate === 'accounts') return 'account'
    if (candidate === 'verification' || candidate === 'verifications') return 'verification'
    if (candidate === 'rateLimit' || candidate === 'rate_limit' || candidate === 'rate_limits') return 'rateLimit'
  }

  return null
}

function columnSqlName(columnKey: string, columnsRecord: Record<string, unknown>): string {
  const entry = Object.getOwnPropertyDescriptor(columnsRecord, columnKey)?.value

  if (Predicate.isObject(entry) && typeof Reflect.get(entry, 'name') === 'string') {
    return Reflect.get(entry, 'name') as string
  }

  return columnKey
}

function ownedByForTable(
  key: string,
  name: string,
  table: object,
  columnsRecord: Record<string, unknown>,
  bindings: Readonly<Record<string, unknown>> | undefined
): string | null {
  if (bindings === undefined) return null

  for (const [bindingKey, candidate] of Object.entries(bindings)) {
    if (!Predicate.isObject(candidate)) continue

    const ownedBy = Reflect.get(candidate, 'ownedBy')

    if (typeof ownedBy !== 'string' || ownedBy === '') continue

    const boundSchema = Reflect.get(candidate, 'schema')
    const boundTable = Reflect.get(candidate, 'table')
    const matchesTable =
      boundSchema === table ||
      boundTable === key ||
      boundTable === name ||
      (boundTable === undefined && !isDrizzleTable(boundSchema) && (bindingKey === key || `${bindingKey}s` === key))

    if (matchesTable) {
      return columnSqlName(ownedBy, columnsRecord)
    }
  }

  return null
}

function extractForeignKeys(
  table: object,
  extraEntries: ReadonlyArray<unknown>
): Map<string, { readonly table: string; readonly column: string }> {
  const references = new Map<string, { readonly table: string; readonly column: string }>()

  const recordReference = (ref: DrizzleForeignKeyReference | undefined): void => {
    if (!ref) return

    const cols = ref.columns
    const foreignCols = ref.foreignColumns
    const foreignTableName = ref.foreignTable ? tableNameOf(ref.foreignTable as object) : undefined

    if (!Array.isArray(cols) || !Array.isArray(foreignCols) || foreignTableName === undefined) return

    for (let index = 0; index < cols.length; index += 1) {
      const colName = cols[index]?.name
      const foreignColName = foreignCols[index]?.name

      if (typeof colName === 'string' && typeof foreignColName === 'string' && !references.has(colName)) {
        references.set(colName, { table: foreignTableName, column: foreignColName })
      }
    }
  }

  for (const sym of Object.getOwnPropertySymbols(table)) {
    const label = Symbol.keyFor(sym) ?? sym.description ?? ''

    if (!label.endsWith('InlineForeignKeys')) continue

    const inlineFks = Reflect.get(table, sym)

    if (!Array.isArray(inlineFks)) continue

    for (const fk of inlineFks) {
      if (Predicate.isObject(fk) && Predicate.isFunction(Reflect.get(fk, 'reference'))) {
        try {
          const ref = (fk as { reference(): DrizzleForeignKeyReference }).reference()
          recordReference(ref)
        } catch {
          // Ignore malformed inline FK references.
        }
      }
    }
  }

  for (const entry of extraEntries) {
    const kind = entityKindOf(entry)

    if (!kind?.endsWith('ForeignKeyBuilder') || !Predicate.isObject(entry)) continue

    const refFn = Reflect.get(entry, 'reference')

    if (Predicate.isFunction(refFn)) {
      try {
        recordReference((entry as { reference(): DrizzleForeignKeyReference }).reference())
      } catch {
        // Ignore builders that require build() context.
      }
    }
  }

  return references
}

function tablesOf(
  schemaObj: object | undefined,
  bindings: Readonly<Record<string, unknown>> | undefined,
  declaredAuth: DeclaredAuth | undefined
): ReadonlyArray<WebTableJson> {
  if (schemaObj === undefined) return []

  const usersTable = declaredAuth !== undefined ? usersTableOf(declaredAuth.session, schemaObj) : undefined
  const tables: WebTableJson[] = []

  for (const [key, candidate] of Object.entries(schemaObj)) {
    if (!isDrizzleTable(candidate)) continue

    const tableName = tableNameOf(candidate) ?? key
    const dialect = tableDialectOf(candidate)
    const rawColumns = Reflect.get(candidate, DRIZZLE_COLUMNS)
    const columnsRecord = Predicate.isObject(rawColumns) ? (rawColumns as Record<string, unknown>) : {}

    let extraEntries: ReadonlyArray<unknown> = []
    const extraBuilder = Reflect.get(candidate, DRIZZLE_EXTRA_BUILDER)
    const extraColumns = Reflect.get(candidate, DRIZZLE_EXTRA_COLUMNS)

    if (typeof extraBuilder === 'function' && Predicate.isObject(extraColumns)) {
      try {
        const built: unknown = extraBuilder(extraColumns)
        extraEntries = Array.isArray(built)
          ? built
          : Predicate.isObject(built)
            ? Object.values(built)
            : []
      } catch {
        extraEntries = []
      }
    }

    const fkRefs = extractForeignKeys(candidate, extraEntries)
    const primaryKeySet = new Set<string>()
    const singleUniqueSet = new Set<string>()
    const uniqueGroups: Array<ReadonlyArray<string>> = []
    const uniqueSignatures = new Set<string>()

    const addUniqueGroup = (cols: ReadonlyArray<string>): void => {
      if (cols.length === 0) return

      const sig = JSON.stringify(cols)

      if (uniqueSignatures.has(sig)) return

      uniqueSignatures.add(sig)
      uniqueGroups.push(cols)

      if (cols.length === 1 && cols[0] !== undefined) {
        singleUniqueSet.add(cols[0])
      }
    }

    for (const entry of Object.values(columnsRecord)) {
      if (!Predicate.isObject(entry)) continue

      const col = entry as unknown as DrizzleColumnLike

      if (typeof col.name !== 'string') continue
      if (col.primary === true) primaryKeySet.add(col.name)
      if (col.isUnique === true) addUniqueGroup([col.name])
    }

    for (const extra of extraEntries) {
      if (!Predicate.isObject(extra)) continue

      const kind = entityKindOf(extra)

      if (kind?.endsWith('PrimaryKeyBuilder')) {
        const cols = Reflect.get(extra, 'columns')

        if (Array.isArray(cols)) {
          for (const col of cols) {
            if (Predicate.isObject(col) && typeof Reflect.get(col, 'name') === 'string') {
              primaryKeySet.add(Reflect.get(col, 'name') as string)
            }
          }
        }
      } else if (kind?.endsWith('UniqueConstraintBuilder')) {
        const cols = Reflect.get(extra, 'columns')

        if (Array.isArray(cols)) {
          const names = cols
            .filter((col): col is { readonly name: string } => Predicate.isObject(col) && typeof Reflect.get(col, 'name') === 'string')
            .map((col) => col.name)

          if (names.length === cols.length) addUniqueGroup(names)
        }
      } else if (kind?.endsWith('IndexBuilder')) {
        const config = Reflect.get(extra, 'config')

        if (Predicate.isObject(config) && Reflect.get(config, 'unique') === true) {
          const cols = Reflect.get(config, 'columns')

          if (Array.isArray(cols)) {
            const names = cols
              .filter((col): col is { readonly name: string } => Predicate.isObject(col) && typeof Reflect.get(col, 'name') === 'string')
              .map((col) => col.name)

            if (names.length === cols.length) addUniqueGroup(names)
          }
        }
      }
    }

    const columns: WebTableColumnJson[] = []

    for (const entry of Object.values(columnsRecord)) {
      if (!Predicate.isObject(entry)) continue

      const col = entry as unknown as DrizzleColumnLike

      if (typeof col.name !== 'string') continue

      columns.push({
        name: col.name,
        dataType: typeof col.dataType === 'string' ? col.dataType : 'unknown',
        columnType: typeof col.columnType === 'string' ? col.columnType : 'unknown',
        required: col.notNull === true,
        primaryKey: col.primary === true || primaryKeySet.has(col.name),
        unique: col.isUnique === true || singleUniqueSet.has(col.name),
        references: fkRefs.get(col.name) ?? null,
      })
    }

    tables.push({
      key,
      name: tableName,
      dialect,
      columns,
      primaryKey: Array.from(primaryKeySet),
      unique: uniqueGroups,
      ownedBy: ownedByForTable(key, tableName, candidate, columnsRecord, bindings),
      role: tableRoleOf(key, tableName, candidate, declaredAuth, usersTable),
    })
  }

  return tables
}

function contractOf(spec: EndpointSpec): WebContractJson {
  return {
    ...(spec.summary !== undefined && { summary: spec.summary }),
    auth: spec.auth === true,
    ...(spec.query !== undefined && { query: received(spec.query) }),
    ...(spec.body !== undefined && { body: received(spec.body) }),
    ...(spec.headers !== undefined && { headers: received(spec.headers) }),
    ...(spec.success !== undefined && { success: sent(spec.success) }),
    status: spec.status ?? (spec.success === undefined ? 204 : 200),
    errors: Object.entries(spec.errors ?? {}).flatMap(([status, declared]) => {
      const schemas = Array.isArray(declared) ? declared : [declared]

      return schemas.map((schema) => ({
        status: Number(status),
        tag: schemaTag(schema),
        schema: sent(schema),
      }))
    }),
  }
}

function astParamFormat(ast: AST, seen = new Set<AST>()): ParamFormat | undefined {
  if (seen.has(ast)) return undefined
  seen.add(ast)

  if (isSuspend(ast)) return astParamFormat(ast.thunk(), seen)

  if (isString(ast) && (ast.encoding === undefined || ast.encoding.length === 0)) {
    for (const check of ast.checks ?? []) {
      const repr: unknown = Reflect.get(check.annotations ?? {}, 'representation')

      if (Predicate.isObject(repr) && Reflect.get(repr, 'id') === 'effect/schema/isUUID') {
        return 'uuid'
      }
    }

    return undefined
  }

  if (isNumber(ast)) {
    const hasStringEncoding =
      ast.encoding !== undefined &&
      ast.encoding.length === 1 &&
      ast.encoding[0] !== undefined &&
      isString(ast.encoding[0].to)

    if (!hasStringEncoding) return undefined

    for (const check of ast.checks ?? []) {
      const repr: unknown = Reflect.get(check.annotations ?? {}, 'representation')

      if (Predicate.isObject(repr) && Reflect.get(repr, 'id') === 'effect/schema/isInt') {
        return 'int'
      }
    }

    return undefined
  }

  return undefined
}

function explicitParamFormatsOf(
  ast: AST,
  allowedParams: ReadonlySet<string>,
  target: Record<string, ParamFormat>,
  seen = new Set<AST>()
): void {
  if (seen.has(ast)) return
  seen.add(ast)

  if (isSuspend(ast)) {
    explicitParamFormatsOf(ast.thunk(), allowedParams, target, seen)
    return
  }

  if (!isObjects(ast)) return

  for (const prop of ast.propertySignatures) {
    if (typeof prop.name !== 'string' || !allowedParams.has(prop.name)) continue

    const format = astParamFormat(prop.type)

    if (format !== undefined) {
      target[prop.name] = format
    } else {
      delete target[prop.name]
    }
  }
}

function paramFormatsOfRoute(row: RouteRow, declared: Declared): Readonly<Record<string, ParamFormat>> | undefined {
  if (row.bindings.length === 0) return undefined

  const formats = inferBoundParamFormats(row.bindings, declared.schema, declared.bindings)

  if (row.params !== undefined) {
    const allowedParams = new Set(row.bindings.map((binding) => binding.param))
    explicitParamFormatsOf(row.params.ast, allowedParams, formats)
  }

  return Object.keys(formats).length > 0 ? formats : undefined
}

function normalizeSessionCookies(value: string | readonly string[] | undefined): ReadonlyArray<string> {
  if (value === undefined) return []

  const raw = typeof value === 'string' ? [value] : value
  const seen = new Set<string>()
  const out: string[] = []

  for (const name of raw) {
    const trimmed = name.trim()

    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed)
      out.push(trimmed)
    }
  }

  return out
}

function isBetterAuthWildcardRoute(row: RouteRow): boolean {
  return row.routePath === '/api/auth/*' || row.fullPath === '/api/auth/*'
}

function isWildcardRoute(row: RouteRow): boolean {
  if (isBetterAuthWildcardRoute(row)) return false

  return (
    row.method === 'all' ||
    row.routePath.includes('*') ||
    row.fullPath.includes('*') ||
    row.path.includes('*')
  )
}

function routeOf(row: RouteRow, json: RouteMetadataJson, declared: Declared): WebRouteJson {
  const { signedOut, owner, stranger } = accessOf(row)
  const { input, ...columns } = json
  const sensitiveFields = row.input !== undefined ? sensitiveFieldNamesOf(row.input.schema) : []
  const paramFormats = paramFormatsOfRoute(row, declared)

  return {
    id: row.name ?? `${row.method} ${row.routePath}`,
    ...columns,
    access: { signedOut, owner, stranger },
    ...(paramFormats !== undefined && { paramFormats }),
    ...(input !== undefined &&
      row.input !== undefined && {
        input: {
          ...input,
          ...(sensitiveFields.length > 0 && { sensitiveFields }),
          schema: received(row.input.schema),
        },
      }),
    ...(row.endpoint !== undefined && { contract: contractOf(row.endpoint.spec) }),
  }
}

function queuesOf(registry: RouteRegistry, declaredQueues: ReadonlyArray<DeclaredQueue> | undefined): ReadonlyArray<WebQueueJson> {
  const byBinding = new Map<string, WebQueueJson>()

  for (const entry of registry.queues()) {
    byBinding.set(entry.binding, {
      binding: entry.binding,
      schema: sent(entry.schema),
      consumed: entry.consumed,
    })
  }

  for (const entry of declaredQueues ?? []) {
    if (byBinding.has(entry.binding)) continue

    byBinding.set(entry.binding, {
      binding: entry.binding,
      schema: sent(entry.schema),
      consumed: false,
    })
  }

  return Array.from(byBinding.values())
}

function workflowsOf(registry: RouteRegistry): ReadonlyArray<WebWorkflowJson> {
  registry.validateWorkflows()

  return registry.workflows().map(({ implemented }): WebWorkflowJson => {
    const { spec } = implemented
    const initialState = spec.states[spec.initial]

    const states = Object.entries(spec.states).map(([id, def]) => {
      if (def.kind === 'action') {
        return {
          id,
          label: def.label,
          kind: def.kind,
          data: sent(def.data),
          ...(def.mailKind !== undefined && { mailKind: def.mailKind }),
          ...(def.aiTask !== undefined && { aiTask: def.aiTask }),
          next: Array.isArray(def.next) ? [...def.next] : [def.next],
        }
      }

      if (def.kind === 'wait') {
        return {
          id,
          label: def.label,
          kind: def.kind,
          data: sent(def.data),
          ...(def.after !== undefined && {
            after: {
              duration: def.after.duration,
              durationMs: def.after.durationMs,
              to: def.after.to,
            },
          }),
          ...(def.on !== undefined && {
            on: Object.entries(def.on).map(([event, sig]) => ({
              event,
              schema: sent(sig.schema),
              to: sig.to,
            })),
          }),
        }
      }

      if (def.kind === 'starts') {
        return {
          id,
          label: def.label,
          kind: def.kind,
          data: sent(def.data),
          starts: {
            workflow: def.target.name,
            to: def.next,
          },
        }
      }

      return {
        id,
        label: def.label,
        kind: def.kind,
        data: sent(def.data),
      }
    })

    const edges = spec.rows
      .filter((row) => row.mark === 'ok')
      .flatMap((row): ReadonlyArray<WebWorkflowJson['edges'][number]> => {
        if (row.on === 'then') {
          return [{ from: row.from, to: row.to, kind: 'then', label: 'then' }]
        }

        if (row.on === 'branch') {
          return row.to.split(' or ').map((to) => ({
            from: row.from,
            to,
            kind: 'branch',
            label: to,
          }))
        }

        if (row.on === 'after') {
          const def = spec.states[row.from]
          const label = def?.kind === 'wait' && def.after !== undefined ? def.after.duration : 'after'
          return [{ from: row.from, to: row.to, kind: 'after', label }]
        }

        if (row.on.startsWith('on:')) {
          const event = row.on.slice(3)
          return [{ from: row.from, to: row.to, kind: 'on', label: event }]
        }

        if (row.on === 'starts') {
          const def = spec.states[row.from]
          const label = def?.kind === 'starts' ? def.target.name : 'starts'
          return [{ from: row.from, to: row.to, kind: 'starts', label }]
        }

        return []
      })

    return {
      id: spec.name,
      initial: spec.initial,
      input: sent(initialState.data),
      states,
      edges,
    }
  })
}

/** The application as JSON: its declarations, and its route table as it stands. */
export function webJsonOf(declared: Declared, registry: RouteRegistry): WebJson {
  const rows = registry.all()
  const { env, paths, pages, shared, flash, mail, ai, events, schema, bindings, auth, queues: declaredQueues, outbound, ssr } = declared
  const outboundHosts = outbound?.hosts !== undefined ? validateEnvHosts(outbound.hosts) : undefined
  const tables = tablesOf(schema, bindings, auth)
  const queues = queuesOf(registry, declaredQueues)
  const schedules: ReadonlyArray<WebScheduleJson> = registry.schedules().map((entry) => ({
    name: entry.name,
    cron: entry.cron,
  }))
  const workflows = workflowsOf(registry)
  const manifestEvents = events?.toJson()
  const usersTable = tables.find((table) => table.role === 'user')?.name
  const sessionCookies = normalizeSessionCookies(auth?.sessionCookie)
  const hasWildcardRoutes = rows.some(isWildcardRoute)

  return {
    format: 1,
    framework: FRAMEWORK_VERSION,
    ...(env !== undefined && {
      env: Object.entries(env.entries).map(([name, entry]): WebEnvJson => ({
        name,
        kind: entry.kind,
        optional: entry.optional,
        generated: entry.kind === 'secret' && entry.generate !== undefined,
        schema: sent(entry.schema),
        ...(entry.description !== undefined && { description: entry.description }),
        ...(entry.kind === 'secret' && entry.hosts !== undefined && { hosts: [...entry.hosts] }),
        ...(entry.kind === 'secret' && entry.allowQueryParam !== undefined && { allowQueryParam: entry.allowQueryParam }),
        ...(entry.kind === 'secret' && entry.allowBody !== undefined && { allowBody: entry.allowBody }),
      })),
    }),
    ...(paths !== undefined && { paths: { ...paths } }),
    ...(pages !== undefined && {
      pages: Object.entries(pages).map(([name, props]) => ({ name, props: sent(props) })),
    }),
    ...(shared !== undefined && { shared: sent(shared) }),
    ...(flash !== undefined && { flash: sent(flash) }),
    ...(mail !== undefined && {
      mail: {
        binding: mail.binding,
        from: mail.from,
        // What a kind takes, as it is kept or handed on as JSON.
        kinds: Object.entries(mail.kinds).map(([name, kind]) => {
          const sensitiveFields = sensitiveFieldNamesOf(kind.schema)

          return {
            name,
            input: sent(kind.schema),
            ...(sensitiveFields.length > 0 && { sensitiveFields }),
          }
        }),
      },
    }),
    ...(ai !== undefined && {
      ai: {
        binding: ai.binding,
        model: ai.model,
        ...(ai.gateway !== undefined && { gateway: ai.gateway }),
        // What a task takes and gives back, as each is kept or handed on as JSON.
        tasks: Object.entries(ai.tasks).map(([name, entry]) => {
          const inputSensitiveFields = sensitiveFieldNamesOf(entry.takes)
          const outputSensitiveFields = sensitiveFieldNamesOf(entry.gives)

          return {
            name,
            input: sent(entry.takes),
            output: sent(entry.gives),
            ...(inputSensitiveFields.length > 0 && { inputSensitiveFields }),
            ...(outputSensitiveFields.length > 0 && { outputSensitiveFields }),
          }
        }),
      },
    }),
    ...(tables.length > 0 && { tables }),
    ...(queues.length > 0 && { queues }),
    ...(schedules.length > 0 && { schedules }),
    ...(auth !== undefined && {
      auth: {
        signInPath: auth.signInPath ?? '/login',
        homePath: auth.homePath ?? '/',
        signInLimits: auth.signInLimits !== undefined,
        ...(usersTable !== undefined && { usersTable }),
        ...(sessionCookies.length > 0 && { sessionCookies }),
      },
    }),
    ...(outboundHosts !== undefined && { outbound: { hosts: outboundHosts } }),
    ...(manifestEvents !== undefined && manifestEvents.length > 0 && { events: manifestEvents }),
    ...(workflows.length > 0 && { workflows }),
    ...(hasWildcardRoutes && { hasWildcardRoutes: true }),
    ...(ssr !== undefined && { serverRendering: true as const }),
    // toJson's rows are the registry's, in its order.
    routes: registry.toJson().flatMap((json, index) => {
      const row = rows[index]

      return row === undefined ? [] : [routeOf(row, json, declared)]
    }),
  }
}

/**
 * Test seams for applications built on @popcomputer/web.
 *
 * Tests call the application's real routes with `app.request` and pass
 * `testEnv(layer)` as the request env, so the layer's services replace or add
 * to what the request runtime provides. An action is tested through its
 * route, which reads its input and loads its records; a helper Effect that
 * reads only the signed-in user runs directly under `Effect.provide`.
 *
 * @example
 * const res = await app.request('/projects', {}, testEnv(signedIn({ id: 'user-1' })))
 */
import { Clock, DateTime, Duration, Effect, Layer, Option, Predicate, Redacted, Schema as S, Scope } from 'effect'
import type { Cookie } from './effect/cookies.js'
import { TestClock } from 'effect/testing'
import { AuthUserService, type AuthUser, type DatabaseType, type DefaultAuthUser } from './effect/services.js'
import type { Registered } from './effect/register.js'
import { attachTestDatabase, attachTestLayer, readTestLayer } from './effect/test-env.js'
import { whenTestCaseEnds, whenTestEnds } from './test-case.js'
import { held, receive, sent, type CookieJar } from './cookie-jar.js'
import { hostTag, POOL_DIRECTORY, removePoolDirectory, sweepAbandonedPools } from './test-pools.js'
import type { PageName } from './effect/pages.js'
import { RENDER_MODE_HEADER, type RenderMode } from './types.js'
import type { ErrorPageProps, FlashData, PagePropsFor } from './react.js'
import { ErrorResponse, errorResponseWith, type ErrorResponseBody } from './effect/error-response.js'
import type { AiBinding } from './effect/ai.js'
import { MAIL_KIND_HEADER } from './effect/mail.js'
import type {
  PopcomputerErrorObservedEvent,
  PopcomputerForeignRecordEvent,
  PopcomputerLogObservedEvent,
  PopcomputerObserverBinding,
  PopcomputerProductEventObserved,
  PopcomputerRequestObservedEvent,
} from './effect/observer.js'
import { getAppWorkflowRegistry, type RouteRegistry } from './effect/route-registry.js'
import { workflowStepHandlerForApp } from './effect/routing.js'
import {
  isWorkflowSpec,
  workflowInstanceIdFor,
  WORKFLOWS_BINDING,
  type AnyWorkflowSpec,
  type WorkflowBinding,
  type WorkflowSpec,
  type WorkflowStartOptions,
  type WorkflowStates,
  type WorkflowStepCall,
  type WorkflowStepResult,
} from './effect/workflow.js'

export { testOAuthProvider, type TestOAuthPerson, type TestOAuthProvider, type TestOAuthProviderOptions } from './test-oauth.js'

type RegisteredBindings = Registered<'bindings', never>

/**
 * The bindings Popcomputer's host gives a hosted Worker, which an
 * application never declares in `src/env.ts`: the observer `testObserver()`
 * stands in for, and the workflow driver `testWorkflows()` gives.
 */
export interface PlatformBindings {
  readonly POPCOMPUTER_OBSERVER?: PopcomputerObserverBinding
  readonly WORKFLOWS?: WorkflowBinding
}

/**
 * The bindings a test passes to `testEnv`: any of the application's
 * registered bindings, each with its declared type, and the platform's.
 */
export type TestBindings = [RegisteredBindings] extends [never] ? object : Partial<RegisteredBindings> & PlatformBindings

/**
 * A binding a test passes that neither the application nor the platform
 * declares, such as a misspelled one, typed so that passing it is an error
 * naming the declared bindings.
 */
type UndeclaredBindings<Given> = [Exclude<keyof Given, keyof RegisteredBindings | keyof PlatformBindings>] extends [never]
  ? unknown
  : {
      // Written out rather than named, so the compiler's message shows it.
      readonly [Name in Exclude<keyof Given, keyof RegisteredBindings | keyof PlatformBindings>]: {
        readonly __error: "Not one of the application's bindings: declare it in src/env.ts, or correct its name."
        readonly declaredBindings: keyof RegisteredBindings
      }
    }

/**
 * Build a request env that adds `layer` to the request's Effect runtime.
 *
 * Services in `layer` replace the ones effectBridge provides for the request,
 * such as `AuthUserService` and `DatabaseService`, and the application's own,
 * whether `web.services(...)` gives them or a route's `.provide()` does: the
 * test's layer goes over the route's own, so a fake replaces a service
 * wherever the application gives it.
 *
 * The env has each binding passed in with the type it was given, so a test
 * reads its database as `env.DB`, and may have any of the others.
 *
 * @param bindings - Bindings the request reads from `c.env` and Effect `Config`.
 */
export function testEnv<ROut, Given extends TestBindings>(
  layer: Layer.Layer<ROut>,
  bindings?: Given & UndeclaredBindings<Given>,
  options?: TestEnvOptions
): TestBindings & Given
/**
 * Build a request env from bindings alone, and a database, for a test whose
 * requests sign in through the application, as a `testBrowser` does.
 *
 * @example
 * const env = testEnv(testBindings, { database: await freshDatabase() })
 */
export function testEnv<Given extends TestBindings>(
  bindings: Given & UndeclaredBindings<Given>,
  options?: TestEnvOptions
): TestBindings & Given
export function testEnv(
  first: Layer.Layer<never> | TestBindings,
  second?: TestBindings | TestEnvOptions,
  third: TestEnvOptions = {}
): TestBindings {
  const isLayer = (value: Layer.Layer<never> | TestBindings): value is Layer.Layer<never> => Layer.isLayer(value)
  const layered = isLayer(first)
  // SAFETY: the overloads put the bindings second after a layer, first without one.
  const bindings = (layered ? second ?? {} : first) as TestBindings
  // SAFETY: as above, the options follow the bindings.
  const options = (layered ? third : second ?? {}) as TestEnvOptions
  const env = { ...bindings }

  attachTestLayer(env, isLayer(first) ? first : Layer.empty)

  if (options.database !== undefined) attachTestDatabase(env, options.database)

  return env
}

/** What a test request uses in place of the application's own setup. */
export interface TestEnvOptions {
  /**
   * The database in place of setupWeb's `database` factory: the database
   * operations, route model binding and the Better Auth client all use it,
   * such as an in-process PGlite database migrated with `applyMigrations`.
   */
  readonly database?: DatabaseType
}

/**
 * Apply drizzle-kit's SQL migrations in `folder`, in file order, running each
 * statement through `run`: `(sql) => d1.prepare(sql).run()` for a Miniflare
 * D1 database, `(sql) => pglite.exec(sql)` for PGlite.
 *
 * @example
 * await applyMigrations('./drizzle', (sql) => client.exec(sql))
 */
export async function applyMigrations(
  folder: string,
  run: (statement: string) => Promise<unknown>
): Promise<void> {
  for (const statement of await readMigrations(folder)) await run(statement)
}

/**
 * drizzle-kit's SQL migrations in `folder`, in file order, as statements,
 * for a database that runs many at once: a fresh D1 database migrated in
 * one batch takes one round trip rather than one per statement. Resolve the
 * folder from the test module, so the tests run from any directory.
 *
 * @example
 * const statements = await readMigrations(join(import.meta.dir, '../drizzle'))
 * await d1.batch(statements.map((sql) => d1.prepare(sql)))
 */
export async function readMigrations(folder: string): Promise<ReadonlyArray<string>> {
  const { readdir, readFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const files = (await readdir(folder)).filter((name) => name.endsWith('.sql')).sort()
  const statements: string[] = []

  for (const file of files) {
    for (const statement of (await readFile(join(folder, file), 'utf8')).split('--> statement-breakpoint')) {
      if (statement.trim()) statements.push(statement)
    }
  }

  return statements
}

/** A D1 database, as `testD1` migrates it. */
export interface TestD1Database {
  prepare(query: string): unknown
  batch(statements: ReadonlyArray<unknown>): Promise<unknown>
}

/** The types of the bindings that are D1 databases. */
type D1BindingsOf<Bindings> = {
  [Name in keyof Bindings]-?: NonNullable<Bindings[Name]> extends { prepare(...args: never[]): unknown; batch(...args: never[]): unknown; exec(...args: never[]): unknown }
    ? NonNullable<Bindings[Name]>
    : never
}[keyof Bindings]

/** The application's D1 binding, by its declared type, which `testD1` hands a test: a D1 database's parts when none is registered. */
type RegisteredD1 = [D1BindingsOf<RegisteredBindings>] extends [never] ? TestD1Database : D1BindingsOf<RegisteredBindings>

export interface TestD1Options {
  /** drizzle-kit's migrations folder, applied to each database, relative to where `bun test` runs. */
  readonly migrations: string
  /** How many databases one Miniflare holds before another starts. Default 64. */
  readonly perMiniflare?: number
  /**
   * Hand a later `fresh()` the database of a test or `fuzz` case that has
   * ended, emptied and with any rows the migrations inserted restored, rather
   * than migrate another: about 10 ms where a migration of an application's 35
   * tables takes about 175. Default true. A pool whose migrations seed a
   * virtual table or more rows than fit in one restore batch never reuses a
   * database, nor does it hand out one whose schema a test changed, or that a
   * table refuses to empty: each of those is finished and another migrated. A
   * database waits for four others to end before it is handed out again, so
   * work a finished test left running still writes where no test reads.
   */
  readonly reuse?: boolean
}

/** One D1 database for the cases of a `fuzz` property to share, and how to empty it as each case starts. */
export interface TestD1Reusable {
  /** The database, newly created and migrated, typed as the application's D1 binding. */
  readonly database: RegisteredD1
  /**
   * Delete every row of every table the migrations made, those no test names
   * too, and restart their ids, AUTOINCREMENT's among them, so the next case
   * starts as a new database would. The tables, indexes and triggers stay as
   * they were. Call it as a case starts, before the case seeds, so a case that
   * throws leaves the next nothing.
   *
   * Pass prepared statements in `then`, such as the case's seed, to run them
   * in the same batch and transaction after the tables are empty and the
   * triggers are back: one round trip to `workerd` instead of two.
   *
   * It is one batch, prepared when the database was made, so it crosses to
   * the database once, and Miniflare runs a batch as one transaction: the
   * database is emptied or, where a table refuses, left as it was, and the
   * call rejects with the reason. The transaction defers the foreign keys, so
   * the tables' order does not matter, and no trigger fires during the
   * deletes, as none does for Postgres's TRUNCATE: one that refuses a delete,
   * or records one in another table, would leave rows behind. A row a
   * migration inserted is deleted with the rest.
   */
  readonly empty: (then?: ReadonlyArray<unknown>) => Promise<void>
}

/** Fresh D1 databases for tests, each in a Miniflare that `dispose()` stops. */
export interface TestD1 {
  /**
   * A migrated and empty D1 database, typed as the application's D1 binding.
   * One a test or `fuzz` case asks for is the pool's again when it ends: a
   * later `fresh()` gets it emptied, as new, unless `reuse` is off. When it
   * is, or the pool cannot reuse it, one a `fuzz` case asked for is finished
   * when the case ends, and its Miniflare stops once it has no other to hand
   * out or still in use. One asked for outside a test, or in a test while the
   * pool reuses none, is kept until `dispose()`.
   */
  fresh(): Promise<RegisteredD1>
  /**
   * A newly created and migrated D1 database for the cases of a `fuzz`
   * property to share, with the `empty()` each case calls as it starts:
   * emptying one takes a single round trip, where a database of its own takes
   * a migration. Unlike one from `fresh()`, it is kept until `dispose()`
   * wherever it was asked for, inside a case or outside one, and so is the
   * Miniflare it runs in.
   */
  reusable(): Promise<TestD1Reusable>
  /**
   * Stop every Miniflare the databases run in, once every test file is done
   * with them, and remove the databases' files, resolving once they are gone.
   * The next `fresh()` starts again, so a loop of its own may call it between
   * rounds.
   */
  dispose(): Promise<void>
}

/** The parts of Miniflare `testD1` starts databases with. */
interface MiniflareLike {
  getD1Database(name: string): Promise<TestD1Database>
  dispose(): Promise<void>
}

/** A running Miniflare, how many of its databases it has handed out, and how many of those are finished with. */
interface StartedMiniflare {
  readonly miniflare: MiniflareLike
  next: number
  finished: number
}

/** The environment variables `os.tmpdir()` reads, on every platform. */
const TEMPORARY_DIRECTORY_VARIABLES = ['TMPDIR', 'TMP', 'TEMP'] as const

/**
 * Construct a Miniflare whose temporary files live under `directory`.
 *
 * Miniflare keeps its databases in a directory it names from `os.tmpdir()`
 * when it is constructed, and its `dispose()` starts removing that directory
 * without waiting: `bun test` exits as soon as the last `afterAll` resolves,
 * which leaves the directory behind, tens of megabytes on every run.
 * Constructed here, its directory is inside one `testD1` owns, and removes,
 * waiting, on `dispose()`. The constructor is synchronous, so nothing else
 * reads the variables while they point there.
 */
function constructIn<A>(directory: string, construct: () => A): A {
  const previous = TEMPORARY_DIRECTORY_VARIABLES.map((name) => [name, process.env[name]] as const)

  for (const name of TEMPORARY_DIRECTORY_VARIABLES) process.env[name] = directory

  try {
    return construct()
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

/** The sweep this process began, once: what a killed run left can take a while to remove, so nothing waits for it. */
let sweeping: Promise<void> | undefined

/** A new directory of the pool's own, under the system's temporary directory. */
async function poolDirectory(): Promise<string> {
  const { mkdtemp } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')

  sweeping ??= sweepAbandonedPools(tmpdir()).catch(() => undefined)

  return mkdtemp(join(tmpdir(), `${POOL_DIRECTORY}${process.pid}-${await hostTag()}-`))
}

/** How long, in milliseconds, Miniflare's read waits for a reply that has not landed. */
const LATE_REPLY_MILLIS = 30_000

/** A stack frame in Miniflare's own built module, `miniflare/dist`. */
const MINIFLARE_FRAME = /[\\/]miniflare[\\/]dist[\\/]/

/** Whether the code that called the patched read is Miniflare's own: the frame after the read's. */
const calledByMiniflare = (stack: string): boolean => MINIFLARE_FRAME.test(stack.split('\n').filter((line) => line.trim().startsWith('at '))[1] ?? '')

/** Whether this process's Miniflare reads wait yet. */
let waitingForLateReplies = false

/**
 * Let Miniflare's proxy read a reply it was woken too early for.
 *
 * A call on a D1 binding from outside `workerd` blocks in `Atomics.wait` on a
 * flag a worker thread sets after posting the reply, then reads the reply with
 * `receiveMessageOnPort` and asserts it is there. With both threads preempted,
 * as on a busy machine under any runtime, one reply's notify can land after
 * the next call has armed its wait. That call wakes with no reply, the
 * assertion fails (`false == true`), and every later call on that Miniflare
 * reads the reply before its own and fails too. Waiting for the reply cures
 * it. Only Miniflare's read waits: anyone else who asks for a message is told
 * at once there is none.
 *
 * Miniflare fixed this on its 5.x line (cloudflare/workers-sdk#15552), and no
 * 4.x release has it. Remove this when the peer range leaves 4.x.
 */
async function waitForLateReplies(): Promise<void> {
  if (waitingForLateReplies) return

  waitingForLateReplies = true

  const { createRequire } = await import('node:module')
  const threads: { receiveMessageOnPort(port: unknown): unknown } = createRequire(import.meta.url)('node:worker_threads')
  const receive = threads.receiveMessageOnPort
  const pause = new Int32Array(new SharedArrayBuffer(4))

  threads.receiveMessageOnPort = (port) => {
    let received = receive(port)

    if (received !== undefined || !calledByMiniflare(new Error().stack ?? '')) return received

    for (let waited = 0; received === undefined && waited < LATE_REPLY_MILLIS; waited += 1) {
      Atomics.wait(pause, 0, 0, 1)
      received = receive(port)
    }

    return received
  }
}

async function loadMiniflare(): Promise<new (options: object) => MiniflareLike> {
  try {
    await waitForLateReplies()

    const { Miniflare } = await import('miniflare')

    return Miniflare
  } catch (cause) {
    throw new Error('testD1 runs D1 in Miniflare, in process: add it to the devDependencies, `bun add -d miniflare`.', { cause })
  }
}

/** A name as SQLite reads it, whatever characters it holds. */
const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`

/** A string literal as SQLite reads it, for pragma arguments. */
const sqlString = (value: string): string => `'${value.replaceAll("'", "''")}'`

/**
 * What `testD1` reads of a database's schema, in one batch.
 *
 * The tables to empty: every table and virtual table the migrations made,
 * which leaves out D1's own (`_cf_...`, which it lets no statement read) and
 * SQLite's (`sqlite_...`), all but `sqlite_sequence`, which holds where each
 * AUTOINCREMENT id counts from. A virtual table's shadow tables are emptied
 * through it, and it goes first, since a full-text index over another
 * table's rows reads them to remove its entries.
 *
 * The tables' own DDL says which ones hold an `ON DELETE SET NULL` or
 * `ON DELETE SET DEFAULT` foreign key, whose implicit update during a delete
 * can fire an `UPDATE` trigger. The triggers follow in the order they were
 * made, with the table each belongs to.
 */
const SCHEMA_READS = [
  String.raw`SELECT name, type, wr FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'virtual') AND name NOT LIKE '\_cf\_%' ESCAPE '\' AND (name = 'sqlite_sequence' OR name NOT LIKE 'sqlite\_%' ESCAPE '\') ORDER BY type DESC, name`,
  String.raw`SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\_cf\_%' ESCAPE '\'`,
  `SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY rowid`,
] as const

/** What Miniflare's D1 answers `SCHEMA_READS` with. */
const SchemaRead = S.Tuple([
  S.Struct({ results: S.Array(S.Struct({ name: S.String, type: S.String, wr: S.Number })) }),
  S.Struct({ results: S.Array(S.Struct({ name: S.String, sql: S.NullOr(S.String) })) }),
  S.Struct({ results: S.Array(S.Struct({ name: S.String, tbl_name: S.String, sql: S.String })) }),
])

/** What Miniflare's D1 answers a batch of `pragma_table_xinfo` calls with. */
const TableColumns = S.Array(
  S.Struct({ results: S.Array(S.Struct({ name: S.String, type: S.String, pk: S.Number, hidden: S.Number })) })
)

/** What Miniflare's D1 answers a batch of `quote(...)` seed reads with. */
const SeedTuples = S.Array(
  S.Struct({ results: S.Array(S.Struct({ tuple: S.String, nul: S.Number })) })
)

/**
 * A database's schema as one string, D1's own tables left out, so a database
 * whose schema a test changed is not handed out again as new.
 */
const SCHEMA_PRINT = String.raw`SELECT coalesce(group_concat(entry, char(10)), '') AS schema FROM (SELECT type || ' ' || name || ' ' || coalesce(sql, '') AS entry FROM sqlite_master WHERE name NOT LIKE '\_cf\_%' ESCAPE '\' ORDER BY type, name)`

/** What Miniflare's D1 answers `SCHEMA_PRINT` with, alone or first in a batch. */
const SchemaPrint = S.Struct({ results: S.Array(S.Struct({ schema: S.String })) })

/** What Miniflare's D1 answers a batch of `SELECT count(*) AS rows` with. */
const RowCounts = S.Array(S.Struct({ results: S.Array(S.Struct({ rows: S.Number })) }))

/**
 * How many databases whose test has ended wait before the longest waiting is
 * handed out again: work a test left running, which it should not, then
 * writes where no test reads, as it did when each test's database was its own.
 */
const REUSE_AFTER = 4

/** Bounds on migration-seeded rows restored in one reuse batch; larger seeds fall back to fresh migrations. */
const MAX_SEED_ROWS = 1_000
const MAX_SEED_BYTES = 256 * 1024
const SEED_CHUNK_ROWS = 50
const SEED_CHUNK_BYTES = 32 * 1024

/** Strip SQL line and block comments outside quotes and bracketed identifiers. */
function stripSqlComments(sql: string): string {
  let out = ''
  let i = 0

  while (i < sql.length) {
    const ch = sql[i] ?? ''
    const next = sql[i + 1] ?? ''

    if (ch === '-' && next === '-') {
      i += 2
      while (i < sql.length && sql[i] !== '\n') i += 1
      out += ' '
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1
      i += 2
      out += ' '
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      out += ch
      i += 1
      while (i < sql.length) {
        const cur = sql[i] ?? ''
        out += cur
        i += 1
        if (cur === quote) {
          if (sql[i] === quote) {
            out += sql[i] ?? ''
            i += 1
          } else {
            break
          }
        }
      }
      continue
    }
    if (ch === '[') {
      out += ch
      i += 1
      while (i < sql.length) {
        const cur = sql[i] ?? ''
        out += cur
        i += 1
        if (cur === ']') break
      }
      continue
    }
    out += ch
    i += 1
  }

  return out
}

/**
 * The event a SQLite `CREATE TRIGGER` fires on, parsed from its header:
 * `'unknown'` when the header is anything unexpected, so the caller drops it
 * conservatively rather than risking a trigger firing during reset.
 */
function triggerEvent(sql: string): 'delete' | 'insert' | 'update' | 'unknown' {
  const cleaned = stripSqlComments(sql)
  const tokens: string[] = []
  let i = 0

  while (i < cleaned.length && tokens.length < 12) {
    const ch = cleaned[i] ?? ''

    if (/\s/.test(ch)) {
      i += 1
      continue
    }
    if (ch === '"' || ch === '`' || ch === "'") {
      const quote = ch
      const start = i
      i += 1
      while (i < cleaned.length) {
        if (cleaned[i] === quote) {
          i += 1
          if (cleaned[i] === quote) i += 1
          else break
        } else {
          i += 1
        }
      }
      tokens.push(cleaned.slice(start, i))
      continue
    }
    if (ch === '[') {
      const start = i
      i += 1
      while (i < cleaned.length && cleaned[i] !== ']') i += 1
      if (i < cleaned.length) i += 1
      tokens.push(cleaned.slice(start, i))
      continue
    }
    if (ch === '.') {
      tokens.push('.')
      i += 1
      continue
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      const start = i
      while (i < cleaned.length && /[A-Za-z0-9_$]/.test(cleaned[i] ?? '')) i += 1
      tokens.push(cleaned.slice(start, i))
      continue
    }
    break
  }

  let k = 0
  const upper = (index: number) => tokens[index]?.toUpperCase()

  if (upper(k) !== 'CREATE') return 'unknown'
  k += 1
  if (upper(k) === 'TEMP' || upper(k) === 'TEMPORARY') k += 1
  if (upper(k) !== 'TRIGGER') return 'unknown'
  k += 1
  if (upper(k) === 'IF' && upper(k + 1) === 'NOT' && upper(k + 2) === 'EXISTS') k += 3
  // Trigger name, optionally schema-qualified (`main.trigger_name`).
  if (tokens[k] === undefined) return 'unknown'
  k += 1
  if (tokens[k] === '.') k += 2
  // Optional timing (`BEFORE`, `AFTER`, or `INSTEAD OF`).
  if (upper(k) === 'BEFORE' || upper(k) === 'AFTER') k += 1
  else if (upper(k) === 'INSTEAD' && upper(k + 1) === 'OF') k += 2

  const event = upper(k)

  if (event === 'DELETE') return 'delete'
  if (event === 'INSERT') return 'insert'
  if (event === 'UPDATE') return 'update'

  return 'unknown'
}

/** Lowercased names of tables whose foreign keys can implicitly update them during a `DELETE`. */
function tablesUpdatedOnDelete(tableDdls: ReadonlyArray<{ readonly name: string; readonly sql: string | null }>): ReadonlySet<string> {
  const updated = new Set<string>()

  for (const table of tableDdls) {
    if (table.sql !== null && /\bON\s+DELETE\s+SET\s+(?:NULL|DEFAULT)\b/i.test(stripSqlComments(table.sql))) {
      updated.add(table.name.toLowerCase())
    }
  }

  return updated
}

/** What a pool that hands out emptied databases read from the first one it migrated. */
interface Reuse {
  readonly statements: ReadonlyArray<string>
  readonly print: string
}

/**
 * The statements that empty a database (and optionally restore migration-seeded
 * rows), in the order one batch runs them. Foreign keys are checked when the
 * batch commits, by when no row is left to break one, so the tables go in any
 * order, and ON DELETE RESTRICT waits with them. Only triggers that can fire
 * during the batch are dropped and recreated (in original `rowid` order):
 * every `DELETE` trigger, any `UPDATE` trigger on a table with an
 * `ON DELETE SET NULL/DEFAULT` foreign key, any `INSERT` trigger on a seeded
 * table being restored, and any trigger whose header cannot be classified.
 */
function emptyingStatements(
  [tables, tableDdls, triggers]: typeof SchemaRead.Type,
  restore: ReadonlyArray<string> = [],
  insertedTables: ReadonlySet<string> = new Set()
): ReadonlyArray<string> {
  const updatedOnDelete = tablesUpdatedOnDelete(tableDdls.results)
  const toDrop = triggers.results.filter((trigger) => {
    const event = triggerEvent(trigger.sql)

    if (event === 'delete' || event === 'unknown') return true
    if (event === 'update') return updatedOnDelete.has(trigger.tbl_name.toLowerCase())

    return insertedTables.has(trigger.tbl_name.toLowerCase())
  })

  return [
    'PRAGMA defer_foreign_keys = on',
    ...toDrop.map((trigger) => `DROP TRIGGER ${quoted(trigger.name)}`),
    ...tables.results.map((table) => `DELETE FROM ${quoted(table.name)}`),
    ...restore,
    ...toDrop.map((trigger) => trigger.sql),
  ]
}

/**
 * Snapshot migration-seeded rows as SQL `INSERT` statements using SQLite's
 * native `quote()` so exact storage classes, blobs, rowids, and
 * `sqlite_sequence` are restored in one batch. Returns `undefined` when any
 * virtual table is seeded, any seeded text contains a NUL byte, or the seed
 * exceeds `MAX_SEED_ROWS` / `MAX_SEED_BYTES`.
 */
async function readSeedRestores(
  database: TestD1Database,
  tables: typeof SchemaRead.Type[0]['results'],
  counts: typeof RowCounts.Type
): Promise<{ readonly restore: ReadonlyArray<string>; readonly insertedTables: ReadonlySet<string> } | undefined> {
  const nonEmpty = tables.flatMap((table, index) => {
    const rows = counts[index]?.results[0]?.rows ?? 0

    return rows > 0 ? [{ ...table, rows }] : []
  })

  if (nonEmpty.length === 0) return { restore: [], insertedTables: new Set() }
  if (nonEmpty.some((table) => table.type === 'virtual')) return undefined

  const dataSeeded = nonEmpty.filter((table) => table.name !== 'sqlite_sequence')
  const seqSeeded = nonEmpty.some((table) => table.name === 'sqlite_sequence')
  const hasSequenceTable = tables.some((table) => table.name === 'sqlite_sequence')
  const totalRows = dataSeeded.reduce((sum, table) => sum + table.rows, 0)

  if (totalRows > MAX_SEED_ROWS) return undefined

  const infos = dataSeeded.length === 0
    ? []
    : S.decodeUnknownSync(TableColumns)(
        await database.batch(dataSeeded.map((table) => database.prepare(`SELECT name, type, pk, hidden FROM pragma_table_xinfo(${sqlString(table.name)})`)))
      )

  interface SeedPlan {
    readonly table: string
    readonly columns: ReadonlyArray<string>
    readonly query: string
  }

  const plans: SeedPlan[] = []

  for (const [index, table] of dataSeeded.entries()) {
    const stored = (infos[index]?.results ?? []).filter((column) => column.hidden === 0)

    if (stored.length === 0) return undefined

    const pks = stored.filter((column) => column.pk > 0)
    const hasRowidAlias = pks.length === 1 && pks[0]?.type.trim().toUpperCase() === 'INTEGER'
    const lowerNames = new Set(stored.map((column) => column.name.toLowerCase()))
    const rowidAlias = table.wr === 0 && !hasRowidAlias ? ['rowid', '_rowid_', 'oid'].find((alias) => !lowerNames.has(alias)) : undefined
    const columns = rowidAlias === undefined ? stored.map((column) => column.name) : [rowidAlias, ...stored.map((column) => column.name)]
    const tupleExpr = `'(' || ${columns.map((column) => `quote(${quoted(column)})`).join(" || ', ' || ")} || ')'`
    const nulExpr = stored.map((column) => `(typeof(${quoted(column.name)}) = 'text' AND instr(${quoted(column.name)}, char(0)) > 0)`).join(' OR ')
    const orderBy = table.wr === 0
      ? ` ORDER BY ${quoted(rowidAlias ?? pks[0]?.name ?? 'rowid')}`
      : pks.length > 0
        ? ` ORDER BY ${pks.map((column) => quoted(column.name)).join(', ')}`
        : ''

    plans.push({
      table: table.name,
      columns,
      query: `SELECT ${tupleExpr} AS tuple, CASE WHEN ${nulExpr} THEN 1 ELSE 0 END AS nul FROM ${quoted(table.name)}${orderBy}`,
    })
  }

  if (seqSeeded) {
    plans.push({
      table: 'sqlite_sequence',
      columns: ['name', 'seq'],
      query: `SELECT '(' || quote("name") || ', ' || quote("seq") || ')' AS tuple, CASE WHEN typeof("name") = 'text' AND instr("name", char(0)) > 0 THEN 1 ELSE 0 END AS nul FROM "sqlite_sequence"`,
    })
  }

  const read = S.decodeUnknownSync(SeedTuples)(await database.batch(plans.map((plan) => database.prepare(plan.query))))
  const dataInserts: string[] = []
  const seqInserts: string[] = []
  let totalBytes = 0

  for (const [index, plan] of plans.entries()) {
    const rows = read[index]?.results ?? []

    if (rows.some((row) => row.nul !== 0)) return undefined

    const prefix = `INSERT INTO ${quoted(plan.table)} (${plan.columns.map(quoted).join(', ')}) VALUES `
    const target = plan.table === 'sqlite_sequence' ? seqInserts : dataInserts
    let chunk: string[] = []
    let chunkBytes = prefix.length

    const flush = () => {
      if (chunk.length === 0) return
      const stmt = `${prefix}${chunk.join(', ')}`
      totalBytes += stmt.length
      target.push(stmt)
      chunk = []
      chunkBytes = prefix.length
    }

    for (const row of rows) {
      const added = row.tuple.length + (chunk.length > 0 ? 2 : 0)

      if (chunk.length > 0 && (chunk.length >= SEED_CHUNK_ROWS || chunkBytes + added > SEED_CHUNK_BYTES)) flush()
      chunk.push(row.tuple)
      chunkBytes += added
      if (totalBytes + chunkBytes > MAX_SEED_BYTES) return undefined
    }
    flush()
    if (totalBytes > MAX_SEED_BYTES) return undefined
  }

  const restore = [
    ...dataInserts,
    // Inserting into AUTOINCREMENT seeded tables updates sqlite_sequence; reset it after data inserts so it matches migrations exactly.
    ...(hasSequenceTable && dataInserts.length > 0 ? ['DELETE FROM "sqlite_sequence"'] : []),
    ...seqInserts,
  ]

  return {
    restore,
    insertedTables: new Set(dataSeeded.map((table) => table.name.toLowerCase())),
  }
}

/**
 * Fresh, migrated Cloudflare D1 databases for tests, on Miniflare's real D1
 * in process. Starting Miniflare takes a moment, so one holds many databases,
 * and another starts when they run out. Stop them once, after every test file,
 * from a file `bunfig.toml`'s `[test] preload` names: a Miniflare left running
 * keeps its `workerd` process alive after `bun test` exits. In a `fuzz`
 * property that takes a database per case, each Miniflare stops once it has
 * handed out all its databases and their cases have ended, so a run holds one
 * at a time; the last stops at `dispose()`. A property whose cases share one
 * database takes it from `reusable()` and empties it as each case starts,
 * which costs a case one round trip where a database of its own costs a
 * migration. The first database removes what a killed run left.
 *
 * @example
 * // src/test-support.ts
 * export const databases = testD1({ migrations: './drizzle' })
 * export const freshEnv = async () => testEnv({ ...testBindings, DB: await databases.fresh() })
 *
 * // test/preload.ts
 * afterAll(() => databases.dispose())
 *
 * @example
 * // One database for every case of a fuzz property, emptied as each starts.
 * const { database, empty } = await databases.reusable()
 *
 * test('any request keeps the rules', () => fuzz(requests, async (sent) => {
 *   await empty()
 *   // Seed `database`, then send the request with testEnv({ ...testBindings, DB: database }).
 * }), fuzzTimeout)
 */
export function testD1(options: TestD1Options): TestD1 {
  const names = Array.from({ length: options.perMiniflare ?? 64 }, (_, index) => `TEST_D1_${index}`)
  // What the pool holds: each Miniflare it started and has not stopped, each
  // stop under way, and each fresh() or reusable() under way, all of which
  // dispose() waits for, so nothing the pool started outlives it.
  const started = new Set<StartedMiniflare>()
  const stopping = new Set<Promise<void>>()
  const starting = new Set<Promise<unknown>>()
  let current: StartedMiniflare | undefined
  let disposing: Promise<void> | undefined
  // Read once, and again after a dispose() or a failure: a memo that failed is not kept.
  let miniflare: Promise<new (options: object) => MiniflareLike> | undefined
  let statements: Promise<ReadonlyArray<string>> | undefined
  let directory: Promise<string> | undefined
  const kept = <A>(memo: Promise<A>, forget: () => void): Promise<A> => {
    memo.catch(forget)

    return memo
  }

  /** Stop a Miniflare, which dispose() waits for until it has. */
  const stop = (running: StartedMiniflare): Promise<void> => {
    started.delete(running)

    const stopped = running.miniflare.dispose()
    const tracked = stopped.finally(() => {
      stopping.delete(tracked)
    })

    stopping.add(tracked)

    return tracked
  }

  /** One of a Miniflare's databases is finished with: stop it once they all are, unless `dispose()` already has. */
  const finish = async (running: StartedMiniflare): Promise<void> => {
    running.finished += 1

    if (running.finished === names.length && started.has(running)) await stop(running)
  }

  // Whether the pool hands out emptied databases, read from the first one it
  // migrated, and those whose test or case has ended, the longest ended first.
  let reuse: Promise<Reuse | undefined> | undefined
  const spares: Array<{ readonly database: TestD1Database; readonly running: StartedMiniflare }> = []
  // Each spare's emptying batch, prepared the first time it is handed out
  // again, since each prepare crosses to workerd.
  const emptiers = new WeakMap<TestD1Database, ReadonlyArray<unknown>>()

  /**
   * Whether a newly migrated database can stand for the next: unless `reuse`
   * is off, or the migrations seeded a virtual table or more rows than fit in
   * one restore batch, the statements to empty (and restore any seeded rows
   * of) it, and its schema to compare with.
   */
  const readReuse = async (database: TestD1Database): Promise<Reuse | undefined> => {
    if (options.reuse === false) return undefined

    const [tables, tableDdls, triggers, printed] = S.decodeUnknownSync(S.Tuple([S.Unknown, S.Unknown, S.Unknown, SchemaPrint]))(
      await database.batch([...SCHEMA_READS, SCHEMA_PRINT].map((sql) => database.prepare(sql))),
    )
    const schema = S.decodeUnknownSync(SchemaRead)([tables, tableDdls, triggers])
    const emptiable = schema[0].results.map((table) => table.name)
    const counts = emptiable.length === 0
      ? []
      : S.decodeUnknownSync(RowCounts)(await database.batch(emptiable.map((table) => database.prepare(`SELECT count(*) AS rows FROM ${quoted(table)}`))))
    const seeded = await readSeedRestores(database, schema[0].results, counts)

    if (seeded === undefined) return undefined

    return {
      statements: emptyingStatements(schema, seeded.restore, seeded.insertedTables),
      print: printed.results[0]?.schema ?? '',
    }
  }

  /** Empty a spare (restoring any migration-seeded rows), and whether it now stands for a new one: false when its schema changed, or a table refused. */
  const emptied = async (database: TestD1Database, reusing: Reuse): Promise<boolean> => {
    try {
      let batch = emptiers.get(database)

      if (batch === undefined) {
        batch = [SCHEMA_PRINT, ...reusing.statements].map((sql) => database.prepare(sql))
        emptiers.set(database, batch)
      }

      const [printed] = S.decodeUnknownSync(S.NonEmptyArray(S.Unknown))(await database.batch(batch))

      return S.decodeUnknownSync(SchemaPrint)(printed).results[0]?.schema === reusing.print
    } catch {
      return false
    }
  }

  /** A test or case that took a database has ended: keep it for a later `fresh()`, or finish it. */
  const release = async (running: StartedMiniflare, database: TestD1Database | undefined): Promise<void> => {
    if (database !== undefined && started.has(running) && (await reuse) !== undefined) {
      spares.push({ database, running })

      return
    }

    await finish(running)
  }

  /** Have a database released when the case or test that took it ends: a `fuzz` case's, or, where the pool reuses databases, a `bun test` test's. */
  const releaseWhenDone = async (running: StartedMiniflare, database: TestD1Database): Promise<void> => {
    const end = () => release(running, database)

    if (!whenTestCaseEnds(end) && (await reuse) !== undefined) await whenTestEnds(end)
  }

  /**
   * Take one of a Miniflare's databases and migrate it. One a case asked for
   * is finished when the case ends, unless it is `shared`: that one is never
   * finished, wherever it was asked for, so its Miniflare cannot stop under
   * the cases still to use it.
   */
  const open = async (shared: boolean): Promise<TestD1Database> => {
    const Miniflare = await (miniflare ??= kept(loadMiniflare(), () => {
      miniflare = undefined
    }))
    const files = await (directory ??= kept(poolDirectory(), () => {
      directory = undefined
    }))

    // From here to the next await nothing else runs, so each call takes its own database.
    if (current === undefined || current.next >= names.length) {
      current = {
        miniflare: constructIn(files, () => new Miniflare({ modules: true, script: 'export default {}', d1Databases: names })),
        next: 0,
        finished: 0,
      }
      started.add(current)
    }

    const running = current
    const name = names[running.next] ?? names[0] ?? 'TEST_D1_0'
    running.next += 1

    // Asked for in a case, which may end before the database is ready: that
    // end finishes it, as one never handed out.
    let ready: TestD1Database | undefined
    const inCase = !shared && whenTestCaseEnds(() => release(running, ready))

    const database = await running.miniflare.getD1Database(name)
    const migrations = await (statements ??= kept(readMigrations(options.migrations), () => {
      statements = undefined
    }))

    if (migrations.length > 0) await database.batch(migrations.map((sql) => database.prepare(sql)))
    if (shared) return database

    // Read from the first database migrated, before any test writes to it; a
    // read that fails reuses none.
    if ((await (reuse ??= readReuse(database).catch(() => undefined))) !== undefined && !inCase) {
      await whenTestEnds(() => release(running, database))
    }
    ready = database

    return database
  }

  /** The longest waiting spare, emptied, once more than `REUSE_AFTER` wait; one that cannot stand for a new database is finished. */
  const spare = async (): Promise<TestD1Database | undefined> => {
    const reusing = await reuse

    while (reusing !== undefined && spares.length > REUSE_AFTER) {
      const waiting = spares.shift()

      if (waiting === undefined) break
      if (await emptied(waiting.database, reusing)) {
        await releaseWhenDone(waiting.running, waiting.database)

        return waiting.database
      }

      await finish(waiting.running)
    }

    return undefined
  }

  /** Begin what `dispose()` waits for. One asked for while the pool stops starts once it has stopped. */
  const begin = <A>(start: () => Promise<A>): Promise<A> => {
    const opening = (disposing ?? Promise.resolve()).then(start)
    const tracked = opening.then(() => undefined, () => undefined).then(() => {
      starting.delete(tracked)
    })

    starting.add(tracked)

    return opening
  }

  // SAFETY: Miniflare's D1 is Cloudflare's, which the application's D1 binding declares.
  const asBinding = (database: TestD1Database): RegisteredD1 => database as RegisteredD1

  return {
    fresh() {
      return begin(async () => asBinding((await spare()) ?? await open(false)))
    },
    reusable() {
      return begin(async () => {
        const database = await open(true)
        const schema = S.decodeUnknownSync(SchemaRead)(await database.batch(SCHEMA_READS.map((sql) => database.prepare(sql))))
        // Prepared here, once: each prepare crosses to workerd, and a batch of them crosses once.
        const emptying = emptyingStatements(schema).map((sql) => database.prepare(sql))

        return {
          database: asBinding(database),
          empty: async (then = []) => {
            try {
              await database.batch(then.length === 0 ? emptying : [...emptying, ...then])
            } catch (cause) {
              throw new Error(`testD1's empty() left the database as it was: ${cause instanceof Error ? cause.message : String(cause)}. Where a table cannot be emptied, give each case a database of its own with fresh().`, { cause })
            }
          },
        }
      })
    },
    dispose() {
      // oxlint-disable-next-line effecttsgo/async-function -- The pool stops Miniflare and removes files, outside any Effect, for a test's afterAll.
      disposing ??= (async () => {
        // What fresh() or reusable() is starting finishes first, so this stops it too.
        await Promise.all(starting)

        const files = directory

        current = undefined
        directory = undefined
        statements = undefined
        // The next pool reads its migrations again, so it decides again too.
        reuse = undefined
        spares.length = 0
        await Promise.all([...started].map(stop))

        while (stopping.size > 0) await Promise.allSettled(stopping)

        const path = await files?.catch(() => undefined)

        if (path !== undefined) await removePoolDirectory(path)
      })().finally(() => {
        disposing = undefined
      })

      return disposing
    },
  }
}

/** Whether the default test session fits the application's AuthUser session. */
type DefaultSessionFits = DefaultAuthUser['session'] extends AuthUser['session'] ? true : false

/** The values `signedIn` gives user fields that the input leaves out. */
interface UserDefaults {
  readonly email: string
  readonly name: string
  readonly emailVerified: false
  readonly image: null
  readonly createdAt: Date
  readonly updatedAt: Date
}

type User = AuthUser['user']

/** User fields whose default value fits the application's user type. */
type DefaultedField = {
  [K in keyof User]: K extends keyof UserDefaults
    ? UserDefaults[K] extends User[K] ? K : never
    : never
}[keyof User]

/**
 * A complete `AuthUser`, or the user fields to set on a default test user:
 * `id` and every field without a fitting default, such as the required fields
 * an application adds in setupWeb's `auth.session`. The default session
 * follows Better Auth's; when the application's session does not fit it, pass
 * a complete `AuthUser`.
 */
export type SignedInUser =
  | AuthUser
  | (DefaultSessionFits extends true
      ? Partial<Pick<User, DefaultedField>> & Omit<User, DefaultedField | 'id'> & { readonly id: string }
      : never)

/**
 * A layer that signs the request in as `user`.
 *
 * Unspecified user fields get fixed defaults, and the session expires an hour
 * after the current Effect clock time. It gives only the signed-in user: an
 * action is tested through its route, with the layer in `testEnv`.
 *
 * @example
 * await app.request('/dashboard', {}, testEnv(signedIn({ id: 'user-1', name: 'Ada' }), testBindings))
 * const auth = yield* authorize().pipe(Effect.provide(signedIn({ id: 'user-1' })))
 */
export function signedIn(user: SignedInUser): Layer.Layer<AuthUserService> {
  return Layer.effect(
    AuthUserService,
    Effect.map(DateTime.now, (now) =>
      toAuthUser(user, DateTime.toDateUtc(DateTime.add(now, { hours: 1 })))
    )
  )
}

function toAuthUser(input: SignedInUser, expiresAt: Date): AuthUser {
  if ('session' in input && 'user' in input) return input

  // The user fields given; `never` when the application's session rules out
  // partial input (see SignedInUser).
  const fields: Partial<User> & { readonly id: string } = input

  const defaults: UserDefaults = {
    email: 'test@example.com',
    name: 'Test User',
    emailVerified: false,
    image: null,
    // oxlint-disable-next-line effecttsgo/global-date -- Fixed native Date fixture for the Better Auth user contract; it does not read the clock.
    createdAt: new Date(0),
    // oxlint-disable-next-line effecttsgo/global-date -- Fixed native Date fixture for the Better Auth user contract; it does not read the clock.
    updatedAt: new Date(0),
  }
  const user = { ...defaults, ...fields }

  const session = {
    id: 'test-session',
    userId: user.id,
    expiresAt,
    token: Redacted.make('test-token'),
    // oxlint-disable-next-line effecttsgo/global-date -- Fixed native Date fixture for the Better Auth session contract; it does not read the clock.
    createdAt: new Date(0),
    // oxlint-disable-next-line effecttsgo/global-date -- Fixed native Date fixture for the Better Auth session contract; it does not read the clock.
    updatedAt: new Date(0),
  }

  return {
    // SAFETY: SignedInUser requires every user field except those whose
    // UserDefaults value fits the application's user type.
    user: user as User,
    // SAFETY: SignedInUser admits partial input only when DefaultSessionFits,
    // i.e. when this Better Auth-shaped session is an AuthUser['session'].
    session: session as unknown as AuthUser['session'],
  }
}

/** The error page an Inertia request rendered, as a test reads it. */
export interface TestErrorPage {
  readonly component: string
  readonly props: Omit<PagePropsFor<ErrorPageProps>, 'errors'> & { readonly errors: TestFieldErrors }
}

/**
 * Read the error page an Inertia request rendered, typed as the error page
 * component receives it. Rejects when the response is not the error page.
 *
 * @example
 * const page = await readErrorPage(await app.request('/book/ada?tz=Mars/Olympus', { headers: { 'X-Inertia': 'true' } }))
 * expect(page.props.errors.tz).toBe('Unknown time zone')
 */
/** Why a response is not an Inertia page, as a test that expected one needs to know. */
function notAPage(response: Response): string {
  if (response.status === 409 && response.headers.has('X-Inertia-Location')) {
    return "Inertia answered 409 because the request's X-Inertia-Version is not the app's version: send setupWeb's version, or no X-Inertia-Version."
  }

  return 'Request pages with the X-Inertia: true header.'
}

export async function readErrorPage(response: Response): Promise<TestErrorPage> {
  if (response.headers.get('X-Inertia') !== 'true') {
    throw new Error(`Expected the error page, but the response is ${response.status}. ${notAPage(response)}`)
  }

  const page: unknown = await response.json()
  const props: unknown = page instanceof Object ? Reflect.get(page, 'props') : undefined

  if (!(props instanceof Object) || typeof Reflect.get(props, 'status') !== 'number') {
    const rendered: unknown = page instanceof Object ? Reflect.get(page, 'component') : undefined
    throw new Error(`Expected the error page, but the response rendered '${String(rendered)}' (${response.status}).`)
  }

  // SAFETY: the boundary renders the error page with ErrorPageProps, the
  // shared props and errors; the status it carries identifies it.
  return page as TestErrorPage
}

/**
 * Read the error a JSON client received: the envelope every failure answers
 * with, typed. Rejects when the response is a success or not that envelope.
 *
 * @example
 * const res = await app.request('/api/check-in', { method: 'POST', headers: { Accept: 'application/json' } }, env)
 * const error = await readError(res)
 * expect(error.errors).toEqual({ code: 'This field is required' })
 */
export async function readError(response: Response): Promise<TestErrorResponse>
export async function readError<A, I>(
  response: Response,
  body: S.Codec<A, I, never, never>
): Promise<TestErrorResponse & { readonly body: A }>
export async function readError(
  response: Response,
  body?: S.Codec<unknown, unknown, never, never>
): Promise<TestErrorResponse> {
  const contentType = response.headers.get('Content-Type') ?? ''

  if (response.status < 400 || !contentType.includes('application/json')) {
    throw new Error(
      `Expected a JSON error, but the response is ${response.status} ${contentType}. ` +
        'A request that asks for no HTML, or sends Accept: application/json, gets the JSON envelope.'
    )
  }

  const json: unknown = await response.json()

  const envelope = await Effect.runPromise(
    S.decodeUnknownEffect(body === undefined ? ErrorResponse : errorResponseWith(body))(json).pipe(
      Effect.mapError((issue) => new Error(`The JSON error (${response.status}) does not match the envelope: ${issue.message}`))
    )
  )

  return { ...envelope, errors: envelope.errors ?? {} }
}

/**
 * The value a response set for a declared cookie: none when it set none or
 * cleared it, or the value decoded through the cookie's schema.
 *
 * @example
 * const cart = await readCookie(res, cartCookie)
 * expect(Option.getOrNull(cart)).toEqual({ id: 'cart-1' })
 */
export function readCookie<A>(response: Response, declared: Cookie<A>): Option.Option<A> {
  const prefix = `${declared.name}=`
  const written = response.headers.getSetCookie().filter((header) => header.startsWith(prefix)).pop()

  if (written === undefined || /;\s*Max-Age=0\b/i.test(written)) return Option.none()

  return declared.parse(decodeURIComponent(written.slice(prefix.length).split(';', 1)[0]))
}

/** The JSON error a test reads: the envelope, with `errors` empty when no field failed. */
export type TestErrorResponse = ErrorResponseBody & { readonly errors: Readonly<Record<string, string>> }

/**
 * Read a JSON response through the schema the action answered with
 * (`json(Schema, value)`), decoded from its JSON form. Rejects when the
 * response is not JSON or does not match the schema.
 *
 * @example
 * const flags = await readJson(res, FlagsResponse)
 * expect(flags.flags[0].enabled).toBe(true)
 */
export async function readJson<A, I>(response: Response, schema: S.Codec<A, I, never, never>): Promise<A> {
  const contentType = response.headers.get('Content-Type') ?? ''

  if (!contentType.includes('application/json')) {
    throw new Error(`Expected JSON, but the response is ${response.status} ${contentType}.`)
  }

  const body: unknown = await response.json()

  return Effect.runPromise(
    S.decodeUnknownEffect(S.toCodecJson(schema))(body).pipe(
      Effect.mapError((issue) => new Error(`The JSON response (${response.status}) does not match its schema: ${issue.message}`))
    )
  )
}

/** An application a test sends requests to: the Hono app setupWeb configured. */
export interface TestApp {
  request(input: string, init?: RequestInit, env?: TestBindings): Response | Promise<Response>
}

/**
 * A browser for a test: it keeps the cookies responses set, drops the ones
 * they clear, and sends each to the paths it covers, so a session, a cart
 * cookie and flash carry across requests as they do for a visitor. Each
 * browser sends its own client address (`CF-Connecting-IP` and
 * `X-Forwarded-For`), so rate limits per client, such as Better Auth's on
 * signing in, count each browser apart.
 *
 * @example
 * const browser = testBrowser(app, testEnv(layer, testBindings))
 * await browser.request('/r/acme/cart', { method: 'POST', body })
 * const cart = await readPage(await browser.request('/r/acme/cart', { headers: { 'X-Inertia': 'true' } }), 'Cart/Show')
 */
export interface TestBrowser {
  /** Request a path, sending the cookies the browser holds for it, and keep the ones the response sets. */
  request(path: string, init?: RequestInit): Promise<Response>
  /**
   * Follow a redirect as the browser would after a form: request its
   * `Location` as an Inertia visit with the browser's cookies, and the ones
   * the redirect set, so the next page receives its `flash` values and a
   * failed form's `errors`. The redirect may be one the browser received, or
   * one a test requested another way, such as with `app.request`.
   */
  follow(response: Response, init?: RequestInit): Promise<Response>
  /**
   * Send a `Request` as the browser would, with its cookies: so the browser
   * is the `fetch` that `call(endpoint, input, browser)` sends with.
   */
  fetch(request: Request): Promise<Response>
  /** The cookies the browser holds, by name. */
  readonly cookies: ReadonlyMap<string, string>
  /** Give the browser a cookie, as another browser's or one a test makes up. */
  setCookie(name: string, value: string, path?: string): void
  /** Drop the cookie of this name at this path, as the browser does once it expires. */
  clearCookie(name: string, path?: string): void
}

/** How many browsers tests have made, each a client at its own address. */
let browsers = 0

export function testBrowser(app: TestApp, env?: TestBindings): TestBrowser {
  // The browser's cookies, as RFC 6265 keeps them, and when it reads them: a
  // browser expires cookies by its wall clock, outside Effect's clock.
  let jar: CookieJar = []
  // oxlint-disable-next-line effecttsgo/global-date -- A browser expires cookies by its wall clock, outside Effect's clock.
  const now = () => Date.now()
  // Each browser is its own client, at its own address, as Cloudflare and
  // a proxy report it, so per-client rate limits treat browsers apart.
  browsers += 1
  const address = `198.18.${Math.floor(browsers / 250) % 250}.${(browsers % 250) + 1}`

  /** Keep the cookies a response to a request at `url` set. */
  const keep = (response: Response, url: URL): Response => {
    jar = receive(jar, response.headers.getSetCookie(), url.pathname, now())

    return response
  }

  // The page the browser shows, which a form posted from it names as its Referer.
  let page: string | undefined
  // The requests that answered with the responses this browser received:
  // a 307 or 308 repeats one, and a relative Location resolves against it.
  const requests = new WeakMap<Response, { readonly url: URL; readonly init: RequestInit }>()

  const request = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers)
    const url = new URL(path, 'http://localhost')
    const cookies = sent(jar, url.pathname, now()).map((cookie) => `${cookie.name}=${cookie.value}`)
    const given = headers.get('Cookie')
    const method = (init.method ?? 'GET').toUpperCase()

    if (cookies.length > 0) headers.set('Cookie', [given, ...cookies].filter(Boolean).join('; '))
    if (!headers.has('CF-Connecting-IP')) headers.set('CF-Connecting-IP', address)
    if (!headers.has('X-Forwarded-For')) headers.set('X-Forwarded-For', address)
    if (page !== undefined && !headers.has('Referer')) headers.set('Referer', page)
    // A browser names the page's origin on every request that may change
    // something, a same-origin form's included.
    if (!['GET', 'HEAD'].includes(method) && !headers.has('Origin')) headers.set('Origin', new URL(page ?? url.href).origin)

    const response = keep(await app.request(path, { ...init, headers }, env), url)
    requests.set(response, { url, init })

    if (method === 'GET' && response.status < 300) page = url.href

    return response
  }

  return {
    request,
    fetch: async (sent) => {
      const url = new URL(sent.url)
      const method = sent.method.toUpperCase()
      const body = method === 'GET' || method === 'HEAD' ? undefined : await sent.text()

      return request(`${url.pathname}${url.search}`, { method, headers: sent.headers, body })
    },
    follow: async (response, init = {}) => {
      const location = response.headers.get('Location')

      if (location === null || response.status < 300 || response.status >= 400) {
        throw new Error(`Expected a redirect, but the response is ${response.status} without a Location.`)
      }

      const origin = requests.get(response)
      const from = origin?.url ?? new URL(page ?? '/', 'http://localhost')

      // A redirect requested another way hands its cookies to this browser first.
      if (origin === undefined) keep(response, from)

      // A 307 or 308 repeats the request, its method and body; any other
      // redirect is followed with a GET.
      const repeats = response.status === 307 || response.status === 308

      if (repeats && origin === undefined && init.method === undefined) {
        throw new Error(`A ${response.status} repeats the request it answers, which this browser did not send: pass its method and body to follow.`)
      }

      const repeated: RequestInit = repeats && origin !== undefined ? origin.init : {}
      const headers = new Headers(init.headers ?? repeated.headers)
      if (!headers.has('X-Inertia')) headers.set('X-Inertia', 'true')

      // A relative Location resolves against the URL it answered, as a browser's does.
      const target = new URL(location, from)

      return request(`${target.pathname}${target.search}`, { ...repeated, ...init, headers })
    },
    // The cookies it holds that have not expired, by name.
    get cookies() {
      return new Map(held(jar, now()).map((cookie) => [cookie.name, cookie.value]))
    },
    setCookie: (name, value, path = '/') => {
      jar = receive(jar, [`${name}=${value}; Path=${path}`], path, now())
    },
    clearCookie: (name, path = '/') => {
      jar = receive(jar, [`${name}=; Path=${path}; Max-Age=0`], path, now())
    },
  }
}

/**
 * A page's field errors as a test reads them: a field's message, or an error
 * bag's messages by field, so `expect(page.props.errors.name).toBe('...')`
 * type-checks.
 */
export type TestFieldErrors = Readonly<Record<string, string | Readonly<Record<string, string>>>>

/** A page an Inertia request rendered, as a test reads it. */
export interface TestPage<Component extends string> {
  readonly component: Component
  /** The page's props as the browser receives them, with shared props and `errors`. */
  readonly props: Omit<PagePropsFor<Component>, 'errors'> & { readonly errors: TestFieldErrors }
  readonly url: string
  /** The values flashed to this page, as setupWeb's `flash` declares them. */
  readonly flash: FlashData
}

/**
 * Read the page an Inertia request rendered, typed by the page registry.
 * Rejects, failing the test, when the response is not that page.
 *
 * @example
 * const res = await app.request('/projects/p1', { headers: { 'X-Inertia': 'true' } }, testEnv(signedIn({ id: 'user-1' })))
 * const page = await readPage(res, 'Projects/Show')
 * expect(page.props.project.name).toBe('Apollo')
 */
export async function readPage<Component extends PageName>(
  response: Response,
  component: Component
): Promise<TestPage<Component>> {
  if (response.headers.get('X-Inertia') !== 'true') {
    const location = response.headers.get('Location')

    throw new Error(
      `Expected the '${component}' page, but the response is ${response.status}` +
        (location ? ` to ${location}` : ` ${response.headers.get('Content-Type') ?? ''}`) +
        `. ${notAPage(response)}`
    )
  }

  const page: unknown = await response.json()
  const rendered = page instanceof Object ? Object.getOwnPropertyDescriptor(page, 'component')?.value : undefined

  if (rendered !== component) {
    // The error page's props say why, such as a binding a service could not read.
    const props: unknown = page instanceof Object ? Reflect.get(page, 'props') : undefined
    const message: unknown = props instanceof Object ? Reflect.get(props, 'message') : undefined

    throw new Error(
      `Expected the '${component}' page, but the response rendered '${String(rendered)}' (${response.status})` +
        (typeof message === 'string' ? `: ${message}` : '.')
    )
  }

  // SAFETY: the page is the registered component, whose props render encoded
  // through its schema, which PagePropsFor mirrors.
  return page as TestPage<Component>
}

/** A first load's HTML document, as `readDocument` reads it. */
export interface TestDocument {
  /** How it was drawn: `server`, `client` (the browser draws it) or `fallback` (drawing it on the server failed). */
  readonly mode: RenderMode
  /** The page object it carries, which the browser reads. */
  readonly component: string
  /** What the server drew inside the root element; empty when the browser draws it. */
  readonly html: string
  /** The document's text, without tags: what a crawler that runs no JavaScript reads. */
  readonly text: string
  /** The whole document. */
  readonly document: string
}

/**
 * Read a first load's HTML document: a request without the X-Inertia
 * header, as a crawler or a new tab sends. With setupWeb's `ssr`, a page
 * guests reach is drawn on the server, so `html` and `text` hold the page;
 * a page only signed-in visitors reach is drawn in the browser (`client`).
 * Without `ssr`, every document reads `client`.
 *
 * @example
 * ```ts
 * const page = await readDocument(await app.request('/pricing', {}, env))
 * expect(page.mode).toBe('server')
 * expect(page.text).toContain('Pricing')
 * ```
 */
export async function readDocument(response: Response): Promise<TestDocument> {
  const document = await response.text()
  const pageJson = /<script data-page="[^"]*" type="application\/json">([\s\S]*?)<\/script>/.exec(document)?.[1]

  if (pageJson === undefined) {
    const location = response.headers.get('Location')

    throw new Error(
      `Expected a page's HTML document, but the response is ${response.status}` +
        (location ? ` to ${location}` : ` ${response.headers.get('Content-Type') ?? ''}`) +
        '. Request the document without the X-Inertia header.'
    )
  }

  const page: unknown = JSON.parse(pageJson)
  const component: unknown = page instanceof Object ? Reflect.get(page, 'component') : undefined
  const header = response.headers.get(RENDER_MODE_HEADER)
  const mode: RenderMode = header === 'server' || header === 'fallback' ? header : 'client'
  const html = /<div id="[^"]*" data-server-rendered="true">([\s\S]*)<\/div>\s*(?:<script|<\/body>)/.exec(document)?.[1] ?? ''
  const body = document.slice(document.indexOf('</script>', document.indexOf('data-page=')) + '</script>'.length)
  const text = body
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  return { mode, component: String(component), html, text, document }
}

/** The real time `settle` waits with no sleep starting or ending before it moves the clock. */
const SETTLE_QUIET_MILLIS = 50

/** One clock a test moves, which every request the test makes reads. */
export interface TestTime {
  /** The clock, for `testEnv`: `testEnv(Layer.merge(signedIn(user), time.layer))`. */
  readonly layer: Layer.Layer<never>
  /** The clock's current time. */
  now(): Date
  /** Move the clock to a time. */
  set(time: Date | number): Promise<void>
  /** Move the clock forward, as `advance('7 days')` or `advance(Duration.hours(2))`. */
  advance(duration: Duration.Input): Promise<void>
  /**
   * Run `work` that waits on the clock, such as a request whose retries wait
   * on `Schedule.exponential`, to the end: each time it waits, move the clock
   * to the end of the earliest pending sleep, so the waits take exactly their
   * durations. Work is taken to wait on the clock once no sleep has started or
   * ended for 50 milliseconds, so a read that takes less finishes before the
   * clock moves; a slower one sees it move. Two settles at once move it once.
   * Rejects after `maxTurns` turns of the event loop without settling
   * (default 10,000).
   */
  settle<A>(work: A | PromiseLike<A>, maxTurns?: number): Promise<A>
}

/**
 * A clock for testing time-dependent rules, such as an invitation that
 * expires: requests given its layer read `Clock` (and `DateTime.now`) from
 * it, and the test moves it between requests. It starts at `start`, by
 * default 2026-01-01T00:00:00Z. An `Effect.sleep` in a request waits until
 * the test advances the clock past it. Bun shares a module created at the top
 * of a support file between test files: set the clock back in `beforeEach`.
 *
 * @example
 * const time = await testClock(new Date('2026-03-01T09:00:00Z'))
 * const env = testEnv(Layer.merge(signedIn({ id: 'user-1' }), time.layer))
 *
 * await time.advance('8 days')
 * const res = await app.request('/invites/abc', {}, env)
 */
const testTimeByLayer = new WeakMap<object, TestTime>()
const testTimeByClock = new WeakMap<object, TestTime>()

export async function testClock(start: Date | number = Date.UTC(2026, 0, 1)): Promise<TestTime> {
  // The clock lives as long as the test process: tests share it across requests.
  const scope = Effect.runSync(Scope.make())
  const clock = await Effect.runPromise(TestClock.make().pipe(Scope.provide(scope)))
  const set = (time: Date | number) =>
    Effect.runPromise(clock.setTime(time instanceof Date ? time.getTime() : time))

  // When each pending sleep ends, so settle can move the clock to the next,
  // and a count of the sleeps that started or ended and of the clock's moves,
  // which settle watches for the work to go quiet.
  const wakeTimes: number[] = []
  let activity = 0
  const tracked: Clock.Clock = {
    ...clock,
    sleep: (duration) => Effect.suspend(() => {
      const wake = clock.currentTimeMillisUnsafe() + Duration.toMillis(duration)
      wakeTimes.push(wake)
      activity += 1

      return clock.sleep(duration).pipe(
        Effect.ensuring(Effect.sync(() => {
          wakeTimes.splice(wakeTimes.indexOf(wake), 1)
          activity += 1
        }))
      )
    }),
  }

  await set(start)

  const layer = Layer.succeed(Clock.Clock, tracked)
  const testTime: TestTime = {
    layer,
    now: () => new Date(clock.currentTimeMillisUnsafe()),
    set,
    advance: (duration) => Effect.runPromise(clock.adjust(duration)),
    // A turn of the event loop at a time, and once no sleep on the clock has
    // started or ended for SETTLE_QUIET_MILLIS, the earliest sleep ends. Two settles at once each see the other's moves
    // as activity, so the clock moves once for both.
    // oxlint-disable-next-line effecttsgo/async-function -- settle drives the clock from outside Effect, between turns of the event loop that the work's promises run in.
    settle: async (work, maxTurns = 10_000) => {
      let settled = false
      const observed = Promise.resolve(work).then(
        (value) => {
          settled = true

          return value
        },
        (error: unknown) => {
          settled = true

          throw error
        }
      )
      // A rejection is the caller's, through the promise returned below; until
      // then it waits with a handler, or the runtime reports it unhandled.
      observed.catch(() => undefined)
      // oxlint-disable-next-line effecttsgo/global-date -- How long the work has been quiet is real time, which a read waits through.
      let quiet = { activity, at: Date.now() }

      for (let turns = 0; !settled; turns += 1) {
        if (turns >= maxTurns) {
          // The timeout is the failure this test reports; a later rejection of
          // the abandoned work, already handled above, is not.
          throw new Error(`The work did not settle within ${maxTurns} turns of the event loop.`)
        }

        await new Promise((resolve) => setTimeout(resolve, 0))

        // oxlint-disable-next-line effecttsgo/global-date -- As above.
        if (activity !== quiet.activity) quiet = { activity, at: Date.now() }

        // oxlint-disable-next-line effecttsgo/global-date -- As above.
        if (settled || Date.now() - quiet.at < SETTLE_QUIET_MILLIS) continue

        const next = Math.min(...wakeTimes)

        if (Number.isFinite(next)) {
          await Effect.runPromise(clock.setTime(Math.max(next, clock.currentTimeMillisUnsafe())))
          activity += 1
        }
      }

      return observed
    },
  }

  testTimeByLayer.set(layer, testTime)
  testTimeByClock.set(tracked, testTime)

  return testTime
}

/** A queue message a test sends, recording whether the handler acknowledged it or left it to retry. */
export interface TestQueueMessage {
  readonly id: string
  readonly body: unknown
  readonly attempts: number
  readonly outcome: 'pending' | 'acked' | 'retried'
  ack(): void
  retry(): void
}

/** A queue batch a test hands to `routes.queue(...)`'s handler. */
export interface TestQueueBatch {
  readonly messages: ReadonlyArray<TestQueueMessage>
  /** The bodies of the messages the handler acknowledged. */
  acked(): ReadonlyArray<unknown>
  /** The bodies of the messages the handler left for the queue to retry. */
  retried(): ReadonlyArray<unknown>
}

/**
 * A queue batch of these bodies, as the platform delivers one to the Worker's
 * `queue` handler, recording each message's outcome.
 *
 * @example
 * const batch = testBatch([{ orderId: 'order-1' }, { orderId: 42 }])
 * await worker.queue(batch, testEnv(fakeMailer, testBindings))
 * expect(batch.acked()).toEqual([{ orderId: 'order-1' }])
 * expect(batch.retried()).toEqual([{ orderId: 42 }])
 */
export function testBatch(bodies: ReadonlyArray<unknown>, options: { readonly attempts?: number } = {}): TestQueueBatch {
  const messages = bodies.map((body, index): TestQueueMessage => {
    let outcome: TestQueueMessage['outcome'] = 'pending'

    return {
      id: `message-${index + 1}`,
      body,
      attempts: options.attempts ?? 1,
      get outcome() {
        return outcome
      },
      ack: () => {
        outcome = 'acked'
      },
      retry: () => {
        outcome = 'retried'
      },
    }
  })

  return {
    messages,
    acked: () => messages.filter((message) => message.outcome === 'acked').map((message) => message.body),
    retried: () => messages.filter((message) => message.outcome === 'retried').map((message) => message.body),
  }
}

/**
 * A Cloudflare Workers Rate Limiting binding for tests, as `wrangler.jsonc`'s
 * `"simple": { "limit", "period" }` declares one: each key may make `limit`
 * calls per `period` seconds. Give it in the test's bindings under the
 * binding's name. Like the real binding it is a class instance, which the
 * page cache tracks: a call to it keeps a page out of the cache here as it
 * does in production.
 *
 * @example
 * const env = testEnv({ ...testBindings, SIGN_IN_LIMITER: testRateLimiter({ limit: 5 }) }, { database })
 */
export class TestRateLimiter {
  /** The keys of the calls it refused, in order. */
  readonly refused: string[] = []
  readonly #max: number
  readonly #periodMillis: number
  readonly #windows = new Map<string, { start: number; count: number }>()

  constructor(options: { readonly limit?: number; readonly period?: number } = {}) {
    this.#max = options.limit ?? 5
    this.#periodMillis = (options.period ?? 60) * 1000
  }

  async limit({ key }: { readonly key: string }): Promise<{ readonly success: boolean }> {
    // oxlint-disable-next-line effecttsgo/global-date -- Cloudflare's binding counts in wall-clock periods, outside Effect's clock.
    const now = Date.now()
    const window = this.#windows.get(key)
    const current = window === undefined || now - window.start >= this.#periodMillis ? { start: now, count: 0 } : window

    current.count += 1
    this.#windows.set(key, current)

    if (current.count > this.#max) this.refused.push(key)

    return { success: current.count <= this.#max }
  }
}

/** A Cloudflare Workers Rate Limiting binding for tests: see {@link TestRateLimiter}. */
export function testRateLimiter(options: { readonly limit?: number; readonly period?: number } = {}): TestRateLimiter {
  return new TestRateLimiter(options)
}

/** A message a test queue was sent: its body, as a consumer receives it, and how long it is held back. */
export interface SentQueueMessage {
  readonly body: unknown
  readonly delaySeconds: number | undefined
}

/** What a send answers, as Cloudflare's binding does: the queue's backlog, which a test queue keeps none of. */
const SENT = { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } }

/**
 * A Cloudflare Queues producer binding for tests: it keeps each message it
 * is sent, its body through JSON as a JSON message travels, for `testBatch`
 * to hand the Worker's `queue` handler. Give it in the test's bindings under
 * the binding's name; `fail()` makes the sends after it reject, as a queue
 * that is unavailable does.
 *
 * @example
 * const queue = testQueue()
 * await app.request('/orders', post, testEnv(signedIn(ada), { ...testBindings, REMINDERS: queue }))
 * await worker.queue(testBatch(queue.sent()), testEnv(fakeMailer, testBindings))
 */
export class TestQueue {
  readonly #messages: SentQueueMessage[] = []
  #failure: unknown = undefined

  async send(body: unknown, options: { readonly contentType?: string; readonly delaySeconds?: number } = {}): Promise<typeof SENT> {
    this.#keep([{ body, delaySeconds: options.delaySeconds }])

    return SENT
  }

  async sendBatch(
    messages: Iterable<{ readonly body: unknown; readonly contentType?: string; readonly delaySeconds?: number }>,
    options: { readonly delaySeconds?: number } = {}
  ): Promise<typeof SENT> {
    this.#keep([...messages].map((message) => ({ body: message.body, delaySeconds: message.delaySeconds ?? options.delaySeconds })))

    return SENT
  }

  async metrics(): Promise<{ readonly backlogCount: number; readonly backlogBytes: number }> {
    return { backlogCount: this.#messages.length, backlogBytes: 0 }
  }

  /** The bodies it was sent, in order, as `testBatch` takes them. */
  sent(): unknown[] {
    return this.#messages.map((message) => message.body)
  }

  /** The messages it was sent, with how long each is held back. */
  messages(): ReadonlyArray<SentQueueMessage> {
    return [...this.#messages]
  }

  /** Reject every later send with `error`, as a queue that is unavailable does. */
  fail(error: unknown = new Error('The queue is unavailable.')): void {
    this.#failure = error
  }

  #keep(messages: ReadonlyArray<SentQueueMessage>): void {
    if (this.#failure !== undefined) throw this.#failure

    for (const message of messages) {
      this.#messages.push({ body: JSON.parse(JSON.stringify(message.body)) as unknown, delaySeconds: message.delaySeconds })
    }
  }
}

/** A Cloudflare Queues producer binding for tests: see {@link TestQueue}. */
export function testQueue(): TestQueue {
  return new TestQueue()
}

/** The fields of an email a mail binding is given, as far as a test mailbox keeps them. */
const SentEmailFields = S.Struct({
  to: S.String,
  from: S.Union([S.String, S.Struct({ email: S.String, name: S.String })]),
  subject: S.String,
  text: S.String,
  html: S.optional(S.String),
  headers: S.optional(S.Record(S.String, S.String)),
})

/** An email a test mailbox was asked to send. */
export interface SentEmail {
  /** The declared kind it is, from the header `defineMail`'s sends give each email. */
  readonly kind: string | undefined
  readonly to: string
  /** The sender's address, and the name beside it when the declaration gives one. */
  readonly from: string
  readonly fromName: string | undefined
  readonly subject: string
  readonly text: string
  /** The HTML it was sent with, when its kind gives one. */
  readonly html?: string
}

/**
 * A Cloudflare Email Sending binding for tests: it keeps each email it is
 * asked to send and sends none. Give it in the test's bindings under the
 * binding's name, with a value for the sender's var; `fail()` makes the
 * sends after it reject, as a provider that is unavailable does.
 *
 * @example
 * const mailbox = testMailbox()
 * await app.request('/register', post, testEnv({ ...testBindings, EMAIL: mailbox, EMAIL_FROM: 'hello@example.com' }))
 * expect(mailbox.sent().map((email) => email.kind)).toEqual(['confirmAddress'])
 */
export class TestMailbox {
  readonly #sent: SentEmail[] = []
  #failure: unknown = undefined

  async send(message: unknown): Promise<{ readonly messageId: string }> {
    if (this.#failure !== undefined) throw this.#failure

    const { to, from, subject, text, html, headers } = S.decodeUnknownSync(SentEmailFields)(message)

    this.#sent.push({
      kind: headers?.[MAIL_KIND_HEADER],
      to,
      from: typeof from === 'string' ? from : from.email,
      fromName: typeof from === 'string' ? undefined : from.name,
      subject,
      text,
      ...(html === undefined ? {} : { html }),
    })

    return { messageId: `test-${this.#sent.length}` }
  }

  /** The emails it was asked to send, oldest first. */
  sent(): ReadonlyArray<SentEmail> {
    return [...this.#sent]
  }

  /** Reject every later send with `error`, as a provider that is unavailable does. */
  fail(error: unknown = new Error('The mail provider is unavailable.')): void {
    this.#failure = error
  }
}

/** A Cloudflare Email Sending binding for tests: see {@link TestMailbox}. */
export function testMailbox(): TestMailbox {
  return new TestMailbox()
}

/** What a task's run gives an AI binding, as far as a test AI keeps it. */
const AskedTaskFields = S.Tuple([
  S.String,
  S.Struct({
    messages: S.Array(S.Struct({ role: S.String, content: S.String })),
    response_format: S.Struct({ json_schema: S.Unknown }),
  }),
  S.Struct({ gateway: S.Struct({ id: S.String, metadata: S.Struct({ task: S.String }) }) }),
])

/** A task a test AI was asked: the declared task, the model, what the model was asked and the shape it had to answer in. */
export interface AskedTask {
  readonly task: string
  readonly model: string
  readonly prompt: string
  /** The AI Gateway the task went through. */
  readonly gateway: string
  /** The JSON Schema the answer had to match: the task's `gives`. */
  readonly schema: unknown
}

/**
 * A Cloudflare AI binding for tests: it asks no model, keeps each task it is
 * asked, and answers a task with what the test gave for it. Give it in the
 * test's bindings under the binding's name, with a value for the model's
 * var; `fail()` makes the tasks after it reject, as a provider that is
 * unavailable does.
 *
 * @example
 * const ai = testAi().answer('triage', { summary: 'Asks for a refund', urgent: true })
 * await app.request('/enquiries', post, testEnv({ ...testBindings, AI: ai, AI_MODEL: 'test-model' }))
 * expect(ai.asked().map((asked) => asked.task)).toEqual(['triage'])
 */
export class TestAi implements AiBinding {
  readonly #answers = new Map<string, unknown>()
  readonly #asked: AskedTask[] = []
  #failure: unknown = undefined

  async run(...given: ReadonlyArray<unknown>): Promise<{ readonly response: unknown }> {
    if (this.#failure !== undefined) throw this.#failure

    const [model, input, options] = S.decodeUnknownSync(AskedTaskFields)(given)
    const task = options.gateway.metadata.task

    this.#asked.push({
      task,
      model,
      prompt: input.messages.map((message) => message.content).join('\n'),
      gateway: options.gateway.id,
      schema: input.response_format.json_schema,
    })

    if (!this.#answers.has(task)) {
      throw new Error(`The test gave no answer for the task ${task}: testAi().answer('${task}', value).`)
    }

    return { response: this.#answers.get(task) }
  }

  /** What a task is answered with, as the model's JSON: the task's `gives` decodes it. */
  answer(task: string, value: unknown): this {
    this.#answers.set(task, value)

    return this
  }

  /** The tasks it was asked, oldest first. */
  asked(): ReadonlyArray<AskedTask> {
    return [...this.#asked]
  }

  /** Reject every later task with `error`, as a provider that is unavailable does. */
  fail(error: unknown = new Error('The AI provider is unavailable.')): void {
    this.#failure = error
  }
}

/** A Cloudflare AI binding for tests: see {@link TestAi}. */
export function testAi(): TestAi {
  return new TestAi()
}

/** A committed form submission recorded by `testObserver()`. */
export interface ObservedForm {
  readonly routeId: string
  readonly path: string
  readonly method: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly occurredAt: string
}

/** A sent email recorded by `testObserver()`. */
export interface ObservedEmail {
  readonly kind: string
  readonly to: string
  readonly input: Readonly<Record<string, unknown>>
  readonly subject: string
  readonly occurredAt: string
}

/** A completed AI task recorded by `testObserver()`. */
export interface ObservedAiCall {
  readonly task: string
  readonly model: string
  readonly input: Readonly<Record<string, unknown>>
  readonly output: Readonly<Record<string, unknown>>
  readonly occurredAt: string
}

/**
 * A `POPCOMPUTER_OBSERVER` binding for tests: keeps committed forms, sent
 * emails, completed AI tasks, requests, foreign records, errors, tracked
 * events, and structured logs in memory so tests can verify event payloads,
 * sensitive-field redaction, and non-blocking error behavior.
 *
 * @example
 * const observer = testObserver()
 * await app.request('/projects', post, testEnv(signedIn(ada), { ...testBindings, POPCOMPUTER_OBSERVER: observer }))
 * expect(observer.forms()).toHaveLength(1)
 */
export class TestObserver implements PopcomputerObserverBinding {
  #forms: ObservedForm[] = []
  #emails: ObservedEmail[] = []
  #aiCalls: ObservedAiCall[] = []
  #requests: PopcomputerRequestObservedEvent[] = []
  #foreignRecords: PopcomputerForeignRecordEvent[] = []
  #errors: PopcomputerErrorObservedEvent[] = []
  #events: PopcomputerProductEventObserved[] = []
  #logs: PopcomputerLogObservedEvent[] = []
  #failure: unknown = undefined

  async formCommitted(event: ObservedForm): Promise<void> {
    if (this.#failure !== undefined) throw this.#failure

    this.#forms.push(JSON.parse(JSON.stringify(event)) as ObservedForm)
  }

  async mailSent(event: ObservedEmail): Promise<void> {
    if (this.#failure !== undefined) throw this.#failure

    this.#emails.push(JSON.parse(JSON.stringify(event)) as ObservedEmail)
  }

  async aiCompleted(event: ObservedAiCall): Promise<void> {
    if (this.#failure !== undefined) throw this.#failure

    this.#aiCalls.push(JSON.parse(JSON.stringify(event)) as ObservedAiCall)
  }

  async requestCompleted(event: PopcomputerRequestObservedEvent): Promise<void> {
    if (this.#failure !== undefined) throw this.#failure

    this.#requests.push(JSON.parse(JSON.stringify(event)) as PopcomputerRequestObservedEvent)
  }

  async observeForeignRecord(event: PopcomputerForeignRecordEvent): Promise<void> {
    if (this.#failure !== undefined) throw this.#failure

    this.#foreignRecords.push(JSON.parse(JSON.stringify(event)) as PopcomputerForeignRecordEvent)
  }

  async errorObserved(event: PopcomputerErrorObservedEvent): Promise<void> {
    if (this.#failure !== undefined) throw this.#failure

    this.#errors.push(JSON.parse(JSON.stringify(event)) as PopcomputerErrorObservedEvent)
  }

  async eventTracked(event: PopcomputerProductEventObserved): Promise<void> {
    if (this.#failure !== undefined) throw this.#failure

    this.#events.push(JSON.parse(JSON.stringify(event)) as PopcomputerProductEventObserved)
  }

  async logObserved(event: PopcomputerLogObservedEvent): Promise<void> {
    if (this.#failure !== undefined) throw this.#failure

    this.#logs.push(JSON.parse(JSON.stringify(event)) as PopcomputerLogObservedEvent)
  }

  /** Committed form observations, oldest first. */
  forms(): ReadonlyArray<ObservedForm> {
    return [...this.#forms]
  }

  /** Sent email observations, oldest first. */
  emails(): ReadonlyArray<ObservedEmail> {
    return [...this.#emails]
  }

  /** Completed AI task observations, oldest first. */
  aiCalls(): ReadonlyArray<ObservedAiCall> {
    return [...this.#aiCalls]
  }

  /** Completed request observations, oldest first. */
  requests(): ReadonlyArray<PopcomputerRequestObservedEvent> {
    return [...this.#requests]
  }

  /** Foreign-record observations, oldest first. */
  foreignRecords(): ReadonlyArray<PopcomputerForeignRecordEvent> {
    return [...this.#foreignRecords]
  }

  /** Server error observations, oldest first. */
  errors(): ReadonlyArray<PopcomputerErrorObservedEvent> {
    return [...this.#errors]
  }

  /** Tracked custom product events, oldest first. */
  events(): ReadonlyArray<PopcomputerProductEventObserved> {
    return [...this.#events]
  }

  /** Structured log observations, oldest first. */
  logs(): ReadonlyArray<PopcomputerLogObservedEvent> {
    return [...this.#logs]
  }

  /** Clear recorded observations and reset any injected failure. */
  clear(): void {
    this.#forms = []
    this.#emails = []
    this.#aiCalls = []
    this.#requests = []
    this.#foreignRecords = []
    this.#errors = []
    this.#events = []
    this.#logs = []
    this.#failure = undefined
  }

  /** Reject every later observer call with `error`, to verify requests still succeed. */
  fail(error: unknown = new Error('The observer is unavailable.')): void {
    this.#failure = error
  }
}

/** A `POPCOMPUTER_OBSERVER` binding for tests: see {@link TestObserver}. */
export function testObserver(): TestObserver {
  return new TestObserver()
}

/**
 * A lightweight `POPCOMPUTER_OBSERVER` binding for tests focused on custom
 * product events tracked via `defineEvents`: captures `eventTracked` calls
 * while ignoring other observer hooks.
 *
 * @example
 * const tracked = testEvents()
 * await app.request('/export', post, testEnv(signedIn(ada), { POPCOMPUTER_OBSERVER: tracked }))
 * expect(tracked.events().map((e) => e.event)).toEqual(['exportDownloaded'])
 */
export class TestEvents implements PopcomputerObserverBinding {
  #events: PopcomputerProductEventObserved[] = []
  #failure: unknown = undefined

  async formCommitted(): Promise<void> {}

  async mailSent(): Promise<void> {}

  async aiCompleted(): Promise<void> {}

  async eventTracked(event: PopcomputerProductEventObserved): Promise<void> {
    if (this.#failure !== undefined) throw this.#failure

    this.#events.push(JSON.parse(JSON.stringify(event)) as PopcomputerProductEventObserved)
  }

  /** Tracked custom product events, oldest first. */
  events(): ReadonlyArray<PopcomputerProductEventObserved> {
    return [...this.#events]
  }

  /** Alias for `events()`: tracked custom product events, oldest first. */
  tracked(): ReadonlyArray<PopcomputerProductEventObserved> {
    return [...this.#events]
  }

  /** Clear tracked events and reset any injected failure. */
  clear(): void {
    this.#events = []
    this.#failure = undefined
  }

  /** Reject every later `eventTracked` call with `error`, to verify callers still succeed. */
  fail(error: unknown = new Error('The events observer is unavailable.')): void {
    this.#failure = error
  }
}

/** A `POPCOMPUTER_OBSERVER` binding for testing `defineEvents`: see {@link TestEvents}. */
export function testEvents(): TestEvents {
  return new TestEvents()
}

/** A single recorded step transition inside `testWorkflows`. */
export interface TestWorkflowHistoryEntry {
  readonly from: string
  readonly to: string
  readonly kind: 'action' | 'timeout' | 'signal'
  readonly eventName?: string
  readonly stateJson: unknown
  readonly at: string
}

/** Snapshot of one workflow instance managed by `testWorkflows`. */
export interface TestWorkflowInstance {
  readonly instanceId: string
  readonly workflow: string
  readonly stateTag: string
  readonly stateJson: unknown
  readonly status: 'running' | 'waiting' | 'completed' | 'failed'
  readonly alarmAt?: number
  readonly history: ReadonlyArray<TestWorkflowHistoryEntry>
  readonly children: ReadonlyArray<string>
  readonly error?: { readonly retryable: boolean; readonly message: string }
}

/** A step handler function returned by `routes.workflowHandler()`. */
export type TestWorkflowStepHandler = (
  call: WorkflowStepCall,
  env: Record<string, unknown>
) => Promise<WorkflowStepResult>

/** Target accepted by `testWorkflows(target, env)`: Hono `app`, `web`, `routes`, or a `{ routes, handler }` / `{ stepWorkflow }` object. */
export type TestWorkflowTarget =
  | { readonly stepWorkflow: TestWorkflowStepHandler }
  | { readonly handler: TestWorkflowStepHandler; readonly routes?: { readonly getRegistry: () => RouteRegistry } }
  | { readonly routes: { readonly workflowHandler: () => TestWorkflowStepHandler; readonly getRegistry?: () => RouteRegistry } }
  | { readonly workflowHandler: () => TestWorkflowStepHandler; readonly getRegistry?: () => RouteRegistry }
  | { readonly app: object; readonly routes?: { readonly getRegistry: () => RouteRegistry } }
  | object

export interface TestWorkflowsOptions {
  readonly clock?: TestTime
  readonly specs?: ReadonlyArray<AnyWorkflowSpec>
}

export interface TestWorkflows<Env extends object = TestBindings> {
  /** The test env carrying the injected `WORKFLOWS` binding. */
  readonly env: Env & { readonly WORKFLOWS: WorkflowBinding }
  /** Start a workflow instance and advance until it waits, completes, or fails. */
  start<Name extends string, Initial extends string, States extends WorkflowStates>(
    spec: WorkflowSpec<Name, Initial, States>,
    input: States[Initial]['data']['Type'],
    options?: WorkflowStartOptions
  ): Promise<TestWorkflowInstance>
  start(workflow: string, inputJson: unknown, options?: WorkflowStartOptions): Promise<TestWorkflowInstance>
  /** Advance `testClock()` by `duration` and deterministically fire all due `after` alarms. */
  advance(duration: Duration.Input): Promise<void>
  /** Deliver an external signal event to an existing workflow instance and step it forward. */
  signal(
    instance: string | { readonly instanceId: string },
    eventName: string,
    payload: unknown
  ): Promise<TestWorkflowInstance>
  /** Inspect the current persisted state, history, and spawned child instances of a workflow. */
  inspect(instance: string | { readonly instanceId: string }): TestWorkflowInstance
  /** List all workflow instances started in this driver, oldest first. */
  instances(): ReadonlyArray<TestWorkflowInstance>
}

interface MutableWorkflowInstance {
  readonly instanceId: string
  readonly workflow: string
  stateTag: string
  stateJson: unknown
  status: 'running' | 'waiting' | 'completed' | 'failed'
  alarmAt: number | undefined
  readonly history: TestWorkflowHistoryEntry[]
  readonly children: string[]
  error: { readonly retryable: boolean; readonly message: string } | undefined
}

const MAX_STEPS_PER_TURN = 100

/**
 * In-memory persisted workflow driver integrated with `testClock()`.
 *
 * Injects a `WORKFLOWS` binding into `env` so `spec.start(...)` and
 * `spec.signal(...)` inside HTTP actions or jobs drive workflows end to end,
 * and exposes `start`, `advance`, `signal`, `inspect`, and `instances`.
 */
export function testWorkflows<Env extends object = TestBindings>(
  target: TestWorkflowTarget,
  env: Env = testEnv({}) as Env,
  options: TestWorkflowsOptions = {}
): TestWorkflows<Env> {
  const specsByName = new Map<string, AnyWorkflowSpec>()
  for (const spec of options.specs ?? []) {
    specsByName.set(spec.name, spec)
  }

  const indexRegistry = (registry: RouteRegistry | undefined): void => {
    if (registry === undefined) return
    for (const entry of registry.workflows()) {
      specsByName.set(entry.implemented.spec.name, entry.implemented.spec)
    }
  }

  const resolveRunner = (): {
    readonly step: TestWorkflowStepHandler
    readonly refreshSpecs: () => void
  } => {
    if (Predicate.hasProperty(target, 'stepWorkflow') && Predicate.isFunction(target.stepWorkflow)) {
      return { step: target.stepWorkflow as TestWorkflowStepHandler, refreshSpecs: () => {} }
    }

    if (Predicate.hasProperty(target, 'handler') && Predicate.isFunction(target.handler)) {
      const routesObj = Predicate.hasProperty(target, 'routes') && Predicate.isObject(target.routes) ? target.routes : undefined
      return {
        step: target.handler as TestWorkflowStepHandler,
        refreshSpecs: () => {
          if (routesObj && Predicate.hasProperty(routesObj, 'getRegistry') && Predicate.isFunction(routesObj.getRegistry)) {
            indexRegistry((routesObj.getRegistry as () => RouteRegistry)())
          }
        },
      }
    }

    if (Predicate.hasProperty(target, 'workflowHandler') && Predicate.isFunction(target.workflowHandler)) {
      const step = (target.workflowHandler as () => TestWorkflowStepHandler)()
      return {
        step,
        refreshSpecs: () => {
          if (Predicate.hasProperty(target, 'getRegistry') && Predicate.isFunction(target.getRegistry)) {
            indexRegistry((target.getRegistry as () => RouteRegistry)())
          }
        },
      }
    }

    if (Predicate.hasProperty(target, 'routes') && Predicate.isObject(target.routes)) {
      const routesObj = target.routes
      if (Predicate.hasProperty(routesObj, 'workflowHandler') && Predicate.isFunction(routesObj.workflowHandler)) {
        const step = (routesObj.workflowHandler as () => TestWorkflowStepHandler)()
        return {
          step,
          refreshSpecs: () => {
            if (Predicate.hasProperty(routesObj, 'getRegistry') && Predicate.isFunction(routesObj.getRegistry)) {
              indexRegistry((routesObj.getRegistry as () => RouteRegistry)())
            }
          },
        }
      }
    }

    const appObj = Predicate.hasProperty(target, 'app') && Predicate.isObject(target.app) ? target.app : target
    const step = workflowStepHandlerForApp(appObj) as TestWorkflowStepHandler
    return {
      step,
      refreshSpecs: () => {
        for (const entry of getAppWorkflowRegistry(appObj).all()) {
          specsByName.set(entry.implemented.spec.name, entry.implemented.spec)
        }
      },
    }
  }

  const { step: runStep, refreshSpecs } = resolveRunner()
  refreshSpecs()

  let resolvedClock: TestTime | undefined = options.clock

  // oxlint-disable-next-line effecttsgo/async-function -- Extracts or initializes TestClock from the test env once outside Effect.
  const ensureClock = async (): Promise<TestTime> => {
    if (resolvedClock !== undefined) return resolvedClock

    const existingLayer = readTestLayer(env)

    if (existingLayer !== undefined) {
      const fromMap = testTimeByLayer.get(existingLayer)

      if (fromMap !== undefined) {
        resolvedClock = fromMap
        return fromMap
      }

      const maybeClock = await Effect.runPromise(
        Effect.scoped(
          Effect.serviceOption(Clock.Clock).pipe(Effect.provide(existingLayer as Layer.Layer<never>))
        )
      )

      if (Option.isSome(maybeClock)) {
        const trackedTime = testTimeByClock.get(maybeClock.value)

        if (trackedTime !== undefined) {
          resolvedClock = trackedTime
          return trackedTime
        }
      }
    }

    const created = await testClock()
    resolvedClock = created
    attachTestLayer(env, existingLayer === undefined ? created.layer : Layer.merge(existingLayer, created.layer))
    return created
  }

  const instanceOrder: string[] = []
  const instanceMap = new Map<string, MutableWorkflowInstance>()
  const idempotencyMap = new Map<string, string>()
  let nextSeq = 0

  const cloneJson = (value: unknown): unknown =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value)) as unknown

  const snapshotOf = (inst: MutableWorkflowInstance): TestWorkflowInstance => ({
    instanceId: inst.instanceId,
    workflow: inst.workflow,
    stateTag: inst.stateTag,
    stateJson: cloneJson(inst.stateJson),
    status: inst.status,
    ...(inst.alarmAt !== undefined && { alarmAt: inst.alarmAt }),
    history: inst.history.map((entry) => ({ ...entry, stateJson: cloneJson(entry.stateJson) })),
    children: [...inst.children],
    ...(inst.error !== undefined && { error: { ...inst.error } }),
  })

  // oxlint-disable-next-line effecttsgo/async-function -- Drives in-memory persisted workflow steps sequentially against the test clock.
  const applyTransition = async (
    inst: MutableWorkflowInstance,
    stepKind: 'action' | 'timeout' | 'signal',
    result: WorkflowStepResult,
    nowMs: number,
    eventName?: string
  ): Promise<boolean> => {
    if (result.outcome === 'terminal') {
      inst.status = 'completed'
      inst.alarmAt = undefined
      return false
    }

    if (result.outcome === 'ignored') {
      return false
    }

    if (result.outcome === 'error') {
      inst.status = 'failed'
      inst.alarmAt = undefined
      inst.error = { retryable: result.retryable, message: result.message }
      return false
    }

    const fromTag = inst.stateTag
    inst.stateTag = result.nextStateTag
    inst.stateJson = cloneJson(result.nextStateJson)
    inst.history.push({
      from: fromTag,
      to: result.nextStateTag,
      kind: stepKind,
      ...(eventName !== undefined && { eventName }),
      stateJson: cloneJson(result.nextStateJson),
      at: new Date(nowMs).toISOString(),
    })

    if (result.startedChild !== undefined) {
      const child = await startInstance({
        workflow: result.startedChild.workflow,
        inputJson: result.startedChild.inputJson,
        instanceId: result.startedChild.instanceId,
      })
      inst.children.push(child.instanceId)
    }

    if (result.nextKind === 'terminal') {
      inst.status = 'completed'
      inst.alarmAt = undefined
      return false
    }

    if (result.nextKind === 'wait') {
      inst.status = 'waiting'
      inst.alarmAt = result.alarmDelayMs !== undefined ? nowMs + result.alarmDelayMs : undefined
      return false
    }

    inst.status = 'running'
    inst.alarmAt = undefined
    return true
  }

  // oxlint-disable-next-line effecttsgo/async-function -- Steps an active instance until it waits, completes, or errors.
  const advanceInstance = async (instanceId: string): Promise<void> => {
    const clock = await ensureClock()
    const inst = instanceMap.get(instanceId)

    if (inst === undefined) return

    for (let stepCount = 0; stepCount < MAX_STEPS_PER_TURN; stepCount += 1) {
      if (inst.status !== 'running') break

      const result = await runStep(
        {
          kind: 'action',
          workflow: inst.workflow,
          stateTag: inst.stateTag,
          stateJson: cloneJson(inst.stateJson),
          instanceId: inst.instanceId,
        },
        env as Record<string, unknown>
      )

      const shouldContinue = await applyTransition(inst, 'action', result, clock.now().getTime())
      if (!shouldContinue) break
    }
  }

  // oxlint-disable-next-line effecttsgo/async-function -- Starts and advances a workflow instance from initial state.
  const startInstance = async (startOpts: {
    readonly workflow: string
    readonly inputJson: unknown
    readonly instanceId?: string
    readonly idempotencyKey?: string
  }): Promise<TestWorkflowInstance> => {
    refreshSpecs()
    await ensureClock()

    if (startOpts.idempotencyKey !== undefined) {
      const dedupKey = `${startOpts.workflow}:${startOpts.idempotencyKey}`
      const existingId = idempotencyMap.get(dedupKey)
      const existing = existingId === undefined ? undefined : instanceMap.get(existingId)
      if (existing !== undefined) return snapshotOf(existing)
    }

    const spec = specsByName.get(startOpts.workflow)
    const initialTag = spec?.initial ?? 'initial'
    // A keyed start is named from its key, as spec.start names it, so a test
    // that starts it here and an action that starts it agree on its id.
    const instanceId = startOpts.instanceId ?? (
      startOpts.idempotencyKey === undefined
        ? `wf-${++nextSeq}`
        : await Effect.runPromise(workflowInstanceIdFor(startOpts.workflow, startOpts.idempotencyKey))
    )

    if (instanceMap.has(instanceId)) {
      throw new Error(`Workflow instance '${instanceId}' already exists.`)
    }

    const inst: MutableWorkflowInstance = {
      instanceId,
      workflow: startOpts.workflow,
      stateTag: initialTag,
      stateJson: cloneJson(startOpts.inputJson),
      status: 'running',
      alarmAt: undefined,
      history: [],
      children: [],
      error: undefined,
    }

    instanceOrder.push(instanceId)
    instanceMap.set(instanceId, inst)

    if (startOpts.idempotencyKey !== undefined) {
      idempotencyMap.set(`${startOpts.workflow}:${startOpts.idempotencyKey}`, instanceId)
    }

    if (spec !== undefined && spec.states[initialTag]?.kind === 'terminal') {
      inst.status = 'completed'
      return snapshotOf(inst)
    }

    if (spec !== undefined && spec.states[initialTag]?.kind === 'wait') {
      const waitDef = spec.states[initialTag]
      const clock = await ensureClock()
      inst.status = 'waiting'
      inst.alarmAt = waitDef.kind === 'wait' && waitDef.after !== undefined
        ? clock.now().getTime() + waitDef.after.durationMs
        : undefined
      return snapshotOf(inst)
    }

    await advanceInstance(instanceId)

    return snapshotOf(inst)
  }

  // oxlint-disable-next-line effecttsgo/async-function -- Delivers a signal to an instance and steps forward.
  const deliverSignal = async (
    targetInstance: string | { readonly instanceId: string },
    eventName: string,
    payload: unknown
  ): Promise<TestWorkflowInstance> => {
    refreshSpecs()
    const clock = await ensureClock()
    const instanceId = typeof targetInstance === 'string' ? targetInstance : targetInstance.instanceId
    const inst = instanceMap.get(instanceId)

    if (inst === undefined) {
      throw new Error(`Unknown workflow instance '${instanceId}'.`)
    }

    const spec = specsByName.get(inst.workflow)
    const stateDef = spec?.states[inst.stateTag]
    let payloadJson: unknown = payload

    if (stateDef?.kind === 'wait' && stateDef.on?.[eventName] !== undefined) {
      const sigSchema = stateDef.on[eventName].schema
      if (S.is(sigSchema)(payload)) {
        payloadJson = S.encodeUnknownSync(S.toCodecJson(sigSchema))(payload)
      } else {
        payloadJson = cloneJson(payload)
      }
    } else {
      payloadJson = cloneJson(payload)
    }

    const result = await runStep(
      {
        kind: 'signal',
        workflow: inst.workflow,
        stateTag: inst.stateTag,
        stateJson: cloneJson(inst.stateJson),
        instanceId,
        eventName,
        payload: payloadJson,
      },
      env as Record<string, unknown>
    )

    const shouldContinue = await applyTransition(inst, 'signal', result, clock.now().getTime(), eventName)
    if (shouldContinue) {
      await advanceInstance(instanceId)
    }

    return snapshotOf(inst)
  }

  const binding: WorkflowBinding = {
    start: async (opts) => {
      const started = await startInstance(opts)
      return { instanceId: started.instanceId }
    },
    signal: async (opts) => {
      await deliverSignal(opts.instanceId, opts.eventName, opts.payloadJson)
    },
  }

  Object.assign(env, { [WORKFLOWS_BINDING]: binding })

  const findEarliestDueAlarm = (upToMs: number): MutableWorkflowInstance | undefined => {
    let earliest: MutableWorkflowInstance | undefined

    for (const id of instanceOrder) {
      const inst = instanceMap.get(id)
      if (inst === undefined || inst.status !== 'waiting' || inst.alarmAt === undefined) continue
      if (inst.alarmAt > upToMs) continue
      if (earliest === undefined || inst.alarmAt < (earliest.alarmAt ?? Infinity)) {
        earliest = inst
      }
    }

    return earliest
  }

  return {
    env: env as Env & { readonly WORKFLOWS: WorkflowBinding },

    // oxlint-disable-next-line effecttsgo/async-function -- Public test helper returns a Promise over startInstance.
    start: async (specOrName: AnyWorkflowSpec | string, input: unknown, startOpts?: WorkflowStartOptions) => {
      if (isWorkflowSpec(specOrName)) {
        specsByName.set(specOrName.name, specOrName)
        const initialSchema = specOrName.states[specOrName.initial].data
        const inputJson = S.encodeUnknownSync(S.toCodecJson(initialSchema))(input)
        return startInstance({
          workflow: specOrName.name,
          inputJson,
          instanceId: startOpts?.instanceId,
          idempotencyKey: startOpts?.idempotencyKey,
        })
      }

      return startInstance({
        workflow: specOrName,
        inputJson: cloneJson(input),
        instanceId: startOpts?.instanceId,
        idempotencyKey: startOpts?.idempotencyKey,
      })
    },

    // oxlint-disable-next-line effecttsgo/async-function -- Advances the test clock and fires due alarms deterministically.
    advance: async (duration) => {
      const clock = await ensureClock()
      const startMs = clock.now().getTime()
      const targetMs = startMs + Duration.toMillis(Duration.fromInputUnsafe(duration))

      for (;;) {
        const due = findEarliestDueAlarm(targetMs)
        if (due === undefined || due.alarmAt === undefined) break

        if (due.alarmAt > clock.now().getTime()) {
          await clock.set(due.alarmAt)
        }

        const fireAt = due.alarmAt
        due.alarmAt = undefined

        const result = await runStep(
          {
            kind: 'timeout',
            workflow: due.workflow,
            stateTag: due.stateTag,
            stateJson: cloneJson(due.stateJson),
            instanceId: due.instanceId,
          },
          env as Record<string, unknown>
        )

        const shouldContinue = await applyTransition(due, 'timeout', result, fireAt)
        if (shouldContinue) {
          await advanceInstance(due.instanceId)
        }
      }

      if (targetMs > clock.now().getTime()) {
        await clock.set(targetMs)
      }
    },

    signal: deliverSignal,

    inspect: (targetInstance) => {
      const instanceId = typeof targetInstance === 'string' ? targetInstance : targetInstance.instanceId
      const inst = instanceMap.get(instanceId)

      if (inst === undefined) {
        throw new Error(`Unknown workflow instance '${instanceId}'.`)
      }

      return snapshotOf(inst)
    },

    instances: () => instanceOrder.flatMap((id) => {
      const inst = instanceMap.get(id)
      return inst === undefined ? [] : [snapshotOf(inst)]
    }),
  }
}

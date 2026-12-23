/* oxlint-disable effecttsgo/async-function -- Test entrypoints and Hono/SDK fixtures retain native Promise contracts; inner Effect programs remain composable. */
/**
 * Tracing Tests
 *
 * Every public operation runs in a span named `Web.<operation>`, so an
 * application's traces show where request time goes.
 */

import { describe, expect, test } from 'bun:test'
import { Duration, Effect, Layer, Schema as S, Tracer } from 'effect'
import { dbBatch, dbMutation, dbQuery, dbTransaction } from '../../src/effect/database.js'
import { background } from '../../src/effect/background.js'
import { BoundModels, bound } from '../../src/effect/binding.js'
import {
  CacheService,
  DatabaseService,
  ExecutionContextService,
  authorize,
} from '../../src/effect/services.js'
import { validateUnknown } from '../../src/effect/validation.js'
import {
  cache,
  cacheGet,
  cacheInvalidate,
  cacheInvalidatePrefix,
  cacheSet,
} from '../../src/cache.js'
import { signedIn } from '../../src/testing.js'
import type { WebDeclaration } from '../../src/effect/register.js'

/** Run `effect` and return the names of the spans it created, in order. */
async function spanNames<A, E>(effect: Effect.Effect<A, E>): Promise<string[]> {
  const names: string[] = []
  const tracer = Tracer.make({
    span(options) {
      names.push(options.name)

      return new Tracer.NativeSpan(options)
    },
  })

  await Effect.runPromise(effect.pipe(Effect.withTracer(tracer)))

  return names
}

/** A database that runs transactions and batches without storage. */
interface TracingDatabase {
  transaction<A>(run: (tx: TracingDatabase) => Promise<A>): Promise<A>
  batch(statements: readonly [unknown, ...unknown[]]): Promise<unknown[]>
}

declare module '../../src/effect/register.js' {
  interface Register {
    web: WebDeclaration<{
      database: TracingDatabase
    }>
  }
}

const tracingDatabase: TracingDatabase = {
  transaction: (run) => run(tracingDatabase),
  batch: async (statements) => [...statements],
}
const database = Layer.succeed(DatabaseService, tracingDatabase)

const store = new Map<string, string>()

const memoryCache = Layer.succeed(CacheService, {
  get: (key) => Effect.sync(() => store.get(key) ?? null),
  put: (key, value) => Effect.sync(() => void store.set(key, value)),
  delete: (key) => Effect.sync(() => void store.delete(key)),
  list: (options) =>
    Effect.sync(() => ({
      keys: [...store.keys()]
        .filter((name) => name.startsWith(options?.prefix ?? ''))
        .map((name) => ({ name })),
      list_complete: true,
    })),
})

const inlineExecution = Layer.succeed(ExecutionContextService, {
  isAvailable: false,
  waitUntil: () => {},
  runInBackground: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.ignore(effect),
  schedule: <A, E, R>(_operation: string, effect: Effect.Effect<A, E, R>) => Effect.ignore(effect),
})

const cacheLayers = Layer.mergeAll(memoryCache, inlineExecution)
const ttl = { ttl: Duration.minutes(1) }

const operations: ReadonlyArray<readonly [string, Effect.Effect<unknown, unknown>]> = [
  ['Web.authorize', authorize().pipe(Effect.provide(signedIn({ id: 'user-1' })))],
  ['Web.validateUnknown', validateUnknown(S.Struct({ name: S.String }), { name: 'Ada' })],
  ['Web.bound', bound('project').pipe(Effect.provide(BoundModels.fromModels({ project: { id: 'p1' } })))],
  ['Web.dbQuery', dbQuery(async () => 1).pipe(Effect.provide(database))],
  ['Web.dbMutation', dbMutation(async () => 1).pipe(Effect.provide(database))],
  ['Web.dbTransaction', dbTransaction(Effect.succeed(1)).pipe(Effect.provide(database))],
  ['Web.dbBatch', dbBatch(() => [1]).pipe(Effect.provide(database))],
  ['Web.background', background('tracing-test', Effect.void).pipe(Effect.provide(inlineExecution))],
  ['Web.cache', cache('user:1', Effect.succeed(1), S.Number, ttl).pipe(Effect.provide(cacheLayers))],
  ['Web.cacheSet', cacheSet('user:2', 2, S.Number, ttl).pipe(Effect.provide(memoryCache))],
  ['Web.cacheGet', cacheGet('user:2', S.Number).pipe(Effect.provide(memoryCache))],
  ['Web.cacheInvalidate', cacheInvalidate('user:2').pipe(Effect.provide(memoryCache))],
  ['Web.cacheInvalidatePrefix', cacheInvalidatePrefix('user:').pipe(Effect.provide(memoryCache))],
]

describe('tracing', () => {
  for (const [name, effect] of operations) {
    test(`${name} runs in a span named ${name}`, async () => {
      expect(await spanNames(effect)).toContain(name)
    })
  }
})

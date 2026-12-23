/**
 * The commit boundary. Some work must not outlive a rollback: a purge, the
 * background work a write starts, a value stored in the data cache. Inside
 * `dbTransaction` such work waits for the commit, and a rollback drops it.
 * Outside one, a write has committed already, so the work runs at once.
 *
 * @internal
 */
import { Context, Effect, Option } from 'effect'

interface CommitQueue {
  readonly work: Array<Effect.Effect<void>>
  readonly strip: ReadonlyArray<Context.Key<any, any>>
}

/** Work waiting for the transaction the running Effect is in to commit. */
const WaitingForCommit = Context.Reference<Option.Option<CommitQueue>>(
  '@popcomputer/web/WaitingForCommit',
  { defaultValue: () => Option.none() }
)

/** Run `work` once the transaction the running Effect is in commits, or now, outside one. A rollback drops it. */
export const afterCommit = <R>(work: Effect.Effect<void, never, R>): Effect.Effect<void, never, R> =>
  Effect.flatMap(WaitingForCommit, (waiting): Effect.Effect<void, never, R> =>
    Option.isNone(waiting)
      ? work
      : Effect.flatMap(Effect.context<R>(), (captured) =>
          Effect.sync(() => {
            // Strip transaction-scoped services (WaitingForCommit and any keys
            // the enclosing transaction owns, such as tx DatabaseService /
            // OpenTransaction) before merging beneath the outer commit-time
            // context so inner services survive commit without leaking closed
            // transaction handles or stale in-transaction markers.
            const inner = Context.omit(WaitingForCommit, ...waiting.value.strip)(captured)

            waiting.value.work.push(
              Effect.flatMap(Effect.context<never>(), (outer) =>
                // SAFETY: Every key stripped from `captured` is either a Context.Reference
                // with a default or a transaction-scoped service whose live parent handle
                // is provided in `outer`; all remaining services of `R` stay in `inner`.
                Effect.provide(work, Context.merge(inner, outer) as Context.Context<R>)
              )
            )
          })
        )
  )

/** Whether the running Effect is inside a transaction, where what it reads may yet roll back. */
export const inTransaction: Effect.Effect<boolean> = Effect.map(WaitingForCommit, Option.isSome)

/**
 * `transaction`, holding the work it starts with {@link afterCommit}, and the
 * Effect that releases that work once it has committed: to the transaction
 * around this one, if there is one, or to run.
 */
export function holdUntilCommit<A, E, R>(
  transaction: Effect.Effect<A, E, R>,
  strip: ReadonlyArray<Context.Key<any, any>> = []
): {
  readonly held: Effect.Effect<A, E, R>
  readonly release: Effect.Effect<void>
} {
  const queue: CommitQueue = { work: [], strip }

  return {
    held: Effect.provideService(transaction, WaitingForCommit, Option.some(queue)),
    release: Effect.suspend(() => Effect.forEach(queue.work.splice(0), afterCommit, { discard: true })),
  }
}

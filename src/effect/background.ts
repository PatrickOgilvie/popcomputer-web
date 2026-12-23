import { Effect } from 'effect'
import { afterCommit } from './commit.js'
import {
  ExecutionContextService,
  type BackgroundEffectAllowed,
  type BackgroundForbiddenService,
} from './services.js'

/** Services that write to the HTTP response, which background work outlives. */
export type ResponseOutputService = BackgroundForbiddenService

const scheduleBackground = Effect.fn('Web.background')(function* <A, E, R>(
  operation: string,
  effect: Effect.Effect<A, E, R> & BackgroundEffectAllowed<R>
) {
  const execution = yield* ExecutionContextService

  // The route purges what its action named once the action succeeds, which
  // work in a Worker can outlive, so every scheduled piece of work purges what
  // it names itself.
  // Started inside dbTransaction, it waits for the commit, so it never runs
  // on a closed transaction or for writes that rolled back.
  yield* afterCommit(execution.schedule(operation, effect))
})

/**
 * Schedule an Effect as runtime-owned background work.
 *
 * It runs beside the action, after the response is finished, on every
 * runtime: a Worker keeps it alive with `waitUntil`, and elsewhere the request
 * completes once it has settled. Failures are observed and do not change the
 * response, and a cookie, header or flash value it writes is refused (both at
 * compile time and at runtime). The tags the work names with `purgeCache` are
 * purged once it succeeds.
 */
export function background<A, E, R>(
  operation: string,
  effect: Effect.Effect<A, E, R> & BackgroundEffectAllowed<R>
): Effect.Effect<void, never, ExecutionContextService | R> {
  return scheduleBackground(operation, effect)
}

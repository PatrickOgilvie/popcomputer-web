/**
 * Custom product events, declared once: each event's name and the schema of its
 * payload. Actions and jobs track them through the declaration; outside
 * Popcomputer each call is a zero-cost no-op, and inside Popcomputer sensitive
 * fields are stripped before leaving the worker. `setupWeb`'s `events` takes
 * the declaration, so `web.toJson()` lists each event and its payload schema.
 */

import { Effect, type Schema as S } from 'effect'
import { documentOf, standalone } from '../json-schema.js'
import type { WebEventJson } from '../web-json.js'
import { afterCommit } from './commit.js'
import { observeEventTracked } from './observer.js'
import { sensitiveFieldNamesOf } from './schema.js'
import type { BindingsService } from './services.js'

/** One custom product event definition: the Effect Schema describing its payload. */
export interface EventDefinition<Input extends S.Top = S.Top> {
  readonly schema: Input
}

/**
 * Declare one product event for `defineEvents`, typed by the schema of its payload.
 *
 * @example
 * export const events = defineEvents({
 *   exportDownloaded: event(S.Struct({ format: S.Literals(['csv', 'json']), rowCount: S.Int })),
 * })
 */
export function event<Input extends S.Top>(schema: Input): EventDefinition<Input> {
  return { schema }
}

/** An application's custom product events, as `defineEvents` declares them. */
export interface DeclaredEvents<
  Defs extends Record<string, EventDefinition> = Record<string, EventDefinition>,
> {
  /** Each declared event definition, by name. */
  readonly definitions: Defs
  /** Track one declared event from an action or job: `yield* events.track.planUpgraded({ plan: 'pro', annual: true })`. */
  readonly track: {
    readonly [K in keyof Defs]: (
      input: Defs[K]['schema']['Type']
    ) => Effect.Effect<void, never, BindingsService>
  }
  /** Export each event's name, JSON Schema payload, and sensitive field paths for `web.toJson()`. */
  readonly toJson: () => ReadonlyArray<WebEventJson>
}

/**
 * Declare custom product events once, in `src/events.ts`. Give the
 * declaration to `setupWeb` as `events`, and track events from actions or jobs
 * with `yield* events.track.<name>(input)`.
 *
 * @example
 * export const events = defineEvents({
 *   exportDownloaded: event(S.Struct({ format: S.Literals(['csv', 'json']), rowCount: S.Int })),
 *   planUpgraded: event(S.Struct({ plan: S.String, annual: S.Boolean })),
 * })
 *
 * yield* events.track.exportDownloaded({ format: 'csv', rowCount: rows.length })
 */
export function defineEvents<const Defs extends Record<string, EventDefinition>>(
  definitions: Defs
): DeclaredEvents<Defs> {
  const track = Object.fromEntries(
    Object.entries(definitions).map(([name, def]) => [
      name,
      (input: unknown) =>
        afterCommit(
          observeEventTracked({
            name,
            schema: def.schema,
            input,
          })
        ).pipe(Effect.withSpan('Web.eventTrack', { attributes: { event: name } })),
    ])
  )

  return {
    definitions,
    // SAFETY: each entry passes its payload to `observeEventTracked` under that key's schema.
    track: track as DeclaredEvents<Defs>['track'],
    toJson: () =>
      Object.entries(definitions).map(([name, def]): WebEventJson => {
        const sensitiveFields = sensitiveFieldNamesOf(def.schema)

        return {
          name,
          payload: standalone(documentOf(def.schema)),
          ...(sensitiveFields.length > 0 && { sensitiveFields }),
        }
      }),
  }
}

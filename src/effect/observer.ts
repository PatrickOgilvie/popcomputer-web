/**
 * Optional runtime observer hook (`POPCOMPUTER_OBSERVER`).
 *
 * Injected by Popcomputer's host wrapper inside a Dynamic Worker. Applications
 * never declare it in `src/env.ts`; outside Popcomputer it is absent and every
 * hook is a zero-cost no-op.
 *
 * @internal
 */

import { Cause, Context, DateTime, Effect, Option, Predicate, Redacted, Schema as S } from 'effect'
import { observeOrLog } from './error-observer.js'
import { sensitiveFieldNamesOf, stripSensitiveFields } from './schema.js'
import { BindingsService, ExecutionContextService } from './services.js'

/** Binding name Popcomputer injects on the hosted Worker's env. */
export const POPCOMPUTER_OBSERVER_BINDING = 'POPCOMPUTER_OBSERVER'

/**
 * Optional host runtime observer binding (`POPCOMPUTER_OBSERVER`).
 * Popcomputer injects this inside Dynamic Workers; outside Popcomputer it is
 * absent and applications never declare it in `src/env.ts`.
 */
export interface PopcomputerObserverBinding {
  /**
   * A form an action accepted: a request whose method is not GET, HEAD or
   * OPTIONS, whose `action(form(Schema), ...)` decoded its input and
   * answered success, a redirect or a response below 400, once its
   * transaction committed and its purges ran. A failure the action answers
   * as one (`invalid(...)`, `notFound(...)`, a failed validation, a guard's
   * refusal, a rolled-back transaction) emits nothing, nor does a visitor
   * sent elsewhere with `redirectNow(...)`. An action that answers a domain
   * failure with a redirect of its own, such as `back()` with a flashed
   * error, answers success, so it emits: answer it with `invalid(...)` or
   * another failure to stay silent.
   *
   * `payload` is the input encoded by its schema, as a client sends it, made
   * JSON: no sensitive field (`sensitive(...)`, `password(...)`,
   * `currentPassword`, a `Redacted` one), and a file, as an `upload(...)`
   * field holds, as its `{ name, type, size }`, never its contents. Input
   * its schema cannot encode, through a one-way transformation, is the
   * decoded input made JSON, or no fields when the schema has a sensitive
   * one, which the transformation may have renamed.
   */
  formCommitted(event: {
    readonly routeId: string
    readonly path: string
    readonly method: string
    readonly payload: Readonly<Record<string, unknown>>
    readonly occurredAt: string
  }): Promise<void>
  mailSent(event: {
    readonly kind: string
    readonly to: string
    readonly input: Readonly<Record<string, unknown>>
    readonly subject: string
    readonly occurredAt: string
  }): Promise<void>
  aiCompleted(event: {
    readonly task: string
    readonly model: string
    readonly input: Readonly<Record<string, unknown>>
    readonly output: Readonly<Record<string, unknown>>
    readonly occurredAt: string
  }): Promise<void>
}

/**
 * Form input captured after validation so the route can emit
 * `formCommitted` once the action has succeeded: the decoded input, which
 * is encoded only when it is emitted.
 */
export interface ObservedFormRecord {
  readonly schema: S.Top
  readonly input: unknown
}

/** Per-request mutable cell holding the validated form submission, if any. */
export interface ObservedFormHolderCell {
  recorded?: ObservedFormRecord
}

/**
 * Request-scoped holder for validated form input. A route gives one only to
 * a request an observer's `formCommitted` would see; otherwise it is
 * `undefined`, and the input is neither kept nor encoded.
 */
export const ObservedFormHolder = Context.Reference<ObservedFormHolderCell | undefined>(
  '@popcomputer/web/ObservedFormHolder',
  { defaultValue: () => undefined }
)

/** Whether `bindings` carry an observer with `formCommitted`, so a route records its form's input. */
export const observesForms = (bindings: unknown): boolean => readObserverMethod(bindings, 'formCommitted') !== undefined

/** Convert an unknown value into a plain record for observer payloads. */
export function toPlainRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}

  const out: Record<string, unknown> = {}

  for (const [key, entry] of Object.entries(value)) {
    if (key === '__proto__') continue
    out[key] = entry
  }

  return out
}

/** What an observer is told of a file: never its contents. */
const fileMetadata = (blob: Blob): Record<string, unknown> => ({
  ...(blob instanceof File && { name: blob.name }),
  type: blob.type,
  size: blob.size,
})

/**
 * `value` as JSON carries it, as a plain record, except that a file or a
 * blob is its `{ name, type, size }`, a bigint its digits, and a `Redacted`
 * value is left out.
 */
function jsonRecordOf(value: unknown): Record<string, unknown> {
  const text = JSON.stringify(value, function (this: unknown, key: string, encoded: unknown): unknown {
    // The value before its toJSON, which a Redacted value has.
    const original: unknown = Predicate.isObject(this) ? Reflect.get(this, key) : encoded

    if (typeof Blob !== 'undefined' && original instanceof Blob) return fileMetadata(original)
    if (Redacted.isRedacted(original)) return undefined

    return typeof encoded === 'bigint' ? encoded.toString() : encoded
  })

  return text === undefined ? {} : toPlainRecord(JSON.parse(text))
}

/**
 * What an observer is given for `value`, a value of `schema`'s type: the
 * value encoded by the schema, made JSON by `jsonRecordOf`, without its
 * sensitive fields. It never fails or dies. A value the schema cannot
 * encode, as a one-way transformation's, is the value itself made JSON when
 * the schema declares no sensitive field, and no fields when it does, since
 * a transformation may have renamed one.
 */
export function observedRecord(schema: S.Top, value: unknown): Effect.Effect<Record<string, unknown>> {
  // SAFETY: the schemas observed, a form's, a mail kind's and an AI task's, need no services.
  const encode = S.encodeUnknownEffect(schema as S.Codec<unknown, unknown, never, never>)
  const decodedOnly = Effect.sync(() =>
    sensitiveFieldNamesOf(schema).length === 0 ? stripSensitiveFields(schema, jsonRecordOf(value)) : {}
  )

  return Effect.suspend(() => encode(value)).pipe(
    Effect.map((encoded) => stripSensitiveFields(schema, jsonRecordOf(encoded))),
    Effect.catchCause(() => decodedOnly),
    Effect.catchCause(() => Effect.succeed({}))
  )
}

function readObserverCandidate(bindings: unknown): unknown {
  if (typeof bindings !== 'object' || bindings === null) return undefined

  return Object.getOwnPropertyDescriptor(bindings, POPCOMPUTER_OBSERVER_BINDING)?.value
}

function readObserverMethod<Name extends keyof PopcomputerObserverBinding>(
  bindings: unknown,
  method: Name
): { readonly observer: PopcomputerObserverBinding; readonly fn: PopcomputerObserverBinding[Name] } | undefined {
  const candidate = readObserverCandidate(bindings)

  if (!Predicate.isObject(candidate)) return undefined

  const fn = Reflect.get(candidate, method)

  if (typeof fn !== 'function') return undefined

  return {
    // SAFETY: We verified `candidate` is an object and `candidate[method]` is a function.
    observer: candidate as unknown as PopcomputerObserverBinding,
    // SAFETY: Verified as function above.
    fn: fn as unknown as PopcomputerObserverBinding[Name],
  }
}

function dispatchObserver(
  operation: string,
  metadata: Readonly<Record<string, string>>,
  failureMessage: string,
  call: () => Promise<void>
): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    const notify = Effect.tryPromise({
      try: () => Promise.resolve(call()),
      catch: (cause) => cause,
    }).pipe(
      Effect.catchCause((cause) =>
        observeOrLog(
          {
            source: 'framework',
            handling: 'handled',
            kind: 'failure',
            error: Cause.squash(cause),
            metadata: { operation, ...metadata },
          },
          failureMessage
        )
      )
    )

    const exec = yield* Effect.serviceOption(ExecutionContextService)

    if (Option.isSome(exec)) {
      yield* exec.value.schedule(operation, notify)
    } else {
      yield* notify
    }
  }).pipe(Effect.ignoreCause)
}

/**
 * Emit `formCommitted` after a route handler and its cache purges succeed.
 * Strips sensitive fields before dispatching.
 */
export function observeFormCommitted(
  route: { readonly name?: string; readonly method: string; readonly routePath: string },
  recorded: ObservedFormRecord
): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    const maybeBindings = yield* Effect.serviceOption(BindingsService)

    if (Option.isNone(maybeBindings)) return

    const target = readObserverMethod(maybeBindings.value, 'formCommitted')

    if (target === undefined) return

    const routeId = route.name ?? `${route.method} ${route.routePath}`
    const payload = yield* observedRecord(recorded.schema, recorded.input)
    const occurredAt = yield* DateTime.now.pipe(Effect.map(DateTime.formatIso))

    yield* dispatchObserver(
      'popcomputer.observe.form',
      { routeId },
      'Popcomputer observer formCommitted failed',
      () => target.fn.call(target.observer, {
        routeId,
        path: route.routePath,
        method: route.method,
        payload,
        occurredAt,
      })
    )
  }).pipe(Effect.ignoreCause)
}

/**
 * Emit `mailSent` after an email send succeeds (and transaction commits, if any).
 * Strips sensitive fields from `input` before dispatching.
 */
export function observeMailSent(event: {
  readonly kind: string
  readonly to: string
  readonly schema: S.Top
  readonly input: unknown
  readonly subject: string
}): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    const maybeBindings = yield* Effect.serviceOption(BindingsService)

    if (Option.isNone(maybeBindings)) return

    const target = readObserverMethod(maybeBindings.value, 'mailSent')

    if (target === undefined) return

    const input = stripSensitiveFields(event.schema, toPlainRecord(event.input))
    const occurredAt = yield* DateTime.now.pipe(Effect.map(DateTime.formatIso))

    yield* dispatchObserver(
      'popcomputer.observe.mail',
      { kind: event.kind },
      'Popcomputer observer mailSent failed',
      () => target.fn.call(target.observer, {
        kind: event.kind,
        to: event.to,
        input,
        subject: event.subject,
        occurredAt,
      })
    )
  }).pipe(Effect.ignoreCause)
}

/**
 * Emit `aiCompleted` after an AI task decodes successfully (and transaction
 * commits, if any). Strips sensitive fields from `input` by the task's
 * `takes`, and from `output`, the decoded answer, encoded only when an
 * observer is bound, by its `gives`.
 */
export function observeAiCompleted(event: {
  readonly task: string
  readonly model: string
  readonly takes: S.Top
  readonly input: unknown
  readonly gives: S.Top
  readonly output: unknown
}): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    const maybeBindings = yield* Effect.serviceOption(BindingsService)

    if (Option.isNone(maybeBindings)) return

    const target = readObserverMethod(maybeBindings.value, 'aiCompleted')

    if (target === undefined) return

    const input = stripSensitiveFields(event.takes, toPlainRecord(event.input))
    const output = yield* observedRecord(event.gives, event.output)
    const occurredAt = yield* DateTime.now.pipe(Effect.map(DateTime.formatIso))

    yield* dispatchObserver(
      'popcomputer.observe.ai',
      { task: event.task },
      'Popcomputer observer aiCompleted failed',
      () => target.fn.call(target.observer, {
        task: event.task,
        model: event.model,
        input,
        output,
        occurredAt,
      })
    )
  }).pipe(Effect.ignoreCause)
}

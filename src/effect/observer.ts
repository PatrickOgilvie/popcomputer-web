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
import { ErrorCodes } from './error-catalog.js'
import {
  ObservedDefenseHolder,
  observeOrLog,
  readAuthUserId,
  resolveObservedUserId,
  type ObservedWebRequestContext,
} from './error-observer.js'
import { sensitiveFieldNamesOf, stripSensitiveFields } from './schema.js'
import { AuthUserService, BindingsService, ExecutionContextService } from './services.js'

export { ObservedDefenseHolder, type ObservedWebRequestContext }

/** Binding name Popcomputer injects on the hosted Worker's env. */
export const POPCOMPUTER_OBSERVER_BINDING = 'POPCOMPUTER_OBSERVER'

/** Why the framework refused a request, reported to `POPCOMPUTER_OBSERVER.requestCompleted`. */
export type RefusalKind =
  | 'unknown_route'
  | 'missing_record'
  | 'sign_in_refused'
  | 'sign_in_failed'
  | 'unauthorized'
  | 'forbidden'
  | 'origin_refused'
  | 'invalid_input'
  | 'source_conflict'
  | 'body_too_large'
  | 'rate_limited'

/** Request-level observation emitted synchronously at response completion when `requestCompleted` is bound. */
export interface PopcomputerRequestObservedEvent {
  readonly routeId?: string
  readonly routePath?: string
  readonly method: string
  readonly status: number
  readonly answers?: 'page' | 'json'
  readonly visitors?: 'anyone' | 'signed-in' | 'guests'
  readonly sensitive?: boolean
  readonly refusal?: RefusalKind
  readonly signals: {
    readonly undeclaredFields: ReadonlyArray<string>
    readonly malformedParams: ReadonlyArray<string>
    readonly guardRefused: boolean
    readonly noted: ReadonlyArray<{ readonly name: string; readonly key?: string }>
  }
  readonly userId?: string
}

/** Post-response observation emitted inside `waitUntil` when an `ownedBy` miss exists under another owner. */
export interface PopcomputerForeignRecordEvent {
  readonly routeId?: string
  readonly routePath: string
  readonly method: string
  readonly key: string
  readonly userId: string
}

/** Server error observation forwarded from `EffectErrorObserverService` / `observeOrLog` when `errorObserved` is bound. */
export interface PopcomputerErrorObservedEvent {
  readonly source: 'framework' | 'user'
  readonly handling: 'unhandled' | 'handled'
  readonly kind: 'failure' | 'defect'
  readonly name: string
  readonly message: string
  readonly stack?: string
  readonly code?: string
  readonly tag?: string
  readonly category?: string
  readonly httpStatus?: number
  readonly routeId?: string
  readonly routePath?: string
  readonly method?: string
  readonly requestId?: string
  readonly userId?: string
  readonly metadata?: Readonly<Record<string, string | number | boolean | null>>
  readonly occurredAt: string
}

/** Custom product event observation emitted by `events.track.<name>(input)` when `eventTracked` is bound. */
export interface PopcomputerProductEventObserved {
  readonly event: string
  readonly payload: Readonly<Record<string, unknown>>
  readonly userId?: string
  readonly routeId?: string
  readonly requestId?: string
  readonly occurredAt: string
}

/** Normalized severity level emitted to `POPCOMPUTER_OBSERVER.logObserved`. */
export type PopcomputerLogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal'

/** Structured log observation emitted from Effect's `Logger` when `logObserved` is bound. */
export interface PopcomputerLogObservedEvent {
  readonly level: PopcomputerLogLevel
  readonly severityNumber: number
  readonly message: string
  readonly attributes?: Readonly<Record<string, string | number | boolean | null>>
  readonly spans?: ReadonlyArray<{ readonly name: string; readonly durationMs: number }>
  readonly routeId?: string
  readonly routePath?: string
  readonly method?: string
  readonly requestId?: string
  readonly userId?: string
  readonly occurredAt: string
}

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
  requestCompleted?(event: PopcomputerRequestObservedEvent): Promise<void>
  observeForeignRecord?(event: PopcomputerForeignRecordEvent): Promise<void>
  errorObserved?(event: PopcomputerErrorObservedEvent): Promise<void>
  eventTracked?(event: PopcomputerProductEventObserved): Promise<void>
  logObserved?(event: PopcomputerLogObservedEvent): Promise<void>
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

/** Per-request mutable cell capturing validation signals only when `requestCompleted` is bound. */
export interface ObservedValidationHolderCell {
  undeclaredFields?: string[]
  input?: Readonly<Record<string, unknown>>
}

/**
 * Request-scoped holder for validation observation. A route gives one only
 * when `POPCOMPUTER_OBSERVER.requestCompleted` is bound; otherwise it is
 * `undefined`, and neither undeclared fields nor raw input are kept.
 */
export const ObservedValidationHolder = Context.Reference<ObservedValidationHolderCell | undefined>(
  '@popcomputer/web/ObservedValidationHolder',
  { defaultValue: () => undefined }
)

/** Whether `bindings` carry an observer with `requestCompleted`. */
export const observesRequests = (bindings: unknown): boolean => readObserverMethod(bindings, 'requestCompleted') !== undefined

/** Whether `bindings` carry an observer with `observeForeignRecord`. */
export const observesForeignRecords = (bindings: unknown): boolean => readObserverMethod(bindings, 'observeForeignRecord') !== undefined

/** Whether `bindings` carry an observer with `logObserved`. */
export const observesLogs = (bindings: unknown): boolean => readObserverMethod(bindings, 'logObserved') !== undefined

const DEFENSE_NOTES_MOST = 16
const INPUT_GUESSED_SIGNAL = 'input.guessed'

/** Hex-encoded SHA-256 digest via WebCrypto so sensitive signal keys are never kept raw. */
export function sha256Hex(text: string): Promise<string> {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then((buffer) =>
    [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  )
}

/** Note a defense signal on `webCtx`, SHA-256 hashing `rawKey` when provided (capped at 16 entries). */
export function noteDefenseSignal(
  webCtx: ObservedWebRequestContext,
  name: string,
  rawKey?: string
): Promise<void> {
  const notes = (webCtx.defenseNoted ??= [])

  if (notes.length >= DEFENSE_NOTES_MOST) return Promise.resolve()

  if (rawKey === undefined) {
    notes.push({ name })

    return Promise.resolve()
  }

  return sha256Hex(rawKey).then((key) => {
    if (notes.length < DEFENSE_NOTES_MOST) notes.push({ name, key })
  })
}

function refusedFieldsOf(error: unknown, params: Readonly<Record<string, string>>): ReadonlyArray<string> | undefined {
  if (Predicate.isTagged(error, 'ValidationError')) {
    if (Reflect.get(error, 'code') !== undefined) return undefined

    const errors: unknown = Reflect.get(error, 'errors')

    return Predicate.isObject(errors) ? Object.keys(errors).map((field) => field.split('.')[0] ?? field) : []
  }

  if (Predicate.isTagged(error, 'NotFoundError')) {
    const resource: unknown = Reflect.get(error, 'resource')

    return Predicate.isString(resource) && Object.hasOwn(params, resource) ? undefined : []
  }

  return undefined
}

/**
 * Note `input.guessed` when an action refuses submitted values with an un-coded
 * `ValidationError` or an action `NotFoundError`. No-op unless `defenseInput` was captured.
 */
export function noteRefusedInput(webCtx: ObservedWebRequestContext, error: unknown): Promise<void> {
  const input = webCtx.defenseInput
  const refused = input === undefined ? undefined : refusedFieldsOf(error, webCtx.defenseRouteParams ?? {})

  if (input === undefined || refused === undefined) return Promise.resolve()

  const named = [...new Set(refused)].filter((field) => Object.hasOwn(input, field))
  const fields = (named.length > 0 ? named : Object.keys(input)).sort()

  if (fields.length === 0) return Promise.resolve()

  const route = webCtx.defenseRoute
  const rawPayload = fields
    .map((field) => {
      const value = input[field]
      const text = typeof value === 'string' ? value : JSON.stringify(value) ?? ''

      return `${field}=${text}`
    })
    .join('&')

  return noteDefenseSignal(webCtx, INPUT_GUESSED_SIGNAL, `${route?.routeId ?? ''} ${route?.routePath ?? ''} ${rawPayload}`)
}

/** Map a typed framework error to its `RefusalKind`, or `undefined` when it is not a client refusal. */
export function refusalOfError(error: unknown): RefusalKind | undefined {
  if (!Predicate.hasProperty(error, '_tag')) return undefined

  switch (error._tag) {
    case 'NotFoundError':
      return Predicate.hasProperty(error, 'resource') && error.resource === 'page' ? 'unknown_route' : 'missing_record'
    case 'UnauthorizedError':
      return 'unauthorized'
    case 'ForbiddenError':
      return 'forbidden'
    case 'ValidationError': {
      const code = Predicate.hasProperty(error, 'code') ? error.code : undefined

      if (code === ErrorCodes.VAL_007_BODY_TOO_LARGE) return 'body_too_large'
      if (code === ErrorCodes.VAL_006_SOURCE_CONFLICT) return 'source_conflict'

      return 'invalid_input'
    }
    case 'AuthRateLimitError':
      return Predicate.hasProperty(error, 'limitedBy') && error.limitedBy === 'account' ? undefined : 'sign_in_refused'
    case 'HttpError': {
      const status: unknown = Predicate.hasProperty(error, 'status') ? error.status : undefined

      return status === 413 ? 'body_too_large' : status === 429 ? 'rate_limited' : undefined
    }
    default:
      return undefined
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (typeof value === 'object' || typeof value === 'function') && value !== null && typeof Reflect.get(value, 'then') === 'function'
}

/**
 * Emit `POPCOMPUTER_OBSERVER.requestCompleted` synchronously (awaiting only if
 * it returns a Promise) before the response is returned. Guarantees at most one
 * emission per request and zero work when `requestCompleted` is unbound.
 */
export function emitRequestCompleted(
  bindings: unknown,
  webCtx: ObservedWebRequestContext,
  method: string,
  status: number
): Promise<void> {
  if (webCtx.defenseEmitted === true) return Promise.resolve()

  const target = readObserverMethod(bindings, 'requestCompleted')

  if (target === undefined) return Promise.resolve()

  webCtx.defenseEmitted = true
  webCtx.defenseInput = undefined

  const route = webCtx.defenseRoute
  const userId = resolveObservedUserId(webCtx)
  const event: PopcomputerRequestObservedEvent = {
    ...(route !== undefined && {
      ...(route.routeId !== undefined && { routeId: route.routeId }),
      routePath: route.routePath,
      answers: route.answers,
      visitors: route.visitors,
      ...(route.sensitive === true && { sensitive: true }),
    }),
    method,
    status,
    ...(webCtx.defenseRefusal !== undefined && { refusal: webCtx.defenseRefusal }),
    signals: {
      undeclaredFields: webCtx.defenseUndeclaredFields ?? [],
      malformedParams: webCtx.defenseMalformedParams ?? [],
      guardRefused: webCtx.defenseGuardRefused === true,
      noted: webCtx.defenseNoted ?? [],
    },
    ...(userId !== undefined && { userId }),
  }

  const reportFailure = (cause: unknown): Promise<void> =>
    Effect.runPromise(
      observeOrLog(
        {
          source: 'framework',
          handling: 'handled',
          kind: 'failure',
          error: cause,
          metadata: {
            operation: 'popcomputer.observe.request',
            ...(event.routeId !== undefined && { routeId: event.routeId }),
          },
        },
        'Popcomputer observer requestCompleted failed'
      )
    )

  try {
    const result: unknown = target.fn.call(target.observer, event)

    return isPromiseLike(result) ? Promise.resolve(result).then(() => undefined, reportFailure) : Promise.resolve()
  } catch (cause) {
    return reportFailure(cause)
  }
}

/**
 * Emit `POPCOMPUTER_OBSERVER.observeForeignRecord` inside an already-scheduled
 * `waitUntil` task once an `ownedBy` miss is confirmed to belong to another owner.
 */
export function notifyForeignRecord(event: PopcomputerForeignRecordEvent): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    const maybeBindings = yield* Effect.serviceOption(BindingsService)

    if (Option.isNone(maybeBindings)) return

    const target = readObserverMethod(maybeBindings.value, 'observeForeignRecord')

    if (target === undefined) return

    yield* Effect.tryPromise({
      try: () => Promise.resolve(target.fn.call(target.observer, event)),
      catch: (cause) => cause,
    }).pipe(
      Effect.catchCause((cause) =>
        observeOrLog(
          {
            source: 'framework',
            handling: 'handled',
            kind: 'failure',
            error: Cause.squash(cause),
            metadata: {
              operation: 'popcomputer.observe.foreign_record',
              ...(event.routeId !== undefined && { routeId: event.routeId }),
            },
          },
          'Popcomputer observer observeForeignRecord failed'
        )
      )
    )
  }).pipe(Effect.ignoreCause)
}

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

/**
 * Read a bound method on `POPCOMPUTER_OBSERVER` from raw bindings, or `undefined` when absent.
 *
 * @internal
 */
export function readObserverMethod<Name extends keyof PopcomputerObserverBinding>(
  bindings: unknown,
  method: Name
): { readonly observer: PopcomputerObserverBinding; readonly fn: NonNullable<PopcomputerObserverBinding[Name]> } | undefined {
  const candidate = readObserverCandidate(bindings)

  if (!Predicate.isObject(candidate)) return undefined

  const fn = Reflect.get(candidate, method)

  if (typeof fn !== 'function') return undefined

  return {
    // SAFETY: We verified `candidate` is an object and `candidate[method]` is a function.
    observer: candidate as unknown as PopcomputerObserverBinding,
    // SAFETY: Verified as function above.
    fn: fn as unknown as NonNullable<PopcomputerObserverBinding[Name]>,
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

/**
 * Emit `eventTracked` after a custom product event commits (or immediately outside a
 * transaction). Strips sensitive fields using `observedRecord(schema, input)`
 * before dispatching, and requires only `BindingsService`.
 */
export function observeEventTracked(event: {
  readonly name: string
  readonly schema: S.Top
  readonly input: unknown
}): Effect.Effect<void, never, BindingsService> {
  return Effect.gen(function* () {
    const bindings = yield* BindingsService
    const target = readObserverMethod(bindings, 'eventTracked')

    if (target === undefined) return

    const payload = yield* observedRecord(event.schema, event.input)
    const maybeAuth = yield* Effect.serviceOption(AuthUserService)
    const maybeDefense = yield* Effect.serviceOption(ObservedDefenseHolder)
    const defense = Option.isSome(maybeDefense) ? maybeDefense.value : undefined
    const userId =
      (Option.isSome(maybeAuth) ? readAuthUserId(maybeAuth.value) : undefined) ??
      (defense !== undefined ? resolveObservedUserId(defense) : undefined)
    const routeId = defense?.defenseRoute?.routeId
    const occurredAt = yield* DateTime.now.pipe(Effect.map(DateTime.formatIso))

    yield* dispatchObserver(
      'popcomputer.observe.event',
      { event: event.name },
      'Popcomputer observer eventTracked failed',
      () =>
        target.fn.call(target.observer, {
          event: event.name,
          payload,
          ...(userId !== undefined && { userId }),
          ...(routeId !== undefined && { routeId }),
          occurredAt,
        })
    )
  }).pipe(Effect.ignoreCause)
}

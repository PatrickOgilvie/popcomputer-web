import { Cause, Context, DateTime, Effect, Option, Predicate } from 'effect'
import type { WebRequestContext } from '../request-context.js'
import type { StructuredError } from './error-types.js'
import type { PopcomputerErrorObservedEvent, PopcomputerObserverBinding } from './observer.js'
import { AuthUserService, BindingsService, ExecutionContextService, RequestService } from './services.js'

export type EffectErrorMetadata = Readonly<Record<
  string,
  string | number | boolean | null
>>

export interface EffectErrorEvent {
  readonly source: 'framework' | 'user'
  readonly handling: 'unhandled' | 'handled'
  readonly kind: 'failure' | 'defect'
  readonly error: unknown
  readonly structured?: StructuredError
  readonly metadata?: EffectErrorMetadata
}

export class EffectErrorObserverService extends Context.Service<EffectErrorObserverService, {
  readonly observe: (event: EffectErrorEvent) => Effect.Effect<void, never>
}>()('@popcomputer/web/EffectErrorObserver') {}

/** Per-request defense observation fields shared with `WebRequestContext<E>` without variance in `E`. */
export type ObservedWebRequestContext = Pick<
  WebRequestContext,
  | 'visitor'
  | 'authUser'
  | 'defenseObserved'
  | 'defenseRoute'
  | 'defenseRefusal'
  | 'defenseUndeclaredFields'
  | 'defenseMalformedParams'
  | 'defenseGuardDeciding'
  | 'defenseGuardRefused'
  | 'defenseNoted'
  | 'defenseInput'
  | 'defenseRouteParams'
  | 'defenseEmitted'
  | 'defenseUserId'
>

/**
 * Request-scoped holder exposing `WebRequestContext` to Effect auth and observer
 * seams when `POPCOMPUTER_OBSERVER.requestCompleted` is bound; otherwise `undefined`.
 */
export const ObservedDefenseHolder = Context.Reference<ObservedWebRequestContext | undefined>(
  '@popcomputer/web/ObservedDefenseHolder',
  { defaultValue: () => undefined }
)

/** Extract a stringified user id from an `AuthUser`-like record without assuming schema shape. */
export function readAuthUserId(authUser: unknown): string | undefined {
  if (!Predicate.isObject(authUser)) return undefined

  const user: unknown = Reflect.get(authUser, 'user')

  if (!Predicate.isObject(user)) return undefined

  const id: unknown = Reflect.get(user, 'id')

  if (typeof id === 'string' || typeof id === 'number' || typeof id === 'bigint') return String(id)

  return undefined
}

/** Resolve the observed user id from `ObservedWebRequestContext`. */
export function resolveObservedUserId(webCtx: ObservedWebRequestContext): string | undefined {
  const authUser: unknown = webCtx.visitor?._tag === 'Member' ? webCtx.visitor.user : webCtx.authUser

  return readAuthUserId(authUser) ?? webCtx.defenseUserId
}

const POPCOMPUTER_OBSERVER_BINDING = 'POPCOMPUTER_OBSERVER'
const MAX_STACK_BYTES = 8 * 1024
const MAX_ERROR_MESSAGE_LENGTH = 4096
const MAX_METADATA_KEYS = 32
const MAX_METADATA_VALUE_LENGTH = 512
const SENSITIVE_METADATA_KEY =
  /password|passphrase|secret|token|authorization|cookie|api[-_]?key|credential|session|private[-_]?key/i
const SERVER_ERROR_CATEGORIES: ReadonlySet<string> = new Set([
  'database',
  'configuration',
  'service',
  'internal',
])

const textEncoder = new TextEncoder()

const InsideHostErrorObserver = Context.Reference<boolean>(
  '@popcomputer/web/InsideHostErrorObserver',
  { defaultValue: () => false }
)

const activeErrorObservers = new WeakSet<object>()

function shouldForwardToHostObserver(event: EffectErrorEvent): boolean {
  if (event.kind === 'defect' || event.source === 'user') return true

  const structured = event.structured

  if (structured !== undefined) {
    if (structured.httpStatus >= 500) return true
    if (SERVER_ERROR_CATEGORIES.has(structured.category)) return true

    return false
  }

  return event.handling === 'unhandled'
}

function boundStack(stack: string | undefined): string | undefined {
  if (typeof stack !== 'string' || stack.length === 0) return undefined

  if (textEncoder.encode(stack).byteLength <= MAX_STACK_BYTES) return stack

  let end = Math.min(stack.length, MAX_STACK_BYTES)
  let sliced = stack.slice(0, end)

  while (textEncoder.encode(sliced).byteLength > MAX_STACK_BYTES && end > 0) {
    const overflow = textEncoder.encode(sliced).byteLength - MAX_STACK_BYTES

    end -= Math.max(1, Math.ceil(overflow / 3))
    if (end > 0) {
      const code = sliced.charCodeAt(end - 1)

      if (code >= 0xd800 && code <= 0xdbff) end -= 1
    }
    sliced = stack.slice(0, end)
  }

  return sliced
}

function truncateMessage(message: string): string {
  return message.length > MAX_ERROR_MESSAGE_LENGTH
    ? message.slice(0, MAX_ERROR_MESSAGE_LENGTH)
    : message
}

function extractErrorName(error: unknown, structured?: StructuredError): string {
  if (error instanceof Error && error.name.length > 0) return error.name

  if (Predicate.hasProperty(error, '_tag') && typeof error._tag === 'string' && error._tag.length > 0) {
    return error._tag
  }

  if (structured?.tag) return structured.tag

  if (Predicate.hasProperty(error, 'name') && typeof error.name === 'string' && error.name.length > 0) {
    return error.name
  }

  return 'Error'
}

function extractErrorMessage(error: unknown, structured?: StructuredError): string {
  if (error instanceof Error && error.message.length > 0) return truncateMessage(error.message)

  if (Predicate.hasProperty(error, 'message') && typeof error.message === 'string' && error.message.length > 0) {
    return truncateMessage(error.message)
  }

  if (structured?.message) return truncateMessage(structured.message)

  if (typeof error === 'string' && error.length > 0) return truncateMessage(error)

  return truncateMessage(String(error))
}

function sanitizeMetadata(
  metadata: EffectErrorMetadata | undefined
): EffectErrorMetadata | undefined {
  if (!Predicate.isObject(metadata) || Array.isArray(metadata)) return undefined

  const out: Record<string, string | number | boolean | null> = {}
  let count = 0

  for (const [key, value] of Object.entries(metadata)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    if (count >= MAX_METADATA_KEYS) break

    if (SENSITIVE_METADATA_KEY.test(key)) {
      out[key] = '[REDACTED]'
      count += 1
      continue
    }

    if (typeof value === 'string') {
      out[key] = value.length > MAX_METADATA_VALUE_LENGTH
        ? value.slice(0, MAX_METADATA_VALUE_LENGTH)
        : value
      count += 1
    } else if (typeof value === 'number') {
      out[key] = Number.isFinite(value) ? value : null
      count += 1
    } else if (typeof value === 'boolean' || value === null) {
      out[key] = value
      count += 1
    }
  }

  return count > 0 ? out : undefined
}

function readErrorObservedTarget(bindings: unknown): {
  readonly observer: PopcomputerObserverBinding
  readonly fn: NonNullable<PopcomputerObserverBinding['errorObserved']>
} | undefined {
  if (typeof bindings !== 'object' || bindings === null) return undefined

  const candidate: unknown = Object.getOwnPropertyDescriptor(bindings, POPCOMPUTER_OBSERVER_BINDING)?.value

  if (!Predicate.isObject(candidate)) return undefined

  const fn: unknown = Reflect.get(candidate, 'errorObserved')

  if (typeof fn !== 'function') return undefined

  return {
    // SAFETY: Verified `candidate` is an object and `candidate.errorObserved` is a function.
    observer: candidate as unknown as PopcomputerObserverBinding,
    // SAFETY: Verified as function above.
    fn: fn as unknown as NonNullable<PopcomputerObserverBinding['errorObserved']>,
  }
}

function invokeErrorObserved(
  target: {
    readonly observer: PopcomputerObserverBinding
    readonly fn: NonNullable<PopcomputerObserverBinding['errorObserved']>
  },
  observedEvent: PopcomputerErrorObservedEvent
): Promise<void> {
  if (activeErrorObservers.has(target.observer)) return Promise.resolve()

  activeErrorObservers.add(target.observer)

  try {
    return Promise.resolve(target.fn.call(target.observer, observedEvent))
  } finally {
    activeErrorObservers.delete(target.observer)
  }
}

function observeHostError(event: EffectErrorEvent): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    if (yield* InsideHostErrorObserver) return
    if (!shouldForwardToHostObserver(event)) return

    const maybeBindings = yield* Effect.serviceOption(BindingsService)

    if (Option.isNone(maybeBindings)) return

    const target = readErrorObservedTarget(maybeBindings.value)

    if (target === undefined) return

    const maybeAuth = yield* Effect.serviceOption(AuthUserService)
    const maybeDefense = yield* Effect.serviceOption(ObservedDefenseHolder)
    const maybeRequest = yield* Effect.serviceOption(RequestService)
    const defense = Option.isSome(maybeDefense) ? maybeDefense.value : undefined
    const structured = event.structured

    const name = extractErrorName(event.error, structured)
    const message = extractErrorMessage(event.error, structured)
    const stack = boundStack(event.error instanceof Error ? event.error.stack : undefined)
    const tag =
      structured?.tag ??
      (Predicate.hasProperty(event.error, '_tag') && typeof event.error._tag === 'string'
        ? event.error._tag
        : undefined)
    const routeId = defense?.defenseRoute?.routeId
    const routePath = structured?.context.route?.path ?? defense?.defenseRoute?.routePath
    const method =
      structured?.context.route?.method ??
      (Option.isSome(maybeRequest) ? maybeRequest.value.method : undefined)
    const requestId = structured?.requestId
    const userId =
      (Option.isSome(maybeAuth) ? readAuthUserId(maybeAuth.value) : undefined) ??
      (defense !== undefined ? resolveObservedUserId(defense) : undefined)
    const metadata = sanitizeMetadata(event.metadata)
    const occurredAt = yield* DateTime.now.pipe(Effect.map(DateTime.formatIso))

    const observedEvent: PopcomputerErrorObservedEvent = {
      source: event.source,
      handling: event.handling,
      kind: event.kind,
      name,
      message,
      ...(stack !== undefined && { stack }),
      ...(structured?.code !== undefined && { code: structured.code }),
      ...(tag !== undefined && { tag }),
      ...(structured?.category !== undefined && { category: structured.category }),
      ...(structured?.httpStatus !== undefined && { httpStatus: structured.httpStatus }),
      ...(routeId !== undefined && { routeId }),
      ...(routePath !== undefined && { routePath }),
      ...(method !== undefined && { method }),
      ...(requestId !== undefined && { requestId }),
      ...(userId !== undefined && { userId }),
      ...(metadata !== undefined && { metadata }),
      occurredAt,
    }

    const notify = Effect.tryPromise({
      try: () => invokeErrorObserved(target, observedEvent),
      catch: (cause) => cause,
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError('Popcomputer observer errorObserved failed', Cause.squash(cause))
      ),
      Effect.provideService(InsideHostErrorObserver, true),
      Effect.ignoreCause
    )

    const exec = yield* Effect.serviceOption(ExecutionContextService)

    if (Option.isSome(exec)) {
      yield* exec.value.schedule('popcomputer.observe.error', notify).pipe(
        Effect.provideService(InsideHostErrorObserver, true)
      )
    } else {
      yield* notify
    }
  }).pipe(Effect.ignoreCause)
}

export function observeEffectErrorEvent(
  event: EffectErrorEvent
): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    const maybeObserver = yield* Effect.serviceOption(EffectErrorObserverService)

    if (Option.isSome(maybeObserver)) {
      yield* maybeObserver.value.observe(event).pipe(Effect.ignoreCause)
    }

    yield* observeHostError(event)
  }).pipe(Effect.ignoreCause)
}

/**
 * Observe a failure the request's response does not show, such as failed
 * background work or a cache store the cache recovered from. Without an
 * observer it is logged through Effect's logger, so it is never silent: an
 * unhandled failure as an error, a handled one as a warning.
 */
export function observeOrLog(
  event: EffectErrorEvent,
  message: string
): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    const maybeObserver = yield* Effect.serviceOption(EffectErrorObserverService)

    if (Option.isSome(maybeObserver)) {
      yield* maybeObserver.value.observe(event).pipe(Effect.ignoreCause)
    } else {
      const log = event.handling === 'unhandled' ? Effect.logError : Effect.logWarning

      yield* log(message, event.error).pipe(Effect.annotateLogs({ ...event.metadata }))
    }

    yield* observeHostError(event)
  }).pipe(Effect.ignoreCause)
}

export function reportEffectError(
  cause: unknown
): Effect.Effect<void, never>
export function reportEffectError(
  cause: unknown,
  options: {
    readonly metadata?: EffectErrorMetadata
  }
): Effect.Effect<void, never>
export function reportEffectError(
  cause: unknown,
  options?: {
    readonly metadata?: EffectErrorMetadata
  }
): Effect.Effect<void, never> {
  return observeEffectErrorEvent({
    source: 'user',
    handling: 'handled',
    kind: 'failure',
    error: cause,
    metadata: options?.metadata,
  })
}

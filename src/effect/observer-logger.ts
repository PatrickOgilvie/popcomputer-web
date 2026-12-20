/**
 * Effect `Logger` bridge for `POPCOMPUTER_OBSERVER.logObserved`.
 *
 * Automatically installed by `@popcomputer/web`'s route, job, scheduled, queue,
 * and workflow runtimes when `POPCOMPUTER_OBSERVER.logObserved` is bound.
 * Outside Popcomputer (when unbound), returns `undefined` / `Layer.empty` with
 * zero runtime overhead.
 */

import { Cause, Context, Layer, Logger, Option, Redacted, References, type LogLevel } from 'effect'
import {
  ObservedDefenseHolder,
  readAuthUserId,
  resolveObservedUserId,
  type ObservedWebRequestContext,
} from './error-observer.js'
import {
  readObserverMethod,
  type PopcomputerLogLevel,
  type PopcomputerLogObservedEvent,
  type PopcomputerObserverBinding,
} from './observer.js'
import {
  AuthUserService,
  ExecutionContextService,
  RequestService,
  type ExecutionContextClient,
} from './services.js'

const MAX_LOG_MESSAGE_LENGTH = 4096
const MAX_ATTRIBUTE_KEYS = 32
const MAX_ATTRIBUTE_VALUE_LENGTH = 512
const MAX_CAUSE_LENGTH = 4096
const MAX_FLATTEN_DEPTH = 3
const MAX_LOG_SPANS = 16
const MAX_SPAN_NAME_LENGTH = 256
const MAX_REQUEST_ID_LENGTH = 128

const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

const activeLogObservers = new WeakSet<object>()

/** Optional static request/job context supplied when constructing the observer logger. */
export interface ObserverLoggerContext {
  readonly routeId?: string
  readonly routePath?: string
  readonly method?: string
  readonly requestId?: string
  readonly webCtx?: ObservedWebRequestContext
  /**
   * Set `false` for non-HTTP jobs (`routes.run`, `scheduled`, `queue`, `workflow`)
   * so synthetic Hono request placeholders do not stamp `method: 'GET'`.
   */
  readonly isRequest?: boolean
}

type LogObservedTarget = {
  readonly observer: PopcomputerObserverBinding
  readonly fn: NonNullable<PopcomputerObserverBinding['logObserved']>
}

type MappedLevel = {
  readonly level: PopcomputerLogLevel
  readonly severityNumber: number
}

function mapLogLevel(logLevel: LogLevel.LogLevel): MappedLevel | undefined {
  switch (logLevel) {
    case 'Trace':
    case 'All':
      return { level: 'trace', severityNumber: 1 }
    case 'Debug':
      return { level: 'debug', severityNumber: 5 }
    case 'Info':
      return { level: 'info', severityNumber: 9 }
    case 'Warn':
      return { level: 'warn', severityNumber: 13 }
    case 'Error':
      return { level: 'error', severityNumber: 17 }
    case 'Fatal':
      return { level: 'fatal', severityNumber: 21 }
    case 'None':
      return undefined
  }
}

function truncate(text: string, maxLength: number): string {
  return text.length > maxLength ? text.slice(0, maxLength) : text
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false

  const proto: unknown = Object.getPrototypeOf(value)

  return proto === Object.prototype || proto === null
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof Reflect.get(value, 'then') === 'function'
  )
}

function blobMetadata(blob: Blob): Record<string, unknown> {
  return {
    ...(blob instanceof File && { name: blob.name }),
    type: blob.type,
    size: blob.size,
  }
}

function safeJsonStringify(value: unknown): string | undefined {
  if (Redacted.isRedacted(value)) return undefined

  const ancestors: unknown[] = []

  try {
    return JSON.stringify(value, function (this: unknown, key: string, encoded: unknown): unknown {
      const original: unknown = typeof this === 'object' && this !== null && key !== '' ? Reflect.get(this, key) : encoded

      if (Redacted.isRedacted(original)) return undefined
      if (typeof Blob !== 'undefined' && original instanceof Blob) return blobMetadata(original)
      if (typeof original === 'bigint') return original.toString()

      if (typeof encoded === 'object' && encoded !== null) {
        while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
          ancestors.pop()
        }
        if (ancestors.includes(encoded)) return '[Circular]'
        ancestors.push(encoded)
      }

      return encoded
    })
  } catch {
    return undefined
  }
}

function formatMessagePart(part: unknown): string | undefined {
  if (part === undefined) return undefined
  if (Redacted.isRedacted(part)) return '[REDACTED]'
  if (typeof part === 'string') return part
  if (typeof part === 'number' || typeof part === 'boolean' || typeof part === 'bigint') return String(part)
  if (part === null) return 'null'
  if (part instanceof Error) return part.message.length > 0 ? `${part.name}: ${part.message}` : part.name
  if (typeof part === 'symbol') return String(part)
  if (typeof part === 'function') return part.name.length > 0 ? `[Function: ${part.name}]` : '[Function]'
  if (typeof Blob !== 'undefined' && part instanceof Blob) {
    return safeJsonStringify(blobMetadata(part)) ?? '[Blob]'
  }

  return safeJsonStringify(part) ?? String(part)
}

function formatLogMessage(message: unknown, causeText: string | undefined): string {
  const parts = Array.isArray(message) ? message : [message]
  const rendered: string[] = []

  for (const part of parts) {
    const text = formatMessagePart(part)

    if (text !== undefined && text.length > 0) {
      rendered.push(text)
    }
  }

  if (rendered.length > 0) {
    return truncate(rendered.join(' '), MAX_LOG_MESSAGE_LENGTH)
  }

  if (causeText !== undefined) {
    const firstLine = causeText.split('\n').find((line) => line.trim().length > 0)?.trim()

    if (firstLine !== undefined && firstLine.length > 0) {
      return truncate(firstLine, MAX_LOG_MESSAGE_LENGTH)
    }
  }

  return ''
}

function safeCausePretty(cause: Cause.Cause<unknown>): string | undefined {
  if (cause.reasons.length === 0) return undefined

  try {
    const rendered = Cause.pretty(cause).trim()

    return rendered.length > 0 ? rendered : undefined
  } catch {
    return undefined
  }
}

function extractAttributes(
  annotations: Readonly<Record<string, unknown>>,
  causeText: string | undefined
): Readonly<Record<string, string | number | boolean | null>> | undefined {
  const out: Record<string, string | number | boolean | null> = {}
  let count = 0
  const seen = new WeakSet<object>()

  const writeEntry = (key: string, value: unknown, depth: number): void => {
    if (count >= MAX_ATTRIBUTE_KEYS) return
    if (key.length === 0 || UNSAFE_KEYS.has(key)) return
    if (value === undefined || Redacted.isRedacted(value)) return

    if (typeof value === 'string') {
      out[key] = truncate(value, MAX_ATTRIBUTE_VALUE_LENGTH)
      count += 1
      return
    }

    if (typeof value === 'number') {
      out[key] = Number.isFinite(value) ? value : null
      count += 1
      return
    }

    if (typeof value === 'boolean' || value === null) {
      out[key] = value
      count += 1
      return
    }

    if (typeof value === 'bigint') {
      out[key] = truncate(value.toString(), MAX_ATTRIBUTE_VALUE_LENGTH)
      count += 1
      return
    }

    if (value instanceof Date) {
      out[key] = Number.isNaN(value.getTime()) ? null : value.toISOString()
      count += 1
      return
    }

    if (value instanceof Error) {
      const formatted = value.message.length > 0 ? `${value.name}: ${value.message}` : value.name

      out[key] = truncate(formatted, MAX_ATTRIBUTE_VALUE_LENGTH)
      count += 1
      return
    }

    if (typeof Blob !== 'undefined' && value instanceof Blob) {
      const serialized = safeJsonStringify(blobMetadata(value))

      if (serialized !== undefined) {
        out[key] = truncate(serialized, MAX_ATTRIBUTE_VALUE_LENGTH)
        count += 1
      }
      return
    }

    if (isPlainObject(value)) {
      if (seen.has(value)) {
        out[key] = '[Circular]'
        count += 1
        return
      }

      if (depth < MAX_FLATTEN_DEPTH) {
        seen.add(value)
        try {
          for (const [childKey, childValue] of Object.entries(value)) {
            if (count >= MAX_ATTRIBUTE_KEYS) break
            if (childKey.length === 0 || UNSAFE_KEYS.has(childKey)) continue
            writeEntry(`${key}.${childKey}`, childValue, depth + 1)
          }
        } finally {
          seen.delete(value)
        }
        return
      }

      const serialized = safeJsonStringify(value)

      if (serialized !== undefined) {
        out[key] = truncate(serialized, MAX_ATTRIBUTE_VALUE_LENGTH)
        count += 1
      }
      return
    }

    if (typeof value === 'object') {
      const serialized = safeJsonStringify(value)

      if (serialized !== undefined) {
        out[key] = truncate(serialized, MAX_ATTRIBUTE_VALUE_LENGTH)
        count += 1
      }
      return
    }

    if (typeof value === 'symbol') {
      out[key] = truncate(String(value), MAX_ATTRIBUTE_VALUE_LENGTH)
      count += 1
    }
  }

  for (const [key, value] of Object.entries(annotations)) {
    if (count >= MAX_ATTRIBUTE_KEYS) break
    writeEntry(key, value, 0)
  }

  if (causeText !== undefined && causeText.length > 0) {
    out.cause = truncate(causeText, MAX_CAUSE_LENGTH)
    count += 1
  }

  return count > 0 ? out : undefined
}

function extractSpans(
  rawSpans: ReadonlyArray<readonly [label: string, timestamp: number]>,
  now: number
): ReadonlyArray<{ readonly name: string; readonly durationMs: number }> | undefined {
  if (rawSpans.length === 0) return undefined

  const spans: Array<{ readonly name: string; readonly durationMs: number }> = []
  const limit = Math.min(rawSpans.length, MAX_LOG_SPANS)

  for (let i = 0; i < limit; i += 1) {
    const entry = rawSpans[i]

    if (entry === undefined) continue

    const [label, startedAt] = entry
    const elapsed = now - startedAt

    spans.push({
      name: truncate(label, MAX_SPAN_NAME_LENGTH),
      durationMs: Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0,
    })
  }

  return spans.length > 0 ? spans : undefined
}

function readStringAnnotation(
  annotations: Readonly<Record<string, unknown>>,
  key: string
): string | undefined {
  if (!Object.hasOwn(annotations, key)) return undefined

  const value = annotations[key]

  if (Redacted.isRedacted(value) || typeof value !== 'string') return undefined

  const trimmed = value.trim()

  return trimmed.length > 0 ? truncate(trimmed, MAX_REQUEST_ID_LENGTH) : undefined
}

function dispatchLog(
  target: LogObservedTarget,
  event: PopcomputerLogObservedEvent,
  exec: ExecutionContextClient | undefined
): void {
  if (activeLogObservers.has(target.observer)) return

  activeLogObservers.add(target.observer)

  let result: unknown

  try {
    result = target.fn.call(target.observer, event)
  } catch {
    return
  } finally {
    activeLogObservers.delete(target.observer)
  }

  if (!isPromiseLike(result)) return

  const settled = Promise.resolve(result).then(
    () => undefined,
    () => undefined
  )

  if (exec !== undefined) {
    try {
      exec.waitUntil(settled)
    } catch {
      // Best-effort: never fail logging if waitUntil is unavailable.
    }
  }
}

/**
 * Read a request correlation id directly from the raw Web `Request` headers
 * without touching `RequestService` (so static page caching stays unaffected).
 */
export function readRequestId(request: Request): string | undefined {
  const value = request.headers.get('x-pop-request-id') ?? request.headers.get('x-request-id')

  if (value === null) return undefined

  const trimmed = value.trim()

  return trimmed.length > 0 ? truncate(trimmed, MAX_REQUEST_ID_LENGTH) : undefined
}

/**
 * Create a lightweight Effect `Logger` forwarding logs to
 * `POPCOMPUTER_OBSERVER.logObserved`, or `undefined` when `logObserved` is not
 * bound (zero cost outside Popcomputer).
 */
export function createObserverLogger(
  bindings: unknown,
  context?: ObserverLoggerContext
): Logger.Logger<unknown, void> | undefined {
  const target = readObserverMethod(bindings, 'logObserved')

  if (target === undefined) return undefined

  return Logger.make<unknown, void>((options) => {
    const mapped = mapLogLevel(options.logLevel)

    if (mapped === undefined) return

    const annotations = options.fiber.getRef(References.CurrentLogAnnotations)
    const rawSpans = options.fiber.getRef(References.CurrentLogSpans)
    const causeText = safeCausePretty(options.cause)
    const message = formatLogMessage(options.message, causeText)
    const attributes = extractAttributes(annotations, causeText)
    const spans = extractSpans(rawSpans, options.date.getTime())

    const defense = options.fiber.getRef(ObservedDefenseHolder)
    const maybeAuth = Context.getOption(options.fiber.context, AuthUserService)
    const maybeRequest = Context.getOption(options.fiber.context, RequestService)
    const maybeExec = Context.getOption(options.fiber.context, ExecutionContextService)

    const routeId = defense?.defenseRoute?.routeId ?? context?.routeId
    const routePath = defense?.defenseRoute?.routePath ?? context?.routePath
    const method =
      context?.method ??
      (context?.isRequest === false
        ? undefined
        : Option.isSome(maybeRequest)
          ? maybeRequest.value.method
          : undefined)
    const requestId = context?.requestId ?? readStringAnnotation(annotations, 'requestId')
    const userId =
      (Option.isSome(maybeAuth) ? readAuthUserId(maybeAuth.value) : undefined) ??
      (defense !== undefined ? resolveObservedUserId(defense) : undefined) ??
      (context?.webCtx !== undefined ? resolveObservedUserId(context.webCtx) : undefined)

    const event: PopcomputerLogObservedEvent = {
      level: mapped.level,
      severityNumber: mapped.severityNumber,
      message,
      ...(attributes !== undefined && { attributes }),
      ...(spans !== undefined && { spans }),
      ...(routeId !== undefined && { routeId }),
      ...(routePath !== undefined && { routePath }),
      ...(method !== undefined && { method }),
      ...(requestId !== undefined && { requestId }),
      ...(userId !== undefined && { userId }),
      occurredAt: options.date.toISOString(),
    }

    dispatchLog(target, event, Option.isSome(maybeExec) ? maybeExec.value : undefined)
  })
}

/**
 * Layer that registers the observer logger alongside existing loggers
 * (`mergeWithExisting: true`), or `Layer.empty` when `POPCOMPUTER_OBSERVER.logObserved`
 * is not bound.
 */
export function observerLoggerLayer(
  bindings: unknown,
  context?: ObserverLoggerContext
): Layer.Layer<never> {
  const logger = createObserverLogger(bindings, context)

  return logger === undefined
    ? Layer.empty
    : Logger.layer([logger], { mergeWithExisting: true })
}

/**
 * Compose a fresh `Logger.layer([logger], { mergeWithExisting: true })` over `base`,
 * or return `base` unchanged when `logger` is `undefined`. Creating a fresh layer
 * per composition avoids `Layer.MemoMap` reuse when the same logger instance is
 * attached both before and after user/test layers, while `CurrentLoggers`'s `Set`
 * deduplicates the logger by identity.
 */
export function withObserverLogger<ROut, E, RIn>(
  base: Layer.Layer<ROut, E, RIn>,
  logger: Logger.Logger<unknown, void> | undefined
): Layer.Layer<ROut, E, RIn> {
  if (logger === undefined) return base

  return Layer.provideMerge(Logger.layer([logger], { mergeWithExisting: true }), base)
}

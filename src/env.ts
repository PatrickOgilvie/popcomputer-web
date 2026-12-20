/**
 * The Worker's vars and secrets, declared once: each one's schema, whether
 * it is a secret, whether the Worker needs it, and how to generate it. The
 * declaration types the bindings, `setupWeb` checks it when an isolate
 * starts, and an application's scripts check it locally and on Cloudflare.
 *
 * This entrypoint imports only `effect`, so scripts that run outside the
 * Worker, such as a deploy, read the same declaration.
 */

import { Cause, Config, ConfigProvider, Effect, Exit, Option, Redacted, Result, Schema as S, SchemaIssue } from 'effect'
import { createStructuredError, ErrorCodes } from './effect/error-catalog.js'
import type { ErrorContext, StructuredError } from './effect/error-types.js'

/** A schema for one var or secret: the Worker receives each as a string. */
export type EnvSchema = S.Codec<unknown, string, never, never>

/**
 * Prefix-preserving proxy handle pattern injected into hosted isolates for
 * host-bound secrets in place of plaintext credentials.
 */
export const PROXY_HANDLE_PATTERN = /^(?:[a-z]{2,8}_(?:test_|live_)?)?popref_v1_[A-Za-z0-9_-]{24,}$/

const HOST_OBSERVER_BINDING = 'POPCOMPUTER_OBSERVER'

const EXACT_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/

const FORBIDDEN_EXACT_HOSTS = new Set([
  'localhost',
  'local',
  'internal',
  'workers.dev',
  'metadata.google.internal',
  'popcomputer.com',
  'popcomputer.app',
])

const FORBIDDEN_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.popcomputer.com',
  '.popcomputer.app',
  '.workers.dev',
] as const

/**
 * Validate and normalize an allowed outbound host pattern (`'api.stripe.com'`
 * or single-label wildcard `'*.stripe.com'`). Rejects schemes, ports, paths,
 * IP literals, bare `*`, multi-label wildcards, single-label TLDs (`*.com`),
 * local/internal domains, and Popcomputer/Workers platform domains.
 */
export function normalizeEnvHost(raw: string): string {
  if (typeof raw !== 'string') {
    throw new TypeError(`Invalid host pattern: expected a string, got ${typeof raw}.`)
  }

  const trimmed = raw.trim().toLowerCase()

  if (trimmed === '') {
    throw new TypeError('Invalid host pattern: host must be a non-empty string.')
  }

  const isWildcard = trimmed.startsWith('*.')
  const domain = isWildcard ? trimmed.slice(2) : trimmed

  if (trimmed.includes('*') && (!isWildcard || domain.includes('*'))) {
    throw new TypeError(
      `Invalid host pattern '${raw}': only a single leftmost wildcard label (e.g. *.example.com) is allowed.`
    )
  }

  if (domain.length > 253 || !EXACT_HOST_RE.test(domain)) {
    throw new TypeError(
      `Invalid host pattern '${raw}': expected a valid DNS hostname with at least two labels (e.g. api.stripe.com or *.stripe.com).`
    )
  }

  for (const label of domain.split('.')) {
    if (label.length > 63) {
      throw new TypeError(`Invalid host pattern '${raw}': DNS label '${label}' exceeds 63 characters.`)
    }
  }

  if (FORBIDDEN_EXACT_HOSTS.has(domain) || FORBIDDEN_HOST_SUFFIXES.some((suffix) => domain.endsWith(suffix))) {
    throw new TypeError(
      `Invalid host pattern '${raw}': local, internal, and platform-reserved hosts are forbidden.`
    )
  }

  return isWildcard ? `*.${domain}` : domain
}

/**
 * Validate, normalize, deduplicate, and freeze an array of allowed host patterns.
 */
export function validateEnvHosts(hosts: ReadonlyArray<string>): readonly string[] {
  if (!Array.isArray(hosts)) {
    throw new TypeError('Invalid hosts list: expected an array of hostnames.')
  }

  const normalized = new Set<string>()

  for (const host of hosts) {
    normalized.add(normalizeEnvHost(host))
  }

  return Object.freeze([...normalized])
}

/** A secret: set with `wrangler secret put` and kept in `.dev.vars` locally, never in `wrangler.jsonc`. */
export interface EnvSecret<Schema extends EnvSchema = EnvSchema, Optional extends boolean = boolean> {
  readonly kind: 'secret'
  readonly schema: Schema
  readonly optional: Optional
  /** Makes a new value, for a secret nobody has to choose, such as a signing key. */
  readonly generate: (() => string) | undefined
  /** Hostnames this secret may be sent to through the outbound proxy. */
  readonly hosts?: ReadonlyArray<string>
  /** Human-readable description of what this secret is used for. */
  readonly description?: string
  /** Whether the outbound proxy may substitute this secret inside URL query parameters. */
  readonly allowQueryParam?: boolean
  /** Whether the outbound proxy may substitute this secret inside request bodies. */
  readonly allowBody?: boolean
}

/** A plain var: set in `wrangler.jsonc`'s `vars`, and committed with the code. */
export interface EnvVariable<Schema extends EnvSchema = EnvSchema, Optional extends boolean = boolean> {
  readonly kind: 'variable'
  readonly schema: Schema
  readonly optional: Optional
  /** Human-readable description of what this var is used for. */
  readonly description?: string
}

/** One var or secret of the declaration. */
export type EnvEntry = EnvSecret | EnvVariable

/** The Worker's vars and secrets by name, as `defineEnv` declares them. */
export interface EnvDeclaration<Entries extends Readonly<Record<string, EnvEntry>> = Readonly<Record<string, EnvEntry>>> {
  readonly entries: Entries
}

/** Options for {@link secret}. */
export interface SecretOptions<Optional extends boolean = boolean> {
  /** The Worker runs without it. Leave it out for a secret the Worker needs. */
  readonly optional?: Optional
  /**
   * Makes a value when the secret has none, such as {@link randomSecret}: the
   * first deploy uploads one, and a development server's first run writes
   * one locally. A secret without it must be set by hand.
   */
  readonly generate?: () => string
  /**
   * Hostnames this secret may be sent to (exact DNS hostnames like
   * `'api.stripe.com'` or single-label wildcards like `'*.stripe.com'`).
   * Inside hosted Workers, host-bound secrets are injected as proxy handles
   * (`PROXY_HANDLE_PATTERN`) rather than plaintext.
   */
  readonly hosts?: ReadonlyArray<string>
  /** Human-readable description of what this secret is for. */
  readonly description?: string
  /** Allow the outbound proxy to substitute this secret's handle inside URL query parameters. */
  readonly allowQueryParam?: boolean
  /** Allow the outbound proxy to substitute this secret's handle inside request bodies. */
  readonly allowBody?: boolean
}

/** Options for {@link variable}. */
export interface VariableOptions<Optional extends boolean = boolean> {
  /** The Worker runs without it. Leave it out for a var the Worker needs. */
  readonly optional?: Optional
  /** Human-readable description of what this var is for. */
  readonly description?: string
}

/**
 * Declares a secret, whose value `schema` checks; any non-empty string
 * without one. A secret is never shown in a failure, and a check that finds
 * one in `wrangler.jsonc`'s `vars`, where it would be committed, refuses it.
 *
 * @example
 * BETTER_AUTH_SECRET: secret(S.String.check(S.isMinLength(32)), { generate: randomSecret }),
 * RESEND_API_KEY: secret(S.String.check(S.isStartingWith('re_'))),
 * SENTRY_DSN: secret(S.String, { optional: true }),
 */
// Without a schema, an overload of its own: inside defineEnv, a type
// parameter's default would lose to the parameter's own type, EnvSchema.
export function secret(schema?: undefined, options?: SecretOptions<false>): EnvSecret<typeof S.NonEmptyString, false>
export function secret(
  schema: undefined,
  options: SecretOptions<true> & { readonly optional: true }
): EnvSecret<typeof S.NonEmptyString, true>
export function secret<Schema extends EnvSchema>(schema: Schema, options?: SecretOptions<false>): EnvSecret<Schema, false>
export function secret<Schema extends EnvSchema>(
  schema: Schema,
  options: SecretOptions<true> & { readonly optional: true }
): EnvSecret<Schema, true>
export function secret(schema?: EnvSchema, options: SecretOptions<boolean> = {}): EnvSecret {
  const hosts = options.hosts !== undefined ? validateEnvHosts(options.hosts) : undefined

  return {
    kind: 'secret',
    schema: schema ?? S.NonEmptyString,
    optional: options.optional ?? false,
    generate: options.generate,
    ...(hosts !== undefined && { hosts }),
    ...(options.description !== undefined && { description: options.description }),
    ...(options.allowQueryParam !== undefined && { allowQueryParam: options.allowQueryParam }),
    ...(options.allowBody !== undefined && { allowBody: options.allowBody }),
  }
}

/**
 * Declares a plain var, whose value `schema` checks; any string without
 * one. Its value is set in `wrangler.jsonc`'s `vars`.
 *
 * @example
 * ENVIRONMENT: variable(S.Literals(['development', 'production', 'test'])),
 * TIME_ZONE: variable(S.String, { optional: true }),
 */
// Without a schema, an overload of its own, as secret's.
export function variable(schema?: undefined, options?: VariableOptions<false>): EnvVariable<typeof S.String, false>
export function variable(
  schema: undefined,
  options: VariableOptions<true> & { readonly optional: true }
): EnvVariable<typeof S.String, true>
export function variable<Schema extends EnvSchema>(schema: Schema, options?: VariableOptions<false>): EnvVariable<Schema, false>
export function variable<Schema extends EnvSchema>(
  schema: Schema,
  options: VariableOptions<true> & { readonly optional: true }
): EnvVariable<Schema, true>
export function variable(schema?: EnvSchema, options: VariableOptions<boolean> = {}): EnvVariable {
  return {
    kind: 'variable',
    schema: schema ?? S.String,
    optional: options.optional ?? false,
    ...(options.description !== undefined && { description: options.description }),
  }
}

/** What one var or secret reads as: its schema's type, a secret's kept Redacted. */
type EnvRead<Entry extends EnvEntry> = Entry extends EnvSecret<infer Schema> ? Redacted.Redacted<Schema['Type']> : Entry['schema']['Type']

/** What reading one var or secret through its `Config` gives: an optional one's as an Option. */
export type EnvValue<Entry extends EnvEntry> = Entry['optional'] extends true ? Option.Option<EnvRead<Entry>> : EnvRead<Entry>

/** Each var and secret as an Effect `Config`, decoded by its own schema. */
export type EnvConfig<Entries extends Readonly<Record<string, EnvEntry>>> = {
  readonly [Name in keyof Entries]: Config.Config<EnvValue<Entries[Name]>>
}

/** A declaration, with each of its vars and secrets to read through `config`. */
export type DefinedEnv<Entries extends Readonly<Record<string, EnvEntry>>> = EnvDeclaration<Entries> & {
  readonly config: EnvConfig<Entries>
}

/** A secret its schema refuses, without its value, which the schema's own issue holds. */
function invalidSecret(name: string): Config.ConfigError {
  return new Config.ConfigError(new S.SchemaError(new SchemaIssue.Pointer([name], new SchemaIssue.InvalidValue({ message: 'Expected a value its schema accepts; a secret is not shown' }))))
}

const hasHostObserverConfig = Config.option(Config.schema(S.Struct({}), HOST_OBSERVER_BINDING)).pipe(
  Config.map(Option.isSome),
  Config.orElse(() => Config.succeed(false))
)

/**
 * One var or secret as an Effect `Config`: decoded by its schema, a secret
 * kept Redacted and refused without its value, an optional one read as an
 * Option. An empty value reads as missing, as Effect's provider reads one.
 * Host-bound secrets accept proxy handles (`PROXY_HANDLE_PATTERN`) when the
 * active ConfigProvider carries `POPCOMPUTER_OBSERVER`.
 */
function entryConfig(name: string, entry: EnvEntry): Config.Config<unknown> {
  if (entry.kind === 'secret') {
    const canUseProxyHandle = (entry.hosts?.length ?? 0) > 0
    const rawConfig = Config.schema(S.String, name)
    const read: Config.Config<unknown> = canUseProxyHandle
      ? Config.all([rawConfig, hasHostObserverConfig]).pipe(
          Config.mapEffect(([raw, hasObserver]) =>
            hasObserver && PROXY_HANDLE_PATTERN.test(raw)
              ? Effect.succeed(Redacted.make(raw))
              : S.decodeUnknownEffect(entry.schema)(raw).pipe(
                  Effect.map(Redacted.make),
                  Effect.mapError(() => invalidSecret(name))
                )
          )
        )
      : rawConfig.pipe(
          Config.mapEffect((raw) =>
            S.decodeUnknownEffect(entry.schema)(raw).pipe(
              Effect.map(Redacted.make),
              Effect.mapError(() => invalidSecret(name))
            )
          )
        )

    return entry.optional ? Config.option(read) : read
  }

  const read: Config.Config<unknown> = Config.schema(entry.schema, name)

  return entry.optional ? Config.option(read) : read
}

/**
 * Declares the Worker's vars and secrets once. Pass the result to
 * `setupWeb`'s `env`, which checks each isolate's bindings against it, and
 * type the bindings with {@link EnvBindings}. Read each one in an action, a
 * service or a job through `config`, as its schema decodes it:
 * `yield* env.config.PORT` is a number for `variable(S.FiniteFromString)`, a
 * secret is Redacted, and an optional one is an Option.
 *
 * @example
 * export const env = defineEnv({
 *   BETTER_AUTH_SECRET: secret(S.String.check(S.isMinLength(32)), { generate: randomSecret }),
 *   ENVIRONMENT: variable(S.Literals(['development', 'production', 'test'])),
 * })
 *
 * export type Bindings = EnvBindings<typeof env> & { DB: D1Database }
 *
 * const environment = yield* env.config.ENVIRONMENT
 */
export function defineEnv<const Entries extends Readonly<Record<string, EnvEntry>>>(entries: Entries): DefinedEnv<Entries> {
  for (const entry of Object.values(entries)) {
    if (entry.kind === 'secret' && entry.hosts !== undefined) {
      validateEnvHosts(entry.hosts)
    }
  }

  const config = Object.fromEntries(Object.entries(entries).map(([name, entry]) => [name, entryConfig(name, entry)]))

  // SAFETY: entryConfig builds each entry's Config from the schema, kind and optional EnvValue reads its type from.
  return { entries, config: config as EnvConfig<Entries> }
}

type Simplify<T> = { [Key in keyof T]: T[Key] } & {}

/**
 * The bindings a declaration describes, as the Worker receives them: each
 * var and secret as its schema's string, optional ones optional.
 */
export type EnvBindings<Declaration> = Declaration extends EnvDeclaration<infer Entries>
  ? Simplify<
      {
        -readonly [Name in keyof Entries as Entries[Name]['optional'] extends true ? never : Name]:
          Entries[Name]['schema']['Encoded']
      } & {
        -readonly [Name in keyof Entries as Entries[Name]['optional'] extends true ? Name : never]?:
          Entries[Name]['schema']['Encoded']
      }
    >
  : never

/** A new random secret: 32 random bytes in base64, for a secret's `generate`. */
export function randomSecret(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
}

/** A var or secret that is missing, or whose value its schema refuses. Never holds the value. */
export interface EnvProblem {
  readonly name: string
  readonly kind: EnvEntry['kind']
  readonly problem: 'missing' | 'invalid'
  /** What the schema expects, for an invalid value. */
  readonly expected?: string
}

const formatIssue = SchemaIssue.makeFormatterDefault()

/**
 * Hides the value wherever a message repeats it, as a filter's own message
 * might. Short values are left, so a word such as "test" in a message stays.
 */
function redact(message: string, value: string): string {
  return value.length >= 8 ? message.split(value).join('[redacted]') : message
}

/** Options for {@link checkEnv}. */
export interface CheckEnvOptions {
  /**
   * Accept proxy handles matching {@link PROXY_HANDLE_PATTERN} for secrets
   * that declare `hosts`. Defaults to `false`; only `setupWeb` inside a
   * hosted Worker with `POPCOMPUTER_OBSERVER` enables this.
   */
  readonly acceptProxyHandles?: boolean
}

/**
 * Checks values, such as a Worker's bindings or a `.dev.vars` file, against
 * the declaration, and lists each var or secret that is missing or invalid.
 * An empty secret is missing. Values are never in the result.
 *
 * @example
 * const problems = checkEnv(env, { ...wranglerVars, ...devVars })
 * for (const problem of problems) console.error(describeEnvProblem(problem))
 */
export function checkEnv(env: EnvDeclaration, values: object, options: CheckEnvOptions = {}): ReadonlyArray<EnvProblem> {
  const problems: Array<EnvProblem> = []
  const acceptProxyHandles = options.acceptProxyHandles === true

  for (const [name, entry] of Object.entries(env.entries)) {
    const value: unknown = Object.getOwnPropertyDescriptor(values, name)?.value

    if (value === undefined || (entry.kind === 'secret' && value === '')) {
      if (!entry.optional) problems.push({ name, kind: entry.kind, problem: 'missing' })
      continue
    }

    if (
      acceptProxyHandles &&
      entry.kind === 'secret' &&
      (entry.hosts?.length ?? 0) > 0 &&
      typeof value === 'string' &&
      PROXY_HANDLE_PATTERN.test(value)
    ) {
      continue
    }

    const decoded = S.decodeUnknownExit(entry.schema)(value, { errors: 'all' })

    if (Exit.isFailure(decoded)) {
      const error = Cause.findError(decoded.cause)
      const message = Result.isSuccess(error) && S.isSchemaError(error.success)
        ? formatIssue(error.success.issue)
        : 'a value its schema accepts'
      const expected = message.split('\n').map((line) => line.trim()).filter((line) => !line.startsWith('at ')).join('; ')

      problems.push({
        name,
        kind: entry.kind,
        problem: 'invalid',
        expected: typeof value === 'string' ? redact(expected, value) : expected,
      })
    }
  }

  return problems
}

/** One problem as a sentence: `The secret RESEND_API_KEY is missing.` */
export function describeEnvProblem(problem: EnvProblem): string {
  const subject = `The ${problem.kind} ${problem.name}`

  return problem.problem === 'missing'
    ? `${subject} is missing.`
    : `${subject} is invalid: ${(problem.expected ?? 'its schema refuses it').replace(/\.$/, '')}.`
}

const EnvProblemSchema = S.Struct({
  name: S.String,
  kind: S.Literals(['secret', 'variable']),
  problem: S.Literals(['missing', 'invalid']),
  expected: S.optional(S.String),
})

/**
 * The Worker's bindings do not match the env declaration: `setupWeb` fails a
 * request with it, `routes.scheduled` and `routes.run` reject with it, and
 * `routes.queue` leaves each message to retry. Its message names each var
 * and secret, never a value. Outside development, a page shows only that the
 * server failed.
 */
export class EnvInvalid extends S.TaggedError<EnvInvalid>()('EnvInvalid', {
  message: S.String,
  problems: S.Array(EnvProblemSchema),
}) {
  /** The error for these problems, with a message listing each. */
  static of(problems: ReadonlyArray<EnvProblem>): EnvInvalid {
    const lines = problems.map((problem) => `- ${describeEnvProblem(problem)}`)

    return new EnvInvalid({
      message: ["The Worker's vars and secrets do not match the env declaration:", ...lines].join('\n'),
      problems,
    })
  }

  get httpStatus(): number {
    return 500
  }

  toStructured(context: ErrorContext = {}): StructuredError {
    const names = this.problems.map((problem) => problem.name).join(', ')
    const base = createStructuredError(ErrorCodes.CFG_306_ENV_INVALID, { names }, context)
    const hint = "Set a secret with `wrangler secret put NAME`, and in .dev.vars for the development server; set a var in wrangler.jsonc's vars."

    return { ...base, message: this.message, fixes: [{ description: hint }, ...base.fixes] }
  }
}

/** One environment's hashed secret fingerprints (values are never stored or printed). */
export interface SecretEnvironmentSnapshot {
  readonly environment: string
  readonly isProduction?: boolean
  readonly fingerprints: ReadonlyMap<string, string>
}

export type SecretDriftEntry =
  | { readonly kind: 'undeclared'; readonly key: string; readonly environments: ReadonlyArray<string> }
  | { readonly kind: 'shared'; readonly key: string; readonly environment: string; readonly prodEnvironments: ReadonlyArray<string> }
  | { readonly kind: 'unread'; readonly key: string; readonly environments: ReadonlyArray<string> }
  | { readonly kind: 'placeholder'; readonly key: string; readonly environment: string }

/**
 * Pure secret-drift comparison across hashed environment snapshots and an `EnvDeclaration`.
 * Values are compared by cryptographic fingerprint only, so secret values never leave the caller.
 */
export function checkSecretDrift(
  declaration: EnvDeclaration,
  snapshots: ReadonlyArray<SecretEnvironmentSnapshot>,
  options: {
    readonly isRead?: (key: string) => boolean
    readonly placeholderFingerprints?: ReadonlySet<string>
  } = {},
): SecretDriftEntry[] {
  const declared = new Set(Object.keys(declaration.entries))
  const isRead = options.isRead ?? (() => true)
  const placeholders = options.placeholderFingerprints ?? new Set<string>()
  const entries: SecretDriftEntry[] = []

  const keyEnvs = new Map<string, string[]>()
  const prodByKeyHash = new Map<string, string[]>()

  for (const snap of snapshots) {
    for (const [key, hash] of snap.fingerprints) {
      const envs = keyEnvs.get(key) ?? []
      envs.push(snap.environment)
      keyEnvs.set(key, envs)

      if (placeholders.has(hash)) {
        entries.push({ kind: 'placeholder', key, environment: snap.environment })
      }
      if (snap.isProduction === true) {
        const composite = `${key}\u0000${hash}`
        const prods = prodByKeyHash.get(composite) ?? []
        prods.push(snap.environment)
        prodByKeyHash.set(composite, prods)
      }
    }
  }

  // Flag non-production environments reusing a production secret fingerprint.
  for (const snap of snapshots) {
    if (snap.isProduction === true) continue
    for (const [key, hash] of snap.fingerprints) {
      const prods = prodByKeyHash.get(`${key}\u0000${hash}`)
      if (prods !== undefined && prods.length > 0) {
        entries.push({ kind: 'shared', key, environment: snap.environment, prodEnvironments: prods })
      }
    }
  }

  // Flag keys present in snapshots that are not declared in `defineEnv(...)` or unread in code.
  for (const [key, environments] of [...keyEnvs.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!declared.has(key)) {
      entries.push({ kind: 'undeclared', key, environments })
    }
    if (!isRead(key)) {
      entries.push({ kind: 'unread', key, environments })
    }
  }

  // Flag declared keys that no code in the repository reads.
  for (const key of Object.keys(declaration.entries).sort()) {
    if (!keyEnvs.has(key) && !isRead(key)) {
      entries.push({ kind: 'unread', key, environments: ['src/env.ts'] })
    }
  }

  return entries
}

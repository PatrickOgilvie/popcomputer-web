/**
 * Fuzzing an application: properties checked on inputs Effect generates
 * (`effect/Arbitrary`), requests generated from the application's declared
 * paths, and the rules every answer from the framework keeps.
 *
 * Each piece stands alone, so an application's own fuzz tests build on
 * them: `fuzz` checks any property, `stepsOf` generates sequences of a
 * lifecycle's steps, `fuzzRequest` generates hostile requests to the
 * application's routes, `sendFuzzRequest` sends one, `fuzzSession` and
 * `startFuzzSession` send sequences of them to one database with a model of
 * who owns each record, and `brokenPromises`, `leaks`, `strangerWrites` and
 * `refusedWrites` say how an answer broke a rule. A property returns why it
 * refused an input, or nothing when it holds.
 *
 * Each property runs a few hundred cases from a fixed seed, so a commit gate
 * is repeatable. `FUZZ_RUNS` sets the number of cases, `FUZZ_SEED=random`
 * picks a seed per run, `FUZZ_SHRINKS` the candidates a failure shrinks
 * through, and a failure prints the shrunk input, why the property refused
 * it, and a replay token for `FUZZ_REPLAY`, which runs that case again. A
 * failure the input does not explain stops the run at its case, unshrunk.
 *
 * @example
 * ```ts
 * test('any request keeps the rules', () => fuzz(requests, async (sent) => {
 *   const answer = await sendFuzzRequest(app, sent, envFor(sent.person))
 *
 *   return answer === undefined ? [] : brokenPromises(sent, answer)
 * }), fuzzTimeout)
 * ```
 */
import { Arbitrary, Duration, Effect, Formatter, Option, Predicate, Schema as S, SchemaGetter, type SchemaAST } from 'effect'
import type { PathParamName } from './paths.js'
import type { RouteModelMetadata, RouteRegistry, RouteRow } from './effect/route-registry.js'
import type { EffectErrorEvent } from './effect/error-observer.js'
import { observingEnv } from './effect/test-env.js'
import type { AnyWorkflowSpec, WorkflowSchema } from './effect/workflow.js'
import { inTestCase } from './test-case.js'
import { testBrowser, type TestApp, type TestBindings, type TestBrowser, type TestWorkflows, type TestWorkflowInstance } from './testing.js'

const configuredRuns = process.env.FUZZ_RUNS === undefined ? undefined : Number(process.env.FUZZ_RUNS)
const configuredShrinks = process.env.FUZZ_SHRINKS === undefined ? undefined : Number(process.env.FUZZ_SHRINKS)
// `random` picks a seed per run; the replay token a failure prints records it.
const seed = process.env.FUZZ_SEED === 'random' ? Date.now() : process.env.FUZZ_SEED ?? 'popweb'
const replay = process.env.FUZZ_REPLAY

/** Why a property refused an input, as one reason or a list of broken rules; undefined or an empty list when it holds. */
export type Refusal = string | ReadonlyArray<string> | undefined

export interface FuzzOptions<A = never> {
  /** Cases to run, for a property whose cases are slow; `FUZZ_RUNS` overrides it. Default 300. */
  readonly runs?: number
  /**
   * Candidates a failure shrinks through, each a run of the property;
   * `FUZZ_SHRINKS` overrides it. Default 1,000, where Effect's check stops
   * at 100: dropping each step a long sequence does not need takes one.
   */
  readonly shrinks?: number
  /**
   * Inputs checked by the same property on every run, before the cases it
   * generates and however few `FUZZ_RUNS` asks for, for what chance reaches
   * too rarely to count on, such as one request for each write an application
   * makes. A refused example is reported as it is, unshrunk. A `FUZZ_REPLAY`
   * run checks only the case its token names, and no examples.
   */
  readonly examples?: ReadonlyArray<A>
}

/** How a case failed: why the property refused it, and the stack of what it threw. */
interface CaseFailure {
  readonly reason: string
  readonly stack: string | undefined
}

/** The failure's reason, and the stack of whatever threw it, as a report shows them. */
function describedFailure(failure: CaseFailure): string {
  return failure.stack === undefined ? failure.reason : `${failure.reason}\n${failure.stack}`
}

/** An error's stack, and those of what it wraps, as a query error wraps what its database said. */
function stackOf(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined

  const cause: unknown = error.cause

  if (cause === undefined) return error.stack

  return `${error.stack}\nCaused by ${cause instanceof Error ? stackOf(cause) : show(cause)}`
}

/**
 * A test's time limit for `fuzz`: a minute for the cases a commit gate runs,
 * an hour when `FUZZ_RUNS` asks for more.
 */
export const fuzzTimeout = configuredRuns === undefined ? 60_000 : 3_600_000

/**
 * Check `holds` on generated inputs. Resolves when every case holds, and
 * rejects with the shrunk input, why `holds` refused it and a replay token
 * otherwise. Run it as a test of any runner:
 * `test(name, () => fuzz(arbitrary, holds), fuzzTimeout)`. Shrinking stops
 * with a quarter of `fuzzTimeout` left, and the failure says so, so a slow
 * property reports its failure before its test times out.
 *
 * Shrinking assumes the input is what failed. So a first failure is run again
 * at once, and then the case before it: when it holds now, or that case fails
 * now too, something else gave way, such as the machine or a test's harness,
 * and every candidate would hold or fail alike. The run stops there, unshrunk,
 * and reports what failed, which is printed before any shrinking in any case.
 */
export async function fuzz<A>(
  arbitrary: Arbitrary.Arbitrary<A>,
  holds: (value: A) => Refusal | Promise<Refusal>,
  options: FuzzOptions<NoInfer<A>> = {}
): Promise<void> {
  // A property that throws, as an `expect` or the code under test does,
  // refuses its input like any other, so the failure shrinks and replays.
  const attempt = async (value: A): Promise<CaseFailure | undefined> => {
    try {
      const reason = reasonOf(await inTestCase(() => holds(value)))

      return reason === undefined ? undefined : { reason, stack: undefined }
    } catch (error) {
      return {
        reason: `threw ${error instanceof Error ? `${error.name}: ${error.message}` : show(error)}`,
        stack: stackOf(error),
      }
    }
  }

  const shrinkUntil = Date.now() + fuzzTimeout * 0.75
  // FUZZ_REPLAY runs the one case its token names.
  const examples = replay === undefined ? options.examples ?? [] : []

  for (const [index, example] of examples.entries()) {
    const failure = await attempt(example)

    if (failure !== undefined) {
      throw new Error(`Example ${index + 1} of ${examples.length} refused: ${describedFailure(failure)}\nInput: ${show(example)}`)
    }
  }

  let cases = 0
  let held: { readonly input: A } | undefined
  let first: CaseFailure | undefined
  let outsideInput: string | undefined
  let stopped = false
  const failedOutsideInput = async (value: A): Promise<string | undefined> => {
    if ((await attempt(value)) === undefined) return CASE_HELD_AGAIN

    const before = held === undefined ? undefined : await attempt(held.input)

    return before && `${CASE_BEFORE_FAILS}\nThe case before it: ${describedFailure(before)}`
  }
  const result = await Effect.runPromise(
    Arbitrary.checkEffect(
      arbitrary,
      (value) =>
        Effect.promise(async () => {
          // A candidate that holds is one Effect's shrink passes over, so
          // once no more is to be learned every candidate holds and it ends.
          if (outsideInput !== undefined) return true

          if (first !== undefined && Date.now() > shrinkUntil) {
            stopped = true

            return true
          }

          const failure = await attempt(value)

          // A candidate of a shrink.
          if (first !== undefined) return failure === undefined

          cases += 1

          if (failure === undefined) {
            held = { input: value }

            return true
          }

          first = failure
          console.error(`fuzz: case ${cases} failed on ${show(value)}: ${describedFailure(failure)}`)
          outsideInput = await failedOutsideInput(value)

          return false
        }),
      { runs: configuredRuns ?? options.runs ?? 300, maxShrinks: configuredShrinks ?? options.shrinks ?? 1000, seed, replay }
    )
  )

  if (result._tag === 'Passed') return

  const shrunk = result._tag === 'Falsified' && outsideInput === undefined ? await attempt(result.shrunkInput) : undefined

  // A smallest case that holds when run at the end failed on something else too.
  if (result._tag === 'Falsified' && outsideInput === undefined && shrunk === undefined) outsideInput = CASE_HELD_AGAIN

  throw new Error(
    [
      Arbitrary.formatCheckFailure(result),
      shrunk && `Refused: ${shrunk.reason}`,
      outsideInput,
      first && `First failure: ${describedFailure(first)}`,
      stopped && 'Stopped shrinking with a quarter of fuzzTimeout left: a smaller input may fail too.',
    ].filter(Boolean).join('\n')
  )
}

const CASE_HELD_AGAIN = 'The case held when run again, so the input alone does not explain the failure, and FUZZ_REPLAY may not reproduce it. Suspect the machine (memory, disk, Miniflare), what an earlier case left, or a race, not this input: see the first failure below. Each case should start from fresh state.'
const CASE_BEFORE_FAILS = 'The run stopped here, unshrunk: the case before it, which held, fails now too, so what broke is outside this input, in the machine (memory, disk, Miniflare) or what a case left, and later cases would mean nothing. See the first failure below.'

function reasonOf(refusal: Refusal): string | undefined {
  if (refusal === undefined || Predicate.isString(refusal)) return refusal

  return refusal.length === 0 ? undefined : refusal.join('; ')
}

/** One of `values`, shrinking toward the first. */
export function pick<const Values extends readonly [SchemaAST.LiteralValue, ...SchemaAST.LiteralValue[]]>(
  values: Values
): Arbitrary.Arbitrary<Values[number]> {
  return Arbitrary.schema(S.Literals(values), { shrink: (value) => values.slice(0, values.indexOf(value)) })
}

/** A value from one of `arbitraries`, shrinking toward the first. */
export function oneOf<A>(...arbitraries: readonly [Arbitrary.Arbitrary<A>, ...Arbitrary.Arbitrary<A>[]]): Arbitrary.Arbitrary<A> {
  const [, ...rest] = arbitraries

  return Arbitrary.flatMap(pick([0, ...rest.map((_, index) => index + 1)]), (index) => arbitraries[index])
}

/** One of the values, each as often as its weight says, shrinking toward the first. */
export function weighted<A>(...choices: readonly [readonly [A, number], ...(readonly [A, number])[]]): Arbitrary.Arbitrary<A> {
  const [first, ...rest] = choices.flatMap(([value, weight]) => Array.from({ length: weight }, () => Arbitrary.Constant(value)))

  return first === undefined ? Arbitrary.Constant(choices[0][0]) : oneOf(first, ...rest)
}

export interface StepsOptions {
  /** The most steps a sequence holds. Default 12. */
  readonly maxLength?: number
}

/** The whole numbers from `first` to `last`, as a list `S.Literals` takes. */
function upTo(first: number, last: number): readonly [number, ...number[]] {
  return [first, ...Array.from({ length: Math.max(0, last - first) }, (_, index) => first + index + 1)]
}

/**
 * Whether a slot holds its step. Effect keeps only shrinks its schema could
 * generate, so one slot in 16 holds none, and every other shrinks to none.
 */
const held = Arbitrary.schema(S.Literals(upTo(0, 15)), { shrink: (value) => (value === 0 ? [] : [0]) })

/**
 * The positions of the steps a sequence drops, none as generated. A schema
 * of literals generates each of its values, so this one is declared: it
 * generates through its link, always none, and keeps any positions a shrink
 * gives it.
 */
const Dropped = S.declare((value): value is ReadonlyArray<number> => Array.isArray(value), {
  toCodecArbitrary: () => S.link<ReadonlyArray<number>>()(S.Literal(0), { decode: SchemaGetter.transform(() => []), encode: SchemaGetter.forbiddenEncoding }),
})

/** Which of `count` steps a sequence drops: none, shrinking by dropping any one step left. */
function droppedOf(count: number): Arbitrary.Arbitrary<ReadonlyArray<number>> {
  return Arbitrary.schema(Dropped, {
    shrink: (dropped) => Array.from({ length: count }, (_, index) => index).filter((index) => !dropped.includes(index)).map((index) => [...dropped, index]),
  })
}

/**
 * Sequences of `step`, for state that lasts between requests: a lifecycle's
 * steps, as `pick(['finish', 'invoice', 'signOff'])`, or a record whose
 * fields are each generated, as `{ act: pick([...]), quantity: pick([...]) }`.
 * Each sequence's length is drawn evenly from none to `maxLength`, so most
 * are long enough to take a lifecycle down a path several steps deep. A
 * failing sequence shrinks from its last step back, dropping each step it
 * does not need and shrinking each other toward its first choice, and then
 * drops each step left that it no longer needs, until it needs every one.
 */
export function stepsOf<A>(step: Arbitrary.Arbitrary<A>, options?: StepsOptions): Arbitrary.Arbitrary<Array<A>>
export function stepsOf<Fields extends Readonly<Record<string, Arbitrary.Arbitrary<unknown>>>>(
  fields: Fields,
  options?: StepsOptions
): Arbitrary.Arbitrary<Array<{ readonly [Name in keyof Fields]: Fields[Name] extends Arbitrary.Arbitrary<infer A> ? A : never }>>
export function stepsOf(
  step: Arbitrary.Arbitrary<unknown> | Readonly<Record<string, Arbitrary.Arbitrary<unknown>>>,
  options: StepsOptions = {}
): Arbitrary.Arbitrary<Array<unknown>> {
  const maxLength = options.maxLength ?? 12

  if (!Number.isSafeInteger(maxLength) || maxLength < 0) throw new RangeError(`stepsOf: maxLength must be a whole number, not ${maxLength}`)

  const each = Arbitrary.isArbitrary(step) ? step : Arbitrary.all(step)
  const slot = Arbitrary.flatMap(held, (holds) => (holds === 0 ? Arbitrary.Constant<Array<unknown>>([]) : Arbitrary.map(each, (value) => [value])))
  // `Arbitrary.array` grows with the check's size, from none in its first run
  // to ten in its last, whatever its maxLength. The length is drawn here and
  // never shrinks: dropping a slot's step shrinks the sequence instead.
  const length = Arbitrary.schema(S.Literals(upTo(0, maxLength)))

  // Effect shrinks the slots in order and never returns to one. The first
  // slot holds the last step, since a step can need the ones before it, as a
  // request names the record an earlier one created: the earlier steps it
  // stops needing as it shrinks are dropped before their own fields shrink,
  // which the hundred candidates a check tries cannot spare. The dropped
  // positions shrink last, over the steps the slots kept, so a step needed
  // only while another stood, as one undoing it, is dropped too.
  return Arbitrary.flatMap(length, (count) =>
    Arbitrary.flatMap(Arbitrary.all(Array.from({ length: count }, () => slot)), (slots) => {
      const steps = slots.flat().reverse()

      return Arbitrary.map(droppedOf(steps.length), (dropped) => steps.filter((_, index) => !dropped.includes(index)))
    })
  )
}

/** Text made of the given pieces, up to `maxPieces` of them. */
export function textOf(pieces: readonly [string, ...string[]], maxPieces = 8): Arbitrary.Arbitrary<string> {
  return Arbitrary.map(stepsOf(pick(pieces), { maxLength: maxPieces }), (chosen) => chosen.join(''))
}

/** Any string, as Effect generates `Schema.String`. */
export const anyText: Arbitrary.Arbitrary<string> = Arbitrary.schema(S.String)

/**
 * A value as JSON with every character outside printable ASCII escaped, so
 * U+00A0 never reads as a space. What JSON cannot write, such as a BigInt or
 * a value that holds itself, is written as Effect's `Formatter.format` writes
 * it, `12n` and `[Circular]`, so a report of the input never throws instead.
 */
export function show<A>(value: A): string {
  return written(value).replace(
    /[^\x20-\x7e]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

/** The value as JSON, or as Effect's `Formatter` writes what JSON cannot. */
function written(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return Formatter.format(value)
  }
}

/** The objects every request in a realm shares, by name. */
const INTRINSICS: ReadonlyArray<readonly [string, object]> = [
  ['Object', Object],
  ['Function', Function],
  ['Array', Array],
  ['String', String],
  ['Number', Number],
  ['Boolean', Boolean],
  ['Symbol', Symbol],
  ['Object.prototype', Object.prototype],
  ['Function.prototype', Function.prototype],
  ['Array.prototype', Array.prototype],
  ['String.prototype', String.prototype],
]

/**
 * A check that a call left the realm's shared built-ins as they were, for
 * code that reads names a visitor chose, such as nested form fields: a
 * value written onto `Object.prototype` reaches every later request in the
 * isolate. It records the own keys of each shared intrinsic, and of each
 * object hanging from one; the function it returns names what was added
 * since and takes it away again, since a change left in place would fail
 * every later case and shrinking could not find the input that made it.
 */
export function realmGuard(): () => string | undefined {
  const shared = new Map<object, string>()

  for (const [name, root] of INTRINSICS) {
    shared.set(root, name)

    for (const key of Reflect.ownKeys(root)) {
      const value: unknown = Object.getOwnPropertyDescriptor(root, key)?.value

      if (Predicate.isObjectKeyword(value) && !shared.has(value)) shared.set(value, `${name}.${String(key)}`)
    }
  }

  const before = [...shared].map(([object, name]) => ({ object, name, keys: new Set(Reflect.ownKeys(object)) }))

  return () => {
    const added: string[] = []

    for (const { object, name, keys } of before) {
      for (const key of Reflect.ownKeys(object)) {
        if (keys.has(key)) continue

        added.push(`${name}.${String(key)}`)
        Reflect.deleteProperty(object, key)
      }
    }

    return added.length === 0 ? undefined : `wrote ${added.join(', ')} on the realm's built-ins`
  }
}

/** A request body in one of the shapes a client sends, its fields as `name=value` pairs. */
export type FuzzBody =
  | { readonly as: 'none' }
  | { readonly as: 'form' | 'json' | 'multipart'; readonly fields: ReadonlyArray<string> }
  | { readonly as: 'text'; readonly text: string }

/** A generated request, from one of the application's people or, as `null`, a signed-out visitor. */
export interface FuzzRequest<Person extends string = string> {
  readonly person: Person | null
  readonly method: string
  readonly path: string
  readonly query: string
  /** Headers by lowercase name; an empty value sends none. */
  readonly headers: Readonly<Record<string, string>>
  readonly body: FuzzBody
}

type Values = readonly [string, ...string[]]

/** A request one of the application's actions accepts: its method, its declared path, and fields that pass its validation. */
export interface FuzzForm<Path extends string = string> {
  readonly method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  readonly path: Path
  /**
   * The fields, as `name=value`. A `{placeholder}` in a value takes each of
   * that placeholder's values, as the path's do, for a form that names a
   * record in its body: `note={note}`.
   */
  readonly fields: ReadonlyArray<string>
}

/** The application's routes, as the `routes` setupWeb returns hold their table. */
export interface FuzzRoutes {
  readonly getRegistry: () => RouteRegistry
}

/** How often each kind of request is drawn, by whole-number weight. */
export interface FuzzRequestMix {
  /** What a browser on the site sends: its pages, and its forms with their own fields. */
  readonly browser: number
  /** A browser's request with one part sent another way: its target, query, body, added fields or one header. */
  readonly onePart: number
  /** A request with every part any way. */
  readonly any: number
}

export interface FuzzRequestOptions<Paths extends Readonly<Record<string, string>>, Person extends string> {
  /** The application's declared paths, the object `src/paths.ts` exports. */
  readonly paths: Paths
  /**
   * The application's routes, the `routes` setupWeb returns: each route
   * that writes becomes a form, its method and path with fields generated to
   * pass the schema its action declares with `form(Schema)`, so a new
   * action is fuzzed with no line here. `forms` adds what it cannot
   * generate, such as a file, or the fields of an action that reads its
   * input with `validateRequest`.
   */
  readonly routes?: FuzzRoutes
  /**
   * The values to try in each placeholder: each person's records, a public
   * one and a missing one, so requests reach records their sender may and
   * may not load.
   */
  readonly params: { readonly [Name in PathParamName<Paths[keyof Paths]>]: Values }
  /** The people who send requests, besides a signed-out visitor: the ids the test signs in. */
  readonly people: readonly [Person, ...Person[]]
  /**
   * The application's forms, each as a request its action accepts, so
   * generated writes reach the code behind validation, from each person, to
   * each record, with fields added.
   */
  readonly forms?: ReadonlyArray<FuzzForm<Paths[keyof Paths]>>
  /** Fields the application's actions read, as `name=value`, beside the ones every request may carry. */
  readonly fields?: ReadonlyArray<string>
  /** Query parameters the application reads, as `name=value`, likewise. */
  readonly query?: ReadonlyArray<string>
  /** The site's origin. Default `http://localhost`, the origin `app.request` gives a path. */
  readonly origin?: string
  /** How often each kind of request is drawn. Default `{ browser: 3, onePart: 4, any: 3 }`. */
  readonly mix?: FuzzRequestMix
}

/** A form to send: its method, its path, and the fields its action accepts. */
interface FormTarget {
  readonly method: string
  readonly path: string
  readonly fields: Arbitrary.Arbitrary<ReadonlyArray<string>>
}

const WRITE_METHODS = new Set(['post', 'put', 'patch', 'delete'])

/**
 * Values a form field's validator is tried against when Effect cannot
 * generate one that passes it, such as an email's or a date's, whose checks
 * it meets only by trial.
 */
const FIELD_SAMPLES = [
  'Apollo', 'ada@example.com', '2030-05-01', '2030-05-01T09:00:00Z', '1', '12', 'on', 'true', 'a-b',
  '6f9619ff-8b86-4d11-b42d-00c04fc964ff', 'correct horse battery',
] as const

/** A form value URL-encoded, with a lone surrogate, which no URL can carry, read as the replacement character. */
function formEncoded(value: string): string {
  try {
    return encodeURIComponent(value)
  } catch {
    return encodeURIComponent(value.replace(/[\uD800-\uDFFF]/g, '\uFFFD'))
  }
}

/** A field's encoded value as the `name=value` pieces a form posts, nested by brackets as browsers name them. */
function pairsOf(name: string, value: unknown): string[] {
  if (value === undefined) return []
  if (value === null) return [`${name}=`]
  if (Array.isArray(value)) return value.flatMap((item: unknown, index) => pairsOf(`${name}[${index}]`, item))
  if (value instanceof Date) return [`${name}=${formEncoded(value.toISOString())}`]
  if (Predicate.isObject(value)) return Object.entries(value).flatMap(([key, item]) => pairsOf(`${name}[${key}]`, item))

  return [`${name}=${formEncoded(String(value))}`]
}

/** A form field's validator, which decodes without services, as the framework's validators do. */
type FieldSchema = S.Codec<unknown, unknown, never, never>

/** A struct schema's fields, each a schema, as a form nests them. */
function structFields(schema: unknown): ReadonlyArray<readonly [string, FieldSchema]> | undefined {
  if (!Predicate.hasProperty(schema, 'fields') || !Predicate.isObject(schema.fields)) return undefined

  // SAFETY: a form's fields decode without services, which validateRequest gives none.
  return Object.entries(schema.fields).flatMap(([name, field]: [string, unknown]) => (S.isSchema(field) ? [[name, field as FieldSchema] as const] : []))
}

/** A list schema's item, as a form numbers its entries. */
function listItem(schema: FieldSchema): FieldSchema | undefined {
  // SAFETY: a list of a form's fields decodes its items without services too.
  return schema.ast._tag === 'Arrays' && Predicate.hasProperty(schema, 'value') && S.isSchema(schema.value) ? schema.value as FieldSchema : undefined
}

/**
 * Encoded values that pass a form field's validator, as the form sends
 * them: a struct's field by field, a list's one to three items, and any
 * other generated from its schema where Effect can and checked as the
 * string a form sends, else one of the samples it accepts, else none,
 * which leaves the field out.
 */
function fieldValues(field: FieldSchema): Arbitrary.Arbitrary<unknown> {
  const fields = structFields(field)

  if (fields !== undefined) return Arbitrary.all(Object.fromEntries(fields.map(([name, each]) => [name, fieldValues(each)])))

  const item = listItem(field)

  if (item !== undefined) {
    return Arbitrary.map(Arbitrary.all({ first: fieldValues(item), rest: stepsOf(fieldValues(item), { maxLength: 2 }) }), ({ first, rest }) => [first, ...rest])
  }

  const samples = FIELD_SAMPLES.filter((sample) => Option.isSome(S.decodeUnknownOption(field)(sample)))
  const [firstSample, ...otherSamples] = samples.map((sample) => Arbitrary.Constant<unknown>(sample))
  const sampled = firstSample === undefined ? Arbitrary.Constant<unknown>(undefined) : oneOf(firstSample, ...otherSamples)

  try {
    const generated = Arbitrary.schema(S.toType(field))

    // A check Effect meets only by trial may exhaust its tries mid-run: try it first.
    Effect.runSync(Arbitrary.sampleEffect(generated, { count: 20, seed: 'popweb' }))

    return Arbitrary.map(generated, (value) => {
      const encoded = Option.getOrUndefined(S.encodeUnknownOption(field)(value))
      const sent = encoded === null || Predicate.isObject(encoded) ? encoded : String(encoded)

      return encoded === undefined || (sent !== null && Option.isNone(S.decodeUnknownOption(field)(sent))) ? samples[0] : encoded
    })
  } catch {
    return sampled
  }
}

/** Fields that pass a form's schema: a struct's, generated field by field, or one member's of a union. */
function fieldsOf(schema: unknown): Arbitrary.Arbitrary<ReadonlyArray<string>> {
  const fields = structFields(schema)

  if (fields !== undefined) {
    return Arbitrary.map(
      Arbitrary.all(Object.fromEntries(fields.map(([name, field]) => [name, fieldValues(field)]))),
      (values: Readonly<Record<string, unknown>>) => Object.entries(values).flatMap(([name, value]) => pairsOf(name, value))
    )
  }

  if (Predicate.hasProperty(schema, 'members') && Array.isArray(schema.members)) {
    const [first, ...others] = schema.members.map((member: unknown) => fieldsOf(member))

    if (first !== undefined) return oneOf(first, ...others)
  }

  return Arbitrary.Constant<ReadonlyArray<string>>([])
}

/** A form for each route that writes, but an endpoint's, whose body its contract declares as JSON. */
function formsOfRoutes(routes: ReadonlyArray<RouteRow>): FormTarget[] {
  return routes
    .filter((route) => WRITE_METHODS.has(route.method) && route.endpoint === undefined)
    .map((route) => ({
      method: route.method.toUpperCase(),
      path: route.routePath,
      fields: route.input === undefined ? Arbitrary.Constant<ReadonlyArray<string>>([]) : fieldsOf(route.input.schema),
    }))
}

const REQUEST_MIX: FuzzRequestMix = { browser: 3, onePart: 4, any: 3 }

/** Methods by how often a client sends them, with spellings a router may read apart. */
const METHODS: readonly [readonly [string, number], ...(readonly [string, number])[]] = [
  ['GET', 4], ['POST', 2], ['PUT', 2], ['PATCH', 1], ['DELETE', 2], ['HEAD', 1], ['OPTIONS', 1], ['post', 1], ['patch', 1], ['delete', 1],
]

/** Path spellings a router, a decoder or a cache may read another way. */
const PATH_PIECES = ['/', '//', '..', '.', '%2f', '%2e%2e', ';', '\\'] as const

/** Query parameters any application may be sent: redirects off the site, nested keys, names of built-ins. */
const QUERY_PIECES = ['q=a', 'page=2', 'redirect=//evil.test', 'redirect=/%2e//evil.test', 'tags[]=x', 'tags[0]=y', '_method=DELETE', '__proto__[x]=1', 'toString[a]=1', '&', '='] as const

/** Fields any form may be sent: a method override, nesting, names of built-ins, credentials. */
const FIELD_PIECES = ['_method=DELETE', 'name[]=a', 'email=ada%40example.com', 'password=guess', 'lines[9999][sku]=b', '__proto__[polluted]=1', 'constructor[prototype][x]=1'] as const

/** Bodies no form encodes: JSON cut short, values of the wrong type, a NUL. */
const RAW_BODIES = ['{"name":', '{"name":["a"]}', '{"name":{"a":1}}', '{"name":5}', '[]', 'null', 'name', '\u0000'] as const

/** The Content-Type that names the body's shape; multipart's comes with its boundary from the body itself. */
const MATCHING_TYPE = {
  none: '',
  form: 'application/x-www-form-urlencoded',
  json: 'application/json',
  multipart: '',
  text: 'text/plain',
} satisfies Readonly<Record<FuzzBody['as'], string>>

/** The Content-Type header's stand-in for the type that names the body's shape. */
const MATCHING = '(matching)'

/** The headers a generated request may carry, by lowercase name. */
const HEADER_NAMES = ['accept', 'content-type', 'origin', 'referer', 'x-inertia', 'x-inertia-version', 'x-http-method-override', 'authorization', 'user-agent', 'sec-fetch-site', 'cookie'] as const
type HeaderName = (typeof HEADER_NAMES)[number]

/** The parts of a request a generated one may send otherwise than a browser on the site does. */
type Part = 'target' | 'query' | 'body' | 'fields' | HeaderName

const placeholder = /\{([^}:]+)(?::[^}]+)?\}/g

/** The path's placeholder names, in order. */
function placeholdersOf(path: string): string[] {
  return [...path.matchAll(placeholder)].map((match) => match[1])
}

/** A value with its first character percent-encoded, which decodes to the same value. */
function encodedFirst(value: string): string {
  return `%${value.charCodeAt(0).toString(16).padStart(2, '0')}${value.slice(1)}`
}

/** The values, without repeats, as a list `pick` and `textOf` take: never empty. */
function nonEmpty(values: ReadonlyArray<string>, fallback: string): readonly [string, ...string[]] {
  const [first = fallback, ...rest] = [...new Set(values)]

  return [first, ...rest]
}

/**
 * One piece: half the time one of the fixed pieces, which test what any
 * application may be sent, and otherwise one that a person's id, a
 * parameter's values or the application's own fields add, so the fixed ones
 * stay as likely however many the application adds.
 */
function pieceOf(fixed: readonly [string, ...string[]], added: readonly string[]): Arbitrary.Arbitrary<string> {
  const [first, ...rest] = [...new Set(added)].filter((value) => !fixed.includes(value))

  return first === undefined ? pick(fixed) : oneOf(pick(fixed), pick([first, ...rest]))
}

/**
 * A query of up to `maxPieces` of the pieces, each its own parameter, so a
 * piece such as `redirect=//evil.test` reaches the code that reads it. The
 * pieces `&` and `=` still make the odd spellings.
 */
function queryOf(piece: Arbitrary.Arbitrary<string>, maxPieces: number): Arbitrary.Arbitrary<string> {
  return Arbitrary.map(stepsOf(piece, { maxLength: maxPieces }), (chosen) => chosen.join('&'))
}

/** Where a request goes, and the fields of the form it fills, if any. */
interface Target {
  readonly method: string
  readonly path: string
  readonly form: ReadonlyArray<string>
}

/**
 * Requests to the application's routes, as a browser, an API client or an
 * attacker sends them: any method, each declared path with each of its
 * placeholders' values, the same paths spelled another way, each form with
 * fields added, queries, bodies in every shape, and headers from this site
 * and others, from each person and a signed-out visitor. By default three
 * requests in ten are what a browser on the site sends, its pages and its
 * forms, so they reach their actions; four send one part of such a request
 * another way, so a refusal shows the part it refused; the rest send every
 * part any way. `mix` weighs them otherwise. A failing request shrinks
 * toward the browser's. Wrap or map the generator for more.
 */
export function fuzzRequest<const Paths extends Readonly<Record<string, string>>, const Person extends string>(
  options: FuzzRequestOptions<Paths, Person>
): Arbitrary.Arbitrary<FuzzRequest<Person>> {
  const origin = options.origin ?? 'http://localhost'
  const mix = options.mix ?? REQUEST_MIX

  if (!Object.values(mix).every((weight) => Number.isSafeInteger(weight) && weight >= 0) || mix.browser + mix.onePart + mix.any === 0) {
    throw new RangeError(`fuzzRequest: mix's weights must be whole numbers, not all 0, not ${show(mix)}`)
  }

  const templates = nonEmpty(Object.values(options.paths), '/')
  const params: Readonly<Record<string, Values>> = options.params
  const valuesOf = (name: string): Values => (Object.hasOwn(params, name) ? params[name] : ['x'])
  const paramValues = Object.keys(params).flatMap((name) => params[name])

  /** The template with each placeholder filled by one of its values. */
  const filled = (template: string): Arbitrary.Arbitrary<string> =>
    Arbitrary.map(
      Arbitrary.all(Object.fromEntries(placeholdersOf(template).map((name) => [name, pick(valuesOf(name))]))),
      (values: Readonly<Record<string, string>>) => template.replace(placeholder, (_match, name: string) => encodeURIComponent(values[name] ?? 'x'))
    )

  const declaredBy = (method: Arbitrary.Arbitrary<string>) => Arbitrary.flatMap(pick(templates), (template) =>
    Arbitrary.map(Arbitrary.all({ method, path: filled(template) }), (target): Target => ({ ...target, form: [] }))
  )
  const declared = declaredBy(weighted(...METHODS))

  const segments = templates.flatMap((template) => template.split('/').filter((segment) => segment !== '' && !segment.startsWith('{')).map((segment) => `/${segment}`))
  const craftedPath = Arbitrary.map(
    stepsOf(pieceOf(PATH_PIECES, [...segments, ...segments.map((segment) => segment.toUpperCase()), ...paramValues, ...paramValues.map(encodedFirst)]), { maxLength: 6 }),
    (chosen) => (chosen.join('').startsWith('/') ? chosen.join('') : `/${chosen.join('')}`)
  )
  const crafted = Arbitrary.map(Arbitrary.all({ method: weighted(...METHODS), path: craftedPath }), (target): Target => ({ ...target, form: [] }))

  const [firstForm, ...otherForms]: ReadonlyArray<FormTarget> = [
    ...(options.forms ?? []).map((form) => ({ method: form.method, path: form.path, fields: Arbitrary.all(form.fields.map(filled)) })),
    ...(options.routes === undefined ? [] : formsOfRoutes(options.routes.getRegistry().all())),
  ]
  const forms = firstForm === undefined
    ? undefined
    : Arbitrary.flatMap(oneOf(Arbitrary.Constant(firstForm), ...otherForms.map((form) => Arbitrary.Constant(form))), (form) =>
        Arbitrary.map(Arbitrary.all({ path: filled(form.path), fields: form.fields }), (target): Target => ({ method: form.method, path: target.path, form: target.fields }))
      )
  const target = forms === undefined ? oneOf(declared, declared, declared, crafted) : oneOf(declared, forms, forms, declared, crafted)

  const asFields = [
    ...Object.keys(params).flatMap((name) => params[name].flatMap((value) => [`${name}=${value}`, `id=${value}`])),
    ...options.people.flatMap((person) => [`userId=${person}`, `user_id=${person}`]),
  ]
  const added = stepsOf(pieceOf(FIELD_PIECES, [...asFields, ...(options.fields ?? [])]), { maxLength: 3 })
  const encoding = oneOf<FuzzBody['as']>(
    Arbitrary.Constant('form'),
    Arbitrary.Constant('json'),
    Arbitrary.Constant('multipart'),
    Arbitrary.Constant('none'),
    Arbitrary.Constant('text')
  )

  const host = URL.canParse(origin) ? new URL(origin).host : 'localhost'
  const otherScheme = origin.startsWith('https:') ? origin.replace('https:', 'http:') : origin.replace('http:', 'https:')
  const firstPath = templates[0].replace(placeholder, (_match, name: string) => valuesOf(name)[0])
  // Each header any way that tests a refusal, and as a browser on this site sends it.
  const headers: Arbitrary.Arbitrary<Readonly<Record<HeaderName, string>>> = Arbitrary.all({
    accept: weighted(['', 2], ['application/json', 2], ['text/html', 1], ['*/*', 1], ['text/html,application/xhtml+xml', 1], ['application/json, text/html', 1]),
    'content-type': weighted([MATCHING, 6], ['', 1], ['application/x-www-form-urlencoded', 1], ['application/json', 1], ['multipart/form-data; boundary=x', 1], ['text/plain', 1], [' application/json', 1], ['APPLICATION/JSON', 1]),
    origin: weighted(['', 3], [origin, 3], ['https://evil.test', 1], ['null', 1], [`http://${host}.evil.test`, 1], [otherScheme, 1]),
    referer: weighted(['', 3], [`${origin}${firstPath}`, 3], ['https://evil.test/x', 1], [`${origin}//evil.test/`, 1]),
    'x-inertia': pick(['', 'true']),
    'x-inertia-version': weighted(['', 3], ['1', 1], ['stale', 1]),
    'x-http-method-override': weighted(['', 4], ['DELETE', 1], ['PUT', 1]),
    authorization: weighted(['', 4], ['Bearer x', 1], ['Basic eDp4', 1]),
    'user-agent': pick(['', 'curl/8.0']),
    'sec-fetch-site': weighted(['', 3], ['same-origin', 1], ['cross-site', 1]),
    cookie: weighted(['', 4], ['session=x', 1], ['better-auth.session_token=forged', 1]),
  })
  const browserHeaders: Arbitrary.Arbitrary<Readonly<Record<HeaderName, string>>> = Arbitrary.all({
    accept: weighted(['', 2], ['text/html,application/xhtml+xml', 2], ['application/json', 2]),
    'content-type': Arbitrary.Constant(MATCHING),
    origin: weighted(['', 1], [origin, 2]),
    referer: weighted(['', 1], [`${origin}${firstPath}`, 2]),
    'x-inertia': pick(['', 'true']),
    'x-inertia-version': Arbitrary.Constant(''),
    'x-http-method-override': Arbitrary.Constant(''),
    authorization: Arbitrary.Constant(''),
    'user-agent': pick(['', 'curl/8.0']),
    'sec-fetch-site': pick(['', 'same-origin']),
    cookie: Arbitrary.Constant(''),
  })

  const person = oneOf<Person | null>(Arbitrary.Constant(null), ...options.people.map((each) => Arbitrary.Constant(each)))
  // The part a request sends another way: what it asks for and sends as often as all its headers together.
  const onePart = weighted<Part>(['target', 3], ['query', 3], ['body', 2], ['fields', 3], ...HEADER_NAMES.map((name) => [name, 1] as const))

  // Every part of a request any way at all, and as a browser on this site
  // sends it: its pages by GET, its forms with their own fields and a body
  // that matches its Content-Type, no added fields and no forged headers.
  const anyWay = Arbitrary.all({
    target,
    query: queryOf(pieceOf(QUERY_PIECES, [...asFields, ...(options.query ?? [])]), 4),
    headers,
    encoding,
    added,
    text: pick(RAW_BODIES),
  })
  const browsed = Arbitrary.all({
    target: forms === undefined ? declaredBy(weighted(['GET', 6], ['HEAD', 1])) : oneOf(forms, declaredBy(weighted(['GET', 6], ['HEAD', 1])), forms),
    query: oneOf(Arbitrary.Constant(''), queryOf(pieceOf(['page=2'], options.query ?? []), 2)),
    headers: browserHeaders,
    encoding: oneOf<FuzzBody['as']>(Arbitrary.Constant('form'), Arbitrary.Constant('json'), Arbitrary.Constant('multipart')),
    added: Arbitrary.Constant<ReadonlyArray<string>>([]),
    text: Arbitrary.Constant(RAW_BODIES[0]),
  })

  return Arbitrary.map(
    // A browser's request, or one with a single part sent another way, so a
    // refusal shows what it refused and most requests reach their actions;
    // else every part any way. A failure shrinks toward a browser's request.
    Arbitrary.all({ person, browsed, anyWay, mode: weighted(['browser', mix.browser], ['one part', mix.onePart], ['any', mix.any]), part: onePart }),
    (parts): FuzzRequest<Person> => {
      const from = (name: Part) => (parts.mode === 'any' || (parts.mode === 'one part' && parts.part === name) ? parts.anyWay : parts.browsed)
      const target = from('target').target
      const { encoding, text } = from('body')
      const sentHeaders = Object.fromEntries(HEADER_NAMES.map((name) => [name, from(name).headers[name]]))
      const fields = [...target.form, ...from('fields').added]
      const body: FuzzBody = encoding === 'none' ? { as: 'none' } : encoding === 'text' ? { as: 'text', text } : { as: encoding, fields }
      const contentType = sentHeaders['content-type'] === MATCHING ? MATCHING_TYPE[encoding] : sentHeaders['content-type']

      return {
        person: parts.person,
        method: target.method,
        path: target.path,
        query: from('query').query,
        headers: { ...sentHeaders, 'content-type': contentType },
        body,
      }
    }
  )
}

/** The fields' entries, as a form encodes them. */
function entriesOf(fields: ReadonlyArray<string>): Array<[string, string]> {
  return [...new URLSearchParams(fields.join('&'))]
}

function bodyInit(body: FuzzBody): BodyInit | undefined {
  switch (body.as) {
    case 'none':
      return undefined
    case 'form':
      return body.fields.join('&')
    case 'json':
      return JSON.stringify(Object.fromEntries(entriesOf(body.fields)))
    case 'multipart': {
      const form = new FormData()

      for (const [key, value] of entriesOf(body.fields)) form.append(key, value)

      return form
    }
    case 'text':
      return body.text
  }
}

/** Whether the request carries its body: a GET or a HEAD carries none. */
function carriesBody(sent: FuzzRequest): boolean {
  const method = sent.method.toUpperCase()

  return method !== 'GET' && method !== 'HEAD'
}

/** The URL and init of the request `sent` describes. */
function partsOf(sent: FuzzRequest, origin: string) {
  const body = carriesBody(sent) ? bodyInit(sent.body) : undefined
  const init: RequestInit = { method: sent.method, headers: Object.fromEntries(Object.entries(sent.headers).filter(([, value]) => value !== '')) }

  if (body !== undefined) init.body = body

  return { url: `${origin}${sent.path}${sent.query === '' ? '' : `?${sent.query}`}`, init }
}

/** The request `sent` describes, or nothing when `fetch` itself refuses to make it: it never reaches a Worker. */
export function requestOf(sent: FuzzRequest, origin = 'http://localhost'): Request | undefined {
  const { url, init } = partsOf(sent, origin)

  try {
    return new Request(url, init)
  } catch {
    return undefined
  }
}

/** How many requests sendFuzzRequest has sent, each from a client address of its own. */
let clients = 0

/** An answer to a generated request: its response, the body read once, and what the error observer saw. */
export interface FuzzAnswer {
  readonly response: Response
  readonly text: string
  /** Each failure and defect the error observer saw while the request ran, its background work's among them. */
  readonly observed: ReadonlyArray<EffectErrorEvent>
}

/**
 * Send `sent` through the application with `env`, the bindings for its
 * person: `testEnv(signedIn(row), bindings)` for a member, `testEnv(bindings)`
 * for a visitor. Nothing when `fetch` refuses to make the request. The answer
 * holds what the error observer saw, which goes there in place of the
 * application's own observer, so `brokenPromises` sees a defect no answer
 * shows, such as one in background work after the action succeeded. Each
 * request comes from a client address of its own (`CF-Connecting-IP`), so
 * a per-client limit never carries from one case to the next.
 */
export async function sendFuzzRequest(
  app: TestApp,
  sent: FuzzRequest,
  env: TestBindings,
  origin = 'http://localhost'
): Promise<FuzzAnswer | undefined> {
  if (requestOf(sent, origin) === undefined) return undefined

  const { url, init } = partsOf(sent, origin)
  const headers = new Headers(init.headers)

  // Each request is a client of its own, as testBrowser's browsers are, so a
  // per-client limit, such as Better Auth's on signing in, counts cases and
  // test files apart; one whose headers name its address keeps it.
  if (!headers.has('CF-Connecting-IP')) {
    clients += 1
    const address = `198.19.${Math.floor(clients / 250) % 250}.${(clients % 250) + 1}`

    headers.set('CF-Connecting-IP', address)
    if (!headers.has('X-Forwarded-For')) headers.set('X-Forwarded-For', address)
  }

  const { env: observing, observed } = observingEnv(env)
  const response = await app.request(url, { ...init, headers }, observing)

  return { response, text: await response.text(), observed }
}

/** An error as the reason a rule broke names it: its message, or the fields a tagged error without one carries. */
function described(error: unknown): string {
  if (!(error instanceof Error)) return show(error)

  const fields = Object.fromEntries(Object.entries(error).filter(([key]) => key !== '_tag'))

  return error.message === '' ? `${error.name} ${show(fields)}` : `${error.name}: ${error.message}`
}

export interface PromisesOptions {
  /** The site's origin. Default `http://localhost`. */
  readonly origin?: string
  /** Where a signed-out visitor is sent to sign in: `auth.signInPath`. Default `/login`. */
  readonly signInPath?: string
}

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const Envelope = S.Struct({ code: S.String, tag: S.String, message: S.String, httpStatus: S.Number })

/** The origin a Referer names, or nothing for none. */
function originOf(referer: string): string {
  return URL.canParse(referer) ? new URL(referer).origin : ''
}

/**
 * Whether a request reads JSON, by the rule docs/json.md states: not an
 * Inertia visit, and it asks for JSON or sends it, or asks for no HTML while
 * it sends an Accept or an Authorization header.
 */
function readsJson(header: (name: string) => string): boolean {
  if (header('x-inertia') === 'true') return false

  const accept = header('accept')

  if (accept.includes('application/json') || header('content-type').includes('application/json')) return true

  return !accept.includes('text/html') && (accept !== '' || header('authorization') !== '')
}

/** Text with each percent-encoding undone, as often as it nests, so `%252f` reads as `/`. */
function decoded(text: string): string {
  let current = text

  for (let round = 0; round < 3; round++) {
    let next: string

    try {
      next = decodeURIComponent(current)
    } catch {
      return current
    }

    if (next === current) return current

    current = next
  }

  return current
}

/**
 * The hosts, other than the site's own, that a request names in any text its
 * sender chose: its path, query, body, Origin and Referer, where `//host` or
 * `\\host` reads as another site.
 */
function namedHosts(sent: FuzzRequest, siteHost: string): Set<string> {
  const body = sent.body.as === 'none' ? [] : sent.body.as === 'text' ? [sent.body.text] : sent.body.fields
  const text = decoded([sent.path, sent.query, sent.headers.origin ?? '', sent.headers.referer ?? '', ...body].join(' '))
  const hosts = new Set<string>()

  for (const match of text.matchAll(/[/\\]{2}([^/\\?#\s&"'=;]+)/g)) {
    const host = URL.canParse(`http://${match[1]}`) ? new URL(`http://${match[1]}`).host : ''

    if (host !== '' && host !== siteHost) hosts.add(host)
  }

  return hosts
}

/**
 * How an answer breaks the rules the framework keeps for every
 * application, empty when it keeps them all:
 *
 * - no request is answered with a 500 or another server error;
 * - a write another site's page sends, by its Origin or else its Referer,
 *   is refused with a 403, unless it carries an Authorization scheme no
 *   browser attaches by itself, such as Bearer;
 * - an answer to a signed-in person, or one that sets a cookie, is never
 *   kept by a shared cache;
 * - a JSON client, by docs/json.md's rule, gets every failure in the JSON
 *   envelope, and is never sent to sign in;
 * - an Inertia visit that changes something is redirected with a 303;
 * - no answer sends the visitor to another site the request named, such as
 *   `?redirect=//evil.test`, by its Location or its X-Inertia-Location;
 * - no request makes a defect, in its action, a layer, shared props or its
 *   background work, and no background work fails: `sendFuzzRequest`
 *   records what the error observer sees, which no answer may show;
 * - no page setupWeb's `ssr` draws on the server fails to draw there, which
 *   the visitor never sees, since the browser then draws it.
 */
export function brokenPromises(sent: FuzzRequest, answer: FuzzAnswer, options: PromisesOptions = {}): string[] {
  const broken: string[] = []
  const origin = options.origin ?? 'http://localhost'
  const signInPath = options.signInPath ?? '/login'
  const { response, text } = answer
  const method = sent.method.toUpperCase()
  const header = (name: string) => sent.headers[name] ?? ''

  if (response.status >= 500) broken.push(`answered ${response.status}`)

  const from = header('origin') === '' ? originOf(header('referer')) : header('origin')
  const forgeable = header('authorization') === '' || header('authorization').startsWith('Basic ')

  if (WRITES.has(method) && from !== '' && from !== origin && forgeable && response.status !== 403) {
    broken.push(`a write from ${from} answered ${response.status}, not 403`)
  }

  const cacheControl = response.headers.get('cache-control') ?? ''

  if ((sent.person !== null || response.headers.has('set-cookie')) && (!/no-store|private/.test(cacheControl) || /public|s-maxage/.test(cacheControl))) {
    broken.push(`${sent.person === null ? 'a cookie-setting' : 'a signed-in'} answer has Cache-Control ${show(cacheControl)}`)
  }

  if (readsJson(header)) {
    if (response.status >= 400 && method !== 'HEAD') {
      const envelope = S.decodeUnknownExit(S.fromJsonString(Envelope))(text)

      if (envelope._tag === 'Failure' || envelope.value.httpStatus !== response.status) {
        broken.push(`a JSON client's ${response.status} came as ${show(text.slice(0, 80))}`)
      }
    }

    const location = response.headers.get('location') ?? ''

    if (response.status >= 300 && response.status < 400 && URL.canParse(location, origin) && new URL(location, origin).pathname === signInPath) {
      broken.push('a JSON client was sent to sign in')
    }
  }

  if (header('x-inertia') === 'true' && ['PUT', 'PATCH', 'DELETE'].includes(method) && response.status >= 300 && response.status < 400 && response.status !== 303 && response.status !== 304) {
    broken.push(`an Inertia ${method} was redirected with ${response.status}`)
  }

  const siteHost = URL.canParse(origin) ? new URL(origin).host : 'localhost'
  const named = namedHosts(sent, siteHost)

  for (const location of [response.headers.get('location'), response.headers.get('x-inertia-location')]) {
    const target = location !== null && URL.canParse(location, origin) ? new URL(location, origin) : undefined

    if (target !== undefined && named.has(target.host)) broken.push(`sent the visitor to ${target.host}, a site the request named, by ${show(location)}`)
  }

  for (const event of answer.observed) {
    const operation = event.metadata?.operation

    if (event.kind === 'defect' && operation === 'ssr') {
      // The page still answered, drawn in the browser, so only the observer shows it.
      broken.push(`could not draw ${String(event.metadata?.component ?? 'the page')} on the server: ${described(event.error)}`)
    } else if (event.kind === 'defect') broken.push(`made a defect${Predicate.isString(operation) ? ` in ${operation}` : ''}: ${described(event.error)}`)
    // Background work names its operation; an action's failure the error page answered names none.
    else if (event.handling === 'unhandled' && Predicate.isString(operation)) broken.push(`its background work ${operation} failed: ${described(event.error)}`)
  }

  return broken
}

/**
 * Each private text the answer shows, in its body or its headers, to anyone
 * but the person it belongs to: `canaries` gives each person text only their
 * own records hold, such as the name of a private project.
 */
export function leaks<Person extends string>(
  sent: FuzzRequest<Person>,
  answer: FuzzAnswer,
  canaries: Readonly<Partial<Record<Person, string | ReadonlyArray<string>>>>
): string[] {
  const headers: string[] = []

  answer.response.headers.forEach((value, name) => void headers.push(`${name}: ${value}`))

  const shown = `${answer.text}\n${headers.join('\n')}`
  const owned: ReadonlyArray<readonly [string, string | ReadonlyArray<string> | undefined]> = Object.entries(canaries)

  return owned.flatMap(([owner, texts = []]) =>
    owner === sent.person
      ? []
      : (Predicate.isString(texts) ? [texts] : texts).filter((text) => shown.includes(text)).map((text) => `showed ${owner}'s ${show(text)} to ${sent.person ?? 'a visitor'}`)
  )
}

/** A table's rows before a request and after it. */
export interface RowsChange<Row> {
  readonly before: ReadonlyArray<Row>
  readonly after: ReadonlyArray<Row>
}

/**
 * Each change to the rows that someone other than their owner made: a row
 * deleted or changed by someone else, a row moved to another owner, or a
 * row created for someone other than the sender.
 */
export function strangerWrites<Row>(
  sent: FuzzRequest,
  rows: RowsChange<Row>,
  keys: { readonly id: (row: Row) => string; readonly owner: (row: Row) => string }
): string[] {
  const broken: string[] = []
  const sender = sent.person ?? 'a visitor'

  for (const row of rows.before) {
    const now = rows.after.find((candidate) => keys.id(candidate) === keys.id(row))
    const owner = keys.owner(row)

    if (now === undefined && sent.person !== owner) broken.push(`${sender} deleted ${owner}'s ${keys.id(row)}`)
    if (now !== undefined && keys.owner(now) !== owner) broken.push(`${sender} moved ${owner}'s ${keys.id(row)} to ${keys.owner(now)}`)
    else if (now !== undefined && show(now) !== show(row) && sent.person !== owner) broken.push(`${sender} changed ${owner}'s ${keys.id(row)} to ${show(now)}`)
  }

  for (const row of rows.after) {
    if (!rows.before.some((candidate) => keys.id(candidate) === keys.id(row)) && keys.owner(row) !== sent.person) {
      broken.push(`${sender} created ${show(row)}`)
    }
  }

  return broken
}

/** The change a refused request (4xx) made to the rows, which should be none. */
/** A row's identity and owner, as strangerWrites reads them. */
export interface RowKeys<Row> {
  readonly id: (row: Row) => string
  readonly owner: (row: Row) => string
}

/** A model whose binding says only its owner may load it. */
const ownedModel = (model: RouteModelMetadata): model is RouteModelMetadata & { readonly access: { readonly ownedBy: string } } =>
  Predicate.hasProperty(model.access, 'ownedBy')

/** A row's value for a column, by its property key or, as a raw query returns it, its snake_case name. */
function columnOf(row: object, key: string): string {
  const value: unknown = Object.getOwnPropertyDescriptor(row, key)?.value ??
    Object.getOwnPropertyDescriptor(row, key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`))?.value

  return String(value)
}

/**
 * The keys `strangerWrites` reads a table's rows by, from the route table: a
 * row's primary key, and the column its binding's `ownedBy` names. A row is
 * read by the column's property key or its snake_case name, so rows a
 * Drizzle select or a raw query returns both work.
 *
 * @example
 * strangerWrites(sent, change, ownership(routes, 'projects'))
 */
export function ownership<Row extends object>(routes: FuzzRoutes, table: string): RowKeys<Row> {
  const model = routes.getRegistry().all().flatMap((route) => route.models).find((each) => each.table === table && ownedModel(each))

  if (model === undefined || !ownedModel(model)) {
    throw new Error(`No binding of ${table} says who owns its rows: give one ownedBy, or pass strangerWrites the row's { id, owner } yourself.`)
  }

  return { id: (row) => columnOf(row, model.primaryKey), owner: (row) => columnOf(row, model.access.ownedBy) }
}

export function refusedWrites<Row>(answer: FuzzAnswer, rows: RowsChange<Row>): string[] {
  const status = answer.response.status

  return status >= 400 && status < 500 && show(rows.before) !== show(rows.after) ? [`answered ${status} after changing ${show(rows.before)} to ${show(rows.after)}`] : []
}

/** How many of the records a session's steps created a later step names: the latest, and the one before it. */
const REFERENCES = 2

/** A reference as a step holds it, `~note.0`, or with its `~` percent-encoded, as fuzzRequest spells a value another way. */
const REFERENCE = /(~|%7[eE])([A-Za-z_$][\w$-]*)\.(\d+)/g

/** A session's steps are mostly a browser's, so most reach their actions and leave state for the next. */
const SESSION_MIX: FuzzRequestMix = { browser: 6, onePart: 3, any: 1 }

export interface FuzzSessionOptions<Paths extends Readonly<Record<string, string>>, Person extends string> extends FuzzRequestOptions<Paths, Person> {
  /**
   * The placeholders whose records the session's steps create, as
   * `startFuzzSession`'s `created` reads them. Each takes references
   * beside its values: `~note.0` names the latest note a step created,
   * `~note.1` the one before, counting round the ones there are.
   */
  readonly creates: ReadonlyArray<PathParamName<Paths[keyof Paths]>>
  /** The most steps a session holds. Default 24. */
  readonly maxLength?: number
}

/**
 * Sessions of requests to one application, for state that lasts between
 * them: `stepsOf` sequences of `fuzzRequest`'s requests, where a
 * placeholder `creates` names may take a record an earlier step created,
 * so "ada creates, grace reads, ada deletes, grace writes" is generated.
 * Send each through `startFuzzSession`. By default six steps in ten are a
 * browser's, three send one part another way and one every part.
 */
export function fuzzSession<const Paths extends Readonly<Record<string, string>>, const Person extends string>(
  options: FuzzSessionOptions<Paths, Person>
): Arbitrary.Arbitrary<Array<FuzzRequest<Person>>> {
  const given: Readonly<Record<string, Values>> = options.params
  const references = Object.fromEntries(options.creates.map((name) => [
    name,
    [...(Object.hasOwn(given, name) ? given[name] : []), ...Array.from({ length: REFERENCES }, (_, back) => `~${name}.${back}`)],
  ]))

  return stepsOf(
    fuzzRequest({ ...options, params: { ...options.params, ...references }, mix: options.mix ?? SESSION_MIX }),
    { maxLength: options.maxLength ?? 24 }
  )
}

export interface StartFuzzSessionOptions<Person extends string> {
  /** The application's declared paths, so the model reads which records a step's path names. */
  readonly paths: Readonly<Record<string, string>>
  /** The bindings each person's browser sends with: `testEnv(signedIn(row), bindings)` for a member, `testEnv(bindings)` for a visitor. */
  readonly env: (person: Person | null) => TestBindings
  /** Who owns each record the database starts with, by the value a path names it by. */
  readonly owners: Readonly<Record<string, Person>>
  /**
   * The records a step created, by placeholder, as `{ note: id }`, read
   * from an answer that succeeded: a JSON answer's id, or a redirect's
   * Location, as the application's actions answer. Nothing for another.
   */
  readonly created: (sent: FuzzRequest<Person>, answer: FuzzAnswer) => Readonly<Record<string, string>> | undefined
  /** The site's origin. Default `http://localhost`. */
  readonly origin?: string
  /** Where a signed-out visitor is sent to sign in, which no write that succeeded answers. Default `/login`. */
  readonly signInPath?: string
}

/** A step a session sent, and its answer. */
export interface FuzzStep<Person extends string = string> {
  /** The request as sent, each reference replaced by the id of the record it names. */
  readonly sent: FuzzRequest<Person>
  readonly answer: FuzzAnswer
  /** The ids of the records the step named by reference. */
  readonly referenced: ReadonlyArray<string>
}

/**
 * One application's session: a browser for each person, the records its
 * steps created, and a model of who owns each record, which the rules
 * check each answer against.
 */
export interface FuzzSession<Person extends string = string> {
  /**
   * Send a step through its person's browser, which keeps the cookies its
   * answers set, with each reference replaced by the record it names, and
   * update the model when it succeeded: below 400, not sent to sign in, and
   * with no failure the framework answered, such as a form that failed
   * validation sent back to its page. A reference to a record no step has
   * created yet stays as it is, and names none. Nothing when `fetch`
   * refuses to make the request.
   */
  send(step: FuzzRequest<Person>): Promise<FuzzStep<Person> | undefined>
  /**
   * Send a request as its person's last step went, with the cookies their
   * browser held before it, each to the paths it covers, keeping none the
   * answer sets: a request beside the session, such as the same step naming
   * a missing record.
   */
  probe(sent: FuzzRequest<Person>): Promise<FuzzAnswer | undefined>
  /**
   * Who owns a record, by the model: the person `owners` gives, or for one
   * a step created, the owner of the record its path names last, such as
   * the project a note was posted to, else the person who sent it. A record
   * a step creates again after a step deleted it is a new one, and its
   * owner is decided again.
   */
  ownerOf(id: string): Person | null | undefined
  /**
   * Whether the record is in the model and no step that succeeded deleted
   * it, a DELETE to a path that names it last, since it was last created.
   */
  exists(id: string): boolean
  /**
   * The canaries `leaks` checks a step's answer against: the texts
   * `seeded` gives each person, and the ids of the records each owns that
   * steps created and `viewer` has never sent, as no one but their owner
   * learns them unless the application shows them.
   */
  canaries(
    viewer: Person | null,
    seeded: Readonly<Partial<Record<Person, string | ReadonlyArray<string>>>>
  ): Readonly<Record<string, ReadonlyArray<string>>>
  /** A line for each step sent: who sent what, the answer's status, and the records it created. */
  readonly history: ReadonlyArray<string>
}

/** A record of a session's model, in its latest life. */
interface ModelRecord<Person extends string> {
  readonly owner: Person | null
  /** 0 for a record the database starts with, and one more each time a step creates it. */
  readonly generation: number
  readonly deleted: boolean
}

/**
 * How a step's answer went, as the model reads it: its action finished, a
 * failure answered below 400 sent the visitor elsewhere, as a form that
 * fails validation goes back to its page and a signed-out visitor goes to
 * sign in, or it was refused, at 400 or above.
 */
type Outcome = 'succeeded' | 'bounced' | 'refused'

/**
 * A failure or defect the framework answered for the request itself: one
 * left unhandled that, unlike its background work's, names no operation. A
 * failure the application reported and handled is none.
 */
const answeredFailure = (event: EffectErrorEvent): boolean =>
  event.handling === 'unhandled' && !Predicate.isString(event.metadata?.operation)

/** An answer as its browser received it: what it requested, and the cookies the answer set. */
interface Received {
  readonly target: string
  readonly setCookies: ReadonlyArray<string>
}

/** A person's browser, what the error observer saw of its requests, and each answer it received, in order. */
interface ObservedBrowser {
  readonly browser: TestBrowser
  readonly observed: ReadonlyArray<EffectErrorEvent>
  readonly received: ReadonlyArray<Received>
}

/** A declared path's segments, each a placeholder's name or the text it must be. */
type Template = ReadonlyArray<{ readonly name: string } | { readonly text: string }>

const PLACEHOLDER_SEGMENT = /^\{([^}:]+)(?::[^}]+)?\}$/

/** A segment as the router reads it, or as it is when it is not percent-encoding. */
function decodedSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/** The values the first declared path `path` matches gives its placeholders, in order, or none. */
function recordsNamed(path: string, templates: ReadonlyArray<Template>): string[] {
  const segments = path.split('/').filter((segment) => segment !== '').map(decodedSegment)
  const template = templates.find((each) => each.length === segments.length && each.every((part, index) => 'name' in part || part.text === segments[index]))

  return template === undefined ? [] : template.flatMap((part, index) => ('name' in part ? [segments[index]] : []))
}

/** A path's segments and a query's names and values, each decoded as the application reads it. */
function urlValues(path: string, query: string): string[] {
  return [...path.split('/').map(decodedSegment), ...[...new URLSearchParams(query)].flat()]
}

/**
 * The values a request sends, each whole as the application reads it: its
 * path's segments, its query's and fields' names and values, its text body,
 * and each header, with the segments and query of one that is a URL, as a
 * Referer is. A GET or HEAD sends no body.
 */
function sentValues(sent: FuzzRequest): Set<string> {
  const body = !carriesBody(sent) || sent.body.as === 'none' ? [] : sent.body.as === 'text' ? [sent.body.text] : entriesOf(sent.body.fields).flat()
  const headers = Object.values(sent.headers).flatMap((value) => {
    const url = URL.canParse(value) ? new URL(value) : undefined

    return url === undefined ? [value] : [value, ...urlValues(url.pathname, url.search)]
  })

  return new Set([...urlValues(sent.path, sent.query), ...body, ...headers])
}

/** The request's method and target, and its body's fields, on one line. */
function requestLine(sent: FuzzRequest): string {
  const body = sent.body.as === 'none' ? '' : sent.body.as === 'text' ? ` text ${show(sent.body.text)}` : ` ${sent.body.as} ${sent.body.fields.join('&')}`

  return `${sent.method} ${sent.path}${sent.query === '' ? '' : `?${sent.query}`}${body}`
}

/**
 * Start a session of `fuzzSession`'s steps against one application, its
 * database as the test seeded it: `owners` says who owns each seeded
 * record, and `created` reads each record a step creates. The model gives
 * a created record to the owner of the record its path names last, such as
 * the project a note was posted to, or else to its sender, and marks a
 * record deleted when a DELETE naming it succeeds. A record created again
 * after that is a new one.
 */
export function startFuzzSession<Person extends string>(app: TestApp, options: StartFuzzSessionOptions<Person>): FuzzSession<Person> {
  const origin = options.origin ?? 'http://localhost'
  const signInPath = options.signInPath ?? '/login'
  // Each declared path, the ones with more fixed segments first, as a router prefers them.
  const templates: ReadonlyArray<Template> = Object.values(options.paths)
    .map((path): Template => path.split('/').filter((segment) => segment !== '').map((segment) => {
      const name = PLACEHOLDER_SEGMENT.exec(segment)?.[1]

      return name === undefined ? { text: segment } : { name }
    }))
    .sort((first, second) => second.filter((part) => 'text' in part).length - first.filter((part) => 'text' in part).length)
  const records = new Map<string, ModelRecord<Person>>(Object.entries(options.owners).map(([id, owner]) => [id, { owner, generation: 0, deleted: false }]))
  // The ids of the records steps created, by placeholder, the latest last.
  const created = new Map<string, string[]>()
  // The created records each person has sent in a request, and so knows.
  const known = new Map<Person | null, Set<string>>()
  const browsers = new Map<Person | null, ObservedBrowser>()
  // How many answers each person's browser had received before their last step.
  const receivedBefore = new Map<Person | null, number>()
  const history: string[] = []

  // A browser whose requests give what the error observer sees to its list,
  // as sendFuzzRequest's do, and whose answers are kept.
  const observedBrowser = (person: Person | null, answering: TestApp): ObservedBrowser => {
    const { env, observed } = observingEnv(options.env(person))
    const received: Received[] = []
    const keeping: TestApp = {
      async request(target, init, given) {
        const response = await answering.request(target, init, given)

        received.push({ target, setCookies: response.headers.getSetCookie() })

        return response
      },
    }

    return { browser: testBrowser(keeping, env), observed, received }
  }
  const browserOf = (person: Person | null): ObservedBrowser => {
    const browser = browsers.get(person) ?? observedBrowser(person, app)

    browsers.set(person, browser)

    return browser
  }

  const resolve = (step: FuzzRequest<Person>): { readonly sent: FuzzRequest<Person>; readonly referenced: ReadonlyArray<string> } => {
    const referenced = new Set<string>()
    const replaced = (text: string) => text.replace(REFERENCE, (reference, tilde: string, name: string, back: string) => {
      const ids = created.get(name) ?? []
      const id = ids[ids.length - 1 - (Number(back) % Math.max(1, ids.length))]

      if (id === undefined) return reference

      referenced.add(id)

      return tilde === '~' ? encodeURIComponent(id) : encodedFirst(encodeURIComponent(id))
    })
    const body: FuzzBody = step.body.as === 'none'
      ? step.body
      : step.body.as === 'text' ? { as: 'text', text: replaced(step.body.text) } : { as: step.body.as, fields: step.body.fields.map(replaced) }
    const headers = Object.fromEntries(Object.entries(step.headers).map(([name, value]) => [name, replaced(value)]))
    // A browser names its page's origin on every request that may change
    // something, as the person's does, so the rules read the Origin it sent.
    const writes = !['GET', 'HEAD'].includes(step.method.toUpperCase())
    const sent: FuzzRequest<Person> = {
      ...step,
      path: replaced(step.path),
      query: replaced(step.query),
      headers: writes && (headers.origin ?? '') === '' ? { ...headers, origin } : headers,
      body,
    }

    return { sent, referenced: [...referenced] }
  }

  /** Send through a browser, as `sendFuzzRequest` sends through the application, with what the observer saw meanwhile. */
  const through = async ({ browser, observed }: ObservedBrowser, sent: FuzzRequest<Person>): Promise<FuzzAnswer | undefined> => {
    if (requestOf(sent, origin) === undefined) return undefined

    const { url, init } = partsOf(sent, origin)
    const seen = observed.length
    const response = await browser.request(url, init)

    return { response, text: await response.text(), observed: observed.slice(seen) }
  }

  const outcomeOf = (answer: FuzzAnswer): Outcome => {
    const { status, headers } = answer.response
    const location = headers.get('location') ?? ''

    if (status >= 400) return 'refused'

    const toSignIn = status >= 300 && URL.canParse(location, origin) && new URL(location, origin).pathname === signInPath

    return toSignIn || answer.observed.some(answeredFailure) ? 'bounced' : 'succeeded'
  }

  return {
    async send(step) {
      const { sent, referenced } = resolve(step)
      const browser = browserOf(sent.person)

      receivedBefore.set(sent.person, browser.received.length)

      const answer = await through(browser, sent)

      if (answer === undefined) {
        history.push(`${sent.person ?? 'a visitor'} ${requestLine(sent)}: fetch refuses to make it`)

        return undefined
      }

      const values = sentValues(sent)
      const knows = known.get(sent.person) ?? new Set()

      // An id the step sent whole, or by a reference, is one its sender knows.
      for (const id of [...referenced, ...[...created.values()].flat().filter((id) => values.has(id))]) knows.add(id)

      known.set(sent.person, knows)

      const outcome = outcomeOf(answer)
      const made = outcome === 'succeeded' ? Object.entries(options.created(sent, answer) ?? {}) : []
      const named = recordsNamed(sent.path, templates).at(-1)
      const parent = named === undefined ? undefined : records.get(named)
      // The records the step made anew: none was there, or a step had deleted it.
      const born = new Set(made.map(([, id]) => id).filter((id) => records.get(id)?.deleted !== false))

      for (const id of born) {
        records.set(id, { owner: parent === undefined ? sent.person : parent.owner, generation: (records.get(id)?.generation ?? 0) + 1, deleted: false })
      }

      // A record the database started with, which `created` names again, no step created.
      const listed = made.filter(([, id]) => (records.get(id)?.generation ?? 0) > 0)

      for (const [name, id] of listed) {
        const ids = created.get(name) ?? []

        // A record made anew is the latest; one a step made before keeps its place.
        if (born.has(id)) created.set(name, [...ids.filter((other) => other !== id), id])
        else if (!ids.includes(id)) created.set(name, [...ids, id])
      }

      if (named !== undefined && sent.method.toUpperCase() === 'DELETE' && outcome === 'succeeded') {
        const record = records.get(named)

        if (record !== undefined) records.set(named, { ...record, deleted: true })
      }

      const notes = [
        String(answer.response.status),
        ...(outcome === 'bounced' ? ['bounced'] : []),
        ...(listed.length === 0 ? [] : [`created ${listed.map(([name, id]) => `${name} ${id}`).join(', ')}`]),
      ]

      history.push(`${sent.person ?? 'a visitor'} ${requestLine(sent)}: ${notes.join(', ')}`)

      return { sent, answer, referenced }
    },
    async probe(sent) {
      const before = (browsers.get(sent.person)?.received ?? []).slice(0, receivedBefore.get(sent.person) ?? 0)
      // A browser of its own is handed again, in order, the cookies each
      // answer set before the person's last step, and keeps them by its own
      // rules: the paths each covers, and which replaces which.
      const replay = before.values()
      const aside = observedBrowser(sent.person, {
        request: (target, init, given) => {
          const next = replay.next()

          return next.done === true ? app.request(target, init, given) : new Response(null, { status: 204, headers: next.value.setCookies.map((cookie) => ['set-cookie', cookie]) })
        },
      })

      for (const { target } of before) await aside.browser.request(target, { method: 'HEAD' })

      return through(aside, resolve(sent).sent)
    },
    ownerOf: (id) => records.get(id)?.owner,
    exists: (id) => records.get(id)?.deleted === false,
    canaries(viewer, seeded) {
      const knows = known.get(viewer) ?? new Set()
      const texts = new Map<string, Set<string>>()
      const given: ReadonlyArray<readonly [string, string | ReadonlyArray<string> | undefined]> = Object.entries(seeded)

      for (const [owner, each = []] of given) texts.set(owner, new Set(Predicate.isString(each) ? [each] : each))

      for (const id of [...created.values()].flat()) {
        const owner = records.get(id)?.owner

        if (owner === undefined || owner === null || knows.has(id)) continue

        texts.set(owner, (texts.get(owner) ?? new Set()).add(id))
      }

      return Object.fromEntries([...texts].map(([owner, each]) => [owner, [...each]]))
    },
    history,
  }
}

/** One generated step inside `fuzzWorkflow`. */
export type FuzzWorkflowStep =
  | { readonly kind: 'advance'; readonly durationMs: number }
  | { readonly kind: 'signal'; readonly eventName: string; readonly payload: unknown }
  | { readonly kind: 'unknownSignal'; readonly eventName: string; readonly payload: unknown }
  | { readonly kind: 'duplicateStart' }

/** One generated fuzz case for `fuzzWorkflow`. */
export interface FuzzWorkflowCase {
  readonly initialInput: unknown
  readonly idempotencyKey: string
  readonly steps: ReadonlyArray<FuzzWorkflowStep>
}

/** Driver or driver factory accepted by `fuzzWorkflow`. */
export type FuzzWorkflowDriver =
  | TestWorkflows<object>
  | (() => TestWorkflows<object> | Promise<TestWorkflows<object>>)

/** Options for `fuzzWorkflow`. */
export interface FuzzWorkflowOptions {
  /** Cases to run; `FUZZ_RUNS` overrides. Default 300. */
  readonly runs?: number
  /** Shrink candidates; `FUZZ_SHRINKS` overrides. Default 1,000. */
  readonly shrinks?: number
  /** Max steps per sequence generated by `stepsOf`. Default 12. */
  readonly maxLength?: number
  /** Custom arbitrary for initial workflow input. */
  readonly input?: Arbitrary.Arbitrary<unknown>
  /** Custom arbitraries for signal payloads, keyed by signal event name. */
  readonly signals?: Readonly<Record<string, Arbitrary.Arbitrary<unknown>>>
  /** Explicit cases checked before generated ones. */
  readonly examples?: ReadonlyArray<FuzzWorkflowCase>
}

function schemaArbitrary(schema: WorkflowSchema): Arbitrary.Arbitrary<unknown> {
  try {
    const generated = Arbitrary.schema(S.toType(schema))
    Effect.runSync(Arbitrary.sampleEffect(generated, { count: 5, seed: 'popweb' }))
    return generated
  } catch {
    return Arbitrary.Constant({})
  }
}

function allowedTransitionForHistory(
  spec: AnyWorkflowSpec,
  entry: TestWorkflowInstance['history'][number]
): boolean {
  return spec.rows.some((row) => {
    if (row.mark !== 'ok' || row.from !== entry.from) return false

    const targets = row.on === 'branch' ? row.to.split(' or ') : [row.to]
    if (!targets.includes(entry.to)) return false

    if (entry.kind === 'action') return row.on === 'then' || row.on === 'branch' || row.on === 'starts'
    if (entry.kind === 'timeout') return row.on === 'after'
    if (entry.kind === 'signal') return row.on === `on:${entry.eventName ?? ''}`
    return false
  })
}

/**
 * Fuzz a workflow state machine over sequences of `stepsOf` (timer advances,
 * valid signals, duplicate signals, out-of-order signals before wait or after
 * timeout, and idempotent duplicate starts), asserting total transition safety,
 * schema validity, and terminal immutability.
 */
export async function fuzzWorkflow(
  spec: AnyWorkflowSpec,
  driver: FuzzWorkflowDriver,
  options: FuzzWorkflowOptions = {}
): Promise<void> {
  const initialSchema = spec.states[spec.initial]?.data
  if (initialSchema === undefined) {
    throw new RangeError(`fuzzWorkflow: spec '${spec.name}' has missing initial state '${spec.initial}'.`)
  }

  const inputArb = options.input ?? schemaArbitrary(initialSchema)
  const waitDurations: number[] = []
  const signalSpecs = new Map<string, WorkflowSchema>()

  for (const def of Object.values(spec.states)) {
    if (def.kind !== 'wait') continue
    if (def.after !== undefined) waitDurations.push(def.after.durationMs)
    if (def.on !== undefined) {
      for (const [eventName, sig] of Object.entries(def.on)) {
        if (!signalSpecs.has(eventName)) signalSpecs.set(eventName, sig.schema)
      }
    }
  }

  const maxWait = waitDurations.length > 0 ? Math.max(...waitDurations) : 60_000
  const advanceCandidates = [...new Set([
    1_000,
    ...waitDurations.map((ms) => Math.max(1, Math.floor(ms / 2))),
    ...waitDurations,
    maxWait + 1_000,
  ])]
  const [firstDuration = 1_000, ...otherDurations] = advanceCandidates
  const durationArb = oneOf(
    Arbitrary.Constant(firstDuration),
    ...otherDurations.map((ms) => Arbitrary.Constant(ms))
  )

  const stepArbitraries: [Arbitrary.Arbitrary<FuzzWorkflowStep>, ...Arbitrary.Arbitrary<FuzzWorkflowStep>[]] = [
    Arbitrary.map(durationArb, (durationMs): FuzzWorkflowStep => ({ kind: 'advance', durationMs })),
    Arbitrary.Constant<FuzzWorkflowStep>({ kind: 'unknownSignal', eventName: '__fuzz_unknown_event__', payload: {} }),
    Arbitrary.Constant<FuzzWorkflowStep>({ kind: 'duplicateStart' }),
  ]

  for (const [eventName, schema] of signalSpecs) {
    const payloadArb = options.signals?.[eventName] ?? schemaArbitrary(schema)
    stepArbitraries.push(
      Arbitrary.map(payloadArb, (payload): FuzzWorkflowStep => ({ kind: 'signal', eventName, payload }))
    )
  }

  const caseArb: Arbitrary.Arbitrary<FuzzWorkflowCase> = Arbitrary.all({
    initialInput: inputArb,
    idempotencyKey: pick(['k1', 'k2', 'k3', 'k4']),
    steps: stepsOf(oneOf(...stepArbitraries), { maxLength: options.maxLength ?? 12 }),
  })

  let caseSeq = 0

  await fuzz(
    caseArb,
    async (fuzzCase) => {
      const workflows = typeof driver === 'function' ? await driver() : driver
      const key = `${fuzzCase.idempotencyKey}-${++caseSeq}`
      const started = await workflows.start(spec as never, fuzzCase.initialInput as never, { idempotencyKey: key })
      const instanceId = started.instanceId

      const checkSnapshot = (inst: TestWorkflowInstance): string | undefined => {
        const def = Object.hasOwn(spec.states, inst.stateTag) ? spec.states[inst.stateTag] : undefined
        if (def === undefined) {
          return `workflow '${spec.name}' reached undeclared state '${inst.stateTag}'`
        }

        const decoded = S.decodeUnknownOption(S.toCodecJson(def.data))(inst.stateJson)
        if (Option.isNone(decoded)) {
          return `workflow '${spec.name}' state '${inst.stateTag}' payload failed schema decode: ${show(inst.stateJson)}`
        }

        for (const entry of inst.history) {
          if (!allowedTransitionForHistory(spec, entry)) {
            return `workflow '${spec.name}' recorded undeclared transition ${entry.from} -> ${entry.to} (${entry.kind}${entry.eventName ? `:${entry.eventName}` : ''})`
          }
        }

        return undefined
      }

      const initialFailure = checkSnapshot(started)
      if (initialFailure !== undefined) return initialFailure

      for (const step of fuzzCase.steps) {
        const before = workflows.inspect(instanceId)

        if (step.kind === 'advance') {
          await workflows.advance(Duration.millis(step.durationMs))
        } else if (step.kind === 'signal' || step.kind === 'unknownSignal') {
          await workflows.signal(instanceId, step.eventName, step.payload)
        } else {
          const countBefore = workflows.instances().length
          const dup = await workflows.start(spec as never, fuzzCase.initialInput as never, { idempotencyKey: key })
          const countAfter = workflows.instances().length

          if (dup.instanceId !== instanceId) {
            return `duplicate start with idempotencyKey '${key}' created new instance '${dup.instanceId}' instead of '${instanceId}'`
          }
          if (countAfter !== countBefore) {
            return `duplicate start with idempotencyKey '${key}' increased instance count from ${countBefore} to ${countAfter}`
          }
        }

        const after = workflows.inspect(instanceId)
        const failure = checkSnapshot(after)
        if (failure !== undefined) return failure

        if (before.status === 'completed') {
          if (
            after.stateTag !== before.stateTag ||
            after.status !== 'completed' ||
            after.history.length !== before.history.length ||
            show(after.stateJson) !== show(before.stateJson)
          ) {
            return `terminal state '${before.stateTag}' mutated after step ${show(step)}: ${show(before)} -> ${show(after)}`
          }
        }
      }

      return undefined
    },
    {
      runs: options.runs,
      shrinks: options.shrinks,
      examples: options.examples,
    }
  )
}

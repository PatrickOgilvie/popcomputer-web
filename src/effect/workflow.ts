/**
 * Strongly-typed persisted state-machine workflows.
 *
 * A workflow is declared in two parts so `setupWeb` never sees a `Register`
 * self-reference cycle (TS7022):
 *
 * 1. `workflowSpec(name, { initial, states })` — pure data + Effect Schemas
 *    built from `state.action`, `state.wait`, `state.starts`, and
 *    `state.terminal`, compiled to a `machine.ts` {@link Table}.
 * 2. `implementWorkflow(spec, handlers)` — Effect handlers checked
 *    exhaustively at compile time against every state and transition in `spec`,
 *    free to yield `dbQuery`, `dbMutation`, `emails.send`, `ai.run`, and
 *    application services.
 */

import { Cause, Duration, Effect, Exit, Predicate, Schema as S } from 'effect'
import { rows, step, type Table, type TableRow } from '../machine.js'
import { afterCommit, inTransaction } from './commit.js'
import { observeOrLog } from './error-observer.js'
import {
  AiTaskError,
  CacheError,
  ConfigurationError,
  DatabaseError,
  isStructuredError,
  MailSendError,
  QueueSendError,
  RouteConfigurationError,
} from './errors.js'
import { BindingsService } from './services.js'

/** Binding name Popcomputer injects when workflows are enabled. */
export const WORKFLOWS_BINDING = 'WORKFLOWS'

/** Pure Effect Schema with no service requirements. */
export type WorkflowSchema = S.Codec<unknown, unknown, never, never>

/** All workflow state kinds. */
export type WorkflowStateKind = 'action' | 'wait' | 'starts' | 'terminal'

/** Extracted decoded TypeScript type of a workflow schema. */
type SchemaTypeOf<Schema> = Schema extends { readonly Type: infer A } ? A : never

/** Extracted decoded TypeScript type of a state's `data` schema. */
type StateData<Def> = Def extends { readonly data: infer Data } ? SchemaTypeOf<Data> : never

/** Configuration for an `action` state. */
export interface ActionStateConfig<
  Data extends WorkflowSchema = WorkflowSchema,
  Next extends string | readonly [string, ...string[]] = string | readonly [string, ...string[]],
> {
  readonly label: string
  readonly data: Data
  readonly next: Next
  readonly mailKind?: string
  readonly aiTask?: string
}

/** Compiled definition of an `action` state. */
export interface ActionStateDef<
  Data extends WorkflowSchema = WorkflowSchema,
  Next extends string | readonly [string, ...string[]] = string | readonly [string, ...string[]],
> {
  readonly kind: 'action'
  readonly label: string
  readonly data: Data
  readonly next: Next
  readonly mailKind?: string
  readonly aiTask?: string
}

/** Signal transition config inside `state.wait`. */
export interface WaitSignalConfig<
  Schema extends WorkflowSchema = WorkflowSchema,
  To extends string = string,
> {
  readonly schema: Schema
  readonly to: To
}

/** Parsed timeout transition inside `state.wait`. */
export interface WaitAfterDef<To extends string = string> {
  readonly duration: string
  readonly durationMs: number
  readonly to: To
}

/** Compiled definition of a `wait` state. */
export interface WaitStateDef<
  Data extends WorkflowSchema = WorkflowSchema,
  After extends WaitAfterDef | undefined = WaitAfterDef | undefined,
  On extends Readonly<Record<string, WaitSignalConfig>> | undefined = Readonly<Record<string, WaitSignalConfig>> | undefined,
> {
  readonly kind: 'wait'
  readonly label: string
  readonly data: Data
  readonly after?: After
  readonly on?: On
}

/** Compiled definition of a `starts` state (spawning a child workflow). */
export interface StartsStateDef<
  Data extends WorkflowSchema = WorkflowSchema,
  Target extends AnyWorkflowSpec = AnyWorkflowSpec,
  Next extends string = string,
> {
  readonly kind: 'starts'
  readonly label: string
  readonly data: Data
  readonly target: Target
  readonly next: Next
}

/** Compiled definition of a `terminal` state. */
export interface TerminalStateDef<Data extends WorkflowSchema = WorkflowSchema> {
  readonly kind: 'terminal'
  readonly label: string
  readonly data: Data
}

/** Any compiled workflow state definition. */
export type WorkflowStateDef =
  | ActionStateDef
  | WaitStateDef
  | StartsStateDef
  | TerminalStateDef

/** Map of state names to definitions in a workflow spec. */
export type WorkflowStates = Readonly<Record<string, WorkflowStateDef>>

/** Options when starting a workflow instance with `spec.start(input, options?)`. */
export interface WorkflowStartOptions {
  readonly instanceId?: string
  /**
   * Start the instance once for this key: a second start with the same key
   * returns the first instance. Without an `instanceId`, the instance is
   * named from the workflow's name and the key (`workflowInstanceIdFor`), so
   * a start inside `dbTransaction`, which returns its id before the host
   * starts it, returns the id the instance has.
   */
  readonly idempotencyKey?: string
}

/** Host binding contract (`WORKFLOWS`) used by `spec.start` and `spec.signal`. */
export interface WorkflowBinding {
  /**
   * Start an instance. The host names it `instanceId` when one is given,
   * as it always is with an `idempotencyKey`, and starts one instance per
   * workflow and key: a start whose key it has seen answers that instance's id.
   */
  start(options: {
    readonly workflow: string
    readonly inputJson: unknown
    readonly instanceId?: string
    readonly idempotencyKey?: string
  }): Promise<{ readonly instanceId: string }>
  signal(options: {
    readonly workflow: string
    readonly instanceId: string
    readonly eventName: string
    readonly payloadJson: unknown
  }): Promise<void>
}

/** Shared Cross-Plan RPC call payload into `routes.workflowHandler()`. */
export type WorkflowStepCall =
  | {
      readonly kind: 'action'
      readonly workflow: string
      readonly stateTag: string
      readonly stateJson: unknown
      readonly instanceId: string
      readonly hopCount?: number
    }
  | {
      readonly kind: 'timeout'
      readonly workflow: string
      readonly stateTag: string
      readonly stateJson: unknown
      readonly instanceId: string
      readonly hopCount?: number
    }
  | {
      readonly kind: 'signal'
      readonly workflow: string
      readonly stateTag: string
      readonly stateJson: unknown
      readonly instanceId: string
      readonly eventName: string
      readonly payload: unknown
      readonly hopCount?: number
    }

/** Shared Cross-Plan RPC result returned by `routes.workflowHandler()`. */
export type WorkflowStepResult =
  | {
      readonly outcome: 'transition'
      readonly nextStateTag: string
      readonly nextStateJson: unknown
      readonly nextKind: 'action' | 'wait' | 'starts' | 'terminal'
      readonly alarmDelayMs?: number
      readonly startedChild?: { readonly workflow: string; readonly inputJson: unknown; readonly instanceId?: string }
      readonly emittedEvent?: { readonly eventName: string; readonly payload: Readonly<Record<string, unknown>> }
    }
  | {
      readonly outcome: 'terminal'
      readonly stateTag: string
      readonly stateJson: unknown
    }
  | {
      readonly outcome: 'ignored'
      readonly reason: string
    }
  | {
      readonly outcome: 'error'
      readonly retryable: boolean
      readonly message: string
    }

/** Machine state passed through `machine.ts` `Table`. */
export interface WorkflowMachineState {
  readonly _tag: string
  readonly data: unknown
}

/** Machine event passed through `machine.ts` `Table`. */
export interface WorkflowMachineEvent {
  readonly _tag: string
  readonly payload?: unknown
  readonly nextTag?: string
  readonly nextData?: unknown
}

/** Output emitted by a `machine.ts` workflow table cell. */
export type WorkflowMachineOut =
  | { readonly kind: 'transition'; readonly nextData: unknown }
  | { readonly kind: 'ignored'; readonly reason: string }

/** Structural `WorkflowSpec` view used by `state.starts` and registries without contravariance issues. */
export interface AnyWorkflowSpec {
  readonly name: string
  readonly initial: string
  readonly states: WorkflowStates
  readonly table: Table<WorkflowMachineState, WorkflowMachineEvent, WorkflowMachineOut>
  readonly rows: ReadonlyArray<TableRow>
}

/** All signal event configs across every `wait` state in `States`. */
type WaitSignalsUnion<States extends WorkflowStates> = {
  readonly [K in keyof States]: States[K] extends WaitStateDef<infer _D, infer _A, infer On>
    ? On extends Readonly<Record<string, WaitSignalConfig>>
      ? On
      : never
    : never
}[keyof States]

/** Union of all signal event names accepted by any `wait` state in `States`. */
export type WorkflowSignalName<States extends WorkflowStates> =
  WaitSignalsUnion<States> extends infer Signals
    ? Signals extends Readonly<Record<string, WaitSignalConfig>>
      ? keyof Signals & string
      : never
    : never

/** Payload type for a signal `EventName` across `States`. */
export type WorkflowSignalPayload<States extends WorkflowStates, EventName extends string> =
  WaitSignalsUnion<States> extends infer Signals
    ? Signals extends Readonly<Record<string, WaitSignalConfig>>
      ? EventName extends keyof Signals
        ? SchemaTypeOf<Signals[EventName]['schema']>
        : never
      : never
    : never

/** Declared workflow state machine specification. */
export interface WorkflowSpec<
  Name extends string = string,
  Initial extends string = string,
  States extends WorkflowStates = WorkflowStates,
> extends AnyWorkflowSpec {
  readonly name: Name
  readonly initial: Initial
  readonly states: States
  readonly table: Table<WorkflowMachineState, WorkflowMachineEvent, WorkflowMachineOut>
  readonly rows: ReadonlyArray<TableRow>
  /** Schedule a new workflow instance via the `WORKFLOWS` binding (deferred via `afterCommit` in `dbTransaction`). */
  readonly start: (
    input: StateData<States[Initial]>,
    options?: WorkflowStartOptions
  ) => Effect.Effect<string, ConfigurationError, BindingsService>
  /** Deliver a typed signal event to an existing workflow instance. */
  readonly signal: <EventName extends WorkflowSignalName<States>>(
    instanceId: string,
    eventName: EventName,
    payload: WorkflowSignalPayload<States, EventName>
  ) => Effect.Effect<void, ConfigurationError, BindingsService>
}

const workflowSpecs = new WeakSet<object>()
const implementedWorkflows = new WeakSet<object>()

/**
 * The id of the instance a start with `idempotencyKey` names: `wf-` and the
 * hex SHA-256 of the workflow's name and the key, joined by a NUL. The same
 * workflow and key always give the same id, and different workflows
 * different ids, wherever the start runs, so the host and a start inside a
 * transaction agree on it.
 */
export const workflowInstanceIdFor = (workflow: string, idempotencyKey: string): Effect.Effect<string> =>
  Effect.promise(() => crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${workflow}\u0000${idempotencyKey}`))).pipe(
    Effect.map((digest) => `wf-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}`)
  )

/** Whether `value` was created by `workflowSpec(...)`. */
export function isWorkflowSpec(value: unknown): value is AnyWorkflowSpec {
  return typeof value === 'object' && value !== null && workflowSpecs.has(value)
}

/** Whether `value` was created by `implementWorkflow(...)`. */
export function isImplementedWorkflow(value: unknown): value is ImplementedWorkflow {
  return typeof value === 'object' && value !== null && implementedWorkflows.has(value)
}

/** Parse and validate a positive finite duration at declaration time. */
function parseWaitDuration(label: string, rawDuration: Duration.Input | (string & {})): {
  readonly duration: string
  readonly durationMs: number
} {
  if (typeof rawDuration === 'number' && !Number.isFinite(rawDuration)) {
    throw new RangeError(
      `state.wait '${label}' after.duration must be a finite positive duration, received ${String(rawDuration)}.`
    )
  }

  let parsed: Duration.Duration
  try {
    // SAFETY: runtime validation below rejects unsupported/non-finite/non-positive inputs.
    parsed = Duration.fromInputUnsafe(rawDuration as Duration.Input)
  } catch (cause) {
    throw new RangeError(
      `state.wait '${label}' has an invalid after.duration '${String(rawDuration)}': ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause }
    )
  }

  const durationMs = Duration.toMillis(parsed)

  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new RangeError(
      `state.wait '${label}' after.duration must be greater than 0 and finite, received ${String(rawDuration)} (${durationMs}ms).`
    )
  }

  const duration = typeof rawDuration === 'string' ? rawDuration : Duration.format(parsed)

  return { duration, durationMs }
}

/**
 * State builders for {@link workflowSpec}.
 */
export interface WaitBuilder {
  <
    Data extends WorkflowSchema,
    const AfterTo extends string,
    const On extends Readonly<Record<string, WaitSignalConfig>>,
  >(config: {
    readonly label: string
    readonly data: Data
    readonly after: { readonly duration: Duration.Input | (string & {}); readonly to: AfterTo }
    readonly on: On
  }): WaitStateDef<Data, WaitAfterDef<AfterTo>, On>
  <Data extends WorkflowSchema, const AfterTo extends string>(config: {
    readonly label: string
    readonly data: Data
    readonly after: { readonly duration: Duration.Input | (string & {}); readonly to: AfterTo }
    readonly on?: undefined
  }): WaitStateDef<Data, WaitAfterDef<AfterTo>, undefined>
  <Data extends WorkflowSchema, const On extends Readonly<Record<string, WaitSignalConfig>>>(config: {
    readonly label: string
    readonly data: Data
    readonly after?: undefined
    readonly on: On
  }): WaitStateDef<Data, undefined, On>
  <Data extends WorkflowSchema>(config: {
    readonly label: string
    readonly data: Data
    readonly after?: undefined
    readonly on?: undefined
  }): WaitStateDef<Data, undefined, undefined>
}

export const state = {
  /** An action state that runs an Effect handler and transitions to `next` (single state or branch tuple). */
  action<
    Data extends WorkflowSchema,
    const Next extends string | readonly [string, ...string[]],
  >(config: ActionStateConfig<Data, Next>): ActionStateDef<Data, Next> {
    if (Array.isArray(config.next) && config.next.length === 0) {
      throw new RangeError(`state.action '${config.label}' next array cannot be empty.`)
    }

    return {
      kind: 'action',
      label: config.label,
      data: config.data,
      next: config.next,
      ...(config.mailKind !== undefined && { mailKind: config.mailKind }),
      ...(config.aiTask !== undefined && { aiTask: config.aiTask }),
    }
  },

  /** A durable pause state that resumes on `after` timeout and/or `on` signal events. */
  wait: ((config: {
    readonly label: string
    readonly data: WorkflowSchema
    readonly after?: { readonly duration: Duration.Input | (string & {}); readonly to: string }
    readonly on?: Readonly<Record<string, WaitSignalConfig>>
  }): WaitStateDef => {
    const parsedAfter =
      config.after === undefined
        ? undefined
        : {
            ...parseWaitDuration(config.label, config.after.duration),
            to: config.after.to,
          }

    return {
      kind: 'wait',
      label: config.label,
      data: config.data,
      ...(parsedAfter !== undefined && { after: parsedAfter }),
      ...(config.on !== undefined && { on: config.on }),
    }
  }) as WaitBuilder,

  /** A state that spawns a child workflow `target` and transitions to `next`. */
  starts<
    Data extends WorkflowSchema,
    Target extends AnyWorkflowSpec,
    const Next extends string,
  >(config: {
    readonly label: string
    readonly data: Data
    readonly target: Target
    readonly next: Next
  }): StartsStateDef<Data, Target, Next> {
    if (!isWorkflowSpec(config.target)) {
      throw new TypeError(`state.starts '${config.label}' target must be a workflowSpec(...) value.`)
    }

    return {
      kind: 'starts',
      label: config.label,
      data: config.data,
      target: config.target,
      next: config.next,
    }
  },

  /** A terminal workflow state with no outgoing transitions. */
  terminal<Data extends WorkflowSchema>(config: {
    readonly label: string
    readonly data: Data
  }): TerminalStateDef<Data> {
    return {
      kind: 'terminal',
      label: config.label,
      data: config.data,
    }
  },
}

/** Validate that `initial` and every transition target (`next`, `after.to`, `on[e].to`) exist in `states`. */
type ValidatedStates<States extends WorkflowStates, Initial extends string> =
  Initial extends keyof States
    ? {
        readonly [K in keyof States]: States[K] extends ActionStateDef<infer _D, infer Next>
          ? Next extends string
            ? Next extends keyof States
              ? States[K]
              : { readonly __error: `Unknown next state '${Next}' in action state '${K & string}'` }
            : Next extends readonly string[]
              ? Exclude<Next[number], keyof States> extends never
                ? States[K]
                : { readonly __error: `Unknown branch state in action state '${K & string}'` }
              : States[K]
          : States[K] extends WaitStateDef<infer _D, infer After, infer On>
            ? IsDefined<After> extends true
              ? Defined<After> extends WaitAfterDef<infer AfterTo>
                ? AfterTo extends keyof States
                  ? IsDefined<On> extends true
                    ? Defined<On> extends Readonly<Record<string, WaitSignalConfig>>
                      ? Exclude<Defined<On>[keyof Defined<On>]['to'], keyof States> extends never
                        ? States[K]
                        : { readonly __error: `Unknown signal target state in wait state '${K & string}'` }
                      : States[K]
                    : States[K]
                  : { readonly __error: `Unknown after.to state '${AfterTo}' in wait state '${K & string}'` }
                : States[K]
              : IsDefined<On> extends true
                ? Defined<On> extends Readonly<Record<string, WaitSignalConfig>>
                  ? Exclude<Defined<On>[keyof Defined<On>]['to'], keyof States> extends never
                    ? States[K]
                    : { readonly __error: `Unknown signal target state in wait state '${K & string}'` }
                  : States[K]
                : States[K]
            : States[K] extends StartsStateDef<infer _D, infer _T, infer Next>
              ? Next extends keyof States
                ? States[K]
                : { readonly __error: `Unknown next state '${Next}' in starts state '${K & string}'` }
              : States[K]
      }
    : { readonly __error: `Initial state '${Initial}' does not exist in states` }

const isWorkflowBinding = (value: unknown): value is WorkflowBinding =>
  Predicate.hasProperty(value, 'start') &&
  Predicate.isFunction(value.start) &&
  Predicate.hasProperty(value, 'signal') &&
  Predicate.isFunction(value.signal)

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Build a `machine.ts` `Table` for a `WorkflowSpec` (optionally wired with wait mappers). */
function buildWorkflowTable(
  states: WorkflowStates,
  handlers?: Readonly<Record<string, unknown>>
): Table<WorkflowMachineState, WorkflowMachineEvent, WorkflowMachineOut> {
  const eventTags = new Set<string>()

  for (const def of Object.values(states)) {
    if (def.kind === 'action') {
      eventTags.add(Array.isArray(def.next) ? 'branch' : 'then')
    } else if (def.kind === 'starts') {
      eventTags.add('starts')
    } else if (def.kind === 'wait') {
      if (def.after !== undefined) eventTags.add('after')
      if (def.on !== undefined) {
        for (const eventName of Object.keys(def.on)) {
          eventTags.add(`on:${eventName}`)
        }
      }
    }
  }

  const allEventTags = [...eventTags]
  const table: Record<string, Record<string, unknown>> = {}

  for (const [stateTag, def] of Object.entries(states)) {
    const row: Record<string, unknown> = {}

    for (const eventTag of allEventTags) {
      if (def.kind === 'terminal') {
        row[eventTag] = {
          ignore: 'workflow is terminal',
          output: { kind: 'ignored', reason: `State "${stateTag}" is terminal.` } satisfies WorkflowMachineOut,
        }
        continue
      }

      if (def.kind === 'action') {
        const expectedEvent = Array.isArray(def.next) ? 'branch' : 'then'
        if (eventTag === expectedEvent) {
          row[eventTag] = {
            to: def.next,
            run: (_state: WorkflowMachineState, event: WorkflowMachineEvent) => {
              const targetTag = typeof event.nextTag === 'string'
                ? event.nextTag
                : typeof def.next === 'string'
                  ? def.next
                  : def.next[0]

              return [{ _tag: targetTag, data: event.nextData }, { kind: 'transition', nextData: event.nextData } satisfies WorkflowMachineOut]
            },
          }
        } else {
          row[eventTag] = {
            ignore: `action state '${stateTag}' expects '${expectedEvent}'`,
            output: { kind: 'ignored', reason: `State "${stateTag}" is an action state.` } satisfies WorkflowMachineOut,
          }
        }
        continue
      }

      if (def.kind === 'starts') {
        if (eventTag === 'starts') {
          row[eventTag] = {
            to: def.next,
            run: (_state: WorkflowMachineState, event: WorkflowMachineEvent) => [
              { _tag: def.next, data: event.nextData },
              { kind: 'transition', nextData: event.nextData } satisfies WorkflowMachineOut,
            ],
          }
        } else {
          row[eventTag] = {
            ignore: `starts state '${stateTag}' expects 'starts'`,
            output: { kind: 'ignored', reason: `State "${stateTag}" is a starts state.` } satisfies WorkflowMachineOut,
          }
        }
        continue
      }

      // wait state
      const waitHandler = handlers?.[stateTag]
      const waitObj = isPlainRecord(waitHandler) ? waitHandler : undefined

      if (eventTag === 'after' && def.after !== undefined) {
        const afterTo = def.after.to
        const afterMapper = typeof waitObj?.after === 'function'
          ? (waitObj.after as (stateData: unknown) => unknown)
          : undefined

        row[eventTag] = {
          to: afterTo,
          run: (current: WorkflowMachineState) => {
            const nextData = afterMapper !== undefined ? afterMapper(current.data) : current.data
            return [{ _tag: afterTo, data: nextData }, { kind: 'transition', nextData } satisfies WorkflowMachineOut]
          },
        }
      } else if (eventTag.startsWith('on:') && def.on !== undefined) {
        const eventName = eventTag.slice(3)
        const sigCfg = def.on[eventName]

        if (sigCfg !== undefined) {
          const onMappers = isPlainRecord(waitObj?.on) ? waitObj.on : undefined
          const mapper = typeof onMappers?.[eventName] === 'function'
            ? (onMappers[eventName] as (stateData: unknown, payload: unknown) => unknown)
            : undefined
          const targetSchema = states[sigCfg.to]?.data

          row[eventTag] = {
            to: sigCfg.to,
            run: (current: WorkflowMachineState, event: WorkflowMachineEvent) => {
              let nextData: unknown

              if (mapper !== undefined) {
                nextData = mapper(current.data, event.payload)
              } else if (targetSchema !== undefined && S.is(targetSchema)(event.payload)) {
                nextData = event.payload
              } else if (isPlainRecord(current.data) && isPlainRecord(event.payload)) {
                nextData = { ...current.data, ...event.payload }
              } else {
                nextData = event.payload
              }

              return [{ _tag: sigCfg.to, data: nextData }, { kind: 'transition', nextData } satisfies WorkflowMachineOut]
            },
          }
        } else {
          row[eventTag] = {
            ignore: `wait state '${stateTag}' does not accept '${eventName}'`,
            output: { kind: 'ignored', reason: `Wait state "${stateTag}" does not listen for signal "${eventName}".` } satisfies WorkflowMachineOut,
          }
        }
      } else {
        row[eventTag] = {
          ignore: `wait state '${stateTag}' ignores '${eventTag}'`,
          output: { kind: 'ignored', reason: `Wait state "${stateTag}" cannot process "${eventTag}".` } satisfies WorkflowMachineOut,
        }
      }
    }

    table[stateTag] = row
  }

  // SAFETY: Every state tag has a cell for every event tag above, matching machine.ts Table.
  return table as unknown as Table<WorkflowMachineState, WorkflowMachineEvent, WorkflowMachineOut>
}

/**
 * Declare a workflow state machine specification.
 *
 * Keep specs in `src/workflows/*.spec.ts` with imports limited to `effect` and
 * `@popcomputer/web/effect` so `implementWorkflow` handlers can freely use
 * `dbQuery`, `dbMutation`, `emails.send`, `ai.run`, and application services
 * without TS7022 circular references.
 */
export function workflowSpec<
  const Name extends string,
  const Initial extends keyof States & string,
  const States extends WorkflowStates,
>(
  name: Name,
  config: {
    readonly initial: Initial
    readonly states: States & ValidatedStates<States, Initial>
  }
): WorkflowSpec<Name, Initial, States> {
  if (typeof name !== 'string' || name.trim() === '') {
    throw new RangeError('workflowSpec name must be a non-empty string.')
  }

  const states = config.states as WorkflowStates
  const initial = config.initial

  if (!Object.hasOwn(states, initial)) {
    throw new RangeError(`workflowSpec '${name}': initial state '${initial}' does not exist in states.`)
  }

  for (const [stateId, def] of Object.entries(states)) {
    if (def.kind === 'action') {
      const targets = Array.isArray(def.next) ? def.next : [def.next]
      for (const target of targets) {
        if (!Object.hasOwn(states, target)) {
          throw new RangeError(`workflowSpec '${name}': state '${stateId}' references unknown next state '${target}'.`)
        }
      }
    } else if (def.kind === 'wait') {
      if (def.after !== undefined && !Object.hasOwn(states, def.after.to)) {
        throw new RangeError(
          `workflowSpec '${name}': wait state '${stateId}' after.to references unknown state '${def.after.to}'.`
        )
      }
      if (def.on !== undefined) {
        for (const [eventName, sig] of Object.entries(def.on)) {
          if (!Object.hasOwn(states, sig.to)) {
            throw new RangeError(
              `workflowSpec '${name}': wait state '${stateId}' on.${eventName}.to references unknown state '${sig.to}'.`
            )
          }
        }
      }
    } else if (def.kind === 'starts') {
      if (!Object.hasOwn(states, def.next)) {
        throw new RangeError(`workflowSpec '${name}': starts state '${stateId}' references unknown next state '${def.next}'.`)
      }
    }
  }

  const table = buildWorkflowTable(states)
  const compiledRows = rows(table)
  const initialSchema = states[initial].data
  const initialJsonCodec = S.toCodecJson(initialSchema)

  const signalCodecs = new Map<string, S.Codec<unknown, unknown, never, never>>()
  for (const def of Object.values(states)) {
    if (def.kind === 'wait' && def.on !== undefined) {
      for (const [eventName, sig] of Object.entries(def.on)) {
        if (!signalCodecs.has(eventName)) {
          signalCodecs.set(eventName, S.toCodecJson(sig.schema))
        }
      }
    }
  }

  const readBinding = (bindings: unknown): Effect.Effect<WorkflowBinding, ConfigurationError> => {
    const candidate =
      typeof bindings === 'object' && bindings !== null
        ? Object.getOwnPropertyDescriptor(bindings, WORKFLOWS_BINDING)?.value
        : undefined

    return isWorkflowBinding(candidate)
      ? Effect.succeed(candidate)
      : Effect.fail(ConfigurationError.workflowBindingMissing(WORKFLOWS_BINDING))
  }

  const spec: WorkflowSpec<Name, Initial, States> = {
    name,
    initial,
    states: config.states,
    table,
    rows: compiledRows,
    start: (input, options) =>
      Effect.gen(function* () {
        const bindings = yield* BindingsService
        const target = yield* readBinding(bindings)
        const inputJson = yield* S.encodeEffect(initialJsonCodec)(input).pipe(Effect.orDie)
        const tx = yield* inTransaction
        // A keyed start names its instance from the key, so the id a start
        // inside a transaction returns is the one the host's instance has,
        // even when the host answers an earlier start's instance for the key.
        const named = options?.instanceId ?? (
          options?.idempotencyKey === undefined ? undefined : yield* workflowInstanceIdFor(name, options.idempotencyKey)
        )

        if (tx) {
          const instanceId = named ?? crypto.randomUUID()

          yield* afterCommit(
            Effect.tryPromise({
              try: () =>
                target.start({
                  workflow: name,
                  inputJson,
                  instanceId,
                  ...(options?.idempotencyKey !== undefined && { idempotencyKey: options.idempotencyKey }),
                }),
              catch: (cause) => cause,
            }).pipe(
              Effect.asVoid,
              Effect.catchCause((cause) =>
                observeOrLog(
                  {
                    source: 'framework',
                    handling: 'unhandled',
                    kind: 'failure',
                    error: Cause.squash(cause),
                    metadata: { operation: 'workflow.start', workflow: name },
                  },
                  `Starting workflow '${name}' after commit failed`
                )
              )
            )
          )

          return instanceId
        }

        const started = yield* Effect.tryPromise({
          try: () =>
            target.start({
              workflow: name,
              inputJson,
              ...(named !== undefined && { instanceId: named }),
              ...(options?.idempotencyKey !== undefined && { idempotencyKey: options.idempotencyKey }),
            }),
          catch: (cause) => cause,
        }).pipe(Effect.orDie)

        return started.instanceId
      }).pipe(Effect.withSpan('Web.workflowStart', { attributes: { workflow: name } })),

    signal: (instanceId, eventName, payload) =>
      Effect.gen(function* () {
        const bindings = yield* BindingsService
        const target = yield* readBinding(bindings)
        const codec = signalCodecs.get(eventName)
        const payloadJson = codec === undefined
          ? payload
          : yield* S.encodeEffect(codec)(payload).pipe(Effect.orDie)

        const tx = yield* inTransaction
        const deliver = Effect.tryPromise({
          try: () =>
            target.signal({
              workflow: name,
              instanceId,
              eventName,
              payloadJson,
            }),
          catch: (cause) => cause,
        })

        if (tx) {
          yield* afterCommit(
            deliver.pipe(
              Effect.catchCause((cause) =>
                observeOrLog(
                  {
                    source: 'framework',
                    handling: 'unhandled',
                    kind: 'failure',
                    error: Cause.squash(cause),
                    metadata: { operation: 'workflow.signal', workflow: name, eventName },
                  },
                  `Signaling workflow '${name}' after commit failed`
                )
              )
            )
          )
          return
        }

        yield* deliver.pipe(Effect.orDie)
      }).pipe(Effect.withSpan('Web.workflowSignal', { attributes: { workflow: name, eventName } })),
  }

  workflowSpecs.add(spec)

  return spec
}

// ---------------------------------------------------------------------------
// implementWorkflow types
// ---------------------------------------------------------------------------

type ActionNextOutput<States extends WorkflowStates, Next> =
  Next extends string
    ? StateData<States[Next]>
    : Next extends readonly string[]
      ? { readonly [K in Next[number]]: { readonly to: K; readonly data: StateData<States[K]> } }[Next[number]]
      : never

type MergedWaitPayload<WaitData, Payload> =
  WaitData extends object
    ? Payload extends object
      ? Omit<WaitData, keyof Payload> & Payload
      : never
    : never

type SignalNeedsMapper<WaitData, Sig extends WaitSignalConfig, States extends WorkflowStates> =
  Sig['to'] extends keyof States & string
    ? [SchemaTypeOf<Sig['schema']>] extends [StateData<States[Sig['to']]>]
      ? false
      : [MergedWaitPayload<WaitData, SchemaTypeOf<Sig['schema']>>] extends [StateData<States[Sig['to']]>]
        ? false
        : true
    : true

type Defined<T> = Exclude<T, undefined>
type IsDefined<T> = [Defined<T>] extends [never] ? false : true

type WaitNeedsAfter<States extends WorkflowStates, W extends WaitStateDef> =
  IsDefined<W['after']> extends true
    ? Defined<W['after']> extends WaitAfterDef<infer AfterTo>
      ? AfterTo extends keyof States & string
        ? [StateData<W>] extends [StateData<States[AfterTo]>]
          ? false
          : true
        : true
      : false
    : false

type WaitNeedsOn<States extends WorkflowStates, W extends WaitStateDef> =
  IsDefined<W['on']> extends true
    ? Defined<W['on']> extends infer On extends Readonly<Record<string, WaitSignalConfig>>
      ? true extends {
          readonly [E in keyof On]: SignalNeedsMapper<StateData<W>, On[E], States>
        }[keyof On]
        ? true
        : false
      : false
    : false

type WaitAfterHandler<States extends WorkflowStates, W extends WaitStateDef> =
  IsDefined<W['after']> extends true
    ? Defined<W['after']> extends WaitAfterDef<infer AfterTo>
      ? AfterTo extends keyof States & string
        ? [StateData<W>] extends [StateData<States[AfterTo]>]
          ? { readonly after?: (stateData: StateData<W>) => StateData<States[AfterTo]> }
          : { readonly after: (stateData: StateData<W>) => StateData<States[AfterTo]> }
        : unknown
      : unknown
    : unknown

type WaitOnMappers<States extends WorkflowStates, WaitData, On extends Readonly<Record<string, WaitSignalConfig>>> = {
  readonly [E in keyof On as SignalNeedsMapper<WaitData, On[E], States> extends true ? E : never]: (
    stateData: WaitData,
    payload: SchemaTypeOf<On[E]['schema']>
  ) => StateData<States[On[E]['to']]>
} & {
  readonly [E in keyof On as SignalNeedsMapper<WaitData, On[E], States> extends true ? never : E]?: (
    stateData: WaitData,
    payload: SchemaTypeOf<On[E]['schema']>
  ) => StateData<States[On[E]['to']]>
}

type WaitOnHandler<States extends WorkflowStates, W extends WaitStateDef> =
  IsDefined<W['on']> extends true
    ? Defined<W['on']> extends infer On extends Readonly<Record<string, WaitSignalConfig>>
      ? WaitNeedsOn<States, W> extends true
        ? { readonly on: WaitOnMappers<States, StateData<W>, On> }
        : { readonly on?: WaitOnMappers<States, StateData<W>, On> }
      : unknown
    : unknown

type WaitHandler<States extends WorkflowStates, W extends WaitStateDef> =
  WaitAfterHandler<States, W> & WaitOnHandler<States, W>

type RequiredHandlerKeys<States extends WorkflowStates> = {
  readonly [K in keyof States]: States[K] extends ActionStateDef | StartsStateDef
    ? K
    : States[K] extends WaitStateDef
      ? true extends WaitNeedsAfter<States, States[K]> | WaitNeedsOn<States, States[K]>
        ? K
        : never
      : never
}[keyof States]

type OptionalWaitHandlerKeys<States extends WorkflowStates> = {
  readonly [K in keyof States]: States[K] extends WaitStateDef
    ? true extends WaitNeedsAfter<States, States[K]> | WaitNeedsOn<States, States[K]>
      ? never
      : true extends IsDefined<States[K]['after']> | IsDefined<States[K]['on']>
        ? K
        : never
    : never
}[keyof States]

type StateHandler<States extends WorkflowStates, Def> =
  Def extends ActionStateDef<infer Data, infer Next>
    ? (data: SchemaTypeOf<Data>) => Effect.Effect<ActionNextOutput<States, Next>, unknown, unknown>
    : Def extends StartsStateDef<infer Data, infer Target, infer Next>
      ? (data: SchemaTypeOf<Data>) => Effect.Effect<
          {
            readonly input: StateData<Target['states'][Target['initial']]>
            readonly next: StateData<States[Next]>
          },
          unknown,
          unknown
        >
      : Def extends WaitStateDef
        ? WaitHandler<States, Def>
        : never

/** Exhaustive handler map required by `implementWorkflow(spec, handlers)`. */
export type WorkflowHandlers<Spec extends AnyWorkflowSpec> = {
  readonly [K in RequiredHandlerKeys<Spec['states']>]: StateHandler<Spec['states'], Spec['states'][K]>
} & {
  readonly [K in OptionalWaitHandlerKeys<Spec['states']>]?: StateHandler<Spec['states'], Spec['states'][K]>
}

type AllowedHandlerKeys<States extends WorkflowStates> =
  | RequiredHandlerKeys<States>
  | OptionalWaitHandlerKeys<States>

type ExtraHandlerKeys<Spec extends AnyWorkflowSpec, Handlers> =
  Exclude<keyof Handlers, AllowedHandlerKeys<Spec['states']>>

type NoExtraHandlers<Spec extends AnyWorkflowSpec, Handlers> =
  [ExtraHandlerKeys<Spec, Handlers>] extends [never]
    ? unknown
    : { readonly [K in ExtraHandlerKeys<Spec, Handlers>]: never }

type HandlerErrors<Handlers> = {
  readonly [K in keyof Handlers]: Handlers[K] extends (...args: never[]) => Effect.Effect<infer _A, infer E, infer _R>
    ? E
    : never
}[keyof Handlers]

type HandlerRequirements<Handlers> = {
  readonly [K in keyof Handlers]: Handlers[K] extends (...args: never[]) => Effect.Effect<infer _A, infer _E, infer R>
    ? R
    : never
}[keyof Handlers]

/** Implemented workflow ready to register on `routes.workflow(...)`. */
export interface ImplementedWorkflow<
  Spec extends AnyWorkflowSpec = AnyWorkflowSpec,
  Err = unknown,
  R = unknown,
> {
  readonly spec: Spec
  readonly handlers: Readonly<Record<string, unknown>>
  readonly table: Table<WorkflowMachineState, WorkflowMachineEvent, WorkflowMachineOut>
  /** Phantom type carriers so `routes.workflow` reads `Err` and `R` without variance issues. */
  readonly _err?: Err
  readonly _req?: R
}

/**
 * Bind an Effect implementation to a {@link workflowSpec}.
 *
 * Every `action`, `starts`, and incompatible `wait` transition is verified
 * exhaustively at compile time.
 */
export function implementWorkflow<
  const Spec extends AnyWorkflowSpec,
  const Handlers extends WorkflowHandlers<Spec>,
>(
  spec: Spec,
  handlers: Handlers & WorkflowHandlers<Spec> & NoExtraHandlers<Spec, Handlers>
): ImplementedWorkflow<Spec, HandlerErrors<Handlers>, HandlerRequirements<Handlers>> {
  const handlerRecord = handlers as Readonly<Record<string, unknown>>

  for (const [stateId, def] of Object.entries(spec.states)) {
    if (def.kind === 'action' || def.kind === 'starts') {
      if (typeof handlerRecord[stateId] !== 'function') {
        throw new TypeError(`implementWorkflow('${spec.name}'): missing handler function for ${def.kind} state '${stateId}'.`)
      }
    }
  }

  const table = buildWorkflowTable(spec.states, handlerRecord)
  const implemented: ImplementedWorkflow<Spec, HandlerErrors<Handlers>, HandlerRequirements<Handlers>> = {
    spec,
    handlers: handlerRecord,
    table,
  }

  implementedWorkflows.add(implemented)

  return implemented
}

// ---------------------------------------------------------------------------
// Step Execution Runtime
// ---------------------------------------------------------------------------

/** Only transient 503 / I/O AppErrors are retryable. */
function isRetryableWorkflowError(error: unknown): boolean {
  return (
    error instanceof DatabaseError ||
    error instanceof MailSendError ||
    error instanceof AiTaskError ||
    error instanceof QueueSendError ||
    error instanceof CacheError
  )
}

function errorMessageOf(error: unknown): string {
  if (isStructuredError(error)) return error.toStructured().message
  if (error instanceof Error) return error.message || error.name
  return String(error)
}

function failStep(error: unknown): WorkflowStepResult {
  return {
    outcome: 'error',
    retryable: isRetryableWorkflowError(error),
    message: errorMessageOf(error),
  }
}

export type WorkflowEffectRunner = <A, Err, R>(
  effect: Effect.Effect<A, Err, R>,
  env: Record<string, unknown>,
  executionCtx?: unknown
) => Promise<A>

/**
 * Execute one workflow step inside the application's Effect runtime.
 * @internal
 */
// oxlint-disable-next-line effecttsgo/async-function -- Worker RPC entrypoint awaits the Effect runtime and maps outcomes to WorkflowStepResult.
export async function executeWorkflowStep(
  implemented: ImplementedWorkflow,
  call: WorkflowStepCall,
  runEffect: WorkflowEffectRunner,
  env: Record<string, unknown>,
  executionCtx?: unknown
): Promise<WorkflowStepResult> {
  const { spec, handlers, table } = implemented
  const stateDef = Object.hasOwn(spec.states, call.stateTag) ? spec.states[call.stateTag] : undefined

  if (stateDef === undefined) {
    return {
      outcome: 'error',
      retryable: false,
      message: `Unknown state "${call.stateTag}" in workflow "${spec.name}".`,
    }
  }

  const stateCodec = S.toCodecJson(stateDef.data)
  const decodedStateExit = Effect.runSyncExit(S.decodeUnknownEffect(stateCodec)(call.stateJson))

  if (Exit.isFailure(decodedStateExit)) {
    return {
      outcome: 'error',
      retryable: false,
      message: `Invalid state payload for "${spec.name}.${call.stateTag}": ${errorMessageOf(Cause.squash(decodedStateExit.cause))}`,
    }
  }

  const decodedState = decodedStateExit.value

  if (stateDef.kind === 'terminal') {
    if (call.kind === 'signal') {
      return {
        outcome: 'ignored',
        reason: `State "${call.stateTag}" is terminal and ignores signal "${call.eventName}".`,
      }
    }

    return {
      outcome: 'terminal',
      stateTag: call.stateTag,
      stateJson: call.stateJson,
    }
  }

  if (stateDef.kind === 'wait') {
    if (call.kind === 'action') {
      return {
        outcome: 'ignored',
        reason: `State "${call.stateTag}" is waiting and requires a timeout or signal.`,
      }
    }

    if (call.kind === 'timeout') {
      if (stateDef.after === undefined) {
        return {
          outcome: 'ignored',
          reason: `Wait state "${call.stateTag}" has no after timeout.`,
        }
      }

      const moved = step(
        table,
        { _tag: call.stateTag, data: decodedState },
        { _tag: 'after' }
      )

      if (moved._tag === 'Failure') {
        return { outcome: 'ignored', reason: moved.failure.because }
      }

      const [nextState, output] = moved.success
      if (output.kind === 'ignored') {
        return { outcome: 'ignored', reason: output.reason }
      }

      const nextDef = spec.states[nextState._tag]
      const encodedNextExit = Effect.runSyncExit(
        S.encodeEffect(S.toCodecJson(nextDef.data))(output.nextData)
      )

      if (Exit.isFailure(encodedNextExit)) {
        return {
          outcome: 'error',
          retryable: false,
          message: `Invalid transition output for "${spec.name}.${nextState._tag}": ${errorMessageOf(Cause.squash(encodedNextExit.cause))}`,
        }
      }

      return {
        outcome: 'transition',
        nextStateTag: nextState._tag,
        nextStateJson: encodedNextExit.value,
        nextKind: nextDef.kind,
        ...(nextDef.kind === 'wait' && nextDef.after !== undefined ? { alarmDelayMs: nextDef.after.durationMs } : {}),
      }
    }

    // call.kind === 'signal'
    const sigCfg = stateDef.on?.[call.eventName]

    if (sigCfg === undefined) {
      return {
        outcome: 'ignored',
        reason: `Wait state "${call.stateTag}" does not listen for signal "${call.eventName}".`,
      }
    }

    const payloadCodec = S.toCodecJson(sigCfg.schema)
    const decodedPayloadExit = Effect.runSyncExit(S.decodeUnknownEffect(payloadCodec)(call.payload))

    if (Exit.isFailure(decodedPayloadExit)) {
      return {
        outcome: 'error',
        retryable: false,
        message: `Invalid payload for signal "${call.eventName}" on "${spec.name}.${call.stateTag}": ${errorMessageOf(Cause.squash(decodedPayloadExit.cause))}`,
      }
    }

    const moved = step(
      table,
      { _tag: call.stateTag, data: decodedState },
      { _tag: `on:${call.eventName}`, payload: decodedPayloadExit.value }
    )

    if (moved._tag === 'Failure') {
      return { outcome: 'ignored', reason: moved.failure.because }
    }

    const [nextState, output] = moved.success
    if (output.kind === 'ignored') {
      return { outcome: 'ignored', reason: output.reason }
    }

    const nextDef = spec.states[nextState._tag]
    const encodedNextExit = Effect.runSyncExit(
      S.encodeEffect(S.toCodecJson(nextDef.data))(output.nextData)
    )

    if (Exit.isFailure(encodedNextExit)) {
      return {
        outcome: 'error',
        retryable: false,
        message: `Invalid transition output for "${spec.name}.${nextState._tag}": ${errorMessageOf(Cause.squash(encodedNextExit.cause))}`,
      }
    }

    return {
      outcome: 'transition',
      nextStateTag: nextState._tag,
      nextStateJson: encodedNextExit.value,
      nextKind: nextDef.kind,
      ...(nextDef.kind === 'wait' && nextDef.after !== undefined ? { alarmDelayMs: nextDef.after.durationMs } : {}),
    }
  }

  // action or starts state
  if (call.kind === 'signal') {
    return {
      outcome: 'ignored',
      reason: `State "${call.stateTag}" is not a wait state and ignores signal "${call.eventName}".`,
    }
  }

  if (call.kind === 'timeout') {
    return {
      outcome: 'ignored',
      reason: `State "${call.stateTag}" is not a wait state and ignores timeout.`,
    }
  }

  const handler = handlers[call.stateTag]

  if (typeof handler !== 'function') {
    return {
      outcome: 'error',
      retryable: false,
      message: `Missing handler for state "${call.stateTag}" in workflow "${spec.name}".`,
    }
  }

  let handlerResult: unknown

  try {
    handlerResult = await runEffect(
      Effect.suspend(() => (handler as (data: unknown) => Effect.Effect<unknown, unknown, unknown>)(decodedState)),
      env,
      executionCtx
    )
  } catch (thrown) {
    return failStep(thrown)
  }

  if (stateDef.kind === 'action') {
    let nextTag: string
    let nextRawData: unknown

    if (typeof stateDef.next === 'string') {
      nextTag = stateDef.next
      nextRawData = handlerResult
    } else {
      if (!isPlainRecord(handlerResult) || typeof handlerResult.to !== 'string' || !stateDef.next.includes(handlerResult.to)) {
        return {
          outcome: 'error',
          retryable: false,
          message: `Branching action "${spec.name}.${call.stateTag}" returned an invalid target.`,
        }
      }
      nextTag = handlerResult.to
      nextRawData = handlerResult.data
    }

    const moved = step(
      table,
      { _tag: call.stateTag, data: decodedState },
      { _tag: Array.isArray(stateDef.next) ? 'branch' : 'then', nextTag, nextData: nextRawData }
    )

    if (moved._tag === 'Failure') {
      return { outcome: 'error', retryable: false, message: moved.failure.because }
    }

    const [nextState, output] = moved.success
    if (output.kind === 'ignored') {
      return { outcome: 'ignored', reason: output.reason }
    }

    const nextDef = spec.states[nextState._tag]
    const encodedNextExit = Effect.runSyncExit(
      S.encodeEffect(S.toCodecJson(nextDef.data))(output.nextData)
    )

    if (Exit.isFailure(encodedNextExit)) {
      return {
        outcome: 'error',
        retryable: false,
        message: `Invalid output from "${spec.name}.${call.stateTag}" for "${nextState._tag}": ${errorMessageOf(Cause.squash(encodedNextExit.cause))}`,
      }
    }

    return {
      outcome: 'transition',
      nextStateTag: nextState._tag,
      nextStateJson: encodedNextExit.value,
      nextKind: nextDef.kind,
      ...(nextDef.kind === 'wait' && nextDef.after !== undefined ? { alarmDelayMs: nextDef.after.durationMs } : {}),
    }
  }

  // stateDef.kind === 'starts'
  if (!isPlainRecord(handlerResult) || !('input' in handlerResult) || !('next' in handlerResult)) {
    return {
      outcome: 'error',
      retryable: false,
      message: `Starts state "${spec.name}.${call.stateTag}" must return { input, next }.`,
    }
  }

  const childSpec = stateDef.target
  const childInitialDef = childSpec.states[childSpec.initial]
  const childInputExit = Effect.runSyncExit(
    S.encodeEffect(S.toCodecJson(childInitialDef.data))(handlerResult.input)
  )

  if (Exit.isFailure(childInputExit)) {
    return {
      outcome: 'error',
      retryable: false,
      message: `Invalid child input from "${spec.name}.${call.stateTag}" for "${childSpec.name}": ${errorMessageOf(Cause.squash(childInputExit.cause))}`,
    }
  }

  const moved = step(
    table,
    { _tag: call.stateTag, data: decodedState },
    { _tag: 'starts', nextTag: stateDef.next, nextData: handlerResult.next }
  )

  if (moved._tag === 'Failure') {
    return { outcome: 'error', retryable: false, message: moved.failure.because }
  }

  const [nextState, output] = moved.success
  if (output.kind === 'ignored') {
    return { outcome: 'ignored', reason: output.reason }
  }

  const nextDef = spec.states[nextState._tag]
  const encodedNextExit = Effect.runSyncExit(
    S.encodeEffect(S.toCodecJson(nextDef.data))(output.nextData)
  )

  if (Exit.isFailure(encodedNextExit)) {
    return {
      outcome: 'error',
      retryable: false,
      message: `Invalid next output from "${spec.name}.${call.stateTag}" for "${nextState._tag}": ${errorMessageOf(Cause.squash(encodedNextExit.cause))}`,
    }
  }

  return {
    outcome: 'transition',
    nextStateTag: nextState._tag,
    nextStateJson: encodedNextExit.value,
    nextKind: nextDef.kind,
    ...(nextDef.kind === 'wait' && nextDef.after !== undefined ? { alarmDelayMs: nextDef.after.durationMs } : {}),
    startedChild: {
      workflow: childSpec.name,
      inputJson: childInputExit.value,
    },
  }
}

/** Validate that every `starts.target` referenced by registered workflows is itself registered. */
export function validateWorkflowDependencies(
  workflows: ReadonlyArray<{ readonly implemented: ImplementedWorkflow }>
): void {
  const registeredNames = new Set(workflows.map((entry) => entry.implemented.spec.name))

  for (const { implemented } of workflows) {
    for (const [stateId, def] of Object.entries(implemented.spec.states)) {
      if (def.kind === 'starts' && !registeredNames.has(def.target.name)) {
        throw RouteConfigurationError.missingWorkflowTarget(
          implemented.spec.name,
          stateId,
          def.target.name
        ).atStartup()
      }
    }
  }
}

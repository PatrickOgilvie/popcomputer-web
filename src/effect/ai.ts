/**
 * The application's AI tasks, declared once: the binding they are asked
 * through, the var that names the model, and each task, with what it takes,
 * what it gives back and what it asks the model for it. An action or a job
 * runs a task through the declaration and receives its answer decoded by
 * the task's schema. `setupWeb`'s `ai` takes the declaration, so
 * `web.toJson()` lists each task.
 */

import { Effect, Predicate, Schema as S } from 'effect'
import { documentOf, type JsonObject, standalone } from '../json-schema.js'
import { afterCommit } from './commit.js'
import { AiTaskError, ConfigurationError } from './errors.js'
import { observeAiCompleted } from './observer.js'
import { BindingsService } from './services.js'

/** Where an application's AI tasks are asked, and of which model. */
export interface AiGateway {
  /** The Worker's AI binding, as `wrangler.jsonc`'s `ai` names it. */
  readonly binding: string
  /**
   * The var that holds the model every task asks, as the binding names it:
   * `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, or a provider's through AI
   * Gateway. The application names no model, so whatever runs it can choose.
   */
  readonly model: string
  /** The AI Gateway the tasks go through. Without one, the account's `default` gateway. */
  readonly gateway?: string
}

type Asked<B> = Effect.Effect<B, AiTaskError | ConfigurationError, BindingsService>

/** One task: what it takes, what it gives back, and what it asks the model. */
export interface AiTask<A, I, B, J> {
  /** What the task takes. `web.toJson()` gives it as JSON Schema. */
  readonly takes: S.Codec<A, I, never, never>
  /** What the task gives back: the model is asked for JSON of this shape, and its answer is decoded by it. */
  readonly gives: S.Codec<B, J, never, never>
  /** What the model is asked, for one value of what the task takes. */
  readonly prompt: (input: A) => string
  /** Asks the model, named as the declaration names the task. */
  readonly ask: (gateway: AiGateway, name: string, input: A) => Asked<B>
}

/** The tasks a declaration holds, by name. */
export type AiTasks = Readonly<
  Record<
    string,
    {
      readonly takes: S.Top
      readonly gives: S.Top
      readonly prompt: (input: never) => string
      readonly ask: (gateway: AiGateway, name: string, input: never) => Asked<unknown>
    }
  >
>

/** What one of a declaration's tasks takes. */
export type AiInput<Task> = Task extends {
  readonly prompt: (input: infer Input) => string
}
  ? Input
  : never

/** What one of a declaration's tasks gives back. */
export type AiOutput<Task> = Task extends {
  readonly ask: (gateway: AiGateway, name: string, input: never) => Asked<infer Output>
}
  ? Output
  : never

/** An application's AI tasks, as `defineAi` declares them. */
export interface AiDeclaration<Tasks extends AiTasks> extends AiGateway {
  /** Each task, by the name it was declared under. */
  readonly tasks: Tasks
  /** Run a task from an action or a job: `const answer = yield* ai.run.triage(input)`. */
  readonly run: {
    readonly [Name in keyof Tasks]: (input: AiInput<Tasks[Name]>) => Asked<AiOutput<Tasks[Name]>>
  }
}

/**
 * An AI binding, as far as a task uses it. Cloudflare's `Ai` has this, and
 * so does `testAi()`: type the binding with it in the application's
 * bindings, `AI?: AiBinding`, so a test can give one in the other's place.
 */
export interface AiBinding {
  run(
    model: string,
    input: {
      readonly messages: ReadonlyArray<{
        readonly role: 'user'
        readonly content: string
      }>
      readonly response_format: {
        readonly type: 'json_schema'
        readonly json_schema: JsonObject
      }
    },
    options: {
      readonly gateway: {
        readonly id: string
        readonly metadata: {
          readonly task: string
        }
      }
    }
  ): Promise<unknown>
}

const isAiBinding = (value: unknown): value is AiBinding =>
  Predicate.hasProperty(value, 'run') && Predicate.isFunction(value.run)

/** JSON text as its value, or nothing when it is not JSON. */
function fromJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/**
 * The JSON a model answered with. Workers AI's JSON mode answers
 * `{ response }`, the value or its text; a model answering in OpenAI's chat
 * form puts the text in `choices[0].message.content`.
 */
function answerOf(result: unknown): unknown {
  if (Predicate.hasProperty(result, 'response')) {
    return typeof result.response === 'string' ? fromJson(result.response) : result.response
  }

  if (!Predicate.hasProperty(result, 'choices') || !Array.isArray(result.choices)) {
    return undefined
  }

  const first = result.choices[0]

  return Predicate.hasProperty(first, 'message') &&
    Predicate.hasProperty(first.message, 'content') &&
    typeof first.message.content === 'string'
    ? fromJson(first.message.content)
    : undefined
}

function ask(
  gateway: AiGateway,
  taskName: string,
  prompt: string,
  schema: JsonObject
): Effect.Effect<{ readonly model: string; readonly answer: unknown }, AiTaskError | ConfigurationError, BindingsService> {
  return Effect.flatMap(
    BindingsService,
    (bindings): Effect.Effect<{ readonly model: string; readonly answer: unknown }, AiTaskError | ConfigurationError> => {
    const model = Object.getOwnPropertyDescriptor(bindings, gateway.model)?.value

    if (typeof model !== 'string' || model === '') {
      return Effect.fail(ConfigurationError.aiModelMissing(gateway.model))
    }

    const target = Object.getOwnPropertyDescriptor(bindings, gateway.binding)?.value

    if (!isAiBinding(target)) {
      return Effect.fail(ConfigurationError.aiBindingMissing(gateway.binding))
    }

    return Effect.tryPromise({
      try: () =>
        target.run(
          model,
          {
            messages: [{ role: 'user', content: prompt }],
            response_format: { type: 'json_schema', json_schema: schema },
          },
          { gateway: { id: gateway.gateway ?? 'default', metadata: { task: taskName } } }
        ),
      catch: (cause) => new AiTaskError({ binding: gateway.binding, task: taskName, reason: 'unavailable', cause }),
    }).pipe(Effect.map((result) => ({ model, answer: answerOf(result) })))
  })
}

/**
 * One task, for `defineAi`: the schemas of what it takes and gives back, and
 * what it asks the model for a value of what it takes.
 *
 * @example
 * triage: task(
 *   { takes: S.Struct({ message: S.String }), gives: S.Struct({ summary: S.String, urgent: S.Boolean }) },
 *   ({ message }) => `Summarise this enquiry in one sentence and say whether it is urgent:\n\n${message}`
 * )
 */
export function task<A, I, B, J>(
  shape: {
    readonly takes: S.Codec<A, I, never, never>
    readonly gives: S.Codec<B, J, never, never>
  },
  prompt: (input: A) => string
): AiTask<A, I, B, J> {
  const taken = S.toCodecJson(shape.takes)
  const given = S.toCodecJson(shape.gives)
  const schema = standalone(documentOf(shape.gives))

  return {
    takes: shape.takes,
    gives: shape.gives,
    prompt,
    ask: (gateway, name, input) =>
      Effect.gen(function* () {
        // A value of the schema's type that its checks refuse is a bug, not a failure to answer.
        const encodedInput = yield* S.encodeEffect(taken)(input).pipe(Effect.orDie)
        const { model, answer } = yield* ask(gateway, name, prompt(input), schema)
        // A model may answer anything: an answer its schema refuses is a failure the action can handle.
        const decoded = yield* S.decodeUnknownEffect(given)(answer).pipe(
          Effect.mapError((cause) => new AiTaskError({ binding: gateway.binding, task: name, reason: 'invalid-answer', cause }))
        )
        yield* afterCommit(
          observeAiCompleted({
            task: name,
            model,
            takes: shape.takes,
            input: encodedInput,
            gives: shape.gives,
            output: decoded,
          })
        )

        return decoded
      }).pipe(Effect.withSpan('Web.aiTask', { attributes: { binding: gateway.binding, task: name } })),
  }
}

/**
 * Declare the application's AI tasks once, in `src/ai.ts`: the binding they
 * are asked through, the var that names the model, and each task, by name.
 * Give the declaration to `setupWeb` as `ai`. An action or a job runs a task
 * with `yield* ai.run.triage(input)` and receives its answer decoded by the
 * task's `gives`. A provider that fails, and a model whose answer is not of
 * the task's shape, fail the run with `AiTaskError`, which the error
 * boundary answers with a 503 unless the action handles it; a binding the
 * Worker lacks, or a model var with no value, is a configuration error.
 *
 * @example
 * export const ai = defineAi({ binding: 'AI', model: 'AI_MODEL' }, {
 *   triage: task(
 *     { takes: S.Struct({ message: S.String }), gives: S.Struct({ summary: S.String, urgent: S.Boolean }) },
 *     ({ message }) => `Summarise this enquiry in one sentence and say whether it is urgent:\n\n${message}`
 *   ),
 * })
 *
 * const { summary, urgent } = yield* ai.run.triage({ message: input.message })
 */
export function defineAi<const Tasks extends AiTasks>(
  gateway: AiGateway,
  tasks: Tasks
): AiDeclaration<Tasks> {
  const run = Object.fromEntries(
    Object.entries(tasks).map(([name, declared]) => [
      name,
      (input: never) => declared.ask(gateway, name, input),
    ])
  )

  return {
    ...gateway,
    tasks,
    // SAFETY: each entry asks through its own task's ask, whose input and answer the mapped types read from that task.
    run: run as AiDeclaration<Tasks>['run'],
  }
}

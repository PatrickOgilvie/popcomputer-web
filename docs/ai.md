# AI tasks

An application declares its AI tasks once: the binding they are asked
through, the var that names the model, and each task, with what it takes,
what it gives back and what it asks the model for it.

```ts
// src/ai.ts
import { Schema as S } from 'effect'
import { defineAi, task } from '@popcomputer/web/effect'

export const ai = defineAi({ binding: 'AI', model: 'AI_MODEL' }, {
  triage: task(
    { takes: S.Struct({ message: S.String }), gives: S.Struct({ summary: S.String, urgent: S.Boolean }) },
    ({ message }) => `Summarise this enquiry in one sentence and say whether it is urgent:\n\n${message}`
  ),
})
```

Give it to `setupWeb` as `ai`, so [`web.toJson()`](application-json.md)
lists each task with what it takes and gives back:

```ts
setupWeb(app, { version, render: template, ai })
```

`binding` is the name `wrangler.jsonc`'s `ai` gives Cloudflare's AI binding,
typed `AiBinding` in the application's bindings, the part of Cloudflare's
`Ai` a task calls, and `model` the var holding the model's name, declared in
[`src/env.ts`](env.md). The application names no model: the var does, so the
model changes without a change to the code. An optional `gateway` names the
AI Gateway the tasks go through; without one they go through the account's
`default` gateway.

## Running a task

An action or a job runs a task with what it takes, and receives what it
gives back, decoded by the task's schema:

```ts
const { summary, urgent } = yield* ai.run.triage({ message: 'Where is my refund?' })
```

The action waits for the answer. To answer first and ask after, hand the
run to [`background`](background.md#work-after-the-response) and keep its
answer in the database.

Never call the AI binding yourself: a call made around the declaration has
no task, no shape for its answer, and nothing that reads the application
sees it.

## When a task fails

A model can always answer badly, so a run fails with `AiTaskError` in two
cases, told apart by its `reason`: `unavailable` when the provider failed or
refused, and `invalid-answer` when the model answered something the task's
`gives` refuses. Unhandled, the error boundary answers it with a 503 and the
error observer sees it with the task's name, never what the task was given.
An action that can go on without the answer handles it:

```ts
const triaged = yield* ai.run.triage({ message: 'Where is my refund?' }).pipe(
  Effect.catchTag('AiTaskError', () => Effect.succeed({ summary: 'Not summarised', urgent: false }))
)
```

A binding the Worker lacks, or a model var with no value, is a configuration
error naming it. A value of a task's `takes` that its schema refuses is a
defect.

## What a task asks

Each run calls the binding once, `env.AI.run(model, input, options)`:

- the model is the var's value, such as
  `@cf/meta/llama-3.3-70b-instruct-fp8-fast`;
- the input is one user message, the task's prompt, and
  `response_format: { type: 'json_schema', json_schema }` holding the JSON
  Schema of the task's `gives`, which Workers AI's JSON mode takes for the
  models that support it;
- the options name the gateway and carry the task's name as the gateway's
  metadata, `{ gateway: { id, metadata: { task: 'triage' } } }`, so AI
  Gateway's logs, costs and spend limits can be read by task.

The answer is read from the binding's `response`, as the value or as JSON
text, or from `choices[0].message.content` when a model answers in OpenAI's
chat form. Whatever the model says, the task's `gives` decides.

## Testing

`testAi()` from `@popcomputer/web/testing` is an AI binding that asks no
model: it keeps each task it is asked and answers with what the test gave
for that task. Give it in the test's bindings under the binding's name,
with a value for the model's var:

```ts
import { testAi, testEnv } from '@popcomputer/web/testing'

const fake = testAi().answer('triage', { summary: 'Asks where a refund is', urgent: true })

await app.request('/enquiries', { method: 'POST' }, testEnv({ ...testBindings, AI: fake, AI_MODEL: 'test-model' }))

const [asked] = fake.asked()

// asked: { task: 'triage', model: 'test-model', prompt, gateway, schema }
```

A task the test gave no answer for fails as an unavailable provider does,
and so does every task after `fake.fail()`.

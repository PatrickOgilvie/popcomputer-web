# Workflows

Persisted state-machine workflows split **what the workflow can do** (a pure
`workflowSpec` with Effect Schemas for every state and signal) from **how each
step runs** (`implementWorkflow`, whose handlers are checked exhaustively by
TypeScript and free to yield `dbQuery`, `dbMutation`, `emails.send`, `ai.run`,
and application services).

## 1. Declare the spec

Keep each spec in `src/workflows/*.spec.ts`, importing only `effect` and
`@popcomputer/web/effect` so `setupWeb` never sees a `Register` cycle:

```ts
// src/workflows/email.spec.ts
import { Schema as S } from 'effect'
import { state, workflowSpec } from '@popcomputer/web/effect'

export const EmailFlowInput = S.Struct({
  contactId: S.String,
  email: S.String,
})

export const emailFlowSpec = workflowSpec('declared email flow', {
  initial: 'sendWelcome',
  states: {
    sendWelcome: state.action({
      label: 'send welcome email',
      data: EmailFlowInput,
      next: 'waitForReply',
      mailKind: 'welcome',
    }),
    waitForReply: state.wait({
      label: 'wait for reply',
      data: EmailFlowInput,
      after: { duration: '2 days', to: 'sendFollowUp' },
      on: {
        replyReceived: { schema: S.Struct({ messageId: S.String }), to: 'replied' },
      },
    }),
    sendFollowUp: state.action({
      label: 'send follow up',
      data: EmailFlowInput,
      next: 'completed',
      mailKind: 'followUp',
    }),
    replied: state.terminal({
      label: 'replied',
      data: S.Struct({ contactId: S.String, messageId: S.String }),
    }),
    completed: state.terminal({ label: 'completed', data: EmailFlowInput }),
  },
})
```

State builders:

- `state.action({ label, data, next, mailKind?, aiTask? })`: runs an Effect
  handler. `next` is a single state name or a non-empty tuple
  `['qualified', 'disqualified']` for a branching action returning `{ to, data }`.
- `state.wait({ label, data, after?, on? })`: pauses durably until `after.duration`
  (positive finite duration such as `'2 days'` or `'30 minutes'`) elapses or a
  signal in `on` arrives.
- `state.starts({ label, data, target, next })`: spawns child workflow `target`
  and transitions the parent to `next`.
- `state.terminal({ label, data })`: terminal state with no outgoing edges.

## 2. Implement the handlers

`implementWorkflow(spec, handlers)` checks at compile time that every `action`
and `starts` state has a handler returning the target state's schema, and that
any `wait` transition whose target schema differs from the wait state's data (or
signal payload) provides an `after` or `on[event]` mapper:

```ts
// src/workflows/email.ts
import { Effect } from 'effect'
import { implementWorkflow } from '@popcomputer/web/effect'
import { emails } from '../mail'
import { emailFlowSpec } from './email.spec'

export const emailFlow = implementWorkflow(emailFlowSpec, {
  sendWelcome: (data) =>
    Effect.gen(function* () {
      yield* emails.send.welcome(data.email, { name: data.contactId })
      return data
    }),
  sendFollowUp: (data) =>
    Effect.gen(function* () {
      yield* emails.send.welcome(data.email, { name: data.contactId })
      return data
    }),
})
```

## 3. Register, export, and trigger

Register implementations on `routes` (`RunCheck` rejects request-only services
such as `RequestService` and `render`), export `stepWorkflow` from the Worker,
and start or signal instances from actions or jobs:

```ts
routes.workflow(emailFlow)
export const stepWorkflow = routes.workflowHandler()
```

In an action or a job (deferred via `afterCommit` inside `dbTransaction`):

```ts
const instanceId = yield* emailFlowSpec.start({
  contactId: 'c1',
  email: 'ada@example.com',
})

yield* emailFlowSpec.signal(instanceId, 'replyReceived', { messageId: 'msg-1' })
```

`start(input, { idempotencyKey })` starts one instance per workflow and key,
and names it `wf-` followed by the hex SHA-256 of the workflow's name, a NUL
and the key, so a second start with the key, or one inside `dbTransaction`
that returns its id before the host starts it, returns the id the instance has.

`web.toJson().workflows` exports every registered workflow's `id`, `initial`,
`input`, `states`, and `edges` (derived from the compiled `machine.ts` table),
and fails fast with `RouteConfigurationError` if any `state.starts` target is
unregistered.

## 4. Test and fuzz

`testWorkflows(app, env)` in `@popcomputer/web/testing` injects `WORKFLOWS` into
`env`, integrates with `testClock()`, advances `after` timers deterministically,
chains child workflows, and inspects state and history:

```ts
import { expect, test } from 'bun:test'
import { testClock, testEnv, testWorkflows } from '@popcomputer/web/testing'

test('advances workflow after 2 days', async () => {
  const clock = await testClock()
  const env = testEnv(clock.layer)
  const workflows = testWorkflows(app, env)

  const started = await workflows.start(emailFlowSpec, {
    contactId: 'c1',
    email: 'ada@example.com',
  })

  await workflows.advance('2 days')
  expect(workflows.inspect(started.instanceId).stateTag).toBe('completed')
})
```

`fuzzWorkflow(spec, driver, options?)` in `@popcomputer/web/fuzz` generates
sequences of timer advances, duplicate signals, and out-of-order signals over
`stepsOf` to verify transition safety and terminal immutability.

/**
 * State-machine workflow fuzzing over `stepsOf` via `fuzzWorkflow`.
 */

import { describe, test } from 'bun:test'
import { Effect, Schema as S } from 'effect'
import { Hono } from 'hono'
import { setupWeb } from '../../src/setup.js'
import { implementWorkflow, state, workflowSpec } from '../../src/effect/workflow.js'
import { fuzzTimeout, fuzzWorkflow } from '../../src/fuzz.js'
import { testClock, testEnv, testWorkflows } from '../../src/testing.js'

const reminderSpec = workflowSpec('fuzz reminder flow', {
  initial: 'prepare',
  states: {
    prepare: state.action({
      label: 'prepare reminder',
      data: S.Struct({ accountId: S.String }),
      next: 'awaitAck',
    }),
    awaitAck: state.wait({
      label: 'await acknowledgement',
      data: S.Struct({ accountId: S.String, prepared: S.Boolean }),
      after: { duration: '30 minutes', to: 'escalate' },
      on: {
        acknowledged: { schema: S.Struct({ by: S.String }), to: 'resolved' },
      },
    }),
    escalate: state.action({
      label: 'escalate',
      data: S.Struct({ accountId: S.String, prepared: S.Boolean }),
      next: 'escalated',
    }),
    resolved: state.terminal({
      label: 'resolved',
      data: S.Struct({ accountId: S.String, by: S.String }),
    }),
    escalated: state.terminal({
      label: 'escalated',
      data: S.Struct({ accountId: S.String, escalatedAt: S.String }),
    }),
  },
})

const reminderFlow = implementWorkflow(reminderSpec, {
  prepare: (data) => Effect.succeed({ accountId: data.accountId, prepared: true }),
  escalate: (data) => Effect.succeed({ accountId: data.accountId, escalatedAt: '2030-01-01T00:30:00Z' }),
})

describe('fuzzWorkflow', () => {
  test('preserves state validity, transition edges, idempotency, and terminal immutability', async () => {
    const app = new Hono()
    const web = setupWeb(app, { version: '1', render: (p) => JSON.stringify(p) })
    web.routes.workflow(reminderFlow)

    await fuzzWorkflow(
      reminderSpec,
      async () => {
        const clock = await testClock(new Date('2030-01-01T00:00:00Z'))
        return testWorkflows(app, testEnv(clock.layer))
      },
      { runs: 80, maxLength: 10 }
    )
  }, fuzzTimeout)
})

import { Effect, Schema as S } from 'effect'
import { implementWorkflow, state, workflowSpec } from '@popcomputer/web/effect'

declare function notImplemented(): never

const jobSpec = workflowSpec('stub check', {
  initial: 'step1',
  states: {
    step1: state.action({ label: 'step1', data: S.Struct({ id: S.String }), next: 'step2' }),
    step2: state.action({ label: 'step2', data: S.Struct({ id: S.String }), next: 'step3' }),
    step3: state.action({ label: 'step3', data: S.Struct({ id: S.String }), next: 'done' }),
    done: state.terminal({ label: 'done', data: S.Struct({ id: S.String }) }),
  },
})

export const stubbed = implementWorkflow(jobSpec, {
  step1: () => notImplemented(), // expect: no-stub-workflow-handler
  step2: () => { throw new Error('TODO implement step2') }, // expect: no-stub-workflow-handler
  step3: () => Effect.die('TODO'), // expect: no-stub-workflow-handler
})

import { Effect, Schema as S } from 'effect'
import { action, implementWorkflow, json, state, workflowSpec } from '@popcomputer/web/effect'
import { routes } from './app'
import { remoteSpec } from './remote.spec'

// Unregistered local workflow spec started without exporting or registering -> error.
const localOnlySpec = workflowSpec('local only', {
  initial: 'run',
  states: {
    run: state.action({ label: 'run', data: S.Struct({ id: S.String }), next: 'done' }),
    done: state.terminal({ label: 'done', data: S.Struct({ id: S.String }) }),
  },
})

// Exported workflow spec -> valid (another module like src/routes.ts registers it).
export const exportedSpec = workflowSpec('exported spec', {
  initial: 'run',
  states: {
    run: state.action({ label: 'run', data: S.Struct({ id: S.String }), next: 'done' }),
    done: state.terminal({ label: 'done', data: S.Struct({ id: S.String }) }),
  },
})

// Locally registered workflow -> valid.
const registeredSpec = workflowSpec('registered locally', {
  initial: 'run',
  states: {
    run: state.action({ label: 'run', data: S.Struct({ id: S.String }), next: 'done' }),
    done: state.terminal({ label: 'done', data: S.Struct({ id: S.String }) }),
  },
})
const registeredImpl = implementWorkflow(registeredSpec, {
  run: (data) => Effect.succeed(data),
})
routes.workflow(registeredImpl)

export const trigger = action(Effect.gen(function* () {
  yield* localOnlySpec.start({ id: '1' }) // expect: no-unregistered-workflow-start
  yield* exportedSpec.start({ id: '2' })
  yield* registeredSpec.start({ id: '3' })
  yield* remoteSpec.start({ id: '4' })
  return yield* json({ ok: true })
}))

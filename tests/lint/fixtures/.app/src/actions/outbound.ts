import { Effect, Schema as S } from 'effect'
import { action, bound } from '@popcomputer/web/effect'
import { endpoint } from '@popcomputer/web/endpoint'

export async function runOutbound() {
  await fetch('https://api.github.com/user')
  await fetch('https://api.stripe.com/v1/charges')
  await fetch('https://commented.example/nope') // expect: no-undeclared-outbound
}

const show = endpoint.get('/projects/{project}', { success: S.Struct({ id: S.String }) })
export const bad = action(show, ({ params }) => Effect.succeed({ id: params.project })) // expect: require-bound-model
export const good = action(show, () => Effect.gen(function* () {
  const project = yield* bound('project')
  return { id: project.id }
}))

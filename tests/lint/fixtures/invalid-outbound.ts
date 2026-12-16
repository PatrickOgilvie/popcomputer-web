import { Effect, Schema as S } from 'effect'
import { Hono } from 'hono'
import { connect } from 'cloudflare:sockets' // expect: no-undeclared-outbound
import http from 'node:http' // expect: no-undeclared-outbound
import { fetch as undiciFetch } from 'undici' // expect: no-undeclared-outbound
import { setupWeb } from '@popcomputer/web'
import { action, bound, routeBinding } from '@popcomputer/web/effect'
import { call, endpoint } from '@popcomputer/web/endpoint'
import { secret } from '@popcomputer/web/env'
import { projects } from './schema'

export const apiKey = secret(S.String, { hosts: ['api.stripe.com', '*.hooks.example'] })

export const web = setupWeb(new Hono(), {
  version: '1',
  render: (page) => JSON.stringify(page),
  outbound: { hosts: ['api.github.com'] },
  bindings: {
    project: routeBinding(projects, { ownedBy: 'userId' }),
  },
})

const STRIPE_BASE = 'https://api.stripe.com/v1/charges'
const EVIL_BASE = 'https://evil.example/steal'
const ping = endpoint.get('/ping', { success: S.Struct({ ok: S.Boolean }) })

export async function outboundCases(dynamicUrl: string, host: string, id: string) {
  await fetch('https://api.github.com/repos')
  await fetch(STRIPE_BASE)
  await fetch(`https://api.stripe.com/v1/customers/${id}`)
  await fetch('https://sub.hooks.example/event')
  await fetch('https://api.github.com:443/repos')
  await fetch('https://a.b.hooks.example/event') // expect: no-undeclared-outbound
  await fetch('https://undeclared.example/data') // expect: no-undeclared-outbound
  await fetch(EVIL_BASE) // expect: no-undeclared-outbound
  await fetch('http://api.github.com/repos') // expect: no-undeclared-outbound
  await fetch('https://api.github.com:8443/repos') // expect: no-undeclared-outbound
  await fetch(dynamicUrl) // expect: no-undeclared-outbound
  await fetch(`https://${host}/path`) // expect: no-undeclared-outbound
  await globalThis.fetch('https://undeclared.example/global') // expect: no-undeclared-outbound
  await self.fetch('https://undeclared.example/self') // expect: no-undeclared-outbound
  const ws = new WebSocket('wss://api.github.com/ws') // expect: no-undeclared-outbound
  await call(ping, {}, { baseUrl: 'https://api.github.com' })
  await call(ping, {}, { baseUrl: 'https://undeclared.example' }) // expect: no-undeclared-outbound
  void [connect, http, undiciFetch, ws]
}

const getProject = endpoint.get('/projects/{project}', { success: S.Struct({ id: S.String }) })
const getInvite = endpoint.get('/invites/{token}', { success: S.Struct({ token: S.String }) })

export const rawDestructured = action(getProject, ({ params: { project } }) => Effect.succeed({ id: project })) // expect: require-bound-model
export const rawMember = action(getProject, ({ params }) => Effect.succeed({ id: params.project })) // expect: require-bound-model
export const rawInput = action(getProject, (input) => Effect.succeed({ id: input.params.project })) // expect: require-bound-model
export const safeBound = action(getProject, ({ params }) => Effect.gen(function* () {
  const row = yield* bound('project')
  return { id: row.id || params.project }
}))
export const plainParam = action(getInvite, ({ params }) => Effect.succeed({ token: params.token }))

import { Hono } from 'hono'
import { setupWeb } from '@popcomputer/web'
import { routeBinding } from '@popcomputer/web/effect'
import { projects } from '../schema'

// Commented-out host must not count as declared: hosts: ['commented.example']
export const web = setupWeb(new Hono(), {
  version: '1',
  render: (page) => JSON.stringify(page),
  outbound: { hosts: ['api.github.com'] },
  bindings: {
    project: routeBinding(projects, { ownedBy: 'userId' }),
  },
})

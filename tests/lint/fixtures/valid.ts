import { and, eq, sql } from 'drizzle-orm'
import { Effect, Schema as S } from 'effect'
import { Hono } from 'hono'
import { setupWeb } from '@popcomputer/web'
import {
  action,
  authorize,
  background,
  bound,
  config,
  cookie,
  dbMutation,
  dbQuery,
  dbTransaction,
  defineAi,
  defineMail,
  file,
  flash,
  form,
  implementWorkflow,
  json,
  mail,
  RequestService,
  routeBinding,
  state,
  task,
  validateRequest,
  workflowSpec,
} from '@popcomputer/web/effect'
import { endpoint } from '@popcomputer/web/endpoint'
import { kvCache, type KVNamespaceLike } from '@popcomputer/web/cache'
import { projects, tasks } from './schema'

declare const projectsKv: KVNamespaceLike

// A page action that declares its input answers JSON as any action may: it is no endpoint.
export const renames = action(form(S.Struct({ name: S.String })), (input) => Effect.gen(function* () {
  const project = yield* bound('project')
  yield* dbMutation((db) => db.update(projects).set({ name: input.name }).where(eq(projects.id, project.id)))

  return yield* json(S.Struct({ name: S.String }), { name: input.name })
}))

export const archive = action(Effect.gen(function* () {
  const auth = yield* authorize()
  const project = yield* bound('project')
  const input = yield* validateRequest(S.Struct({ name: S.String }))
  const request = yield* RequestService
  const signature = request.header('Stripe-Signature')
  const raw = yield* Effect.promise(() => request.raw().text())

  const rows = yield* dbQuery((db) => db.select().from(tasks).where(eq(tasks.projectId, project.id)))
  yield* dbTransaction(Effect.gen(function* () {
    yield* dbMutation((db) => db.update(projects).set({ name: input.name }).where(and(eq(projects.id, project.id), eq(projects.userId, auth.user.id))))
    yield* dbMutation((db) => db.delete(tasks).where(eq(tasks.projectId, project.id)))
    yield* dbMutation((db) => db.insert(tasks).values({ id: 't1', projectId: project.id }))
    // Building a cache layer reaches no store: only the cache's reads and writes are outside work.
    yield* Effect.succeed(kvCache(projectsKv))
  }))
  yield* dbQuery((db) => db.run(sql`SELECT * FROM projects WHERE name = ${input.name}`))
  yield* background('notify', Effect.promise(() => fetch('https://hooks.example/archived')))
  yield* Effect.void.pipe(Effect.catchTag('NoSuchElementError', () => Effect.void))

  // An Effect kept to run later, run for each item, or returned from a helper runs where it is yielded.
  const audit = dbMutation((db) => db.insert(tasks).values({ id: 't2', projectId: project.id }))
  yield* audit
  yield* Effect.forEach(rows, (row) => dbMutation((db) => db.delete(tasks).where(eq(tasks.id, row.id))))
  const notify = () => flash('success', 'Archived.')
  yield* notify()
  const theme = yield* themeCookie.read
  yield* themeCookie.set('dark')
  const seen = new Map<string, number>()
  seen.set(project.id, 1)

  void [rows, signature, raw, theme, seen]

  return yield* json({ ok: true })
}))

const themeCookie = cookie('theme', S.String, { path: '/' })

export const download = action(file('a,b', { contentType: 'text/csv', filename: 'export.csv' }))

const ping = endpoint.post('/ping', { body: S.Struct({ name: S.String }), success: S.Struct({ ok: S.Boolean }) })

export const pinged = action(ping, ({ body }) => Effect.succeed({ ok: body.name !== '' }))

// Outside an action module's database operations, a delete with no where is a test's reset.
export const reset = (db: { delete(table: unknown): Promise<void> }) => db.delete(tasks)

export const readsConfig = config.redacted('STRIPE_KEY')

// Each binding says who may load its record, or that its parent decides.
const shared = { team: routeBinding(projects, { guarded: true }) }
const owned = routeBinding(tasks, { ownedBy: 'userId' })

export const web = setupWeb(new Hono(), {
  version: '1',
  render: (page) => JSON.stringify(page),
  outbound: { hosts: ['hooks.example'] },
  bindings: {
    project: routeBinding(projects, { ownedBy: 'userId' }),
    showcase: routeBinding(projects, { publicWhen: { isPublic: true } }),
    // oxlint-disable-next-line popcomputer-web/explain-security-loosening -- every listing is published to anyone by design
    listing: routeBinding(projects, { public: true }),
    task: routeBinding(tasks, { scope: { project: { foreignKey: 'projectId' } } }),
    note: { schema: tasks, ownedBy: 'userId' },
    owned,
    ...shared,
  },
})

export const appMail = defineMail({ binding: 'EMAIL', from: 'EMAIL_FROM' }, {
  welcome: mail(S.Struct({ name: S.String }), ({ name }) => ({ subject: 'Welcome', text: `Hello ${name}` })),
})

export const appAi = defineAi({ binding: 'AI', model: 'AI_MODEL' }, {
  triage: task(
    { takes: S.Struct({ message: S.String }), gives: S.Struct({ summary: S.String }) },
    ({ message }) => message
  ),
})

export const validSendAndAsk = action(Effect.gen(function* () {
  yield* appMail.send.welcome('ada@example.com', { name: 'Ada' })
  const out = yield* appAi.run.triage({ message: 'Hello' })
  yield* validFlowSpec.start({ id: '1' })
  yield* validFlowSpec.signal('wf-1', 'done', { ok: true })
  return yield* json(out)
}))

export const validFlowSpec = workflowSpec('valid lint workflow', {
  initial: 'step',
  states: {
    step: state.action({ label: 'step', data: S.Struct({ id: S.String }), next: 'wait' }),
    wait: state.wait({
      label: 'wait',
      data: S.Struct({ id: S.String }),
      after: { duration: '1 hour', to: 'done' },
      on: { done: { schema: S.Struct({ ok: S.Boolean }), to: 'done' } },
    }),
    done: state.terminal({ label: 'done', data: S.Struct({ id: S.String }) }),
  },
})

export const validFlow = implementWorkflow(validFlowSpec, {
  step: (data) => Effect.succeed(data),
})

export const validStepWorkflow = (() => {
  const app = new Hono()
  const built = setupWeb(app, { version: '1', render: (page) => JSON.stringify(page) })
  built.routes.workflow(validFlow)
  return built.routes.workflowHandler()
})()

/**
 * Persisted state-machine workflows (`workflowSpec`, `state`, `implementWorkflow`,
 * `routes.workflow`, `routes.workflowHandler`, `web.toJson().workflows`,
 * `testWorkflows`, `testClock`).
 */

import { describe, expect, test } from 'bun:test'
import { Context, Effect, Layer, Schema as S } from 'effect'
import { Hono } from 'hono'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { setupWeb } from '../../src/setup.js'
import { action, form } from '../../src/effect/action.js'
import { defineAi, task, type AiBinding } from '../../src/effect/ai.js'
import { dbMutation, dbQuery, dbTransaction } from '../../src/effect/database.js'
import {
  AiTaskError,
  CacheError,
  ConfigurationError,
  DatabaseConstraintViolation,
  DatabaseError,
  ForbiddenError,
  MailSendError,
  NotFoundError,
  QueueSendError,
  RouteConfigurationError,
  UnauthorizedError,
  ValidationError,
} from '../../src/effect/errors.js'
import { defineMail, mail } from '../../src/effect/mail.js'
import type { WebDeclaration } from '../../src/effect/register.js'
import { json } from '../../src/effect/responses.js'
import { requiredString } from '../../src/effect/schema.js'
import { implementWorkflow, state, workflowSpec, type WorkflowBinding } from '../../src/effect/workflow.js'
import { testAi, testClock, testEnv, testMailbox, testWorkflows, type TestMailbox } from '../../src/testing.js'

const contacts = pgTable('contacts', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  name: text('name').notNull(),
})

const deals = pgTable('deals', {
  id: text('id').primaryKey(),
  contactId: text('contact_id').notNull(),
  title: text('title').notNull(),
})

type TestDatabase = ReturnType<typeof drizzle<{ contacts: typeof contacts; deals: typeof deals }>>

declare module '../../src/effect/register.js' {
  interface Register {
    web: WebDeclaration<{ database: TestDatabase }>
  }
}

const emails = defineMail(
  { binding: 'EMAIL', from: 'EMAIL_FROM' },
  {
    welcome: mail(S.Struct({ contactId: S.String }), ({ contactId }) => ({
      subject: 'Welcome aboard',
      text: `Welcome contact ${contactId}`,
    })),
    followUp: mail(S.Struct({ contactId: S.String }), ({ contactId }) => ({
      subject: 'Checking in',
      text: `Following up with ${contactId}`,
    })),
  }
)

const ai = defineAi(
  { binding: 'AI', model: 'AI_MODEL' },
  {
    scoreLead: task(
      { takes: S.Struct({ message: S.String }), gives: S.Struct({ score: S.Int }) },
      ({ message }) => `Score: ${message}`
    ),
  }
)

const EmailFlowInput = S.Struct({
  contactId: S.String,
  email: S.String,
})

const emailFlowSpec = workflowSpec('declared email flow', {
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
    completed: state.terminal({
      label: 'completed',
      data: EmailFlowInput,
    }),
  },
})

const InboundLead = S.Struct({
  name: S.String,
  email: S.String,
  message: S.String,
})

const entryFlowSpec = workflowSpec('declared entry flow', {
  initial: 'registerContact',
  states: {
    registerContact: state.action({
      label: 'register contact',
      data: InboundLead,
      next: 'createDeal',
    }),
    createDeal: state.action({
      label: 'create deal',
      data: S.Struct({ contactId: S.String, email: S.String, name: S.String }),
      next: 'startEmailFlow',
    }),
    startEmailFlow: state.starts({
      label: 'starts declared email flow',
      data: S.Struct({ contactId: S.String, dealId: S.String, email: S.String }),
      target: emailFlowSpec,
      next: 'done',
    }),
    done: state.terminal({
      label: 'done',
      data: S.Struct({ contactId: S.String, dealId: S.String }),
    }),
  },
})

const emailFlow = implementWorkflow(emailFlowSpec, {
  sendWelcome: (data) =>
    Effect.gen(function* () {
      yield* emails.send.welcome(data.email, { contactId: data.contactId })
      return data
    }),
  sendFollowUp: (data) =>
    Effect.gen(function* () {
      yield* emails.send.followUp(data.email, { contactId: data.contactId })
      return data
    }),
})

const entryFlow = implementWorkflow(entryFlowSpec, {
  registerContact: (input) =>
    Effect.gen(function* () {
      const contactId = `contact-${input.email}`
      yield* dbMutation((db) =>
        db.insert(contacts).values({ id: contactId, email: input.email, name: input.name })
      )
      return { contactId, email: input.email, name: input.name }
    }),
  createDeal: (data) =>
    Effect.gen(function* () {
      const dealId = `deal-${data.contactId}`
      yield* dbMutation((db) =>
        db.insert(deals).values({ id: dealId, contactId: data.contactId, title: `${data.name}'s deal` })
      )
      return { contactId: data.contactId, dealId, email: data.email }
    }),
  startEmailFlow: (data) =>
    Effect.succeed({
      input: { contactId: data.contactId, email: data.email },
      next: { contactId: data.contactId, dealId: data.dealId },
    }),
})

async function makeDb(): Promise<TestDatabase> {
  const pg = new PGlite()
  await pg.exec(`
    CREATE TABLE IF NOT EXISTS contacts (id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS deals (id TEXT PRIMARY KEY, contact_id TEXT NOT NULL, title TEXT NOT NULL);
  `)
  return drizzle(pg, { schema: { contacts, deals } })
}

type AppBindings = {
  EMAIL?: TestMailbox
  EMAIL_FROM?: string
  AI?: AiBinding
  AI_MODEL?: string
  WORKFLOWS?: WorkflowBinding
}

function makeTestApp(db: TestDatabase) {
  const app = new Hono<{ Bindings: AppBindings }>()
  const web = setupWeb(app, {
    version: '1',
    render: (page) => JSON.stringify(page),
    database: () => db,
    mail: emails,
    ai,
  })

  const { routes } = web.services({ app: Layer.empty })

  routes
    .workflow(entryFlow)
    .workflow(emailFlow)
    .post(
      '/leads',
      action(form(S.Struct({ name: requiredString, email: requiredString, message: requiredString, abortTx: S.optional(S.Boolean) })), (input) =>
        Effect.gen(function* () {
          const instanceId = yield* dbTransaction(
            Effect.gen(function* () {
              const id = yield* entryFlowSpec.start({
                name: input.name,
                email: input.email,
                message: input.message,
              })
              if (input.abortTx) {
                return yield* Effect.fail(new NotFoundError({ resource: 'lead' }))
              }
              return id
            })
          )
          return yield* json(S.Struct({ instanceId: S.String }), { instanceId })
        })
      ),
      { name: 'leads.store' }
    )

  return { app, web, routes }
}

describe('workflowSpec & state builders', () => {
  test('fail fast on 0, negative, NaN, Infinity, or invalid durations in state.wait', () => {
    const Data = S.Struct({ id: S.String })

    for (const bad of ['0 seconds', 0, -1, '-5 seconds', Number.NaN, Number.POSITIVE_INFINITY, 'Infinity', 'not a duration'] as const) {
      expect(() =>
        state.wait({
          label: 'bad wait',
          data: Data,
          after: { duration: bad as never, to: 'done' },
        })
      ).toThrow()
    }
  })

  test('validates graph structure and compiles edges via machine.ts rows(table)', () => {
    expect(() =>
      workflowSpec('bad initial', {
        initial: 'missing',
        states: {
          done: state.terminal({ label: 'done', data: S.Struct({ ok: S.Boolean }) }),
        },
      } as never)
    ).toThrow()

    expect(() =>
      workflowSpec('bad next', {
        initial: 'step1',
        states: {
          step1: state.action({ label: 'step1', data: S.Struct({ ok: S.Boolean }), next: 'nope' }),
        },
      } as never)
    ).toThrow()

    expect(() => state.action({ label: 'empty branch', data: S.Struct({ ok: S.Boolean }), next: [] as never })).toThrow()

    const okRows = emailFlowSpec.rows.filter((row) => row.mark === 'ok')
    expect(okRows).toEqual([
      { from: 'sendWelcome', on: 'then', to: 'waitForReply', mark: 'ok' },
      { from: 'waitForReply', on: 'after', to: 'sendFollowUp', mark: 'ok' },
      { from: 'waitForReply', on: 'on:replyReceived', to: 'replied', mark: 'ok' },
      { from: 'sendFollowUp', on: 'then', to: 'completed', mark: 'ok' },
    ])
  })
})

describe('entryFlow -> emailFlow end-to-end with testWorkflows and testClock', () => {
  test('welcome -> 2-day testClock advance -> followUp, and dbTransaction rollback drops start', async () => {
    const db = await makeDb()
    const mailbox = testMailbox()
    const time = await testClock(new Date('2030-01-01T09:00:00.000Z'))
    const { app } = makeTestApp(db)
    const env = testEnv(
      time.layer,
      { EMAIL: mailbox, EMAIL_FROM: 'hello@example.com' },
      { database: db }
    )
    const workflows = testWorkflows(app, env)

    // Rolled-back dbTransaction must NOT start the workflow.
    const aborted = await app.request(
      '/leads',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ name: 'Grace', email: 'grace@example.com', message: 'Hi', abortTx: true }),
      },
      env
    )
    expect(aborted.status).toBe(404)
    expect(workflows.instances()).toHaveLength(0)
    expect(mailbox.sent()).toHaveLength(0)

    // Committed dbTransaction starts entryFlow -> spawns emailFlow -> sends welcome -> waits 2 days.
    const res = await app.request(
      '/leads',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ name: 'Ada', email: 'ada@example.com', message: 'Interested' }),
      },
      env
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { instanceId: string }

    const parent = workflows.inspect(body.instanceId)
    expect(parent.workflow).toBe('declared entry flow')
    expect(parent.stateTag).toBe('done')
    expect(parent.status).toBe('completed')
    expect(parent.children).toHaveLength(1)
    expect(parent.history.map((h) => `${h.from}->${h.to}`)).toEqual([
      'registerContact->createDeal',
      'createDeal->startEmailFlow',
      'startEmailFlow->done',
    ])

    const childId = parent.children[0]!
    const childWaiting = workflows.inspect(childId)
    expect(childWaiting.workflow).toBe('declared email flow')
    expect(childWaiting.stateTag).toBe('waitForReply')
    expect(childWaiting.status).toBe('waiting')
    expect(mailbox.sent().map((m) => m.kind)).toEqual(['welcome'])

    // Verify DB writes from entryFlow committed.
    const dbContacts = await db.select().from(contacts)
    const dbDeals = await db.select().from(deals)
    expect(dbContacts).toHaveLength(1)
    expect(dbDeals).toHaveLength(1)

    // Advance 1 day: alarm has NOT fired yet.
    await workflows.advance('1 day')
    expect(workflows.inspect(childId).stateTag).toBe('waitForReply')
    expect(mailbox.sent().map((m) => m.kind)).toEqual(['welcome'])

    // Advance 1 more day (2 days total): after fires -> sendFollowUp -> completed.
    await workflows.advance('1 day')
    const childDone = workflows.inspect(childId)
    expect(childDone.stateTag).toBe('completed')
    expect(childDone.status).toBe('completed')
    expect(mailbox.sent().map((m) => m.kind)).toEqual(['welcome', 'followUp'])
  })

  test('welcome -> replyReceived signal -> replied (followUp skipped)', async () => {
    const db = await makeDb()
    const mailbox = testMailbox()
    const time = await testClock(new Date('2030-01-01T09:00:00.000Z'))
    const { app } = makeTestApp(db)
    const env = testEnv(
      time.layer,
      { EMAIL: mailbox, EMAIL_FROM: 'hello@example.com' },
      { database: db }
    )
    const workflows = testWorkflows(app, env)

    const parent = await workflows.start(entryFlowSpec, {
      name: 'Ada',
      email: 'ada@example.com',
      message: 'Demo please',
    })
    const childId = parent.children[0]!
    expect(workflows.inspect(childId).stateTag).toBe('waitForReply')
    expect(mailbox.sent().map((m) => m.kind)).toEqual(['welcome'])

    await workflows.signal(childId, 'replyReceived', { messageId: 'msg-42' })
    const replied = workflows.inspect(childId)
    expect(replied.stateTag).toBe('replied')
    expect(replied.status).toBe('completed')
    expect(replied.stateJson).toEqual({ contactId: 'contact-ada@example.com', messageId: 'msg-42' })

    // Advancing 2 days must NOT fire follow-up after replyReceived transitioned to terminal.
    await workflows.advance('2 days')
    expect(workflows.inspect(childId).stateTag).toBe('replied')
    expect(mailbox.sent().map((m) => m.kind)).toEqual(['welcome'])
  })

  test('supports branching action next arrays, explicit wait mappers, and custom services', async () => {
    class Threshold extends Context.Service<Threshold, { readonly min: number }>()('test/Threshold') {}

    const branchSpec = workflowSpec('branching flow', {
      initial: 'triage',
      states: {
        triage: state.action({
          label: 'triage lead',
          data: S.Struct({ message: S.String }),
          next: ['qualified', 'disqualified'],
          aiTask: 'scoreLead',
        }),
        qualified: state.wait({
          label: 'wait for booking',
          data: S.Struct({ score: S.Int }),
          after: { duration: '1 hour', to: 'expired' },
          on: {
            booked: { schema: S.Struct({ slot: S.String }), to: 'booked' },
          },
        }),
        disqualified: state.terminal({
          label: 'disqualified',
          data: S.Struct({ reason: S.String }),
        }),
        expired: state.terminal({
          label: 'expired',
          data: S.Struct({ score: S.Int, expiredReason: S.String }),
        }),
        booked: state.terminal({
          label: 'booked',
          data: S.Struct({ score: S.Int, slot: S.String, confirmedAt: S.String }),
        }),
      },
    })

    const branchImpl = implementWorkflow(branchSpec, {
      triage: (data) =>
        Effect.gen(function* () {
          const { score } = yield* ai.run.scoreLead({ message: data.message })
          const threshold = yield* Threshold
          if (score >= threshold.min) {
            return { to: 'qualified' as const, data: { score } }
          }
          return { to: 'disqualified' as const, data: { reason: 'low score' } }
        }),
      qualified: {
        after: (stateData) => ({ score: stateData.score, expiredReason: 'no booking in 1h' }),
        on: {
          booked: (stateData, payload) => ({
            score: stateData.score,
            slot: payload.slot,
            confirmedAt: '2030-01-01T10:00:00Z',
          }),
        },
      },
    })

    const app = new Hono<{ Bindings: AppBindings }>()
    const web = setupWeb(app, { version: '1', render: (p) => JSON.stringify(p), ai })
    const { routes } = web.services({ app: Layer.succeed(Threshold, Threshold.of({ min: 50 })) })
    routes.workflow(branchImpl)

    const fakeAi = testAi().answer('scoreLead', { score: 85 })
    const env = testEnv({ AI: fakeAi, AI_MODEL: 'test-model' })
    const workflows = testWorkflows(app, env)

    const inst1 = await workflows.start(branchSpec, { message: 'Enterprise' })
    expect(inst1.stateTag).toBe('qualified')
    expect(inst1.status).toBe('waiting')

    await workflows.signal(inst1.instanceId, 'booked', { slot: '10:00' })
    expect(workflows.inspect(inst1.instanceId)).toMatchObject({
      stateTag: 'booked',
      status: 'completed',
      stateJson: { score: 85, slot: '10:00', confirmedAt: '2030-01-01T10:00:00Z' },
    })

    const inst2 = await workflows.start(branchSpec, { message: 'Enterprise 2' })
    await workflows.advance('1 hour')
    expect(workflows.inspect(inst2.instanceId)).toMatchObject({
      stateTag: 'expired',
      status: 'completed',
      stateJson: { score: 85, expiredReason: 'no booking in 1h' },
    })
  })
})

describe('routes.workflow, web.toJson().workflows, and stepWorkflow protocol', () => {
  test('refuses duplicate workflow names and unregistered starts.target dependencies', async () => {
    const db = await makeDb()
    const app = new Hono<{ Bindings: AppBindings }>()
    const web = setupWeb(app, { version: '1', render: (p) => JSON.stringify(p), database: () => db })
    const { routes } = web.services({ app: Layer.empty })

    expect(web.toJson().workflows).toBeUndefined()

    routes.workflow(entryFlow)

    // Duplicate registration fails with RouteConfigurationError.
    expect(() => routes.workflow(entryFlow)).toThrow(RouteConfigurationError)

    // Unregistered child workflow 'declared email flow' fails both web.toJson() and routes.workflowHandler().
    expect(() => web.toJson()).toThrow(RouteConfigurationError)
    expect(() => routes.workflowHandler()).toThrow(RouteConfigurationError)

    // Registering child workflow resolves validation.
    routes.workflow(emailFlow)
    const manifest = web.toJson()
    expect(manifest.workflows).toHaveLength(2)

    const entryJson = manifest.workflows?.find((wf) => wf.id === 'declared entry flow')
    expect(entryJson).toBeDefined()
    expect(entryJson?.initial).toBe('registerContact')
    expect(entryJson?.states.find((s) => s.id === 'startEmailFlow')?.starts).toEqual({
      workflow: 'declared email flow',
      to: 'done',
    })
    expect(entryJson?.edges).toEqual([
      { from: 'registerContact', to: 'createDeal', kind: 'then', label: 'then' },
      { from: 'createDeal', to: 'startEmailFlow', kind: 'then', label: 'then' },
      { from: 'startEmailFlow', to: 'done', kind: 'starts', label: 'declared email flow' },
    ])

    const emailJson = manifest.workflows?.find((wf) => wf.id === 'declared email flow')
    expect(emailJson?.states.find((s) => s.id === 'sendWelcome')?.mailKind).toBe('welcome')
    expect(emailJson?.states.find((s) => s.id === 'waitForReply')?.after).toEqual({
      duration: '2 days',
      durationMs: 2 * 24 * 60 * 60 * 1000,
      to: 'sendFollowUp',
    })
    expect(emailJson?.edges).toEqual([
      { from: 'sendWelcome', to: 'waitForReply', kind: 'then', label: 'then' },
      { from: 'waitForReply', to: 'sendFollowUp', kind: 'after', label: '2 days' },
      { from: 'waitForReply', to: 'replied', kind: 'on', label: 'replyReceived' },
      { from: 'sendFollowUp', to: 'completed', kind: 'then', label: 'then' },
    ])
  })

  test('stepWorkflow distinguishes transition->terminal vs already-terminal, ignored signals, and transient vs non-retryable errors', async () => {
    let nextFailure: unknown = undefined

    const errorSpec = workflowSpec('error check flow', {
      initial: 'step',
      states: {
        step: state.action({
          label: 'step',
          data: S.Struct({ ok: S.Boolean }),
          next: 'done',
        }),
        done: state.terminal({
          label: 'done',
          data: S.Struct({ ok: S.Boolean }),
        }),
      },
    })

    const errorImpl = implementWorkflow(errorSpec, {
      step: (data) =>
        nextFailure !== undefined ? Effect.fail(nextFailure as never) : Effect.succeed(data),
    })

    const db = await makeDb()
    const app = new Hono<{ Bindings: AppBindings }>()
    const web = setupWeb(app, { version: '1', render: (p) => JSON.stringify(p), database: () => db })
    const { routes } = web.services({ app: Layer.empty })

    routes.workflow(errorImpl).workflow(entryFlow).workflow(emailFlow)
    const stepWorkflow = routes.workflowHandler()
    const env = testEnv({}, { database: db })

    // Transitioning into terminal returns outcome: 'transition', nextKind: 'terminal'.
    const toTerminal = await stepWorkflow(
      { kind: 'action', workflow: 'error check flow', stateTag: 'step', stateJson: { ok: true }, instanceId: 'i1' },
      env
    )
    expect(toTerminal).toEqual({
      outcome: 'transition',
      nextStateTag: 'done',
      nextStateJson: { ok: true },
      nextKind: 'terminal',
    })

    // Stepping an already-terminal state returns outcome: 'terminal'.
    const alreadyTerminal = await stepWorkflow(
      { kind: 'action', workflow: 'error check flow', stateTag: 'done', stateJson: { ok: true }, instanceId: 'i1' },
      env
    )
    expect(alreadyTerminal).toEqual({
      outcome: 'terminal',
      stateTag: 'done',
      stateJson: { ok: true },
    })

    // Signal arriving on terminal or non-wait state returns ignored.
    const signalOnTerminal = await stepWorkflow(
      { kind: 'signal', workflow: 'error check flow', stateTag: 'done', stateJson: { ok: true }, instanceId: 'i1', eventName: 'x', payload: {} },
      env
    )
    expect(signalOnTerminal.outcome).toBe('ignored')

    const signalBeforeWait = await stepWorkflow(
      { kind: 'signal', workflow: 'declared email flow', stateTag: 'sendWelcome', stateJson: { contactId: 'c1', email: 'a@b.com' }, instanceId: 'i2', eventName: 'replyReceived', payload: { messageId: 'm1' } },
      env
    )
    expect(signalBeforeWait.outcome).toBe('ignored')

    // Unknown workflow, unknown state, invalid stateJson, invalid signal payload -> retryable: false.
    expect(await stepWorkflow({ kind: 'action', workflow: 'nope', stateTag: 'a', stateJson: {}, instanceId: 'i3' }, env)).toMatchObject({ outcome: 'error', retryable: false })
    expect(await stepWorkflow({ kind: 'action', workflow: 'error check flow', stateTag: 'missing', stateJson: {}, instanceId: 'i3' }, env)).toMatchObject({ outcome: 'error', retryable: false })
    expect(await stepWorkflow({ kind: 'action', workflow: 'error check flow', stateTag: 'step', stateJson: { ok: 'bad' }, instanceId: 'i3' }, env)).toMatchObject({ outcome: 'error', retryable: false })
    expect(await stepWorkflow({ kind: 'signal', workflow: 'declared email flow', stateTag: 'waitForReply', stateJson: { contactId: 'c1', email: 'a@b.com' }, instanceId: 'i3', eventName: 'replyReceived', payload: { wrong: 1 } }, env)).toMatchObject({ outcome: 'error', retryable: false })

    // Retryable transient I/O AppErrors.
    for (const transient of [
      new DatabaseError({ operation: 'mutation', cause: new Error('timeout') }),
      new MailSendError({ binding: 'EMAIL', kind: 'welcome', cause: new Error('503') }),
      new AiTaskError({ binding: 'AI', task: 'triage', reason: 'unavailable', cause: new Error('503') }),
      new QueueSendError({ binding: 'Q', cause: new Error('503') }),
      new CacheError({ reason: 'KV unavailable' }),
    ]) {
      nextFailure = transient
      const res = await stepWorkflow(
        { kind: 'action', workflow: 'error check flow', stateTag: 'step', stateJson: { ok: true }, instanceId: 'i4' },
        env
      )
      expect(res.outcome).toBe('error')
      if (res.outcome === 'error') {
        expect(res.retryable).toBe(true)
        expect(res.message.length).toBeGreaterThan(0)
      }
    }

    // Non-retryable AppErrors.
    for (const permanent of [
      ConfigurationError.databaseNotConfigured(),
      new DatabaseConstraintViolation({ operation: 'mutation', constraint: 'unique', columns: ['email'], cause: new Error('dup') }),
      new ValidationError({ errors: { email: 'invalid' } }),
      new NotFoundError({ resource: 'Contact', id: 'c1' }),
      new ForbiddenError({ message: 'denied' }),
      new UnauthorizedError({ message: 'unauth' }),
    ]) {
      nextFailure = permanent
      const res = await stepWorkflow(
        { kind: 'action', workflow: 'error check flow', stateTag: 'step', stateJson: { ok: true }, instanceId: 'i5' },
        env
      )
      expect(res.outcome).toBe('error')
      if (res.outcome === 'error') {
        expect(res.retryable).toBe(false)
        expect(res.message.length).toBeGreaterThan(0)
      }
    }
  })

  test('spec.start and spec.signal fail with ConfigurationError.workflowBindingMissing when WORKFLOWS is absent', async () => {
    const exit = await Effect.runPromiseExit(
      Effect.provideService(
        emailFlowSpec.start({ contactId: 'c1', email: 'ada@example.com' }),
        // BindingsService without WORKFLOWS
        (await import('../../src/effect/services.js')).BindingsService,
        {} as never
      )
    )
    expect(exit._tag).toBe('Failure')
    if (exit._tag === 'Failure' && exit.cause.reasons[0]?._tag === 'Fail') {
      expect(exit.cause.reasons[0].error).toBeInstanceOf(ConfigurationError)
    }

    const sigExit = await Effect.runPromiseExit(
      Effect.provideService(
        emailFlowSpec.signal('wf-1', 'replyReceived', { messageId: 'm1' }),
        (await import('../../src/effect/services.js')).BindingsService,
        {} as never
      )
    )
    expect(sigExit._tag).toBe('Failure')
  })
})

describe('spec.start with an idempotency key', () => {
  const otherFlowSpec = workflowSpec('other flow', {
    initial: 'begin',
    states: {
      begin: state.action({ label: 'begin', data: S.Struct({ contactId: S.String }), next: 'waiting' }),
      waiting: state.wait({
        label: 'wait',
        data: S.Struct({ contactId: S.String }),
        on: { poke: { schema: S.Struct({ by: S.String }), to: 'done' } },
      }),
      done: state.terminal({ label: 'done', data: S.Struct({ by: S.String }) }),
    },
  })
  const otherFlow = implementWorkflow(otherFlowSpec, { begin: (data) => Effect.succeed(data) })

  function makeKeyedApp(db: TestDatabase) {
    const app = new Hono<{ Bindings: AppBindings }>()
    const { routes } = setupWeb(app, { version: '1', render: (page) => JSON.stringify(page), database: () => db, mail: emails })
      .services({ app: Layer.empty })
    const Started = S.Struct({ email: S.String, other: S.String })

    routes
      .workflow(emailFlow)
      .workflow(otherFlow)
      .post(
        '/subscribe',
        action(form(S.Struct({ key: requiredString, email: requiredString })), (input) =>
          Effect.gen(function* () {
            const ids = yield* dbTransaction(
              Effect.gen(function* () {
                const email = yield* emailFlowSpec.start({ contactId: 'c1', email: input.email }, { idempotencyKey: input.key })
                const other = yield* otherFlowSpec.start({ contactId: 'c1' }, { idempotencyKey: input.key })

                return { email, other }
              })
            )

            return yield* json(Started, ids)
          })
        ),
        { name: 'subscribe' }
      )
      .post(
        '/reply',
        action(form(S.Struct({ instanceId: requiredString, messageId: requiredString })), (input) =>
          Effect.gen(function* () {
            yield* emailFlowSpec.signal(input.instanceId, 'replyReceived', { messageId: input.messageId })

            return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
          })
        ),
        { name: 'reply' }
      )

    return app
  }

  const post = (body: unknown) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  })

  test('inside a transaction returns the id the instance has, so a signal reaches it', async () => {
    const db = await makeDb()
    const app = makeKeyedApp(db)
    const env = testEnv(Layer.empty, { EMAIL: testMailbox(), EMAIL_FROM: 'hello@example.com' }, { database: db })
    const workflows = testWorkflows(app, env)

    const first = await app.request('/subscribe', post({ key: 'k', email: 'ada@example.com' }), env)
    const second = await app.request('/subscribe', post({ key: 'k', email: 'ada@example.com' }), env)
    const a = (await first.json()) as { email: string; other: string }
    const b = (await second.json()) as { email: string; other: string }

    expect(b).toEqual(a)
    expect(a.email).not.toBe(a.other)
    expect(workflows.instances().map((instance) => instance.instanceId).sort()).toEqual([a.email, a.other].sort())

    const replied = await app.request('/reply', post({ instanceId: b.email, messageId: 'msg-1' }), env)

    expect(replied.status).toBe(200)
    expect(workflows.inspect(a.email).stateTag).toBe('replied')
  })

  test('names the instance the same in and out of a transaction, and in testWorkflows', async () => {
    const calls: Array<{ readonly instanceId?: string; readonly idempotencyKey?: string }> = []
    const binding: WorkflowBinding = {
      start: async (options) => {
        calls.push({ instanceId: options.instanceId, idempotencyKey: options.idempotencyKey })
        return { instanceId: options.instanceId ?? 'host-chosen' }
      },
      signal: async () => {},
    }
    const { BindingsService } = await import('../../src/effect/services.js')
    const outside = await Effect.runPromise(
      // SAFETY: start reads only the WORKFLOWS binding, whatever type the test's registration gives the bindings.
      Effect.provideService(otherFlowSpec.start({ contactId: 'c1' }, { idempotencyKey: 'k' }), BindingsService, { WORKFLOWS: binding } as never)
    )
    const workflows = testWorkflows({ stepWorkflow: async () => ({ outcome: 'ignored' as const }) }, testEnv({}), { specs: [otherFlowSpec] })
    const direct = await workflows.start(otherFlowSpec, { contactId: 'c1' }, { idempotencyKey: 'k' })

    expect(outside).toMatch(/^wf-[0-9a-f]{64}$/)
    expect(calls).toEqual([{ instanceId: outside, idempotencyKey: 'k' }])
    expect(direct.instanceId).toBe(outside)
  })
})

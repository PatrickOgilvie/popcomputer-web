/**
 * Consumer type tests for persisted state-machine workflows against `dist/`:
 * - Missing handlers, wrong return shapes, incompatible `after.to`,
 *   missing `on` mappers, wrong `starts` input, and extra/terminal handlers
 * - `RunCheck` rejection of `RequestService`, `render`, and missing services
 * - Zero TS7022 cycle when handlers use `dbMutation`, `emails.send`, and `ai.run`
 */

import { Context, Effect, Schema as S } from 'effect'
import { Hono } from 'hono'
import { setupWeb } from '@popcomputer/web'
import {
  dbMutation,
  defineAi,
  defineMail,
  implementWorkflow,
  mail,
  render,
  RequestService,
  state,
  task,
  workflowSpec,
  type AiBinding,
  type WorkflowBinding,
} from '@popcomputer/web/effect'

const EmailInput = S.Struct({ contactId: S.String, email: S.String })

// Pure spec: zero Register dependency (can live in src/workflows/*.spec.ts).
export const emailSpec = workflowSpec('consumer email flow', {
  initial: 'sendWelcome',
  states: {
    sendWelcome: state.action({
      label: 'send welcome',
      data: EmailInput,
      next: 'waitReply',
      mailKind: 'welcome',
    }),
    waitReply: state.wait({
      label: 'wait reply',
      data: EmailInput,
      after: { duration: '2 days', to: 'sendFollowUp' },
      on: {
        replyReceived: { schema: S.Struct({ messageId: S.String }), to: 'replied' },
      },
    }),
    sendFollowUp: state.action({
      label: 'send follow up',
      data: EmailInput,
      next: 'completed',
    }),
    replied: state.terminal({
      label: 'replied',
      data: S.Struct({ contactId: S.String, messageId: S.String }),
    }),
    completed: state.terminal({
      label: 'completed',
      data: EmailInput,
    }),
  },
})

export const entrySpec = workflowSpec('consumer entry flow', {
  initial: 'register',
  states: {
    register: state.action({
      label: 'register',
      data: S.Struct({ email: S.String, name: S.String }),
      next: 'startEmail',
    }),
    startEmail: state.starts({
      label: 'start email',
      data: S.Struct({ contactId: S.String, email: S.String }),
      target: emailSpec,
      next: 'done',
    }),
    done: state.terminal({
      label: 'done',
      data: S.Struct({ contactId: S.String }),
    }),
  },
})

// 1. Missing handler in implementWorkflow names the missing state ('sendFollowUp').
// @ts-expect-error Property 'sendFollowUp' is missing
export const missingHandler = implementWorkflow(emailSpec, {
  sendWelcome: (data) => Effect.succeed(data),
})

// 2. Wrong return shape from single-next action handler.
export const wrongActionReturn = implementWorkflow(emailSpec, {
  // @ts-expect-error Missing 'email' required by waitReply
  sendWelcome: (data) => Effect.succeed({ contactId: data.contactId }),
  sendFollowUp: (data) => Effect.succeed(data),
})

// 3. Branching action next return shape is checked per branch.
const branchSpec = workflowSpec('consumer branch', {
  initial: 'decide',
  states: {
    decide: state.action({
      label: 'decide',
      data: S.Struct({ score: S.Int }),
      next: ['win', 'lose'],
    }),
    win: state.terminal({ label: 'win', data: S.Struct({ prize: S.String }) }),
    lose: state.terminal({ label: 'lose', data: S.Struct({ reason: S.String }) }),
  },
})

export const validBranch = implementWorkflow(branchSpec, {
  decide: (data) =>
    data.score > 50
      ? Effect.succeed({ to: 'win' as const, data: { prize: 'gold' } })
      : Effect.succeed({ to: 'lose' as const, data: { reason: 'low score' } }),
})

export const wrongBranch = implementWorkflow(branchSpec, {
  // @ts-expect-error 'prize' must be string, not number
  decide: () => Effect.succeed({ to: 'win' as const, data: { prize: 123 } }),
})

// 4. Incompatible after.to without after mapper is a compile error.
const incompatibleAfterSpec = workflowSpec('incompatible after', {
  initial: 'wait',
  states: {
    wait: state.wait({
      label: 'wait',
      data: S.Struct({ id: S.String }),
      after: { duration: '1 hour', to: 'expired' },
    }),
    expired: state.terminal({
      label: 'expired',
      data: S.Struct({ id: S.String, reason: S.String }),
    }),
  },
})

// @ts-expect-error wait state requires an `after` mapper because `expired` requires `reason`
export const missingAfterMapper = implementWorkflow(incompatibleAfterSpec, {})

export const validAfterMapper = implementWorkflow(incompatibleAfterSpec, {
  wait: {
    after: (stateData) => ({ id: stateData.id, reason: 'timed out' }),
  },
})

// 5. Missing on signal mapper when target state data is not assignable from payload or merged wait+payload.
const incompatibleOnSpec = workflowSpec('incompatible on', {
  initial: 'wait',
  states: {
    wait: state.wait({
      label: 'wait',
      data: S.Struct({ id: S.String }),
      on: {
        approved: { schema: S.Struct({ by: S.String }), to: 'done' },
      },
    }),
    done: state.terminal({
      label: 'done',
      data: S.Struct({ id: S.String, by: S.String, approvedAt: S.String }),
    }),
  },
})

// @ts-expect-error wait state requires `on.approved` mapper because `done` requires `approvedAt`
export const missingOnMapper = implementWorkflow(incompatibleOnSpec, {})

export const validOnMapper = implementWorkflow(incompatibleOnSpec, {
  wait: {
    on: {
      approved: (stateData, payload) => ({ id: stateData.id, by: payload.by, approvedAt: '2030-01-01T00:00:00Z' }),
    },
  },
})

// 6. Wrong `input` or `next` in state.starts is a compile error against target initial / next schema.
export const wrongStartsInput = implementWorkflow(entrySpec, {
  register: (data) => Effect.succeed({ contactId: 'c1', email: data.email }),
  // @ts-expect-error input is missing required `email` of emailSpec initial state
  startEmail: (data) => Effect.succeed({ input: { contactId: data.contactId }, next: { contactId: data.contactId } }),
})

// 7. Extra or terminal handler key is rejected.
export const extraTerminalHandler = implementWorkflow(emailSpec, {
  sendWelcome: (data) => Effect.succeed(data),
  sendFollowUp: (data) => Effect.succeed(data),
  // @ts-expect-error completed is terminal and accepts no handler
  completed: (data: typeof EmailInput.Type) => Effect.succeed(data),
})

// 8. Typed spec.signal rejects unknown events and wrong payloads.
export const validSignalEffect = emailSpec.signal('inst-1', 'replyReceived', { messageId: 'm1' })
// @ts-expect-error 'unknownEvent' is not declared on emailSpec
export const badSignalName = emailSpec.signal('inst-1', 'unknownEvent', {})
// @ts-expect-error messageId must be a string
export const badSignalPayload = emailSpec.signal('inst-1', 'replyReceived', { messageId: 123 })

// 9. Zero TS7022 cycle when handlers use dbMutation, emails.send, and ai.run,
//    plus RunCheck rejects RequestService, render, and missing services.
interface Db {
  insertContact(email: string): Promise<{ readonly id: string }>
}

type Bindings = {
  readonly EMAIL?: unknown
  readonly EMAIL_FROM?: string
  readonly AI?: AiBinding
  readonly AI_MODEL?: string
  readonly WORKFLOWS?: WorkflowBinding
}

const localMail = defineMail(
  { binding: 'EMAIL', from: 'EMAIL_FROM' },
  {
    welcome: mail(S.Struct({ contactId: S.String }), ({ contactId }) => ({
      subject: 'Welcome',
      text: contactId,
    })),
  }
)

const localAi = defineAi(
  { binding: 'AI', model: 'AI_MODEL' },
  {
    summarize: task({ takes: S.Struct({ text: S.String }), gives: S.Struct({ summary: S.String }) }, (i) => i.text),
  }
)

const cycleSpec = workflowSpec('ts7022 cycle check', {
  initial: 'step',
  states: {
    step: state.action({ label: 'step', data: S.Struct({ email: S.String }), next: 'done' }),
    done: state.terminal({ label: 'done', data: S.Struct({ summary: S.String }) }),
  },
})

export const cycleWeb = setupWeb(new Hono<{ Bindings: Bindings }>(), {
  version: '1',
  render: () => '',
  database: () => ({ insertContact: async () => ({ id: 'c1' }) } satisfies Db),
  mail: localMail,
  ai: localAi,
})

class MissingService extends Context.Service<MissingService, { readonly n: number }>()('consumer/Missing') {}

// Note: uses cycleWeb's own routes (not Register, which augmented-app.ts owns) to verify standalone typing too.
const usesDbAndMail = implementWorkflow(cycleSpec, {
  step: (data) =>
    Effect.gen(function* () {
      yield* localMail.send.welcome(data.email, { contactId: 'c1' })
      return yield* localAi.run.summarize({ text: data.email })
    }),
})

const usesRequest = implementWorkflow(cycleSpec, {
  step: () =>
    Effect.gen(function* () {
      yield* RequestService
      return { summary: 'bad' }
    }),
})

const usesRender = implementWorkflow(cycleSpec, {
  step: () =>
    Effect.gen(function* () {
      yield* render('Projects/Show', { project: { id: 'p1', createdAt: new Date() } })
      return { summary: 'bad' }
    }),
})

const usesMissingService = implementWorkflow(cycleSpec, {
  step: () =>
    Effect.gen(function* () {
      const svc = yield* MissingService
      return { summary: String(svc.n) }
    }),
})

cycleWeb.routes.workflow(usesDbAndMail)
// @ts-expect-error RequestService is a request-only service forbidden in workflows
cycleWeb.routes.workflow(usesRequest)
// @ts-expect-error PageService (render) is a request-only service forbidden in workflows
cycleWeb.routes.workflow(usesRender)
// @ts-expect-error MissingService is not provided
cycleWeb.routes.workflow(usesMissingService)

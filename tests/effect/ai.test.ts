/**
 * `defineAi` + `task`: declares AI tasks once with takes/gives schemas, passes
 * model + gateway metadata, decodes Workers AI / OpenAI-chat responses, turns
 * invalid/unavailable responses into `AiTaskError` (503), and exposes `testAi()`.
 */

import { describe, expect, test } from 'bun:test'
import { Effect, Layer, Schema as S } from 'effect'
import { Hono } from 'hono'
import { setupWeb } from '../../src/setup.js'
import { action, form } from '../../src/effect/action.js'
import { type AiBinding, defineAi, task } from '../../src/effect/ai.js'
import { ErrorCodes } from '../../src/effect/error-catalog.js'
import { EffectErrorObserverService, type EffectErrorEvent } from '../../src/effect/error-observer.js'
import { json } from '../../src/effect/responses.js'
import { requiredString } from '../../src/effect/schema.js'
import { testAi, testEnv } from '../../src/testing.js'

const TriageResult = S.Struct({
  summary: S.String,
  urgent: S.Boolean,
})

const ai = defineAi(
  { binding: 'AI', model: 'AI_MODEL', gateway: 'support-gw' },
  {
    triage: task(
      { takes: S.Struct({ message: S.String }), gives: TriageResult },
      ({ message }) => `Classify message:\n${message}`
    ),
  }
)

function createApp(observed: EffectErrorEvent[] = []) {
  const app = new Hono<{ Bindings: { AI?: AiBinding; AI_MODEL?: string } }>()
  const { routes } = setupWeb(app, {
    version: '1',
    render: (page) => JSON.stringify(page),
    ai,
  }).services({
    app: Layer.succeed(
      EffectErrorObserverService,
      EffectErrorObserverService.of({
        observe: (event) => Effect.sync(() => void observed.push(event)),
      })
    ),
  })

  routes
    .post(
      '/triage',
      action(form(S.Struct({ message: requiredString })), (input) =>
        Effect.gen(function* () {
          const result = yield* ai.run.triage({ message: input.message })
          return yield* json(TriageResult, result)
        })
      )
    )
    .post(
      '/triage-fallback',
      action(form(S.Struct({ message: requiredString })), (input) =>
        Effect.gen(function* () {
          const result = yield* ai.run.triage({ message: input.message }).pipe(
            Effect.catchTag('AiTaskError', (error) =>
              Effect.succeed({ summary: `fallback:${error.reason}`, urgent: false })
            )
          )
          return yield* json(TriageResult, result)
        })
      )
    )

  return { app }
}

describe('defineAi / task', () => {
  test('runs declared task with testAi() and passes gateway metadata', async () => {
    const { app } = createApp()
    const fakeAi = testAi().answer('triage', { summary: 'Refund request', urgent: true })

    const res = await app.request(
      '/triage',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Need refund' }) },
      testEnv({ AI: fakeAi, AI_MODEL: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' })
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ summary: 'Refund request', urgent: true })
    expect(fakeAi.asked()).toHaveLength(1)
    expect(fakeAi.asked()[0]).toMatchObject({
      task: 'triage',
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      prompt: 'Classify message:\nNeed refund',
      gateway: 'support-gw',
    })
  })

  test('supports OpenAI chat response choices[0].message.content', async () => {
    const { app } = createApp()
    const chatAi: AiBinding = {
      async run() {
        return { choices: [{ message: { content: JSON.stringify({ summary: 'From choices', urgent: false }) } }] }
      },
    }

    const res = await app.request(
      '/triage',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Hi' }) },
      testEnv({ AI: chatAi, AI_MODEL: 'gpt-test' })
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ summary: 'From choices', urgent: false })
  })

  test('fails with AiTaskError invalid-answer when output schema rejects response', async () => {
    const { app } = createApp()
    const fakeAi = testAi().answer('triage', { summary: 123 })

    const unhandledRes = await app.request(
      '/triage',
      { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ message: 'Hi' }) },
      testEnv({ AI: fakeAi, AI_MODEL: 'test-model' })
    )
    expect(unhandledRes.status).toBe(503)
    expect(((await unhandledRes.json()) as { code: string }).code).toBe(ErrorCodes.SVC_706_AI_TASK_FAILED)

    const handledRes = await app.request(
      '/triage-fallback',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Hi' }) },
      testEnv({ AI: fakeAi, AI_MODEL: 'test-model' })
    )
    expect(handledRes.status).toBe(200)
    expect(await handledRes.json()).toEqual({ summary: 'fallback:invalid-answer', urgent: false })
  })

  test('fails with AiTaskError unavailable when provider fails', async () => {
    const observed: EffectErrorEvent[] = []
    const { app } = createApp(observed)
    const fakeAi = testAi()
    fakeAi.fail(new Error('Inference down'))

    const res = await app.request(
      '/triage',
      { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ message: 'secret-text' }) },
      testEnv({ AI: fakeAi, AI_MODEL: 'test-model' })
    )

    expect(res.status).toBe(503)
    expect(observed).toHaveLength(1)
    expect(JSON.stringify(observed)).not.toContain('secret-text')
  })

  test('fails with ConfigurationError when AI_MODEL or AI binding is missing', async () => {
    const { app } = createApp()
    const fakeAi = testAi().answer('triage', { summary: 'ok', urgent: false })

    const noModel = await app.request(
      '/triage',
      { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ message: 'Hi' }) },
      testEnv({ AI: fakeAi })
    )
    expect(noModel.status).toBe(500)
    expect(((await noModel.json()) as { code: string }).code).toBe(ErrorCodes.CFG_305_INVALID_CONFIG)

    const noBinding = await app.request(
      '/triage',
      { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ message: 'Hi' }) },
      testEnv({ AI_MODEL: 'test-model' })
    )
    expect(noBinding.status).toBe(500)
    expect(((await noBinding.json()) as { code: string }).code).toBe(ErrorCodes.CFG_305_INVALID_CONFIG)
  })
})

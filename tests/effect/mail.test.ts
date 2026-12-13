/**
 * `defineMail` + `mail`: declares outbound email kinds once, logs unsent emails
 * when the sender var is empty, sends with `X-Mail-Kind` when configured, fails
 * with `MailSendError` (503) or `ConfigurationError`, and exposes `testMailbox()`.
 */

import { describe, expect, spyOn, test } from 'bun:test'
import { Effect, Layer, Schema as S } from 'effect'
import { Hono } from 'hono'
import { setupWeb } from '../../src/setup.js'
import { action, form } from '../../src/effect/action.js'
import { ErrorCodes } from '../../src/effect/error-catalog.js'
import { EffectErrorObserverService, type EffectErrorEvent } from '../../src/effect/error-observer.js'
import { MAIL_KIND_HEADER, defineMail, mail } from '../../src/effect/mail.js'
import { json } from '../../src/effect/responses.js'
import { requiredString } from '../../src/effect/schema.js'
import { testEnv, testMailbox, type TestMailbox } from '../../src/testing.js'

const emails = defineMail(
  { binding: 'EMAIL', from: 'EMAIL_FROM', name: 'Popweb Support' },
  {
    welcome: mail(S.Struct({ name: S.String, sentAt: S.Date }), ({ name }) => ({
      subject: `Welcome, ${name}`,
      text: `Hello ${name}`,
    })),
  }
)

function createApp(observed: EffectErrorEvent[] = []) {
  const app = new Hono<{ Bindings: { EMAIL?: TestMailbox; EMAIL_FROM?: string } }>()
  const { routes } = setupWeb(app, {
    version: '1',
    render: (page) => JSON.stringify(page),
    mail: emails,
  }).services({
    app: Layer.succeed(
      EffectErrorObserverService,
      EffectErrorObserverService.of({
        observe: (event) => Effect.sync(() => void observed.push(event)),
      })
    ),
  })

  routes.post(
    '/welcome',
    action(form(S.Struct({ to: requiredString, name: requiredString })), (input) =>
      Effect.gen(function* () {
        yield* emails.send.welcome(input.to, { name: input.name, sentAt: new Date('2030-01-01T00:00:00.000Z') })
        return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
      })
    )
  )

  return { app }
}

describe('defineMail / mail', () => {
  test('logs unsent email when sender var has no value', async () => {
    const { app } = createApp()
    const logSpy = spyOn(console, 'log').mockImplementation(() => {})

    try {
      const res = await app.request(
        '/welcome',
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: 'ada@example.com', name: 'Ada' }) },
        testEnv({})
      )

      expect(res.status).toBe(200)
      expect(logSpy).toHaveBeenCalledTimes(1)
      expect(String(logSpy.mock.calls[0]?.[0])).toContain('EMAIL_FROM has no value')
      expect(String(logSpy.mock.calls[0]?.[0])).toContain('ada@example.com')
    } finally {
      logSpy.mockRestore()
    }
  })

  test('sends through binding with X-Mail-Kind and sender name', async () => {
    const { app } = createApp()
    const mailbox = testMailbox()

    const res = await app.request(
      '/welcome',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: 'ada@example.com', name: 'Ada' }) },
      testEnv({ EMAIL: mailbox, EMAIL_FROM: 'noreply@example.com' })
    )

    expect(res.status).toBe(200)
    expect(mailbox.sent()).toEqual([
      {
        kind: 'welcome',
        to: 'ada@example.com',
        from: 'noreply@example.com',
        fromName: 'Popweb Support',
        subject: 'Welcome, Ada',
        text: 'Hello Ada',
      },
    ])
    expect(MAIL_KIND_HEADER).toBe('X-Mail-Kind')
  })

  test('sends a kind’s HTML beside its text, and no HTML for a kind without one', async () => {
    const designed = defineMail(
      { binding: 'EMAIL', from: 'EMAIL_FROM' },
      {
        receipt: mail(S.Struct({ total: S.String }), ({ total }) => ({
          subject: 'Your receipt',
          text: `You paid ${total}.`,
          html: `<p>You paid <b>${total}</b>.</p>`,
        })),
        plain: mail(S.Struct({}), () => ({ subject: 'Plain', text: 'Only words.' })),
      }
    )
    const given: unknown[] = []
    const mailbox = testMailbox()
    const binding = {
      send: (message: unknown) => {
        given.push(message)
        return mailbox.send(message)
      },
    }
    const send = designed.sender({ EMAIL: binding, EMAIL_FROM: 'noreply@example.com' })

    await send.receipt('ada@example.com', { total: '£12' })
    await send.plain('ada@example.com', {})

    expect(mailbox.sent().map((email) => email.html)).toEqual(['<p>You paid <b>£12</b>.</p>', undefined])
    expect(given[0]).toMatchObject({ text: 'You paid £12.', html: '<p>You paid <b>£12</b>.</p>' })
    expect(Object.keys(given[1] as object)).not.toContain('html')
  })

  test('mail.sender(bindings) sends outside an action', async () => {
    const mailbox = testMailbox()
    await emails.sender({ EMAIL: mailbox, EMAIL_FROM: 'noreply@example.com' }).welcome('grace@example.com', {
      name: 'Grace',
      sentAt: new Date('2030-01-01T00:00:00.000Z'),
    })

    expect(mailbox.sent()).toHaveLength(1)
    expect(mailbox.sent()[0]?.to).toBe('grace@example.com')
  })

  test('fails with MailSendError (503) when provider rejects and observes without recipient', async () => {
    const observed: EffectErrorEvent[] = []
    const { app } = createApp(observed)
    const mailbox = testMailbox()
    mailbox.fail(new Error('SMTP offline'))

    const res = await app.request(
      '/welcome',
      { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ to: 'ada@example.com', name: 'Ada' }) },
      testEnv({ EMAIL: mailbox, EMAIL_FROM: 'noreply@example.com' })
    )

    expect(res.status).toBe(503)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe(ErrorCodes.SVC_705_MAIL_SEND_FAILED)
    expect(observed).toHaveLength(1)
    expect(JSON.stringify(observed)).not.toContain('ada@example.com')
  })

  test('fails with ConfigurationError when EMAIL binding is missing while EMAIL_FROM is set', async () => {
    const { app } = createApp()
    const res = await app.request(
      '/welcome',
      { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ to: 'ada@example.com', name: 'Ada' }) },
      testEnv({ EMAIL_FROM: 'noreply@example.com' })
    )

    expect(res.status).toBe(500)
    const body = (await res.json()) as { code: string }
    expect(body.code).toBe(ErrorCodes.CFG_305_INVALID_CONFIG)
  })
})

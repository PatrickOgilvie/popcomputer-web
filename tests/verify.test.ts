import { describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { integer, pgTable, text } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/pglite'
import { and, gte, sql } from 'drizzle-orm'
import { Effect, Layer, Redacted, Schema as S } from 'effect'
import { Hono } from 'hono'
import { setupWeb } from '../src/setup.js'
import {
  RequireAuthLayer,
  ForbiddenError,
  NotFoundError,
  RequestService,
  action,
  authorize,
  bound,
  dbMutation,
  dbQuery,
  defineMail,
  form,
  guard,
  implementWorkflow,
  invalid,
  json,
  mail,
  notFound,
  routeBinding,
  state as wfState,
  workflowSpec,
} from '../src/effect/index.js'
import { defineEnv, secret } from '../src/env.js'
import { coercedNumber, requiredString } from '../src/schema.js'
import { signedIn, testEnv, testMailbox } from '../src/testing.js'
import { flashCookieTable } from '../src/flash.js'
import { pendingCacheTagsTable, pendingPurgesTable } from '../src/effect/response-cache.js'
import { transactionTable } from '../src/effect/database.js'
import { securityHeaders, verifyOrigin } from '../src/security.js'
import {
  createLinearRecorder,
  createVerifyBridgeHandler,
  exportMachineTable,
  interrogateApp,
  runVerifyCampaign,
  serveProtocolSut,
  serveVerifyHandler,
  serveWorkflowSut,
} from '../src/verify.js'

const VERIFY_BIN =
  process.env.POPWEB_VERIFY_BIN ??
  new URL('../../popweb-verify/target/popweb-verify', import.meta.url).pathname
const HAS_BIN = existsSync(VERIFY_BIN)

function runVerify(args: ReadonlyArray<string>, stdin?: string): Promise<{ readonly status: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(VERIFY_BIN, [...args], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', reject)
    child.on('close', (code) => resolve({ status: code ?? 2, stdout, stderr }))
    if (stdin !== undefined) child.stdin.write(stdin)
    child.stdin.end()
  })
}

describe('@popcomputer/web/verify adapter', () => {
  test('exportMachineTable exports real @popcomputer/web src/machine.ts tables losslessly', () => {
    const tags = exportMachineTable('pendingCacheTags', pendingCacheTagsTable, 'Open', ['Taken'])
    expect(tags.states).toEqual(['Open', 'Taken'])
    expect(tags.events).toEqual(['Add', 'Take'])
    expect(tags.cells.length).toBe(4)

    const purges = exportMachineTable('pendingPurges', pendingPurgesTable, 'Open', ['Settled'])
    expect(purges.states).toEqual(['Open', 'Settled'])
    expect(purges.events).toEqual(['Add', 'Wrote', 'Take', 'Abandon'])
    expect(purges.cells.length).toBe(8)

    const tx = exportMachineTable('transaction', transactionTable, 'Open', ['Poisoned'])
    expect(tx.states).toEqual(['Open', 'Poisoned'])
    expect(tx.cells.length).toBe(4)

    const flash = exportMachineTable('flashCookie', flashCookieTable, 'Empty', [])
    expect(flash.states).toEqual(['Empty', 'Holding', 'Unreadable'])
    expect(flash.cells.length).toBe(12)
  })

  test('createLinearRecorder captures completed and :info indeterminate concurrent calls as NDJSON', async () => {
    const rec = createLinearRecorder()
    await rec.record({ client: 0, key: 1, op: 'credit', arg: 100 }, async () => 100, (bal) => ({ ok: true, res: bal }))
    await rec.record(
      { client: 1, key: 1, op: 'debit', arg: 50, swallowError: true },
      async () => {
        throw new Error('simulated timeout')
      },
      () => ({ ok: true, res: 50 })
    )
    const lines = rec.toNdjson().trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    expect(lines.length).toBe(2)
    expect(lines[0]?.return_t).toBeNumber()
    expect(lines[1]?.return_t).toBeNull()
  })

  test.skipIf(!HAS_BIN)('Pillar 1: exhaustive real-TS conformance across all 12 protocols + fault catch + fail-closed empty {} SUT', async () => {
    const cleanSut = await serveProtocolSut()
    try {
      const res = await runVerify(['conform', 'all', '--sut', cleanSut.url, '--json'])
      expect(res.status).toBe(0)
      const parsed = JSON.parse(res.stdout) as ReadonlyArray<{
        readonly protocol: string
        readonly verdict: string
        readonly conformed: boolean
        readonly real_framework: boolean
        readonly legal_checked: number
        readonly illegal_checked: number
      }>
      expect(parsed.length).toBe(12)
      for (const r of parsed) {
        expect(r.conformed).toBe(true)
        expect(r.verdict).toBe('TESTED')
        expect(r.real_framework).toBe(true)
        expect(r.legal_checked + r.illegal_checked).toBeGreaterThan(0)
      }
    } finally {
      await cleanSut.close()
    }

    // Fail-first: inject a real TS fault into `origin-verify` and confirm Blood catches it!
    const faultySut = await serveProtocolSut({ fault: 'origin-verify' })
    try {
      const res = await runVerify(['conform', 'origin-verify', '--sut', faultySut.url])
      expect(res.status).toBe(1)
      expect(res.stdout).toContain('DIVERGED')
    } finally {
      await faultySut.close()
    }

    // Fail-closed: a broken SUT server answering empty `{}` MUST fail (never manufacture pass)!
    const emptySut = await serveVerifyHandler(async () => Response.json({}))
    try {
      const res = await runVerify(['conform', 'magic-link', '--sut', emptySut.url])
      expect(res.status).toBe(2)
      expect(res.stderr).toContain('missing required')
    } finally {
      await emptySut.close()
    }
  }, 20_000)

  test.skipIf(!HAS_BIN)('Pillar 2: popweb-verify table proves ALL real @popcomputer/web machine tables (including flashCookieTable)', async () => {
    for (const exported of [
      exportMachineTable('pendingCacheTags', pendingCacheTagsTable, 'Open', ['Taken']),
      exportMachineTable('pendingPurges', pendingPurgesTable, 'Open', ['Settled']),
      exportMachineTable('transaction', transactionTable, 'Open', ['Poisoned']),
      exportMachineTable('flashCookie', flashCookieTable, ['Empty', 'Holding', 'Unreadable'], []),
    ]) {
      const res = await runVerify(['table', '-'], JSON.stringify(exported))
      expect(res.status).toBe(0)
      expect(res.stdout).toContain('[PROVED]')
    }
  })

  test.skipIf(!HAS_BIN)('Pillar 3: popweb-verify workflows --live proves conformance and fails closed on 0-checked / diverged SUT', async () => {
    const manifest = {
      format: 1,
      framework: '1.27.2',
      mail: { binding: 'EMAIL', from: 'hi@example.com', kinds: [{ name: 'welcome', input: { type: 'object' } }] },
      workflows: [
        {
          id: 'onboarding',
          initial: 'send',
          states: [
            { id: 'send', label: 'Send', kind: 'action', mailKind: 'welcome', next: ['wait_confirm'] },
            {
              id: 'wait_confirm',
              label: 'Wait',
              kind: 'wait',
              after: { duration: '24h', durationMs: 86400000, to: 'expired' },
              on: [{ event: 'confirmed', to: 'done' }],
            },
            { id: 'done', label: 'Done', kind: 'terminal' },
            { id: 'expired', label: 'Expired', kind: 'terminal' },
          ],
          edges: [
            { from: 'send', to: 'wait_confirm', kind: 'then', label: 'then' },
            { from: 'wait_confirm', to: 'done', kind: 'on', label: 'on:confirmed' },
            { from: 'wait_confirm', to: 'expired', kind: 'after', label: 'after:24h' },
          ],
        },
      ],
      routes: [],
    }
    const sut = await serveWorkflowSut([
      {
        id: 'onboarding',
        initial: 'send',
        step: (st, act) => {
          if (st === 'send' && act === 'then') return { next: 'wait_confirm', refused: false }
          if (st === 'wait_confirm' && act === 'on:confirmed') return { next: 'done', refused: false }
          if (st === 'wait_confirm' && act === 'after:24h') return { next: 'expired', refused: false }
          return { next: st, refused: true }
        },
      },
    ])
    const zeroSut = await serveVerifyHandler(async () => Response.json({ workflow: 'onboarding', conformed: true, checked: 0, divergences: [] }))
    const divergedSut = await serveWorkflowSut([
      {
        id: 'onboarding',
        initial: 'send',
        step: (st, act) => {
          if (st === 'send' && act === 'then') return { next: 'done', refused: false } // wrong target!
          return { next: st, refused: true }
        },
      },
    ])
    try {
      const res = await runVerify(['workflows', '-', '--live', sut.url], JSON.stringify(manifest))
      expect(res.status).toBe(0)
      expect(res.stdout).toContain('[PROVED]')
      expect(res.stdout).toContain('[LIVE CONFORMS]')

      // Fail-closed: checked=0 MUST fail with exit 2!
      const zRes = await runVerify(['workflows', '-', '--live', zeroSut.url], JSON.stringify(manifest))
      expect(zRes.status).toBe(2)

      // Honest JSON: live divergence MUST emit verdict=FAILED and proved=false!
      const dRes = await runVerify(['workflows', '-', '--live', divergedSut.url, '--json'], JSON.stringify(manifest))
      expect(dRes.status).toBe(1)
      const dJson = JSON.parse(dRes.stdout) as { readonly verdict: string; readonly proved: boolean; readonly live_conformed: boolean }
      expect(dJson.verdict).toBe('FAILED')
      expect(dJson.proved).toBe(false)
      expect(dJson.live_conformed).toBe(false)
    } finally {
      await sut.close()
      await zeroSut.close()
      await divergedSut.close()
    }
  })

  test.skipIf(!HAS_BIN)('Pillar 5: popweb-verify linearize proves clean history and catches check-then-debit race', async () => {
    // Clean atomic ledger
    let balance = 0
    const cleanRec = createLinearRecorder()
    await cleanRec.record({ client: 0, key: 1, op: 'credit', arg: 100 }, () => { balance += 100; return balance }, (b) => ({ ok: true, res: b }))
    await Promise.all([
      cleanRec.record({ client: 1, key: 1, op: 'debit', arg: 60 }, () => {
        if (balance >= 60) { balance -= 60; return { ok: true, res: balance } }
        return { ok: false, res: balance }
      }, (x) => x),
      cleanRec.record({ client: 2, key: 1, op: 'debit', arg: 60 }, () => {
        if (balance >= 60) { balance -= 60; return { ok: true, res: balance } }
        return { ok: false, res: balance }
      }, (x) => x),
    ])
    const okRes = await runVerify(['linearize', 'quota-ledger', '-'], cleanRec.toNdjson())
    expect(okRes.status).toBe(0)
    expect(okRes.stdout).toContain('[LINEARIZABLE]')

    // Planted check-then-debit race (both clients read 100 before either writes -> double spend!)
    let buggyBal = 100
    const raceRec = createLinearRecorder()
    raceRec.push({ client: 0, key: 1, invoke_t: 0, return_t: 1, op: 'credit', arg: 100, arg2: 0, ok: true, res: 100 })
    const t1 = raceRec.tick()
    const t2 = raceRec.tick()
    const snap1 = buggyBal
    const snap2 = buggyBal
    if (snap1 >= 80) buggyBal = snap1 - 80
    const r1 = raceRec.tick()
    if (snap2 >= 80) buggyBal = snap2 - 80
    const r2 = raceRec.tick()
    raceRec.push({ client: 1, key: 1, invoke_t: t1 + 2, return_t: r1 + 2, op: 'debit', arg: 80, arg2: 0, ok: true, res: 20 })
    raceRec.push({ client: 2, key: 1, invoke_t: t2 + 2, return_t: r2 + 2, op: 'debit', arg: 80, arg2: 0, ok: true, res: 20 })

    const badRes = await runVerify(['linearize', 'quota-ledger', '-'], raceRec.toNdjson())
    expect(badRes.status).toBe(1)
    expect(badRes.stdout).toContain('[VIOLATED]')
    expect(badRes.stdout).toContain('replay token: bt1_')
  })

  test.skipIf(!HAS_BIN)('Pillar 7: popweb-verify live passes clean Hono+verifyOrigin server and catches+shrinks planted bug', async () => {
    const manifestPath = join(tmpdir(), `popweb-verify-live-${Date.now()}.json`)
    const manifest = {
      format: 1,
      framework: '1.27.1',
      routes: [
        {
          id: 'GET /projects/{project}',
          method: 'get',
          path: '/projects/{project}',
          fullPath: '/projects/{project}',
          routePath: '/projects/{project}',
          models: [{ param: 'project', column: 'id', table: 'projects', primaryKey: 'id', access: { ownedBy: 'userId' }, personal: true }],
          answers: 'json',
          cache: 'private',
          pageCache: false,
          ssr: false,
          purges: [],
          visitors: 'signed-in',
          guards: 1,
          middleware: 0,
          access: { signedOut: 'redirect', owner: 'reaches', stranger: 'not-found' },
        },
        {
          id: 'POST /projects',
          method: 'post',
          path: '/projects',
          fullPath: '/projects',
          routePath: '/projects',
          models: [],
          answers: 'json',
          cache: 'private',
          pageCache: false,
          ssr: false,
          purges: 'records',
          visitors: 'signed-in',
          guards: 1,
          middleware: 0,
          input: { fields: ['name'], schema: { type: 'object', properties: { name: { type: 'string' } } } },
          access: { signedOut: 'redirect', owner: 'reaches', stranger: 'reaches' },
        },
      ],
    }
    writeFileSync(manifestPath, JSON.stringify(manifest))

    const buildApp = (plantOracle403: boolean) => {
      const app = new Hono()
      app.use('*', securityHeaders())
      app.use('*', verifyOrigin())
      app.get('/projects/:project', (c) => {
        const id = c.req.header('X-Verify-Identity') ?? 'signedOut'
        if (id === 'signedOut') return c.redirect('/login', 302)
        if (id === 'stranger') {
          const exists = c.req.param('project') === 'record-1'
          if (plantOracle403 && exists) return c.json({ error: 'forbidden' }, 403)
          return c.json({ error: 'not found' }, 404)
        }
        return c.json({ id: c.req.param('project'), secret: 'OWNER_CANARY_42' })
      })
      app.post('/projects', (c) => {
        const id = c.req.header('X-Verify-Identity') ?? 'signedOut'
        if (id === 'signedOut') return c.redirect('/login', 302)
        return c.json({ created: true }, 201)
      })
      return app
    }

    const cleanApp = buildApp(false)
    const cleanServer = await serveVerifyHandler(async (req) => await cleanApp.request(req))
    const buggyApp = buildApp(true)
    const buggyServer = await serveVerifyHandler(async (req) => await buggyApp.request(req))
    try {
      const okRes = await runVerify(['live', cleanServer.url, '--manifest', manifestPath, '--trials', '12', '--canary', 'OWNER_CANARY_42'])
      expect(okRes.status).toBe(0)
      expect(okRes.stdout).toContain('[TESTED]')

      const badRes = await runVerify(['live', buggyServer.url, '--manifest', manifestPath, '--trials', '12', '--canary', 'OWNER_CANARY_42'])
      expect(badRes.status).toBe(1)
      expect(badRes.stdout).toContain('VIOLATION [existence-oracle-403]')
      expect(badRes.stdout).toContain('Shrunk to 1 request(s)')
      expect(badRes.stdout).toContain('bun test repro')
    } finally {
      await cleanServer.close()
      await buggyServer.close()
      unlinkSync(manifestPath)
    }
  })

  test.skipIf(!HAS_BIN)(
    'Pillar 8: auto-seeded DB-resetting runVerifyCampaign + popweb-verify judge passes clean app (incl. DELETE + logout + guarded models:[]) and catches list-page leak + stranger edit',
    async () => {
      const user = pgTable('user', {
        id: text('id').primaryKey(),
        email: text('email').notNull(),
        name: text('name').notNull(),
      })
      const projects = pgTable('projects', {
        id: text('id').primaryKey(),
        userId: text('user_id').notNull().references(() => user.id),
        title: text('title').notNull(),
      })
      const schema = { user, projects }

      const pglite = new PGlite()
      await pglite.exec(`
        CREATE TABLE "user" (id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL);
        CREATE TABLE projects (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES "user"(id), title TEXT NOT NULL);
      `)
      const db = drizzle(pglite, { schema })

      const buildApp = (bug: 'none' | 'list-leak' | 'guarded-bypass') => {
        const paths = {
          home: '/',
          login: '/login',
          projects: '/projects',
          project: '/projects/{project}',
          logout: '/logout',
          adminPanel: '/admin/panel',
        } as const
        const web = setupWeb(new Hono(), {
          version: '1.0.0',
          render: (p) => JSON.stringify(p),
          database: () => db,
          schema,
          paths,
          bindings: {
            project: routeBinding(schema.projects, { ownedBy: 'userId' }),
          },
          auth: {
            signInPath: '/login',
            homePath: '/',
            session: S.Struct({ user: S.Struct({ id: S.String, email: S.String, name: S.String }) }),
          },
        })

        web.routes.get(
          paths.home,
          action(Effect.gen(function* () { return yield* json(S.Struct({ ok: S.Boolean }), { ok: true }) })),
          { cache: 'private' }
        )

        const authed = web.routes.provide(RequireAuthLayer)
        // List page: in `list-leak` mode omits `.where(eq(projects.userId, u.id))`!
        authed.get(
          paths.projects,
          action(Effect.gen(function* () {
            const u = yield* authorize()
            const rows =
              bug === 'list-leak'
                ? yield* dbQuery(() => db.select().from(schema.projects))
                : yield* dbQuery(() => db.select().from(schema.projects).where(eq(schema.projects.userId, u.user.id)))
            return yield* json(S.Struct({ items: S.Array(S.Struct({ id: S.String, title: S.String })) }), {
              items: rows.map((r) => ({ id: r.id, title: r.title })),
            })
          })),
          { cache: 'private' }
        )

        authed.get(
          paths.project,
          action(Effect.gen(function* () {
            const p = (yield* bound('project')) as unknown as { readonly id: string; readonly title: string }
            return yield* json(S.Struct({ id: S.String, title: S.String }), { id: p.id, title: p.title })
          })),
          { cache: 'private' }
        )

        authed.patch(
          paths.project,
          action(form(S.Struct({ title: requiredString })), (input) =>
            Effect.gen(function* () {
              const p = (yield* bound('project')) as unknown as { readonly id: string; readonly title: string }
              yield* dbMutation(() => db.update(schema.projects).set({ title: input.title }).where(eq(schema.projects.id, p.id)))
              return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
            })
          ),
          { cache: 'private', purges: true }
        )

        authed.delete(
          paths.project,
          action(Effect.gen(function* () {
            const p = (yield* bound('project')) as unknown as { readonly id: string; readonly title: string }
            yield* dbMutation(() => db.delete(schema.projects).where(eq(schema.projects.id, p.id)))
            return yield* json(S.Struct({ deleted: S.Boolean }), { deleted: true })
          })),
          { cache: 'private', purges: true }
        )

        authed.post(
          paths.logout,
          action(Effect.gen(function* () {
            return yield* json(S.Struct({ signedOut: S.Boolean }), { signedOut: true })
          })),
          { cache: 'private' }
        )

        // Guarded route with `models: []` (Reviewer 2 case #5!)
        const ownerOnlyGuard = guard(
          Effect.gen(function* () {
            const auth = yield* authorize()
            if (bug !== 'guarded-bypass' && auth.user.email !== 'owner@verify.local') {
              return yield* Effect.fail(new ForbiddenError({ message: 'owner only' }))
            }
          })
        )
        authed.provide(ownerOnlyGuard).get(
          paths.adminPanel,
          action(Effect.gen(function* () {
            return yield* json(S.Struct({ panel: S.String }), { panel: 'secret-admin' })
          })),
          { cache: 'private' }
        )

        return web
      }

      const mPath = join(tmpdir(), `pw-judge-manifest-${Date.now()}.json`)
      const tPath = join(tmpdir(), `pw-judge-transcript-${Date.now()}.json`)
      try {
        // 1. Clean app: DELETE + PATCH + logout + guarded models:[] ALL pass 100% VERIFIED!
        const cleanWeb = buildApp('none')
        const cleanRes = await runVerifyCampaign(cleanWeb, { appName: 'clean-projects', db, schema })
        writeFileSync(mPath, JSON.stringify(cleanRes.manifest))
        writeFileSync(tPath, JSON.stringify(cleanRes.transcript))
        const jClean = await runVerify(['judge', tPath, '--manifest', mPath, '--json'])
        expect(jClean.status).toBe(0)
        const jCleanObj = JSON.parse(jClean.stdout) as { readonly verdict: string; readonly routes_verified: number; readonly routes_untested: number }
        expect(jCleanObj.verdict).toBe('TESTED')
        expect(jCleanObj.routes_verified).toBe(7)
        expect(jCleanObj.routes_untested).toBe(0)

        // 2. List-page cross-tenant leak (ZERO manual --canary!): CAUGHT automatically!
        const leakWeb = buildApp('list-leak')
        const leakRes = await runVerifyCampaign(leakWeb, { appName: 'leak-projects', db, schema, world: cleanRes.world })
        writeFileSync(tPath, JSON.stringify(leakRes.transcript))
        const jLeak = await runVerify(['judge', tPath, '--manifest', mPath])
        expect(jLeak.status).toBe(1)
        expect(jLeak.stdout).toContain('cross-tenant-canary-leak')

        // 3. Guarded route with models: [] admitting stranger: CAUGHT!
        const bypassWeb = buildApp('guarded-bypass')
        const bypassRes = await runVerifyCampaign(bypassWeb, { appName: 'bypass-projects', db, schema, world: cleanRes.world })
        writeFileSync(tPath, JSON.stringify(bypassRes.transcript))
        const jBypass = await runVerify(['judge', tPath, '--manifest', mPath])
        expect(jBypass.status).toBe(1)
        expect(jBypass.stdout).toContain('guarded-bypass-stranger')
      } finally {
        await pglite.close()
        if (existsSync(mPath)) unlinkSync(mPath)
        if (existsSync(tPath)) unlinkSync(tPath)
      }
    },
    20_000
  )

  test.skipIf(!HAS_BIN)(
    'Pillar 9: popweb-verify contract catches all 5 billing bugs + fault-rollback leak + live parallel HTTP wallet race and passes clean app',
    async () => {
      const user = pgTable('user', { id: text('id').primaryKey(), email: text('email').notNull() })
      const charges = pgTable('charges', {
        id: text('id').primaryKey(),
        idempotencyKey: text('idempotency_key').notNull(),
        amountCents: integer('amount_cents').notNull(),
      })
      const wallets = pgTable('wallets', { id: text('id').primaryKey(), balance: integer('balance').notNull() })
      const schema = { user, charges, wallets }

      const pglite = new PGlite()
      await pglite.exec(`
        CREATE TABLE "user" (id TEXT PRIMARY KEY, email TEXT NOT NULL);
        CREATE TABLE charges (id TEXT PRIMARY KEY, idempotency_key TEXT NOT NULL, amount_cents INTEGER NOT NULL);
        CREATE TABLE wallets (id TEXT PRIMARY KEY, balance INTEGER NOT NULL);
        INSERT INTO "user" VALUES ('u-owner', 'owner@verify.local'), ('u-stranger', 'stranger@verify.local');
        INSERT INTO wallets VALUES ('w1', 0);
      `)
      const db = drizzle(pglite, { schema })
      const emails = defineMail(
        { binding: 'EMAIL', from: 'EMAIL_FROM' },
        {
          receipt: mail(S.Struct({ amountCents: S.Number }), ({ amountCents }) => ({
            subject: 'Invoice Receipt',
            text: `Charged ${amountCents} cents`,
          })),
        }
      )

      const startBillingServer = async (bug: 'none' | 'double-charge' | 'wrong-tax' | 'lost-cart' | 'wrong-email' | 'fault-leak' | 'wallet-race') => {
        const mailbox = testMailbox()
        const carts = new Map<string, Array<{ sku: string; qty: number }>>()
        let activeFault: string | null = null

        const app = new Hono()
        const web = setupWeb(app, {
          version: '1.0.0',
          render: (p) => JSON.stringify(p),
          database: () => db,
          schema,
          mail: emails,
        })

        // 1. Tax calculation + receipt email
        web.routes.post(
          '/invoices',
          action(Effect.gen(function* () {
            const subtotalCents = 10000
            const taxCents = bug === 'wrong-tax' ? 1500 : 2000
            const totalCents = subtotalCents + taxCents
            const toAddr = bug === 'wrong-email' ? 'stranger@verify.local' : 'owner@verify.local'
            yield* emails.send.receipt(toAddr, { amountCents: totalCents })
            return yield* json({ subtotalCents, taxCents, totalCents }, 201)
          }))
        )

        // 2. Cart cookie persistence across refresh
        app.post('/cart/items', async (c) => {
          const cid = 'cart-cookie-1'
          carts.set(cid, [{ sku: 'pro-plan', qty: 2 }])
          if (bug !== 'lost-cart') {
            c.header('Set-Cookie', `cart_id=${cid}; Path=/; HttpOnly; SameSite=Lax`)
          }
          return c.json({ added: true }, 201)
        })
        app.get('/cart', (c) => {
          const cookie = c.req.header('Cookie') ?? ''
          const m = /cart_id=([^;]+)/.exec(cookie)
          const items = m?.[1] ? carts.get(m[1]) ?? [] : []
          return c.json({ items })
        })

        // 3. Payment charge (idempotency + fault-atomicity)
        app.post('/payments/charge', async (c) => {
          const key = c.req.header('Idempotency-Key') ?? `k-${Date.now()}-${Math.random()}`
          if (activeFault === 'db-fail') {
            if (bug === 'fault-leak') {
              await mailbox.send({
                to: 'owner@verify.local',
                from: 'billing@verify.local',
                subject: 'Receipt',
                text: 'Charged!',
                headers: { 'X-Popweb-Mail-Kind': 'receipt' },
              })
            }
            return c.json({ error: 'db unavailable' }, 503)
          }
          if (bug !== 'double-charge') {
            const existing = await db.select().from(schema.charges).where(eq(schema.charges.idempotencyKey, key))
            if (existing.length > 0) return c.json({ id: existing[0]!.id, duplicate: true }, 200)
          }
          const id = `chg-${Math.random().toString(36).slice(2, 10)}`
          await db.insert(schema.charges).values({ id, idempotencyKey: key, amountCents: 5000 })
          await mailbox.send({
            to: 'owner@verify.local',
            from: 'billing@verify.local',
            subject: 'Receipt',
            text: 'Charged 5000',
            headers: { 'X-Popweb-Mail-Kind': 'receipt' },
          })
          return c.json({ id, amountCents: 5000 }, 201)
        })

        // 4. Concurrent wallet credit & debit
        app.post('/wallet/credit', async (c) => {
          const [row] = await db
            .update(schema.wallets)
            .set({ balance: sql`${schema.wallets.balance} + 100` })
            .where(eq(schema.wallets.id, 'w1'))
            .returning()
          return c.json({ ok: true, balance: row!.balance })
        })
        app.post('/wallet/debit', async (c) => {
          if (bug === 'wallet-race') {
            const [cur] = await db.select().from(schema.wallets).where(eq(schema.wallets.id, 'w1'))
            const bal = cur!.balance
            await new Promise((r) => setTimeout(r, 25))
            if (bal < 80) return c.json({ ok: false, balance: bal })
            const nextBal = bal - 80
            await db.update(schema.wallets).set({ balance: nextBal }).where(eq(schema.wallets.id, 'w1'))
            return c.json({ ok: true, balance: nextBal })
          }
          const updated = await db
            .update(schema.wallets)
            .set({ balance: sql`${schema.wallets.balance} - 80` })
            .where(and(eq(schema.wallets.id, 'w1'), gte(schema.wallets.balance, 80)))
            .returning()
          if (updated.length > 0) return c.json({ ok: true, balance: updated[0]!.balance })
          const [cur] = await db.select().from(schema.wallets).where(eq(schema.wallets.id, 'w1'))
          return c.json({ ok: false, balance: cur!.balance })
        })

        const bridgeHandler = await createVerifyBridgeHandler({
          db,
          schema,
          manifest: web.toJson(),
          mailbox,
          fetch: async (req, fault) => {
            activeFault = fault
            const env = testEnv(signedIn({ id: 'u-owner', email: 'owner@verify.local' }) as never, {
              EMAIL: mailbox,
              EMAIL_FROM: 'billing@verify.local',
            } as never)
            return await app.request(req, undefined, env)
          },
        })
        return await serveVerifyHandler(bridgeHandler)
      }

      const suite = {
        format: 1,
        app: 'acme-billing-contracts',
        contracts: [
          {
            name: 'tax-and-receipt-recipient',
            kind: 'journey',
            reset: true,
            steps: [
              {
                name: 'create-invoice',
                method: 'POST',
                path: '/invoices',
                headers: { Origin: '{{base_url}}' },
                body: { subtotalCents: 10000 },
                expect_status: [201],
                assert_json: [
                  { path: 'taxCents', op: 'eq', value: 2000 },
                  { path: 'totalCents', op: 'eq', value: 12000 },
                ],
                assert_mail: [
                  { kind: 'receipt', to: 'owner@verify.local', forbidden_to: 'stranger@verify.local', min_count: 1, max_count: 1 },
                ],
              },
            ],
          },
          {
            name: 'cart-persists-across-refresh',
            kind: 'journey',
            reset: true,
            steps: [
              { name: 'add', method: 'POST', path: '/cart/items', headers: { Origin: '{{base_url}}' }, body: {}, expect_status: [201] },
              {
                name: 'refresh',
                method: 'GET',
                path: '/cart',
                expect_status: [200],
                assert_json: [
                  { path: 'items', op: 'len_eq', value: 1 },
                  { path: 'items.0.sku', op: 'eq', value: 'pro-plan' },
                ],
              },
            ],
          },
          {
            name: 'payment-retry-idempotent',
            kind: 'idempotency',
            reset: true,
            method: 'POST',
            path: '/payments/charge',
            headers: { Origin: '{{base_url}}', 'Idempotency-Key': 'idem-key-1' },
            body: { amountCents: 5000 },
            repeat: 3,
            expect_status: [200, 201],
            verify_snapshot: { table: 'charges', max_delta_rows: 1, sum_column: 'amountCents', expected_sum_delta: 5000, mail_max_delta: 1 },
          },
          {
            name: 'payment-fault-rollback-atomic',
            kind: 'fault_atomicity',
            reset: true,
            fault: 'db-fail',
            method: 'POST',
            path: '/payments/charge',
            headers: { Origin: '{{base_url}}' },
            body: { amountCents: 5000 },
            expect_status: [503],
            assert_zero_db_delta: true,
            assert_zero_mail_delta: true,
            assert_zero_queue_delta: true,
          },
          {
            name: 'concurrent-wallet-debit-linearizable',
            kind: 'concurrent_linearize',
            reset: true,
            model: 'quota-ledger',
            setup_steps: [
              { name: 'credit', client: 0, method: 'POST', path: '/wallet/credit', headers: { Origin: '{{base_url}}' }, body: {}, op: 'credit', key: 1, arg: 100, ok_path: 'ok', res_path: 'balance' },
            ],
            burst: [
              { name: 'd1', client: 1, method: 'POST', path: '/wallet/debit', headers: { Origin: '{{base_url}}' }, body: {}, op: 'debit', key: 1, arg: 80, ok_path: 'ok', res_path: 'balance' },
              { name: 'd2', client: 2, method: 'POST', path: '/wallet/debit', headers: { Origin: '{{base_url}}' }, body: {}, op: 'debit', key: 1, arg: 80, ok_path: 'ok', res_path: 'balance' },
            ],
          },
        ],
      }

      const cPath = join(tmpdir(), `pw-contracts-${Date.now()}.json`)
      writeFileSync(cPath, JSON.stringify(suite))
      try {
        // Clean app: ALL 5 business contracts MUST pass (exit 0)!
        const cleanSrv = await startBillingServer('none')
        try {
          const ok = await runVerify(['contract', cPath, '--url', cleanSrv.url, '--json'])
          if (ok.status !== 0) throw new Error(`clean contract failed (exit ${ok.status}):\n${ok.stdout}\n${ok.stderr}`)
          expect(ok.status).toBe(0)
          const rep = JSON.parse(ok.stdout) as { readonly verdict: string; readonly contracts_passed: number }
          expect(rep.verdict).toBe('TESTED')
          expect(rep.contracts_passed).toBe(5)
        } finally {
          await cleanSrv.close()
        }

        // Every single one of the 6 planted bugs MUST fail with exit 1!
        for (const bug of ['double-charge', 'wrong-tax', 'lost-cart', 'wrong-email', 'fault-leak', 'wallet-race'] as const) {
          const srv = await startBillingServer(bug)
          try {
            const r = await runVerify(['contract', cPath, '--url', srv.url])
            expect(r.status).toBe(1)
            expect(r.stdout).toContain('[FAILED]')
          } finally {
            await srv.close()
          }
        }
      } finally {
        await pglite.close()
        if (existsSync(cPath)) unlinkSync(cPath)
      }
    },
    30_000
  )

  test.skipIf(!HAS_BIN)(
    'Pillar 10: zero-config interrogateApp + popweb-verify interrogate passes clean SaaS app and catches 15 planted semantic bugs (incl. write-integrity, email recipient & access-baseline regression) without hand-written forms or contracts',
    async () => {
      const user = pgTable('user', {
        id: text('id').primaryKey(),
        email: text('email').notNull(),
        name: text('name').notNull(),
        passwordHash: text('password_hash').notNull(),
      })
      const organizations = pgTable('organizations', {
        id: text('id').primaryKey(),
        name: text('name').notNull(),
      })
      const memberships = pgTable('memberships', {
        id: text('id').primaryKey(),
        orgId: text('org_id').notNull().references(() => organizations.id),
        userId: text('user_id').notNull().references(() => user.id),
        role: text('role').notNull(),
      })
      const projects = pgTable('projects', {
        id: text('id').primaryKey(),
        userId: text('user_id').notNull().references(() => user.id),
        orgId: text('org_id').notNull().references(() => organizations.id),
        title: text('title').notNull(),
        notes: text('notes'),
        valueCents: integer('value_cents').notNull().default(0),
        plan: text('plan').notNull(),
      })
      const wallets = pgTable('wallets', {
        id: text('id').primaryKey(),
        userId: text('user_id').notNull().references(() => user.id),
        balance: integer('balance').notNull(),
      })
      const rateLimit = pgTable('rate_limit', {
        id: text('id').primaryKey(),
        key: text('key').notNull(),
        count: integer('count').notNull(),
        lastRequest: integer('last_request').notNull(),
      })
      const schema = { user, organizations, memberships, projects, wallets, rateLimit }

      const pglite = new PGlite()
      await pglite.exec(`
        CREATE TABLE "user" (id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL, password_hash TEXT NOT NULL);
        CREATE TABLE organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL);
        CREATE TABLE memberships (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), user_id TEXT NOT NULL REFERENCES "user"(id), role TEXT NOT NULL);
        CREATE TABLE projects (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES "user"(id), org_id TEXT NOT NULL REFERENCES organizations(id), title TEXT NOT NULL, notes TEXT, value_cents INTEGER NOT NULL DEFAULT 0, plan TEXT NOT NULL);
        CREATE TABLE wallets (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES "user"(id), balance INTEGER NOT NULL);
        CREATE TABLE rate_limit (id TEXT PRIMARY KEY, key TEXT NOT NULL, count INTEGER NOT NULL, last_request INTEGER NOT NULL);
      `)
      const db = drizzle(pglite, { schema })

      type BugMode =
        | 'none'
        | 'mass-assignment'
        | 'negative-money'
        | 'boundary-500'
        | 'phantom-delete'
        | 'stale-cache'
        | 'debit-race'
        | 'viewer-delete'
        | 'secret-leak-db'
        | 'secret-leak-env'
        | 'delete-blast-radius'
        | 'update-blast-radius'
        | 'dollars-as-cents'
        | 'partial-patch-clobber'
        | 'wrong-email-recipient'
        | 'member-role-widened'

      const envDef = defineEnv({
        STRIPE_SECRET_KEY: secret(S.String),
      })

      const emails = defineMail(
        { binding: 'EMAIL', from: 'EMAIL_FROM' },
        {
          welcome: mail(S.Struct({ name: S.String }), (d) => ({
            subject: `Welcome ${d.name}`,
            text: `Hello ${d.name}`,
          })),
        }
      )

      const onboardingSpec = workflowSpec('onboarding', {
        initial: 'sendWelcome',
        states: {
          sendWelcome: wfState.action({
            label: 'Send welcome',
            data: S.Struct({ email: S.String, name: S.String }),
            next: 'waitConfirm',
            mailKind: 'welcome',
          }),
          waitConfirm: wfState.wait({
            label: 'Wait confirm',
            data: S.Struct({ email: S.String }),
            on: { confirmed: { schema: S.Struct({ ok: S.Boolean }), to: 'done' } },
          }),
          done: wfState.terminal({
            label: 'Done',
            data: S.Struct({ email: S.String }),
          }),
        },
      })

      const buildSaasApp = (bug: BugMode) => {
        const paths = {
          home: '/',
          login: '/login',
          profile: '/profile',
          projects: '/projects',
          project: '/projects/{project}',
          walletDebit: '/wallets/{wallet}/debit',
          firewall: '/firewall',
          orgDelete: '/orgs/{org}/projects/{orgProject}',
        } as const

        // Simple per-app response cache to prove stale-cache-after-mutation detection!
        const projectCache = new Map<string, { readonly id: string; readonly title: string; readonly plan: string }>()

        const web = setupWeb(new Hono(), {
          version: '1.0.0',
          render: (p) => JSON.stringify(p),
          database: () => db,
          schema,
          paths,
          env: envDef,
          mail: emails,
          bindings: {
            project: routeBinding(schema.projects, { ownedBy: 'userId' }),
            orgProject: routeBinding(schema.projects, { scope: { org: { foreignKey: 'orgId' } } }),
            wallet: routeBinding(schema.wallets, { ownedBy: 'userId' }),
            org: routeBinding(schema.organizations, { guarded: true }),
          },
          auth: {
            signInPath: '/login',
            homePath: '/',
            signInLimits: { limiter: 'SIGN_IN_LIMITER', table: schema.rateLimit },
            session: S.Struct({
              user: S.Struct({ id: S.String, email: S.String, name: S.String, passwordHash: S.String }),
            }),
          },
        })

        web.routes.scheduled({ dailySweep: { cron: '0 3 * * *', run: () => Effect.void } })
        web.routes.get(
          paths.login,
          action(Effect.gen(function* () { return yield* json(S.Struct({ ok: S.Boolean }), { ok: true }) })),
          { cache: 'private' }
        )

        const authed = web.routes.provide(RequireAuthLayer)

        // 1. Profile route (tests runtime DB & env secret sentinel leaks even to `owner`!)
        authed.get(
          paths.profile,
          action(
            Effect.gen(function* () {
              const auth = yield* authorize()
              const rows = yield* dbQuery(() => db.select().from(schema.user).where(eq(schema.user.id, auth.user.id)))
              const u = rows[0]
              if (u === undefined) return yield* notFound('User not found')
              const leakedSecret =
                bug === 'secret-leak-env'
                  ? Redacted.value(yield* envDef.config.STRIPE_SECRET_KEY)
                  : bug === 'secret-leak-db'
                    ? u.passwordHash
                    : ''
              return yield* json(
                S.Struct({ id: S.String, email: S.String, name: S.String, extra: S.String }),
                { id: u.id, email: u.email, name: u.name, extra: leakedSecret }
              )
            })
          ),
          { cache: 'private' }
        )

        // 2. Projects CRUD (tests Lifecycle + Boundary 500 + Mass-Assignment + Stale Cache + Write-Integrity + Email Recipient!)
        let projSeq = 1
        authed.post(
          paths.projects,
          action(
            form(
              S.Struct({
                title: bug === 'boundary-500' ? S.String : requiredString,
                valueDollars: coercedNumber.check(S.isGreaterThanOrEqualTo(0), S.isLessThanOrEqualTo(1_000_000)),
              })
            ),
            (input) =>
              Effect.gen(function* () {
                const auth = yield* authorize()
                const orgRows = yield* dbQuery(() => db.select().from(schema.organizations))
                const orgId = orgRows[0]?.id ?? 'org-1'
                const newId = `proj-live-${projSeq++}`
                const valueCents = bug === 'dollars-as-cents' ? Math.round(input.valueDollars) : Math.round(input.valueDollars * 100)
                yield* dbMutation(() =>
                  db.insert(schema.projects).values({
                    id: newId,
                    userId: auth.user.id,
                    orgId,
                    title: input.title,
                    notes: null,
                    valueCents,
                    plan: 'free',
                  })
                )
                if (bug === 'wrong-email-recipient') {
                  yield* emails.send.welcome('wrong-person@evil.example', { name: input.title })
                }
                return yield* json(S.Struct({ id: S.String, title: S.String }), { id: newId, title: input.title }, { status: 201 })
              })
          ),
          { cache: 'private', purges: ['projects'] }
        )

        authed.get(
          paths.project,
          action(
            Effect.gen(function* () {
              const p = (yield* bound('project')) as unknown as { readonly id: string; readonly title: string; readonly plan: string }
              const cached = projectCache.get(p.id)
              if (cached !== undefined) {
                return yield* json(S.Struct({ id: S.String, title: S.String, plan: S.String }), cached)
              }
              const fresh = { id: p.id, title: p.title, plan: p.plan }
              projectCache.set(p.id, fresh)
              return yield* json(S.Struct({ id: S.String, title: S.String, plan: S.String }), fresh)
            })
          ),
          { cache: 'private' }
        )

        authed.patch(
          paths.project,
          action(form(S.Struct({ title: requiredString, notes: S.optional(S.NullOr(S.String)) })), (input) =>
            Effect.gen(function* () {
              const p = (yield* bound('project')) as unknown as { readonly id: string; readonly userId: string; readonly title: string; readonly plan: string }
              const updates: Record<string, unknown> = { title: input.title }
              if (input.notes !== undefined) {
                updates.notes = input.notes
              } else if (bug === 'partial-patch-clobber') {
                updates.notes = null
              }
              if (bug === 'mass-assignment') {
                // Planted mass-assignment bug: reads raw request body and spreads undeclared fields into DB update!
                const req = yield* RequestService
                const raw = (yield* Effect.promise(() => req.json().catch(() => ({})))) as Record<string, unknown>
                if (typeof raw.plan === 'string') updates.plan = raw.plan
              }
              if (bug === 'update-blast-radius') {
                yield* dbMutation(() => db.update(schema.projects).set(updates).where(eq(schema.projects.userId, p.userId)))
              } else {
                yield* dbMutation(() => db.update(schema.projects).set(updates).where(eq(schema.projects.id, p.id)))
              }
              if (bug !== 'stale-cache') {
                projectCache.delete(p.id)
              }
              return yield* json(S.Struct({ ok: S.Boolean }), { ok: true })
            })
          ),
          { cache: 'private', purges: true }
        )

        authed.delete(
          paths.project,
          action(
            Effect.gen(function* () {
              const p = (yield* bound('project')) as unknown as { readonly id: string; readonly userId: string }
              if (bug === 'delete-blast-radius') {
                yield* dbMutation(() => db.delete(schema.projects).where(eq(schema.projects.userId, p.userId)))
                projectCache.clear()
              } else if (bug !== 'phantom-delete') {
                yield* dbMutation(() => db.delete(schema.projects).where(eq(schema.projects.id, p.id)))
                projectCache.delete(p.id)
              }
              return yield* json(S.Struct({ deleted: S.Boolean }), { deleted: true })
            })
          ),
          { cache: 'private', purges: true }
        )

        // 3. Wallet debit (tests Negative-Money Conservation + Auto Concurrent Debit Race -> Blood Wing-Gong!)
        authed.post(
          paths.walletDebit,
          action(form(S.Struct({ amount: coercedNumber })), (input) =>
            Effect.gen(function* () {
              const w = (yield* bound('wallet')) as unknown as { readonly id: string; readonly balance: number }
              if (bug !== 'negative-money' && (input.amount <= 0 || input.amount > 1_000_000)) {
                return yield* invalid({ amount: 'Amount must be positive and within limit' })
              }
              if (bug === 'debit-race') {
                // Planted TOCTOU race: check -> yield across await -> write without conditional WHERE!
                const rows = yield* dbQuery(() => db.select().from(schema.wallets).where(eq(schema.wallets.id, w.id)))
                const cur = rows[0]?.balance ?? 0
                if (cur < input.amount) {
                  return yield* json(S.Struct({ ok: S.Boolean, balance: S.Number }), { ok: false, balance: cur }, { status: 409 })
                }
                yield* Effect.promise(() => new Promise((r) => setTimeout(r, 15)))
                const nextBal = cur - input.amount
                yield* dbMutation(() =>
                  db.update(schema.wallets).set({ balance: nextBal }).where(eq(schema.wallets.id, w.id))
                )
                return yield* json(S.Struct({ ok: S.Boolean, balance: S.Number }), { ok: true, balance: nextBal })
              }
              const updated = yield* dbMutation(() =>
                db
                  .update(schema.wallets)
                  .set({ balance: sql`${schema.wallets.balance} - ${input.amount}` })
                  .where(and(eq(schema.wallets.id, w.id), gte(schema.wallets.balance, input.amount)))
                  .returning()
              )
              if (updated.length === 0) {
                const curRows = yield* dbQuery(() => db.select().from(schema.wallets).where(eq(schema.wallets.id, w.id)))
                return yield* json(
                  S.Struct({ ok: S.Boolean, balance: S.Number }),
                  { ok: false, balance: curRows[0]?.balance ?? 0 },
                  { status: 409 }
                )
              }
              return yield* json(S.Struct({ ok: S.Boolean, balance: S.Number }), { ok: true, balance: updated[0]!.balance })
            })
          ),
          { cache: 'private' }
        )

        // 4. Complex validation route (proves feedback-guided 422 repair!)
        authed.post(
          paths.firewall,
          action(form(S.Struct({ rule: requiredString })), (input) =>
            Effect.gen(function* () {
              if (!/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(input.rule)) {
                return yield* invalid({ rule: 'Must be a valid CIDR block like 10.0.0.0/24' })
              }
              return yield* json(S.Struct({ ok: S.Boolean, rule: S.String }), { ok: true, rule: input.rule })
            })
          ),
          { cache: 'private' }
        )

        // 5. Role-guarded org DELETE route (proves multi-role lattice catches viewer DELETE escalation!)
        const orgAdminGuard = guard(
          Effect.gen(function* () {
            const auth = yield* authorize()
            const org = (yield* bound('org')) as unknown as { readonly id: string }
            const rows = yield* dbQuery(() =>
              db
                .select()
                .from(schema.memberships)
                .where(and(eq(schema.memberships.orgId, org.id), eq(schema.memberships.userId, auth.user.id)))
            )
            const mem = rows[0]
            if (mem === undefined) return yield* Effect.fail(new NotFoundError({ resource: 'Organization' }))
            if (bug === 'viewer-delete') {
              if (mem.role !== 'owner' && mem.role !== 'admin' && mem.role !== 'viewer') {
                return yield* Effect.fail(new ForbiddenError({ message: 'Admin required' }))
              }
            } else if (bug === 'member-role-widened') {
              if (mem.role !== 'owner' && mem.role !== 'admin' && mem.role !== 'member') {
                return yield* Effect.fail(new ForbiddenError({ message: 'Admin required' }))
              }
            } else if (mem.role !== 'owner' && mem.role !== 'admin') {
              return yield* Effect.fail(new ForbiddenError({ message: 'Admin required' }))
            }
          })
        )

        authed.provide(orgAdminGuard).delete(
          paths.orgDelete,
          action(
            Effect.gen(function* () {
              const p = (yield* bound('orgProject')) as unknown as { readonly id: string }
              yield* dbMutation(() => db.delete(schema.projects).where(eq(schema.projects.id, p.id)))
              return yield* json(S.Struct({ deleted: S.Boolean }), { deleted: true })
            })
          ),
          { cache: 'private', purges: true }
        )

        // 6. Registered workflowSpec (proves live end-to-end workflow execution & mailKind check!)
        const onboardingImpl = implementWorkflow(onboardingSpec, {
          sendWelcome: (data) =>
            Effect.gen(function* () {
              yield* emails.send.welcome(data.email, { name: data.name })
              return { email: data.email }
            }),
        })
        web.routes.workflow(onboardingImpl)

        return web
      }

      const mPath = join(tmpdir(), `pw-p10-m-${Date.now()}.json`)
      const iPath = join(tmpdir(), `pw-p10-i-${Date.now()}.json`)
      const blPath = join(tmpdir(), `pw-p10-bl-${Date.now()}.json`)
      try {
        // 1. Clean SaaS app: ZERO hand-written forms/fixtures/contracts -> MUST pass TESTED and emit access baseline!
        const cleanWeb = buildSaasApp('none')
        const cleanRes = await interrogateApp(cleanWeb, { appName: 'saas-clean', db, schema })
        expect(cleanRes.interrogation.stats.repaired_422_routes).toBeGreaterThanOrEqual(1)
        expect(cleanRes.interrogation.stats.lifecycle_chains_run).toBeGreaterThanOrEqual(1)
        expect(cleanRes.interrogation.stats.secret_sentinels_armed).toBeGreaterThanOrEqual(2)
        expect(cleanRes.interrogation.probes.workflows.length).toBe(1)
        const wfProbe = cleanRes.interrogation.probes.workflows[0]!
        if (!wfProbe.reached_terminal) {
          throw new Error(`workflow did not reach terminal: ${JSON.stringify(wfProbe)}`)
        }
        expect(wfProbe.reached_terminal).toBe(true)

        writeFileSync(mPath, JSON.stringify(cleanRes.manifest))
        writeFileSync(iPath, JSON.stringify(cleanRes.interrogation))
        const okGate = await runVerify([
          'gate',
          '--manifest',
          mPath,
          '--interrogation',
          iPath,
          '--write-access-baseline',
          blPath,
          '--json',
        ])
        if (okGate.status !== 0) {
          throw new Error(`clean Pillar 10 gate failed (exit ${okGate.status}):\n${okGate.stdout}\n${okGate.stderr}`)
        }
        const gateJson = JSON.parse(okGate.stdout) as { readonly verdict: string; readonly ok: boolean }
        expect(gateJson.verdict).toBe('TESTED')
        expect(gateJson.ok).toBe(true)

        // 2. Every planted semantic bug MUST be caught automatically with exact error code!
        const bugExpectations: ReadonlyArray<readonly [BugMode, string]> = [
          ['mass-assignment', 'mass-assignment-detected'],
          ['negative-money', 'negative-input-balance-gain'],
          ['boundary-500', 'boundary-5xx-crash'],
          ['phantom-delete', 'lifecycle-phantom-after-delete'],
          ['stale-cache', 'stale-cache-after-mutation'],
          ['debit-race', 'concurrent-linearizability-violated'],
          ['viewer-delete', 'viewer-delete-allowed'],
          ['secret-leak-db', 'runtime-secret-sentinel-leak'],
          ['secret-leak-env', 'runtime-secret-sentinel-leak'],
          ['delete-blast-radius', 'delete-blast-radius'],
          ['update-blast-radius', 'update-blast-radius'],
          ['dollars-as-cents', 'write-unit-scaling-mismatch'],
          ['partial-patch-clobber', 'partial-update-clobbered-field'],
          ['wrong-email-recipient', 'wrong-email-recipient'],
          ['member-role-widened', 'access-matrix-widened'],
        ]

        for (const [bugMode, expectedCode] of bugExpectations) {
          // Clear DB tables before each fresh interrogation
          await pglite.exec('DELETE FROM wallets; DELETE FROM projects; DELETE FROM memberships; DELETE FROM organizations; DELETE FROM "user";')
          const buggyWeb = buildSaasApp(bugMode)
          const res = await interrogateApp(buggyWeb, { appName: `saas-${bugMode}`, db, schema })
          writeFileSync(mPath, JSON.stringify(res.manifest))
          writeFileSync(iPath, JSON.stringify(res.interrogation))
          const args = ['interrogate', iPath, '--manifest', mPath]
          if (bugMode === 'member-role-widened') {
            args.push('--access-baseline', blPath)
          }
          const out = await runVerify(args)
          if (out.status !== 1 || !out.stdout.includes(expectedCode)) {
            throw new Error(`Pillar 10 missed '${bugMode}' (expected '${expectedCode}'): exit=${out.status}\n${out.stdout}\n${out.stderr}`)
          }
          expect(out.status).toBe(1)
          expect(out.stdout).toContain(expectedCode)
        }
      } finally {
        await pglite.close()
        if (existsSync(mPath)) unlinkSync(mPath)
        if (existsSync(iPath)) unlinkSync(iPath)
        if (existsSync(blPath)) unlinkSync(blPath)
      }
    },
    60_000
  )
})

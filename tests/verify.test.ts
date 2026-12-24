import { describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { flashCookieTable } from '../src/flash.js'
import { pendingCacheTagsTable, pendingPurgesTable } from '../src/effect/response-cache.js'
import { transactionTable } from '../src/effect/database.js'
import { securityHeaders, verifyOrigin } from '../src/security.js'
import {
  createLinearRecorder,
  exportMachineTable,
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
})

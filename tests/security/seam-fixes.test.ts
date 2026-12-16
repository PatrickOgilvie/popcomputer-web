/* oxlint-disable effecttsgo/async-function -- Test assertions run Hono requests and git subprocesses. */
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect, Option, Schema as S } from 'effect'
import { Hono } from 'hono'
import { setupWeb } from '../../src/setup.js'
import { action } from '../../src/effect/action.js'
import { betterAuthHandler, betterAuthLogoutAction, betterAuthRedirect } from '../../src/effect/auth.js'
import { cookie } from '../../src/effect/cookies.js'
import { json } from '../../src/effect/responses.js'
import { debtCommand } from '../../src/fence/debt.js'
import { testClock, testEnv } from '../../src/testing.js'

const SECRET = { COOKIE_SECRET: 'test-cookie-secret-at-least-32-chars!!' }

async function signLegacy(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text))).toString('base64url')
}

describe('A1 & A2: signed cookie framing and path domain separation', () => {
  test('rejects expired signed cookie rewritten with URL-encoded ;expires= (both v1 and legacy)', async () => {
    const passCookie = cookie('pass', S.String, { maxAge: '1 hour', signed: { secret: 'COOKIE_SECRET' } })
    const time = await testClock(new Date('2026-03-01T09:00:00Z'))
    const app = new Hono()
    const { routes } = setupWeb(app, { version: '1', render: (page) => JSON.stringify(page) })
    routes
      .post('/pass', action(Effect.gen(function* () {
        yield* passCookie.set('alice')
        return yield* json({ ok: true })
      })))
      .get('/pass', action(Effect.gen(function* () {
        return yield* json({ pass: Option.getOrNull(yield* passCookie.read) })
      })))

    const bindings = testEnv(time.layer, SECRET)
    const set = await app.request('/pass', { method: 'POST' }, bindings)
    const pair = set.headers.getSetCookie().find((c) => c.startsWith('pass='))?.split(';')[0] ?? ''
    const [, value = '', expiry = '', sig = ''] = /^pass=(.*)\.(\d+)\.([^.]+)$/.exec(pair) ?? []
    expect(value).toBe('alice')

    await time.advance('2 hours')
    // Expired cookie normally rejected.
    expect((await (await app.request('/pass', { headers: { Cookie: pair } }, bindings)).json()).pass).toBeNull()
    // Rewritten with %3Bexpires%3D to skip dated branch.
    const forgedV1 = `pass=${value}%3Bexpires%3D${expiry}.${sig}`
    expect((await (await app.request('/pass', { headers: { Cookie: forgedV1 } }, bindings)).json()).pass).toBeNull()

    // Legacy HMAC over `pass=alice;expires=1600` rewritten as `pass=alice%3Bexpires%3D1600.<sig>` must also fail.
    const legacySig = await signLegacy(SECRET.COOKIE_SECRET, 'pass=alice;expires=1600')
    expect((await (await app.request('/pass', { headers: { Cookie: `pass=alice%3Bexpires%3D1600.${legacySig}` } }, bindings)).json()).pass).toBeNull()

    // A non-expiring legacy root-path cookie without `;` still reads for backwards compatibility.
    const legacyPlainSig = await signLegacy(SECRET.COOKIE_SECRET, 'pass=alice')
    expect((await (await app.request('/pass', { headers: { Cookie: `pass=alice.${legacyPlainSig}` } }, bindings)).json()).pass).toBe('alice')
  })

  test('rejects signed non-expiring cookie containing ;expires= from being stripped to dated form', async () => {
    const noteCookie = cookie('note', S.String, { signed: { secret: 'COOKIE_SECRET' } })
    const time = await testClock(new Date('2026-03-01T09:00:00Z'))
    const app = new Hono()
    const { routes } = setupWeb(app, { version: '1', render: (page) => JSON.stringify(page) })
    routes
      .post('/note', action(Effect.gen(function* () {
        yield* noteCookie.set('alice;expires=9999999999')
        return yield* json({ ok: true })
      })))
      .get('/note', action(Effect.gen(function* () {
        return yield* json({ note: Option.getOrNull(yield* noteCookie.read) })
      })))

    const bindings = testEnv(time.layer, SECRET)
    const set = await app.request('/note', { method: 'POST' }, bindings)
    const pair = set.headers.getSetCookie().find((c) => c.startsWith('note='))?.split(';')[0] ?? ''
    const decoded = decodeURIComponent(pair.slice('note='.length))
    const sig = decoded.slice(decoded.lastIndexOf('.') + 1)

    // Original round-trips intact.
    expect((await (await app.request('/note', { headers: { Cookie: pair } }, bindings)).json()).note).toBe('alice;expires=9999999999')
    // Rewritten to strip `;expires=9999999999` is rejected.
    expect((await (await app.request('/note', { headers: { Cookie: `note=alice.9999999999.${sig}` } }, bindings)).json()).note).toBeNull()
  })

  test('binds signed cookies to their resolved path (prevents cross-tenant/cross-path replay)', async () => {
    const tenantCookie = cookie('tok', S.String, { path: '/r/{tenant}/', signed: { secret: 'COOKIE_SECRET' } })
    const adminCookie = cookie('scope', S.String, { path: '/admin', signed: { secret: 'COOKIE_SECRET' } })
    const rootCookie = cookie('scope', S.String, { path: '/', signed: { secret: 'COOKIE_SECRET' } })
    const app = new Hono()
    const { routes } = setupWeb(app, { version: '1', render: (page) => JSON.stringify(page) })
    routes
      .post('/r/{tenant}/set', action(Effect.gen(function* () {
        yield* tenantCookie.set('secret-tok')
        return yield* json({ ok: true })
      })))
      .get('/r/{tenant}/get', action(Effect.gen(function* () {
        return yield* json({ tok: Option.getOrNull(yield* tenantCookie.read) })
      })))
      .get('/outside', action(Effect.gen(function* () {
        return yield* json({
          tok: Option.getOrNull(yield* tenantCookie.read),
          scope: Option.getOrNull(yield* adminCookie.read),
        })
      })))
      .post('/admin/set', action(Effect.gen(function* () {
        yield* adminCookie.set('admin-val')
        return yield* json({ ok: true })
      })))
      .get('/admin/get', action(Effect.gen(function* () {
        return yield* json({ scope: Option.getOrNull(yield* adminCookie.read) })
      })))
      .get('/root/get', action(Effect.gen(function* () {
        return yield* json({ scope: Option.getOrNull(yield* rootCookie.read) })
      })))

    const setTenant = await app.request('/r/acme/set', { method: 'POST' }, SECRET)
    const tenantPair = setTenant.headers.getSetCookie().find((c) => c.startsWith('tok='))?.split(';')[0] ?? ''
    expect((await (await app.request('/r/acme/get', { headers: { Cookie: tenantPair } }, SECRET)).json()).tok).toBe('secret-tok')
    expect((await (await app.request('/r/evil/get', { headers: { Cookie: tenantPair } }, SECRET)).json()).tok).toBeNull()
    expect((await (await app.request('/outside', { headers: { Cookie: tenantPair } }, SECRET)).json()).tok).toBeNull()

    const setAdmin = await app.request('/admin/set', { method: 'POST' }, SECRET)
    const adminPair = setAdmin.headers.getSetCookie().find((c) => c.startsWith('scope='))?.split(';')[0] ?? ''
    expect((await (await app.request('/admin/get', { headers: { Cookie: adminPair } }, SECRET)).json()).scope).toBe('admin-val')
    expect((await (await app.request('/root/get', { headers: { Cookie: adminPair } }, SECRET)).json()).scope).toBeNull()
    expect((await (await app.request('/outside', { headers: { Cookie: adminPair } }, SECRET)).json()).scope).toBeNull()
  })
})

describe('A3 & A4: Better Auth username sibling hook and redirect scheme checks', () => {
  function fakeAuth() {
    return {
      options: {
        basePath: '/api/auth',
        plugins: [
          {
            id: 'username',
            schema: {
              user: {
                fields: {
                  username: { type: 'string', input: true },
                  displayUsername: { type: 'string', input: true },
                },
              },
            },
          },
        ],
      },
      api: {
        signInEmail: { path: '/sign-in/email', options: { method: 'POST' } },
        signOut: { path: '/sign-out', options: { method: 'POST' } },
      },
      handler: async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    }
  }

  function authWeb() {
    const app = new Hono()
    const web = setupWeb(app, { version: '1', render: (p) => JSON.stringify(p), auth: { client: () => fakeAuth() } })
    return { app, routes: web.routes }
  }

  test('refuses displayUsername on /sign-up/email when username is not in settable (and vice versa)', async () => {
    const { app: app1, routes: r1 } = authWeb()
    r1.all('/api/auth/*', betterAuthHandler({ settable: ['displayUsername'] } as never))

    const res1 = await app1.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email: 'a@b.test', password: 'pw', displayUsername: 'admin' }),
    })
    expect(res1.status).toBe(400)

    const { app: app2, routes: r2 } = authWeb()
    r2.all('/api/auth/*', betterAuthHandler({ settable: ['username'] } as never))

    const res2 = await app2.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email: 'a@b.test', password: 'pw', username: 'admin' }),
    })
    expect(res2.status).toBe(400)

    const { app: app3, routes: r3 } = authWeb()
    r3.all('/api/auth/*', betterAuthHandler({ settable: ['username', 'displayUsername'] } as never))

    const res3 = await app3.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email: 'a@b.test', password: 'pw', displayUsername: 'admin' }),
    })
    expect(res3.status).toBe(200)
  })

  test('rejects javascript: and protocol-relative redirect targets in betterAuthRedirect and betterAuthLogoutAction', async () => {
    const { app, routes } = authWeb()
    const loginBody = { body: { email: 'a@b.test', password: 'pw' } } as never
    routes
      .post('/login-js', action(betterAuthRedirect('signInEmail' as never, loginBody, { redirectTo: 'javascript:alert(1)' }) as never) as never)
      .post('/login-proto', action(betterAuthRedirect('signInEmail' as never, loginBody, { redirectTo: '//evil.test/x' }) as never) as never)
      .post('/login-https', action(betterAuthRedirect('signInEmail' as never, loginBody, { redirectTo: 'https://accounts.google.com/o/oauth2' }) as never) as never)
      .post('/logout-js', betterAuthLogoutAction({ redirectTo: 'javascript:alert(1)' }))

    expect((await app.request('/login-js', { method: 'POST', headers: { Accept: 'application/json' } })).status).toBe(500)
    expect((await app.request('/login-proto', { method: 'POST', headers: { Accept: 'application/json' } })).status).toBe(500)
    expect((await app.request('/logout-js', { method: 'POST', headers: { Accept: 'application/json' } })).status).toBe(500)

    const ok = await app.request('/login-https', { method: 'POST' })
    expect(ok.status).toBe(303)
    expect(ok.headers.get('Location')).toBe('https://accounts.google.com/o/oauth2')
  })
})

describe('A6: routing and Origin edge cases', () => {
  test('A6a: malformed percent-encoding in route param does not crash pre-security with URIError', async () => {
    const app = new Hono()
    const { routes } = setupWeb(app, { version: '1', render: (p) => JSON.stringify(p) })
    routes.get('/projects/{project}', action(json({ ok: true })))

    const res = await app.request('/projects/%ZZ')
    expect(res.status).toBe(200)
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
  })

  test('A6b: HEAD on jsonApi GET route populates webCtx.jsonApi before route leading middleware', async () => {
    const app = new Hono()
    let sawJsonApi: boolean | undefined
    const { openWebContext } = await import('../../src/request-context.js')
    const { routes } = setupWeb(app, {
      version: '1',
      render: (p) => JSON.stringify(p),
      middleware: [async (c, next) => {
        if (c.req.path === '/api/items') {
          sawJsonApi = openWebContext(c).jsonApi
        }
        await next()
      }],
    })
    routes.jsonApi().get('/api/items', action(json({ items: [] })))

    const head = await app.request('/api/items', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(sawJsonApi).toBe(true)
  })

  test('A6c: empty Origin header falls back to Referer origin check', async () => {
    const app = new Hono()
    const { routes } = setupWeb(app, { version: '1', render: (p) => JSON.stringify(p) })
    routes.post('/submit', action(json({ ok: true })))

    const res = await app.request('https://app.example/submit', {
      method: 'POST',
      headers: { Origin: '', Referer: 'https://evil.example/attack', Accept: 'application/json' },
    })
    expect(res.status).toBe(403)
  })
})

describe('A7: popweb-fence debt --check --base <ref>', () => {
  test('rejects a committed commit that expands lint-debt.json ignore patterns relative to --base', () => {
    const dir = mkdtempSync(join(tmpdir(), 'popweb-debt-base-'))
    const git = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
      if (r.status !== 0) throw new Error(r.stderr || r.stdout)
      return r.stdout.trim()
    }
    git('init')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'Test')
    writeFileSync(join(dir, 'src.ts'), 'export const x = 1\n')
    writeFileSync(join(dir, 'lint-debt.json'), JSON.stringify({ count: 0, ignore: [], directives: [] }))
    git('add', '-A')
    git('commit', '-m', 'base')
    const baseSha = git('rev-parse', 'HEAD')

    // Attacker pushes a commit broadening `ignore` to hide a disable directive.
    writeFileSync(join(dir, 'src.ts'), '// oxlint-disable-next-line popcomputer-web/no-sql-interpolation -- sneak\nexport const x = 1\n')
    writeFileSync(join(dir, 'lint-debt.json'), JSON.stringify({ count: 0, ignore: ['src.ts'], directives: [] }))
    git('add', '-A')
    git('commit', '-m', 'sneak')

    // Without --base, HEAD === staged passes.
    const withoutBase = debtCommand(['--check'], dir)
    expect(withoutBase.exitCode, withoutBase.stderr).toBe(0)
    // With --base <baseSha>, raising ignore patterns is rejected!
    const checked = debtCommand(['--check', '--base', baseSha], dir)
    expect(checked.exitCode).toBe(1)
    expect(checked.stderr).toContain('raises the debt')
  })
})

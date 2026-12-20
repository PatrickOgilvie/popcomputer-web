/* oxlint-disable effecttsgo/async-function -- Test entrypoints and Hono/SDK fixtures retain native Promise contracts; inner Effect programs remain composable. */
/**
 * Sign-in limits: a Rate Limiting binding counts each client address and
 * account, and Better Auth's rateLimit table counts an account's failures,
 * cooling it down before its password is checked.
 */

import { describe, expect, spyOn, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { PGlite } from '@electric-sql/pglite'
import { betterAuth } from 'better-auth'
import { memoryAdapter } from 'better-auth/adapters/memory'
import { phoneNumber, username } from 'better-auth/plugins'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { drizzle as drizzlePostgres } from 'drizzle-orm/pglite'
import { bigint as mysqlBigint, int, mysqlTable, varchar } from 'drizzle-orm/mysql-core'
import { bigint, integer as pgInteger, pgTable, text as pgText } from 'drizzle-orm/pg-core'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { Cause, Effect, Exit, Schema as S } from 'effect'
import { Hono } from 'hono'
import { setupWeb } from '../../src/setup.js'
import { action } from '../../src/effect/action.js'
import { betterAuthCall, betterAuthHandler, betterAuthRedirect } from '../../src/auth.js'
import { json } from '../../src/effect/responses.js'
import { validateRequest } from '../../src/effect/validation.js'
import { currentPassword, email, requiredString } from '../../src/effect/schema.js'
import { accountOf, activeSignInLimits, addressRange, SignInLimits, sweepSignInFailures, withinSignInLimits } from '../../src/effect/sign-in-limits.js'
import { DatabaseService } from '../../src/effect/services.js'
import { dbTransaction, type TransactionSupport } from '../../src/effect/database.js'
import { EffectErrorObserverService } from '../../src/effect/error-observer.js'
import { testBrowser, testClock, testEnv, testRateLimiter, type TestRateLimiter } from '../../src/testing.js'
import type { WebDeclaration } from '../../src/effect/register.js'

const rateLimit = sqliteTable('rate_limit', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  lastRequest: integer('last_request').notNull(),
})

/** How the application configures what the limits read of Better Auth. */
interface AuthOptions {
  /** The username plugin's options, such as its usernameNormalization. */
  readonly username?: Parameters<typeof username>[0]
  /** Better Auth's own limits, off unless a test turns them on. */
  readonly rateLimit?: { readonly enabled?: boolean; readonly storage?: 'memory' | 'database'; readonly modelName?: string }
}

function createAuth(options: AuthOptions = {}) {
  return betterAuth({
    database: memoryAdapter({ user: [], session: [], account: [], verification: [], rateLimit: [] }),
    baseURL: 'http://localhost',
    secret: 'sign-in-limits-test-secret-with-enough-entropy-0123',
    emailAndPassword: { enabled: true },
    user: { deleteUser: { enabled: true } },
    rateLimit: options.rateLimit ?? { enabled: false },
    logger: { disabled: true },
    // Two more doors to the same password: a username, and a phone number.
    plugins: [username(options.username), phoneNumber({ sendOTP: async () => {} })],
  })
}

declare module '../../src/effect/register.js' {
  interface Register {
    web: WebDeclaration<{ auth: ReturnType<typeof createAuth> }>
  }
}

const SignIn = S.Struct({ email, password: currentPassword })

const signIn = action(Effect.gen(function* () {
  const input = yield* validateRequest(SignIn)

  return yield* betterAuthRedirect('signInEmail', { body: input }, {
    redirectTo: '/home',
    errors: (error) => ({ email: error.message }),
  })
}))

const SignInWithPhone = S.Struct({ phoneNumber: requiredString, password: currentPassword })

const signInWithPhone = action(Effect.gen(function* () {
  const input = yield* validateRequest(SignInWithPhone)

  return yield* betterAuthRedirect('signInPhoneNumber', { body: input }, {
    redirectTo: '/home',
    errors: (error) => ({ phoneNumber: error.message }),
  })
}))

const confirmPassword = action(Effect.gen(function* () {
  const input = yield* validateRequest(S.Struct({ password: currentPassword }))
  yield* betterAuthCall('verifyPassword', { body: input }, { errors: (error) => ({ password: error.message }) })

  return yield* json({ confirmed: true })
}))

async function createApp(limiter: TestRateLimiter, max = 3, options: AuthOptions = {}) {
  const auth = createAuth(options)
  const { user } = await auth.api.signUpEmail({ body: { name: 'Ada', email: 'ada@example.com', password: 'correct horse', username: 'ada' } })
  await (await auth.$context).internalAdapter.updateUser(user.id, { phoneNumber: '+15550000001', phoneNumberVerified: true })

  const sqlite = new Database(':memory:')
  sqlite.run('CREATE TABLE rate_limit (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, count INTEGER NOT NULL, last_request INTEGER NOT NULL)')
  const db = drizzle(sqlite, { schema: { rateLimit } })

  const app = new Hono()
  const { routes } = setupWeb(app, {
    version: '1',
    render: (page) => JSON.stringify(page),
    database: () => db,
    auth: {
      client: () => auth,
      signInLimits: { limiter: 'SIGN_IN_LIMITER', table: rateLimit, failures: { max, window: '15 minutes', cooldown: '1 minute' } },
    },
  })

  routes
    .post('/sign-in', signIn)
    .post('/sign-in/phone', signInWithPhone)
    .post('/confirm-password', confirmPassword)
    .all('/api/auth/*', betterAuthHandler({ settable: [] }))

  const time = await testClock(new Date())
  const env = testEnv(time.layer, { SIGN_IN_LIMITER: limiter })
  const rows = () => db.select().from(rateLimit).all()

  return { app, env, time, rows, routes }
}

const attempt = (browser: ReturnType<typeof testBrowser>, password: string) =>
  browser.request('/sign-in', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'ada@example.com', password }),
  })

/** A call to Better Auth's API from a client address of its own, as each of a botnet's guesses is. */
const fromAnywhere = (app: Hono, env: ReturnType<typeof testEnv>) =>
  (path: string, body: unknown, type = 'application/json') =>
    testBrowser(app, env).request(`/api/auth${path}`, {
      method: 'POST',
      headers: { 'Content-Type': type },
      body: JSON.stringify(body),
    })

describe('sign-in limits', () => {
  test('the binding limits each client address', async () => {
    const limiter = testRateLimiter({ limit: 2 })
    const { app, env } = await createApp(limiter, 100)
    const browser = testBrowser(app, env)
    const statuses = [await attempt(browser, 'guess-1'), await attempt(browser, 'guess-2'), await attempt(browser, 'guess-3')].map((res) => res.status)

    expect(statuses).toEqual([422, 422, 429])
    expect(limiter.refused[0]).toStartWith('address:')
  })

  test('the binding limits a whole IPv6 network, however its addresses rotate', async () => {
    const limiter = testRateLimiter({ limit: 2 })
    const { app, env } = await createApp(limiter, 100)
    const statuses: number[] = []

    // A new address from one /64 for each guess, as its owner can make.
    for (const host of ['1', 'beef', 'ffff:ffff:ffff']) {
      const response = await testBrowser(app, env).request('/sign-in', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'CF-Connecting-IP': `2001:db8:1234:5678::${host}` },
        body: JSON.stringify({ email: 'ada@example.com', password: `guess-${host}` }),
      })
      statuses.push(response.status)
    }

    expect(statuses).toEqual([422, 422, 429])
    expect(limiter.refused[0]).toBe('address:2001:db8:1234:5678:0:0:0:0/64')
  })

  test('an IPv6 address counts as its network, one that carries an IPv4 address as that address, and other text as it is', () => {
    const counted: ReadonlyArray<readonly [string, number, string]> = [
      // Zero groups in the network or the host part: still that network.
      ['2001:db8:0:0:1:2:3:4', 64, '2001:db8:0:0:0:0:0:0/64'],
      ['2001:0:0:0:0:ffff:cb00:7107', 64, '2001:0:0:0:0:0:0:0/64'],
      ['0:0:0:0:1:ffff:cb00:7107', 64, '0:0:0:0:0:0:0:0/64'],
      ['2001:db8::1%eth0', 64, '2001:db8:0:0:0:0:0:0/64'],
      ['2001:db8:abcd:12ff::1', 56, '2001:db8:abcd:1200:0:0:0:0/56'],
      // An IPv4-mapped address, written either way, is its IPv4 client.
      ['::ffff:203.0.113.7', 64, '203.0.113.7'],
      ['::ffff:cb00:7107', 64, '203.0.113.7'],
      // No address: counted as the text it is.
      ['2001:db8::1.2.3.999', 64, '2001:db8::1.2.3.999'],
      ['1::2::3', 64, '1::2::3'],
      ['1:2:3:4:5:6:7:8::9::a', 64, '1:2:3:4:5:6:7:8::9::a'],
      ['203.0.113.7', 64, '203.0.113.7'],
      ['unknown', 64, 'unknown'],
    ]

    expect(counted.map(([address, prefix]) => [address, prefix, addressRange(address, prefix)] as const)).toEqual([...counted])
  })

  test('ipv6Prefix widens the network an address counts with, and refuses a prefix that is not one', async () => {
    const auth = createAuth()
    const config = (ipv6Prefix: number) => ({
      version: '1',
      render: (page: unknown) => JSON.stringify(page),
      auth: { client: () => auth, signInLimits: { limiter: 'SIGN_IN_LIMITER', table: rateLimit, ipv6Prefix } },
    })

    expect(activeSignInLimits({ limiter: 'SIGN_IN_LIMITER', table: rateLimit, ipv6Prefix: 48 }, {}).ipv6Prefix).toBe(48)
    expect(activeSignInLimits({ limiter: 'SIGN_IN_LIMITER', table: rateLimit }, {}).ipv6Prefix).toBe(64)
    for (const ipv6Prefix of [0, 129, 56.5, Number.NaN]) {
      expect({ ipv6Prefix, setup: () => setupWeb(new Hono(), config(ipv6Prefix)) }.setup).toThrow('auth.signInLimits.ipv6Prefix')
    }
    for (const ipv6Prefix of [1, 128]) {
      expect({ ipv6Prefix, setup: () => setupWeb(new Hono(), config(ipv6Prefix)) }.setup).not.toThrow()
    }
  })

  // MySQL's inserts have no ON CONFLICT ... RETURNING, so every sign-in would
  // otherwise fail with a 500 when it is counted.
  test('setupWeb refuses a MySQL table, in which no statement counts a sign-in as it is refused', () => {
    const counts = mysqlTable('rate_limit', {
      id: varchar('id', { length: 36 }).primaryKey(),
      key: varchar('key', { length: 255 }).notNull().unique(),
      count: int('count').notNull(),
      lastRequest: mysqlBigint('last_request', { mode: 'number' }).notNull(),
    })
    const postgresCounts = pgTable('rate_limit', {
      id: pgText('id').primaryKey(),
      key: pgText('key').notNull().unique(),
      count: pgInteger('count').notNull(),
      lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
    })
    const setup = (table: typeof counts | typeof rateLimit | typeof postgresCounts) => () => setupWeb(new Hono(), {
      version: '1',
      render: (page) => JSON.stringify(page),
      auth: { client: () => createAuth(), signInLimits: { limiter: 'SIGN_IN_LIMITER', table } },
    })

    expect(setup(counts)).toThrow("auth.signInLimits.table's key is a MySqlVarChar column")
    expect(setup(rateLimit)).not.toThrow()
    expect(setup(postgresCounts)).not.toThrow()
  })

  test("an account's failures from many addresses cool it down, before its password is checked", async () => {
    const { app, env, time, rows } = await createApp(testRateLimiter({ limit: 100 }))

    // Each guess from another client address, as a botnet sends them.
    for (const guess of ['guess-1', 'guess-2', 'guess-3']) {
      expect((await attempt(testBrowser(app, env), guess)).status).toBe(422)
    }

    const cooling = await attempt(testBrowser(app, env), 'correct horse')

    expect(cooling.status).toBe(429)
    // The max-th failure earns the first cooldown, a minute, none of which has passed.
    expect(cooling.headers.get('Retry-After')).toBe('60')
    expect(rows()).toHaveLength(1)
    expect(rows()[0]?.key).toStartWith('sign-in:')
    expect(rows()[0]?.key).not.toContain('ada')

    await time.advance('61 seconds')
    const signedIn = await attempt(testBrowser(app, env), 'correct horse')

    expect(signedIn.status).toBe(303)
    expect(rows()).toEqual([])
  })

  test('each further failure doubles the cooldown, up to the window', async () => {
    const { app, env, time } = await createApp(testRateLimiter({ limit: 100 }))

    for (const guess of ['guess-1', 'guess-2', 'guess-3']) await attempt(testBrowser(app, env), guess)
    await time.advance('61 seconds')
    expect((await attempt(testBrowser(app, env), 'guess-4')).status).toBe(422)

    const cooling = await attempt(testBrowser(app, env), 'correct horse')

    expect(cooling.status).toBe(429)
    expect(Number(cooling.headers.get('Retry-After'))).toBeGreaterThan(60)
  })

  test('guesses sent together are each counted before any password is checked, so no more than max are checked', async () => {
    const { app, env, rows } = await createApp(testRateLimiter({ limit: 100 }))

    // Each from a client address of its own, all at once, as a botnet sends them.
    const answers = await Promise.all(Array.from({ length: 12 }, (_, index) => attempt(testBrowser(app, env), `guess-${index}`)))
    const statuses = answers.map((res) => res.status)

    expect(statuses.filter((status) => status === 422)).toHaveLength(3)
    expect(statuses.filter((status) => status === 429)).toHaveLength(9)
    expect(rows()[0]?.count).toBe(3)
  })

  test("the owner's sign-in clears a failure counted while its own password was checked", async () => {
    const { app, env, rows } = await createApp(testRateLimiter({ limit: 100 }))

    const [owner, guess] = await Promise.all([attempt(testBrowser(app, env), 'correct horse'), attempt(testBrowser(app, env), 'guess')])

    expect([owner.status, guess.status]).toEqual([303, 422])
    expect(rows()).toEqual([])
  })

  test('the count lasts a window past the end of its cooldown, so the cooldown is not spent toward it', async () => {
    const { app, env, time } = await createApp(testRateLimiter({ limit: 100 }))

    for (const guess of ['guess-1', 'guess-2', 'guess-3']) await attempt(testBrowser(app, env), guess)
    // A window since the last failure, but less since its minute's cooldown ended.
    await time.advance('15 minutes')

    expect((await attempt(testBrowser(app, env), 'guess-4')).status).toBe(422)
    expect((await attempt(testBrowser(app, env), 'correct horse')).status).toBe(429)
  })

  test('the longest cooldown comes again with each further failure, rather than a fresh count of max', async () => {
    const { app, env, time } = await createApp(testRateLimiter({ limit: 100 }))
    const guess = async (password: string) => (await attempt(testBrowser(app, env), password)).status

    for (const password of ['guess-1', 'guess-2', 'guess-3']) await guess(password)

    // A failure as each cooldown ends: 1, 2, 4 and 8 minutes, then the window's 15.
    for (const [index, wait] of (['61 seconds', '121 seconds', '241 seconds', '481 seconds'] as const).entries()) {
      await time.advance(wait)
      expect(await guess(`guess-${index + 4}`)).toBe(422)
    }

    await time.advance('15 minutes')

    expect(await guess('guess-8')).toBe(422)
    expect(await guess('correct horse')).toBe(429)
  })

  test('the count starts again once its window has passed', async () => {
    const { app, env, time } = await createApp(testRateLimiter({ limit: 100 }))

    for (const guess of ['guess-1', 'guess-2']) await attempt(testBrowser(app, env), guess)
    await time.advance('16 minutes')
    for (const guess of ['guess-3', 'guess-4']) await attempt(testBrowser(app, env), guess)

    expect((await attempt(testBrowser(app, env), 'correct horse')).status).toBe(303)
  })

  test("Better Auth's own sign-in route counts the same", async () => {
    const { app, env } = await createApp(testRateLimiter({ limit: 100 }))
    const viaApi = (password: string) => testBrowser(app, env).request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ADA@example.com', password }),
    })

    for (const guess of ['guess-1', 'guess-2', 'guess-3']) expect((await viaApi(guess)).status).toBe(401)

    expect((await viaApi('correct horse')).status).toBe(429)
  })

  test("Better Auth's sign-in route counts however the request spells its path or its body's type", async () => {
    const { app, env } = await createApp(testRateLimiter({ limit: 100 }), 4)
    const viaApi = (path: string, type: string, password: string) => testBrowser(app, env).request(`/api/auth${path}`, {
      method: 'POST',
      headers: { 'Content-Type': type },
      body: JSON.stringify({ email: 'ada@example.com', password }),
    })

    expect((await viaApi('/sign-in/email', 'Application/JSON', 'guess-1')).status).toBe(401)
    expect((await viaApi('/sign-in/email', 'application/json; charset=utf-8', 'guess-2')).status).toBe(401)
    // Better Auth finds no endpoint there, but a router that collapses slashes
    // would find the sign-in, so it counts before Better Auth answers.
    expect((await viaApi('//sign-in/email', 'application/json', 'guess-3')).status).toBe(404)
    // A body the framework cannot read is refused, so it is never an uncounted guess.
    expect((await viaApi('/sign-in/email', 'text/plain', 'guess-4')).status).toBe(415)
    expect((await viaApi('/sign-in/email', 'APPLICATION/JSON', 'guess-5')).status).toBe(401)

    expect((await viaApi('/sign-in/email', 'application/json', 'correct horse')).status).toBe(429)
  })

  // Each type is JSON to a parser that trims or splits it one way, and a form
  // to Better Auth's: a leading U+00A0, U+000B or U+000C is not HTTP
  // whitespace, so Headers keep it and String#trim removes it.
  test.each([
    'x/application/json+json;a=b, application/x-www-form-urlencoded',
    ' application/json; a=application/x-www-form-urlencoded',
    '\u000bapplication/json; a=application/x-www-form-urlencoded',
    '\u000capplication/json; a=application/x-www-form-urlencoded',
    ' application/vnd.api+json; a=application/x-www-form-urlencoded',
  ])('a body Better Auth would read as a form, though it reads as JSON another way, is refused uncounted (%j)', async (type) => {
    const { app, env, rows } = await createApp(testRateLimiter({ limit: 100 }))
    // As JSON it names a decoy; as the form Better Auth reads, ada.
    const guess = (index: number) => testBrowser(app, env).request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'Content-Type': type },
      body: JSON.stringify({ email: `decoy-${index}@example.net`, p: `&${new URLSearchParams({ email: 'ada@example.com', password: `guess-${index}` })}&` }),
    })

    expect([(await guess(1)).status, (await guess(2)).status, (await guess(3)).status]).toEqual([415, 415, 415])
    expect(rows()).toEqual([])
  })

  test('a sign-in through an identity provider is not counted against the address', async () => {
    const limiter = testRateLimiter({ limit: 1 })
    const { app, env } = await createApp(limiter)
    const office = testBrowser(app, env)
    const start = () => office.request('/api/auth/sign-in/social', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'github', callbackURL: '/home' }),
    })

    const statuses = [(await start()).status, (await start()).status, (await start()).status]

    expect(statuses).not.toContain(429)
    expect(limiter.refused).toEqual([])
  })

  test('a sweep from a Cron Trigger deletes the counts whose window has passed', async () => {
    const { app, env, time, rows, routes } = await createApp(testRateLimiter({ limit: 100 }))
    const scheduled = routes.scheduled(() => sweepSignInFailures)
    await attempt(testBrowser(app, env), 'guess-1')

    await scheduled({ cron: '0 * * * *', scheduledTime: 0 }, env)
    expect(rows()).toHaveLength(1)

    await time.advance('16 minutes')
    await scheduled({ cron: '0 * * * *', scheduledTime: 0 }, env)
    expect(rows()).toEqual([])
  })

  test('a sweep without auth.signInLimits fails, naming the setting', async () => {
    const { routes } = setupWeb(new Hono(), { version: '1', render: (page) => JSON.stringify(page) })

    await expect(routes.run(sweepSignInFailures, testEnv({}))).rejects.toThrow("auth.signInLimits, which is not configured")
  })

  test.each([
    { max: Number.NaN },
    { max: 0 },
    { max: 2.5 },
    { window: 0 },
    { cooldown: -60_000 },
    { cooldown: Number.NaN },
  ])('setupWeb refuses failures %p, with which no account would cool down', (failures) => {
    expect(() => setupWeb(new Hono(), {
      version: '1',
      render: (page) => JSON.stringify(page),
      auth: { client: () => createAuth(), signInLimits: { limiter: 'SIGN_IN_LIMITER', table: rateLimit, failures } },
    })).toThrow('auth.signInLimits.failures')
  })

  test('a missing binding names itself', async () => {
    const { app } = await createApp(testRateLimiter())
    const res = await attempt(testBrowser(app, testEnv({ ENVIRONMENT: 'development' })), 'guess')

    expect(res.status).toBe(500)
    expect(await res.text()).toContain('SIGN_IN_LIMITER')
  })
})

describe('each password sign-in counts against the account its endpoint checks', () => {
  test('a username sign-in counts against the username, whatever email it also sends', async () => {
    const { app, env, rows } = await createApp(testRateLimiter({ limit: 100 }))
    const api = fromAnywhere(app, env)

    // Better Auth checks the username's password and drops the email.
    for (const [index, guess] of ['guess-1', 'guess-2', 'guess-3'].entries()) {
      expect((await api('/sign-in/username', { username: 'ada', password: guess, email: `decoy-${index}@example.net` })).status).toBe(401)
    }

    expect((await api('/sign-in/username', { username: 'ada', password: 'correct horse', email: 'decoy-4@example.net' })).status).toBe(429)
    expect(rows()).toHaveLength(1)
  })

  test("every spelling the username plugin's usernameNormalization folds together counts against one account", async () => {
    // The application's normalizer drops separators, so all of these find ada.
    const usernameNormalization = (name: string) => name.toLowerCase().replaceAll('.', '').replaceAll('_', '')
    const { app, env, rows } = await createApp(testRateLimiter({ limit: 100 }), 3, { username: { usernameNormalization } })
    const api = fromAnywhere(app, env)

    for (const [index, spelling] of ['a.da', 'Ad_a', 'a_d.a'].entries()) {
      expect((await api('/sign-in/username', { username: spelling, password: `guess-${index}` })).status).toBe(401)
    }

    expect((await api('/sign-in/username', { username: 'a.d.a', password: 'correct horse' })).status).toBe(429)
    expect(rows()).toHaveLength(1)
  })

  test("the username is normalized as often as the plugin's validationOrder has its endpoint normalize it", () => {
    // Strips one leading x, so normalizing twice, as 'pre-normalization' has the endpoint do, finds a different account.
    const plugin = username({ usernameNormalization: (name) => name.replace(/^x/, ''), validationOrder: { username: 'pre-normalization' } })

    expect(accountOf('/sign-in/username', { username: 'xxada' }, { plugins: [plugin] })).toBe('ada')
    expect(accountOf('/sign-in/username', { username: 'xxada' }, { plugins: [username({ usernameNormalization: (name) => name.replace(/^x/, '') })] })).toBe('xada')
  })

  test('without the username plugin, a username is lowercased, as no endpoint then finds it', () => {
    expect(accountOf('/sign-in/username', { username: 'Ada' })).toBe('ada')
  })

  test('a body that is not an object names no account', () => {
    for (const body of [null, 'ada@example.com', 42]) expect(accountOf('/sign-in/email', body)).toBeUndefined()
  })

  test('an email that is not text, or blank, does not take a username sign-in out of its count', async () => {
    const emails: ReadonlyArray<unknown> = [1, '', '   ', false, {}]
    const { app, env, rows } = await createApp(testRateLimiter({ limit: 100 }), emails.length)
    const api = fromAnywhere(app, env)

    for (const [index, email] of emails.entries()) {
      expect((await api('/sign-in/username', { username: 'ada', password: `guess-${index}`, email })).status).toBe(401)
    }

    expect((await api('/sign-in/username', { username: 'ada', password: 'correct horse', email: 1 })).status).toBe(429)
    expect(rows()).toHaveLength(1)
    expect(rows()[0]?.count).toBe(emails.length)
  })

  test("a phone number's password sign-ins through Better Auth's API count against it", async () => {
    const { app, env } = await createApp(testRateLimiter({ limit: 100 }))
    const api = fromAnywhere(app, env)

    for (const guess of ['guess-1', 'guess-2', 'guess-3']) {
      expect((await api('/sign-in/phone-number', { phoneNumber: '+15550000001', password: guess })).status).toBe(401)
    }

    expect((await api('/sign-in/phone-number', { phoneNumber: '+15550000001', password: 'correct horse' })).status).toBe(429)
    // A body the framework cannot read is refused, so it is never an uncounted guess.
    expect((await api('/sign-in/phone-number', { phoneNumber: '+15550000001', password: 'correct horse' }, 'text/plain')).status).toBe(415)
  })

  test("a phone number's password sign-ins through an action count against it", async () => {
    const { app, env } = await createApp(testRateLimiter({ limit: 100 }))
    const attemptWithPhone = (password: string) => testBrowser(app, env).request('/sign-in/phone', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ phoneNumber: '+15550000001', password }),
    })

    for (const guess of ['guess-1', 'guess-2', 'guess-3']) expect((await attemptWithPhone(guess)).status).toBe(422)

    expect((await attemptWithPhone('correct horse')).status).toBe(429)
  })

  test('a password sign-in that names no account is refused before a password is checked', async () => {
    const { app, env, rows } = await createApp(testRateLimiter({ limit: 100 }), 1)
    const api = fromAnywhere(app, env)
    const unnamed: ReadonlyArray<readonly [string, object]> = [
      ['/sign-in/email', { password: 'guess' }],
      ['/sign-in/email', { email: ['ada@example.com'], password: 'guess' }],
      ['/sign-in/username', { password: 'guess', email: 'ada@example.com' }],
      ['/sign-in/username', { username: 1, password: 'guess' }],
      ['/sign-in/username', { username: '   ', password: 'guess' }],
      ['/sign-in/phone-number', { phoneNumber: null, password: 'guess' }],
    ]

    // Better Auth's own validation answers these 400 too: the message says the limits refused them first.
    for (const [path, body] of unnamed) {
      const res = await api(path, body)

      expect({ path, body, status: res.status, namesNoAccount: (await res.text()).includes('names no account') })
        .toEqual({ path, body, status: 400, namesNoAccount: true })
    }

    expect(rows()).toEqual([])
    expect((await api('/sign-in/username', { username: 'ada', password: 'correct horse' })).status).toBe(200)
  })
})

describe("Better Auth's other checks of the signed-in account's password", () => {
  /** A browser signed in through Better Auth's API, which counts one call against its address. */
  const signedIn = async (app: Hono, env: ReturnType<typeof testEnv>) => {
    const browser = testBrowser(app, env)
    const res = await browser.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ada@example.com', password: 'correct horse' }),
    })

    expect(res.status).toBe(200)

    return browser
  }

  test('a session guessing its password is counted against its address, through the API and through an action', async () => {
    const { app, env } = await createApp(testRateLimiter({ limit: 3 }), 100)
    const guess = (browser: ReturnType<typeof testBrowser>, path: string) => browser.request(path, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'guess' }),
    })
    const statuses: Record<string, ReadonlyArray<number>> = {}

    for (const path of ['/api/auth/verify-password', '/api/auth/delete-user', '/confirm-password']) {
      const browser = await signedIn(app, env)
      statuses[path] = [(await guess(browser, path)).status, (await guess(browser, path)).status, (await guess(browser, path)).status]
    }

    expect(statuses).toEqual({
      '/api/auth/verify-password': [400, 400, 429],
      '/api/auth/delete-user': [400, 400, 429],
      '/confirm-password': [422, 422, 429],
    })
  })
})

describe("Better Auth's own limits beside the sign-in limits", () => {
  const signInFrom = (app: Hono, env: ReturnType<typeof testEnv>) => testBrowser(app, env).request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'ada@example.com', password: 'correct horse' }),
  })

  test("Better Auth's database storage, which deletes the table's rows by age, is refused, whatever its model's name", async () => {
    for (const rateLimit of [{ enabled: true, storage: 'database' }, { storage: 'database', modelName: 'rate_limit' }] as const) {
      const { app, time } = await createApp(testRateLimiter({ limit: 100 }), 3, { rateLimit })
      const env = testEnv(time.layer, { SIGN_IN_LIMITER: testRateLimiter({ limit: 100 }), ENVIRONMENT: 'development' })
      const res = await signInFrom(app, env)

      expect(res.status).toBe(500)
      expect(await res.text()).toContain("storage: 'memory'")
    }
  })

  test('the database storage is refused on the first request of any kind, as a misconfigured env is, not only when someone signs in', async () => {
    const { app, time, routes } = await createApp(testRateLimiter({ limit: 100 }), 3, { rateLimit: { enabled: true, storage: 'database' } })
    const env = testEnv(time.layer, { SIGN_IN_LIMITER: testRateLimiter({ limit: 100 }), ENVIRONMENT: 'development' })

    // A request that never reaches Better Auth: a path no route serves.
    const res = await app.request('/nothing-here', undefined, env)

    expect(res.status).toBe(500)
    expect(await res.text()).toContain("storage: 'memory'")
    // A job run through the app fails too, so a queue retries and a cron run is recorded as failed.
    await expect(routes.run(Effect.succeed('done'), env)).rejects.toThrow("storage: 'memory'")
  })

  test('a call within the limits made outside setupWeb refuses the database storage too', async () => {
    const limits = activeSignInLimits({ limiter: 'SIGN_IN_LIMITER', table: rateLimit }, { SIGN_IN_LIMITER: testRateLimiter({ limit: 100 }) })
    const exit = await Effect.runPromiseExit(
      withinSignInLimits({ path: '/sign-in/email', address: '192.0.2.1', account: 'ada@example.com' }, Effect.succeed(new Response()), {
        rateLimit: { enabled: true, storage: 'database' },
      }).pipe(Effect.provideService(SignInLimits, limits))
    )

    expect(Exit.isFailure(exit) && String(exit.cause)).toContain("storage: 'memory'")
  })

  test("a sign-in within the limits beside a Better Auth that hides its options is refused, since its storage and username normalizer cannot be read", async () => {
    const limits = activeSignInLimits({ limiter: 'SIGN_IN_LIMITER', table: rateLimit }, { SIGN_IN_LIMITER: testRateLimiter({ limit: 100 }) })
    const call = (path: string) => Effect.runPromiseExit(
      withinSignInLimits({ path, address: '192.0.2.1', account: undefined }, Effect.succeed(new Response()), undefined).pipe(
        Effect.provideService(SignInLimits, limits)
      )
    )

    const refused = await call('/sign-in/username')

    expect(Exit.isFailure(refused) && String(refused.cause)).toContain('$context')
    // A call the limits leave alone goes on.
    expect(Exit.isSuccess(await call('/get-session'))).toBe(true)
  })

  test('its memory storage, or none, leaves the counts alone and signs in', async () => {
    for (const rateLimit of [{ enabled: true, storage: 'memory' }, { enabled: false, storage: 'database' }] as const) {
      const { app, env } = await createApp(testRateLimiter({ limit: 100 }), 3, { rateLimit })

      expect((await signInFrom(app, env)).status).toBe(200)
    }
  })
})

describe('the counts on Postgres', () => {
  const pgRateLimit = pgTable('rate_limit', {
    id: pgText('id').primaryKey(),
    key: pgText('key').notNull().unique(),
    count: pgInteger('count').notNull(),
    lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
  })

  test('sign-ins sent together count against each other there too, a success clears them, and a sweep deletes spent rows', async () => {
    const client = new PGlite()
    await client.exec('CREATE TABLE rate_limit (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, count INTEGER NOT NULL, last_request BIGINT NOT NULL)')
    const db = drizzlePostgres(client)
    const limits = activeSignInLimits(
      { limiter: 'SIGN_IN_LIMITER', table: pgRateLimit, failures: { max: 3, window: '15 minutes', cooldown: '1 minute' } },
      { SIGN_IN_LIMITER: testRateLimiter({ limit: 100 }) }
    )
    const answered = (status: number) =>
      Effect.promise(() => new Promise<Response>((resolve) => setTimeout(() => resolve(new Response(null, { status })), 20)))
    const signIn = (status: number) => Effect.runPromiseExit(
      withinSignInLimits({ path: '/sign-in/email', address: '192.0.2.1', account: 'ada@example.com' }, answered(status), {}).pipe(
        Effect.provideService(SignInLimits, limits),
        // SAFETY: the counts need only Drizzle's query builder, which PGlite's client has.
        Effect.provideService(DatabaseService, db as never)
      )
    )
    const rows = () => db.select().from(pgRateLimit)

    const exits = await Promise.all(Array.from({ length: 6 }, () => signIn(401)))

    expect(exits.filter(Exit.isSuccess)).toHaveLength(3)
    expect((await rows())[0]?.count).toBe(3)

    await db.update(pgRateLimit).set({ lastRequest: 0 })
    expect(Exit.isSuccess(await signIn(200))).toBe(true)
    expect(await rows()).toEqual([])

    await db.insert(pgRateLimit).values({ id: 'spent', key: 'sign-in:spent', count: 12, lastRequest: 0 })
    await Effect.runPromise(sweepSignInFailures.pipe(
      Effect.provideService(SignInLimits, limits),
      // SAFETY: as above.
      Effect.provideService(DatabaseService, db as never)
    ))
    expect(await rows()).toEqual([])
    await client.close()
  })

  /** A Postgres database with the counts' table, and the sign-in limits over it. */
  const postgres = async () => {
    const client = new PGlite()
    await client.exec('CREATE TABLE rate_limit (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, count INTEGER NOT NULL, last_request BIGINT NOT NULL)')
    const db = drizzlePostgres(client)
    const limits = activeSignInLimits(
      { limiter: 'SIGN_IN_LIMITER', table: pgRateLimit, failures: { max: 2, window: '15 minutes', cooldown: '1 minute' } },
      { SIGN_IN_LIMITER: testRateLimiter({ limit: 100 }) }
    )

    return { client, db, limits }
  }

  test("M1.T23: a success whose count fails to clear keeps its answer, and the session it carries, and is reported", async () => {
    const { client, db, limits } = await postgres()
    const observed: unknown[] = []

    await client.exec(`
      CREATE FUNCTION refuse_delete() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'the delete was refused'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER refuse_delete BEFORE DELETE ON rate_limit FOR EACH ROW EXECUTE FUNCTION refuse_delete();
    `)

    const signedIn = new Response(null, { status: 200, headers: { 'Set-Cookie': 'better-auth.session_token=token; Path=/' } })
    const exit = await Effect.runPromiseExit(
      withinSignInLimits({ path: '/sign-in/email', address: '192.0.2.1', account: 'ada@example.com' }, Effect.succeed(signedIn), {}).pipe(
        Effect.provideService(SignInLimits, limits),
        Effect.provideService(EffectErrorObserverService, { observe: (event) => Effect.sync(() => void observed.push(event.error)) }),
        // SAFETY: the counts need only Drizzle's query builder, which PGlite's client has.
        Effect.provideService(DatabaseService, db as never)
      )
    )

    expect(Exit.isSuccess(exit) && exit.value.headers.getSetCookie()).toEqual(['better-auth.session_token=token; Path=/'])
    expect(observed).toHaveLength(1)
    expect(observed[0]).toMatchObject({ _tag: 'DatabaseError' })
    expect(String(Reflect.get(Object(observed[0]), 'cause'))).toContain('delete from "rate_limit"')
    await client.close()
  })

  test('M1.T24, M29.T31: a sign-in counted inside dbTransaction is refused before its password is checked, since a rollback would undo the count', async () => {
    const { client, db, limits } = await postgres()
    let checked = 0
    const wrong = Effect.sync(() => {
      checked += 1

      return new Response(null, { status: 401 })
    })
    const counted = withinSignInLimits({ path: '/sign-in/email', address: '192.0.2.1', account: 'ada@example.com' }, wrong, {})
    const exit = await Effect.runPromiseExit(
      // SAFETY: PGlite's Drizzle client has asynchronous transactions, which TransactionSupport admits only by the registered type, this file's auth alone.
      dbTransaction(counted as typeof counted & TransactionSupport).pipe(
        Effect.provideService(SignInLimits, limits),
        // SAFETY: as above.
        Effect.provideService(DatabaseService, db as never)
      )
    )

    expect(Exit.isFailure(exit) && String(Cause.squash(exit.cause))).toContain('dbTransaction')
    expect(checked).toBe(0)
    await client.close()
  })

  test('sweepSignInFailures uses indexed prefix range bounds and deletes >5000 rows in 5000-row batches on Postgres and SQLite', async () => {
    // 1. Postgres (PGlite)
    {
      const { client, db, limits } = await postgres()
      const totalSpent = 5_200
      const spentRows = Array.from({ length: totalSpent }, (_, i) => ({
        id: `spent-${i}`,
        key: `sign-in:hash-${String(i).padStart(5, '0')}`,
        count: 5,
        lastRequest: 0,
      }))
      const keptRows = [
        // Active (not spent) sign-in row
        { id: 'keep-active', key: 'sign-in:active', count: 1, lastRequest: Date.now() },
        // Boundary keys outside ['sign-in:', 'sign-in;') even though lastRequest = 0
        { id: 'keep-semicolon', key: 'sign-in;after', count: 5, lastRequest: 0 },
        { id: 'keep-im', key: 'sign-im:before', count: 5, lastRequest: 0 },
        { id: 'keep-exact', key: 'sign-in', count: 5, lastRequest: 0 },
        { id: 'keep-other', key: 'other:spent', count: 5, lastRequest: 0 },
      ]

      for (let i = 0; i < spentRows.length; i += 1000) {
        await db.insert(pgRateLimit).values(spentRows.slice(i, i + 1000))
      }
      await db.insert(pgRateLimit).values(keptRows)

      const executedSql: string[] = []
      const origQuery = client.query.bind(client)
      const querySpy = spyOn(client, 'query').mockImplementation(((sqlText: string, params?: unknown[]) => {
        if (typeof sqlText === 'string' && sqlText.toLowerCase().includes('delete')) {
          executedSql.push(sqlText)
        }
        return origQuery(sqlText, params)
      }) as typeof client.query)
      const deleteSpy = spyOn(db, 'delete')

      await Effect.runPromise(sweepSignInFailures.pipe(
        Effect.provideService(SignInLimits, limits),
        // SAFETY: the counts need only Drizzle's query builder, which PGlite's client has.
        Effect.provideService(DatabaseService, db as never)
      ))

      expect(deleteSpy).toHaveBeenCalledTimes(2)
      querySpy.mockRestore()
      deleteSpy.mockRestore()

      const remaining = await db.select().from(pgRateLimit)
      expect(remaining.map((r) => r.id).sort()).toEqual([
        'keep-active',
        'keep-exact',
        'keep-im',
        'keep-other',
        'keep-semicolon',
      ])
      expect(executedSql).toHaveLength(2)
      expect(executedSql[0]?.toLowerCase()).toContain(' like ')
      expect(executedSql[0]).not.toContain('>=')
      expect(executedSql[0]?.toLowerCase()).toContain('limit')
      await client.close()
    }

    // 2. SQLite (bun:sqlite)
    {
      const sqlite = new Database(':memory:')
      sqlite.run('CREATE TABLE rate_limit (id TEXT PRIMARY KEY, key TEXT NOT NULL UNIQUE, count INTEGER NOT NULL, last_request INTEGER NOT NULL)')
      const db = drizzle(sqlite, { schema: { rateLimit } })
      const limits = activeSignInLimits(
        { limiter: 'SIGN_IN_LIMITER', table: rateLimit, failures: { max: 2, window: '15 minutes', cooldown: '1 minute' } },
        { SIGN_IN_LIMITER: testRateLimiter({ limit: 100 }) }
      )
      const totalSpent = 5_100
      const spentRows = Array.from({ length: totalSpent }, (_, i) => ({
        id: `spent-${i}`,
        key: `sign-in:hash-${String(i).padStart(5, '0')}`,
        count: 5,
        lastRequest: 0,
      }))

      for (let i = 0; i < spentRows.length; i += 500) {
        await db.insert(rateLimit).values(spentRows.slice(i, i + 500))
      }
      await db.insert(rateLimit).values([
        { id: 'keep-active', key: 'sign-in:active', count: 1, lastRequest: Date.now() },
        { id: 'keep-semicolon', key: 'sign-in;after', count: 5, lastRequest: 0 },
        { id: 'keep-other', key: 'other:spent', count: 5, lastRequest: 0 },
      ])

      const deleteSpy = spyOn(db, 'delete')

      await Effect.runPromise(sweepSignInFailures.pipe(
        Effect.provideService(SignInLimits, limits),
        // SAFETY: the counts need only Drizzle's query builder, which SQLite's client has.
        Effect.provideService(DatabaseService, db as never)
      ))

      expect(deleteSpy).toHaveBeenCalledTimes(2)
      deleteSpy.mockRestore()

      const remaining = db.select().from(rateLimit).all()
      expect(remaining.map((r) => r.id).sort()).toEqual([
        'keep-active',
        'keep-other',
        'keep-semicolon',
      ])
      sqlite.close()
    }
  }, 30_000)
})

/* oxlint-disable effecttsgo/async-function -- Test entrypoints and Hono/SDK fixtures retain native Promise contracts; inner Effect programs remain composable. */
/**
 * What docs/proving-addresses.md promises of an address proven by an emailed
 * link, driven through the application tests/better-auth/app.ts registers
 * with docs/setup.md's sign-in limits.
 *
 * A link in a mailbox proves an address only for a password the person
 * pressing its page's button typed: the page asks for the password of the
 * sign-up the link confirms. An address not yet proven belongs to its latest
 * sign-up, whose password and fields replace the earlier one's, so whoever
 * registers someone else's address first holds nothing once its owner signs
 * up, and a sign-up made after the owner's is never confirmed by the owner.
 */

import { describe, expect, test } from 'bun:test'
import { and, eq, like } from 'drizzle-orm'
import { testBrowser, testEnv, testRateLimiter, type TestBrowser } from '../../src/testing.js'
import { createAuth, createDatabase, newOutbox, schema, type Outbox, type TestDatabase } from './fixture.js'
import { limited } from './app.js'

const address = 'vic@example.com'
const vicPassword = 'a password vic chose for himself'
const malloryPassword = 'a password mallory chose herself'
const adaPassword = 'a password ada chose long ago'

/** One new install of the application, on a database of its own, its limiter the five calls a minute docs/auth.md declares. */
function install() {
  const db = createDatabase()
  const outbox = newOutbox()
  const limiter = testRateLimiter({ limit: 5, period: 60 })
  const env = testEnv({ OUTBOX: outbox, APP_URL: 'http://localhost', SIGN_IN_LIMITER: limiter }, { database: db })

  return { db, outbox, limiter, browser: () => testBrowser(limited.app, env) }
}

type Install = ReturnType<typeof install>

const visit: RequestInit = { headers: { 'X-Inertia': 'true', 'X-Inertia-Version': '1' } }

/** A form's fields as the client sends them: one left out, or a link's missing token, is sent as nothing. */
const send = (fields: Readonly<Record<string, string | null | undefined>>): RequestInit => ({
  method: 'POST',
  headers: { 'X-Inertia': 'true', 'X-Inertia-Version': '1', 'Content-Type': 'application/json' },
  body: JSON.stringify(fields),
})

interface Page {
  readonly component: string
  readonly props: { readonly errors?: Readonly<Record<string, string>>; readonly token?: string; readonly password?: boolean }
}

async function page(response: Response, component: string): Promise<Page> {
  const text = await response.text()
  let parsed: Page

  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`Expected the '${component}' page, but the response is ${response.status} to ${response.headers.get('Location')}: ${text.slice(0, 300)}`)
  }

  if (parsed.component !== component) throw new Error(`Expected the '${component}' page, but the response rendered '${parsed.component}'.`)

  return parsed
}

const signUp = (browser: TestBrowser, name: string, typed: string, email = address, timeZone = 'Europe/London') =>
  browser.request('/sign-up', send({ name, email, password: typed, timeZone }))

/** Sign in from the sign-in form, which a refused sign-in goes back to. */
async function signIn(browser: TestBrowser, typed: string, email = address): Promise<Response> {
  await browser.request('/sign-in', visit)

  return browser.request('/sign-in', send({ email, password: typed }))
}

/** What the sign-in form says after a refused sign-in. */
const refusal = async (browser: TestBrowser, res: Response) => (await page(await browser.follow(res), 'Auth/SignIn')).props.errors?.email

/** What the confirm page says beside its password after a refused confirmation. */
const passwordError = async (browser: TestBrowser, res: Response) => (await page(await browser.follow(res), 'Auth/VerifyEmail')).props.errors?.password

/** The path and query of each confirmation link emailed to an address, oldest first. */
const links = (outbox: Outbox, to = address): ReadonlyArray<string> =>
  outbox.verifications.filter((sent) => sent.email === to).map((sent) => `/verify-email?${new URLSearchParams({ token: sent.token })}`)

function newestLink(outbox: Outbox, to = address): string {
  const link = links(outbox, to).at(-1)

  if (link === undefined) throw new Error(`No confirmation link was emailed to ${to}.`)

  return link
}

/** Open an emailed link's page, type a password and press its button. */
async function confirm(browser: TestBrowser, link: string, typed: string): Promise<Response> {
  const opened = await page(await browser.request(link, visit), 'Auth/VerifyEmail')

  return browser.request('/verify-email', send({ token: opened.props.token, password: typed }))
}

/** The account as the database holds it: whether its address is proven, what its sign-up chose, and its password's hash. */
const pending = (db: TestDatabase, email = address) =>
  db
    .select({ proven: schema.user.emailVerified, name: schema.user.name, timeZone: schema.user.timeZone, hash: schema.account.password })
    .from(schema.user)
    .innerJoin(schema.account, and(eq(schema.account.userId, schema.user.id), eq(schema.account.providerId, 'credential')))
    .where(eq(schema.user.email, email))
    .get()

/** Whether the application holds this browser to be signed out: its members' page sends it to sign in. */
async function asksToSignIn(browser: TestBrowser): Promise<boolean> {
  const res = await browser.request('/dashboard', visit)

  return new URL(res.headers.get('Location') ?? '/nowhere', 'http://localhost').pathname === '/sign-in'
}

describe('whoever registers an address first', () => {
  test('confirming the link your own sign-up sent does not let the password of whoever registered the address first sign in', async () => {
    const { browser, outbox } = install()

    // Mallory registers Vic's address with a password of her own. She never sees the email.
    const mallory = browser()
    expect((await signUp(mallory, 'Not Vic', malloryPassword)).headers.get('Location')).toBe('/check-email')

    // Vic signs up with his own password, and is answered as a new address is.
    const vic = browser()
    expect((await signUp(vic, 'Vic', vicPassword)).headers.get('Location')).toBe('/check-email')

    // He follows the link that sign-up emailed him, and types his password.
    const confirmed = await confirm(vic, newestLink(outbox), vicPassword)
    expect(confirmed.headers.get('Location')).toBe('/sign-in')

    const malloryIn = await signIn(mallory, malloryPassword)
    expect(malloryIn.headers.get('Location')).not.toBe('/dashboard')
    expect(await refusal(mallory, malloryIn)).toMatch(/invalid email or password/i)
    expect(await asksToSignIn(mallory)).toBe(true)
  })

  test('the password, the name and the time zone of the sign-up whose link was confirmed are the account’s', async () => {
    const { browser, db, outbox } = install()
    await signUp(browser(), 'Not Vic', malloryPassword, address, 'Mars/Olympus')

    const vic = browser()
    await signUp(vic, 'Vic', vicPassword, address, 'Europe/London')
    expect((await confirm(vic, newestLink(outbox), vicPassword)).headers.get('Location')).toBe('/sign-in')

    expect((await signIn(vic, vicPassword)).headers.get('Location')).toBe('/dashboard')
    expect(pending(db)).toMatchObject({ proven: true, name: 'Vic', timeZone: 'Europe/London' })
    expect(await asksToSignIn(vic)).toBe(false)
  })

  test('an owner who signed up first proves nothing, by either link, for a password someone else signed up with afterwards', async () => {
    const { browser, db, outbox } = install()
    const vic = browser()
    await signUp(vic, 'Vic', vicPassword)
    const mallory = browser()
    await signUp(mallory, 'Not Vic', malloryPassword)

    // Both links are in Vic's mailbox. He types the only password he knows.
    expect(links(outbox)).toHaveLength(2)
    for (const link of [...links(outbox)].reverse()) {
      const refused = await confirm(vic, link, vicPassword)

      expect(refused.headers.get('Location')).toBe(link)
      expect(await passwordError(vic, refused)).toMatch(/sign up again/i)
      expect(pending(db)?.proven).toBe(false)
    }

    // Mallory's password is the pending one, and still signs nobody in.
    const malloryIn = await signIn(mallory, malloryPassword)
    expect(await refusal(mallory, malloryIn)).toMatch(/email not verified/i)
    expect(await asksToSignIn(mallory)).toBe(true)
  })

  test('an owner whose sign-up someone else replaced signs up again and confirms their own password', async () => {
    const { browser, db, outbox } = install()
    const vic = browser()
    await signUp(vic, 'Vic', vicPassword)
    const mallory = browser()
    await signUp(mallory, 'Not Vic', malloryPassword)

    await signUp(vic, 'Vic', vicPassword)
    expect((await confirm(vic, newestLink(outbox), vicPassword)).headers.get('Location')).toBe('/sign-in')
    expect(pending(db)).toMatchObject({ proven: true, name: 'Vic' })

    expect((await signIn(vic, vicPassword)).headers.get('Location')).toBe('/dashboard')
    expect(await refusal(mallory, await signIn(mallory, malloryPassword))).toMatch(/invalid email or password/i)
  })

  test('an older link proves nothing for the password a newer sign-up replaced', async () => {
    const { browser, db, outbox } = install()
    const earlier = 'the password of the first sign-up'
    const later = 'the password of the second sign-up'
    const first = browser()
    await signUp(first, 'Vic', earlier)
    await signUp(first, 'Vic', later)
    const [older = '', newer = ''] = links(outbox)

    const refused = await confirm(first, older, earlier)
    expect(refused.headers.get('Location')).toBe(older)
    expect(await passwordError(first, refused)).toBeDefined()
    expect(pending(db)?.proven).toBe(false)
    // The earlier password is no longer the pending one: it is refused as any wrong password is.
    expect(await refusal(first, await signIn(first, earlier))).toMatch(/invalid email or password/i)

    const second = browser()
    expect((await confirm(second, newer, later)).headers.get('Location')).toBe('/sign-in')
    expect((await signIn(second, later)).headers.get('Location')).toBe('/dashboard')
    expect((await signIn(browser(), earlier)).headers.get('Location')).not.toBe('/dashboard')
  })

  test('no later sign-up for a confirmed address changes its password, its name or its time zone, or sends anything', async () => {
    const { browser, db, outbox } = install()
    const ada = browser()
    await signUp(ada, 'Ada', adaPassword, 'ada@example.com')
    await confirm(ada, newestLink(outbox, 'ada@example.com'), adaPassword)
    const before = pending(db, 'ada@example.com')
    expect(before?.proven).toBe(true)

    // Each from a browser of its own, so the client address's limit stops none of them.
    for (const attempt of [1, 2, 3]) {
      const res = await signUp(browser(), `Imposter ${attempt}`, `imposter password ${attempt}`, 'ada@example.com', 'Mars/Olympus')

      expect(res.headers.get('Location')).toBe('/check-email')
    }

    expect(pending(db, 'ada@example.com')).toEqual(before)
    expect(outbox.verifications).toHaveLength(1)
    const imposter = browser()
    expect(await refusal(imposter, await signIn(imposter, 'imposter password 3', 'ada@example.com'))).toMatch(/invalid email or password/i)
    expect((await signIn(browser(), adaPassword, 'ada@example.com')).headers.get('Location')).toBe('/dashboard')
  })

  test('a sign-up for an unproven address that holds no password changes nothing of its member, and sends nothing', async () => {
    const { browser, db, outbox } = install()
    // A member another door made, as a provider that reports an address it has not proven does: no password is pending.
    db.insert(schema.user).values({ id: 'grace', name: 'Grace', email: 'grace@example.com', emailVerified: false, timeZone: 'America/New_York' }).run()
    const member = () => db.select().from(schema.user).where(eq(schema.user.id, 'grace')).get()
    const before = member()

    expect((await signUp(browser(), 'Not Grace', malloryPassword, 'grace@example.com', 'Mars/Olympus')).headers.get('Location')).toBe('/check-email')

    expect(member()).toEqual(before)
    expect(db.select().from(schema.account).all()).toEqual([])
    expect(outbox.verifications).toEqual([])
  })
})

describe('the page an emailed link opens', () => {
  test('one sign-up, its link and its password confirm the address, and the password check emails no other link', async () => {
    const { browser, db, outbox } = install()
    const visitor = browser()
    expect((await signUp(visitor, 'Vic', vicPassword)).headers.get('Location')).toBe('/check-email')

    const link = newestLink(outbox)
    expect((await page(await visitor.request(link, visit), 'Auth/VerifyEmail')).props.password).toBe(true)
    const confirmed = await confirm(visitor, link, vicPassword)

    expect(confirmed.headers.get('Location')).toBe('/sign-in')
    expect(pending(db)?.proven).toBe(true)
    expect(outbox.verifications).toHaveLength(1)
    // Proving the address signs nobody in: the member signs in next.
    expect(await asksToSignIn(visitor)).toBe(true)
    expect((await signIn(visitor, vicPassword)).headers.get('Location')).toBe('/dashboard')
    expect(await asksToSignIn(visitor)).toBe(false)
  })

  test('a wrong password proves nothing and is shown beside its field, and the right one then confirms', async () => {
    const { browser, db, outbox } = install()
    const visitor = browser()
    await signUp(visitor, 'Vic', vicPassword)
    const link = newestLink(outbox)

    const refused = await confirm(visitor, link, 'not the password')
    expect(refused.headers.get('Location')).toBe(link)
    const shown = await page(await visitor.follow(refused), 'Auth/VerifyEmail')
    expect(shown.props.errors?.password).toMatch(/isn’t the password/i)
    expect(shown.props.token).toBe(new URL(link, 'http://localhost').searchParams.get('token') ?? '')
    expect(pending(db)?.proven).toBe(false)

    expect((await confirm(visitor, link, vicPassword)).headers.get('Location')).toBe('/sign-in')
    expect(pending(db)?.proven).toBe(true)
  })

  test('a JSON client that sends a wrong password gets the 422 every failure gives it, and proves nothing', async () => {
    const { browser, db, outbox } = install()
    await signUp(browser(), 'Vic', vicPassword)
    const token = new URL(newestLink(outbox), 'http://localhost').searchParams.get('token')

    const refused = await browser().request('/verify-email', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password: 'not the password' }),
    })

    expect(refused.status).toBe(422)
    expect((await refused.json()).errors).toEqual({ password: expect.stringMatching(/isn’t the password/i) })
    expect(pending(db)?.proven).toBe(false)
  })

  test('it proves nothing without a password', async () => {
    const { browser, db, outbox } = install()
    const visitor = browser()
    await signUp(visitor, 'Vic', vicPassword)
    const link = newestLink(outbox)
    const token = new URL(link, 'http://localhost').searchParams.get('token')

    for (const fields of [{ token }, { token, password: '' }]) {
      const refused = await visitor.request('/verify-email', send(fields))

      expect(refused.headers.get('Location')).toBe(link)
      expect(await passwordError(visitor, refused)).toBeDefined()
    }
    expect(pending(db)?.proven).toBe(false)
  })

  test('the link a sign-in before confirming emails asks for the password too', async () => {
    const { browser, db, outbox } = install()
    const visitor = browser()
    await signUp(visitor, 'Vic', vicPassword)

    // Signing in with the right password, the address unproven, emails a second link.
    expect(await refusal(visitor, await signIn(visitor, vicPassword))).toMatch(/email not verified/i)
    expect(links(outbox)).toHaveLength(2)
    const link = newestLink(outbox)

    const refused = await confirm(visitor, link, 'not the password')
    expect(refused.headers.get('Location')).toBe(link)
    expect(pending(db)?.proven).toBe(false)

    const other = browser()
    expect((await confirm(other, link, vicPassword)).headers.get('Location')).toBe('/sign-in')
    expect((await signIn(other, vicPassword)).headers.get('Location')).toBe('/dashboard')
    expect(links(outbox)).toHaveLength(2)
  })

  test('a link followed again once its address is confirmed still asks for the password, and signs in only with the account’s', async () => {
    const { browser, db, outbox } = install()
    const visitor = browser()
    await signUp(visitor, 'Vic', vicPassword)
    const link = newestLink(outbox)
    await confirm(visitor, link, vicPassword)
    const before = pending(db)

    const stranger = browser()
    const refused = await confirm(stranger, link, 'not the password')
    expect(refused.headers.get('Location')).toBe(link)
    expect(await passwordError(stranger, refused)).toBeDefined()
    expect(await asksToSignIn(stranger)).toBe(true)

    // The address and its password are what a sign-in takes: this is one.
    const again = await confirm(visitor, link, vicPassword)
    expect(again.headers.get('Location')).toBe('/dashboard')
    expect(await asksToSignIn(visitor)).toBe(false)
    expect(pending(db)).toEqual(before)
    expect(outbox.verifications).toHaveLength(1)
  })

  test('the page of a link that moves a member’s account to a new address asks for no password', async () => {
    const { browser, db, outbox } = install()
    await signUp(browser(), 'Vic', vicPassword)
    await confirm(browser(), newestLink(outbox), vicPassword)
    const member = browser()
    await signIn(member, vicPassword)
    await member.request('/api/auth/change-email', send({ newEmail: 'victor@example.com' }))
    const link = newestLink(outbox, 'victor@example.com')

    const opened = await page(await member.request(link, visit), 'Auth/VerifyEmail')
    expect(opened.props.password).toBe(false)

    // Better Auth moves the account for the session that asked, as before.
    await member.request('/verify-email', send({ token: opened.props.token }))
    expect(db.select({ email: schema.user.email, proven: schema.user.emailVerified }).from(schema.user).all()).toEqual([{ email: 'victor@example.com', proven: true }])
  })
})

describe('the sign-in limits', () => {
  test('each password tried on the confirm page counts against the account’s limit, whichever address tries it', async () => {
    const { browser, db, outbox, limiter } = install()
    await signUp(browser(), 'Vic', vicPassword)
    const link = newestLink(outbox)

    // Five guesses, each from an address of its own, as a botnet's are.
    for (let guess = 1; guess <= 5; guess++) {
      const guesser = browser()

      expect(await passwordError(guesser, await confirm(guesser, link, `guess number ${guess}`))).toMatch(/isn’t the password/i)
    }

    const counts = db.select().from(schema.rateLimit).where(like(schema.rateLimit.key, 'sign-in:%')).all()
    expect(counts.map((row) => row.count)).toEqual([5])

    // The sixth is refused before its password is checked, though it is the right one.
    const sixth = browser()
    const refused = await confirm(sixth, link, vicPassword)
    expect(refused.headers.get('Location')).toBe(link)
    expect(await passwordError(sixth, refused)).toMatch(/too many attempts/i)
    expect(limiter.refused).toEqual([expect.stringMatching(/^sign-in:/)])
    expect(pending(db)?.proven).toBe(false)
  })

  test('each password tried on the confirm page counts against the client address’s limit, whichever account it tries', async () => {
    const { browser, db, outbox, limiter } = install()
    await signUp(browser(), 'Vic', vicPassword)
    await signUp(browser(), 'Ada', adaPassword, 'ada@example.com')
    const vics = newestLink(outbox)
    const adas = newestLink(outbox, 'ada@example.com')

    // Three guesses at each account, so neither account's own limit is reached.
    const guesser = browser()
    const said: Array<string | undefined> = []
    for (const link of [vics, adas, vics, adas, vics, adas]) {
      said.push(await passwordError(guesser, await confirm(guesser, link, 'not the password')))
    }

    expect(said[0]).toMatch(/isn’t the password/i)
    expect(said[5]).toMatch(/too many attempts/i)
    expect(limiter.refused).toEqual([expect.stringMatching(/^address:/)])
    expect(pending(db)?.proven).toBe(false)
    expect(pending(db, 'ada@example.com')?.proven).toBe(false)
  })

  test('a confirmation the address’s limit stops after its password was checked says so beside the password, and proves nothing', async () => {
    const { browser, db, outbox, limiter } = install()
    const visitor = browser()
    // Four calls the address's limit counts: a sign-up, a sign-in before confirming, a sign-up, a wrong password.
    await signUp(visitor, 'Vic', vicPassword)
    await signIn(visitor, vicPassword)
    await signUp(visitor, 'Vic', vicPassword)
    const link = newestLink(outbox)
    await confirm(visitor, link, 'not the password')

    // The fifth checks the right password; the sixth, which would prove the address, is refused.
    const refused = await confirm(visitor, link, vicPassword)
    expect(refused.headers.get('Location')).toBe(link)
    expect(await passwordError(visitor, refused)).toMatch(/too many attempts/i)
    expect(limiter.refused).toEqual([expect.stringMatching(/^address:/)])
    expect(pending(db)?.proven).toBe(false)
  })
})

// The page's action is not what keeps a link from proving an address: Better
// Auth's hooks are, so nothing that reaches Better Auth another way can either.
describe('Better Auth, reached past the page', () => {
  /** Better Auth as the application builds it for one request, called as its own routes would be. */
  const authOf = ({ db, outbox }: Install) => createAuth({ db, outbox })

  const betterAuth = (path: string, body?: Readonly<Record<string, string>>) =>
    new Request(`http://localhost/api/auth${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: 'http://localhost', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

  test('its own verify-email proves nothing for a link alone, through the application’s /api/auth or without it', async () => {
    const installed = install()
    const { browser, db, outbox } = installed
    await signUp(browser(), 'Vic', vicPassword)
    const link = newestLink(outbox)

    const viaApplication = await browser().request(`/api/auth${link}`)
    const direct = await authOf(installed).handler(betterAuth(link))

    expect([viaApplication.status, direct.status]).toEqual([403, 403])
    expect((await direct.json()).code).toBe('PASSWORD_NOT_CHECKED')
    expect(pending(db)?.proven).toBe(false)
  })

  test('a password checked before another sign-up replaced it proves nothing for the replacement', async () => {
    const installed = install()
    const { browser, db, outbox } = installed
    await signUp(browser(), 'Vic', vicPassword)
    const link = newestLink(outbox)
    const auth = authOf(installed)

    // The request checks Vic's password, which is the pending one: right, and the address unproven.
    const checked = await auth.handler(betterAuth('/sign-in/email', { email: address, password: vicPassword }))
    expect(checked.status).toBe(403)

    // Before it follows the link, Mallory's sign-up replaces the pending password.
    await signUp(browser(), 'Not Vic', malloryPassword)

    expect((await auth.handler(betterAuth(link))).status).toBe(403)
    expect(pending(db)?.proven).toBe(false)
  })

  test('a request that checked the pending password proves the address through its verify-email, once', async () => {
    const installed = install()
    const { browser, db, outbox } = installed
    await signUp(browser(), 'Vic', vicPassword)
    const link = newestLink(outbox)
    const auth = authOf(installed)

    await auth.handler(betterAuth('/sign-in/email', { email: address, password: vicPassword }))

    expect((await auth.handler(betterAuth(link))).status).toBe(200)
    expect(pending(db)?.proven).toBe(true)
    // Followed again, by a request that checked nothing, it changes nothing and is answered as before.
    expect((await authOf(installed).handler(betterAuth(link))).status).toBe(200)
    expect(pending(db)?.proven).toBe(true)
  })

  test('a form-encoded sign-up posted to Better Auth replaces nothing and is sent nothing: the hook reads the request’s JSON', async () => {
    const installed = install()
    const { browser, db, outbox } = installed
    await signUp(browser(), 'Vic', vicPassword)
    const before = pending(db)
    const posted = () =>
      new Request('http://localhost/api/auth/sign-up/email', {
        method: 'POST',
        headers: { Origin: 'http://localhost', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ name: 'Not Vic', email: address, password: malloryPassword }).toString(),
      })

    const direct = await authOf(installed).handler(posted())
    const viaApplication = await browser().fetch(posted())

    // Answered as a new sign-up is, with nothing of the pending one changed.
    expect([direct.status, viaApplication.status]).toEqual([200, 200])
    expect(pending(db)).toEqual(before)
    expect(outbox.verifications).toHaveLength(1)
  })

  test('the email-OTP plugin’s verify-email proves nothing for a code alone, as a link alone proves nothing', async () => {
    const { browser, db, outbox } = install()
    await signUp(browser(), 'Not Vic', malloryPassword)
    const stranger = browser()

    const asked = await stranger.request('/api/auth/email-otp/send-verification-otp', send({ email: address, type: 'email-verification' }))
    const code = outbox.codes.filter((sent) => sent.to === address).at(-1)?.code
    const verified = await stranger.request('/api/auth/email-otp/verify-email', send({ email: address, otp: code }))

    expect(asked.status).toBe(200)
    expect(code).toBeString()
    expect(verified.status).toBe(403)
    expect(pending(db)?.proven).toBe(false)
  })
})

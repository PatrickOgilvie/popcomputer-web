/* oxlint-disable effecttsgo/async-function -- Test entrypoints, Better Auth's handler and the PGlite client retain native Promise contracts. */
/**
 * docs/address-hooks.md's `src/proving-addresses.ts`, run as written, on
 * Postgres: the module is taken from the document's fence, beside
 * docs/auth-tables.md's Postgres tables, and given to Better Auth as
 * docs/auth.md's `createAuth` gives it, one Better Auth for each request.
 *
 * tests/better-auth/address-confirmation.test.ts holds the same rules for
 * the fixture's SQLite hooks, through an application's page. These reach
 * Better Auth itself, since the document's hooks are what an application on
 * Postgres copies, and its transactions are not the fixture's statements.
 */

import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import type { PgTable } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/pglite'

const repoRoot = join(import.meta.dir, '..', '..')
const outDir = join(import.meta.dir, '.generated', 'address-hooks')
const SECRET = 'address-hooks-test-secret-with-enough-entropy-0123456789'

/** A document's TypeScript fence whose first line is `firstLine`. */
function fence(document: string, firstLine: string): string {
  const fences = [...readFileSync(join(repoRoot, 'docs', document), 'utf8').matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1] ?? '')
  const found = fences.find((code) => code.startsWith(`${firstLine}\n`))

  if (found === undefined) throw new Error(`docs/${document} has no fence starting "${firstLine}".`)

  return found
}

interface Link {
  readonly user: { readonly email: string }
  readonly token: string
}

/** What docs/address-hooks.md's module exports, as `createAuth` uses it. */
interface DocumentedHooks {
  readonly PASSWORD_NOT_CHECKED: string
  readonly addressOf: (secret: string, token: string) => Promise<string | undefined>
  readonly provingAddresses: (options: { readonly db: unknown; readonly secret: string; readonly sendLink: (link: Link) => Promise<void> }) => {
    readonly password: {
      readonly hash: (password: string) => Promise<string>
      readonly verify: (attempt: { readonly hash: string; readonly password: string }) => Promise<boolean>
    }
    readonly onExistingUserSignUp: (data: { readonly user: { readonly id: string; readonly email: string } }, request?: Request) => Promise<void>
    readonly beforeEmailVerification: (user: { readonly id: string }) => Promise<void>
  }
}

// The application's files the module imports: its tables, and the module itself.
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'auth-schema.ts'), fence('auth-tables.md', '// src/auth-schema.ts'))
writeFileSync(join(outDir, 'schema.ts'), "export * from './auth-schema'\n")
writeFileSync(join(outDir, 'proving-addresses.ts'), fence('address-hooks.md', '// src/proving-addresses.ts'))

const schema: Readonly<Record<string, PgTable>> = await import(join(outDir, 'schema.ts'))
const hooks: DocumentedHooks = await import(join(outDir, 'proving-addresses.ts'))

// docs/auth-tables.md's Postgres tables, as a migration would create the four these tests reach.
const client = new PGlite()
await client.exec(`
  CREATE TABLE "user" (
    id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE, email_verified boolean NOT NULL DEFAULT false,
    image text, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
  );
  CREATE TABLE session (
    id text PRIMARY KEY, expires_at timestamp NOT NULL, token text NOT NULL UNIQUE, created_at timestamp NOT NULL DEFAULT now(),
    updated_at timestamp NOT NULL, ip_address text, user_agent text, user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
  );
  CREATE TABLE account (
    id text PRIMARY KEY, account_id text NOT NULL, provider_id text NOT NULL, user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    access_token text, refresh_token text, id_token text, access_token_expires_at timestamp, refresh_token_expires_at timestamp,
    scope text, password text, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL
  );
  CREATE TABLE verification (
    id text PRIMARY KEY, identifier text NOT NULL, value text NOT NULL, expires_at timestamp NOT NULL,
    created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
  );
`)
const db = drizzle(client, { schema })
const sent: Link[] = []

beforeEach(async () => {
  await client.exec('TRUNCATE "user", session, account, verification CASCADE')
  sent.length = 0
})
afterAll(() => client.close())

/** Better Auth as docs/auth.md's `createAuth` builds it for one request, with that request's hooks. */
function requestAuth(sendOnSignIn = true) {
  const sendLink = async (link: Link) => {
    sent.push(link)
  }
  const proving = hooks.provingAddresses({ db, secret: SECRET, sendLink })

  return betterAuth({
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    secret: SECRET,
    baseURL: 'http://localhost',
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      password: proving.password,
      onExistingUserSignUp: proving.onExistingUserSignUp,
    },
    emailVerification: { sendOnSignIn, sendVerificationEmail: sendLink, beforeEmailVerification: proving.beforeEmailVerification },
    rateLimit: { enabled: false },
    logger: { disabled: true },
  })
}

type Auth = ReturnType<typeof requestAuth>

const posted = (path: string, body: Readonly<Record<string, string>>) =>
  new Request(`http://localhost/api/auth${path}`, {
    method: 'POST',
    headers: { Origin: 'http://localhost', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

const address = 'vic@example.com'
const vicPassword = 'a password vic chose for himself'
const malloryPassword = 'a password mallory chose herself'

/** Each call is a request of its own unless it is given one's Better Auth. */
const signUp = (name: string, password: string, email = address) => requestAuth().handler(posted('/sign-up/email', { name, email, password }))
const signIn = (password: string, auth: Auth = requestAuth()) => auth.handler(posted('/sign-in/email', { email: address, password }))
const follow = (token: string, auth: Auth = requestAuth()) =>
  auth.handler(new Request(`http://localhost/api/auth/verify-email?${new URLSearchParams({ token })}`, { headers: { Origin: 'http://localhost' } }))

function newestToken(): string {
  const link = sent.filter((link) => link.user.email === address).at(-1)

  if (link === undefined) throw new Error(`No link was sent to ${address}.`)

  return link.token
}

/**
 * The page's action, as docs/proving-addresses.md writes it: one request
 * checks the password as a sign-in, which emails no link on that path, then
 * follows the link.
 */
async function confirm(token: string, password: string): Promise<{ readonly checked: number; readonly followed: Response }> {
  const auth = requestAuth(false)
  const checked = await signIn(password, auth)

  return { checked: checked.status, followed: await follow(token, auth) }
}

interface Pending {
  readonly proven: boolean
  readonly name: string
  readonly hash: string | null
}

/** The member as Postgres holds them: whether the address is proven, the name, and the pending password's hash. */
async function pending(email = address): Promise<Pending | undefined> {
  const found = await client.query<Pending>(
    `SELECT u.email_verified AS proven, u.name, a.password AS hash FROM "user" u LEFT JOIN account a ON a.user_id = u.id AND a.provider_id = 'credential' WHERE u.email = $1`,
    [email]
  )

  return found.rows[0]
}

describe("docs/address-hooks.md's hooks, on Postgres", () => {
  test('whoever registered an address first holds nothing once its owner signs up and confirms', async () => {
    await signUp('Not Vic', malloryPassword)
    const mallorys = await pending()
    expect((await signUp('Vic', vicPassword)).status).toBe(200)

    // The address is its latest sign-up's: Vic's password and name replaced Mallory's, and he was sent a link.
    expect(sent).toHaveLength(2)
    expect((await pending())?.name).toBe('Vic')
    expect((await pending())?.hash).not.toBe(mallorys?.hash)

    const { checked, followed } = await confirm(newestToken(), vicPassword)

    // 403 is Better Auth's "email not verified", which only a right password is answered.
    expect([checked, followed.status]).toEqual([403, 200])
    expect((await pending())?.proven).toBe(true)
    expect((await signIn(malloryPassword)).status).toBe(401)
    expect((await signIn(vicPassword)).status).toBe(200)
  })

  test('an owner who signed up first proves nothing, by either link, for a password a stranger signed up with afterwards', async () => {
    await signUp('Vic', vicPassword)
    await signUp('Not Vic', malloryPassword)

    for (const { token } of [...sent].reverse()) {
      const { checked, followed } = await confirm(token, vicPassword)

      expect([checked, followed.status]).toEqual([401, 403])
      expect((await followed.json()).code).toBe(hooks.PASSWORD_NOT_CHECKED)
    }
    expect((await pending())?.proven).toBe(false)
    // Mallory's password is the pending one, and signs no one in.
    expect((await signIn(malloryPassword)).status).toBe(403)
  })

  test('a link alone proves nothing', async () => {
    await signUp('Vic', vicPassword)

    const followed = await follow(newestToken())

    expect(followed.status).toBe(403)
    expect((await followed.json()).code).toBe(hooks.PASSWORD_NOT_CHECKED)
    expect((await pending())?.proven).toBe(false)
  })

  test('a password checked before another sign-up replaced it proves nothing for the replacement', async () => {
    await signUp('Vic', vicPassword)
    const token = newestToken()
    const auth = requestAuth()
    expect((await signIn(vicPassword, auth)).status).toBe(403)

    await signUp('Not Vic', malloryPassword)

    expect((await follow(token, auth)).status).toBe(403)
    expect((await pending())?.proven).toBe(false)
  })

  test('no later sign-up for a proven address changes its password or its name, or is sent anything', async () => {
    await signUp('Vic', vicPassword)
    await confirm(newestToken(), vicPassword)
    const before = await pending()
    expect(before?.proven).toBe(true)

    expect((await signUp('Not Vic', malloryPassword)).status).toBe(200)

    expect(await pending()).toEqual(before)
    expect(sent).toHaveLength(1)
    expect((await signIn(malloryPassword)).status).toBe(401)
  })

  test('a sign-up for an unproven address that holds no password changes nothing of its member, and is sent nothing', async () => {
    await client.query(`INSERT INTO "user" (id, name, email) VALUES ('grace', 'Grace', $1)`, [address])

    expect((await signUp('Not Grace', malloryPassword)).status).toBe(200)

    expect(await pending()).toEqual({ proven: false, name: 'Grace', hash: null })
    expect(sent).toEqual([])
  })

  test('addressOf reads the address of a link this application signed, and of no other token', async () => {
    await signUp('Vic', vicPassword)

    expect(await hooks.addressOf(SECRET, newestToken())).toBe(address)
    expect(await hooks.addressOf('another-secret-with-enough-entropy-0123456789abcdef', newestToken())).toBeUndefined()
    expect(await hooks.addressOf(SECRET, 'not a token')).toBeUndefined()
  })
})

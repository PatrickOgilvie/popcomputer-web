# The hooks that prove an address

[Proving an address](proving-addresses.md) rests on three of Better Auth's
hooks, which [`createAuth`](auth.md#better-auths-client) takes from a module
of the application's own. `password` remembers what this request hashed and
matched; `onExistingUserSignUp` gives an address not yet proven to its latest
sign-up; and `beforeEmailVerification` lets Better Auth prove an address only
for a request whose password is still the account's.

```ts
// src/proving-addresses.ts
import { APIError, createEmailVerificationToken } from 'better-auth/api'
import { hashPassword, verifyJWT, verifyPassword } from 'better-auth/crypto'
import { and, eq } from 'drizzle-orm'
import { Option, Schema as S } from 'effect'
import type { Database } from './db'
import * as schema from './schema'

/** What a link is refused with when its request checked no password that is still the account's. */
export const PASSWORD_NOT_CHECKED = 'PASSWORD_NOT_CHECKED'

const decodeLink = S.decodeUnknownOption(S.Struct({ email: S.String }))
const decodeSignUp = S.decodeUnknownOption(S.Struct({ name: S.String, password: S.String }))

/** The address a link's token was emailed to, when this application signed it within the hour. */
export const addressOf = async (secret: string, token: string): Promise<string | undefined> =>
  Option.getOrUndefined(Option.map(decodeLink(await verifyJWT(token, secret)), (link) => link.email))

export interface ProvingAddresses {
  readonly db: Database
  readonly secret: string
  readonly sendLink: (link: { readonly user: { readonly email: string }; readonly token: string }) => Promise<void>
}

export function provingAddresses({ db, secret, sendLink }: ProvingAddresses) {
  // This request's alone: the password it hashed, and the hash its password matched.
  let hashed: { readonly password: string; readonly hash: string } | undefined
  let matched: string | undefined
  const member = (id: string) => eq(schema.user.id, id)
  const credential = (userId: string) => and(eq(schema.account.userId, userId), eq(schema.account.providerId, 'credential'))

  return {
    password: {
      hash: async (password: string) => {
        const hash = await hashPassword(password)
        hashed = { password, hash }

        return hash
      },
      verify: async (attempt: { readonly hash: string; readonly password: string }) => {
        const matches = await verifyPassword(attempt)
        if (matches) matched = attempt.hash

        return matches
      },
    },
    // A sign-up for a registered address. Not yet proven, the address is this
    // sign-up's: its password and name replace the pending ones, and it is
    // sent a link. Proven, or with no password to replace, nothing changes.
    onExistingUserSignUp: async ({ user }: { readonly user: { readonly id: string; readonly email: string } }, request?: Request) => {
      const signUp = Option.getOrUndefined(decodeSignUp(await request?.json().catch(() => undefined)))
      if (signUp === undefined) return

      const password = hashed?.password === signUp.password ? hashed.hash : await hashPassword(signUp.password)
      const updatedAt = new Date()
      const replaced = await db.transaction(async (tx) => {
        // The member's row is locked first, as beforeEmailVerification locks it.
        const [pending] = await tx.select({ proven: schema.user.emailVerified }).from(schema.user).where(member(user.id)).for('update')
        if (pending === undefined || pending.proven) return false

        const accounts = await tx.update(schema.account).set({ password, updatedAt }).where(credential(user.id)).returning({ id: schema.account.id })
        if (accounts.length > 0) await tx.update(schema.user).set({ name: signUp.name, updatedAt }).where(member(user.id))

        return accounts.length > 0
      })

      if (replaced) await sendLink({ user, token: await createEmailVerificationToken(secret, user.email, undefined, undefined, { userId: user.id }) })
    },
    // Better Auth is about to prove the address for whoever sent the link's
    // token. This proves it instead, only while the hash this request's
    // password matched is still the account's.
    beforeEmailVerification: async (user: { readonly id: string }) => {
      const hash = matched
      const proven = hash !== undefined && await db.transaction(async (tx) => {
        await tx.select({ id: schema.user.id }).from(schema.user).where(member(user.id)).for('update')
        const [account] = await tx.select({ password: schema.account.password }).from(schema.account).where(credential(user.id))
        if (account?.password !== hash) return false

        await tx.update(schema.user).set({ emailVerified: true, updatedAt: new Date() }).where(member(user.id))

        return true
      })

      if (!proven) throw new APIError('FORBIDDEN', { code: PASSWORD_NOT_CHECKED, message: 'Enter the password of the latest sign-up for this address to confirm it.' })
    },
  }
}
```

- **One Better Auth for each request.** `setupWeb` calls `auth.client` for
  each request, so `hashed` and `matched` hold one request's passwords. Never
  keep the Better Auth these hooks belong to for the isolate: a request
  would then prove an address with a password another request checked.
- **Every field the sign-up form sets** is the latest sign-up's: replace each
  as `name` is replaced here, and only beside a password that was replaced, so
  a member who signed up another way, with no password, is never renamed.
- **One address at a time.** Each hook locks the member's row before it
  reads, so a sign-up and a confirmation of one address run one after the
  other: a password checked before a sign-up replaced it proves nothing.
- **The sign-up is read from the request's JSON,** as `betterAuthRedirect`
  sends it. A form-encoded sign-up posted to `/api/auth` replaces nothing
  and is sent nothing.
- **Every plugin that proves an address runs the hook.** The email-OTP
  plugin's `verify-email` is refused for a code alone, as a link alone is.
  Its sign-in by a code, as a magic link's, is the mailbox's own proof, and
  revokes a password nobody has proven.

## On Cloudflare D1

D1 has no interactive transactions, and runs one write at a time, so each
hook is one guarded write there. `onExistingUserSignUp` sends `db.batch` the
first two statements, and the link when the first returns a row;
`beforeEmailVerification` sends the third, and refuses when it returns none:

```sql
UPDATE account SET password = ?1, updated_at = ?4 WHERE user_id = ?2 AND provider_id = 'credential'
  AND EXISTS (SELECT 1 FROM "user" WHERE id = ?2 AND email_verified = 0) RETURNING id;
UPDATE "user" SET name = ?3, updated_at = ?4 WHERE id = ?2 AND email_verified = 0
  AND EXISTS (SELECT 1 FROM account WHERE user_id = ?2 AND provider_id = 'credential');

UPDATE "user" SET email_verified = 1, updated_at = ?3 WHERE id = ?1
  AND EXISTS (SELECT 1 FROM account WHERE user_id = ?1 AND provider_id = 'credential' AND password = ?2)
  RETURNING id;
```

With Drizzle each is `db.update(table).set(...).where(and(..., exists(db.select(...))))`,
the first and third ending `.returning({ id })`.

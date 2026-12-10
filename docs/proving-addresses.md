# Proving an address

[`createAuth`](auth.md#better-auths-client) signs no one in by a password whose address nobody has proven,
and proves an address only for the password typed with its emailed link.
Signing up sets no session: Better Auth emails the link `sendEmail` delivers,
to `paths.verifyEmail`, and the sign-up action redirects to a page asking the
visitor to check their inbox; a password sign-in before then is refused as
`Email not verified`, and sends a new link. A sign-up for a registered address
is answered as a new one is, so the form tells no one who has an account. Two
sign-ups for one new address at once are both answered as new, and a sign-up
that failed after Better Auth wrote its user, when its password's account
could not be written, removes that user, so the address can sign up again. The
mailer is the application's own: `src/email.ts` exports `sendEmail(env, { to,
subject, text })`, which calls its mail provider's API.

Anyone can sign up with an address they do not hold, so a link in its mailbox
says only that someone pressed its button, not whose password they meant to
confirm. Three rules settle whose:

- **An address not yet proven belongs to its latest sign-up.** A sign-up for
  it replaces the pending password and name, and is sent its own link. A
  proven address's account is never touched, and gets no email.
- **The link's page asks for the password its sign-up chose,** and proves the
  address only when that password is the pending one. A mail scanner's fetch
  of the link proves nothing, and neither does its button without the password.
- **Better Auth refuses a link alone.** Its `beforeEmailVerification` proves
  the address in the write that checks the password this request matched is
  still the account's, so no way to its `verify-email`, the page's action or
  `/api/auth`, proves one without it.

Whoever registers someone else's address first holds nothing once its owner
signs up and confirms. An owner who signed up first never confirms a password
a stranger signed up with afterwards: no link in the mailbox takes the
owner's password, and the page tells them to sign up again.
[The hooks that prove an address](address-hooks.md) shows the first and third
rule, as `createAuth` takes them; the second is the page's action.

## The page's action

The page posts the link's token with the password. The action checks the
password as a sign-in, so [`auth.signInLimits`](auth.md#limiting-password-guessing)
counts each try against the account and the client's address, then has
Better Auth prove the address:

```ts
// src/actions/verify-email.ts
import { Effect, Redacted, Result, Schema as S } from 'effect'
import { action, flash, invalid, prefersJson, redirect, render, validateRequest, ValidationError } from '@popcomputer/web/effect'
import { betterAuthCall, betterAuthRedirect } from '@popcomputer/web/auth'
import { href } from '@popcomputer/web/paths'
import { currentPassword, requiredString } from '@popcomputer/web/schema'
import { env } from '../env'
import { paths } from '../paths'
import { addressOf, PASSWORD_NOT_CHECKED } from '../proving-addresses'

const Link = S.Struct({ token: requiredString })
const ConfirmAddress = S.Struct({ token: requiredString, password: currentPassword })
const expired = (error: ValidationError) =>
  Effect.flatMap(prefersJson, (json) => (json ? Effect.fail(error) : redirect(href(paths.login, {}, { error: 'link_expired' }))))
const notTheSignUps = 'That isn’t the password of the latest sign-up for this address. Check it, or sign up again to choose a new one.'
const tooMany = (seconds: number | undefined) => `Too many attempts. Try again in ${seconds ?? 60} seconds.`

export const showVerifyEmail = action(
  Effect.gen(function* () {
    const input = yield* validateRequest(Link)

    return yield* render('Auth/VerifyEmail', input)
  }).pipe(Effect.catchTag('ValidationError', expired))
)

// The posted token and the address it was emailed to. A token this application
// did not sign within the hour is refused before any password is looked at.
const postedLink = Effect.gen(function* () {
  const { token } = yield* validateRequest(Link)
  const secret = yield* env.config.BETTER_AUTH_SECRET
  const address = yield* Effect.promise(() => addressOf(Redacted.value(secret), token))

  return address === undefined ? yield* invalid({ token: 'This link has expired.' }) : { token, address }
}).pipe(Effect.map((link) => Result.succeed(link)), Effect.catchTag('ValidationError', (error) => Effect.succeed(Result.fail(error))))

export const verifyEmail = action(
  Effect.gen(function* () {
    const link = yield* postedLink
    if (Result.isFailure(link)) return yield* expired(link.failure)

    const { token, address } = link.success
    // A refused password goes back to the link's own page, whatever Referer the browser sent.
    const page = href(paths.verifyEmail, {}, { token })
    const refused = (password: string) => new ValidationError({ errors: { password }, redirectTo: page })
    const input = yield* validateRequest(ConfirmAddress, { redirectTo: page })

    // Refused as EMAIL_NOT_VERIFIED, the password is the pending one. Accepted,
    // the address was proven before, and this is its account's sign-in.
    const password = yield* betterAuthCall('signInEmail', { body: { email: address, password: input.password } }, {
      errors: (error) => ({ code: error.code }),
    }).pipe(
      Effect.as('signed in' as const),
      Effect.catchTags({
        ValidationError: (error) => (error.errors.code === 'EMAIL_NOT_VERIFIED' ? Effect.succeed('matches' as const) : Effect.fail(refused(notTheSignUps))),
        AuthRateLimitError: (error) => Effect.fail(refused(tooMany(error.retryAfterSeconds))),
      })
    )
    if (password === 'signed in') return yield* redirect(paths.dashboard)

    // The hook refuses a password a sign-up replaced since it was checked; any other refusal is the link's.
    return yield* betterAuthRedirect('verifyEmail', { query: { token } }, {
      redirectTo: paths.login,
      errors: (error) => (error.code === PASSWORD_NOT_CHECKED ? { password: notTheSignUps } : { form: error.message }),
    }).pipe(
      Effect.tap(() => flash('success', 'Your email address is confirmed. Sign in to continue.')),
      Effect.catchTags({
        ValidationError: (error) => (error.errors.password === undefined ? expired(error) : Effect.fail(refused(error.errors.password))),
        AuthRateLimitError: (error) => Effect.fail(refused(tooMany(error.retryAfterSeconds))),
      })
    )
  })
)
```

Register both for everyone, `routes.get(paths.verifyEmail, showVerifyEmail)`
and `.post(paths.verifyEmail, verifyEmail)`, and give `createAuth`
`sendOnSignIn: false` on this path, as the Quick start's `auth.client` does,
so the password's check emails no second link. A link that expired, after an
hour, lands on the sign-in page with `?error=`, and a [JSON client](json.md)
gets the 422, never a redirect to sign in. Email this page's link, not Better
Auth's own `url`.

## The page

Its props are `'Auth/VerifyEmail': S.Struct({ token: S.String })`. A refused
password comes back to it as `errors.password`:

```tsx
// src/pages/Auth/VerifyEmail.tsx
import { useForm } from '@inertiajs/react'
import type { WebPage } from '@popcomputer/web/react'
import { paths } from '../../paths'

const VerifyEmail: WebPage<'Auth/VerifyEmail'> = ({ token }) => {
  const form = useForm({ token, password: '' })

  return (
    <form onSubmit={(event) => { event.preventDefault(); form.post(paths.verifyEmail) }}>
      <label>
        The password you chose when you signed up
        <input type="password" autoComplete="current-password" value={form.data.password} onChange={(event) => form.setData('password', event.target.value)} />
      </label>
      {form.errors.password && <p role="alert">{form.errors.password}</p>}

      <button type="submit" disabled={form.processing}>Confirm my email address</button>
    </form>
  )
}

export default VerifyEmail
```

## A link that moves an account

A link Better Auth's `user.changeEmail` sends to a new address confirms no
sign-up. An application that turns it on reads the token's `updateTo` beside
its `email`, and posts such a token straight to
`betterAuthRedirect('verifyEmail', ...)`, with no password. It completes only
signed in to the account that asked: signed out, Better Auth would move that
account to the address of whoever follows it, so the framework sends them to
sign in.

## What remains

- Someone who keeps signing up for an address not yet proven keeps replacing
  its pending password. That delays its owner, whose password the page
  refuses until they sign up again, and takes over nothing: no password
  signs in before the address is proven, and none is replaced after.
- A confirmation spends two calls the client address's limit counts, the
  password's check and the proof. A visitor at the limit may have the first
  let through and the second refused: the page says so, and the button
  confirms once the limit's period has passed.
- Each password the page checks counts against the account, the right one
  too, until a sign-in succeeds or the count's window ends.

Without `requireEmailVerification`, someone who registers another person's
address first is signed in, and keeps what the owner's magic-link or provider
sign-in does not revoke: a two-factor challenge or a password sign-in under
way. Leave `autoSignInAfterVerification` off: following a link signs nobody in.

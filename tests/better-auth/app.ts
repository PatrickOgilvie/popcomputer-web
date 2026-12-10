/**
 * The application the seam tests drive: registered as docs/ registers
 * one, with each Better Auth flow written the way docs/ tells an agent
 * to write it.
 */

import { and, eq } from 'drizzle-orm'
import { Effect, Layer, Result, Schema as S } from 'effect'
import { Hono } from 'hono'
import { setupWeb } from '../../src/setup.js'
import { action } from '../../src/effect/action.js'
import { RequireAuthLayer, RequireGuestLayer } from '../../src/effect/auth.js'
import { authorize } from '../../src/effect/services.js'
import { bound } from '../../src/effect/binding.js'
import { dbMutation, dbQuery } from '../../src/effect/database.js'
import { invalid, json, notFound, prefersJson, redirect, render } from '../../src/effect/responses.js'
import { ValidationError } from '../../src/effect/errors.js'
import { validateRequest } from '../../src/effect/validation.js'
import { href } from '../../src/paths.js'
import { betterAuthCall, betterAuthHandler, betterAuthLogoutAction, betterAuthRedirect, betterAuthSession, type RateLimiter, type SignInLimitsConfig } from '../../src/auth.js'
import { currentPassword, email, password, requiredString, tableSchema } from '../../src/schema.js'
import { createAuth, linkOf, loadedOnFirstUse, PASSWORD_NOT_CHECKED, schema, type CreateAuthOptions, type Outbox, type TestDatabase } from './fixture.js'

export interface Bindings {
  readonly OUTBOX: Outbox
  readonly SESSION?: CreateAuthOptions['session']
  /** The origin emailed links name, a declared var as docs/setup.md declares it. */
  readonly APP_URL?: string
  /** Load Better Auth on first use, as an application keeping it out of Worker startup does; `'with-context'` forwards its `$context`. */
  readonly LAZY?: boolean | 'with-context'
  /** Check sign-ups' passwords against Have I Been Pwned. */
  readonly PWNED?: boolean
  /** The Rate Limiting binding `limited`'s sign-in limits count on, as docs/auth.md declares it. */
  readonly SIGN_IN_LIMITER?: RateLimiter
}

/** A site whose forms setupWeb's cross-site check accepts, and Better Auth's trusted origins leave out. */
export const PARTNER_ORIGIN = 'https://partner.example'

export const paths = {
  home: '/',
  signUp: '/sign-up',
  checkEmail: '/check-email',
  verifyEmail: '/verify-email',
  signIn: '/sign-in',
  signInAcme: '/sign-in/acme',
  twoFactor: '/two-factor',
  enableTwoFactor: '/two-factor/enable',
  magicLink: '/magic-link',
  magicLinkVerify: '/magic-link/verify',
  dashboard: '/dashboard',
  me: '/me',
  organizations: '/organizations',
  organization: '/organizations/{organization}',
  organizationInvitations: '/organizations/{organization}/invitations',
  organizationActivate: '/organizations/{organization}/activate',
  invitationAccept: '/invitations/{invitationId}/accept',
  banUser: '/admin/users/{userId}/ban',
  impersonateUser: '/admin/users/{userId}/impersonate',
  signOut: '/sign-out',
  authApi: '/api/auth/*',
} as const

/** The application, with docs/setup.md's sign-in limits when `signInLimits` gives them. */
const application = (signInLimits?: SignInLimitsConfig<'SIGN_IN_LIMITER'>) => setupWeb(new Hono<{ Bindings: Bindings }>(), {
  version: '1',
  render: (page) => JSON.stringify(page),
  // Each test gives its own database through testEnv's `database`.
  database: (): TestDatabase => {
    throw new Error('The seam tests give each request its database through testEnv.')
  },
  schema,
  paths,
  // Another site the app lets post, which Better Auth itself doesn't trust.
  security: { verifyOrigin: { allowedOrigins: [PARTNER_ORIGIN] } },
  bindings: { organization: schema.organization },
  auth: {
    client: (c, { db }) => {
      const create = () => createAuth({
        db,
        outbox: c.env.OUTBOX,
        session: c.env.SESSION,
        baseURL: c.env.APP_URL,
        checkPwned: c.env.PWNED === true,
        // The page that confirms an address checks its password as a sign-in, which emails no second link.
        sendOnSignIn: c.req.path !== paths.verifyEmail,
      })

      return c.env.LAZY === undefined || c.env.LAZY === false ? create() : loadedOnFirstUse(create, { context: c.env.LAZY === 'with-context' })
    },
    session: betterAuthSession(tableSchema(schema.user), tableSchema(schema.session)),
    signInLimits,
    signInPath: paths.signIn,
    homePath: paths.dashboard,
  },
})

/** The application the seam suite drives, which meets Better Auth without the framework's sign-in limits. */
export const web = application()

/**
 * The same application as docs/setup.md registers one, its sign-ins limited:
 * the address-confirmation tests count against the limits, and give each
 * request the binding. Every route below is registered on both.
 */
export const limited = application({ limiter: 'SIGN_IN_LIMITER', table: schema.rateLimit })

declare module '../../src/effect/register.js' {
  interface Register {
    web: typeof web
  }
}

export const { app, routes } = web

const SignUp = S.Struct({ name: requiredString, email, password: password({ min: 10 }), timeZone: requiredString })
const SignIn = S.Struct({ email, password: currentPassword })

const signUp = action(Effect.gen(function* () {
  const input = yield* validateRequest(SignUp)

  // Signs nobody in: Better Auth emails the link whose page, given this sign-up's password, proves the address.
  return yield* betterAuthRedirect('signUpEmail', { body: input }, {
    redirectTo: paths.checkEmail,
    errors: (error) => ({ email: error.message }),
  })
}))

const VerifyLink = S.Struct({ token: requiredString })
const ConfirmAddress = S.Struct({ token: requiredString, password: currentPassword })
// A page visit is sent to sign in, which says the link expired; a JSON client gets the failure, as every one does.
const expired = (error: ValidationError) =>
  Effect.flatMap(prefersJson, (json) => (json ? Effect.fail(error) : redirect(href(paths.signIn, {}, { error: 'link_expired' }))))

/**
 * The emailed link's page, whose button posts the token back with the
 * password its sign-up chose: a fetch of the link proves nothing, and neither
 * does a person who holds the link and did not choose the password. The page
 * of a link that moves a member's account to a new address asks for none:
 * Better Auth moves it only for the session that asked.
 */
const showVerifyEmail = action(Effect.gen(function* () {
  const { token } = yield* validateRequest(VerifyLink)
  const link = yield* Effect.promise(() => linkOf(token))

  return yield* render('Auth/VerifyEmail', { token, password: link?.updateTo === undefined })
}).pipe(Effect.catchTag('ValidationError', expired)))

/**
 * The posted link: its token, and what the token says. One this application
 * did not sign within the hour is refused as a missing one is, before any
 * password is looked at, so the page checks passwords only for someone who
 * holds a link to the address. The refusal is a value, for the action to
 * answer as an expired link and not as a form's mistake.
 */
const postedLink = Effect.gen(function* () {
  const { token } = yield* validateRequest(VerifyLink)
  const link = yield* Effect.promise(() => linkOf(token))

  return link === undefined ? yield* invalid({ token: 'This link has expired.' }) : { token, address: link.email, moves: link.updateTo !== undefined }
}).pipe(
  Effect.map((link) => Result.succeed(link)),
  Effect.catchTag('ValidationError', (error) => Effect.succeed(Result.fail(error)))
)

const notTheSignUps = 'That isn’t the password of the latest sign-up for this address. Check it, or sign up again to choose a new one.'
const tooMany = (seconds: number | undefined) => `Too many attempts. Try again in ${seconds ?? 60} seconds.`

/**
 * The page's button: it proves the address for the password typed with it,
 * and signs nobody in. A link alone proves nothing, so whoever registered
 * someone else's address holds nothing when its owner follows a link, and a
 * sign-up made after the owner's is never confirmed by the owner.
 *
 * The password is checked as a sign-in, by Better Auth against the pending
 * one, so auth.signInLimits counts each try against the account and the
 * client's address as it counts a sign-in. A sign-in refused as
 * EMAIL_NOT_VERIFIED had the right password: then Better Auth proves the
 * address, and the fixture's beforeEmailVerification lets it only while that
 * password is still the account's.
 */
const verifyEmail = action(Effect.gen(function* () {
  const link = yield* postedLink
  if (Result.isFailure(link)) return yield* expired(link.failure)

  const { token, address, moves } = link.success
  // A member's move to a new address, which Better Auth completes only for the session that asked.
  if (moves) {
    return yield* betterAuthRedirect('verifyEmail', { query: { token } }, { redirectTo: paths.signIn }).pipe(Effect.catchTag('ValidationError', expired))
  }

  // A refused password goes back to the link's own page, whatever Referer the browser sent.
  const page = href(paths.verifyEmail, {}, { token })
  const refused = (password: string) => new ValidationError({ errors: { password }, redirectTo: page })
  const input = yield* validateRequest(ConfirmAddress, { redirectTo: page })

  const password = yield* betterAuthCall('signInEmail', { body: { email: address, password: input.password } }, {
    errors: (error) => ({ code: error.code }),
  }).pipe(
    Effect.map((result) => ('twoFactorRedirect' in result ? 'asked for a code' as const : 'signed in' as const)),
    Effect.catchTags({
      ValidationError: (error) => (error.errors.code === 'EMAIL_NOT_VERIFIED' ? Effect.succeed('matches' as const) : Effect.fail(refused(notTheSignUps))),
      AuthRateLimitError: (error) => Effect.fail(refused(tooMany(error.retryAfterSeconds))),
    })
  )
  // The address was proven before, and the password is its account's: that sign-in stands.
  if (password === 'asked for a code') return yield* redirect(paths.twoFactor)
  if (password === 'signed in') return yield* redirect(paths.dashboard)

  // A sign-up that replaced the password since it was checked is refused by
  // beforeEmailVerification, and answered as a password that is not the
  // sign-up's, which it no longer is; any other refusal is the link's. This
  // is the request's second call the address's limit counts, so the limit
  // may stop it though it let the password's check through.
  return yield* betterAuthRedirect('verifyEmail', { query: { token } }, {
    redirectTo: paths.signIn,
    errors: (error) => (error.code === PASSWORD_NOT_CHECKED ? { password: notTheSignUps } : { form: error.message }),
  }).pipe(
    Effect.catchTags({
      ValidationError: (error) => (error.errors.password === undefined ? expired(error) : Effect.fail(refused(error.errors.password))),
      AuthRateLimitError: (error) => Effect.fail(refused(tooMany(error.retryAfterSeconds))),
    })
  )
}))

const signIn = action(Effect.gen(function* () {
  const input = yield* validateRequest(SignIn)

  return yield* betterAuthRedirect('signInEmail', { body: input }, {
    // A member with two-factor on is asked for a code before being signed in.
    redirectTo: (result) => ('twoFactorRedirect' in result ? paths.twoFactor : paths.dashboard),
    errors: (error) => ({ email: error.message }),
  })
}))

const verifyTwoFactor = action(Effect.gen(function* () {
  const input = yield* validateRequest(S.Struct({ code: requiredString }))

  return yield* betterAuthRedirect('verifyBackupCode', { body: input }, {
    redirectTo: paths.dashboard,
    errors: (error) => ({ code: error.message }),
  })
}))

const enableTwoFactor = action(Effect.gen(function* () {
  yield* authorize()
  const input = yield* validateRequest(S.Struct({ password: currentPassword }))
  const enrolment = yield* betterAuthCall('enableTwoFactor', { body: input }, {
    errors: (error) => ({ password: error.message }),
  })

  return yield* json({ backupCodes: 'backupCodes' in enrolment ? enrolment.backupCodes : [] })
}))

const signInWithAcme = action(betterAuthRedirect('signInSocial', { body: { provider: 'acme', callbackURL: paths.dashboard } }, {
  redirectTo: (result) => result.url ?? paths.signIn,
}))

const sendMagicLink = action(Effect.gen(function* () {
  const input = yield* validateRequest(S.Struct({ email }))
  yield* betterAuthCall('signInMagicLink', { body: input })

  return yield* redirect(paths.home)
}))

/**
 * The emailed sign-in link's page, whose button posts the token back: Better
 * Auth's token signs in once, whoever sends it, so a mail scanner's fetch of
 * the link must not.
 */
const showMagicLink = action(Effect.gen(function* () {
  const input = yield* validateRequest(VerifyLink)

  return yield* render('Auth/MagicLink', input)
}).pipe(Effect.catchTag('ValidationError', () => render('Auth/LinkExpired'))))

const verifyMagicLink = action(Effect.gen(function* () {
  const input = yield* validateRequest(VerifyLink)

  return yield* betterAuthRedirect('magicLinkVerify', { query: input }, { redirectTo: paths.dashboard })
}).pipe(Effect.catchTag('ValidationError', () => render('Auth/LinkExpired'))))

/** The application's own record of each member, made on their first visit however they signed up. */
const EnsureProfile = Layer.effectDiscard(Effect.gen(function* () {
  const auth = yield* authorize()
  const [existing] = yield* dbQuery((db) => db.select().from(schema.profile).where(eq(schema.profile.userId, auth.user.id)).limit(1))

  if (existing === undefined) {
    yield* dbMutation((db) =>
      db.insert(schema.profile).values({ userId: auth.user.id, displayName: auth.user.name }).onConflictDoNothing()
    )
  }
}))

const me = action(Effect.gen(function* () {
  const auth = yield* authorize()

  return yield* json({
    id: auth.user.id,
    email: auth.user.email,
    role: auth.user.role,
    timeZone: auth.user.timeZone,
    activeOrganizationId: auth.session.activeOrganizationId,
    impersonatedBy: auth.session.impersonatedBy,
  })
}))

const createOrganization = action(Effect.gen(function* () {
  yield* authorize()
  const input = yield* validateRequest(S.Struct({ name: requiredString, slug: requiredString }))
  const created = yield* betterAuthCall('createOrganization', { body: input }, {
    errors: (error) => ({ slug: error.message }),
  })

  return yield* redirect(paths.organization, { organization: created.id })
}))

/** The signed-in member's role in the bound organization; one who is not a member is told it does not exist. */
const membership = Effect.gen(function* () {
  const auth = yield* authorize()
  const organization = yield* bound('organization')
  const [row] = yield* dbQuery((db) =>
    db.select().from(schema.member)
      .where(and(eq(schema.member.organizationId, organization.id), eq(schema.member.userId, auth.user.id)))
      .limit(1)
  )

  if (row === undefined) return yield* notFound('Organization')

  return { organization, role: row.role }
})

const showOrganization = action(Effect.gen(function* () {
  const { organization, role } = yield* membership

  return yield* render('Organizations/Show', { organization: { id: organization.id, name: organization.name }, role })
}))

const inviteMember = action(Effect.gen(function* () {
  const { organization } = yield* membership
  const input = yield* validateRequest(S.Struct({ email, role: S.Literals(['member', 'admin']) }))

  yield* betterAuthCall('createInvitation', { body: { ...input, organizationId: organization.id } }, {
    errors: (error) => ({ email: error.message }),
  })

  return yield* redirect(paths.organization, { organization: organization.id })
}))

const acceptInvitation = action(Effect.gen(function* () {
  yield* authorize()
  const input = yield* validateRequest(S.Struct({ invitationId: requiredString }))
  const accepted = yield* betterAuthCall('acceptInvitation', { body: input })

  return yield* redirect(paths.organization, { organization: accepted.member.organizationId })
}))

const activateOrganization = action(Effect.gen(function* () {
  const { organization } = yield* membership

  return yield* betterAuthRedirect('setActiveOrganization', { body: { organizationId: organization.id } }, { redirectTo: paths.me })
}))

const banUser = action(Effect.gen(function* () {
  yield* authorize((auth) => auth.user.role === 'admin')
  const input = yield* validateRequest(S.Struct({ userId: requiredString }))
  yield* betterAuthCall('banUser', { body: input })

  return yield* redirect(paths.dashboard)
}))

const impersonateUser = action(Effect.gen(function* () {
  yield* authorize((auth) => auth.user.role === 'admin')
  const input = yield* validateRequest(S.Struct({ userId: requiredString }))

  return yield* betterAuthRedirect('impersonateUser', { body: input }, { redirectTo: paths.me })
}))

for (const { routes } of [web, limited]) {
  routes
    .provide(RequireGuestLayer)
    .get(paths.signIn, action(render('Auth/SignIn')))
    .post(paths.signIn, signIn)
    .post(paths.signUp, signUp)
    .get(paths.checkEmail, action(render('Auth/CheckEmail')))
    .post(paths.signInAcme, signInWithAcme)
    .post(paths.twoFactor, verifyTwoFactor)
    .post(paths.magicLink, sendMagicLink)
    .get(paths.magicLinkVerify, showMagicLink)
    .post(paths.magicLinkVerify, verifyMagicLink)

  routes
    .provide(RequireAuthLayer)
    .provide(EnsureProfile)
    .get(paths.dashboard, action(render('Dashboard')))
    .get(paths.me, me)

  routes
    .get(paths.home, action(render('Home')))
    .get(paths.verifyEmail, showVerifyEmail)
    .post(paths.verifyEmail, verifyEmail)
    .post(paths.enableTwoFactor, enableTwoFactor)
    .post(paths.organizations, createOrganization)
    .get(paths.organization, showOrganization)
    .post(paths.organizationInvitations, inviteMember)
    .post(paths.organizationActivate, activateOrganization)
    .post(paths.invitationAccept, acceptInvitation)
    .post(paths.banUser, banUser)
    .post(paths.impersonateUser, impersonateUser)
    .post(paths.signOut, betterAuthLogoutAction({ redirectTo: paths.home }))
    // Visitors set their time zone on the sign-up form, whose action checks it, not through Better Auth's API.
    .all(paths.authApi, betterAuthHandler({ settable: [] }))
}

// @ts-expect-error The registered Better Auth declares timeZone, which a visitor may set: settable names those the API may set.
void betterAuthHandler()
// @ts-expect-error settable names only the fields a visitor may set: role is the admin plugin's, never input.
void betterAuthHandler({ settable: ['role'] })
// @ts-expect-error phoneNumberVerified is the phone-number plugin's, never input.
void betterAuthHandler({ settable: ['phoneNumberVerified'] })
void betterAuthHandler({ settable: ['timeZone'] })
// A plugin's input field type-checks here too, as the phone-number plugin's does, though no application names it.
void betterAuthHandler({ settable: ['phoneNumber'] })

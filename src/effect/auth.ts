/**
 * Effect Auth Layers and Helpers
 *
 * Authentication and authorization via Effect Layers.
 */

import { CookieService, type Cookie } from './cookies.js'
import { ResponseHeaders } from './response-headers.js'
import type { Jsonify } from './pages.js'
import type { PathTarget } from '../paths.js'
import { Cause, Effect, Exit, Layer, Option, Predicate, Schema as S } from 'effect'
import type { MiddlewareHandler, Env } from 'hono'
import { AuthUserService, AuthService, PageService, RequestService, type AuthType, type AuthUser } from './services.js'
import { ObservedDefenseHolder, noteDefenseSignal, type ObservedWebRequestContext } from './observer.js'
import {
  InvalidAuthSession,
  HttpError,
  SessionLookupUnavailable,
  UnauthorizedError,
} from './errors.js'
import { AuthRateLimitError, type AuthRedirect, type ValidationError } from './errors.js'
import { accountOf, isPasswordSignIn, signInAttempt, withinSignInLimits } from './sign-in-limits.js'
import {
  inspectBetterAuthResponse,
  sendToBetterAuth,
  toAuthActionError,
  type BetterAuthActionError,
} from './better-auth-boundary.js'
import { openWebContext } from '../request-context.js'
import { cookieNames, sessionCookies, setCookieName, withoutBrowserPrefix } from '../session-cookies.js'
import { answersAnyVisitor, forAnyVisitor, Visitor } from '../visitor.js'
import { WebSetupService } from '../web-setup.js'
import { queueSessionLookupCookies } from '../response-output.js'
import { BodyTooLarge, DEFAULT_BODY_LIMIT, formatBytes, readBody } from './body-limit.js'
import { bodyOf } from './better-auth-body.js'
import { schemaExport, tableOfSchema } from './table-schema.js'
import { withLayerFact } from './layer-facts.js'
import { wantsJson } from './negotiation.js'
import { webUrl } from '../locations.js'
import type { PagePropValue } from '../types.js'


/**
 * Layer that requires an authenticated user: a signed-out visit goes to
 * setupWeb's `auth.signInPath`, and a JSON client is answered 401.
 *
 * @example
 * routes.provide(RequireAuthLayer).get(paths.dashboard, showDashboard)
 */
export const RequireAuthLayer = withLayerFact(Layer.effect(
  AuthUserService,
  Effect.gen(function* () {
    // Try to get existing AuthUserService
    const maybeUser = yield* Effect.serviceOption(AuthUserService)

    if (Option.isNone(maybeUser)) {
      return yield* new UnauthorizedError({ message: 'Authentication required' })
    }

    return maybeUser.value
  })
), 'signed-in')

/**
 * Layer for pages only guests see, such as signing in: a signed-in visitor
 * goes to setupWeb's `auth.homePath` (default `/`).
 *
 * To let some signed-in users through, such as anonymous ones, use
 * `createGuestLayer`.
 *
 * @example
 * routes.provide(RequireGuestLayer)
 *   .get(paths.login, action(render('Auth/Login')))
 *   .post(paths.login, signIn)
 */
export const RequireGuestLayer = withLayerFact(Layer.effectDiscard(
  Effect.gen(function* () {
    const maybeUser = yield* Effect.serviceOption(AuthUserService)

    if (Option.isSome(maybeUser)) {
      return yield* new UnauthorizedError({ message: 'Already authenticated', home: true })
    }

    // Guest confirmed - no user present, succeed silently
  })
), 'guests')

/**
 * Create a custom guest layer with a predicate to allow certain authenticated users.
 *
 * This is useful when you have "semi-authenticated" users (like Better Auth's anonymous
 * users) who should still be able to access guest pages like login/register to upgrade
 * their accounts.
 *
 * The predicate receives the authenticated user and returns `true` if they should be
 * allowed through (treated as a "guest" for this route), or `false` to block them.
 *
 * @param allowUser - Predicate that returns true if the user should be allowed access.
 *                    Receives the full AuthUser object (user + session).
 * @param redirectTo - Where a blocked user goes: by default setupWeb's `auth.homePath`.
 *
 * @example
 * // Let anonymous users reach the sign-up page to upgrade their accounts
 * const AllowAnonymous = createGuestLayer((authUser) => authUser.user.isAnonymous === true)
 *
 * routes.provide(AllowAnonymous).get(paths.register, action(render('Auth/Register')))
 */
export function createGuestLayer<const Path extends string = string>(
  allowUser: (authUser: AuthUser) => boolean,
  redirectTo?: Path & PathTarget<Path>
): Layer.Layer<never, UnauthorizedError, never> {
  return withLayerFact(Layer.effectDiscard(
    Effect.gen(function* () {
      const maybeUser = yield* Effect.serviceOption(AuthUserService)

      if (Option.isSome(maybeUser)) {
        const authUser = maybeUser.value

        // Check if this user is allowed through
        if (!allowUser(authUser)) {
          return yield* new UnauthorizedError(
            redirectTo === undefined
              ? { message: 'Already authenticated', home: true }
              : { message: 'Already authenticated', redirectTo }
          )
        }
        // User is allowed (e.g., anonymous user) - continue
      }

      // No user or allowed user - succeed silently
    })
  ), 'guests')
}

/**
 * The page a visitor was on their way to when a route sent them to sign in,
 * as the sign-in page's `redirect` query parameter carries it, or `fallback`.
 * A sign-in form posts from that page, so its `Referer` carries the parameter
 * too. Only a path on this site is returned, so a crafted link cannot send a
 * signed-in user elsewhere.
 *
 * @example
 * const redirectTo = yield* intendedUrl(paths.dashboard)
 * return yield* betterAuthRedirect('signInEmail', { body: input }, { redirectTo })
 */
export const intendedUrl = <const Path extends string>(
  fallback: Path & PathTarget<Path>
): Effect.Effect<string, never, RequestService> =>
  Effect.gen(function* () {
    const request = yield* RequestService
    const requestUrl = new URL(request.url)
    const referer = parseUrl(request.header('Referer'))
    const fromReferer = referer?.origin === requestUrl.origin ? referer.searchParams.get('redirect') : null
    const intended = requestUrl.searchParams.get('redirect') ?? fromReferer

    return intended !== null && isLocalPath(intended) ? intended : fallback
  })

function parseUrl(value: string | undefined): URL | undefined {
  if (value === undefined) return undefined

  try {
    return new URL(value)
  } catch {
    return undefined
  }
}

/**
 * A path on this site: not `//host` or `/\\host`, which browsers treat as
 * other sites, nor one whose dot segments resolve to such a path, as
 * `/%2e//host` resolves to `//host`, which `sameOriginReferer` refuses too.
 */
function isLocalPath(value: string): boolean {
  return value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\') &&
    !/^\/(%2f|%5c)/i.test(value) && !/[\u0000-\u001f]/.test(value) &&
    !new URL(value, 'https://localhost').pathname.startsWith('//')
}

/** Rejects non-web schemes (such as `javascript:`) and protocol-relative `//host` or `/\host` targets. */
function assertSafeRedirectLocation(location: string, requestUrl: string): Effect.Effect<void> {
  const trimmed = location.trim()
  const protocolRelative = trimmed.startsWith('//') || trimmed.startsWith('/\\')
  const isExplicitHttp = /^https?:\/\//i.test(trimmed)

  if (protocolRelative || webUrl(location, requestUrl) === undefined || (!isExplicitHttp && trimmed.startsWith('/') && !isLocalPath(trimmed))) {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed.replace(/[\t\n\r]/g, ''))?.[1]
    const label = protocolRelative
      ? 'a protocol-relative URL'
      : scheme === undefined || /^https?$/i.test(scheme)
        ? 'an unreadable URL'
        : `a ${scheme.toLowerCase()}: URL`

    return Effect.die(new Error(`A redirect leads to a local path or an http: or https: URL, not ${label}.`))
  }

  return Effect.void
}

/**
 * Get the current user if authenticated.
 */
export const currentUser: Effect.Effect<AuthUser | null, never, never> =
  Effect.serviceOption(AuthUserService).pipe(
    Effect.map((option) => (Option.isSome(option) ? option.value : null))
  )

/** The user pages receive as `auth.user` unless setupWeb's `auth.share` declares another. */
export const DefaultPublicUser = S.Struct({
  id: S.String,
  name: S.NullOr(S.String),
  image: S.NullOr(S.String),
})

/** The default public user: `id`, `name` and `image`. */
export interface DefaultPublicUser extends S.Schema.Type<typeof DefaultPublicUser> {}

/**
 * The user pages receive when `auth.share` declares none, for the signed-in
 * user `auth.session` decodes: DefaultPublicUser, with the session user's own
 * id when that id is not text, as Better Auth's serial ids are numbers.
 */
export type DefaultPublicUserOf<User> = User extends { readonly user: { readonly id: infer Id } }
  ? [Id] extends [string] ? DefaultPublicUser : Omit<DefaultPublicUser, 'id'> & { readonly id: Id }
  : DefaultPublicUser

/**
 * The schema of `DefaultPublicUserOf` for setupWeb's `auth.session`: one
 * whose user's id takes a number or a bigint gives pages that id, which
 * DefaultPublicUser's text id would refuse on every signed-in page.
 */
export function defaultPublicUserFor(session: S.Codec<unknown, unknown, never, never> | undefined): S.Codec<object, unknown, never, never> {
  const field = structFields(structFields(session)?.user)?.id

  if (field === undefined || !(S.is(S.toType(field))(1) || S.is(S.toType(field))(1n))) return DefaultPublicUser

  // SAFETY: the field is the session schema's own, which setupWeb's
  // auth.session types as a codec with no services.
  const id = field as S.Codec<unknown, unknown, never, never>

  return S.Struct({ ...DefaultPublicUser.fields, id })
}

/** How the signed-in user is shared with pages. */
export interface ShareAuthUserConfig {
  /**
   * The public user, as an Effect Schema the signed-in user is encoded
   * through: fields it does not name never reach the browser. Defaults to
   * `id`, `name` and `image`.
   */
  readonly schema?: S.Codec<object, unknown, never, never>
}

/** The signed-in user's public fields, encoded as JSON through `schema`. */
function projectSharedUser(
  authUser: AuthUser | null | undefined,
  schema: S.Codec<object, unknown, never, never>
): PagePropValue {
  if (!authUser) return null

  const encoded = S.encodeUnknownExit(S.toCodecJson(S.toType(schema)))(authUser.user)

  if (encoded._tag === 'Failure') {
    // A schema that does not fit the user type is a programming error, which
    // the error boundary reports with the schema's own message.
    throw new Error(`setupWeb's auth.share schema does not match the signed-in user: ${String(encoded.cause)}`)
  }

  // SAFETY: a JSON codec's encoded value is JSON, which is a page prop value.
  return encoded.value as PagePropValue
}

/**
 * Share the signed-in user with the page as `auth.user`, encoded through the
 * public user schema (by default `id`, `name` and `image`).
 */
export function shareAuth(
  config: ShareAuthUserConfig = {}
): Effect.Effect<void, never, PageService> {
  return Effect.gen(function* () {
    const page = yield* PageService
    const user = yield* currentUser
    page.share('auth', {
      user: projectSharedUser(user, config.schema ?? DefaultPublicUser),
    })
  })
}

/**
 * Middleware version of shareAuth for use with app.use().
 *
 * @example
 * app.use('*', shareAuthMiddleware({ schema: S.Struct({ id: S.String, name: S.NullOr(S.String) }) }))
 */
export function shareAuthMiddleware<E extends Env>(
  config: ShareAuthUserConfig = {}
): MiddlewareHandler<E> {
  // oxlint-disable-next-line effecttsgo/async-function -- Hono middleware and renderer contracts use native next()/Response promises; typed Effect work stays inside that request boundary.
  return async (c, next) => {
    const requestContext = openWebContext(c)
    const page = requestContext.web

    // Read the user when the page renders: a user that testEnv signs in is
    // known only once effectBridge has built the request runtime.
    if (page) {
      page.share('auth', () => ({
        user: projectSharedUser(requestContext.authUser, config.schema ?? DefaultPublicUser),
      }))
    }

    await next()

    // Return response for proper propagation in forwarding/proxy scenarios
    return c.res
  }
}

/**
 * Middleware to load the authenticated user, for applications that compose
 * middleware by hand. setupWeb installs it.
 */
export function loadUser<E extends Env>(config: LoadUserConfig = {}): MiddlewareHandler<E> {
  return loadUserMiddleware<E>(config)
}

/** Options for {@link loadUser}. */
export interface LoadUserConfig {
  readonly sessionCookie?: string | readonly string[]
  /**
   * Parse Better Auth's session response into the signed-in user. Defaults to
   * Better Auth's default user and session; pass the schema the application
   * registers as `auth.session` when it declares another.
   */
  readonly session?: S.Codec<AuthUser, unknown, never, never>
  /**
   * `'trusted'` reads a session from Better Auth's `session.cookieCache` for
   * its `maxAge`, and accepts that a session ended since still reads as
   * signed in. By default the session store is asked, so a sign-out, a ban or
   * a password reset takes effect at once.
   */
  readonly sessionCookieCache?: 'trusted'
}

/** Whether Better Auth keeps sessions anywhere but the cookie, which is then only a copy. */
const keepsSessionsOnServer = (auth: unknown): boolean => {
  const options: unknown = Object.getOwnPropertyDescriptor(auth, 'options')?.value

  return !(options instanceof Object) || 'database' in options || 'secondaryStorage' in options
}

/** loadUser, for setupWeb. */
export function loadUserMiddleware<E extends Env>(config: LoadUserConfig): MiddlewareHandler<E> {
  const { sessionCookie, sessionCookieCache } = config
  const configuredCookies = sessionCookie === undefined
    ? []
    : (typeof sessionCookie === 'string' ? [sessionCookie] : sessionCookie).filter((name) => name.length > 0)
  const sessionSchema: S.Codec<AuthUser, unknown, never, never> =
    config.session ?? defaultSessionSchema()

  // oxlint-disable-next-line effecttsgo/async-function -- Hono middleware and renderer contracts use native next()/Response promises; typed Effect work stays inside that request boundary.
  return async (c, next) => {
    const requestCtx = openWebContext(c)

    // Register the configured session cookie so the response-cache policy
    // treats it as private request state — even when auth isn't configured,
    // the cookie name is knowledge worth keeping.
    if (configuredCookies.length > 0) {
      requestCtx.sessionCookies = [...(requestCtx.sessionCookies ?? []), ...configuredCookies]
    }

    // SAFETY: The Better Auth boundary validated this representation before exposing the narrower adapter contract.
    const auth = requestCtx.auth as
      | {
          api?: {
            getSession?: (input: {
              headers: Headers
              returnHeaders: true
              query?: { disableCookieCache: true }
            }) => Promise<unknown>
          }
        }
      | undefined

    const getSession = auth?.api?.getSession

    if (!getSession) {
      await next()

      // Return response for proper propagation in forwarding/proxy scenarios
      return c.res
    }

    // A failed lookup never reads as signed out: it answers with its failure,
    // unless the route runs whoever is asking, as sign-out does.
    const unknownVisitor = async (failure: SessionLookupUnavailable | InvalidAuthSession): Promise<Response> => {
      requestCtx.visitor = Visitor.Unknown()

      if (!answersAnyVisitor(c)) throw failure

      await next()

      return c.res
    }

    // With a session cookie of its own, a request without a session token
    // or a bearer token has no session to look up. Without one, every request
    // is looked up: Better Auth may find a session in another header.
    if (configuredCookies.length > 0 && !sessionCookies(configuredCookies).tokenSentIn(c.req.header('Cookie')) && c.req.header('Authorization') === undefined) {
      requestCtx.visitor = Visitor.Guest()
      await next()

      return c.res
    }

    // A session the cookie cache holds may have ended since it was cached,
    // so the store is asked unless the application says otherwise. A session
    // that only ever lived in the cookie has no store to ask.
    const lookUp = (): Promise<unknown> => getSession.call(auth?.api, {
      headers: c.req.raw.headers,
      returnHeaders: true,
      ...(sessionCookieCache !== 'trusted' && keepsSessionsOnServer(auth) ? { query: { disableCookieCache: true } } : {}),
    })

    let looked: unknown

    try {
      // A lookup that races a revocation throws where the session row went
      // away; asked again, it finds no session and expires the cookies.
      looked = await lookUp().catch(() => lookUp())
    } catch (cause: unknown) {
      return unknownVisitor(new SessionLookupUnavailable({ operation: 'getSession', cause }))
    }

    // Better Auth answers with the cookies the lookup sets: the session's,
    // renewed when it extends the session, or expired when the session is
    // gone. They reach the response, so the browser's cookie lives as long
    // as the session, unless the response sets the session itself.
    const { session, cookies } = sessionLookup(looked)

    if (cookies.length > 0) queueSessionLookupCookies(c, cookies)

    if (session) {
      const exit = await Effect.runPromiseExit(S.decodeEffect(sessionSchema)(session))

      if (Exit.isFailure(exit)) {
        return unknownVisitor(new InvalidAuthSession({
          operation: 'parseSession',
          cause: Cause.squash(exit.cause),
        }))
      }

      requestCtx.authUser = exit.value
      requestCtx.visitor = Visitor.Member({ user: exit.value })
    } else {
      requestCtx.visitor = Visitor.Guest()
    }

    await next()

    // Return response for proper propagation in forwarding/proxy scenarios
    return c.res
  }
}

/**
 * A session lookup's result: `{ headers, response }` from Better Auth's
 * `returnHeaders`, or the session itself from a client that returns it
 * plainly.
 */
function sessionLookup(looked: unknown): { readonly session: unknown; readonly cookies: ReadonlyArray<string> } {
  if (looked instanceof Object && Reflect.get(looked, 'headers') instanceof Headers && Object.hasOwn(looked, 'response')) {
    const headers: Headers = Reflect.get(looked, 'headers')

    return { session: Reflect.get(looked, 'response'), cookies: headers.getSetCookie() }
  }

  return { session: looked, cookies: [] }
}

/** The session's token, Redacted, so serializing the auth user never exposes it. */
const SessionToken = S.RedactedFromValue(S.String)

/** Better Auth's session record, as its `getSession` returns it. */
export const BetterAuthSessionRecord = S.Struct({
  id: S.String,
  userId: S.String,
  expiresAt: S.Date,
  token: SessionToken,
  createdAt: S.Date,
  updatedAt: S.Date,
})

/** A session table's fields, with its token Redacted. */
export type BetterAuthSessionFields<Fields extends S.Struct.Fields> = {
  readonly [Key in keyof Fields]: Key extends 'token' ? typeof SessionToken : Fields[Key]
}

/**
 * setupWeb's `auth.session` for an application whose users have fields of
 * their own: Better Auth's session with the user as `user` decodes it,
 * typically the `user` table's row, so the user's fields are declared once,
 * in the table. Give the `session` table's row too when plugins add session
 * fields, such as the organization plugin's `activeOrganizationId`, and
 * `authorize()` returns them; its token stays Redacted.
 *
 * @example
 * auth: { client, session: betterAuthSession(tableSchema(schema.user), tableSchema(schema.session)) }
 */
export function betterAuthSession<User extends S.Codec<unknown, unknown, never, never>>(
  user: User
): S.Struct<{ readonly user: User; readonly session: typeof BetterAuthSessionRecord }>
export function betterAuthSession<
  User extends S.Codec<unknown, unknown, never, never>,
  Fields extends S.Struct.Fields & { readonly token: S.Codec<string, unknown, never, never> },
>(
  user: User,
  session: S.Struct<Fields>
): S.Struct<{ readonly user: User; readonly session: S.Struct<BetterAuthSessionFields<Fields>> }>
export function betterAuthSession(
  user: S.Codec<unknown, unknown, never, never>,
  session?: S.Struct<S.Struct.Fields>
): S.Struct<S.Struct.Fields> {
  const schema = S.Struct({
    user: withAbsentNulls(structFields(user)) ?? user,
    session: session === undefined ? BetterAuthSessionRecord : withAbsentNulls({ ...session.fields, token: SessionToken }),
  })
  const users = tableOfSchema(user)

  if (users !== undefined) sessionUserTables.set(schema, users)

  return schema
}

const sessionUserTables = new WeakMap<object, object>()

/**
 * The table whose rows are the signed-in users: the one `betterAuthSession`
 * was given with `tableSchema`, else Better Auth's `user` table in the
 * schema, or `users` when its tables are plural. `ownedBy` columns must
 * reference its `id`.
 */
export function usersTableOf(session: unknown, schema: object | undefined): object | undefined {
  const given = session instanceof Object ? sessionUserTables.get(session) : undefined

  if (given !== undefined) return given

  for (const key of ['user', 'users']) {
    const named: unknown = schema === undefined ? undefined : schemaExport(schema, key)

    if (named instanceof Object) return named
  }

  return undefined
}

/**
 * A struct whose nullable fields decode a missing or undefined value as null.
 * Better Auth leaves a field it never set undefined, such as the image of a
 * user an OAuth provider gave none, where it keeps the user without a
 * database: its memory adapter and its stateless sessions. A row from a table
 * has the column, null.
 */
function withAbsentNulls(fields: S.Struct.Fields): S.Struct<S.Struct.Fields>
function withAbsentNulls(fields: S.Struct.Fields | undefined): S.Struct<S.Struct.Fields> | undefined
function withAbsentNulls(fields: S.Struct.Fields | undefined): S.Struct<S.Struct.Fields> | undefined {
  if (fields === undefined) return undefined

  const decoded: { [name: string]: S.Struct.Fields[string] } = {}

  for (const [name, field] of Object.entries(fields)) {
    decoded[name] = S.is(S.toEncoded(field))(null) ? S.withDecodingDefault(Effect.succeed(null))(field) : field
  }

  return S.Struct(decoded)
}

/** A struct schema's fields, or none for another schema. */
function structFields(schema: unknown): Record<string, S.Top> | undefined {
  const fields: unknown = schema instanceof Object ? Reflect.get(schema, 'fields') : undefined

  if (!(fields instanceof Object)) return undefined

  const found: Record<string, S.Top> = {}

  for (const [name, field] of Object.entries(fields)) {
    if (!S.isSchema(field)) return undefined
    found[name] = field
  }

  return found
}

// Better Auth's default user and session, which the signed-in user is unless
// setupWeb's `auth.session` declares another.
const DefaultAuthSessionSchema = betterAuthSession(S.Struct({
  id: S.String,
  email: S.String,
  name: S.NullOr(S.String),
  emailVerified: S.Boolean,
  image: S.NullOr(S.String),
  createdAt: S.Date,
  updatedAt: S.Date,
}))

/**
 * The parser used when setupWeb has no `auth.session`. It decodes Better
 * Auth's default user and session, which the registered user then is.
 */
function defaultSessionSchema(): S.Codec<AuthUser, unknown, never, never> {
  // SAFETY: the registered user is what setupWeb's `auth.session` decodes, and
  // Better Auth's default user when it has none, which is when this runs.
  return DefaultAuthSessionSchema as unknown as S.Codec<AuthUser, unknown, never, never>
}

export type { BetterAuthActionError } from './better-auth-boundary.js'

/** Better Auth's server API, from the registered auth client, or none when no client is registered. */
type AuthApi = AuthType extends { readonly api: infer Api } ? Api : never

/**
 * The name of one of Better Auth's endpoints on `auth.api`, such as
 * `'signInEmail'` or `'signUpEmail'`, including the endpoints its plugins add.
 */
export type BetterAuthEndpoint = [AuthApi] extends [never] ? string : EndpointNames<AuthApi>

// Distributed over the API, so an auth client typed as a union of clients names each one's endpoints.
type EndpointNames<Api> = Api extends unknown
  ? { readonly [Name in keyof Api]: Api[Name] extends { readonly path: string } ? Name : never }[keyof Api] & string
  : never

type EndpointOf<Api, Name> = Api extends unknown ? (Name extends keyof Api ? Api[Name] : never) : never

type EndpointArgument<Name> = EndpointOf<AuthApi, Name> extends (...args: infer Args) => unknown
  ? NonNullable<Args[0]>
  : never

/** What an endpoint is sent: its `body`, or for a GET its `query`, as `auth.api` takes them. */
export type BetterAuthEndpointInput<Name extends string> = [AuthApi] extends [never]
  ? { readonly body?: unknown; readonly query?: Readonly<Record<string, unknown>> }
  : Pick<EndpointArgument<Name>, Extract<keyof EndpointArgument<Name>, 'body' | 'query'>>

/**
 * What an endpoint answers on success, such as sign-up's `{ token, user }`,
 * as the JSON Better Auth's handler sends: dates are ISO strings, so decode
 * one with `S.Date` (or `S.toCodecJson(Schema)`) before using it as a `Date`.
 */
export type BetterAuthEndpointResult<Name extends string> = [AuthApi] extends [never]
  ? unknown
  : EndpointOf<AuthApi, Name> extends (...args: never) => infer Result
    ? Jsonify<Awaited<Result>>
    : unknown

/** Options for {@link betterAuthRedirect}. */
export interface BetterAuthRedirectOptions<Result, E = never, R = never, Path extends string = string> {
  /**
   * Where to send the user once Better Auth accepts the call: a path, or a
   * function of the endpoint's result returning a path or an Effect that
   * computes one, such as a lookup of the new user's first team.
   */
  readonly redirectTo: (Path & PathTarget<Path>) | ((result: Result) => string | Effect.Effect<string, E, R>)
  /** Field errors for a rejected call, such as wrong credentials, keyed by the form's fields. */
  readonly errors?: (error: BetterAuthActionError) => Readonly<Record<string, string | undefined>>
}

/** A field error mapper's result, without the fields it left out. */
function definedErrors(
  errors: ((error: BetterAuthActionError) => Readonly<Record<string, string | undefined>>) | undefined
): ((error: BetterAuthActionError) => Record<string, string>) | undefined {
  if (errors === undefined) return undefined

  return (error) => {
    const defined: Record<string, string> = {}

    for (const [field, message] of Object.entries(errors(error))) {
      if (message !== undefined) defined[field] = message
    }

    return defined
  }
}

/** A Better Auth instance as the framework sends calls through it. */
interface BetterAuthInstance {
  readonly api: object
  readonly handler: (request: Request) => Response | Promise<Response>
  readonly $context?: Promise<{ readonly baseURL?: string; readonly options?: unknown; readonly internalAdapter?: SignUpAdapter }>
  readonly options?: { readonly basePath?: string }
}

/** The calls on Better Auth's internal adapter that mending a sign-up makes. */
interface SignUpAdapter {
  findUserByEmail(
    email: string,
    options?: { readonly includeAccounts: boolean }
  ): Promise<{ readonly user: { readonly id: string }; readonly accounts: ReadonlyArray<unknown> } | null>
  deleteUser(id: string): Promise<unknown>
}

function isBetterAuthInstance(auth: unknown): auth is BetterAuthInstance {
  return auth instanceof Object && Reflect.get(auth, 'api') instanceof Object && Reflect.get(auth, 'handler') instanceof Function
}

/**
 * The options Better Auth was built with, which the `settable` check and the
 * sign-in limits read: the instance's own, or those of the `$context` a
 * wrapper that loads Better Auth on first use forwards. Undefined for a
 * wrapper that gives neither, whose callers refuse what they cannot check.
 */
async function optionsOf(auth: BetterAuthInstance): Promise<object | undefined> {
  if (auth.options instanceof Object) return auth.options

  const context = auth.$context === undefined ? undefined : await auth.$context

  return context?.options instanceof Object ? context.options : undefined
}

/**
 * Better Auth's own endpoints the framework calls by itself, by their path
 * under its base path, for an `auth.api` that does not say: a wrapper that
 * loads Better Auth on first use, to keep it out of a Worker's startup, gives
 * functions with no `path`.
 */
const CORE_ENDPOINT_PATHS: Readonly<Record<string, string>> = { signOut: '/sign-out' }

/** An endpoint on `auth.api`, by name, and its path under Better Auth's base path. */
function endpointOf(auth: BetterAuthInstance, name: string): { readonly endpoint: object; readonly path: string } {
  const endpoint: unknown = Reflect.get(auth.api, name)
  const path: unknown = endpoint instanceof Object ? Reflect.get(endpoint, 'path') : undefined

  if (endpoint instanceof Object && typeof path === 'string') return { endpoint, path }

  const corePath = CORE_ENDPOINT_PATHS[name]

  if (endpoint instanceof Function && corePath !== undefined) return { endpoint, path: corePath }

  if (endpoint instanceof Function) {
    throw new Error(`auth.api.${name} has no path, so it cannot be sent through Better Auth's handler: setupWeb's auth.client returned a wrapper, such as one that loads Better Auth on first use, rather than Better Auth's instance. Return the instance, or call its handler yourself.`)
  }

  throw new Error(`Better Auth has no endpoint named '${name}' on auth.api; a plugin's endpoint needs the plugin in betterAuth({ plugins }).`)
}

/** The headers of the request that reach Better Auth: its cookies, client address and origin, not its body's. */
const BODY_HEADERS = ['content-length', 'content-type', 'content-encoding', 'transfer-encoding']

/**
 * Send an endpoint call through Better Auth's request handler, as its own
 * client does, rather than its server API: the handler applies Better Auth's
 * rate limits, origin checks and plugin hooks, which server calls skip.
 */
async function sendThroughHandler(
  auth: unknown,
  original: Request,
  name: string,
  input: { readonly body?: unknown; readonly query?: unknown }
): Promise<Response> {
  if (!isBetterAuthInstance(auth)) {
    throw new Error('Better Auth is not configured: setupWeb has no auth.client, or it returned something that is not a Better Auth instance.')
  }

  const { endpoint, path } = endpointOf(auth, name)
  const endpointOptions: unknown = Reflect.get(endpoint, 'options')
  const declared: unknown = endpointOptions instanceof Object ? Reflect.get(endpointOptions, 'method') : undefined
  const methods = (Array.isArray(declared) ? declared : [declared]).filter((method): method is string => typeof method === 'string')
  const method = input.body !== undefined && methods.includes('POST') ? 'POST' : methods[0] ?? 'POST'

  const context = auth.$context === undefined ? undefined : await auth.$context
  const base = context?.baseURL !== undefined && context.baseURL !== ''
    ? context.baseURL
    : `${new URL(original.url).origin}${auth.options?.basePath ?? '/api/auth'}`
  const url = new URL(`${base.replace(/\/$/, '')}${path}`)

  if (input.query instanceof Object) {
    for (const [key, value] of Object.entries(input.query)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
    }
  }

  const headers = new Headers(original.headers)
  for (const header of BODY_HEADERS) headers.delete(header)
  headers.set('accept', 'application/json')

  if (input.body !== undefined) headers.set('content-type', 'application/json')

  // Better Auth sees the call at its baseURL. A form posted from the address
  // the request reached, such as a Version URL or another hostname the Worker
  // answers, is same-origin there, as setupWeb's cross-site check found, so
  // its Origin and Referer move to baseURL with it: Better Auth, which trusts
  // its baseURL, would refuse the application's own page otherwise. Another
  // site's Origin reaches Better Auth as it came, for its trusted origins.
  const arrived = new URL(original.url).origin

  if (url.origin !== arrived) {
    if (headers.get('origin') === arrived) headers.set('origin', url.origin)

    const referer = URL.parse(headers.get('referer') ?? '')
    if (referer?.origin === arrived) headers.set('referer', `${url.origin}${referer.pathname}${referer.search}`)
  }

  const email = input.body instanceof Object ? Reflect.get(input.body, 'email') : undefined

  return mendSignUp(auth, path, email, () => Promise.resolve(auth.handler(new Request(url, {
    method,
    headers,
    body: input.body === undefined || method === 'GET' ? undefined : JSON.stringify(input.body),
  }))))
}

/** Better Auth's code for a sign-up whose user it could not write, as when another wrote the address first. */
const FAILED_TO_CREATE_USER = 'FAILED_TO_CREATE_USER'

/** The code of a refusal Better Auth answered with, from its JSON body. */
async function errorCodeOf(response: Response): Promise<unknown> {
  try {
    const body: unknown = await response.clone().json()

    return body instanceof Object ? Reflect.get(body, 'code') : undefined
  } catch {
    return undefined
  }
}

/**
 * Send a password sign-up to Better Auth, mending what its separate writes of
 * a user and of its password's account can leave. A sign-up that lost a race
 * to the same address, whose user Better Auth then failed to write, is sent
 * once more, so Better Auth answers it as any sign-up for a registered
 * address. One that failed after writing its user, when its account's write
 * failed, removes that user, so the address can sign up again: every later
 * sign-up would be answered as registered, and no password would sign in.
 * `send` sends it afresh each call.
 */
async function mendSignUp(auth: BetterAuthInstance, path: string, email: unknown, send: () => Promise<Response>): Promise<Response> {
  if (path !== '/sign-up/email') return send()

  const adapter = (auth.$context === undefined ? undefined : await auth.$context)?.internalAdapter
  // Whether the address was free before: a sign-up that failed, as one does
  // when a plugin's service is down, may remove only a user it made itself.
  const free = adapter !== undefined && await adapter.findUserByEmail(String(email)) === null
  const response = await send()

  if (await errorCodeOf(response) === FAILED_TO_CREATE_USER) return send()
  if (response.status >= 500 && free && adapter !== undefined) await undoPartialSignUp(adapter, email)

  return response
}

/**
 * Remove the user a failed sign-up for a free address left: one with no
 * account, since its account's write is what failed. A user with an account
 * is someone's, such as one who signed up at the same moment, and stays.
 */
async function undoPartialSignUp(adapter: SignUpAdapter, email: unknown): Promise<void> {
  const found = await adapter.findUserByEmail(String(email), { includeAccounts: true })

  if (found !== null && found.accounts.length === 0) await adapter.deleteUser(found.user.id)
}

/** An endpoint's success as the action receives it: its JSON body, and the response carrying its cookies. */
function readEndpointResult(response: Response): Effect.Effect<unknown> {
  return Effect.promise(async () => {
    const text = await response.clone().text()

    if (text.trim() === '') return null

    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  })
}

/** The claims of Better Auth's email verification token that say what its link does. */
const decodeVerificationClaims = S.decodeUnknownOption(S.fromJsonString(S.Struct({
  updateTo: S.optional(S.String),
  requestType: S.optional(S.String),
})))

/**
 * Whether a token on Better Auth's `/verify-email` link moves an account to a
 * new address, as the link its `user.changeEmail` emails that address does,
 * rather than proving a sign-up's or confirming the move from the old one.
 * Its payload is read here unverified; Better Auth verifies it.
 */
function movesAccount(token: unknown): boolean {
  if (typeof token !== 'string') return false

  let payload: string

  try {
    const binary = atob((token.split('.')[1] ?? '').replace(/-/g, '+').replace(/_/g, '/'))
    payload = new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))
  } catch {
    return false
  }

  return Option.match(decodeVerificationClaims(payload), {
    onNone: () => false,
    onSome: (claims) => (claims.updateTo ?? '') !== '' && claims.requestType !== 'change-email-confirmation',
  })
}

/**
 * Refuse a signed-out visitor a link that moves an account to a new address:
 * Better Auth moves the account that asked for whoever follows one with no
 * session, so the holder of the new address, following a link someone else
 * asked for, would hand that address to the asker's account. A signed-in visitor
 * goes on, and Better Auth refuses any but that account.
 */
function signedInToMove(path: string, tokens: ReadonlyArray<unknown>): Effect.Effect<void, UnauthorizedError> {
  if (path !== '/verify-email' || !tokens.some(movesAccount)) return Effect.void

  return Effect.flatMap(Effect.serviceOption(AuthUserService), (user) =>
    Option.isSome(user)
      ? Effect.void
      : Effect.fail(new UnauthorizedError({ message: 'Sign in to the account that asked to change its address, then follow the link again.' }))
  )
}

const AUTH_RESET_ASKED = 'auth.reset_asked'
const AUTH_SIGN_UP = 'auth.sign_up'
const AUTH_CODE_FAILED = 'auth.code_failed'

const SENDS_TO = new Set([
  '/request-password-reset',
  '/forget-password',
  '/sign-in/magic-link',
  '/email-otp/send-verification-otp',
  '/send-verification-email',
  '/phone-number/send-otp',
])

const CHECKS_CODE = new Set([
  '/two-factor/verify-totp',
  '/two-factor/verify-otp',
  '/two-factor/verify-backup-code',
  '/sign-in/email-otp',
])

const sendsTo = (path: string): boolean => SENDS_TO.has(path)

function authSignalOf(path: string, body: unknown, status: number): { readonly name: string; readonly key?: string } | undefined {
  if (SENDS_TO.has(path)) {
    const named: unknown = Predicate.hasProperty(body, 'email')
      ? body.email
      : Predicate.hasProperty(body, 'phoneNumber')
        ? body.phoneNumber
        : undefined

    return { name: AUTH_RESET_ASKED, key: Predicate.isString(named) ? named.trim().toLowerCase() : '' }
  }

  if (path.startsWith('/sign-up/')) return status < 400 ? { name: AUTH_SIGN_UP } : undefined

  return CHECKS_CODE.has(path) && status >= 400 && status !== 429 ? { name: AUTH_CODE_FAILED } : undefined
}

function noteAuthSignal(
  defense: ObservedWebRequestContext | undefined,
  path: string,
  body: unknown,
  status: number
): Effect.Effect<void> {
  if (defense === undefined) return Effect.void

  const signal = authSignalOf(path, body, status)

  return signal === undefined ? Effect.void : Effect.promise(() => noteDefenseSignal(defense, signal.name, signal.key))
}

/** Call an endpoint through the handler, with its failures classified and its cookies kept for the response. */
function callEndpoint(
  name: string,
  input: { readonly body?: unknown; readonly query?: unknown },
  errors: ((error: BetterAuthActionError) => Record<string, string>) | undefined
): Effect.Effect<{ readonly result: unknown; readonly response: Response }, AuthRedirect | ValidationError | AuthRateLimitError | HttpError | UnauthorizedError, RequestService | AuthService> {
  return Effect.gen(function* () {
    const auth = yield* AuthService
    const request = yield* RequestService
    const raw = request.raw()

    if (!isBetterAuthInstance(auth)) {
      return yield* Effect.die(new Error('Better Auth is not configured: setupWeb has no auth.client, or it returned something that is not a Better Auth instance.'))
    }

    const { path } = yield* Effect.try({ try: () => endpointOf(auth, name), catch: (cause) => cause }).pipe(Effect.orDie)

    yield* signedInToMove(path, [input.query instanceof Object ? Reflect.get(input.query, 'token') : undefined])

    const options = yield* Effect.promise(() => optionsOf(auth))
    const attempt = yield* signInAttempt(path, raw.headers, accountOf(path, input.body, options))
    const defense = yield* ObservedDefenseHolder

    const response = yield* withinSignInLimits(
      attempt,
      sendToBetterAuth(() => sendThroughHandler(auth, raw, name, input)),
      options
    ).pipe(
      Effect.flatMap(inspectBetterAuthResponse),
      Effect.tapError((failure) => {
        if (defense === undefined || failure._tag !== 'BetterAuthRequestRejected') return Effect.void
        if (isPasswordSignIn(path) && failure.error.status === 401) defense.defenseRefusal ??= 'sign_in_failed'

        return noteAuthSignal(defense, path, input.body, failure.error.status ?? 400)
      }),
      Effect.mapError((failure) => failure instanceof AuthRateLimitError ? failure : toAuthActionError(failure, errors))
    )

    if (defense !== undefined) yield* noteAuthSignal(defense, path, input.body, response.status)

    // Once Better Auth has signed the visitor in, its session cookie reaches
    // whatever response the request ends with, even if the action fails
    // after it, as a sign-up whose follow-up refuses.
    const jar = yield* Effect.serviceOption(CookieService)

    if (Option.isSome(jar)) {
      for (const cookie of response.headers.getSetCookie()) jar.value.append(cookie)
    }

    // A session token Better Auth's bearer plugin hands a client that sends no cookies.
    const token = response.headers.get('set-auth-token')
    const headers = yield* Effect.serviceOption(ResponseHeaders)

    if (token !== null && Option.isSome(headers)) {
      headers.value.append('set-auth-token', token)
      headers.value.append('Access-Control-Expose-Headers', 'set-auth-token')
    }

    return { result: yield* readEndpointResult(response), response }
  })
}

/**
 * Call one of Better Auth's endpoints, by its name on `auth.api`, and answer
 * with a 303 redirect carrying the cookies it sets, such as the session after
 * signing in or up.
 *
 * The call goes through Better Auth's request handler, as its own client's
 * do, so its rate limits, origin checks and plugins' hooks apply: a sign-in
 * form is limited as Better Auth's own route is. Run it in an action after
 * `validateRequest`. A rejection, such as wrong credentials or a registered
 * email, fails with ValidationError, so the form shows it; a rate limit fails
 * with AuthRateLimitError, and a Better Auth failure with HttpError.
 *
 * @example
 * export const signIn = action(Effect.gen(function* () {
 *   const input = yield* validateRequest(SignIn)
 *
 *   return yield* betterAuthRedirect('signInEmail', { body: input }, {
 *     redirectTo: '/projects',
 *     errors: (error) => ({ email: error.message }),
 *   })
 * }))
 */
export function betterAuthRedirect<
  const Name extends BetterAuthEndpoint,
  E = never,
  R = never,
  const Path extends string = string,
>(
  endpoint: Name,
  input: BetterAuthEndpointInput<Name>,
  options: BetterAuthRedirectOptions<BetterAuthEndpointResult<Name>, E, R, Path>
): Effect.Effect<
  Response,
  AuthRedirect | ValidationError | AuthRateLimitError | HttpError | UnauthorizedError | E,
  RequestService | AuthService | R
> {
  return Effect.gen(function* () {
    const request = yield* RequestService
    const { result, response } = yield* callEndpoint(endpoint, input, definedErrors(options.errors))

    // SAFETY: the endpoint's JSON body is what auth.api's endpoint returns.
    const typed = result as BetterAuthEndpointResult<Name>
    const destination = typeof options.redirectTo === 'string' ? options.redirectTo : options.redirectTo(typed)
    const location = Effect.isEffect(destination) ? yield* destination : destination
    yield* assertSafeRedirectLocation(location, request.url)
    const headers = new Headers({ Location: location })
    const jar = yield* Effect.serviceOption(CookieService)

    // Without the request's cookie jar, the redirect carries the cookies itself.
    if (Option.isNone(jar)) appendSetCookies(headers, response.headers)

    return new Response(null, { status: 303, headers })
  }).pipe(Effect.withSpan('Web.betterAuthRedirect'))
}

/**
 * Call one of Better Auth's endpoints, by its name on `auth.api`, for a
 * result the action uses, such as the secret that enabling two-factor returns
 * or a password check, through Better Auth's request handler as
 * `betterAuthRedirect` does. A rejection becomes the field errors `errors`
 * returns, and a rate limit a typed error; cookies the call sets reach the
 * response the request ends with.
 *
 * @example
 * const enrolment = yield* betterAuthCall('enableTwoFactor', { body: { password } }, {
 *   errors: (error) => ({ password: error.message }),
 * })
 */
export function betterAuthCall<const Name extends BetterAuthEndpoint>(
  endpoint: Name,
  input: BetterAuthEndpointInput<Name>,
  options: { readonly errors?: (error: BetterAuthActionError) => Readonly<Record<string, string | undefined>> } = {}
): Effect.Effect<BetterAuthEndpointResult<Name>, AuthRedirect | ValidationError | AuthRateLimitError | HttpError | UnauthorizedError, RequestService | AuthService> {
  return callEndpoint(endpoint, input, definedErrors(options.errors)).pipe(
    // SAFETY: the endpoint's JSON body is what auth.api's endpoint returns.
    Effect.map(({ result }) => result as BetterAuthEndpointResult<Name>),
    Effect.withSpan('Web.betterAuthCall')
  )
}

/** The options the registered Better Auth was configured with. */
type AuthOptions = AuthType extends { readonly options: infer Options } ? Options : never

/** The names in a Better Auth field map whose `input` is not false. */
type InputNamesOf<Fields> = {
  readonly [Name in keyof NonNullable<Fields>]: NonNullable<Fields>[Name] extends { readonly input: false } ? never : Name
}[keyof NonNullable<Fields>] & string

/** The user fields a plugin's schema adds that a visitor may set. */
type PluginInputFieldsOf<Plugin> = Plugin extends { readonly schema?: { readonly user?: { readonly fields?: infer Fields } } }
  ? InputNamesOf<Fields>
  : never

type InputFieldsOf<Options> =
  | (Options extends { readonly user?: { readonly additionalFields?: infer Fields } } ? InputNamesOf<Fields> : never)
  | (Options extends { readonly plugins?: ReadonlyArray<infer Plugin> } ? PluginInputFieldsOf<Plugin> : never)

/**
 * The user fields a visitor may set at sign-up, as the registered Better
 * Auth declares them: its `user.additionalFields` and its plugins' user
 * fields, such as the phone-number plugin's `phoneNumber`, each whose `input`
 * is not false.
 */
export type BetterAuthInputField = [AuthOptions] extends [never] ? string : InputFieldsOf<AuthOptions>

/** Options for {@link betterAuthHandler}. */
export interface BetterAuthHandlerOptions {
  /**
   * The user fields a visitor may set through Better Auth's own API, at
   * sign-up, on a first email-OTP sign-in or phone-number verification, and
   * later with its update-user, where the application's actions do not
   * validate them: the application's fields declared `input: true`, and its
   * plugins' fields, such as the username plugin's `username`. A request
   * setting any other is refused. Leave out the phone-number plugin's
   * `phoneNumber`: a member proves a number through `/phone-number/verify`
   * once signed in.
   */
  readonly settable: ReadonlyArray<BetterAuthInputField>
}

/** Options are required once the registered Better Auth declares user fields a visitor may set. */
type BetterAuthHandlerArguments = [InputFieldsOf<AuthOptions>] extends [never]
  ? [options?: BetterAuthHandlerOptions]
  : [options: BetterAuthHandlerOptions]

/**
 * Better Auth's endpoints that write a visitor's user fields from the
 * request's body: its `parseUserInput` call sites. Besides sign-up and
 * update-user, the emailOTP plugin's sign-in and the phoneNumber plugin's
 * verify create the user on first use (unless emailOTP's `disableSignUp`, or
 * with phoneNumber's `signUpOnVerification`) from the rest of the body.
 * Checked against better-auth 1.7.16; the admin plugin's create-user and
 * update-user take fields from an admin, whose permissions Better Auth checks.
 */
const USER_WRITING_ENDPOINTS = new Set(['/update-user', '/sign-in/email-otp', '/phone-number/verify'])

const writesUser = (path: string): boolean => path.startsWith('/sign-up/') || USER_WRITING_ENDPOINTS.has(path)

/**
 * The user fields Better Auth lets a visitor set, merged as its
 * `getFields(options, 'user', 'input')` merges them: the application's
 * `user.additionalFields`, then each plugin's `schema.user.fields`, each whose
 * `input` is not false. A plugin's field, such as the phone-number plugin's
 * `phoneNumber`, is written at sign-up like the application's own.
 */
function inputUserFields(options: object): ReadonlyArray<string> {
  const user: unknown = Reflect.get(options, 'user')
  const plugins: unknown = Reflect.get(options, 'plugins')
  const pluginFields = (Array.isArray(plugins) ? plugins : []).map((plugin: unknown) => {
    const schema: unknown = plugin instanceof Object ? Reflect.get(plugin, 'schema') : undefined
    const users: unknown = schema instanceof Object ? Reflect.get(schema, 'user') : undefined

    return users instanceof Object ? Reflect.get(users, 'fields') : undefined
  })
  // A later declaration of a name replaces an earlier one, as in Better Auth.
  const fields: Record<string, unknown> = Object.assign(
    {},
    ...[user instanceof Object ? Reflect.get(user, 'additionalFields') : undefined, ...pluginFields]
      .filter((declared) => declared instanceof Object)
  )

  return Object.entries(fields)
    .filter(([, field]) => !(field instanceof Object && Reflect.get(field, 'input') === false))
    .map(([name]) => name)
}

/**
 * Body keys an endpoint reads as its own input, not as user fields to write:
 * phone-number verify's `phoneNumber` is the number its code proves.
 */
const ENDPOINT_INPUT_KEYS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['/phone-number/verify', new Set(['phoneNumber'])],
])

/**
 * Forward the request to Better Auth's own API, for browser code that calls
 * it directly (Better Auth's client SDK, an OAuth provider's callback).
 * Register it under Better Auth's base path:
 *
 * ```ts
 * routes.all(paths.authApi, betterAuthHandler())
 * ```
 *
 * It exposes every endpoint Better Auth and its plugins define, including
 * sign-up, update-user and the plugin sign-ins that create a user (email
 * OTP, phone-number verify), which write user fields without the
 * application's validation: those declared `input: true`, and plugins' own,
 * such as `phoneNumber`. Name the ones a visitor may set there in `settable`,
 * which TypeScript asks for once the registered Better Auth declares any; a
 * request setting another is refused with a 400. A body over setupWeb's
 * `bodyLimit` is refused with a 413 before Better Auth reads it, and one of
 * those calls or a sign-in in a type other than JSON or a form with a 415. A
 * server-rendered app that signs users in with `betterAuthRedirect` needs it
 * only for OAuth callbacks.
 */
export function betterAuthHandler(
  ...[options]: BetterAuthHandlerArguments
): Effect.Effect<Response, HttpError | AuthRateLimitError | UnauthorizedError, RequestService | AuthService> {
  const settable = new Set<string>(options?.settable ?? [])

  return forAnyVisitor(Effect.gen(function* () {
    const auth = yield* AuthService
    const request = yield* RequestService

    if (!isBetterAuthInstance(auth)) {
      return yield* new HttpError({ status: 500, message: 'Better Auth is not configured: setupWeb has no auth.client.' })
    }

    const raw = request.raw()
    const limit = request.bodyLimit ?? DEFAULT_BODY_LIMIT

    if (!(limit >= 0)) {
      return yield* Effect.die(new RangeError(`bodyLimit is a number of bytes, not ${String(limit)}.`))
    }

    const path = yield* Effect.promise(() => handlerPath(auth, raw))

    yield* signedInToMove(path, new URL(raw.url).searchParams.getAll('token'))

    // Better Auth reads whole every body it is handed, so it is handed the
    // body read within the limit, in a request of its own; `raw` stays the
    // request the framework knows.
    const forwarded = yield* withinBodyLimit(raw, limit)
    const defense = yield* ObservedDefenseHolder
    // The body, for the endpoints the framework checks; the handler then
    // reads it itself. One the framework cannot read is refused, so Better
    // Auth never reads a body the checks did not see.
    const checked = isPasswordSignIn(path) || writesUser(path)
    const read = checked || (defense !== undefined && sendsTo(path))
      ? yield* Effect.promise(() => bodyOf(forwarded))
      : undefined

    if (checked && read === undefined) {
      return yield* new HttpError({ status: 415, message: 'Send this request as JSON or a form.' })
    }

    const body = read?.body
    const options = yield* Effect.promise(() => optionsOf(auth))

    if (writesUser(path) && body instanceof Object) {
      // Without Better Auth's options, the fields a visitor may not set are
      // unknown, so none is let through: refusing fails closed.
      if (options === undefined) {
        return yield* new HttpError({
          status: 500,
          message: "This request writes user fields, which betterAuthHandler checks against Better Auth's options, and setupWeb's auth.client returned a wrapper, such as one that loads Better Auth on first use, that shows neither them nor Better Auth's $context: return Better Auth's instance, or forward its $context from the wrapper.",
        })
      }

      const own = ENDPOINT_INPUT_KEYS.get(path)
      const userFields = inputUserFields(options)
      const refused = new Set(userFields.filter((field) =>
        !settable.has(field) && own?.has(field) !== true && Object.hasOwn(body, field)))

      // Better Auth's `username` plugin runs a `/sign-up/email` before-hook that
      // copies `displayUsername` into `username` when `username` is omitted, and
      // `username` into `displayUsername` when `displayUsername` is omitted.
      const plugins: unknown = Reflect.get(options, 'plugins')
      const hasUsernamePlugin = Array.isArray(plugins) && plugins.some((plugin) =>
        plugin instanceof Object && Reflect.get(plugin, 'id') === 'username')
      if (path === '/sign-up/email' && hasUsernamePlugin) {
        const hasDisplay = Object.hasOwn(body, 'displayUsername') && typeof Reflect.get(body, 'displayUsername') === 'string'
        const rawUsername: unknown = Reflect.get(body, 'username')
        const rawDisplay: unknown = Reflect.get(body, 'displayUsername')

        if (hasDisplay && rawUsername === undefined && userFields.includes('username') && !settable.has('username')) {
          refused.add('username')
        }
        if (Object.hasOwn(body, 'username') && Boolean(rawUsername) && !rawDisplay && userFields.includes('displayUsername') && !settable.has('displayUsername')) {
          refused.add('displayUsername')
        }
      }

      if (refused.size > 0) {
        return yield* new HttpError({
          status: 400,
          message: `This request sets ${[...refused].join(', ')}, which visitors may not set through this API.`,
        })
      }
    }

    const attempt = yield* signInAttempt(path, raw.headers, accountOf(path, body, options))
    const response = yield* withinSignInLimits(
      attempt,
      Effect.tryPromise({
        // A sign-up may be sent twice: again, it is sent from a copy of the
        // body, which forwarded holds read within the limit.
        try: (): Promise<Response> => {
          const copy = forwarded.clone()
          const email = body instanceof Object ? Reflect.get(body, 'email') : undefined
          let sent = 0

          return mendSignUp(auth, path, email, async () => {
            sent += 1

            return sent === 1
              ? auth.handler(forwarded)
              : auth.handler(new Request(forwarded.url, { method: forwarded.method, headers: forwarded.headers, body: await copy.arrayBuffer() }))
          })
        },
        catch: (cause) => new HttpError({ status: 502, message: 'Authentication service failed.', cause }),
      }),
      options
    )

    // Better Auth's own server error is the application's to answer, with its
    // error page or JSON envelope, as a failure of the authentication service.
    if (response.status >= 500) {
      return yield* new HttpError({ status: 502, message: 'Authentication service failed.', cause: response })
    }

    if (defense !== undefined) {
      if (response.status === 429) defense.defenseRefusal ??= 'sign_in_refused'
      if (isPasswordSignIn(path) && response.status === 401) defense.defenseRefusal ??= 'sign_in_failed'
      yield* noteAuthSignal(defense, path, body, response.status)
    }

    return response
  }))
}

/** The request's path under Better Auth's base path, as its endpoints name theirs. */
async function handlerPath(auth: BetterAuthInstance, request: Request): Promise<string> {
  const context = auth.$context === undefined ? undefined : await auth.$context
  const base = context?.baseURL !== undefined && context.baseURL !== ''
    ? new URL(context.baseURL).pathname
    : auth.options?.basePath ?? '/api/auth'
  // Repeated and trailing slashes are dropped, as a router that collapses
  // them would, so `//sign-in/email` is the sign-in its limits apply to.
  const pathname = new URL(request.url).pathname.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1')
  const prefix = base.replace(/\/$/, '')

  return pathname.startsWith(`${prefix}/`) ? pathname.slice(prefix.length) : pathname
}

/**
 * The request with its body read within `limit` bytes, or itself when it has
 * none. A body over the limit is refused with a 413: at once when its
 * declared Content-Length passes the limit, and otherwise at the first chunk
 * past it, so Better Auth never reads more.
 */
function withinBodyLimit(request: Request, limit: number): Effect.Effect<Request, HttpError> {
  if (request.body === null) return Effect.succeed(request)

  return Effect.tryPromise({
    try: async () => new Request(request, { method: request.method, body: await readBody(request, limit) }),
    catch: (cause) => cause instanceof BodyTooLarge
      ? new HttpError({ status: 413, message: `This request is too large: send at most ${formatBytes(cause.limit)}.` })
      : new HttpError({ status: 400, message: 'The request body could not be read.', cause }),
  })
}

/**
 * Config for better-auth logout actions.
 */
export interface BetterAuthLogoutConfig<Path extends string = string> {
  /** Where to send the signed-out visitor: a declared path. Defaults to `/`. */
  redirectTo?: Path & PathTarget<Path>
  /**
   * The session cookies to expire when Better Auth's sign-out sets none, in
   * place of Better Auth's default names: for an application that renamed
   * them. Application cookies go in `clear`.
   */
  cookieNames?: string[]
  /**
   * Application cookies to clear on every sign-out, such as an impersonation
   * pointer: their `cookie(...)` declarations.
   */
  clear?: ReadonlyArray<Cookie<unknown>>
}

/**
 * Sign the visitor out and redirect. Signing out goes through Better Auth's
 * request handler, as every call does, and the session cookies it expires
 * reach the redirect; a sign-out Better Auth refuses, such as one without a
 * session, still expires them. web() sees the session end, so the page the
 * redirect renders clears Inertia's history of the signed-in pages. A JSON
 * client gets a 204 with the expired cookies instead, never a redirect to a
 * page, which is often the sign-in page.
 */
export function betterAuthLogoutAction<const Path extends string = '/'>(
  config: BetterAuthLogoutConfig<Path> = {}
): Effect.Effect<Response, never, RequestService | AuthService> {
  return forAnyVisitor(Effect.gen(function* () {
    const auth = yield* AuthService
    const request = yield* RequestService
    // A route always has the cookie jar; a direct call without one clears none.
    const jar = yield* Effect.serviceOption(CookieService)

    if (Option.isSome(jar)) {
      for (const declared of config.clear ?? []) {
        yield* Effect.provideService(declared.clear, CookieService, jar.value)
      }
    }

    if (!isBetterAuthInstance(auth)) {
      return yield* Effect.die(new Error('Better Auth is not configured: setupWeb has no auth.client, or it returned something that is not a Better Auth instance.'))
    }

    // Signing out through Better Auth ends the session in the database. When
    // Better Auth cannot be reached, the cookies below still sign the browser out.
    const answered = yield* Effect.tryPromise(() => sendThroughHandler(auth, request.raw(), 'signOut', {})).pipe(
      Effect.orElseSucceed(() => undefined)
    )

    const location = config.redirectTo ?? '/'
    yield* assertSafeRedirectLocation(location, request.url)
    const headers = new Headers({ Location: location })

    if (answered !== undefined) appendSetCookies(headers, answered.headers)

    // The application's session cookie names come from setupWeb's settings,
    // which a direct call without a route has none of.
    const cookies = Option.match(yield* Effect.serviceOption(WebSetupService), {
      onNone: () => sessionCookies(),
      onSome: (setup) => setup.sessionCookies,
    })
    const toExpire = cookies.toExpireOnSignOut(request.header('Cookie'), config.cookieNames)

    if (!headers.has('set-cookie')) {
      appendLogoutCookies(headers, toExpire, crossSubDomain(auth))
    } else {
      // Better Auth expires its session's cookies, and no others: the session
      // an admin keeps while impersonating is the one this browser still holds.
      const expired = new Set(headers.getSetCookie().map((cookie) => withoutBrowserPrefix(setCookieName(cookie))))

      const left = cookieNames(request.header('Cookie')).filter(cookies.isSession).map(withoutBrowserPrefix)

      appendLogoutCookies(headers, left.filter((name) => !expired.has(name)), crossSubDomain(auth))
    }

    if (wantsJson((name) => request.header(name))) {
      headers.delete('Location')

      return new Response(null, { status: 204, headers })
    }

    return new Response(null, { status: 303, headers })
  }))
}

function appendSetCookies(target: Headers, source: Headers): void {
  for (const cookie of source.getSetCookie()) target.append('set-cookie', cookie)
}

function appendExpiredCookie(
  target: Headers,
  name: string,
  options: { secure?: boolean; domain?: string } = {}
): void {
  const base = `${name}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax`
  const value = options.secure ? `${base}; Secure` : base
  target.append('set-cookie', value)
  // A browser keeps a cookie set for a domain apart from one with none, so
  // one Better Auth set across subdomains goes only by naming it.
  if (options.domain !== undefined) target.append('set-cookie', `${value}; Domain=${options.domain}`)
}

/** The domain Better Auth sets its cookies for across subdomains, if it does. */
function crossSubDomain(auth: unknown): string | undefined {
  const options: unknown = Object.getOwnPropertyDescriptor(auth, 'options')?.value
  const advanced: unknown = options instanceof Object && 'advanced' in options ? options.advanced : undefined
  const cross: unknown = advanced instanceof Object && 'crossSubDomainCookies' in advanced ? advanced.crossSubDomainCookies : undefined

  return cross instanceof Object && 'enabled' in cross && cross.enabled === true && 'domain' in cross && typeof cross.domain === 'string'
    ? cross.domain
    : undefined
}

/** Expire each of these cookies, and its `__Secure-` and `__Host-` forms, which only a secure cookie expires. */
function appendLogoutCookies(target: Headers, names: readonly string[], domain?: string): void {
  for (const name of names) {
    appendExpiredCookie(target, name, { domain })
    appendExpiredCookie(target, `__Secure-${name}`, { secure: true, domain })
    appendExpiredCookie(target, `__Host-${name}`, { secure: true })
  }
}

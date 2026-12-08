---
name: popcomputer-web
description: Rules and a canonical action for building applications on @popcomputer/web (formerly honertia), the Effect-native, server-driven web framework on Hono, Inertia, Better Auth, Drizzle and Cloudflare Workers. Use whenever writing or changing code in a project whose package.json depends on @popcomputer/web or honertia - actions, routes, pages, validation, route model binding, auth, database writes, caching, background work or tests - and when the user mentions popcomputer, @popcomputer/web, popweb or honertia. Do not use for plain Hono APIs without Inertia or Effect projects without this framework.
---

# @popcomputer/web for coding agents

These rules are the package's `AGENTS.md`. When the project has
`node_modules/@popcomputer/web/AGENTS.md`, read that copy: it matches the
installed version, as do the files beside it in
`node_modules/@popcomputer/web/docs/`, one short file per task. For a new
application, follow `node_modules/@popcomputer/web/docs/setup.md`.

A project on an earlier release, or one that imports from `honertia`, the
framework's former package, upgrades first: follow `UPGRADING.md`, in
`node_modules/@popcomputer/web/` once 1.2.1 or later is installed and at
https://github.com/PatrickOgilvie/popcomputer-web/blob/main/UPGRADING.md. It
also moves the project's own code from Effect 3 to Effect 4.

Rules for writing an application on `@popcomputer/web`. Each rule names the one
API to use; the files in `docs/` beside this one explain each task, one short
file per task, and `docs/which-api.md` names the file for each. Every
TypeScript example here and in `docs/` type-checks against the package.

## Rules

1. **Declare once, in `setupWeb`, and register it.** `export const web =
   setupWeb(new Hono<Env>(), config)` in `src/app.ts` owns rendering, the
   database, auth, route binding parsers, pages, shared props, flash and the
   error page, and declares their types as values. Register it once with
   `declare module '@popcomputer/web' { interface Register { web: typeof web } }`;
   every other type derives from it. Never declare a type the config already
   declares. Declare the Worker's vars and secrets once, in `src/env.ts`,
   with `defineEnv` from `@popcomputer/web/env`: `secret(schema, {
   generate: randomSecret })` for a secret the app can make itself,
   `secret(schema)` for one someone sets, `variable(schema)` for a var, `{
   optional: true }` for one the Worker runs without. Type the bindings as
   `EnvBindings<typeof env>` and the other bindings beside it, and pass it
   as `setupWeb`'s `env`, which checks each isolate's bindings before it
   serves, and read each one as its schema decodes it with
   `yield* env.config.NAME` (a secret `Redacted`, an optional one an
   `Option`). Do not add framework middleware or register routes on the Hono
   app by hand.
2. **Every handler is an action.** Wrap an `Effect.gen` in `action(...)` and
   register it on the `routes` that `setupWeb` returns, or that
   `web.services(...)` returns with the application's own services:
   `routes.get/post/put/patch/delete(paths.project, action, { name })`.
   Declare every path once in `src/paths.ts` (`project: '/projects/{project}'`)
   and pass it as `setupWeb`'s `paths`, so `routes`, `redirect`, `back` and
   `href` accept only declared paths. Build every URL from it:
   `redirect(paths.project, { project: id })` in actions,
   `href(paths.project, { project: id })` from `@popcomputer/web/paths` in
   React. Registrations chain. `routes` accepts only actions whose services
   the setup provides.
3. **Declare every page's props as an Effect Schema** in `src/pages.ts` and
   pass the object as `setupWeb`'s `pages`. Take a table's columns from the
   table: `tableSchema(schema.projects).mapFields(Struct.pick(['id',
   'name']))` from `@popcomputer/web/schema`, and declare the signed-in user
   as `auth.session: betterAuthSession(tableSchema(schema.user))` (with
   `tableSchema(schema.session)` second when a plugin adds session fields),
   with Better Auth's `additionalFields: betterAuthFields(schema.user, { role: {
   input: false } })`. Type each React page as `WebPage<'Projects/Show'>`
   from `@popcomputer/web/react`; its props, the shared `auth.user` and
   `errors` follow. Type a form's fields as `FormInput<typeof Schema>`, from
   the schema its action validates. Declare props shared with every
   page in `shared`, computed when a page renders by
   `routes.provide(shareProps(effect))`, and flash values in `flash`.
4. **End every branch with a response helper:** `return yield* render(...)`,
   `redirect(...)`, `back(...)`, `json(Schema, value)`, `jsonOrRender(...)`,
   `file(...)`, `notFound(...)`, `forbidden(...)`, `invalid(...)` or
   `httpError(status, message, Schema, body)`. Declare an application cookie
   once, `cookie('cart', Schema, { path })`, and read, set and clear it
   through the declaration; sign one the server must trust
   (`signed: { secret: 'COOKIE_SECRET' }`), since an unsigned one holds
   whatever the visitor sends. `yield* flash(key, value)` before a redirect hands a
   message to the page it leads to; a helper or guard layer that must send the
   visitor elsewhere fails with `redirectNow(path, params)`. Expected
   failures are typed Effect failures:
   turn a domain error into a response with `Effect.catchTags`, such as
   `invalid({ amount: error.message })` to show it beside its form field. A
   failure the action cannot answer, such as another system being down, is a
   defect: pipe that call through `Effect.orDie`, which answers 500 and hands
   the failure to the error observer; never over `authorize()`, `bound()`,
   `validateRequest` or the database, whose failures are answers. Give a page
   that reports a failure its status, `render('Signing/LinkInvalid', {},
   { status: 404 })`, and a JSON client the failure itself, `notFound(...)`
   when `yield* prefersJson` says it is one, since a JSON client gets every
   failure in the JSON envelope. A handler that ends differently per branch
   branches inside `Effect.gen`,
   whose branches TypeScript combines. Do not `throw` in an action. An
   endpoint's action (rule 13) returns its success value instead.
5. **Declare an action's input as its first argument,
   `action(form(Schema), (input) => Effect.gen(...))`,** or, in an
   endpoint's action, in its contract (rule 13): the handler receives it
   decoded, after the route's layers, and the route table records it. Read
   input with `validateRequest(Schema, options)` inside the action only
   when its schema or options depend on what the action did first (a
   `redirectTo` built from a bound record, a second schema the first
   answers choose) or when the action answers its failure itself. Build schemas
   from `@popcomputer/web/schema` validators (`requiredString`,
   `nullableString`, `coercedNumber`, `checkbox`, `email`, `uuid`, `isoDate`
   and `isoDateTime` for a day or a moment with its zone, ...), which
   accept form posts as well as JSON (an API rejects undeclared query
   parameters with `request: { order: ['query'] }, parseOptions: {
   onExcessProperty: 'error' }`), `nullable(...)` for a filter a GET form
   may send empty, and `upload({ types: [...] })` for files, served back with
   `file(...)`; a body over 1 MiB is refused, so an action taking larger
   files raises `form(Schema, { bodyLimit })`. A form that
   fails validation goes back to the page it came from (its Referer; without
   one, the page its form is on, `form(Schema, { page: paths.page })`, or
   its own path's page, else `/`), which receives the field errors as
   `errors`; a JSON client gets a `422`. A key that route params, query and
   body provide with different values fails validation.
   Read headers and a raw body (a webhook signature) with `RequestService`.
6. **Load route models with `{param}` placeholders and `bound('param')`, and
   say in each binding who may load its record.** Name each model's Drizzle
   table in `setupWeb`'s `bindings` with `routeBinding` and one option:
   `routeBinding(schema.projects, { ownedBy: 'userId' })` for its owner only,
   a column that references `user.id` (anyone else gets the 404 a missing
   record gets, and a signed-out visitor is asked to sign in), `{ publicWhen: { visibility: 'public' } }` for
   anyone when its columns hold those values, `{ public: true }` for
   anyone, or `{ guarded: true }` when
   a guard layer decides, such as an organization's membership guard. Never
   check ownership in the action instead: a page anyone may see binds the
   table a second time, under its own name and path
   (`showcase: routeBinding(schema.projects, { publicWhen: { visibility: 'public' } })`).
   The model is the table's row, checked against its columns. Bind every
   record a path names, nested ones scoped to their parent with `scope`,
   whose option then decides, a membership by its user too
   (`/orgs/{organization:slug}/members/{member:userId}` with
   `member: routeBinding(schema.memberships, { scope: { organization: { foreignKey: 'organizationId' } } })`),
   and never read a record's id
   from the path to query for it yourself (a plain parameter, such as an
   invitation token, or the id of a record served from the data cache, is
   read in the action's `form(Schema)` and looked up like any input);
   to lock a bound record inside `dbTransaction`, read it again by its id with
   `.for('update')`. When the action needs the signed-in user, call
   `authorize()` before `bound()`: models load on the first `bound()` call,
   and a missing row is a 404. A record the user may not see answers 404,
   so its existence stays private; use
   `authorize((auth) => rule)` (a 403) for a record the user can see but not
   change. `bound('project')` type-checks only on a route whose path or
   prefix has `{project}`, in an action or in a layer guarding it.
7. **Authorize with `authorize()` or `authorize((auth) => rule, message)`.** Use
   `currentUser` when signing in is optional. A rule a group of routes shares
   is a `guard(...)` provided to it, `routes.provide(guard(effect))`; a
   membership guard finds the visitor's membership,
   `guard(CurrentMember, effect)`, and each action states the role or
   permission it needs, `yield* can('members.role')`, as `docs/guards.md`
   shows. Guard a group of routes from signed-out visitors with
   `routes.provide(RequireAuthLayer)`, which sends a signed-out visitor to
   `auth.signInPath`, or `routes.provide(RequireGuestLayer)`, which sends a
   signed-in one to `auth.homePath`. Validate a sign-in's password with
   `currentPassword`, which never trims it, and a new one with `password(...)`.
   Sign users in and up with an action that validates its form and returns
   `betterAuthRedirect('signInEmail', { body: input }, { redirectTo, errors })`
   from `@popcomputer/web/auth`, which sends the call through Better Auth's
   handler so the limits apply; call Better Auth for a result the action
   uses with `betterAuthCall(endpoint, { body })`. Never call `auth.api` from
   an action: it skips them. Both find the endpoint on Better Auth's
   instance, so give `auth.client` the instance, not a wrapper that loads
   Better Auth on first use; `betterAuthHandler` and the sign-in limits read
   its options, and through a wrapper that forwards neither them nor
   `$context` they refuse what they cannot check. Limit password guessing with `setupWeb`'s
   `auth.signInLimits: { limiter: 'SIGN_IN_LIMITER', table: schema.rateLimit }`
   (a Workers Rate Limiting binding, and Better Auth's `rateLimit` table for
   each account's failures), sweep the table with
   `routes.scheduled(() => sweepSignInFailures)`, and keep
   `betterAuth({ rateLimit: { enabled: true, storage: 'memory' } })`. Keep
   `emailAndPassword: { enabled: true, requireEmailVerification: true }` and
   an `emailVerification.sendVerificationEmail` whose email tells a recipient
   who did not sign up to ignore it, with `autoSignInAfterVerification` off,
   as docs/auth.md's `createAuth` does: a password whose address nobody has
   proven then signs no one in. Its link opens a page whose button posts the
   token to the action that proves the address, so a mail scanner's fetch of
   the link proves nothing. Better
   Auth's plugins (organizations, two-factor, magic links, OAuth providers)
   stay Better Auth's: call their endpoints by name the same way, and email
   a magic link, as the verification link, to a page whose button posts its
   token. Sign in through an OAuth provider (`socialProviders`, or `genericOAuth` for a
   company's own) with `betterAuthRedirect('signInSocial', ...)`, and serve
   its callback alone, `routes.get(paths.authCallback, betterAuthHandler())`,
   with `account: { accountLinking: { disableImplicitLinking: true } }` and
   `onAPIError: { errorURL }` in `betterAuth`; register
   `routes.all(paths.authApi, betterAuthHandler({ settable }))` only for
   Better Auth's client SDK, naming the user fields visitors may set there,
   the application's `input: true` ones and plugins' such as `username`, never
   `phoneNumber`, which a member proves through `/phone-number/verify` once
   signed in. On D1, Better Auth writes each row in its own statement: write
   rows that must exist together, such as an organization and its owner, in
   your own `dbBatch`. Make the application's
   own record of a new member on their first visit, in a guard layer, since
   users from OAuth providers and magic links never pass through a sign-up
   action. A role a user
   holds per team or workspace lives on a membership row a guard layer
   reads (the organization plugin's `member` table), not on the user. Register a JSON
   API's routes on `routes.jsonApi()`, with their declared paths
   (`routes.jsonApi().provide(KeyAuth).get(paths.apiInvoices, ...)`), so every
   failure there answers JSON (a 401, not a redirect to sign in), and
   authenticate its keys in a layer that fails with
   `new UnauthorizedError({ message, challenge: 'Bearer' })`.
8. **Use the database only through `dbQuery`, `dbMutation`, `dbTransaction`
   and `dbBatch`:** `yield* dbQuery((db) => db.select()...)` to read,
   `dbMutation((db) => db.insert(...))` to write. Operations that must
   succeed together, with any Effect logic between them, go in
   `dbTransaction(Effect.gen(...))` (Postgres, MySQL, libsql); on Cloudflare
   D1, put the writes in one `dbBatch` and enforce limits inside the write
   statement, inserting a row only while a condition holds with
   `db.insert(table).select(db.select(rowOf(table, values)).from(...).where(condition))`. Write only validated input and values the server derives, and
   scope `where` clauses with bound models. State an invariant concurrent
   requests could break as a database constraint (`CHECK (stock >= 0)`, a
   unique idempotency key or webhook event id, or a trigger raising a named
   abort on D1) and handle `DatabaseConstraintViolation` by its `constraint`
   and `constraintName`, or show a named rule beside its fields with
   `constraintFieldErrors({ name: { field: 'message' } })`. Pipe a write through
   `uniqueFieldErrors({ column: 'message' })` to show a duplicate as a field
   error.
9. **Give the application's own services with `web.services({ app, request })`,**
   after registering `web`, in place of `export const { app, routes } = web`:
   `export const { app, routes } = web.services({ app: ProjectsLive, request:
   (c) => auditLogFor(c.env.KV) })`. The `routes` it returns accept actions
   that use them. `app` is for services built once and shared
   (configuration, in-memory caches), `request` for anything that holds the
   request's bindings (D1, KV, Hyperdrive). Define them with
   `Context.Service` and `Layer`, and read vars and secrets with
   `env.config.NAME` from `src/env.ts`, Effect `Config` decoded by each
   one's schema, which reads the request's or the job's bindings
   (`config.string('NAME')` reads a binding the declaration does not hold).
   A layer's type is inferred, even when it uses `dbQuery`, `config` or
   `bound`.
10. **Run work that outlives the response with `background('name', effect)`.**
    Give the Worker's `scheduled` and `queue` handlers as
    `routes.scheduled((event) => effect)` or named schedules
    `routes.scheduled({ dailySweep: { cron: '0 3 * * *', run: (event) => effect } })`
    and `routes.queue(reminders, (message) => effect)`, which run the work with
    the application's services, never through a hidden route. Declare each
    queue once, `queue('REMINDERS', MessageSchema)` in `src/queues.ts`, and
    send through it, `yield* reminders.send(message)`, never through the
    binding; test them with `testQueue`, `testBatch` and `testEnv`. Declare
    mail once with `defineMail` and `mail` in `src/mail.ts` (`yield*
    emails.send.welcome(to, input)`, `emails.sender(c.env)` outside actions),
    AI tasks once with `defineAi` and `task` in `src/ai.ts` (`yield*
    ai.run.triage(input)`), pass `mail`, `ai`, and producer `queues` to
    `setupWeb` so `web.toJson()` exports them, mark sensitive form/payload
    fields with `sensitive(Schema)`, and test mail, AI, and observer hooks
    with `testMailbox()`, `testAi()`, and `testObserver()`. Declare multi-step
    persisted workflows with `workflowSpec` and `state.*` in
    `src/workflows/*.spec.ts` (importing only `effect` and
    `@popcomputer/web/effect`), implement them exhaustively with
    `implementWorkflow`, register with `routes.workflow(flow)`, export `export
    const stepWorkflow = routes.workflowHandler()`, start and signal via
    `yield* spec.start(...)` and `yield* spec.signal(...)`, and test with
    `testWorkflows()` and `fuzzWorkflow()`.
11. **Give `cache: 'private'` to routes whose page reads something the framework
    cannot see,** such as an external `fetch()` or the current time, and
    `cache: 'no-store'` to one no cache may keep, such as a signed preview. Pages that
    read bindings, headers or bound models are already rendered per request.
    A route that changes records cached pages show purges them with
    `purges: true`, and an action adds other records it changed with
    `purgeCache(recordCacheTag('listings', id))`. Give data kept with
    `cache(key, effect, schema, { ttl, tags })` the same tags, so the same
    purges invalidate it. An API that authenticates each request (a bearer
    token) caches its data this way, after authenticating, never its
    response.
12. **Test through the app.** `app.request(path, init, testEnv(layer,
    bindings))` from `@popcomputer/web/testing` runs the real route;
    `signedIn(row)` signs the request in (pass the seeded user row when the
    user table has columns of its own), `testBrowser(app, env)` carries a
    visitor's cookies across requests, and `readPage(res, 'Name')` reads
    an `X-Inertia` response typed by the page registry. Test against the
    production database family: PGlite for Postgres (`testEnv`'s `database`),
    migrated with `applyMigrations`, and for D1 a database of each test's own
    from `testD1({ migrations: './migrations' })`, the folder wrangler applies, stopped by
    `afterAll(() => databases.dispose())` in `bunfig.toml`'s preload; a `fuzz`
    property's cases share the one `await databases.reusable()` gives, and
    call its `empty()` as each starts. Replace a service
    that reaches another system with `Layer.succeed(Service, fake)` in the
    layer, wherever the application gives that service (`web.services` or
    `routes.provide`), stand in for an OAuth provider with `testOAuthProvider({ ... })`
    and sign people in through it with `signIn(browser, path, person)`, and move time with `testClock()`, which works when rules read the
    time through Effect's `Clock` or `DateTime.now`; `time.settle(request)`
    runs a request whose retries wait on the clock. A new test must fail
    when the behaviour it covers is reverted: plant the bug first (undo the
    fix, or break the rule), watch the test fail, then restore the code. A
    test that passes either way checks nothing. Fuzz the application's
    routes with `fuzzRequest({ paths, routes, params, people })` from
    `@popcomputer/web/fuzz`, which makes each route's form from its
    action's `form(Schema)`, sending each request with `sendFuzzRequest`
    and checking its answer with `brokenPromises`, `leaks`,
    `strangerWrites` (given `ownership(routes, table)`) and
    `refusedWrites`, as `docs/fuzzing.md` shows, and add the application's
    own rules beside them; give each new placeholder its values, and
    `forms` only a request it cannot generate, such as a file's. Watch whole
    rows, `db.select().from(table)`, since the rules see only the columns
    they are given, and give `fuzz` one request for each write as `examples`,
    since chance reaches a given write too rarely to count on, as
    `docs/fuzz-writes.md` shows. Run thousands of cases when the owner asks
    for them, not after each change; a failure the input does not
    explain stops the run, so look at the machine before the route it names
    (`docs/fuzz-runs.md`). Read who
    reaches each route with `routes.access()`. Send sequences of them to one
    database with `fuzzSession` and `startFuzzSession`, as
    `docs/fuzz-sessions.md` shows, naming in `creates` each placeholder
    whose records an action creates. Check any other rule on generated
    inputs with `fuzz(arbitrary, holds)`, and a lifecycle on sequences of
    its steps from `stepsOf(step, { maxLength })`, not Effect's
    `Arbitrary.array`, whose sequences hold two or three steps.
13. **Declare every JSON endpoint once, as a contract,** in `src/endpoints.ts`:
    `endpoint.post(paths.apiProjects, { body, success, status: 201, errors:
    { 409: SlugTaken } })` from `@popcomputer/web/endpoint`, with `query`,
    `body` and `headers` schemas for its input, `success` for its body and
    each failure a client tells apart as an `S.TaggedError` under its status.
    Declare a JSON number with Effect's schemas (`S.Int.check(S.isGreaterThan(0))`),
    not the form validators, which accept `"12"` for a form's sake.
    Give it `auth: true` when it needs a signed-in user, which the handler
    then receives as `auth`, rather than calling `authorize()` in it.
    Implement it with `action(endpoints.createProject, ({ auth, params, body }) =>
    Effect.gen(...))`, which receives the input decoded and returns the
    success value, and register it with `routes.endpoint(createProject)`,
    which takes the method and path from the contract. Do not call
    `validateRequest` or `json` in it. Test it with `call(endpoints.x, input,
    { fetch: (request) => app.request(request, undefined, env) })`, and
    publish `openApi(endpoints, { title, version, security })`. Pages' forms stay ordinary actions.

Every name has one entrypoint: `@popcomputer/web` for `setupWeb`, template
helpers and Hono middleware; `@popcomputer/web/effect` for actions, routes,
responses, pages, the database, services and errors;
`@popcomputer/web/schema` for validators; `@popcomputer/web/auth` for the
Better Auth integration; `@popcomputer/web/cache` for the KV cache;
`@popcomputer/web/drizzle` for `rowOf`; `@popcomputer/web/endpoint` for
`endpoint`, `call` and `openApi`, on the server and in clients alike;
`@popcomputer/web/env` for `defineEnv`, `secret`, `variable` and
`checkEnv`, in the Worker and in scripts alike;
`@popcomputer/web/lint` for `webLint`, in `oxlint.config.ts`;
`@popcomputer/web/vite` for `reloadWorkerModules`, in `vite.config.ts`;
`@popcomputer/web/fence` for `commandPolicy` and `disableDirectives`,
behind the `popweb-fence` command an agent's hook and the commit gate run;
`@popcomputer/web/react` for page component types; `@popcomputer/web/paths`
for `href`, in React and actions alike; `@popcomputer/web/testing` in tests;
`@popcomputer/web/fuzz` for `fuzz`, `stepsOf`, `fuzzRequest` and the rules
answers keep, in tests.

## A complete action

```ts
// src/actions/projects/update.ts
import { eq } from 'drizzle-orm'
import { Effect, Schema as S } from 'effect'
import { action, bound, dbMutation, flash, form, redirect } from '@popcomputer/web/effect'
import { nullableString, requiredString } from '@popcomputer/web/schema'
import { paths } from '../../paths'
import { projects } from '../../schema'

const UpdateProject = S.Struct({
  name: requiredString,
  description: nullableString,
})

export const updateProject = action(form(UpdateProject), (input) =>
  Effect.gen(function* () {
    // Its owner's only: the binding is ownedBy 'userId'.
    const project = yield* bound('project')

    yield* dbMutation((db) =>
      db.update(projects).set(input).where(eq(projects.id, project.id))
    )
    yield* flash('success', 'Project saved.')

    return yield* redirect(paths.project, { project: project.id })
  })
)
```

Register it beside the other routes in `src/routes.ts`:

```ts
routes.put(paths.project, updateProject, { name: 'projects.update' })
```

Test it as `docs/testing.md` shows: request
`PUT /projects/project-1` with `testEnv(signedIn({ id: 'user-1' }),
testBindings)` and expect a `303` to `/projects/project-1`, a `404` for
another user, and, for an empty name, a `303` back to the form whose next page
has `errors.name` (a JSON request gets a `422`).

## Do not use

- `c.req.json()`, `c.req.parseBody()` or `c.env` inside actions.
- `DatabaseService` or raw `db` calls outside `dbQuery`, `dbMutation`,
  `dbTransaction` and `dbBatch`.
- `app.get(...)` or other routes on the Hono app; register on `routes`.
- Names from the old `honertia` package (`setupHonertia`, `HonertiaService`,
  `c.var.honertia`, ...): `UPGRADING.md`'s table lists their
  replacements.

## Before finishing

Run the application's type check (`tsc --noEmit`), the package's lint rules
(`bunx oxlint`, with `oxlint.config.ts` exporting
`defineConfig(webLint())` from `@popcomputer/web/lint`) and `bun test`. On
TypeScript 7, the only one `@effect/tsgo` supports (on TypeScript 5 its
patch fails every install), let
the type check run the Effect language service, whose `floatingEffect` fails
it on any Effect neither yielded nor assigned, where the lint rule sees only
the framework's calls: `bun add -d @effect/tsgo`, `"plugins": [{ "name":
"@effect/language-service" }]` in `tsconfig.json`'s `compilerOptions`, and
`"prepare": "effect-tsgo patch"` in `package.json`, since `tsc` ignores the
plugin until it is patched (`docs/lint-rules.md` has the details). Each
lint message names the API to use instead; fix the code rather than
disabling the rule, and when a line breaks one on purpose, say why in the
disable comment.

Run `bunx popweb-mutate`, on TypeScript 7 too, and the long fuzz run (`FUZZ_RUNS=5000`)
only when the owner asks for them, not before every finish: each takes
minutes. `popweb-mutate` plants small bugs in the `src/` lines a change
touches, a flipped comparison or an Effect that swallows one of its own
errors, and lists each one no test catches, so each needs the test rule 12
asks for (`docs/mutation.md`).

A type error
at `routes.get(...)` names the problem: `missingServices` lists services the
setup does not provide (configure them in `setupWeb`, or `routes.provide(layer)`),
`unhandledErrors` lists failures that are not the package's errors (answer
them with `Effect.catchTag`, or pipe a call whose failure the action cannot
answer through `Effect.orDie`; `"noErrorTruncation": true` in `tsconfig.json`
shows every one), and
`missingRouteModels` lists models the action or a provided guard reads with
`bound()` that the route's path does not bind. A type error at
`render(...)` means the page or its props differ from `src/pages.ts`.
`Argument of type 'string' is not assignable to parameter of type 'readonly
[never, ...never[]]'` at an `Effect.catchTag` means the Effect no longer fails
with that tag: remove the handler. The same error, or `... | { readonly _tag:
unknown }` is not assignable, at a `catchTag` written apart from an Effect,
as a reusable helper, means TypeScript cannot see the errors it handles:
write it inside `.pipe(...)`, or use `Effect.mapError` with an `instanceof`
check (`Effect.catchIf((error) => error instanceof X, ...)` when the error
type is a type parameter). `not assignable to type '{ EntitlementRequired: never; }'` at an
`Effect.catchTags` means the same of that tag: remove its handler. A registration, `routes.run` or an
`action(...)` reporting an `Effect<..., unknown, unknown>`, or
`missingServices: "unnamed service"`, means an earlier type error in the
action made its types unknown: fix that one first.
`'web' implicitly has type 'any'` (TS7022) means a value in `setupWeb`'s
configuration has a type that reads the registration, such as one using
`dbQuery`: give services to `web.services(...)`, after the registration, as
rule 9 shows.
Many errors naming `DatabaseNotConfigured`, or `(c) => never` at `database`,
while `setupWeb` has a database factory, mean one value in its configuration
has a type error, such as a page schema using a deleted import: TypeScript
then infers none of the configuration's types. Fix the first error inside the
`setupWeb` call.

## The fence

The rules that matter most are also checks, which `docs/agent-fence.md`
sets up: the commit gate runs the type check, the lint rules, the tests and
`popweb-fence debt --check` before every commit, and the agent's command
hook refuses a command that skips the gate and asks the owner before one
that needs them. When an enforced check and a paragraph disagree, the check
wins: follow it, and fix the paragraph. When a check fails, fix what it
reports; never skip the gate (`git commit --no-verify`, `-n`, `HUSKY=0`, a
changed `core.hooksPath`) or loosen a check to get a green result. The debt
report counts every comment that turns a rule off, and the count only
shrinks: `popweb-fence debt --update` records a lower count, and only the
owner raises it. When a bad pattern recurs, add the lint rule that reports
it before cleaning it up, so the cleanup cannot come undone: in the
application's `oxlint.config.ts` for its own code, in `webLint` for a
mistake any application could make.

## Boundaries and sign-off

What an agent may change alone, and what needs the owner. Copy this section
into the application's own `AGENTS.md` and add the application's own
steps; until then, these hold.

- **An agent may, alone:** write and change actions, routes, pages,
  services, schemas, migrations and their tests; run them against the local
  database (`wrangler d1 migrations apply --local`, `wrangler dev`) and
  build with `wrangler deploy --dry-run`; add or tighten a test, a lint rule
  or a binding's access; fix the code a rule reports, lowering the debt;
  edit the documentation and `AGENTS.md`, except this section; commit
  locally once the gate passes.
- **Needs the owner's sign-off:** a deploy (`wrangler deploy`, `wrangler
  versions deploy`, `wrangler rollback`); remote D1 migrations, and any
  other `--remote` read or write; secrets (`wrangler secret put`);
  publishing a package; a push; loosening `oxlint.config.ts` or a
  `webLint` severity, or raising the debt count; changing the commit gate
  or the agent's hooks; and widening access: who may load a record (a
  binding moved from `ownedBy` to `publicWhen`, `public` or `guarded`), the
  user fields `betterAuthHandler`'s `settable` names, `verifyOrigin`'s
  `allowedOrigins`, a raised `bodyLimit`, or `history.encrypt` turned off.

The command hook asks the owner before the steps it can see. Ask before the
others yourself, and say what the change widens.

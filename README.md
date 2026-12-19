<img src="assets/popcomputer.png" alt="Popcomputer" width="374" height="69">

# @popcomputer/web

`@popcomputer/web`, popweb for short, is a batteries-included Effect framework
for full-stack apps on Cloudflare Workers, in the spirit of Laravel. Hono routes
the requests, Inertia and React render the pages, Better Auth signs people in,
and Drizzle reads and writes D1 or Postgres. Forms, validation, caching,
background work and tests come with it, and so do a rulebook and lint rules for
coding agents. Its website is [web.popcomputer.com](https://web.popcomputer.com).

- **Laravel's request-to-page workflow, on Workers.** A route loads its record,
  its action validates the request and renders a page or redirects, and a
  failed form goes back with its errors. Pages, forms, scheduled jobs and
  queues run in one Cloudflare Worker.
- **Effect from request to page, with typed failures.** Each action is an
  Effect that names the services it needs and the failures it can return. A
  route whose services are missing or whose failures go unhandled is a type
  error, and so is a page given the wrong props.
- **Secure defaults, tested against other frameworks' advisories.** The
  [security suite](tests/security/) attacks the framework the way published
  vulnerabilities attacked Next.js, Laravel, Hono, Better Auth and others, and
  fails if one works here.
  [The list](https://web.popcomputer.com/security/tested-against) names each
  one.

To start a new app from the template:

```bash
bun create PatrickOgilvie/popcomputer-web-demo my-app
```

To build with an AI, paste the
[setup prompt](https://web.popcomputer.com/#install) into it. It tells your AI
where the docs are, how to make the app from the template, and how to check its
work.

An action that shows a project:

```ts
// Only its owner loads a project: anyone else gets the 404 a missing one gets.
const bindings = { project: routeBinding(projects, { ownedBy: 'userId' }) }

export const showProject = action(
  Effect.gen(function* () {
    const project = yield* bound('project')

    return yield* render('Projects/Show', { project })
  })
)
```

## Documentation

The documentation is one short file per task, in [`docs/`](docs/). The package
ships it as `node_modules/@popcomputer/web/docs/`, matching the installed
version. [Which API for which task](docs/which-api.md) names the API for each
task and the file that explains it.

Start here:

- [Which API for which task](docs/which-api.md): the one API for each task
- [Reading the type errors](docs/type-errors.md): what each type error means, and what to do
- [Lint rules](docs/lint-rules.md): what each rule reports, and what to use instead
- [The agent fence](docs/agent-fence.md): the commit gate, the command hook that refuses a bypass and asks before a deploy, and the debt report

Setting up:

- [Installation](docs/installation.md): the demo, the packages, `tsconfig.json`, Oxlint, Vite's dev server and the supported versions
- [Quick start](docs/setup.md): the bindings, `setupWeb` and its registration, the database, the Worker's entry
- [Vars and secrets](docs/env.md): `defineEnv`, the check when an isolate starts, and `checkEnv` for scripts
- [Deploying](docs/deploying.md): version values, and what the framework does around a deploy

Building:

- [Pages and props](docs/pages.md): page schemas, React pages, shared props, the error page and the page map
- [Forms](docs/forms.md): form schemas, form pages, flash messages, failed forms and error bags
- [Validating input](docs/validation.md): `action(form(Schema), handler)`, the validators, dates, uploads and filters
- [Actions and routes](docs/actions.md): paths, actions, registrations, the response helpers and defects
- [Cookies, files and headers](docs/responses.md): declared cookies, files, polling, the Origin check and security headers
- [Storing uploads](docs/uploads.md): an R2 bucket, its binding and service, serving a file back, and a bucket in memory for tests
- [JSON clients](docs/json.md): who gets JSON, the error envelope, JSON declared by a schema, and `call`
- [JSON endpoints](docs/endpoints.md): contracts, their actions, `routes.endpoint` and `openApi`
- [Route model binding](docs/route-models.md): `bindings`, `bound()`, and models scoped to their parent
- [The route table](docs/route-table.md): every route's facts in `routes.toJson()`, and who reaches each in `routes.access()`
- [The application as JSON](docs/application-json.md): everything it declares in `web.toJson()`, with each schema as JSON Schema, for what sits outside it
- [Application services](docs/services.md): `web.services`, `config`, and rules in services
- [The database](docs/database.md): `dbQuery`, `dbMutation`, `dbTransaction`, `dbBatch`, migrations and cursors
- [Constraints](docs/constraints.md): invariants concurrent requests would break, D1 batches and `rowOf`
- [Webhooks](docs/webhooks.md): verifying the raw body, and recording each event once

Auth:

- [Auth](docs/auth.md): `authorize()`, the signed-in user, Better Auth's client and limiting password guessing
- [Better Auth's tables](docs/auth-tables.md): on Postgres and on Cloudflare D1
- [Signing in and out](docs/sign-in.md): sign-in and sign-up actions, guest and auth guards, `betterAuthHandler`
- [The session cookie cache](docs/session-cookie-cache.md): what `session.cookieCache` costs, and how to keep it
- [Proving an address](docs/proving-addresses.md): the emailed link, the page that asks for the sign-up's password, and the way back to one
- [The hooks that prove an address](docs/address-hooks.md): Better Auth's hooks that give an unproven address to its latest sign-up, and refuse a link alone
- [Better Auth's plugins](docs/auth-plugins.md): two-factor, magic links, organizations and OAuth providers
- [Guards and roles](docs/guards.md): layers that guard routes, and roles on memberships

Running:

- [The data cache](docs/data-cache.md): `cache`, its tags, and an API that authenticates each request
- [Page caching](docs/page-cache.md): the default page cache, Workers Cache and purges
- [Server rendering](docs/server-rendering.md): first loads drawn on the server, which crawlers read
- [Background, scheduled and queued work](docs/background.md): `background`, Cron Triggers and Queues
- [AI tasks](docs/ai.md): each task declared once with what it takes and gives back, run from actions and jobs, and an AI binding for tests
- [Mail](docs/mail.md): each kind of email declared once, sent from actions, jobs and Better Auth's callbacks, and a mailbox for tests
- [Product events](docs/events.md): custom product events declared once (`defineEvents`, `event`), stripped of sensitive fields and recorded by `testEvents()`
- [Workflows](docs/workflows.md): persisted state-machine workflows (`workflowSpec`, `implementWorkflow`, `routes.workflow`) with `testWorkflows` and `fuzzWorkflow`

Testing and reference:

- [Testing](docs/testing.md): requests through the application, the readers, one visitor, fakes and time
- [Fuzzing](docs/fuzzing.md): properties on generated inputs, generated requests to the application's routes and the rules their answers keep, and sequences of steps
- [Fuzzing sessions](docs/fuzz-sessions.md): sequences of requests against one database, each naming records earlier ones created
- [A database for tests](docs/test-database.md): PGlite for Postgres, and D1 through Miniflare
- [Fuzzing at the limits](docs/fuzz-limits.md): each limit set from the input, so every case lands on its edge
- [Reaching every write](docs/fuzz-writes.md): one request for each write on every run, watching whole rows
- [Long fuzz runs](docs/fuzz-runs.md): when to run thousands of cases, and a failure the input does not explain
- [Mutation testing](docs/mutation.md): `popweb-mutate` plants small bugs in the lines a change touches and lists the ones no test catches
- [Lower-level composition](docs/lower-level.md): the middleware without `setupWeb`
- [State machines](docs/state-machines.md): what the framework keeps across requests, the rule each keeps, and the models that check them
- [State machine tables](docs/state-machine-tables.md): each machine's table, generated from the code

## Why this shape

- **Declare once; the rest derives.** `setupWeb` takes each of the
  application's declarations as a value: the database factory, the Drizzle
  schema and the tables route models load from, the signed-in user's schema,
  pages, route paths, shared props and flash. Registering its result once
  types everything else: `bound('project')` is the table's row, `render`
  checks a page's props, `redirect` and `href` fill a path's placeholders, and
  a React page's props follow its schema. A renamed column, prop or
  placeholder is a type error wherever it is used.
- **Actions are ordinary Effect values.** They declare only the services and
  failures they use, so small actions stay small and complex workflows
  compose. `routes` accepts an action only when the setup provides its
  services and handles its failures; otherwise the registration is a type
  error naming the missing service or the unhandled error.
- **External data is parsed at the edge.** Sessions, request input, route
  parameters, database rows, cached values and webhook bodies are checked with
  Effect Schema before application code relies on them, and what reaches the
  browser is encoded through the page's schema.
- **Correct by default where it is easy to get wrong:** cached pages vary on
  cookies and are purged by the records they show, failed forms go back to the
  form with their errors, and a record a visitor may not see is a 404.
- **The standard Inertia protocol.** Existing Inertia clients keep using
  `X-Inertia`, partial reloads, asset versions, error bags and redirects.

## Getting started

To start from a complete application, create one from the
[demo](https://github.com/PatrickOgilvie/popcomputer-web-demo):

```bash
bun create PatrickOgilvie/popcomputer-web-demo my-app
```

To add the package to an application of your own:

```bash
bun add @popcomputer/web effect hono
```

[Installation](docs/installation.md) lists the optional integrations, the
`tsconfig.json` and the supported versions, and the [Quick start](docs/setup.md)
sets an application up.

Coding agents should read `node_modules/@popcomputer/web/AGENTS.md`, a short
rulebook naming the one API to use for each task, and the files in
`node_modules/@popcomputer/web/docs/` as a task needs them.
[The agent fence](docs/agent-fence.md) holds them to it with checks: a commit
gate, a hook that refuses a command skipping it and asks the owner before a
deploy, and a count of disable directives that only shrinks.

## Data flow

```mermaid
flowchart LR
  Request["HTTP request"] --> Hono["Hono middleware"]
  Hono --> Boundary["Schema and auth boundaries"]
  Boundary --> Action["Effect action"]
  Action --> Services["Typed application services"]
  Services --> Result["Page, redirect, JSON, or typed failure"]
  Result --> Protocol["Inertia or HTTP response"]
```

`setupWeb` builds the request-scoped Effect runtime and provides only the
services configured for that request. A missing database or auth service is
reported as a configuration error rather than being silently replaced with an
untyped value.

## Patterns from real applications

These patterns come from applications built on the package, most of them by
coding agents. Each replaces a first attempt that compiled and then
misbehaved.

Each lives in the file for its task:

- [Rules live in services; actions decide what a failure means](docs/services.md#rules-live-in-services-actions-decide-what-a-failure-means)
- [Constraints keep invariants that concurrent requests would break](docs/constraints.md)
- [A guard guards a group of routes](docs/guards.md#a-guard-guards-a-group-of-routes)
- [Roles belong to memberships, read by a guard](docs/guards.md#roles-belong-to-memberships-read-by-a-guard)
- [Webhooks verify the raw body, then record the event once](docs/webhooks.md)
- User input in, files out: [filters and uploads](docs/validation.md#user-input-in),
  [storing uploads](docs/uploads.md),
  [serving an upload back](docs/responses.md#serving-an-upload-back), and
  [requests from other sites](docs/responses.md#requests-from-other-sites-and-security-headers)
- [Lists page through with a cursor](docs/database.md#lists-page-through-with-a-cursor)
- [Several forms on one page keep their errors apart](docs/forms.md#several-forms-on-one-page-keep-their-errors-apart)
- Other patterns: in [Pages and props](docs/pages.md#other-patterns),
  [Validating input](docs/validation.md#other-patterns),
  [Application services](docs/services.md#other-patterns),
  [Page caching](docs/page-cache.md#other-patterns) and
  [Background work](docs/background.md#other-patterns)

## Upgrading

[`UPGRADING.md`](UPGRADING.md), shipped in the package as
`node_modules/@popcomputer/web/UPGRADING.md`, takes an application on any
earlier release, or on the `honertia` package, to this one. It moves an
application's own code from Effect 3 to Effect 4 too, which most of an upgrade
from `honertia` is, maps every former `Honertia*` name to its replacement,
and lists the changes no type error points at.

## Tradeoffs and current limits

- This is a server-driven page architecture. It is not a replacement for a
  client-side router when the browser must own navigation and data fetching.
- Effect is a deliberate application-level dependency. The package is most
  valuable when actions, failures, services, and background work all use the
  same Effect model.
- Route model binding currently relies on Drizzle metadata. Other database
  clients still work through `DatabaseService`, but do not receive automatic
  binding queries.
- Better Auth and Cloudflare-specific caching are optional integrations rather
  than hidden requirements.
- The package does not run database migrations. Use `drizzle-kit` or
  `wrangler d1 migrations` directly.
- Cloudflare D1 has no interactive transactions. `dbBatch` applies several
  writes atomically there; `dbTransaction` needs Postgres, MySQL or libsql,
  and is a type error for synchronous drivers such as `bun:sqlite`.
- Page props cross to the browser as JSON. `Jsonify` describes the result
  (dates and bigints become strings); page schemas should describe plain
  data rather than classes or Effect data types.
- A table binding checks each column's database type, nullability and enum
  values, but not a narrowing declared only in TypeScript, such as
  `text('role').$type<Role>()`: name an Effect Schema for that binding, or
  give the column an enum.
- Workers Cache answers before the Worker runs, so a page cached with the
  `cache` option is shared only by visitors who send no cookies. Visitors
  with analytics cookies render it afresh; the default page cache, which runs
  in the Worker, ignores those cookies but caches only pages that read no
  data.

## Developing this package

```bash
bun run test
```

After changing `AGENTS.md`, regenerate the skill with
`bun scripts/build-skill.ts`; a test fails while it is stale.

`bun run mutate` runs the package's own `popweb-mutate` from source, on this
repository: it plants small bugs in the `src/` lines a change touches and
lists the ones no test catches, as [Mutation testing](docs/mutation.md)
explains.

The repository verifies runtime behavior, strict TypeScript and module
augmentation contracts, that every TypeScript example in this README, in
`docs/`, in `AGENTS.md` and in `UPGRADING.md` type-checks, that every link
between them resolves and no file in `docs/` passes 250 lines, and that each
built entrypoint imports under plain Node.

## License

MIT

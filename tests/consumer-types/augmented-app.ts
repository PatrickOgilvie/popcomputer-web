/**
 * The published declarations, as an application that registers its setup
 * sees them.
 *
 * The application declares each type once, in setupWeb's configuration, and
 * registers setupWeb's result; every API typed by the application's types
 * must follow from that one registration. Bun tests and
 * tests/typecheck-tests.ts compile against src, where any type resolves
 * however its export is written. Declaration emit can instead resolve an
 * exported type before any application exists, as it did when `bound` and
 * `authorize` became inferred `Effect.fn` constants. Only a program compiled
 * against `dist` sees that.
 *
 * Run: bun run build && tsc -p tests/consumer-types
 */
import { Context, Effect, Layer, Schema as S, Struct } from 'effect'
import { Hono } from 'hono'
import type { Queue } from '@cloudflare/workers-types'
import { bigint, boolean, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { betterAuthLogoutAction, betterAuthSession } from '@popcomputer/web/auth'
import { sensitive, tableSchema } from '@popcomputer/web/schema'
import {
  setupWeb,
  type PopcomputerErrorObservedEvent,
  type PopcomputerObserverBinding,
  type PopcomputerProductEventObserved,
  type WebEventJson,
  type WebJson,
} from '@popcomputer/web'
import type { FlashData, SharedProps, WebPage } from '@popcomputer/web/react'
import {
  action,
  AuthUserService,
  authorize,
  config,
  BindingsService,
  bound,
  currentUser,
  dbBatch,
  dbQuery,
  dbTransaction,
  defineAi,
  defineEvents,
  defineMail,
  event,
  flash,
  form,
  implementWorkflow,
  json,
  mail,
  back,
  purgeCache,
  recordCacheTag,
  redirect,
  RequestService,
  state,
  task,
  workflowSpec,
  type AiBinding,
  type DatabaseError,
  type DatabaseService,
  type FormOptions,
  queue,
  type QueueBindingName,
  render,
  share,
  shareProps,
} from '@popcomputer/web/effect'
import { readPage, signedIn, testAi, testEnv, testEvents, testMailbox, testObserver, testQueue } from '@popcomputer/web/testing'
import { href } from '@popcomputer/web/paths'
import { call, endpoint } from '@popcomputer/web/endpoint'

const Project = S.Struct({ id: S.String, userId: S.String })

// A binding can name its table: the model is the table's row.
const members = pgTable('members', {
  id: text('id').primaryKey(),
  role: text('role', { enum: ['owner', 'member'] }).notNull(),
})

const paths = {
  project: '/projects/{project}',
  member: '/members/{member}',
} as const

const pages = {
  'Projects/Show': S.Struct({ project: S.Struct({ id: S.String, createdAt: S.Date }) }),
}

// The user's fields are declared once, in the table: the session and the
// public user derive from it.
const users = pgTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  name: text('name'),
  emailVerified: boolean('email_verified').notNull(),
  image: text('image'),
  createdAt: timestamp('created_at').notNull(),
  updatedAt: timestamp('updated_at').notNull(),
  role: text('role', { enum: ['owner', 'member'] }).notNull(),
  teamId: text('team_id').notNull(),
})

const MemberSession = betterAuthSession(tableSchema(users))

const PublicMember = tableSchema(users).mapFields(Struct.pick(['id', 'name', 'role']))

interface ProjectRow {
  readonly id: string
  readonly userId: string
}

/** An asynchronous database client with transactions and batches. */
interface AppDatabase {
  findProject(id: string): Promise<ProjectRow>
  transaction<A>(run: (tx: AppDatabase) => Promise<A>): Promise<A>
  batch<const Statements extends readonly [Promise<unknown>, ...Promise<unknown>[]]>(
    statements: Statements
  ): Promise<{ -readonly [K in keyof Statements]: Awaited<Statements[K]> }>
}

declare function createDb(region: string): AppDatabase

type Env = {
  Bindings: {
    readonly REGION: string
    readonly MAX_LINKS: string
    readonly SIGN_IN_LIMITER: { limit(options: { key: string }): Promise<{ success: boolean }> }
    readonly REMINDERS: Queue<{ readonly orderId: string }>
  }
}

/** Better Auth's rate limit table, where failed sign-ins are counted. */
const rateLimit = pgTable('rate_limit', {
  id: text('id').primaryKey(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
})

/** A domain service that reads the database. */
class Projects extends Context.Service<
  Projects,
  { readonly find: (id: string) => Effect.Effect<ProjectRow, DatabaseError, DatabaseService> }
>()('app/Projects') {}

// Its layer's type is inferred: web.services comes after the registration,
// so the database type dbQuery reads does not depend on the layer.
const ProjectsLive = Layer.succeed(
  Projects,
  Projects.of({ find: (id) => dbQuery((db) => db.findProject(id)) })
)

/** A service provided to a group of routes, after the registration. */
class Audit extends Context.Service<
  Audit,
  { readonly latest: Effect.Effect<ProjectRow, DatabaseError, DatabaseService> }
>()('app/Audit') {}

// routes.provide is outside setupWeb's type, so its layer needs no annotation.
const AuditLive = Layer.succeed(Audit, Audit.of({ latest: dbQuery((db) => db.findProject('latest')) }))

// Mail, AI, and Queue declarations passed directly to setupWeb cause zero TS7022 cycle.
export const appMail = defineMail(
  { binding: 'EMAIL', from: 'EMAIL_FROM' },
  {
    welcome: mail(S.Struct({ name: S.String, token: sensitive(S.String) }), ({ name }) => ({
      subject: `Welcome ${name}`,
      text: `Hello ${name}`,
    })),
  }
)

export const appAi = defineAi(
  { binding: 'AI', model: 'AI_MODEL' },
  {
    triage: task(
      { takes: S.Struct({ message: S.String }), gives: S.Struct({ urgent: S.Boolean }) },
      ({ message }) => message
    ),
  }
)

export const appReminders = queue('REMINDERS', S.Struct({ orderId: S.String }))

export const appEvents = defineEvents({
  projectViewed: event(S.Struct({ projectId: S.String, secretNote: sensitive(S.String) })),
})

// Every type the application uses is declared here, once.
export const web = setupWeb(new Hono<Env>(), {
  version: '1',
  render: () => '',
  database: (c) => createDb(c.env.REGION),
  schema: { members, users },
  bindings: { project: Project, member: members },
  pages,
  paths,
  auth: { session: MemberSession, share: PublicMember, signInLimits: { limiter: 'SIGN_IN_LIMITER', table: rateLimit } },
  shared: S.Struct({ locale: S.String }),
  flash: S.Struct({ success: S.String }),
  mail: appMail,
  ai: appAi,
  events: appEvents,
  queues: [appReminders],
})

// ...and registered, once.
declare module '@popcomputer/web' {
  interface Register {
    web: typeof web
  }
}

// The application's own services, given after the registration: their routes accept actions using them.
export const { routes } = web.services({ app: ProjectsLive })

const usesProjects = action(Effect.gen(function* () {
  const project = yield* (yield* Projects).find('p1')

  return yield* json({ id: project.id })
}))
routes.get(paths.project, usesProjects)
// @ts-expect-error web.routes, from before the services, does not provide Projects.
web.routes.get(paths.project, usesProjects)

// @ts-expect-error REGION is a var, not a Rate Limiting binding.
setupWeb(new Hono<Env>(), { auth: { signInLimits: { limiter: 'REGION', table: rateLimit } } })

// @ts-expect-error The application's services go to web.services, not setupWeb.
setupWeb(new Hono<Env>(), { services: { app: ProjectsLive } })

type Member = typeof MemberSession.Type

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
  ? true
  : false

declare function expectType<T extends true>(): void

export const derivedTypes = Effect.gen(function* () {
  const auth = yield* authorize((member) => member.user.role === 'owner')
  expectType<Equals<typeof auth, Member>>()

  const project = yield* bound('project')
  expectType<Equals<typeof project, typeof Project.Type>>()

  const boundMember = yield* bound('member')
  expectType<Equals<typeof boundMember, typeof members.$inferSelect>>()

  // @ts-expect-error 'projcet' is not a registered binding
  yield* bound('projcet')

  const viewer = yield* currentUser
  expectType<Equals<typeof viewer, Member | null>>()

  const member = yield* AuthUserService
  expectType<Equals<typeof member, Member>>()

  const bindings = yield* BindingsService
  expectType<Equals<typeof bindings, Env['Bindings']>>()

  const row = yield* dbQuery((db) => db.findProject('project-1'))
  expectType<Equals<typeof row, ProjectRow>>()

  const inTransaction = yield* dbTransaction(dbQuery((db) => db.findProject('project-1')))
  expectType<Equals<typeof inTransaction, ProjectRow>>()

  const [first, second] = yield* dbBatch((db) => [db.findProject('a'), db.findProject('b')])
  expectType<Equals<[typeof first, typeof second], [ProjectRow, ProjectRow]>>()

  yield* share('locale', 'en-GB')
  // @ts-expect-error 'theme' is not a shared prop
  yield* share('theme', 'dark')

  yield* flash('success', 'Saved.')
  // @ts-expect-error a flashed success message is a string
  yield* flash('success', 1)
})

// Shared props computed for every page are typed by setupWeb's shared.
web.routes.provide(shareProps(Effect.map(dbQuery((db) => db.findProject('p1')), (project) => ({ locale: project.id }))))
// @ts-expect-error 'theme' is not a shared prop
web.routes.provide(shareProps(Effect.succeed({ theme: 'dark' })))

// Actions use the services web.services gives and routes.provide adds alike.
routes
  .provide(AuditLive)
  .get(
    paths.project,
    action(
      Effect.gen(function* () {
        const projects = yield* Projects
        const audit = yield* Audit
        const project = yield* projects.find('project-1')
        const latest = yield* audit.latest

        return yield* json({ project, latest })
      })
    )
  )

// An action reads only the models its route's path binds.
const projectAction = action(Effect.gen(function* () {
  const project = yield* bound('project')

  return yield* json({ id: project.id })
}))
web.routes.get(paths.project, projectAction)
// @ts-expect-error /members/{member} does not bind a project
web.routes.get(paths.member, projectAction)
// A prefix binds its placeholders for the declared paths under it.
web.routes.prefix('/projects/{project}').get(paths.project, projectAction)
// @ts-expect-error A path the application does not declare is refused under a prefix too.
web.routes.prefix('/projects/{project}').get('/settings', projectAction)

// A guard layer that reads a model guards only routes that bind it.
const ProjectGuard = Layer.effectDiscard(Effect.asVoid(bound('project')))
web.routes.provide(ProjectGuard).get(paths.project, action(json({ ok: true })))
// @ts-expect-error /members/{member} does not bind the project the guard reads
web.routes.provide(ProjectGuard).get(paths.member, action(json({ ok: true })))

// Cache tags name the schema's tables by their keys, and their records.
export const purgedMembers = purgeCache('members', recordCacheTag('users', 'u1'))
// @ts-expect-error team_members is not a table of the schema
purgeCache('team_members')

// A JSON response declared by a schema takes values of its type.
const Evaluation = S.Struct({ flag: S.String, enabled: S.Boolean })
export const evaluated = json(Evaluation, { flag: 'beta', enabled: true })
// @ts-expect-error enabled is a boolean
json(Evaluation, { flag: 'beta', enabled: 'yes' })

// Config names are the bindings the Hono app declares.
export const region = config.string('REGION')
// @ts-expect-error REGOIN is not a binding
config.string('REGOIN')

// Scheduled work runs with the setup's services, and only those.
export const scheduled = (env: Env['Bindings']) => web.routes.run(dbQuery((db) => db.findProject('p1')), env)

class Unprovided extends Context.Service<Unprovided, { readonly value: number }>()('app/Unprovided') {}
// @ts-expect-error Unprovided is not a service the setup provides
web.routes.run(Effect.gen(function* () { return (yield* Unprovided).value }), { REGION: 'weur', MAX_LINKS: '5' })

// @ts-expect-error routes.run has no route path, so it binds no models
web.routes.run(bound('project'), { REGION: 'weur', MAX_LINKS: '5' })

// A form's page is one of the declared paths, never a URL; a failed read
// that always goes elsewhere is validateRequest's redirectTo, not form's.
expectType<Equals<NonNullable<FormOptions['page']>, '/projects/{project}' | '/members/{member}'>>()
expectType<Equals<'redirectTo' extends keyof FormOptions ? true : false, false>>()
export const changeRole = action(form(S.Struct({ role: S.String }), { page: paths.member }), () => redirect(paths.member, { member: 'm1' }))

// Redirects and links name declared paths; a computed URL is a string.
export const toProject = redirect(paths.project, { project: 'p1' })
export const goingBack = back(paths.project, { project: 'p1' })
export const link: string = href(paths.member, { member: 'm1' })
export const computed = (url: string) => redirect(url)
export const external = redirect('https://example.com/callback')
// @ts-expect-error '/projets/{project}' is not a declared path
redirect('/projets/{project}', { project: 'p1' })
// @ts-expect-error '/membres' is not a declared path
href('/membres')
export const signOut = betterAuthLogoutAction({ redirectTo: paths.project.replace('{project}', 'p1') })
// @ts-expect-error '/logn' is not a declared path
betterAuthLogoutAction({ redirectTo: '/logn' })

// Routes register only on declared paths.
// @ts-expect-error '/projets/{project}' is not a declared path
web.routes.get('/projets/{project}', action(json({})))

// An endpoint's contract names a declared path, and its action and route derive from it.
const projectEndpoint = endpoint.get(paths.project, { success: S.Struct({ id: S.String }) })
// @ts-expect-error '/projets/{project}' is not a declared path
endpoint.get('/projets/{project}', {})
web.routes.endpoint(action(projectEndpoint, ({ params }) => Effect.succeed({ id: params.project })))
export const projectCall = call(projectEndpoint, { params: { project: 'p1' } })

// A prefixed group registers the declared paths under its prefix, whole.
web.routes.prefix('/members').get(paths.member, action(json({ ok: true })))
// @ts-expect-error '/projects/{project}' is not under '/members'.
web.routes.prefix('/members').get(paths.project, action(json({ ok: true })))

// Registered pages type render and the React component.
export const showProject = render('Projects/Show', { project: { id: 'p1', createdAt: new Date() } })
// @ts-expect-error 'Projects/Edit' is not a registered page
render('Projects/Edit', {})
expectType<Equals<Parameters<WebPage<'Projects/Show'>>[0]['project']['createdAt'], string>>()

// Shared props and flash data follow their schemas on the client.
expectType<Equals<SharedProps['auth']['user'], { readonly id: string; readonly name: string | null; readonly role: 'owner' | 'member' } | null>>()
expectType<Equals<SharedProps['locale'], string | undefined>>()
expectType<Equals<FlashData['success'], string | undefined>>()

// testEnv takes any of the application's bindings, with their declared types.
testEnv(signedIn({ id: 'user-1', role: 'owner', teamId: 'team-1' }), { REGION: 'weur' })
// @ts-expect-error REGIO is not a binding
testEnv(signedIn({ id: 'user-1', role: 'owner', teamId: 'team-1' }), { REGIO: 'weur' })
// @ts-expect-error REGIO is not a binding, beside one that is
testEnv({ REGION: 'weur', REGIO: 'weur' })
// @ts-expect-error REGION is a string
testEnv({ REGION: 1 })
// The platform's bindings, which the host gives and an application never
// declares, are accepted beside the application's, with their own types.
testEnv(signedIn({ id: 'user-1', role: 'owner', teamId: 'team-1' }), { REGION: 'weur', POPCOMPUTER_OBSERVER: testObserver() })
testEnv({ WORKFLOWS: { start: async () => ({ instanceId: 'wf-1' }), signal: async () => {} } })
// @ts-expect-error POPCOMPUTER_OBSERVR is not a binding
testEnv({ POPCOMPUTER_OBSERVR: testObserver() })
// @ts-expect-error POPCOMPUTER_OBSERVER is an observer, not a string
testEnv({ POPCOMPUTER_OBSERVER: 'observer' })
// @ts-expect-error WORKFLOWS is the workflow binding
testEnv({ WORKFLOWS: { start: () => 'wf-1' } })
// The env it returns has each binding passed to it, and may have the others.
const regional = testEnv(signedIn({ id: 'user-1', role: 'owner', teamId: 'team-1' }), { REGION: 'weur' })
expectType<Equals<typeof regional.REGION, string>>()
expectType<Equals<typeof regional.MAX_LINKS, string | undefined>>()
const limited = testEnv({ MAX_LINKS: '5' })
expectType<Equals<typeof limited.MAX_LINKS, string>>()
const unbound = testEnv(Layer.empty)
expectType<Equals<typeof unbound.REGION, string | undefined>>()

// A test reads flashed values with their declared types.
export const flashed = async (response: Response) => {
  const page = await readPage(response, 'Projects/Show')
  expectType<Equals<typeof page.flash.success, string | undefined>>()
  // A field error compares with a message.
  const message: string | Readonly<Record<string, string>> | undefined = page.props.errors.name
  expectType<Equals<typeof page.props.project.createdAt, string>>()
  return message
}

// A queue is declared on a queue binding, never on a var or another binding,
// and a test hands the application a test queue as that binding.
expectType<Equals<QueueBindingName, 'REMINDERS'>>()
export const reminders = queue('REMINDERS', S.Struct({ orderId: S.String }))
testEnv(signedIn({ id: 'user-1', role: 'owner', teamId: 'team-1' }), { REMINDERS: testQueue() })

// Fields an application adds have no test default, so signedIn requires them.
signedIn({ id: 'user-1', role: 'owner', teamId: 'team-1' })
// @ts-expect-error role and teamId are required
signedIn({ id: 'user-1' })

// web.toJson(), sensitive(), mail, ai, observer, and named schedules typecheck cleanly.
export const manifest: WebJson = web.toJson()
export const SensitiveToken = sensitive(S.String)
expectType<Equals<typeof SensitiveToken.Type, string>>()

export const namedScheduled = web.routes.scheduled({
  nightly: {
    cron: '0 3 * * *',
    run: () => dbQuery((db) => db.findProject('p1')),
  },
  mailer: {
    cron: '0 4 * * *',
    run: () => appMail.send.welcome('ada@example.com', { name: 'Ada', token: 'tok' }),
  },
})

const badServiceSchedule = {
  badService: {
    cron: '0 5 * * *',
    run: () => Effect.gen(function* () { return (yield* Unprovided).value }),
  },
}
// @ts-expect-error Unprovided is not provided by setupWeb
web.routes.scheduled(badServiceSchedule)

const badRequestSchedule = {
  badRequest: {
    cron: '0 6 * * *',
    run: () => Effect.gen(function* () { yield* RequestService }),
  },
}
// @ts-expect-error RequestService is a request-only service
web.routes.scheduled(badRequestSchedule)

const badModelSchedule = {
  badModel: {
    cron: '0 7 * * *',
    run: () => bound('project'),
  },
}
// @ts-expect-error scheduled jobs have no route path models
web.routes.scheduled(badModelSchedule)

export const observerCheck: PopcomputerObserverBinding = testObserver()
export const eventsObserverCheck: PopcomputerObserverBinding = testEvents()
export const mailboxCheck = testMailbox()
export const aiCheck: AiBinding = testAi()
export const manifestEventsCheck: ReadonlyArray<WebEventJson> | undefined = manifest.events
export const observerErrorCheck: ReadonlyArray<PopcomputerErrorObservedEvent> = testObserver().errors()
export const observerEventsCheck: ReadonlyArray<PopcomputerProductEventObserved> = testObserver().events()

export const trackEventAction = action(Effect.gen(function* () {
  yield* appEvents.track.projectViewed({ projectId: 'p1', secretNote: 'hidden' })
  // @ts-expect-error projectId must be a string
  yield* appEvents.track.projectViewed({ projectId: 123, secretNote: 'hidden' })
  return yield* json({ ok: true })
}))
routes.get(paths.project, trackEventAction)

// Zero TS7022 cycle when workflowSpec + implementWorkflow uses dbQuery, appMail.send, appAi.run, and Projects service.
export const projectFlowSpec = workflowSpec('augmented project flow', {
  initial: 'load',
  states: {
    load: state.action({
      label: 'load project',
      data: S.Struct({ projectId: S.String, email: S.String }),
      next: 'done',
      mailKind: 'welcome',
      aiTask: 'triage',
    }),
    done: state.terminal({
      label: 'done',
      data: S.Struct({ projectId: S.String, urgent: S.Boolean }),
    }),
  },
})

export const projectFlow = implementWorkflow(projectFlowSpec, {
  load: (data) =>
    Effect.gen(function* () {
      const projects = yield* Projects
      const found = yield* projects.find(data.projectId)
      const row = yield* dbQuery((db) => db.findProject(found.id))
      yield* appMail.send.welcome(data.email, { name: row.id, token: 'tok' })
      const { urgent } = yield* appAi.run.triage({ message: row.id })
      return { projectId: row.id, urgent }
    }),
})

routes.workflow(projectFlow)
// @ts-expect-error web.routes from before web.services does not provide Projects
web.routes.workflow(projectFlow)
export const stepWorkflow = routes.workflowHandler()

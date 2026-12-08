// Application values that the documents' fragments use without defining them.
// Fragments (fences without a `// src/...` header) import every name exported
// here that they do not declare or import themselves.
import { Effect, Schema as S } from 'effect'
import { createTemplate, createVersion } from '@popcomputer/web'
import { json, type UnauthorizedError } from '@popcomputer/web/effect'
import manifest from '../dist/manifest.json'
import { createAuth, createStatelessAuth } from './auth'
import { createDb } from './db'
import { pages, ProjectSummary, Task } from './pages'
import { paths } from './paths'
import { projects } from './schema'
import { ai } from './ai'
import { emails } from './mail'

export { ai, createAuth, createDb, createStatelessAuth, emails, manifest, projects }

export const version = createVersion(manifest)
export const template = createTemplate({ title: 'Projects' })

export const auth = createAuth({
  db: createDb(':memory:'),
  secret: 'readme-secret',
  baseURL: 'http://localhost',
  sendEmail: async () => {},
})
export declare const headers: Headers

export declare const userId: string
export { pages, paths, ProjectSummary, Task }
export declare function loadProjects(
  userId: string
): Promise<ReadonlyArray<typeof ProjectSummary.Type>>

export declare const newProject: typeof projects.$inferInsert
export declare const project: typeof projects.$inferSelect
export declare function summarizeProject(projectId: string): Effect.Effect<typeof ProjectSummary.Type>
export declare function loadTasks(projectId: string): Effect.Effect<ReadonlyArray<typeof Task.Type>>
/** The project an API request's bearer key belongs to; a missing or revoked key is a 401. */
export declare const apiKeyProject: Effect.Effect<typeof projects.$inferSelect, UnauthorizedError>
export { testDb } from './test-db'
export { databases } from './test-d1'
export { testBindings } from './test-bindings'

export interface AuditEvent {
  readonly action: string
  readonly userId: string
}
export declare const event: AuditEvent
export declare function sendAuditEvent(event: AuditEvent): Effect.Effect<void>

export { showProject } from './actions/projects/show'
export { showDashboard } from './actions/dashboard'
export { updateProject } from './actions/projects/update'
export { ClockLive, auditLogFor } from './services'
export { Uploads, uploadsFor } from './uploads'
export { showCover, uploadCover } from './actions/projects/cover'
export { emailFlowSpec } from './workflows/email.spec'
export { emailFlow } from './workflows/email'
export const showProjectBySlug = json({ page: 'Projects/Show' })
export const showTask = json({ page: 'Tasks/Show' })
export const showPricing = json({ page: 'Pricing' })

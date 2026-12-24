/**
 * `@popcomputer/web`: application composition and Hono-level APIs.
 *
 * Actions and routes import from `@popcomputer/web/effect`, validators from
 * `@popcomputer/web/schema`, the Better Auth integration from
 * `@popcomputer/web/auth`, the KV cache from `@popcomputer/web/cache` and test
 * seams from `@popcomputer/web/testing`.
 */

// =============================================================================
// Core (Setup, Middleware, Types, Helpers)
// =============================================================================

// Setup (recommended one-liner for most apps)
export {
  setupWeb,
  webDefaults,
  registerErrorHandlers,
  type WebSetupConfig,
  type WebSecurityOptions,
  type WebApplication,
  type WebRouteServices,
  type ErrorHandlerConfig,
  type AuthBackgroundTasks,
  type WebAuthOptions,
  type SetupTypes,
} from './setup.js'

// Registration: setupWeb's result, registered once, types the application.
export { type Register, type WebDeclaration, type WebTypes } from './effect/register.js'

// Core middleware (for manual setup)
export { web, HEADERS } from './middleware.js'

// Request context: typed framework state for plain Hono middleware,
// and service wiring for apps composing middleware manually.
export {
  webContext,
  webServices,
  type WebRequestContext,
  type WebProvidedServices,
} from './request-context.js'

// Security middleware (opt-in CSRF defense-in-depth)
export { securityHeaders, verifyOrigin, type SecurityHeadersConfig, type VerifyOriginConfig } from './security.js'

// Default edge page cache
export {
  pageCache,
  privateByDefault,
  markPageDynamic,
  DEFAULT_CACHE_CONTROL,
  PAGE_CACHE_HEADER,
  VERSION_METADATA_BINDING,
  type PageCacheOptions,
  type PageCacheStore,
} from './page-cache.js'

export type {
  HistoryConfig,
  PageObject,
  RenderMode,
  ServerRendered,
  ServerRenderer,
  WebConfig,
  WebInstance,
  RenderOptions,
} from './types.js'
export { RENDER_MODE_HEADER } from './types.js'

// Helpers
export {
  createTemplate,
  createVersion,
  manifestAssets,
  vite,
  TEMPLATE_SCRIPT_HASH,
  type AssetManifest,
  type AssetManifestEntry,
  type ManifestAssets,
  type ManifestAssetsOptions,
  type TemplateOptions,
  type ViteDevServer,
  type ViteHmrHeadOptions,
} from './helpers.js'

// Application manifest (web.toJson()) and optional host observer binding types
export type {
  JsonSchema,
  WebEnvJson,
  WebMailKindJson,
  WebMailJson,
  WebAiTaskJson,
  WebAiJson,
  WebEventJson,
  WebTableColumnJson,
  WebTableRole,
  WebTableJson,
  WebQueueJson,
  WebScheduleJson,
  WebAuthJson,
  WebWorkflowJson,
  WebPageJson,
  WebFailureJson,
  WebContractJson,
  WebRouteJson,
  WebJson,
  DeclaredMail,
  DeclaredAi,
  DeclaredEventsJsonSource,
  DeclaredQueue,
  DeclaredAuth,
} from './web-json.js'
export type { ParamFormat } from './effect/binding.js'

export type {
  PopcomputerObserverBinding,
  PopcomputerRequestObservedEvent,
  PopcomputerForeignRecordEvent,
  PopcomputerErrorObservedEvent,
  PopcomputerProductEventObserved,
  PopcomputerLogLevel,
  PopcomputerLogObservedEvent,
  RefusalKind,
} from './effect/observer.js'
export type {
  WorkflowBinding,
  WorkflowStepCall,
  WorkflowStepResult,
} from './effect/workflow.js'

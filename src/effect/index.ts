/**
 * `@popcomputer/web/effect`: everything an action and its routes use.
 *
 * Validators live in `@popcomputer/web/schema`, the Better Auth integration in
 * `@popcomputer/web/auth`, the KV data cache in `@popcomputer/web/cache` and
 * test seams in `@popcomputer/web/testing`.
 */

// Guards & Composable Route Layers
export { guard } from './guard.js'
export { composeRouteLayers } from './layer-facts.js'

// Services
export {
  DatabaseService,
  ReadDatabaseService,
  AuthService,
  AuthUserService,
  PageService,
  RequestService,
  RequestMetaService,
  RequestStateService,
  BindingsService,
  ExecutionContextService,
  authorize,
  signedInUser,
  type AuthUser,
  type PageRenderer,
  type RequestContext,
  type RequestMeta,
  type BodyReadOptions,
  type RequestStateClient,
  type ExecutionContextClient,
  type BackgroundForbiddenService,
  type BackgroundEffectAllowed,
  type DefaultAuthUser,
  type DatabaseType,
  type ReadDatabaseType,
  type SchemaType,
  type AuthType,
  type BindingsType,
} from './services.js'

// Workers Cache integration
export {
  ResponseCacheService,
  ResponseCachePurgeError,
  PendingPurges,
  purgeCache,
  PendingCacheTags,
  tagCache,
  PAGE_CACHE_TAG,
  recordCacheTag,
  type TableName,
  type CacheTag,
  type ResponseCacheClient,
  type ResponseCachePurgeInput,
  type RouteCacheOptions,
} from './response-cache.js'

// Errors
export {
  ValidationError,
  UnauthorizedError,
  NotFoundError,
  ForbiddenError,
  AuthRateLimitError,
  AuthRedirect,
  HttpError,
  DatabaseError,
  DatabaseConstraintViolation,
  SessionLookupUnavailable,
  InvalidAuthSession,
  RouteConfigurationError,
  ConfigurationError,
  QueueSendError,
  MailSendError,
  AiTaskError,
  Redirect,
  type AppError,
} from './errors.js'

export { ErrorCodes, type ErrorCode } from './error-catalog.js'
export type { StructuredError, FieldError } from './error-types.js'

// Error Observer
export {
  EffectErrorObserverService,
  reportEffectError,
  type EffectErrorEvent,
} from './error-observer.js'

// Host Observer types
export type {
  PopcomputerObserverBinding,
  PopcomputerLogLevel,
  PopcomputerLogObservedEvent,
} from './observer.js'

// Validation
export {
  createBodyParseValidationError,
  validateUnknown,
  validateRequest,
  type RequestValidationSource,
  type RequestValidationConflict,
  type RequestValidationOptions,
} from './validation.js'

// Bridge
export { effectBridge, type EffectBridgeConfig } from './bridge.js'

// Actions
export { action, form, type FormInputDeclaration, type FormOptions } from './action.js'
export { queue, type QueueBindingName, type QueueDeclaration, type QueueSendOptions } from './queue.js'
export {
  defineMail,
  mail,
  MAIL_KIND_HEADER,
  type MailContent,
  type MailDeclaration,
  type MailInput,
  type MailKind,
  type MailKinds,
  type Mailer,
} from './mail.js'
export {
  defineAi,
  task,
  type AiBinding,
  type AiDeclaration,
  type AiGateway,
  type AiInput,
  type AiOutput,
  type AiTask,
  type AiTasks,
} from './ai.js'
export {
  defineEvents,
  event,
  type DeclaredEvents,
  type EventDefinition,
} from './events.js'
export type { EndpointAction } from './endpoint-action.js'
export {
  state,
  workflowSpec,
  implementWorkflow,
  WORKFLOWS_BINDING,
  type WorkflowSchema,
  type WorkflowStateKind,
  type ActionStateConfig,
  type ActionStateDef,
  type WaitSignalConfig,
  type WaitAfterDef,
  type WaitStateDef,
  type StartsStateDef,
  type TerminalStateDef,
  type WorkflowStateDef,
  type WaitBuilder,
  type WorkflowStates,
  type WorkflowStartOptions,
  type WorkflowBinding,
  type WorkflowStepCall,
  type WorkflowStepResult,
  type AnyWorkflowSpec,
  type WorkflowSpec,
  type WorkflowHandlers,
  type ImplementedWorkflow,
  type WorkflowSignalName,
  type WorkflowSignalPayload,
} from './workflow.js'

// Database operations
export {
  dbRead,
  dbQuery,
  dbMutation,
  dbTransaction,
  dbBatch,
  uniqueFieldErrors,
  constraintFieldErrors,
  type UniqueFieldErrorsOptions,
  type DatabaseWriteError,
  type TransactionClient,
  type BatchArgument,
  type BatchResults,
  type BatchStatement,
} from './database.js'

// Runtime-owned background work
export { background } from './background.js'

// Response Helpers
export {
  redirect,
  render,
  type PageRenderOptions,
  flash,
  json,
  text,
  noContent,
  file,
  type ResponseOptions,
  type FileOptions,
  type FileBody,
  notFound,
  invalid,
  back,
  redirectNow,
  forbidden,
  httpError,
  type HttpErrorOptions,
  ifChanged,
  prefersJson,
  jsonOrRender,
  share,
  shareProps,
  PageSharing,
  type SharedPropsInput,
} from './responses.js'

// Pages
export {
  type PageName,
  type PagePropsOf,
  type ClientPageProps,
  type Jsonify,
  type PageSchema,
  type PageSchemas,
} from './pages.js'

// Routing
export {
  EffectRouteBuilder,
  effectRoutes,
  type EffectHandler,
  type BaseServices,
  type CoreServices,
  type RouteAction,
  type RouteActionCheck,
  type PathModels,
  type EffectRouteOptions,
  type EffectRoutesConfig,
  type ScheduledEvent,
  type ScheduleEntry,
  type NamedSchedules,
  type QueueBatch,
  type QueueMessage,
  type QueueMessageInfo,
} from './routing.js'

// Route Registry
export {
  RouteRegistry,
  getAppRouteRegistry,
  type HttpMethod,
  type AccessAnswer,
  type RouteAccess,
  type RouteMetadata,
  type RouteMetadataJson,
  type FindRouteOptions,
} from './route-registry.js'

// Route Model Binding
export {
  BoundModels,
  bound,
  routeBinding,
  type BoundModel,
  type BoundModelError,
  type BoundKey,
  type BoundRequirements,
  type RouteBindingScope,
  type RouteBindingAccess,
  type RouteBindingColumnValues,
  type RouteBindingOptions,
  type RouteBindingDefinition,
  type RouteBindingTable,
  type RouteBindingConfig,
  type RouteBindingsConfig,
  type RouteModel,
  type ParamFormat,
} from './binding.js'

// Auth guards
export {
  RequireAuthLayer,
  RequireGuestLayer,
  createGuestLayer,
  currentUser,
  intendedUrl,
} from './auth.js'

// Application cookies, each declared once with its value's schema
export { cookie, CookieService, type Cookie, type CookieJar, type CookieOptions, type CookieWrite } from './cookies.js'

// Headers added to whatever response the request ends with
export { responseHeader, ResponseHeaders } from './response-headers.js'

// Config for the Worker's vars and secrets, named as the bindings declare them
export { config, type BindingConfig, type BindingName } from './config.js'

// The JSON body every failure answers a JSON client with
export type { ErrorResponseBody } from './error-response.js'

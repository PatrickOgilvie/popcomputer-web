/**
 * Rules for where code runs. A Worker's isolate serves request after request,
 * so what a module holds, every visitor shares; tests' fakes stay in tests;
 * and a page or a component, which runs in the browser, imports no server code.
 */

import {
  contains,
  Imports,
  isCall,
  isIdentifier,
  isMember,
  propertyName,
  unwrap,
  WEB_CACHE,
  WEB_EFFECT,
  type AstNode,
  type CallExpression,
  type ImportDeclaration,
  type LintRule,
  type VariableDeclarator,
} from './ast.js'
import { isComponentPath, isPagePath, isTestFile, isToolingPath, projectPath } from './files.js'

/** The framework's entrypoint for page components, whose importers run in the browser. */
const WEB_REACT = '@popcomputer/web/react'

/** A module a file loads, and whether only its types, which the build erases. */
export interface ModuleSource {
  readonly node: AstNode
  readonly source: string
  readonly typeOnly: boolean
}

interface ModuleDeclaration extends AstNode {
  readonly source?: { readonly value?: unknown } | null
  readonly importKind?: string
  readonly exportKind?: string
  readonly specifiers?: ReadonlyArray<{ readonly importKind?: string; readonly exportKind?: string }>
}

/** The node types `moduleSource` reads, which a rule visits with it. */
const MODULE_NODES = ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression', 'CallExpression'] as const

/**
 * The module a node loads, when its source is written as a string: an
 * import, a re-export, `import('...')` or `require('...')`.
 */
function moduleSource(node: AstNode): ModuleSource | undefined {
  if (node.type === 'CallExpression') {
    const call = node as CallExpression
    const callee = unwrap(call.callee)
    const argument = call.arguments[0]

    if (!isIdentifier(callee) || callee.name !== 'require' || argument?.type !== 'Literal') return undefined

    const value = (argument as { readonly value?: unknown }).value

    return typeof value === 'string' ? { node, source: value, typeOnly: false } : undefined
  }

  const declaration = node as ModuleDeclaration
  const value = declaration.source?.value

  if (typeof value !== 'string') return undefined

  const specifiers = declaration.specifiers ?? []
  const typeOnly = declaration.importKind === 'type'
    || declaration.exportKind === 'type'
    || (specifiers.length > 0 && specifiers.every((specifier) => (specifier.importKind ?? specifier.exportKind) === 'type'))

  return { node, source: value, typeOnly }
}

/** A visitor that hands each module the file loads to `found`. */
export function visitModules(found: (source: ModuleSource) => void): Record<(typeof MODULE_NODES)[number], (node: AstNode) => void> {
  const visit = (node: AstNode) => {
    const source = moduleSource(node)

    if (source !== undefined) found(source)
  }

  return Object.fromEntries(MODULE_NODES.map((type) => [type, visit])) as Record<(typeof MODULE_NODES)[number], (node: AstNode) => void>
}

const TESTING = '@popcomputer/web/testing'
/** Entrypoints for tests alone: the testing helpers, and the fuzzing tools that build on them. */
const TEST_ONLY = [TESTING, '@popcomputer/web/fuzz']

export const noTestingInProduction: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: "The testing helpers, which fake the session, the bindings and the database, stay in tests." },
    messages: {
      testing:
        "@popcomputer/web/testing and @popcomputer/web/fuzz are for tests: signedIn signs a request in with no session, testEnv replaces the bindings, testD1 the database. Use them only in a test (a *.test.ts file, tests/, or the file bunfig.toml's [test] preload names), and read the visitor in the application with authorize() or currentUser.",
    },
  },
  create(context) {
    const found: ModuleSource[] = []

    return {
      ...visitModules((module) => {
        if (!module.typeOnly && TEST_ONLY.some((entry) => module.source === entry || module.source.startsWith(`${entry}/`))) found.push(module)
      }),
      'Program:exit'() {
        if (found.length === 0 || isTestFile(context, projectPath(context))) return

        for (const { node } of found) context.report({ node, messageId: 'testing' })
      },
    }
  },
}

interface VariableDeclaration extends AstNode {
  readonly type: 'VariableDeclaration'
  readonly kind: string
  readonly declare?: boolean
  readonly declarations: ReadonlyArray<VariableDeclarator>
}

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])

/** Whether `node` runs when a function is called, rather than when the module loads. */
function inFunction(node: AstNode): boolean {
  for (let current = node.parent; current !== null; current = current.parent) {
    if (FUNCTIONS.has(current.type)) return true
  }

  return false
}

/** Whether a declaration is one of the module's own statements, `export let` included. */
function atModuleScope(node: VariableDeclaration): boolean {
  const parent = node.parent

  return parent?.type === 'Program' || (parent?.type === 'ExportNamedDeclaration' && parent.parent?.type === 'Program')
}

/** What a module-scope `const` holds, when it is a collection a function can change. */
function collectionKind(init: AstNode | null): string | undefined {
  const value = init === null ? undefined : unwrap(init)

  if (value?.type === 'ArrayExpression') return 'array'
  if (value?.type !== 'NewExpression' || !('callee' in value)) return undefined

  // SAFETY: a new expression's callee is a syntax tree node.
  const callee = unwrap(value.callee as AstNode)

  return isIdentifier(callee) && (callee.name === 'Map' || callee.name === 'Set') ? callee.name : undefined
}

const MUTATORS = new Set(['set', 'add', 'delete', 'clear', 'push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill'])

const bindingName = (declarator: VariableDeclarator): string => (isIdentifier(declarator.id) ? declarator.id.name : 'this binding')

const SHARED_STATE_ADVICE =
  'Keep a request\'s values inside its action, provide a service built once with web.services({ app }), and keep data across requests with cache(key, effect, schema, { ttl, tags }).'

export const noModuleLevelMutableState: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: "An application module holds no state that changes: a Worker's isolate shares it across requests." },
    messages: {
      variable:
        `A module-scope {{kind}} lives as long as the Worker's isolate, which serves request after request and visitor after visitor, so what one request writes to "{{name}}" the next one reads. ${SHARED_STATE_ADVICE}`,
      collection:
        `"{{name}}" is a module-scope {{collection}} a function changes, so it holds what every request the Worker's isolate serves writes to it, one visitor's data beside the next one's. ${SHARED_STATE_ADVICE}`,
    },
  },
  create(context) {
    const imports = new Imports()
    const variables: Array<{ readonly node: VariableDeclarator; readonly kind: string }> = []
    const collections = new Map<string, { readonly node: VariableDeclarator; readonly kind: string }>()
    const mutated = new Set<string>()

    /** Records a change to a module-scope name made inside a function. */
    const change = (target: AstNode, node: AstNode) => {
      const object = unwrap(target)

      if (isIdentifier(object) && inFunction(node)) mutated.add(object.name)
    }

    return {
      ImportDeclaration: (node: ImportDeclaration) => imports.add(node),
      VariableDeclaration(node: VariableDeclaration) {
        if (node.declare === true) return

        // A var anywhere outside a function is the module's, wherever it is written.
        const shared = node.kind === 'var' ? !inFunction(node) : node.kind === 'let' && atModuleScope(node)

        if (shared) {
          for (const declarator of node.declarations) variables.push({ node: declarator, kind: node.kind })
          return
        }

        if (node.kind !== 'const' || !atModuleScope(node)) return

        for (const declarator of node.declarations) {
          const kind = collectionKind(declarator.init)

          if (kind !== undefined && isIdentifier(declarator.id)) collections.set(declarator.id.name, { node: declarator, kind })
        }
      },
      CallExpression(node: CallExpression) {
        const callee = unwrap(node.callee)
        const method = isMember(callee) ? propertyName(callee) : undefined

        if (isMember(callee) && method !== undefined && MUTATORS.has(method)) change(callee.object, node)
      },
      AssignmentExpression(node: AstNode) {
        const left = 'left' in node && typeof node.left === 'object' && node.left !== null
          // SAFETY: an assignment's target is a syntax tree node.
          ? unwrap(node.left as AstNode)
          : undefined

        if (isMember(left)) change(left.object, node)
      },
      'Program:exit'() {
        const path = projectPath(context)

        if (variables.length === 0 && ![...collections.keys()].some((name) => mutated.has(name))) return
        // Tests, tools and scripts run once, outside the Worker; a page or a component runs in one visitor's browser.
        if (isToolingPath(path) || isPagePath(path) || isComponentPath(path) || imports.importsFrom(WEB_REACT) || isTestFile(context, path)) return

        for (const { node, kind } of variables) {
          context.report({ node, messageId: 'variable', data: { kind, name: bindingName(node) } })
        }

        for (const [name, { node, kind }] of collections) {
          if (mutated.has(name)) context.report({ node, messageId: 'collection', data: { name, collection: kind } })
        }
      },
    }
  },
}

/** The framework's entrypoints for the server: setupWeb, actions and the database, Better Auth, bindings and the cache. */
const SERVER_ENTRYPOINTS = new Set([
  '@popcomputer/web',
  '@popcomputer/web/effect',
  '@popcomputer/web/auth',
  '@popcomputer/web/env',
  '@popcomputer/web/cache',
  '@popcomputer/web/drizzle',
])

/** The application's server modules by file name: the Drizzle schema, the env module, the database, auth, setupWeb's app, routes and the Worker. */
const SERVER_FILES = new Set(['schema', 'auth-schema', 'env', 'db', 'auth', 'app', 'routes', 'worker'])

/** The application's folders of server modules. */
const SERVER_FOLDERS = new Set(['actions', 'schema', 'db'])

/** Whether a module holds server code: one of the entrypoints, Drizzle, or an application module by its name. */
function isServerModule(source: string): boolean {
  if (SERVER_ENTRYPOINTS.has(source) || source === 'drizzle-orm' || source.startsWith('drizzle-orm/')) return true
  // The application's own modules: relative, or through a `@/` or `~/` alias of src.
  if (!/^(\.{1,2}\/|@\/|~\/)/.test(source)) return false

  const parts = source.replace(/\.[cm]?[jt]sx?$/, '').split('/').filter((part) => !['.', '..', '@', '~'].includes(part))
  const name = parts.at(-1) === 'index' ? parts.at(-2) : parts.at(-1)

  return (name !== undefined && SERVER_FILES.has(name)) || parts.slice(0, -1).some((part) => SERVER_FOLDERS.has(part))
}

export const noServerImportsInPages: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: "A page or a component, which runs in the browser, imports no server code." },
    messages: {
      server:
        "A page and the components it imports run in the visitor's browser, and {{source}} is server code (the database, sessions, the Worker's secrets): importing it ships it to the browser or breaks the build. Pass what the page shows as props declared in src/pages.ts, build URLs with href from @popcomputer/web/paths, and use `import type` for a type.",
    },
  },
  create(context) {
    const found: ModuleSource[] = []
    let importsReact = false

    return {
      ...visitModules((module) => {
        if (module.source === WEB_REACT) importsReact = true
        if (!module.typeOnly && isServerModule(module.source)) found.push(module)
      }),
      'Program:exit'() {
        const path = projectPath(context)
        // A component's test runs in Bun, and only what a page imports reaches the bundle.
        const browser = importsReact || isPagePath(path) || (isComponentPath(path) && !isTestFile(context, path))

        if (found.length === 0 || !browser) return

        for (const { node, source } of found) context.report({ node, messageId: 'server', data: { source } })
      },
    }
  },
}

const HTTP_ONLY_SYMBOLS = new Set([
  'RequestService',
  'RequestMetaService',
  'RequestStateService',
  'CookieService',
  'ResponseHeaders',
  'PageService',
  'ResponseFactoryService',
  'render',
  'redirect',
  'back',
  'json',
  'text',
  'noContent',
  'file',
  'jsonOrRender',
  'flash',
  'share',
  'responseHeader',
  'prefersJson',
])

const isServiceOrRepoPath = (path: string): boolean =>
  /(?:^|\/)(?:services|repositories)\//.test(path)

export const noHttpInServices: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Domain services and repositories do not import HTTP request/response APIs.' },
    messages: {
      http:
        'Services and repositories stay reusable across HTTP routes, queues, workflows and jobs when they avoid HTTP APIs ({{names}}). Accept decoded domain inputs, return domain values or typed errors, and leave cookies, headers, flash and HTTP responses to actions.',
    },
  },
  create(context) {
    const violations: Array<{ readonly node: AstNode; readonly names: string[] }> = []

    return {
      ImportDeclaration(node: ImportDeclaration) {
        if (node.importKind === 'type') return

        const source = node.source?.value

        if (source === undefined || !WEB_EFFECT.has(source)) return

        const bad: string[] = []

        for (const spec of node.specifiers ?? []) {
          if (spec.importKind === 'type') continue

          const imported = spec.imported?.name

          if (imported !== undefined && HTTP_ONLY_SYMBOLS.has(imported)) bad.push(imported)
        }

        if (bad.length > 0) violations.push({ node, names: bad })
      },
      'Program:exit'() {
        const path = projectPath(context)

        if (violations.length === 0 || !isServiceOrRepoPath(path) || isTestFile(context, path)) return

        for (const { node, names } of violations) {
          context.report({ node, messageId: 'http', data: { names: names.join(', ') } })
        }
      },
    }
  },
}

const REQUEST_BOUND_SERVICES = new Set([
  'DatabaseService',
  'ReadDatabaseService',
  'CacheService',
  'RequestService',
  'RequestMetaService',
  'RequestStateService',
  'CookieService',
  'ResponseHeaders',
  'PageService',
  'ResponseFactoryService',
  'BindingsService',
])

const REQUEST_BOUND_CALLS = new Set(['dbRead', 'dbQuery', 'dbMutation', 'dbTransaction', 'dbBatch'])
const REQUEST_BOUND_CACHE_CALLS = new Set(['cache', 'cacheGet', 'cacheSet', 'cacheInvalidate', 'cacheInvalidatePrefix', 'invalidateCacheTags'])

interface PropertyNode extends AstNode {
  readonly type: 'Property'
  readonly key: AstNode
  readonly value: AstNode
}

interface ObjectExpressionNode extends AstNode {
  readonly type: 'ObjectExpression'
  readonly properties: ReadonlyArray<AstNode>
}

export const noRequestIoInAppLayer: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Isolate-scoped `web.services({ app })` layers must not capture request-bound I/O services.' },
    messages: {
      appIo:
        'web.services({ app }) builds services once per isolate and shares them across requests, so capturing request-bound I/O ({{service}}) leaks handles across Cloudflare Workers requests. Provide this layer in web.services({ request: (c) => ... }) instead.',
    },
  },
  create(context) {
    const imports = new Imports()
    const declarations = new Map<string, AstNode>()

    const findRequestBoundUsage = (root: AstNode, seen = new Set<string>()): string | undefined => {
      const target = unwrap(root)

      if (isIdentifier(target) && !seen.has(target.name)) {
        const init = declarations.get(target.name)

        if (init !== undefined) {
          seen.add(target.name)
          return findRequestBoundUsage(init, seen)
        }
      }

      let found: string | undefined

      contains(target, (node) => {
        if (found !== undefined) return true

        if (isIdentifier(node)) {
          const webName = imports.importedName(node, WEB_EFFECT)
          const cacheName = imports.importedName(node, WEB_CACHE)

          if (webName !== undefined && REQUEST_BOUND_SERVICES.has(webName)) {
            found = webName
            return true
          }
          if (cacheName === 'CacheService') {
            found = 'CacheService'
            return true
          }
        }

        if (isCall(node)) {
          const webCall = imports.calledName(node, WEB_EFFECT)
          const cacheCall = imports.calledName(node, WEB_CACHE)

          if (webCall !== undefined && REQUEST_BOUND_CALLS.has(webCall)) {
            found = `${webCall}()`
            return true
          }
          if (cacheCall !== undefined && REQUEST_BOUND_CACHE_CALLS.has(cacheCall)) {
            found = `${cacheCall}()`
            return true
          }
        }

        return false
      })

      return found
    }

    return {
      ImportDeclaration: (node: ImportDeclaration) => imports.add(node),
      VariableDeclarator(node: VariableDeclarator) {
        if (isIdentifier(node.id) && node.init !== null) declarations.set(node.id.name, node.init)
      },
      CallExpression(node: CallExpression) {
        const callee = unwrap(node.callee)

        if (!isMember(callee) || propertyName(callee) !== 'services') return

        const arg = node.arguments[0]

        if (arg === undefined) return

        const obj = unwrap(arg)

        if (obj.type !== 'ObjectExpression') return

        for (const prop of (obj as ObjectExpressionNode).properties) {
          if (prop.type !== 'Property') continue

          const entry = prop as PropertyNode
          const key = unwrap(entry.key)

          if (!isIdentifier(key) || key.name !== 'app') continue

          const leaked = findRequestBoundUsage(entry.value)

          if (leaked !== undefined) {
            context.report({ node: entry, messageId: 'appIo', data: { service: leaked } })
          }
        }
      },
    }
  },
}

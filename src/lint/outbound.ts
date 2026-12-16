/**
 * Rules for outbound network calls and bound route models:
 *
 * - `no-undeclared-outbound` catches server-side `fetch()`, `WebSocket`,
 *   endpoint `call(..., { baseUrl })`, and raw network-module imports whose
 *   destination is not a declared `https://` host on port 443 in
 *   `setupWeb({ outbound: { hosts } })` or `secret(..., { hosts })`.
 *   Runtime `globalOutbound` remains the true security boundary; this rule
 *   surfaces undeclared or dynamic calls at lint/build time.
 * - `require-bound-model` catches endpoint actions that read raw `params.<x>`
 *   for a declared route binding without calling `yield* bound('<x>')`, so an
 *   `ownedBy`, `publicWhen` or `scope` check is never silently skipped.
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
  contains,
  Imports,
  isCall,
  isIdentifier,
  isMember,
  isObject,
  keyName,
  propertyName,
  unwrap,
  WEB,
  WEB_EFFECT,
  type AstNode,
  type CallExpression,
  type ImportDeclaration,
  type LintRule,
  type Literal,
  type NewExpression,
  type ObjectExpression,
  type Property,
  type RuleContext,
  type TemplateLiteral,
  type VariableDeclarator,
} from './ast.js'
import { visitModules, type ModuleSource } from './boundaries.js'
import { isComponentPath, isPagePath, isTestFile, isToolingPath, projectPath } from './files.js'

const WEB_REACT = '@popcomputer/web/react'
const WEB_ENDPOINT = new Set(['@popcomputer/web/endpoint'])
const WEB_ENV = new Set(['@popcomputer/web/env'])
const GLOBAL_OBJECTS = new Set(['globalThis', 'self', 'window'])

const RAW_NETWORK_MODULES = new Set([
  'cloudflare:sockets',
  'node:net',
  'node:tls',
  'node:http',
  'node:https',
  'node:http2',
  'node:dgram',
  'node:dns',
  'net',
  'tls',
  'http',
  'https',
  'http2',
  'dgram',
  'dns',
  'undici',
])

const ACKNOWLEDGE_OUTBOUND =
  'If the call is genuinely dynamic or intentionally routed by a custom proxy, validate the URL and add // oxlint-disable-next-line popcomputer-web/no-undeclared-outbound -- <reason>.'

interface CachedStrings {
  readonly mtimeMs: number
  readonly values: ReadonlySet<string>
}

const hostFileCache = new Map<string, CachedStrings>()
const bindingFileCache = new Map<string, CachedStrings>()

function findAppRoot(context: RuleContext): string | undefined {
  let current = dirname(resolve(context.cwd, context.filename))
  const stop = resolve(context.cwd)

  for (;;) {
    if (existsSync(join(current, 'src', 'app.ts')) || existsSync(join(current, 'src', 'env.ts'))) {
      return current
    }
    const parent = dirname(current)
    if (current === stop || parent === current) return undefined
    current = parent
  }
}

/** Strips `//` and `/* ... *\/` comments while preserving string literals so commented hosts are ignored. */
function stripComments(source: string): string {
  return source.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g,
    (token) => (token.startsWith('/') ? ' ' : token)
  )
}

function extractStringArray(body: string): string[] {
  const out: string[] = []
  for (const match of body.matchAll(/['"]([^'"\\\r\n]+)['"]/g)) {
    const value = match[1]?.trim().toLowerCase()
    if (value !== undefined && value !== '') out.push(value)
  }
  return out
}

function readCachedSet(
  filePath: string,
  cache: Map<string, CachedStrings>,
  parse: (stripped: string) => ReadonlyArray<string>
): ReadonlySet<string> {
  if (!existsSync(filePath)) return new Set()
  try {
    const mtimeMs = statSync(filePath).mtimeMs
    const cached = cache.get(filePath)
    if (cached !== undefined && cached.mtimeMs === mtimeMs) return cached.values
    const stripped = stripComments(readFileSync(filePath, 'utf8'))
    const values = new Set(parse(stripped))
    cache.set(filePath, { mtimeMs, values })
    return values
  } catch {
    return new Set()
  }
}

function parseDeclaredHosts(stripped: string): string[] {
  const hosts: string[] = []
  for (const match of stripped.matchAll(/\bhosts\s*:\s*\[([^\]]*)\]/g)) {
    hosts.push(...extractStringArray(match[1] ?? ''))
  }
  return hosts
}

function parseDeclaredBindings(stripped: string): string[] {
  const names: string[] = []
  const start = /\bbindings\s*:\s*\{/g
  let match: RegExpExecArray | null
  while ((match = start.exec(stripped)) !== null) {
    let depth = 1
    let i = match.index + match[0].length
    let segmentStart = i
    while (i < stripped.length && depth > 0) {
      const ch = stripped[i]
      if (ch === '{') {
        if (depth === 1) {
          const head = stripped.slice(segmentStart, i)
          for (const key of head.matchAll(/(?:^|[,{])\s*([A-Za-z_$][\w$]*)\s*:/g)) {
            if (key[1] !== undefined) names.push(key[1])
          }
        }
        depth += 1
      } else if (ch === '}') {
        depth -= 1
        if (depth === 1) segmentStart = i + 1
      } else if (ch === ',' && depth === 1) {
        const chunk = stripped.slice(segmentStart, i).trim()
        const prop = /^([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(chunk)
        if (prop?.[1] !== undefined) names.push(prop[1])
        segmentStart = i + 1
      }
      i += 1
    }
    const tail = stripped.slice(segmentStart, i - 1).trim()
    const prop = /^([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(tail)
    if (prop?.[1] !== undefined) names.push(prop[1])
  }
  return names
}

function stringLiteral(node: AstNode | null | undefined): string | undefined {
  if (node === null || node === undefined) return undefined
  const value = unwrap(node)
  return value.type === 'Literal' && typeof (value as Literal).value === 'string'
    ? (value as Literal).value as string
    : undefined
}

function stringArrayProperty(object: ObjectExpression, name: string): string[] {
  const prop = object.properties.find((item): item is Property => item.type === 'Property' && keyName(item as Property) === name)
  if (prop === undefined) return []
  const arr = unwrap(prop.value)
  if (arr.type !== 'ArrayExpression' || !('elements' in arr) || !Array.isArray(arr.elements)) return []
  const out: string[] = []
  for (const element of arr.elements as ReadonlyArray<AstNode | null>) {
    const value = stringLiteral(element)?.trim().toLowerCase()
    if (value !== undefined && value !== '') out.push(value)
  }
  return out
}

function hostMatchesPattern(hostname: string, pattern: string): boolean {
  const h = hostname.trim().toLowerCase()
  const p = pattern.trim().toLowerCase()
  if (h === '' || p === '' || h.endsWith('.')) return false
  if (p.startsWith('*.')) {
    const suffix = p.slice(1)
    if (!h.endsWith(suffix) || h.length <= suffix.length) return false
    const label = h.slice(0, h.length - suffix.length)
    return label.length > 0 && !label.includes('.')
  }
  return h === p
}

interface StaticOrigin {
  readonly protocol: string
  readonly hostname: string
  readonly port: string
}

/**
 * Extracts a statically-known URL origin from a string literal, `const` string,
 * `new URL(...)`, or a template literal whose `scheme://host[:port]/` prefix
 * contains no interpolated expressions.
 */
function staticOriginOf(node: AstNode | undefined, constants: ReadonlyMap<string, AstNode>, depth = 0): StaticOrigin | undefined {
  if (node === undefined || depth > 8) return undefined
  const value = unwrap(node)

  const parseRaw = (raw: string): StaticOrigin | undefined => {
    try {
      const parsed = new URL(raw)
      return { protocol: parsed.protocol.toLowerCase(), hostname: parsed.hostname.toLowerCase(), port: parsed.port }
    } catch {
      return undefined
    }
  }

  const lit = stringLiteral(value)
  if (lit !== undefined) return parseRaw(lit)

  if (isIdentifier(value)) {
    const target = constants.get(value.name)
    return target === undefined ? undefined : staticOriginOf(target, constants, depth + 1)
  }

  if (value.type === 'TemplateLiteral') {
    const template = value as TemplateLiteral
    const first = template.quasis[0]?.value.raw ?? ''
    if (template.expressions.length === 0) return parseRaw(first)
    // Allow interpolations only after the origin's trailing `/`, `?`, or `#`.
    const originMatch = /^([a-z][a-z0-9+.-]*:\/\/[^/?#\s]+)(?:[/?#]|$)/i.exec(first)
    if (originMatch !== null && first.length > originMatch[1]!.length) {
      return parseRaw(originMatch[1]!)
    }
    return undefined
  }

  if (value.type === 'NewExpression' && 'arguments' in value && Array.isArray(value.arguments)) {
    const callee = unwrap((value as unknown as NewExpression).callee)
    if (isIdentifier(callee) && callee.name === 'URL') {
      const args = value.arguments as ReadonlyArray<AstNode>
      return staticOriginOf(args[1] ?? args[0], constants, depth + 1)
    }
  }

  return undefined
}

function isGlobalFetchCall(node: CallExpression, imports: Imports): boolean {
  const callee = unwrap(node.callee)
  if (isIdentifier(callee)) return callee.name === 'fetch' && !imports.isImported('fetch')
  if (isMember(callee) && propertyName(callee) === 'fetch') {
    const object = unwrap(callee.object)
    return isIdentifier(object) && GLOBAL_OBJECTS.has(object.name)
  }
  return false
}

function isGlobalWebSocketNew(node: NewExpression, imports: Imports): boolean {
  const callee = unwrap(node.callee)
  if (isIdentifier(callee)) return callee.name === 'WebSocket' && !imports.isImported('WebSocket')
  if (isMember(callee) && propertyName(callee) === 'WebSocket') {
    const object = unwrap(callee.object)
    return isIdentifier(object) && GLOBAL_OBJECTS.has(object.name)
  }
  return false
}

export const noUndeclaredOutbound: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Server-side outbound network calls use declared https:// hosts on port 443, never undeclared hosts or raw sockets.' },
    messages: {
      undeclaredHost:
        `Outbound request to "{{host}}" is not in the application's declared allowlist, so the runtime outbound proxy will refuse it. Use setupWeb({ outbound: { hosts: ['{{host}}'] } }) or secret(schema, { hosts: ['{{host}}'] }) to declare it.`,
      unsafeUrl:
        `Outbound request uses {{detail}}; hosted workers only allow https:// requests on port 443. Use an https:// URL on port 443 declared in setupWeb({ outbound: { hosts } }) or secret(schema, { hosts }).`,
      dynamicUrl:
        `Outbound request target cannot be verified statically. Use a constant https:// origin declared in setupWeb({ outbound: { hosts } }) or secret(schema, { hosts }) (interpolating only the path/query). ${ACKNOWLEDGE_OUTBOUND}`,
      rawWebSocket:
        `new WebSocket() opens a raw outbound connection outside HTTP host allowlists. Use fetch() against an https:// host declared in setupWeb({ outbound: { hosts } }). ${ACKNOWLEDGE_OUTBOUND}`,
      rawNetworkModule:
        `Importing "{{source}}" bypasses the Worker's HTTP outbound allowlist and is rejected at runtime. Use fetch() against an https:// host declared in setupWeb({ outbound: { hosts } }) instead.`,
    },
  },
  create(context) {
    const imports = new Imports()
    const constants = new Map<string, AstNode>()
    const localHosts = new Set<string>()
    const moduleHits: ModuleSource[] = []
    const wsHits: NewExpression[] = []
    const fetchCalls: Array<{ readonly node: AstNode; readonly target: AstNode | undefined }> = []

    const moduleVisitor = visitModules((source) => {
      if (!source.typeOnly && RAW_NETWORK_MODULES.has(source.source)) moduleHits.push(source)
    })

    const isServerFile = (): boolean => {
      const path = projectPath(context)
      return !(
        isToolingPath(path) ||
        isPagePath(path) ||
        isComponentPath(path) ||
        imports.importsFrom(WEB_REACT) ||
        isTestFile(context, path)
      )
    }

    return {
      ImportDeclaration(node: ImportDeclaration) {
        imports.add(node)
        moduleVisitor.ImportDeclaration(node)
      },
      ExportNamedDeclaration: moduleVisitor.ExportNamedDeclaration,
      ExportAllDeclaration: moduleVisitor.ExportAllDeclaration,
      ImportExpression: moduleVisitor.ImportExpression,
      VariableDeclarator(node: VariableDeclarator) {
        if (isIdentifier(node.id) && node.init !== null && node.parent?.type === 'VariableDeclaration' && 'kind' in node.parent && node.parent.kind === 'const') {
          constants.set(node.id.name, node.init)
        }
      },
      NewExpression(node: NewExpression) {
        if (isGlobalWebSocketNew(node, imports)) wsHits.push(node)
      },
      CallExpression(node: CallExpression) {
        moduleVisitor.CallExpression(node)

        if (imports.calledName(node, WEB_ENV) === 'secret') {
          const opts = node.arguments[1] === undefined ? undefined : unwrap(node.arguments[1])
          if (isObject(opts)) {
            for (const host of stringArrayProperty(opts, 'hosts')) localHosts.add(host)
          }
        }

        if (imports.calledName(node, WEB) === 'setupWeb') {
          const config = node.arguments[1] === undefined ? undefined : unwrap(node.arguments[1])
          if (isObject(config)) {
            const outbound = config.properties.find((item): item is Property => item.type === 'Property' && keyName(item as Property) === 'outbound')
            const outboundObj = outbound === undefined ? undefined : unwrap(outbound.value)
            if (isObject(outboundObj)) {
              for (const host of stringArrayProperty(outboundObj, 'hosts')) localHosts.add(host)
            }
          }
        }

        if (isGlobalFetchCall(node, imports)) {
          fetchCalls.push({ node, target: node.arguments[0] })
          return
        }

        if (imports.calledName(node, WEB_ENDPOINT) === 'call') {
          const opts = node.arguments[2] === undefined ? undefined : unwrap(node.arguments[2])
          if (isObject(opts)) {
            const baseUrl = opts.properties.find((item): item is Property => item.type === 'Property' && keyName(item as Property) === 'baseUrl')
            if (baseUrl !== undefined) fetchCalls.push({ node: baseUrl, target: baseUrl.value })
          }
        }
      },
      'Program:exit'() {
        if (moduleHits.length === 0 && wsHits.length === 0 && fetchCalls.length === 0) return
        if (!isServerFile()) return

        const allowedHosts = new Set<string>(localHosts)
        const appRoot = findAppRoot(context)
        if (appRoot !== undefined) {
          for (const host of readCachedSet(join(appRoot, 'src', 'app.ts'), hostFileCache, parseDeclaredHosts)) {
            allowedHosts.add(host)
          }
          for (const host of readCachedSet(join(appRoot, 'src', 'env.ts'), hostFileCache, parseDeclaredHosts)) {
            allowedHosts.add(host)
          }
        }

        for (const hit of moduleHits) {
          context.report({ node: hit.node, messageId: 'rawNetworkModule', data: { source: hit.source } })
        }
        for (const hit of wsHits) {
          context.report({ node: hit, messageId: 'rawWebSocket' })
        }
        for (const { node, target } of fetchCalls) {
          const origin = staticOriginOf(target, constants)
          if (origin === undefined) {
            context.report({ node, messageId: 'dynamicUrl' })
            continue
          }
          if (origin.protocol !== 'https:' || (origin.port !== '' && origin.port !== '443')) {
            const detail = origin.protocol !== 'https:' ? `scheme "${origin.protocol}"` : `port ${origin.port}`
            context.report({ node, messageId: 'unsafeUrl', data: { detail } })
            continue
          }
          const matched = [...allowedHosts].some((pattern) => hostMatchesPattern(origin.hostname, pattern))
          if (!matched) {
            context.report({ node, messageId: 'undeclaredHost', data: { host: origin.hostname } })
          }
        }
      },
    }
  },
}

interface FunctionLike extends AstNode {
  readonly params?: ReadonlyArray<AstNode>
  readonly body?: AstNode
}

function collectParamReads(handler: FunctionLike): Array<{ readonly node: AstNode; readonly name: string }> {
  const reads: Array<{ readonly node: AstNode; readonly name: string }> = []
  const firstParam = handler.params?.[0]
  if (firstParam === undefined) return reads

  let inputAlias: string | undefined
  let paramsAlias: string | undefined

  if (isIdentifier(firstParam)) {
    inputAlias = firstParam.name
  } else if (firstParam.type === 'ObjectPattern' && 'properties' in firstParam && Array.isArray(firstParam.properties)) {
    for (const prop of firstParam.properties as ReadonlyArray<AstNode>) {
      if (prop.type !== 'Property') continue
      const p = prop as Property
      if (keyName(p) !== 'params') continue
      if (isIdentifier(p.value)) {
        paramsAlias = p.value.name
      } else if (p.value.type === 'ObjectPattern' && 'properties' in p.value && Array.isArray(p.value.properties)) {
        for (const nested of p.value.properties as ReadonlyArray<AstNode>) {
          if (nested.type !== 'Property') continue
          const name = keyName(nested as Property)
          if (name !== undefined) reads.push({ node: nested, name })
        }
      }
    }
  }

  if (handler.body === undefined || (inputAlias === undefined && paramsAlias === undefined)) return reads

  contains(handler.body, (candidate) => {
    if (!isMember(candidate)) return false
    const key = propertyName(candidate)
    if (key === undefined) return false
    const obj = unwrap(candidate.object)
    if (paramsAlias !== undefined && isIdentifier(obj) && obj.name === paramsAlias) {
      reads.push({ node: candidate, name: key })
    } else if (
      inputAlias !== undefined &&
      isMember(obj) &&
      propertyName(obj) === 'params'
    ) {
      const root = unwrap(obj.object)
      if (isIdentifier(root) && root.name === inputAlias) {
        reads.push({ node: candidate, name: key })
      }
    }
    return false
  })

  return reads
}

export const requireBoundModel: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Endpoint actions read declared route models through bound() rather than raw params.' },
    messages: {
      rawBoundParam:
        `Read bound route model "{{name}}" with yield* bound('{{name}}') instead of raw params.{{name}}, so its ownedBy, publicWhen or scope check runs before the handler acts on it.`,
    },
  },
  create(context) {
    const imports = new Imports()
    const localBindings = new Set<string>()
    const endpointHandlers: FunctionLike[] = []

    return {
      ImportDeclaration: (node: ImportDeclaration) => imports.add(node),
      CallExpression(node: CallExpression) {
        if (imports.calledName(node, WEB) === 'setupWeb') {
          const config = node.arguments[1] === undefined ? undefined : unwrap(node.arguments[1])
          if (isObject(config)) {
            const bindingsProp = config.properties.find((item): item is Property => item.type === 'Property' && keyName(item as Property) === 'bindings')
            const bindingsObj = bindingsProp === undefined ? undefined : unwrap(bindingsProp.value)
            if (isObject(bindingsObj)) {
              for (const entry of bindingsObj.properties) {
                if (entry.type !== 'Property') continue
                const name = keyName(entry as Property)
                if (name !== undefined) localBindings.add(name)
              }
            }
          }
        }

        const called = imports.calledName(node, WEB_EFFECT)
        if ((called === 'action' || called === 'endpointAction') && node.arguments.length >= 2) {
          const first = unwrap(node.arguments[0]!)
          // `action(form(Schema), handler)` is a form action whose input has no `params` bag.
          if (called === 'action' && isCall(first) && imports.calledName(first, WEB_EFFECT) === 'form') return
          const second = unwrap(node.arguments[1]!)
          if (second.type === 'ArrowFunctionExpression' || second.type === 'FunctionExpression') {
            endpointHandlers.push(second as FunctionLike)
          }
        }
      },
      'Program:exit'() {
        if (endpointHandlers.length === 0 || isTestFile(context, projectPath(context))) return

        const declaredBindings = new Set<string>(localBindings)
        const appRoot = findAppRoot(context)
        if (appRoot !== undefined) {
          for (const name of readCachedSet(join(appRoot, 'src', 'app.ts'), bindingFileCache, parseDeclaredBindings)) {
            declaredBindings.add(name)
          }
        }
        if (declaredBindings.size === 0) return

        for (const handler of endpointHandlers) {
          const reads = collectParamReads(handler)
          if (reads.length === 0) continue

          const boundNames = new Set<string>()
          if (handler.body !== undefined) {
            contains(handler.body, (candidate) => {
              if (isCall(candidate) && imports.calledName(candidate, WEB_EFFECT) === 'bound') {
                const name = stringLiteral(candidate.arguments[0])
                if (name !== undefined) boundNames.add(name)
              }
              return false
            })
          }

          for (const read of reads) {
            if (declaredBindings.has(read.name) && !boundNames.has(read.name)) {
              context.report({ node: read.node, messageId: 'rawBoundParam', data: { name: read.name } })
            }
          }
        }
      },
    }
  },
}

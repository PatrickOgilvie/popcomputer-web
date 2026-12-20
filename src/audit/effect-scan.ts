/**
 * Static Effect service composition & database write-boundary scanner.
 *
 * Powered by TypeScript 7's native sync compiler API (`typescript/unstable/sync` + `typescript/unstable/ast`):
 * - Discovers Effect 4 `Context.Service` / `Context.Reference` definitions and their implementations
 *   (static `make`, options `{ make }`, `Layer.effect`, `Layer.succeed`, `Layer.sync`, `Layer.scoped`)
 * - Tracks direct `yield*`, `Effect.service`, `Context.get`, and `.use`/`.pipe` reads
 * - Decomposes `Layer.provide` / `Layer.provideMerge` / `Layer.merge` / `Layer.mergeAll` up to 16 levels
 *   using TypeScript `Layer<ROut, E, RIn>` types without falsely blaming siblings in `Layer.merge`
 * - Attributes Drizzle ORM writes (`.insert(table)`, `.update(table)`, `.delete(table)` against
 *   `pgTable`/`sqliteTable`/`mysqlTable` declarations, inside or outside `dbMutation`/`dbTransaction`/`dbBatch`)
 *   and raw `sql\`...\`` DML statements across helper call chains up to 6 hops deep
 */

import { relative, resolve, sep } from 'node:path'
import { Effect, Graph, Option, Schema } from 'effect'
import * as ts from 'typescript/unstable/ast'
import {
  API,
  SignatureKind,
  SymbolFlags,
  type Project,
  type Symbol as CompilerSymbol,
  type Type,
} from 'typescript/unstable/sync'

export const MAX_HELPER_DEPTH = 6
export const MAX_LAYER_DEPTH = 16

export interface Site {
  readonly file: string
  readonly line: number
}

export interface Access extends Site {
  readonly target: string
  readonly via: string
}

export interface Provision extends Site {
  readonly source: string
  readonly target: string
  readonly via: 'Layer.provide' | 'Layer.provideMerge'
}

export interface Write extends Site {
  readonly offset?: number
  readonly table: string
  readonly operation: string
  readonly owner?: string
  readonly source?: 'orm' | 'raw-sql'
  readonly helper?: string
  readonly callChain?: ReadonlyArray<Site>
}

export interface Service extends Site {
  readonly id: string
  readonly name: string
  readonly key: string
  readonly implementations: Array<Site & { readonly lines: number }>
}

export function auditPath(file: string, separator = sep): string {
  return separator === '/' ? file : file.replaceAll(separator, '/')
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node)
  node.forEachChild((child) => walk(child, visit))
}

function ancestorOf(node: ts.Node, match: (node: ts.Node) => boolean): ts.Node | undefined {
  for (let current = node; !ts.isSourceFile(current); current = current.parent) {
    if (match(current)) return current
  }
  return undefined
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression
  }
  return current
}

function isStaticString(
  node: ts.Node | undefined,
): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  return Boolean(node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)))
}

function maskSqlCommentsAndStrings(sql: string): string {
  const chars = sql.split('')
  const dollar = /\$(?:[a-z_][a-z0-9_]*)?\$/iy
  let i = 0
  while (i < sql.length) {
    const start = i
    if (sql.startsWith('--', i)) {
      const end = sql.indexOf('\n', i)
      i = end === -1 ? sql.length : end
    } else if (sql.startsWith('/*', i)) {
      let depth = 1
      i += 2
      while (i < sql.length && depth > 0) {
        if (sql.startsWith('/*', i)) {
          depth += 1
          i += 2
        } else if (sql.startsWith('*/', i)) {
          depth -= 1
          i += 2
        } else {
          i += 1
        }
      }
    } else if (sql[i] === "'" || sql[i] === '"') {
      const quote = sql[i]
      i += 1
      while (i < sql.length) {
        const ch = sql[i]
        i += 1
        if (ch !== quote) continue
        if (sql[i] !== quote) break
        i += 1
      }
      if (quote === '"' && /^"[a-z_][a-z0-9_]*"$/iu.test(sql.slice(start, i))) continue
    } else {
      dollar.lastIndex = i
      const delimiter =
        sql[i] === '$' && !/[\w$]/.test(sql[i - 1] ?? '') ? dollar.exec(sql)?.[0] : undefined
      if (delimiter === undefined) {
        i += 1
        continue
      }
      const end = sql.indexOf(delimiter, i + delimiter.length)
      i = end === -1 ? sql.length : end + delimiter.length
    }
    for (let j = start; j < i; j += 1) {
      if (chars[j] !== '\n') chars[j] = ' '
    }
  }
  return chars.join('')
}

interface RawSqlMatch {
  readonly offset: number
  readonly operation: 'insert' | 'update' | 'delete'
  readonly table: string
  readonly line: number
}

function extractRawSqlWrites(template: ts.TemplateLiteral, sqlTables: ReadonlyMap<string, string>): RawSqlMatch[] {
  const source = template.getSourceFile()
  const chunks: Array<{ readonly combinedStart: number; readonly sourceStart: number; readonly length: number }> = []
  const parts: string[] = []
  let combinedLength = 0

  const pushChunk = (text: string, sourceStart: number) => {
    chunks.push({ combinedStart: combinedLength, sourceStart, length: text.length })
    parts.push(text)
    combinedLength += text.length
  }
  const pushSlice = (sourceStart: number, sourceEnd: number) => {
    pushChunk(source.text.slice(sourceStart, sourceEnd), sourceStart)
  }

  if (ts.isNoSubstitutionTemplateLiteral(template)) {
    pushSlice(template.getStart() + 1, template.end - 1)
  } else {
    pushSlice(template.head.getStart() + 1, template.head.end - 2)
    for (const span of template.templateSpans) {
      pushChunk(' __EXPR__ ', span.expression.getStart())
      const tailDelta = ts.isTemplateTail(span.literal) ? 1 : 2
      pushSlice(span.literal.getStart() + 1, span.literal.end - tailDelta)
    }
  }

  const masked = maskSqlCommentsAndStrings(parts.join(''))
  const sourceOffset = (offset: number) => {
    for (let i = chunks.length - 1; i >= 0; i -= 1) {
      const chunk = chunks[i]
      if (chunk !== undefined && offset >= chunk.combinedStart) {
        return chunk.sourceStart + Math.min(offset - chunk.combinedStart, chunk.length)
      }
    }
    return template.getStart()
  }

  const matches: RawSqlMatch[] = []
  const record = (operation: RawSqlMatch['operation'], rawTable: string | undefined, offset: number) => {
    if (rawTable === undefined) return
    const table = sqlTables.get(rawTable.toLowerCase())
    if (table === undefined) return
    const position = sourceOffset(offset)
    matches.push({
      operation,
      table,
      offset: position,
      line: source.getLineAndCharacterOfPosition(position).line + 1,
    })
  }

  const insertRe = /(?<![\w$])insert\s+into\s+(?:only\s+)?(?:(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?)(?![\w$.])/gi
  for (const match of masked.matchAll(insertRe)) record('insert', match[1], match.index)

  const deleteRe = /(?<![\w$])delete\s+from\s+(?:only\s+)?(?:(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?)(?![\w$.])/gi
  for (const match of masked.matchAll(deleteRe)) record('delete', match[1], match.index)

  const updateRe =
    /(?<![\w$])update\s+(?:only\s+)?(?:(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?)(?:\s+(?:as\s+)?(?!(?:set|where|from|values|returning|on)\b)[a-z_][a-z0-9_]*)?\s+set(?![\w$])/gi
  for (const match of masked.matchAll(updateRe)) {
    const before = masked.slice(0, match.index).trimEnd()
    if (/(?<![\w$])(?:do|for|before|after|on)$/i.test(before)) continue
    record('update', match[1], match.index)
  }

  return matches
}

const DRIZZLE_TABLE_FACTORIES = new Set(['pgTable', 'sqliteTable', 'mysqlTable', 'table'])
const DRIZZLE_TABLE_MODULES = /^drizzle-orm\/(?:pg|sqlite|mysql)-core$/
const ORM_WRITE_METHODS = new Set(['insert', 'update', 'delete', 'insertInto', 'deleteFrom'])

const EFFECT_CALLBACK_METHODS = new Set([
  'flatMap',
  'andThen',
  'tap',
  'tapError',
  'forEach',
  'map',
  'catch',
  'catchAll',
  'catchTag',
  'ensuring',
  'onExit',
  'onInterrupt',
  'acquireRelease',
  'scoped',
  'fork',
  'forkDaemon',
  'forkScoped',
  'retry',
  'repeat',
  'race',
  'filterMap',
  'reduce',
  'mapEffect',
  'transaction',
  'execute',
  'run',
  'pipe',
])

const WEB_DB_COMBINATORS = new Set(['dbQuery', 'dbMutation', 'dbTransaction', 'dbBatch'])

interface HelperCallSite {
  readonly call: ts.Node
  readonly target: ts.Node
  readonly site: Site
}

interface RawMutation extends Site {
  readonly offset: number
  readonly node: ts.Node
  readonly table: string
  readonly operation: string
  readonly source: 'orm' | 'raw-sql'
}

interface LayerComponent {
  readonly owner: Graph.NodeIndex
  readonly remainingReq: Set<Graph.NodeIndex>
}

interface LayerDecomposition {
  readonly provided: Set<Graph.NodeIndex>
  readonly components: LayerComponent[]
}

function cloneDecomposition(d: LayerDecomposition): LayerDecomposition {
  return {
    provided: new Set(d.provided),
    components: d.components.map((c) => ({
      owner: c.owner,
      remainingReq: new Set(c.remainingReq),
    })),
  }
}

function mergeDecompositions(items: ReadonlyArray<LayerDecomposition>): LayerDecomposition {
  const provided = new Set<Graph.NodeIndex>()
  const components: LayerComponent[] = []
  for (const item of items) {
    for (const p of item.provided) provided.add(p)
    for (const c of item.components) {
      components.push({ owner: c.owner, remainingReq: new Set(c.remainingReq) })
    }
  }
  return { provided, components }
}

function scanProject(project: Project, cwd: string) {
  const { rootFiles, checker, program } = project
  const workspacePath = (file: string) => auditPath(relative(cwd, file))

  const site = (node: ts.Node): Site => {
    const source = node.getSourceFile()
    return {
      file: workspacePath(source.fileName),
      line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
    }
  }

  const graph = Graph.beginMutation(Graph.directed<Service, Access>())
  const services = new Map<ts.Node, Graph.NodeIndex>()
  const serviceAt = (index: Graph.NodeIndex) => Option.getOrThrow(Graph.getNode(graph, index))
  const owners = new Map<ts.Node, Set<Graph.NodeIndex>>()
  const layers: ts.CallExpression[] = []
  const reads: Array<{ readonly node: ts.Node; readonly ref: ts.Expression; readonly via: string }> = []
  const consumers: Access[] = []
  const ormMutations: ts.CallExpression[] = []
  const rawSqlTemplates: ts.TaggedTemplateExpression[] = []
  const tableDecls = new Map<ts.Node, string>()
  const sqlTables = new Map<string, string>()
  const helperCalls: HelperCallSite[] = []
  const layerProvisionRoots: ts.CallExpression[] = []
  const writes: Write[] = []
  const provisions: Provision[] = []

  const locations = new WeakMap<ts.Node, CompilerSymbol | undefined>()
  const aliases = new WeakMap<CompilerSymbol, CompilerSymbol>()
  const locationOf = (ref: ts.Node) => (ts.isPropertyAccessExpression(ref) ? ref.name : ref)

  function prefetchCalls(source: ts.SourceFile) {
    const refs: ts.Node[] = []
    walk(source, (node) => {
      if (!ts.isCallExpression(node)) return
      const callee = node.expression
      if (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee)) refs.push(locationOf(callee))
    })
    if (refs.length === 0) return
    const symbols = checker.getSymbolAtLocation(refs)
    refs.forEach((ref, index) => locations.set(ref, symbols[index]))
  }

  function declaration(ref: ts.Node): ts.Node | undefined {
    const location = locationOf(ref)
    const symbol = ts.isShorthandPropertyAssignment(ref)
      ? checker.getShorthandAssignmentValueSymbol(ref)
      : locations.has(location)
        ? locations.get(location)
        : checker.getSymbolAtLocation(location)
    if (symbol === undefined) return undefined
    if ((symbol.flags & SymbolFlags.Alias) === 0) {
      return symbol.valueDeclaration?.resolve() ?? symbol.declarations?.[0]?.resolve()
    }
    let target = aliases.get(symbol)
    if (target === undefined) {
      target = checker.getAliasedSymbol(symbol)
      aliases.set(symbol, target)
    }
    if (checker.isUnknownSymbol(target)) return undefined
    return target.valueDeclaration?.resolve() ?? target.declarations?.[0]?.resolve()
  }

  function importedSpec(node: ts.Expression): { readonly module: string; readonly name?: string } | undefined {
    if (!ts.isIdentifier(node)) return undefined
    const binding = checker.getSymbolAtLocation(node)?.declarations?.[0]?.resolve()
    if (binding === undefined || !(ts.isNamespaceImport(binding) || ts.isImportSpecifier(binding))) return undefined
    const statement = ancestorOf(binding, ts.isImportDeclaration)
    if (
      statement === undefined ||
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      return undefined
    }
    const module = statement.moduleSpecifier.text
    if (ts.isNamespaceImport(binding)) return { module }
    return { module, name: (binding.propertyName ?? binding.name).text }
  }

  function importedModule(receiver: ts.Expression): string | undefined {
    const spec = importedSpec(receiver)
    if (spec === undefined) return undefined
    if (spec.name === undefined) return spec.module
    return spec.module === 'effect' ? `effect/${spec.name}` : undefined
  }

  function isCallbackArgument(call: ts.CallExpression, index: number): boolean {
    const signature = checker.getResolvedSignature(call)
    if (signature === undefined) return false
    const parameter = checker.getParameterType(signature, index)
    if (parameter === undefined) return false
    const members = parameter.isUnionType() ? parameter.getTypes() : [parameter]
    return members.some((type) => checker.getSignaturesOfType(type, SignatureKind.Call).length > 0)
  }

  function isSqlTag(tag: ts.Expression): boolean {
    const unwrapped = unwrapExpression(tag)
    if (ts.isPropertyAccessExpression(unwrapped) && unwrapped.name.text === 'sql') {
      const mod = importedModule(unwrapped.expression)
      return mod === 'drizzle-orm' || mod === '@maple-dev/effect-orm/database'
    }
    if (ts.isIdentifier(unwrapped)) {
      const spec = importedSpec(unwrapped)
      return (spec?.module === 'drizzle-orm' || spec?.module === '@maple-dev/effect-orm/database') && spec.name === 'sql'
    }
    return false
  }

  function isPipeFunction(expr: ts.Expression): boolean {
    const spec = importedSpec(expr)
    return Boolean(spec && (spec.module === 'effect' || spec.module === 'effect/Function') && spec.name === 'pipe')
  }

  function layerCombinatorName(call: ts.CallExpression): string | undefined {
    if (ts.isPropertyAccessExpression(call.expression)) {
      if (importedModule(call.expression.expression) === 'effect/Layer') return call.expression.name.text
    } else if (ts.isIdentifier(call.expression)) {
      const spec = importedSpec(call.expression)
      if (spec?.module === 'effect/Layer' && spec.name !== undefined) return spec.name
    }
    return undefined
  }

  function implement(service: Graph.NodeIndex, factory: ts.Node) {
    let target: ts.Node = factory
    if (ts.isExpression(target)) {
      const unwrapped = unwrapExpression(target)
      // Unwrap `Service.of(impl)` / `Context.Service.of(impl)` so both inline object literals
      // and named `defaultApi` objects resolve to their actual implementation body.
      if (
        ts.isCallExpression(unwrapped) &&
        unwrapped.arguments.length === 1 &&
        ts.isPropertyAccessExpression(unwrapped.expression) &&
        unwrapped.expression.name.text === 'of'
      ) {
        target = unwrapExpression(unwrapped.arguments[0]!)
      } else {
        target = unwrapped
      }
    }
    let body: ts.Node = target
    if (
      ts.isIdentifier(target) ||
      ts.isShorthandPropertyAssignment(target) ||
      ts.isCallExpression(target)
    ) {
      const def = declaration(ts.isCallExpression(target) ? target.expression : target)
      if (def !== undefined && ts.isVariableDeclaration(def) && def.initializer !== undefined) {
        body = unwrapExpression(def.initializer)
      }
      if (def !== undefined && ts.isFunctionDeclaration(def) && def.body !== undefined) {
        body = def.body
      }
    }
    const providers = owners.get(body) ?? new Set<Graph.NodeIndex>()
    if (providers.has(service)) return
    providers.add(service)
    owners.set(body, providers)
    const start = site(body)
    const end = body.getSourceFile().getLineAndCharacterOfPosition(body.end).line + 1
    const lines = Math.max(1, end - start.line + 1)
    serviceAt(service).implementations.push({ ...start, lines })
  }

  function register(node: ts.ClassDeclaration | ts.VariableDeclaration, call: ts.CallExpression) {
    const callee = ts.isCallExpression(call.expression) ? call.expression.expression : call.expression
    const key = call.arguments[0]
    if (node.name === undefined || key === undefined || !isStaticString(key)) return
    if (ts.isPropertyAccessExpression(callee) && !['Reference', 'Service'].includes(callee.name.text)) return
    const name = node.name.getText()
    const def = declaration(callee)
    if (
      def === undefined ||
      !ts.isVariableDeclaration(def) ||
      !['Service', 'Reference'].includes(def.name.getText()) ||
      !/\/effect\/dist\/(?:Context|ServiceMap)\.d\.ts$/i.test(auditPath(def.getSourceFile().fileName))
    ) {
      return
    }
    const start = site(node)
    const service = Graph.addNode(graph, {
      ...start,
      id: `${start.file}#${name}`,
      name,
      key: key.text,
      implementations: [],
    })
    services.set(node, service)
    const options = call.arguments[1]
    if (options !== undefined && ts.isObjectLiteralExpression(options)) {
      const make = options.properties.find((p) => !ts.isSpreadAssignment(p) && p.name?.getText() === 'make')
      if (make !== undefined) implement(service, ts.isPropertyAssignment(make) ? make.initializer : make)
    }
    if (ts.isClassDeclaration(node)) {
      for (const member of node.members) {
        if (
          ts.isPropertyDeclaration(member) &&
          member.name.getText() === 'make' &&
          member.modifiers?.some(ts.isStaticKeyword) &&
          member.initializer !== undefined
        ) {
          implement(service, member.initializer)
        }
      }
    }
  }

  function read(node: ts.Node, ref: ts.Expression | undefined, via: string) {
    if (ref === undefined) return
    const target = unwrapExpression(ref)
    if (ts.isPropertyAccessExpression(target) && target.name.text === 'make') {
      reads.push({ node, ref: target.expression, via: 'make' })
    } else if (ts.isIdentifier(target) || ts.isPropertyAccessExpression(target)) {
      reads.push({ node, ref: target, via })
    }
  }

  function isTopLevelVariable(node: ts.Node): node is ts.VariableDeclaration {
    return Boolean(
      ts.isVariableDeclaration(node) &&
        ts.isVariableDeclarationList(node.parent) &&
        ts.isVariableStatement(node.parent.parent) &&
        ts.isSourceFile(node.parent.parent.parent),
    )
  }

  function isTopLevelHelperDeclaration(node: ts.Node): boolean {
    if (ts.isFunctionDeclaration(node) && ts.isSourceFile(node.parent)) return Boolean(node.body)
    if (isTopLevelVariable(node)) return Boolean(node.initializer)
    if (
      (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node)) &&
      ts.isObjectLiteralExpression(node.parent)
    ) {
      const outer = ancestorOf(node.parent, (n) => isTopLevelVariable(n))
      if (outer !== undefined && isTopLevelVariable(outer) && outer.initializer !== undefined) {
        return unwrapExpression(outer.initializer) === node.parent
      }
    }
    return false
  }

  function isFunctionValuedHelper(decl: ts.Node): boolean {
    if (ts.isFunctionDeclaration(decl) || ts.isMethodDeclaration(decl)) return true
    const init = ts.isVariableDeclaration(decl)
      ? decl.initializer
      : ts.isPropertyAssignment(decl)
        ? decl.initializer
        : undefined
    if (init === undefined) return false
    const expr = unwrapExpression(init)
    if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) return true
    if (ts.isCallExpression(expr)) {
      const inner = ts.isCallExpression(expr.expression) ? expr.expression.expression : expr.expression
      if (
        ts.isPropertyAccessExpression(inner) &&
        importedModule(inner.expression) === 'effect/Effect' &&
        (inner.name.text === 'fn' || inner.name.text === 'fnUntraced')
      ) {
        return true
      }
    }
    return false
  }

  function helperName(decl: ts.Node): string {
    if (ts.isFunctionDeclaration(decl)) return decl.name?.getText() ?? '<anonymous>'
    if (ts.isVariableDeclaration(decl)) return decl.name.getText()
    if (ts.isPropertyAssignment(decl) || ts.isMethodDeclaration(decl)) {
      const outer = ancestorOf(decl, isTopLevelVariable)
      const prefix = outer !== undefined && ts.isVariableDeclaration(outer) ? `${outer.name.getText()}.` : ''
      return `${prefix}${decl.name.getText()}`
    }
    return '<helper>'
  }

  function isTableFactoryCall(call: ts.CallExpression): boolean {
    if (!isStaticString(call.arguments[0])) return false
    const callee = call.expression
    if (ts.isIdentifier(callee)) {
      if (!DRIZZLE_TABLE_FACTORIES.has(callee.text)) return false
      const spec = importedSpec(callee)
      return spec === undefined || DRIZZLE_TABLE_MODULES.test(spec.module) || spec.module.includes('effect-orm')
    }
    if (ts.isPropertyAccessExpression(callee) && DRIZZLE_TABLE_FACTORIES.has(callee.name.text)) {
      return true
    }
    return false
  }

  for (const file of [...rootFiles].sort()) {
    const source = program.getSourceFile(file)
    if (source === undefined) continue
    prefetchCalls(source)
    const provideNames = new Set<string>()
    const pipeNames = new Set<string>()

    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement)) continue
      const bindings = statement.importClause?.namedBindings
      if (bindings === undefined || !ts.isNamedImports(bindings)) continue
      for (const spec of bindings.elements) {
        const name = (spec.propertyName ?? spec.name).text
        if (name === 'provide' || name === 'provideMerge') provideNames.add(spec.name.text)
        if (name === 'pipe') pipeNames.add(spec.name.text)
      }
    }

    walk(source, (node) => {
      // Discover Drizzle / ORM table declarations.
      if (isTopLevelVariable(node) && node.initializer !== undefined) {
        const init = unwrapExpression(node.initializer)
        if (ts.isCallExpression(init) && isTableFactoryCall(init) && isStaticString(init.arguments[0])) {
          const varName = node.name.getText()
          tableDecls.set(node, varName)
          sqlTables.set(init.arguments[0].text.toLowerCase(), varName)
        }
      }

      if (ts.isClassDeclaration(node)) {
        const heritage = node.heritageClauses?.[0]?.types[0]
        if (
          heritage !== undefined &&
          ts.isExpressionWithTypeArguments(heritage) &&
          ts.isCallExpression(heritage.expression)
        ) {
          register(node, heritage.expression)
        }
      }
      if (ts.isVariableDeclaration(node) && node.initializer !== undefined && ts.isCallExpression(node.initializer)) {
        register(node, node.initializer)
      }

      if (ts.isYieldExpression(node) && node.asteriskToken !== undefined) {
        read(node, node.expression, 'yield*')
        if (node.expression !== undefined) {
          const yielded = unwrapExpression(node.expression)
          if (ts.isIdentifier(yielded) || ts.isPropertyAccessExpression(yielded)) {
            const target = declaration(yielded)
            if (target !== undefined && isTopLevelHelperDeclaration(target)) {
              helperCalls.push({ call: node, target, site: site(node) })
            }
          }
        }
      }

      if (ts.isTaggedTemplateExpression(node) && isSqlTag(node.tag)) {
        rawSqlTemplates.push(node)
      }

      if (!ts.isCallExpression(node)) return
      if (ts.isIdentifier(node.expression) && provideNames.has(node.expression.text)) {
        layerProvisionRoots.push(node)
      }
      if (ts.isIdentifier(node.expression) && node.arguments.length >= 2) {
        const spec = importedSpec(node.expression)
        if (spec?.name === 'guard' && spec.module.startsWith('@popcomputer/web')) {
          layers.push(node)
        }
      }

      if (ts.isPropertyAccessExpression(node.expression)) {
        const { expression: receiver, name } = node.expression
        switch (name.text) {
          case 'provide':
          case 'provideMerge':
            layerProvisionRoots.push(node)
            break
          case 'insert':
          case 'update':
          case 'delete':
          case 'insertInto':
          case 'deleteFrom':
            if (node.arguments.length >= 1) ormMutations.push(node)
            break
          case 'effect':
          case 'succeed':
          case 'sync':
          case 'scoped':
            if (importedModule(receiver) === 'effect/Layer') layers.push(node)
            break
          case 'use':
          case 'useSync':
          case 'pipe':
            read(node, receiver, name.text)
            break
          case 'service':
          case 'serviceOption':
          case 'map':
          case 'flatMap':
          case 'andThen':
          case 'tap':
            if (importedModule(receiver) === 'effect/Effect') read(node, node.arguments[0], name.text)
            break
          case 'get':
          case 'getOption':
            if (importedModule(receiver) === 'effect/Context') read(node, node.arguments.at(-1), name.text)
            break
        }
      }

      if (ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression)) {
        const target = declaration(node.expression)
        if (target !== undefined && isTopLevelHelperDeclaration(target)) {
          helperCalls.push({ call: node, target, site: site(node) })
        }
      }

      const isCallbackCombinator =
        (ts.isPropertyAccessExpression(node.expression) && EFFECT_CALLBACK_METHODS.has(node.expression.name.text)) ||
        (ts.isIdentifier(node.expression) &&
          ((pipeNames.has(node.expression.text) && isPipeFunction(node.expression)) ||
            WEB_DB_COMBINATORS.has(node.expression.text)))

      if (isCallbackCombinator) {
        for (const [index, arg] of node.arguments.entries()) {
          const unwrapped = unwrapExpression(arg)
          if (!ts.isIdentifier(unwrapped) && !ts.isPropertyAccessExpression(unwrapped)) continue
          const target = declaration(unwrapped)
          if (target !== undefined && isTopLevelHelperDeclaration(target) && isFunctionValuedHelper(target)) {
            if (isCallbackArgument(node, index)) {
              helperCalls.push({ call: node, target, site: site(unwrapped) })
            }
          }
        }
      }
    })
  }

  for (const layer of layers) {
    const tag = layer.arguments[0]
    const factory =
      layer.arguments[1] ??
      (ts.isCallExpression(layer.parent) && layer.parent.expression === layer ? layer.parent.arguments[0] : undefined)
    if (tag === undefined || factory === undefined) continue
    if (ts.isPropertyAccessExpression(factory) && factory.name.text === 'make') continue
    const def = tag.kind === ts.SyntaxKind.ThisKeyword ? ancestorOf(layer, ts.isClassDeclaration) : declaration(tag)
    const owner = def !== undefined ? services.get(def) : undefined
    if (owner !== undefined) {
      // If `Layer.succeed(Svc, { ... })` sits directly inside a `fooFor = (env) => Layer.succeed(...)` factory,
      // attribute the enclosing layer builder function too when the implementation object references helper closures.
      implement(owner, factory)
    }
  }

  function ownersOf(node: ts.Node): Set<Graph.NodeIndex> | undefined {
    const body = ancestorOf(node, (ancestor) => owners.has(ancestor))
    return body !== undefined ? owners.get(body) : undefined
  }

  function isOwnedFactoryDeclaration(decl: ts.Node): boolean {
    if (services.has(decl)) return true
    if (ts.isVariableDeclaration(decl) && decl.initializer !== undefined && owners.has(decl.initializer)) return true
    if (ts.isFunctionDeclaration(decl) && decl.body !== undefined && owners.has(decl.body)) return true
    return false
  }

  function enclosingHelper(node: ts.Node): ts.Node | undefined {
    let topVar: ts.VariableDeclaration | undefined
    let propHelper: ts.PropertyAssignment | ts.MethodDeclaration | undefined
    for (let current = node; !ts.isSourceFile(current); current = current.parent) {
      if (ts.isFunctionDeclaration(current) && ts.isSourceFile(current.parent)) {
        return isOwnedFactoryDeclaration(current) ? undefined : current
      }
      if (
        (ts.isPropertyAssignment(current) || ts.isMethodDeclaration(current)) &&
        ts.isObjectLiteralExpression(current.parent)
      ) {
        propHelper = current
      }
      if (isTopLevelVariable(current)) {
        topVar = current
        break
      }
    }
    if (topVar === undefined || isOwnedFactoryDeclaration(topVar)) return undefined
    if (propHelper !== undefined && topVar.initializer !== undefined && unwrapExpression(topVar.initializer) === propHelper.parent) {
      return propHelper
    }
    return topVar
  }

  const helperCalledBy = new Map<
    ts.Node,
    Array<{ readonly callerService?: Graph.NodeIndex; readonly callerHelper?: ts.Node; readonly site: Site }>
  >()
  for (const { call, target, site: callSite } of helperCalls) {
    if (isOwnedFactoryDeclaration(target)) continue
    const callers = ownersOf(call)
    if (callers !== undefined) {
      const list = helperCalledBy.get(target) ?? []
      for (const owner of callers) list.push({ callerService: owner, site: callSite })
      helperCalledBy.set(target, list)
      continue
    }
    const callerHelper = enclosingHelper(call)
    if (callerHelper !== undefined && callerHelper !== target) {
      const list = helperCalledBy.get(target) ?? []
      list.push({ callerHelper, site: callSite })
      helperCalledBy.set(target, list)
    }
  }

  // Link service implementation object properties (e.g. `Service.of({ createThing, run: runThing })`
  // or `Layer.succeed(Service, defaultApi)`) to the top-level helper functions they expose.
  const walkedOwnerProps = new Set<ts.Node>()
  const linkServiceObjectHelpers = (root: ts.Node, serviceOwners: ReadonlySet<Graph.NodeIndex>) => {
    if (walkedOwnerProps.has(root)) return
    walkedOwnerProps.add(root)
    walk(root, (node) => {
      let ref: ts.Node | undefined
      if (ts.isShorthandPropertyAssignment(node)) {
        // Pass the ShorthandPropertyAssignment itself so `declaration()` uses
        // `checker.getShorthandAssignmentValueSymbol(node)` rather than the property symbol.
        ref = node
      } else if (ts.isPropertyAssignment(node)) {
        const init = unwrapExpression(node.initializer)
        if (ts.isIdentifier(init) || ts.isPropertyAccessExpression(init)) ref = init
      } else if (ts.isSpreadAssignment(node)) {
        const expr = unwrapExpression(node.expression)
        if (ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr)) {
          const def = declaration(expr)
          if (def !== undefined && ts.isVariableDeclaration(def) && def.initializer !== undefined) {
            linkServiceObjectHelpers(unwrapExpression(def.initializer), serviceOwners)
          }
        }
        return
      }
      if (ref === undefined) return
      const target = declaration(ref)
      if (target === undefined || !isTopLevelHelperDeclaration(target) || isOwnedFactoryDeclaration(target)) return
      const refSite = site(ref)
      const list = helperCalledBy.get(target) ?? []
      for (const owner of serviceOwners) list.push({ callerService: owner, site: refSite })
      helperCalledBy.set(target, list)
    })
  }
  for (const [body, serviceOwners] of owners) {
    linkServiceObjectHelpers(body, serviceOwners)
  }
  for (const list of helperCalledBy.values()) {
    list.sort((a, b) => a.site.file.localeCompare(b.site.file) || a.site.line - b.site.line)
  }

  const helperOwnersCache = new Map<ts.Node, Map<Graph.NodeIndex, Site[]>>()
  function resolveHelperOwners(helper: ts.Node): Map<Graph.NodeIndex, Site[]> {
    const cached = helperOwnersCache.get(helper)
    if (cached !== undefined) return cached
    const found = new Map<Graph.NodeIndex, Site[]>()
    const visitedDepth = new Map<ts.Node, number>([[helper, 0]])
    const queue: Array<{ readonly node: ts.Node; readonly depth: number; readonly chain: Site[] }> = [
      { node: helper, depth: 0, chain: [] },
    ]
    for (let i = 0; i < queue.length; i += 1) {
      const entry = queue[i]
      if (entry === undefined) continue
      const incoming = helperCalledBy.get(entry.node)
      if (incoming === undefined) continue
      for (const edge of incoming) {
        if (edge.callerService !== undefined) {
          if (!found.has(edge.callerService)) {
            found.set(edge.callerService, [edge.site, ...entry.chain])
          }
          continue
        }
        const nextDepth = entry.depth + 1
        if (edge.callerHelper !== undefined && nextDepth < MAX_HELPER_DEPTH) {
          const prev = visitedDepth.get(edge.callerHelper)
          if (prev !== undefined && prev <= nextDepth) continue
          visitedDepth.set(edge.callerHelper, nextDepth)
          queue.push({
            node: edge.callerHelper,
            depth: nextDepth,
            chain: [edge.site, ...entry.chain],
          })
        }
      }
    }
    helperOwnersCache.set(helper, found)
    return found
  }

  const rawMutations: RawMutation[] = []
  for (const call of ormMutations) {
    const tableArg = call.arguments[0]
    if (tableArg === undefined || !ts.isPropertyAccessExpression(call.expression)) continue
    const method = call.expression.name.text
    if (!ORM_WRITE_METHODS.has(method)) continue
    const def = declaration(unwrapExpression(tableArg))
    if (def === undefined) continue
    const tableName = tableDecls.get(def)
    if (tableName === undefined) continue
    rawMutations.push({
      node: call,
      ...site(call),
      offset: call.getStart(),
      table: tableName,
      operation: method,
      source: 'orm',
    })
  }

  for (const tagged of rawSqlTemplates) {
    const file = workspacePath(tagged.getSourceFile().fileName)
    for (const match of extractRawSqlWrites(tagged.template, sqlTables)) {
      rawMutations.push({
        node: tagged,
        file,
        line: match.line,
        offset: match.offset,
        table: match.table,
        operation: match.operation,
        source: 'raw-sql',
      })
    }
  }

  const seenWrites = new Set<string>()
  for (const mutation of rawMutations) {
    const baseWrite: Write = {
      file: mutation.file,
      line: mutation.line,
      offset: mutation.offset,
      table: mutation.table,
      operation: mutation.operation,
      source: mutation.source,
    }
    const callers = ownersOf(mutation.node)
    if (callers !== undefined) {
      for (const owner of callers) {
        const ownerId = serviceAt(owner).id
        const key = `${mutation.file}:${mutation.offset}#${mutation.operation}#${mutation.table}#${ownerId}`
        if (seenWrites.has(key)) continue
        seenWrites.add(key)
        writes.push({ ...baseWrite, owner: ownerId })
      }
      continue
    }
    const helper = enclosingHelper(mutation.node)
    if (helper !== undefined) {
      const attributed = resolveHelperOwners(helper)
      if (attributed.size > 0) {
        const name = helperName(helper)
        const sortedOwners = [...attributed.entries()].sort((a, b) =>
          serviceAt(a[0]).id.localeCompare(serviceAt(b[0]).id),
        )
        for (const [owner, callChain] of sortedOwners) {
          const ownerId = serviceAt(owner).id
          const key = `${mutation.file}:${mutation.offset}#${mutation.operation}#${mutation.table}#${ownerId}`
          if (seenWrites.has(key)) continue
          seenWrites.add(key)
          writes.push({ ...baseWrite, owner: ownerId, helper: name, callChain })
        }
        continue
      }
    }
    const key = `${mutation.file}:${mutation.offset}#${mutation.operation}#${mutation.table}#`
    if (seenWrites.has(key)) continue
    seenWrites.add(key)
    writes.push(baseWrite)
  }

  for (const { node, ref, via } of reads) {
    const def = declaration(ref)
    const target = def !== undefined ? services.get(def) : undefined
    if (target === undefined) continue
    const access: Access = { ...site(node), target: serviceAt(target).id, via }
    const callers = ownersOf(node)
    if (callers !== undefined) {
      for (const owner of callers) {
        if (owner !== target) Graph.addEdge(graph, owner, target, access)
      }
      continue
    }
    const helper = enclosingHelper(node)
    if (helper !== undefined) {
      const attributed = resolveHelperOwners(helper)
      let linked = false
      for (const owner of attributed.keys()) {
        if (owner !== target) {
          Graph.addEdge(graph, owner, target, access)
          linked = true
        }
      }
      if (linked) continue
    }
    consumers.push(access)
  }

  const keyCounts = new Map<string, Graph.NodeIndex | null>()
  for (const [index, service] of graph) {
    keyCounts.set(service.key, keyCounts.has(service.key) ? null : index)
  }
  const uniqueServiceByKey = new Map<string, Graph.NodeIndex>()
  for (const [key, index] of keyCounts) {
    if (index !== null) uniqueServiceByKey.set(key, index)
  }

  function resolveServiceFromType(type: Type | undefined): Graph.NodeIndex | undefined {
    if (type === undefined || type.isIntrinsicType() || type.isErrorType()) return undefined
    const symDecl = type.getSymbol()?.valueDeclaration?.resolve()
    if (symDecl !== undefined) {
      const found = services.get(symDecl)
      if (found !== undefined) return found
    }
    const aliasDecl = type.getAliasSymbol()?.valueDeclaration?.resolve()
    if (aliasDecl !== undefined) {
      const found = services.get(aliasDecl)
      if (found !== undefined) return found
    }
    if (type.isStringLiteralType()) return uniqueServiceByKey.get(type.value)
    const keyProp = checker.getPropertyOfType(type, 'key')
    if (keyProp !== undefined) {
      const keyType = checker.getTypeOfSymbol(keyProp)
      if (keyType?.isStringLiteralType()) return uniqueServiceByKey.get(keyType.value)
    }
    if (type.isTypeReference()) {
      const first = checker.getTypeArguments(type)[0]
      if (first?.isStringLiteralType()) return uniqueServiceByKey.get(first.value)
    }
    return undefined
  }

  function servicesInType(type: Type | undefined): Set<Graph.NodeIndex> {
    const result = new Set<Graph.NodeIndex>()
    if (type === undefined) return result
    const parts = type.isUnionType() ? type.getTypes() : [type]
    for (const part of parts) {
      const idx = resolveServiceFromType(part)
      if (idx !== undefined) result.add(idx)
    }
    return result
  }

  function layerTypeServices(expr: ts.Expression): {
    readonly rout: Set<Graph.NodeIndex>
    readonly rin: Set<Graph.NodeIndex>
  } {
    const type = checker.getTypeAtLocation(expr)
    if (type === undefined) return { rout: new Set(), rin: new Set() }
    const sym = type.getSymbol()
    const declFile = sym?.declarations?.[0]?.resolve()?.getSourceFile().fileName
    if (
      !type.isTypeReference() ||
      sym?.name !== 'Layer' ||
      declFile === undefined ||
      !/\/effect\/dist\/Layer\.d\.ts$/i.test(auditPath(declFile))
    ) {
      return { rout: new Set(), rin: new Set() }
    }
    const typeArgs = checker.getTypeArguments(type)
    return {
      rout: servicesInType(typeArgs[0]),
      rin: servicesInType(typeArgs[2]),
    }
  }

  function resolveSingleReturnExpr(
    fn: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction,
  ): ts.Expression | undefined {
    if (fn.body === undefined) return undefined
    if (!ts.isBlock(fn.body)) return fn.body
    let found: ts.Expression | undefined
    let multiple = false
    const search = (n: ts.Node) => {
      if (multiple) return
      if (
        n !== fn.body &&
        (ts.isFunctionDeclaration(n) ||
          ts.isFunctionExpression(n) ||
          ts.isArrowFunction(n) ||
          ts.isMethodDeclaration(n))
      ) {
        return
      }
      if (ts.isReturnStatement(n)) {
        if (found !== undefined || n.expression === undefined) multiple = true
        else found = n.expression
        return
      }
      n.forEachChild(search)
    }
    search(fn.body)
    return multiple ? undefined : found
  }

  const layerCache = new Map<ts.Node, Map<number, LayerDecomposition>>()
  let truncations = 0
  const seenProvisions = new Set<string>()

  function recordProvisionEdges(
    selfInfo: LayerDecomposition,
    thatInfo: LayerDecomposition,
    via: Provision['via'],
    callSite: Site,
  ) {
    for (const comp of selfInfo.components) {
      for (const req of comp.remainingReq) {
        if (comp.owner === req || !thatInfo.provided.has(req)) continue
        const source = serviceAt(comp.owner).id
        const target = serviceAt(req).id
        const key = `${source}#${target}#${via}#${callSite.file}:${callSite.line}`
        if (seenProvisions.has(key)) continue
        seenProvisions.add(key)
        provisions.push({ ...callSite, source, target, via })
      }
    }
  }

  function applyProvision(
    selfInfo: LayerDecomposition,
    thatInfo: LayerDecomposition,
    mergeProvided: boolean,
  ): LayerDecomposition {
    const provided = new Set(selfInfo.provided)
    if (mergeProvided) {
      for (const p of thatInfo.provided) provided.add(p)
    }
    const components: LayerComponent[] = selfInfo.components.map((c) => {
      const remainingReq = new Set<Graph.NodeIndex>()
      for (const req of c.remainingReq) {
        if (!thatInfo.provided.has(req)) remainingReq.add(req)
      }
      return { owner: c.owner, remainingReq }
    })
    for (const c of thatInfo.components) {
      components.push({ owner: c.owner, remainingReq: new Set(c.remainingReq) })
    }
    return { provided, components }
  }

  function returnedInput(
    body: ts.Node,
    input: ts.ParameterDeclaration,
    value: ts.Identifier,
  ): ts.Expression | undefined {
    let result: ts.Expression | undefined = value
    walk(body, (node) => {
      if (result === undefined || !ts.isBinaryExpression(node) || !ts.isAssignmentOperator(node.operatorToken.kind)) {
        return
      }
      const target = unwrapExpression(node.left)
      if (!ts.isIdentifier(target) || declaration(target) !== input) return
      const rhs = unwrapExpression(node.right)
      const plainAssignment = node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      if (plainAssignment && ts.isIdentifier(rhs) && declaration(rhs) === input) return
      result =
        plainAssignment &&
        ts.isExpressionStatement(node.parent) &&
        node.parent.parent === body &&
        node.end <= value.getStart()
          ? rhs
          : undefined
    })
    return result
  }

  function fallbackLayerType(node: ts.Expression): LayerDecomposition {
    const { rout, rin } = layerTypeServices(node)
    if (rout.size === 1) {
      const owner = [...rout][0]!
      rin.delete(owner)
      return { provided: rout, components: [{ owner, remainingReq: rin }] }
    }
    return { provided: rout, components: [] }
  }

  function applyPipeStage(
    acc: LayerDecomposition,
    stageExpr: ts.Expression,
    depth: number,
    visiting: Set<ts.Node>,
    recordAt: boolean,
  ): LayerDecomposition {
    const stage = unwrapExpression(stageExpr)
    const nextDepth = depth + 1
    if (ts.isCallExpression(stage)) {
      const comb = layerCombinatorName(stage)
      if ((comb === 'provide' || comb === 'provideMerge') && stage.arguments.length === 1 && stage.arguments[0] !== undefined) {
        const thatInfo = decomposeLayer(stage.arguments[0], nextDepth, visiting)
        const via: Provision['via'] = comb === 'provideMerge' ? 'Layer.provideMerge' : 'Layer.provide'
        if (recordAt) recordProvisionEdges(acc, thatInfo, via, site(stage))
        return applyProvision(acc, thatInfo, comb === 'provideMerge')
      }
      if (comb === 'merge' && stage.arguments.length === 1 && stage.arguments[0] !== undefined) {
        return mergeDecompositions([acc, decomposeLayer(stage.arguments[0], nextDepth, visiting)])
      }
      if (
        comb !== undefined &&
        ['fresh', 'memoize', 'orDie', 'catch', 'catchAll', 'catchCause', 'tap', 'tapError', 'annotateLogs', 'withSpan'].includes(comb)
      ) {
        return acc
      }
    } else if (
      ts.isPropertyAccessExpression(stage) &&
      importedModule(stage.expression) === 'effect/Layer' &&
      ['fresh', 'orDie', 'memoize'].includes(stage.name.text)
    ) {
      return acc
    }
    if (ts.isArrowFunction(stage) || ts.isFunctionExpression(stage)) {
      const returned = resolveSingleReturnExpr(stage)
      if (returned !== undefined) {
        const value = unwrapExpression(returned)
        const input = stage.parameters[0]
        if (input !== undefined && ts.isIdentifier(value) && declaration(value) === input) {
          const resolved = returnedInput(stage.body, input, value)
          if (resolved === value) return acc
          if (resolved === undefined) return { provided: new Set(), components: [] }
          return decomposeLayer(resolved, nextDepth, visiting)
        }
        return decomposeLayer(value, nextDepth, visiting)
      }
    }
    return { provided: new Set(), components: [] }
  }

  function decomposeLayer(
    expr: ts.Expression,
    depth = 0,
    visiting = new Set<ts.Node>(),
  ): LayerDecomposition {
    const node = unwrapExpression(expr)
    if (depth > MAX_LAYER_DEPTH || visiting.has(node)) {
      truncations += 1
      const { rout } = layerTypeServices(node)
      return { provided: rout, components: [] }
    }
    const cached = layerCache.get(node)?.get(depth)
    if (cached !== undefined) return cloneDecomposition(cached)

    const before = truncations
    visiting.add(node)
    const nextDepth = depth + 1
    let result: LayerDecomposition
    try {
      if (ts.isArrayLiteralExpression(node)) {
        const items: LayerDecomposition[] = []
        for (const el of node.elements) {
          if (ts.isSpreadElement(el)) items.push(decomposeLayer(el.expression, nextDepth, visiting))
          else if (!ts.isOmittedExpression(el)) items.push(decomposeLayer(el, nextDepth, visiting))
        }
        result = mergeDecompositions(items)
      } else if (ts.isCallExpression(node)) {
        const comb = layerCombinatorName(node)
        if (
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'pipe' &&
          node.arguments.length > 0
        ) {
          let acc = decomposeLayer(node.expression.expression, nextDepth, visiting)
          for (const stage of node.arguments) acc = applyPipeStage(acc, stage, nextDepth, visiting, false)
          result = acc
        } else if (isPipeFunction(node.expression) && node.arguments.length > 0) {
          const [first, ...stages] = node.arguments
          let acc: LayerDecomposition =
            first !== undefined ? decomposeLayer(first, nextDepth, visiting) : { provided: new Set(), components: [] }
          for (const stage of stages) acc = applyPipeStage(acc, stage, nextDepth, visiting, false)
          result = acc
        } else if (comb === 'mergeAll' || (comb === 'merge' && node.arguments.length === 2)) {
          result = mergeDecompositions(node.arguments.map((arg) => decomposeLayer(arg, nextDepth, visiting)))
        } else if (
          (comb === 'provide' || comb === 'provideMerge') &&
          node.arguments.length === 2 &&
          node.arguments[0] !== undefined &&
          node.arguments[1] !== undefined
        ) {
          const selfInfo = decomposeLayer(node.arguments[0], nextDepth, visiting)
          const thatInfo = decomposeLayer(node.arguments[1], nextDepth, visiting)
          result = applyProvision(selfInfo, thatInfo, comb === 'provideMerge')
        } else if (ts.isCallExpression(node.expression) && node.arguments.length === 1 && node.arguments[0] !== undefined) {
          const innerComb = layerCombinatorName(node.expression)
          if (
            (innerComb === 'provide' || innerComb === 'provideMerge') &&
            node.expression.arguments.length === 1 &&
            node.expression.arguments[0] !== undefined
          ) {
            const selfInfo = decomposeLayer(node.arguments[0], nextDepth, visiting)
            const thatInfo = decomposeLayer(node.expression.arguments[0], nextDepth, visiting)
            result = applyProvision(selfInfo, thatInfo, innerComb === 'provideMerge')
          } else if (
            innerComb === 'merge' &&
            node.expression.arguments.length === 1 &&
            node.expression.arguments[0] !== undefined
          ) {
            result = mergeDecompositions([
              decomposeLayer(node.arguments[0], nextDepth, visiting),
              decomposeLayer(node.expression.arguments[0], nextDepth, visiting),
            ])
          } else {
            result = fallbackLayerType(node)
          }
        } else if (comb === 'effect' || comb === 'succeed' || comb === 'sync' || comb === 'scoped') {
          const { rout, rin } = layerTypeServices(node)
          if (rout.size === 0 && node.arguments[0] !== undefined) {
            const tag = node.arguments[0]
            const def = tag.kind === ts.SyntaxKind.ThisKeyword ? ancestorOf(node, ts.isClassDeclaration) : declaration(tag)
            const owner = def !== undefined ? services.get(def) : undefined
            if (owner !== undefined) rout.add(owner)
          }
          if (rout.size === 1) {
            const owner = [...rout][0]!
            rin.delete(owner)
            result = { provided: rout, components: [{ owner, remainingReq: rin }] }
          } else {
            result = { provided: rout, components: [] }
          }
        } else if (
          comb !== undefined &&
          ['fresh', 'memoize', 'orDie', 'tap', 'tapError', 'catch', 'catchAll', 'catchCause'].includes(comb) &&
          node.arguments[0] !== undefined
        ) {
          result = decomposeLayer(node.arguments[0], nextDepth, visiting)
        } else if (ts.isIdentifier(node.expression) || ts.isPropertyAccessExpression(node.expression)) {
          const def = declaration(node.expression)
          let returned: ts.Expression | undefined
          if (def !== undefined && ts.isFunctionDeclaration(def)) returned = resolveSingleReturnExpr(def)
          else if (def !== undefined && ts.isVariableDeclaration(def) && def.initializer !== undefined) {
            const init = unwrapExpression(def.initializer)
            if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) returned = resolveSingleReturnExpr(init)
          }
          result = returned !== undefined ? decomposeLayer(returned, nextDepth, visiting) : fallbackLayerType(node)
        } else {
          result = fallbackLayerType(node)
        }
      } else if (
        ts.isPropertyAccessExpression(node) &&
        importedModule(node.expression) === 'effect/Layer' &&
        node.name.text === 'empty'
      ) {
        result = { provided: new Set(), components: [] }
      } else if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
        const def = declaration(node)
        const init =
          def !== undefined && (ts.isVariableDeclaration(def) || ts.isPropertyDeclaration(def))
            ? def.initializer
            : undefined
        result = init !== undefined ? decomposeLayer(init, nextDepth, visiting) : fallbackLayerType(node)
      } else if (ts.isConditionalExpression(node)) {
        const { rout } = layerTypeServices(node)
        result = { provided: rout, components: [] }
      } else {
        result = fallbackLayerType(node)
      }
    } finally {
      visiting.delete(node)
    }

    if (before === truncations) {
      const levels = layerCache.get(node) ?? new Map<number, LayerDecomposition>()
      levels.set(depth, cloneDecomposition(result))
      layerCache.set(node, levels)
    }
    return result
  }

  const processedPipes = new Set<ts.CallExpression>()
  for (const call of layerProvisionRoots) {
    const comb = layerCombinatorName(call)
    if (comb !== 'provide' && comb !== 'provideMerge') continue
    const via: Provision['via'] = comb === 'provideMerge' ? 'Layer.provideMerge' : 'Layer.provide'

    if (call.arguments.length === 2 && call.arguments[0] !== undefined && call.arguments[1] !== undefined) {
      const selfInfo = decomposeLayer(call.arguments[0])
      const thatInfo = decomposeLayer(call.arguments[1])
      recordProvisionEdges(selfInfo, thatInfo, via, site(call))
      continue
    }
    if (call.arguments.length !== 1 || call.arguments[0] === undefined) continue

    if (ts.isCallExpression(call.parent) && call.parent.expression === call && call.parent.arguments[0] !== undefined) {
      const selfInfo = decomposeLayer(call.parent.arguments[0])
      const thatInfo = decomposeLayer(call.arguments[0])
      recordProvisionEdges(selfInfo, thatInfo, via, site(call))
      continue
    }

    if (ts.isCallExpression(call.parent) && !processedPipes.has(call.parent)) {
      const pipeCall = call.parent
      const isMethodPipe =
        ts.isPropertyAccessExpression(pipeCall.expression) && pipeCall.expression.name.text === 'pipe'
      const isFnPipe = isPipeFunction(pipeCall.expression)
      if (isMethodPipe || isFnPipe) {
        processedPipes.add(pipeCall)
        const base = isMethodPipe ? pipeCall.expression.expression : pipeCall.arguments[0]
        const stages = isMethodPipe ? pipeCall.arguments : pipeCall.arguments.slice(1)
        if (base !== undefined) {
          let acc = decomposeLayer(base)
          for (const stage of stages) acc = applyPipeStage(acc, stage, 0, new Set(), true)
        }
      }
    }
  }

  return {
    files: rootFiles.length,
    graph: Graph.endMutation(graph),
    consumers,
    writes,
    provisions,
    sourceFiles: rootFiles.map(workspacePath),
  }
}

export type Audit = ReturnType<typeof scanProject>

export class CompilerError extends Schema.TaggedError<CompilerError>()('CompilerError', {
  message: Schema.String,
}) {}

function compilerCall<A>(operation: string, run: () => A) {
  return Effect.try({
    try: run,
    catch: (error) =>
      new CompilerError({
        message: `TypeScript compiler failed to ${operation}: ${error instanceof Error ? error.message : String(error)}`,
      }),
  })
}

/**
 * Scan a TypeScript project configured by `tsconfig` and return the Effect service graph,
 * consumers, layer provisions, and attributed DB writes.
 */
export const scanEffectWorkspace = (tsconfig: string, cwd = process.cwd()) => {
  const configPath = resolve(cwd, tsconfig)
  return Effect.acquireUseRelease(
    compilerCall('start', () => new API()),
    (api) =>
      compilerCall(`scan ${tsconfig}`, () => {
        const snapshot = api.updateSnapshot({ openProjects: [configPath] })
        const project = snapshot.getProject(configPath)
        if (project === undefined) throw new Error(`Could not load project ${tsconfig}`)
        return scanProject(project, cwd)
      }),
    (api) => Effect.sync(() => api.close()),
  )
}

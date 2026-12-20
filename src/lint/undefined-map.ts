/**
 * `no-manual-undefined-map`: an `undefined` check that maps an optional value by hand.
 *
 *   ...(x === undefined ? undefined : { k: x })
 *   ...(x !== undefined && { k: x })
 *     ->  ...Option.match(Option.fromUndefinedOr(x), { onNone: () => undefined, onSome: (x) => ({ k: x }) })
 *   x === undefined ? undefined : f(x)
 *     ->  Option.getOrUndefined(Option.map(Option.fromUndefinedOr(x), f))
 *
 * Reports only what it can safely rewrite. Autofixable with `oxlint --fix`.
 * Exported as a factory so a host repo can grant per-file allowances while converting old code.
 */

import type { AstNode, Comment, LintRule, RuleContext, ScopeVariable } from './ast.js'

type AnyNode = Record<string, unknown> & { readonly type: string; readonly parent?: AnyNode | null }

const asAny = (node: unknown): AnyNode => node as AnyNode
const isNode = (value: unknown): value is AnyNode =>
  typeof value === 'object' && value !== null && 'type' in value && typeof (value as { type: unknown }).type === 'string'

const FUNCTIONS = new Set(['FunctionExpression', 'FunctionDeclaration', 'ArrowFunctionExpression'])
const DEFERS = new Set([...FUNCTIONS, 'PropertyDefinition', 'AccessorProperty', 'StaticBlock'])
const TRANSPARENT = new Set(['ParenthesizedExpression', 'ChainExpression', 'TSNonNullExpression'])
const WRAPPERS = new Set([
  ...TRANSPARENT,
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
])
const TYPE_KEYS = new Set(['typeAnnotation', 'typeArguments', 'typeParameters', 'returnType'])
const KEYED = new Set(['Property', 'MethodDefinition', 'PropertyDefinition', 'AccessorProperty'])
const PATTERNS = new Set(['ArrayPattern', 'RestElement', 'AssignmentPattern'])
const LOOPS = new Set(['ForOfStatement', 'ForInStatement'])
const RESERVED = new Set(
  'arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof undefined var void while with yield'.split(
    ' ',
  ),
)

const unparen = (node: AnyNode): AnyNode =>
  node.type === 'ParenthesizedExpression' && isNode(node.expression) ? unparen(node.expression) : node

const bare = (node: AnyNode): AnyNode =>
  TRANSPARENT.has(node.type) && isNode(node.expression) ? bare(node.expression) : node

const rangeOf = (node: AnyNode | Comment): readonly [number, number] => {
  if ('range' in node && Array.isArray(node.range) && node.range.length === 2) {
    return [Number(node.range[0]), Number(node.range[1])]
  }
  const anyNode = node as { start?: number; end?: number }
  return [anyNode.start ?? 0, anyNode.end ?? 0]
}

const absenceOf = (node: AnyNode): 'undefined' | 'null' | undefined => {
  const inner = unparen(node)
  if (inner.type === 'Identifier' && inner.name === 'undefined') return 'undefined'
  if (inner.type === 'Literal' && inner.raw === 'null') return 'null'
  return undefined
}

const isReferenceChain = (node: AnyNode): boolean => {
  const inner = bare(node)
  if (inner.type === 'Identifier') return inner.name !== 'undefined'
  if (inner.type !== 'MemberExpression' || !isNode(inner.object)) return false
  const object = bare(inner.object)
  if (object.type !== 'ThisExpression' && !isReferenceChain(object)) return false
  return inner.computed !== true || (isNode(inner.property) && unparen(inner.property).type === 'Literal')
}

const sameReference = (left: AnyNode, right: AnyNode): boolean => {
  const a = bare(left)
  const b = bare(right)
  if (a.type !== b.type) return false
  if (a.type === 'Identifier' || a.type === 'PrivateIdentifier') return a.name === b.name
  if (a.type === 'ThisExpression') return true
  if (a.type === 'Literal') return a.value === b.value
  if (a.type !== 'MemberExpression') return false
  return (
    a.computed === b.computed &&
    isNode(a.object) &&
    isNode(b.object) &&
    isNode(a.property) &&
    isNode(b.property) &&
    sameReference(a.object, b.object) &&
    sameReference(a.property, b.property)
  )
}

interface PresenceTest {
  readonly subject: AnyNode
  readonly absent: 'undefined' | 'null' | 'nullish'
  readonly presentWhenTrue: boolean
}

const presenceTest = (test: AnyNode): PresenceTest | undefined => {
  const node = unparen(test)
  if (node.type !== 'BinaryExpression') return undefined
  const operator = node.operator
  if (operator !== '===' && operator !== '!==' && operator !== '==' && operator !== '!=') return undefined
  if (!isNode(node.left) || !isNode(node.right)) return undefined
  const rightAbsence = absenceOf(node.right)
  const marker = rightAbsence ?? absenceOf(node.left)
  if (marker === undefined) return undefined
  const subject = unparen(rightAbsence === undefined ? node.right : node.left)
  if (!isReferenceChain(subject)) return undefined
  return {
    subject,
    absent: operator.length === 2 ? 'nullish' : marker,
    presentWhenTrue: operator.startsWith('!'),
  }
}

const rootName = (node: AnyNode): string | undefined => {
  const inner = bare(node)
  if (inner.type === 'Identifier' && typeof inner.name === 'string') return inner.name
  if (inner.type === 'ThisExpression') return 'this'
  return inner.type === 'MemberExpression' && isNode(inner.object) ? rootName(inner.object) : undefined
}

const childrenOf = (node: AnyNode): Array<{ readonly child: AnyNode; readonly binding: boolean; readonly type: boolean }> => {
  const skipKey = KEYED.has(node.type) && node.computed !== true
  const out: Array<{ readonly child: AnyNode; readonly binding: boolean; readonly type: boolean }> = []
  for (const key of Object.keys(node)) {
    if (key === 'parent') continue
    if (key === 'property' && node.type === 'MemberExpression' && node.computed !== true) continue
    if (key === 'key' && (skipKey || node.shorthand === true)) continue
    const value = node[key]
    const binding =
      key === 'params' ||
      (key === 'id' && node.type === 'VariableDeclarator') ||
      (key === 'param' && node.type === 'CatchClause')
    for (const child of Array.isArray(value) ? value : [value]) {
      if (isNode(child)) out.push({ child, binding, type: TYPE_KEYS.has(key) })
    }
  }
  return out
}

interface Analysis {
  readonly occurrences: AnyNode[]
  readonly names: Set<string>
  readonly bound: Set<string>
  suspends: boolean
  deferred: boolean
  evals: boolean
}

const analyse = (body: AnyNode, subject: AnyNode): Analysis => {
  const result: Analysis = {
    occurrences: [],
    names: new Set(),
    bound: new Set(),
    suspends: false,
    deferred: false,
    evals: false,
  }
  const visit = (node: AnyNode, state: { readonly nested: boolean; readonly binding: boolean; readonly type: boolean }) => {
    if (state.type || node.type === 'JSXIdentifier') {
      if ((node.type === 'Identifier' || node.type === 'JSXIdentifier') && typeof node.name === 'string') {
        result.names.add(node.name)
      }
    } else if (state.binding && node.type === 'Identifier' && typeof node.name === 'string') {
      result.names.add(node.name)
      result.bound.add(node.name)
      return
    } else {
      if ((node.type === 'AwaitExpression' || node.type === 'YieldExpression') && !state.nested) {
        result.suspends = true
      }
      if (node.type === 'CallExpression' && isNode(node.callee)) {
        const callee = bare(node.callee)
        if (callee.type === 'Identifier' && callee.name === 'eval') result.evals = true
      }
      if (sameReference(node, subject)) {
        result.occurrences.push(node)
        if (state.nested) result.deferred = true
        return
      }
      if (node.type === 'Identifier' && typeof node.name === 'string') {
        result.names.add(node.name)
        return
      }
      if (node.type === 'ThisExpression') {
        result.names.add('this')
        return
      }
    }
    const defers = (child: AnyNode) => DEFERS.has(node.type) && !(child === node.key && !FUNCTIONS.has(node.type))
    for (const { child, binding, type } of childrenOf(node)) {
      visit(child, {
        nested: state.nested || defers(child),
        binding: state.binding || binding,
        type: state.type || type,
      })
    }
  }
  visit(body, { nested: false, binding: false, type: false })
  return result
}

const MESSAGE =
  '`{{subject}}` is mapped by hand behind an `undefined` check. Use `Option` from `effect`: in an object spread, `...Option.match(Option.fromUndefinedOr(value), { onNone: () => undefined, onSome: (value) => ({ key: value }) })` leaves the key out when the value is absent; anywhere else, `Option.getOrUndefined(Option.map(Option.fromUndefinedOr(value), f))`. {{how}} A value that starts as an `Option` stays one: pass `Option.Option<T>` through instead of unwrapping and re-wrapping. Do not swap in a truthiness check (`value && { ... }`), which also drops `""` and `0`.'

const FIXED = '`oxlint --fix` rewrites it.'
const byHand = (reason: string) => `Rewrite this one by hand: ${reason}, so \`oxlint --fix\` leaves it.`
const OVER_ALLOWANCE =
  ' This file may keep {{allowed}} of these while existing code is converted and now has {{count}}: fix the ones you added, or more.'
const STALE_ALLOWANCE =
  'This file is listed with {{allowed}} hand-written `undefined` maps and now has {{count}}. Lower its allowance to match, so the ones removed cannot come back.{{hint}}'

const isObjectSpreadArgument = (node: AnyNode): boolean => {
  const parent = node.parent?.type === 'ParenthesizedExpression' ? node.parent.parent : node.parent
  return parent?.type === 'SpreadElement' && parent.parent?.type === 'ObjectExpression'
}

const candidateOf = (node: AnyNode): (PresenceTest & { readonly body: AnyNode }) | undefined => {
  if (node.type === 'ConditionalExpression' && isNode(node.test) && isNode(node.consequent) && isNode(node.alternate)) {
    const presence = presenceTest(node.test)
    if (presence === undefined) return undefined
    const [present, absent] = presence.presentWhenTrue ? [node.consequent, node.alternate] : [node.alternate, node.consequent]
    return absenceOf(absent) === 'undefined' ? { ...presence, body: unparen(present) } : undefined
  }
  if (node.operator !== '&&' || !isObjectSpreadArgument(node) || !isNode(node.left) || !isNode(node.right)) return undefined
  const presence = presenceTest(node.left)
  return presence?.presentWhenTrue === true ? { ...presence, body: unparen(node.right) } : undefined
}

const lastName = (subject: AnyNode): string => {
  const inner = bare(subject)
  if (inner.type === 'Identifier' && typeof inner.name === 'string') return inner.name
  const property = inner.property as AnyNode | undefined
  const usable =
    inner.computed !== true &&
    property?.type === 'Identifier' &&
    typeof property.name === 'string' &&
    !RESERVED.has(property.name)
  return usable ? String(property.name) : 'value'
}

const parameterName = (subject: AnyNode, taken: ReadonlySet<string>): string | undefined => {
  const base = lastName(subject)
  if (bare(subject).type === 'Identifier') return base
  return [base, 'value', 'defined', `${base}Value`].find((name) => !taken.has(name))
}

const needsTheOriginal = (node: AnyNode, body: AnyNode, isIdentifier: boolean): boolean => {
  let child = node
  while (child !== body && child.parent && WRAPPERS.has(child.parent.type)) {
    child = child.parent
    const typeAnnotation = child.typeAnnotation as AnyNode | undefined
    const typeName = typeAnnotation?.typeName as AnyNode | undefined
    if (child.type === 'TSAsExpression' && typeName?.name === 'const') return true
  }
  if (child === body) return false
  const owner = child.parent
  if (owner === null || owner === undefined) return false
  if (owner.type === 'AssignmentExpression' || LOOPS.has(owner.type)) return owner.left === child
  if (owner.type === 'UpdateExpression' || PATTERNS.has(owner.type)) return true
  if (owner.type === 'UnaryExpression') return owner.operator === 'delete'
  if (owner.type === 'Property' && owner.parent?.type === 'ObjectPattern') return true
  if (isIdentifier) return false
  return (
    (owner.type === 'CallExpression' && owner.callee === child) ||
    (owner.type === 'TaggedTemplateExpression' && owner.tag === child)
  )
}

const declaredAt = (source: RuleContext['sourceCode'], node: AnyNode, name: string): ScopeVariable | undefined => {
  for (let scope = source.getScope?.(node as unknown as AstNode) ?? null; scope !== null; scope = scope.upper) {
    const variable = scope.variables.find((candidate) => candidate.name === name)
    if (variable !== undefined) return variable.defs.length > 0 ? variable : undefined
  }
  return undefined
}

const neverReassigned = (source: RuleContext['sourceCode'], node: AnyNode, name: string): boolean => {
  const variable = declaredAt(source, node, name)
  if (variable === undefined) return false
  return (
    variable.defs.every((definition) => {
      const parentKind = (definition.parent as { kind?: string } | null | undefined)?.kind
      return definition.type !== 'ImportBinding' && parentKind !== 'var'
    }) && variable.references.every((reference) => !reference.isWrite() || reference.init === true)
  )
}

interface RewritePlan {
  readonly subject: AnyNode
  readonly body: AnyNode
  readonly param: string
  readonly occurrences: ReadonlyArray<AnyNode>
}

const rewriteOf = (node: AnyNode, source: RuleContext['sourceCode']): RewritePlan | undefined => {
  const candidate = candidateOf(node)
  if (candidate === undefined || candidate.absent !== 'undefined') return undefined
  const { subject, body } = candidate
  if (declaredAt(source, node, 'undefined') !== undefined) return undefined
  const found = analyse(body, subject)
  if (found.evals) return undefined
  if (found.occurrences.length === 0 || found.suspends || sameReference(body, subject)) return undefined
  const root = rootName(subject)
  const isIdentifier = bare(subject).type === 'Identifier'
  if (root === undefined || found.bound.has(root) || (!isIdentifier && found.names.has(root))) return undefined
  if (found.deferred && !isIdentifier) return undefined
  if (isIdentifier && !neverReassigned(source, node, root)) return undefined
  if (found.occurrences.some((occurrence) => needsTheOriginal(occurrence, body, isIdentifier))) return undefined
  const param = parameterName(subject, found.names)
  if (param === undefined) return undefined
  return { subject, body, param, occurrences: found.occurrences }
}

const EFFECT_MODULE = 'effect'
const IMPORTED = 'Option'
const PLAIN_GLOBALS = new Set(['Math', 'Number', 'String', 'Boolean', 'JSON', 'Object', 'Array', 'Date'])
const MODULE_SYNTAX = new Set([
  'ImportDeclaration',
  'ExportNamedDeclaration',
  'ExportDefaultDeclaration',
  'ExportAllDeclaration',
])
const FILE_START = { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } }
const FUNCTION_METHODS = new Set(['bind', 'call', 'apply'])
const HOISTED = new Set(['ImportBinding', 'FunctionName', 'Parameter'])
const MENTIONS_IMPORTED = new RegExp(`(?<![.\\w$])${IMPORTED}\\b(?!\\s*\\.)`)
const PRAGMA = /^[/*!\s]*(?:@ts-(?:no)?check|<reference)|@jsx|@(?:jest|vitest)-environment/
const TARGETS_NEXT_LINE = /@ts-(?:expect-error|ignore)|-disable-next-line/

const isEffectBinding = (declaration: AnyNode, specifier: AnyNode): boolean => {
  if (declaration.importKind === 'type' || specifier.importKind === 'type') return false
  const sourceValue = (declaration.source as AnyNode | undefined)?.value
  if (specifier.type === 'ImportNamespaceSpecifier') return sourceValue === `${EFFECT_MODULE}/${IMPORTED}`
  return (
    specifier.type === 'ImportSpecifier' &&
    sourceValue === EFFECT_MODULE &&
    (specifier.imported as AnyNode | undefined)?.name === IMPORTED
  )
}

const importEdit = (
  program: AnyNode,
  text: string,
  comments: ReadonlyArray<Comment>,
): 'present' | 'conflict' | { readonly at: number; readonly text: string } => {
  const body = (program.body as ReadonlyArray<AnyNode> | undefined) ?? []
  const imports = body.filter((statement) => statement.type === 'ImportDeclaration')
  const bodyStart = body.length > 0 ? rangeOf(body[0]!)[0] : text.length
  const bindings = imports.flatMap((declaration) =>
    ((declaration.specifiers as ReadonlyArray<AnyNode> | undefined) ?? [])
      .filter((specifier) => (specifier.local as AnyNode | undefined)?.name === IMPORTED)
      .map((specifier) => isEffectBinding(declaration, specifier)),
  )
  if (bindings.length > 0) return bindings.every(Boolean) ? 'present' : 'conflict'

  const pieces: string[] = []
  let at = 0
  for (const [start, end] of comments.map(rangeOf).sort((a, b) => a[0] - b[0])) {
    pieces.push(text.slice(at, start), ' '.repeat(Math.max(0, end - start)))
    at = end
  }
  const code = pieces.join('') + text.slice(at)
  if (MENTIONS_IMPORTED.test(code)) return 'conflict'

  const named = imports.find(
    (node) =>
      (node.source as AnyNode | undefined)?.value === EFFECT_MODULE &&
      node.importKind !== 'type' &&
      ((node.specifiers as ReadonlyArray<AnyNode> | undefined)?.length ?? 0) > 0 &&
      ((node.specifiers as ReadonlyArray<AnyNode> | undefined) ?? []).every((s) => s.type === 'ImportSpecifier'),
  )
  if (named !== undefined) {
    const specs = named.specifiers as ReadonlyArray<AnyNode>
    return { at: rangeOf(specs.at(-1)!)[1], text: `, ${IMPORTED}` }
  }

  const line = `import { ${IMPORTED} } from '${EFFECT_MODULE}'`
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const endOfLine = (offset: number) => (text.includes('\n', offset) ? text.indexOf('\n', offset) : text.length)
  const pragmas = comments.filter((comment) => rangeOf(comment)[0] < bodyStart && PRAGMA.test(comment.value))
  const last =
    imports.at(-1) ??
    [...body].reverse().find((statement) => typeof statement.directive === 'string') ??
    pragmas.at(-1)
  if (last !== undefined) {
    const end = rangeOf(last)[1]
    const rest = text.slice(end, endOfLine(end)).trimEnd()
    if (TARGETS_NEXT_LINE.test(rest)) return 'conflict'
    return /^\s*(?:\/\/.*)?$/.test(rest)
      ? { at: end + rest.length, text: `${eol}${line}` }
      : { at: end, text: `${eol}${line}${eol}` }
  }
  const afterHashbang = text.startsWith('#!') ? text.indexOf('\n') + 1 : 0
  return { at: afterHashbang, text: `${line}${eol}` }
}

const editsOf = ({ param, occurrences }: RewritePlan): Array<readonly [number, number]> =>
  occurrences.map((node) => {
    const owner = node.parent
    const collapses =
      owner?.type === 'Property' &&
      owner.value === node &&
      owner.computed !== true &&
      owner.shorthand !== true &&
      (owner.key as AnyNode | undefined)?.type === 'Identifier' &&
      (owner.key as AnyNode).name === param &&
      param !== '__proto__'
    return rangeOf(collapses && owner !== null && owner !== undefined ? owner : node)
  })

const readableAt = (source: RuleContext['sourceCode'], node: AnyNode, name: string): boolean => {
  const variable = declaredAt(source, node, name)
  if (variable === undefined) return true
  if (variable.defs.every((definition) => HOISTED.has(definition.type))) return true
  const [start] = rangeOf(node)
  if (variable.defs.some((definition) => rangeOf(asAny(definition.node))[1] > start)) return false
  const inCase = (definition: ScopeVariable['defs'][number]) => {
    const decl = asAny(definition.node)
    return decl.parent?.type === 'SwitchCase' || decl.parent?.parent?.type === 'SwitchCase'
  }
  if (variable.defs.some(inCase)) return false
  for (let parent = node.parent; parent !== null && parent !== undefined; parent = parent.parent) {
    if (parent.type === 'FunctionDeclaration') return false
  }
  return true
}

const isEffectModule = (variable: ScopeVariable): boolean =>
  variable.defs.every((definition) => {
    const defNode = asAny(definition.node)
    const parentSource = (asAny(definition.parent)?.source as AnyNode | undefined)?.value
    if (definition.type !== 'ImportBinding' || typeof parentSource !== 'string') return false
    if (defNode.type === 'ImportNamespaceSpecifier') return parentSource.startsWith(`${EFFECT_MODULE}/`)
    const importedName = (defNode.imported as AnyNode | undefined)?.name
    return (
      defNode.type === 'ImportSpecifier' &&
      parentSource === EFFECT_MODULE &&
      typeof importedName === 'string' &&
      /^[A-Z]/.test(importedName)
    )
  })

const calledFunction = (source: RuleContext['sourceCode'], node: AnyNode, { body, occurrences }: RewritePlan): string | undefined => {
  const call = unparen(body)
  if (call.type !== 'CallExpression' || call.typeArguments != null) return undefined
  const args = (call.arguments as ReadonlyArray<AnyNode> | undefined) ?? []
  if (args.length !== 1 || occurrences.length !== 1 || args[0] !== occurrences[0]) return undefined
  const callee = call.callee as AnyNode | undefined
  if (callee?.type === 'Identifier' && typeof callee.name === 'string') {
    return readableAt(source, node, callee.name) ? callee.name : undefined
  }
  if (callee?.type !== 'MemberExpression' || callee.computed === true) return undefined
  const obj = callee.object as AnyNode | undefined
  const prop = callee.property as AnyNode | undefined
  if (obj?.type !== 'Identifier' || typeof obj.name !== 'string' || prop?.type !== 'Identifier' || typeof prop.name !== 'string') {
    return undefined
  }
  if (FUNCTION_METHODS.has(prop.name)) return undefined
  const owner = declaredAt(source, node, obj.name)
  const plain = owner === undefined ? PLAIN_GLOBALS.has(obj.name) : isEffectModule(owner)
  return plain ? source.getText(callee as unknown as AstNode) : undefined
}

const bodyText = (text: string, { body, param }: RewritePlan, edits: ReadonlyArray<readonly [number, number]>): string => {
  const [start, end] = rangeOf(body)
  const rewritten = [...edits]
    .sort((a, b) => b[0] - a[0])
    .reduce((out, [from, to]) => out.slice(0, from - start) + param + out.slice(to - start), text.slice(start, end))
  const needsParens = rewritten.startsWith('{') || body.type === 'SequenceExpression'
  return needsParens ? `(${rewritten})` : rewritten
}

const DIRECTIVE = /^\s*oxlint-(disable-next-line|disable-line|disable|enable)(?=\s|$)([\s\S]*)$/

const disabledSpans = (source: RuleContext['sourceCode'], id: string | undefined): Array<readonly [number, number, 'line' | 'region']> => {
  const text = source.text ?? ''
  const spans: Array<readonly [number, number, 'line' | 'region']> = []
  let openAll: number | undefined
  let openRule: number | undefined
  for (const comment of source.getAllComments()) {
    const match = DIRECTIVE.exec(comment.value)
    if (match === null) continue
    const names = (match[2] ?? '')
      .split('--')[0]
      ?.split(/[\s,]+/)
      .filter((name) => name !== '') ?? []
    const scope = names.length === 0 ? 'all' : id !== undefined && names.includes(id) ? 'rule' : undefined
    if (scope === undefined) continue
    const [start, end] = rangeOf(comment)
    if (match[1] === 'disable') {
      if (scope === 'all') openAll ??= end
      else openRule ??= end
    }
    if (match[1] === 'enable') {
      if (scope === 'all' && openAll !== undefined) {
        spans.push([openAll, start, 'region'])
        openAll = undefined
      }
      if (scope === 'rule' && openRule !== undefined) {
        spans.push([openRule, start, 'region'])
        openRule = undefined
      }
    }
    if (match[1] === 'disable-line') spans.push([text.lastIndexOf('\n', start - 1) + 1, start, 'line'])
    if (match[1] === 'disable-next-line') {
      const lineEnd = text.indexOf('\n', end)
      const nextEnd = lineEnd === -1 ? -1 : text.indexOf('\n', lineEnd + 1)
      spans.push([end, nextEnd === -1 ? text.length : nextEnd, 'line'])
    }
  }
  if (openAll !== undefined) spans.push([openAll, text.length, 'region'])
  if (openRule !== undefined) spans.push([openRule, text.length, 'region'])
  return spans
}

const isSuppressed = (node: AnyNode, spans: ReadonlyArray<readonly [number, number, 'line' | 'region']>): boolean => {
  const [start, end] = rangeOf(node)
  return spans.some(([from, to, kind]) => (kind === 'line' ? from <= start && start < to : from < end && to > start))
}

export interface UndefinedMapOptions {
  readonly allowanceFor?: (filename: string) => number | readonly [number, number]
  readonly staleHint?: string
}

/**
 * Factory for `no-manual-undefined-map` with optional per-file burndown allowances.
 */
export function noManualUndefinedMap(options: UndefinedMapOptions = {}): LintRule {
  const allowanceFor = options.allowanceFor ?? (() => 0)
  const staleHint = options.staleHint ?? ''

  return {
    meta: {
      type: 'suggestion',
      fixable: 'code',
      docs: { description: 'Map an optional value through `Option`, not a hand-written `undefined` check.' },
      messages: {
        manual: MESSAGE,
        overAllowance: MESSAGE + OVER_ALLOWANCE,
        staleAllowance: STALE_ALLOWANCE,
      },
    },
    create(context: RuleContext) {
      const source = context.sourceCode
      const found: Array<{ readonly node: AnyNode; readonly rewrite: RewritePlan }> = []
      const collect = (rawNode: AstNode) => {
        const node = asAny(rawNode)
        const rewrite = rewriteOf(node, source)
        if (rewrite !== undefined) found.push({ node, rewrite })
      }
      return {
        ConditionalExpression: collect,
        LogicalExpression: collect,
        'Program:exit'(rawProgram: AstNode) {
          const program = asAny(rawProgram)
          const rawAllowance = allowanceFor(context.filename)
          const [least, allowed] = Array.isArray(rawAllowance) ? rawAllowance : [rawAllowance, rawAllowance]
          if (found.length === 0 && least === 0) return

          const disabled = disabledSpans(source, context.id)
          const describe = ({ rewrite }: { readonly rewrite: RewritePlan }) => ({
            subject: source.getText(rewrite.subject as unknown as AstNode),
            param: rewrite.param,
          })
          const suppressed = found.filter(({ node }) => isSuppressed(node, disabled))
          for (const site of suppressed) {
            context.report({
              node: site.node as unknown as AstNode,
              messageId: 'manual',
              data: { ...describe(site), how: FIXED },
            })
          }
          const active = found.filter((site) => !suppressed.includes(site))
          if (active.length < least) {
            const hint = staleHint === '' ? '' : ` ${staleHint}`
            const data = { allowed: least, count: active.length, hint }
            const body = (program.body as ReadonlyArray<AnyNode> | undefined) ?? []
            const anchor = active[0]?.node ?? body.find((statement) => !isSuppressed(statement, disabled))
            if (anchor === undefined) context.report({ loc: FILE_START, messageId: 'staleAllowance', data })
            else context.report({ node: anchor as unknown as AstNode, messageId: 'staleAllowance', data })
          }
          if (active.length <= allowed) return

          const allComments = source.getAllComments()
          const comments = allComments.map(rangeOf)
          const body = (program.body as ReadonlyArray<AnyNode> | undefined) ?? []
          const script =
            /\.c[jt]s$/.test(context.filename) ||
            (!/\.m[jt]s$/.test(context.filename) && !body.some((statement) => MODULE_SYNTAX.has(statement.type)))
          const adding = script ? 'conflict' : importEdit(program, source.text, allComments)

          for (const site of active) {
            const { node, rewrite } = site
            const target = node.parent?.type === 'ParenthesizedExpression' ? node.parent : node
            const [from, to] = rangeOf(target)
            const [keptFrom, keptTo] = rangeOf(rewrite.body)
            const edits = editsOf(rewrite)
            const losesComment = comments.some(
              ([start, end]) =>
                start >= from &&
                end <= to &&
                (start < keptFrom || end > keptTo || edits.some(([editFrom, editTo]) => start >= editFrom && end <= editTo)),
            )
            const shadowed = declaredAt(source, node, IMPORTED)?.defs.some((definition) => definition.type !== 'ImportBinding')
            const fixable = adding !== 'conflict' && !losesComment && shadowed !== true
            const carriesImport = fixable && adding !== 'present'
            const how = fixable
              ? FIXED
              : byHand(
                  losesComment
                    ? 'a comment would be lost'
                    : shadowed === true
                      ? '`Option` names something else in this scope'
                      : '`Option` cannot be imported from `effect` in this file',
                )
            const data = { ...describe(site), allowed, count: active.length, how }
            const commented = comments.some(([start, end]) => start >= keptFrom && end <= keptTo)
            const callback =
              (commented ? undefined : calledFunction(source, node, rewrite)) ??
              `(${rewrite.param}) => ${bodyText(source.text, rewrite, edits)}`
            const present = `${IMPORTED}.fromUndefinedOr(${data.subject})`
            const replacement = isObjectSpreadArgument(node)
              ? `${IMPORTED}.match(${present}, { onNone: () => undefined, onSome: ${callback} })`
              : `${IMPORTED}.getOrUndefined(${IMPORTED}.map(${present}, ${callback}))`

            context.report({
              node: node as unknown as AstNode,
              messageId: allowed === 0 ? 'manual' : 'overAllowance',
              data,
              ...(fixable
                ? {
                    fix: (fixer) => {
                      const ops: unknown[] = []
                      if (fixer.replaceTextRange !== undefined) {
                        ops.push(fixer.replaceTextRange([from, to], replacement))
                      }
                      if (carriesImport && typeof adding === 'object' && fixer.insertTextAfterRange !== undefined) {
                        ops.push(fixer.insertTextAfterRange([adding.at, adding.at], adding.text))
                      }
                      return ops
                    },
                  }
                : {}),
            })
          }
        },
      }
    },
  }
}

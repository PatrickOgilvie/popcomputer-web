/**
 * Shared ESTree type-environment and comment helpers for `@popcomputer/web/lint/anti-slop`.
 * Adapted from dmmulroy/anti-slop + Maple's boundary/safety extensions, with zero external runtime deps.
 */

import type { AstNode, RuleContext, ScopeVariable } from './ast.js'

export type AnyNode = Record<string, unknown> & {
  readonly type: string
  readonly parent?: AnyNode | null
  readonly start?: number
  readonly end?: number
  readonly range?: readonly [number, number]
}

export const asAny = (node: unknown): AnyNode => node as AnyNode
export const isNode = (value: unknown): value is AnyNode =>
  typeof value === 'object' && value !== null && 'type' in value && typeof (value as { type: unknown }).type === 'string'

export function nodeStart(node: AnyNode): number {
  return node.start ?? node.range?.[0] ?? 0
}

export function nodeEnd(node: AnyNode): number {
  return node.end ?? node.range?.[1] ?? 0
}

export function commentEnd(comment: { readonly range?: readonly [number, number]; readonly end?: number }): number {
  return comment.end ?? comment.range?.[1] ?? 0
}

export function resolveVariable(sourceCode: RuleContext['sourceCode'], identifier: AnyNode): ScopeVariable | null {
  const name = identifier.name
  if (typeof name !== 'string') return null
  let scope = sourceCode.getScope?.(identifier as unknown as AstNode) ?? null
  while (scope !== null) {
    const variable = scope.set?.get(name) ?? scope.variables?.find((v) => v.name === name)
    if (variable !== undefined) return variable
    scope = scope.upper
  }
  return null
}

const SAFETY_OWNER_KINDS = new Set([
  'ExpressionStatement',
  'PropertyDefinition',
  'ReturnStatement',
  'ThrowStatement',
  'VariableDeclaration',
])

export function hasSafetyComment(sourceCode: RuleContext['sourceCode'], node: AnyNode): boolean {
  const targetStart = nodeStart(node)
  let current: AnyNode | null | undefined = node
  while (current !== null && current !== undefined) {
    const comments = sourceCode.getCommentsBefore?.(current as unknown as AstNode) ?? []
    if (comments.some((comment) => commentEnd(comment) <= targetStart && /\bSAFETY\s*:/u.test(comment.value))) {
      return true
    }
    const parent: AnyNode | null | undefined = current.parent
    if (SAFETY_OWNER_KINDS.has(current.type)) {
      if (parent?.type === 'ExportNamedDeclaration') {
        const exportComments = sourceCode.getCommentsBefore?.(parent as unknown as AstNode) ?? []
        return exportComments.some(
          (comment) => commentEnd(comment) <= targetStart && /\bSAFETY\s*:/u.test(comment.value),
        )
      }
      return false
    }
    if (parent === null || parent === undefined || parent.type === 'Program') return false
    current = parent
  }
  return false
}

export function hasBoundaryComment(sourceCode: RuleContext['sourceCode'], node: AnyNode): boolean {
  if (sourceCode.getAllComments().some((comment) => /\bBOUNDARY-FILE\s*:/u.test(comment.value))) {
    return true
  }
  const targetStart = nodeStart(node)
  let current: AnyNode | null | undefined = node
  while (current !== null && current !== undefined && current.type !== 'Program') {
    const comments = sourceCode.getCommentsBefore?.(current as unknown as AstNode) ?? []
    if (comments.some((comment) => commentEnd(comment) <= targetStart && /\bBOUNDARY\s*:/u.test(comment.value))) {
      return true
    }
    current = current.parent
  }
  return false
}

export function parameterAnnotation(parameter: AnyNode): AnyNode | null | undefined {
  if (parameter.type === 'TSParameterProperty' && isNode(parameter.parameter)) {
    return parameterAnnotation(parameter.parameter)
  }
  if (parameter.type === 'RestElement') {
    return (parameter.typeAnnotation as AnyNode | null | undefined) ?? (isNode(parameter.argument) ? parameterAnnotation(parameter.argument) : undefined)
  }
  if (parameter.type === 'AssignmentPattern') {
    return (parameter.typeAnnotation as AnyNode | null | undefined) ?? ((parameter.left as AnyNode | undefined)?.typeAnnotation as AnyNode | null | undefined)
  }
  return parameter.typeAnnotation as AnyNode | null | undefined
}

export function isRuntimeFunction(node: AnyNode): boolean {
  return (
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression'
  )
}

export function typeReferenceName(type: AnyNode): string | null {
  const typeName = type.typeName as AnyNode | undefined
  return typeName?.type === 'Identifier' && typeof typeName.name === 'string' ? typeName.name : null
}

export function referencedAliasName(type: AnyNode): string | null {
  if (type.type === 'TSParenthesizedType' && isNode(type.typeAnnotation)) {
    return referencedAliasName(type.typeAnnotation)
  }
  if (type.type !== 'TSTypeReference') return null
  const name = typeReferenceName(type)
  if (name === null) return null
  const params = ((type.typeArguments as AnyNode | undefined)?.params as ReadonlyArray<unknown> | undefined) ?? []
  return params.length === 0 ? name : null
}

function collectInferTypeParameterNames(
  node: AnyNode,
  visitorKeys: Readonly<Record<string, ReadonlyArray<string>>> | undefined,
  names: Set<string>,
): void {
  if (node.type === 'TSInferType') {
    const paramName = ((node.typeParameter as AnyNode | undefined)?.name as AnyNode | undefined)?.name
    if (typeof paramName === 'string') names.add(paramName)
  }
  const keys = visitorKeys?.[node.type] ?? Object.keys(node).filter((k) => k !== 'parent')
  for (const key of keys) {
    const value = node[key]
    if (isNode(value)) {
      collectInferTypeParameterNames(value, visitorKeys, names)
    } else if (Array.isArray(value)) {
      for (const child of value) {
        if (isNode(child)) collectInferTypeParameterNames(child, visitorKeys, names)
      }
    }
  }
}

export function lexicalTypeParameterNames(
  node: AnyNode,
  visitorKeys: Readonly<Record<string, ReadonlyArray<string>>> | undefined,
): ReadonlySet<string> {
  const names = new Set<string>()
  let descendant = node
  let current: AnyNode | null | undefined = node
  while (current !== null && current !== undefined && current.type !== 'Program') {
    const typeParams = (current.typeParameters as AnyNode | undefined)?.params as ReadonlyArray<AnyNode> | undefined
    if (typeParams !== undefined) {
      for (const parameter of typeParams) {
        const paramName = (parameter.name as AnyNode | undefined)?.name
        if (typeof paramName === 'string') names.add(paramName)
      }
    }
    if (
      current.type === 'TSMappedType' &&
      (descendant === current.nameType || descendant === current.typeAnnotation)
    ) {
      const keyName = (current.key as AnyNode | undefined)?.name
      if (typeof keyName === 'string') names.add(keyName)
    }
    if (current.type === 'TSConditionalType' && descendant === current.trueType && isNode(current.extendsType)) {
      collectInferTypeParameterNames(current.extendsType, visitorKeys, names)
    }
    descendant = current
    current = current.parent
  }
  return names
}

// --- Dictionary & widening type environment --------------------------------------------------

const BUILT_INS = new Set(['Record', 'Readonly', 'Partial', 'Required', 'Pick', 'Omit', 'PropertyKey', 'NonNullable'])
const TRANSPARENT_WRAPPERS = new Set(['Readonly', 'Partial', 'Required', 'NonNullable'])

type TypeAliasEnvironment = ReadonlyMap<string, AnyNode>
interface ResolvedType {
  readonly type: AnyNode
  readonly substitutions: TypeAliasEnvironment
}

export interface UnsafeDictionary {
  readonly kind: 'unsafe-dictionary'
  readonly unsafeValue: 'any' | 'empty-object' | 'object' | 'union' | 'unknown'
}

export type WideningTargetKind = 'anonymous object' | 'generic container' | 'object' | 'open dictionary' | 'unknown'
export interface WideningTarget {
  readonly kind: WideningTargetKind
}

export interface TypeEnvironment {
  readonly aliases: ReadonlyMap<string, AnyNode>
  readonly interfaces: ReadonlyMap<string, ReadonlyArray<AnyNode>>
  readonly shadowedBuiltIns: ReadonlySet<string>
}

function declaredStatement(statement: AnyNode): AnyNode | null {
  if (statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration') {
    return isNode(statement.declaration) ? statement.declaration : null
  }
  return statement
}

export function createTypeEnvironment(program: AnyNode): TypeEnvironment {
  const aliases = new Map<string, AnyNode>()
  const interfaces = new Map<string, AnyNode[]>()
  const shadowedBuiltIns = new Set<string>()
  const body = (program.body as ReadonlyArray<AnyNode> | undefined) ?? []

  for (const statement of body) {
    const declaration = declaredStatement(statement)
    if (declaration === null) continue
    if (declaration.type === 'ImportDeclaration') {
      for (const specifier of (declaration.specifiers as ReadonlyArray<AnyNode> | undefined) ?? []) {
        const localName = (specifier.local as AnyNode | undefined)?.name
        if (typeof localName === 'string' && BUILT_INS.has(localName)) shadowedBuiltIns.add(localName)
      }
      continue
    }
    const idName = (declaration.id as AnyNode | undefined)?.name
    if (typeof idName !== 'string') continue
    if (declaration.type === 'TSTypeAliasDeclaration') {
      if (!aliases.has(idName)) aliases.set(idName, declaration)
      else shadowedBuiltIns.add(idName)
      if (BUILT_INS.has(idName)) shadowedBuiltIns.add(idName)
    } else if (declaration.type === 'TSInterfaceDeclaration') {
      const list = interfaces.get(idName) ?? []
      list.push(declaration)
      interfaces.set(idName, list)
      if (BUILT_INS.has(idName)) shadowedBuiltIns.add(idName)
    } else if (
      declaration.type === 'TSEnumDeclaration' ||
      declaration.type === 'ClassDeclaration' ||
      declaration.type === 'FunctionDeclaration'
    ) {
      if (BUILT_INS.has(idName)) shadowedBuiltIns.add(idName)
    }
  }

  return { aliases, interfaces, shadowedBuiltIns }
}

const isBuiltIn = (name: string, env: TypeEnvironment): boolean => BUILT_INS.has(name) && !env.shadowedBuiltIns.has(name)

function unwrapTransparentType(type: AnyNode): AnyNode {
  let current = type
  while (
    (current.type === 'TSParenthesizedType' || (current.type === 'TSTypeOperator' && current.operator === 'readonly')) &&
    isNode(current.typeAnnotation)
  ) {
    current = current.typeAnnotation
  }
  return current
}

const isUnappliedReferenceTo = (type: AnyNode, name: string): boolean => {
  const unwrapped = unwrapTransparentType(type)
  const params = ((unwrapped.typeArguments as AnyNode | undefined)?.params as ReadonlyArray<unknown> | undefined) ?? []
  return unwrapped.type === 'TSTypeReference' && typeReferenceName(unwrapped) === name && params.length === 0
}

const isNeverType = (type: AnyNode): boolean => unwrapTransparentType(type).type === 'TSNeverKeyword'

const isEffectivelyEmptyMember = (member: AnyNode): boolean => {
  const typeAnn = (member.typeAnnotation as AnyNode | undefined)?.typeAnnotation
  return member.type === 'TSPropertySignature' && member.optional === true && isNode(typeAnn) && isNeverType(typeAnn)
}

const isEffectivelyEmptyTypeLiteral = (type: AnyNode): boolean => {
  const members = (type.members as ReadonlyArray<AnyNode> | undefined) ?? []
  return members.length === 0 || members.every(isEffectivelyEmptyMember)
}

const isEffectivelyEmptyInterface = (declarations: ReadonlyArray<AnyNode>): boolean => {
  if (declarations.length !== 1) return false
  const [decl] = declarations
  if (decl === undefined) return false
  const ext = (decl.extends as ReadonlyArray<unknown> | undefined) ?? []
  const body = ((decl.body as AnyNode | undefined)?.body as ReadonlyArray<AnyNode> | undefined) ?? []
  return ext.length === 0 && (body.length === 0 || body.every(isEffectivelyEmptyMember))
}

function resolvedSubstitutionArgument(
  type: AnyNode,
  base: TypeAliasEnvironment,
  resolving: ReadonlySet<string> = new Set(),
): AnyNode {
  const unwrapped = unwrapTransparentType(type)
  if (unwrapped.type !== 'TSTypeReference') return type
  const name = typeReferenceName(unwrapped)
  if (name === null || resolving.has(name)) return type
  const substitution = base.get(name)
  if (substitution === undefined) return type
  const next = new Set(resolving)
  next.add(name)
  return resolvedSubstitutionArgument(substitution, base, next)
}

function aliasSubstitution(alias: AnyNode, type: AnyNode, base: TypeAliasEnvironment): TypeAliasEnvironment | null {
  const parameters = ((alias.typeParameters as AnyNode | undefined)?.params as ReadonlyArray<AnyNode> | undefined) ?? []
  const args = ((type.typeArguments as AnyNode | undefined)?.params as ReadonlyArray<AnyNode> | undefined) ?? []
  const next = new Map(base)
  for (let i = 0; i < parameters.length; i += 1) {
    const param = parameters[i]!
    const arg = args[i] ?? (param.default as AnyNode | undefined)
    if (!isNode(arg)) return null
    const paramName = (param.name as AnyNode | undefined)?.name
    if (typeof paramName !== 'string') return null
    next.set(paramName, resolvedSubstitutionArgument(arg, next))
  }
  return next
}

function unsafeDirectValue(
  type: AnyNode,
  env: TypeEnvironment,
  substitutions: TypeAliasEnvironment,
  resolvingAliases: ReadonlySet<string>,
): UnsafeDictionary['unsafeValue'] | null {
  const unwrapped = unwrapTransparentType(type)
  if (unwrapped.type === 'TSUnknownKeyword') return 'unknown'
  if (unwrapped.type === 'TSAnyKeyword') return 'any'
  if (unwrapped.type === 'TSObjectKeyword') return 'object'
  if (unwrapped.type === 'TSTypeLiteral' && isEffectivelyEmptyTypeLiteral(unwrapped)) return 'empty-object'
  if (unwrapped.type === 'TSUnionType') {
    const types = (unwrapped.types as ReadonlyArray<AnyNode> | undefined) ?? []
    return types.some((m) => unsafeDirectValue(m, env, substitutions, resolvingAliases) !== null) ? 'union' : null
  }
  if (unwrapped.type === 'TSIntersectionType') {
    const types = (unwrapped.types as ReadonlyArray<AnyNode> | undefined) ?? []
    const members = types.map((m) => unsafeDirectValue(m, env, substitutions, resolvingAliases))
    if (members.includes('any')) return 'any'
    return members.length > 0 && members.every((m) => m !== null) ? (members[0] ?? null) : null
  }
  if (unwrapped.type !== 'TSTypeReference') return null
  const name = typeReferenceName(unwrapped)
  if (name === null) return null
  const typeArgs = ((unwrapped.typeArguments as AnyNode | undefined)?.params as ReadonlyArray<AnyNode> | undefined) ?? []
  if (TRANSPARENT_WRAPPERS.has(name) && isBuiltIn(name, env)) {
    return typeArgs[0] === undefined ? null : unsafeDirectValue(typeArgs[0], env, substitutions, resolvingAliases)
  }
  const substitution = substitutions.get(name)
  if (substitution !== undefined) {
    return isUnappliedReferenceTo(substitution, name) ? null : unsafeDirectValue(substitution, env, substitutions, resolvingAliases)
  }
  const ifaceDecls = env.interfaces.get(name)
  if (ifaceDecls !== undefined) return isEffectivelyEmptyInterface(ifaceDecls) ? 'empty-object' : null
  const alias = env.aliases.get(name)
  if (alias === undefined || resolvingAliases.has(name) || !isNode(alias.typeAnnotation)) return null
  const nextSubs = aliasSubstitution(alias, unwrapped, substitutions)
  if (nextSubs === null) return null
  const nextResolving = new Set(resolvingAliases)
  nextResolving.add(name)
  return unsafeDirectValue(alias.typeAnnotation, env, nextSubs, nextResolving)
}

function dictionaryValueTypes(
  type: AnyNode,
  env: TypeEnvironment,
  substitutions: TypeAliasEnvironment,
  resolvingAliases: ReadonlySet<string>,
): ReadonlyArray<ResolvedType> {
  const unwrapped = unwrapTransparentType(type)
  if (unwrapped.type === 'TSTypeLiteral') {
    const members = (unwrapped.members as ReadonlyArray<AnyNode> | undefined) ?? []
    const out: ResolvedType[] = []
    for (const member of members) {
      const val = (member.typeAnnotation as AnyNode | undefined)?.typeAnnotation
      if (member.type === 'TSIndexSignature' && isNode(val)) out.push({ type: val, substitutions })
    }
    return out
  }
  if (unwrapped.type === 'TSMappedType') {
    return isNode(unwrapped.typeAnnotation) ? [{ type: unwrapped.typeAnnotation, substitutions }] : []
  }
  if (unwrapped.type !== 'TSTypeReference') return []
  const name = typeReferenceName(unwrapped)
  if (name === null) return []
  const substitution = substitutions.get(name)
  if (substitution !== undefined) {
    return isUnappliedReferenceTo(substitution, name) ? [] : dictionaryValueTypes(substitution, env, substitutions, resolvingAliases)
  }
  const typeArgs = ((unwrapped.typeArguments as AnyNode | undefined)?.params as ReadonlyArray<AnyNode> | undefined) ?? []
  if (TRANSPARENT_WRAPPERS.has(name) && isBuiltIn(name, env)) {
    return typeArgs[0] === undefined ? [] : dictionaryValueTypes(typeArgs[0], env, substitutions, resolvingAliases)
  }
  if (name === 'Record' && isBuiltIn(name, env)) {
    return typeArgs[1] === undefined ? [] : [{ type: typeArgs[1], substitutions }]
  }
  if ((name === 'Pick' || name === 'Omit') && isBuiltIn(name, env)) {
    return typeArgs[0] === undefined ? [] : dictionaryValueTypes(typeArgs[0], env, substitutions, resolvingAliases)
  }
  const alias = env.aliases.get(name)
  if (alias === undefined || resolvingAliases.has(name) || !isNode(alias.typeAnnotation)) return []
  const nextSubs = aliasSubstitution(alias, unwrapped, substitutions)
  if (nextSubs === null) return []
  const nextResolving = new Set(resolvingAliases)
  nextResolving.add(name)
  return dictionaryValueTypes(alias.typeAnnotation, env, nextSubs, nextResolving)
}

export function classifyUnsafeDictionaryValue(valueType: AnyNode, env: TypeEnvironment): UnsafeDictionary | null {
  const unsafeValue = unsafeDirectValue(valueType, env, new Map(), new Set())
  return unsafeValue === null ? null : { kind: 'unsafe-dictionary', unsafeValue }
}

export function classifyUnsafeDictionary(type: AnyNode, env: TypeEnvironment): UnsafeDictionary | null {
  for (const valueType of dictionaryValueTypes(type, env, new Map(), new Set())) {
    const unsafeValue = unsafeDirectValue(valueType.type, env, valueType.substitutions, new Set())
    if (unsafeValue !== null) return { kind: 'unsafe-dictionary', unsafeValue }
  }
  return null
}

function isBroadMappedKey(type: AnyNode, env: TypeEnvironment, substitutions: TypeAliasEnvironment): boolean {
  const unwrapped = unwrapTransparentType(type)
  if (unwrapped.type === 'TSStringKeyword' || unwrapped.type === 'TSNumberKeyword' || unwrapped.type === 'TSSymbolKeyword') {
    return true
  }
  if (unwrapped.type === 'TSUnionType') {
    const types = (unwrapped.types as ReadonlyArray<AnyNode> | undefined) ?? []
    return types.every((m) => isBroadMappedKey(m, env, substitutions))
  }
  if (unwrapped.type !== 'TSTypeReference') return false
  const name = typeReferenceName(unwrapped)
  if (name === null) return false
  const substitution = substitutions.get(name)
  if (substitution !== undefined && !isUnappliedReferenceTo(substitution, name)) {
    return isBroadMappedKey(substitution, env, substitutions)
  }
  return name === 'PropertyKey' && isBuiltIn(name, env)
}

function classifyAliasBroadTarget(
  type: AnyNode,
  env: TypeEnvironment,
  substitutions: TypeAliasEnvironment,
  resolvingAliases: ReadonlySet<string>,
): WideningTarget | null {
  const unwrapped = unwrapTransparentType(type)
  if (unwrapped.type === 'TSUnknownKeyword') return { kind: 'unknown' }
  if (unwrapped.type === 'TSObjectKeyword') return { kind: 'object' }
  if (unwrapped.type === 'TSTypeLiteral') {
    const members = (unwrapped.members as ReadonlyArray<AnyNode> | undefined) ?? []
    return members.some((m) => m.type === 'TSIndexSignature') ? { kind: 'open dictionary' } : null
  }
  if (unwrapped.type === 'TSMappedType' && isNode(unwrapped.constraint)) {
    return isBroadMappedKey(unwrapped.constraint, env, substitutions) ? { kind: 'open dictionary' } : null
  }
  if (unwrapped.type !== 'TSTypeReference') return null
  const name = typeReferenceName(unwrapped)
  if (name === null) return null
  const substitution = substitutions.get(name)
  if (substitution !== undefined) {
    return isUnappliedReferenceTo(substitution, name) ? null : classifyAliasBroadTarget(substitution, env, substitutions, resolvingAliases)
  }
  const typeArgs = ((unwrapped.typeArguments as AnyNode | undefined)?.params as ReadonlyArray<AnyNode> | undefined) ?? []
  if (TRANSPARENT_WRAPPERS.has(name) && isBuiltIn(name, env)) {
    return typeArgs[0] === undefined ? null : classifyAliasBroadTarget(typeArgs[0], env, substitutions, resolvingAliases)
  }
  if (name === 'Record' && isBuiltIn(name, env)) return { kind: 'open dictionary' }
  const alias = env.aliases.get(name)
  if (alias === undefined || resolvingAliases.has(name) || !isNode(alias.typeAnnotation)) return null
  const nextSubs = aliasSubstitution(alias, unwrapped, substitutions)
  if (nextSubs === null) return null
  const nextResolving = new Set(resolvingAliases)
  nextResolving.add(name)
  return classifyAliasBroadTarget(alias.typeAnnotation, env, nextSubs, nextResolving)
}

export function classifyWideningTarget(type: AnyNode, env: TypeEnvironment): WideningTarget | null {
  const unwrapped = unwrapTransparentType(type)
  if (unwrapped.type === 'TSUnknownKeyword') return { kind: 'unknown' }
  if (unwrapped.type === 'TSObjectKeyword') return { kind: 'object' }
  if (unwrapped.type === 'TSTypeLiteral') {
    const members = (unwrapped.members as ReadonlyArray<AnyNode> | undefined) ?? []
    if (members.some((m) => m.type === 'TSIndexSignature')) return { kind: 'open dictionary' }
    return members.length > 0 ? { kind: 'anonymous object' } : null
  }
  if (unwrapped.type === 'TSMappedType') return { kind: 'open dictionary' }
  if (unwrapped.type !== 'TSTypeReference') return null
  const name = typeReferenceName(unwrapped)
  if (name === null) return null
  const typeArgs = ((unwrapped.typeArguments as AnyNode | undefined)?.params as ReadonlyArray<AnyNode> | undefined) ?? []
  if (TRANSPARENT_WRAPPERS.has(name) && isBuiltIn(name, env)) {
    return typeArgs[0] === undefined ? null : classifyWideningTarget(typeArgs[0], env)
  }
  if (name === 'Record' && isBuiltIn(name, env)) return { kind: 'open dictionary' }
  const alias = env.aliases.get(name)
  if (alias === undefined || !isNode(alias.typeAnnotation)) return null
  const typeParamCount = ((alias.typeParameters as AnyNode | undefined)?.params as ReadonlyArray<unknown> | undefined)?.length ?? 0
  const subs = aliasSubstitution(alias, unwrapped, new Map())
  if (subs === null) return null
  if (typeParamCount > 0) {
    return dictionaryValueTypes(alias.typeAnnotation, env, subs, new Set([name])).length > 0
      ? { kind: 'generic container' }
      : null
  }
  return classifyAliasBroadTarget(alias.typeAnnotation, env, subs, new Set([name]))
}

export function isKnownEvidenceExpression(expression: AnyNode): boolean {
  let current = expression
  while (
    (current.type === 'ParenthesizedExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSTypeAssertion' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSSatisfiesExpression') &&
    isNode(current.expression)
  ) {
    current = current.expression
  }
  return (
    current.type === 'ObjectExpression' ||
    current.type === 'ArrayExpression' ||
    current.type === 'ArrowFunctionExpression' ||
    current.type === 'ClassExpression' ||
    current.type === 'FunctionExpression' ||
    current.type === 'NewExpression' ||
    current.type === 'Literal' ||
    current.type === 'TemplateLiteral' ||
    current.type === 'UnaryExpression'
  )
}

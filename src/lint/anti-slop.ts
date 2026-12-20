/**
 * `anti-slop`: 15 generic TypeScript rules rejecting type laundering and low-evidence patterns.
 *
 * Adapted from dmmulroy/anti-slop + Maple's audited comment extensions (`SAFETY:`, `SAFETY-FILE:`,
 * `BOUNDARY:`, `BOUNDARY-FILE:`, `TEST-SEAM:`), plus Bun `mock.module` detection, with zero
 * runtime dependencies and per-rule burndown ratcheting via `withRatchet`.
 */

import type { AstNode, LintRule, RuleContext, ScopeVariable } from './ast.js'
import {
  asAny,
  classifyUnsafeDictionary,
  classifyUnsafeDictionaryValue,
  classifyWideningTarget,
  createTypeEnvironment,
  hasBoundaryComment,
  hasSafetyComment,
  isKnownEvidenceExpression,
  isNode,
  isRuntimeFunction,
  lexicalTypeParameterNames,
  nodeEnd,
  nodeStart,
  parameterAnnotation,
  referencedAliasName,
  resolveVariable,
  typeReferenceName,
  type AnyNode,
  type TypeEnvironment,
  type WideningTarget,
} from './anti-slop-types.js'
import { withRatchet } from './ratchet.js'

const optObj = (context: RuleContext): Record<string, unknown> => {
  const first = context.options?.[0]
  return typeof first === 'object' && first !== null && !Array.isArray(first) ? (first as Record<string, unknown>) : {}
}

// --- 1. no-chained-type-assertions -----------------------------------------------------------

const isTypeAssertion = (node: AnyNode | null | undefined): boolean =>
  node?.type === 'TSAsExpression' || node?.type === 'TSTypeAssertion'

const isConstAssertion = (node: AnyNode): boolean => {
  const typeAnnotation = node.typeAnnotation as AnyNode | undefined
  const typeName = typeAnnotation?.typeName as AnyNode | undefined
  return typeAnnotation?.type === 'TSTypeReference' && typeName?.type === 'Identifier' && typeName.name === 'const'
}

const unwrapParens = (node: AnyNode): AnyNode => {
  let current = node
  while (current.type === 'ParenthesizedExpression' && isNode(current.expression)) current = current.expression
  return current
}

const noChainedTypeAssertionsBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow chained TypeScript `as` and angle-bracket assertions.' },
    messages: {
      chained:
        'This assertion chain discards type evidence. Keep the original precise type, or parse untrusted input at its boundary before narrowing it.',
    },
  },
  create(context: RuleContext) {
    const check = (rawNode: AstNode) => {
      const node = asAny(rawNode)
      let current = node
      let parent = node.parent
      while (parent?.type === 'ParenthesizedExpression' && parent.expression === current) {
        current = parent
        parent = parent.parent
      }
      if (isTypeAssertion(parent) && parent?.expression === current) return

      let count = 0
      let hasNonConst = false
      let cursor: AnyNode | undefined = node
      while (cursor !== undefined && isTypeAssertion(cursor)) {
        count += 1
        if (!isConstAssertion(cursor)) hasNonConst = true
        cursor = isNode(cursor.expression) ? unwrapParens(cursor.expression) : undefined
      }
      if (count <= 1 || !hasNonConst || hasSafetyComment(context.sourceCode, node)) return
      context.report({ node: rawNode, messageId: 'chained' })
    }
    return { TSAsExpression: check, TSTypeAssertion: check }
  },
}

// --- 2. no-conditional-empty-object-spread ---------------------------------------------------

const isEmptyObject = (node: AnyNode): boolean =>
  node.type === 'ObjectExpression' && ((node.properties as ReadonlyArray<unknown> | undefined)?.length ?? 0) === 0

const noConditionalEmptyObjectSpreadBase: LintRule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow object spreads that conditionally spread an empty object to omit fields.' },
    messages: {
      avoid:
        'This conditional spread hides property omission behind `{}`. Spread `undefined` when absent (`...(condition ? { key } : undefined)`), or map an optional value with `Option.match`.',
    },
  },
  create(context: RuleContext) {
    return {
      SpreadElement(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (node.parent?.type !== 'ObjectExpression' || !isNode(node.argument)) return
        const cond = unwrapParens(node.argument)
        if (
          cond.type === 'ConditionalExpression' &&
          isNode(cond.consequent) &&
          isNode(cond.alternate) &&
          (isEmptyObject(unwrapParens(cond.consequent)) || isEmptyObject(unwrapParens(cond.alternate)))
        ) {
          context.report({ node: rawNode, messageId: 'avoid' })
        }
      },
    }
  },
}

// --- 3. no-module-mocking --------------------------------------------------------------------

const MODULE_MOCK_METHODS = new Set(['doMock', 'mock', 'unstable_mockModule'])
const BUN_MOCK_METHODS = new Set(['module'])

const isModuleMockCall = (sourceCode: RuleContext['sourceCode'], callee: AnyNode): boolean => {
  if (callee.type !== 'MemberExpression' || !isNode(callee.object) || !isNode(callee.property)) return false
  const obj = callee.object
  if (obj.type !== 'Identifier' || typeof obj.name !== 'string') return false
  const prop = callee.property
  const method =
    callee.computed === true
      ? prop.type === 'Literal' && typeof prop.value === 'string'
        ? prop.value
        : null
      : prop.type === 'Identifier' && typeof prop.name === 'string'
        ? prop.name
        : null
  if (method === null) return false

  // Bun's `mock.module(...)` from `bun:test`
  if (obj.name === 'mock' && BUN_MOCK_METHODS.has(method)) {
    const variable = resolveVariable(sourceCode, obj)
    if (variable === null || variable.defs.length === 0) return false
    return variable.defs.some((def) => {
      const parent = asAny(def.parent)
      return def.type === 'ImportBinding' && (parent?.source as AnyNode | undefined)?.value === 'bun:test'
    })
  }

  if (!MODULE_MOCK_METHODS.has(method)) return false
  if ((obj.name === 'vi' || obj.name === 'jest') && sourceCode.isGlobalReference?.(obj as unknown as AstNode) === true) {
    return true
  }
  const variable = resolveVariable(sourceCode, obj)
  if (variable === null || variable.defs.length === 0) return obj.name === 'vi' || obj.name === 'jest'
  return variable.defs.some((def) => {
    const parent = asAny(def.parent)
    const defNode = asAny(def.node)
    if (def.type !== 'ImportBinding' || parent?.type !== 'ImportDeclaration') return false
    const src = (parent.source as AnyNode | undefined)?.value
    const imp = defNode.imported as AnyNode | undefined
    const name = imp?.type === 'Identifier' ? imp.name : imp?.value
    return (src === 'vitest' && name === 'vi') || (src === '@jest/globals' && name === 'jest')
  })
}

const noModuleMockingBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow Vitest, Jest, and Bun module mocking; replace dependencies through real service layers.' },
    messages: {
      moduleMock:
        'Replace module mocking with dependency injection through a real interface, Effect service Layer, or faithful test implementation (or annotate the seam with `TEST-SEAM:`).',
    },
    schema: [
      {
        type: 'object',
        properties: { allowWithTestSeamComment: { type: 'boolean' } },
        additionalProperties: false,
      },
    ],
  },
  create(context: RuleContext) {
    return {
      CallExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (!isNode(node.callee)) return
        const allowSeam = optObj(context).allowWithTestSeamComment === true
        if (
          isModuleMockCall(context.sourceCode, node.callee) &&
          (!allowSeam || !context.sourceCode.getAllComments().some((c) => /\bTEST-SEAM\s*:/u.test(c.value)))
        ) {
          context.report({ node: rawNode, messageId: 'moduleMock' })
        }
      },
    }
  },
}

// --- 4 & 5. no-reflect-apply & no-reflect-get ------------------------------------------------

const isGlobalReflectCall = (sourceCode: RuleContext['sourceCode'], callee: AnyNode, method: string): boolean => {
  if (callee.type !== 'MemberExpression' || !isNode(callee.object) || !isNode(callee.property)) return false
  const obj = callee.object
  if (obj.type !== 'Identifier' || obj.name !== 'Reflect') return false
  const isGlobal =
    sourceCode.isGlobalReference?.(obj as unknown as AstNode) === true ||
    (() => {
      const v = resolveVariable(sourceCode, obj)
      return v === null || v.defs.length === 0
    })()
  if (!isGlobal) return false
  const prop = callee.property
  return callee.computed === true
    ? prop.type === 'Literal' && prop.value === method
    : prop.type === 'Identifier' && prop.name === method
}

const noReflectApplyBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow `Reflect.apply`; call typed functions directly.' },
    messages: {
      reflectApply: 'Replace `Reflect.apply` with a typed function call. Model dynamic dispatch behind a named interface.',
    },
  },
  create(context: RuleContext) {
    return {
      CallExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (isNode(node.callee) && isGlobalReflectCall(context.sourceCode, node.callee, 'apply')) {
          context.report({ node: rawNode, messageId: 'reflectApply' })
        }
      },
    }
  },
}

const noReflectGetBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow `Reflect.get`; use typed property access.' },
    messages: {
      reflectGet: 'Replace `Reflect.get` with typed property access. Parse dynamic input into a named domain type before reading it.',
    },
  },
  create(context: RuleContext) {
    return {
      CallExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (isNode(node.callee) && isGlobalReflectCall(context.sourceCode, node.callee, 'get')) {
          context.report({ node: rawNode, messageId: 'reflectGet' })
        }
      },
    }
  },
}

// --- 6. no-object-parameters -----------------------------------------------------------------

const noObjectParametersBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow broad `object` function parameters.' },
    messages: {
      objectParameter:
        'Parameter `{{parameter}}` uses the broad `object` type. Accept a named domain type; parse external input at its boundary.',
    },
  },
  create(context: RuleContext) {
    const aliases = new Map<string, AnyNode>()

    const resolvesToObject = (type: AnyNode, shadowed: ReadonlySet<string>, visited = new Set<string>()): boolean => {
      if (type.type === 'TSObjectKeyword') return true
      if (type.type === 'TSParenthesizedType' && isNode(type.typeAnnotation)) {
        return resolvesToObject(type.typeAnnotation, shadowed, visited)
      }
      if (type.type === 'TSUnionType') {
        const types = (type.types as ReadonlyArray<AnyNode> | undefined) ?? []
        return types.some((m) => resolvesToObject(m, shadowed, visited))
      }
      const name = referencedAliasName(type)
      if (name === null || visited.has(name) || shadowed.has(name)) return false
      const alias = aliases.get(name)
      if (alias === undefined) return false
      const next = new Set(visited)
      next.add(name)
      return resolvesToObject(alias, shadowed, next)
    }

    const check = (rawNode: AstNode) => {
      const node = asAny(rawNode)
      const shadowed = lexicalTypeParameterNames(node, context.sourceCode.visitorKeys)
      for (const parameter of (node.params as ReadonlyArray<AnyNode> | undefined) ?? []) {
        const ann = parameterAnnotation(parameter)
        const typeAnn = ann?.typeAnnotation
        if (!isNode(typeAnn) || !resolvesToObject(typeAnn, shadowed)) continue
        const paramName =
          parameter.type === 'Identifier' && typeof parameter.name === 'string'
            ? parameter.name
            : context.sourceCode.getText(parameter as unknown as AstNode).replace(/\s*:\s*object\s*$/u, '')
        context.report({ node: typeAnn as unknown as AstNode, messageId: 'objectParameter', data: { parameter: paramName } })
      }
    }

    return {
      Program(rawNode: AstNode) {
        aliases.clear()
        const body = (asAny(rawNode).body as ReadonlyArray<AnyNode> | undefined) ?? []
        for (const stmt of body) {
          const decl = stmt.type === 'ExportNamedDeclaration' && isNode(stmt.declaration) ? stmt.declaration : stmt
          const idName = (decl.id as AnyNode | undefined)?.name
          const hasParams = ((decl.typeParameters as AnyNode | undefined)?.params as ReadonlyArray<unknown> | undefined)?.length
          if (decl.type === 'TSTypeAliasDeclaration' && typeof idName === 'string' && !hasParams && isNode(decl.typeAnnotation)) {
            aliases.set(idName, decl.typeAnnotation)
          }
        }
      },
      ArrowFunctionExpression: check,
      FunctionDeclaration: check,
      FunctionExpression: check,
      TSCallSignatureDeclaration: check,
      TSConstructSignatureDeclaration: check,
      TSConstructorType: check,
      TSDeclareFunction: check,
      TSEmptyBodyFunctionExpression: check,
      TSFunctionType: check,
      TSMethodSignature: check,
    }
  },
}

// --- 7. no-unknown-parameters ----------------------------------------------------------------

const paramDisplayName = (parameter: AnyNode, sourceText: string): string => {
  if (parameter.type === 'TSParameterProperty' && isNode(parameter.parameter)) {
    return paramDisplayName(parameter.parameter, sourceText)
  }
  if (parameter.type === 'AssignmentPattern' && isNode(parameter.left)) {
    return paramDisplayName(parameter.left, sourceText)
  }
  if (parameter.type === 'RestElement' && isNode(parameter.argument)) {
    return paramDisplayName(parameter.argument, sourceText)
  }
  return parameter.type === 'Identifier' && typeof parameter.name === 'string'
    ? parameter.name
    : sourceText.replace(/\s*:\s*unknown\s*$/u, '')
}

const noUnknownParametersBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow explicitly `unknown` function parameters except `cause`; decode at the I/O boundary.' },
    messages: {
      unknownParameter:
        'Parameter `{{parameter}}` leaves input unparsed. Accept a named domain type, or mark the parsing boundary with `BOUNDARY:`.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          allowInBoundaryFunctions: { type: 'boolean' },
          allowWithBoundaryComment: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context: RuleContext) {
    const check = (rawNode: AstNode) => {
      const node = asAny(rawNode)
      const opts = optObj(context)
      const allowInBoundaryFunctions = opts.allowInBoundaryFunctions === true
      const allowWithBoundaryComment = opts.allowWithBoundaryComment === true
      for (const parameter of (node.params as ReadonlyArray<AnyNode> | undefined) ?? []) {
        const ann = parameterAnnotation(parameter)
        const typeAnn = ann?.typeAnnotation
        if (!isNode(typeAnn) || typeAnn.type !== 'TSUnknownKeyword') continue
        const name = paramDisplayName(parameter, context.sourceCode.getText(parameter as unknown as AstNode))
        if (name === 'cause') continue
        if (allowWithBoundaryComment && hasBoundaryComment(context.sourceCode, node)) continue
        if (allowInBoundaryFunctions && isRuntimeFunction(node)) continue
        context.report({ node: typeAnn as unknown as AstNode, messageId: 'unknownParameter', data: { parameter: name } })
      }
    }
    return {
      ArrowFunctionExpression: check,
      FunctionDeclaration: check,
      FunctionExpression: check,
      TSCallSignatureDeclaration: check,
      TSConstructSignatureDeclaration: check,
      TSConstructorType: check,
      TSDeclareFunction: check,
      TSEmptyBodyFunctionExpression: check,
      TSFunctionType: check,
      TSMethodSignature: check,
    }
  },
}

// --- 8. no-unknown-returns -------------------------------------------------------------------

const noUnknownReturnsBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow functions whose explicit return contract is `unknown` or `Promise<unknown>`.' },
    messages: {
      unknownReturn:
        'This function exposes `unknown` to its caller. Parse the value at its boundary and return a named domain type (or mark with `BOUNDARY:`).',
    },
    schema: [
      {
        type: 'object',
        properties: { allowWithBoundaryComment: { type: 'boolean' } },
        additionalProperties: false,
      },
    ],
  },
  create(context: RuleContext) {
    const aliases = new Map<string, AnyNode>()

    const resolvesToUnknown = (type: AnyNode, shadowed: ReadonlySet<string>, visited = new Set<string>()): boolean => {
      if (type.type === 'TSUnknownKeyword') return true
      if (type.type === 'TSParenthesizedType' && isNode(type.typeAnnotation)) {
        return resolvesToUnknown(type.typeAnnotation, shadowed, visited)
      }
      if (type.type === 'TSUnionType') {
        const types = (type.types as ReadonlyArray<AnyNode> | undefined) ?? []
        return types.some((m) => resolvesToUnknown(m, shadowed, visited))
      }
      if (type.type === 'TSTypeReference') {
        const refName = typeReferenceName(type)
        if (refName === 'Promise' || refName === 'PromiseLike') {
          const arg = ((type.typeArguments as AnyNode | undefined)?.params as ReadonlyArray<AnyNode> | undefined)?.[0]
          return arg !== undefined && resolvesToUnknown(arg, shadowed, visited)
        }
      }
      const name = referencedAliasName(type)
      if (name === null || visited.has(name) || shadowed.has(name)) return false
      const alias = aliases.get(name)
      const hasParams = ((alias?.typeParameters as AnyNode | undefined)?.params as ReadonlyArray<unknown> | undefined)?.length
      if (alias === undefined || hasParams || !isNode(alias.typeAnnotation)) return false
      const next = new Set(visited)
      next.add(name)
      return resolvesToUnknown(alias.typeAnnotation, shadowed, next)
    }

    const check = (rawNode: AstNode) => {
      const node = asAny(rawNode)
      if (optObj(context).allowWithBoundaryComment === true && hasBoundaryComment(context.sourceCode, node)) return
      const typeAnn = (node.returnType as AnyNode | undefined)?.typeAnnotation
      if (!isNode(typeAnn)) return
      if (!resolvesToUnknown(typeAnn, lexicalTypeParameterNames(node, context.sourceCode.visitorKeys))) return
      context.report({ node: typeAnn as unknown as AstNode, messageId: 'unknownReturn' })
    }

    return {
      Program(rawNode: AstNode) {
        aliases.clear()
        const body = (asAny(rawNode).body as ReadonlyArray<AnyNode> | undefined) ?? []
        for (const stmt of body) {
          const decl = stmt.type === 'ExportNamedDeclaration' && isNode(stmt.declaration) ? stmt.declaration : stmt
          const idName = (decl.id as AnyNode | undefined)?.name
          if (decl.type === 'TSTypeAliasDeclaration' && typeof idName === 'string') aliases.set(idName, decl)
        }
      },
      ArrowFunctionExpression: check,
      FunctionDeclaration: check,
      FunctionExpression: check,
      TSCallSignatureDeclaration: check,
      TSConstructSignatureDeclaration: check,
      TSConstructorType: check,
      TSDeclareFunction: check,
      TSEmptyBodyFunctionExpression: check,
      TSFunctionType: check,
      TSMethodSignature: check,
    }
  },
}

// --- 9. no-unknown-type-aliases --------------------------------------------------------------

const noUnknownTypeAliasesBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow type aliases whose resolved type is `unknown`.' },
    messages: {
      unknownAlias:
        'Type alias `{{alias}}` hides `unknown`. Keep `unknown` explicit at the parsing boundary or use a parsed domain type.',
    },
  },
  create(context: RuleContext) {
    return {
      Program(rawNode: AstNode) {
        const aliases = new Map<string, AnyNode>()
        const body = (asAny(rawNode).body as ReadonlyArray<AnyNode> | undefined) ?? []
        for (const stmt of body) {
          const decl = stmt.type === 'ExportNamedDeclaration' && isNode(stmt.declaration) ? stmt.declaration : stmt
          const idName = (decl.id as AnyNode | undefined)?.name
          if (decl.type === 'TSTypeAliasDeclaration' && typeof idName === 'string') aliases.set(idName, decl)
        }

        const resolvesToUnknown = (type: AnyNode, visited = new Set<string>()): boolean => {
          if (type.type === 'TSUnknownKeyword') return true
          if (type.type === 'TSParenthesizedType' && isNode(type.typeAnnotation)) {
            return resolvesToUnknown(type.typeAnnotation, visited)
          }
          const name = referencedAliasName(type)
          if (name === null || visited.has(name)) return false
          const alias = aliases.get(name)
          const hasParams = ((alias?.typeParameters as AnyNode | undefined)?.params as ReadonlyArray<unknown> | undefined)?.length
          if (alias === undefined || hasParams || !isNode(alias.typeAnnotation)) return false
          const next = new Set(visited)
          next.add(name)
          return resolvesToUnknown(alias.typeAnnotation, next)
        }

        for (const [aliasName, alias] of aliases) {
          if (!isNode(alias.typeAnnotation) || !resolvesToUnknown(alias.typeAnnotation, new Set([aliasName]))) continue
          context.report({ node: alias.id as unknown as AstNode, messageId: 'unknownAlias', data: { alias: aliasName } })
        }
      },
    }
  },
}

// --- 10. no-runtime-typeof -------------------------------------------------------------------

const containsUnknownOrAny = (type: AnyNode | null | undefined): boolean => {
  if (type === null || type === undefined) return false
  if (type.type === 'TSUnknownKeyword' || type.type === 'TSAnyKeyword') return true
  switch (type.type) {
    case 'TSArrayType':
      return isNode(type.elementType) && containsUnknownOrAny(type.elementType)
    case 'TSOptionalType':
    case 'TSParenthesizedType':
    case 'TSRestType':
    case 'TSTypeOperator':
      return isNode(type.typeAnnotation) && containsUnknownOrAny(type.typeAnnotation)
    case 'TSConditionalType':
      return (
        (isNode(type.checkType) && containsUnknownOrAny(type.checkType)) ||
        (isNode(type.extendsType) && containsUnknownOrAny(type.extendsType)) ||
        (isNode(type.trueType) && containsUnknownOrAny(type.trueType)) ||
        (isNode(type.falseType) && containsUnknownOrAny(type.falseType))
      )
    case 'TSIntersectionType':
    case 'TSUnionType':
      return ((type.types as ReadonlyArray<AnyNode> | undefined) ?? []).some(containsUnknownOrAny)
    case 'TSTupleType':
      return ((type.elementTypes as ReadonlyArray<AnyNode> | undefined) ?? []).some(containsUnknownOrAny)
    case 'TSTypeReference':
      return (((type.typeArguments as AnyNode | undefined)?.params as ReadonlyArray<AnyNode> | undefined) ?? []).some(
        containsUnknownOrAny,
      )
    default:
      return false
  }
}

const unwrapTypeofArg = (expr: AnyNode): AnyNode => {
  let current = expr
  while (
    (current.type === 'ParenthesizedExpression' || current.type === 'TSNonNullExpression' || current.type === 'ChainExpression') &&
    isNode(current.expression)
  ) {
    current = current.expression
  }
  return current
}

const containsUnknownAssertion = (expr: AnyNode): boolean => {
  const current = unwrapTypeofArg(expr)
  if ((current.type === 'TSAsExpression' || current.type === 'TSTypeAssertion') && isNode(current.expression)) {
    return (isNode(current.typeAnnotation) && containsUnknownOrAny(current.typeAnnotation)) || containsUnknownAssertion(current.expression)
  }
  return current.type === 'MemberExpression' && isNode(current.object) && current.object.type !== 'Super' && containsUnknownAssertion(current.object)
}

const rootIdentifier = (expr: AnyNode): AnyNode | null => {
  const current = unwrapTypeofArg(expr)
  if ((current.type === 'TSAsExpression' || current.type === 'TSTypeAssertion') && isNode(current.expression)) {
    return rootIdentifier(current.expression)
  }
  if (current.type === 'MemberExpression' && isNode(current.object)) {
    return current.object.type === 'Super' ? null : rootIdentifier(current.object)
  }
  return current.type === 'Identifier' ? current : null
}

const noRuntimeTypeofBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow runtime `typeof` checks on unparsed values; decode at the I/O boundary.' },
    messages: {
      runtimeTypeof:
        'A `typeof` check narrows a representation without establishing its contract. Parse input at its I/O boundary, then branch on the domain value.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          allowInTypeGuards: { type: 'boolean' },
          allowInBoundaryFunctions: { type: 'boolean' },
          checkUnknownOnly: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context: RuleContext) {
    const isInsideTypeGuard = (node: AnyNode): boolean => {
      let current = node.parent
      while (current !== null && current !== undefined && current.type !== 'Program') {
        if (isRuntimeFunction(current)) {
          return ((current.returnType as AnyNode | undefined)?.typeAnnotation as AnyNode | undefined)?.type === 'TSTypePredicate'
        }
        current = current.parent
      }
      return false
    }

    const isInsideUnknownBoundary = (node: AnyNode): boolean => {
      let current = node.parent
      while (current !== null && current !== undefined && current.type !== 'Program') {
        if (isRuntimeFunction(current)) {
          return ((current.params as ReadonlyArray<AnyNode> | undefined) ?? []).some((p) => {
            const ann = parameterAnnotation(p)?.typeAnnotation
            return isNode(ann) && containsUnknownOrAny(ann)
          })
        }
        current = current.parent
      }
      return false
    }

    const operatesOnUnknown = (expr: AnyNode): boolean => {
      const current = unwrapTypeofArg(expr)
      if (containsUnknownAssertion(current)) return true
      const id = rootIdentifier(current)
      if (id === null) return false
      const variable = resolveVariable(context.sourceCode, id)
      if (variable === null) return false
      return variable.identifiers.some((ident) => {
        const ann = (ident.typeAnnotation as AnyNode | undefined)?.typeAnnotation
        return isNode(ann) && containsUnknownOrAny(ann)
      })
    }

    return {
      UnaryExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (node.operator !== 'typeof' || !isNode(node.argument)) return
        const opts = optObj(context)
        if (opts.allowInTypeGuards === true && isInsideTypeGuard(node)) return
        if (opts.allowInBoundaryFunctions === true && isInsideUnknownBoundary(node)) return
        if (opts.checkUnknownOnly === true && !operatesOnUnknown(node.argument)) return
        context.report({ node: rawNode, messageId: 'runtimeTypeof' })
      },
    }
  },
}

// --- 11. no-shape-in-symbol-names ------------------------------------------------------------

const isPropertyKeyOrExternalMember = (node: AnyNode): boolean => {
  const parent = node.parent
  if (parent === null || parent === undefined) return false
  if (parent.type === 'MemberExpression' && parent.property === node && parent.computed === false) return true
  if (parent.type === 'TSQualifiedName' && parent.right === node) return true
  if (
    (parent.type === 'MethodDefinition' ||
      parent.type === 'PropertyDefinition' ||
      parent.type === 'TSMethodSignature' ||
      parent.type === 'TSPropertySignature') &&
    parent.key === node &&
    parent.computed !== true
  ) {
    return true
  }
  if (parent.type === 'Property' && parent.key === node && parent.computed === false && parent.shorthand === false) {
    return true
  }
  if (parent.type === 'ImportSpecifier' && parent.imported === node && parent.local !== node) return true
  if (parent.type === 'ExportSpecifier' && parent.exported === node && parent.local !== node) return true
  if (
    parent.type === 'ExportSpecifier' &&
    parent.local === node &&
    parent.exported !== node &&
    (parent.exported as AnyNode | undefined)?.type === 'Identifier' &&
    (parent.exported as AnyNode).name !== node.name &&
    parent.parent?.type === 'ExportNamedDeclaration' &&
    parent.parent.source !== null
  ) {
    return true
  }
  return (parent.type === 'JSXAttribute' && parent.name === node) || (parent.type === 'JSXMemberExpression' && parent.property === node)
}

const noShapeInSymbolNamesBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow the substring "shape" in JS/TS/JSX symbol names.' },
    messages: {
      forbiddenSymbolName: 'Rename symbol "{{name}}" for its domain role; "shape" describes structure rather than ownership.',
    },
  },
  create(context: RuleContext) {
    const check = (rawNode: AstNode) => {
      const node = asAny(rawNode)
      if (typeof node.name !== 'string' || !node.name.toLowerCase().includes('shape')) return
      if (isPropertyKeyOrExternalMember(node)) return
      context.report({ node: rawNode, messageId: 'forbiddenSymbolName', data: { name: node.name } })
    }
    return { Identifier: check, PrivateIdentifier: check, JSXIdentifier: check }
  },
}

// --- 12. no-unsafe-dictionary-type -----------------------------------------------------------

const TYPE_NODE_KINDS = new Set([
  'TSAnyKeyword',
  'TSArrayType',
  'TSBigIntKeyword',
  'TSBooleanKeyword',
  'TSConditionalType',
  'TSConstructorType',
  'TSFunctionType',
  'TSImportType',
  'TSIndexedAccessType',
  'TSInferType',
  'TSIntersectionType',
  'TSIntrinsicKeyword',
  'TSLiteralType',
  'TSMappedType',
  'TSNamedTupleMember',
  'TSNeverKeyword',
  'TSNullKeyword',
  'TSNumberKeyword',
  'TSObjectKeyword',
  'TSParenthesizedType',
  'TSStringKeyword',
  'TSSymbolKeyword',
  'TSTemplateLiteralType',
  'TSThisType',
  'TSTupleType',
  'TSTypeLiteral',
  'TSTypeOperator',
  'TSTypePredicate',
  'TSTypeQuery',
  'TSTypeReference',
  'TSUndefinedKeyword',
  'TSUnionType',
  'TSUnknownKeyword',
  'TSVoidKeyword',
])

const isInsideKind = (node: AnyNode, kind: string): boolean => {
  let current = node.parent
  while (current !== null && current !== undefined && current.type !== 'Program') {
    if (current.type === kind) return true
    current = current.parent
  }
  return false
}

const noUnsafeDictionaryTypeBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow object-dictionary contracts whose value type is `any`, `object`, `{}`, or a union containing them.' },
    messages: {
      unsafeDictionary:
        "This dictionary's {{value}} value type gives callers no concrete value contract. Use a schema-derived value type or `Record<string, unknown>` at a parsing boundary.",
    },
  },
  create(context: RuleContext) {
    let environment: TypeEnvironment | null = null

    const shouldReport = (node: AnyNode, env: TypeEnvironment): string | null => {
      if (isInsideKind(node, 'TSTypeParameter')) return null
      if (
        node.type === 'TSTypeReference' &&
        (((node.typeArguments as AnyNode | undefined)?.params as ReadonlyArray<unknown> | undefined)?.length ?? 0) === 0
      ) {
        const name = typeReferenceName(node)
        if (name !== null && env.aliases.has(name) && !isInsideKind(node, 'TSTypeAliasDeclaration')) return null
      }
      const unsafe = classifyUnsafeDictionary(node, env)
      if (unsafe === null || unsafe.unsafeValue === 'unknown') return null
      let current = node.parent
      while (current !== null && current !== undefined && current.type !== 'Program') {
        if (TYPE_NODE_KINDS.has(current.type)) {
          const ancestor = classifyUnsafeDictionary(current, env)
          if (ancestor !== null && ancestor.unsafeValue !== 'unknown') return null
        }
        current = current.parent
      }
      return unsafe.unsafeValue
    }

    const reportIfUnsafe = (rawNode: AstNode) => {
      if (environment === null) return
      const value = shouldReport(asAny(rawNode), environment)
      if (value !== null) context.report({ node: rawNode, messageId: 'unsafeDictionary', data: { value } })
    }

    return {
      Program(rawNode: AstNode) {
        environment = createTypeEnvironment(asAny(rawNode))
      },
      TSTypeReference: reportIfUnsafe,
      TSTypeLiteral: reportIfUnsafe,
      TSMappedType: reportIfUnsafe,
      TSIndexSignature(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (environment === null || isInsideKind(node, 'TSTypeParameter') || node.parent?.type === 'TSTypeLiteral') return
        const val = (node.typeAnnotation as AnyNode | undefined)?.typeAnnotation
        if (!isNode(val)) return
        const unsafe = classifyUnsafeDictionaryValue(val, environment)
        if (unsafe !== null && unsafe.unsafeValue !== 'unknown') {
          context.report({ node: rawNode, messageId: 'unsafeDictionary', data: { value: unsafe.unsafeValue } })
        }
      },
    }
  },
}

// --- 13. no-known-value-widening -------------------------------------------------------------

const unwrapFull = (expr: AnyNode): AnyNode => {
  let current = expr
  while (
    (current.type === 'ParenthesizedExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'TSTypeAssertion' ||
      current.type === 'TSNonNullExpression') &&
    isNode(current.expression)
  ) {
    current = current.expression
  }
  return current
}

const varDeclaratorOf = (variable: ScopeVariable): AnyNode | null => {
  if (variable.defs.length !== 1) return null
  const [def] = variable.defs
  return def?.type === 'Variable' && def.node.type === 'VariableDeclarator' ? asAny(def.node) : null
}

const noKnownValueWideningBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow syntactically known values flowing into explicitly broad target types.' },
    messages: {
      widening:
        'The explicit {{target}} type on {{subject}} discards known type evidence. Keep inference, validate with `satisfies`, or use a named domain type.',
    },
  },
  create(context: RuleContext) {
    let environment: TypeEnvironment | null = null

    const hasKnownEvidence = (expr: AnyNode, visited = new Set<ScopeVariable>()): boolean => {
      if (isKnownEvidenceExpression(expr)) return true
      const unwrapped = unwrapFull(expr)
      if (unwrapped.type !== 'Identifier') return false
      const variable = resolveVariable(context.sourceCode, unwrapped)
      if (variable === null || visited.has(variable)) return false
      const declarator = varDeclaratorOf(variable)
      if (
        declarator === null ||
        !isNode(declarator.init) ||
        declarator.parent?.type !== 'VariableDeclaration' ||
        declarator.parent.kind !== 'const' ||
        !variable.references.every((ref) => ref.init === true || !ref.isWrite())
      ) {
        return false
      }
      visited.add(variable)
      return hasKnownEvidence(declarator.init, visited)
    }

    const reportFlow = (expr: AnyNode, destination: WideningTarget | null, subject: string) => {
      if (destination === null || expr.type === 'TSSatisfiesExpression') return
      const unwrapped = unwrapFull(expr)
      if (
        (destination.kind === 'open dictionary' || destination.kind === 'generic container') &&
        unwrapped.type === 'ObjectExpression' &&
        ((unwrapped.properties as ReadonlyArray<unknown> | undefined)?.length ?? 0) === 0
      ) {
        return
      }
      if (!hasKnownEvidence(expr)) return
      context.report({ node: expr as unknown as AstNode, messageId: 'widening', data: { subject, target: destination.kind } })
    }

    const targetFromAnn = (ann: unknown): WideningTarget | null => {
      if (environment === null || !isNode(ann) || !isNode(ann.typeAnnotation)) return null
      return classifyWideningTarget(ann.typeAnnotation, environment)
    }

    const checkAssertion = (rawNode: AstNode) => {
      const node = asAny(rawNode)
      if (environment === null || isTypeAssertion(node.parent) || hasSafetyComment(context.sourceCode, node)) return
      if (!isNode(node.expression) || !isNode(node.typeAnnotation)) return
      reportFlow(node.expression, classifyWideningTarget(node.typeAnnotation, environment), 'assertion')
    }

    return {
      Program(rawNode: AstNode) {
        environment = createTypeEnvironment(asAny(rawNode))
      },
      VariableDeclarator(rawNode: AstNode) {
        const node = asAny(rawNode)
        const id = node.id as AnyNode | undefined
        if (!isNode(node.init) || id?.type !== 'Identifier' || typeof id.name !== 'string') return
        reportFlow(node.init, targetFromAnn(id.typeAnnotation), `binding \`${id.name}\``)
      },
      PropertyDefinition(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (!isNode(node.value) || !isNode(node.key)) return
        const keyText =
          (node.key.type === 'Identifier' || node.key.type === 'PrivateIdentifier') && typeof node.key.name === 'string'
            ? node.key.name
            : node.key.type === 'Literal'
              ? String(node.key.value)
              : context.sourceCode.getText(node.key as unknown as AstNode)
        reportFlow(node.value, targetFromAnn(node.typeAnnotation), `property \`${keyText}\``)
      },
      AccessorProperty(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (!isNode(node.value) || !isNode(node.key)) return
        const keyText =
          (node.key.type === 'Identifier' || node.key.type === 'PrivateIdentifier') && typeof node.key.name === 'string'
            ? node.key.name
            : context.sourceCode.getText(node.key as unknown as AstNode)
        reportFlow(node.value, targetFromAnn(node.typeAnnotation), `property \`${keyText}\``)
      },
      AssignmentExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (node.operator !== '=' || !isNode(node.left) || node.left.type !== 'Identifier' || !isNode(node.right)) return
        const variable = resolveVariable(context.sourceCode, node.left)
        if (variable === null) return
        const declarator = varDeclaratorOf(variable)
        const id = declarator?.id as AnyNode | undefined
        if (id?.type !== 'Identifier' || typeof id.name !== 'string') return
        reportFlow(node.right, targetFromAnn(id.typeAnnotation), `binding \`${id.name}\``)
      },
      TSAsExpression: checkAssertion,
      TSTypeAssertion: checkAssertion,
    }
  },
}

// --- 14. no-widen-then-assert ----------------------------------------------------------------

const FN_BOUNDARY_TYPES = new Set([
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression',
  'TSDeclareFunction',
  'TSEmptyBodyFunctionExpression',
])

const unwrapTypeParens = (type: AnyNode): AnyNode => {
  let current = type
  while (current.type === 'TSParenthesizedType' && isNode(current.typeAnnotation)) current = current.typeAnnotation
  return current
}

const isUnknownOrAny = (type: AnyNode): boolean => {
  const u = unwrapTypeParens(type)
  return u.type === 'TSUnknownKeyword' || u.type === 'TSAnyKeyword'
}

const isBroadKey = (type: AnyNode): boolean => {
  const u = unwrapTypeParens(type)
  if (u.type === 'TSStringKeyword' || u.type === 'TSNumberKeyword' || u.type === 'TSSymbolKeyword') return true
  if (u.type === 'TSUnionType') return ((u.types as ReadonlyArray<AnyNode> | undefined) ?? []).every(isBroadKey)
  return u.type === 'TSTypeReference' && typeReferenceName(u) === 'PropertyKey'
}

const isBroadRecord = (type: AnyNode): boolean => {
  const u = unwrapTypeParens(type)
  if (u.type === 'TSTypeReference') {
    const name = typeReferenceName(u)
    const params = ((u.typeArguments as AnyNode | undefined)?.params as ReadonlyArray<AnyNode> | undefined) ?? []
    if (name === 'Readonly') return params[0] !== undefined && isBroadRecord(params[0])
    if (name !== 'Record') return false
    return params.length === 2 && params[0] !== undefined && params[1] !== undefined && isBroadKey(params[0]) && isUnknownOrAny(params[1])
  }
  if (u.type !== 'TSTypeLiteral') return false
  const members = (u.members as ReadonlyArray<AnyNode> | undefined) ?? []
  if (members.length !== 1 || members[0]?.type !== 'TSIndexSignature') return false
  const sigParams = (members[0].parameters as ReadonlyArray<AnyNode> | undefined) ?? []
  const keyType = (sigParams[0]?.typeAnnotation as AnyNode | undefined)?.typeAnnotation
  const valType = (members[0].typeAnnotation as AnyNode | undefined)?.typeAnnotation
  return sigParams.length === 1 && isNode(keyType) && isNode(valType) && isBroadKey(keyType) && isUnknownOrAny(valType)
}

const broadKind = (type: AnyNode): 'top' | 'object' | 'record' | null => {
  const u = unwrapTypeParens(type)
  if (u.type === 'TSUnknownKeyword' || u.type === 'TSAnyKeyword') return 'top'
  if (u.type === 'TSObjectKeyword') return 'object'
  return isBroadRecord(u) ? 'record' : null
}

const isDefinitelyObject = (type: AnyNode): boolean => {
  const u = unwrapTypeParens(type)
  switch (u.type) {
    case 'TSArrayType':
    case 'TSConstructorType':
    case 'TSFunctionType':
    case 'TSMappedType':
    case 'TSObjectKeyword':
    case 'TSTupleType':
      return true
    case 'TSTypeLiteral':
      return ((u.members as ReadonlyArray<unknown> | undefined)?.length ?? 0) > 0
    case 'TSIntersectionType':
      return ((u.types as ReadonlyArray<AnyNode> | undefined) ?? []).every(isDefinitelyObject)
    case 'TSTypeOperator':
      return u.operator === 'readonly' && isNode(u.typeAnnotation) && isDefinitelyObject(u.typeAnnotation)
    default:
      return false
  }
}

const isNarrowerRecord = (type: AnyNode): boolean => {
  const u = unwrapTypeParens(type)
  if (u.type === 'TSTypeLiteral') {
    return ((u.members as ReadonlyArray<AnyNode> | undefined) ?? []).some((m) => m.type !== 'TSIndexSignature')
  }
  if (u.type !== 'TSTypeReference') return false
  const name = typeReferenceName(u)
  const params = ((u.typeArguments as AnyNode | undefined)?.params as ReadonlyArray<AnyNode> | undefined) ?? []
  if (name === 'Readonly') return params[0] !== undefined && isNarrowerRecord(params[0])
  return name === 'Record' && params.length === 2 && params[1] !== undefined && !isUnknownOrAny(params[1])
}

const fnBoundary = (node: AnyNode): AnyNode | null => {
  let current = node.parent
  while (current !== null && current !== undefined && current.type !== 'Program') {
    if (FN_BOUNDARY_TYPES.has(current.type)) return current
    current = current.parent
  }
  return null
}

const noWidenThenAssertBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow local `const` flows that widen a known value before asserting it back to a narrower type.' },
    messages: {
      widenThenAssert:
        'Binding "{{name}}" discards type evidence and later recreates it with an assertion. Keep the precise type from initialization through use.',
    },
  },
  create(context: RuleContext) {
    const resolveVar = (ident: AnyNode): ScopeVariable | null => {
      const scopes = context.sourceCode.scopeManager?.scopes ?? []
      const s = nodeStart(ident)
      const e = nodeEnd(ident)
      for (const scope of scopes) {
        const ref = scope.references.find((c) => (c.identifier.start ?? 0) === s && (c.identifier.end ?? 0) === e)
        if (ref !== undefined) return ref.resolved
      }
      return resolveVariable(context.sourceCode, ident)
    }

    const evidenceOf = (
      expr: AnyNode,
      boundary: AnyNode | null,
      visited: ReadonlySet<ScopeVariable>,
    ): { readonly type: AnyNode | null } | null => {
      const u = unwrapParens(expr)
      if (isTypeAssertion(u) && isNode(u.typeAnnotation)) {
        return broadKind(u.typeAnnotation) !== null ? null : { type: u.typeAnnotation }
      }
      if (
        u.type === 'Literal' ||
        u.type === 'TemplateLiteral' ||
        u.type === 'ArrayExpression' ||
        u.type === 'ArrowFunctionExpression' ||
        u.type === 'ClassExpression' ||
        u.type === 'FunctionExpression' ||
        u.type === 'NewExpression' ||
        u.type === 'ObjectExpression'
      ) {
        return { type: null }
      }
      if (u.type !== 'Identifier') return null
      const variable = resolveVar(u)
      if (variable === null || visited.has(variable)) return null
      const annotatedIdent = variable.identifiers.find((id) => id.typeAnnotation != null)
      const ann = (annotatedIdent?.typeAnnotation as AnyNode | undefined)?.typeAnnotation
      if (isNode(ann) && annotatedIdent !== undefined) {
        if (fnBoundary(asAny(annotatedIdent)) !== boundary || broadKind(ann) !== null) return null
        return { type: ann }
      }
      const decl = varDeclaratorOf(variable)
      if (
        decl === null ||
        decl.parent?.type !== 'VariableDeclaration' ||
        decl.parent.kind !== 'const' ||
        !isNode(decl.init) ||
        variable.references.some((r) => r.isWrite() && r.init !== true) ||
        fnBoundary(decl) !== boundary
      ) {
        return null
      }
      return evidenceOf(decl.init, boundary, new Set([...visited, variable]))
    }

    const check = (rawNode: AstNode) => {
      const node = asAny(rawNode)
      if (!isNode(node.expression) || !isNode(node.typeAnnotation)) return
      const expr = unwrapParens(node.expression)
      if (expr.type !== 'Identifier' || typeof expr.name !== 'string') return
      const variable = resolveVar(expr)
      if (variable === null) return
      const decl = varDeclaratorOf(variable)
      if (
        decl === null ||
        decl.parent?.type !== 'VariableDeclaration' ||
        decl.parent.kind !== 'const' ||
        (decl.id as AnyNode | undefined)?.type !== 'Identifier' ||
        !isNode(decl.init) ||
        variable.references.some((r) => r.isWrite() && r.init !== true)
      ) {
        return
      }
      const boundary = fnBoundary(decl)
      if (nodeStart(node) <= nodeEnd(decl) || fnBoundary(node) !== boundary) return
      const declaredType = ((decl.id as AnyNode).typeAnnotation as AnyNode | undefined)?.typeAnnotation
      const initUnwrapped = unwrapParens(decl.init)
      const initAssertion = isTypeAssertion(initUnwrapped) ? initUnwrapped : null
      const initBroad = initAssertion !== null && isNode(initAssertion.typeAnnotation) ? broadKind(initAssertion.typeAnnotation) : null
      const declBroad = isNode(declaredType) ? broadKind(declaredType) : null
      const kind = declBroad ?? initBroad
      if (kind === null) return
      const origExpr = initAssertion !== null && initBroad !== null && isNode(initAssertion.expression)
        ? unwrapParens(initAssertion.expression)
        : decl.init
      const ev = evidenceOf(origExpr, boundary, new Set([variable]))
      if (ev === null) return
      const target = node.typeAnnotation
      if (broadKind(target) !== null) return
      const sameSyntax =
        ev.type !== null &&
        context.sourceCode.text.slice(nodeStart(unwrapTypeParens(ev.type)), nodeEnd(unwrapTypeParens(ev.type))).replaceAll(/\s+/gu, '') ===
          context.sourceCode.text.slice(nodeStart(unwrapTypeParens(target)), nodeEnd(unwrapTypeParens(target))).replaceAll(/\s+/gu, '')
      const narrower =
        kind === 'top' ||
        sameSyntax ||
        (kind === 'object' ? isDefinitelyObject(target) : isNarrowerRecord(target))
      if (!narrower) return
      context.report({ node: rawNode, messageId: 'widenThenAssert', data: { name: expr.name } })
    }

    return { TSAsExpression: check, TSTypeAssertion: check }
  },
}

// --- 15. require-safety-comment-for-type-assertion -------------------------------------------

const unwrapSafe = (expr: AnyNode): AnyNode => {
  let current = expr
  while ((current.type === 'ParenthesizedExpression' || current.type === 'TSNonNullExpression') && isNode(current.expression)) {
    current = current.expression
  }
  return current
}

const isJsonParse = (expr: AnyNode): boolean => {
  const c = unwrapSafe(expr)
  const callee = c.callee as AnyNode | undefined
  return (
    c.type === 'CallExpression' &&
    callee?.type === 'MemberExpression' &&
    callee.computed !== true &&
    (callee.object as AnyNode | undefined)?.type === 'Identifier' &&
    (callee.object as AnyNode).name === 'JSON' &&
    (callee.property as AnyNode | undefined)?.type === 'Identifier' &&
    (callee.property as AnyNode).name === 'parse'
  )
}

const requireSafetyCommentBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Require a nearby `SAFETY:` comment for unsafe or non-const TypeScript type assertions.' },
    messages: {
      missingSafetyComment:
        'This type assertion has no `SAFETY:` justification. State the checked invariant immediately before the assertion or its containing statement.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          check: { enum: ['all', 'unsafe'] },
          allowFileSafetyComment: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context: RuleContext) {
    const checkAssertion = (rawNode: AstNode) => {
      const node = asAny(rawNode)
      if (!isNode(node.expression) || !isNode(node.typeAnnotation)) return
      const opts = optObj(context)
      const unsafeOnly = opts.check === 'unsafe'
      const allowFile = opts.allowFileSafetyComment === true
      const inner = unwrapSafe(node.expression)
      const isHighRisk =
        isTypeAssertion(inner) ||
        (isJsonParse(inner) && unwrapTypeParens(node.typeAnnotation).type !== 'TSUnknownKeyword')
      if (
        isConstAssertion(node) ||
        (unsafeOnly && !isHighRisk) ||
        (allowFile && context.sourceCode.getAllComments().some((c) => /\bSAFETY-FILE\s*:/u.test(c.value))) ||
        hasSafetyComment(context.sourceCode, node)
      ) {
        return
      }
      context.report({ node: rawNode, messageId: 'missingSafetyComment' })
    }
    return { TSAsExpression: checkAssertion, TSTypeAssertion: checkAssertion }
  },
}

export const ANTI_SLOP_PLUGIN_NAME = 'anti-slop'

export const antiSlopRules: Readonly<Record<string, LintRule>> = {
  'no-chained-type-assertions': withRatchet('anti-slop/no-chained-type-assertions', noChainedTypeAssertionsBase),
  'no-conditional-empty-object-spread': withRatchet('anti-slop/no-conditional-empty-object-spread', noConditionalEmptyObjectSpreadBase),
  'no-known-value-widening': withRatchet('anti-slop/no-known-value-widening', noKnownValueWideningBase),
  'no-module-mocking': withRatchet('anti-slop/no-module-mocking', noModuleMockingBase),
  'no-object-parameters': withRatchet('anti-slop/no-object-parameters', noObjectParametersBase),
  'no-reflect-apply': withRatchet('anti-slop/no-reflect-apply', noReflectApplyBase),
  'no-reflect-get': withRatchet('anti-slop/no-reflect-get', noReflectGetBase),
  'no-runtime-typeof': withRatchet('anti-slop/no-runtime-typeof', noRuntimeTypeofBase),
  'no-shape-in-symbol-names': withRatchet('anti-slop/no-shape-in-symbol-names', noShapeInSymbolNamesBase),
  'no-unknown-parameters': withRatchet('anti-slop/no-unknown-parameters', noUnknownParametersBase),
  'no-unknown-returns': withRatchet('anti-slop/no-unknown-returns', noUnknownReturnsBase),
  'no-unknown-type-aliases': withRatchet('anti-slop/no-unknown-type-aliases', noUnknownTypeAliasesBase),
  'no-unsafe-dictionary-type': withRatchet('anti-slop/no-unsafe-dictionary-type', noUnsafeDictionaryTypeBase),
  'no-widen-then-assert': withRatchet('anti-slop/no-widen-then-assert', noWidenThenAssertBase),
  'require-safety-comment-for-type-assertion': withRatchet(
    'anti-slop/require-safety-comment-for-type-assertion',
    requireSafetyCommentBase,
  ),
}

const antiSlopPlugin = {
  meta: { name: ANTI_SLOP_PLUGIN_NAME },
  rules: antiSlopRules,
}

export default antiSlopPlugin

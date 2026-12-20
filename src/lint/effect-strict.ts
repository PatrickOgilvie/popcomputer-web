/**
 * `effect-strict`: Oxlint/ESLint plugin for syntax-level Effect conventions.
 *
 * Adapted from Maple's `effect-strict` + portable Effect rules from `maple.mjs`:
 * - `no-try-catch`: failures go through Effect's typed error channel, not exceptions
 * - `no-effect-die`: disallow `Effect.die` unless justified
 * - `no-effect-or-die`: disallow `Effect/Layer/Stream.orDie` / `orDieWith` where typed errors belong
 * - `no-throw-in-effect`: disallow `throw` inside `Effect.gen`/`Effect.fn`/Effect callbacks (exempts `Effect.try`/`tryPromise`)
 * - `no-yield-in-loop`: disallow `yield*` inside `for`/`while` loops in Effect generators
 * - `no-date-parse`: disallow `Date.parse`, which reads zone-less timestamps in host timezone
 * - `no-record-string-any`: disallow `Record<string, any>` and `{ [key: string]: any }` (except generic constraints)
 * - `no-react-use-effect`: disallow direct `React.useEffect` imports/calls outside `allowFiles`
 * - `no-manual-undefined-map`: autofixable `Option` mapping over hand-written `undefined` ternaries/spreads
 */

import type { AstNode, LintRule, RuleContext } from './ast.js'
import { withRatchet } from './ratchet.js'
import { noManualUndefinedMap } from './undefined-map.js'

type AnyNode = Record<string, unknown> & { readonly type: string; readonly parent?: AnyNode | null }
const asAny = (node: unknown): AnyNode => node as AnyNode

const memberRule = ({
  object,
  property,
  description,
  message,
  type = 'problem',
}: {
  readonly object: string
  readonly property: string
  readonly description: string
  readonly message: string
  readonly type?: 'problem' | 'suggestion'
}): LintRule => ({
  meta: { type, docs: { description }, messages: { banned: message } },
  create(context: RuleContext) {
    return {
      MemberExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (node.computed === true) return
        const obj = node.object as AnyNode | undefined
        const prop = node.property as AnyNode | undefined
        if (obj?.type !== 'Identifier' || obj.name !== object) return
        if (prop?.type !== 'Identifier' || prop.name !== property) return
        context.report({ node: rawNode, messageId: 'banned' })
      },
    }
  },
})

const noTryCatchBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: "Disallow `try`/`catch`/`finally` in favour of Effect's typed error channel." },
    messages: {
      noTryCatch:
        'Do not use `try`/`catch`. A thrown exception escapes the typed error channel and flattens failures. Use `Effect.try`/`Effect.tryPromise`, `Schema.fromJsonString`, `Schema.decodeUnknown{Effect,Option,Sync}`, `Effect.catch`/`catchTag`, and `Effect.ensuring`/`Effect.addFinalizer`.',
    },
  },
  create(context: RuleContext) {
    return {
      TryStatement(rawNode: AstNode) {
        context.report({ node: rawNode, messageId: 'noTryCatch' })
      },
    }
  },
}

const noEffectDieBase = memberRule({
  object: 'Effect',
  property: 'die',
  description: 'Disallow `Effect.die`, which converts a typed failure into a defect.',
  message:
    'Do not `Effect.die`. Killing a typed failure discards the tagged-error contract. Use `Effect.mapError` into a declared failure, or narrow the producer channel.',
})

const OR_DIE_OBJECTS = new Set(['Effect', 'Layer', 'Stream'])
const OR_DIE_MEMBERS = new Set(['orDie', 'orDieWith'])

const noEffectOrDieBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow `orDie`, which converts every typed failure into a defect.' },
    messages: {
      banned:
        'Do not `orDie`. Every typed failure becomes an untyped defect. Map into a declared failure with `Effect.mapError`, or use it only at an explicit boundary where failure is genuinely unrecoverable.',
    },
  },
  create(context: RuleContext) {
    return {
      MemberExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (node.computed === true) return
        const obj = node.object as AnyNode | undefined
        const prop = node.property as AnyNode | undefined
        if (obj?.type !== 'Identifier' || typeof obj.name !== 'string' || !OR_DIE_OBJECTS.has(obj.name)) return
        if (prop?.type !== 'Identifier' || typeof prop.name !== 'string' || !OR_DIE_MEMBERS.has(prop.name)) return
        context.report({ node: rawNode, messageId: 'banned' })
      },
    }
  },
}

const LOOP_TYPES = new Set(['ForStatement', 'ForOfStatement', 'ForInStatement', 'WhileStatement', 'DoWhileStatement'])
const FUNCTION_TYPES = new Set(['FunctionExpression', 'FunctionDeclaration', 'ArrowFunctionExpression'])
const EFFECT_GEN_MEMBERS = new Set(['gen', 'fn', 'fnUntraced'])

const isEffectGenCallee = (callee: AnyNode | undefined): boolean => {
  const target = callee?.type === 'CallExpression' ? (callee.callee as AnyNode | undefined) : callee
  return (
    target?.type === 'MemberExpression' &&
    target.computed !== true &&
    (target.object as AnyNode | undefined)?.type === 'Identifier' &&
    (target.object as AnyNode).name === 'Effect' &&
    (target.property as AnyNode | undefined)?.type === 'Identifier' &&
    typeof (target.property as AnyNode).name === 'string' &&
    EFFECT_GEN_MEMBERS.has(String((target.property as AnyNode).name))
  )
}

const noYieldInLoopBase: LintRule = {
  meta: {
    type: 'suggestion',
    docs: { description: "Disallow `yield*` inside loops in Effect generators; use Effect's iteration combinators." },
    messages: {
      noYieldInLoop:
        'Do not `yield*` inside a `for`/`while` loop in Effect code. Use `Effect.forEach(items, f, { discard: true })` (with `concurrency` when steps are independent) or `Effect.iterate`/`Effect.loop`/`Effect.whileLoop`.',
    },
  },
  create(context: RuleContext) {
    return {
      YieldExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (node.delegate !== true) return
        let child = node
        let inLoopBody = false
        for (let current = node.parent; current !== null && current !== undefined; child = current, current = current.parent) {
          if (LOOP_TYPES.has(current.type) && child === current.body) inLoopBody = true
          if (!FUNCTION_TYPES.has(current.type)) continue
          if (!inLoopBody || current.generator !== true) return
          const call = current.parent
          if (call?.type !== 'CallExpression' || !isEffectGenCallee(call.callee as AnyNode | undefined)) return
          context.report({ node: rawNode, messageId: 'noYieldInLoop' })
          return
        }
      },
    }
  },
}

const EFFECT_MODULES = new Set(['Effect', 'Layer', 'Stream', 'Schedule', 'STM'])
const TRY_MEMBERS = new Set(['try', 'tryPromise'])

const effectMember = (callee: AnyNode | undefined): string | undefined =>
  callee?.type === 'MemberExpression' &&
  callee.computed !== true &&
  (callee.object as AnyNode | undefined)?.type === 'Identifier' &&
  typeof (callee.object as AnyNode).name === 'string' &&
  EFFECT_MODULES.has(String((callee.object as AnyNode).name)) &&
  (callee.property as AnyNode | undefined)?.type === 'Identifier' &&
  typeof (callee.property as AnyNode).name === 'string'
    ? String((callee.property as AnyNode).name)
    : undefined

const isEffectCode = (fn: AnyNode): boolean => {
  const parent = fn.parent
  if (parent?.type === 'CallExpression' && ((parent.arguments as ReadonlyArray<unknown> | undefined) ?? []).includes(fn)) {
    const callee = parent.callee as AnyNode | undefined
    if (fn.generator === true) {
      const target = callee?.type === 'CallExpression' ? (callee.callee as AnyNode | undefined) : callee
      const member = effectMember(target)
      return member === 'gen' || member === 'fn' || member === 'fnUntraced'
    }
    const member = effectMember(callee)
    return member !== undefined && !TRY_MEMBERS.has(member)
  }
  if (parent?.type === 'Property' && parent.value === fn && parent.parent?.type === 'ObjectExpression') {
    const call = parent.parent.parent
    if (call?.type !== 'CallExpression' || !((call.arguments as ReadonlyArray<unknown> | undefined) ?? []).includes(parent.parent)) {
      return false
    }
    const member = effectMember(call.callee as AnyNode | undefined)
    return member !== undefined && !TRY_MEMBERS.has(member) && fn.generator !== true
  }
  return false
}

const noThrowInEffectBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow `throw` inside Effect generators and Effect callbacks.' },
    messages: {
      noThrowInEffect:
        'Do not `throw` in Effect code: it becomes an untyped defect invisible in the signature. Return `yield* new MyError(...)` (or `Effect.fail`) with a `Schema.TaggedError`, or wrap throwing APIs with `Effect.try({ try, catch })`.',
    },
  },
  create(context: RuleContext) {
    return {
      ThrowStatement(rawNode: AstNode) {
        const node = asAny(rawNode)
        for (let current = node.parent; current !== null && current !== undefined; current = current.parent) {
          if (!FUNCTION_TYPES.has(current.type)) continue
          if (isEffectCode(current)) context.report({ node: rawNode, messageId: 'noThrowInEffect' })
          return
        }
      },
    }
  },
}

const noDateParseBase = memberRule({
  object: 'Date',
  property: 'parse',
  description: 'Disallow `Date.parse`, which reads zone-less timestamps in the host timezone.',
  message:
    'Do not use `Date.parse`. A timestamp without a zone is parsed in the host timezone. Decode to `DateTime.Utc` with `Schema.DateTimeUtcFromString` / `DateTime.make`, or parse explicitly as UTC.',
})

const isStringToAnyIndexSignature = (members: ReadonlyArray<AnyNode> | undefined): boolean => {
  if (members === undefined || members.length !== 1) return false
  const first = members[0]
  if (first?.type !== 'TSIndexSignature') return false
  const params = first.parameters as ReadonlyArray<AnyNode> | undefined
  if (params === undefined || params.length !== 1) return false
  const paramType = (params[0]?.typeAnnotation as AnyNode | undefined)?.typeAnnotation as AnyNode | undefined
  const valueType = (first.typeAnnotation as AnyNode | undefined)?.typeAnnotation as AnyNode | undefined
  return paramType?.type === 'TSStringKeyword' && valueType?.type === 'TSAnyKeyword'
}

const noRecordStringAnyBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow `Record<string, any>` and its index-signature equivalent.' },
    messages: {
      noRecordStringAny:
        'Do not use `Record<string, any>`: an open key set whose values are unchecked. Use `Record<string, unknown>` at a boundary, or model it with an interface / `Schema.Struct`.',
    },
  },
  create(context: RuleContext) {
    const constraints = new Set<unknown>()
    const report = (rawNode: AstNode) => {
      if (constraints.has(rawNode)) return
      context.report({ node: rawNode, messageId: 'noRecordStringAny' })
    }
    return {
      TSTypeParameter(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (node.constraint !== undefined && node.constraint !== null) constraints.add(node.constraint)
      },
      TSTypeReference(rawNode: AstNode) {
        const node = asAny(rawNode)
        const typeName = node.typeName as AnyNode | undefined
        if (typeName?.type !== 'Identifier' || typeName.name !== 'Record') return
        const params = (node.typeArguments as AnyNode | undefined)?.params as ReadonlyArray<AnyNode> | undefined
        if (params?.length !== 2) return
        if (params[0]?.type !== 'TSStringKeyword' || params[1]?.type !== 'TSAnyKeyword') return
        report(rawNode)
      },
      TSTypeLiteral(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (isStringToAnyIndexSignature(node.members as ReadonlyArray<AnyNode> | undefined)) report(rawNode)
      },
      TSInterfaceBody(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (isStringToAnyIndexSignature(node.body as ReadonlyArray<AnyNode> | undefined)) report(rawNode)
      },
    }
  },
}

const importedName = (specifier: AnyNode): string | undefined => {
  const imp = specifier.imported as AnyNode | undefined
  if (imp?.type === 'Identifier' && typeof imp.name === 'string') return imp.name
  return typeof imp?.value === 'string' ? imp.value : undefined
}

const memberName = (member: AnyNode): unknown => {
  const prop = member.property as AnyNode | undefined
  if (member.computed !== true && prop?.type === 'Identifier') return prop.name
  if (member.computed === true && prop?.type === 'Literal') return prop.value
  return undefined
}

const DEFAULT_MOUNT_EFFECT_FILES = ['src/hooks/use-mount-effect.ts']

const noReactUseEffectBase: LintRule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow direct React `useEffect` imports and calls.' },
    messages: {
      noReactUseEffect:
        'Do not call `React.useEffect` directly. Derive values during render, act in event handlers, or use a dedicated mount hook (`useMountEffect`) for external synchronization.',
    },
    schema: [
      {
        type: 'object',
        properties: { allowFiles: { type: 'array', items: { type: 'string' } } },
        additionalProperties: false,
      },
    ],
  },
  create(context: RuleContext) {
    const opt = context.options?.[0] as { readonly allowFiles?: ReadonlyArray<string> } | undefined
    const allowFiles = opt?.allowFiles ?? DEFAULT_MOUNT_EFFECT_FILES
    const filename = context.filename.replaceAll('\\', '/')
    const allowed = allowFiles.some((suffix) => filename === suffix || filename.endsWith(`/${suffix}`))
    const reactNamespaces = new Set<string>()
    return {
      ImportDeclaration(rawNode: AstNode) {
        if (allowed) return
        const node = asAny(rawNode)
        if ((node.source as AnyNode | undefined)?.value !== 'react' || node.importKind === 'type') return
        for (const specifier of (node.specifiers as ReadonlyArray<AnyNode> | undefined) ?? []) {
          if (specifier.type === 'ImportSpecifier') {
            if (specifier.importKind !== 'type' && importedName(specifier) === 'useEffect') {
              context.report({ node: specifier as unknown as AstNode, messageId: 'noReactUseEffect' })
            }
            continue
          }
          const localName = (specifier.local as AnyNode | undefined)?.name
          if (typeof localName === 'string') reactNamespaces.add(localName)
        }
      },
      MemberExpression(rawNode: AstNode) {
        if (allowed) return
        const node = asAny(rawNode)
        const obj = node.object as AnyNode | undefined
        if (obj?.type !== 'Identifier' || typeof obj.name !== 'string' || !reactNamespaces.has(obj.name)) return
        if (memberName(node) !== 'useEffect') return
        context.report({ node: rawNode, messageId: 'noReactUseEffect' })
      },
    }
  },
}

export const EFFECT_STRICT_PLUGIN_NAME = 'effect-strict'

export const effectStrictRules: Readonly<Record<string, LintRule>> = {
  'no-date-parse': withRatchet('effect-strict/no-date-parse', noDateParseBase),
  'no-effect-die': withRatchet('effect-strict/no-effect-die', noEffectDieBase),
  'no-effect-or-die': withRatchet('effect-strict/no-effect-or-die', noEffectOrDieBase),
  'no-manual-undefined-map': withRatchet('effect-strict/no-manual-undefined-map', noManualUndefinedMap()),
  'no-react-use-effect': withRatchet('effect-strict/no-react-use-effect', noReactUseEffectBase),
  'no-record-string-any': withRatchet('effect-strict/no-record-string-any', noRecordStringAnyBase),
  'no-throw-in-effect': withRatchet('effect-strict/no-throw-in-effect', noThrowInEffectBase),
  'no-try-catch': withRatchet('effect-strict/no-try-catch', noTryCatchBase),
  'no-yield-in-loop': withRatchet('effect-strict/no-yield-in-loop', noYieldInLoopBase),
}

export { noManualUndefinedMap } from './undefined-map.js'

const effectStrictPlugin = {
  meta: { name: EFFECT_STRICT_PLUGIN_NAME },
  rules: effectStrictRules,
}

export default effectStrictPlugin

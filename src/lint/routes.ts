/**
 * Rules for the route table:
 * 1. `no-dropped-route-builder`: a builder's `provide`, `middleware`, `prefix`
 *    and `jsonApi` return a new builder and change nothing on the one they are
 *    called on.
 * 2. `no-composed-framework-layer`: wrapping `RequireAuthLayer`,
 *    `RequireGuestLayer`, `createGuestLayer(...)`, or `guard(...)` in Effect's
 *    `Layer.merge` / `Layer.mergeAll` / `Layer.provide` / `Layer.provideMerge`
 *    creates an opaque Layer that erases the framework's `layer-facts` metadata
 *    (`routes.access()`, `visitors`/`ssr`, `guards`/`pageCache`, `sensitive`).
 */

import {
  EFFECT,
  Imports,
  isCall,
  isIdentifier,
  isMember,
  propertyName,
  rootOf,
  unwrap,
  WEB_EFFECT,
  type AstNode,
  type CallExpression,
  type ImportDeclaration,
  type LintRule,
  type VariableDeclarator,
} from './ast.js'

/** The builder methods that derive a new builder or return a standalone Worker handler. */
const DERIVING = new Set(['provide', 'middleware', 'prefix', 'jsonApi', 'authed', 'guest', 'guarded', 'sensitive', 'readOnly'])
const HANDLER_RETURNING = new Set(['workflowHandler'])

interface ExpressionStatement extends AstNode {
  readonly type: 'ExpressionStatement'
  readonly expression: AstNode
}

/** The expression a statement drops, through `void`. */
function droppedValue(node: AstNode): AstNode {
  const value = unwrap(node)

  if (value.type === 'UnaryExpression' && 'operator' in value && value.operator === 'void' && 'argument' in value) {
    // SAFETY: a unary expression's argument is a syntax tree node.
    return droppedValue(value.argument as AstNode)
  }

  return value
}

export const noDroppedRouteBuilder: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: "A route builder's provide, middleware, prefix, jsonApi, or workflowHandler is registered on or kept, not dropped." },
    messages: {
      dropped:
        '{{name}}(...) returns a new builder and changes nothing on the one it is called on: as a statement its result is dropped, so the routes registered after it have none of what it adds. Register on what it returns, as {{name}}(...).get(path, action), or keep it in a const and register on that.',
      droppedHandler:
        '{{name}}() returns the Worker handler function without registering anything on its own: export and use it, as export const stepWorkflow = routes.{{name}}().',
    },
  },
  create(context) {
    const imports = new Imports()

    return {
      ImportDeclaration: (node: ImportDeclaration) => imports.add(node),
      ExpressionStatement(node: ExpressionStatement) {
        const value = droppedValue(node.expression)

        if (!isCall(value)) return

        const callee = unwrap(value.callee)

        if (!isMember(callee)) return

        const name = propertyName(callee)

        if (name === undefined) return

        if (HANDLER_RETURNING.has(name)) {
          context.report({ node, messageId: 'droppedHandler', data: { name } })
          return
        }

        if (!DERIVING.has(name)) return

        // Effect's own Layer.provide or Effect.provide is no route builder.
        const root = rootOf(callee.object)
        const source = root === undefined ? undefined : imports.importedName(root, EFFECT_SOURCES)

        if (source !== undefined) return

        context.report({ node, messageId: 'dropped', data: { name } })
      },
    }
  },
}

/** Effect's entrypoints, whose `provide` builds no route. */
const EFFECT_SOURCES: ReadonlySet<string> = new Set(['effect', 'effect/Effect', 'effect/Layer', 'effect/Stream'])

const LAYER_COMBINATORS = new Set(['merge', 'mergeAll', 'provide', 'provideMerge'])
const FRAMEWORK_LAYER_VALUES = new Set(['RequireAuthLayer', 'RequireGuestLayer'])
const FRAMEWORK_LAYER_CALLS = new Set(['createGuestLayer', 'guard', 'composeRouteLayers'])

export const noComposedFrameworkLayer: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Compose framework route layers with chained routes.provide() or composeRouteLayers(), not Layer.merge/provide.' },
    messages: {
      composed:
        'Layer.{{combinator}}(...) wraps {{layer}} in an opaque Effect Layer, which erases its route metadata from routes.access(), ssr, pageCache and sensitive checks. Chain routes.provide(a).provide(b) or combine reusable stacks with composeRouteLayers(...).',
    },
  },
  create(context) {
    const imports = new Imports()
    const frameworkLayerVars = new Map<string, string>()

    const frameworkLayerName = (node: AstNode): string | undefined => {
      const value = unwrap(node)

      if (isIdentifier(value)) {
        const imported = imports.importedName(value, WEB_EFFECT)

        if (imported !== undefined && FRAMEWORK_LAYER_VALUES.has(imported)) return imported

        return frameworkLayerVars.get(value.name)
      }

      if (isCall(value)) {
        const called = imports.calledName(value, WEB_EFFECT)

        if (called !== undefined && FRAMEWORK_LAYER_CALLS.has(called)) return `${called}(...)`
      }

      return undefined
    }

    return {
      ImportDeclaration: (node: ImportDeclaration) => imports.add(node),
      VariableDeclarator(node: VariableDeclarator) {
        if (!isIdentifier(node.id) || node.init === null) return

        const kind = frameworkLayerName(node.init)

        if (kind !== undefined) frameworkLayerVars.set(node.id.name, kind)
      },
      CallExpression(node: CallExpression) {
        const combinator = imports.calledName(node, EFFECT, 'Layer')

        if (combinator === undefined || !LAYER_COMBINATORS.has(combinator)) return

        for (const arg of node.arguments) {
          const layer = frameworkLayerName(arg)

          if (layer !== undefined) {
            context.report({ node, messageId: 'composed', data: { combinator, layer } })
            return
          }
        }
      },
    }
  },
}

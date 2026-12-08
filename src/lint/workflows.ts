/**
 * Rules for workflows: implementations contain no stubs, and workflows started
 * locally without exporting or registering are caught early.
 *
 * Single-file heuristic for `no-unregistered-workflow-start`:
 * Lint rules inspect one file's syntax tree without cross-file module
 * resolution. To avoid false positives on valid multi-file apps (where
 * `src/workflows/entry.spec.ts` exports `entryFlowSpec`, `src/actions/*.ts`
 * calls `yield* entryFlowSpec.start(...)`, and `src/routes.ts` calls
 * `routes.workflow(entryFlow)`), `no-unregistered-workflow-start` only flags
 * `.start(...)` / `.signal(...)` when:
 *   1. called directly on an inline `workflowSpec(...)` expression, or
 *   2. called on a `workflowSpec(...)` declared in the current file that is
 *      neither exported from the file nor implemented by an exported or
 *      `routes.workflow(...)`-registered `implementWorkflow(...)` in the file.
 */

import {
  contains,
  EFFECT,
  Imports,
  isCall,
  isIdentifier,
  isMember,
  isObject,
  keyName,
  propertyName,
  unwrap,
  WEB_EFFECT,
  type AstNode,
  type CallExpression,
  type ImportDeclaration,
  type LintRule,
  type Property,
  type VariableDeclarator,
} from './ast.js'
import { isTestFile, projectPath } from './files.js'

const STUB_PATTERN = /\b(todo|fixme|stub|not implemented|unimplemented)\b/i

function stringLiteralValue(node: AstNode | undefined): string | undefined {
  if (node === undefined) return undefined
  const value = unwrap(node)
  if (value.type === 'Literal' && 'value' in value && typeof value.value === 'string') {
    return value.value
  }
  return undefined
}

function stubReason(node: AstNode, imports: Imports): string | undefined {
  if (isCall(node)) {
    const callee = unwrap(node.callee)

    if (isIdentifier(callee) && callee.name === 'notImplemented') {
      return 'notImplemented()'
    }

    const effectMethod = imports.calledName(node, EFFECT, 'Effect')
    if (effectMethod === 'die' || effectMethod === 'fail') {
      const first = node.arguments[0]
      const msg = stringLiteralValue(first)
      if (msg !== undefined && STUB_PATTERN.test(msg)) {
        return `Effect.${effectMethod}('${msg}')`
      }
      if (first !== undefined && first.type === 'NewExpression' && 'arguments' in first && Array.isArray(first.arguments)) {
        const innerMsg = stringLiteralValue((first.arguments as ReadonlyArray<AstNode>)[0])
        if (innerMsg !== undefined && STUB_PATTERN.test(innerMsg)) {
          return `Effect.${effectMethod}(new Error('${innerMsg}'))`
        }
      }
    }
  }

  if (node.type === 'ThrowStatement' && 'argument' in node && node.argument !== null && typeof node.argument === 'object') {
    const arg = unwrap(node.argument as AstNode)
    const directMsg = stringLiteralValue(arg)
    if (directMsg !== undefined && STUB_PATTERN.test(directMsg)) {
      return `throw '${directMsg}'`
    }
    if (arg.type === 'NewExpression' && 'arguments' in arg && Array.isArray(arg.arguments)) {
      const args = arg.arguments as ReadonlyArray<AstNode>
      if (args.length === 0) return 'throw new Error()'
      const msg = stringLiteralValue(args[0])
      if (msg !== undefined && STUB_PATTERN.test(msg)) {
        return `throw new Error('${msg}')`
      }
    }
  }

  return undefined
}

export const noStubWorkflowHandler: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Workflow handlers implement real Effect transitions instead of TODO stubs.' },
    messages: {
      stub:
        "Workflow handler '{{state}}' contains a stub ({{reason}}): implement the real Effect transition and return the next state's data instead.",
    },
  },
  create(context) {
    const imports = new Imports()

    return {
      ImportDeclaration: (node: ImportDeclaration) => imports.add(node),
      CallExpression(node: CallExpression) {
        if (imports.calledName(node, WEB_EFFECT) !== 'implementWorkflow') return

        const handlers = node.arguments[1]
        if (handlers === undefined) return

        const obj = unwrap(handlers)
        if (!isObject(obj)) return

        for (const member of obj.properties) {
          if (member.type !== 'Property') continue
          const prop = member as Property
          const stateName = keyName(prop) ?? 'handler'

          let foundReason: string | undefined
          contains(prop.value, (candidate) => {
            foundReason ??= stubReason(candidate, imports)
            return foundReason !== undefined
          })

          if (foundReason !== undefined) {
            context.report({
              node: prop,
              messageId: 'stub',
              data: { state: stateName, reason: foundReason },
            })
          }
        }
      },
    }
  },
}

interface ExportNamedDeclaration extends AstNode {
  readonly type: 'ExportNamedDeclaration'
  readonly declaration: AstNode | null
  readonly specifiers?: ReadonlyArray<{ readonly local: AstNode }>
}

interface ExportDefaultDeclaration extends AstNode {
  readonly type: 'ExportDefaultDeclaration'
  readonly declaration: AstNode
}

export const noUnregisteredWorkflowStart: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'A workflow started in a module must be exported or registered with routes.workflow().' },
    messages: {
      unregistered:
        '{{name}}.{{method}}() runs a workflow that is not exported or registered in this file: export its implementation from implementWorkflow(...) and register it with routes.workflow(flow) before calling .{{method}}().',
    },
  },
  create(context) {
    const skip = isTestFile(context, projectPath(context))
    const imports = new Imports()
    const localSpecs = new Map<string, { exported: boolean }>()
    const localImpls = new Map<string, { specName?: string; exported: boolean }>()
    const exportedNames = new Set<string>()
    const registeredImplNames = new Set<string>()
    const registeredInlineSpecs = new Set<string>()
    const startCalls: Array<{ readonly node: CallExpression; readonly name: string; readonly method: 'start' | 'signal'; readonly inline: boolean }> = []

    const isExportedNode = (node: AstNode): boolean => {
      let current: AstNode | null = node.parent
      while (current !== null) {
        if (current.type === 'ExportNamedDeclaration' || current.type === 'ExportDefaultDeclaration') return true
        if (current.type === 'Program') return false
        current = current.parent
      }
      return false
    }

    return {
      ImportDeclaration: (node: ImportDeclaration) => imports.add(node),
      ExportNamedDeclaration(node: ExportNamedDeclaration) {
        if (node.specifiers) {
          for (const spec of node.specifiers) {
            const local = unwrap(spec.local)
            if (isIdentifier(local)) exportedNames.add(local.name)
          }
        }
      },
      ExportDefaultDeclaration(node: ExportDefaultDeclaration) {
        const decl = unwrap(node.declaration)
        if (isIdentifier(decl)) exportedNames.add(decl.name)
      },
      VariableDeclarator(node: VariableDeclarator) {
        if (skip || !isIdentifier(node.id) || node.init === null) return

        const init = unwrap(node.init)
        if (!isCall(init)) return

        const called = imports.calledName(init, WEB_EFFECT)
        const exported = isExportedNode(node)

        if (called === 'workflowSpec') {
          localSpecs.set(node.id.name, { exported })
          if (exported) exportedNames.add(node.id.name)
        } else if (called === 'implementWorkflow') {
          const specArg = init.arguments[0] !== undefined ? unwrap(init.arguments[0]) : undefined
          const specName = isIdentifier(specArg) ? specArg.name : undefined
          localImpls.set(node.id.name, { specName, exported })
          if (exported) exportedNames.add(node.id.name)
        }
      },
      CallExpression(node: CallExpression) {
        if (skip) return

        const callee = unwrap(node.callee)
        if (!isMember(callee)) return

        const method = propertyName(callee)

        if (method === 'workflow' && node.arguments.length >= 1) {
          const arg = unwrap(node.arguments[0])
          if (isIdentifier(arg)) {
            registeredImplNames.add(arg.name)
          } else if (isCall(arg) && imports.calledName(arg, WEB_EFFECT) === 'implementWorkflow') {
            const specArg = arg.arguments[0] !== undefined ? unwrap(arg.arguments[0]) : undefined
            if (isIdentifier(specArg)) registeredInlineSpecs.add(specArg.name)
          }
          return
        }

        if (method !== 'start' && method !== 'signal') return

        const target = unwrap(callee.object)
        if (isCall(target) && imports.calledName(target, WEB_EFFECT) === 'workflowSpec') {
          startCalls.push({ node, name: 'workflowSpec(...)', method, inline: true })
          return
        }

        if (isIdentifier(target)) {
          startCalls.push({ node, name: target.name, method, inline: false })
        }
      },
      'Program:exit'() {
        if (skip) return

        const resolvedSpecs = new Set<string>(registeredInlineSpecs)

        for (const [name, info] of localSpecs) {
          if (info.exported || exportedNames.has(name)) {
            resolvedSpecs.add(name)
          }
        }

        for (const [implName, info] of localImpls) {
          if (info.specName !== undefined && (info.exported || exportedNames.has(implName) || registeredImplNames.has(implName))) {
            resolvedSpecs.add(info.specName)
          }
        }

        for (const call of startCalls) {
          if (call.inline) {
            context.report({ node: call.node, messageId: 'unregistered', data: { name: call.name, method: call.method } })
            continue
          }

          if (localSpecs.has(call.name) && !resolvedSpecs.has(call.name)) {
            context.report({ node: call.node, messageId: 'unregistered', data: { name: call.name, method: call.method } })
          }
        }
      },
    }
  },
}

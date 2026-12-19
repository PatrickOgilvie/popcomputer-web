/**
 * Rules for code that draws pages, which setupWeb's `ssr` runs on the server
 * as well as in the browser.
 */

import { contains, isCall, isIdentifier, isMember, unwrap, type AstNode, type Identifier, type LintRule, type Literal } from './ast.js'
import { isComponentPath, isPagePath, isTestFile, projectPath } from './files.js'

/** What only a browser has: reading one while a page draws fails on the server. */
const BROWSER_GLOBALS = new Set(['window', 'document', 'localStorage', 'sessionStorage', 'navigator', 'matchMedia'])

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])

/** JSX nodes whose children are runtime JavaScript expressions, not tag or attribute names. */
const JSX_EXPRESSION_PARENTS = new Set(['JSXExpressionContainer', 'JSXSpreadAttribute', 'JSXSpreadChild'])

/** A component (`ProjectCard`) or a hook (`useTheme`), whose body runs while a page draws. */
const DRAWS = /^(?:[A-Z]|use[A-Z])/

interface Named extends AstNode {
  readonly id?: AstNode | null
}

interface Unary extends AstNode {
  readonly type: 'UnaryExpression'
  readonly operator: string
  readonly argument: AstNode
}

interface Binary extends AstNode {
  readonly type: 'BinaryExpression'
  readonly operator: string
  readonly left: AstNode
  readonly right: AstNode
}

interface Logical extends AstNode {
  readonly type: 'LogicalExpression'
  readonly operator: string
  readonly left: AstNode
  readonly right: AstNode
}

interface Conditional extends AstNode {
  readonly type: 'IfStatement' | 'ConditionalExpression'
  readonly test: AstNode
  readonly consequent: AstNode
  readonly alternate?: AstNode | null
}

interface Block extends AstNode {
  readonly type: 'BlockStatement'
  readonly body: ReadonlyArray<AstNode>
}

interface Scope extends AstNode {
  readonly params?: ReadonlyArray<AstNode>
  readonly body?: AstNode | ReadonlyArray<AstNode>
}

const DECLARES = new Set(['VariableDeclaration', 'FunctionDeclaration', 'ClassDeclaration', 'ImportDeclaration'])

/** The function's name: its own, or the name of what it is assigned to. */
function functionName(fn: AstNode): string | undefined {
  // SAFETY: a function node and the declarator it is assigned to may carry an `id`; it is read, never trusted to be there.
  const own = (fn as Named).id

  if (isIdentifier(own)) return own.name

  const parent = fn.parent

  if (parent?.type === 'VariableDeclarator') {
    // SAFETY: a VariableDeclarator carries its `id`.
    const id = (parent as Named).id

    return isIdentifier(id) ? id.name : undefined
  }

  // `export default function () {}` and `export default () => ...` draw a page.
  if (parent?.type === 'ExportDefaultDeclaration') return 'Default'

  return undefined
}

/** The name of a hook call such as `useMemo(...)` or `React.useMemo(...)`. */
function calledHookName(callee: AstNode): string | undefined {
  const target = unwrap(callee)

  if (isIdentifier(target)) return target.name
  if (isMember(target) && !target.computed && isIdentifier(target.property)) return target.property.name

  return undefined
}

/**
 * Whether `fn` is a callback React invokes synchronously while rendering:
 * `useMemo(fn, deps)`, lazy `useState(init)`, or `useReducer(r, arg, init)`.
 */
function isSyncRenderCallback(fn: AstNode): boolean {
  const parent = fn.parent

  if (!isCall(parent)) return false

  const hook = calledHookName(parent.callee)

  if (hook === 'useMemo' || hook === 'useState') return parent.arguments[0] === fn
  if (hook === 'useReducer') return parent.arguments[2] === fn

  return false
}

/**
 * Whether `node` runs while a page draws: at the module's top level, as the
 * module loads, or directly in the body of a component or a hook declared
 * there (including synchronous render hooks like `useMemo` and lazy `useState`),
 * not inside a handler, an effect or another callback it defines.
 */
function runsWhileDrawing(node: AstNode): boolean {
  let fn: AstNode | undefined

  for (let current = node.parent; current !== null; current = current.parent) {
    if (!FUNCTIONS.has(current.type)) continue
    if (isSyncRenderCallback(current)) continue
    if (fn !== undefined) return false // a function inside another runs when it is called
    fn = current
  }

  if (fn === undefined) return true

  // A component wrapped in memo() or forwardRef() still draws.
  const name = functionName(fn) ?? (fn.parent?.type === 'CallExpression' ? functionName(fn.parent) : undefined)

  return name !== undefined && DRAWS.test(name)
}

/** Whether an Identifier is a reference to a global, not a property's name or a declaration's. */
function isReference(node: Identifier): boolean {
  const parent = node.parent

  if (parent === null) return false
  if (parent.type === 'MemberExpression' && 'property' in parent && parent.property === node && !('computed' in parent && parent.computed === true)) return false
  if ((parent.type === 'Property' || parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') && 'key' in parent && parent.key === node && !('computed' in parent && parent.computed === true)) return false
  if ((parent.type === 'VariableDeclarator' || FUNCTIONS.has(parent.type)) && 'id' in parent && parent.id === node) return false
  if (parent.type.startsWith('Import') || parent.type.startsWith('Export')) return false
  if (parent.type.startsWith('JSX') && !JSX_EXPRESSION_PARENTS.has(parent.type)) return false
  if (parent.type.startsWith('TS')) return false

  return true
}

/**
 * Whether a binding pattern binds `name`, walking only binding targets and
 * ignoring default-value expressions and destructured property keys.
 */
function patternBinds(pattern: AstNode | null | undefined, name: string): boolean {
  if (pattern === null || pattern === undefined) return false
  if (isIdentifier(pattern)) return pattern.name === name

  if (pattern.type === 'AssignmentPattern' && 'left' in pattern) {
    // SAFETY: an AssignmentPattern carries its binding target as `left`.
    return patternBinds(pattern.left as AstNode, name)
  }

  if (pattern.type === 'RestElement' && 'argument' in pattern) {
    // SAFETY: a RestElement carries its binding target as `argument`.
    return patternBinds(pattern.argument as AstNode, name)
  }

  if (pattern.type === 'ArrayPattern' && 'elements' in pattern && Array.isArray(pattern.elements)) {
    // SAFETY: an ArrayPattern's elements are syntax tree nodes or null holes.
    return (pattern.elements as ReadonlyArray<AstNode | null>).some((element) => patternBinds(element, name))
  }

  if (pattern.type === 'ObjectPattern' && 'properties' in pattern && Array.isArray(pattern.properties)) {
    // SAFETY: an ObjectPattern's properties are Property or RestElement syntax tree nodes.
    return (pattern.properties as ReadonlyArray<AstNode>).some((entry) => {
      if (entry.type === 'RestElement') return patternBinds(entry, name)
      if (entry.type === 'Property' && 'value' in entry) {
        // SAFETY: an ObjectPattern Property carries its binding target as `value` (equal to `key` for shorthand).
        return patternBinds(entry.value as AstNode, name)
      }

      return false
    })
  }

  return false
}

/**
 * Whether `name` names something the file declares where `node` sits, such as
 * a prop called `window`, rather than the browser's global.
 */
function shadowed(node: Identifier): boolean {
  for (let current = node.parent; current !== null; current = current.parent) {
    // SAFETY: `params` and `body` are read only where present: a function, a block or the program.
    const scope = current as Scope

    if (FUNCTIONS.has(current.type) && (scope.params ?? []).some((param) => patternBinds(param, node.name))) return true

    const statements = Array.isArray(scope.body) ? scope.body : []

    for (const statement of statements) {
      const declaration = statement.type === 'ExportNamedDeclaration' && 'declaration' in statement ? statement.declaration : statement

      // SAFETY: an export's declaration is a syntax tree node, or null.
      if (declaration !== null && DECLARES.has((declaration as AstNode).type) && declares(declaration as AstNode, node.name)) return true
    }
  }

  return false
}

/** Whether a declaration statement binds `name`, leaving out the values it is given. */
function declares(declaration: AstNode, name: string): boolean {
  if (declaration.type === 'ImportDeclaration' && 'specifiers' in declaration && Array.isArray(declaration.specifiers)) {
    // SAFETY: each ImportDeclaration specifier carries its local binding Identifier as `local`.
    return (declaration.specifiers as ReadonlyArray<{ readonly local?: AstNode }>).some(
      (specifier) => isIdentifier(specifier.local) && specifier.local.name === name
    )
  }

  if (declaration.type !== 'VariableDeclaration') {
    return 'id' in declaration && isIdentifier(declaration.id as AstNode) ? (declaration.id as Identifier).name === name : false
  }

  // SAFETY: a VariableDeclaration carries its declarators, each with its `id`.
  const declarators = (declaration as AstNode & { readonly declarations: ReadonlyArray<AstNode & { readonly id: AstNode }> }).declarations

  return declarators.some((declarator) => patternBinds(declarator.id, name))
}

// SAFETY: a UnaryExpression carries its `operator`.
const isTypeof = (node: AstNode): node is Unary => node.type === 'UnaryExpression' && (node as Unary).operator === 'typeof'

/** Whether `node` is `typeof <browserGlobal>` (e.g. `typeof window`, `typeof document`). */
const isBrowserTypeof = (node: AstNode): boolean =>
  isTypeof(node) && isIdentifier(node.argument) && BROWSER_GLOBALS.has(node.argument.name)

const isUndefinedString = (node: AstNode): boolean => {
  const inner = unwrap(node)

  // SAFETY: a Literal node carries its parsed `value`.
  return inner.type === 'Literal' && (inner as Literal).value === 'undefined'
}

type BrowserGuardPolarity = 'browser' | 'server' | 'unknown' | 'none'

/**
 * What `expr` proves when truthy: `'browser'` (`typeof window !== 'undefined'`),
 * `'server'` (`typeof window === 'undefined'`), `'unknown'` (mentions a browser
 * `typeof` in a shape we don't classify), or `'none'` (no browser `typeof` check).
 */
function browserCheckPolarity(expr: AstNode): BrowserGuardPolarity {
  const target = unwrap(expr)

  // SAFETY: a UnaryExpression carries its `operator` and `argument`.
  if (target.type === 'UnaryExpression' && (target as Unary).operator === '!') {
    const inner = browserCheckPolarity((target as Unary).argument)

    if (inner === 'browser') return 'server'
    if (inner === 'server') return 'browser'

    return inner
  }

  if (target.type === 'BinaryExpression') {
    // SAFETY: a BinaryExpression carries its `operator`, `left` and `right`.
    const bin = target as Binary
    const comparesBrowserToUndefined =
      (isBrowserTypeof(unwrap(bin.left)) && isUndefinedString(bin.right)) ||
      (isBrowserTypeof(unwrap(bin.right)) && isUndefinedString(bin.left))

    if (comparesBrowserToUndefined) {
      if (bin.operator === '!==' || bin.operator === '!=') return 'browser'
      if (bin.operator === '===' || bin.operator === '==') return 'server'
    }
  }

  if (target.type === 'LogicalExpression') {
    // SAFETY: a LogicalExpression carries its `operator`, `left` and `right`.
    const log = target as Logical
    const left = browserCheckPolarity(log.left)
    const right = browserCheckPolarity(log.right)

    if (log.operator === '&&') {
      if (left === 'browser' || right === 'browser') return 'browser'
      if (left === 'server' && right === 'server') return 'server'
    } else if (log.operator === '||') {
      if (left === 'server' || right === 'server') return 'server'
      if (left === 'browser' && right === 'browser') return 'browser'
    }
  }

  return contains(target, isBrowserTypeof) ? 'unknown' : 'none'
}

/** Whether `statement` unconditionally exits its function (`return` or `throw`). */
function alwaysExits(statement: AstNode): boolean {
  if (statement.type === 'ReturnStatement' || statement.type === 'ThrowStatement') return true

  if (statement.type === 'BlockStatement') {
    // SAFETY: a BlockStatement carries its statement list as `body`.
    const body = (statement as Block).body
    const last = body[body.length - 1]

    return last !== undefined && alwaysExits(last)
  }

  return false
}

/** Whether a branch or earlier early-return guard ensures the code runs only in the browser. */
function guardedByTypeof(node: AstNode): boolean {
  let child: AstNode = node

  for (let current = node.parent; current !== null; current = current.parent) {
    if (isTypeof(current)) return true

    if (current.type === 'LogicalExpression') {
      // SAFETY: a LogicalExpression carries its `operator`, `left` and `right`.
      const log = current as Logical

      if (log.right === child) {
        const polarity = browserCheckPolarity(log.left)

        if (log.operator === '&&' && (polarity === 'browser' || polarity === 'unknown')) return true
        if (log.operator === '||' && (polarity === 'server' || polarity === 'unknown')) return true
      }
    } else if (current.type === 'IfStatement' || current.type === 'ConditionalExpression') {
      // SAFETY: an IfStatement or ConditionalExpression carries `test`, `consequent` and `alternate`.
      const cond = current as Conditional
      const polarity = browserCheckPolarity(cond.test)

      if (cond.consequent === child && (polarity === 'browser' || polarity === 'unknown')) return true
      if (cond.alternate === child && (polarity === 'server' || polarity === 'unknown')) return true
    } else if (current.type === 'BlockStatement') {
      // Early-return guard earlier in the same block: `if (typeof window === 'undefined') return null`
      // SAFETY: a BlockStatement carries its statement list as `body`.
      const statements = (current as Block).body
      const idx = statements.indexOf(child)

      for (let i = 0; i < idx; i += 1) {
        const prev = statements[i]

        if (prev?.type === 'IfStatement') {
          // SAFETY: an IfStatement carries `test` and `consequent`.
          const branch = prev as Conditional

          if (browserCheckPolarity(branch.test) === 'server' && alwaysExits(branch.consequent)) {
            return true
          }
        }
      }
    } else if (FUNCTIONS.has(current.type) && !isSyncRenderCallback(current)) {
      break
    }

    child = current
  }

  return false
}

export const noBrowserGlobalsInRender: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'A page or component reads no browser-only global while it draws, which it also does on the server.' },
    messages: {
      global:
        "{{name}} exists only in the browser, and setupWeb's `ssr` draws this page on the server too, where reading it while the page draws fails and the browser has to draw the page instead. Read it in a useEffect or an event handler, which run only in the browser, or check `typeof {{name}} !== 'undefined'` first.",
    },
  },
  create(context) {
    const path = projectPath(context)
    const draws = (isPagePath(path) || isComponentPath(path)) && !isTestFile(context, path)

    const visitor: Readonly<Record<string, (node: Identifier) => void>> = {
      Identifier(node: Identifier) {
        if (!BROWSER_GLOBALS.has(node.name) || !isReference(node)) return
        if (!runsWhileDrawing(node) || guardedByTypeof(node) || shadowed(node)) return

        context.report({ node, messageId: 'global', data: { name: node.name } })
      },
    }

    return draws ? visitor : {}
  },
}

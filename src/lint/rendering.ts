/**
 * Rules for code that draws pages, which setupWeb's `ssr` runs on the server
 * as well as in the browser.
 */

import { contains, isIdentifier, type AstNode, type Identifier, type LintRule } from './ast.js'
import { isComponentPath, isPagePath, isTestFile, projectPath } from './files.js'

/** What only a browser has: reading one while a page draws fails on the server. */
const BROWSER_GLOBALS = new Set(['window', 'document', 'localStorage', 'sessionStorage', 'navigator', 'matchMedia'])

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])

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

interface Tested extends AstNode {
  readonly test?: AstNode | null
  readonly left?: AstNode
}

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

/**
 * Whether `node` runs while a page draws: at the module's top level, as the
 * module loads, or directly in the body of a component or a hook declared
 * there, not inside a handler, an effect or another callback it defines.
 */
function runsWhileDrawing(node: AstNode): boolean {
  let fn: AstNode | undefined

  for (let current = node.parent; current !== null; current = current.parent) {
    if (!FUNCTIONS.has(current.type)) continue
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
  if (parent.type.startsWith('JSX')) return false
  if (parent.type.startsWith('TS')) return false

  return true
}

interface Scope extends AstNode {
  readonly params?: ReadonlyArray<AstNode>
  readonly body?: AstNode | ReadonlyArray<AstNode>
}

const DECLARES = new Set(['VariableDeclaration', 'FunctionDeclaration', 'ClassDeclaration', 'ImportDeclaration'])

/** Whether a statement, or a parameter list, binds `name`: `const window = ...`, `({ window }) => ...`. */
const binds = (node: AstNode, name: string): boolean =>
  contains(node, (candidate) => isIdentifier(candidate) && candidate.name === name)

/**
 * Whether `name` names something the file declares where `node` sits, such as
 * a prop called `window`, rather than the browser's global.
 */
function shadowed(node: Identifier): boolean {
  for (let current = node.parent; current !== null; current = current.parent) {
    // SAFETY: `params` and `body` are read only where present: a function, a block or the program.
    const scope = current as Scope

    if (FUNCTIONS.has(current.type) && (scope.params ?? []).some((param) => binds(param, node.name))) return true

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
  if (declaration.type !== 'VariableDeclaration') {
    return 'id' in declaration && isIdentifier(declaration.id as AstNode) ? (declaration.id as Identifier).name === name
      : declaration.type === 'ImportDeclaration' && binds(declaration, name)
  }

  // SAFETY: a VariableDeclaration carries its declarators, each with its `id`.
  const declarators = (declaration as AstNode & { readonly declarations: ReadonlyArray<AstNode & { readonly id: AstNode }> }).declarations

  return declarators.some((declarator) => binds(declarator.id, name))
}

// SAFETY: a UnaryExpression carries its `operator`.
const isTypeof = (node: AstNode): node is Unary => node.type === 'UnaryExpression' && (node as Unary).operator === 'typeof'

/** Whether a branch the code sits in checks for the browser first: `typeof window !== 'undefined' && ...`. */
function guardedByTypeof(node: AstNode): boolean {
  for (let current = node.parent; current !== null; current = current.parent) {
    if (isTypeof(current)) return true

    // SAFETY: `test` and `left` are read only where present: an if, a conditional, a loop or a logical expression.
    const tested = current as Tested
    const test = current.type === 'LogicalExpression' ? tested.left : tested.test

    if (test !== undefined && test !== null && test !== node && contains(test, isTypeof)) return true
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

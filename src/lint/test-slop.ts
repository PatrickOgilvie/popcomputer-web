/**
 * `test-slop`: Oxlint/ESLint plugin for test cases that cannot catch a bug.
 *
 * Adapted from Maple's `@maple-dev/oxlint-config` `test-slop` + `no-weakened-oracle` rules:
 * - `no-constant-pin`: bans asserting an imported SCREAMING_CASE constant equals a literal
 * - `no-weak-only-assertions`: bans tests whose only assertions check existence or non-throw
 * - `no-source-text-assertions`: bans reading repo source files inside tests to grep them
 * - `no-classname-assertions`: bans asserting on Tailwind class strings
 * - `no-exact-name-list`: bans pinning exact arrays of PascalCase command/message names
 * - `no-sql-text-pin`: bans pinning cosmetic SQL projection/format clauses while keeping predicates
 * - `no-weakened-oracle`: bans `.skip`/`.only`/`.todo`/`.fails`/`.skipIf` in oracle/tear/fuzz suites
 */

import type { AstNode, LintRule, RuleContext } from './ast.js'
import { withRatchet } from './ratchet.js'

// SAFETY: ESTree nodes passed to Oxlint visitors carry structural fields accessed dynamically below.
type AnyNode = Record<string, unknown> & { readonly type: string; readonly parent?: AnyNode | null }

const asAny = (node: unknown): AnyNode => node as AnyNode
const isNode = (value: unknown): value is AnyNode =>
  typeof value === 'object' && value !== null && 'type' in value && typeof (value as { type: unknown }).type === 'string'

const TEST_CALLEES = new Set(['it', 'test'])
const TEST_MODIFIERS = new Set([
  'effect',
  'live',
  'scoped',
  'scopedLive',
  'only',
  'skip',
  'fails',
  'concurrent',
  'prop',
])

const isTestCall = (node: AnyNode): boolean => {
  let callee = node.callee as AnyNode | undefined
  if (callee?.type === 'CallExpression') callee = callee.callee as AnyNode | undefined
  while (callee?.type === 'MemberExpression') {
    if (callee.computed === true) return false
    const prop = callee.property as AnyNode | undefined
    if (typeof prop?.name !== 'string' || (!TEST_MODIFIERS.has(prop.name) && prop.name !== 'each')) return false
    callee = callee.object as AnyNode | undefined
  }
  return callee?.type === 'Identifier' && typeof callee.name === 'string' && TEST_CALLEES.has(callee.name)
}

const testCallback = (node: AnyNode): AnyNode | undefined => {
  const args = node.arguments as ReadonlyArray<AnyNode> | undefined
  const last = args?.at(-1)
  if (last?.type === 'ArrowFunctionExpression' || last?.type === 'FunctionExpression') return last
  return undefined
}

const EXPECT_ROOTS = new Set(['expect'])

interface ParsedExpect {
  readonly subject: AnyNode | undefined
  readonly matcher: string
  readonly negated: boolean
  readonly args: ReadonlyArray<AnyNode>
}

const readExpect = (node: AnyNode, roots: ReadonlySet<string> = EXPECT_ROOTS): ParsedExpect | undefined => {
  const callee = node.callee as AnyNode | undefined
  if (callee?.type !== 'MemberExpression' || callee.computed === true) return undefined
  const prop = callee.property as AnyNode | undefined
  if (typeof prop?.name !== 'string') return undefined
  const matcher = prop.name
  let negated = false
  let object = callee.object as AnyNode | undefined
  while (object?.type === 'MemberExpression' && object.computed !== true) {
    const name = (object.property as AnyNode | undefined)?.name
    if (name === 'not') negated = true
    else if (name !== 'resolves' && name !== 'rejects' && name !== 'soft') return undefined
    object = object.object as AnyNode | undefined
  }
  if (object?.type !== 'CallExpression') return undefined
  const root = object.callee as AnyNode | undefined
  const rootObj = root?.object as AnyNode | undefined
  const isExpect =
    (root?.type === 'Identifier' && typeof root.name === 'string' && roots.has(root.name)) ||
    (root?.type === 'MemberExpression' &&
      rootObj?.type === 'Identifier' &&
      typeof rootObj.name === 'string' &&
      roots.has(rootObj.name))
  if (!isExpect) return undefined
  return {
    subject: (object.arguments as ReadonlyArray<AnyNode> | undefined)?.[0],
    matcher,
    negated,
    args: (node.arguments as ReadonlyArray<AnyNode> | undefined) ?? [],
  }
}

interface ParsedAssert {
  readonly name: string
  readonly args: ReadonlyArray<AnyNode>
}

const readAssert = (node: AnyNode, nodeAssertNames: ReadonlyMap<string, string>): ParsedAssert | undefined => {
  const callee = node.callee as AnyNode | undefined
  const args = (node.arguments as ReadonlyArray<AnyNode> | undefined) ?? []
  if (
    callee?.type === 'MemberExpression' &&
    callee.computed !== true &&
    (callee.object as AnyNode | undefined)?.type === 'Identifier' &&
    (callee.object as AnyNode).name === 'assert' &&
    typeof (callee.property as AnyNode | undefined)?.name === 'string'
  ) {
    return { name: String((callee.property as AnyNode).name), args }
  }
  if (callee?.type === 'Identifier' && typeof callee.name === 'string') {
    const mapped = nodeAssertNames.get(callee.name)
    if (mapped !== undefined) return { name: mapped, args }
    if (callee.name === 'assert') return { name: 'ok', args }
  }
  return undefined
}

const isLiteralValue = (node: AnyNode | undefined): boolean => {
  if (node === undefined) return false
  switch (node.type) {
    case 'Literal':
      return true
    case 'TemplateLiteral':
      return ((node.expressions as ReadonlyArray<unknown> | undefined)?.length ?? 0) === 0
    case 'UnaryExpression':
      return node.operator === '-' && (node.argument as AnyNode | undefined)?.type === 'Literal'
    case 'ArrayExpression':
      return ((node.elements as ReadonlyArray<AnyNode | null> | undefined) ?? []).every(
        (element) => element !== null && isLiteralValue(element),
      )
    case 'ObjectExpression':
      return ((node.properties as ReadonlyArray<AnyNode> | undefined) ?? []).every(
        (property) => property.type === 'Property' && isLiteralValue(property.value as AnyNode | undefined),
      )
    default:
      return false
  }
}

const memberRoot = (node: AnyNode): AnyNode => {
  let current = node
  while (current.type === 'MemberExpression' && isNode(current.object)) current = current.object
  return current
}

const SCREAMING_CASE = /^[A-Z][A-Z0-9_]*$/
const NODE_ASSERT_MODULES = new Set(['assert', 'node:assert', 'assert/strict', 'node:assert/strict'])

const trackImports = (imported: Set<string>, nodeAssertNames: Map<string, string>) => (rawNode: AstNode) => {
  const node = asAny(rawNode)
  const source = (node.source as AnyNode | undefined)?.value
  const fromNodeAssert = typeof source === 'string' && NODE_ASSERT_MODULES.has(source)
  for (const specifier of (node.specifiers as ReadonlyArray<AnyNode> | undefined) ?? []) {
    const localName = (specifier.local as AnyNode | undefined)?.name
    if (typeof localName !== 'string') continue
    imported.add(localName)
    if (fromNodeAssert && specifier.type === 'ImportSpecifier') {
      const imp = specifier.imported as AnyNode | undefined
      const orig = typeof imp?.name === 'string' ? imp.name : typeof imp?.value === 'string' ? imp.value : localName
      nodeAssertNames.set(localName, orig)
    }
  }
}

const calleeName = (callee: AnyNode | undefined): string | undefined => {
  if (callee?.type === 'Identifier' && typeof callee.name === 'string') return callee.name
  if (callee?.type === 'MemberExpression' && callee.computed !== true) {
    const prop = callee.property as AnyNode | undefined
    return typeof prop?.name === 'string' ? prop.name : undefined
  }
  return undefined
}

const walk = (node: unknown, visit: (child: AnyNode) => void): void => {
  if (!isNode(node)) return
  visit(node)
  for (const key of Object.keys(node)) {
    if (key === 'parent') continue
    const child = node[key]
    if (Array.isArray(child)) {
      for (const item of child) walk(item, visit)
    } else if (isNode(child)) {
      walk(child, visit)
    }
  }
}

// --- no-constant-pin -------------------------------------------------------------------------

const PIN_MATCHERS = new Set(['toBe', 'toEqual', 'toStrictEqual', 'toContain', 'toMatchObject', 'toContainEqual'])
const PIN_ASSERTS = new Set([
  'strictEqual',
  'deepStrictEqual',
  'equal',
  'deepEqual',
  'include',
  'sameMembers',
  'sameDeepMembers',
])

const isImportedConstant = (node: AnyNode | undefined, imported: ReadonlySet<string>): boolean => {
  if (node === undefined || (node.type !== 'Identifier' && node.type !== 'MemberExpression')) return false
  const root = memberRoot(node)
  return (
    root.type === 'Identifier' &&
    typeof root.name === 'string' &&
    imported.has(root.name) &&
    SCREAMING_CASE.test(root.name)
  )
}

const noConstantPinBase: LintRule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow asserting an imported SCREAMING_CASE constant against a literal.' },
    messages: {
      noConstantPin:
        'Do not assert an imported constant against a literal. The test restates the source and fails on every intended change. Test the behavior the constant drives, or delete the case.',
    },
  },
  create(context: RuleContext) {
    const imported = new Set<string>()
    const nodeAssertNames = new Map<string, string>()
    return {
      ImportDeclaration: trackImports(imported, nodeAssertNames),
      CallExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        const expectation = readExpect(node)
        if (expectation !== undefined) {
          if (expectation.negated || !PIN_MATCHERS.has(expectation.matcher)) return
          if (isImportedConstant(expectation.subject, imported) && isLiteralValue(expectation.args[0])) {
            context.report({ node: rawNode, messageId: 'noConstantPin' })
          }
          return
        }
        const assertion = readAssert(node, nodeAssertNames)
        if (assertion === undefined || !PIN_ASSERTS.has(assertion.name)) return
        if (isImportedConstant(assertion.args[0], imported) && isLiteralValue(assertion.args[1])) {
          context.report({ node: rawNode, messageId: 'noConstantPin' })
        }
      },
    }
  },
}

// --- no-weak-only-assertions -----------------------------------------------------------------

const PRESENCE_MATCHERS = new Set(['toBeDefined'])
const TRUTHY_MATCHERS = new Set(['toBeTruthy'])
const WEAK_NEGATED_MATCHERS = new Set(['toThrow', 'toThrowError', 'toBeUndefined'])
const PRESENCE_ASSERTS = new Set(['isDefined', 'exists', 'isNotNull', 'isNotUndefined', 'doesNotThrow', 'isFunction'])
const TRUTHY_ASSERTS = new Set(['ok', 'isOk'])
const VALIDATES = /decode|encode|validate|parse|assert/i

const throwsOnInvalid = (fn: AnyNode | undefined): boolean => {
  let found = false
  walk(fn, (child) => {
    if (child.type !== 'CallExpression') return
    const name = calleeName(child.callee as AnyNode | undefined)
    if (name !== undefined && VALIDATES.test(name)) found = true
  })
  return found
}

const isBareValue = (node: AnyNode | undefined): boolean =>
  node?.type === 'Identifier' || node?.type === 'MemberExpression' || node?.type === 'ChainExpression'

const isThrowingQuery = (node: AnyNode | undefined): boolean => {
  let current = node
  if (current?.type === 'AwaitExpression') current = current.argument as AnyNode | undefined
  if (current?.type !== 'CallExpression') return false
  const name = calleeName(current.callee as AnyNode | undefined)
  return name !== undefined && /^(get|find)(All)?By/.test(name)
}

const isTypeofFunction = (expectation: ParsedExpect): boolean =>
  expectation.subject?.type === 'UnaryExpression' &&
  expectation.subject.operator === 'typeof' &&
  expectation.matcher === 'toBe'

const classifyAssertion = (node: AnyNode, nodeAssertNames: ReadonlyMap<string, string>): boolean | undefined => {
  const expectation = readExpect(node)
  if (expectation !== undefined) {
    if (isThrowingQuery(expectation.subject)) return true
    if (isTypeofFunction(expectation)) return false
    if (expectation.negated && expectation.matcher.startsWith('toThrow')) {
      return throwsOnInvalid(expectation.subject)
    }
    if (expectation.negated) return !WEAK_NEGATED_MATCHERS.has(expectation.matcher)
    if (expectation.matcher === 'toHaveProperty') return expectation.args.length > 1
    if (TRUTHY_MATCHERS.has(expectation.matcher)) return !isBareValue(expectation.subject)
    return !PRESENCE_MATCHERS.has(expectation.matcher)
  }
  const assertion = readAssert(node, nodeAssertNames)
  if (assertion !== undefined) {
    if (isThrowingQuery(assertion.args[0])) return true
    if (assertion.name === 'doesNotThrow') return throwsOnInvalid(assertion.args[0])
    if (TRUTHY_ASSERTS.has(assertion.name)) return !isBareValue(assertion.args[0])
    return !PRESENCE_ASSERTS.has(assertion.name)
  }
  const name = calleeName(node.callee as AnyNode | undefined)
  if (name !== undefined && /^(expect|assert|check|verify)[A-Z_]/.test(name)) return true
  return undefined
}

const noWeakOnlyAssertionsBase: LintRule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow tests whose only assertions are existence or does-not-throw checks.' },
    messages: {
      noWeakOnlyAssertions:
        'Every assertion in this test only checks that something exists or did not throw. Assert the value the code produced, or delete the case.',
    },
  },
  create(context: RuleContext) {
    const nodeAssertNames = new Map<string, string>()
    const frames: Array<{ readonly node: AstNode; strong: number; weak: number }> = []
    return {
      ImportDeclaration: trackImports(new Set<string>(), nodeAssertNames),
      CallExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (isTestCall(node) && testCallback(node) !== undefined) {
          frames.push({ node: rawNode, strong: 0, weak: 0 })
          return
        }
        const frame = frames.at(-1)
        if (frame === undefined) return
        const verdict = classifyAssertion(node, nodeAssertNames)
        if (verdict === true) frame.strong += 1
        else if (verdict === false) frame.weak += 1
      },
      'CallExpression:exit'(rawNode: AstNode) {
        const frame = frames.at(-1)
        if (frame?.node !== rawNode) return
        frames.pop()
        const typeLevel = (context.sourceCode.getCommentsInside?.(rawNode) ?? []).some((comment) =>
          comment.value.includes('@ts-expect-error'),
        )
        if (frame.weak > 0 && frame.strong === 0 && !typeLevel) {
          context.report({ node: rawNode, messageId: 'noWeakOnlyAssertions' })
        }
      },
    }
  },
}

// --- no-source-text-assertions ---------------------------------------------------------------

const READ_CALLS = new Set(['readFileSync', 'readFile', 'readdirSync', 'readdir', 'globSync', 'glob', 'file'])
const FS_OBJECTS = new Set(['fs', 'fsp', 'promises', 'Bun'])
const EXEC_CALLS = new Set(['execFileSync', 'execSync', 'spawnSync'])
const TEMP_DIR_CALLS = new Set(['mkdtemp', 'mkdtempSync', 'tmpdir', 'makeTempDir'])
const SOURCE_EXTENSION = /\.(m?[jt]sx?|rs|mdx?|astro|css)$/
const FIXTURE_EXTENSION = /\.(json|sql|txt|csv|ndjson|bin|gz)$/

const isFsRead = (callee: AnyNode | undefined): boolean => {
  if (callee?.type === 'Identifier' && typeof callee.name === 'string') {
    return READ_CALLS.has(callee.name) && callee.name !== 'file'
  }
  if (callee?.type !== 'MemberExpression' || callee.computed === true) return false
  const propName = (callee.property as AnyNode | undefined)?.name
  if (typeof propName !== 'string' || !READ_CALLS.has(propName)) return false
  const obj = callee.object as AnyNode | undefined
  if (obj?.type === 'MetaProperty') return true
  return obj?.type === 'Identifier' && typeof obj.name === 'string' && FS_OBJECTS.has(obj.name)
}

const scanArgs = (
  nodes: ReadonlyArray<AnyNode>,
  anchored: ReadonlySet<string>,
  tempDirs: ReadonlySet<string> = new Set(),
) => {
  const strings: string[] = []
  let isAnchored = false
  let isTemp = false
  for (const node of nodes) {
    walk(node, (child) => {
      if (child.type === 'Literal' && typeof child.value === 'string') strings.push(child.value)
      if (child.type === 'TemplateElement') {
        const cooked = (child.value as { cooked?: string } | undefined)?.cooked ?? ''
        strings.push(cooked)
      }
      if (child.type === 'MetaProperty') isAnchored = true
      if (child.type === 'Identifier' && typeof child.name === 'string') {
        if (child.name === '__dirname' || anchored.has(child.name)) isAnchored = true
        if (tempDirs.has(child.name)) isTemp = true
      }
      if (child.type === 'CallExpression') {
        const name = calleeName(child.callee as AnyNode | undefined)
        if (name !== undefined && TEMP_DIR_CALLS.has(name)) isTemp = true
      }
    })
  }
  return { strings, anchored: isAnchored, temp: isTemp }
}

const noSourceTextAssertionsBase: LintRule = {
  meta: {
    type: 'suggestion',
    docs: { description: "Disallow tests that read the repo's own source files to grep them." },
    messages: {
      noSourceTextAssertions:
        'Do not read source files in a test to assert on their text. That is a lint rule written as a test: it breaks on formatting and passes on equivalent spellings. Use an oxlint rule (`no-restricted-imports`, or a custom oxlint rule) instead.',
    },
  },
  create(context: RuleContext) {
    const anchored = new Set<string>()
    const tempDirs = new Set<string>()
    const trackBinding = (name: string, expr: AnyNode) => {
      const found = scanArgs([expr], new Set(), tempDirs)
      if (found.temp && !found.anchored) {
        tempDirs.add(name)
        return
      }
      if (found.strings.some((value) => FIXTURE_EXTENSION.test(value) || /fixtures/.test(value))) return
      if (found.anchored) anchored.add(name)
    }
    return {
      VariableDeclarator(rawNode: AstNode) {
        const node = asAny(rawNode)
        const id = node.id as AnyNode | undefined
        const init = node.init as AnyNode | null | undefined
        if (id?.type !== 'Identifier' || typeof id.name !== 'string' || init === null || init === undefined) return
        trackBinding(id.name, init)
      },
      AssignmentExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        const left = node.left as AnyNode | undefined
        const right = node.right as AnyNode | undefined
        if (left?.type !== 'Identifier' || typeof left.name !== 'string' || right === undefined) return
        trackBinding(left.name, right)
      },
      CallExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        const callee = node.callee as AnyNode | undefined
        const args = (node.arguments as ReadonlyArray<AnyNode> | undefined) ?? []
        if (isFsRead(callee)) {
          const found = scanArgs(args, anchored, tempDirs)
          if (found.temp && !found.anchored) return
          if (found.strings.some((value) => FIXTURE_EXTENSION.test(value))) return
          const readName = calleeName(callee) ?? ''
          const listing = readName.startsWith('readdir')
          if ((found.anchored && !listing) || found.strings.some((value) => SOURCE_EXTENSION.test(value))) {
            context.report({ node: rawNode, messageId: 'noSourceTextAssertions' })
          }
          return
        }
        const name = calleeName(callee)
        if (name !== undefined && EXEC_CALLS.has(name)) {
          if (scanArgs(args, anchored, tempDirs).strings.some((value) => /\bls-files\b/.test(value))) {
            context.report({ node: rawNode, messageId: 'noSourceTextAssertions' })
          }
        }
      },
    }
  },
}

// --- no-classname-assertions -----------------------------------------------------------------

const isDocumentRoot = (node: AnyNode | undefined): boolean =>
  node?.type === 'MemberExpression' &&
  (node.property as AnyNode | undefined)?.name === 'documentElement' &&
  (node.object as AnyNode | undefined)?.type === 'Identifier' &&
  (node.object as AnyNode).name === 'document'

const isClassRead = (node: AnyNode | undefined): boolean => {
  if (node === undefined) return false
  let target: AnyNode | undefined = node
  while (target?.type === 'MemberExpression' || target?.type === 'CallExpression') {
    if (isDocumentRoot(target)) return false
    target = (target.type === 'CallExpression' ? target.callee : target.object) as AnyNode | undefined
  }
  if (node.type === 'MemberExpression' && node.computed !== true && (node.property as AnyNode | undefined)?.name === 'className') {
    return true
  }
  if (node.type === 'CallExpression') {
    const callee = node.callee as AnyNode | undefined
    const name = calleeName(callee)
    const args = (node.arguments as ReadonlyArray<AnyNode> | undefined) ?? []
    if (name === 'getAttribute' && args[0]?.value === 'class') return true
    if (
      name === 'contains' &&
      (callee?.object as AnyNode | undefined)?.type === 'MemberExpression' &&
      ((callee?.object as AnyNode).property as AnyNode | undefined)?.name === 'classList'
    ) {
      return true
    }
  }
  return false
}

const noClassnameAssertionsBase: LintRule = {
  meta: {
    type: 'suggestion',
    docs: { description: "Disallow assertions on an element's class list." },
    messages: {
      noClassnameAssertions:
        'Do not assert on Tailwind classes. They pin styling, not behavior, and break on every restyle. Assert what the user can observe: role, name, text, state attributes (`aria-*`, `data-*`), or computed geometry.',
    },
  },
  create(context: RuleContext) {
    return {
      CallExpression(rawNode: AstNode) {
        const expectation = readExpect(asAny(rawNode))
        if (expectation === undefined) return
        const rootClass = expectation.matcher === 'toHaveClass' && isDocumentRoot(expectation.subject)
        if ((expectation.matcher === 'toHaveClass' && !rootClass) || isClassRead(expectation.subject)) {
          context.report({ node: rawNode, messageId: 'noClassnameAssertions' })
        }
      },
    }
  },
}

// --- no-exact-name-list ----------------------------------------------------------------------

const PASCAL_NAME = /^[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*$/
const COMMAND_SUBJECT = /command|\bnames\b/i
const LIST_MATCHERS = new Set(['toEqual', 'toStrictEqual'])
const LIST_ASSERTS = new Set(['deepEqual', 'deepStrictEqual'])
const LIST_EXPECT_ROOTS = new Set(['expect', 'assert'])

const isNameElement = (node: AnyNode | null | undefined): boolean => {
  if (node === null || node === undefined) return false
  if (node.type === 'Literal') return typeof node.value === 'string' && PASCAL_NAME.test(node.value)
  return (
    node.type === 'MemberExpression' &&
    node.computed !== true &&
    (node.property as AnyNode | undefined)?.name === 'name' &&
    (node.object as AnyNode | undefined)?.type === 'Identifier' &&
    typeof (node.object as AnyNode).name === 'string' &&
    /^[A-Z]/.test(String((node.object as AnyNode).name))
  )
}

const nameKey = (node: AnyNode): string =>
  node.type === 'Literal' ? String(node.value) : String((node.object as AnyNode).name)

const isNameList = (node: AnyNode | undefined): boolean => {
  if (node?.type !== 'ArrayExpression') return false
  const elements = (node.elements as ReadonlyArray<AnyNode | null> | undefined) ?? []
  if (elements.length < 2) return false
  if (!elements.every(isNameElement)) return false
  return new Set(elements.map((el) => nameKey(el as AnyNode))).size >= 2
}

const noExactNameListBase: LintRule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow pinning an exact list of PascalCase command or message names.' },
    messages: {
      noExactNameList:
        'Do not pin the exact list of command or message names. It breaks whenever an unrelated command is added or reordered. Pin the one command that matters with `toContain`, or assert its effect.',
    },
  },
  create(context: RuleContext) {
    const nodeAssertNames = new Map<string, string>()
    const isCommandList = (subject: AnyNode | undefined, expected: AnyNode | undefined): boolean =>
      subject !== undefined &&
      COMMAND_SUBJECT.test(context.sourceCode.getText(subject as unknown as AstNode)) &&
      isNameList(expected)

    return {
      ImportDeclaration: trackImports(new Set<string>(), nodeAssertNames),
      CallExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        const expectation = readExpect(node, LIST_EXPECT_ROOTS)
        if (expectation !== undefined) {
          if (
            !expectation.negated &&
            LIST_MATCHERS.has(expectation.matcher) &&
            isCommandList(expectation.subject, expectation.args[0])
          ) {
            context.report({ node: rawNode, messageId: 'noExactNameList' })
          }
          return
        }
        const assertion = readAssert(node, nodeAssertNames)
        if (
          assertion !== undefined &&
          LIST_ASSERTS.has(assertion.name) &&
          isCommandList(assertion.args[0], assertion.args[1])
        ) {
          context.report({ node: rawNode, messageId: 'noExactNameList' })
        }
      },
    }
  },
}

// --- no-sql-text-pin -------------------------------------------------------------------------

const SQL_SUBJECT = /sql|statement/i
const SQL_SUBJECT_NAMES = new Set(['query', 'queryText', 'doc', 'gql', 'graphql'])
const SQL_MATCHERS = new Set(['toContain', 'toMatch'])
const SQL_ASSERTS = new Set(['include', 'match'])

const sqlSubjectName = (node: AnyNode | undefined): string | undefined => {
  if (node?.type === 'Identifier' && typeof node.name === 'string') return node.name
  if (node?.type !== 'MemberExpression' || node.computed === true) return undefined
  const root = memberRoot(node)
  if (root.type === 'Identifier' && root.name === 'document') return undefined
  const prop = node.property as AnyNode | undefined
  return typeof prop?.name === 'string' ? prop.name : undefined
}

const isSqlSubject = (node: AnyNode | undefined): boolean => {
  const name = sqlSubjectName(node)
  return name !== undefined && (SQL_SUBJECT.test(name) || SQL_SUBJECT_NAMES.has(name))
}

const pinText = (node: AnyNode | undefined): string | undefined => {
  if (node?.type === 'Literal') {
    if (typeof node.value === 'string') return node.value
    const regex = node.regex as { pattern?: string } | undefined
    if (typeof regex?.pattern === 'string') return regex.pattern.replace(/\\(.)/g, '$1')
    return undefined
  }
  if (node?.type === 'TemplateLiteral') {
    const quasis = (node.quasis as ReadonlyArray<{ value?: { cooked?: string } }> | undefined) ?? []
    return quasis.map((quasi) => quasi.value?.cooked ?? '').join('${}')
  }
  return undefined
}

const PREDICATE_PINS = [
  /OrgId|orgFilter|\borg|tenant/i,
  /\b(PRE)?WHERE\b|\bHAVING\b/,
  /\s(<=|>=|<>|!=|<|>)(\s|$)|!=|<=|>=|\s=(\s|$)|=\s*'/,
  /\bBETWEEN\b|\bIN\b|\bNOT\b|\b(I)?LIKE\b/,
  /ifNotFinite|isFinite|isNaN|SampleRate|Weighted/,
  /\bLIMIT\b|\bOFFSET\b/,
  /__PARAM_|\{[a-z]\w*:\w/,
  /\\'|\\\\|''|`/,
  /\d{4}-\d{2}-\d{2}/,
  /_(geq|gt|leq|lt|neq|in|notin|like)\b|\bfilter\b|:\s*"[^"]*"/,
  /\b(mapContains|has|hasAny|hasAll|startsWith|endsWith|position\w*|match|multiSearch\w*|(not)?[eE]mpty|isNull|isNotNull)\(/,
  /^'[^']*'$/,
  /^[a-z0-9][a-z0-9._-]*$/,
  /^FROM \w+$/,
  /\w\(/,
  /\b(GROUP|ORDER|PARTITION) BY\b|\bINTERVAL\b/,
]

const COSMETIC_PINS = [
  /\bAS\s+[`"]?\w+/,
  /\bFORMAT\b/,
  /\bUNION(\s+ALL)?\b/,
  /^\s*SELECT\s*$/,
  /^\s*((LEFT|RIGHT|INNER|CROSS|FULL)\s+)?JOIN\s*$/,
]

const isProjectionPin = (text: string): boolean =>
  /[A-Za-z]{2}/.test(text.replaceAll('${}', '')) &&
  COSMETIC_PINS.some((pattern) => pattern.test(text)) &&
  !PREDICATE_PINS.some((pattern) => pattern.test(text))

const noSqlTextPinBase: LintRule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow pinning projection or clause text of a compiled SQL or GraphQL query.' },
    messages: {
      noSqlTextPin:
        'Do not pin the shape of a compiled query (`col AS alias`, `FORMAT JSON`, `UNION ALL`). It breaks on every refactor and catches no bugs. Keep predicate and security pins (org/tenant, WHERE, comparisons, IN, LIMIT, params, escaping) and negated checks; otherwise assert decoded rows or bound parameters.',
    },
  },
  create(context: RuleContext) {
    const report = (rawNode: AstNode, subject: AnyNode | undefined, pin: AnyNode | undefined) => {
      if (!isSqlSubject(subject)) return
      const text = pinText(pin)
      if (text !== undefined && isProjectionPin(text)) {
        context.report({ node: rawNode, messageId: 'noSqlTextPin' })
      }
    }
    return {
      CallExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        const expectation = readExpect(node)
        if (expectation !== undefined) {
          if (!expectation.negated && SQL_MATCHERS.has(expectation.matcher)) {
            report(rawNode, expectation.subject, expectation.args[0])
          }
          return
        }
        const callee = node.callee as AnyNode | undefined
        if (
          callee?.type === 'MemberExpression' &&
          callee.computed !== true &&
          (callee.object as AnyNode | undefined)?.type === 'Identifier' &&
          (callee.object as AnyNode).name === 'assert' &&
          typeof (callee.property as AnyNode | undefined)?.name === 'string' &&
          SQL_ASSERTS.has(String((callee.property as AnyNode).name))
        ) {
          const args = (node.arguments as ReadonlyArray<AnyNode> | undefined) ?? []
          report(rawNode, args[0], args[1])
        }
      },
    }
  },
}

// --- no-weakened-oracle ----------------------------------------------------------------------

const ORACLE_TEST_FNS = new Set(['it', 'test', 'describe'])
const ORACLE_WEAKENING = new Set(['skip', 'skipIf', 'runIf', 'fails', 'todo', 'only'])

const noWeakenedOracleBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Oracle, tear, property, and fuzz suites are never skipped, quarantined, or focused.' },
    messages: {
      weakened:
        '`{{fn}}.{{modifier}}` weakens an oracle/property test. Fix the system under test or update the law instead of skipping or focusing.',
    },
  },
  create(context: RuleContext) {
    return {
      MemberExpression(rawNode: AstNode) {
        const node = asAny(rawNode)
        const prop = node.property as AnyNode | undefined
        if (node.computed === true || prop?.type !== 'Identifier' || typeof prop.name !== 'string') return
        if (!ORACLE_WEAKENING.has(prop.name)) return
        let root = node.object as AnyNode | undefined
        while (root?.type === 'MemberExpression') root = root.object as AnyNode | undefined
        if (root?.type !== 'Identifier' || typeof root.name !== 'string' || !ORACLE_TEST_FNS.has(root.name)) return
        context.report({
          node: rawNode,
          messageId: 'weakened',
          data: { fn: root.name, modifier: prop.name },
        })
      },
    }
  },
}

export const TEST_SLOP_PLUGIN_NAME = 'test-slop'

export const testSlopRules: Readonly<Record<string, LintRule>> = {
  'no-classname-assertions': withRatchet('test-slop/no-classname-assertions', noClassnameAssertionsBase),
  'no-constant-pin': withRatchet('test-slop/no-constant-pin', noConstantPinBase),
  'no-exact-name-list': withRatchet('test-slop/no-exact-name-list', noExactNameListBase),
  'no-source-text-assertions': withRatchet('test-slop/no-source-text-assertions', noSourceTextAssertionsBase),
  'no-sql-text-pin': withRatchet('test-slop/no-sql-text-pin', noSqlTextPinBase),
  'no-weak-only-assertions': withRatchet('test-slop/no-weak-only-assertions', noWeakOnlyAssertionsBase),
  'no-weakened-oracle': withRatchet('test-slop/no-weakened-oracle', noWeakenedOracleBase),
}

const testSlopPlugin = {
  meta: { name: TEST_SLOP_PLUGIN_NAME },
  rules: testSlopRules,
}

export default testSlopPlugin

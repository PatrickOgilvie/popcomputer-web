/**
 * `ui-craft`: portable Tailwind + React UI design-craft rules.
 *
 * Adapted from Maple's `systomic-rules.mjs` and `design-rules.mjs`:
 * - `focus-visible`: prefer `focus-visible:` over `focus:` so mouse clicks don't paint focus rings
 * - `prefer-dvh`: prefer `h-dvh`/`min-h-dvh`/`100dvh` over `h-screen`/`100vh` on mobile viewports
 * - `max-blur`: keep blur / backdrop-blur <= 20px to avoid Safari/GPU paint cliffs
 * - `no-transition-all`: name transitioned properties explicitly instead of `transition-all`
 * - `instant-state`: avoid easing color transitions on hover/active state changes
 * - `hover-needs-active`: pair `hover:` utilities with `active:` for touch responsiveness
 * - `max-animation-duration`: cap interactive UI motion at 300ms
 * - `couldnt-copy`: write user-facing failure copy as "Couldn't …" rather than "Failed to …"
 */

import type { AstNode, LintRule, RuleContext } from './ast.js'
import { withRatchet } from './ratchet.js'

type AnyNode = Record<string, unknown> & { readonly type: string; readonly parent?: AnyNode | null }
const asAny = (node: unknown): AnyNode => node as AnyNode

/** Split `dark:hover:bg-x` into `{ variants: ['dark', 'hover'], utility: 'bg-x' }`, ignoring colons in brackets. */
export function splitTailwindToken(token: string): { readonly variants: ReadonlyArray<string>; readonly utility: string } {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < token.length; i += 1) {
    const c = token[i]
    if (c === '[' || c === '(') depth += 1
    else if (c === ']' || c === ')') depth -= 1
    else if (c === ':' && depth === 0) {
      parts.push(token.slice(start, i))
      start = i + 1
    }
  }
  parts.push(token.slice(start))
  return { variants: parts.slice(0, -1), utility: parts.at(-1) ?? '' }
}

const classStrings = (check: (node: AstNode, tokens: ReadonlyArray<string>) => void) => ({
  Literal(rawNode: AstNode) {
    const node = asAny(rawNode)
    if (typeof node.value === 'string') {
      const tokens = node.value.split(/\s+/).filter(Boolean)
      if (tokens.length > 0) check(rawNode, tokens)
    }
  },
  TemplateElement(rawNode: AstNode) {
    const node = asAny(rawNode)
    const raw = (node.value as { raw?: string } | undefined)?.raw ?? ''
    const tokens = raw.split(/\s+/).filter(Boolean)
    if (tokens.length > 0) check(rawNode, tokens)
  },
})

// --- focus-visible ---------------------------------------------------------------------------

const FOCUS_VARIANT = /^((?:group|peer)-)?focus(\/.+)?$/

const focusVisibleBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Use `focus-visible:` instead of `focus:` so mouse clicks do not draw keyboard focus rings.' },
    messages: {
      bad: '`{{token}}` styles mouse focus too. Use `{{replacement}}` so focus styling shows for keyboard navigation.',
    },
  },
  create(context: RuleContext) {
    return classStrings((node, tokens) => {
      for (const token of tokens) {
        const { variants, utility } = splitTailwindToken(token)
        if (!variants.some((variant) => FOCUS_VARIANT.test(variant))) continue
        const replacement = [
          ...variants.map((variant) =>
            variant.replace(FOCUS_VARIANT, (_, prefix = '', group = '') => `${prefix}focus-visible${group}`),
          ),
          utility,
        ].join(':')
        context.report({ node, messageId: 'bad', data: { token, replacement } })
      }
    })
  },
}

// --- prefer-dvh ------------------------------------------------------------------------------

const DVH_UTILITIES = new Map([
  ['h-screen', 'h-dvh'],
  ['min-h-screen', 'min-h-dvh'],
  ['max-h-screen', 'max-h-dvh'],
])
const VH_HEIGHT_UTILITY = /^(?:min-|max-)?h-\[.*(?<![\w.])100vh\b.*\]$/
const VH_STYLE_PROPERTIES = new Set(['height', 'minHeight', 'maxHeight', 'min-height', 'max-height', '--available-height'])

const propertyKeyName = (key: AnyNode | undefined): string | undefined =>
  key?.type === 'Identifier' && typeof key.name === 'string'
    ? key.name
    : key?.type === 'Literal' && typeof key.value === 'string'
      ? key.value
      : undefined

const preferDvhBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Use `dvh` instead of `h-screen` / `100vh` so mobile toolbars do not clip full-height views.' },
    messages: {
      bad: '`{{token}}` ignores mobile browser toolbars and clips full-height layouts. Use `{{replacement}}`.',
    },
  },
  create(context: RuleContext) {
    return {
      ...classStrings((node, tokens) => {
        for (const token of tokens) {
          const { variants, utility } = splitTailwindToken(token)
          const bare = utility.replace(/^!|!$/g, '')
          const mapped = DVH_UTILITIES.get(bare)
          if (mapped !== undefined) {
            const replacement = [...variants, utility.replace(bare, mapped)].join(':')
            context.report({ node, messageId: 'bad', data: { token, replacement } })
            continue
          }
          if (VH_HEIGHT_UTILITY.test(bare)) {
            const replacement = token.replace(/(?<![\w.])100vh\b/g, '100dvh')
            context.report({ node, messageId: 'bad', data: { token, replacement } })
          }
        }
      }),
      Property(rawNode: AstNode) {
        const node = asAny(rawNode)
        const key = propertyKeyName(node.key as AnyNode | undefined)
        if (key === undefined || !VH_STYLE_PROPERTIES.has(key)) return
        const value = node.value as AnyNode | undefined
        if (value?.type !== 'Literal' || typeof value.value !== 'string') return
        if (!/(?<![\w.])100vh\b/.test(value.value)) return
        context.report({
          node: value as unknown as AstNode,
          messageId: 'bad',
          data: {
            token: value.value,
            replacement: value.value.replace(/(?<![\w.])100vh\b/g, '100dvh'),
          },
        })
      },
    }
  },
}

// --- max-blur --------------------------------------------------------------------------------

const MAX_BLUR_PX = 20
const NAMED_OVER_BLUR = /^(?:backdrop-)?blur-(xl|2xl|3xl)$/
const ARBITRARY_BLUR = /^(?:backdrop-)?blur-\[(\d*\.?\d+)(px|rem)\]$/

export function isOverBlur(bare: string): boolean {
  if (NAMED_OVER_BLUR.test(bare)) return true
  const match = ARBITRARY_BLUR.exec(bare)
  if (match === null) return false
  const px = match[2] === 'rem' ? Number(match[1]) * 16 : Number(match[1])
  return px > MAX_BLUR_PX
}

const maxBlurBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep blur and backdrop-blur radii at or under 20px to avoid expensive paint passes.' },
    messages: {
      bad: '`{{token}}` blurs past 20px, which is expensive to paint (especially in Safari). Cap at `blur-lg` (16px) or use a soft gradient.',
    },
  },
  create(context: RuleContext) {
    return classStrings((node, tokens) => {
      for (const token of tokens) {
        const bare = splitTailwindToken(token).utility.replace(/^!|!$/g, '')
        if (isOverBlur(bare)) context.report({ node, messageId: 'bad', data: { token } })
      }
    })
  },
}

// --- no-transition-all -----------------------------------------------------------------------

const noTransitionAllBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Name transitioned properties explicitly instead of using `transition-all`.' },
    messages: {
      bad: '`{{token}}` animates every property, including layout and colours. Name what moves explicitly, e.g. `transition-[opacity,transform]`.',
    },
  },
  create(context: RuleContext) {
    return classStrings((node, tokens) => {
      for (const token of tokens) {
        const bare = splitTailwindToken(token).utility.replace(/^!|!$/g, '')
        if (bare === 'transition-all') context.report({ node, messageId: 'bad', data: { token } })
      }
    })
  },
}

// --- instant-state ---------------------------------------------------------------------------

const COLOR_PROPS = new Set([
  'color',
  'colors',
  'background',
  'background-color',
  'border-color',
  'outline-color',
  'box-shadow',
  'fill',
  'stroke',
  'text-decoration-color',
])
const EASED_COLOR_PROPS = new Set([...COLOR_PROPS].filter((prop) => prop !== 'box-shadow'))

const instantStateBase: LintRule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Hover and press state colours land instantaneously; only movement eases.' },
    messages: {
      bad: '`{{token}}` eases a colour on a string with hover or press states. Transition only properties that move (opacity, translate, scale, rotate).',
      color: '`{{token}}` eases a colour. Transition only properties that move (opacity, translate, scale, rotate).',
    },
  },
  create(context: RuleContext) {
    return classStrings((node, tokens) => {
      const parsed = tokens.map(splitTailwindToken)
      const interactive = parsed.some(({ variants }) => variants.includes('hover') || variants.includes('active'))
      parsed.forEach(({ variants, utility }, i) => {
        const bare = utility.replace(/^!|!$/g, '')
        const list = /^transition-\[([^\]]+)\]$/.exec(bare)
        const props = list === null ? [] : list[1]!.split(',')
        if (bare === 'transition-colors' || props.some((prop) => EASED_COLOR_PROPS.has(prop))) {
          context.report({ node, messageId: 'color', data: { token: tokens[i] ?? bare } })
        } else if (
          variants.length === 0 &&
          interactive &&
          (bare === 'transition' || bare === 'transition-shadow' || props.some((prop) => COLOR_PROPS.has(prop)))
        ) {
          context.report({ node, messageId: 'bad', data: { token: tokens[i] ?? bare } })
        }
      })
    })
  },
}

// --- hover-needs-active ----------------------------------------------------------------------

const hoverNeedsActiveBase: LintRule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Pair hover states with an active twin for touch devices.' },
    messages: {
      bad: '`{{token}}` has no `active:` twin in the same class string. Add `{{twin}}` so touch presses give matching feedback.',
    },
  },
  create(context: RuleContext) {
    const rootOf = (utility: string) => utility.replace(/^-/, '').split('-')[0] ?? ''
    return classStrings((node, tokens) => {
      const parsed = tokens.map(splitTailwindToken)
      const roots = new Set(parsed.map(({ variants, utility }) => `${variants.join(':')}|${rootOf(utility)}`))
      const pressedRoots = new Set(
        parsed
          .filter(({ variants }) => variants.some((v) => v.startsWith('[') && v.includes(':active')))
          .map(({ utility }) => rootOf(utility)),
      )
      parsed.forEach(({ variants, utility }, i) => {
        const at = variants.indexOf('hover')
        if (at === -1) return
        const twinVariants = variants.map((v, j) => (j === at ? 'active' : v))
        if (roots.has(`${twinVariants.join(':')}|${rootOf(utility)}`) || pressedRoots.has(rootOf(utility))) return
        context.report({
          node,
          messageId: 'bad',
          data: { token: tokens[i] ?? utility, twin: [...twinVariants, utility].join(':') },
        })
      })
    })
  },
}

// --- max-animation-duration ------------------------------------------------------------------

const MAX_UI_DURATION_MS = 300
const DURATION_UTILITY = /^duration-(?:(\d+)|\[(\d*\.?\d+)(ms|s)\])$/
const UI_MOTION_SIGNAL =
  /^(?:animate-in|animate-out|transition-opacity|transition-all|transition-\[(?:.*(?:opacity|scale|translate|transform).*)\])$/

const parseDurationMs = (utility: string): number | undefined => {
  const match = DURATION_UTILITY.exec(utility)
  if (match === null) return undefined
  if (match[1] !== undefined) return Number(match[1])
  const value = Number(match[2])
  return match[3] === 's' ? value * 1000 : value
}

const maxAnimationDurationBase: LintRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep interactive UI motion at or under 300ms.' },
    messages: {
      bad: '`{{token}}` exceeds the 300ms interactive UI motion cap ({{ms}}ms). Keep UI transitions snappy (<= 300ms).',
    },
  },
  create(context: RuleContext) {
    return classStrings((node, tokens) => {
      const parsed = tokens.map((token) => {
        const { variants, utility } = splitTailwindToken(token)
        return { token, variants, bare: utility.replace(/^!|!$/g, '') }
      })
      const motion = parsed.some(
        ({ variants, bare }) =>
          UI_MOTION_SIGNAL.test(bare) ||
          variants.some(
            (v) => v === 'starting' || v === 'data-starting-style' || v === 'data-ending-style' || v.startsWith('data-[active='),
          ),
      )
      if (!motion) return
      for (const { token, bare } of parsed) {
        const ms = parseDurationMs(bare)
        if (ms !== undefined && ms > MAX_UI_DURATION_MS) {
          context.report({ node, messageId: 'bad', data: { token, ms } })
        }
      }
    })
  },
}

// --- couldnt-copy ----------------------------------------------------------------------------

const couldntCopyBase: LintRule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Write user-facing failures as "Couldn\'t {verb} {object}" rather than "Failed to …".' },
    messages: {
      bad: 'Write user-facing failures as "Couldn\'t {verb} {object}", not "Failed to …".',
    },
  },
  create(context: RuleContext) {
    const check = (node: AstNode, text: string) => {
      if (text.startsWith('Failed to ') && !text.startsWith('Failed to fetch')) {
        context.report({ node, messageId: 'bad' })
      }
    }
    return {
      Literal(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (typeof node.value === 'string') check(rawNode, node.value)
      },
      JSXText(rawNode: AstNode) {
        const node = asAny(rawNode)
        if (typeof node.value === 'string') check(rawNode, node.value.trim())
      },
      TemplateLiteral(rawNode: AstNode) {
        const node = asAny(rawNode)
        const first = (node.quasis as ReadonlyArray<{ value?: { raw?: string } }> | undefined)?.[0]?.value?.raw
        if (typeof first === 'string') check(rawNode, first)
      },
    }
  },
}

export const UI_CRAFT_PLUGIN_NAME = 'ui-craft'

export const uiCraftRules: Readonly<Record<string, LintRule>> = {
  'couldnt-copy': withRatchet('ui-craft/couldnt-copy', couldntCopyBase),
  'focus-visible': withRatchet('ui-craft/focus-visible', focusVisibleBase),
  'hover-needs-active': withRatchet('ui-craft/hover-needs-active', hoverNeedsActiveBase),
  'instant-state': withRatchet('ui-craft/instant-state', instantStateBase),
  'max-animation-duration': withRatchet('ui-craft/max-animation-duration', maxAnimationDurationBase),
  'max-blur': withRatchet('ui-craft/max-blur', maxBlurBase),
  'no-transition-all': withRatchet('ui-craft/no-transition-all', noTransitionAllBase),
  'prefer-dvh': withRatchet('ui-craft/prefer-dvh', preferDvhBase),
}

const uiCraftPlugin = {
  meta: { name: UI_CRAFT_PLUGIN_NAME },
  rules: uiCraftRules,
}

export default uiCraftPlugin

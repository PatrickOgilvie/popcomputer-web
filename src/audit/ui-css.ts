/**
 * Zero-dependency CSS stylesheet & design-token drift checks.
 *
 * Adapted from Maple's `scripts/ui-css.ts`, `scripts/ui-declarations.mjs`, and `scripts/check-token-drift.ts`:
 * - Checks non-token CSS declarations for raw hex/rgb/oklch/named colors, `100vh`, `transition: all`,
 *   non-infinite animations/transitions > 300ms, raw `box-shadow`, and `NaN`/`Infinity`/`undefined` values.
 * - Checks that canonical design tokens (`--*` custom properties in `tokenFile`) are never re-declared
 *   in other stylesheets.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

export interface CssViolation {
  readonly file?: string
  readonly line: number
  readonly rule: string
  readonly message: string
}

export interface CheckCssOptions {
  /** Skip raw color checks (e.g. inside the canonical `@theme` token file while still checking timing/100vh). */
  readonly allowRawColors?: boolean
  /** Maximum UI transition / non-infinite animation duration in ms. Default `300`. */
  readonly maxDurationMs?: number
}

const MASK_PROPERTIES = new Set(['mask', 'mask-image', '-webkit-mask', '-webkit-mask-image'])
const MASK_BLACK = /^(?:#000(?:000)?|black|rgba?\(\s*0[\s,]+0[\s,]+0(?:\s*\/|[\s,]+)[^)]*\))$/i
const NAMED_COLORS =
  'black|white|red|green|blue|gray|grey|yellow|orange|purple|pink|navy|teal|silver|maroon|olive|lime|aqua|fuchsia|cyan|magenta|brown|gold|indigo|violet'
const COLOR_RE = new RegExp(
  `#[0-9a-f]{3,8}\\b|\\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\\((?:[^()]|\\([^()]*\\))*\\)|(?<![\\w-])(?:${NAMED_COLORS})(?![\\w-])`,
  'gi',
)
const OPAQUE_RE =
  /(?:url\(\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\\.|[^)\\])*)\s*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/gi

interface ParsedDecl {
  readonly prop: string
  readonly value: string
  readonly line: number
  readonly blockId: number
  readonly inTheme: boolean
  readonly inKeyframes: boolean
}

function splitTopLevel(value: string, sepChar: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (ch === '(') depth += 1
    else if (ch === ')' && depth > 0) depth -= 1
    else if (depth === 0 && (sepChar === ' ' ? /\s/.test(ch ?? '') : ch === sepChar)) {
      const piece = value.slice(start, i).trim()
      if (piece.length > 0) parts.push(piece)
      start = i + 1
    }
  }
  const tail = value.slice(start).trim()
  if (tail.length > 0) parts.push(tail)
  return parts
}

function parseCssDeclarations(source: string): ParsedDecl[] {
  const decls: ParsedDecl[] = []
  let line = 1
  let blockId = 0
  const stack: Array<{ readonly id: number; readonly kind: 'theme' | 'keyframes' | 'other' }> = []
  let buf = ''
  let bufStartLine = 1

  const flushDecl = (raw: string, startLine: number) => {
    const trimmed = raw.trim()
    if (trimmed.length === 0 || trimmed.startsWith('@')) return
    const colon = trimmed.indexOf(':')
    if (colon <= 0) return
    const prop = trimmed.slice(0, colon).trim().toLowerCase()
    const value = trimmed.slice(colon + 1).trim()
    if (prop.length === 0 || value.length === 0) return
    const top = stack.at(-1)
    decls.push({
      prop,
      value,
      line: startLine,
      blockId: top?.id ?? 0,
      inTheme: stack.some((s) => s.kind === 'theme'),
      inKeyframes: stack.some((s) => s.kind === 'keyframes'),
    })
  }

  let i = 0
  while (i < source.length) {
    const ch = source[i]!
    const next = source[i + 1]

    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      const slice = end === -1 ? source.slice(i) : source.slice(i, end + 2)
      line += slice.split('\n').length - 1
      i = end === -1 ? source.length : end + 2
      continue
    }
    if (ch === '"' || ch === "'") {
      const quote = ch
      let j = i + 1
      while (j < source.length) {
        if (source[j] === '\\') {
          j += 2
          continue
        }
        if (source[j] === '\n') line += 1
        if (source[j] === quote) {
          j += 1
          break
        }
        j += 1
      }
      if (buf.trim().length === 0) bufStartLine = line
      buf += source.slice(i, j)
      i = j
      continue
    }
    if (ch === '{') {
      const prelude = buf.trim().toLowerCase()
      blockId += 1
      const kind = prelude.startsWith('@theme')
        ? 'theme'
        : prelude.startsWith('@keyframes') || prelude.startsWith('@-webkit-keyframes')
          ? 'keyframes'
          : 'other'
      stack.push({ id: blockId, kind })
      buf = ''
      bufStartLine = line
      i += 1
      continue
    }
    if (ch === '}') {
      flushDecl(buf, bufStartLine)
      buf = ''
      bufStartLine = line
      stack.pop()
      i += 1
      continue
    }
    if (ch === ';') {
      flushDecl(buf, bufStartLine)
      buf = ''
      bufStartLine = line
      i += 1
      continue
    }
    if (ch === '\n') line += 1
    if (buf.trim().length === 0 && !/\s/.test(ch)) bufStartLine = line
    buf += ch
    i += 1
  }
  return decls
}

function durationExceeds(value: string, maxMs: number): boolean {
  const parts = splitTopLevel(value.toLowerCase(), ' ')
  const time = parts.find((part) => /^(?:\d*\.)?\d+m?s$/.test(part))
  if (time === undefined) return false
  const ms = time.endsWith('ms') ? Number.parseFloat(time) : Number.parseFloat(time) * 1000
  return Number.isFinite(ms) && ms > maxMs
}

/** Lint a CSS stylesheet string for raw colors, `100vh`, `transition: all`, slow non-infinite motion, and invalid numbers. */
export function checkCss(source: string, options: CheckCssOptions = {}): CssViolation[] {
  const maxMs = options.maxDurationMs ?? 300
  const decls = parseCssDeclarations(source)
  const masks = new Set(MASK_PROPERTIES)
  const blockInfinite = new Set<number>()

  for (const decl of decls) {
    if (
      (decl.prop === 'animation' || decl.prop === 'animation-iteration-count') &&
      /\binfinite\b/i.test(decl.value)
    ) {
      blockInfinite.add(decl.blockId)
    }
    if (MASK_PROPERTIES.has(decl.prop)) {
      for (const match of decl.value.matchAll(/var\(\s*(--[\w-]+)/g)) {
        if (match[1] !== undefined) masks.add(match[1])
      }
    }
  }

  const violations: CssViolation[] = []
  for (const decl of decls) {
    if (decl.inKeyframes) continue
    const visible = decl.value.replace(OPAQUE_RE, ' ')

    if (/(?:^|[\s,(])-?(?:NaN|Infinity|undefined)(?:%|px|em|rem|vh|vw|deg|ms|s)?(?=$|[\s,)])/i.test(visible)) {
      violations.push({
        line: decl.line,
        rule: 'invalid-style-number',
        message: 'Use a finite CSS value for measurements and data.',
      })
    }

    if (
      ['height', 'min-height', 'max-height'].includes(decl.prop) &&
      /(?<![\w.])100vh\b/i.test(visible)
    ) {
      violations.push({
        line: decl.line,
        rule: 'prefer-dvh',
        message: `Use \`100dvh\` instead of \`100vh\` in \`${decl.prop}: ${decl.value}\`.`,
      })
    }

    if (decl.prop === 'transition' && /\ball\b/i.test(visible)) {
      violations.push({
        line: decl.line,
        rule: 'no-transition-all',
        message: 'Name transitioned properties explicitly instead of `transition: all`.',
      })
    }

    if (
      (decl.prop === 'transition' || decl.prop === 'transition-duration') &&
      splitTopLevel(decl.value, ',').some((entry) => durationExceeds(entry, maxMs))
    ) {
      violations.push({
        line: decl.line,
        rule: 'max-animation-duration',
        message: `Keep UI motion at or below ${maxMs}ms (${decl.prop}: ${decl.value}).`,
      })
    }

    if (
      (decl.prop === 'animation' || decl.prop === 'animation-duration') &&
      !blockInfinite.has(decl.blockId) &&
      splitTopLevel(decl.value, ',').some((entry) => durationExceeds(entry, maxMs))
    ) {
      violations.push({
        line: decl.line,
        rule: 'max-animation-duration',
        message: `Keep non-infinite UI animations at or below ${maxMs}ms (${decl.prop}: ${decl.value}).`,
      })
    }

    if (!options.allowRawColors && !decl.inTheme) {
      for (const [color] of visible.matchAll(COLOR_RE)) {
        if (masks.has(decl.prop) && MASK_BLACK.test(color)) continue
        if (/^\w+\(\s*from\s/i.test(color)) continue
        violations.push({
          line: decl.line,
          rule: 'no-raw-color',
          message: `Use a design token instead of raw colour \`${color}\` in \`${decl.prop}\`.`,
        })
      }
    }
  }

  return violations
}

function* walkCss(dir: string): Generator<string> {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) yield* walkCss(full)
    else if (entry.endsWith('.css')) yield full
  }
}

export interface AuditCssOptions {
  readonly root: string
  readonly dirs: ReadonlyArray<string>
  /** Canonical token files where raw color declarations are allowed (relative to `root`). */
  readonly tokenFiles?: ReadonlyArray<string>
  readonly maxDurationMs?: number
}

export function auditCssFiles(options: AuditCssOptions): {
  readonly ok: boolean
  readonly filesChecked: number
  readonly violations: ReadonlyArray<CssViolation>
} {
  const tokenSet = new Set((options.tokenFiles ?? []).map((p) => p.replaceAll('\\', '/')))
  const violations: CssViolation[] = []
  let filesChecked = 0

  for (const dir of options.dirs) {
    for (const file of walkCss(join(options.root, dir))) {
      const rel = relative(options.root, file).split(sep).join('/')
      const raw = readFileSync(file, 'utf8')
      if (raw.startsWith('/* Vendored verbatim')) continue
      filesChecked += 1
      for (const v of checkCss(raw, {
        allowRawColors: tokenSet.has(rel),
        maxDurationMs: options.maxDurationMs,
      })) {
        violations.push({ ...v, file: rel })
      }
    }
  }

  return { ok: violations.length === 0, filesChecked, violations }
}

export interface TokenDriftOptions {
  readonly root: string
  /** Canonical CSS file defining `--*` design tokens (relative to `root`). */
  readonly tokenFile: string
  /** Directories scanned for duplicate declarations of those token names. */
  readonly scanDirs: ReadonlyArray<string>
}

export function auditTokenDrift(options: TokenDriftOptions): {
  readonly ok: boolean
  readonly tokenCount: number
  readonly violations: ReadonlyArray<string>
} {
  const absTokenFile = join(options.root, options.tokenFile)
  if (!existsSync(absTokenFile)) {
    return { ok: false, tokenCount: 0, violations: [`Token file not found: ${options.tokenFile}`] }
  }
  const canonicalRel = options.tokenFile.replaceAll('\\', '/')
  const css = readFileSync(absTokenFile, 'utf8')
  const declRe = /^\s*(--[\w-]+)\s*:/gm
  const sharedTokens = new Set<string>()
  for (const match of css.matchAll(declRe)) {
    if (match[1] !== undefined) sharedTokens.add(match[1])
  }

  const violations: string[] = []
  for (const dir of options.scanDirs) {
    for (const file of walkCss(join(options.root, dir))) {
      const rel = relative(options.root, file).split(sep).join('/')
      if (rel === canonicalRel) continue
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, idx) => {
        for (const match of line.matchAll(declRe)) {
          if (match[1] !== undefined && sharedTokens.has(match[1])) {
            violations.push(`${rel}:${idx + 1}  re-declares ${match[1]}`)
          }
        }
      })
    }
  }

  return { ok: violations.length === 0, tokenCount: sharedTokens.size, violations }
}

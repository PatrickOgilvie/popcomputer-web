import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { WebPage } from '@popcomputer/web/react'

// Read as the module loads, which the server does too.
const wide = window.innerWidth > 800 // expect: no-browser-globals-in-render

// A helper runs when it is called, which the rule cannot follow.
function savedTheme(): string | null {
  return localStorage.getItem('theme')
}

function useStoredTheme(): string {
  // A hook's body runs while the page draws.
  return sessionStorage.getItem('theme') ?? 'light' // expect: no-browser-globals-in-render
}

const Theme: WebPage<'Theme'> = () => {
  const [theme, setTheme] = useState('light')
  const stored = useStoredTheme()
  const language = navigator.language // expect: no-browser-globals-in-render
  const dark = typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  const title = typeof document === 'undefined' ? '' : document.title

  useEffect(() => {
    // An effect runs only in the browser.
    setTheme(savedTheme() ?? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'))
  }, [])

  return (
    <button type="button" onClick={() => document.body.classList.toggle('dark')}>
      {theme} {stored} {language} {String(dark)} {title} {String(wide)}
    </button>
  )
}

export default Theme

// A prop named after a global is the prop.
export function WindowLabel({ window }: { readonly window: string }) {
  return <span>{window === 'all' ? 'All time' : window}</span>
}

// A portal into the document's body draws on the server too.
export function Tooltip({ text }: { readonly text: string }) {
  return createPortal(<span>{text}</span>, document.body) // expect: no-browser-globals-in-render
}

// Synchronous render hooks run on the server too.
export function Measured() {
  const width = useMemo(() => window.innerWidth, []) // expect: no-browser-globals-in-render
  const [saved] = useState(() => localStorage.getItem('theme') ?? 'light') // expect: no-browser-globals-in-render
  return <span>{width} {saved}</span>
}

// Passing a bare browser global as a JSX expression prop still reads it during render.
function PortalHost({ container }: { readonly container: unknown }) {
  return <span>{String(Boolean(container))}</span>
}
export function BareGlobalProp() {
  return <PortalHost container={document} /> // expect: no-browser-globals-in-render
}

// Default parameter values and renamed keys do not shadow the browser global.
export function DefaultWidth({ width = window.innerWidth }: { readonly width?: number }) { // expect: no-browser-globals-in-render
  return <span>{width}</span>
}

export function RenamedWindowProp({ window: label }: { readonly window: string }) {
  return <span>{label} {window.innerWidth}</span> // expect: no-browser-globals-in-render
}

// Checking typeof on an unrelated value or in the wrong branch does not guard the browser global.
export function UnrelatedTypeof({ label }: { readonly label: unknown }) {
  if (typeof label === 'string') {
    return <span>{window.location.href}</span> // expect: no-browser-globals-in-render
  }
  return null
}

export function InvertedGuard() {
  return <span>{typeof window === 'undefined' ? window.innerWidth : 0}</span> // expect: no-browser-globals-in-render
}

// An early-return guard keeps every following statement in the browser.
export function EarlyReturnGuarded() {
  if (typeof window === 'undefined') return null
  const width = useMemo(() => window.innerWidth, [])
  return <span>{document.title} {width}</span>
}

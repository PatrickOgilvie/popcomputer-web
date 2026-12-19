import { useEffect, useState } from 'react'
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

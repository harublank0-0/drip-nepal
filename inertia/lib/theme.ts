import {
  THEME_COLORS,
  THEME_COOKIE,
  WORKSPACE_CLASS,
  WORKSPACE_COLORS,
  type Theme,
} from '@shared/ui/theme'

/*
 * The browser half of the theme (docs/08 §1.2, docs/09 §13.10). The server
 * already wrote the class on <html> from the cookie, or, for `system`, the
 * inline script in the root view did, so these run only in effects and
 * event handlers, never during render (docs/09 §13.8 rule 1).
 */

const DARK_QUERY = '(prefers-color-scheme: dark)'

// One year; not HttpOnly, because this code writes it; Secure on HTTPS.
export function writeThemeCookie(theme: Theme) {
  const secure = window.location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = `${THEME_COOKIE}=${theme}; Path=/; SameSite=Lax; Max-Age=31536000${secure}`
}

export function applyTheme(theme: Theme) {
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia(DARK_QUERY).matches)
  const root = document.documentElement
  root.classList.toggle('dark', dark)
  root.classList.toggle('light', !dark)
  // The theme-color tags the root view wrote: under `system`, a tag with a
  // colour-scheme media query keeps its own colour; otherwise every tag takes
  // the colour of the theme now shown.
  const colors = root.classList.contains(WORKSPACE_CLASS) ? WORKSPACE_COLORS : THEME_COLORS
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const scheme = /dark/.test(meta.media) ? 'dark' : /light/.test(meta.media) ? 'light' : null
    meta.content = colors[theme === 'system' && scheme ? scheme : dark ? 'dark' : 'light']
  }
}

// The seller's workspace has its own colours (docs/08 §5.2): the root view writes the class for a
// page loaded there, this for one opened from a customer page or left for one.
export function enterWorkspace(theme: Theme) {
  document.documentElement.classList.add(WORKSPACE_CLASS)
  applyTheme(theme)
  return () => {
    document.documentElement.classList.remove(WORKSPACE_CLASS)
    applyTheme(theme)
  }
}

// Follows the operating system while the choice is `system`.
export function watchSystemTheme(onChange: () => void) {
  const query = window.matchMedia(DARK_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

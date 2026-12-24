/*
 * The theme choice of docs/08 §1.2, as the server and the client both read
 * it (docs/09 §13.10). It travels in the `dn_theme` cookie so the server
 * renders the right class before any JavaScript runs (RF-08). Anything
 * else, a missing cookie included, is `light`, the default.
 */
export const THEME_COOKIE = 'dn_theme'

export const THEMES = ['light', 'dark', 'system'] as const
export type Theme = (typeof THEMES)[number]

// The browser chrome colour of each theme (the theme-color meta tag): the
// `--background` token of inertia/css/app.css in sRGB, `oklch(1 0 0)` and
// `oklch(0.182 0 0)`. The root view writes the same values, and
// T-UI-003 fails if they drift from the tokens.
export const THEME_COLORS = { light: '#ffffff', dark: '#121212' } as const

// The class the seller's workspace has on <html> beside the theme's (docs/08 §5.2), and its
// chrome colours, its own `--background`.
export const WORKSPACE_CLASS = 'workspace'
export const WORKSPACE_COLORS = { light: '#fbf9f5', dark: '#131211' } as const

export function parseTheme(value: unknown): Theme {
  return (THEMES as readonly unknown[]).includes(value) ? (value as Theme) : 'light'
}

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { THEME_COLORS, WORKSPACE_COLORS } from '#shared/ui/theme'

/*
 * T-UI-003 (token contrast, docs/08 §1.3, §5.2, §5.10): reads the colour
 * tokens of `inertia/css/app.css`, resolves `var(--x)` references and `oklch`
 * values to sRGB (Björn Ottosson's OKLab matrices) and checks every pair a
 * page relies on against the minimums of docs/08 §5.10, in the light and the
 * dark theme, on the storefront and in the seller's workspace, whose blocks change some of the
 * values: 4.5:1 for text (SC 1.4.3) and 3:1 for the boundary of a
 * control, a focus indicator and the primary fill (SC 1.4.11). It also checks
 * that `THEME_COLORS`, which the root view writes as the browser chrome
 * colour, is the `--background` of each theme and the copy in
 * `scripts/check_hydration.mjs` (T-ARCH-002). The `ui/` controls draw focus as
 * a full-strength border plus a 3 px `ring-ring/50` halo, and fill with
 * `bg-input/30` (`dark:hover:bg-input/50` on a select, `dark:data-unchecked:bg-input/80`
 * on a switch track), so the 50 % ring and those input fills over each surface
 * are checked too. The crimson accent (`--brand`) is checked as text on the
 * page surfaces and under its own label. Outside
 * `inertia/components/ui/`, link text is `text-link`, never `text-primary`, which is
 * a fill's own colour (so a later change of the link colour reaches every link), and
 * a `link` variant of `Button` or `Badge` carries `text-link`.
 */

type Rgb = [number, number, number]
type Theme = 'light' | 'dark' | 'light workspace' | 'dark workspace'

const css = readFileSync(new URL('../../../inertia/css/app.css', import.meta.url), 'utf8')

function block(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`)
  if (start < 0) throw new Error(`no ${selector} block in app.css`)
  const end = css.indexOf('\n}', start)
  const tokens = new Map<string, string>()
  for (const match of css.slice(start, end).matchAll(/^\s*(--[a-z0-9-]+):\s*([^;]+);/gm)) {
    tokens.set(match[1], match[2].trim())
  }
  return tokens
}

const light = block(':root,\n.light')
const dark = block('.dark')
const themes: Record<Theme, Map<string, string>> = {
  light,
  dark,
  // What a workspace block does not name keeps the value of its theme.
  'light workspace': new Map([...light, ...block('.light.workspace')]),
  'dark workspace': new Map([...dark, ...block('.dark.workspace')]),
}
const CHROME: Record<Theme, string> = {
  'light': THEME_COLORS.light,
  'dark': THEME_COLORS.dark,
  'light workspace': WORKSPACE_COLORS.light,
  'dark workspace': WORKSPACE_COLORS.dark,
}

function resolve(theme: Theme, name: string, seen: string[] = []): string {
  const value = themes[theme].get(name)
  if (value === undefined)
    throw new Error(`--${name.slice(2)} is not defined in the ${theme} theme`)
  const reference = value.match(/^var\((--[a-z0-9-]+)\)$/)
  if (!reference) return value
  if (seen.includes(name)) throw new Error(`--${name.slice(2)} refers to itself`)
  return resolve(theme, reference[1], [...seen, name])
}

function srgb(value: string, backdrop?: Rgb): Rgb {
  const match = value.match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+)%)?\s*\)$/)
  if (!match) throw new Error(`not an oklch() colour: ${value}`)
  const [lightness, chroma, hue] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const a = chroma * Math.cos((hue * Math.PI) / 180)
  const b = chroma * Math.sin((hue * Math.PI) / 180)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((x) => Math.min(1, Math.max(0, x)))
  const channels = linear.map((x) => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055))
  if (match[4] === undefined) return channels as Rgb
  // A translucent token is blended over the surface it sits on, as a browser does.
  if (!backdrop) throw new Error(`a translucent colour needs a backdrop: ${value}`)
  const alpha = Number(match[4]) / 100
  return channels.map((c, i) => c * alpha + backdrop[i] * (1 - alpha)) as Rgb
}

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

function ratio(theme: Theme, foreground: string, background: string): number {
  const back = srgb(resolve(theme, background))
  return contrast(srgb(resolve(theme, foreground), back), back)
}

// A token laid over a surface at a Tailwind opacity (`ring-ring/50`, `bg-input/30`).
function overSurface(theme: Theme, token: string, percent: number, surface: string): Rgb {
  const back = srgb(resolve(theme, surface))
  const colour = srgb(resolve(theme, token), back)
  return colour.map((c, i) => c * (percent / 100) + back[i] * (1 - percent / 100)) as Rgb
}

function hex(rgb: Rgb): string {
  return `#${rgb
    .map((c) =>
      Math.round(c * 255)
        .toString(16)
        .padStart(2, '0')
    )
    .join('')}`
}

const TEXT = 4.5
const NON_TEXT = 3

// Text on the surfaces it is set on (SC 1.4.3).
const textPairs: [string, string][] = [
  ['--foreground', '--background'],
  ['--foreground', '--muted'],
  ['--foreground', '--surface-media'],
  ['--card-foreground', '--card'],
  ['--popover-foreground', '--popover'],
  ['--secondary-foreground', '--secondary'],
  ['--accent-foreground', '--accent'],
  ['--sidebar-foreground', '--sidebar'],
  ['--sidebar-accent-foreground', '--sidebar-accent'],
  ['--muted-foreground', '--background'],
  ['--muted-foreground', '--card'],
  ['--muted-foreground', '--muted'],
  ['--muted-foreground', '--surface-media'],
  ['--primary-foreground', '--primary'],
  ['--sidebar-primary-foreground', '--sidebar-primary'],
  ['--link', '--background'],
  ['--link', '--card'],
  ['--link', '--muted'],
  ['--brand', '--background'],
  ['--brand', '--card'],
  ['--brand', '--muted'],
  ['--link', '--accent'],
  ['--brand-foreground', '--brand'],
  // A filled button under the pointer, the blue footer and the mustard tag.
  ['--primary-foreground', '--primary-hover'],
  ['--footer-foreground', '--footer'],
  ['--footer-muted-foreground', '--footer'],
  ['--highlight-foreground', '--highlight'],
  ['--inverse-foreground', '--inverse'],
  ['--inverse-muted-foreground', '--inverse'],
  ['--destructive', '--background'],
  ['--destructive', '--card'],
  ['--destructive', '--muted'],
  ['--success', '--background'],
  ['--success', '--card'],
  ['--success', '--muted'],
  ['--warning', '--background'],
  ['--warning', '--card'],
  ['--warning', '--muted'],
  ['--info', '--background'],
  ['--info', '--card'],
  ['--info', '--muted'],
  ['--success-foreground', '--success'],
  ['--warning-foreground', '--warning'],
  ['--info-foreground', '--info'],
  ['--foreground', '--success-subtle'],
  ['--foreground', '--warning-subtle'],
  ['--foreground', '--info-subtle'],
  // A comment only the shop's team can read.
  ['--foreground', '--note-subtle'],
]

// A control's boundary, the focus indicator, the primary fill and a tone's
// icon on its own tint (SC 1.4.11).
const nonTextPairs: [string, string][] = [
  ['--input', '--background'],
  ['--input', '--card'],
  ['--input', '--muted'],
  ['--ring', '--background'],
  ['--ring', '--card'],
  ['--ring', '--muted'],
  // On the black band and the blue footer the focus indicator is the band's own ink.
  ['--inverse-foreground', '--inverse'],
  ['--footer-foreground', '--footer'],
  // The logo's crimson word is large text (24 px and up), so 3:1.
  ['--logo', '--background'],
  ['--logo', '--sidebar'],
  // The line of the current page in the seller's navigation, and the chart's columns.
  ['--brand', '--sidebar'],
  ['--brand', '--sidebar-accent'],
  ['--chart-1', '--card'],
  ['--chart-1', '--accent'],
  ['--primary', '--background'],
  ['--primary', '--card'],
  ['--primary', '--muted'],
  ['--success', '--success-subtle'],
  ['--warning', '--warning-subtle'],
  ['--info', '--info-subtle'],
  ['--note', '--note-subtle'],
  ['--note', '--card'],
]

for (const theme of Object.keys(themes) as Theme[]) {
  test(`T-UI-003: every text pair of the ${theme} theme is at least 4.5:1`, ({ assert }) => {
    for (const [foreground, background] of textPairs) {
      const value = ratio(theme, foreground, background)
      assert.isAtLeast(value, TEXT, `${foreground} on ${background} is ${value.toFixed(2)}:1`)
    }
  })

  test(`T-UI-003: every control boundary and focus pair of the ${theme} theme is at least 3:1`, ({
    assert,
  }) => {
    for (const [foreground, background] of nonTextPairs) {
      const value = ratio(theme, foreground, background)
      assert.isAtLeast(value, NON_TEXT, `${foreground} on ${background} is ${value.toFixed(2)}:1`)
    }
  })

  test(`T-UI-003: the 50% focus halo of the ${theme} theme is at least 3:1 on each surface`, ({
    assert,
  }) => {
    for (const surface of ['--background', '--card', '--muted']) {
      const value = contrast(
        overSurface(theme, '--ring', 50, surface),
        srgb(resolve(theme, surface))
      )
      assert.isAtLeast(value, NON_TEXT, `--ring at 50% on ${surface} is ${value.toFixed(2)}:1`)
    }
  })

  // `Button variant="destructive"`: its red words stand on a tint of the same red, also in the
  // footer of a dialog (`bg-muted/50` over the popover), at rest and under the pointer.
  test(`T-UI-003: the destructive button of the ${theme} theme is at least 4.5:1 on its tint`, ({
    assert,
  }) => {
    const source = readFileSync(
      new URL('../../../inertia/components/ui/button.tsx', import.meta.url),
      'utf8'
    )
    const tints = [...source.matchAll(/(?<=[' ])(?:[a-z-]+:)*bg-destructive\/(\d+)/g)]
    assert.deepEqual(
      tints.map(([name]) => name),
      ['bg-destructive/10', 'hover:bg-destructive/15']
    )
    const red = srgb(resolve(theme, '--destructive'))
    const surfaces: Record<string, Rgb> = {
      page: srgb(resolve(theme, '--background')),
      card: srgb(resolve(theme, '--card')),
      dialog: srgb(resolve(theme, '--popover')),
      footer: overSurface(theme, '--muted', 50, '--popover'),
    }
    for (const [name, back] of Object.entries(surfaces)) {
      for (const [tint, percent] of tints) {
        const share = Number(percent) / 100
        const fill = red.map((c, i) => c * share + back[i] * (1 - share)) as Rgb
        const value = contrast(red, fill)
        assert.isAtLeast(value, TEXT, `${tint} on the ${name}: ${value.toFixed(2)}:1`)
      }
    }
  })

  test(`T-UI-003: placeholder text on the 30% input fill of the ${theme} theme is at least 4.5:1`, ({
    assert,
  }) => {
    for (const surface of ['--background', '--card']) {
      const fill = overSurface(theme, '--input', 30, surface)
      const value = contrast(srgb(resolve(theme, '--muted-foreground')), fill)
      assert.isAtLeast(
        value,
        TEXT,
        `--muted-foreground on --input/30 over ${surface}: ${value.toFixed(2)}:1`
      )
    }
  })

  if (theme.startsWith('dark')) {
    test(`T-UI-003: placeholder text on the 50% hover fill of a select of the ${theme} theme is at least 4.5:1`, ({
      assert,
    }) => {
      for (const surface of ['--background', '--card']) {
        const fill = overSurface(theme, '--input', 50, surface)
        const value = contrast(srgb(resolve(theme, '--muted-foreground')), fill)
        assert.isAtLeast(
          value,
          TEXT,
          `--muted-foreground on --input/50 over ${surface}: ${value.toFixed(2)}:1`
        )
      }
    })

    test(`T-UI-003: the 80% unchecked switch track of the ${theme} theme is at least 3:1`, ({
      assert,
    }) => {
      for (const surface of ['--background', '--card']) {
        const value = contrast(
          overSurface(theme, '--input', 80, surface),
          srgb(resolve(theme, surface))
        )
        assert.isAtLeast(value, NON_TEXT, `--input/80 on ${surface}: ${value.toFixed(2)}:1`)
      }
    })
  }

  test(`T-UI-003: the chrome colour of the ${theme} theme is its --background`, ({ assert }) => {
    assert.equal(hex(srgb(resolve(theme, '--background'))), CHROME[theme])
  })
}

test('T-UI-003: the hydration check (T-ARCH-002) expects the same THEME_COLORS', ({ assert }) => {
  const script = readFileSync(
    new URL('../../../scripts/check_hydration.mjs', import.meta.url),
    'utf8'
  )
  const match = script.match(/const COLORS = \{ light: '(#[0-9a-f]{6})', dark: '(#[0-9a-f]{6})' \}/)
  assert.isNotNull(match, 'scripts/check_hydration.mjs has no COLORS constant')
  assert.deepEqual({ light: match![1], dark: match![2] }, { ...THEME_COLORS })
})

test('T-UI-003: the workspace changes only names the theme has', ({ assert }) => {
  for (const [theme, selector] of [
    [light, '.light.workspace'],
    [dark, '.dark.workspace'],
  ] as const) {
    const own = [...block(selector).keys()]
    assert.isAbove(own.length, 10, selector)
    assert.deepEqual(
      own.filter((name) => !theme.has(name)),
      [],
      selector
    )
  }
})

test('T-UI-003: no component outside ui/ sets text in --primary', ({ assert }) => {
  const root = fileURLToPath(new URL('../../../inertia/', import.meta.url))
  const offenders: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (path !== join(root, 'components', 'ui')) walk(path)
        continue
      }
      if (!/\.tsx?$/.test(entry.name)) continue
      const source = readFileSync(path, 'utf8')
      if (/(?<![-\w])text-primary(?![-\w])/.test(source))
        offenders.push(`${path.slice(root.length)}: text-primary`)
      // `variant="link"` is `text-primary` upstream, a fill's colour: the element adds `text-link`.
      for (const match of source.matchAll(/variant\s*[:=]\s*\{?\s*(['"`])link\1/g)) {
        const start = source.lastIndexOf('<', match.index)
        const tail = source.slice(match.index)
        const end =
          match.index + (tail.search(/(?<!=)>/) < 0 ? tail.length : tail.search(/(?<!=)>/))
        // A `text-link` of its own, not `hover:text-link`, `text-link-foreground` or `text-link/50`.
        // (A JSX-valued prop before `variant` would move the window start; none exists.)
        if (!/(?<![-:\w])text-link(?![-\w/])/.test(source.slice(start, end))) {
          offenders.push(`${path.slice(root.length)}: variant="link" without text-link`)
        }
      }
    }
  }
  walk(root)
  assert.deepEqual(offenders, [], 'use text-link for link text (docs/08 §5.2)')
})

test('T-UI-003: link text outside ui/ is underlined at rest, not only on hover', ({ assert }) => {
  // Links are underlined (docs/08 §1.3), so a class string with `text-link` also carries
  // `underline`: colour alone does not mark a link (SC 1.4.1).
  const root = fileURLToPath(new URL('../../../inertia/', import.meta.url))
  const offenders: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (path !== join(root, 'components', 'ui')) walk(path)
        continue
      }
      if (!/\.tsx?$/.test(entry.name)) continue
      const lines = readFileSync(path, 'utf8').split('\n')
      // By line, not by quoted string, so a template literal or a quote inside `${}`
      // cannot hide a `text-link`: every use keeps its class list on one line.
      for (const [index, line] of lines.entries()) {
        if (
          /(?<![-:\w])text-link(?![-\w/])/.test(line) &&
          !/(?<![-:\w])underline(?![-\w])/.test(line)
        )
          offenders.push(`${path.slice(root.length)}:${index + 1}`)
      }
    }
  }
  walk(root)
  assert.deepEqual(offenders, [], 'add `underline` beside `text-link` (docs/08 §1.3)')
})

test('T-UI-003: the two themes define the same colour tokens', ({ assert }) => {
  // `--radius` is not a colour and is set once, in the light block.
  const names = (theme: Theme) =>
    [...themes[theme].keys()].filter((name) => name !== '--radius').sort()
  assert.deepEqual(names('dark'), names('light'))
})

test('T-UI-003: the check can fail (a pale grey on the page is below 4.5:1)', ({ assert }) => {
  const pale = srgb('oklch(0.75 0.012 65)')
  const page = srgb(resolve('light', '--background'))
  assert.isBelow(contrast(pale, page), TEXT)
})

// Token checks: both themes define every semantic colour token, the two dark blocks agree, and
// the contrast pairs meet their APCA Lc targets per role in both themes. Rules: docs/conventions/ui.md#colour
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { apcaLc } from './apca'

// Runs in the node test project and is typechecked by tsconfig.node.json (it reads the file).
const CSS = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8')

type Block = { selector: string; media: string | null; decls: Map<string, string> }

/** Minimal parser for tokens.css: top-level rules and rules nested one level in `@media`. */
function parseBlocks(css: string): Block[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const blocks: Block[] = []
  const re = /([^{}]+)\{([^{}]*)\}|(@media[^{]+)\{|\}/g
  let media: string | null = null
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (m[3] !== undefined) media = m[3].trim()
    else if (m[1] !== undefined && m[2] !== undefined) {
      const decls = new Map<string, string>()
      for (const d of m[2].split(';')) {
        const i = d.indexOf(':')
        if (i > 0) decls.set(d.slice(0, i).trim(), d.slice(i + 1).trim())
      }
      blocks.push({ selector: m[1].trim().replace(/\s+/g, ' '), media, decls })
    } else media = null
  }
  return blocks
}

const blocks = parseBlocks(CSS)
const find = (selector: string, media: string | null): Map<string, string> => {
  const b = blocks.find((x) => x.selector === selector && x.media === media)
  if (!b) throw new Error(`tokens.css has no block ${selector} (media: ${media})`)
  return b.decls
}

const light = find(':root, .t-light', null)
const dark = find(":root[data-theme='dark'], .t-dark", null)
const darkOs = find(":root:not([data-theme='light'])", '@media (prefers-color-scheme: dark)')
const shared = find(':root', null)

/** Semantic colour tokens per ui.md#colour (token groups); every theme must define each one. */
const SEMANTIC = [
  ...['app', 'chrome', 'viewport', 'field', 'control', 'raised', 'hover', 'active', 'overlay'].map(
    (s) => `--bg-${s}`,
  ),
  '--text',
  '--text-muted',
  '--text-faint',
  '--text-on-accent',
  '--text-on-solid',
  '--text-accent',
  '--border',
  '--border-control',
  '--focus',
  '--accent',
  '--accent-hover',
  '--accent-border',
  '--accent-subtle',
  '--accent-icon',
  '--accent-icon-edge',
  ...['info', 'success', 'warning', 'danger'].flatMap((f) => [`--${f}`, `--${f}-subtle`]),
  '--danger-text',
  ...['stop', 'alarm', 'hold', 'moving', 'action'].flatMap((s) => [
    `--safety-${s}`,
    `--safety-${s}-fg`,
  ]),
  '--safety-moving-edge',
  '--safety-idle',
  '--safety-offline',
  // simulation (DF227 SM1, docs/modes/run-simulation.md#ui-sketch): banner, viewport frame, chip
  '--sim',
  '--sim-subtle',
  '--sim-text',
  ...['grid', 'grid-major', 'stock', 'part', 'edge', 'removal', 'selected', 'selected-halo'].map(
    (s) => `--vp-${s}`,
  ),
  ...['feed', 'rapid', 'plunge', 'lead-link', 'tool', 'axis-x', 'axis-y', 'axis-z', 'hover'].map(
    (s) => `--vp-${s}`,
  ),
  '--vp-outdated',
  // DF227 SM4b: the simulated stock's raw and machined colour per material class
  ...[
    'softwood',
    'hardwood',
    'plywood',
    'mdf',
    'plastic',
    'acrylic',
    'aluminium',
    'brass',
    'steel',
  ].flatMap((m) => [`--vp-mat-${m}`, `--vp-mat-${m}-cut`]),
  // DF227 SM7: the simulated stock's Deviation neutral and its Tool colours in turn
  '--vp-dev-neutral',
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => `--vp-cut-tool-${i}`),
  // alignment aids (alignment.md S13): their rows' edge and icon, the viewport's pick targets
  '--aid',
  // DF1519: "set zero" beside "go to zero"
  '--set-zero',
  '--set-zero-subtle',
  '--set-zero-off',
  '--laser',
  '--shadow-1',
  '--shadow-2',
  '--shadow-3',
]

/** Theme-independent tokens (ui.md#type, #spacing-radii-sizes, #elevation, #motion). */
const SHARED = [
  '--set-zero-hue',
  '--font-ui',
  '--font-mono',
  ...['xs', 'sm', 'md', 'lg', 'xl', 'dro'].flatMap((s) => [`--text-${s}`, `--lh-${s}`]),
  '--weight-regular',
  '--weight-medium',
  '--weight-bold',
  ...['0-5', '1', '2', '3', '4', '5', '6', '8'].map((s) => `--space-${s}`),
  ...['xs', 'sm', 'md', 'lg', 'full'].map((s) => `--radius-${s}`),
  '--control-sm',
  '--control-md',
  '--control-row',
  '--control-lg',
  '--target-run',
  ...['sm', 'md', 'lg', 'xl'].map((s) => `--icon-${s}`),
  '--icon-stroke',
  ...['toolbar', 'popover', 'dialog', 'toast', 'safety'].map((s) => `--z-${s}`),
  ...MOTION_DURATIONS(),
  '--motion-spin',
  '--ease-standard',
  '--ease-emphasized',
  '--ease-exit',
  '--delay-tooltip',
  '--delay-indicator',
]
function MOTION_DURATIONS(): string[] {
  return ['instant', 'fast', 'base', 'slow', 'emphasis', 'draw'].map((s) => `--motion-${s}`)
}

/**
 * APCA roles and minimum |Lc| (APCA readability criterion, "Bronze simple mode" levels, applied
 * to the sizes and weights the components use; ui.md#colour). Our text is 10–13 px, smaller than
 * the font minimums Bronze attaches to these levels, so the targets are floors, not comfort levels.
 */
const ROLES = {
  /** Text read for content at 11–13 px, regular weight (400): body, values, labels, notes. */
  read: 75,
  /**
   * Secondary text at 11–13 px (`--text-muted`): field labels, hints, notes, ids, dialog and
   * empty-state descriptions under a title. Below body text on purpose, so the hierarchy shows
   * (ADR 0018); body copy uses `--text`.
   */
  secondary: 60,
  /** Text at 10–13 px, medium/bold (500–600): button labels, chips, badges, tooltips. */
  label: 60,
  /** Non-content "spot" text: placeholders, unit suffixes, metadata, disabled. */
  spot: 30,
  /** Outline pictograms with fine detail (1.5 px stroke, 12–16 px icons). */
  icon: 45,
  /** Semantic marks: 1–2 px control outlines, focus ring, solid indicators ≥ 5.5 px. */
  mark: 30,
} as const
type Role = keyof typeof ROLES
type Theme = 'light' | 'dark'

/**
 * Pairs the components and the approved page draw: foreground (text or mark) on background,
 * in that order (APCA is polarity-aware), with the role that sets the target. Every pair meets
 * its target in both themes (tokens adjusted for APCA: ui.md#colour).
 */
const PAIRS: [fg: string, bg: string, role: Role, where: string][] = [
  ['--text', '--bg-app', 'read', 'body text'],
  ['--text', '--bg-chrome', 'read', 'toolbar, status bar, support area'],
  ['--text', '--bg-field', 'read', 'input values'],
  ['--text', '--bg-raised', 'read', 'menus, popovers, dialogs'],
  ['--text', '--bg-control', 'label', 'button labels (13 px / 500)'],
  ['--text', '--accent-subtle', 'read', 'selected row'],
  ['--text', '--warning-subtle', 'read', 'hard warning text (12 px)'],
  ['--text', '--danger-subtle', 'read', 'error banner text'],
  ['--bg-app', '--text', 'label', 'tooltip, inverted (12 px / 500)'],
  ['--text-muted', '--bg-app', 'secondary', 'labels, secondary text'],
  ['--text-muted', '--bg-chrome', 'secondary', 'support area notes (12 px), status bar'],
  ['--text-muted', '--bg-field', 'secondary', 'read-only values'],
  ['--text-muted', '--bg-raised', 'secondary', 'dialog description under its title'],
  ['--text-muted', '--bg-control', 'label', 'ghost buttons, segmented items (500)'],
  ['--text-faint', '--bg-app', 'spot', 'metadata (non-essential)'],
  ['--text-faint', '--bg-field', 'spot', 'unit suffix, placeholder'],
  ['--text-accent', '--bg-app', 'label', 'label of the suggested action'],
  ['--text-accent', '--accent-subtle', 'label', 'suggested action on selection'],
  ['--text-on-accent', '--accent', 'label', 'segmented thumb label (12 px / 500), check mark'],
  ['--accent-border', '--bg-field', 'mark', 'edge of amber fills'],
  ['--border-control', '--bg-field', 'mark', 'input, checkbox outline'],
  ['--border-control', '--bg-app', 'mark', 'switch track, button outline'],
  ['--border-control', '--bg-chrome', 'mark', 'control outlines in toolbars'],
  ['--focus', '--bg-app', 'mark', 'focus ring (2 px)'],
  ['--focus', '--bg-field', 'mark', 'focus ring'],
  ['--focus', '--bg-chrome', 'mark', 'focus ring in toolbars'],
  ['--focus', '--bg-raised', 'mark', 'focus ring in dialogs'],
  ['--danger', '--bg-field', 'mark', 'invalid field outline'],
  // field illustrations keep full colour focused or not (user, 2026-11-21; ui.md#field)
  ['--text-muted', '--bg-app', 'icon', 'field illustration drawing (1 px, 28 px icon)'],
  ['--text-muted', '--bg-chrome', 'icon', 'field illustration drawing in the inspector'],
  ['--warning', '--bg-app', 'icon', 'warning icon'],
  ['--warning', '--warning-subtle', 'icon', 'hard warning icon'],
  ['--success', '--bg-app', 'icon', 'done icon (status chip)'],
  ['--info', '--bg-app', 'icon', 'info icon'],
  ['--safety-stop-fg', '--safety-stop', 'label', 'Stop label'],
  ['--safety-alarm-fg', '--safety-alarm', 'label', 'Alarm badge (12 px / 600)'],
  ['--safety-hold-fg', '--safety-hold', 'label', 'Feed hold badge'],
  ['--safety-action-fg', '--safety-action', 'label', 'Tool change badge'],
  ['--safety-moving-fg', '--accent-subtle', 'label', 'Running badge'],
  ['--safety-idle', '--bg-field', 'mark', 'Idle badge dot (solid)'],
  ['--safety-offline', '--bg-field', 'icon', 'Not connected badge ring (1.5 px)'],
  // red text takes --danger-text; --danger stays saturated for outlines, markers and icons (ADR 0018)
  ['--danger-text', '--bg-control', 'label', 'danger button label (13 px / 500)'],
  ['--danger-text', '--danger-subtle', 'label', 'danger button label on hover, danger chip'],
  ['--danger-text', '--bg-raised', 'read', 'danger menu item'],
  ['--danger-text', '--bg-chrome', 'read', 'field error text in the support area (12 px)'],
  ['--danger', '--bg-app', 'icon', 'failed operation icon in the navigator'],
  ['--danger', '--bg-chrome', 'icon', 'error icon in the status bar'],
  ['--danger', '--danger-subtle', 'icon', 'error banner and error-tier list icon'],
  ['--info', '--info-subtle', 'label', 'agent tag (10 px / 500)'],
  // DF229 HL2: a pending controller setting row (Run's editable $$ table), apart from warning
  ['--text', '--info-subtle', 'read', 'pending setting row'],
  ['--text-muted', '--info-subtle', 'secondary', 'pending row: the old value, struck through'],
  // DF227 SM1: the simulation banner, its tag in run dialogs and the toolbar chip
  ['--sim-text', '--sim-subtle', 'label', 'simulation banner title, "Simulated" tag'],
  ['--text', '--sim-subtle', 'read', 'simulation banner text'],
  ['--sim-text', '--bg-chrome', 'label', 'simulation chip in the toolbar, navigator state'],
  ['--sim-text', '--bg-app', 'label', 'simulation state line in the navigator'],
  ['--sim', '--sim-subtle', 'icon', 'simulation banner icon'],
  ['--sim', '--bg-chrome', 'mark', 'simulation chip outline'],
  // viewport lines (1–2 px) on what they are drawn over; grid and surface tints are area fills
  // kept deliberately quiet, with no target (ui.md#colour)
  ['--vp-edge', '--vp-part', 'mark', 'feature edges on the part'],
  ['--vp-edge', '--vp-hover', 'mark', 'feature edges on a hovered operation'],
  ['--vp-edge', '--vp-outdated', 'mark', 'feature edges on an outdated part'],
  ['--vp-edge', '--vp-removal', 'mark', 'feature edges on removed material'],
  ['--vp-selected', '--vp-part', 'mark', 'selection outline on the part'],
  ['--vp-stock', '--bg-viewport', 'mark', 'stock outline (dashed)'],
  ['--vp-feed', '--bg-viewport', 'mark', 'feed moves'],
  ['--vp-feed', '--vp-part', 'mark', 'feed moves over the part'],
  ['--vp-rapid', '--bg-viewport', 'mark', 'rapid moves'],
  ['--vp-plunge', '--bg-viewport', 'mark', 'plunges'],
  ['--vp-plunge', '--vp-part', 'mark', 'plunges over the part'],
  ['--vp-lead-link', '--bg-viewport', 'mark', 'leads and links (DF225 U1)'],
  ['--vp-lead-link', '--vp-part', 'mark', 'leads and links over the part'],
  ['--vp-tool', '--bg-viewport', 'mark', 'tool marker'],
  ['--aid', '--bg-viewport', 'mark', 'alignment pick target'],
  ['--aid', '--bg-chrome', 'mark', 'alignment aid row icon'],
  ['--set-zero', '--bg-app', 'label', 'the =0 buttons (DF1519)'],
  ['--set-zero', '--bg-chrome', 'label', 'the =0 buttons'],
  ['--set-zero', '--bg-control', 'label', 'set zero in the change dialogs'],
  ['--set-zero', '--set-zero-subtle', 'label', 'a set zero button, hovered or pressed'],
  ['--set-zero-off', '--bg-app', 'spot', 'a disabled =0 button'],
  ['--set-zero-off', '--bg-chrome', 'spot', 'a disabled =0 button'],
  ['--set-zero-off', '--bg-control', 'spot', 'a disabled set zero button'],
  ['--laser', '--bg-viewport', 'mark', 'laser marks (DF234 LZ4)'],
  ['--laser', '--vp-part', 'mark', 'laser marks over the part'],
  ['--vp-axis-x', '--bg-viewport', 'mark', 'X axis'],
  ['--vp-axis-y', '--bg-viewport', 'mark', 'Y axis'],
  ['--vp-axis-z', '--bg-viewport', 'mark', 'Z axis'],
  ['--danger', '--bg-viewport', 'mark', 'error marker in the viewport'],
  ['--sim', '--bg-viewport', 'mark', 'simulation frame around the viewport (DF227 SM1)'],
  // the compare map's ends against the neutral part (DF60 P5, ui.md § Reference tools)
  ['--danger', '--vp-part', 'mark', 'compare map: missing material at full colour'],
  ['--info', '--vp-part', 'mark', 'compare map: extra material at full colour'],
]

/** HSL hue (degrees) and saturation (0–1) of an opaque `#rrggbb` colour. */
function hsl(hex: string): { h: number; s: number } {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ]
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  const l = (max + min) / 2
  if (d === 0) return { h: 0, s: 0 }
  const s = d / (1 - Math.abs(2 * l - 1))
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { h: (h * 60 + 360) % 360, s }
}
const hueDistance = (a: number, b: number): number =>
  Math.min(Math.abs(a - b), 360 - Math.abs(a - b))

/** `oklch(L% C var(--set-zero-hue))` as `#rrggbb` (the =0 colours, one hue for both themes). */
function resolved(value: string): string {
  const at = /^oklch\(([\d.]+)% ([\d.]+) var\((--[\w-]+)\)\)$/.exec(value)
  if (at === null) return value
  const L = Number(at[1]) / 100
  const h = (Number(shared.get(at[3]!)) * Math.PI) / 180
  const a = Number(at[2]) * Math.cos(h)
  const b = Number(at[2]) * Math.sin(h)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  const hex = linear.map((c) => {
    const v = Math.min(1, Math.max(0, c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055))
    return Math.round(v * 255)
      .toString(16)
      .padStart(2, '0')
  })
  return `#${hex.join('')}`
}
const colours = (theme: Map<string, string>) =>
  new Map([...theme].map(([name, value]) => [name, resolved(value)]))
const themes = { light: colours(light), dark: colours(dark) }
const lc = (theme: Theme, fg: string, bg: string): number =>
  apcaLc(themes[theme].get(fg) ?? '', themes[theme].get(bg) ?? '')
const cases = PAIRS.flatMap(([fg, bg, role, where]) =>
  (['light', 'dark'] as const).map((t) => [fg, bg, t, role, ROLES[role], where] as const),
)

describe('tokens.css', () => {
  it.each([
    ['light', light],
    ['dark', dark],
    ['dark (OS)', darkOs],
  ] as const)('%s theme defines every semantic colour token', (_name, theme) => {
    expect(SEMANTIC.filter((t) => !theme.has(t))).toEqual([])
  })

  it('defines no colour token outside the semantic list (docs-only --accent-calm* dropped)', () => {
    expect([...light.keys()].filter((t) => t !== 'color-scheme' && !SEMANTIC.includes(t))).toEqual(
      [],
    )
  })

  it('keeps the OS dark block identical to the explicit dark block', () => {
    expect(Object.fromEntries(darkOs)).toEqual(Object.fromEntries(dark))
  })

  it.each(['light', 'dark'] as const)(
    'the set zero orange is no accent, warning or danger: a hue apart (%s, DF1519)',
    (t) => {
      const hue = (name: string) => hsl(themes[t].get(name) ?? '').h
      for (const own of ['--set-zero', '--set-zero-off'])
        for (const other of ['--accent', '--warning', '--danger'])
          expect(hueDistance(hue(own), hue(other)), `${own} ${other}`).toBeGreaterThanOrEqual(18)
    },
  )

  it('defines the theme-independent tokens on :root', () => {
    expect(SHARED.filter((t) => !shared.has(t))).toEqual([])
  })

  it('uses rem for type and spacing, so Electron zoom scales the UI', () => {
    const typeAndSpace = SHARED.filter((t) => /^--(text|lh|space|control)-/.test(t))
    expect(typeAndSpace.filter((t) => !/^\d+(\.\d+)?rem$/.test(shared.get(t) ?? ''))).toEqual([])
  })

  // UI audit 2026-12-08 #5 (DF383): Run's 44 px target is a hard floor, not a scale step, so it
  // stays px and holds at a 13 or a 16 px root font
  it('keeps the Run pointer target at 44 px whatever the root font', () => {
    expect(shared.get('--target-run')).toBe('44px')
  })

  // UI audit 2026-12-08 #18 (DF391): menu and list rows take the row token, not a 26 px literal
  it.each(['./Menu/Menu.module.css', './Select/Select.module.css'])(
    '%s sizes its rows with --control-row',
    (path) => {
      const src = readFileSync(new URL(path, import.meta.url), 'utf8')
      expect(src).not.toMatch(/\b26px/)
      expect(src).toMatch(/height: var\(--control-row\)/)
    },
  )

  it.each([
    ['OS', find(':root', '@media (prefers-reduced-motion: reduce)')],
    ['app setting', find(":root[data-motion='reduce']", null)],
  ])('sets every motion duration to 0 under reduced motion (%s)', (_name, reduced) => {
    expect(MOTION_DURATIONS().map((t) => reduced.get(t))).toEqual(
      MOTION_DURATIONS().map(() => '0ms'),
    )
  })

  it.each(['light', 'dark'] as const)('%s: plunges differ from feeds and rapids', (t) => {
    const v = (name: string): string | undefined => themes[t].get(name)
    expect(v('--vp-plunge')).not.toBe(v('--vp-feed'))
    expect(v('--vp-plunge')).not.toBe(v('--vp-rapid'))
    // DF225 U1: leads and links are a fourth group
    for (const other of ['--vp-feed', '--vp-rapid', '--vp-plunge'])
      expect(v('--vp-lead-link')).not.toBe(v(other))
  })

  it.each(['light', 'dark'] as const)(
    '%s: leads and links are a hue of their own, not a grey like the feed (DF225 U1 follow-up)',
    (t) => {
      const v = (name: string): string => themes[t].get(name) ?? ''
      const lead = hsl(v('--vp-lead-link'))
      expect(lead.s).toBeGreaterThanOrEqual(0.3)
      expect(lead.s - hsl(v('--vp-feed')).s).toBeGreaterThanOrEqual(0.25)
      // apart from the other hues drawn with toolpaths: entries, alignment aids, the axes
      for (const other of ['--vp-plunge', '--aid', '--vp-axis-y', '--vp-axis-z'])
        expect(hueDistance(lead.h, hsl(v(other)).h), other).toBeGreaterThanOrEqual(12)
    },
  )

  // DF234 LZ4: what the laser burns reads as no cut, aid, axis or error
  it.each(['light', 'dark'] as const)('%s: the laser colour is a hue of its own', (t) => {
    const v = (name: string): string => themes[t].get(name) ?? ''
    const laser = hsl(v('--laser'))
    expect(laser.s).toBeGreaterThanOrEqual(0.5)
    for (const other of ['--vp-plunge', '--vp-lead-link', '--aid', '--vp-axis-x', '--danger'])
      expect(hueDistance(laser.h, hsl(v(other)).h), other).toBeGreaterThanOrEqual(25)
  })

  // DF227 SM1: the simulation colour can never read as a machine state or a feedback colour
  it.each(['light', 'dark'] as const)(
    '%s: the simulation violet is a hue apart from every safety and feedback colour',
    (t) => {
      const v = (name: string): string => themes[t].get(name) ?? ''
      const sim = hsl(v('--sim'))
      expect(sim.s).toBeGreaterThanOrEqual(0.5)
      const others = ['stop', 'alarm', 'hold', 'moving', 'action']
        .map((s) => `--safety-${s}`)
        .concat(['--info', '--success', '--warning', '--danger', '--accent'])
      for (const other of others)
        expect(hueDistance(sim.h, hsl(v(other)).h), other).toBeGreaterThanOrEqual(45)
    },
  )

  describe('APCA contrast (Lc), ui.md#colour', () => {
    it.each(cases)('%s on %s, %s: |Lc| ≥ %s target %s (%s)', (fg, bg, theme, _r, min) => {
      expect(Math.abs(lc(theme, fg, bg))).toBeGreaterThanOrEqual(min)
    })
  })
})

describe('apcaLc (APCA-W3 0.0.98G-4g reference values)', () => {
  it.each([
    ['#888888', '#ffffff', 63.056],
    ['#ffffff', '#888888', -68.541],
    ['#000000', '#ffffff', 106.041],
    ['#ffffff', '#000000', -107.885],
    ['#777777', '#777777', 0],
  ])('%s on %s → Lc %s', (text, bg, expected) => {
    expect(apcaLc(text, bg)).toBeCloseTo(expected, 2)
  })
})

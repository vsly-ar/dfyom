/**
 * App hotkeys (hardening DF677, HK1): the one table of configurable actions, their default keys
 * and where they work, read by the key handlers, the native menu, tooltips, the shortcut list and
 * Settings › Hotkeys; plus the custom jog keys. Pure (shared by main and the renderer).
 *
 * A key is a chord string: `Mod+`, `Alt+`, `Shift+` (in that order) and a `KeyboardEvent.code`
 * (`Mod+KeyJ`, `Alt+Digit0`, `Mod+Period`). `Mod` is Cmd on macOS and Ctrl elsewhere. A jog key is
 * one physical key without modifiers, never a modifier itself (`KeyW`, `Space`; alpha UXR1).
 * Doc: docs/plans/proposal-hotkeys.md, docs/conventions/ui.md#app-hotkeys-df677
 */

/** The configurable actions (Pause, `Escape`, is fixed: proposal-hotkeys.md#keys). */
export const HOTKEY_IDS = [
  'jog',
  'dock',
  'start',
  'stop',
  'goToZero',
  'probeZ',
  'home',
  'workPosition',
  'xyZero',
  'checkAlign',
  'jogStepDown',
  'jogStepUp',
  'feedDown',
] as const
export type HotkeyId = (typeof HOTKEY_IDS)[number]

/** The custom jog style's directions (`jogKeys: 'custom'`). */
export const JOG_DIRS = ['x-', 'x+', 'y-', 'y+', 'z-', 'z+'] as const
export type JogDir = (typeof JOG_DIRS)[number]

export interface HotkeyDef {
  readonly id: HotkeyId
  readonly default: string
  /** Where the key works: every mode, Run mode, or the modes with a dock (Plan, Run). */
  readonly where: 'every' | 'run' | 'dock'
  /** Moves the machine or changes a motion: no `Shift` in its key (`Shift` never moves it). */
  readonly machine: boolean
}

export const HOTKEYS: readonly HotkeyDef[] = [
  { id: 'jog', default: 'Mod+KeyJ', where: 'every', machine: false },
  { id: 'dock', default: 'Mod+Shift+KeyJ', where: 'dock', machine: false },
  { id: 'start', default: 'Mod+Enter', where: 'run', machine: true },
  { id: 'stop', default: 'Mod+Period', where: 'every', machine: true },
  { id: 'goToZero', default: 'Alt+Digit0', where: 'run', machine: true },
  { id: 'probeZ', default: 'Alt+KeyP', where: 'run', machine: true },
  { id: 'home', default: 'Alt+KeyH', where: 'run', machine: true },
  // DF1477: for a small wireless keyboard at the machine. None moves it: three open a dialog, three
  // change what comes next. No letter jogs by itself (WASD, Q): a weak link may drop the Alt. After
  // the older ones: a key the user gave one of those stays theirs
  { id: 'workPosition', default: 'Alt+KeyZ', where: 'run', machine: false },
  { id: 'xyZero', default: 'Alt+KeyX', where: 'run', machine: false },
  { id: 'checkAlign', default: 'Alt+KeyT', where: 'run', machine: false },
  { id: 'jogStepDown', default: 'Alt+Digit1', where: 'run', machine: false },
  { id: 'jogStepUp', default: 'Alt+Digit2', where: 'run', machine: false },
  { id: 'feedDown', default: 'Alt+KeyR', where: 'run', machine: true },
]

/** The custom jog keys' defaults: the videogame style's (WASD, Space up and Q down). */
export const JOG_KEY_DEFAULTS: Readonly<Record<JogDir, string>> = {
  'x-': 'KeyA',
  'x+': 'KeyD',
  'y-': 'KeyS',
  'y+': 'KeyW',
  'z-': 'KeyQ',
  'z+': 'Space',
}

/** A chord string as stored (`Mod+Shift+KeyJ`). */
export const CHORD_PATTERN = /^(Mod\+)?(Alt\+)?(Shift\+)?[A-Za-z][A-Za-z0-9]{0,30}$/
/** A jog key as stored: one code. */
export const JOG_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,30}$/

export interface Chord {
  readonly mod: boolean
  readonly alt: boolean
  readonly shift: boolean
  readonly code: string
}

export function parseChord(s: string): Chord | undefined {
  if (!CHORD_PATTERN.test(s)) return undefined
  const parts = s.split('+')
  const code = parts.at(-1)!
  return {
    mod: parts.includes('Mod'),
    alt: parts.includes('Alt'),
    shift: parts.includes('Shift'),
    code,
  }
}

export function formatChord(c: Chord): string {
  return `${c.mod ? 'Mod+' : ''}${c.alt ? 'Alt+' : ''}${c.shift ? 'Shift+' : ''}${c.code}`
}

/** The keys of the codes that `KeyboardEvent.key` names the same on every layout's own legend. */
const KEY_CODES: Readonly<Record<string, string>> = {
  '.': 'Period',
  ',': 'Comma',
  '/': 'Slash',
  ';': 'Semicolon',
  "'": 'Quote',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  '-': 'Minus',
  '=': 'Equal',
  '`': 'Backquote',
  ' ': 'Space',
}

/** `KeyboardEvent.key` as a code of the US layout (`j` → `KeyJ`), for `Mod` keys; else undefined. */
export function codeOfKey(key: string): string | undefined {
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`
  if (/^[0-9]$/.test(key)) return `Digit${key}`
  if (key === 'Enter' || /^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return key
  return KEY_CODES[key]
}

const MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
  'CapsLock',
  'Fn',
])

/** Whether `code` is a modifier key itself (Shift, Ctrl, Alt, Cmd …). */
export function isModifierCode(code: string): boolean {
  return MODIFIER_CODES.has(code)
}

export interface KeyLike {
  readonly code: string
  readonly key: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
}

/** `Mod` of an event: Cmd alone on macOS, Ctrl alone elsewhere; undefined with both pressed. */
function modOf(e: KeyLike, mac: boolean): boolean | undefined {
  if (e.ctrlKey && e.metaKey) return undefined
  return mac ? (e.ctrlKey ? undefined : e.metaKey) : e.metaKey ? undefined : e.ctrlKey
}

/**
 * The chord of a `keydown` (Settings › Hotkeys records it): a `Mod` key by its `key` where that
 * names a US-layout key (as the native menu's accelerators), an `Alt` key by its physical `code`
 * (macOS types "º" for Alt+0). Undefined for a modifier alone or Ctrl on macOS.
 */
export function chordOfEvent(e: KeyLike, mac: boolean): Chord | undefined {
  if (isModifierCode(e.code)) return undefined
  const mod = modOf(e, mac)
  if (mod === undefined) return undefined
  const code = mod && !e.altKey ? (codeOfKey(e.key) ?? e.code) : e.code
  if (code === '' || !/^[A-Za-z][A-Za-z0-9]*$/.test(code)) return undefined
  return { mod, alt: e.altKey, shift: e.shiftKey, code }
}

/** Whether a `keydown` is `chord` (exactly its modifiers; `Alt` keys by `code`). */
export function chordMatches(chord: Chord, e: KeyLike, mac: boolean): boolean {
  const mod = modOf(e, mac)
  if (mod !== chord.mod || e.altKey !== chord.alt || e.shiftKey !== chord.shift) return false
  if (chord.alt || !chord.mod) return e.code === chord.code
  const byKey = codeOfKey(e.key)
  return byKey === undefined ? e.code === chord.code : byKey === chord.code
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  Period: '.',
  Comma: ',',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  Space: 'Space',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
  ShiftLeft: 'Shift',
  ShiftRight: 'Shift',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  IntlBackslash: '\\',
}

/** A key's name on its cap (`KeyJ` → `J`, `Period` → `.`, `Enter` → `↵` on macOS). */
export function keyName(code: string, mac: boolean): string {
  if (code === 'Enter') return mac ? '↵' : 'Enter'
  const named = KEY_NAMES[code]
  if (named !== undefined) return named
  const m = /^(?:Key|Digit)(.)$/.exec(code) ?? /^Numpad(.+)$/.exec(code)
  if (m !== null) return code.startsWith('Numpad') ? `Num ${m[1]}` : m[1]!
  return code
}

/** A chord as shown: `⌥⇧⌘J` on macOS, `Ctrl+Alt+Shift+J` elsewhere. */
export function chordLabel(c: Chord, mac: boolean): string {
  const key = keyName(c.code, mac)
  if (mac) return `${c.alt ? '⌥' : ''}${c.shift ? '⇧' : ''}${c.mod ? '⌘' : ''}${key}`
  return `${c.mod ? 'Ctrl+' : ''}${c.alt ? 'Alt+' : ''}${c.shift ? 'Shift+' : ''}${key}`
}

/** A chord's `aria-keyshortcuts` (`Control+J`, `Meta+Shift+J`, `Alt+0`). */
export function chordAria(c: Chord, mac: boolean): string {
  const name = c.code === 'Space' ? 'Space' : keyName(c.code, false)
  const key = /^[a-z]$/.test(name) ? name.toUpperCase() : name
  return [c.mod ? (mac ? 'Meta' : 'Control') : '', c.alt ? 'Alt' : '', c.shift ? 'Shift' : '', key]
    .filter((p) => p !== '')
    .join('+')
}

const ACCELERATOR_KEYS: Readonly<Record<string, string>> = {
  Enter: 'Enter',
  Space: 'Space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Home: 'Home',
  End: 'End',
  Insert: 'Insert',
  Delete: 'Delete',
  Backspace: 'Backspace',
}

/** A chord as an Electron accelerator (`CmdOrCtrl+Shift+J`); undefined for a key it cannot name. */
export function chordAccelerator(c: Chord): string | undefined {
  const name = keyName(c.code, false)
  const key = /^F([1-9]|1[0-9]|2[0-4])$/.test(c.code)
    ? c.code
    : (ACCELERATOR_KEYS[c.code] ?? (name.length === 1 ? name : undefined))
  if (key === undefined) return undefined
  return [c.mod ? 'CmdOrCtrl' : '', c.alt ? 'Alt' : '', c.shift ? 'Shift' : '', key]
    .filter((p) => p !== '')
    .join('+')
}

/** The chosen key of every action: the stored ones over the defaults. */
export function hotkeyChords(
  stored: Readonly<Partial<Record<HotkeyId, string>>>,
): Readonly<Record<HotkeyId, Chord>> {
  const out = {} as Record<HotkeyId, Chord>
  for (const h of HOTKEYS) {
    out[h.id] = parseChord(stored[h.id] ?? h.default) ?? parseChord(h.default)!
  }
  return out
}

/** Keys for a direction whose default another direction's stored key has. */
const JOG_KEY_SPARES = ['KeyE', 'KeyR', 'KeyF', 'KeyX', 'KeyV', 'KeyZ'] as const

/**
 * The chosen custom jog keys: the stored ones over the defaults. Alpha UXR1: a stored `Shift`
 * (settings written before it) counts as not stored, and no key gets two directions.
 */
export function jogKeyCodes(
  stored: Readonly<Partial<Record<JogDir, string>>>,
): Readonly<Record<JogDir, string>> {
  const chosen = (d: JogDir) => {
    const code = stored[d]
    return code === undefined || isModifierCode(code) ? undefined : code
  }
  const taken = new Set(JOG_DIRS.map(chosen))
  const out = {} as Record<JogDir, string>
  for (const d of JOG_DIRS) {
    const code =
      chosen(d) ?? [JOG_KEY_DEFAULTS[d], ...JOG_KEY_SPARES].find((c) => !taken.has(c)) ?? ''
    out[d] = code
    taken.add(code)
  }
  return out
}

/**
 * Keys an app hotkey may not take: the system's and text editing's (copy, paste, undo …, Quit,
 * Close window) and DFYOM's fixed shortcuts (ui.md#keyboard-shortcuts). `Mod+Enter` is Apply, and
 * Start shares it on purpose (Start only while nothing waits to apply, HKQ2).
 */
export const RESERVED_CHORDS: Readonly<Record<string, string>> = {
  'Mod+KeyA': 'selectAll',
  'Mod+KeyC': 'copy',
  'Mod+KeyV': 'paste',
  'Mod+KeyX': 'cut',
  'Mod+KeyZ': 'undo',
  'Mod+Shift+KeyZ': 'redo',
  'Mod+KeyY': 'redo',
  'Mod+KeyQ': 'quit',
  'Mod+KeyW': 'closeWindow',
  'Mod+KeyH': 'hide',
  'Mod+KeyM': 'minimise',
  'Mod+KeyR': 'reload',
  'Mod+KeyF': 'find',
  'Mod+KeyN': 'newProject',
  'Mod+KeyO': 'openProject',
  'Mod+KeyS': 'save',
  'Mod+Shift+KeyS': 'saveAs',
  'Mod+KeyI': 'importFile',
  'Mod+Comma': 'settings',
  'Mod+Digit1': 'modes',
  'Mod+Digit2': 'modes',
  'Mod+Digit3': 'modes',
  'Mod+Digit0': 'canvasFit',
  'Mod+Equal': 'canvasZoom',
  'Mod+Minus': 'canvasZoom',
  'Mod+KeyD': 'duplicate',
  'Mod+Shift+KeyA': 'add',
  'Mod+KeyG': 'generate',
  'Mod+KeyE': 'exportGcode',
  'Mod+Shift+KeyL': 'openLibrary',
  'Mod+Shift+KeyE': 'openShapeEditor',
  'Mod+Enter': 'apply',
  'Mod+BracketLeft': 'back',
  'Mod+BracketRight': 'forward',
  'Alt+ArrowUp': 'move',
  'Alt+ArrowDown': 'move',
  'Alt+ArrowLeft': 'back',
  'Alt+ArrowRight': 'forward',
  'Alt+F4': 'closeWindow',
  'Alt+Tab': 'system',
  'Mod+Tab': 'system',
  'Mod+Space': 'system',
}

/** Plain keys a custom jog key may not take (Escape stops a jog; G opens Go to; C coordinates …). */
export const RESERVED_JOG_CODES: Readonly<Record<string, string>> = {
  Escape: 'escape',
  Tab: 'system',
  Enter: 'commit',
  F1: 'help',
  F6: 'regions',
  KeyG: 'goTo',
  KeyC: 'coordinates',
  ContextMenu: 'rowMenu',
}

export type HotkeyProblem =
  | { readonly kind: 'reserved'; readonly what: string }
  | { readonly kind: 'modifier' }
  | { readonly kind: 'shift' }
  | { readonly kind: 'inUse'; readonly other: HotkeyId }

/**
 * Why `chord` cannot be `id`'s key, if it cannot: a reserved key (Start may keep `Mod+Enter`), no
 * `Mod` or `Alt` (a plain key would fire while typing and collide with the jog keys), `Shift` in a
 * machine action's key, or another action's key (offered to swap).
 */
export function hotkeyProblem(
  id: HotkeyId,
  chord: Chord,
  chosen: Readonly<Record<HotkeyId, Chord>>,
): HotkeyProblem | undefined {
  const s = formatChord(chord)
  const def = HOTKEYS.find((h) => h.id === id)!
  if (!chord.mod && !chord.alt) return { kind: 'modifier' }
  const reserved = RESERVED_CHORDS[s]
  if (reserved !== undefined && !(id === 'start' && s === 'Mod+Enter'))
    return { kind: 'reserved', what: reserved }
  if (def.machine && chord.shift) return { kind: 'shift' }
  const other = HOTKEY_IDS.find((o) => o !== id && formatChord(chosen[o]) === s)
  return other === undefined ? undefined : { kind: 'inUse', other }
}

export type JogKeyProblem =
  | { readonly kind: 'reserved'; readonly what: string }
  | { readonly kind: 'modifier' }
  | { readonly kind: 'inUse'; readonly other: JogDir }

/** Why `code` cannot be the custom jog key of `dir`: modifiers, a reserved key, another direction's. */
export function jogKeyProblem(
  dir: JogDir,
  key: { readonly code: string; readonly modifiers: boolean },
  chosen: Readonly<Record<JogDir, string>>,
): JogKeyProblem | undefined {
  if (key.modifiers || isModifierCode(key.code)) return { kind: 'modifier' }
  const reserved = RESERVED_JOG_CODES[key.code]
  if (reserved !== undefined) return { kind: 'reserved', what: reserved }
  const other = JOG_DIRS.find((d) => d !== dir && chosen[d] === key.code)
  return other === undefined ? undefined : { kind: 'inUse', other }
}

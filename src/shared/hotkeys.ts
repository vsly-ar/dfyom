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
  'feedDown',
  'probeStart',
  'jogStep1',
  'jogStep2',
  'jogStep3',
  'jogStep4',
  'jogStep5',
  'jogStep6',
  'jogStep7',
  'jogStepTool',
  'jogStepCustom',
  'jogFeedDown',
  'jogFeedUp',
  'zeroX',
  'zeroY',
  'zeroZ',
  'goZeroX',
  'goZeroY',
  'goZeroZ',
] as const
export type HotkeyId = (typeof HOTKEY_IDS)[number]

/** DF1518: the jog step ladder's cells by position (the mm and the inch ladder have seven). */
export const JOG_STEP_IDS = [
  'jogStep1',
  'jogStep2',
  'jogStep3',
  'jogStep4',
  'jogStep5',
  'jogStep6',
  'jogStep7',
] as const satisfies readonly HotkeyId[]

/** The custom jog style's directions (`jogKeys: 'custom'`). */
export const JOG_DIRS = ['x-', 'x+', 'y-', 'y+', 'z-', 'z+'] as const
export type JogDir = (typeof JOG_DIRS)[number]

export interface HotkeyDef {
  readonly id: HotkeyId
  readonly default: string
  /** Where the key works: every mode, Run mode, or the modes with a dock (Plan, Run). */
  readonly where: 'every' | 'run' | 'dock'
  /**
   * DF1518: its key can move an axis (also only sometimes, as Home with "Don't ask again"): the key
   * has `Ctrl/Cmd`, by default `Ctrl/Cmd+Shift`. An `Alt` key never moves an axis.
   */
  readonly moves?: true
  /** The same key on the number pad, while the action has its default key. */
  readonly also?: string
}

export const HOTKEYS: readonly HotkeyDef[] = [
  { id: 'jog', default: 'Mod+KeyJ', where: 'every' },
  { id: 'dock', default: 'Mod+Shift+KeyJ', where: 'dock' },
  // opens the pre-flight: this press moves nothing
  { id: 'start', default: 'Mod+Enter', where: 'run' },
  { id: 'stop', default: 'Mod+Period', where: 'every' },
  { id: 'goToZero', default: 'Mod+Shift+Digit0', where: 'run', moves: true },
  // opens "Probe Z?"; the probing itself is `probeStart`
  { id: 'probeZ', default: 'Alt+KeyP', where: 'run' },
  { id: 'home', default: 'Mod+Shift+KeyH', where: 'run', moves: true },
  // DF1477: for a small wireless keyboard at the machine: Alt keys, which move nothing. No letter
  // jogs by itself (WASD, Q): a weak link may drop the Alt
  { id: 'workPosition', default: 'Alt+KeyZ', where: 'run' },
  { id: 'xyZero', default: 'Alt+KeyX', where: 'run' },
  { id: 'checkAlign', default: 'Alt+KeyT', where: 'run' },
  { id: 'feedDown', default: 'Alt+KeyR', where: 'run' },
  // DF1518: opens "Probe Z?" too; there it is Probe, and in the tool- and setup-change dialogs their
  // inline Probe Z: each behind its fresh touch
  { id: 'probeStart', default: 'Mod+Shift+KeyP', where: 'run', moves: true },
  // DF1518: the jog step and feed for what comes next
  { id: 'jogStep1', default: 'Alt+Digit1', where: 'run' },
  { id: 'jogStep2', default: 'Alt+Digit2', where: 'run' },
  { id: 'jogStep3', default: 'Alt+Digit3', where: 'run' },
  { id: 'jogStep4', default: 'Alt+Digit4', where: 'run' },
  { id: 'jogStep5', default: 'Alt+Digit5', where: 'run' },
  { id: 'jogStep6', default: 'Alt+Digit6', where: 'run' },
  { id: 'jogStep7', default: 'Alt+Digit7', where: 'run' },
  { id: 'jogStepTool', default: 'Alt+Digit8', where: 'run' },
  { id: 'jogStepCustom', default: 'Alt+Digit9', where: 'run' },
  { id: 'jogFeedDown', default: 'Alt+Minus', where: 'run', also: 'Alt+NumpadSubtract' },
  { id: 'jogFeedUp', default: 'Alt+Equal', where: 'run', also: 'Alt+NumpadAdd' },
  // DF1518: an axis: Alt+Shift sets its work zero, Ctrl/Cmd+Shift goes there
  { id: 'zeroX', default: 'Alt+Shift+KeyX', where: 'run' },
  { id: 'zeroY', default: 'Alt+Shift+KeyY', where: 'run' },
  { id: 'zeroZ', default: 'Alt+Shift+KeyZ', where: 'run' },
  { id: 'goZeroX', default: 'Mod+Shift+KeyX', where: 'run', moves: true },
  { id: 'goZeroY', default: 'Mod+Shift+KeyY', where: 'run', moves: true },
  // Redo's key in Design and Plan; in Run it is this one's only (ui.md#app-hotkeys-df677)
  { id: 'goZeroZ', default: 'Mod+Shift+KeyZ', where: 'run', moves: true },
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
 * names a US-layout key (as the native menu's accelerators), an `Alt` letter by its `key` too (so
 * Z is the key marked Z on every layout, DF1518), other `Alt` keys by their physical `code` (macOS
 * types "º" for Alt+0). Undefined for a modifier alone or Ctrl on macOS.
 */
export function chordOfEvent(e: KeyLike, mac: boolean): Chord | undefined {
  if (isModifierCode(e.code)) return undefined
  const mod = modOf(e, mac)
  if (mod === undefined) return undefined
  const code = (mod && !e.altKey ? codeOfKey(e.key) : letterOf(e.key)) ?? e.code
  if (code === '' || !/^[A-Za-z][A-Za-z0-9]*$/.test(code)) return undefined
  return { mod, alt: e.altKey, shift: e.shiftKey, code }
}

/** A typed Latin letter as a code (`z` → `KeyZ`); undefined for any other key. */
const letterOf = (key: string): string | undefined =>
  /^[a-z]$/i.test(key) ? codeOfKey(key) : undefined

/** Whether a `keydown` is `chord` (exactly its modifiers; `Alt` keys by letter, else `code`). */
export function chordMatches(chord: Chord, e: KeyLike, mac: boolean): boolean {
  const mod = modOf(e, mac)
  if (mod !== chord.mod || e.altKey !== chord.alt || e.shiftKey !== chord.shift) return false
  if (chord.alt || !chord.mod) return (letterOf(e.key) ?? e.code) === chord.code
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

/**
 * The action of a `keydown`, if it is one's: a key the user chose comes before another action's
 * default, a default before a number pad's twin (`also`).
 */
export function hotkeyOf(
  e: KeyLike,
  stored: Readonly<Partial<Record<HotkeyId, string>>>,
  mac: boolean,
): HotkeyId | undefined {
  const chords = hotkeyChords(stored)
  const hits = HOTKEYS.filter((h) => chordMatches(chords[h.id], e, mac))
  const hit =
    hits.find((h) => stored[h.id] !== undefined) ??
    hits[0] ??
    HOTKEYS.find((h) => {
      const twin = h.also === undefined ? undefined : parseChord(h.also)
      return twin !== undefined && stored[h.id] === undefined && chordMatches(twin, e, mac)
    })
  return hit?.id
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
  /** DF1518: a key that moves an axis needs `Ctrl/Cmd`. */
  | { readonly kind: 'moves' }
  /** `noSwap`: the other action moves an axis and the key it would get has no `Ctrl/Cmd`. */
  | { readonly kind: 'inUse'; readonly other: HotkeyId; readonly noSwap?: true }

/**
 * Why `chord` cannot be `id`'s key, if it cannot: a reserved key (but an action's own default:
 * Start's `Mod+Enter`, Go to work Z zero's `Mod+Shift+KeyZ`), no `Mod` or `Alt` (a plain key would
 * fire while typing and collide with the jog keys), no `Mod` for a key that moves an axis, or
 * another action's key (offered to swap).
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
  if (reserved !== undefined && s !== def.default) return { kind: 'reserved', what: reserved }
  if (def.moves && !chord.mod) return { kind: 'moves' }
  const other = HOTKEYS.find((o) => o.id !== id && formatChord(chosen[o.id]) === s)
  if (other === undefined) return undefined
  const noSwap = other.moves === true && !chosen[id].mod
  return { kind: 'inUse', other: other.id, ...(noSwap ? { noSwap } : {}) }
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

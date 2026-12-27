// App hotkeys' table and key rules (hardening DF677): docs/plans/proposal-hotkeys.md
import { describe, expect, it } from 'vitest'
import {
  chordAccelerator,
  chordLabel,
  chordMatches,
  chordOfEvent,
  formatChord,
  hotkeyChords,
  hotkeyOf,
  hotkeyProblem,
  HOTKEYS,
  JOG_KEY_DEFAULTS,
  RESERVED_JOG_CODES,
  isModifierCode,
  jogKeyCodes,
  jogKeyProblem,
  parseChord,
} from './hotkeys'
import { AppSettingsSchema, DEFAULT_SETTINGS, mergeSettings } from './settings'

const ev = (
  key: string,
  code: string,
  m: { ctrl?: boolean; meta?: boolean; alt?: boolean; shift?: boolean } = {},
) => ({
  key,
  code,
  ctrlKey: m.ctrl ?? false,
  metaKey: m.meta ?? false,
  altKey: m.alt ?? false,
  shiftKey: m.shift ?? false,
})
const chord = (s: string) => parseChord(s)!
const chosen = hotkeyChords({})

describe('hotkeys table (DF677)', () => {
  it('the defaults: every one has Ctrl/Cmd or Alt, and none is another action’s', () => {
    for (const h of HOTKEYS) {
      const c = chord(h.default)
      expect(c.mod || c.alt).toBe(true)
      expect(hotkeyProblem(h.id, c, chosen)).toBeUndefined()
    }
  })

  // DF1518 (the user's rule): Ctrl/Cmd moves, Alt does not
  it('a key that can move an axis is Ctrl/Cmd+Shift; an Alt key never moves one', () => {
    const moving = HOTKEYS.filter((h) => h.moves)
    expect(moving.map((h) => h.id)).toEqual([
      'goToZero',
      'home',
      'probeStart',
      'goZeroX',
      'goZeroY',
      'goZeroZ',
    ])
    for (const h of moving)
      expect(chord(h.default)).toMatchObject({ mod: true, shift: true, alt: false })
    for (const h of HOTKEYS)
      for (const c of [h.default, h.also].flatMap((s) => (s === undefined ? [] : [chord(s)])))
        if (c.alt) expect(h.moves).toBeUndefined()
  })

  it('the keys of an axis never trigger each other; Shift+0 by its key', () => {
    const of = (e: Parameters<typeof hotkeyOf>[0]) => hotkeyOf(e, {}, false)
    expect(of(ev('z', 'KeyZ', { alt: true }))).toBe('workPosition')
    expect(of(ev('Z', 'KeyZ', { alt: true, shift: true }))).toBe('zeroZ')
    expect(of(ev('Z', 'KeyZ', { ctrl: true, shift: true }))).toBe('goZeroZ')
    expect(of(ev('z', 'KeyZ', { ctrl: true }))).toBeUndefined()
    expect(of(ev('Z', 'KeyZ', { ctrl: true, alt: true, shift: true }))).toBeUndefined()
    expect(of(ev('x', 'KeyX', { ctrl: true }))).toBeUndefined()
    expect(of(ev(')', 'Digit0', { ctrl: true, shift: true }))).toBe('goToZero')
    expect(of(ev('0', 'Digit0', { ctrl: true }))).toBeUndefined()
    // the Alt keys these had before do nothing
    expect(of(ev('0', 'Digit0', { alt: true }))).toBeUndefined()
    expect(of(ev('h', 'KeyH', { alt: true }))).toBeUndefined()
  })

  it('an axis key is the key marked with its letter: a German Z is no Y', () => {
    expect(hotkeyOf(ev('Z', 'KeyY', { alt: true, shift: true }), {}, false)).toBe('zeroZ')
    expect(hotkeyOf(ev('Y', 'KeyZ', { alt: true, shift: true }), {}, false)).toBe('zeroY')
    // macOS types a symbol: the physical key
    expect(hotkeyOf(ev('¸', 'KeyZ', { alt: true, shift: true }), {}, true)).toBe('zeroZ')
  })

  it('a chosen key wins over another action’s default; the number pad while the default is kept', () => {
    expect(hotkeyOf(ev('5', 'Digit5', { alt: true }), { feedDown: 'Alt+Digit5' }, false)).toBe(
      'feedDown',
    )
    const minus = ev('-', 'NumpadSubtract', { alt: true })
    expect(hotkeyOf(minus, {}, false)).toBe('jogFeedDown')
    expect(hotkeyOf(minus, { jogFeedDown: 'Alt+KeyB' }, false)).toBeUndefined()
  })

  it('round-trips chords; labels per platform; accelerators for the menu', () => {
    expect(formatChord(chord('Mod+Shift+KeyJ'))).toBe('Mod+Shift+KeyJ')
    expect(parseChord('Ctrl+J')).toBeUndefined()
    expect(chordLabel(chord('Mod+Shift+KeyJ'), false)).toBe('Ctrl+Shift+J')
    expect(chordLabel(chord('Mod+Shift+KeyJ'), true)).toBe('⇧⌘J')
    expect(chordLabel(chord('Alt+Digit0'), true)).toBe('⌥0')
    expect(chordAccelerator(chord('Mod+KeyJ'))).toBe('CmdOrCtrl+J')
    expect(chordAccelerator(chord('Mod+Period'))).toBe('CmdOrCtrl+.')
  })

  it('matches exactly its modifiers; Ctrl/Cmd keys by the typed key, Alt keys by the physical key', () => {
    expect(chordMatches(chord('Mod+Period'), ev('.', 'Period', { ctrl: true }), false)).toBe(true)
    expect(chordMatches(chord('Mod+Period'), ev('.', 'Period', { meta: true }), true)).toBe(true)
    // Ctrl on macOS is not Cmd
    expect(chordMatches(chord('Mod+Period'), ev('.', 'Period', { ctrl: true }), true)).toBe(false)
    // an extra Shift is another key: no machine key fires with Shift held
    expect(
      chordMatches(chord('Alt+KeyH'), ev('H', 'KeyH', { alt: true, shift: true }), false),
    ).toBe(false)
    // macOS types º for Alt+0: the physical key counts
    expect(chordMatches(chord('Alt+Digit0'), ev('º', 'Digit0', { alt: true }), true)).toBe(true)
    // AZERTY: Ctrl+J by its legend
    expect(chordMatches(chord('Mod+KeyJ'), ev('j', 'KeyJ', { ctrl: true }), false)).toBe(true)
  })

  it('records a key from an event; a modifier alone is no key', () => {
    expect(chordOfEvent(ev('Control', 'ControlLeft', { ctrl: true }), false)).toBeUndefined()
    expect(formatChord(chordOfEvent(ev('k', 'KeyK', { ctrl: true, alt: true }), false)!)).toBe(
      'Mod+Alt+KeyK',
    )
  })

  it('refuses keys without Ctrl/Cmd or Alt, reserved keys and Alt for a moving key; names a key in use', () => {
    expect(hotkeyProblem('home', chord('KeyH'), chosen)).toEqual({ kind: 'modifier' })
    expect(hotkeyProblem('jog', chord('Mod+KeyC'), chosen)).toEqual({
      kind: 'reserved',
      what: 'copy',
    })
    // Start shares Apply's key on purpose; no other action may take it
    expect(hotkeyProblem('start', chord('Mod+Enter'), chosen)).toBeUndefined()
    expect(hotkeyProblem('home', chord('Mod+Enter'), chosen)?.kind).toBe('reserved')
    expect(hotkeyProblem('home', chord('Alt+Shift+KeyH'), chosen)).toEqual({ kind: 'moves' })
    expect(hotkeyProblem('home', chord('Mod+KeyK'), chosen)).toBeUndefined()
    // Redo's key: only the action that has it by default
    expect(hotkeyProblem('goZeroZ', chord('Mod+Shift+KeyZ'), chosen)).toBeUndefined()
    expect(hotkeyProblem('goZeroX', chord('Mod+Shift+KeyZ'), chosen)?.kind).toBe('reserved')
    expect(hotkeyProblem('jog', chord('Mod+Alt+Shift+KeyK'), chosen)).toBeUndefined()
    expect(hotkeyProblem('checkAlign', chord('Alt+KeyP'), chosen)).toEqual({
      kind: 'inUse',
      other: 'probeZ',
    })
    // no swap that would put a moving key on Alt
    expect(hotkeyProblem('checkAlign', chord('Mod+Shift+KeyH'), chosen)).toEqual({
      kind: 'inUse',
      other: 'home',
      noSwap: true,
    })
  })

  it('an Alt key whose Alt got lost jogs in no built-in style (DF1477)', () => {
    const plain = HOTKEYS.map((h) => chord(h.default)).filter((c) => !c.mod)
    expect(plain.length).toBeGreaterThan(0)
    const jogs = [...Object.values(JOG_KEY_DEFAULTS), ...Object.keys(RESERVED_JOG_CODES)]
    for (const c of plain) expect(jogs).not.toContain(c.code)
  })

  it('a key the user gave an action stays that action’s', () => {
    expect(hotkeyOf(ev('x', 'KeyX', { alt: true }), { home: 'Alt+KeyX' }, false)).toBe('home')
  })

  it('custom jog keys: no modifiers, not Escape or G, one key per direction (UXR1: nor Shift)', () => {
    const jog = jogKeyCodes({})
    expect(jogKeyProblem('x+', { code: 'KeyL', modifiers: false }, jog)).toBeUndefined()
    expect(jogKeyProblem('x+', { code: 'KeyL', modifiers: true }, jog)).toEqual({
      kind: 'modifier',
    })
    expect(jogKeyProblem('x+', { code: 'ControlLeft', modifiers: false }, jog)).toEqual({
      kind: 'modifier',
    })
    expect(jogKeyProblem('x+', { code: 'Escape', modifiers: false }, jog)?.kind).toBe('reserved')
    expect(jogKeyProblem('x+', { code: 'KeyG', modifiers: false }, jog)?.kind).toBe('reserved')
    for (const code of ['ShiftLeft', 'ShiftRight'])
      expect(jogKeyProblem('z-', { code, modifiers: false }, jog)).toEqual({ kind: 'modifier' })
    expect(jogKeyProblem('z+', { code: 'KeyQ', modifiers: false }, jog)).toEqual({
      kind: 'inUse',
      other: 'z-',
    })
  })

  it('stored jog keys of before UXR1: Shift becomes Q, or a free key where Q is taken', () => {
    expect(jogKeyCodes({ 'z-': 'ShiftLeft' })['z-']).toBe('KeyQ')
    // Q was free for another direction while Z− was Shift: that choice stays, no key has two jobs
    const taken = jogKeyCodes({ 'x+': 'KeyQ' })
    expect(taken['x+']).toBe('KeyQ')
    expect(new Set(Object.values(taken)).size).toBe(6)
    expect(isModifierCode(taken['z-'])).toBe(false)
  })

  it('settings: unknown actions and bad keys are dropped; a merge replaces the whole map', () => {
    const parsed = AppSettingsSchema.parse({
      ...DEFAULT_SETTINGS,
      hotkeys: { home: 'Alt+KeyK', bogus: 'x' },
    })
    expect(parsed.hotkeys).toEqual({})
    const ok = AppSettingsSchema.parse({ ...DEFAULT_SETTINGS, hotkeys: { home: 'Alt+KeyK' } })
    expect(ok.hotkeys).toEqual({ home: 'Alt+KeyK' })
    const merged = mergeSettings(
      { ...DEFAULT_SETTINGS, hotkeys: { home: 'Alt+KeyK' } },
      {
        hotkeys: { jog: 'Mod+KeyK' },
      },
    )
    expect(merged.hotkeys).toEqual({ jog: 'Mod+KeyK' })
  })
})

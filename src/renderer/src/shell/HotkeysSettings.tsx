// Settings › Hotkeys (hardening DF677, HK4): each action's key with Record (press the new key) and
// Reset, the custom jog keys while the jog style is Custom, and Reset all. A refused key says why
// in a chip (system or text-editing key, no Ctrl/Cmd or Alt, Shift on a machine key); a key in use
// names the other action and offers Swap. While recording no app hotkey but Stop acts.
// Doc: docs/conventions/ui.md#app-hotkeys-df677, docs/plans/proposal-hotkeys.md#settings
import { useEffect, useRef, useState } from 'react'
import {
  chordLabel,
  chordOfEvent,
  formatChord,
  HOTKEYS,
  hotkeyChords,
  hotkeyProblem,
  isModifierCode,
  JOG_DIRS,
  JOG_KEY_DEFAULTS,
  jogKeyCodes,
  jogKeyProblem,
  keyName,
  type HotkeyId,
  type HotkeyProblem,
  type JogDir,
  type JogKeyProblem,
} from '../../../shared/hotkeys'
import { shellMessages } from '../messages/shell'
import { Button, Icon, IconButton, StatusChip } from '../ui'
import styles from './AppShell.module.css'
import { setHotkeyRecording } from './app-hotkeys'
import { useSettings } from './ShellContext'
import { IS_MAC } from './shortcuts'

const m = shellMessages.hotkeys

type Target =
  | { readonly kind: 'action'; readonly id: HotkeyId }
  | { readonly kind: 'jog'; readonly dir: JogDir }

/** A recorded key that was not taken: refused, or in use with a swap offered. */
type Offer =
  | { readonly target: Target; readonly key: string; readonly problem: HotkeyProblem }
  | { readonly target: Target; readonly key: string; readonly problem: JogKeyProblem }

const same = (a: Target, b: Target | null) =>
  b !== null &&
  (a.kind === 'action' ? b.kind === 'action' && b.id === a.id : b.kind === 'jog' && b.dir === a.dir)

/** The short text of a refusal or conflict. */
export function problemText(problem: HotkeyProblem | JogKeyProblem, jog: boolean): string {
  switch (problem.kind) {
    case 'modifier':
      return jog ? m.problems.jogModifier : m.problems.modifier
    case 'shift':
      return m.problems.shift
    case 'reserved':
      return m.problems.reserved(m.reserved[problem.what] ?? problem.what)
    case 'inUse':
      return m.problems.inUse(
        jog ? m.jogDirs[problem.other as JogDir] : m.actions[problem.other as HotkeyId],
      )
  }
}

export function HotkeyRows({ custom }: { custom: boolean }): React.JSX.Element {
  const stored = useSettings((s) => s.settings.hotkeys)
  const storedJog = useSettings((s) => s.settings.customJogKeys)
  const update = useSettings((s) => s.update)
  const chords = hotkeyChords(stored)
  const jogKeys = jogKeyCodes(storedJog)
  const [recording, setRecording] = useState<Target | null>(null)
  const [offer, setOffer] = useState<Offer | null>(null)
  const latest = useRef({ stored, storedJog, chords, jogKeys })
  useEffect(() => {
    latest.current = { stored, storedJog, chords, jogKeys }
  })

  /** Stores `key` for `target` (a default is not stored); `swap`: the other takes the old key. */
  const save = (target: Target, key: string, swap?: Target) => {
    const { stored: s, storedJog: sj, chords: c, jogKeys: j } = latest.current
    if (target.kind === 'action') {
      const next: Partial<Record<HotkeyId, string>> = { ...s }
      const put = (id: HotkeyId, chord: string) => {
        const def = HOTKEYS.find((h) => h.id === id)!.default
        if (chord === def) delete next[id]
        else next[id] = chord
      }
      if (swap?.kind === 'action') put(swap.id, formatChord(c[target.id]))
      put(target.id, key)
      update({ hotkeys: next })
    } else {
      const next: Partial<Record<JogDir, string>> = { ...sj }
      const put = (dir: JogDir, code: string) => {
        if (code === JOG_KEY_DEFAULTS[dir]) delete next[dir]
        else next[dir] = code
      }
      if (swap?.kind === 'jog') put(swap.dir, j[target.dir])
      put(target.dir, key)
      update({ customJogKeys: next })
    }
  }

  // the recorder: the next key pressed, before anything else sees it (window, capture phase)
  useEffect(() => {
    if (recording === null) return
    setHotkeyRecording(true)
    let shiftAlone = false
    const take = (key: string, problem: HotkeyProblem | JogKeyProblem | undefined) => {
      setRecording(null)
      if (problem === undefined) {
        setOffer(null)
        save(recording, key)
      } else setOffer({ target: recording, key, problem } as Offer)
    }
    const onDown = (e: KeyboardEvent) => {
      // Tab leaves the row (the recording ends); Escape cancels it and keeps the dialog
      if (e.key === 'Tab') return setRecording(null)
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') return setRecording(null)
      if (e.repeat) return
      if (recording.kind === 'jog') {
        // Shift on its own is taken on its keyup, if no other key came meanwhile
        if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
          shiftAlone = !e.ctrlKey && !e.metaKey && !e.altKey
          return
        }
        shiftAlone = false
        if (isModifierCode(e.code)) return
        const modifiers = e.ctrlKey || e.metaKey || e.altKey || e.shiftKey
        take(
          e.code,
          jogKeyProblem(recording.dir, { code: e.code, modifiers }, latest.current.jogKeys),
        )
        return
      }
      const chord = chordOfEvent(e, IS_MAC)
      if (chord === undefined) return
      take(formatChord(chord), hotkeyProblem(recording.id, chord, latest.current.chords))
    }
    const onUp = (e: KeyboardEvent) => {
      if (recording.kind !== 'jog' || !shiftAlone) return
      if (e.code !== 'ShiftLeft' && e.code !== 'ShiftRight') return
      e.preventDefault()
      e.stopPropagation()
      take(
        e.code,
        jogKeyProblem(recording.dir, { code: e.code, modifiers: false }, latest.current.jogKeys),
      )
    }
    window.addEventListener('keydown', onDown, true)
    window.addEventListener('keyup', onUp, true)
    return () => {
      setHotkeyRecording(false)
      window.removeEventListener('keydown', onDown, true)
      window.removeEventListener('keyup', onUp, true)
    }
    // `save` reads the latest settings through `latest`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording])

  const row = (target: Target, name: string, label: string, isDefault: boolean) => {
    const on = same(target, recording)
    const shown = offer !== null && same(target, offer.target) ? offer : null
    const key = `${target.kind}-${target.kind === 'action' ? target.id : target.dir}`
    return (
      <div key={key} className={styles['hotkeyRow']} data-hotkey-row={key}>
        <span className={styles['settingLabel']} aria-hidden="true">
          {name}
        </span>
        <kbd className={styles['hotkeyKey']} data-recording={on ? '' : undefined}>
          {on ? m.recording : label}
        </kbd>
        <Button
          size="sm"
          aria-label={m.recordName(name)}
          aria-pressed={on}
          onClick={() => {
            setOffer(null)
            setRecording(on ? null : target)
          }}
          onBlur={() => {
            if (on) setRecording(null)
          }}
        >
          {on ? m.recording : m.record}
        </Button>
        <IconButton
          label={m.resetName(name)}
          tooltip={m.reset}
          icon={<Icon name="undo" />}
          disabled={isDefault}
          onClick={() => {
            setOffer(null)
            save(
              target,
              target.kind === 'action'
                ? HOTKEYS.find((h) => h.id === target.id)!.default
                : JOG_KEY_DEFAULTS[target.dir],
            )
          }}
        />
        {shown === null ? null : (
          <span className={styles['hotkeyOffer']} role="status" data-hotkey-offer="">
            <StatusChip tone="warning">
              {target.kind === 'jog'
                ? keyName(shown.key, IS_MAC)
                : chordLabel(hotkeyChords({ [target.id]: shown.key })[target.id], IS_MAC)}
              {' · '}
              {problemText(shown.problem, target.kind === 'jog')}
            </StatusChip>
            {shown.problem.kind === 'inUse' ? (
              <Button
                size="sm"
                onClick={() => {
                  const taken = shown.problem.kind === 'inUse' ? shown.problem.other : undefined
                  if (taken === undefined) return
                  const other: Target =
                    target.kind === 'action'
                      ? { kind: 'action', id: taken as HotkeyId }
                      : { kind: 'jog', dir: taken as JogDir }
                  setOffer(null)
                  save(target, shown.key, other)
                }}
              >
                {m.swap}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => setOffer(null)}>
              {m.cancel}
            </Button>
          </span>
        )}
      </div>
    )
  }

  const anyChanged = Object.keys(stored).length > 0 || Object.keys(storedJog).length > 0
  return (
    <div className={styles['hotkeyRows']}>
      {custom
        ? JOG_DIRS.map((dir) =>
            row(
              { kind: 'jog', dir },
              m.jogDirs[dir],
              keyName(jogKeys[dir], IS_MAC),
              storedJog[dir] === undefined,
            ),
          )
        : null}
      {HOTKEYS.map((h) =>
        row(
          { kind: 'action', id: h.id },
          m.actions[h.id],
          chordLabel(chords[h.id], IS_MAC),
          stored[h.id] === undefined,
        ),
      )}
      <div className={styles['hotkeyResetAll']}>
        <Button
          size="sm"
          disabled={!anyChanged}
          onClick={() => {
            setOffer(null)
            setRecording(null)
            update({ hotkeys: {}, customJogKeys: {} })
          }}
        >
          {m.resetAll}
        </Button>
      </div>
    </div>
  )
}

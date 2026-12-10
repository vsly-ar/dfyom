// Auto-apply (DF28): the window applies its pending changes by itself after the "Auto-apply after"
// setting's seconds without a new edit. Every edit (a new project revision, by anyone; an undo)
// and every change of the pending answer restarts the wait; nothing is due while nothing is
// pending, an Apply is on its way or running, the last Apply failed (no retry loop: the button
// says so), or the setting is Off. A modal dialog open or a pointer button held (a drag, a live
// edit's gesture) when it is due postpones it by another full wait: its form is not committed yet,
// and an Apply inside a gesture would split it into two undo steps (hardening DF445).
// Doc: docs/architecture/apply.md#auto-apply-df28
import { useEffect, useRef, useState } from 'react'
import type { PendingState } from '../state/pending'

/** When the pending changes apply by themselves, for the button's countdown. */
export interface AutoApplyDue {
  /** `Date.now()` time it is due. */
  readonly at: number
  /** The whole wait, ms. */
  readonly durationMs: number
}

const modalOpen = (): boolean =>
  typeof document !== 'undefined' && document.querySelector('[data-modal-dialog]') !== null

/** Whether the state can wait for an auto-apply. */
export function autoApplyArmed(p: PendingState, delaySeconds: number): boolean {
  return (
    delaySeconds > 0 &&
    p.known &&
    p.count > 0 &&
    !p.sending &&
    p.applying.length === 0 &&
    p.error === null
  )
}

export function useAutoApply(
  state: PendingState,
  delaySeconds: number,
  apply: () => void,
  /**
   * The project's revision: every edit restarts the wait. The pending answer alone does not
   * change while one edit's steps follow each other (a drag's steps keep "Split part" pending),
   * so a slow drag was applied in its middle (DF445).
   */
  revision: number,
): AutoApplyDue | null {
  const armed = autoApplyArmed(state, delaySeconds)
  const durationMs = delaySeconds * 1000
  const [due, setDue] = useState<AutoApplyDue | null>(null)
  // a pointer button held anywhere in the window: a drag (or a held −/+) may still commit steps
  const held = useRef(false)
  useEffect(() => {
    const down = (): void => void (held.current = true)
    const up = (): void => void (held.current = false)
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    window.addEventListener('blur', up)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
      window.removeEventListener('blur', up)
    }
  }, [])
  // restart on every edit (`revision`) and change of the pending answer (`version`) while armed
  useEffect(() => {
    if (!armed) {
      setDue(null)
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const wait = (): void => {
      setDue({ at: Date.now() + durationMs, durationMs })
      timer = setTimeout(() => {
        if (modalOpen() || held.current) wait()
        else {
          setDue(null)
          apply()
        }
      }, durationMs)
    }
    wait()
    return () => clearTimeout(timer)
  }, [armed, durationMs, state.version, revision, apply])
  return armed ? due : null
}

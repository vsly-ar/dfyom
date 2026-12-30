// Hardening DF1674: an alarm, door or lost-connection panel shows at once above the navigator's
// scroller, but nothing in the scroller moves under the pointer for it: while the pointer is there
// the panel lies over the content, and what the alert folds, unfolds or takes away waits. Both
// follow when the pointer leaves (touch: when the finger is lifted).
// Doc: docs/modes/run-layout.md#an-alarm-moves-nothing-under-the-pointer-df1674
import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { connectionLost, isConnected, needsHoming } from './machine-state'
import type { RunPanels } from './run-view'
import type { SettledStatus } from './settled-status'

/** Which alert there is ('' none); a different one is news. */
export function alertKey(s: SettledStatus): string {
  const parts = [
    // GRBL's lock at switch-on has no panel: homing is the next step
    isConnected(s) && !needsHoming(s) && (/^(Alarm|Door)/.test(s.state) || s.alarm !== undefined)
      ? 'machine'
      : '',
    connectionLost(s) ? 'lost' : '',
    s.connection.reconnect === undefined ? '' : 'reconnect',
  ]
  return parts.filter((p) => p !== '').join(' ')
}

/** The limits notice (DF1680): over the content like an alert, but it changes no section's layout. */
export const noticeKey = (s: SettledStatus): string =>
  !isConnected(s)
    ? ''
    : s.pendingRestore !== undefined
      ? 'left'
      : s.limitsOff !== undefined
        ? 'found'
        : ''

/** A click so soon after an alert came up under the pointer was meant for what lay there. */
export const ALERT_CLICK_MS = 1000

/** What the sections below the alerts follow, as far as an alert changes it. */
export interface AlertLayout {
  readonly panels: RunPanels
  /** Not homed, or an alarm: Homing opens. */
  readonly homingNext: boolean
  /** Not homed and no alarm: Homing comes into view. */
  readonly homingInView: boolean
  readonly connectionShown: boolean
  /** Jog sticks to the bottom edge (`jogPinned`). */
  readonly jogPinned: boolean
  /** Overrides is there (connected). */
  readonly overrides: boolean
}

/** As it was, but nothing stays locked: a layout that waits is never a gate. */
const unlocked = (l: AlertLayout): AlertLayout => {
  const free = (f: RunPanels['homing']) => (f === 'locked' ? 'folded' : f)
  return { ...l, panels: { ...l.panels, homing: free(l.panels.homing), jog: free(l.panels.jog) } }
}

export interface AlertRoom {
  /** `live`, or what it was when an alert came with the pointer in the scroller. */
  readonly layout: AlertLayout
  readonly scroller: {
    readonly onPointerOverCapture: (e: PointerEvent) => void
  }
  /** The alerts' place in the column: as high as they are, but for the pointer in the scroller. */
  readonly roomRef: (el: HTMLDivElement | null) => void
  /** The alerts themselves. */
  readonly alertsRef: (el: HTMLDivElement | null) => void
  readonly onAlertClick: (e: MouseEvent) => void
}

export function useAlertRoom(key: string, notice: string, live: AlertLayout): AlertRoom {
  const [inside, setInside] = useState(false)
  const [seen, setSeen] = useState(key)
  /** The layout before the alert, while it is held. */
  const [held, setHeld] = useState<AlertLayout | undefined>(undefined)
  const [last, setLast] = useState(live)
  if (key !== seen) {
    setSeen(key)
    setHeld(key !== '' && inside ? (held ?? unlocked(last)) : undefined)
  } else if (held === undefined && !same(last, live)) setLast(live)

  const room = useRef<HTMLDivElement | null>(null)
  const box = useRef<HTMLDivElement | null>(null)
  const pointer = useRef(false)
  const cameAt = useRef(Number.NEGATIVE_INFINITY)
  const follow = useCallback(() => {
    if (pointer.current || room.current === null || box.current === null) return
    room.current.style.height = `${box.current.offsetHeight}px`
  }, [])
  const observer = useRef<ResizeObserver | undefined>(undefined)
  const alertsRef = useCallback(
    (el: HTMLDivElement | null) => {
      observer.current?.disconnect()
      box.current = el
      if (el === null || typeof ResizeObserver === 'undefined') return
      observer.current = new ResizeObserver(follow)
      observer.current.observe(el)
    },
    [follow],
  )
  useEffect(() => {
    if (key !== '' && pointer.current) cameAt.current = performance.now()
  }, [key])
  useEffect(() => {
    if (notice !== '' && pointer.current) cameAt.current = performance.now()
  }, [notice])

  // DF1693: not React's enter and leave. When the control under the pointer is removed (the
  // connection is lost) as a window opens there, Chromium sends no pointerout, only the window's
  // pointerover with the control's old section as relatedTarget, and React then reports no leave.
  // So every pointerover says where the pointer is. React's own passes the scroller also from what
  // its controls opened (a select's list): that moves with its control, so it counts as inside.
  const passed = useRef<Event | undefined>(undefined)
  useEffect(() => {
    const at = (now: boolean) => {
      if (now === pointer.current) return
      pointer.current = now
      setInside(now)
      if (now) return
      setHeld(undefined)
      follow()
    }
    const over = (e: Event) => at(passed.current === e)
    // out of the app's window, or the finger is lifted
    const out = (e: globalThis.PointerEvent) => {
      if (e.relatedTarget === null) at(false)
    }
    window.addEventListener('pointerover', over)
    window.addEventListener('pointerout', out)
    return () => {
      window.removeEventListener('pointerover', over)
      window.removeEventListener('pointerout', out)
    }
  }, [follow])

  return {
    layout: held ?? live,
    scroller: {
      onPointerOverCapture: (e) => {
        passed.current = e.nativeEvent
      },
    },
    roomRef: useCallback((el: HTMLDivElement | null) => {
      room.current = el
    }, []),
    alertsRef,
    onAlertClick: (e) => {
      // a key's click has no count: it was meant for the focused button
      if (e.detail === 0 || performance.now() - cameAt.current > ALERT_CLICK_MS) return
      e.preventDefault()
      e.stopPropagation()
    },
  }
}

const same = (a: AlertLayout, b: AlertLayout): boolean =>
  a.panels === b.panels &&
  a.homingNext === b.homingNext &&
  a.homingInView === b.homingInView &&
  a.connectionShown === b.connectionShown &&
  a.jogPinned === b.jogPinned &&
  a.overrides === b.overrides

// The key that shows the move and resize handles (DF1190): Ctrl, ⌘ on macOS, held with the pointer
// over the view. Doc: docs/conventions/ui.md#move-and-resize-in-the-view-df1190
import { useEffect, useState } from 'react'
import { IS_MAC } from '../shell/shortcuts'

const MOVE_KEY = IS_MAC ? 'Meta' : 'Control'
const held = (e: { ctrlKey: boolean; metaKey: boolean }) =>
  IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey

/** The key's cap in the hint. */
export const MOVE_KEY_CAP = IS_MAC ? '⌘' : 'Ctrl'

/** Whether the key is held for the view `ref`; another key pressed with it (Ctrl+Z) ends it. */
export function useMoveKey(ref: React.RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (!enabled) return
    let over = false
    /** The key is part of a shortcut: nothing until it is pressed again. */
    let spent = false
    const pointer = (e: PointerEvent) => {
      over = e.target instanceof Node && ref.current?.contains(e.target) === true
      const down = held(e)
      if (!down) spent = false
      // a drag that leaves the view keeps its handles
      if (e.buttons === 0 || !down) setOn(over && down && !spent)
    }
    const down = (e: KeyboardEvent) => {
      if (e.key === MOVE_KEY) {
        if (!e.repeat) spent = false
        if (over && held(e) && !spent) setOn(true)
      } else if (e.key !== 'Shift' && e.key !== 'Alt' && held(e)) {
        spent = true
        setOn(false)
      }
    }
    const up = (e: KeyboardEvent) => {
      if (e.key !== MOVE_KEY) return
      spent = false
      setOn(false)
    }
    const away = () => setOn(false)
    window.addEventListener('pointermove', pointer, true)
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', away)
    return () => {
      window.removeEventListener('pointermove', pointer, true)
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', away)
      setOn(false)
    }
  }, [ref, enabled])
  return on && enabled
}

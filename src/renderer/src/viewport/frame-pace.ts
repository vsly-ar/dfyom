// The 3D view's draw pace (hardening DF690): the canvas draws on demand (`frameloop="demand"`),
// at most once per animation frame however many changes asked for one, and always the latest
// state. On a slow or software-rendered display a frame can take over 100 ms; drawn back to back
// they take the whole window, and status, Stop and Feed hold wait behind them. So after a slow
// frame the next one waits as long as that frame took: a request meanwhile is kept and drawn
// once when the wait ends (the view skips frames, it never queues them), and drawing takes at
// most about half the window's time. Frames under `SLOW_FRAME_MS` hold no request (a GPU's frames,
// orbiting at full rate). The simulated stock follows this pace too: its layer uploads the tiles
// owed since the last frame when the frame is drawn (SimStockLayer).
// Frames share the window's pace budget with React's paced renders (hardening DF908,
// state/paced-view.ts): a request waits for the cost of the last paced work, a slow frame or a
// paced render, so the two never fill the window between them; a fast frame adds nothing to it.
// Doc: docs/conventions/ui.md#viewport-task-35, docs/modes/run-v0.1.md#the-windows-pace-df690
import { useStore } from '@react-three/fiber'
import { useEffect } from 'react'
import {
  browserPaceClock,
  paceBudget,
  windowPaceBudget,
  type PaceBudget,
  type PaceClock,
} from '../state/paced-view'

/** A frame shorter than this is drawn at the display's own rate (ms; 30 frames a second). */
export const SLOW_FRAME_MS = 33

export interface FramePacer {
  /** The canvas's own request for a frame, paced; give it to the canvas in place of its own. */
  invalidate(frames?: number): void
  /** Wraps one drawn frame (`gl.render`) to time it. */
  timed<T>(draw: () => T): T
  /** The last frame's cost (ms). */
  readonly cost: number
  /** Drops a held request (the canvas is going). */
  dispose(): void
}

/**
 * Paces `request` (the canvas's own invalidate) by `budget`, which the slow frames `timed`
 * measures spend (default: a budget of its own).
 */
export function framePacer(
  request: (frames?: number) => void,
  clock: Pick<PaceClock, 'now' | 'setTimeout' | 'clearTimeout'>,
  budget: PaceBudget = paceBudget(),
): FramePacer {
  let cost = 0
  let timer: unknown
  // a held request's wait ended: drawn, unless other paced work took the time meanwhile
  const release = (): void => {
    timer = undefined
    const wait = budget.open ? 0 : budget.nextAt - clock.now()
    if (budget.open || wait > 0) timer = clock.setTimeout(release, wait)
    else request()
  }
  return {
    invalidate(frames) {
      if (timer !== undefined) return
      // asked during a paced render (its commit): decided once that render is spent
      if (budget.open) timer = clock.setTimeout(release, 0)
      else {
        const wait = budget.nextAt - clock.now()
        if (wait <= 0) request(frames)
        else timer = clock.setTimeout(release, wait)
      }
    },
    timed(draw) {
      const start = clock.now()
      try {
        return draw()
      } finally {
        const end = clock.now()
        cost = end - start
        if (cost >= SLOW_FRAME_MS) budget.spent(start, end)
      }
    },
    get cost() {
      return cost
    },
    dispose() {
      if (timer !== undefined) clock.clearTimeout(timer)
      timer = undefined
    },
  }
}

/**
 * Inside the canvas: its frames timed and its `invalidate` paced (`framePacer`) for every layer,
 * the ones r3f asks for on a prop change included (they read the root state's `invalidate`).
 */
export function FramePace(): null {
  const store = useStore()
  useEffect(() => {
    const { invalidate: own, gl } = store.getState()
    const render = gl.render
    const pacer = framePacer(own, browserPaceClock, windowPaceBudget)
    gl.render = (scene, camera) => pacer.timed(() => render.call(gl, scene, camera))
    store.setState({ invalidate: pacer.invalidate })
    return () => {
      pacer.dispose()
      gl.render = render
      store.setState({ invalidate: own })
    }
  }, [store])
  return null
}

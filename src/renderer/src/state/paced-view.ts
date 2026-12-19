// A store's React view at the pace the window can afford (hardening DF690): the run store takes
// every status push (ten a second), but re-rendering the run UI for each cost over 100 ms in a
// window slowed 6×, so the pushes queued and the window fell seconds behind (38 s), with Stop and
// Feed hold clicks waiting behind them. React subscribes to this view instead: a change that
// comes within the last render's cost after that render waits, and only the latest state is
// rendered when the wait ends (coalesced, never a queue of stale ones). Each render is timed to
// the end of React's commit (a microtask after the one React renders in), so renders take at
// most about half the window's time and input runs in the other half. A fast window renders
// every change at once (a render of a few ms delays the next by as much). Only the machine's
// changes wait: the user's own (a click on a checkbox, a dialog opened) render at once, taking
// any held push with them.
// The store itself stays live: actions and plain `store.subscribe` listeners (guards, the probe
// beep) see every push as it comes; only what React draws is paced.
// Doc: docs/modes/run-v0.1.md#the-windows-pace-df690
import type { StoreApi } from 'zustand/vanilla'

/** The clock and timers the view paces by (a fake one in tests). */
export interface PaceClock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  /** Runs `fn` once the synchronous render that listeners just scheduled has committed. */
  afterRender(fn: () => void): void
}

export const browserPaceClock: PaceClock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  // React renders a store update in a microtask it queued while the listeners ran; one queued
  // after it runs once that render has committed
  afterRender: (fn) => queueMicrotask(fn),
}

/** What React's `useStore` needs of a store. */
export interface PacedView<S> {
  getState(): S
  getInitialState(): S
  subscribe(listener: () => void): () => void
  /** The last render's cost (ms; 0 before the first). */
  readonly cost: number
}

export interface PaceOptions {
  readonly clock?: PaceClock
  /** Off: every change goes to React at once (component tests, which render inside `act`). */
  readonly enabled?: boolean
  /**
   * Whether the change being made may wait (the machine's: a status push, a poll); one that may
   * not (the user's: a click, a key) renders at once, with whatever was held. Default: all may.
   */
  readonly deferrable?: () => boolean
}

export function pacedView<S>(store: StoreApi<S>, opts: PaceOptions = {}): PacedView<S> {
  const clock = opts.clock ?? browserPaceClock
  const enabled = opts.enabled ?? true
  const deferrable = opts.deferrable ?? (() => true)
  let snapshot = store.getState()
  const listeners = new Set<() => void>()
  let cost = 0
  /** No render before this time (the last render's end plus its cost). */
  let nextAt = -Infinity
  let timer: unknown
  /** A render is being timed: a change meanwhile waits for its result. */
  let measuring = false
  let dirty = false

  const flush = (): void => {
    timer = undefined
    dirty = false
    const state = store.getState()
    if (state === snapshot) return
    snapshot = state
    if (!enabled) {
      for (const l of [...listeners]) l()
      return
    }
    const start = clock.now()
    measuring = true
    for (const l of [...listeners]) l()
    clock.afterRender(() => {
      const end = clock.now()
      cost = end - start
      nextAt = end + cost
      measuring = false
      if (dirty) changed()
    })
  }

  const changed = (): void => {
    if (!enabled) {
      flush()
      return
    }
    dirty = true
    if (measuring) return
    const wait = deferrable() ? nextAt - clock.now() : 0
    if (wait <= 0) {
      if (timer !== undefined) clock.clearTimeout(timer)
      flush()
    } else timer ??= clock.setTimeout(flush, wait)
  }

  store.subscribe(changed)
  return {
    getState: () => snapshot,
    getInitialState: () => store.getInitialState(),
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    get cost() {
      return cost
    },
  }
}

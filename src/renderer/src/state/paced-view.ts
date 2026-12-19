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
// One budget for the window (hardening DF908): the paced renders and the 3D view's slow frames
// (viewport/frame-pace.ts) wait on the same `PaceBudget`, so paced work of either kind waits for
// the cost of the last paced work of any kind. Each paced on its own, the two took half the
// window's time each, back to back: in a window slowed 6× a 220 ms render and a 330 ms frame
// alternated with no gap, and a click waited up to a second for its turn.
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

/** The window's time for paced work: renders and slow frames take turns with free time. */
export interface PaceBudget {
  /** No paced work before this time: the last paced work's end plus its cost (the clock's ms). */
  readonly nextAt: number
  /**
   * Paced work is running and not yet spent (a render until its commit): a request now waits
   * for it (a frame asked for in a render's commit would otherwise follow it at once).
   */
  readonly open: boolean
  /** Paced work begins (`open` until `spent`). */
  begin(): void
  /** Paced work ran from `start` to `end`. */
  spent(start: number, end: number): void
}

export function paceBudget(): PaceBudget {
  let nextAt = -Infinity
  let open = false
  return {
    get nextAt() {
      return nextAt
    },
    get open() {
      return open
    },
    begin() {
      open = true
    },
    spent(start, end) {
      open = false
      nextAt = Math.max(nextAt, end + (end - start))
    },
  }
}

/** The window's one budget: every paced view and the 3D view's frames (browser clock). */
export const windowPaceBudget = paceBudget()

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
  /** The budget it shares; default the window's with the browser clock, its own with `clock`. */
  readonly budget?: PaceBudget
}

export function pacedView<S>(store: StoreApi<S>, opts: PaceOptions = {}): PacedView<S> {
  const clock = opts.clock ?? browserPaceClock
  const enabled = opts.enabled ?? true
  const deferrable = opts.deferrable ?? (() => true)
  let snapshot = store.getState()
  const listeners = new Set<() => void>()
  const budget = opts.budget ?? (opts.clock === undefined ? windowPaceBudget : paceBudget())
  let cost = 0
  let timer: unknown
  /** A render is being timed: a change meanwhile waits for its result. */
  let measuring = false
  let dirty = false

  const flush = (): void => {
    if (timer !== undefined) clock.clearTimeout(timer)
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
    budget.begin()
    for (const l of [...listeners]) l()
    clock.afterRender(() => {
      const end = clock.now()
      cost = end - start
      budget.spent(start, end)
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
    const wait = deferrable() ? budget.nextAt - clock.now() : 0
    if (wait <= 0) flush()
    else timer ??= clock.setTimeout(due, wait)
  }

  /** A held change's wait ended: rendered, unless other paced work took the time meanwhile. */
  const due = (): void => {
    timer = undefined
    if (!dirty) return
    const wait = budget.nextAt - clock.now()
    if (wait > 0) timer = clock.setTimeout(due, wait)
    else flush()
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

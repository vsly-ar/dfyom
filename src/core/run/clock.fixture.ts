// Test-only fake wall timers for the run clocks and the machine host. Not app code.
// Doc: docs/modes/run-v0.1.md#clocks
import type { TimerHost } from './clock'

interface WallTimer {
  readonly at: number
  readonly seq: number
  readonly fn: () => void
}

/** Fake wall time: timers fire only in `advance`, in time order. */
export class FakeTimers implements TimerHost {
  t = 0
  /** Wall timers armed so far. */
  armed = 0
  private seq = 0
  private timers: WallTimer[] = []

  /**
   * A loaded machine (`step` only): each read of the time inside a timer costs this many ms, so a
   * `ScaledClock` slice ends after one of its timers and the next waits for a new wall timer.
   */
  loadMs = 0
  private firing = false

  now(): number {
    if (this.firing) this.t += this.loadMs
    return this.t
  }

  setTimeout(fn: () => void, ms: number): () => void {
    // time passes in every wait, as on a real clock: a rounding's rest (1e-14 ms) added to the time
    // is lost, and the timer would fire for ever at the same time
    const wait = ms > 0 ? Math.max(ms, 1e-6) : 0
    const timer: WallTimer = { at: this.t + wait, seq: this.seq++, fn }
    this.timers.push(timer)
    this.armed++
    return () => {
      this.timers = this.timers.filter((x) => x !== timer)
    }
  }

  get pending(): number {
    return this.timers.length
  }

  /** Runs the wall timers due up to `now + ms`, including ones armed while firing. */
  advance(ms: number): void {
    const end = this.t + ms
    for (;;) {
      let next: WallTimer | undefined
      for (const x of this.timers)
        if (!next || x.at < next.at || (x.at === next.at && x.seq < next.seq)) next = x
      if (next === undefined || next.at > end) break
      const due = next
      this.timers = this.timers.filter((x) => x !== due)
      this.t = Math.max(this.t, due.at)
      due.fn()
    }
    this.t = Math.max(this.t, end)
  }

  /**
   * Runs only the next wall timer due by `now + ms` (true), or moves to `now + ms` (false). A
   * caller that settles promises between steps sees what a real event loop does: the microtasks a
   * timer starts run before the next timer, even one due at the same time (with `loadMs`).
   */
  step(ms: number): boolean {
    const end = this.t + ms
    let next: WallTimer | undefined
    for (const x of this.timers)
      if (!next || x.at < next.at || (x.at === next.at && x.seq < next.seq)) next = x
    if (next === undefined || next.at > end) {
      this.t = Math.max(this.t, end)
      return false
    }
    const due = next
    this.timers = this.timers.filter((x) => x !== due)
    this.t = Math.max(this.t, due.at)
    this.firing = true
    try {
      due.fn()
    } finally {
      this.firing = false
    }
    return true
  }
}

/**
 * OP6 (DF1155): the order in which **Optimize** tries the values of a pocket's clearing. Every
 * trial is a generated toolpath the caller times and checks (`measure`); this only decides what is
 * tried next. A plain coordinate search: one value at a time from the best so far, coarse steps
 * before fine ones. No random numbers and no clock, so the same pocket gives the same result.
 * Doc: docs/plans/proposal-optimal-paths.md#optimize-op6
 *
 * Pure, headless.
 */

export type Clearing = 'offset' | 'adaptive'

/** The values tried beside the ones in use; an absent one stays as it is. */
export interface CutChoice {
  readonly clearing?: Clearing
  /** Along the ring instead of the helix (pocket `entry`). */
  readonly entry?: 'ramp'
  /** mm. */
  readonly stepover?: number
  /** mm; only ever shallower than the one resolved at the stepover. */
  readonly stepdown?: number
}

/** What a trial's toolpath gave: its time and the values the feeds resolved to (mm). */
export interface CutMeasure {
  readonly seconds: number
  readonly stepover: number
  readonly stepdown: number
}

/** What may be searched: never a value the user entered. */
export interface CutSpace {
  /** The tool's diameter (mm). */
  readonly diameter: number
  /** The clearing in use. */
  readonly clearing: Clearing
  /** The other clearing may be tried. */
  readonly otherClearing: boolean
  readonly entry: boolean
  readonly stepover: boolean
  /** More, shallower levels: only a slope, whose finish takes the steps, gains by them. */
  readonly stepdown: boolean
}

export interface CutBest {
  readonly choice: CutChoice
  readonly measure: CutMeasure
}

/** Offset rings (× D), those wider than the ones in use; over half the tool only some outlines allow. */
const WIDER_RINGS = [0.5, 0.65, 0.8, 0.9] as const
/** Adaptive clearing's stepover (× D): its bounds, and the steps from coarse to fine. */
const ADAPTIVE_LEAST = 0.05
const ADAPTIVE_MOST = 0.5
const ADAPTIVE_STEPS = [0.08, 0.04, 0.02] as const
/** Tried first (× D): wide and shallow against narrow and deep, a hill apart that steps do not cross. */
const ADAPTIVE_WIDE = 0.39
/** A slope's levels against the ones in use: the finish's steps make the time uneven, so all are tried. */
const SHALLOWER = [0.75, 0.54, 0.36] as const
/** Times this close are the same toolpath (share). */
const SAME = 1e-4

/**
 * The best choice found in at most `trials` calls of `measure` after `now`, the values in use.
 * `measure` answers undefined for a choice that must not be taken (it does not generate, or a check
 * finds something new); `stopped` is asked before each trial, and the best so far then counts.
 */
export async function searchCut(
  space: CutSpace,
  now: CutMeasure,
  trials: number,
  measure: (choice: CutChoice, best: CutBest) => Promise<CutMeasure | undefined>,
  stopped: () => boolean,
): Promise<{ readonly best: CutBest; readonly trials: number }> {
  const D = space.diameter
  const round = (v: number) => Math.floor(v * 100 + 1e-6) / 100
  let best: CutBest = { choice: {}, measure: now }
  let used = 0
  const key = (c: CutChoice) => JSON.stringify([c.clearing, c.entry, c.stepover, c.stepdown])
  const known = new Map<string, CutMeasure | undefined>([[key({}), now]])
  const done = () => used >= trials || stopped()
  const attempt = async (choice: CutChoice): Promise<CutMeasure | undefined> => {
    const k = key(choice)
    if (known.has(k)) return known.get(k)
    if (done()) return undefined
    used++
    const m = await measure(choice, best)
    known.set(k, m)
    if (m !== undefined && m.seconds < best.measure.seconds) best = { choice, measure: m }
    return m
  }

  /** Tunes one clearing from `from`: its stepover, a slope's levels, its entry. */
  const tune = async (clearing: Clearing, from: CutBest): Promise<void> => {
    let own = from
    const step = async (choice: CutChoice): Promise<boolean> => {
      const m = await attempt(choice)
      if (m === undefined || m.seconds >= own.measure.seconds) return false
      own = { choice, measure: m }
      return true
    }
    if (space.entry) await step({ ...own.choice, entry: 'ramp' })
    if (space.stepover) {
      if (clearing === 'offset') {
        // the outline may clamp its rings to half the tool: when a wider step changes nothing twice
        // (once, it may only have given as many rings), a wider one does not either
        let same = 0
        const from = own.measure.stepover
        for (const wide of WIDER_RINGS) {
          const stepover = round(wide * D)
          if (stepover <= from + 1e-6) continue
          const before = own.measure.seconds
          const choice = { ...own.choice, stepover }
          await step(choice)
          const last = known.get(key(choice))
          same =
            last !== undefined && Math.abs(last.seconds - before) < SAME * before ? same + 1 : 0
          if (same === 2) break
        }
      } else {
        await step({ ...own.choice, stepover: round(ADAPTIVE_WIDE * D) })
        for (const by of ADAPTIVE_STEPS)
          for (const sign of [1, -1]) {
            let moved = false
            while (!done()) {
              const stepover = round(own.measure.stepover + sign * by * D)
              if (stepover < ADAPTIVE_LEAST * D || stepover > ADAPTIVE_MOST * D) break
              const { stepdown: _, ...rest } = own.choice
              if (!(await step({ ...rest, stepover }))) break
              moved = true
            }
            if (moved) break
          }
      }
    }
    if (space.stepdown) {
      const from = own.measure.stepdown
      for (const share of SHALLOWER) await step({ ...own.choice, stepdown: round(share * from) })
    }
    // the entry may pay only now, or no longer
    if (space.entry) {
      const { entry, ...rest } = own.choice
      await step(entry === undefined ? { ...rest, entry: 'ramp' } : rest)
    }
  }

  const start = best
  let other: CutBest | undefined
  if (space.otherClearing) {
    const choice: CutChoice = { clearing: space.clearing === 'offset' ? 'adaptive' : 'offset' }
    const m = await attempt(choice)
    if (m !== undefined) other = { choice, measure: m }
  }
  const otherClearing = space.clearing === 'offset' ? 'adaptive' : 'offset'
  const runs = [
    { clearing: space.clearing, from: start },
    ...(other === undefined ? [] : [{ clearing: otherClearing, from: other } as const]),
  ].sort((a, b) => a.from.measure.seconds - b.from.measure.seconds)
  // the slower one too: a clearing twice as slow at its own values has won by a third once tuned
  for (const r of runs) await tune(r.clearing, r.from)
  return { best, trials: used }
}

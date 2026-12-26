import { describe, expect, it } from 'vitest'
import { searchCut, type CutChoice, type CutMeasure, type CutSpace } from './cut-search'

// OP6 (DF1155): docs/plans/proposal-optimal-paths.md#optimize-op6

const SPACE: CutSpace = {
  diameter: 6,
  clearing: 'offset',
  otherClearing: true,
  entry: true,
  stepover: true,
  stepdown: true,
}
const NOW: CutMeasure = { seconds: 100, stepover: 3, stepdown: 1 }

/** Offset rings a little quicker the wider; adaptive best at 1.8 mm; a ramp saves 5 s. */
const model = (c: CutChoice): CutMeasure => {
  const adaptive = c.clearing === 'adaptive'
  const stepover = c.stepover ?? (adaptive ? 1.2 : 3)
  const stepdown = c.stepdown ?? 1
  const base = adaptive ? 80 + 20 * Math.abs(stepover - 1.8) : 100 - 5 * (stepover - 3)
  return { seconds: base - (c.entry === 'ramp' ? 5 : 0) + 10 * (1 - stepdown), stepover, stepdown }
}

const run = async (
  space: Partial<CutSpace> = {},
  trials = 40,
  measure: (c: CutChoice) => CutMeasure | undefined = model,
  stopAt = Infinity,
) => {
  const tried: CutChoice[] = []
  const r = await searchCut(
    { ...SPACE, ...space },
    NOW,
    trials,
    (c) => {
      tried.push(c)
      return Promise.resolve(measure(c))
    },
    () => tried.length >= stopAt,
  )
  return { ...r, tried }
}

describe('searchCut', () => {
  it('finds the quicker clearing and tunes it, the same way every time', async () => {
    const a = await run()
    expect(a.best.choice).toMatchObject({ clearing: 'adaptive', entry: 'ramp' })
    // to the finest step
    expect(Math.abs(a.best.measure.stepover - 1.8)).toBeLessThanOrEqual(0.12)
    expect((await run()).tried).toEqual(a.tried)
    // nothing twice
    expect(new Set(a.tried.map((c) => JSON.stringify(c))).size).toBe(a.tried.length)
    expect(a.trials).toBe(a.tried.length)
  })

  it('keeps to the trials, and to the best so far when stopped', async () => {
    expect((await run({}, 5)).trials).toBe(5)
    const stopped = await run({}, 40, model, 2)
    expect(stopped.trials).toBe(2)
    const best = Math.min(100, ...stopped.tried.map((c) => model(c).seconds))
    expect(stopped.best.measure.seconds).toBe(best)
  })

  it('tries every wider ring: one that gives as many rings does not end it, two do', async () => {
    const rings = { otherClearing: false, entry: false, stepdown: false }
    const from: CutMeasure = { seconds: 100, stepover: 2.4, stepdown: 1 }
    const tried = async (seconds: (stepover: number) => number) => {
      const steps: number[] = []
      const r = await searchCut(
        { ...SPACE, ...rings },
        from,
        40,
        (c) => {
          steps.push(c.stepover!)
          return Promise.resolve({ ...from, seconds: seconds(c.stepover!), stepover: c.stepover! })
        },
        () => false,
      )
      return { steps, best: r.best.choice.stepover }
    }
    // 0.5 D gives as many rings as 0.4 D, 0.65 D one less
    expect(await tried((s) => (s < 3.5 ? 100 : 80))).toMatchObject({ best: 3.9 })
    expect(await tried(() => 100)).toEqual({ steps: [3, 3.9], best: undefined })
  })

  it('never moves what is not free', async () => {
    const { tried } = await run({ otherClearing: false, stepover: false, stepdown: false })
    expect(tried).toEqual([{ entry: 'ramp' }])
    const none = await run({ otherClearing: false, entry: false, stepover: false, stepdown: false })
    expect(none).toMatchObject({ trials: 0, best: { choice: {}, measure: NOW } })
  })

  it('leaves out what may not be taken', async () => {
    const r = await run({}, 40, (c) => (c.clearing === 'adaptive' ? undefined : model(c)))
    expect(r.best.choice.clearing).toBeUndefined()
    expect(r.best.measure.seconds).toBeLessThan(100)
    expect((await run({}, 40, () => undefined)).best).toEqual({ choice: {}, measure: NOW })
  })
})

// Spec: docs/architecture/feeds-speeds.md#long-stickout-hardening-df877-df884 (the reach limit
// of the calculator's stepdown) and #a-tool-cap-never-deepens-the-cut-hardening-df876 (a tool
// cap holds the depths at the uncapped calculator's), on the user's extra-long 1/4" compression
// bit: Ø 6.31, 62 mm out, hardwood, the 3020 at hobby with 700 W.
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { None, Some, type Option } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { deg, feed, flatEndMillValues, len, num } from '../library/library.fixture'
import { Tool } from '../library/tool'
import { ToolValuesDtoSchema } from '../library/tool.dto'
import {
  STICKOUT_FACTOR_FLOOR,
  stickoutFactor,
  stickoutSuspect,
  suggestCutting,
  withToolCaps,
  withoutToolFeedCap,
  type CuttingInput,
  type CuttingSuggestion,
  type MachineLimits,
} from './suggest'

function tool(over: Record<string, unknown> = {}): Tool {
  const raw = {
    ...flatEndMillValues(),
    diameter: len('6.31'),
    fluteLength: len('50'),
    overallLength: len('102'),
    fluteCount: num('2'),
    toolMaterial: 'carbide',
    presets: [],
    ...over,
  }
  return expectOk(parseWith(ToolValuesDtoSchema, raw, 'test').andThen((d) => Tool.fromDTO(d)))
}
const NOVA: MachineLimits = {
  minSpeed: 6200,
  maxSpeed: 29_300,
  maxFeedXY: 3000,
  maxFeedZ: 1000,
  power: Some(700),
  rigidity: 'hobby',
}
const run = (over: Partial<CuttingInput> = {}, machine: Option<MachineLimits> = Some(NOVA)) =>
  suggestCutting({
    tool: tool(),
    materialClass: 'hardwood',
    engagement: { kind: 'slot' },
    machine,
    ...over,
  })
const ap = (s: CuttingSuggestion) => s.stepdown.unwrap().value
const steps = (s: CuttingSuggestion) => s.stepdown.unwrap().derivation.map((d) => d.step)

/** (3·D / L)^1.5, the DF884 reach factor before its floor. */
const reach = (D: number, L: number) => ((3 * D) / L) ** 1.5

describe('stickoutFactor (DF877, DF884)', () => {
  it('is 1 up to 3 × D, then (3·D / L)^1.5, never below its value at 12 × D', () => {
    expect(stickoutFactor(6, 18)).toBe(1)
    expect(stickoutFactor(6, 10)).toBe(1)
    expect(stickoutFactor(6, 24)).toBeCloseTo(0.75 ** 1.5, 12)
    expect(stickoutFactor(6, 36)).toBeCloseTo(0.5 ** 1.5, 12)
    expect(stickoutFactor(6.31, 62)).toBeCloseTo(reach(6.31, 62), 12)
    expect(STICKOUT_FACTOR_FLOOR).toBeCloseTo(0.125, 12)
    expect(stickoutFactor(6, 72)).toBeCloseTo(0.125, 12)
    expect(stickoutFactor(6, 200)).toBe(STICKOUT_FACTOR_FLOOR)
    // monotonic: longer never deeper
    let last = 1
    for (let L = 5; L < 100; L += 0.5) {
      const f = stickoutFactor(6.31, L)
      expect(f).toBeLessThanOrEqual(last)
      last = f
    }
  })

  it("within the tool makers' L/D tables (OSG, relative to their 4 × D)", () => {
    // OSG VGM5-LN (depth, fz kept): 0.75 at 5 × D, 0.6 at 6, 0.4 at 8; OSG 4970 (depth × fz):
    // 0.6 at 5 × D, 0.3 at 6; our share relative to 4 × D lies within ±0.15 of the band
    const rel = (k: number) => stickoutFactor(1, k) / stickoutFactor(1, 4)
    expect(rel(5)).toBeGreaterThan(0.6 - 0.15)
    expect(rel(5)).toBeLessThan(0.75 + 0.15)
    expect(rel(6)).toBeGreaterThan(0.3)
    expect(rel(6)).toBeLessThan(0.6 + 0.15)
    expect(rel(8)).toBeGreaterThan(0.4 - 0.15)
    expect(rel(8)).toBeLessThan(0.4 + 0.15)
  })
})

describe("the reach limit: the maker's depth × the factor, beside the machine's (DF877, DF884)", () => {
  it("the user's bit at 62 mm: the reach's 1.06 mm under the rigidity's 3.155, the power's 0.952 binds", () => {
    const short = run()
    const long = run({ stickout: 62 })
    expect(ap(short)).toBeCloseTo(0.952, 3)
    expect(ap(long)).toBeCloseTo(ap(short), 9)
    expect(steps(long)).toEqual(['data', 'rigidity', 'stickout', 'power'])
    const step = long.stepdown.unwrap().derivation.find((d) => d.step === 'stickout')!
    expect(step.inputs).toMatchObject({ L: 62, D: 6.31, apMaker: 6.31 })
    expect(step.inputs['ratio']).toBeCloseTo(9.83, 2)
    expect(step.result).toBeCloseTo(6.31 * reach(6.31, 62), 9)
    expect(long.stickoutLimit).toBeCloseTo(6.31 * reach(6.31, 62), 9)
    // the speed and feed are the same (the chip load holds; only the depth changes)
    expect(long.feedRate.unwrap().value).toBe(short.feedRate.unwrap().value)
  })

  it('a stickout of at most 3 × D derates nothing', () => {
    expect(ap(run({ stickout: 18.9 }))).toBe(ap(run()))
    expect(steps(run({ stickout: 18.9 }))).not.toContain('stickout')
    expect(run({ stickout: 18.9 }).stickoutLimit).toBeUndefined()
  })

  it("the user's 1/8\" in aluminium at 32 mm (10.3 × D): the hobby machine's 0.186 mm is kept", () => {
    const eighth = tool({ diameter: len('3.1'), fluteLength: len('12'), fluteCount: num('1') })
    const al = (over: Partial<CuttingInput> = {}, machine: Option<MachineLimits> = Some(NOVA)) =>
      run({ tool: eighth, materialClass: 'aluminum', ...over }, machine)
    const s = al({ stickout: 32 })
    // before DF884: × 0.25 → 0.046 mm
    expect(ap(s)).toBeCloseTo(0.5 * 3.1 * 0.12, 9)
    expect(ap(s)).toBe(ap(al()))
    expect(steps(s)).not.toContain('stickout')
    // the reach allows 0.5 D × 0.157 = 0.243 mm
    expect(s.stickoutLimit).toBeCloseTo(0.5 * 3.1 * reach(3.1, 32), 9)
    // on a rigid mill the reach limit binds
    const rigid = al({ stickout: 32 }, Some({ ...NOVA, rigidity: 'rigidMill' }))
    expect(ap(rigid)).toBeCloseTo(0.5 * 3.1 * reach(3.1, 32), 9)
    expect(steps(rigid)).toContain('stickout')
  })

  it('a 6 mm end mill at 4 × D and 6 × D', () => {
    const six = tool({ diameter: len('6'), fluteLength: len('20') })
    const at = (materialClass: CuttingInput['materialClass'], L: number, rigidMill = false) =>
      ap(
        run(
          { tool: six, materialClass, stickout: L },
          rigidMill ? Some({ ...NOVA, rigidity: 'rigidMill', power: None }) : Some(NOVA),
        ),
      )
    // hobby: the machine's limits (aluminium 0.36 mm, hardwood the power's 1.573 mm) are tighter
    expect(at('aluminum', 24)).toBeCloseTo(0.36, 9)
    expect(at('aluminum', 36)).toBeCloseTo(0.36, 9)
    expect(at('hardwood', 24)).toBeCloseTo(1.573, 3)
    expect(at('hardwood', 36)).toBeCloseTo(1.573, 3)
    // a rigid mill: the maker's 0.5 D (aluminium) × 0.65 and × 0.354
    expect(at('aluminum', 24, true)).toBeCloseTo(3 * 0.75 ** 1.5, 9)
    expect(at('aluminum', 36, true)).toBeCloseTo(3 * 0.5 ** 1.5, 9)
  })

  it('the power fit still applies after the reach limit (a weak spindle)', () => {
    const weak = Some({ ...NOVA, power: Some(150) })
    const s = run({ stickout: 50 }, weak)
    expect(steps(s)).toEqual(['data', 'rigidity', 'stickout', 'power'])
    expect(ap(s)).toBeLessThan(6.31 * stickoutFactor(6.31, 50))
  })

  it('adaptive: the equal-force depth is limited, the load is not', () => {
    const rigid = Some({ ...NOVA, rigidity: 'rigidMill' as const, power: None })
    const a = run({ engagement: { kind: 'adaptive' } }, rigid)
    const b = run({ engagement: { kind: 'adaptive' }, stickout: 40 }, rigid)
    expect(b.stepover.unwrap().value).toBe(a.stepover.unwrap().value)
    expect(steps(b)).toContain('stickout')
    expect(ap(b)).toBeLessThan(ap(a))
  })

  it('no derating of a fixed depth (helix pitch, locked) or a tapered ball', () => {
    const helix = run({ engagement: { kind: 'helix', ap: 1 }, stickout: 62 })
    expect(helix.stepdown.isNone()).toBe(true)
    const locked = run({ locked: { ap: 2 }, stickout: 62 })
    expect(locked.stepdown.isNone()).toBe(true)
    const taper = tool({
      type: 'taperedBallEndMill',
      diameter: len('3.175'),
      tipDiameter: len('0.5'),
      taperAngle: deg('5'),
      fluteLength: len('20'),
    })
    const t = run({ tool: taper, engagement: { kind: 'taper', depth: 1 }, stickout: 40 })
    if (t.stepdown.isSome()) expect(steps(t)).not.toContain('stickout')
  })

  it('a stickout over twice the flutes or past 12 × D is suspect (DF884)', () => {
    expect(stickoutSuspect(3.1, 12, 32)).toBe(true)
    expect(stickoutSuspect(6.31, 50, 62)).toBe(false)
    expect(stickoutSuspect(6, 50, 80)).toBe(true)
    expect(stickoutSuspect(6, 5, 15)).toBe(false)
  })
})

describe('a tool cap never deepens the cut (DF876)', () => {
  const capped = (over: Partial<CuttingInput> = {}) =>
    run(
      { tool: tool({ maxFeedRate: feed('500') }), ...over },
      withToolCaps(Some(NOVA), tool({ maxFeedRate: feed('500') })),
    )

  it('withToolCaps keeps the machine limit; withoutToolFeedCap restores it', () => {
    const m = withToolCaps(Some(NOVA), tool({ maxFeedRate: feed('500') })).unwrap()
    expect(m).toMatchObject({ maxFeedXY: 500, toolFeed: true, machineFeedXY: 3000 })
    const back = withoutToolFeedCap(m).unwrap()
    expect(back.maxFeedXY).toBe(3000)
    expect(back.toolFeed).toBeUndefined()
    expect(back.machineFeedXY).toBeUndefined()
    expect(withoutToolFeedCap(NOVA).isNone()).toBe(true)
  })

  it("the user's bit at a short stickout: 0.952 mm, not the rigidity's 3.155 mm", () => {
    const s = capped({ stickout: 18 })
    // before DF876 the cap dropped the speed to 6200 rpm and the power stopped binding: 3.155 mm
    expect(s.spindleSpeed.unwrap().value).toBe(6200)
    expect(s.feedRate.unwrap().value).toBe(500)
    expect(ap(s)).toBeCloseTo(ap(run({ stickout: 18 })), 9)
    expect(ap(s)).toBeCloseTo(0.952, 3)
    expect(steps(s)).toEqual(['data', 'rigidity', 'toolCap'])
  })

  it("the user's bit at 62 mm: the uncapped 0.952 mm, held by the cap rule", () => {
    const s = capped({ stickout: 62 })
    // DF884: the reach's 1.06 mm is above the uncapped run's power-fitted 0.952 mm
    expect(ap(s)).toBeCloseTo(0.952, 3)
    expect(steps(s)).toEqual(['data', 'rigidity', 'stickout', 'toolCap'])
    expect(ap(s)).toBeLessThanOrEqual(ap(run({ stickout: 62 })))
    expect(s.feedRate.unwrap().value).toBe(500)
  })

  it('adaptive: the load is not widened to fit the cap', () => {
    const free = run({ engagement: { kind: 'adaptive' } })
    const s = capped({ engagement: { kind: 'adaptive' } })
    expect(s.stepover.unwrap().value).toBeLessThanOrEqual(free.stepover.unwrap().value)
    expect(ap(s)).toBeLessThanOrEqual(ap(free))
    expect(s.feedRate.unwrap().value).toBeLessThanOrEqual(500)
  })
})

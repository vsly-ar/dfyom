// Spec: docs/architecture/feeds-speeds.md#long-stickout-hardening-df877 (the stickout derating
// of the calculator's stepdown) and #a-tool-cap-never-deepens-the-cut-hardening-df876 (a tool
// cap holds the depths at the uncapped calculator's), on the user's extra-long 1/4" compression
// bit: Ø 6.31, 62 mm out, hardwood, the 3020 at hobby with 700 W.
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { Some, type Option } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { deg, feed, flatEndMillValues, len, num } from '../library/library.fixture'
import { Tool } from '../library/tool'
import { ToolValuesDtoSchema } from '../library/tool.dto'
import {
  STICKOUT_FACTOR_FLOOR,
  stickoutFactor,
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

describe('stickoutFactor (DF877)', () => {
  it('is 1 up to 3 × D, then (3·D / L)³, never below the floor', () => {
    expect(stickoutFactor(6, 18)).toBe(1)
    expect(stickoutFactor(6, 10)).toBe(1)
    expect(stickoutFactor(6, 24)).toBeCloseTo((18 / 24) ** 3, 12)
    expect(stickoutFactor(6, 27)).toBeCloseTo((2 / 3) ** 3, 12)
    // the user's bit: 9.83 × D, the cube 0.028, held at the floor
    expect(stickoutFactor(6.31, 62)).toBe(STICKOUT_FACTOR_FLOOR)
    expect(STICKOUT_FACTOR_FLOOR).toBe(0.25)
    // monotonic: longer never deeper
    let last = 1
    for (let L = 5; L < 100; L += 0.5) {
      const f = stickoutFactor(6.31, L)
      expect(f).toBeLessThanOrEqual(last)
      last = f
    }
  })
})

describe('long stickout derates the calculator stepdown (DF877)', () => {
  it("the user's bit at 62 mm: 0.25 × the rigidity's 0.5 D, before the power fit", () => {
    const short = run()
    const long = run({ stickout: 62 })
    // without a stickout the power binds (0.952 mm); the derated 0.789 mm is below it
    expect(ap(short)).toBeCloseTo(0.952, 3)
    expect(ap(long)).toBeCloseTo(0.25 * 0.5 * 6.31, 6)
    expect(steps(long)).toEqual(['data', 'rigidity', 'stickout'])
    const step = long.stepdown.unwrap().derivation.find((d) => d.step === 'stickout')!
    expect(step.inputs).toMatchObject({ L: 62, D: 6.31, factor: 0.25 })
    expect(step.inputs['ratio']).toBeCloseTo(9.83, 2)
    // the speed and feed are the same (the chip load holds; only the depth changes)
    expect(long.feedRate.unwrap().value).toBe(short.feedRate.unwrap().value)
  })

  it('a stickout of at most 3 × D derates nothing', () => {
    expect(ap(run({ stickout: 18.9 }))).toBe(ap(run()))
    expect(steps(run({ stickout: 18.9 }))).not.toContain('stickout')
  })

  it('the power fit still applies after the derating (a short-stickout tool on a weak spindle)', () => {
    const weak = Some({ ...NOVA, power: Some(150) })
    const s = run({ stickout: 24 }, weak)
    expect(steps(s)).toEqual(['data', 'rigidity', 'stickout', 'power'])
    expect(ap(s)).toBeLessThan(0.5 * 6.31 * stickoutFactor(6.31, 24))
  })

  it('adaptive: the equal-force depth is derated, the load is not', () => {
    const a = run({ engagement: { kind: 'adaptive' } })
    const b = run({ engagement: { kind: 'adaptive' }, stickout: 30 })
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

  it("the user's bit at 62 mm: the stickout's 0.789 mm, ≤ the uncapped one", () => {
    const s = capped({ stickout: 62 })
    expect(ap(s)).toBeCloseTo(0.78875, 6)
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

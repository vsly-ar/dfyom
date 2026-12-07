// Spec: docs/plans/proposal-adaptive-clearing.md#stepdown-and-feed-the-equal-force-rule and
// #load-slider-acq1 (AC3): adaptive clearing's feeds (F3 credit at the bounded engagement, the
// equal-force stepdown F14, the optimal load per rigidity and material, raised to fit the
// machine) and the load slider (the levels as its stops, below 60 % a lower chip, never rubbing).
// The user's case is the DF131 one on the shipped table (feeds-speeds.md § Hobby metal cutting).
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { Some, type Option } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { flatEndMillValues, len, num } from '../library/library.fixture'
import type { Rigidity } from '../library/machine.dto'
import { Tool } from '../library/tool'
import { ToolValuesDtoSchema } from '../library/tool.dto'
import { ADAPTIVE_OPTIMAL_LOAD, bandOf, findRow, MATERIAL_DATA } from './data'
import { equalForceStepdown, rctf, rctfInverse } from './formulas'
import {
  factorsOf,
  LEVEL_FACTORS,
  LEVEL_LOAD,
  levelAtLoad,
  loadFactors,
  nearestLevel,
  snapLoad,
} from './levels'
import {
  adaptiveSlot,
  suggestCutting,
  type CuttingInput,
  type CuttingSuggestion,
  type MachineLimits,
} from './suggest'

function tool(over: Record<string, unknown> = {}): Tool {
  const raw = { ...flatEndMillValues(), toolMaterial: 'carbide', presets: [], ...over }
  return expectOk(parseWith(ToolValuesDtoSchema, raw, 'test').andThen((d) => Tool.fromDTO(d)))
}

// the user's tool and machine (DF131): Ø6.33 3F carbide, 20 mm flutes; 3020, 800 W, 3000 mm/min
const flat633 = () => tool({ diameter: len('6.33'), fluteCount: num('3'), fluteLength: len('20') })
const nova = (rigidity: Rigidity = 'fixedGantry'): Option<MachineLimits> =>
  Some({
    minSpeed: 6200,
    maxSpeed: 29_300,
    maxFeedXY: 3000,
    maxFeedZ: 1000,
    power: Some(800),
    rigidity,
  })
const run = (over: Partial<CuttingInput> = {}): CuttingSuggestion =>
  suggestCutting({
    tool: flat633(),
    materialClass: 'aluminum',
    engagement: { kind: 'adaptive' },
    machine: nova(),
    ...over,
  })
const v = (s: CuttingSuggestion, f: 'feedRate' | 'stepdown' | 'stepover' | 'spindleSpeed') =>
  s[f].unwrap().value

describe('F14 equal-force stepdown and the F3 inverse', () => {
  it('gives the proposal’s multiples of the slot stepdown', () => {
    expect(equalForceStepdown(1, 0.1)).toBeCloseTo(6, 12)
    expect(equalForceStepdown(1, 0.15)).toBeCloseTo(4.761, 3)
    expect(equalForceStepdown(1, 0.2)).toBeCloseTo(4, 12)
    // the force ∝ ae · ap · fz_prog equals the slot's
    for (const k of [0.05, 0.1, 0.2, 0.4])
      expect(k * equalForceStepdown(1, k) * rctf(k, 1)).toBeCloseTo(1, 12)
    expect(equalForceStepdown(1, 0.5)).toBeCloseTo(2, 12)
  })

  it('inverts F3', () => {
    for (const k of [0.03, 0.1, 0.25, 0.45]) expect(rctfInverse(rctf(k, 1))).toBeCloseTo(k, 9)
    expect(rctfInverse(1)).toBe(0.5)
    expect(rctfInverse(0.5)).toBe(0.5)
  })
})

describe('adaptive feeds (AC3)', () => {
  it('pins the user’s case at normal (DF131 table, fixedGantry): 0.12 D, 2.76 mm, ≈ 2158 mm/min, slot power', () => {
    const s = run()
    const slot = suggestCutting({
      ...{ tool: flat633(), materialClass: 'aluminum', machine: nova() },
      engagement: { kind: 'slot' },
    })
    expect(v(s, 'stepover')).toBeCloseTo(0.12 * 6.33, 9)
    expect(v(s, 'spindleSpeed')).toBeCloseTo(v(slot, 'spindleSpeed'), 6)
    // F3 at 0.12 D: ×1.539; the max chip equals the slot's chip
    expect(v(s, 'feedRate')).toBeCloseTo(v(slot, 'feedRate') * rctf(0.12, 1), 6)
    expect(v(s, 'feedRate')).toBeCloseTo(2158, -1)
    expect(s.display.unwrap().fz).toBeCloseTo(slot.display.unwrap().fz, 9)
    // F14: 2 · 0.51 · √(0.88/0.12)
    expect(v(s, 'stepdown')).toBeCloseTo(equalForceStepdown(v(slot, 'stepdown'), 0.12), 9)
    expect(v(s, 'stepdown')).toBeCloseTo(2.743, 3) // the proposal's 2.76 from a rounded 0.51 mm slot
    // the same removal rate and power as the slot
    expect(s.display.unwrap().Q.unwrap()).toBeCloseTo(slot.display.unwrap().Q.unwrap(), 3)
    // the plunge rate is the slot's (F9 from the slot feed)
    expect(v(s, 'stepdown')).toBeGreaterThan(5 * v(slot, 'stepdown'))
    expect(s.plungeRate.unwrap().value).toBeCloseTo(slot.plungeRate.unwrap().value, 9)
    // the derivation names the optimal load and F14
    expect(s.stepover.unwrap().derivation.map((d) => d.step)).toEqual(['optimalLoad'])
    expect(s.stepdown.unwrap().derivation.map((d) => d.step)).toContain('F14')
    // the 3-flute warning stays (the helix entry is a slot)
    expect(s.warnings.map((w) => w.code)).toContain('feeds.manyFlutes')
  })

  it('takes the optimal load per rigidity and material class (metals lower than router rows)', () => {
    for (const rigidity of ['extrusion', 'hobby', 'prosumer', 'benchMill', 'rigidMill'] as const) {
      const metal = run({ machine: nova(rigidity) })
      expect(v(metal, 'stepover') / 6.33).toBeGreaterThanOrEqual(
        ADAPTIVE_OPTIMAL_LOAD[rigidity].machining - 1e-9,
      )
    }
    const wood = run({ materialClass: 'hardwood', machine: nova('hobby') })
    expect(v(wood, 'stepover') / 6.33).toBeCloseTo(ADAPTIVE_OPTIMAL_LOAD.hobby.router, 9)
    // wood: the equal-force depth reaches the flute length less 0.5 mm
    expect(v(wood, 'stepdown')).toBeLessThanOrEqual(19.5 + 1e-9)
  })

  it('raises the optimal load so the thinned feed fits the machine, never under 0.03 D', () => {
    // a slow machine: the table load's feed would be clamped
    const slow = (max: number) => run({ machine: Some({ ...nova().unwrap(), maxFeedXY: max }) })
    const s = slow(1600)
    const slot = suggestCutting({
      tool: flat633(),
      materialClass: 'aluminum',
      machine: Some({ ...nova().unwrap(), maxFeedXY: 1600 }),
      engagement: { kind: 'slot' },
    })
    expect(v(s, 'feedRate')).toBeLessThanOrEqual(1600 + 1e-6)
    expect(s.warnings.map((w) => w.code)).not.toContain('feeds.feedClamped')
    expect(s.display.unwrap().fz).toBeCloseTo(slot.display.unwrap().fz, 6)
    expect(v(s, 'stepover') / 6.33).toBeCloseTo(rctfInverse(1600 / v(slot, 'feedRate')), 6)
    // no machine limit: the floor
    const loose = run({ load: 25, machine: Some({ ...nova().unwrap(), maxFeedXY: 1e9 }) })
    expect(v(loose, 'stepover') / 6.33).toBeGreaterThanOrEqual(0.03 - 1e-12)
  })

  it('takes an entered optimal load (the stepover) and a locked stepdown', () => {
    const s = run({ engagement: { kind: 'adaptive', ae: 0.633 } })
    expect(v(s, 'stepover')).toBeCloseTo(0.633, 12)
    expect(v(s, 'stepdown')).toBeCloseTo(3.038, 3) // the proposal's 0.10 D row
    expect(v(s, 'feedRate')).toBeCloseTo(2337, -1)
    const locked = run({ locked: { ap: 1.5 } })
    expect(locked.stepdown.isNone()).toBe(true)
    expect(locked.display.unwrap().Q.unwrap()).toBeCloseTo(
      v(locked, 'stepover') * 1.5 * v(locked, 'feedRate'),
      6,
    )
  })

  it('fits the stepdown to the power (F7) as a slot does', () => {
    const weak = run({ machine: Some({ ...nova().unwrap(), power: Some(150) }) })
    expect(weak.stepdown.unwrap().derivation.map((d) => d.step)).toContain('power')
    expect(weak.display.unwrap().spindleLoad.unwrap()).toBeLessThanOrEqual(80 + 1e-6)
  })

  it('gives the entry the slot values at the same load', () => {
    const slot = adaptiveSlot({
      tool: flat633(),
      materialClass: 'aluminum',
      engagement: { kind: 'adaptive' },
      machine: nova(),
      load: 50,
    }).unwrap()
    const s = run({ load: 50 })
    expect(slot.feedRate).toBeLessThan(v(s, 'feedRate'))
    expect(slot.stepdown).toBeLessThan(v(s, 'stepdown'))
  })
})

describe('load slider (AC3, ACQ1)', () => {
  it('has the levels as its stops, exactly', () => {
    for (const [level, load] of Object.entries(LEVEL_LOAD)) {
      expect(loadFactors(load)).toEqual({
        ...LEVEL_FACTORS[level as keyof typeof LEVEL_LOAD],
        chip: 1,
      })
      expect(levelAtLoad(load)).toBe(level)
      expect(nearestLevel(load)).toBe(level)
    }
    expect(levelAtLoad(45)).toBeUndefined()
    expect(nearestLevel(45)).toBe('conservative')
    expect(nearestLevel(90)).toBe('semiConservative') // a tie: the gentler
    expect(factorsOf('semiConservative')).toEqual({ ...LEVEL_FACTORS.semiConservative, chip: 1 })
  })

  it('interpolates between stops and falls in proportion below 60 %', () => {
    const f70 = loadFactors(70)
    expect(f70.ap).toBeCloseTo(0.7, 12)
    expect(f70.ae).toBeCloseTo(0.825, 12)
    expect(f70.chip).toBe(1)
    const f110 = loadFactors(110)
    expect(f110.ap).toBeCloseTo(1.1, 12)
    expect(f110.rangePos).toBeCloseTo(0.075, 12)
    const f25 = loadFactors(25)
    expect(f25.ap / LEVEL_FACTORS.conservative.ap).toBeCloseTo(0.4167, 4) // 0.42 × conservative's
    expect(f25.ae / LEVEL_FACTORS.conservative.ae).toBeCloseTo(0.4167, 4)
    expect(f25.chip).toBe(0)
    expect(loadFactors(50).chip).toBeCloseTo(25 / 35, 12)
    expect(snapLoad(47)).toBe(45)
    expect(snapLoad(10)).toBe(25)
    expect(snapLoad(200)).toBe(120)
  })

  it('lowers the chip below 60 % to the row’s minimum at 25 %, never under it (no rubbing)', () => {
    const row = findRow(MATERIAL_DATA, 'aluminum', 'carbide')!
    const min = bandOf(row, 6.33)!.fz!.min
    const slot = (load?: number) =>
      suggestCutting({
        tool: flat633(),
        materialClass: 'aluminum',
        engagement: { kind: 'slot' },
        machine: nova(),
        ...(load === undefined ? {} : { load }),
      })
    const chips = [25, 30, 40, 50, 60, 80, 100].map((load) => ({
      load,
      fz: slot(load).display.unwrap().fz,
      codes: slot(load).warnings.map((w) => w.code),
    }))
    for (const c of chips) {
      expect(c.fz).toBeGreaterThanOrEqual(min * (1 - 1e-9))
      expect(c.codes).not.toContain('feeds.rubbing')
    }
    expect(chips[0]!.fz).toBeCloseTo(min, 9)
    // increasing up to 60 %, then the calculator's (normal's) chip
    for (let k = 1; k < chips.length; k++)
      expect(chips[k]!.fz).toBeGreaterThanOrEqual(chips[k - 1]!.fz)
    expect(chips[4]!.fz).toBeCloseTo(slot().display.unwrap().fz, 12)
    // the same in adaptive: the max chip follows the load's
    for (const load of [25, 40, 50]) {
      const a = run({ load })
      expect(a.display.unwrap().fz).toBeCloseTo(slot(load).display.unwrap().fz, 9)
      expect(a.warnings.map((w) => w.code)).not.toContain('feeds.rubbing')
    }
  })

  it('at a stop equals the level (stepdown, feed, stepover)', () => {
    for (const [level, load] of Object.entries(LEVEL_LOAD)) {
      const a = run({ level: level as keyof typeof LEVEL_LOAD })
      const b = run({ load })
      for (const f of ['feedRate', 'stepdown', 'stepover', 'spindleSpeed'] as const)
        expect(v(b, f)).toBeCloseTo(v(a, f), 9)
    }
  })

  it('a lower load is gentler in adaptive: stepdown and force per tooth fall', () => {
    const at = [40, 50, 60, 80, 100].map((load) => run({ load }))
    for (let k = 1; k < at.length; k++) {
      expect(v(at[k]!, 'stepdown')).toBeGreaterThan(v(at[k - 1]!, 'stepdown'))
      const q = (s: CuttingSuggestion) => s.display.unwrap().Q.unwrap()
      expect(q(at[k]!)).toBeGreaterThan(q(at[k - 1]!))
    }
  })
})

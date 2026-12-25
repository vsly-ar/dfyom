// Feeds levels in the plan's resolution (v0.7 PW11): the level scales the stepover and a preset's
// or default stepdown, never an entered or locked value, never lowers the chip load; normal (or no
// level) is today's resolution; the level chart's rows and time.
// Spec: docs/plans/proposal-plan-workbench.md#levels, docs/architecture/feeds-speeds.md#feeds-levels-pw11
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { None, Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import type { MachineLimits } from '../feeds-speeds/suggest'
import { feed, len, rpm } from '../library/library.fixture'
import { Tool } from '../library/tool'
import { ToolValuesDtoSchema } from '../library/tool.dto'
import { Quantity } from '../quantity/quantity'
import {
  feedsLevels,
  levelSeconds,
  resolveFeeds,
  type FeedsInput,
  type ResolvedFeeds,
} from './feeds'
import { flat6 } from './plan.fixture'

function tool(values: object): Tool {
  return expectOk(
    parseWith(ToolValuesDtoSchema, { kind: 'tool', ...values }, 'test').andThen((d) =>
      Tool.fromDTO(d),
    ),
  )
}

const router: MachineLimits = {
  minSpeed: 6200,
  maxSpeed: 24000,
  maxFeedXY: 3000,
  maxFeedZ: 1000,
  power: None,
  rigidity: 'hobby',
}

function input(over: Partial<FeedsInput> = {}): FeedsInput {
  return {
    kind: 'pocket',
    tool: tool({ ...flat6(), presets: [] }),
    preset: None,
    overrides: {},
    materialClass: 'hardwood',
    machine: Some(router),
    auto: true,
    ...over,
  }
}

const values = (r: ResolvedFeeds) =>
  Object.fromEntries(Object.entries(r.fields).map(([k, v]) => [k, v.mapOr(null, (x) => x.value)]))
const v = (r: ResolvedFeeds, f: keyof ResolvedFeeds['fields']) => r.fields[f].unwrap().value
const mm = (s: string) => expectOk(Quantity.parse(s, { kind: 'length', defaultUnit: 'mm' }))

describe('resolveFeeds at a level (PW11)', () => {
  it('normal and no level resolve the same (today’s numbers)', () => {
    const today = resolveFeeds(input())
    const normal = resolveFeeds(input({ level: 'normal', levelSource: 'pass' }))
    expect(values(normal)).toEqual(values(today))
    expect(today.level).toEqual({ value: 'normal', source: 'default' })
  })

  it('auto: conservative cuts shallower and narrower, aggressive deeper, its rings never wider than half the tool (DF1426)', () => {
    const normal = resolveFeeds(input())
    const cons = resolveFeeds(input({ level: 'conservative', levelSource: 'pass' }))
    const aggr = resolveFeeds(input({ level: 'slightlyAggressive', levelSource: 'machine' }))
    expect(v(cons, 'stepdown')).toBeLessThan(v(normal, 'stepdown'))
    expect(v(cons, 'stepover')).toBeCloseTo(v(normal, 'stepover') * 0.75, 9)
    expect(v(aggr, 'stepover')).toBeCloseTo(v(normal, 'stepover'), 9)
    expect(v(aggr, 'stepdown')).toBeGreaterThanOrEqual(v(normal, 'stepdown'))
    expect(cons.level).toEqual({ value: 'conservative', source: 'pass' })
    expect(aggr.level.source).toBe('machine')
  })

  it('never lowers the chip load (rule 1)', () => {
    for (const level of ['conservative', 'semiConservative', 'slightlyAggressive'] as const) {
      const fz = (r: ResolvedFeeds) => r.used.unwrap().fz
      const r = resolveFeeds(input({ level }))
      expect(fz(r)).toBeGreaterThanOrEqual(fz(resolveFeeds(input())) * (1 - 1e-9))
    }
  })

  it('entered and locked values win (rule 4)', () => {
    const i = input({
      overrides: { stepdown: mm('1.5'), stepover: mm('2') },
      locked: ['stepdown', 'stepover'],
    })
    for (const level of ['conservative', 'slightlyAggressive'] as const) {
      const r = resolveFeeds({ ...i, level })
      expect(v(r, 'stepdown')).toBe(1.5)
      expect(v(r, 'stepover')).toBe(2)
    }
  })

  it('a preset’s cut is only lowered; its speeds stay', () => {
    const t = tool({
      ...flat6(),
      presets: [
        {
          name: 'Walnut',
          materialClass: 'hardwood',
          spindleSpeed: rpm('18000'),
          feedRate: feed('1500'),
          plungeRate: feed('400'),
          stepdown: len('2'),
          stepover: len('2.4'),
        },
      ],
    })
    const preset = Some(t.presets[0]!)
    const base = input({ tool: t, preset, auto: false })
    const normal = resolveFeeds(base)
    const cons = resolveFeeds({ ...base, level: 'conservative' })
    const aggr = resolveFeeds({ ...base, level: 'slightlyAggressive' })
    expect(v(normal, 'stepdown')).toBe(2)
    expect(v(cons, 'stepdown')).toBeCloseTo(1.2, 9)
    expect(v(cons, 'stepover')).toBeCloseTo(1.8, 9)
    expect(v(cons, 'feedRate')).toBe(v(normal, 'feedRate'))
    expect(v(cons, 'spindleSpeed')).toBe(v(normal, 'spindleSpeed'))
    // no raise outside auto mode: the calculator does not own a preset's cut
    expect(v(aggr, 'stepdown')).toBe(2)
    expect(v(aggr, 'stepover')).toBe(2.4)
  })

  it('the level chart: four rows, normal’s the resolution’s; time scales with the removal rate', () => {
    const rows = feedsLevels(input())
    expect(rows.map((r) => r.level)).toEqual([
      'conservative',
      'semiConservative',
      'normal',
      'slightlyAggressive',
    ])
    const normal = rows[2]!
    const r = resolveFeeds(input())
    expect(normal.stepdown.unwrap()).toBe(v(r, 'stepdown'))
    expect(normal.rate.unwrap()).toBeCloseTo(
      v(r, 'stepdown') * v(r, 'stepover') * v(r, 'feedRate'),
      6,
    )
    expect(rows[0]!.rate.unwrap()).toBeLessThan(normal.rate.unwrap())
    // half the time at feed, the rate halved: the feed half doubles
    expect(levelSeconds(100, 0.5, 2, 1)).toBeCloseTo(150, 9)
    expect(levelSeconds(100, 0.5, 2, 2)).toBeCloseTo(100, 9)
    expect(levelSeconds(100, 0.5, undefined, 2)).toBeUndefined()
  })
})

// AC3: the load slider and adaptive clearing's feeds in the plan's resolution
// Spec: docs/plans/proposal-adaptive-clearing.md#load-slider-acq1, feeds-speeds.md#load-slider-ac3
describe('resolveFeeds at a load (AC3)', () => {
  it('a load on a stop is that level; between stops in between; the level shown is the nearest', () => {
    const at = (load: number) => resolveFeeds(input({ load, levelSource: 'pass' }))
    const level = (l: 'conservative' | 'semiConservative') =>
      resolveFeeds(input({ level: l, levelSource: 'pass' }))
    expect(values(at(60))).toEqual(values(level('conservative')))
    expect(values(at(80))).toEqual(values(level('semiConservative')))
    expect(at(60).level).toEqual({ value: 'conservative', source: 'pass', load: 60 })
    const s70 = v(at(70), 'stepover')
    expect(s70).toBeGreaterThan(v(at(60), 'stepover'))
    expect(s70).toBeLessThan(v(at(80), 'stepover'))
    expect(at(45).level).toEqual({ value: 'conservative', source: 'pass', load: 45 })
  })

  it('below 60 % the chip load falls, never under its range (no rubbing)', () => {
    const fz = (load: number) => resolveFeeds(input({ load })).used.unwrap().fz
    expect(fz(40)).toBeLessThan(fz(60))
    expect(fz(25)).toBeLessThanOrEqual(fz(40))
    for (const load of [25, 40, 50])
      expect(resolveFeeds(input({ load })).warnings.map((w) => w.code)).not.toContain(
        'feeds.rubbing',
      )
  })

  it('an adaptive pocket: thinned feed, deep stepdown, the slot values for its entry', () => {
    const offset = resolveFeeds(input({ load: 100, materialClass: 'aluminum' }))
    const r = resolveFeeds(input({ load: 100, materialClass: 'aluminum', clearing: 'adaptive' }))
    expect(v(r, 'feedRate')).toBeGreaterThan(v(offset, 'feedRate'))
    expect(v(r, 'stepdown')).toBeGreaterThan(v(offset, 'stepdown'))
    expect(v(r, 'stepover')).toBeLessThan(v(offset, 'stepover'))
    const a = r.adaptive!
    expect(a.slotFeedRate).toBeLessThan(v(r, 'feedRate'))
    expect(a.slotStepdown).toBeLessThan(v(r, 'stepdown'))
    expect(a.slotStepover).toBeGreaterThan(v(r, 'stepover'))
    expect(a.maxFeed).toBe(3000)
    expect(offset.adaptive).toBeUndefined()
  })

  // DF1070: the slot values are the offset pocket's own rating (its entry, the pieces it cuts by
  // offset rings), not the slot at adaptive's start load
  it('DF1070: an adaptive pass’s slot values are the offset pocket’s at its level', () => {
    const al = { materialClass: 'aluminum' as const }
    // the plunge rate: at most the pass's own (the slot's at its load)
    const slot = (r: ResolvedFeeds) => {
      const a = r.adaptive!
      expect(a.slotPlungeRate).toBe(v(r, 'plungeRate'))
      return [a.slotFeedRate, a.slotStepdown, a.slotStepover]
    }
    const offsetOf = (r: ResolvedFeeds) =>
      (['feedRate', 'stepdown', 'stepover'] as const).map((f) => v(r, f))
    // adaptive's start (50 %) rates them at the machine's level, as an offset pocket runs
    const start = resolveFeeds(
      input({ ...al, clearing: 'adaptive', load: 50, levelSource: 'adaptiveStart' }),
    )
    expect(slot(start)).toEqual(offsetOf(resolveFeeds(input(al))))
    const machine = resolveFeeds(
      input({
        ...al,
        clearing: 'adaptive',
        load: 50,
        levelSource: 'adaptiveStart',
        offsetLevel: 'conservative',
      }),
    )
    expect(slot(machine)).toEqual(
      offsetOf(resolveFeeds(input({ ...al, level: 'conservative', levelSource: 'machine' }))),
    )
    // a load of the pass's own applies to the offset pocket too
    const own = resolveFeeds(input({ ...al, clearing: 'adaptive', load: 40, levelSource: 'pass' }))
    expect(slot(own)).toEqual(
      offsetOf(resolveFeeds(input({ ...al, load: 40, levelSource: 'pass' }))),
    )
    // the start's slot stepdown is deeper than the slot at its 50 %, and still a slot's
    expect(start.adaptive!.slotStepdown).toBeGreaterThan(own.adaptive!.slotStepdown)
    expect(start.adaptive!.slotStepdown).toBeLessThan(v(start, 'stepdown'))
    // an entered (adaptive) stepdown never reaches the offset rings; a lower one still holds them
    const deep = resolveFeeds(
      input({ ...al, clearing: 'adaptive', overrides: { stepdown: mm('3') } }),
    )
    expect(deep.adaptive!.slotStepdown).toBe(v(resolveFeeds(input(al)), 'stepdown'))
    const shallow = resolveFeeds(
      input({ ...al, clearing: 'adaptive', overrides: { stepdown: mm('0.05') } }),
    )
    expect(shallow.adaptive!.slotStepdown).toBe(0.05)
  })

  it('no load: today’s numbers (offset unchanged)', () => {
    expect(values(resolveFeeds(input({ level: 'normal' })))).toEqual(values(resolveFeeds(input())))
    expect(resolveFeeds(input()).level.load).toBeUndefined()
  })
})

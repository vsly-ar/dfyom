// Per-pass feeds (Plan workbench PW3): each derived pass gets its own resolved feeds, the walls
// pass the DF74 finishing feed; the operation's view (findings, plan.operation.feeds.get) is
// unchanged.
// Spec: docs/plans/proposal-plan-workbench.md#per-pass-feeds,
// docs/architecture/feeds-speeds.md#finishing-pass-feed-hardening-df74
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { None, Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import type { Operation } from '../design/operation'
import { followRecommended, presetRecommendationAt } from '../feeds-speeds/preset'
import { finishingAt, type MachineLimits } from '../feeds-speeds/suggest'
import { deg, feed, len, num, rpm } from '../library/library.fixture'
import { Tool } from '../library/tool'
import { ToolValuesDtoSchema, type ToolValuesDTO } from '../library/tool.dto'
import { Quantity } from '../quantity/quantity'
import {
  resolveFeeds,
  resolvePassFeeds,
  type FeedsInput,
  type PassFeeds,
  type ResolvedFeeds,
} from './feeds'
import { flat6 } from './plan.fixture'
import { passShapes } from './passes/derive'
import type { ResolvedStrategy } from './strategy'

function tool(values: object): Tool {
  return expectOk(
    parseWith(ToolValuesDtoSchema, { kind: 'tool', ...values }, 'test').andThen((d) =>
      Tool.fromDTO(d),
    ),
  )
}

/** A tool with one recommended hardwood preset, its values followed as the library stores them. */
function recommendedTool(values: object): Tool {
  const dto = expectOk(
    parseWith(
      ToolValuesDtoSchema,
      {
        kind: 'tool',
        fluteCount: num('2'),
        toolMaterial: 'carbide',
        presets: [
          {
            name: 'Hardwood',
            materialClass: 'hardwood',
            recommended: true,
            spindleSpeed: rpm('1'),
            feedRate: feed('1'),
            plungeRate: feed('1'),
          },
        ],
        ...values,
      },
      'test',
    ),
  )
  return expectOk(Tool.fromDTO(followRecommended(dto, 'mm').values as ToolValuesDTO))
}

const pocket = (finishAllowance: number, finishStepdown = 6): ResolvedStrategy => ({
  kind: 'pocket',
  direction: 'climb',
  entry: 'helix',
  helixDiameter: 4.8,
  rampAngle: 3,
  finishAllowance,
  finishStepdown,
  cornerRadius: 1.5,
})

const shapesOf = (strategy: ResolvedStrategy, kind = strategy.kind) =>
  passShapes({
    planOperationId: 'pop1',
    operations: [{ id: 'op1', kind } as unknown as Operation],
    strategy,
    toolSnapshotId: 't1',
  })

function input(over: Partial<FeedsInput> = {}): FeedsInput {
  return {
    kind: 'pocket',
    tool: tool({ ...flat6(), presets: [] }),
    preset: None,
    overrides: {},
    materialClass: 'hardwood',
    machine: None,
    auto: true,
    ...over,
  }
}

/** A 3020-like router: X/Y 3000 mm/min, 6200–24 000 rpm. */
const router: MachineLimits = {
  minSpeed: 6200,
  maxSpeed: 24000,
  maxFeedXY: 3000,
  maxFeedZ: 1000,
  power: None,
  rigidity: 'hobby',
}

const byId = (passes: readonly PassFeeds[], id: string) => passes.find((p) => p.pass === id)!
const values = (r: ResolvedFeeds) =>
  Object.fromEntries(Object.entries(r.fields).map(([k, v]) => [k, v.mapOr(null, (x) => x.value)]))
/** Options as plain values, for deep equality. */
const plain = (x: unknown): unknown =>
  JSON.parse(
    JSON.stringify(x, (_k, v: unknown) =>
      v !== null &&
      typeof v === 'object' &&
      typeof (v as { isSome?: unknown }).isSome === 'function'
        ? (v as { isSome(): boolean }).isSome()
          ? { some: (v as { unwrap(): unknown }).unwrap() }
          : 'none'
        : v,
    ),
  )
const factors = (p: PassFeeds) => p.why.map((w) => w.factor)
const mm = (s: string) => expectOk(Quantity.parse(s, { kind: 'length', defaultUnit: 'mm' }))
const mmMin = (s: string) =>
  expectOk(Quantity.parse(s, { kind: 'feedRate', defaultUnit: 'mm/min' }))

describe('resolvePassFeeds: a pocket’s rough and walls passes (PW3)', () => {
  it('rough resolves as the operation; walls takes the DF74 finishing feed as its feed rate', () => {
    const i = input()
    const { feeds, passes } = resolvePassFeeds(i, shapesOf(pocket(0.2)))
    const op = resolveFeeds(i)
    const rough = byId(passes, 'clear')
    const walls = byId(passes, 'walls')
    expect(passes.map((p) => p.pass)).toEqual(['clear', 'walls'])
    // rough: the operation's resolution, no finishing feed of its own
    expect(values(rough)).toEqual(values(op))
    expect(rough.finish.isNone()).toBe(true)
    // walls: the finishing feed at the values rough uses, same spindle speed and plunge
    const v = {
      n: op.fields.spindleSpeed.unwrap().value,
      vf: op.fields.feedRate.unwrap().value,
      ap: op.fields.stepdown.unwrap().value,
      ae: op.fields.stepover.unwrap().value,
    }
    const expected = finishingAt(
      { tool: i.tool, materialClass: 'hardwood', engagement: { kind: 'slot' }, machine: None },
      v,
      0.2,
      6,
    ).unwrap()
    expect(walls.fields.feedRate.unwrap()).toEqual({
      value: expected.feedRate,
      unit: 'mm/min',
      source: 'calculator',
    })
    expect(walls.fields.feedRate.unwrap().value).toBeGreaterThan(v.vf)
    expect(plain(walls.fields.spindleSpeed)).toEqual(plain(op.fields.spindleSpeed))
    expect(plain(walls.fields.plungeRate)).toEqual(plain(op.fields.plungeRate))
    expect(walls.finish.unwrap()).toEqual(expected)
    expect(walls.chipLoad.unwrap()).toBeCloseTo(expected.feedRate / (v.n * 2), 12)
    expect(factors(walls)).toContain('Finishing pass')
    // the operation's view: rough's fields with walls's `finish` (as before PW3)
    expect(values(feeds)).toEqual(values(op))
    expect(feeds.finish.unwrap()).toEqual(expected)
  })

  it('a walls pass without a finishing allowance runs at the rough feed rate', () => {
    const { feeds, passes } = resolvePassFeeds(input(), shapesOf(pocket(0)))
    const walls = byId(passes, 'walls')
    expect(values(walls)).toEqual(values(byId(passes, 'clear')))
    expect(walls.finish.isNone()).toBe(true)
    expect(walls.why.at(-1)).toEqual({ factor: 'Finishing pass', effect: 'off' })
    expect(feeds.finish.isNone()).toBe(true)
  })

  it('without calculator data walls runs at the cutting feed rate', () => {
    const r = tool({
      ...flat6(),
      toolMaterial: 'hss',
      presets: [],
    })
    const i = input({
      tool: r,
      materialClass: 'other',
      auto: false,
      overrides: { feedRate: mmMin('900') },
    })
    const { passes } = resolvePassFeeds(i, shapesOf(pocket(0.2)))
    const walls = byId(passes, 'walls')
    expect(walls.finish.isNone()).toBe(true)
    expect(walls.fields.feedRate.unwrap().value).toBe(900)
  })

  it('the feed limit makes walls rub: the warning is the walls pass’s, joined last for the operation', () => {
    // the research cavity (DF74): Ø6.33 3 flutes, 6350 rpm, 3000 mm/min, 0.2 mm allowance
    const t = tool({
      ...flat6(),
      name: 'Finishing 1/4″ 3F',
      diameter: len('6.33'),
      fluteLength: len('20'),
      fluteCount: num('3'),
      presets: [],
    })
    const i = input({
      tool: t,
      machine: Some(router),
      auto: false,
      overrides: {
        spindleSpeed: expectOk(
          Quantity.parse('6350', { kind: 'spindleSpeed', defaultUnit: 'rpm' }),
        ),
        feedRate: mmMin('3000'),
      },
    })
    const { feeds, passes } = resolvePassFeeds(i, shapesOf(pocket(0.2, 12.66)))
    const rough = byId(passes, 'clear')
    const walls = byId(passes, 'walls')
    expect(rough.warnings.map((w) => w.rule ?? w.code)).not.toContain('finishRubbing')
    expect(walls.warnings.map((w) => w.rule)).toEqual(['finishRubbing'])
    expect(walls.finish.unwrap().clamped).toBe(true)
    expect(walls.fields.feedRate.unwrap().value).toBe(3000)
    expect(walls.why).toContainEqual({
      factor: 'Machine limit',
      effect: 'feed capped at 3000 mm/min',
    })
    expect(feeds.warnings).toEqual([...rough.warnings, ...walls.warnings])
  })

  describe('DF1589: a light finishing pass in sheet goods', () => {
    const at = (max: number, materialClass: 'sheetGood' | 'hardwood', n?: string) =>
      byId(
        resolvePassFeeds(
          input({
            tool: tool({ ...flat6(), presets: [] }),
            materialClass,
            machine: Some({ ...router, minSpeed: 0, maxSpeed: 24000, maxFeedXY: max }),
            ...(n === undefined
              ? {}
              : {
                  overrides: {
                    spindleSpeed: expectOk(
                      Quantity.parse(n, { kind: 'spindleSpeed', defaultUnit: 'rpm' }),
                    ),
                  },
                  locked: ['spindleSpeed'] as const,
                }),
          }),
          shapesOf(pocket(0.2)),
        ).passes,
        'walls',
      )

    it("the app's own defaults in plywood do not rub at a 2000 or 3000 mm/min feed limit", () => {
      for (const max of [2000, 3000]) {
        const walls = at(max, 'sheetGood')
        expect(walls.finish.unwrap().clamped).toBe(true)
        // under half the chart's 0.127 mm, a slotting value
        expect(walls.finish.unwrap().fz).toBeCloseTo(0.05, 3)
        expect(walls.warnings).toEqual([])
      }
    })

    it('really thin chips still do, with a fix that keeps the spindle its torque', () => {
      const [w] = at(2000, 'sheetGood', '24000').warnings.filter((x) => x.rule === 'finishRubbing')
      expect(w!.params).toMatchObject({ minimum: 0.03 })
      expect(w!.params['chipLoad']).toBeLessThan(0.03)
      // 11,960 rpm would do, under half of 24,000: not offered
      expect(w!.params['spindleSpeedForMinimum']).toBeUndefined()
      const at3000 = at(3000, 'sheetGood', '24000').warnings.find((x) => x.rule === 'finishRubbing')
      expect(at3000!.params['spindleSpeedForMinimum']).toBeGreaterThanOrEqual(12000)
    })

    it('solid wood keeps its limit, but no advice for a speed without torque', () => {
      const [w] = at(3000, 'hardwood').warnings.filter((x) => x.rule === 'finishRubbing')
      expect(w!.params['minimum']).toBeCloseTo(0.0762, 6)
      expect(w!.params['spindleSpeedForMinimum']).toBeUndefined()
      expect(w!.message).toContain('A finishing allowance of at least')
    })
  })

  it("DF877 wording: the tool's max feed, not the machine's limit, stops the finishing feed", () => {
    // the user's extra-long 1/4" at its 500 mm/min cap on the 3020 (3000 mm/min X/Y)
    const t = tool({
      ...flat6(),
      name: 'extralong 1/4"',
      diameter: len('6.31'),
      fluteLength: len('50'),
      fluteCount: num('2'),
      presets: [],
      maxFeedRate: feed('500'),
    })
    const { passes } = resolvePassFeeds(
      input({ tool: t, machine: Some(router), stickout: 62 }),
      shapesOf(pocket(0.2)),
    )
    const rub = byId(passes, 'walls').warnings.filter((w) => w.rule === 'finishRubbing')
    expect(rub).toHaveLength(1)
    expect(rub[0]!.params['toolMaxFeed']).toBe(500)
    expect(rub[0]!.message).toContain(
      "the tool's max feed 500 mm/min stops a faster finishing feed",
    )
    expect(rub[0]!.message).not.toContain('X/Y')
    expect(rub[0]!.message).not.toContain("machine's")
    // at 6200 rpm nothing helps: a note, and it names no machine limit to raise (it is 3000)
    expect(rub[0]!.severity).toBe('info')
    expect(rub[0]!.message).toContain(
      "Nothing better at the tool's max feed: 4500 mm/min would make a real chip at this spindle speed.",
    )
  })

  it('a locked feed rate: rough keeps it, walls derives its feed from it and has no locks', () => {
    const i = input({
      locked: ['feedRate'],
      overrides: { feedRate: mmMin('1000') },
    })
    const { passes } = resolvePassFeeds(i, shapesOf(pocket(0.2)))
    const rough = byId(passes, 'clear')
    const walls = byId(passes, 'walls')
    expect(rough.fields.feedRate.unwrap()).toMatchObject({ value: 1000, source: 'override' })
    expect(rough.locked).toEqual(['feedRate'])
    expect(rough.why).toContainEqual({ factor: 'Locked', effect: 'Feed rate' })
    const v = {
      n: rough.fields.spindleSpeed.unwrap().value,
      vf: 1000,
      ap: rough.fields.stepdown.unwrap().value,
      ae: rough.fields.stepover.unwrap().value,
    }
    const expected = finishingAt(
      { tool: i.tool, materialClass: 'hardwood', engagement: { kind: 'slot' }, machine: None },
      v,
      0.2,
      6,
    ).unwrap()
    expect(walls.fields.feedRate.unwrap().value).toBe(expected.feedRate)
    expect(walls.locked).toEqual([])
    expect(walls.locks.feedRate).toEqual({ state: 'hidden' })
    expect(walls.recommended.feedRate.isNone()).toBe(true)
  })

  it('an entered stepdown is the rough pass’s; walls keeps it and its own finish stepdown', () => {
    const i = input({ overrides: { stepdown: mm('1.5') } })
    const { passes } = resolvePassFeeds(i, shapesOf(pocket(0.2, 4)))
    const walls = byId(passes, 'walls')
    expect(byId(passes, 'clear').why).toContainEqual({ factor: 'Entered', effect: 'Stepdown' })
    expect(walls.fields.stepdown.unwrap()).toMatchObject({ value: 1.5, source: 'override' })
    expect(walls.finish.unwrap().allowance).toBe(0.2)
  })
})

describe('resolvePassFeeds: presets adapted to the machine and followed at the depth (PW3)', () => {
  const flat6Long = () =>
    recommendedTool({
      name: 'Flat 6 long',
      type: 'flatEndMill',
      diameter: len('6'),
      fluteLength: len('45'),
      overallLength: len('75'),
    })
  /** The X3 rerun's machine (DF139): 500 W, X/Y 5000, Z 1500 mm/min. */
  const x3: MachineLimits = {
    minSpeed: 8000,
    maxSpeed: 24000,
    maxFeedXY: 5000,
    maxFeedZ: 1500,
    power: Some(500),
    rigidity: 'hobby',
  }

  it('an adapted recommended preset: rough carries the adaptation and its why, walls follows it', () => {
    const t = flat6Long()
    const i = input({ tool: t, preset: Some(t.presets[0]!), auto: false, machine: Some(x3) })
    const { passes } = resolvePassFeeds(i, shapesOf(pocket(0.2)))
    const rough = byId(passes, 'clear')
    const walls = byId(passes, 'walls')
    expect(rough.fields.stepdown.unwrap()).toEqual({
      value: 1.6,
      unit: 'mm',
      source: 'preset',
      adapted: { from: 1.8, reason: 'power' },
    })
    expect(rough.why).toContainEqual({ factor: 'Preset Hardwood', effect: 'recommended' })
    expect(rough.why).toContainEqual({
      factor: 'Plan machine',
      effect: 'Stepdown 1.8 → 1.6 mm (spindle power)',
    })
    // walls: the same adapted values but its own feed rate, derived from the preset's feed
    expect(walls.fields.stepdown.unwrap()).toEqual(rough.fields.stepdown.unwrap())
    expect(walls.fields.feedRate.unwrap().source).toBe('calculator')
    expect(walls.fields.feedRate.unwrap().value).toBeGreaterThan(
      rough.fields.feedRate.unwrap().value,
    )
  })

  it('a chamfer in levels: its pass resolves at one level’s depth', () => {
    const t = recommendedTool({
      name: 'Chamfer 82',
      type: 'chamferMill',
      diameter: len('6.35'),
      angle: deg('82'),
      fluteLength: len('8'),
      overallLength: len('50'),
    })
    const chamfer: ResolvedStrategy = {
      kind: 'chamfer',
      entry: 'contour',
      rampAngle: 3,
      cutDepth: 2,
      passDepth: 1,
    }
    const i = input({
      kind: 'chamfer',
      tool: t,
      preset: Some(t.presets[0]!),
      auto: false,
      machine: Some(x3),
      chamferDepth: 2,
      chamferPassDepth: 1,
    })
    const { feeds, passes } = resolvePassFeeds(i, shapesOf(chamfer))
    expect(passes.map((p) => p.pass)).toEqual(['chamfer'])
    const { pass: _p, why, ...pass } = passes[0]!
    expect(plain(pass)).toEqual(plain(resolveFeeds(i)))
    expect(plain(feeds)).toEqual(plain(resolveFeeds(i)))
    expect(pass.engagement).toEqual({ kind: 'chamfer', depth: 2, ap: 1 })
    expect(why).toContainEqual({
      factor: 'Preset Hardwood',
      effect: 'recommended, at the cut depth',
    })
  })

  it('a tapered ball’s recommended preset follows the Line’s depth (DF189) in its engrave pass', () => {
    const t = recommendedTool({
      name: 'Tapered ball R1 30°',
      type: 'taperedBallEndMill',
      diameter: len('6'),
      tipDiameter: len('2'),
      taperAngle: deg('30'),
      fluteLength: len('20'),
      overallLength: len('50'),
    })
    const line: ResolvedStrategy = {
      kind: 'line',
      entry: 'ramp',
      rampAngle: 10,
      cutDepth: 3,
      breakthrough: 0.5,
    }
    const i = input({
      kind: 'line',
      tool: t,
      preset: Some(t.presets[0]!),
      auto: false,
      chamferDepth: 3,
    })
    const { passes } = resolvePassFeeds(i, shapesOf(line))
    const engrave = byId(passes, 'engrave')
    const at3 = presetRecommendationAt(t, 'hardwood', { kind: 'taper', depth: 3 }, 'mm').unwrap()
    expect(engrave.fields.spindleSpeed.unwrap()).toMatchObject({
      value: at3.spindleSpeed,
      source: 'preset',
    })
    expect(engrave.fields.feedRate.unwrap().value).toBe(at3.feedRate)
    // the stored values are for 1 mm: the 3 mm Line's differ
    expect(engrave.fields.feedRate.unwrap().value).not.toBe(t.presets[0]!.feedRate.canonical)
    expect(engrave.why).toContainEqual({
      factor: 'Preset Hardwood',
      effect: 'recommended, at the cut depth',
    })
  })
})

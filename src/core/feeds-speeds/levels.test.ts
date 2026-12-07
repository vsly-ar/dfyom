// Feeds levels (v0.7 PW11): the proposal's invariants over a grid of tools, materials, machines
// and engagements, and one golden per level.
// Spec: docs/plans/proposal-plan-workbench.md#levels, docs/architecture/feeds-speeds.md#feeds-levels-pw11
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { None, Some, type Option } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import type { MaterialClass } from '../library/item'
import { deg, len, num } from '../library/library.fixture'
import { RIGIDITY_PRESETS, type Rigidity } from '../library/machine.dto'
import { Tool } from '../library/tool'
import { ToolValuesDtoSchema } from '../library/tool.dto'
import { classFactors, findRow, MATERIAL_DATA } from './data'
import {
  FEEDS_LEVELS,
  LEVEL_FACTORS,
  levelApFactor,
  levelRangePos,
  type FeedsLevel,
} from './levels'
import {
  suggestCutting,
  type CuttingInput,
  type CuttingSuggestion,
  type Engagement,
  type MachineLimits,
} from './suggest'

function tool(values: object): Tool {
  return expectOk(
    parseWith(
      ToolValuesDtoSchema,
      {
        kind: 'tool',
        name: 'T',
        fluteCount: num('2'),
        toolMaterial: 'carbide',
        overallLength: len('60'),
        ...values,
      },
      'test',
    ).andThen((d) => Tool.fromDTO(d)),
  )
}

const TOOLS = {
  flat6: tool({ type: 'flatEndMill', diameter: len('6'), fluteLength: len('22') }),
  flat3: tool({ type: 'flatEndMill', diameter: len('3.175'), fluteLength: len('12') }),
  flat12short: tool({ type: 'flatEndMill', diameter: len('12'), fluteLength: len('4') }),
  ball6: tool({ type: 'ballEndMill', diameter: len('6'), fluteLength: len('20') }),
  drill5: tool({
    type: 'drill',
    diameter: len('5'),
    fluteLength: len('40'),
    pointAngle: deg('118'),
  }),
}

const machine = (rigidity: Rigidity, power: Option<number> = Some(800)): MachineLimits => ({
  minSpeed: 8000,
  maxSpeed: 24000,
  maxFeedXY: 3000,
  maxFeedZ: 1000,
  power,
  rigidity,
})

const MATERIALS: readonly MaterialClass[] = [
  'softwood',
  'hardwood',
  'sheetGood',
  'plastic',
  'aluminum',
  'brass',
  'steel',
]

interface Case {
  readonly name: string
  readonly input: CuttingInput
}

function cases(): Case[] {
  const out: Case[] = []
  const mills: [string, Tool, Engagement][] = [
    ['flat6 slot', TOOLS.flat6, { kind: 'slot' }],
    ['flat6 facing', TOOLS.flat6, { kind: 'stepover', ae: 4.5 }],
    ['flat3 slot', TOOLS.flat3, { kind: 'slot' }],
    ['flat12 short flutes', TOOLS.flat12short, { kind: 'slot' }],
    ['ball6 slot', TOOLS.ball6, { kind: 'slot' }],
    ['flat6 helix', TOOLS.flat6, { kind: 'helix', ap: 1.5 }],
    ['drill5', TOOLS.drill5, { kind: 'drill' }],
  ]
  for (const [name, t, engagement] of mills)
    for (const materialClass of MATERIALS)
      for (const rigidity of RIGIDITY_PRESETS)
        for (const m of [Some(machine(rigidity)), Some(machine(rigidity, None))]) {
          out.push({
            name: `${name} · ${materialClass} · ${rigidity}`,
            input: { tool: t, materialClass, engagement, machine: m },
          })
        }
  out.push({
    name: 'flat6 slot · hardwood · no machine',
    input: {
      tool: TOOLS.flat6,
      materialClass: 'hardwood',
      engagement: { kind: 'slot' },
      machine: None,
    },
  })
  return out
}

const at = (c: Case, level: FeedsLevel | undefined): CuttingSuggestion =>
  suggestCutting(level === undefined ? c.input : { ...c.input, level })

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

const value = (o: Option<{ value: number }>): number | undefined =>
  o.mapOr<number | undefined>(undefined, (v) => v.value)

describe('feeds levels: the calculator (PW11)', () => {
  const all = cases()

  it('normal reproduces today exactly (rule 5)', () => {
    for (const c of all) expect(plain(at(c, 'normal')), c.name).toEqual(plain(at(c, undefined)))
  })

  it('a_p scales with the level, never past the tool maker (rigidMill) or the flute length (rule 2)', () => {
    for (const c of all) {
      const row = findRow(MATERIAL_DATA, c.input.materialClass, 'carbide')
      if (row === undefined || c.input.engagement.kind !== 'slot') continue
      const rigidity = c.input.machine.mapOr<Rigidity>('extrusion', (m) => m.rigidity)
      const D = c.input.tool.diameter.canonical
      const flutes = c.input.tool.fluteLength.canonical
      const capAp = row.apSlot * D * classFactors(row, 'rigidMill').apFactor
      for (const level of FEEDS_LEVELS) {
        const s = at(c, level)
        const ap = value(s.stepdown)
        if (ap === undefined) continue
        expect(ap, `${c.name} ${level}`).toBeLessThanOrEqual(Math.max(capAp, 0) + 1e-9)
        expect(ap, `${c.name} ${level}`).toBeLessThanOrEqual(flutes + 1e-9)
        // the unpowered raw value is the rigidity's × the level's (capped)
        const f = levelApFactor(
          classFactors(row, rigidity).apFactor,
          classFactors(row, 'rigidMill').apFactor,
          level,
        )
        expect(ap).toBeLessThanOrEqual(Math.min(row.apSlot * D * f, flutes) + 1e-9)
      }
    }
  })

  it('gentler levels cut no deeper than normal; aggressive no shallower unless power-fitted', () => {
    const powered = (s: CuttingSuggestion) =>
      s.stepdown.mapOr(false, (v) => v.derivation.some((d) => d.step === 'power'))
    for (const c of all) {
      const normal = value(at(c, 'normal').stepdown)
      if (normal === undefined) continue
      // both power-fitted: the fit's own tolerance (it solves to ~1e-3)
      const tol = powered(at(c, 'normal')) ? normal * 1e-3 : 1e-9
      expect(value(at(c, 'conservative').stepdown)!, c.name).toBeLessThanOrEqual(normal + tol)
      expect(value(at(c, 'semiConservative').stepdown)!, c.name).toBeLessThanOrEqual(normal + tol)
      // a thicker chip takes more power: the power fit may then cut shallower (rule 3 wins)
      const aggressive = at(c, 'slightlyAggressive')
      if (!powered(aggressive))
        expect(value(aggressive.stepdown)!, c.name).toBeGreaterThanOrEqual(normal - 1e-9)
    }
  })

  it('stays within the machine: feed, rpm and power (rule 3)', () => {
    for (const c of all) {
      const m = c.input.machine
      if (m.isNone()) continue
      const lim = m.unwrap()
      const row = findRow(MATERIAL_DATA, c.input.materialClass, 'carbide')
      for (const level of FEEDS_LEVELS) {
        const s = at(c, level)
        const n = value(s.spindleSpeed)
        const vf = value(s.feedRate)
        if (n === undefined || vf === undefined) continue
        expect(n, `${c.name} ${level}`).toBeLessThanOrEqual(lim.maxSpeed + 1e-6)
        expect(n, `${c.name} ${level}`).toBeGreaterThanOrEqual(lim.minSpeed - 1e-6)
        const maxFeed = c.input.engagement.kind === 'drill' ? lim.maxFeedZ : lim.maxFeedXY
        expect(vf, `${c.name} ${level}`).toBeLessThanOrEqual(maxFeed + 1e-6)
        // a calculator-owned stepdown is fitted to the power budget
        const load = s.display.andThen((d) => d.spindleLoad)
        if (s.stepdown.isSome() && load.isSome() && row !== undefined) {
          const limit = row.chart === 'machining' ? 80 : 100
          expect(load.unwrap(), `${c.name} ${level}`).toBeLessThanOrEqual(limit * (1 + 1e-6))
        }
      }
    }
  })

  it('the chip load position rises only for slightly aggressive, at most 1 (rule 2)', () => {
    for (const level of FEEDS_LEVELS)
      for (const pos of [0, 0.25, 0.5, 0.9, 1])
        expect(levelRangePos(pos, level)).toBeLessThanOrEqual(1)
    expect(levelRangePos(0.25, 'slightlyAggressive')).toBeCloseTo(0.4, 12)
    expect(levelRangePos(0.9, 'slightlyAggressive')).toBe(1)
    expect(levelRangePos(0.25, 'conservative')).toBe(0.25)
    // a gentler level never lowers the chip load at the calculator (same position)
    for (const c of all) {
      const fz = (s: CuttingSuggestion) => s.display.mapOr(undefined, (d) => d.fz)
      const normal = fz(at(c, 'normal'))
      const aggressive = fz(at(c, 'slightlyAggressive'))
      if (normal !== undefined && aggressive !== undefined)
        expect(aggressive, c.name).toBeGreaterThanOrEqual(normal * (1 - 1e-6))
    }
  })

  it('a locked stepdown wins over the level (rule 4)', () => {
    const c = all.find((x) => x.name === 'flat6 slot · hardwood · hobby')!
    const locked = { ...c.input, locked: { ap: 2 } }
    for (const level of FEEDS_LEVELS) {
      const s = suggestCutting({ ...locked, level })
      expect(s.stepdown.isNone()).toBe(true)
      expect(s.display.unwrap().Q.unwrap()).toBeGreaterThan(0)
    }
  })

  it('the table holds the proposal’s factors', () => {
    expect(LEVEL_FACTORS).toEqual({
      conservative: { ap: 0.6, ae: 0.75, rangePos: 0 },
      semiConservative: { ap: 0.8, ae: 0.9, rangePos: 0 },
      normal: { ap: 1, ae: 1, rangePos: 0 },
      slightlyAggressive: { ap: 1.2, ae: 1.1, rangePos: 0.15 },
    })
  })
})

describe('feeds levels: one golden per level (PW11)', () => {
  // 1/4" two-flute carbide slotting hardwood on a hobby router (800 W, 8000–24 000 rpm, 3000 mm/min)
  const input: CuttingInput = {
    tool: TOOLS.flat6,
    materialClass: 'hardwood',
    engagement: { kind: 'slot' },
    machine: Some(machine('hobby')),
  }
  for (const level of FEEDS_LEVELS)
    it(level, async () => {
      const s = suggestCutting({ ...input, level })
      const d = s.display.unwrap()
      const golden = {
        level,
        spindleSpeed: value(s.spindleSpeed),
        feedRate: value(s.feedRate),
        plungeRate: value(s.plungeRate),
        stepdown: value(s.stepdown),
        chipLoad: d.fz,
        spindleLoad: d.spindleLoad.unwrapOr(-1),
        // one string: the golden stays as Prettier writes it
        warnings: s.warnings.map((w) => w.code).join(', '),
      }
      await expect(`${JSON.stringify(golden, null, 2)}\n`).toMatchFileSnapshot(
        `__golden__/level-${level}.json`,
      )
    })
})

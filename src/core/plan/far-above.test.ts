// Alpha stage 1d, SF4: entered values far beyond the suggestion ran without a word (a plunge nine
// times the suggested one), and a cut of seven times the spindle's power read like one of 1.1.
// Doc: docs/architecture/feeds-speeds.md#entered-values-far-above-the-suggestion-sf4
import { describe, expect, it } from 'vitest'
import { parseWith } from '../../shared/parse'
import { None, Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import type { MachineLimits } from '../feeds-speeds/suggest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { feed, len, libraryInput, num, qty, rpm } from '../library/library.fixture'
import { Tool } from '../library/tool'
import { ToolValuesDtoSchema } from '../library/tool.dto'
import { Quantity } from '../quantity/quantity'
import { findingKey, splitDismissed } from './finding-key'
import type { PlanWarning } from './checks'
import { FAR_ABOVE, resolvePassFeeds, type FeedsInput, type Overrides } from './feeds'
import type { PassShape } from './passes/model'
import { flat6, planSetup } from './plan.fixture'

const q = (dto: ReturnType<typeof qty>) => expectOk(Quantity.fromDTO(dto))
const mill = (d: string, flutes = '1', presets: object[] = []) =>
  expectOk(
    parseWith(
      ToolValuesDtoSchema,
      {
        kind: 'tool',
        name: `Flat ${d}`,
        type: 'flatEndMill',
        diameter: len(d),
        fluteLength: len('17'),
        overallLength: len('50'),
        fluteCount: num(flutes),
        toolMaterial: 'carbide',
        presets,
      },
      'test',
    ).andThen((d) => Tool.fromDTO(d)),
  )
/** The 3020 of the proven cuts: 700 W, 6200–29300 rpm, hobby. */
const ROUTER: MachineLimits = {
  minSpeed: 6200,
  maxSpeed: 29_300,
  power: Some(700),
  maxFeedXY: 3000,
  maxFeedZ: 1000,
  rigidity: 'hobby',
} as MachineLimits
const entry = (o: { n?: number; vf?: number; plunge?: number; ap?: number; ae?: number }) =>
  ({
    ...(o.n === undefined ? {} : { spindleSpeed: q(rpm(String(o.n))) }),
    ...(o.vf === undefined ? {} : { feedRate: q(feed(String(o.vf))) }),
    ...(o.plunge === undefined ? {} : { plungeRate: q(feed(String(o.plunge))) }),
    ...(o.ap === undefined ? {} : { stepdown: q(len(String(o.ap))) }),
    ...(o.ae === undefined ? {} : { stepover: q(len(String(o.ae))) }),
  }) as Overrides
const rough: PassShape = { id: 'p', type: 'clear', enabled: true, params: {} } as never
const resolve = (over: Partial<FeedsInput>, passes: PassShape[] = [rough]) =>
  resolvePassFeeds(
    {
      kind: 'pocket',
      tool: mill('6.22'),
      preset: None,
      overrides: {},
      materialClass: 'aluminum',
      machine: Some(ROUTER),
      auto: true,
      ...over,
    },
    passes,
  ).feeds
const far = (over: Partial<FeedsInput>, passes?: PassShape[]) =>
  resolve(over, passes).warnings.filter((w) => w.code === 'feeds.farAbove')

describe('SF4: entered values far above the suggestion', () => {
  const own = resolve({}).fields
  const of = (f: keyof typeof own) => own[f].unwrap().value

  it.each([
    ['plungeRate', 'plunge', 'Plunge rate'],
    ['stepdown', 'ap', 'Stepdown'],
    ['feedRate', 'vf', 'Feed rate'],
  ] as const)('%s: silent up to twice, then what and how much', (field, key, label) => {
    const at = (k: number) => far({ overrides: entry({ [key]: of(field) * k }) })
    expect(at(1)).toEqual([])
    expect(at(FAR_ABOVE * 0.99)).toEqual([])
    const [w, ...rest] = at(9)
    expect(rest).toEqual([])
    expect(w).toMatchObject({ severity: 'warning', field })
    expect(w!.message).toMatch(
      new RegExp(`^${label} .* is 9 × the suggested .*: the tool may break`),
    )
    expect(w!.params['times']).toBeCloseTo(9, 1)
  })

  it('the proven values of the user’s router in aluminium stay silent', () => {
    // docs: real cut 2026-12-20, 6063, 700 W: clearing and hole of the 1/4" 1F and the 1/8" 1F
    for (const [d, o] of [
      ['6.22', { n: 15_600, vf: 436, plunge: 109, ap: 0.373, ae: 2.49 }],
      ['3.1', { n: 29_300, vf: 409, plunge: 102, ap: 0.186, ae: 1.24 }],
      ['3.1', { n: 29_300, vf: 409, plunge: 102, ap: 0.149, ae: 1.12 }],
    ] as const)
      expect(far({ tool: mill(d), overrides: entry(o) })).toEqual([])
    // the proven adaptive load
    expect(
      far({
        clearing: 'adaptive',
        overrides: entry({ n: 15_600, vf: 761, plunge: 109, ap: 1.9, ae: 0.56 }),
      }),
    ).toEqual([])
  })

  it('adaptive: the stepdown is judged at the entered stepover, which itself is no risk', () => {
    const at = (o: Parameters<typeof entry>[0]) =>
      far({ clearing: 'adaptive', overrides: entry(o) }).map((w) => w.field)
    // the calculator lowers the stepdown for a wide stepover
    expect(at({ ae: 2.3 })).toEqual([])
    expect(at({ ae: 0.56, ap: 1.9 })).toEqual([])
    expect(at({ ae: 4, ap: 1.9 })).toEqual(['stepdown'])
  })

  it('a preset vouches for its own values, and only for those', () => {
    const t = mill('6.22', '1', [
      {
        name: 'Proven',
        materialClass: 'aluminum',
        spindleSpeed: rpm('15600'),
        feedRate: feed('436'),
        plungeRate: feed('600'),
        stepdown: len('0.3'),
      },
    ])
    const preset = { tool: t, preset: Some(t.presets[0]!), auto: false }
    expect(far(preset)).toEqual([])
    expect(far({ ...preset, overrides: entry({ plunge: 700 }) })).toEqual([])
    expect(far({ ...preset, overrides: entry({ plunge: 1300 }) }).map((w) => w.field)).toEqual([
      'plungeRate',
    ])
  })

  it('no suggestion, no warning; no entry, no warning', () => {
    expect(far({ materialClass: 'other', overrides: entry({ ap: 5, plunge: 900 }) })).toEqual([])
    expect(far({})).toEqual([])
  })

  it('a dismissed one comes back with another value', () => {
    const at = (plunge: number) =>
      far({ overrides: entry({ plunge }) }).map(
        (w) => ({ ...w, rule: w.code, planOperationId: 'op1' }) as PlanWarning,
      )
    const keys = at(700).map(findingKey)
    expect(splitDismissed(at(700), keys).active).toEqual([])
    expect(splitDismissed(at(900), keys).active).toHaveLength(1)
  })
})

describe('SF4: power says how far it is exceeded', () => {
  const power = (ap: number) =>
    resolve({
      machine: Some({ ...ROUTER, power: Some(60) } as MachineLimits),
      overrides: entry({ n: 15_600, vf: 800, ap, ae: 3 }),
    }).warnings.find((w) => w.code === 'feeds.powerExceeded')

  it('by a share, and from twice the power as its own finding', () => {
    let small: string | undefined
    for (let ap = 0.1; ap < 6; ap += 0.05) {
      const w = power(ap)
      if (w === undefined) continue
      const k = Number(w.params['cuttingPower']) / Number(w.params['availablePower'])
      if (k > 2) {
        expect(w.rule).toBe('powerFarExceeded')
        expect(w.message).toMatch(/exceeds .* \d+\.\d times: the spindle stalls or the tool breaks/)
        expect(small).toMatch(/exceeds .* by \d+ %: reduce/)
        return
      }
      expect(w.rule).toBeUndefined()
      small ??= w.message
    }
    expect.unreachable()
  })
})

it('SF4: the plan lists an entered plunge, helix pitch and finishing feed far above', async () => {
  const s = await planSetup({
    part: false,
    services: { region2d: nodeRegion2d() },
    stock: {
      name: 'Alu',
      shape: 'block',
      length: '80',
      width: '60',
      thickness: '15',
      material: { name: '6063', class: 'aluminum' },
    },
  })
  const { id } = (await s.run('library.tool.add', {
    values: libraryInput({
      ...flat6(),
      name: 'Flat 6 1F',
      fluteCount: num('1'),
      fluteLength: len('20'),
      presets: [],
    }),
  })) as { id: string }
  const tool = { kind: 'specific', toolLibraryItemId: id }
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: {
      kind: 'rectangle',
      center: ['25', '30'],
      length: '30',
      width: '30',
      cornerRadius: '4',
    },
    depth: '5',
    tool,
  })
  await s.run('design.hole.add', {
    partId: s.partId,
    center: ['65', '30'],
    diameter: '10',
    bottom: 'flat',
    depth: '5',
  })
  await s.run('project.apply', {})
  const planId = await s.create()
  const list = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings.filter(
      (w) => w.code === 'feeds.farAbove',
    )
  expect(list()).toEqual([])
  // the hole comes first
  const [hole, pocket] = s.plan(planId).setups[0]!.operations
  await s.run('plan.operation.update', {
    planId,
    planOperationId: pocket!.id,
    passes: [
      { type: 'clear', feeds: { overrides: { plungeRate: '900' } } },
      { type: 'walls', feeds: { overrides: { feedRate: '9000' } } },
    ],
  })
  await s.run('plan.operation.update', {
    planId,
    planOperationId: hole!.id,
    passes: [{ type: 'drill', params: { helixPitch: '4' } }],
  })
  const found = list()
  expect(found.map((w) => [w.planOperationId, w.field, w.severity])).toEqual([
    [hole!.id, 'strategy.helixPitch', 'warning'],
    [pocket!.id, 'plungeRate', 'warning'],
    [pocket!.id, 'feedRate', 'warning'],
  ])
  expect(found[2]!.message).toMatch(/: Walls pass: Feed rate /)
  expect(found[0]!.message).toMatch(/: Helix pitch 4 mm is [\d.]+ × the suggested/)
})

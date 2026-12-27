// The picker on the part's real edges (DF1122, RE5), against the real solid: where each loop is
// drawn, single runs of a divided rim, edges an operation lists but the part does not have, edges
// no chamfer takes with their reasons, and that whatever can be picked is bevelled by the core.
// Stock 100 × 60 × 20. Doc: docs/conventions/ui.md#pick-edges-eb3
import { describe, expect, it } from 'vitest'
import { designSetup, testStock, type DesignSetup } from '../../../../core/design/design.fixture'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import { partGeometryInput } from '../../../../core/design/load'
import { nodeRegion2d } from '../../../../core/geometry/2d/testing/node-wasm'
import { evaluatePart } from '../../../../core/geometry/evaluate'
import { loadManifold } from '../../../../core/geometry/manifold'
import { partAtStep } from '../../test/step-edges'
import { edgeStep, laterEdgeStep } from './design-step'
import { edgeCandidates } from './edge-break-view'
import {
  faceTargets,
  offeredEdge,
  pickCandidates,
  selectCandidates,
  toggleArgs,
  type PickCandidate,
} from './edge-pick'
import { designPart } from './model'

const region2d = nodeRegion2d()
const kernel = loadManifold()

type Args = Record<string, unknown>
const rect = (x: number, y: number, length: number, width: number) => ({
  kind: 'rectangle',
  center: [`${x}`, `${y}`],
  length: `${length}`,
  width: `${width}`,
})
const pocket = (depth: number, shape: object, more: object = {}): [string, Args] => [
  'pocket.add',
  { depth: `${depth}`, shape, ...more },
]
const EMPTY: [string, Args] = ['edgeBreak.add', { targets: [] }]

async function setup(...features: [string, Args][]): Promise<DesignSetup> {
  const s = await designSetup({ stock: testStock('20'), services: { region2d } })
  for (const [name, args] of features) await s.run(`design.${name}`, { partId: s.partId, ...args })
  return s
}

const part = (s: DesignSetup) => designPart(s.d.doc)!
const breakOf = (s: DesignSetup): FeatureDTO =>
  part(s).dto.features!.findLast((f) => f.kind === 'edgeBreak')!

/** What Pick edges offers for the last edge break. */
async function offered(s: DesignSetup): Promise<PickCandidate[]> {
  const ids = edgeStep(part(s), breakOf(s).id).operationIds
  const { edges } = await partAtStep(s.d.doc, s.partId, ids, region2d)
  const end = laterEdgeStep(part(s), breakOf(s).id)
  const later =
    end === undefined
      ? undefined
      : (await partAtStep(s.d.doc, s.partId, end.operationIds, region2d)).edges
  return pickCandidates(part(s), breakOf(s), region2d, edges, later)
}
const named = (list: readonly PickCandidate[], label: string) => {
  const found = list.find((c) => c.label === label)
  expect(found, `${label} in ${list.map((c) => c.label).join(' | ')}`).toBeDefined()
  return found!
}
/** The heights a candidate is drawn at (part frame, the drawing's lift taken off). */
const heights = (c: PickCandidate) => {
  const lift = c.label.includes('bottom') ? -0.05 : 0.05
  const z = [c, ...(c.more ?? [])].flatMap((l) => l.points.map((p) => p[2] - lift))
  return [...new Set(z.map((x) => Math.round(x * 100) / 100 + 0))].sort((a, b) => a - b)
}
async function click(s: DesignSetup, label: string) {
  const c = named(await offered(s), label)
  expect(c.state).toMatch(/free|picked/)
  const feature = breakOf(s)
  await s.run('design.edgeBreak.update', {
    partId: s.partId,
    featureId: feature.id,
    ...toggleArgs(feature, c),
  })
  return breakOf(s)['targets'] as Args[]
}
const evaluate = async (s: DesignSetup) => {
  const input = partGeometryInput(s.d.doc, s.partId, region2d).expect('the input')
  const solids = (await kernel).expect('the kernel')
  return solids.withSolids((k) => evaluatePart(input, k, undefined, region2d)).expect('evaluates')
}

describe('the edges Pick edges offers (RE5)', () => {
  it('a rim lies at the height it has when the chamfer comes, not on its operation’s face', async () => {
    const s = await setup(['facing.add', { depth: '1' }], pocket(5, rect(50, 30, 40, 20)), EMPTY)
    expect(heights(named(await offered(s), 'Pocket 1 · rim'))).toEqual([-1])
  })

  it('a rim that a later cut divides: drawn in its stretches, each run with Alt', async () => {
    const s = await setup(pocket(5, rect(50, 30, 40, 20)), pocket(2, rect(50, 30, 10, 70)), EMPTY)
    const list = await offered(s)
    expect(heights(named(list, 'Pocket 1 · rim'))).toEqual([-2, 0])
    const runs = list.filter((c) => c.narrow === true && c.label.startsWith('Pocket 1 · rim'))
    expect(runs.map((c) => c.label).filter((l) => /part/.test(l))).toHaveLength(6)
    // one run is a target of its own, the others stay free
    const one = runs.find((c) => /part 1$/.test(c.label))!
    const targets = await click(s, one.label)
    expect(targets).toMatchObject([
      { edgeOf: 'pocket1', loops: [0], sideCount: 8, at: { face: expect.any(String) } },
    ])
    const after = await offered(s)
    expect(named(after, one.label).state).toBe('picked')
    expect(named(after, 'Pocket 1 · rim').state).toBe('free')
    expect((await evaluate(s)).breaks).toMatchObject([{ operation: 'edgeBreak1_edge1' }])
    expect((await evaluate(s)).breaks[0]!.runs).toHaveLength(1)
    // the other runs of the side make it whole, the rim replaces it, a run leaves the rest
    const side = one.label.replace(/ part 1$/, '')
    for (const k of [2, 3]) await click(s, `${side} part ${k}`)
    expect(breakOf(s)['targets']).toMatchObject([{ sides: [expect.any(Number)] }])
    expect(breakOf(s)['targets']).not.toMatchObject([{ at: expect.anything() }])
    expect(await click(s, 'Pocket 1 · rim')).toMatchObject([{ edgeOf: 'pocket1' }])
    const less = await click(s, one.label)
    expect(less.filter((x) => x['at'] !== undefined)).toHaveLength(2)
    expect((await evaluate(s)).breaks.flatMap((b) => b.runs ?? [])).toHaveLength(11)
  })

  it('an edge the part does not have at that place is not offered', async () => {
    const s = await setup(
      pocket(5, rect(50, 30, 10, 10)),
      // takes the first pocket away whole
      pocket(6, rect(50, 30, 40, 30)),
      EMPTY,
    )
    const labels = (await offered(s)).map((c) => c.label)
    expect(labels).toContain('Pocket 2 · rim')
    expect(labels.filter((l) => l.startsWith('Pocket 1'))).toEqual([])
  })

  it('the exit of a through pocket into a pocket from the other side, at that floor', async () => {
    const s = await setup(
      pocket(5, rect(50, 30, 40, 30), { on: 'stock.bottom' }),
      ['pocket.add', { shape: rect(50, 30, 10, 10), depth: '20', through: true }],
      EMPTY,
    )
    expect(heights(named(await offered(s), 'Pocket 2 · rim · bottom'))).toEqual([-15])
    expect(await click(s, 'Pocket 2 · rim · bottom')).toEqual([
      expect.objectContaining({ edgeOf: 'pocket2' }),
    ])
    const { breaks, warnings } = await evaluate(s)
    expect(breaks[0]!.runs!.reduce((n, r) => n + r.length, 0)).toBeCloseTo(34.85, 2)
    expect(warnings).toEqual([])
  })

  it('a rim on a slope climbs with it; the sides too steep for the V-bit say so', async () => {
    const slope = async (angle: number) => {
      const s = await setup(
        ['plane.set', { hinge: 'uMin', angle: `${angle}°` }],
        pocket(0, rect(15, 30, 30.2, 70), { slope: 'plane1' }),
        pocket(19, rect(12, 30, 8, 20)),
        EMPTY,
      )
      return offered(s)
    }
    const gentle = named(await slope(20), 'Pocket 2 · rim')
    expect(gentle.state).toBe('free')
    expect(heights(gentle).length).toBeGreaterThan(1)
    const steep = (await slope(45)).filter((c) => c.state === 'dimmed').map((c) => c.label)
    expect(steep).toContain('Pocket 2 · rim · side 1 · 45° · V-bit up to 81°')
  })

  it('names why an edge takes no chamfer: a groove’s far edge, ridge, a facing’s wall', async () => {
    const s = await setup(
      ['profile.add', { side: 'on', slotWidth: '4', depth: '12', shape: rect(20, 30, 14, 14) }],
      pocket(12, rect(20, 30, 30, 30), { on: 'stock.bottom' }),
      ['facing.add', { depth: '1', region: { shape: rect(80, 30, 20, 20) } }],
      EMPTY,
    )
    const dimmed = (await offered(s)).filter((c) => c.state === 'dimmed').map((c) => c.label)
    expect(dimmed).toContain('Profile 1 · far edge · near side only')
    expect(dimmed).toContain('Facing 1 · no chamfer here')
  })

  it('the far edge of a blind cut that opens into one from below (DF1271)', async () => {
    const s = await setup(
      pocket(9, rect(50, 30, 60, 40), { on: 'stock.bottom' }),
      pocket(14, rect(40, 30, 16, 12)),
      ['drilling.add', { center: ['65', '26'], diameter: '8', bottom: 'flat', depth: '14' }],
      pocket(4, rect(90, 30, 8, 12)),
      EMPTY,
    )
    const far = 'Pocket 2 · rim · bottom'
    const list = await offered(s)
    expect(heights(named(list, far))).toEqual([-11])
    expect(list.map((c) => c.label)).not.toContain('Pocket 3 · rim · bottom')
    // the target names its face, also on an edge break of that face
    expect(await click(s, far)).toEqual([{ n: 1, edgeOf: 'pocket2', on: 'stock.bottom' }])
    expect(breakOf(s).on).toBe('stock.bottom')
    expect(named(await offered(s), far).state).toBe('picked')
    // Add edge offers the drilling's as Pick edges does
    const after = await offered(s)
    const drill = after.find((c) => c.edgeOf === 'drill1' && c.face === 'stock.bottom')!
    const options = edgeCandidates(part(s).dto, breakOf(s), 'mm', (edgeOf, face) =>
      offeredEdge(after, edgeOf, face),
    )
    const option = options.find((o) => o.value === 'drill1')!
    expect(option).toMatchObject({ label: drill.label, on: 'stock.bottom' })
    expect(options.map((o) => o.value)).not.toContain('pocket3')
    await click(s, drill.label)
    const { breaks, warnings } = await evaluate(s)
    expect(breaks.map((b) => b.runs?.length)).toEqual([expect.any(Number), expect.any(Number)])
    expect(warnings.filter((w) => w.code.startsWith('dfm.edgeBreak'))).toEqual([])
    // out again
    expect(await click(s, far)).toMatchObject([{ edgeOf: 'drill1' }])
  })

  it('the far edge of a Clones copy, mirrored too, is picked with its source’s (DF1274)', async () => {
    for (const row of [
      { kind: 'mirror', flip: 'u', at: '50' },
      { kind: 'offset', count: 1, du: '40', dv: '0' },
    ]) {
      const s = await setup(
        pocket(9, rect(50, 30, 90, 50), { on: 'stock.bottom' }),
        pocket(14, rect(25, 22, 16, 10)),
        ['clones.add', { source: { operationIds: ['pocket2'] }, rows: [row] }],
        EMPTY,
      )
      const copy = (await offered(s)).find(
        (c) => c.edgeOf === 'clones1_2_pocket2' && c.face === 'stock.bottom' && c.narrow !== true,
      )!
      expect(heights(copy)).toEqual([-11])
      expect(await click(s, copy.label)).toEqual([{ n: 1, edgeOf: 'pocket2', on: 'stock.bottom' }])
      const far = (await offered(s)).filter(
        (c) => c.face === 'stock.bottom' && c.edgeOf.endsWith('pocket2') && c.narrow !== true,
      )
      expect(far.map((c) => c.state)).toEqual(['picked', 'picked'])
      const { breaks, warnings } = await evaluate(s)
      expect(breaks.map((b) => b.runs?.map((r) => r.points[0]![2]))).toEqual(
        breaks.map(() => Array.from({ length: 8 }, () => expect.closeTo(-9, 2))),
      )
      expect(breaks).toHaveLength(2)
      expect(warnings.filter((w) => w.code.startsWith('dfm.edgeBreak'))).toEqual([])
      expect(await click(s, copy.label)).toEqual([])
    }
  })

  it('a fillet takes a far edge too, but no drilling’s', async () => {
    const s = await setup(
      pocket(9, rect(50, 30, 90, 50), { on: 'stock.bottom' }),
      pocket(14, rect(25, 22, 16, 10)),
      ['drilling.add', { center: ['70', '30'], diameter: '8', bottom: 'flat', depth: '14' }],
      ['edgeBreak.add', { targets: [], form: 'fillet', radius: '1' }],
    )
    expect(named(await offered(s), 'Drilling 1 · Ø 8 mm · bottom · chamfer only').state).toBe(
      'dimmed',
    )
    expect(await click(s, 'Pocket 2 · rim · bottom')).toEqual([
      { n: 1, edgeOf: 'pocket2', on: 'stock.bottom' },
    ])
    const { breaks, warnings } = await evaluate(s)
    expect(breaks.map((b) => b.runs?.length)).toEqual([8])
    expect(warnings.filter((w) => w.code.startsWith('dfm.edgeBreak'))).toEqual([])
  })

  it('a drill point that breaks through: its edge has no wall, dimmed; the full hole’s is offered (DF1275)', async () => {
    const at = async (depth: string) => {
      const s = await setup(
        pocket(9, rect(50, 30, 90, 50), { on: 'stock.bottom' }),
        ['drilling.add', { center: ['70', '30'], diameter: '8', bottom: 'drillPoint', depth }],
        EMPTY,
      )
      return { s, list: (await offered(s)).filter((c) => c.edgeOf === 'drill1') }
    }
    const exit = 'Drilling 1 · Ø 8 mm · bottom'
    // the point ends 2.4 below the full diameter: 0.9 below the floor at 11
    const { list } = await at('9.5')
    expect(list.map((c) => [c.label, c.state])).toEqual([
      ['Drilling 1 · Ø 8 mm', 'free'],
      ['Drilling 1 · Pocket 1 · no wall for a V-bit', 'dimmed'],
    ])
    // drawn on that floor (0.05 off it, as every edge)
    expect(new Set(list[1]!.points.map((p) => p[2].toFixed(2)))).toEqual(new Set(['-11.05']))
    // the same through the stock's own bottom
    const through = await setup(
      [
        'drilling.add',
        { center: ['70', '30'], diameter: '8', bottom: 'drillPoint', depth: '18.5' },
      ],
      EMPTY,
    )
    expect(named(await offered(through), 'Drilling 1 · Stock · no wall for a V-bit').state).toBe(
      'dimmed',
    )
    // short of the floor: no edge; the full diameter through it: the exit edge
    expect((await at('8')).list.map((c) => c.label)).toEqual(['Drilling 1 · Ø 8 mm'])
    const whole = await at('12')
    expect(whole.list.map((c) => [c.label, c.state])).toEqual([
      ['Drilling 1 · Ø 8 mm', 'free'],
      [exit, 'free'],
    ])
    await click(whole.s, exit)
    const { breaks, warnings } = await evaluate(whole.s)
    expect(breaks).toHaveLength(1)
    expect(warnings.filter((w) => w.code.startsWith('dfm.edgeBreak'))).toEqual([])
  })

  it('chamfers in a row share one state: the first one’s edge is there, taken', async () => {
    const s = await setup(
      pocket(5, rect(25, 30, 20, 20)),
      pocket(5, rect(70, 30, 20, 20)),
      ['edgeBreak.add', { targets: [{ edgeOf: 'pocket1' }] }],
      EMPTY,
    )
    const list = await offered(s)
    expect(named(list, 'Pocket 1 · rim · Chamfer 1').state).toBe('taken')
    expect(named(list, 'Pocket 2 · rim').state).toBe('free')
  })

  it('an earlier chamfer’s edge is gone from the solid: drawn where that has it', async () => {
    const s = await setup(
      pocket(5, rect(25, 30, 20, 20)),
      ['edgeBreak.add', { targets: [{ edgeOf: 'pocket1' }] }],
      pocket(5, rect(70, 30, 20, 20)),
      EMPTY,
    )
    const taken = named(await offered(s), 'Pocket 1 · rim · Chamfer 1')
    expect(taken.state).toBe('taken')
    expect(heights(taken)).toEqual([0])
  })
})

// each pick evaluates the part: ≈ 9 s alone
describe('Add edge and Chamfer all edges offer what Pick edges does (DF1272)', () => {
  const PARTS: Record<string, [string, Args][]> = {
    'a pocket taken away whole, a round one, a drilling': [
      pocket(5, rect(20, 30, 10, 10)),
      pocket(6, rect(20, 30, 20, 30)),
      pocket(3, { kind: 'circle', center: ['60', '30'], diameter: '12' }),
      ['drilling.add', { center: ['85', '20'], diameter: '6' }],
    ],
    'copies, a facing': [
      ['facing.add', { depth: '1' }],
      pocket(4, rect(20, 30, 16, 12)),
      [
        'clones.add',
        {
          source: { operationIds: ['pocket1'] },
          rows: [{ kind: 'offset', count: 2, du: '30', dv: '0' }],
        },
      ],
    ],
    'the outline in the offcut': [
      [
        'profile.add',
        { side: 'outside', slotWidth: '6', shape: rect(50, 30, 88, 48), tabs: { count: '0' } },
      ],
      pocket(4, rect(50, 30, 16, 12)),
    ],
  }
  it.each(Object.entries(PARTS))('%s', async (_, features) => {
    const s = await setup(...features, EMPTY)
    const list = await offered(s)
    const { edges } = await partAtStep(s.d.doc, s.partId, edgeStep(part(s)).operationIds, region2d)
    const options = edgeCandidates(part(s).dto, breakOf(s), 'mm', (edgeOf, face) =>
      offeredEdge(list, edgeOf, face),
    )
    const free = list.filter((c) => c.state === 'free' && c.narrow !== true)
    const isCopy = (id: string) => id.startsWith('clones1_')
    expect(options.length).toBeGreaterThan(0)
    for (const face of ['stock.top', 'stock.bottom', 'facing1.floor']) {
      const picks = [
        ...new Set(
          free.filter((c) => c.face === face && c.stockCorner === undefined).map((c) => c.edgeOf),
        ),
      ]
      const all = faceTargets(part(s), face, edges).map((x) => x.edgeOf)
      expect([...all].sort(), face).toEqual(picks.filter((id) => !isCopy(id)).sort())
    }
    // in the list: exactly the operations Pick edges has an edge of
    const listed = options.filter((o) => o.disabled !== true && !o.value.startsWith('*'))
    for (const o of listed) expect(free.map((c) => c.edgeOf)).toContain(o.value)
  })

  it('an edge too steep for the V-bit is listed with the picker’s reason, not added', async () => {
    const s = await setup(
      ['plane.set', { hinge: 'vMin', angle: '45°' }],
      pocket(0, rect(50, 10, 110, 20.2), { slope: 'plane1' }),
      pocket(18, rect(50, 3, 10, 20)),
      pocket(19, rect(50, 17, 30, 12)),
      EMPTY,
    )
    const list = await offered(s)
    const options = edgeCandidates(part(s).dto, breakOf(s), 'mm', (edgeOf, face) =>
      offeredEdge(list, edgeOf, face),
    )
    const steep = options.find((o) => o.value === 'pocket2')
    expect(steep).toMatchObject({ disabled: true, label: expect.stringContaining('V-bit') })
  })
})

describe('what can be picked is bevelled', { tags: ['heavy'] }, () => {
  /** A part with the cases of DF1122: a step, a slope, a crossing pocket, exits, an outline. */
  const CASES: [string, [string, Args][]][] = [
    [
      'a faced block, crossing pockets, an exit from below, an outline over a step',
      [
        ['facing.add', { depth: '0.4' }],
        pocket(3, rect(20, 30, 30, 30)),
        pocket(8, rect(30, 30, 30, 10)),
        pocket(6, rect(65, 30, 14, 14), { on: 'stock.bottom' }),
        ['pocket.add', { shape: rect(65, 30, 6, 6), depth: '20', through: true }],
        ['drilling.add', { center: ['80', '45'], diameter: '5' }],
        ['profile.add', { shape: rect(50, 30, 80, 50), side: 'outside' }],
      ],
    ],
    [
      'a gentle slope with a pocket and a hole',
      [
        ['plane.set', { hinge: 'uMin', angle: '10°' }],
        pocket(0, rect(15, 30, 30.2, 70), { slope: 'plane1' }),
        pocket(19, rect(15, 15, 10, 10)),
      ],
    ],
  ]
  it.each(CASES)(
    '%s',
    async (_name, features) => {
      const s = await setup(...features, EMPTY)
      const free = (await offered(s)).filter((c) => c.state === 'free')
      expect(free.length).toBeGreaterThan(4)
      const wrong: unknown[] = []
      for (const c of free) {
        if (c.stockCorner !== undefined) continue
        const feature = breakOf(s)
        const ids = { partId: s.partId, featureId: feature.id }
        await s.run('design.edgeBreak.update', { ...ids, ...toggleArgs(feature, c) })
        const { breaks, warnings } = await evaluate(s)
        const edges = warnings.filter((w) => w.code.startsWith('dfm.edgeBreak'))
        if (breaks.some((b) => b.bevel === 'none' || b.uncut !== undefined) || edges.length > 0)
          wrong.push([c.label, breaks.map(({ runs: _r, ...b }) => b), edges.map((w) => w.message)])
        await s.run('design.edgeBreak.update', { ...ids, targets: [] })
      }
      expect(wrong).toEqual([])
    },
    60_000,
  )
})

describe('Select edges (RE5)', () => {
  it('offers the edges of the finished part, a new chamfer’s place', async () => {
    const s = await setup(pocket(5, rect(50, 30, 40, 20)), ['facing.add', { depth: '1' }])
    const { operationIds } = edgeStep(part(s))
    const { edges } = await partAtStep(s.d.doc, s.partId, operationIds, region2d)
    const list = selectCandidates(part(s), [], region2d, edges)
    expect(heights(named(list, 'Pocket 1 · rim'))).toEqual([-1])
  })
})

describe('edges of operations after the edge break (UXD-07)', () => {
  const outline = (more: object = {}): [string, Args] => [
    'profile.add',
    { shape: rect(50, 30, 80, 40), side: 'outside', tabs: { count: '0' }, ...more },
  ]
  const order = (s: DesignSetup) => part(s).dto.operations.map((o) => o.id)
  const RIM: [string, Args] = ['edgeBreak.add', { targets: [{ edgeOf: 'pocket1' }] }]

  it('the outline below it is offered, and a click moves the edge break after it', async () => {
    const s = await setup(pocket(5, rect(50, 30, 20, 20)), RIM, outline())
    expect(order(s)).toEqual(['pocket1', 'edgeBreak1_edge1', 'profile1'])
    const list = await offered(s)
    const c = list.find((x) => x.label.startsWith('Profile 1 · outline') && x.narrow !== true)!
    expect(c.label).toBe(`Profile 1 · outline · moves ${breakOf(s).name} below`)
    expect(c.state).toBe('free')
    expect(heights(c)).toEqual([0])
    expect(named(list, 'Pocket 1 · rim').state).toBe('picked')
    await click(s, c.label)
    expect(order(s)).toEqual(['pocket1', 'profile1', 'edgeBreak1_edge1', 'edgeBreak1_edge2'])
    expect((await evaluate(s)).breaks.map((b) => b.operation)).toEqual([
      'edgeBreak1_edge1',
      'edgeBreak1_edge2',
    ])
    // now one of its own edges, in its place
    expect(named(await offered(s), 'Profile 1 · outline').state).toBe('picked')
    // one step back restores both
    await s.run('history.undo', {})
    expect(order(s)).toEqual(['pocket1', 'edgeBreak1_edge1', 'profile1'])
    expect(breakOf(s)['targets']).toHaveLength(1)
  })

  it('Add edge lists it alike', async () => {
    const s = await setup(pocket(5, rect(50, 30, 20, 20)), RIM, outline())
    const list = await offered(s)
    const options = edgeCandidates(part(s).dto, breakOf(s), 'mm', (edgeOf, face) =>
      offeredEdge(list, edgeOf, face),
    )
    expect(options.find((o) => o.value === 'profile1')).toEqual({
      value: 'profile1',
      label: `Profile 1 · outline · moves ${breakOf(s).name} below`,
      top: true,
    })
  })

  it('a later edge the finished part does not have, or one that is broken, is not offered', async () => {
    const s = await setup(
      pocket(5, rect(50, 30, 20, 20)),
      RIM,
      pocket(3, rect(20, 30, 5, 5)),
      pocket(4, rect(20, 30, 15, 15)),
      outline(),
      ['edgeBreak.add', { targets: [{ edgeOf: 'profile1' }] }],
    )
    const first = part(s).dto.features!.find((f) => f.kind === 'edgeBreak')!
    const { edges } = await partAtStep(
      s.d.doc,
      s.partId,
      edgeStep(part(s), first.id).operationIds,
      region2d,
    )
    const end = await partAtStep(
      s.d.doc,
      s.partId,
      laterEdgeStep(part(s), first.id)!.operationIds,
      region2d,
    )
    const list = pickCandidates(part(s), first, region2d, edges, end.edges)
    expect(list.filter((c) => c.edgeOf === 'pocket2')).toEqual([])
    expect(list.find((c) => c.edgeOf === 'pocket3')?.state).toBe('free')
    expect(list.find((c) => c.edgeOf === 'profile1')).toMatchObject({ state: 'taken' })
  })

  it('in the source of a Clones: dimmed, with the reason', async () => {
    const s = await setup(pocket(5, rect(30, 30, 10, 10)), RIM)
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1'], featureIds: ['edgeBreak1'] },
      rows: [{ kind: 'offset', count: 2, du: '20', dv: '0' }],
    })
    await s.run('design.profile.add', { partId: s.partId, ...outline()[1] })
    const c = (await offered(s)).find((x) => x.edgeOf === 'profile1' && x.narrow !== true)!
    expect(c).toMatchObject({
      state: 'dimmed',
      label: 'Profile 1 · outline · Chamfer 1 is in Pocket 1 + Chamfer 1 clones',
    })
  })

  it('nothing later: no second request', async () => {
    const s = await setup(pocket(5, rect(50, 30, 20, 20)), outline(), RIM)
    expect(laterEdgeStep(part(s), breakOf(s).id)).toBeUndefined()
  })
})

// @module-tag heavy
// DF1299: a chamfer on one side of a groove is cut along the part's real edges where its edge is not
// level at its face or a wall is in the way. What the moves leave is measured against the evaluated
// part (`overPart`) and walls written by hand; programs are replayed on a stock (no gouge, no rapid
// in material), also with the through Line's slot still solid, and widened after a run.
// Spec: docs/modes/edge-chamfers.md#grooves-along-their-edges
import { describe, expect, it } from 'vitest'
import { programCuts, stockOracle } from '../toolpath/testing/stock-oracle'
import { chamferMill as cone } from '../toolpath/testing/fixtures'
import { pocket as pocketFeature, rect as box } from '../design/edge-break.fixture'
import { markOf, mill, moves, run as change, toolpathOf, vbitOnly } from './chamfer-recut.fixture'
import {
  cut,
  intoWalls,
  overPart,
  rect,
  segment,
  vbit,
  wall,
  type Run,
} from './chamfer-walls.fixture'
import { CHAMFER, planOf, type Features } from './left-out.fixture'

const EDGE = CHAMFER
type At = readonly [string, string]
const line = (start: At, end: At, depth = '6', more: object = {}): [string, object] => [
  'line',
  { paths: [{ segment: { start, end } }], depth, ...more },
]
const bevel = (edgeSide: string, width = '1', edgeOf = 'line1'): [string, object] => [
  'edgeBreak',
  { width, targets: [{ edgeOf, edgeSide }] },
]
/** The right 40 mm of the top `depth` lower: a step at x = 60. */
const step = (depth: string): [string, object] => [
  'facing',
  { depth, region: { band: { edge: 'right', width: '40' } } },
]
const slope = (deg: number, hinge = 'uMin'): Features => [
  ['plane.set', { hinge, angle: `${deg}°` }],
  ['facing', { depth: '1', slope: 'plane1' }],
  // a flat floor to touch off on
  pocketFeature(16, box(90, 10, 16, 16, 3), { on: 'stock.top' }),
]
const build =
  (features: Features) =>
  async (run: Run, partId: string): Promise<void> => {
    for (const [kind, args] of features)
      await run(kind.includes('.') ? `design.${kind}` : `design.${kind}.add`, { partId, ...args })
  }

const SIDES = ['left', 'right'] as const

describe('a groove whose edge is not level (DF1299)', () => {
  it.each(SIDES)('over a step, %s side: both levels, sharp only beside it', async (s) => {
    for (const d of ['4', '12']) {
      const r = await cut(
        EDGE,
        vbit(d),
        build([step('2'), line(['10', '30'], ['90', '30'], '6', { on: 'stock.top' }), bevel(s)]),
      )
      expect(r.errors).toEqual([])
      expect(r.sharp, `Ø${d}`).toBeGreaterThan(0.1)
      expect(r.sharp, `Ø${d}`).toBeLessThan(Number(d))
      const o = overPart(r, EDGE, 1, Number(d) + 1)
      expect(o.below, `Ø${d}`).toBeLessThan(0.03)
      expect(o.left, `Ø${d}`).toBeLessThan(0.03)
      const beside = [
        ...wall(segment([60, 1], [60, 25]), -2, -0.03),
        ...wall(segment([60, 35], [60, 59]), -2, -0.03),
      ]
      expect(intoWalls(r.toolpath!, r.mill, beside), `Ø${d}`).toBeLessThanOrEqual(0.03)
    }
  })

  it.each([
    ['climbing along it', slope(8), SIDES[0]],
    ['climbing along it', slope(8), SIDES[1]],
    ['falling across it', slope(8, 'vMin'), SIDES[0]],
    ['falling across it', slope(8, 'vMin'), SIDES[1]],
  ] as const)('on a slope %s: the whole edge, %#', async (_n, base, s) => {
    const r = await cut(
      EDGE,
      vbit('8'),
      build([...base, line(['10', '30'], ['75', '30'], '19', { on: 'stock.top' }), bevel(s)]),
    )
    expect(r.errors).toEqual([])
    expect(r.sharp).toBeLessThan(1)
    const o = overPart(r, EDGE, 1, 5)
    expect(o.below).toBeLessThan(0.03)
    expect(o.left).toBeLessThan(0.04)
  })

  it('lowered all along by a cut from a side face', async () => {
    const r = await cut(
      EDGE,
      vbit('4'),
      build([
        line(['10', '30'], ['90', '30'], '5'),
        ['pocket', { on: 'stock.side[2]', depth: '45', shape: rect([50, 20], '120', '4') }],
        bevel('left', '0.5'),
      ]),
    )
    expect(r.errors).toEqual([])
    const o = overPart(r, EDGE, 0.5, 4)
    expect(o.below).toBeLessThan(0.03)
    expect(o.left).toBeLessThan(0.03)
  })

  it('an arc, and a closed groove inside and outside, over a step', async () => {
    const arc: [string, object] = [
      'line',
      {
        paths: [{ arc: { start: ['40', '20'], through: ['60', '35'], end: ['80', '20'] } }],
        depth: '5',
      },
    ]
    const loop: [string, object] = [
      'profile',
      {
        side: 'on',
        depth: '5',
        slotWidth: '6',
        on: 'stock.top',
        shape: rect([60, 30], '40', '30', { cornerRadius: '5' }),
      },
    ]
    for (const [groove, of] of [
      [loop, 'profile1'],
      [arc, 'line1'],
    ] as const)
      for (const s of SIDES) {
        const r = await cut(
          EDGE,
          vbit('6'),
          build([step('1.5'), [groove[0], { ...groove[1], on: 'stock.top' }], bevel(s, '0.8', of)]),
        )
        expect(r.errors, `${of} ${s}`).toEqual([])
        expect(r.sharp, `${of} ${s}`).toBeLessThan(10)
        const o = overPart(r, EDGE, 0.8, 7)
        expect(o.below, `${of} ${s}`).toBeLessThan(0.03)
        expect(o.left, `${of} ${s}`).toBeLessThan(0.03)
      }
  })
})

it('beside a wall only the stretch at the wall stays sharp', async () => {
  const r = await cut(
    EDGE,
    vbit('12'),
    build([
      ['pocket', { depth: '4', shape: rect([50, 30], '80', '30', { cornerRadius: '3' }) }],
      line(['15', '41'], ['60', '30'], '4', { on: 'pocket1.floor' }),
      bevel('left', '0.6'),
    ]),
  )
  expect(r.errors).toEqual([])
  expect(r.sharp).toBeGreaterThan(1)
  expect(r.sharp).toBeLessThan(25)
  expect(overPart(r, EDGE, 0.6).below).toBeLessThan(0.03)
  expect(
    intoWalls(r.toolpath!, r.mill, wall(segment([14, 45], [86, 45]), -4, 0)),
  ).toBeLessThanOrEqual(0.03)
})

it.each([EDGE, `${EDGE}_clones1n2`])(
  'copies of a groove follow their own edges: %s',
  async (op) => {
    const r = await cut(
      op,
      vbit('6'),
      build([
        step('2'),
        line(['20', '18'], ['80', '18'], '6', { on: 'stock.top' }),
        // the copy crosses the step's own pocket, 1 mm deeper
        pocketFeature(3, box(40, 42, 16, 16, 3), { on: 'stock.top' }),
        [
          'clones',
          {
            source: { operationIds: ['line1'] },
            rows: [{ kind: 'offset', count: 1, du: '0', dv: '24' }],
          },
        ],
        bevel('left', '0.8'),
      ]),
    )
    expect(r.errors).toEqual([])
    expect(r.sharp).toBeGreaterThan(0.1)
    // both copies are one plan operation: beside the step twice, and at the pocket
    expect(r.toolpath!.sharp).toHaveLength(2)
    expect(r.sharp).toBeLessThan(14)
    const o = overPart(r, op, 0.8, 7)
    expect(o.below).toBeLessThan(0.03)
    expect(o.left).toBeLessThan(0.03)
  },
)

// a copy turned over in u or v has its bevel on the mirrored side (`edgeSide` flips)
it.each([
  ['v', '30', 'n1'],
  ['v', '30', 'n2'],
  ['u', '50', 'n2'],
] as const)(
  'a groove mirrored in %s at %s follows its own edges on the mirrored side: %s',
  async (flip, at, copy) => {
    const op = copy === 'n1' ? EDGE : `${EDGE}_clones1${copy}`
    const r = await cut(
      op,
      vbit('6'),
      build([
        step('2'),
        // in u the copy lies beside its original, over the step too
        flip === 'v'
          ? line(['20', '18'], ['80', '18'], '6', { on: 'stock.top' })
          : line(['20', '12'], ['75', '24'], '6', { on: 'stock.top' }),
        ['clones', { source: { operationIds: ['line1'] }, rows: [{ kind: 'mirror', flip, at }] }],
        bevel('left', '0.8'),
      ]),
    )
    expect(r.errors).toEqual([])
    expect(r.sharp).toBeGreaterThan(0.1)
    expect(r.sharp).toBeLessThan(14)
    const o = overPart(r, op, 0.8, 7)
    expect(o.below).toBeLessThan(0.03)
    expect(o.left).toBeLessThan(0.03)
  },
)

const TOOLS = {
  ...Object.fromEntries(['4', '8', '12'].map((d) => [`V-bit ${d}`, cone(Number(d), 90, 0)])),
}
const replay = (before: string, after: string, reference: string) => {
  const cuts = (text: string) => programCuts(text, TOOLS)
  return stockOracle(cuts(before), cuts(after), cuts(reference), {
    size: { length: 100, width: 60 },
    cell: 0.1,
    tolerance: 0.03,
    airTools: (t) => t.type === 'chamferMill',
  })
}
const blind = line(['10', '30'], ['90', '30'], '6', { on: 'stock.top' })
const through = line(['0', '30'], ['100', '30'], 'through', { on: 'stock.top' })
type Planned = Awaited<ReturnType<typeof planned>>
const operations = (p: Planned) => p.d.doc.plans[p.planId]!.setups.flatMap((x) => x.operations)
const operationOf = (p: Planned, id: string) =>
  operations(p).find((o) => o.designOperationIds.includes(id))!
const planned = async (features: Features, d = '4') => {
  const p = await planOf(features, { mill: false, tools: [mill(d)] })
  await vbitOnly(p)
  return p
}
const cuts = (tp: Awaited<ReturnType<typeof toolpathOf>>) =>
  moves(tp).flatMap((m) => (m.kind === 'line' && m.role === 'cut' ? [m.to] : []))

describe('programs of grooves along their edges (DF1299)', () => {
  it.each(SIDES)(
    'a through Line over a step, cut after its chamfer, %s side',
    async (s) => {
      const p = await planned([step('2'), through, bevel(s, '0.8')])
      // the step first, though it shares the Line's cutter: else the V-bit goes through its material
      expect(operations(p).map((o) => o.designOperationIds[0])).toEqual([
        'facing1',
        CHAMFER,
        'line1',
      ])
      const tp = await toolpathOf(p)
      expect(tp.sharp?.[0]?.length).toBeLessThan(4)
      const { text } = await p.program()
      expect(replay('', text, text).rapidsInMaterial).toBe(0)
      // no plunge below the face: in from outside at an open end, else down a ramp
      for (const m of moves(tp))
        if (m.kind === 'line' && m.role === 'plunge') {
          const face = m.to[0] > 60 ? -2 : 0
          const outside = m.to[0] > 101 || m.to[0] < -1
          expect(outside || m.to[2] > face - 0.01, JSON.stringify(m.to)).toBe(true)
        }
      const xs = moves(tp).flatMap((m) => (m.kind === 'line' ? [m.to[0]] : []))
      expect(Math.min(...xs)).toBeLessThan(-1)
      expect(Math.max(...xs)).toBeGreaterThan(101)
    },
    120_000,
  )

  // the replay above has no part to compare with: here the moves are measured against it
  it.each(SIDES)('a through Line over a step and a pocket, %s side: no gouge', async (s) => {
    const r = await cut(
      EDGE,
      vbit('8'),
      build([
        step('2'),
        through,
        // a pocket 1 mm deep over the Line
        ['pocket', { depth: '1', shape: rect([25, 30], '20', '20', { cornerRadius: '3' }) }],
        bevel(s, '0.8'),
      ]),
    )
    expect(r.errors).toEqual([])
    expect(r.toolpath!.passes.length).toBeGreaterThan(0)
    expect(overPart(r, EDGE, 0.8).below).toBeLessThan(0.03)
  })

  it('only the cuts that lower its edge come before the chamfer of a through Line', async () => {
    const first = async (more: Features) => {
      const p = await planned([...more, through, bevel('left', '0.8')])
      return operations(p).map((o) => o.designOperationIds[0])
    }
    const band = (edge: string, width: string): [string, object] => [
      'facing',
      { depth: '1', region: { band: { edge, width } } },
    ]
    // beside the Line: the chamfer first still saves a tool change
    expect((await first([band('front', '10')]))[0]).toBe(CHAMFER)
    expect((await first([pocketFeature(3, box(50, 10, 20, 12, 4))]))[0]).toBe(CHAMFER)
    // over it; the order does not know the face's size, so a band from the back counts as over it
    expect((await first([band('back', '10')]))[0]).toBe('facing1')
    expect((await first([band('front', '40')]))[0]).toBe('facing1')
    expect((await first([band('left', '10')]))[0]).toBe('facing1')
    expect((await first([pocketFeature(3, box(50, 24, 20, 20, 4))]))[0]).toBe('pocket1')
  }, 120_000)

  it('widened after a run: only the difference on what the run cut', async () => {
    const base: Features = [step('2'), blind]
    const p = await planned([...base, bevel('left', '1')], '8')
    const before = (await p.program(true)).text
    const { partId } = p
    await change(p, 'design.part.update', {
      partId,
      alreadyCut: ['edgeBreak1'],
      cutByRun: p.planId,
    })
    await change(p, 'design.edgeBreak.update', { partId, featureId: 'edgeBreak1', width: '2.4' })
    await change(p, 'project.apply', {})
    await vbitOnly(p)
    const levels = markOf(p)
      .cutEdges![CHAMFER]!.runs.flat()
      .map((q) => q[2])
    expect(new Set(levels)).toEqual(new Set([0, -2]))
    const full = await planned([...base, bevel('left', '2.4')], '8')
    const [after, reference] = [(await p.program()).text, (await full.program()).text]
    const o = replay(before, after, reference)
    expect(o.gouge).toBe(0)
    expect(o.left).toBe(0)
    expect(o.rapidsInMaterial).toBe(0)
    expect(o.air).toBeLessThanOrEqual(replay(before, reference, reference).air)
  }, 240_000)

  it('the groove is as wide as the plan’s tool on the Line, not the design’s', async () => {
    const p = await planned([step('2'), blind, bevel('left', '1')])
    const wallY = async () => Math.max(...cuts(await toolpathOf(p)).map((q) => q[1]))
    const before = await wallY()
    const { id } = (await change(p, 'library.tool.add', {
      values: {
        name: 'Flat 4',
        type: 'flatEndMill',
        diameter: '4',
        fluteLength: '20',
        overallLength: '50',
        fluteCount: '2',
        toolMaterial: 'carbide',
      },
    })) as { id: string }
    const planOperationId = operationOf(p, 'line1').id
    await p.run('plan.tool.assign', { planOperationId, toolLibraryItemId: id })
    // Ø6 → Ø4: the wall is 1 mm nearer the Line
    expect(before - (await wallY())).toBeCloseTo(1, 2)
    expect((await toolpathOf(p)).sharp?.[0]?.length).toBeLessThan(4)
  }, 120_000)
})

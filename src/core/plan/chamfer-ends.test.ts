// @module-tag heavy
// DF1330, DF1341, DF1329: where the bevel of a chamfer or fillet ends at a step, a wall or a rounded
// corner, the part, the toolpath and the finding agree. The moves are measured against the evaluated
// part, and the program is replayed on a stock and compared with it.
// Spec: docs/architecture/geometry.md#bevels-on-the-real-edges
import { describe, expect, it } from 'vitest'
import { flankLayer } from '../geometry/chamfer-recess'
import { Heightmap, samples, steps } from '../toolpath/testing/oracles'
import { replay, sweptStock } from '../toolpath/testing/stock-oracle'
import { around, CELL, checked, cuts, partTops, SIZE, type Place } from './bevel-program.fixture'
import { mill, vbitOnly } from './chamfer-recut.fixture'
import {
  ball,
  cut,
  intoWalls,
  overPart,
  rect,
  roundingMill,
  segment,
  vbit,
  wall,
  type Run,
} from './chamfer-walls.fixture'
import { CHAMFER, planOf, type Features } from './left-out.fixture'

const build =
  (features: Features) =>
  async (run: Run, partId: string): Promise<void> => {
    for (const [kind, args] of features) await run(`design.${kind}.add`, { partId, ...args })
  }
const outline = (cornerRadius: string): [string, object] => [
  'profile',
  {
    side: 'outside',
    slotWidth: '6.3',
    shape: rect([50, 30], '80', '40', { cornerRadius }),
    on: 'stock.top',
  },
]
const rim = (cornerRadius: string): [string, object] => [
  'pocket',
  { depth: '12', shape: rect([50, 30], '50', '30', { cornerRadius }), on: 'stock.top' },
]
/** A pocket `depth` deep over the middle 30 mm of the front side, `width` wide about `y`. */
const shallow = (y: number, width: string, depth = '1'): [string, object] => [
  'pocket',
  { depth, shape: rect([50, y], '30', width, { cornerRadius: '3' }), on: 'stock.top' },
]
const chamfer = (edgeOf: string, width = '0.8', more: object = {}): [string, object] => [
  'edgeBreak',
  { width, targets: [{ edgeOf, ...more }] },
]
const fillet = (edgeOf: string): [string, object] => [
  'edgeBreak',
  { form: 'fillet', radius: '1', targets: [{ edgeOf }] },
]
/**
 * The exported program of `features` run on a stock: its rapids in material, how deep it goes into
 * the evaluated part (mm, beside steep places the grid cannot tell), and the area (mm²) that `last`
 * makes lower than the program without it.
 */
async function replayed(features: Features, last: [string, object], diameter: string, own = false) {
  const o = { size: SIZE, cell: CELL, tolerance: 0.03 }
  const p = await planOf([...features, last], { tools: [mill(diameter)], mill: !own })
  const { text } = await p.program()
  const bare = await planOf(features, { tools: [mill(diameter)], mill: !own })
  const reference = sweptStock(cuts((await bare.program()).text), o)
  const stock = sweptStock([], o)
  const { rapidsInMaterial } = replay(stock, cuts(text), o)
  const { evaluation } = p.evaluations.planState!(p.d.doc, p.planId)
  const tops = partTops(evaluation!)
  let deepest = 0
  let area = 0
  for (let k = 0; k < tops.length; k++) {
    const top = tops[k]!
    const near = [k - 1, k + 1, k - stock.nx, k + stock.nx].map((n) => tops[n] ?? -Infinity)
    if (near.some((z) => !(Math.abs(z - top) < 0.3))) continue
    deepest = Math.max(deepest, top - stock.z[k]!)
    if (stock.z[k]! < reference.z[k]! - 0.03) area += CELL * CELL
  }
  const { passes } = p.d.doc.plans[p.planId]!.setups.reduce(
    (all, s) => ({ passes: [...all.passes, ...s.passes.map((x) => x.type)] }),
    { passes: [] as string[] },
  )
  return { rapidsInMaterial, deepest, area, breaks: evaluation!.breaks, passes, p }
}

/** How deep (mm) the shank of the V-bits stands in stock while the program feeds; no material check. */
function shankInStock(text: string): number {
  const cell = 0.2
  const stock = new Heightmap(SIZE.length, SIZE.width, cell)
  let deepest = 0
  for (const { tool, tp } of cuts(text))
    for (const step of steps(tp)) {
      if (step.move.kind === 'rapid') continue
      const r = tool.diameter / 2
      for (const q of samples(step, cell)) {
        if (tool.type === 'chamferMill')
          for (let j = Math.floor((q[1] - r) / cell); j <= (q[1] + r) / cell; j++)
            for (let i = Math.floor((q[0] - r) / cell); i <= (q[0] + r) / cell; i++) {
              if (i < 0 || j < 0 || i >= stock.nx || j >= stock.ny) continue
              const [x, y] = stock.center(i, j)
              if (Math.hypot(x - q[0], y - q[1]) > r - cell / 2) continue
              deepest = Math.max(deepest, stock.z[j * stock.nx + i]! - (q[2] + r))
            }
        stock.stamp(tool, q)
      }
    }
  return deepest
}

/**
 * The metal (mm²) each move of the V-bits takes at `x` between two places in Y, with its depth: the
 * cross-section of a pass along a straight side.
 */
function sections(text: string, x: number, [from, to]: readonly [number, number]) {
  const stock = sweptStock([], { size: SIZE, cell: CELL })
  const [i, j0, j1] = [x, from, to].map((v) => Math.round(v / CELL)) as [number, number, number]
  const column = () => {
    let sum = 0
    for (let j = j0; j < j1; j++) sum += stock.z[j * stock.nx + i]!
    return sum * CELL
  }
  const out: { readonly z: number; readonly area: number }[] = []
  for (const { tool, tp } of cuts(text))
    for (const step of steps(tp)) {
      if (step.move.kind === 'rapid') continue
      const before = column()
      for (const q of samples(step, CELL)) stock.stamp(tool, q)
      const area = before - column()
      if (tool.type === 'chamferMill' && area > 0.001) out.push({ z: step.move.to[2], area })
    }
  return out
}

describe('a pocket lowers the middle of a straight side (DF1330)', () => {
  it.each<[string, Features, number, object]>([
    ['an outline', [outline('4'), shallow(10, '16'), chamfer('profile1')], 0.8, vbit('4')],
    ['the pocket first', [shallow(10, '16'), outline('4'), chamfer('profile1')], 0.8, vbit('4')],
    ['a sharp outline', [outline('0'), shallow(10, '16'), chamfer('profile1')], 0.8, vbit('4')],
    [
      'less than the bevel',
      [outline('4'), shallow(10, '16', '0.3'), chamfer('profile1')],
      0.8,
      vbit('4'),
    ],
    ['a rim', [rim('4'), shallow(15, '16'), chamfer('pocket1')], 0.8, vbit('4')],
    [
      'a fillet, outline',
      [outline('4'), shallow(10, '16'), fillet('profile1')],
      1,
      roundingMill(6, 1, 2),
    ],
    ['a fillet, rim', [rim('8'), shallow(15, '16'), fillet('pocket1')], 1, ball('6')],
  ])('%s: bevelled on both levels', async (_name, features, width, tool) => {
    const r = await cut(CHAMFER, tool, build(features))
    expect(r.errors).toEqual([])
    const made = r.evaluations!.planState!(r.setup!.d.doc, r.planId!).evaluation!.breaks[0]!
    expect(made).toMatchObject({ bevel: 'runs' })
    expect(made).not.toHaveProperty('failed')
    const lowered = made.runs!.filter((x) => x.face.endsWith('.floor'))
    expect(lowered.map((x) => x.length)).toEqual([expect.closeTo(30, 3)])
    // the cone and the ball end before the two walls of the step
    expect(r.sharp).toBeGreaterThan(0)
    expect(r.sharp).toBeLessThan(6)
    const surface = overPart(r, CHAMFER, width, 3)
    expect(surface.below).toBeLessThan(0.03)
    expect(surface.left).toBeLessThan(width === 1 ? 0.06 : 0.03)
  })

  it.each<[string, Features, [string, object], string, number]>([
    ['an outline', [outline('4'), shallow(10, '16')], chamfer('profile1'), '4', 0.8 * 230],
    ['a rim', [rim('4'), shallow(15, '16')], chamfer('pocket1'), '4', 0.8 * 153],
    ['a wide bevel', [outline('4'), shallow(10, '26')], chamfer('profile1', '7'), '12', 7 * 213],
  ])(
    '%s: the program cuts the bevel of the part',
    async (_name, features, last, d, whole) => {
      const r = await replayed(features, last, d)
      expect(r.passes.includes('rough')).toBe(d === '12')
      expect(r.rapidsInMaterial).toBe(0)
      expect(r.deepest).toBeLessThan(0.05)
      expect(r.area).toBeGreaterThan(0.8 * whole)
      expect(r.area).toBeLessThan(1.02 * whole)
    },
    60_000,
  )
})

// Before, the levels above stopped where the deepest one did, and its shank stood 0.8 mm in stock
describe('a bevel wider than the cutting edge ends at a sharp side (DF1341)', () => {
  it.each<[string, Features, [string, object], string, boolean]>([
    [
      'at a rounded corner',
      [outline('8')],
      chamfer('profile1', '7', { sides: [0, 1] }),
      '12',
      true,
    ],
    [
      'at a rounded corner, V-bit alone',
      [outline('8')],
      chamfer('profile1', '7', { sides: [0, 1] }),
      '12',
      false,
    ],
    ['on a straight side', [outline('8')], chamfer('profile1', '7', { sides: [0] }), '12', false],
    ['a rim', [rim('8')], chamfer('pocket1', '7', { sides: [0, 1] }), '12', false],
    ['a rim, small V-bit', [rim('3')], chamfer('pocket1', '3', { sides: [1, 2] }), '4', false],
  ])(
    '%s: exported, and the shank passes clear',
    async (_name, features, last, d, rough) => {
      const p = await planOf([...features, last], { mill: false, tools: [mill(d)] })
      if (!rough) await vbitOnly(p)
      const { text } = await p.program()
      expect(p.findings().filter((w) => w.rule === 'cutIntoMaterial')).toEqual([])
      expect(shankInStock(text)).toBeLessThan(0.06)
    },
    60_000,
  )

  it('the bevel is the part’s up to its ends', async () => {
    const last = chamfer('profile1', '7', { sides: [0, 1] })
    const r = await replayed([outline('8')], last, '12')
    expect(r.rapidsInMaterial).toBe(0)
    expect(r.deepest).toBeLessThan(0.05)
    expect(r.area).toBeGreaterThan(0.7 * 7 * 76.6)
  })
})

const groove = (depth: string): [string, object] => [
  'line',
  { paths: [{ segment: { start: ['0', '30'], end: ['100', '30'] } }], depth, on: 'stock.top' },
]
const oneSide = (edgeSide: string, width = '0.8'): [string, object] => [
  'edgeBreak',
  { width, targets: [{ edgeOf: 'line1', edgeSide }] },
]

// Before, the bevel ended at the one surface its edge ends on, and went into the arc beside it
describe('an edge ends at a rounded corner beside a narrow strip (DF1329)', () => {
  it.each<[string, Features, number, object, number]>([
    [
      'a groove, on the arc',
      [groove('through'), shallow(30, '10.4'), oneSide('left')],
      0.8,
      vbit('4'),
      5,
    ],
    [
      'a groove, on the wall beside the arc',
      [groove('5'), shallow(30, '12.2'), oneSide('right')],
      0.8,
      vbit('4'),
      5,
    ],
    [
      'a wider bevel',
      [groove('through'), shallow(30, '12.2'), oneSide('left', '1.5')],
      1.5,
      vbit('8'),
      8,
    ],
    ['an outline', [outline('4'), shallow(7, '10.4'), chamfer('profile1')], 0.8, vbit('4'), 6],
    ['a rim', [rim('4'), shallow(18, '12.2'), chamfer('pocket1')], 0.8, vbit('4'), 6],
    [
      'a fillet, outline',
      [outline('4'), shallow(7, '12.2'), fillet('profile1')],
      1,
      roundingMill(6, 1, 2),
      12,
    ],
    ['a fillet, rim', [rim('8'), shallow(18, '10.4'), fillet('pocket1')], 1, ball('6'), 12],
  ])('%s: bevelled up to the walls', async (_name, features, width, tool, sharp) => {
    const r = await cut(CHAMFER, tool, build(features))
    expect(r.errors).toEqual([])
    const made = r.evaluations!.planState!(r.setup!.d.doc, r.planId!).evaluation!.breaks[0]!
    expect(made).toMatchObject({ bevel: 'runs' })
    expect(made).not.toHaveProperty('failed')
    expect(made.runs!.some((x) => x.face.endsWith('.floor') && x.length > 29)).toBe(true)
    // the tool ends before the walls
    expect(r.sharp).toBeLessThan(sharp)
    const surface = overPart(r, CHAMFER, width, 4)
    expect(surface.below).toBeLessThan(0.03)
    expect(surface.left).toBeLessThan(width === 1 ? 0.06 : 0.03)
  })

  it('the program cuts the bevel of the part in the pocket too', async () => {
    const r = await replayed([groove('through'), shallow(30, '10.4')], oneSide('left'), '4')
    expect(r.rapidsInMaterial).toBe(0)
    expect(r.deepest).toBeLessThan(0.05)
    // 70.2 mm beside the pocket and 29.8 mm in it
    expect(r.area).toBeGreaterThan(0.8 * 0.85 * 100)
    expect(r.area).toBeLessThan(0.8 * 1.02 * 100)
  }, 60_000)
})

/** A recess 3 mm deep, and a pocket 50 × 30 on its floor. */
const recess = (length: string, x = 50, width = '33'): [string, object] => [
  'pocket',
  { depth: '3', shape: rect([x, 30], length, width, { cornerRadius: '4.5' }), on: 'stock.top' },
]
const inner: [string, object] = [
  'pocket',
  { depth: '9', shape: rect([50, 30], '50', '30', { cornerRadius: '3' }), on: 'pocket1.floor' },
]
/** The front side's strip, 1.5 mm wide under a wall 1 mm high. */
const ledge: [string, object] = [
  'pocket',
  { depth: '1', shape: rect([50, 0.75], '200', '21.5'), on: 'stock.top' },
]

// Before, the bevel of the design went into the wall, and some widths were refused at the export
describe('a wall beside the edge nearer than the bevel is wide (DF1342)', () => {
  it.each<[string, Features, [string, object], object, number]>([
    ['two sides, 2.3 mm', [recess('70'), inner], chamfer('pocket2', '2.3'), vbit('4'), 2.3],
    ['two sides, 2.5 mm', [recess('70'), inner], chamfer('pocket2', '2.5'), vbit('6'), 2.5],
    ['three sides', [recess('61.5', 54.25), inner], chamfer('pocket2', '2.4'), vbit('6'), 2.4],
    ['an outline', [ledge, outline('4')], chamfer('profile1', '2.4'), vbit('6'), 2.4],
  ])('%s: not into the part, and what stays sharp is said', async (_name, f, last, tool, width) => {
    const r = await cut(CHAMFER, tool, build([...f, last]))
    expect(r.errors).toEqual([])
    const { breaks } = r.evaluations!.planState!(r.setup!.d.doc, r.planId!).evaluation!
    const { beside } = breaks[0]!
    const { warnings } = r.setup!.query('plan.warning.list', { planId: r.planId! }) as {
      warnings: { code: string; rule?: string; severity: string; params: Record<string, number> }[]
    }
    const tenth = (v: number) => Math.round(v * 10) / 10
    expect(warnings.filter((w) => w.code === 'plan.edgeBreak')).toMatchObject([
      { rule: 'beside', severity: 'info', params: { length: tenth(beside!), width: 1.45 } },
    ])
    const left = warnings.filter((w) => w.code === 'plan.chamferPartly')
    expect(left).toMatchObject([{ rule: 'wall', severity: 'warning' }])
    // the V-bit cuts it up to the wall (DF1344), in levels too (DF1345)
    expect(left[0]!.params['sharp']).toBeLessThan(25)
    expect(overPart(r, CHAMFER, width).below).toBeLessThan(0.03)
  })

  it.each(['2.3', '2.4', '2.5'])(
    '%s mm with a Ø4: exported, and the walls stand',
    async (width) => {
      const r = await replayed([recess('70'), inner], chamfer('pocket2', width), '4')
      expect(r.rapidsInMaterial).toBe(0)
      expect(r.deepest).toBeLessThan(0.05)
      expect(r.p.findings().filter((w) => w.rule === 'cutIntoMaterial')).toEqual([])
    },
    60_000,
  )
})

// Before, the V-bit left all that lies beside the wall sharp
describe('the V-bit cuts one ring up to a wall from further in the hole (DF1344)', () => {
  const W = 2.4
  it.each<[string, Features, string, Place[], number]>([
    ['two sides', [recess('70'), inner], 'pocket2', around(50, 30, 3, 1), 135],
    ['three sides', [recess('61.5', 54.25), inner], 'pocket2', around(50, 30, 3, 1), 135],
    ['an outline', [ledge, outline('4')], 'profile1', around(80, 40, 4, -1), 200],
  ])(
    '%s: the program makes the bevel of the part, and what stays sharp is what is said',
    async (_name, f, edgeOf, places, gained) => {
      const r = await replayed(f, chamfer(edgeOf, String(W)), '6', true)
      expect(r.rapidsInMaterial).toBe(0)
      expect(r.deepest).toBeLessThan(0.05)
      const findings = r.p.findings()
      expect(findings.filter((w) => w.severity === 'error')).toEqual([])
      await r.p.generate()
      const said = r.p.findings().find((w) => w.code === 'plan.chamferPartly')!.params as {
        sharp: number
        of: number
      }
      const length = (await checked(r.p, places, W)).sharp
      expect(said.of - said.sharp).toBeGreaterThan(gained)
      expect(length).toBeLessThan(said.sharp + 0.5)
      // at each of the four ends the V-bit's radius takes up to 1.5 mm of the corner, which is not counted
      expect(length).toBeGreaterThan(said.sharp - 4 * 1.5)
    },
    60_000,
  )

  // DF1345: one place at the wall reaches down to the edge at any width, only in more levels
  it.each<[string, Features, string, Place[], number, string, number, boolean]>([
    ['two sides', [recess('70'), inner], 'pocket2', around(50, 30, 3, 1), 135, '4', 3, true],
    [
      'three sides',
      [recess('61.5', 54.25), inner],
      'pocket2',
      around(50, 30, 3, 1),
      135,
      '3',
      2.4,
      false,
    ],
    ['a wide bevel', [recess('70'), inner], 'pocket2', around(50, 30, 3, 1), 130, '4', 4, false],
    ['an outline', [ledge, outline('4')], 'profile1', around(80, 40, 4, -1), 200, '4', 2.4, false],
  ])(
    'in levels, %s: the same',
    async (_name, f, edgeOf, places, gained, diameter, width, alone) => {
      const p = await planOf([...f, chamfer(edgeOf, String(width))], {
        mill: false,
        tools: [mill(diameter)],
      })
      if (alone) await vbitOnly(p)
      await p.generate()
      const findings = p.findings()
      expect(findings.filter((w) => w.severity === 'error')).toEqual([])
      const said = findings.find((w) => w.code === 'plan.chamferPartly')!.params as {
        sharp: number
        of: number
      }
      const r = await checked(p, places, width)
      expect(r.rapidsInMaterial).toBe(0)
      expect(r.deepest).toBeLessThan(0.05)
      expect(said.of - said.sharp).toBeGreaterThan(gained)
      expect(r.sharp).toBeLessThan(said.sharp + 0.5)
      expect(r.sharp).toBeGreaterThan(said.sharp - 4 * 1.5)
    },
    60_000,
  )

  // the feeds of a bevel in levels are made for p²·t of metal a pass, p one level's depth (`flankLayer`)
  it.each<[string, string, number, number, boolean]>([
    ['just over the cone, the wall as far off as it reaches', '4', 2.05, 1.9, false],
    ['the same with its roughing', '4', 2.05, 1.9, true],
    ['4 mm wide', '4', 4, 1.9, true],
    ['one level', '6', 2.4, 1.5, false],
  ])(
    '%s: no pass takes more than its feeds are made for',
    async (_name, d, width, off, rough) => {
      const p = await planOf(
        [recess('70', 50, (30 + 2 * off).toFixed(1)), inner, chamfer('pocket2', String(width))],
        { mill: false, tools: [mill(d)] },
      )
      if (!rough) await vbitOnly(p)
      const { text } = await p.program()
      const taken = sections(text, 50, [40, 45 + off + 0.05])
      const most = flankLayer({ width, angle: 90 }, { diameter: Number(d) })
      // the stretch at the wall is cut
      expect(taken.at(-1)!.z).toBeLessThan(-3 - width - 0.05)
      // (the sum of 0.1 mm columns)
      expect(Math.max(...taken.map((x) => x.area))).toBeLessThan(most + 0.05)
    },
    60_000,
  )

  it('keeps off the walls, the floor and the other side of the hole, shank and all', async () => {
    const tool = vbit('6')
    const r = await cut(CHAMFER, tool, build([recess('70'), inner, chamfer('pocket2', '2.4')]))
    // deep and shifted: beside both long walls
    const deep = r
      .toolpath!.passes.flatMap((p) => p.moves)
      .filter((m) => m.kind === 'line' && Math.abs(m.to[2] + 6.92) < 0.01)
    expect(deep.length).toBeGreaterThan(4)
    const walls = [
      // the recess, 3 mm deep: above the bevel's end at its foot
      ...wall(
        [...segment([19.5, 13.5], [80.5, 13.5]), ...segment([19.5, 46.5], [80.5, 46.5])],
        -3.85,
        0,
      ),
      // the hole below its bevel, and its floor
      ...wall([...segment([28, 15], [72, 15]), ...segment([28, 45], [72, 45])], -12, -5.41),
      ...wall([...segment([25, 18], [25, 42]), ...segment([75, 18], [75, 42])], -12, -5.41),
    ]
    expect(intoWalls(r.toolpath!, r.mill, walls)).toBeLessThan(0.01)
  })
})

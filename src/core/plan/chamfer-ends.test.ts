// @module-tag heavy
// DF1330, DF1341, DF1329: where the bevel of a chamfer or fillet ends at a step, a wall or a rounded
// corner, the part, the toolpath and the finding agree. The moves are measured against the evaluated
// part, and the program is replayed on a stock and compared with it.
// Spec: docs/architecture/geometry.md#bevels-on-the-real-edges
import { describe, expect, it } from 'vitest'
import { chamferMill } from '../toolpath/testing/fixtures'
import { Heightmap, samples, steps } from '../toolpath/testing/oracles'
import { programCuts, replay, sweptStock, type Sweep } from '../toolpath/testing/stock-oracle'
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
const SIZE = { length: 100, width: 60 }
const CELL = 0.1

/** The top of the evaluated part at every cell of the replay's heightmap (−∞: nothing there). */
function partTops({
  positions,
  indices,
}: {
  positions: Float32Array
  indices: Uint32Array
}): Float64Array {
  const [nx, ny] = [Math.round(SIZE.length / CELL), Math.round(SIZE.width / CELL)]
  const tops = new Float64Array(nx * ny).fill(-Infinity)
  const cell = (v: number) => v / CELL - 0.5
  for (let t = 0; t < indices.length; t += 3) {
    const corner = (k: number) => {
      const i = indices[t + k]! * 3
      return [positions[i]!, positions[i + 1]!, positions[i + 2]!] as const
    }
    const [a, b, c] = [corner(0), corner(1), corner(2)]
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    if (Math.abs(area) < 1e-7) continue
    const range = (k: 0 | 1, n: number) => {
      const v = [a[k], b[k], c[k]]
      return [
        Math.max(0, Math.ceil(cell(Math.min(...v)))),
        Math.min(n - 1, Math.floor(cell(Math.max(...v)))),
      ] as const
    }
    const [[i0, i1], [j0, j1]] = [range(0, nx), range(1, ny)]
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const [x, y] = [(i + 0.5) * CELL - a[0], (j + 0.5) * CELL - a[1]]
        const u = (x * (c[1] - a[1]) - y * (c[0] - a[0])) / area
        const v = ((b[0] - a[0]) * y - (b[1] - a[1]) * x) / area
        if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue
        const z = a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2])
        if (z > tops[j * nx + i]!) tops[j * nx + i] = z
      }
  }
  return tops
}

const cone = { 'V-bit 4': chamferMill(4, 90, 0), 'V-bit 6': chamferMill(6, 90, 0) }
const cuts = (text: string): Sweep[] =>
  programCuts(text, {
    ...cone,
    'V-bit 12': chamferMill(12, 90, 0),
    'Chamfer 12': chamferMill(12, 90, 0),
  })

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
const recess = (length: string, x = 50): [string, object] => [
  'pocket',
  { depth: '3', shape: rect([x, 30], length, '33', { cornerRadius: '4.5' }), on: 'stock.top' },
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
    // a bevel in levels stops at the wall, a little before it; one ring is cut up to it (DF1344)
    if (width === 2.3) {
      expect(left[0]!.params['sharp']).toBeGreaterThan(beside! - 1)
      expect(left[0]!.params['sharp']).toBeLessThan(beside! + 20)
    } else expect(left[0]!.params['sharp']).toBeLessThan(25)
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

/** The stretches of an edge, every 0.1 mm: the place and the way into the material. */
type Place = { readonly at: readonly [number, number]; readonly into: readonly [number, number] }
const side = (
  a: readonly [number, number],
  b: readonly [number, number],
  into: Place['into'],
): Place[] => {
  const n = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.1)
  return Array.from({ length: n }, (_, i) => {
    const u = (i + 0.5) / n
    return { at: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], into }
  })
}
/** A rounded corner; `out`: 1 into the material away from its centre, −1 towards it. */
const corner = (c: readonly [number, number], r: number, from: number, out: 1 | -1): Place[] => {
  const n = Math.round((r * Math.PI) / 2 / 0.1)
  return Array.from({ length: n }, (_, i) => {
    const w = from + (Math.PI / 2) * ((i + 0.5) / n)
    const v = [Math.cos(w), Math.sin(w)] as const
    return { at: [c[0] + r * v[0], c[1] + r * v[1]], into: [out * v[0], out * v[1]] }
  })
}
/** The rectangle round (50, 30) with rounded corners. */
const around = (length: number, width: number, r: number, out: 1 | -1): Place[] => {
  const [x0, x1, y0, y1] = [50 - length / 2, 50 + length / 2, 30 - width / 2, 30 + width / 2]
  return [
    ...side([x0 + r, y0], [x1 - r, y0], [0, -out]),
    ...side([x0 + r, y1], [x1 - r, y1], [0, out]),
    ...side([x0, y0 + r], [x0, y1 - r], [-out, 0]),
    ...side([x1, y0 + r], [x1, y1 - r], [out, 0]),
    ...corner([x0 + r, y0 + r], r, Math.PI, out),
    ...corner([x1 - r, y0 + r], r, 1.5 * Math.PI, out),
    ...corner([x1 - r, y1 - r], r, 0, out),
    ...corner([x0 + r, y1 - r], r, Math.PI / 2, out),
  ]
}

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
      const { text } = await r.p.program()
      const o = { size: SIZE, cell: CELL, tolerance: 0.03 }
      const stock = sweptStock(cuts(text), o)
      const tops = partTops(r.p.evaluations.planState!(r.p.d.doc, r.p.planId).evaluation!)
      const zAt = (all: ArrayLike<number>, x: number, y: number) =>
        all[Math.floor(y / CELL) * stock.nx + Math.floor(x / CELL)]!
      // a place is bevelled when nothing is left on the part across it, but beside the wall itself
      const sharp = places.filter(({ at, into }) => {
        for (let d = 0.15; d < W - 0.15; d += 0.1) {
          const [x, y] = [at[0] + into[0] * d, at[1] + into[1] * d]
          const [px, py] = [x + into[0] * 0.15, y + into[1] * 0.15]
          const top = zAt(tops, x, y)
          if (zAt(tops, px, py) > top + 0.5) return false
          if (zAt(stock.z, x, y) > top + 0.15) return true
        }
        return false
      })
      const length = sharp.length * 0.1
      expect(said.of - said.sharp).toBeGreaterThan(gained)
      expect(length).toBeLessThan(said.sharp + 0.5)
      // at each of the four ends the V-bit's radius takes up to 1.5 mm of the corner, which is not counted
      expect(length).toBeGreaterThan(said.sharp - 4 * 1.5)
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

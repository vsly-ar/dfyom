// @module-tag heavy
// Recognition end to end on plates with steps, slots, terraces and islands (DF1376-DF1379): the
// suggestions applied to the stock give the body back, compared by volume, by the section area at
// every depth and by `design.reference.compare`; and what no suggestion cuts is always reported.
// The bodies are made by Manifold, not by the app's own operations.
// Doc: docs/modes/import.md#voids-and-steps-open-at-the-outline, #accounting
import Module, { type Manifold, type ManifoldToplevel } from 'manifold-3d/manifold.js'
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { nodeManifoldSource } from '../geometry/testing/node-wasm'
import { libraryInput } from '../library/library.fixture'
import { starterTools } from '../library/starter-tools'
import { meshSlabs } from './mesh-slabs'
import { compare, compareSetup, importAt, partStl, SOURCES } from './reference-compare.testing'
import type { Finding, RecognisedOperation } from './reference-operations'
import { recreateOperations } from './reference-suggest'
import { binaryStl, soupOf } from './stl.testing'

const ui = { kind: 'ui', id: 'w' } as const
const L = 120
const W = 80
const T = 6

let wasm: ManifoldToplevel
beforeAll(async () => {
  const factory = Module as unknown as (o: object) => Promise<ManifoldToplevel>
  wasm = await factory({ wasmBinary: nodeManifoldSource().wasmBinary })
  wasm.setup()
})

/** A box with rounded corners: x0, y0, x1, y1, corner radius, from and to depth below the top. */
type Cut = readonly [number, number, number, number, number, number, number]

function prism([x0, y0, x1, y1, r, from, to]: Cut): Manifold {
  const w = x1 - x0 - 2 * r
  const h = y1 - y0 - 2 * r
  const core = wasm.CrossSection.square([w, h], true)
  const section = r === 0 ? core : core.offset(r, 'Round', 2, 64)
  // a little past the faces the cut opens into, so no skin stays
  const top = from === 0 ? 1 : -from
  const bottom = to === T ? -T - 1 : -to
  return section.extrude(top - bottom).translate([(x0 + x1) / 2, (y0 + y1) / 2, bottom])
}

/** The plate less `cuts`, with `keep` standing in them. */
function body(cuts: readonly Cut[], keep: readonly Cut[] = []): Manifold {
  let m = wasm.Manifold.cube([L, W, T]).translate([0, 0, -T])
  let gone = wasm.Manifold.union(cuts.map(prism))
  if (keep.length > 0) gone = gone.subtract(wasm.Manifold.union(keep.map(prism)))
  m = m.subtract(gone)
  return m
}

const soup = (m: Manifold): Float32Array => {
  const mesh = m.getMesh()
  return Float32Array.from(soupOf(mesh.vertProperties, mesh.triVerts))
}

interface Found {
  operations: RecognisedOperation[]
  findings: Finding[]
  coverage: { removedVolume: number; recognisedVolume: number; unaccountedVolume: number }
  misread?: { sourceUnit?: string; rotation?: { x: number; y: number; z: number } }
}

let count = 0
async function find(
  m: Manifold,
  stock: object = {},
  at: readonly number[] = [0, 0, -T],
  tools: readonly object[] = [],
  /** Triangles left out: an open mesh. */
  less = 0,
) {
  const path = `/models/body${count++}.stl`
  const triangles = soup(m).slice(9 * less)
  SOURCES[path] = binaryStl(triangles)
  const s = await compareSetup({
    name: 'Plate',
    shape: 'block',
    length: String(L),
    width: String(W),
    thickness: String(T),
    material: { name: '6061-T6', class: 'aluminum' },
    ...stock,
  })
  for (const values of tools) await s.run('library.tool.add', { values })
  const referenceId = await importAt(s, path, at)
  const found = expectOk(
    await s.d.queryAsync(
      'design.reference.find',
      { partId: s.partId, referenceId, kind: 'operations' },
      ui,
    ),
  ).value as Found
  return { s, found, triangles }
}
type Setup = Awaited<ReturnType<typeof find>>['s']

async function apply(s: Setup, found: Found, chosen = [...found.operations.keys()]) {
  expectOk(
    await recreateOperations(found.operations, new Set(chosen), s.partId, async (c, a) =>
      (await s.d.dispatch(c, a, ui)).map((o) => o.value),
    ),
  )
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const DEPTHS = Array.from({ length: 24 }, (_, k) => (k + 0.5) * 0.25)

const rows = (f: Found) =>
  f.operations.map((o) => [o.kind, o.role, o.face, o.depth ?? 'through', o.onRow ?? '-'].join(' '))

/** The suggestions applied to the stock against the body: volume, every depth, the compare. */
async function rebuilt(m: Manifold) {
  const { s, found, triangles } = await find(m)
  expect(found.findings).toEqual([])
  expect(found.operations.filter((o) => o.overcut !== undefined)).toEqual([])
  expect(found.coverage.unaccountedVolume).toBe(0)
  // round walls are facets in the body and arcs in the sections
  expect(Math.abs(found.coverage.removedVolume - (L * W * T - m.volume()))).toBeLessThan(20)
  await apply(s, found)
  const { bytes } = await partStl(s)
  const view = new DataView(bytes.buffer)
  const made = new Float32Array(view.getUint32(80, true) * 9)
  for (let t = 0; t < made.length / 9; t++)
    for (let k = 0; k < 9; k++) made[9 * t + k] = view.getFloat32(84 + 50 * t + 12 + 4 * k, true)
  const want = expectOk(meshSlabs(triangles, IDENTITY, [...DEPTHS, T]))
  const got = expectOk(meshSlabs(made, IDENTITY, [...DEPTHS, T]))
  // the fitted walls lie within the tolerance of the body's facets
  for (const [k, d] of DEPTHS.entries())
    expect(Math.abs(got[k]!.area - want[k]!.area), `section at ${d} mm`).toBeLessThan(12)
  expect(Math.abs(got.at(-1)!.volume - want.at(-1)!.volume)).toBeLessThan(40)
  const c = await compare(s)
  expect(c.regions).toEqual([])
  return found
}

const POCKET_A: Cut = [20, 25, 45, 50, 3.5, 0.5, 4.5]
const POCKET_B: Cut = [60, 25, 85, 50, 3.5, 0.5, 4.5]

describe('a body rebuilt from its suggestions', () => {
  it('a step open at three sides, two pockets in its floor (DF1376, DF1378)', async () => {
    const f = await rebuilt(body([[-5, -5, 100, W + 5, 0, 0, 0.5], POCKET_A, POCKET_B]))
    expect(rows(f)).toEqual([
      'profile outline stock.top through -',
      'pocket step stock.top 0.5 -',
      'pocket pocket stock.top 4 1',
      'pocket pocket stock.top 4 1',
    ])
    expect(f.operations[2]!.note).toBe("From the step's floor (row 2); 4.5 mm below the stock face")
    // the step is a pocket open at the outline, never a profile as wide as the step
    expect(f.operations[1]!.suggest).toMatchObject({
      command: 'design.pocket.add',
      from: { loops: 'void' },
    })
  })

  it('a slot open at one side only, within the outline’s bounds (DF1377)', async () => {
    const f = await rebuilt(body([[-5, 10, 100, 70, 0, 0, 0.5], POCKET_A, POCKET_B]))
    expect(rows(f)).toEqual([
      'profile outline stock.top through -',
      'pocket step stock.top 0.5 -',
      'pocket pocket stock.top 4 1',
      'pocket pocket stock.top 4 1',
    ])
  })

  it.each<[string, Cut[], string[]]>([
    ['a step open at two opposite sides', [[30, -5, 90, W + 5, 0, 0, 1]], ['step stock.top 1 -']],
    ['a corner step', [[80, 50, L + 5, W + 5, 0, 0, 2]], ['step stock.top 2 -']],
    ['a corner step, rounded inside', [[80, 50, L + 9, W + 9, 4, 0, 2]], ['step stock.top 2 -']],
    ['a slot through both ends', [[-5, 35, L + 5, 45, 0, 0, 3]], ['step stock.top 3 -']],
    [
      'slots from both faces, crossed',
      [
        [-5, 35, L + 5, 45, 0, 0, 2],
        [50, -5, 60, W + 5, 0, 4, T],
      ],
      ['step stock.top 2 -', 'step stock.bottom 2 -'],
    ],
    [
      'two slots side by side',
      [
        [-5, 10, 60, 30, 0, 0, 1],
        [-5, 34, 60, 60, 0, 0, 2],
      ],
      ['step stock.top 1 -', 'step stock.top 2 -'],
    ],
    ['a closed recess', [[20, 20, 90, 60, 5, 0, 2]], ['pocket stock.top 2 -']],
    [
      'a pocket in a pocket in an open step',
      [
        [-5, 5, 110, 75, 0, 0, 0.5],
        [15, 15, 95, 65, 4, 0.5, 2],
        [30, 25, 70, 55, 4, 2, 4],
      ],
      ['step stock.top 0.5 -', 'pocket stock.top 1.5 1', 'pocket stock.top 2 2'],
    ],
    [
      'an open terrace: a deeper step along the same edge',
      [
        [-5, -5, 90, W + 5, 0, 0, 1],
        [-5, 20, 50, 60, 0, 1, 3],
      ],
      ['step stock.top 1 -', 'step stock.top 2 1'],
    ],
  ])('%s', async (_, cuts, want) => {
    const f = await rebuilt(body(cuts))
    expect(rows(f).slice(1).sort()).toEqual(want.map((x) => `pocket ${x}`).sort())
  })

  it('a pocket with islands in the floor of an open step', async () => {
    const f = await rebuilt(
      body(
        [
          [-5, 5, 110, 75, 0, 0, 0.5],
          [10, 15, 100, 65, 4, 0.5, 4.5],
        ],
        [
          // up to the step's floor
          [25, 30, 45, 50, 3, 0.5, T],
          // lower than it: a terrace of its own
          [60, 30, 80, 50, 3, 2, T],
        ],
      ),
    )
    expect(rows(f)).toEqual([
      'profile outline stock.top through -',
      'pocket step stock.top 0.5 -',
      'pocket pocket stock.top 1.5 1',
      'pocket pocket stock.top 2.5 2',
    ])
  })

  it('a closed recess keeps the shape of the section’s own loop', async () => {
    const { found } = await find(body([[20, 20, 90, 60, 5, 0, 2]]))
    expect(found.operations[1]!.suggest.from).toMatchObject({ loops: 'holes' })
  })

  it('a step in a larger and thicker stock starts on the facing’s floor', async () => {
    const { s, found } = await find(
      body([[-5, 10, 100, 70, 0, 0, 0.5], POCKET_A]),
      { length: '140', width: '100', thickness: '8' },
      [10, 10, -7],
    )
    expect(rows(found)).toEqual([
      'facing facing stock.top 1 -',
      'facing facing stock.bottom 1 -',
      'profile outline stock.top through -',
      'pocket step stock.top 0.5 0',
      'pocket pocket stock.top 4 3',
    ])
    expect(found.coverage.unaccountedVolume).toBe(0)
    await apply(s, found)
    expect((await compare(s)).regions).toEqual([])
  })
})

describe('holes no tool bores (DF1379)', () => {
  const at = (x: number, y: number, d: number, from: number, to: number): Cut => [
    x - d / 2,
    y - d / 2,
    x + d / 2,
    y + d / 2,
    d / 2 - 1e-3,
    from,
    to,
  ]
  /** A counterbored Ø 14.4, blind Ø 16, through Ø 14 and Ø 30, and a Ø 5 any tool set bores. */
  const plate = (large = true) =>
    body([
      at(20, 20, 30, 0, 2),
      at(20, 20, 14.4, 2, 5),
      at(60, 20, 16, 0, 4),
      at(100, 20, 14, 0, T),
      ...(large ? [at(60, 55, 30, 0, T)] : []),
      at(100, 60, 5, 0, T),
    ])
  const flat6 = starterTools('mm')[0]!.values
  const drill = (d: string) => ({
    ...starterTools('mm')[2]!.values,
    name: `Drill ${d}`,
    diameter: d,
  })

  it('are round pockets and openings, and rebuild the body', async () => {
    // without the large opening: its loose core stays in the evaluated part
    const f = await rebuilt(plate(false))
    expect(rows(f).sort()).toEqual(
      [
        'hole holes stock.top through -',
        'pocket opening stock.top through -',
        'pocket pocket stock.top 2 -',
        'pocket pocket stock.top 3 2',
        'pocket pocket stock.top 4 -',
        'profile outline stock.top through -',
      ].sort(),
    )
  })

  it('a large opening stays an inside profile', async () => {
    expect(rows((await find(plate())).found)).toContain('profile opening stock.top through -')
  })

  it('the limit is the library’s: a 14 mm drill, a 10 mm end mill', async () => {
    const holes = async (tools: object[]) =>
      (await find(plate(), {}, [0, 0, -T], tools)).found.operations
        .filter((o) => o.kind === 'hole')
        .map((o) => o.note!.replace(/\d+\.\d+/, (d) => String(Math.round(Number(d) * 10) / 10)))
        .sort()
    expect(await holes([])).toEqual(['1 × Ø 5'])
    expect(await holes([flat6])).toEqual(['1 × Ø 5'])
    expect(await holes([flat6, drill('14')])).toEqual(['1 × Ø 14', '1 × Ø 5'])
    expect(await holes([flat6, { ...flat6, name: 'Flat 10', diameter: '10' }])).toEqual([
      '1 × Ø 14',
      '1 × Ø 14.4, counterbore Ø 30 × 2 mm',
      '1 × Ø 16',
      '1 × Ø 5',
    ])
  })

  it('and plan with the starter tools without a missing tool', async () => {
    const { s, found } = await find(
      plate(),
      {
        length: '140',
        width: '100',
        material: { name: 'Oak', class: 'hardwood' },
      },
      [10, 10, -T],
    )
    await apply(s, found)
    const machine = (await s.run('library.machine.add', {
      values: libraryInput({
        name: '3020',
        controller: 'grbl',
        travel: { x: '300', y: '200', z: '80' },
        maxFeedRate: { x: '3000', y: '3000', z: '1000' },
        spindle: { control: 'manual', maxSpeed: '12000' },
        rigidity: 'extrusion',
        programUnits: 'mm',
        toolChanger: 'none',
      }),
    })) as { id: string }
    for (const t of starterTools('mm')) await s.run('library.tool.add', { values: t.values })
    const { planId } = (await s.run('plan.create', {
      partId: s.partId,
      machineLibraryItemId: machine.id,
    })) as { planId: string }
    const { warnings } = expectOk(s.d.query('plan.warning.list', { planId }, ui)).value as {
      warnings: { severity: string; rule?: string }[]
    }
    expect(warnings.filter((w) => w.severity === 'error')).toEqual([])
  })
})

/** Off the right side: nothing at the top, 6 mm at the bottom; `bulge` curves it outwards. */
const wedge = (bulge: number) => {
  const n = bulge === 0 ? 1 : 12
  const wall = [...Array(n + 1).keys()].map((i): [number, number] => {
    const t = i / n
    return [6 * t + bulge * 4 * t * (1 - t), 6 * t]
  })
  return wasm.CrossSection.ofPolygons([[[0, 0], [7, 0], [7, 6], ...wall.slice(1).reverse()]])
    .extrude(W + 2)
    .rotate([90, 0, 0])
    .translate([L - 6, W + 1, -T])
}

describe('nothing is missed silently (DF1377)', () => {
  it('a slot in an edge, seen from neither face, with its volume and place', async () => {
    const { found } = await find(body([[-5, 20, 30, 50, 0, 2, 4]]))
    // but for the fit's sliver at the outline
    expect(found.coverage.removedVolume).toBe(1800)
    expect(found.coverage.unaccountedVolume).toBeGreaterThan(1795)
    const under = found.findings.filter((x) => x.volume !== undefined)
    expect(under).toMatchObject([{ kind: 'undercut', depth: 2 }])
    expect(Math.abs(under[0]!.volume! - 1800)).toBeLessThan(5)
    const [[u0, v0], [u1, v1]] = under[0]!.bounds
    expect([u0, v0, u1, v1].map((x) => Math.round(x))).toEqual([0, 20, 30, 50])
  })

  it('a curved wall, whose mid section looks like a plain wall', async () => {
    const { found } = await find(body([]).subtract(wedge(0.5)))
    expect(found.coverage.unaccountedVolume).toBeCloseTo(3 * 3 * W, -1)
    expect(found.findings).toMatchObject([{ kind: 'curvedWall', volume: 720 }])
  })

  it('a flat one is a sloped pocket, and nothing is left over (DIR8)', async () => {
    const { found } = await find(body([]).subtract(wedge(0)))
    expect(found.operations.map((o) => o.role)).toEqual(['outline', 'slope'])
    expect(found.findings).toEqual([])
    expect(found.coverage).toMatchObject({ removedVolume: 18 * W, unaccountedVolume: 0 })
  })
})

describe('what a suggestion would cut out of the model itself (UXD-01)', () => {
  const sloped = () => {
    // from the top at x 60 down to 4 mm at x 90, then flat to the end; turned 3° to the stock's
    // edges, which no user plane can say: not a sloped pocket (DIR8)
    const cut = wasm.CrossSection.ofPolygons([
      [
        [60, 0],
        [90, -4],
        [2 * L, -4],
        [2 * L, 1],
        [60, 1],
      ],
    ])
      .extrude(2 * W)
      .rotate([90, 0, 0])
      .translate([-90, W, 0])
      .rotate([0, 0, 3])
      .translate([90, W / 2, 0])
    return body([]).subtract(cut)
  }
  const flagged = (f: Found) => f.operations.flatMap((o, i) => (o.overcut ? [i] : []))
  /** What Compare finds missing of the model after the rows `chosen` are applied. */
  const missing = async (s: Setup, f: Found, chosen: number[]) => {
    await apply(s, f, chosen)
    return (await compare(s)).stats.missingVolume
  }

  it('a step at a slope’s foot: the volume, and where, as Compare finds it', async () => {
    const { s, found } = await find(sloped())
    const [row, ...others] = flagged(found)
    expect(others).toEqual([])
    const { role, overcut } = found.operations[row!]!
    expect(role).toBe('step')
    // the step starts half way down the slope: a triangle 15 × 2 mm of it is cut
    expect(overcut!.volume).toBeGreaterThan(0.9 * 15 * W)
    expect(overcut!.volume).toBeLessThanOrEqual(15 * W)
    const [[u0], [u1]] = overcut!.bounds
    const turn = (W / 2) * Math.tan((3 * Math.PI) / 180)
    expect(Math.abs(u0 - (75 - turn))).toBeLessThan(0.5)
    expect(Math.abs(u1 - (90 + turn))).toBeLessThan(0.5)
    const all = await missing(s, found, [...found.operations.keys()])
    expect(Math.abs(all - 15 * W)).toBeLessThan(5)
  })

  it('without that row nothing of the model is missing', async () => {
    const { s, found } = await find(sloped())
    const safe = [...found.operations.keys()].filter((i) => !flagged(found).includes(i))
    expect(safe.length).toBeGreaterThan(0)
    expect(await missing(s, found, safe)).toBe(0)
  })

  it('from the bottom: in the frame of the face it is cut from', async () => {
    const { found } = await find(sloped().rotate([180, 0, 0]).translate([0, W, -T]))
    const [row] = flagged(found)
    const { face, shape, overcut } = found.operations[row!]!
    expect(face).toBe('stock.bottom')
    // within the row's own shape, which is in that frame
    for (const k of [0, 1] as const) {
      expect(overcut!.bounds[0][k]).toBeGreaterThanOrEqual(shape!.bounds[0][k] - 0.1)
      expect(overcut!.bounds[1][k]).toBeLessThanOrEqual(shape!.bounds[1][k] + 0.1)
    }
  })

  it('a hole across the part, seen from neither face', async () => {
    const slot = body([[30, -5, 40, W + 5, 0, 0, 3]])
    const hole = wasm.Manifold.cylinder(L + 10, 1, 1, 48, true)
      .rotate([0, 90, 0])
      .translate([L / 2, 40, -4.5])
    const { s, found } = await find(slot.subtract(hole))
    const cuts = flagged(found)
    expect(cuts.length).toBeGreaterThan(0)
    const safe = [...found.operations.keys()].filter((i) => !cuts.includes(i))
    expect(await missing(s, found, safe)).toBe(0)
  })

  it('an open mesh: by its sections, about the same volume', async () => {
    const m = sloped()
    const whole = await find(m)
    const open = await find(m, {}, undefined, [], 1)
    expect(flagged(open.found)).toEqual(flagged(whole.found))
    const [a, b] = [whole, open].map(({ found }) => found.operations[flagged(found)[0]!]!)
    expect(Math.abs(a!.overcut!.volume - b!.overcut!.volume)).toBeLessThan(60)
  })
})

describe('what is left over is one finding a thing (DF1614)', () => {
  const kinds = (found: Found) => found.findings.map((x) => x.kind)
  /** A ball end mill's path along the plate, at mid depth `z` below the top. */
  const cove = (r: number, from: number, to: number, y: number) => {
    const rod = wasm.CrossSection.circle(r, 48)
      .extrude(to - from)
      .rotate([0, 90, 0])
      .translate([from, y, 0])
    const ball = (x: number) => wasm.Manifold.sphere(r, 48).translate([x, y, 0])
    return wasm.Manifold.union([rod, ball(from), ball(to)])
  }

  it('a round groove through the plate and one that ends in it: their radius and depth', async () => {
    const through = await find(body([]).subtract(cove(3, -20, L + 20, 40)))
    expect(kinds(through.found)).toEqual(['groove'])
    const [g] = through.found.findings
    expect(g!.radius).toBeCloseTo(3, 0)
    expect(g!.to).toBeCloseTo(3, 1)
    expect(g!.volume).toBeGreaterThan(0.9 * 0.5 * Math.PI * 9 * L)
    const ended = await find(body([]).subtract(cove(3, 20, 60, 40)))
    expect(kinds(ended.found)).toEqual(['groove'])
    expect(ended.found.findings[0]!.radius).toBeCloseTo(3, 0)
    // nothing is made up for the wall around it
    expect(ended.found.operations.map((o) => o.role)).toEqual(['outline'])
  })

  it('a V groove: its angle', async () => {
    const vee = wasm.CrossSection.ofPolygons([
      [
        [0, -4],
        [5, 1],
        [-5, 1],
      ],
    ])
      .extrude(W + 2)
      .rotate([90, 0, 0])
      .translate([40, W + 1, 0])
    const { found } = await find(body([]).subtract(vee))
    expect(kinds(found)).toEqual(['groove'])
    expect(found.findings[0]!.angle).toBeCloseTo(90, 0)
  })

  it('a groove deeper than the middle of the plate, and one from below, leave the outline whole', async () => {
    const deep = await find(body([]).subtract(cove(4, -20, L + 20, 40)))
    expect(kinds(deep.found)).toEqual(['groove'])
    expect(deep.found.operations.map((o) => o.role)).toEqual(['outline'])
    const under = await find(body([]).subtract(cove(3, -20, L + 20, 40).translate([0, 0, -T])))
    expect(kinds(under.found)).toEqual(['groove'])
    expect(under.found.findings[0]).toMatchObject({ face: 'stock.bottom', depth: 0 })
    expect(under.found.operations.map((o) => o.role)).toEqual(['outline'])
  })

  it('beside a curved wall, each is told', async () => {
    const { found } = await find(
      body([])
        .subtract(cove(3, 20, 60, 40))
        .subtract(wedge(0.5)),
    )
    expect(kinds(found)).toEqual(['groove', 'curvedWall'])
  })

  it('a T-slot: one undercut from its ceiling to its floor', async () => {
    const { found } = await find(
      body([
        [20, -1, 40, W + 1, 0, 2, 4],
        [27, -1, 33, W + 1, 0, 0, 3],
      ]),
    )
    expect(kinds(found)).toEqual(['undercut'])
    expect(found.findings[0]).toMatchObject({ depth: 2, to: 4 })
  })
})

describe('a model read wrong says what would make it right (DF1615)', () => {
  const pocketed = () => body([[20, 20, 60, 60, 3, 0, 3]])

  it('a plate on its edge: the turn that lays it flat, after which the pocket is found', async () => {
    const stand = pocketed().rotate([90, 0, 0])
    const stock = { length: String(L), width: '20', thickness: String(W) }
    const { s, found } = await find(stand, stock, [0, 0, -W])
    expect(found.misread?.sourceUnit).toBeUndefined()
    const { rotation } = found.misread!
    const id = Object.keys(s.d.doc.references)[0]!
    const r = (await s.run('design.reference.update', {
      partId: s.partId,
      referenceId: id,
      rotation: { x: `${rotation!.x}°`, y: `${rotation!.y}°`, z: `${rotation!.z}°` },
      fit: { anchor: { u: 'centre', v: 'centre' } },
    })) as { placed: { min: { z: number }; max: { z: number } } }
    expect(r.placed.max.z - r.placed.min.z).toBeCloseTo(T, 3)
    const again = expectOk(
      await s.d.queryAsync(
        'design.reference.find',
        { partId: s.partId, referenceId: id, kind: 'operations' },
        ui,
      ),
    ).value as Found
    expect(again.misread).toBeUndefined()
    expect(again.operations.map((o) => o.role)).toContain('pocket')
  })

  it('an inch plate read as mm: the unit', async () => {
    const { found } = await find(pocketed().scale(1 / 25.4), {}, [0, 0, -T / 25.4])
    expect(found.misread).toEqual({ sourceUnit: 'inch' })
  })

  it('no question for one that lies right, nor for a post that is cut from above', async () => {
    expect((await find(pocketed())).found.misread).toBeUndefined()
    const post = wasm.Manifold.cube([20, 20, 60]).translate([0, 0, -60])
    const stock = { length: '40', width: '40', thickness: '60' }
    expect((await find(post, stock, [10, 10, -60])).found.misread).toBeUndefined()
  })
})

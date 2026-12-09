// DF164 (X1, the user's real cut): a 6.5 mm through slot, 111 long with R3 corners, running past
// both ends of a 100 × 60 × 10.1 aluminium plate 0.5 mm from its front edge, cut with a Ø 6.22
// one-flute flat end mill at the allowance 0.2 (so 6.5 ≤ D + 2a: a narrow slot) by ramp entry.
// Before DF164 the slot was cut as DF144's 0.28 mm-wide ring (full width one way, a sliver back),
// with caps past the stock ends cut in air at every level and a retract between levels:
// ~1387 s. Now: once per level along the centre line, zigzag, stepping down past the stock edge,
// staying down between levels, then one finishing loop along both walls (~600 s).
// Spec: docs/modes/plan-v0.3.md#narrow-slots-df164, docs/research/2026-11-29-x1-slot-toolpath.md
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { line } from '../geometry/2d/model'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { feed, len, libraryInput, machineValues, num, rpm } from '../library/library.fixture'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { Move, Toolpath } from '../toolpath/model'
import { generateRequest } from '../toolpath/request'
import { RegionPocketInputSchema } from '../toolpath/schemas'
import { Heightmap } from '../toolpath/testing/oracles'
import { pocketDeepCuts, regionCoverage } from '../toolpath/testing/region-coverage'
import { planOperationInputs } from './inputs'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()

const PLATE = {
  name: 'Plate',
  shape: 'block' as const,
  length: '100',
  width: '60',
  thickness: '10.1',
  material: { name: '6061-T6', class: 'aluminum' as const },
}

/** The user's wexme 1/4" one-flute flat (Ø 6.22) with the calculator's feeds of the X1 cut. */
const FLAT622 = {
  name: 'Flat 6.22 1F',
  type: 'flatEndMill' as const,
  diameter: len('6.22'),
  fluteLength: len('22'),
  overallLength: len('60'),
  fluteCount: num('1'),
  toolMaterial: 'carbide' as const,
  presets: [
    {
      name: 'Alu slot',
      materialClass: 'aluminum' as const,
      spindleSpeed: rpm('15598'),
      feedRate: feed('396.2'),
      plungeRate: feed('99'),
      stepdown: len('0.311'),
      stepover: len('2.5'),
    },
  ],
}

async function slot() {
  const s = await planSetup({ part: false, services: { region2d }, stock: PLATE })
  const add = async (kind: string, values: object) =>
    ((await s.run(`library.${kind}.add`, { values: libraryInput(values) })) as { id: string }).id
  const toolId = await add('tool', FLAT622)
  const { kind: _, ...m } = machineValues()
  // the user's machine: X/Y 3000, Z 1000 mm/min
  const machineId = await add('machine', {
    ...m,
    maxFeedRate: { x: feed('3000'), y: feed('3000'), z: feed('1000') },
  })
  await s.run('design.pocket.add', {
    partId: s.partId,
    on: 'stock.top',
    shape: {
      kind: 'rectangle',
      center: ['50', '3.75'],
      length: '111',
      width: '6.5',
      cornerRadius: '3',
    },
    depth: '20',
    floorRadius: '0',
    through: true,
  })
  await s.run('design.operation.tool.set', {
    partId: s.partId,
    operationId: 'pocket1',
    tool: { kind: 'specific', toolLibraryItemId: toolId },
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: machineId })
  const op = s.plan(planId).setups[0]!.operations[0]!
  await s.run('plan.operation.update', {
    planId,
    planOperationId: op.id,
    passes: [{ params: { entry: 'ramp' } }, { type: 'walls', params: { finishAllowance: '0.2' } }],
  })
  const [input] = expectOk(planOperationInputs(s.d.doc, planId, [op.id], region2d))
  const req = expectOk(toGeneratorInputs(input!, region2d))
  if (req.kind !== 'regionPocket') throw new Error('regionPocket expected')
  const tp = expectOk(generateRequest(req, undefined, () => Ok(region2d)))
  return { inp: req.inputs[0]!, tp }
}

/** The slot within the stock (WCS at the plate's front-left top corner). */
const SLOT = {
  pieces: [
    {
      outer: {
        elements: [
          line([0, 0.5], [100, 0.5]),
          line([100, 0.5], [100, 7]),
          line([100, 7], [0, 7]),
          line([0, 7], [0, 0.5]),
        ],
      },
      holes: [],
    },
  ],
}
const Y = 3.75

const moves = (tp: Toolpath, kind: 'rough' | 'finish'): Move[] =>
  tp.passes.filter((p) => p.kind === kind).flatMap((p) => p.moves)
const xyz = (m: Move) => (m.kind === 'drill' ? [m.at[0], m.at[1], m.retract] : m.to)

describe("the user's 6.5 mm through slot, Ø 6.22 (DF164)", () => {
  it('is a narrow slot: the centre line per level and one finishing loop', async () => {
    const { inp } = await slot()
    expect(inp.tool.diameter).toBe(6.22)
    expect(inp.strategy.finishAllowance).toBe(0.2)
    expect(inp.operation.region.pieces).toEqual([])
    const [sl, ...more] = inp.operation.slots!
    expect(more).toEqual([])
    expect(sl!.openA && sl!.openB).toBe(true)
    expect(sl!.finish?.offset).toBeCloseTo(0.14, 9)
    // clipped to the stock: the centre line ends R + 0.5 past each stock edge, no farther
    const xs = [sl!.a[0], sl!.b[0]].sort((p, q) => p - q)
    expect(xs[0]).toBeCloseTo(-3.61, 9)
    expect(xs[1]).toBeCloseTo(103.61, 9)
    expect(sl!.a[1]).toBeCloseTo(Y, 9)
    // the worker's schema keeps the finishing loop (the app generates through it)
    const parsed = RegionPocketInputSchema.parse(inp)
    expect(parsed.operation.slots).toEqual(inp.operation.slots)
  })

  it('every level cuts the full width once along the centre line, zigzag, no caps, no lifts', async () => {
    const { inp, tp } = await slot()
    const rough = moves(tp, 'rough')
    const levels = tp.passes.filter((p) => p.kind === 'rough').length
    expect(levels).toBe(35)
    // below the top: only feeds on the centre line (traverses and step-downs past the edge)
    const cuts = rough.filter((m) => m.kind !== 'rapid' && xyz(m)[2]! < -1e-9)
    for (const m of cuts) expect(xyz(m)[1]).toBeCloseTo(Y, 9)
    // DF165: a level's run along the slot is split where its feed changes (the ends past the
    // stock edges feed by their engagement): the pieces of one run share its Z and direction
    const run = (i: number) =>
      i > 0 && Math.abs(xyz(cuts[i]!)[0]! - xyz(cuts[i - 1]!)[0]!) > 1
        ? Math.sign(xyz(cuts[i]!)[0]! - xyz(cuts[i - 1]!)[0]!)
        : 0
    const pieces = cuts.filter((_, i) => run(i) !== 0)
    const along = cuts.filter(
      (m, i) =>
        run(i) !== 0 &&
        !(run(i - 1) === run(i) && Math.abs(xyz(cuts[i - 1]!)[2]! - xyz(m)[2]!) <= 1e-9),
    )
    expect(along).toHaveLength(levels)
    const first = Math.sign(xyz(along[0]!)[0]! - 50)
    expect(along.map((m) => Math.sign(xyz(m)[0]! - 50))).toEqual(
      Array.from({ length: levels }, (_, k) => (k % 2 === 0 ? first : -first)),
    )
    // step-downs only past the stock edges, the tool's disc wholly in air
    for (const m of cuts.filter((x) => !pieces.includes(x))) {
      const x = xyz(m)[0]!
      expect(x < -inp.tool.diameter / 2 || x > 100 + inp.tool.diameter / 2).toBe(true)
    }
    // no retract between levels (DF164 (2)): Z never rises in the roughing after the approach
    const start = rough.findIndex((m) => m.kind !== 'rapid')
    let z = Infinity
    for (const m of rough.slice(start)) {
      expect(m.kind).not.toBe('rapid')
      expect(xyz(m)[2]!).toBeLessThanOrEqual(z + 1e-9)
      z = xyz(m)[2]!
    }
    // the finishing loop: both walls, 0.14 off the centre line
    const fin = moves(tp, 'finish').filter((m) => m.kind !== 'rapid' && xyz(m)[2]! < -1e-9)
    expect(fin.length).toBeGreaterThan(0)
    for (const m of fin) expect(Math.abs(xyz(m)[1]! - Y)).toBeLessThanOrEqual(0.14 + 1e-9)
  })

  it('cuts the slot to the floor, nothing outside it; no move meets more than the stepdown', async () => {
    const { inp, tp } = await slot()
    const { onZ, depth } = inp.operation
    const c0 = expectOk(region2d.offset(SLOT, inp.tool.diameter / 2))
    const cov = regionCoverage(SLOT, c0, tp, inp.tool, { length: 100, width: 60 }, onZ - depth)
    expect(cov.gouge).toBe(0)
    expect(cov.belowFloor).toBe(0)
    expect(cov.leftover).toBeLessThan(0.05)
    const withSlot = { ...inp, operation: { ...inp.operation, region: SLOT } }
    expect(
      pocketDeepCuts(tp, withSlot, { heightmap: new Heightmap(100, 60, 0.25), origin: [0, 0] }),
    ).toEqual([])
  })

  it('takes less than half the time of the ring (1387 s before DF164)', async () => {
    const { tp } = await slot()
    expect(tp.stats.estimatedSeconds).toBeLessThan(650)
    expect(tp.stats.estimatedSeconds).toBeGreaterThan(500)
  })
})

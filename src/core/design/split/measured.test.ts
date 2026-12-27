// @module-tag heavy
// Split lines are measured from the part (C2, SP1, SP3): the pieces of a part in a larger stock
// are those of the same part on a block of its own size, and measured on the evaluated meshes and
// on the replayed gCode they are the design. Spec: docs/modes/split-parts.md#cases
import { beforeAll, describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { createInProcessWorkers } from '../../commands/jobs'
import { uiSource } from '../../commands/testing'
import { regionContains } from '../../geometry/2d/measure'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { evaluatePart, type PartEvaluation } from '../../geometry/evaluate'
import { loadManifold } from '../../geometry/manifold'
import type { SolidKernel } from '../../geometry/solid-port'
import { nodeManifoldSource } from '../../geometry/testing/node-wasm'
import { loadPlan } from '../../plan/plan'
import { planSetup } from '../../plan/plan.fixture'
import { replayRapids } from '../../post/links-replay.fixture'
import { exportPlan } from '../../post/plan-export'
import { createToolpathCache } from '../../toolpath/cache'
import { toolpathTool } from '../../toolpath/inputs'
import { designSetup, type DesignSetup } from '../design.fixture'
import { loadPart, partGeometryInput } from '../load'
import type { PartDTO } from '../part.dto'
import { LARGE_STOCK, measuredCommands, PANEL_FRAME, SPLITS } from './measured.fixture'
import { inside, lcg, topAt } from './mesh.fixture'
import { planPieces } from './pieces'
import { splitSource } from './source'
import { PANEL_STOCK } from './split.fixture'

const region2d = nodeRegion2d()
let kernel: SolidKernel

beforeAll(async () => {
  kernel = expectOk(await loadManifold(nodeManifoldSource()))
})

const mm = (q: { exact: { num: string; den: string } }) =>
  Number(BigInt(q.exact.num)) / Number(BigInt(q.exact.den))

const pieces = (s: DesignSetup): PartDTO[] =>
  Object.values(s.d.doc.parts).filter((p) => p.derivedFrom?.partId === s.partId)

const records = (s: DesignSetup) => pieces(s).map((p) => [p, s.d.doc.snapshots[p.stock]!.values])

async function part(stock: object, frame: object | undefined, commands = measuredCommands) {
  const s = await designSetup({ stock, services: { region2d } })
  if (frame !== undefined) await s.run('design.part.update', { partId: s.partId, frame })
  for (const [name, args] of commands(s.partId)) await s.run(name, args)
  return s
}

function evaluate(s: DesignSetup, partId: string): PartEvaluation {
  const input = expectOk(partGeometryInput(s.d.doc, partId, region2d))
  return expectOk(kernel.withSolids((solids) => evaluatePart(input, solids, undefined, region2d)))
}

describe('a part in a larger stock is split like a part that is its stock', () => {
  it.each(Object.entries(SPLITS))('%s', async (_, split) => {
    const own = await part(PANEL_STOCK, undefined)
    await own.run('design.split.set', { partId: own.partId, split })
    const wanted = records(own)
    expect(wanted.length).toBeGreaterThan(1)
    for (const frame of [PANEL_FRAME, { ...PANEL_FRAME, at: ['10', '75'] }]) {
      const s = await part(LARGE_STOCK, frame)
      await s.run('design.split.set', { partId: s.partId, split })
      expect(records(s)).toEqual(wanted)
      // moved in the stock: no piece changes
      const before = pieces(s)
      const at = ['5', '3']
      await s.run('design.part.update', { partId: s.partId, frame: { ...PANEL_FRAME, at } })
      expect(pieces(s)).toEqual(before)
    }
  })

  it('without an outline the pieces end at the part, not at its stock', async () => {
    const bare = (partId: string) => measuredCommands(partId).slice(0, -1)
    const own = await part(PANEL_STOCK, undefined, bare)
    const s = await part(LARGE_STOCK, PANEL_FRAME, bare)
    for (const x of [own, s])
      await x.run('design.split.set', { partId: x.partId, split: SPLITS['butt'] })
    expect(records(s)).toEqual(records(own))
  })

  it('a line outside the part is refused, with the part as its range', async () => {
    const s = await part(LARGE_STOCK, PANEL_FRAME)
    const e = await s.fail(
      'design.split.set',
      { partId: s.partId, split: { lines: [{ axis: 'x', at: '640' }] } },
      'model.invariant',
    )
    expect(e.issues).toMatchObject([{ rule: 'range', params: { min: 0, max: 610 } }])
  })

  it('a frame set on, resized on and taken off a split part', async () => {
    const own = await part(PANEL_STOCK, undefined)
    const s = await part(LARGE_STOCK, undefined)
    for (const x of [own, s])
      await x.run('design.split.set', { partId: x.partId, split: SPLITS['butt'] })
    await s.run('design.part.update', { partId: s.partId, frame: { size: ['650', '450'] } })
    await s.run('design.part.update', { partId: s.partId, frame: PANEL_FRAME })
    expect(records(s)).toEqual(records(own))
    await s.run('design.part.update', { partId: s.partId, frame: null })
    expect(pieces(s)).toHaveLength(2)
  })
})

describe('put together again the pieces are the part, measured on the meshes', () => {
  it.each([
    ['centred', PANEL_FRAME, [45, 45]],
    ['at a position', { ...PANEL_FRAME, at: ['10', '75'] }, [10, 75]],
  ] as const)('%s', async (_, frame, corner) => {
    const s = await part(LARGE_STOCK, frame)
    await s.run('design.split.set', {
      partId: s.partId,
      split: {
        lines: [
          { axis: 'x', at: '305' },
          { axis: 'y', at: '205' },
        ],
      },
    })
    // the source is evaluated in its stock: the part's corner lies at `corner`
    const source = evaluate(s, s.partId)
    const l = expectOk(loadPart(s.d.doc, s.partId, 'test'))
    const planned = expectOk(planPieces(l, l.dto.split!, region2d))
    expect(planned.pieces).toHaveLength(4)
    const random = lcg(23)
    let cut = 0
    let solid = 0
    for (const plan of planned.pieces) {
      const piece = pieces(s).find((p) => p.derivedFrom!.index === plan.n)!
      const off = piece.offset!.map(mm)
      const e = evaluate(s, piece.id)
      const { bounds } = plan.cell
      for (let k = 0; k < 1500; k++) {
        const x = bounds.min[0] + random() * (bounds.max[0] - bounds.min[0])
        const y = bounds.min[1] + random() * (bounds.max[1] - bounds.min[1])
        const z = -18 * (0.01 + 0.98 * random())
        if (!regionContains(plan.cell.region, [x, y])) continue
        const want = inside(source, [x + corner[0], y + corner[1], z])
        const got = inside(e, [x + off[0]!, y + off[1]!, z + off[2]!])
        expect([plan.n, x, y, z, got]).toEqual([plan.n, x, y, z, want])
        if (want) solid++
        else cut++
      }
    }
    expect(solid).toBeGreaterThan(3000)
    expect(cut).toBeGreaterThan(50)
  })
})

describe('the replayed programs of the pieces cut the part', () => {
  const STOCK = { ...PANEL_STOCK, length: '240', width: '140', thickness: '12' }
  const FRAME = { size: ['200', '100'], at: ['30', '15'] }
  const rectangle = (center: string[], length: string, width: string, more = {}) => ({
    kind: 'rectangle',
    center,
    length,
    width,
    cornerRadius: '4',
    ...more,
  })
  const commands = (partId: string): [string, object][] => [
    ['design.drilling.add', { partId, center: ['25', '30'], diameter: '6', bottom: 'through' }],
    ['design.drilling.add', { partId, center: ['170', '75'], diameter: '6', bottom: 'through' }],
    [
      'design.pocket.add',
      { partId, shape: rectangle(['95', '60'], '50', '20', { rotation: '25°' }), depth: '4' },
    ],
    [
      'design.pocket.add',
      { partId, shape: rectangle(['60', '25'], '24', '14', { rotation: '10°' }), depth: '3' },
    ],
    [
      'design.clones.add',
      {
        partId,
        source: { operationIds: ['pocket2'] },
        rows: [{ kind: 'mirror', flip: 'u', at: '100' }],
      },
    ],
    [
      'design.pocket.add',
      { partId, on: 'stock.bottom', shape: rectangle(['155', '35'], '30', '16'), depth: '5' },
    ],
    [
      'design.profile.add',
      {
        partId,
        shape: rectangle(['100', '50'], '190', '90'),
        slotWidth: '6',
        tabs: { count: '4', width: '6', thickness: '2' },
      },
    ],
  ]

  it('top and bottom, both pieces', async () => {
    const svc = {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    }
    const s = await planSetup({ part: false, services: svc, stock: STOCK })
    await s.run('design.part.update', { partId: s.partId, frame: FRAME })
    for (const [name, args] of commands(s.partId)) await s.run(name, args)
    await s.run('design.split.set', {
      partId: s.partId,
      split: { lines: [{ axis: 'x', at: '100' }] },
    })
    await s.run('project.apply', {})
    const source = evaluate(s, s.partId)
    const l = expectOk(loadPart(s.d.doc, s.partId, 'test'))
    const planned = expectOk(planPieces(l, l.dto.split!, region2d))
    expect(splitSource(l).stock.length.canonical).toBe(200)
    // the source seen from below: its mesh turned over in Z
    const flipped = {
      indices: source.indices,
      positions: source.positions.map((v, i) => (i % 3 === 2 ? -12 - v : v)),
    }
    const random = lcg(29)
    let sides = 0
    for (const plan of planned.pieces) {
      const piece = pieces(s).find((p) => p.derivedFrom!.index === plan.n)!
      const off = piece.offset!.map(mm)
      const planId = await s.create({ partId: piece.id, machineLibraryItemId: s.machineId })
      const { jobId } = expectOk(
        await s.d.dispatch('plan.toolpath.generate', { planId }, uiSource()),
      ).value as { jobId: string }
      expectOk(await s.d.job(jobId).unwrap().result)
      const loaded = expectOk(loadPlan(s.d.doc, planId, 'test'))
      const blank = [
        loaded.stock.length.canonical,
        loaded.stock.width.canonical,
        loaded.stock.thickness.canonical,
      ] as const
      for (const setup of s.plan(planId).setups) {
        const e = expectOk(await exportPlan(s.d.doc, planId, svc as never, { setupId: setup.id }))
        const used = [...new Set(setup.operations.map((o) => o.tool!))]
        const r = await replayRapids(e, loaded.machine.unwrap(), {
          tools: used.map((id) => toolpathTool(loaded.tools.get(id)!, id)),
          stock: blank,
          clearance: 1000,
          margin: 0,
        })
        const below = setup.direction === '-z'
        sides++
        const design = below ? flipped : source
        const at = (x: number, y: number) => topAt(design, x + 30, y + 15)
        const { bounds } = plan.cell
        let lowered = 0
        for (let k = 0; k < 1500; k++) {
          const x = bounds.min[0] + random() * (bounds.max[0] - bounds.min[0])
          const y = bounds.min[1] + random() * (bounds.max[1] - bounds.min[1])
          const want = at(x, y)
          // clear of every wall, and of the piece's own edge
          const near = [-0.5, 0, 0.5].flatMap((dx) => [-0.5, 0, 0.5].map((dy) => [dx, dy] as const))
          if (
            near.some(
              ([dx, dy]) =>
                at(x + dx, y + dy) !== want || !regionContains(plan.cell.region, [x + dx, y + dy]),
            )
          )
            continue
          const u = x + off[0]!
          const v = below ? blank[1] - (y + off[1]!) : y + off[1]!
          const hm = r.heightmap
          const got = hm.z[Math.floor(v / hm.cell) * hm.nx + Math.floor(u / hm.cell)]!
          const what = `piece ${plan.n} ${below ? 'bottom' : 'top'} at ${x}, ${y}`
          // (a hole through is drilled from one side)
          if (want === undefined) expect(got <= -12 || below, what).toBe(true)
          else expect(got, what).toBeCloseTo(want, 2)
          if (got < -1) lowered++
        }
        expect(lowered).toBeGreaterThan(5)
      }
    }
    expect(sides).toBe(3)
  }, 120_000)
})

// @module-tag heavy
// The `rough` pass of a round bevel (hardening DF954): a flat end mill cuts terraces before the V-bit
// on the rim of a round pocket, a hole and a hole's own countersink, as along a general edge. What
// both leave is swept on a heightmap against the cone written by hand, on a slope against the
// evaluated part (`overPart`).
// Spec: docs/modes/edge-chamfers.md#round-bevels-df954
import { describe, expect, it } from 'vitest'
import { toolpathTool } from '../toolpath/inputs'
import type { Toolpath, ToolpathTool } from '../toolpath/model'
import { Heightmap } from '../toolpath/testing/oracles'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { cut, overPart, pocket, rect, round, vbit, type Run } from './chamfer-walls.fixture'
import { machiningDTO } from './passes/roughing'
import { loadPlan } from './plan'
import { addRoughPass } from './plan.fixture'
import { tiltedPlan } from './tilted.fixture'

const CELL = 0.1
/** A 90° V-bit whose flutes end just above its cone. */
const short = (diameter: string) => ({ ...vbit(diameter), fluteLength: '5' })

type Made = Awaited<ReturnType<typeof cut>>

/** The roughing of `r`'s chamfer: its toolpath and end mill. */
async function roughing(r: Made): Promise<{ toolpath: Toolpath; mill: ToolpathTool; id: string }> {
  const { setup: s, planId } = r as Required<Made>
  const id = `${r.planOperationId}_rough`
  const { jobId } = expectOk(
    await s.d.dispatch('plan.toolpath.generate', { planId, planOperationIds: [id] }, uiSource()),
  ).value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const { toolpath } = s.query('plan.toolpath.get', { planId, planOperationId: id }) as {
    toolpath: Toolpath
  }
  const op = machiningDTO(s.plan(planId))
    .setups.flatMap((x) => x.operations)
    .find((o) => o.id === id)!
  const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
  return { toolpath, mill: toolpathTool(plan.tools.get(op.tool!)!, op.tool!), id }
}

const roughed = (r: Made) =>
  r
    .setup!.plan(r.planId!)
    .setups.flatMap((x) => x.passes)
    .filter((p) => p.type === 'rough')

/**
 * The bevels round `centers` from Ø `from` out to Ø `to` (45°) in stock of 100 × 60, the holes cut:
 * the least and most that stands above the cone after each of `paths` in turn, and the least over
 * what a roughing leaves of the stock (0.2 mm square to the cone, up to the face).
 */
function above(
  centers: readonly (readonly [number, number])[],
  from: number,
  to: number,
  paths: readonly (readonly [Toolpath, ToolpathTool])[],
) {
  const map = new Heightmap(100, 60, CELL)
  const width = (to - from) / 2
  const into = new Float64Array(map.nx * map.ny)
  for (let b = 0; b < map.ny; b++)
    for (let a = 0; a < map.nx; a++) {
      const [x, y] = map.center(a, b)
      const k = b * map.nx + a
      into[k] = Math.min(...centers.map(([u, v]) => Math.hypot(x - u, y - v))) - from / 2
      map.z[k] = into[k]! < 0 ? -20 : 0
    }
  return paths.map(([tp, tool]) => {
    map.sweep(tool, tp, 0.05)
    let [least, most, kept] = [Infinity, -Infinity, Infinity]
    for (let k = 0; k < into.length; k++) {
      const d = into[k]!
      if (d < 0 || d > width + 1) continue
      const over = map.z[k]! - Math.min(0, d - width)
      least = Math.min(least, over)
      if (d >= width) continue
      most = Math.max(most, over)
      kept = Math.min(kept, over - Math.min(0.2 * Math.SQRT2, width - d))
    }
    return { least, most, kept }
  })
}

const rough = (s: Parameters<typeof addRoughPass>[0], planId: string) =>
  addRoughPass(
    s,
    planId,
    s
      .plan(planId)
      .setups.flatMap((x) => x.operations)
      .filter((o) => o.designOperationIds.some((d) => /edgeBreak|_countersink|_chamfer/.test(d)))
      .map((o) => o.id),
  )

describe('a round bevel roughed with a flat end mill (DF954)', () => {
  it("a hole's own countersink: terraces off the cone, then the V-bit along its side", async () => {
    const r = await cut(
      'hole1_countersink',
      short('6.35'),
      (run, partId) =>
        run('design.hole.add', {
          partId,
          type: 'countersink',
          fastener: 'M6',
          on: 'stock.top',
          center: ['50', '30'],
        }),
      {},
      rough,
    )
    expect(r.errors).toEqual([])
    expect(roughed(r)).toHaveLength(1)
    const first = await roughing(r)
    expect(first.mill.type).toBe('flatEndMill')
    const [afterRough, after] = above([[50, 30]], 6.6, 13.84, [
      [first.toolpath, first.mill],
      [r.toolpath!, r.mill],
    ])
    expect(afterRough!.kept).toBeGreaterThan(-0.02)
    expect(after!.least).toBeGreaterThan(-0.02)
    expect(after!.most).toBeLessThan(CELL)
  })

  it.each([
    ['a round pocket', 'pocket1', 16],
    ['a hole', 'drill1', 10],
  ] as const)('an edge break on %s: the same', async (_n, of, d) => {
    const r = await cut(
      'edgeBreak1_edge1',
      vbit('6'),
      async (run: Run, partId) => {
        if (of === 'pocket1') await pocket(run, partId, round([50, 30], String(d)), '8')
        else
          await run('design.drilling.add', {
            partId,
            on: 'stock.top',
            center: ['50', '30'],
            diameter: String(d),
          })
        await run('design.edgeBreak.add', { partId, width: '4', targets: [{ edgeOf: of }] })
      },
      {},
      rough,
    )
    expect(r.errors).toEqual([])
    const first = await roughing(r)
    const [afterRough, after] = above([[50, 30]], d, d + 8, [
      [first.toolpath, first.mill],
      [r.toolpath!, r.mill],
    ])
    expect(afterRough!.kept).toBeGreaterThan(-0.02)
    expect(after!.least).toBeGreaterThan(-0.02)
    expect(after!.most).toBeLessThan(CELL)
  })

  it('on a slope: neither tool enters the part, the bevel is whole', async () => {
    const r = await cut(
      'edgeBreak1_edge1',
      vbit('6'),
      async (run, partId) => {
        await run('design.plane.set', { partId, hinge: 'vMin', angle: '4°' })
        await run('design.facing.add', { partId, depth: '1', slope: 'plane1' })
        // a flat floor to touch off on
        await pocket(run, partId, rect([85, 45], '12', '12'), '14', { on: 'stock.top' })
        await pocket(run, partId, round([45, 28], '18'), '14', { on: 'stock.top' })
        await run('design.edgeBreak.add', { partId, width: '4', targets: [{ edgeOf: 'pocket2' }] })
      },
      {},
      rough,
    )
    expect(r.errors).toEqual([])
    const first = await roughing(r)
    const own = { ...r, ...first, planOperationId: first.id } as Made
    expect(overPart(own, 'edgeBreak1_edge1', 4).below).toBeLessThan(-0.1)
    const over = overPart(r, 'edgeBreak1_edge1', 4, 4)
    expect(over.below).toBeLessThan(0.03)
    expect(over.left).toBeLessThan(0.03)
  })

  it('several holes in one group: each is roughed', async () => {
    const centers = [
      [30, 30],
      [60, 30],
    ] as const
    const r = await cut(
      'edgeBreak1_edge1',
      vbit('6'),
      async (run, partId) => {
        for (const c of centers) await pocket(run, partId, round(c, '14'), '8')
        await run('design.edgeBreak.add', {
          partId,
          width: '4',
          targets: [{ edgeOf: 'pocket1' }, { edgeOf: 'pocket2' }],
        })
      },
      {},
      rough,
    )
    expect(r.errors).toEqual([])
    const first = await roughing(r)
    const [afterRough, after] = above(centers, 14, 22, [
      [first.toolpath, first.mill],
      [r.toolpath!, r.mill],
    ])
    expect(afterRough!.kept).toBeGreaterThan(-0.02)
    expect(after!.least).toBeGreaterThan(-0.02)
    expect(after!.most).toBeLessThan(CELL)
  })

  it('a group with an edge that takes no roughing: that one keeps all its V-bit rings', async () => {
    // the depths the V-bit cuts along the front of the stock
    const front = async (targets: readonly object[]) => {
      const r = await cut('edgeBreak1_edge1', vbit('6'), async (run, partId) => {
        await pocket(run, partId, rect([50, 30], '40', '20', { cornerRadius: '6' }), '8')
        await run('design.edgeBreak.add', { partId, width: '4', targets })
      })
      const { toolpath } =
        r.toolpath !== undefined && r.sharp === 0 ? r : expect.fail(r.errors.join())
      const depths = toolpath!.passes.flatMap((p) =>
        p.moves.flatMap((m) => ('to' in m && m.role === 'cut' && m.to[1] < 5 ? [m.to] : [])),
      )
      return {
        depths: [...new Set(depths.map(([, y, z]) => `${y.toFixed(2)} ${z.toFixed(3)}`))].sort(),
        roughed: roughed(r),
      }
    }
    const alone = await front([{ edgeOf: 'stock.top' }])
    expect(alone.roughed).toHaveLength(0)
    expect(alone.depths.length).toBeGreaterThan(1)
    const both = await front([{ edgeOf: 'pocket1' }, { edgeOf: 'stock.top' }])
    expect(both.roughed).toHaveLength(1)
    expect(both.depths).toEqual(alone.depths)
  })

  it('on a user plane: both tools go round one axis, below the plane', async () => {
    const t = await tiltedPlan({
      extra: async (run, partId) => {
        await run('library.tool.add', {
          values: {
            ...vbit('6'),
            overallLength: '100',
            fluteCount: '2',
            toolMaterial: 'carbide',
          },
        })
        await run('design.facing.add', { partId, on: 'plane1', depth: '0' })
        await run('design.hole.add', {
          partId,
          type: 'countersink',
          fastener: 'M6',
          on: 'plane1',
          center: ['78', '45'],
        })
      },
    })
    const view = t.d.doc.plans[t.planId]!
    const op = view.setups
      .flatMap((x) => x.operations)
      .find((o) => o.designOperationIds.includes('hole1_countersink'))!
    // where the rings turn round, and how deep
    const rings = async (id: string) => {
      const { jobId } = (await t.run('plan.toolpath.generate', {
        planId: t.planId,
        planOperationIds: [id],
      })) as { jobId: string }
      expectOk(await t.d.job(jobId).unwrap().result)
      const { toolpath } = expectOk(
        t.d.query('plan.toolpath.get', { planId: t.planId, planOperationId: id }, uiSource()),
      ).value as { toolpath: Toolpath }
      const arcs = toolpath.passes.flatMap((p) => p.moves.filter((m) => m.kind === 'arc'))
      return {
        round: new Set(arcs.map((m) => m.center.map((v) => v.toFixed(2)).join())),
        z: Math.min(...arcs.map((m) => m.to[2])),
      }
    }
    const [first, last] = [await rings(`${op.id}_rough`), await rings(op.id)]
    expect(first.round.size).toBe(1)
    expect(last.round).toEqual(first.round)
    // the terraces end above the bevel's foot, the V-bit's point 0.5 mm below it
    expect(first.z).toBeGreaterThan(-3.62)
    expect(last.z).toBeCloseTo(-4.12, 2)
  })

  it('an end mill as wide as the hole has no air to enter: an error before anything is cut', async () => {
    const r = await cut(
      'edgeBreak1_edge1',
      vbit('6'),
      async (run, partId) => {
        await run('design.drilling.add', {
          partId,
          on: 'stock.top',
          center: ['50', '30'],
          diameter: '6',
        })
        await run('design.edgeBreak.add', { partId, width: '4', targets: [{ edgeOf: 'drill1' }] })
      },
      {},
      async (s, planId) => {
        await rough(s, planId)
        const setups = () => s.plan(planId).setups
        const pass = setups()
          .flatMap((x) => x.passes)
          .find((p) => p.type === 'rough')!
        // the automatic one fits the hole
        const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
        expect(plan.tools.get(pass.tool!)!.diameter.canonical).toBeLessThan(6)
        await s.run('plan.operation.update', {
          planId,
          planOperationId: pass.targets[0]!.op,
          passes: [{ id: pass.id, tool: s.tools.flat6 }],
        })
      },
    )
    expect(r.errors).toEqual(['roughAir'])
  })
})

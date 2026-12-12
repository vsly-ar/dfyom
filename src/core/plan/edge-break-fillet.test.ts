// @module-tag heavy
// EB6 fillets through the plan: a 100 × 60 × 12 blank, a round-over R 2 on the stock top's front
// side ("Top rounds"). With a library corner rounding end mill R 2 it is one ring at the round's
// depth; with only a ball end mill, constant-Z rings down the round. On the heightmap of either
// toolpath the front edge is the round within tolerance (the ball's within its scallop), the
// rest untouched; the exported program streams through the virtual machine.
// Spec: docs/plans/proposal-edge-finishes.md#implementation-eb6
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { uiSource } from '../commands/testing'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { len, libraryInput, num } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import { streamProgram } from '../run/grbl/sender.fixture'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import { ballEndMill, cornerRoundingMill } from '../toolpath/testing/fixtures'
import { Heightmap } from '../toolpath/testing/oracles'
import type { PlanWarning } from './checks'
import { loadPlan } from './plan'
import { opsOf, planSetup, type PlanSetup } from './plan.fixture'

const ui = uiSource()
const region2d = nodeRegion2d()

const BLANK = {
  name: 'Blank',
  shape: 'block',
  length: '100',
  width: '60',
  thickness: '12',
  material: { name: 'Oak', class: 'hardwood' },
}

const R = 2

const services = () => ({
  region2d,
  toolpaths: createToolpathCache(),
  workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
})

const tool = (values: Record<string, unknown>) =>
  libraryInput({
    fluteLength: len('10'),
    overallLength: len('50'),
    fluteCount: num('2'),
    toolMaterial: 'carbide' as const,
    presets: [],
    ...values,
  })

async function topRounds(
  withRounding: boolean,
): Promise<{ s: PlanSetup; planId: string; svc: object }> {
  const svc = services()
  const s = await planSetup({ part: false, services: svc, stock: BLANK })
  if (withRounding)
    await s.run('library.tool.add', {
      values: tool({
        name: 'Round-over R2',
        type: 'cornerRoundingMill' as const,
        diameter: len('12'),
        cornerRadius: len('2'),
        tipDiameter: len('6'),
      }),
    })
  await s.run('library.tool.add', {
    values: tool({ name: 'Ball 6', type: 'ballEndMill' as const, diameter: len('6') }),
  })
  await s.run('design.edgeBreak.add', {
    partId: s.partId,
    name: 'Top rounds',
    form: 'fillet',
    radius: String(R),
    targets: [{ edgeOf: 'stock.top', sides: [0] }],
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  return { s, planId, svc }
}

async function generate(s: PlanSetup, planId: string): Promise<Toolpath> {
  const op = opsOf(s.plan(planId)).find((o) => o.designOperationIds.includes('edgeBreak1_edge1'))!
  const { jobId } = expectOk(
    await s.d.dispatch('plan.toolpath.generate', { planId, planOperationIds: [op.id] }, ui),
  ).value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  const { toolpath } = s.query('plan.toolpath.get', { planId, planOperationId: op.id }) as {
    toolpath: Toolpath
  }
  return toolpath
}

const warnings = (s: PlanSetup, planId: string) =>
  (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings

/** The round's depth at `s` from the edge into the material: R − √(R² − (R − s)²). */
const roundDepth = (s: number) => (s >= R ? 0 : R - Math.sqrt(R * R - (R - s) ** 2))

/** The front edge's section on the heightmap against the round, mid-length: the largest error. */
function sectionError(hm: Heightmap, x = 50): number {
  let worst = 0
  for (let j = 0; j < 40; j++) {
    const y = (j + 0.5) * hm.cell
    // the cell's centre; the round is steep at the wall, so not the first 0.25 mm
    if (y < 0.25) continue
    const z = hm.z[j * hm.nx + Math.floor(x / hm.cell)]!
    worst = Math.max(worst, Math.abs(z + roundDepth(y)))
  }
  return worst
}

describe('a fillet in a plan (EB6)', () => {
  it('a corner rounding end mill: one ring R deep, the round within tolerance; the virtual machine runs it', async () => {
    const { s, planId, svc } = await topRounds(true)
    expect(warnings(s, planId).filter((w) => w.severity === 'error')).toEqual([])
    const tp = await generate(s, planId)
    // one ring (the ball's would be levels): every cutting move at the round's depth
    const zs = new Set(
      tp.passes
        .flatMap((p) => p.moves)
        .flatMap((m) => (m.kind === 'line' ? [+m.to[2].toFixed(6)] : [])),
    )
    expect([...zs].filter((z) => z < -1e-6)).toEqual([-R])
    const hm = new Heightmap(100, 60, 0.05)
    hm.sweep(cornerRoundingMill(12, R, 6), tp, 0.05)
    expect(sectionError(hm)).toBeLessThan(0.02)
    // the back edge is untouched
    expect(hm.z[Math.floor(59.9 / hm.cell) * hm.nx + 1000]).toBe(0)

    const e = expectOk(await exportPlan(s.d.doc, planId, svc as never))
    const machine = loadPlan(s.d.doc, planId, 'test').unwrap().machine.unwrap()
    const run = await streamProgram(e.lines, machine)
    expect(run.lines).toBe(e.lines.length)
  })

  it('only a ball end mill: constant-Z rings down the round, within the scallop', async () => {
    const { s, planId } = await topRounds(false)
    expect(warnings(s, planId).filter((w) => w.severity === 'error')).toEqual([])
    const tp = await generate(s, planId)
    const levels = new Set(
      tp.passes
        .flatMap((p) => p.moves)
        .flatMap((m) => (m.kind === 'line' && m.to[2] < -1e-6 ? [+m.to[2].toFixed(6)] : [])),
    )
    expect(levels.size).toBeGreaterThan(5)
    const hm = new Heightmap(100, 60, 0.05)
    hm.sweep(ballEndMill(6), tp, 0.05)
    // the default scallop (0.02 mm) plus the heightmap's cell
    expect(sectionError(hm)).toBeLessThan(0.04)
  })
})

const listed = (s: PlanSetup, planId: string) =>
  (
    s.query('plan.operation.list', { planId }) as {
      operations: { id: string; designOperationIds: string[]; strategy: Record<string, unknown> }[]
    }
  ).operations.find((o) => o.designOperationIds.includes('edgeBreak1_edge1'))!

const levels = (tp: Toolpath) =>
  new Set(
    tp.passes
      .flatMap((p) => p.moves)
      .flatMap((m) => (m.kind === 'line' && m.to[2] < -1e-6 ? [+m.to[2].toFixed(6)] : [])),
  ).size

describe('a fillet in a plan (EB7)', () => {
  it('a ball end mill’s pass resolves the scallop; a coarser one cuts fewer rings', async () => {
    const { s, planId } = await topRounds(false)
    const op = listed(s, planId)
    expect(op.strategy['scallop']).toBe(0.02)
    const fine = levels(await generate(s, planId))
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op.id,
      passes: [{ params: { scallop: '0.2' } }],
    })
    expect(listed(s, planId).strategy['scallop']).toBe(0.2)
    expect(levels(await generate(s, planId))).toBeLessThan(fine)
  })

  it('a corner rounding end mill’s pass has no scallop', async () => {
    const { s, planId } = await topRounds(true)
    expect(listed(s, planId).strategy['scallop']).toBeUndefined()
  })
})

describe('a fillet’s roughing (EB7, DF601)', () => {
  /** A 40 × 30 pocket 6 deep, its rim rounded over R `r` (a ball end mill finishes it). */
  async function pocketRound(r: string) {
    const s = await planSetup({ part: false, services: services(), stock: BLANK })
    await s.run('library.tool.add', {
      values: tool({ name: 'Ball 6', type: 'ballEndMill' as const, diameter: len('6') }),
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '40', width: '30' },
      depth: '6',
    })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      form: 'fillet',
      radius: r,
      targets: [{ edgeOf: 'pocket1' }],
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    return s
      .plan(planId)
      .setups.flatMap((x) => x.passes)
      .filter((p) => p.type === 'rough')
  }

  it('a round over 2 mm gets its roughing in a new plan; R 2 does not', async () => {
    const [pass] = await pocketRound('3')
    expect(pass?.tool).toBeDefined()
    expect(await pocketRound('2')).toEqual([])
  })
})

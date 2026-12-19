// Test-only: tiling's simulated-cut oracle (hardening DF184, T3's exit): the setups' toolpaths,
// each put back from its WCS into the setup frame by its work zero, swept into one heightmap of
// the up face, and two heightmaps compared. Not app code; headless.
// Docs: docs/modes/tiling.md#testing, docs/conventions/testing.md#fixtures
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { deg, len, libraryInput, machineValues, num } from '../library/library.fixture'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import { toolpathTool } from '../toolpath/inputs'
import type { Move, Toolpath } from '../toolpath/model'
import { Heightmap } from '../toolpath/testing/oracles'
import { evaluateOperation } from './evaluate'
import { loadPlanDTO } from './plan'
import type { PlanDTO, SetupDTO } from './plan.dto'
import type { PlanSetup } from './plan.fixture'

export const region2d = nodeRegion2d()

/** A machine of `travel` (mm, as entered) in the library; its id. */
export async function addMachine(
  s: PlanSetup,
  travel: { x: string; y: string; z?: string },
): Promise<string> {
  const values = libraryInput({
    ...machineValues(),
    travel: { x: len(travel.x), y: len(travel.y), z: len(travel.z ?? '100') },
  })
  const { kind: _k, ...m } = values as { kind?: string }
  return ((await s.run('library.machine.add', { values: m })) as { id: string }).id
}

/** A 90° V-bit without presets (the tile marks' tool). */
export async function addVBit(s: PlanSetup): Promise<void> {
  await s.run('library.tool.add', {
    values: libraryInput({
      name: 'V-bit 90',
      type: 'chamferMill' as const,
      diameter: len('6'),
      angle: deg('90'),
      fluteLength: len('8'),
      overallLength: len('50'),
      fluteCount: num('2'),
      toolMaterial: 'carbide' as const,
      presets: [],
    }),
  })
}

/** Cutting values on every operation of the plans (the test tools' presets are aluminium's). */
export async function setCutting(s: PlanSetup, planIds: readonly string[]): Promise<void> {
  const overrides = { spindleSpeed: '9000', feedRate: '300', plungeRate: '150' }
  for (const planId of planIds)
    for (const o of s.plan(planId).setups.flatMap((x) => x.operations))
      await s.run('plan.operation.update', {
        planId,
        planOperationId: o.id,
        passes: [{ feeds: { overrides } }],
      })
}

/** A setup's work zero in its frame: the corner, a point `at`, or a spot mark it zeroes on. */
export function zeroOf(plan: PlanDTO, setup: SetupDTO): [number, number] {
  const z = setup.zero
  if (z === undefined) return [0, 0]
  if ('at' in z) return [z.at[0], z.at[1]]
  if ('part' in z) throw new Error('tiling does not zero on a part corner')
  const point = setup.alignment?.find((p) => p.id === z.point)
  const source = point?.source
  if (source === undefined || !('aid' in source)) throw new Error('zero on an unknown point')
  const aid = plan.setups.flatMap((s) => s.operations).find((o) => o.id === source.aid)?.aid
  if (aid?.kind !== 'witnessMark' || !('at' in aid)) throw new Error('zero on no spot mark')
  return [aid.at[0], aid.at[1]]
}

/** A toolpath moved from its WCS into the setup frame (`+ zero`). */
function shifted(tp: Toolpath, zero: [number, number]): Toolpath {
  const [x, y] = zero
  const move = (m: Move): Move =>
    m.kind === 'drill'
      ? { ...m, at: [m.at[0] + x, m.at[1] + y] }
      : m.kind === 'arc'
        ? {
            ...m,
            to: [m.to[0] + x, m.to[1] + y, m.to[2]],
            center: [m.center[0] + x, m.center[1] + y],
          }
        : { ...m, to: [m.to[0] + x, m.to[1] + y, m.to[2]] }
  return { ...tp, passes: tp.passes.map((p) => ({ ...p, moves: p.moves.map(move) })) }
}

/** What `sweepSetups` returns: the heightmap and each setup's program. */
export interface Swept {
  readonly hm: Heightmap
  readonly programs: readonly string[]
}

/**
 * The setups' cut on a heightmap of the stock's up face (setup frame, `size` mm): every operation
 * but the aids, each setup exported (its toolpaths generated and clipped as its program has
 * them). `slim` sweeps the tools that much smaller in Ø: a cell the tool only touches (at exactly
 * its radius, where the samples of two programs fall differently) is not cut.
 */
export async function sweepSetups(
  s: PlanSetup,
  planId: string,
  setups: readonly SetupDTO[],
  size: [number, number],
  cell: number,
  slim = 0,
): Promise<Swept> {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const dto = s.plan(planId)
  const plan = expectOk(loadPlanDTO(dto, 'mm', 'test'))
  const byId = new Map(dto.setups.flatMap((x) => x.operations).map((o) => [o.id, o]))
  const hm = new Heightmap(size[0], size[1], cell)
  const programs: string[] = []
  for (const setup of setups) {
    programs.push(
      expectOk(await exportPlan(s.d.doc, planId, svc as never, { setupId: setup.id })).text,
    )
    for (const op of setup.operations) {
      if (op.source === 'aid') continue
      const original = byId.get(op.tileOf ?? op.id)!
      const tool = toolpathTool(evaluateOperation(plan, original).tool.unwrap(), op.tool ?? '')
      const tp = svc.toolpaths.last(planId, op.id)
      if (tp === undefined) continue
      const zero = zeroOf(dto, setup)
      hm.sweep({ ...tool, diameter: tool.diameter - slim }, shifted(tp.toolpath, zero), cell)
    }
  }
  return { hm, programs }
}

/** Cells of `a` cut deeper / left higher than `b` by more than `tol`, and the cells `b` cuts. */
export function compare(
  a: Heightmap,
  b: Heightmap,
  tol: number,
): { deeper: number; higher: number; cut: number } {
  let deeper = 0
  let higher = 0
  let cut = 0
  for (let i = 0; i < b.z.length; i++) {
    if (b.z[i]! < -0.01) cut++
    if (a.z[i]! < b.z[i]! - tol) deeper++
    if (a.z[i]! > b.z[i]! + tol) higher++
  }
  return { deeper, higher, cut }
}

/** The span (max − min) of an axis word over a program's G0–G3 lines (mm). */
export function programSpan(text: string, axis: 'X' | 'Y'): number {
  // every work-coordinate move, modal ones too (a tool change's "X226 Y316" to its touch-off
  // spot, IM10); not G53 machine moves, not comments
  const re = new RegExp(`^(?!G53)[^(;\\n]*?${axis}(-?[\\d.]+)`, 'gm')
  const v = [...text.matchAll(re)].map((m) => Number(m[1]))
  return Math.max(...v) - Math.min(...v)
}

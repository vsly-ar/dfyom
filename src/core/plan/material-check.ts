/**
 * The export's material check of one setup (hardening DF224): its program's moves over the
 * in-process stock, which starts from the earlier setups of the same face (tiles of the same
 * group included: what tile 1 cut is not material for tile 2), each put back from its WCS into
 * this setup's. Setups of other faces do not lower it (no in-process stock across directions, as
 * the simulated cut). Doc: docs/modes/safe-links.md#material-check-df224
 */
import { Ok, type AsyncAppResult } from '../../shared/result'
import type { Services } from '../commands/context'
import { recutUnits } from '../design/already-cut'
import { unitOfOperation } from '../design/disabled'
import { localStock } from '../geometry/face'
import type { Region2dPort } from '../geometry/2d/port'
import type { ProjectDoc } from '../project/document'
import { ensureToolpath } from '../toolpath/generate'
import { toolpathTool } from '../toolpath/inputs'
import {
  cutField,
  materialField,
  materialHits,
  type MaterialHit,
  type MaterialOperation,
} from '../toolpath/material-check'
import type { Move, Toolpath, Vec2 } from '../toolpath/model'
import type { ToolpathCache } from '../toolpath/cache'
import { fromWcs, setupWcs, toWcs, type SetupWcs } from '../toolpath/wcs'
import { stockSizeOf } from './aids'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import type { LoadedPlan } from './plan'

type Frame = PlanOperationInput['setup']

function wcsOf(plan: LoadedPlan, s: Frame): SetupWcs {
  return (
    setupWcs(s.direction, s.rotation, stockSizeOf(plan), s.zero) ?? {
      rotation: 0,
      size: [0, 0],
    }
  )
}

/** A toolpath from one setup's WCS into another's of the same face. */
function reframe(tp: Toolpath, from: SetupWcs, to: SetupWcs): Toolpath {
  const p = (q: Vec2): Vec2 => toWcs(fromWcs(q, from), to)
  const move = (m: Move): Move => {
    switch (m.kind) {
      case 'drill':
        return { ...m, at: p(m.at) }
      case 'arc': {
        const [x, y] = p([m.to[0], m.to[1]])
        // a mirror never happens between setups of one face: turns keep the arc's sense
        return { ...m, to: [x, y, m.to[2]], center: p(m.center) }
      }
      default: {
        const [x, y] = p([m.to[0], m.to[1]])
        return { ...m, to: [x, y, m.to[2]] }
      }
    }
  }
  return { ...tp, passes: tp.passes.map((x) => ({ ...x, moves: x.moves.map(move) })) }
}

/**
 * The material hits of a setup's program. `all`: the setup's inputs in order; `paths` their
 * final toolpaths (links included) or undefined where not in the program (cut, before a resume,
 * empty in a tile): those only lower the field.
 */
export async function setupMaterialHits(
  doc: ProjectDoc,
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  paths: readonly (Toolpath | undefined)[],
  generated: readonly Toolpath[],
  services: Pick<Services, 'workers'> & { readonly toolpaths: ToolpathCache },
  signal: AbortSignal,
  region2d?: Region2dPort,
): AsyncAppResult<MaterialHit[]> {
  const first = all[0]
  if (first === undefined) return Ok([])
  const here = wcsOf(plan, first.setup)
  const index = plan.setups.findIndex((s) => s.id === first.setup.id)
  const before: { tool: MaterialOperation['tool']; toolpath: Toolpath }[] = []
  for (const s of plan.setups.slice(0, Math.max(0, index))) {
    const ins = planOperationInputs(
      doc,
      plan.dto.id,
      s.operations.map((o) => o.id),
      region2d,
    )
    // an earlier setup that cannot be generated: its cut is unknown, so nothing is checked
    if (ins.isErr()) return Ok([])
    for (const input of ins.unwrap()) {
      if (input.setup.direction !== first.setup.direction) continue
      const tp = await ensureToolpath(
        services.toolpaths,
        services.workers,
        input,
        { signal, progress: () => undefined },
        region2d,
      )
      if (tp.isErr()) return Ok([])
      before.push({
        tool: toolpathTool(input.tool, input.toolSnapshotId),
        toolpath: reframe(tp.unwrap().toolpath, wcsOf(plan, input.setup), here),
      })
    }
  }
  // DF135 C4: a recut unit starts from its as-cut state, which the field does not hold (an
  // as-cut Line or chamfer has no region): it lowers the field, it is not checked
  const part = plan.dto.design.part
  const recut = recutUnits(part)
  const recutOp = (input: PlanOperationInput) =>
    recut.size > 0 && input.operations.some((o) => recut.has(unitOfOperation(part, o.id)))
  const ops: MaterialOperation[] = all.map((input, i) => {
    const path = paths[i]
    return {
      tool: toolpathTool(input.tool, input.toolSnapshotId),
      toolpath: path ?? generated[i]!,
      ...(path === undefined || recutOp(input) ? { skip: true } : {}),
    }
  })
  const face = localStock(first.setup.direction, stockSizeOf(plan))
  const stock: [number, number] =
    first.setup.rotation % 180 !== 0 ? [face.width, face.length] : [face.length, face.width]
  const zero = first.setup.zero ?? [0, 0]
  const radius = Math.max(
    ...ops.map((o) => o.tool.diameter / 2),
    ...before.map((b) => b.tool.diameter / 2),
  )
  const field = materialField(
    stock,
    [-zero[0], -zero[1]],
    [...ops.map((o) => o.toolpath), ...before.map((b) => b.toolpath)],
    radius,
  )
  for (const b of before) cutField(field, b.tool, b.toolpath)
  return Ok(materialHits(field, ops))
}

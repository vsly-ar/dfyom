/**
 * The material check of one setup (hardening DF224, by move role since DF225 T1): its program's
 * moves over the in-process stock, which starts from the earlier setups of the same face (tiles
 * of the same group included: what tile 1 cut is not material for tile 2), each put back from its
 * WCS into this setup's. Setups of other faces do not lower it (no in-process stock across
 * directions, as the simulated cut). The export runs it (`setupMaterialCheck`, errors
 * `plan.travel.collision` and `plan.check`, warning `plan.travel.engagement`); Plan shows the same
 * result as setup findings once every toolpath it needs is current (`currentSetupMaterial`,
 * `materialFindings`). Doc: docs/modes/safe-links.md#material-check-df224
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
  ENGAGEMENT_VOLUME,
  materialCheck,
  materialField,
  TRAVEL_MARGIN,
  type MaterialCheck,
  type MaterialEngagement,
  type MaterialHit,
  type MaterialOperation,
} from '../toolpath/material-check'
import type { Move, Toolpath, Vec2 } from '../toolpath/model'
import type { ToolpathCache } from '../toolpath/cache'
import type { SetupLinks } from '../toolpath/links'
import { fromWcs, setupWcs, toWcs, type SetupWcs } from '../toolpath/wcs'
import { stockSizeOf } from './aids'
import type { PlanWarning } from './checks'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'

type Frame = PlanOperationInput['setup']

/** An earlier setup's toolpath, in its own WCS. */
interface Before {
  readonly input: PlanOperationInput
  readonly toolpath: Toolpath
}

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

const EMPTY: MaterialCheck = { hits: [], engagements: [] }

/**
 * The check over a setup's program. `all`: the setup's inputs in order; `paths` their final
 * toolpaths (links included) or undefined where not in the program (cut, before a resume, empty
 * in a tile): those only lower the field; `before`: the earlier setups' toolpaths in order.
 */
function checkSetup(
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  paths: readonly (Toolpath | undefined)[],
  generated: readonly Toolpath[],
  before: readonly Before[],
): MaterialCheck {
  const first = all[0]
  if (first === undefined) return EMPTY
  const here = wcsOf(plan, first.setup)
  const earlier = before
    .filter((b) => b.input.setup.direction === first.setup.direction)
    .map((b) => ({
      tool: toolpathTool(b.input.tool, b.input.toolSnapshotId),
      toolpath: reframe(b.toolpath, wcsOf(plan, b.input.setup), here),
    }))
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
    ...earlier.map((b) => b.tool.diameter / 2),
  )
  const field = materialField(
    stock,
    [-zero[0], -zero[1]],
    [...ops.map((o) => o.toolpath), ...earlier.map((b) => b.toolpath)],
    radius,
  )
  for (const b of earlier) cutField(field, b.tool, b.toolpath)
  return materialCheck(field, ops)
}

/**
 * The export's check of a setup's program (see `checkSetup`): the earlier setups' toolpaths are
 * generated where stale. An earlier setup that cannot be generated leaves its cut unknown, so
 * nothing is checked.
 */
export async function setupMaterialCheck(
  doc: ProjectDoc,
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  paths: readonly (Toolpath | undefined)[],
  generated: readonly Toolpath[],
  services: Pick<Services, 'workers'> & { readonly toolpaths: ToolpathCache },
  signal: AbortSignal,
  region2d?: Region2dPort,
): AsyncAppResult<MaterialCheck> {
  const first = all[0]
  if (first === undefined) return Ok(EMPTY)
  const index = plan.setups.findIndex((s) => s.id === first.setup.id)
  const before: Before[] = []
  for (const s of plan.setups.slice(0, Math.max(0, index))) {
    const ins = planOperationInputs(
      doc,
      plan.dto.id,
      s.operations.map((o) => o.id),
      region2d,
    )
    if (ins.isErr()) return Ok(EMPTY)
    for (const input of ins.unwrap()) {
      if (input.setup.direction !== first.setup.direction) continue
      const tp = await ensureToolpath(
        services.toolpaths,
        services.workers,
        input,
        { signal, progress: () => undefined },
        region2d,
      )
      if (tp.isErr()) return Ok(EMPTY)
      before.push({ input, toolpath: tp.unwrap().toolpath })
    }
  }
  return Ok(checkSetup(plan, all, paths, generated, before))
}

// ── Plan findings ─────────────────────────────────────────────────────────────────────────

const CACHE_SIZE = 16
const cache = new Map<string, { paths: readonly Toolpath[]; check: MaterialCheck }>()

/**
 * The check of a setup for Plan's findings, from the toolpath cache and the setup's current
 * links (`currentSetupLinks`; undefined with full retraction); undefined until every toolpath of
 * the setup and of the earlier setups of its face is current. Cached by the toolpath objects (the
 * toolpath and links caches hand out one object per hash), like the links.
 */
export function currentSetupMaterial(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
  links: SetupLinks | undefined,
): MaterialCheck | undefined {
  const own = inputs.filter((i) => i.setup.id === setup.id)
  if (own.length === 0 || own.length !== setup.operations.length) return undefined
  const generated: Toolpath[] = []
  for (const i of own) {
    const tp = toolpaths.get(i.inputHash)
    if (tp === undefined) return undefined
    generated.push(tp)
  }
  const index = plan.setups.findIndex((s) => s.id === setup.id)
  const earlierIds = new Set(plan.setups.slice(0, Math.max(0, index)).map((s) => s.id))
  const before: Before[] = []
  for (const input of inputs) {
    if (!earlierIds.has(input.setup.id) || input.setup.direction !== own[0]!.setup.direction)
      continue
    const tp = toolpaths.get(input.inputHash)
    if (tp === undefined) return undefined
    before.push({ input, toolpath: tp })
  }
  // as the export: cut operations and those empty in a tile are not in the program
  const paths = own.map((input, i) =>
    input.cut === true || (input.tileClip !== undefined && generated[i]!.passes.length === 0)
      ? undefined
      : (links?.toolpaths[i] ?? generated[i]!),
  )
  const objects = [...paths.map((p, i) => p ?? generated[i]!), ...before.map((b) => b.toolpath)]
  const key = JSON.stringify([
    setup.id,
    own.map((i) => (i.cut === true ? `${i.inputHash}:cut` : i.inputHash)),
    before.map((b) => b.input.inputHash),
  ])
  const hit = cache.get(key)
  if (hit !== undefined && hit.paths.every((t, i) => t === objects[i])) {
    cache.delete(key)
    cache.set(key, hit)
    return hit.check
  }
  const check = checkSetup(plan, own, paths, generated, before)
  cache.delete(key)
  cache.set(key, { paths: objects, check })
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
  return check
}

const round = (v: number) => Math.round(v * 1000) / 1000
const where = (at: readonly number[]) => `X ${round(at[0]!)} Y ${round(at[1]!)} Z ${round(at[2]!)}`

/**
 * A hit's message without the operation's name: "a rapid at X 244.4 Y 145 Z −12 passes material
 * up to Z 0; …" (travel) or "the tool cuts at … under material up to Z 0, above its cutting
 * height: …" (cutting).
 */
export function materialMessage(h: MaterialHit): string {
  if (h.kind === 'cut')
    return `the tool cuts at ${where(h.at)} under material up to Z ${round(h.material)}, above its cutting height: the material there is not cut yet (another tile or a later operation cuts it)`
  const move = h.rapid ? 'a rapid' : `a fed ${h.role}`
  return `${move} at ${where(h.at)} passes material up to Z ${round(h.material)}; travel stays ${TRAVEL_MARGIN} mm above the material: regenerate, or check the setups before it`
}

/** An engagement's message: "a fed link at X … Y … Z … cuts 3.2 mm³ outside the operation; …". */
export function engagementMessage(e: MaterialEngagement): string {
  const more = e.moves > 1 ? ` (and ${e.moves - 1} more move${e.moves === 2 ? '' : 's'})` : ''
  return `a fed ${e.role} ending at ${where(e.at)} cuts ${round(e.volume)} mm³ of material outside the operation${more}: an unplanned cut, check the order of the operations or regenerate`
}

/** The params of a hit (WCS, mm). */
export function materialParams(h: MaterialHit): Record<string, number | string> {
  return {
    x: round(h.at[0]),
    y: round(h.at[1]),
    z: round(h.at[2]),
    material: round(h.material),
    role: h.role,
  }
}

/** The plan finding of an engagement (TV-2) and the export's warning. */
export function engagementFinding(
  setupId: string,
  planOperationId: string,
  e: MaterialEngagement,
): PlanWarning {
  return {
    code: 'plan.travel.engagement',
    severity: 'warning',
    message: engagementMessage(e),
    planOperationId,
    rule: 'engagement',
    params: {
      setupId,
      role: e.role,
      x: round(e.at[0]),
      y: round(e.at[1]),
      z: round(e.at[2]),
      volume: round(e.volume),
      limit: ENGAGEMENT_VOLUME,
      moves: e.moves,
    },
  }
}

/**
 * Plan's setup findings of the check: error `plan.travel` per TV-1 hit, error `plan.check` (rule
 * `cutIntoMaterial`) per cutting-height hit, warning `plan.travel.engagement` per TV-2 hit; the
 * export refuses the first two.
 */
export function materialFindings(
  setupId: string,
  own: readonly PlanOperationInput[],
  check: MaterialCheck,
): PlanWarning[] {
  const id = (index: number) => own[index]!.planOperationId
  return [
    ...check.hits.map((h): PlanWarning => ({
      code: h.kind === 'travel' ? 'plan.travel' : 'plan.check',
      severity: 'error',
      message: materialMessage(h),
      planOperationId: id(h.index),
      rule: h.kind === 'travel' ? 'travelIntoMaterial' : 'cutIntoMaterial',
      params: { setupId, ...materialParams(h) },
    })),
    ...check.engagements.map((e) => engagementFinding(setupId, id(e.index), e)),
  ]
}

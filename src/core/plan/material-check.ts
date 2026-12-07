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
import { ctx, Ok, type AppResult } from '../../shared/result'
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
import type { TravelSeed } from '../toolpath/travel'
import { fromWcs, setupWcs, toWcs, type SetupWcs } from '../toolpath/wcs'
import { stockSizeOf } from './aids'
import type { PlanWarning } from './checks'
import { planOperationInputs, type PlanOperationInput } from './inputs'
import type { LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'

type Frame = PlanOperationInput['setup']

/** An earlier setup's toolpath, in its own WCS. */
export interface Before {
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

/** The earlier setups' toolpaths of `first`'s face, put into its WCS. */
function earlierOf(plan: LoadedPlan, first: Frame, before: readonly Before[]): TravelSeed[] {
  const here = wcsOf(plan, first)
  return before
    .filter((b) => b.input.setup.direction === first.direction)
    .map((b) => ({
      tool: toolpathTool(b.input.tool, b.input.toolSnapshotId),
      toolpath: reframe(b.toolpath, wcsOf(plan, b.input.setup), here),
    }))
}

/** Per input: an operation of a recut unit (DF135 C4), whose as-cut start the field does not hold. */
function recutOps(plan: LoadedPlan, all: readonly PlanOperationInput[]): boolean[] {
  const part = plan.dto.design.part
  const recut = recutUnits(part)
  return all.map(
    (input) =>
      recut.size > 0 && input.operations.some((o) => recut.has(unitOfOperation(part, o.id))),
  )
}

/**
 * What the travel pass of a setup needs beyond its own toolpaths (DF225 T2, `planLinks`): the
 * earlier setups of its face as the field's seed, and the operations it leaves as generated.
 */
export interface SetupTravel {
  /** The earlier setups' toolpaths of the face, in this setup's WCS. */
  readonly seed: readonly TravelSeed[]
  /** Their input hashes (the links cache key) and toolpath objects (as the cache hands them out). */
  readonly key: readonly string[]
  readonly sources: readonly Toolpath[]
  /** Per input of the setup: a recut unit's operation, not walked (as the check skips it). */
  readonly unchecked: readonly boolean[]
}

function setupTravel(
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  before: readonly Before[] | undefined,
): SetupTravel {
  const first = all[0]
  const same =
    first === undefined || before === undefined
      ? []
      : before.filter((b) => b.input.setup.direction === first.setup.direction)
  return {
    seed: first === undefined ? [] : earlierOf(plan, first.setup, same),
    key: same.map((b) => b.input.inputHash),
    sources: same.map((b) => b.toolpath),
    unchecked: recutOps(plan, all),
  }
}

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
): AppResult<MaterialCheck> {
  const first = all[0]
  if (first === undefined) return Ok(EMPTY)
  const earlier = earlierOf(plan, first.setup, before)
  // DF135 C4: a recut unit starts from its as-cut state, which the field does not hold (an
  // as-cut Line or chamfer has no region): it lowers the field, it is not checked
  const recut = recutOps(plan, all)
  const ops: MaterialOperation[] = all.map((input, i) => {
    const path = paths[i]
    return {
      tool: toolpathTool(input.tool, input.toolSnapshotId),
      toolpath: path ?? generated[i]!,
      ...(path === undefined || recut[i] === true ? { skip: true } : {}),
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
  return materialCheck(field, ops).mapErr(ctx('checkSetup', { setupId: first.setup.id }))
}

/**
 * The earlier setups' toolpaths of `all`'s face (generated where stale), for the export's travel
 * pass and check; undefined when one cannot be generated (its cut is unknown).
 */
export async function earlierSetups(
  doc: ProjectDoc,
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  services: Pick<Services, 'workers'> & { readonly toolpaths: ToolpathCache },
  signal: AbortSignal,
  region2d?: Region2dPort,
): Promise<readonly Before[] | undefined> {
  const first = all[0]
  if (first === undefined) return []
  const index = plan.setups.findIndex((s) => s.id === first.setup.id)
  const before: Before[] = []
  for (const s of plan.setups.slice(0, Math.max(0, index))) {
    const ins = planOperationInputs(
      doc,
      plan.dto.id,
      s.operations.map((o) => o.id),
      region2d,
    )
    if (ins.isErr()) return undefined
    for (const input of ins.unwrap()) {
      if (input.setup.direction !== first.setup.direction) continue
      const tp = await ensureToolpath(
        services.toolpaths,
        services.workers,
        input,
        { signal, progress: () => undefined },
        region2d,
      )
      if (tp.isErr()) return undefined
      before.push({ input, toolpath: tp.unwrap().toolpath })
    }
  }
  return before
}

/**
 * The export's travel inputs of a setup (`SetupTravel`) from `earlierSetups`: without them (one
 * cannot be generated) the field starts at the stock top, which only raises more.
 */
export function exportTravel(
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  before: readonly Before[] | undefined,
): SetupTravel {
  return setupTravel(plan, all, before)
}

/**
 * The export's check of a setup's program (see `checkSetup`) over `earlierSetups`: when one cannot
 * be generated its cut is unknown, so nothing is checked.
 */
export function setupMaterialCheck(
  plan: LoadedPlan,
  all: readonly PlanOperationInput[],
  paths: readonly (Toolpath | undefined)[],
  generated: readonly Toolpath[],
  before: readonly Before[] | undefined,
): AppResult<MaterialCheck> {
  if (all.length === 0 || before === undefined) return Ok(EMPTY)
  return checkSetup(plan, all, paths, generated, before)
}

// ── Plan findings ─────────────────────────────────────────────────────────────────────────

const CACHE_SIZE = 16
const cache = new Map<string, { paths: readonly Toolpath[]; check: AppResult<MaterialCheck> }>()

/**
 * The earlier setups' toolpaths of `setup`'s face from the toolpath cache; undefined until every
 * one is current.
 */
function currentBefore(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
): Before[] | undefined {
  const index = plan.setups.findIndex((s) => s.id === setup.id)
  const direction = inputs.find((i) => i.setup.id === setup.id)?.setup.direction
  const earlierIds = new Set(plan.setups.slice(0, Math.max(0, index)).map((s) => s.id))
  const before: Before[] = []
  for (const input of inputs) {
    if (!earlierIds.has(input.setup.id) || input.setup.direction !== direction) continue
    const tp = toolpaths.get(input.inputHash)
    if (tp === undefined) return undefined
    before.push({ input, toolpath: tp })
  }
  return before
}

/**
 * Plan's travel inputs of a setup (`SetupTravel`, for `currentSetupLinks`): the earlier setups of
 * its face from the toolpath cache once every one is current, else none (the field starts at the
 * stock top, which only raises more; the material finding waits for them anyway).
 */
export function currentSetupTravel(
  plan: LoadedPlan,
  inputs: readonly PlanOperationInput[],
  toolpaths: ToolpathCache,
  setup: SetupDTO,
): SetupTravel {
  const own = inputs.filter((i) => i.setup.id === setup.id)
  return setupTravel(plan, own, currentBefore(plan, inputs, toolpaths, setup) ?? [])
}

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
): AppResult<MaterialCheck> | undefined {
  const own = inputs.filter((i) => i.setup.id === setup.id)
  if (own.length === 0 || own.length !== setup.operations.length) return undefined
  const generated: Toolpath[] = []
  for (const i of own) {
    const tp = toolpaths.get(i.inputHash)
    if (tp === undefined) return undefined
    generated.push(tp)
  }
  const before = currentBefore(plan, inputs, toolpaths, setup)
  if (before === undefined) return undefined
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
 * export refuses the first two. A check that could not run (DF251: an operation's moves span more
 * than it holds) is one error `plan.check` with its rule (`regionTooLarge`) on that operation.
 */
export function materialFindings(
  setupId: string,
  own: readonly PlanOperationInput[],
  result: AppResult<MaterialCheck>,
): PlanWarning[] {
  const id = (index: number) => own[index]!.planOperationId
  if (result.isErr()) {
    const e = result.unwrapErr()
    const issue = e.issues[0]
    const index = issue?.path[0]
    return [
      {
        code: 'plan.check',
        severity: 'error',
        message: e.message,
        ...(typeof index === 'number' && own[index] !== undefined
          ? { planOperationId: id(index) }
          : {}),
        rule: issue?.rule ?? 'materialCheck',
        params: { setupId },
      },
    ]
  }
  const check = result.unwrap()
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

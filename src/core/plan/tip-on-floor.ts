/**
 * `plan.tipOnFloor` (hardening DF1683): the point of a V-bit or ball that a setup's current program
 * brings onto, or nearer than `TIP_NEAR` to, a floor an earlier operation finished.
 * Doc: docs/modes/edge-chamfers.md#the-warning-point-on-a-finished-floor
 *
 * Headless.
 */
import { AppError } from '../../shared/errors/app-error'
import type { Services } from '../commands/context'
import { faceFrame } from '../geometry/face'
import { applyPlacement, unapplyPlacement, type Placement, type Vec2 } from '../geometry/model'
import type { LabelledPart } from '../geometry/part-edges'
import { faceWaste } from '../geometry/waste'
import { stockGeometry } from '../library/stock'
import type { ProjectDoc } from '../project/document'
import { toolpathTool } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import {
  finishedFloors,
  isPointed,
  TIP_NEAR,
  tipOverFloor,
  type FinishedFloors,
  type TipHit,
  type TipOverFloor,
} from '../toolpath/tip-over-floor'
import { toolProfile } from '../toolpath/tool-profile'
import { frameWcs, setupFrame, wcsPlacement } from '../toolpath/wcs'
import type { PlanWarning } from './checks'
import { cutTest } from './cut'
import type { PlanOperationInput } from './inputs'
import type { CurrentSetup } from './material-check'
import { overcutPart } from './overcut'
import { planGeometryInput, type LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import { tipAdvice } from './strategy'

/** The floors of an evaluated part by setup frame: a part has few. */
const floorsOf = new WeakMap<LabelledPart, Map<string, FinishedFloors>>()
/** What was found for a toolpath over those floors, by the rest that is read. */
const found = new WeakMap<
  FinishedFloors,
  WeakMap<Toolpath, { readonly key: string; readonly hit: TipHit | undefined }>
>()

function keptFloors(part: LabelledPart, frame: Placement): FinishedFloors {
  let byFrame = floorsOf.get(part)
  if (byFrame === undefined) floorsOf.set(part, (byFrame = new Map()))
  const key = JSON.stringify(frame)
  let floors = byFrame.get(key)
  if (floors === undefined) byFrame.set(key, (floors = finishedFloors(part, frame)))
  return floors
}

function keptHit(x: TipOverFloor & { readonly toolpath: Toolpath }): TipHit | undefined {
  let byPath = found.get(x.floors)
  if (byPath === undefined) found.set(x.floors, (byPath = new WeakMap()))
  // the waste follows from the part, as the floors do
  const key = JSON.stringify([x.radius, [...x.own].sort(), [...x.skip].sort(), x.line])
  const known = byPath.get(x.toolpath)
  if (known?.key === key) return known.hit
  const hit = tipOverFloor(x)
  byPath.set(x.toolpath, { key, hit })
  return hit
}

/** The setup's WCS in the part frame. */
function frameOf(setup: PlanOperationInput['setup'], stock: LoadedPlan['stock']): Placement {
  const { tilt } = setup
  return tilt === undefined
    ? setupFrame(setup.direction, setup.rotation, stockGeometry(stock), setup.zero)
    : wcsPlacement(
        tilt.frame,
        frameWcs([tilt.stock.length, tilt.stock.width], setup.rotation, setup.zero),
      )
}

/** The findings of setup `setup`, whose program is `current`; none while its part is not evaluated. */
export function tipOnFloorFindings(
  stored: ProjectDoc,
  plan: LoadedPlan,
  setup: Pick<SetupDTO, 'id' | 'name'>,
  current: Pick<CurrentSetup, 'own' | 'paths'>,
  services: Pick<Services, 'evaluations' | 'region2d'>,
): PlanWarning[] {
  const cuts = current.own.flatMap((input, i) => {
    const toolpath = current.paths[i]
    // a decorative pass is cut into its surface on purpose; a slope finish is stored as one
    const decorates = input.decor !== undefined && input.decor.type !== 'slope'
    if (toolpath === undefined || decorates || input.aid !== undefined) return []
    const tool = toolpathTool(input.tool, input.toolSnapshotId)
    return isPointed(tool) ? [{ input, tool, toolpath }] : []
  })
  if (cuts.length === 0) return []
  const part = overcutPart(stored, plan.dto.id, services)
  if (part === undefined || part === 'pending' || part instanceof AppError) return []
  const frame = frameOf(cuts[0]!.input.setup, plan.stock)
  const floors = keptFloors(part, frame)
  const waste = wasteOf(stored, plan, cuts[0]!.input.setup, frame, services)
  const isCut = cutTest(plan.dto.design.part)
  const order = plan.setups.flatMap((s) => s.operations)
  return cuts.flatMap(({ input, tool, toolpath }): PlanWarning[] => {
    const at = order.findIndex((o) => o.id === input.planOperationId)
    const before = new Set(
      order.flatMap((o, i) => (i < at || isCut(o) ? o.designOperationIds : [])),
    )
    const own = new Set(order[at]?.designOperationIds ?? [])
    const line = input.kind === 'line'
    const skip = [...floors.byOwner.keys()].filter(
      (id) =>
        !before.has(id) ||
        // grooves that cross are drawn that deep
        (line && plan.part.operations.find((o) => o.id === id)?.kind === 'line'),
    )
    const hit = keptHit({
      floors,
      toolpath,
      radius: toolProfile(tool).radius,
      own,
      skip: new Set(skip),
      line,
      waste,
    })
    return hit === undefined ? [] : [finding(plan, setup, input, hit)]
  })
}

/** Whether a place of the WCS `frame` lies in the waste; worked out when first asked. */
function wasteOf(
  stored: ProjectDoc,
  plan: LoadedPlan,
  setup: PlanOperationInput['setup'],
  frame: Placement,
  { region2d }: Pick<Services, 'region2d'>,
): TipOverFloor['waste'] {
  // the outlines of a tilted setup's part stand square to another face
  if (setup.tilt !== undefined) return () => false
  const stock = stockGeometry(plan.stock)
  const face = faceFrame(setup.direction, stock)
  let waste: ReturnType<typeof faceWaste> | null = null
  return (p: Vec2) => {
    if (waste === null)
      waste = planGeometryInput(stored, plan.dto.id, region2d).mapOr<ReturnType<typeof faceWaste>>(
        undefined,
        (g) => faceWaste(g.operations, setup.direction, stock, region2d),
      )
    if (waste === undefined) return false
    const [u, v] = unapplyPlacement(face, applyPlacement(frame, [p[0], p[1], 0]))
    return waste.covers([u, v], 0)
  }
}

const NEXT = {
  contour: 'contour it instead of plunging (strategy.entry contour), its point stays higher',
  tipOffset: 'use a smaller tip offset (strategy.tipOffset)',
  wall: 'the V-bit goes that deep to keep off a wall: use a smaller V-bit or make the floor deeper',
  slope: "use a bull nose end mill or make the floor deeper below the slope's end",
  depth: 'make this cut shallower or the floor deeper',
} as const

function advice(plan: LoadedPlan, input: PlanOperationInput, hit: TipHit): keyof typeof NEXT {
  const { strategy, decor } = input
  if (strategy.kind === 'chamfer')
    return tipAdvice(
      strategy,
      {
        ops: input.operations,
        allOps: plan.part.operations,
        stock: input.stock,
        planes: plan.part.planes,
        ...(input.recesses === undefined ? {} : { recesses: input.recesses }),
        ...(input.tipRooms === undefined ? {} : { tipRooms: input.tipRooms }),
      },
      input.tool,
      hit,
      TIP_NEAR,
    )
  return decor?.type === 'slope' ? 'slope' : 'depth'
}

const FIELD: Partial<Record<keyof typeof NEXT, string>> = {
  contour: 'strategy.entry',
  tipOffset: 'strategy.tipOffset',
  wall: 'tool',
  slope: 'tool',
}

function finding(
  plan: LoadedPlan,
  setup: Pick<SetupDTO, 'id' | 'name'>,
  input: PlanOperationInput,
  hit: TipHit,
): PlanWarning {
  const { at, gap, floor } = hit
  const rule = advice(plan, input, hit)
  const round = (v: number, digits = 2) => +v.toFixed(digits) + 0
  const [x, y, z] = at.map((v) => round(v)) as [number, number, number]
  const above = Math.max(0, round(gap, 3))
  const field = FIELD[rule]
  return {
    code: 'plan.tipOnFloor',
    severity: 'warning',
    message: `the tool's point ${above === 0 ? 'runs on' : `comes within ${above} mm of`} the finished floor of ${floor} at X ${x} Y ${y} Z ${z} in ${setup.name} and may leave a line in it: ${NEXT[rule]}`,
    planOperationId: input.planOperationId,
    ...(field === undefined ? {} : { field }),
    rule,
    params: { setupId: setup.id, gap: above, floor, x, y, z },
  }
}

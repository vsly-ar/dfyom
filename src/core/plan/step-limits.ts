/**
 * DF1401: how far a plan's step cuts each of its design operations, for the part drawn in Plan's 3D
 * view: only in the tiles that are in the step, and not where no tool of the step goes
 * (`uncutPieces`). Doc: docs/plans/proposal-part-at-step.md#what-the-tools-do-not-cut-df1401
 */
import type { Services } from '../commands/context'
import type { StepCut } from '../design/part-at-step'
import { faceFrame } from '../geometry/face'
import {
  applyPlacement,
  unapplyPlacement,
  type CutLimit,
  type OperationGeometry,
  type Vec3,
} from '../geometry/model'
import type { ProjectDoc } from '../project/document'
import { ownsWork } from '../toolpath/tile-clip'
import { cornerFrame, setupToPart, setupXY, stockSizeOf } from './aids'
import { neighbourSteps, planStep, type PlanStep } from './at-step'
import { planOperationInputs } from './inputs'
import { machinedDoc } from './left-out'
import { loadMachiningPlan, type LoadedPlan } from './plan'
import type { SetupDTO } from './plan.dto'
import type { PathOf } from './cleared-elsewhere'
import { uncutPieces } from './region-uncut'
import { planGeometry } from './through'
import { tileBoundary, tileClipOf, tileDeferred } from './tiling'

const WHERE = 'planStepCuts'
/** Past the stock on every open side of a tile (mm). */
const BEYOND = 100

/** A tile in the step that has the operation. */
interface Tile {
  readonly setup: SetupDTO
  readonly planOperationId: string
}

/**
 * What the step at `selected` cuts, then its neighbours' (`neighbourSteps`); undefined for the
 * finished part and for a plan that does not load.
 */
export function planStepCuts(
  doc: ProjectDoc,
  planId: string,
  selected: string,
  services: Pick<Services, 'region2d' | 'toolpaths' | 'evaluations'>,
): readonly [StepCut, ...StepCut[]] | undefined {
  const dto = doc.plans[planId]
  const step = dto === undefined ? undefined : planStep(dto, selected)
  if (dto === undefined || step === undefined) return undefined
  const machined = machinedDoc(doc, planId, services)
  const loaded = loadMachiningPlan(machined.plans[planId]!, doc.unitSystem, WHERE)
  if (loaded.isErr()) return undefined
  const plan = loaded.unwrap()
  const { region2d: port, toolpaths: cache } = services
  const made = new Map(
    cache === undefined
      ? []
      : planOperationInputs(machined, planId, undefined, port)
          .unwrapOr([])
          .map((i) => [i.planOperationId, i.inputHash]),
  )
  const pathOf: PathOf = (id) => {
    const hash = made.get(id)
    return hash === undefined ? undefined : cache?.get(hash)
  }
  const cutOf = (s: PlanStep): StepCut => stepCut(plan, s, pathOf, port)
  return [cutOf(step), ...neighbourSteps(dto, selected).map(cutOf)]
}

function stepCut(
  plan: LoadedPlan,
  step: PlanStep,
  pathOf: PathOf,
  port: Services['region2d'],
): StepCut {
  const geometry = planGeometry(plan, port)
  // the machining view's own operations (`op_rough`) are in the step with theirs; a tile's with
  // every tile's, the boxes say how far
  const inStep = new Set(step.planOperationIds)
  for (const s of plan.setups)
    for (const o of s.operations)
      if (o.tileOf !== undefined && inStep.has(o.id)) inStep.add(o.tileOf)
  const has = (id: string) => inStep.has(id) || [...inStep].some((x) => id.startsWith(`${x}_`))
  const uncut =
    port === undefined
      ? new Map<string, readonly number[] | 'all'>()
      : uncutPieces(plan, port, pathOf, (o) => has(o.tileOf ?? o.id))
  const tiles = tilesOf(plan, step)
  const operationIds: string[] = []
  const limits: CutLimit[] = []
  for (const id of step.designOperationIds) {
    const g = geometry.get(id)
    const boxes = g === undefined ? undefined : within(plan, g, tiles.get(id))
    const pieces = uncut.get(id)
    if (boxes === 'none' || pieces === 'all') continue
    operationIds.push(id)
    if (boxes === undefined && pieces === undefined) continue
    limits.push({
      operation: id,
      ...(boxes === undefined ? {} : { within: boxes }),
      ...(pieces === undefined ? {} : { uncut: pieces }),
    })
  }
  return limits.length === 0 ? { operationIds } : { operationIds, limits }
}

/** Per design operation cut only in tiles: those of the step. */
function tilesOf(plan: LoadedPlan, step: PlanStep): ReadonlyMap<string, readonly Tile[]> {
  const out = new Map<string, Tile[]>()
  const whole = new Set<string>()
  for (const setup of plan.dto.setups)
    for (const o of setup.operations) {
      if (!step.planOperationIds.has(o.id)) continue
      for (const id of o.designOperationIds)
        // a tilted setup's tiles are not boxes of the part's axes: drawn whole
        if (setup.tile === undefined || setup.plane !== undefined) whole.add(id)
        else out.set(id, [...(out.get(id) ?? []), { setup, planOperationId: o.id }])
    }
  for (const id of whole) out.delete(id)
  return out
}

/** The boxes an operation is cut in; undefined: everywhere; 'none': in no tile of the step. */
function within(
  plan: LoadedPlan,
  g: OperationGeometry,
  tiles: readonly Tile[] | undefined,
): CutLimit['within'] | 'none' {
  if (tiles === undefined) return undefined
  const stock = stockSizeOf(plan)
  // point work goes whole to one tile (tile-clip.ts)
  if (g.kind === 'drilling' || (g.kind === 'chamfer' && 'center' in g)) {
    const at = applyPlacement(faceFrame(g.direction ?? '+z', stock), [...g.center, 0])
    const r = (g.kind === 'drilling' ? g.diameter : g.edgeDiameter) / 2
    const owned = tiles.some(({ setup, planOperationId }) => {
      const clip = tileClipOf(setup.tile!, [0, 0], tileDeferred(setup, planOperationId))
      const c = unapplyPlacement(cornerFrame(setup, stock), at)[clip.axis]
      return ownsWork(clip, c, c - r, c + r)
    })
    return owned ? undefined : 'none'
  }
  const boxes: { min: Vec3; max: Vec3 }[] = []
  for (const { setup } of tiles) {
    const tile = setup.tile!
    const group = tiles.filter((t) => t.setup.tile!.group === tile.group)
    // once per tiled setup
    if (group[0]!.setup !== setup) continue
    const own = new Set(group.map((t) => t.setup.tile!.index))
    if (own.size === tile.count) return undefined
    const size = setupXY(setup, stock)
    const axis = tile.axis === 'x' ? 0 : 1
    // neighbours as one box, so that nothing is left between them
    for (let k = 0; k < tile.count; k++) {
      if (!own.has(k) || own.has(k - 1)) continue
      let last = k
      while (own.has(last + 1)) last++
      const lo: [number, number, number] = [-BEYOND, -BEYOND, -BEYOND - deepest(stock)]
      const hi: [number, number, number] = [size[0] + BEYOND, size[1] + BEYOND, BEYOND]
      if (k > 0) lo[axis] = tileBoundary(tile, k - 1)
      if (last < tile.count - 1) hi[axis] = tileBoundary(tile, last)
      const [a, b] = [setupToPart(setup, stock, lo), setupToPart(setup, stock, hi)]
      const pick = (f: (x: number, y: number) => number): Vec3 => [
        f(a[0], b[0]),
        f(a[1], b[1]),
        f(a[2], b[2]),
      ]
      boxes.push({ min: pick(Math.min), max: pick(Math.max) })
    }
  }
  return boxes
}

const deepest = (s: ReturnType<typeof stockSizeOf>): number =>
  Math.max(s.length, s.width, s.thickness)

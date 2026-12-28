// Plan mode's view of the document and of the plan queries (task 3.7), pure: which plans the
// picker shows, a plan operation's name, the statuses a plan may go to, a resolved feeds value as
// a quantity in the project units, what is stale, and each plan operation's toolpath state; the
// setups (v0.2 task F6): the window's setup, its WCS corner and frame, same-direction moves.
// Commands do the checking; this only builds what the UI shows and sends.
// Doc: docs/modes/plan-v0.1.md#commands-and-queries-v01, docs/conventions/ui.md#plan-mode-task-37
import { stockGeometry } from '../../../../core/library/stock'
import { isOvercut } from '../../../../core/plan/checks'
import type { FeedsLevel } from '../../../../core/library/machine.dto'
import { disabledState, unitOfOperation } from '../../../../core/design/disabled'
import type { OperationKind, PartDTO, UserPlaneDTO } from '../../../../core/design/part.dto'
import { SurfaceTable } from '../../../../core/design/surfaces'
import { VariableTable } from '../../../../core/design/variables'
import type { LoadedPart } from '../../../../core/design/load'
import { registerFrame } from '../design/part-frame'
import type { Direction, StockSize } from '../../../../core/geometry/face'
import type { Placement } from '../../../../core/geometry/model'
import { loadPlanDTO, type LoadedPlan } from '../../../../core/plan/plan'
import {
  designRecords,
  partDesignView,
  partIndexOf,
  partOfOperation,
  planPartIds,
  plansPart,
} from '../../../../core/plan/plan-parts'
import { partFromDTO } from '../../../../core/design/operation'
import type { ConstructionEntry } from '../../../../core/design/evaluation'
import { fieldsOf } from '../../../../core/plan/passes/fields'
import { isLaserType } from '../../../../core/plan/passes/model'
import {
  machinedOperation,
  machiningDTO,
  roughPlanOperationId,
} from '../../../../core/plan/passes/roughing'
import { feedFieldsOf } from '../../../../core/plan/plan.dto'
import { isLaserMark } from '../../../../core/plan/aids'
import { planOpLabel } from '../../../../core/plan/labels'
import { sameValue } from '../../../../core/plan/validity'
import type { PlanWarning } from '../../../../core/plan/checks'
import { PART_CORNER_WORDS } from '../../../../core/plan/alignment'
import type { PartCorner } from '../../../../core/plan/alignment.dto'
import type {
  FeedField,
  LaserWork,
  PlanDTO,
  PlanOperationDTO,
  PlanStatus,
  SetupDTO,
} from '../../../../core/plan/plan.dto'
import { setupCorner as coreSetupCorner } from '../../../../core/plan/setup-header'
import { setupDirection, setupRotation } from '../../../../core/plan/setups'
import { setupFrameIn } from '../../../../core/plan/setup-frame'
import type { AdaptedField } from '../../../../core/feeds-speeds/preset'
import { STRATEGY_KEYS, type StrategyKey } from '../../../../core/plan/strategy'
import { ALLOWED, TRANSITIONS } from '../../../../core/plan/status'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import type { QuantityKind, UnitId } from '../../../../core/quantity/units'
import type { Toolpath } from '../../../../core/toolpath/model'
import { maxOverreach, type Overreach } from '../../../../core/toolpath/overreach'
import { setupFrame } from '../../../../core/toolpath/wcs'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import {
  planMessages as m,
  type FeedSource,
  type FindingNames,
  type ToolpathState,
} from '../../messages/plan'
import type { DesignPart } from '../design/model'
import { planeGeometryOf } from '../design/plane-view'
import { stockValues, toolValues } from './snapshot-values'

/** Plans the picker offers: every plan of the project, archived ones last. */
export function pickerPlans(doc: ProjectDoc): PlanDTO[] {
  const all = Object.values(doc.plans)
  return [
    ...all.filter((p) => p.status !== 'archived'),
    ...all.filter((p) => p.status === 'archived'),
  ]
}

/**
 * A plan's name in pickers: with several parts in the project, the plan's part follows it ("Plan 1
 * · Enclosure 1"; the design part's current name, else the plan's copy). Split parts S0.
 */
export function planLabel(doc: ProjectDoc, plan: PlanDTO): string {
  const part = planPartName(doc, plan)
  return part === undefined ? plan.name : m.picker.withPart(plan.name, part)
}

/** The plan's part name while the project has several parts (split parts S0), else undefined. */
export function planPartName(doc: ProjectDoc, plan: PlanDTO): string | undefined {
  if (Object.keys(doc.parts).length < 2) return undefined
  // PF6: a plan of several parts names them all; DF1637: a split part's own plan says "whole"
  const split = (id: string) => Object.values(doc.parts).some((p) => p.derivedFrom?.partId === id)
  const name = (id: string) =>
    Object.hasOwn(doc.parts, id)
      ? split(id)
        ? m.picker.whole(doc.parts[id]!.name)
        : doc.parts[id]!.name
      : (plan.design.parts?.find((p) => p.id === id)?.taken.name ?? plan.design.part.name)
  return planPartIds(plan).map(name).join(', ')
}

/** The plan the window shows: the chosen one if it still exists, else the first offered. */
export function chosenPlan(doc: ProjectDoc, planId: string | undefined): PlanDTO | undefined {
  const plans = pickerPlans(doc)
  return plans.find((p) => p.id === planId) ?? plans[0]
}

/** DF1637: the newest plan in use that cuts part `partId`; undefined: it has none. */
export const planOfPart = (doc: ProjectDoc, partId: string): PlanDTO | undefined =>
  Object.values(doc.plans).findLast((p) => p.status !== 'archived' && plansPart(p, partId))

/** Whether a plan command is allowed in the plan's status (plan-v0.1.md#plan-status). */
export const allows = (plan: PlanDTO, command: string): boolean =>
  ALLOWED[command]?.includes(plan.status) ?? false

/** Plan edits (tool, feeds, setup, order) are allowed in draft and settled design only. */
export const editable = (plan: PlanDTO): boolean => allows(plan, 'plan.operation.update')

// ── the plan's part (plan copy, snapshot scene) ───────────────────────────────────────────

const partCache = new WeakMap<PlanDTO, DesignPart>()
const loadedCache = new WeakMap<PlanDTO, LoadedPlan | null>()

/** The plan loaded (its part, stock, tool copies and machine copy), memoized per plan record. */
export function loadedPlanOf(
  doc: Pick<ProjectDoc, 'unitSystem'>,
  plan: PlanDTO,
): LoadedPlan | undefined {
  let hit = loadedCache.get(plan)
  if (hit === undefined) {
    const r = loadPlanDTO(plan, doc.unitSystem, 'plan UI')
    hit = r.isOk() ? r.unwrap() : null
    loadedCache.set(plan, hit)
  }
  return hit ?? undefined
}

/**
 * The plan's part as the shared Design field components read it: its design snapshot with the
 * plan-only edits, on the plan's stock copy (docs/modes/plan-v0.2.md#plan-only-edits-and-the-snapshot-scene).
 * Memoized per plan record (records are immutable; `doc` is not read by the field components).
 */
/** The copy's surface table, its faces the part frame's (PF2, as Design's `designPart`). */
function framedTable(loaded: Pick<LoadedPart, 'part' | 'stock'>): SurfaceTable {
  const table = SurfaceTable.build(
    loaded.part.operations,
    loaded.stock,
    loaded.part.shapes,
    loaded.part.planes,
  )
  registerFrame(table, loaded.stock, loaded.part.frame)
  return table
}

export function planPart(doc: ProjectDoc, plan: PlanDTO): DesignPart {
  const hit = partCache.get(plan)
  if (hit !== undefined) return hit
  const r = loadedPlanOf(doc, plan)
  // FR7: the plan's own copy of the variables
  const variables = VariableTable.fromDTO(plan.design.variables).unwrapOr(VariableTable.EMPTY)
  const loaded =
    r !== undefined
      ? {
          variables,
          dto: plan.design.part,
          part: r.part,
          stock: r.stock,
          units: doc.unitSystem,
          // Plan sees operations only (docs/modes/features.md#plan)
          features: [],
        }
      : undefined
  const part: DesignPart = {
    doc,
    units: doc.unitSystem,
    dto: plan.design.part,
    loaded,
    variables,
    table: loaded === undefined ? undefined : framedTable(loaded),
  }
  partCache.set(plan, part)
  return part
}

const partViewCache = new WeakMap<PlanDTO, Map<string, PlanPartView | null>>()

/** DF916: one part's design fields in a plan (`planPartView`). */
export interface PlanPartView {
  /** The part as the field components read it: its frame, ids and names. */
  readonly part: DesignPart
  /** The plan's (merged part's) id of an operation id of the part. */
  readonly toMerged: (id: string) => string
  /** The part's own id of a plan's operation id. */
  readonly toPart: (id: string) => string
  /** The part's place in the plan (`design.parts`); undefined for a plan of one part. */
  readonly index?: number
}

/**
 * DF916: the plan part's construction surfaces as part `view` reads them: those its operations
 * refer to, in its own ids. A plan of one part: all of them.
 */
export function partConstruction(
  view: PlanPartView,
  construction: readonly ConstructionEntry[] | undefined,
): readonly ConstructionEntry[] | undefined {
  const i = view.index
  if (i === undefined || construction === undefined) return construction
  const own = (id: string) => partIndexOf(id) === i
  return construction.flatMap((c) => {
    const referencedBy = c.referencedBy
      .filter((r) => own(r.operationId))
      .map((r) => ({ ...r, operationId: view.toPart(r.operationId) }))
    if (referencedBy.length === 0) return []
    return [
      {
        ...c,
        surface: view.toPart(c.surface),
        referencedBy,
        consumedBy: c.consumedBy.filter(own).map(view.toPart),
      },
    ]
  })
}

/**
 * Hardening DF916: the part of design operation `operationId` (the plan's id) as the plan has it,
 * for the "Part (plan copy)" fields: a plan of several parts shows it in that part's frame, ids
 * and names (`partDesignView`); a plan of one part, its part (`planPart`). Memoized per plan record.
 * Doc: docs/plans/proposal-stock-and-part.md#plan-only-edits-per-part-df916
 */
export function planPartView(
  doc: ProjectDoc,
  plan: PlanDTO,
  operationId: string,
): PlanPartView | undefined {
  if (plan.design.parts === undefined)
    return { part: planPart(doc, plan), toMerged: (id) => id, toPart: (id) => id }
  const partId = partOfOperation(plan, operationId)
  let byPart = partViewCache.get(plan)
  if (byPart === undefined) partViewCache.set(plan, (byPart = new Map()))
  const hit = byPart.get(partId)
  if (hit !== undefined) return hit ?? undefined
  const r = loadedPlanOf(doc, plan)
  const view =
    r === undefined ? undefined : partDesignView(plan, partId, r.stock).mapOr(undefined, (v) => v)
  const part = view === undefined ? undefined : partFromDTO(view.dto).mapOr(undefined, (p) => p)
  let out: PlanPartView | null = null
  if (r !== undefined && view !== undefined && part !== undefined) {
    // FR7: the plan's own copy of the variables; `part.*` reads the part's frame (PF1)
    const variables = VariableTable.fromDTO(plan.design.variables)
      .unwrapOr(VariableTable.EMPTY)
      .withFrame(part.frame)
    const loaded = {
      variables,
      dto: view.dto,
      part,
      stock: r.stock,
      units: doc.unitSystem,
      features: [],
    }
    out = {
      part: {
        doc,
        units: doc.unitSystem,
        dto: view.dto,
        loaded,
        variables,
        table: framedTable(loaded),
      },
      toMerged: view.toMerged,
      toPart: view.toPart,
      index: view.index,
    }
  }
  byPart.set(partId, out)
  return out ?? undefined
}

const editedCache = new WeakMap<PlanDTO, ReadonlySet<string>>()

/**
 * Design operations of the plan's part that differ from the design as taken (plan-only edits),
 * memoized per plan record (a stable set for the viewport tint).
 */
export function editedOperations(plan: PlanDTO): ReadonlySet<string> {
  const hit = editedCache.get(plan)
  if (hit !== undefined) return hit
  const out = new Set<string>()
  for (const op of plan.design.part.operations) {
    const taken = plan.design.taken.operations.find((o) => o.id === op.id)
    if (!sameValue(taken, op)) out.add(op.id)
  }
  editedCache.set(plan, out)
  return out
}

/** How many plan-only edits a rebuild would discard (the confirmation names it). */
export const planEditCount = (plan: PlanDTO): number => editedOperations(plan).size

// ── setups (v0.2 task F6) ─────────────────────────────────────────────────────────────────

/** Every plan operation in machining order, across the setups. */
export const allPlanOperations = (plan: PlanDTO): PlanOperationDTO[] =>
  plan.setups.flatMap((s) => s.operations)

/**
 * DF122, PW8: the roughing `op` cuts only the rest of (its machining-view id and name; roughing.md
 * § Rest by the operation), for the Plan list's "rest" chip. The stored plan holds no roughing operation: its
 * target's enabled `rough` pass with a tool is expanded in the machining view (`machiningDTO`) into
 * `<op>_rough`, which roughs `op` when it comes earlier in the machining order there (as the
 * toolpaths read it); undefined without one (no, an off or a toolless rough pass, or the pass
 * placed after the operation's cut: the operation then cuts all).
 * Doc: docs/modes/roughing.md#implementation-r2, docs/plans/proposal-plan-workbench.md#implementation-pw8
 */
export function roughingBefore(
  plan: PlanDTO,
  op: PlanOperationDTO,
): { readonly id: string; readonly name: string } | undefined {
  const view = machiningDTO(plan)
  if (view === plan) return undefined
  const order = allPlanOperations(view)
  const rough = order.findIndex((p) => p.id === roughPlanOperationId(op.id))
  const at = order.findIndex((p) => p.id === op.id)
  if (rough < 0 || rough >= at) return undefined
  const name = planOperationName(view, order[rough]!)
  // (a chamfer's is not named for its roughing in the machining view)
  const own = name === planOperationName(plan, op) ? `${name} · roughing` : name
  return { id: order[rough]!.id, name: own }
}

/**
 * LZ6: what an enabled laser line or fill pass of `op` draws (the machining view's laser
 * operation); `instead` when nothing is cut. Doc: docs/modes/laser-passes.md#model
 */
export function laserWorkOf(plan: PlanDTO, op: PlanOperationDTO): LaserWork | undefined {
  const view = machiningDTO(plan)
  return view === plan
    ? undefined
    : allPlanOperations(view).find((o) => o.laser?.of === (op.tileOf ?? op.id))?.laser
}

/**
 * `setup`'s operations as they are machined: with the passes that cut with a tool of their own
 * (`<op>_rough`, …), a later tile's copies' too, in the order the links join them (DF1375).
 */
export const machinedOperations = (plan: PlanDTO, setup: SetupDTO): readonly PlanOperationDTO[] =>
  (machiningDTO(plan).setups.find((s) => s.id === setup.id) ?? setup).operations

/** Whether the laser head makes `op` and no tool does: a laser mark, or a drawn line or area. */
export const laserDrawn = (plan: PlanDTO, op: PlanOperationDTO): boolean =>
  isLaserMark(op) || laserWorkOf(plan, op)?.instead === true

/**
 * The ids the toolpaths of `setup`'s laser work have: its laser marks, what is drawn instead of
 * its cut, and the fills beside a cut (`<op>_laserFill`).
 */
export const laserOperationIds = (plan: PlanDTO, setup: SetupDTO): string[] =>
  machiningDTO(plan)
    .setups.filter((s) => s.id === setup.id)
    .flatMap((s) => s.operations.filter(isLaserMark).map((o) => o.id))

/** Whether `setup` has laser work, so its export comes with a laser file. */
export const hasLaserWork = (setup: SetupDTO): boolean =>
  setup.passes.some((p) => isLaserType(p.type) && p.enabled)

/** The setup a plan operation belongs to. */
export const setupOf = (plan: PlanDTO, planOperationId: string | null): SetupDTO | undefined =>
  plan.setups.find((s) => s.operations.some((o) => o.id === planOperationId))

/**
 * The setup the window works on (preview and export, docs/conventions/ui.md#design-and-plan-controls-v02):
 * the selected setup, or the setup of the selected plan operation, else the same for the last
 * selection (`last`) if the plan still has it, else the first.
 */
export function currentSetup(
  plan: PlanDTO,
  selected: string | null,
  last: string | undefined,
): SetupDTO {
  const of = (id: string | null | undefined) =>
    id === null || id === undefined
      ? undefined
      : (plan.setups.find((s) => s.id === id) ?? setupOf(plan, id))
  return of(selected) ?? of(last) ?? plan.setups[0]!
}

/** The plan's stock copy as sizes in mm, or undefined when the plan does not load. */
export function planStockSize(doc: ProjectDoc, plan: PlanDTO): StockSize | undefined {
  const s = planPart(doc, plan).loaded?.stock
  return s === undefined ? undefined : stockGeometry(s)
}

/**
 * A split piece's blank for its plan's summary (split parts 4c): the library stock it is cut from
 * (undefined = its own block) and the plan's stock copy in mm; undefined for a whole part.
 */
export function pieceBlank(
  doc: ProjectDoc,
  plan: PlanDTO,
): { readonly stock: string | undefined; readonly size: StockSize } | undefined {
  const part = plan.design.part
  if (part.derivedFrom === undefined) return undefined
  const s = planPart(doc, plan).loaded?.stock
  if (s === undefined) return undefined
  return {
    stock: part.blank?.libraryItemId === undefined ? undefined : s.name,
    size: {
      length: s.length.canonical,
      width: s.width.canonical,
      thickness: s.thickness.canonical,
    },
  }
}

/**
 * A setup's WCS in the part frame (`setupFrame`), for the per-setup preview: its origin at the
 * work zero (`zero`, setup frame mm; DF78), absent = the front-left corner of the up face.
 */
export function setupPlacement(
  setup: SetupDTO,
  stock: StockSize,
  zero?: readonly [number, number],
  /** SM-10e: the plan's planes (its design copy): a tilted setup's WCS is its plane's. */
  planes?: readonly UserPlaneDTO[],
): Placement {
  if (setup.plane !== undefined) {
    const dto = planes?.find((p) => p.id === setup.plane)
    const g = dto === undefined ? undefined : planeGeometryOf(dto)
    if (g !== undefined && Number.isFinite(g.angle))
      return setupFrameIn(setup, g, stock, zero === undefined ? undefined : [zero[0], zero[1]]).part
  }
  return setupFrame(
    setupDirection(setup),
    setupRotation(setup),
    stock,
    zero === undefined ? undefined : [zero[0], zero[1]],
  )
}

/** DF78: what the plan knows of a setup's zero and points (`PlanData.alignment`). */
export interface SetupAlignmentInfo {
  readonly zero: readonly [number, number]
  readonly zeroPoint?: string | undefined
  /** PF4: the part frame's corner the zero is on. */
  readonly zeroPart?: PartCorner | undefined
  readonly points: readonly {
    readonly id: string
    readonly name: string
    readonly wcs: readonly [number, number] | null
  }[]
}

/**
 * The setup's work zero in the setup frame (mm): the plan's resolved one (a `{ point }` zero
 * follows its point), else the stored offset while the plan re-reads, else the corner.
 */
export function setupZeroOf(
  setup: SetupDTO,
  info: SetupAlignmentInfo | undefined,
): readonly [number, number] {
  if (info !== undefined) return info.zero
  return setup.zero !== undefined && 'at' in setup.zero ? setup.zero.at : [0, 0]
}

/**
 * `plan.alignment.set`'s `points` with a new point from `source` last (no id: the core names it
 * after its source); the inspector's add menu and viewport picking (S22) send it.
 */
export function pointsWithAdded(
  setup: SetupDTO,
  source: object,
): { id?: string; name?: string; source: object }[] {
  return [
    ...(setup.alignment ?? []).map((p) => ({
      id: p.id,
      ...(p.name === undefined ? {} : { name: p.name }),
      source: p.source,
    })),
    { source },
  ]
}

/**
 * The work zero as words (N6): the part corner when it is one ("front left"), else the offset
 * from it or the point it is on; `length` formats mm in the user's units. PF4: a zero on the part
 * frame's corner (`part`, "front left" as it lies on the machine) with its offset from the stock's.
 */
export function setupZeroWords(
  setup: SetupDTO,
  stock: StockSize,
  info: SetupAlignmentInfo | undefined,
  length: (mm: number) => string,
): {
  readonly corner: string
  readonly offset?: readonly [string, string]
  readonly point?: string
  readonly part?: string
} {
  const corner = setupCorner(setup, stock)
  const point = info?.points.find((p) => p.id === info.zeroPoint)
  if (point !== undefined) return { corner, point: point.name }
  const [x, y] = setupZeroOf(setup, info)
  const part = info?.zeroPart === undefined ? {} : { part: PART_CORNER_WORDS[info.zeroPart] }
  return x === 0 && y === 0
    ? { corner, ...part }
    : { corner, offset: [length(x), length(y)], ...part }
}

/**
 * The part corner the setup's work zero (G54) sits at ("front left" for an unrotated top setup,
 * "back left" for the bottom): the core's, which the gCode header uses too (DF58).
 */
export const setupCorner = (setup: SetupDTO, stock: StockSize): string =>
  coreSetupCorner(setup, stock)

/** A setup's direction (absent = `+z`). */
export const directionOfSetup = (setup: SetupDTO): Direction => setupDirection(setup)

/** Other setups a setup may merge with, or a plan operation move to: the same direction only. */
export function sameDirectionSetups(plan: PlanDTO, setup: SetupDTO): SetupDTO[] {
  const d = setupDirection(setup)
  return plan.setups.filter((s) => s.id !== setup.id && setupDirection(s) === d)
}

/**
 * Where `plan.operation.move` takes a plan operation one step up or down: within its setup, or
 * across the boundary into the neighbouring setup when that has the same direction (to its end
 * going up, to its start going down). Undefined at the ends.
 */
export function operationStep(
  plan: PlanDTO,
  planOperationId: string,
  by: -1 | 1,
): { toIndex: number; toSetupId?: string } | undefined {
  const si = plan.setups.findIndex((s) => s.operations.some((o) => o.id === planOperationId))
  const setup = plan.setups[si]
  if (setup === undefined) return undefined
  const to = setup.operations.findIndex((o) => o.id === planOperationId) + by
  if (to >= 0 && to < setup.operations.length) return { toIndex: to }
  const next = plan.setups[si + by]
  if (next === undefined || setupDirection(next) !== setupDirection(setup)) return undefined
  return { toSetupId: next.id, toIndex: by < 0 ? next.operations.length : 0 }
}

/**
 * Whether error findings block the export of one setup: its operations' errors and plan-wide
 * errors that are not about another setup (the core blocks a program only on its own setup's
 * findings, docs/modes/plan-v0.2.md#implementation-task-e2).
 */
export function setupExportBlocked(warnings: readonly PlanWarning[], setup: SetupDTO): boolean {
  const ids = new Set(setup.operations.map((o) => o.id))
  return warnings.some(
    (w) =>
      isError(w) &&
      // the export itself refuses it, with Continue anyway
      !isOvercut(w) &&
      (w.planOperationId === undefined
        ? w.params['setupId'] === undefined || w.params['setupId'] === setup.id
        : ids.has(w.planOperationId)),
  )
}

/**
 * DF305: the plan operations Generate skips for error findings (their own, their setup's, or
 * the plan's), as the core's `planErrorSplit` (docs/modes/plan-v0.1.md#toolpath-generation-job).
 */
export function erroredOperations(warnings: readonly PlanWarning[], plan: PlanDTO): Set<string> {
  const out = new Set<string>()
  for (const s of plan.setups)
    for (const o of s.operations) if (blockingErrors(warnings, plan, o.id).length > 0) out.add(o.id)
  return out
}

/**
 * DF305 / DF650: the error findings that make Generate skip one plan operation (its own, a tile
 * copy's tile 1's, its setup's, the plan's), in the findings' order: the Drawing's empty sheet
 * names the first in place of Generate toolpaths.
 */
export function blockingErrors(
  warnings: readonly PlanWarning[],
  plan: PlanDTO,
  planOperationId: string,
): PlanWarning[] {
  const s = setupOfOp(plan, planOperationId)
  const o = s?.operations.find((x) => x.id === planOperationId)
  if (s === undefined || o === undefined) return []
  // a tile copy (DF184) goes with tile 1's operation
  const of = o.tileOf
  const ofSetup = of === undefined ? undefined : setupOfOp(plan, of)?.id
  return warnings.filter(
    (w) =>
      isError(w) &&
      // DF812: blocks the setup's export and run, its toolpath still generates
      w.rule !== 'pinInCut' &&
      !isOvercut(w) &&
      (w.planOperationId === undefined
        ? w.params['setupId'] === undefined ||
          w.params['setupId'] === s.id ||
          w.params['setupId'] === ofSetup
        : w.planOperationId === o.id || w.planOperationId === of),
  )
}

const setupOfOp = (plan: PlanDTO, id: string): SetupDTO | undefined =>
  plan.setups.find((s) => s.operations.some((o) => o.id === id))

/** The statuses the picker offers: the current one and its transitions. */
export function statusChoices(plan: PlanDTO): PlanStatus[] {
  return [plan.status, ...TRANSITIONS[plan.status]]
}

/** Name of a library copy in the plan (`values.name`). */
export function snapshotName(plan: PlanDTO, snapshotId: string | undefined): string | undefined {
  if (snapshotId === undefined) return undefined
  const v = plan.snapshots.find((s) => s.id === snapshotId)?.values as
    { name?: unknown } | undefined
  return typeof v?.name === 'string' ? v.name : undefined
}

/**
 * The preset the default rule picks for a tool copy (as `pickPreset` in core/plan/feeds.ts):
 * the one for the stock's material class, else one without a class, else none (auto mode).
 */
export function defaultPresetName(
  plan: PlanDTO,
  toolSnapshotId: string | undefined,
): string | null {
  const presets = toolValues(plan, toolSnapshotId)?.presets ?? []
  const cls = stockValues(plan)?.material.class
  return (
    presets.find((p) => p.materialClass !== undefined && p.materialClass === cls)?.name ??
    presets.find((p) => p.materialClass === undefined)?.name ??
    null
  )
}

/** A plan operation's name: its feature label ("Hole 1 · drill × 6", plan-v0.4.md § Plan side). */
export function planOperationName(
  plan: PlanDTO,
  op: {
    readonly designOperationIds: readonly string[]
    readonly aid?: { readonly name: string } | undefined
  },
): string {
  // alignment aids carry their own name (alignment.md S13)
  return planOpLabel(plan.design.part, op)
}

/** Readable names for the ids in a plan finding's params (DF43: never the id itself). */
export function findingNames(plan: PlanDTO): FindingNames {
  const part = plan.design.part
  return {
    design: (id) => part.operations.find((o) => o.id === id)?.name ?? m.unknownOperation,
    planOperation: (id) => {
      const op = allPlanOperations(plan).find((o) => o.id === id)
      return op === undefined ? m.unknownOperation : planOperationName(plan, op)
    },
    setup: (id) => plan.setups.find((s) => s.id === id)?.name ?? m.unknownSetup,
  }
}

// ── queries ───────────────────────────────────────────────────────────────────────────────

/** Lock of a feeds field (docs/modes/plan-v0.1.md#locks-and-auto-mode). */
export type LockView =
  | { readonly state: 'hidden' }
  | { readonly state: 'available' }
  | { readonly state: 'unavailable'; readonly rule: string; readonly reason: string }

/** One feeds field of `plan.operation.list`. */
export interface FeedView {
  readonly value: number
  readonly unit: string
  readonly source: FeedSource
  /** DF139: a recommended preset's value lowered to the plan machine (stored value, why). */
  readonly adapted?: AdaptedField
  readonly locked: boolean
  /** Auto mode: the value without the field's own entry. */
  readonly recommended: { readonly value: number; readonly unit: string } | null
  readonly lock: LockView
}

/** `plan.operation.list`'s `stickoutReason`: what decides the recommended one (DF945). */
export interface StickoutReasonView {
  readonly kind: 'cut' | 'workholding' | 'module' | 'min' | 'max' | 'stop'
  readonly planOperationId: string
  /** `none`: no holder or no items. */
  readonly clamps: 'checked' | 'none'
  readonly itemId?: string
  readonly itemName?: string
  readonly part?: 'nut' | 'body'
  readonly x?: number
  readonly y?: number
  /** DF132 H5: the tool tip's Z at the deciding move (WCS, mm). */
  readonly z?: number
}

/** One row of `plan.operation.list`. */
export interface PlanOperationView {
  readonly id: string
  readonly kind: OperationKind
  readonly designOperationIds: readonly string[]
  /** LZ6: the toolpath of a laser fill beside its cut (`<op>_laserFill`). */
  readonly laserFill?: string
  readonly tool: { snapshotId: string; libraryItemId: string; name: string } | null
  readonly presetName: string | null
  /** Auto mode (calculator): on, off (a preset is used), or unavailable with the reason. */
  readonly auto: 'on' | 'off' | { readonly unavailable: string }
  /** mm: its tool's in the plan, set or recommended. */
  readonly stickout: number | null
  readonly stickoutSource?: 'set' | 'recommended' | null
  /** mm; only when one is set. */
  readonly recommendedStickout?: number
  /**
   * The stickout it needs (mm, not rounded): max(deepest cut, clamp under the holder) + 5 mm; null
   * without a tool.
   */
  readonly stickoutNeeded?: number | null
  /** What decides the recommended one (docs/modes/plan-v0.1.md#stickout-in-the-plan-df945). */
  readonly stickoutReason?: StickoutReasonView | null
  readonly feeds: Readonly<Record<FeedField, FeedView | null>>
  readonly chipLoad: number | null
  /**
   * PW6: the enabled walls and floor passes' own feeds (absent in rows read before it), each
   * field's value, unit and source.
   */
  readonly finishFeeds?: Readonly<
    Partial<
      Record<
        'walls' | 'floor',
        Readonly<
          Record<
            string,
            { readonly value: number; readonly unit: string; readonly source: FeedSource } | null
          >
        >
      >
    >
  >
  /**
   * v0.7 PW11: the cutting pass's feeds level (null without a tool; absent in rows read before
   * it), its values at each level (the chart), the factors behind its feeds and its spindle load.
   */
  readonly level?: LevelView | null
  readonly levels?: readonly LevelRowView[]
  readonly why?: readonly { readonly factor: string; readonly effect: string }[]
  readonly spindleLoad?: number | null
  /** Resolved strategy parameters (mm, °), defaults included. */
  readonly strategy: Readonly<Record<string, number | string>>
  /** A through profile: the material it cuts below the stock face (mm), else null (DF23). */
  readonly throughDepth?: number | null
  /**
   * DF246: a recut pocket re-clears what the earlier run cut only from this depth below the stock
   * face (mm); null or absent otherwise (docs/modes/cut-state.md#rework-margin-df246).
   */
  readonly rework?: number | null
}

/** `plan.operation.list` `level` (PW11). */
export interface LevelView {
  readonly value: FeedsLevel
  /** AC3 `adaptiveStart`: an adaptive pass in metal at its first load (50 %). */
  readonly source: 'pass' | 'machine' | 'default' | 'adaptiveStart'
  /** AC3: the pass's load (%), when it runs at one (`value` is the nearest level). */
  readonly load?: number
  readonly held?: true
  readonly aeHeld?: true
}

/** `plan.operation.list` `levels` (PW11): the cutting pass at one level (mm, mm/min, %). */
export interface LevelRowView {
  readonly level: FeedsLevel
  readonly stepdown: number | null
  readonly stepover: number | null
  readonly feedRate: number | null
  readonly spindleLoad: number | null
  readonly rate: number | null
  readonly held: boolean
}

/** The plan machine copy's default feeds level (PW11; absent = normal). */
export function machineFeedsLevel(plan: PlanDTO): FeedsLevel {
  const v = plan.snapshots.find((s) => s.id === plan.machine)?.values as
    { feedsLevel?: FeedsLevel } | undefined
  return v?.feedsLevel ?? 'normal'
}

/** `plan.stale.list`. */
export interface PlanStale {
  /** Its inputs have changes not applied yet: the plan updates on Apply (P2). */
  readonly pendingApply?: boolean
  readonly partRemoved: boolean
  readonly partChanged: readonly string[]
  /** The plan's stock against the part's (DF697), sizes in mm; null or absent = the same. */
  readonly stock?: {
    readonly state: 'changed' | 'planOnly'
    readonly plan: readonly number[]
    readonly design: readonly number[]
    /** DF1532: the plan's and the part's shape, unless both are blocks. */
    readonly shapes?: readonly string[]
  } | null
  readonly rebuildBlocked: string | null
  readonly operations: readonly {
    operationId: string
    changedInDesign: boolean
    removedFromDesign: boolean
    /** Switched off in Design (DF106); absent from plans read before it. */
    disabledInDesign?: boolean
    editedInPlan: boolean
    /** The design's tool field changed (E4); absent from plans read before it. */
    designToolChanged?: boolean
  }[]
  readonly libraryCopies: readonly {
    snapshotId: string
    kind: 'stock' | 'tool' | 'machine' | 'workholding'
    libraryItemId: string
    status: 'libraryChanged' | 'libraryRemoved' | 'libraryUnreadable'
    blocked: string | null
  }[]
}

/** Whether the design moved on from the plan's snapshot (rebuild offered). */
export function designStale(s: PlanStale): boolean {
  return (
    s.partRemoved ||
    s.partChanged.length > 0 ||
    s.operations.some((o) => o.changedInDesign || o.removedFromDesign || o.disabledInDesign)
  )
}

/** Whether more than the stock moved on (DF697: the stock has its own label). */
export const designStaleBesidesStock = (s: PlanStale): boolean =>
  designStale({
    ...s,
    partChanged:
      s.stock?.state === 'changed' ? s.partChanged.filter((f) => f !== 'stock') : s.partChanged,
  })

/** An item listed under "Off" in the plan navigator (DF106). */
export interface OffItem {
  /** The design operation or feature id (a top-level unit). */
  readonly id: string
  readonly name: string
  /** Switched off in this plan only (can be enabled here) or in Design (read-only here). */
  readonly where: 'plan' | 'design'
  /** The part the item is read from, and its first operation (the row icon). */
  readonly part: PartDTO
  readonly operation: PartDTO['operations'][number] | undefined
}

/**
 * The items switched off for this plan (DF106, plan-v0.4.md § Disabling in a plan): its own list,
 * then the design's own list (items it still copies – a settled plan from before – show in their
 * row with "Off in design" instead).
 */
export function offItems(doc: ProjectDoc, plan: PlanDTO): OffItem[] {
  // PF6: each planned part's record, with the plan's ids
  const records = designRecords(plan, doc)
  const item = (part: PartDTO, id: string, where: OffItem['where']): OffItem | undefined => {
    const operation = part.operations.find((o) => o.id === id || o.featureId === id)
    const name =
      part.operations.find((o) => o.id === id)?.name ??
      part.features?.find((f) => f.id === id)?.name
    return name === undefined ? undefined : { id, name, where, part, operation }
  }
  const mine = plan.disabled ?? []
  const own = mine.flatMap((id) => item(plan.design.taken, id, 'plan') ?? [])
  const copied = (id: string) =>
    plan.design.part.operations.some((o) => o.id === id || o.featureId === id)
  const design = records.flatMap((record) =>
    [...disabledState(record).roots]
      .filter((id) => !mine.includes(id) && !copied(id))
      .flatMap((id) => item(record, id, 'design') ?? []),
  )
  return [...own, ...design]
}

/**
 * The plan's disabled list with the design items plan operation `op` machines switched off too
 * (their top-level units: an owned operation switches its feature, DF106); undefined for an
 * alignment aid.
 */
export function disableInPlanList(plan: PlanDTO, op: PlanOperationDTO): string[] | undefined {
  if (op.aid !== undefined) return undefined
  const units = op.designOperationIds.map((id) => unitOfOperation(plan.design.taken, id))
  return [...new Set([...(plan.disabled ?? []), ...units])]
}

/** A plan operation row's stale flag. */
export type RowStale = 'removed' | 'offInDesign' | 'changed' | 'edited'

/** The stale flag of a plan operation row (the first that applies). */
export function rowStale(
  s: PlanStale | undefined,
  designOperationIds: readonly string[],
): RowStale | undefined {
  const mine = s?.operations.filter((o) => designOperationIds.includes(o.operationId)) ?? []
  if (mine.some((o) => o.removedFromDesign)) return 'removed'
  if (mine.some((o) => o.disabledInDesign === true)) return 'offInDesign'
  if (mine.some((o) => o.changedInDesign)) return 'changed'
  if (mine.some((o) => o.editedInPlan)) return 'edited'
  return undefined
}

/** `plan.toolpath.get` per plan operation. */
export interface ToolpathEntry {
  readonly toolpath: Toolpath | null
  readonly stale: boolean
  /** The plan's inputs have changes not applied yet (P2): outdated until Apply. */
  readonly pendingApply?: boolean
  /** How far the current toolpath's tool reaches past the stock sides (mm, DF59); null if stale. */
  readonly overreach?: Overreach | null
  /** DF122: after its roughing, what the roughing left (WCS mm); null without one or if stale. */
  readonly rest?: RestView | null
}

/** `plan.toolpath.get` `rest` (DF122): the rest region at the roughing's lowest level. */
export interface RestView {
  readonly level: number
  readonly area: number
  readonly patch: readonly {
    readonly outer: readonly (readonly [number, number])[]
    readonly holes: readonly (readonly (readonly [number, number])[])[]
  }[]
}

/**
 * DF122: the rest region the Plan viewport shades, while a plan operation cut after its roughing
 * or that roughing is selected (in the setup shown); undefined otherwise.
 * Doc: docs/modes/roughing.md#plan-viewport-rest-shading
 */
export function shownRest(
  plan: PlanDTO,
  setup: SetupDTO,
  selected: string | null,
  toolpaths: Readonly<Record<string, ToolpathEntry>>,
): RestView | undefined {
  if (selected === null) return undefined
  const owner = setup.operations.find(
    (o) =>
      toolpaths[o.id]?.rest != null &&
      (o.id === selected || roughingBefore(plan, o)?.id === selected),
  )
  return owner === undefined ? undefined : (toolpaths[owner.id]?.rest ?? undefined)
}

/**
 * A setup's reach past the stock (DF59): the per-side maximum over its plan operations, or
 * `undefined` while any of their toolpaths is missing or outdated.
 * Doc: docs/modes/plan-v0.2.md#tool-reach-past-the-stock-and-clamps-hardening-df59-interim
 */
export function setupOverreach(
  plan: PlanDTO,
  setup: SetupDTO,
  toolpaths: Readonly<Record<string, ToolpathEntry>>,
): Overreach | undefined {
  const list: Overreach[] = []
  for (const op of machinedOperations(plan, setup)) {
    if (op.laser !== undefined) continue
    const e = toolpaths[op.id]
    if (notCut(e)) continue
    if (e === undefined || toolpathState(e, undefined) !== 'ready' || !e.overreach) return undefined
    list.push(e.overreach)
  }
  return maxOverreach(list)
}

/**
 * RE4: the operation is not cut at all: its chamfers' edges are gone, or a toolpath cannot follow
 * them yet (`plan.toolpath.get`: none, and that is up to date).
 * Doc: docs/modes/edge-chamfers.md#chamfers-a-plan-does-not-cut
 */
export const notCut = (entry: ToolpathEntry | undefined): boolean =>
  entry !== undefined && entry.toolpath === null && !entry.stale

export function toolpathState(
  entry: ToolpathEntry | undefined,
  failure: AppErrorData | undefined,
): ToolpathState {
  if (failure !== undefined) return 'failed'
  if (notCut(entry)) return 'notCut'
  if (entry === undefined || entry.toolpath === null) return 'none'
  return entry.stale || entry.pendingApply === true ? 'stale' : 'ready'
}

/** Error findings block generation and export (plan-v0.1.md: `plan.check`, `plan.order`). */
export const isError = (w: PlanWarning): boolean => w.severity === 'error'
/** A hard warning; `info` findings are notes and are not counted as warnings (ui.md#warnings-and-dfm). */
export const isWarning = (w: PlanWarning): boolean => w.severity === 'warning'

// ── feeds and speeds ──────────────────────────────────────────────────────────────────────

export const FEED_KIND: Record<FeedField, QuantityKind> = {
  spindleSpeed: 'spindleSpeed',
  feedRate: 'feedRate',
  plungeRate: 'feedRate',
  stepdown: 'length',
  stepover: 'length',
}

/** Bare-number unit of a feeds field in the project unit system. */
export function feedUnit(field: FeedField, units: UnitSystem): UnitId {
  switch (FEED_KIND[field]) {
    case 'spindleSpeed':
      return 'rpm'
    case 'feedRate':
      return units === 'mm' ? 'mm/min' : 'in/min'
    default:
      return units === 'mm' ? 'mm' : 'in'
  }
}

/** Display precision of a feeds field (rpm whole, feeds 0.1 mm/min, lengths 0.001 mm). */
function decimals(field: FeedField, units: UnitSystem): number {
  if (field === 'spindleSpeed') return 0
  if (FEED_KIND[field] === 'feedRate') return units === 'mm' ? 1 : 2
  return units === 'mm' ? 3 : 4
}

const trim = (n: number, d: number): string =>
  n
    .toFixed(d)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '')

/**
 * A resolved value (mm, mm/min or rpm, as `plan.operation.list` returns it) as a quantity in the
 * project unit system, rounded to the field's precision, so the field shows it like a typed one.
 */
export function feedQuantity(
  field: FeedField,
  valueMm: number,
  units: UnitSystem,
): Quantity | undefined {
  const unit = feedUnit(field, units)
  const v = units === 'inch' && field !== 'spindleSpeed' ? valueMm / 25.4 : valueMm
  const q = Quantity.parse(`${trim(v, decimals(field, units))} ${unit}`, {
    kind: FEED_KIND[field],
    defaultUnit: unit,
  })
  return q.isOk() ? q.unwrap() : undefined
}

/**
 * An entered value as the field shows it: in the field's unit, formatted like a preset's or the
 * calculator's value ("400" reads "400 mm/min"), so entered and recommended values read alike.
 */
export function enteredQuantity(
  field: FeedField,
  dto: QuantityDTO,
  units: UnitSystem,
): Quantity | undefined {
  const r = Quantity.fromDTO(dto)
  const q = r.isOk() ? r.unwrap() : undefined
  return q === undefined ? undefined : (feedQuantity(field, q.canonical, units) ?? q)
}

/** A length in mm as text in the project units ("6 mm", "0.236 in"). */
export function lengthText(mm: number, units: UnitSystem): string {
  return units === 'mm' ? `${trim(mm, 3)} mm` : `${trim(mm / 25.4, 4)} in`
}

/**
 * Feeds fields a kind uses, the ones core accepts (`feedFieldsOf`): a drilling and a chamfer have
 * no stepdown or stepover (DF142, TG #490: a chamfer's Stepdown field was refused by core), its
 * roughing pass (`passType` `rough`) has (DF959), and a chamfer in a solid groove (`oneSided`, DF1338).
 */
export function feedFields(
  kind: OperationKind,
  passType?: string,
  oneSided = false,
): readonly FeedField[] {
  return feedFieldsOf(kind, passType, oneSided)
}

// ── strategy ──────────────────────────────────────────────────────────────────────────────

/** Strategy parameters entered as an angle (°); the other quantities are lengths. */
export const ANGLE_KEYS: ReadonlySet<StrategyKey> = new Set([
  'rampAngle',
  'helixAngle',
  'angle',
  'angle2',
])
/** Strategy parameters that are a choice of a few values. */
export const CHOICE_KEYS: ReadonlySet<StrategyKey> = new Set([
  'direction',
  'pattern',
  'axis',
  'entry',
  'cycle',
  'springPass',
  'bothWays',
  'workAreaClip',
  // PW13
  'finishDirection',
  'lead',
  'order',
  // DF1002
  'floorPattern',
  // DF1360
  'testStrip',
  // DF1359
  'spotMotion',
])

/** A resolved strategy length (mm) or angle (°) as a quantity in the project units. */
export function strategyQuantity(
  key: StrategyKey,
  value: number,
  units: UnitSystem,
): Quantity | undefined {
  if (key === 'speed') {
    // DF234 LZ4: a laser mark's feed
    const q = Quantity.parse(
      units === 'mm' ? `${trim(value, 1)} mm/min` : `${trim(value / 25.4, 2)} in/min`,
      { kind: 'feedRate', defaultUnit: units === 'mm' ? 'mm/min' : 'in/min' },
    )
    return q.isOk() ? q.unwrap() : undefined
  }
  const angle = ANGLE_KEYS.has(key)
  const unit: UnitId = angle ? 'deg' : units === 'mm' ? 'mm' : 'in'
  const text = angle
    ? `${trim(value, 2)}°`
    : `${trim(units === 'mm' ? value : value / 25.4, units === 'mm' ? 3 : 4)} ${unit}`
  const q = Quantity.parse(text, { kind: angle ? 'angle' : 'length', defaultUnit: unit })
  return q.isOk() ? q.unwrap() : undefined
}

/** DF234 LZ4, LZ6: a laser pass's own keys are the dock's own group (LaserPass.tsx). */
const LASER_ONLY: ReadonlySet<StrategyKey> = new Set(
  fieldsOf('laserFill', 'pocket').filter((k) => k !== 'angle' && k !== 'bothWays'),
)

/**
 * The strategy parameters the inspector shows for a kind, in table order, given the resolved
 * values (docs/conventions/ui.md#plan-mode-task-37: only parameters that apply). `through`: a
 * drilling through the stock, a through profile (not a blind groove) or a pattern's through
 * pocket (patterns P4): breakthrough applies.
 */
export function shownStrategyKeys(
  kind: OperationKind,
  resolved: Readonly<Record<string, number | string>>,
  through: boolean,
): StrategyKey[] {
  const entry = resolved['entry']
  const cycle = resolved['cycle']
  /** FP1–FP3: a covering floor pattern's own params with that pattern alone. */
  const coverKey = (key: StrategyKey): boolean => {
    if (key === 'floorPattern') return resolved['floorAllowance'] !== undefined
    if (key === 'angle' || key === 'angle2') return resolved['floorPattern'] === 'crosshatch'
    if (key === 'centreX' || key === 'centreY') return resolved['floorPattern'] === 'rings'
    if (key === 'morph') return resolved['floorPattern'] === 'outlineRings'
    return true
  }
  const applies = (key: StrategyKey): boolean => {
    switch (kind) {
      case 'pocket':
        // PW6: a floor pass's allowance with the floor pass
        if (key === 'floorAllowance') return resolved['floorAllowance'] !== undefined
        if (key === 'springPass') return Number(resolved['finishAllowance'] ?? 0) > 0
        // PW13: the walls pass's options with a walls pass; the lead radius with arc leads
        if (key === 'finishDirection' || key === 'lead')
          return Number(resolved['finishAllowance'] ?? 0) > 0
        if (key === 'leadRadius')
          return Number(resolved['finishAllowance'] ?? 0) > 0 && resolved['lead'] === undefined
        if (key === 'helixDiameter' || key === 'helixAngle') return entry === 'helix'
        if (key === 'rampAngle') return entry !== 'plunge'
        if (key === 'finishStepdown') return Number(resolved['finishAllowance'] ?? 0) > 0
        if (key === 'breakthrough') return through
        // AC4b: both ways with adaptive clearing only
        if (key === 'bothWays') return resolved['clearing'] === 'adaptive'
        return coverKey(key)
      case 'profile':
        if (key === 'breakthrough') return through
        // AC7: both ways with adaptive clearing only (as a pocket's)
        if (key === 'bothWays') return resolved['clearing'] === 'adaptive'
        if (
          key === 'finishStepdown' ||
          key === 'springPass' ||
          key === 'finishDirection' ||
          key === 'lead'
        )
          return Number(resolved['finishAllowance'] ?? 0) > 0
        if (key === 'leadRadius')
          return Number(resolved['finishAllowance'] ?? 0) > 0 && resolved['lead'] === undefined
        return key !== 'rampAngle' || entry === 'ramp'
      case 'drilling':
        if (key === 'peckDepth' || key === 'peckDecrement')
          return cycle === 'peck' || cycle === 'chipBreak'
        // PW6: the smallest peck of a decreasing schedule
        if (key === 'minPeck') return resolved['peckDecrement'] !== undefined
        if (key === 'chipBreakBack') return cycle === 'chipBreak'
        if (key === 'helixPitch' || key === 'rampAngle') return cycle === 'helix'
        if (key === 'breakthrough') return through
        return true
      case 'chamfer':
        // EB7: the scallop of a fillet's ball end mill rings only
        if (key === 'scallop') return resolved['scallop'] !== undefined
        // DF886: a V-bit contour's tip offset only
        if (key === 'tipOffset') return resolved['tipOffset'] !== undefined
        return key !== 'rampAngle' || entry === 'contour'
      case 'line':
        // DF147 SL3: breakthrough for a through Line only
        if (key === 'breakthrough') return through
        return key !== 'rampAngle' || entry !== 'plunge'
      case 'facing':
        // PW6, DF1002: the floor pass's allowance and pattern with the floor pass
        if (key === 'floorAllowance' || key === 'floorPattern')
          return resolved['floorAllowance'] !== undefined
        if (key === 'bothWays') return resolved['floorPattern'] === 'crosshatch'
        return coverKey(key)
      case 'mark':
        // DF234 LZ7: only its laser pass's (shown with the pass)
        return false
      case 'surfaceFinish':
        // DF1359: only its one pass's; the group shows that pass's keys (`passKeys`)
        return true
    }
  }
  return STRATEGY_KEYS[kind].filter((k) => !LASER_ONLY.has(k) && applies(k))
}

/**
 * The params `own` of a decorative pass or a slope finish, in table order: all of them apply (its
 * `angle` or centre is not a floor pattern's, `shownStrategyKeys`).
 */
export const ownPassKeys = (kind: OperationKind, own: readonly StrategyKey[]): StrategyKey[] => [
  ...STRATEGY_KEYS[kind].filter((k) => own.includes(k)),
  ...own.filter((k) => !STRATEGY_KEYS[kind].includes(k)),
]

/** DF1359: `machinedOperation` of an operation of `plan`: what its row, toolpath and tool are. */
export const machinedIn = (plan: Pick<PlanDTO, 'setups'>, op: PlanOperationDTO): PlanOperationDTO =>
  machinedOperation(
    plan.setups.find((s) => s.operations.some((o) => o.id === (op.tileOf ?? op.id))),
    op,
  )

/** DF258: the tool copy's diameter (mm) from the plan's snapshot; undefined without one. */
export function toolDiameter(plan: PlanDTO, snapshotId: string | undefined): number | undefined {
  const v = plan.snapshots.find((x) => x.id === snapshotId)?.values as
    { diameter?: QuantityDTO } | undefined
  if (v?.diameter === undefined) return undefined
  const q = Quantity.fromDTO(v.diameter)
  return q.isOk() ? q.unwrap().canonical : undefined
}

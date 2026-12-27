// The Plan operation workbench as a pure model (v0.7 PW5): the Plan dock's tab registry and its
// default arrangements per window size class, the canvas views and their remembered choice, the
// pass list of the selected operation (from the setup's persisted passes, PW4) with which pass is
// shown and `[`/`]` stepping, the pass types an operation may get back, and the 3D view's focus on
// the selected operation (its toolpath index and the box framed). No DOM, no React.
// Doc: docs/plans/proposal-plan-workbench.md#layout, #implementation-pw5
import type { PassDTO, PlanDTO, PlanOperationDTO } from '../../../../../core/plan/plan.dto'
import {
  COVER_LEAVE_MAX,
  COVER_LEAVE_MIN,
  type CoverPattern,
} from '../../../../../core/plan/passes/cover'
import { METALS } from '../../../../../core/plan/strategy'
import type { PassArg } from '../../../../../core/plan/passes/edit'
import {
  fieldsOf,
  isCutType,
  OVERRIDABLE,
  SHAREABLE,
  type StrategyKey,
} from '../../../../../core/plan/passes/fields'
import { planOpLabel } from '../../../../../core/plan/labels'
import { share } from '../../../../../core/plan/passes/share'
import { isLaserType, type PassType } from '../../../../../core/plan/passes/model'
import {
  operationPasses,
  passSetupOf,
  passTypesOf,
  targetOf,
} from '../../../../../core/plan/passes/persisted'
import type { OperationKind } from '../../../../../core/design/part.dto'
import { passField } from '../operation-fields'
import { shareContextOf } from '../share-context'
import type { DockSizeClass, DockTabSpec } from '../../../shell/dock-layout'
import type { Placement } from '../../../../../core/geometry/model'
import type { Box } from '../../../viewport/mesh'
import { placeBox, toolpathBounds, type ToolpathLines } from '../../../viewport/toolpath-lines'

/**
 * The Plan dock's tabs (proposal § The dock in Plan): the pass is a selection inside them, not a
 * tab. Least pane widths in rem (Passes: the 14 rem pass list beside 22 rem of params, the least
 * where a field's note keeps its way back beside a 124 px label, measured at 1280 × 800); default
 * arrangements: narrow one pane [Passes, Feeds, Presets]; wide [Passes, Presets] · [Feeds]; extra
 * wide [Passes] · [Feeds] · [Presets].
 */
export const PLAN_DOCK_TABS = [
  { id: 'passes', minWidthRem: 36 },
  { id: 'feeds', minWidthRem: 22, defaultPane: { wide: 1, xwide: 1 } },
  { id: 'presets', minWidthRem: 22, defaultPane: { xwide: 2 } },
] as const satisfies readonly DockTabSpec[]

export type PlanDockTab = (typeof PLAN_DOCK_TABS)[number]['id']

/**
 * The canvas views of the workbench (proposal § What the centre shows): the operation drawing
 * (PW9), the simulated stock along the operation's passes (PW10), the 3D view and, where the
 * window is extra wide (≥ 1680 px), the split: the drawing beside the 3D view (PW10).
 */
export const CANVAS_VIEWS = ['drawing', 'simulation', '3d', 'split'] as const
export type CanvasView = (typeof CANVAS_VIEWS)[number]

/** The view an operation opens on until the user chooses: the Drawing (PQ1, since PW9). */
export const DEFAULT_CANVAS_VIEW: CanvasView = 'drawing'

/** The views a size class offers: the split only where both halves keep their size (xwide). */
export function canvasViewsOf(cls: DockSizeClass): readonly CanvasView[] {
  return cls === 'xwide' ? CANVAS_VIEWS : CANVAS_VIEWS.filter((v) => v !== 'split')
}

/** The view a size class opens on: the split where it is offered (PW10), else the Drawing. */
export const defaultCanvasView = (cls: DockSizeClass): CanvasView =>
  cls === 'xwide' ? 'split' : DEFAULT_CANVAS_VIEW

/** The remembered canvas view's key per window size class (app settings, `inspectorTabs`). */
export const canvasKey = (cls: DockSizeClass): string => `plan.canvas.${cls}`

/** A remembered value as a canvas view of the size class, else its default. */
export function canvasViewOf(value: string | undefined, cls: DockSizeClass = 'wide'): CanvasView {
  return (canvasViewsOf(cls) as readonly string[]).includes(value ?? '')
    ? (value as CanvasView)
    : defaultCanvasView(cls)
}

/** `W`: to the 3D view; from it back to the drawing (the split where it is offered). */
export const otherCanvasView = (v: CanvasView, cls: DockSizeClass = 'wide'): CanvasView =>
  v !== '3d' ? '3d' : cls === 'xwide' ? 'split' : 'drawing'

/** One row of the Passes tab's pass list. */
export interface PassRow {
  readonly id: string
  readonly type: PassType
  readonly enabled: boolean
  /** The operations it targets (> 1: shared, `⧉ n`). */
  readonly targets: number
  /** PW8: their plan operation ids, in the order they are cut. */
  readonly targetIds: readonly string[]
  /** PW8: the keys this operation overrides on a shared pass (its own values). */
  readonly overridden: readonly string[]
  /**
   * Its enable box may be toggled: a finishing (`walls`) pass may be switched off, an operation's
   * only cutting pass not (`plan.pass` `lastCut`: switch the operation off instead).
   */
  readonly toggles: boolean
  /**
   * It may be removed from the operation: not its cutting pass (the operation is switched off
   * instead), a surface finish's one pass, nor a skin pass (it comes with the profile).
   */
  readonly removable: boolean
}

/** The passes only a surface finish of Design brings (surface-finish.md § Plan). */
const isFinishPass = (t: PassType): boolean => t === 'perlee' || t === 'brush'

/** The passes targeting `op`, in machining order (the setup's `passes`, PW4). */
export function passRows(plan: Pick<PlanDTO, 'setups'>, op: PlanOperationDTO): PassRow[] {
  const passes = operationPasses(plan, op)
  const cuts = passes.filter((p) => isCutType(p.type) && p.enabled).length
  const id = op.tileOf ?? op.id
  return passes.map((p) => ({
    id: p.id,
    type: p.type,
    enabled: p.enabled,
    targets: p.targets.length,
    targetIds: p.targets.map((t) => t.op),
    overridden: Object.keys(targetOf(p, id)?.overrides ?? {}),
    // DF1359: a surface finish's one pass stays on too
    toggles: isCutType(p.type)
      ? !p.enabled || cuts > 1
      : !isFinishPass(p.type) || passes.length > 1,
    removable:
      !isCutType(p.type) && p.type !== 'skin' && !isFinishPass(p.type) && passes.length > 1,
  }))
}

/**
 * The pass shown: the one chosen for the operation while it targets it, else the first; LZ6: the
 * laser's when the laser draws the operation instead of cutting it.
 */
export function shownPass(
  rows: readonly PassRow[],
  chosen: string | undefined,
): PassRow | undefined {
  const drawn = !rows.some((r) => r.enabled && isCutType(r.type))
  return (
    rows.find((r) => r.id === chosen) ??
    (drawn ? rows.find((r) => r.enabled && isLaserType(r.type)) : undefined) ??
    rows[0]
  )
}

/** `[` (−1) / `]` (+1): the previous or next pass of the list, stopping at its ends. */
export function stepPass(
  rows: readonly PassRow[],
  current: string | undefined,
  step: -1 | 1,
): string | undefined {
  if (rows.length === 0) return undefined
  const at = rows.findIndex((r) => r.id === current)
  const next = at < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, at + step))
  return rows[next]!.id
}

/**
 * The default pass types `op` no longer has (a pocket whose walls pass was removed) and the
 * optional ones it has not got (PW6: a pocket's or facing's floor pass): what the list's add
 * menu offers (`plan.operation.update { passes: [{ type }] }`).
 */
export function addablePassTypes(
  plan: Pick<PlanDTO, 'setups' | 'design' | 'snapshots'>,
  op: PlanOperationDTO,
  /** The machine has a laser head: without one a laser pass could only be refused (LZ6). */
  laser = false,
): PassType[] {
  const have = new Set(operationPasses(plan, op).map((p) => p.type))
  // DF1359: perlage is a surface finish of its own (Design's Add), no pass to add any more
  return passTypesOf(plan, op).filter(
    (t) => !have.has(t) && !isFinishPass(t) && (laser || !isLaserType(t)),
  )
}

/** The strategy keys a pass shows in an operation of `kind` (`fieldsOf`, PW2). */
export const passKeys = (type: PassType, kind: OperationKind): readonly StrategyKey[] =>
  fieldsOf(type, kind)

/**
 * PW8: a Roughing pass's clearing fields (direction, entry, helix Ø, ramp angle, corner radius,
 * breakthrough): the Clearing pass's field set of the operation kind, the stock to leave apart
 * (its own fields beside the roughing tool).
 */
export const roughClearingKeys = (kind: OperationKind): readonly StrategyKey[] =>
  fieldsOf('clear', kind)

/** PW8: a Roughing pass's values as target `op` cuts them: the pass's, then its own overrides. */
export function roughPassValues(pass: PassDTO, op: string): Record<string, unknown> {
  return { ...pass.params, ...targetOf(pass, op)?.overrides }
}

/**
 * PW8: the `passes` edit of a strategy edit made in a Roughing pass's clearing fields: on a pass
 * shared by several operations a key a target may override is this target's override (as the
 * core's flat edit does for other passes, `passArgsFor`), every other key the pass's params.
 * Clearing an override the target does not have sends nothing.
 */
export function roughPassArgs(
  pass: PassDTO,
  op: string,
  strategy: Readonly<Record<string, string | null | undefined>>,
): PassArg[] {
  const params: Record<string, string | null> = {}
  const override: Record<string, string | null> = {}
  const own = targetOf(pass, op)?.overrides ?? {}
  for (const [k, v] of Object.entries(strategy)) {
    if (v === undefined) continue
    if (pass.targets.length > 1 && OVERRIDABLE[pass.type].includes(k as StrategyKey)) {
      if (v === null && (own as Record<string, unknown>)[k] === undefined) continue
      override[k] = v
    } else params[k] = v
  }
  const arg = {
    id: pass.id,
    ...(Object.keys(params).length > 0 ? { params } : {}),
    ...(Object.keys(override).length > 0 ? { override } : {}),
  }
  return Object.keys(arg).length > 1 ? [arg as PassArg] : []
}

/** `lines`: a facing's rows, zigzag or one way; `offset`: a pocket's rings. */
export type FinishChoice = 'lines' | 'offset' | CoverPattern

/**
 * The `passes` edit that gives a facing or pocket the finish pattern `choice`: on its floor pass `pass`,
 * else on one it adds, switched on. A leave the pattern does not take goes back to its default.
 * `lines`: rows again, one way in metal (as a new facing there is finished), else as the clearing;
 * a pocket's (`offset`): its rings.
 */
export function finishPatternArgs(
  plan: Pick<PlanDTO, 'snapshots' | 'design'>,
  pass: PassDTO | undefined,
  choice: FinishChoice,
): PassArg[] {
  const at = pass === undefined ? { type: 'floor' as const } : { id: pass.id }
  if (choice === 'offset') return [{ ...at, params: { floorPattern: null } }]
  if (choice === 'lines') {
    const stock = plan.snapshots.find((s) => s.id === plan.design.part.stock)
    const metal = stock?.kind === 'stock' && METALS.has(stock.values.material.class)
    return [{ ...at, params: { floorPattern: metal ? 'oneWay' : null } }]
  }
  const leave = (pass?.params.floorAllowance as { canonical?: number } | undefined)?.canonical
  const reset = leave !== undefined && (leave < COVER_LEAVE_MIN || leave > COVER_LEAVE_MAX)
  return [
    {
      ...at,
      enabled: true,
      params: { floorPattern: choice, ...(reset ? { floorAllowance: null } : {}) },
    },
  ]
}

/**
 * The pass that owns a finding's field (`strategy.<key>`) among `rows`, for its reveal in the
 * dock; undefined for other fields or when no listed pass owns it.
 */
export function passOfField(
  rows: readonly PassRow[],
  kind: OperationKind,
  field: string,
): string | undefined {
  // DF880: an own-tool pass's field (`passes.<type>.<field>`) is its pass's
  const pass = passField(field)
  if (pass !== undefined) return rows.find((r) => r.type === pass.type)?.id
  if (!field.startsWith('strategy.')) return undefined
  const key = field.slice('strategy.'.length) as StrategyKey
  return rows.find((r) => fieldsOf(r.type, kind).includes(key))?.id
}

/**
 * DF880: the field slot (`data-plan-field`) a finding's field has in the dock while its pass is
 * shown: an own-tool pass's (`passes.<type>.<field>`) as its pass's own groups name it (a feeds
 * field bare, as DecorFeeds' Feeds group; a param `strategy.<field>`, as DecorPass's; its tool
 * `passes.<type>.tool`, as `tool` is the operation's own); every other field as it is.
 */
export function dockSlotOfField(field: string, feedFields: ReadonlySet<string>): string {
  const pass = passField(field)
  if (pass === undefined) return field
  if (pass.field === 'tool') return field
  // a finishing pass's own groups name its slots so (FinishFeed, FloorPass)
  if (pass.type === 'floor') {
    if (pass.field === 'floorPattern') return 'passes.floor.pattern'
    if (pass.field === 'stickout' || feedFields.has(pass.field)) return field
  }
  return feedFields.has(pass.field) ? pass.field : `strategy.${pass.field}`
}

/**
 * The dock tab holding a finding's field: the pass params on Passes, feeds fields on Feeds, the
 * cutting preset on Presets; undefined for the inspector's own fields (tool, stickout, Z from).
 */
export function dockTabOfField(
  field: string,
  feedFields: ReadonlySet<string>,
): PlanDockTab | undefined {
  // DF880: an own-tool pass's field: its feeds on Feeds, its tool and params on Passes
  const pass = passField(field)
  if (pass !== undefined) return feedFields.has(pass.field) ? 'feeds' : 'passes'
  if (field.startsWith('strategy.')) return 'passes'
  if (feedFields.has(field)) return 'feeds'
  if (field === 'presetName') return 'presets'
  return undefined
}

/**
 * The drawn toolpath (index as `ToolpathLines.starts`) of the plan operation `id`, given the
 * operation ids of the drawn toolpaths in order; −1 when it has none drawn.
 */
export const focusedToolpath = (drawnIds: readonly string[], id: string | null): number =>
  id === null ? -1 : drawnIds.indexOf(id)

/** Least side (mm) of a framed toolpath box, so a single hole is not filled edge to edge. */
export const TOOLPATH_FOCUS_MIN_MM = 30

/**
 * The part-frame box of toolpath `index` (its segments' WCS box placed by the setup's frame),
 * grown about its centre to `TOOLPATH_FOCUS_MIN_MM`: what the 3D view frames for the selected
 * operation. Undefined without segments.
 */
export function toolpathBox(
  lines: ToolpathLines,
  index: number | readonly number[],
  frame?: Placement,
): Box | undefined {
  const own = [index].flat().flatMap((i) => toolpathBounds(lines, i) ?? [])
  const reach = (k: 0 | 1 | 2) => [
    Math.min(...own.map((b) => b.min[k])),
    Math.max(...own.map((b) => b.max[k])),
  ]
  const all = ([0, 1, 2] as const).map(reach) as [number[], number[], number[]]
  const box =
    own.length === 0
      ? undefined
      : placeBox(
          {
            min: [all[0][0]!, all[1][0]!, all[2][0]!],
            max: [all[0][1]!, all[1][1]!, all[2][1]!],
          },
          frame,
        )
  if (box === undefined) return undefined
  const grow = (i: number) => Math.max(0, TOOLPATH_FOCUS_MIN_MM - (box.max[i]! - box.min[i]!)) / 2
  return {
    min: [box.min[0] - grow(0), box.min[1] - grow(1), box.min[2] - grow(2)],
    max: [box.max[0] + grow(0), box.max[1] + grow(1), box.max[2] + grow(2)],
  }
}

/** A pass the shown pass may join (`Share with ▾`): its id and the operations it cuts. */
export interface ShareChoice {
  readonly passId: string
  readonly label: string
}

/**
 * PW8: the passes of `op`'s setup its pass `row` may join (`plan.operation.update { passes: [{ id,
 * join }] }`): of the same type, shareable, cutting operations of the same kind with the same tool,
 * the operation's own values fitting as overrides, and the join keeping the order rules (`share`,
 * UXP4: the command's own check, so nothing it would refuse is offered).
 */
export function shareChoices(
  plan: Pick<PlanDTO, 'setups' | 'design' | 'snapshots'>,
  op: PlanOperationDTO,
  row: PassRow,
): ShareChoice[] {
  const id = op.tileOf ?? op.id
  const setup = passSetupOf(plan, op)
  const own = setup?.passes.find((p) => p.id === row.id)
  if (setup === undefined || own === undefined || !SHAREABLE[own.type] || op.aid !== undefined)
    return []
  const others = setup.passes.filter(
    (p) => p.id !== own.id && p.type === own.type && targetOf(p, id) === undefined,
  )
  const context = others.length === 0 ? undefined : shareContextOf(plan, setup)
  if (context === undefined) return []
  const name = (o: string) => {
    const x = setup.operations.find((q) => q.id === o)
    return x === undefined ? o : planOpLabel(plan.design.part, x)
  }
  return others
    .filter((p) => 'ok' in share(setup.passes, own, p, id, context))
    .map((p) => ({ passId: p.id, label: p.targets.map((t) => name(t.op)).join(', ') }))
}

// The per-kind parameter fields of one design operation, grouped as in the parameter tables of
// design.md (Shape, Position, Depth, Corners, Hole, Slot, Tabs): each a QuantityInput (or a
// choice) whose commit is one update command through `ctx.send`, with its warnings and errors at
// the field. Shared by the Design inspector (`design.<kind>.update`) and the plan inspector's
// "Part (plan copy)" group (`plan.design.operation.update`, task E3b), never copied. The tool
// field (task F5, design only) comes in as `tool`. Layout per kind (DF110, S3): the target table of
// inspector-layout.md – rarely used fields (Anchor, Rotation, Floor fillet radius, tab positions)
// behind a More row, Corners / Tabs / Slot as accordions; a hidden field with an error or a
// finding opens its More row or accordion (`problemAt`), so nothing is hidden with a problem.
// Doc: docs/conventions/ui.md#quantity-and-expression-input, #selection-and-picking,
// #design-and-plan-controls-v02; docs/modes/design.md#operations-v01;
// docs/conventions/inspector-layout.md#per-inspector-target-layout
import { useEffect, useState } from 'react'
import type { ConstructionEntry } from '../../../../core/design/evaluation'
import { fieldContext, namedIds, type FieldKind } from '../../../../core/design/operation'
import { partIssueText } from '../../../../core/design/issue-text'
import {
  DRILL_BOTTOMS,
  type OperationDTO,
  type PartDTO,
  type ProfileSkinDTO,
} from '../../../../core/design/part.dto'
import { SPOT_ANGLE, spotDepth } from '../../../../core/design/spot'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { derivedLength } from '../../../../core/design/hole'
import { STOCK_FACE } from '../../../../core/geometry/face'
import { Rational } from '../../../../core/quantity/rational'
import { Quantity } from '../../../../core/quantity/quantity'
import type { DfmWarning } from '../../../../core/geometry/model'
import type { UnitSystem } from '../../../../core/project/document'
import type { QuantityKind } from '../../../../core/quantity/units'
import type { AppErrorData, Issue } from '../../../../shared/errors/app-error'
import { chamferMessages } from '../../messages/chamfer'
import { cornerReliefMessages } from '../../messages/corner-reliefs'
import { designMessages } from '../../messages/design'
import { designTip } from '../../messages/design-help'
import { lineMessages } from '../../messages/line'
import type { HelpTip, TipContent } from '../../ui/info/help-tip'
import { dfmMessages, lengthSource } from '../../messages/dfm'
import { useRegion2d, useShell, useUi } from '../../shell/ShellContext'
import type { PickInsert } from '../../ui/QuantityInput/QuantityInput'
import {
  Icon,
  AnchorPicker,
  Button,
  Field,
  FieldIcon,
  IconButton,
  InspectorGroup,
  QuantityInput,
  SegmentedControl,
  Select,
  Switch,
  type FieldIconName,
  type FieldMessage,
  type GroupSeverity,
  type StepKind,
} from '../../ui'
import { ChamferInspector } from './ChamferInspector'
import { CornerReliefFields } from './CornerReliefFields'
import { surfaceFace } from './outline'
import { LineInspector } from './LineInspector'
import { isOpenNamed, placesShape } from './operation-shape'
import { MarkShapes } from './MarkShapes'
import { isRotated, ShapePicker, type LineShapeActions, type ShapeActions } from './ShapePicker'
import { RoundField } from './RoundField'
import { RunOutReadout, SlopeField } from './SlopeField'
import { PlaceTabsDialog } from './PlaceTabsDialog'
import { TabPositions } from './TabsFields'
import { profileTabs, type ProfileTabs } from './tabs-model'
import styles from './Design.module.css'
import { refusalWords } from './split-refusal'
import {
  axisNames,
  defaultUnit,
  constructionAt,
  depthPickTargets,
  isFormula,
  onChoices,
  quantityAt,
  quantityOf,
  referenceChoices,
  surfaceDirection,
  surfaceLabel,
  shapeArgs,
  updateArgs,
  type DesignPart,
  dfmNames,
} from './model'

const t = designMessages.inspector
const dc = designMessages.construction
const tips = t.tips

/**
 * DF229 HL6: the help tip of an operation's parameter (`kind`, `path` with its indices: the
 * second position axis, a Line's path 2): every ParamField without an `info` of its own shows it.
 */
export function paramTip(kind: OperationDTO['kind'], path: string): HelpTip | undefined {
  const p = path.replace(/\.\d+/g, '')
  if (kind === 'chamfer') {
    const c = chamferMessages.tips
    return p === 'width' ? c.width : p === 'angle' ? c.angle : p === 'depth' ? c.depth : undefined
  }
  if (kind === 'line') {
    const l = lineMessages.tips
    const line: Readonly<Record<string, HelpTip>> = {
      'paths.segment.start': l.point,
      'paths.segment.end': l.point,
      'paths.arc.start': l.point,
      'paths.arc.end': l.point,
      'paths.arc.through': l.arcThrough,
      'paths.center': l.pathPosition,
      depth: l.depth,
      'depth.start': l.start,
      'depth.end': l.end,
      'depth.max': l.max,
      'depth.min': l.min,
      blend: l.blend,
      'tabs.count': tips.tabsCount,
      'tabs.width': tips.tabsWidth,
      'tabs.thickness': tips.tabsThickness,
    }
    return line[p]
  }
  if (p === 'depth')
    return kind === 'facing' ? tips.facingDepth : kind === 'drilling' ? tips.drillDepth : tips.depth
  const common: Readonly<Record<string, HelpTip>> = {
    'shape.center': tips.position,
    'shape.length': tips.length,
    'shape.width': tips.width,
    'shape.diameter': tips.diameter,
    'shape.cornerRadius': tips.cornerRadius,
    'shape.rotation': tips.rotation,
    floorRadius: tips.floorRadius,
    slotWidth: tips.slotWidth,
    'tabs.count': tips.tabsCount,
    'tabs.width': tips.tabsWidth,
    'tabs.thickness': tips.tabsThickness,
    'skin.thickness': tips.skinThickness,
    'region.band.width': tips.bandWidth,
    center: tips.centre,
    'finish.angle': tips.grainAngle,
    diameter: tips.holeDiameter,
    pointAngle: tips.pointAngle,
  }
  return common[p]
}

const sentence = (s: string) => (s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1))

export interface FieldError {
  readonly path: string
  readonly text: string
}

export interface OperationFieldsContext {
  readonly part: DesignPart
  readonly op: OperationDTO
  readonly units: UnitSystem
  readonly warnings: readonly DfmWarning[]
  readonly errors: readonly FieldError[]
  /** Shown, never committed (a plan copy outside settled design). */
  readonly readOnly: boolean
  /**
   * Whether references can be picked in the viewport (the design scene handles pick mode); without
   * it they are chosen from the field's list only.
   */
  readonly pickable: boolean
  /**
   * One update command with these args; `path` is where its errors show, `gesture` a live step,
   * `draft` the field text it came from (kept as "not applied" if the command refuses it, DF117).
   */
  send(args: Record<string, unknown>, path: string, gesture?: string, draft?: string): void
  /** DF117: refused field texts by path, kept by the owner (ui.md#quantity-and-expression-input). */
  readonly drafts?: Readonly<Record<string, string>> | undefined
  /** DF117: drop the refused text at `path` (Revert, Escape, typed back to the applied value). */
  revertDraft?(path: string): void
  cancelGesture(gesture: string): Promise<boolean>
  /** The shape picker's design-only actions (task U2): New shape…, Edit shape, Convert, fixes. */
  readonly shapeActions?: ShapeActions | undefined
  /** A Line's Path picker actions (DF147 SL1): New shape… for path `index`, Edit shape…. */
  readonly lineShapeActions?: LineShapeActions | undefined
  /**
   * Read-only fields of an owned operation (v0.4 task U1): a finding with a suggestion offers this
   * fix instead of "Use …" ("Fix in Hole 1": select the feature, focus the mapped field).
   */
  readonly fixElsewhere?: ((w: DfmWarning) => { label: string; onApply: () => void }) | undefined
  /**
   * The part's construction surfaces (`design.warning.list`, DF118 V3): a reference to one shows
   * a note "Cut away by …" at its field (construction-surfaces.md#ui).
   */
  readonly construction?: readonly ConstructionEntry[] | undefined
  /**
   * Recommended values by parameter path (the facing's depth down to the reference, DF4): the
   * field's adjust panel offers "Use …" (QuantityInput `recommended`); never on read-only fields.
   */
  readonly recommended?: Readonly<Record<string, { source: string; text: string }>> | undefined
}

/** Issue paths that start here name another item of the part, not a field of the edited one. */
const ITEM_PATHS: ReadonlySet<unknown> = new Set(['operations', 'features', 'shapes'])

/**
 * A failed update's issues: those at a field of the operation show there, the rest at the top
 * (ui.md#errors); `summary` is set when something is left for the top. An issue at another item
 * of the part (`shapes.<id>.items.0.shapeId`: an offset's source the re-anchoring could not load,
 * X2-7) is left for the top, which says it in words (`refusalText`), never dropped at a path no
 * field shows.
 */
export function placeErrors(
  error: AppErrorData,
  path: string | undefined,
): { errors: FieldError[]; summary: AppErrorData | undefined } {
  const mine: FieldError[] = []
  const rest: Issue[] = []
  for (const issue of error.issues) {
    const other = ITEM_PATHS.has(issue.path[0])
    const p = issue.path.join('.')
    const at = p.length > 0 ? p : path
    if (at !== undefined && !other) mine.push({ path: at, text: sentence(issue.message) })
    else rest.push(issue)
  }
  return { errors: mine, summary: mine.length === 0 || rest.length > 0 ? error : undefined }
}

/**
 * The sentence of a refused change, behind its "Change not applied" title's (i) (DF228 RL10):
 * each issue no field shows, its item by name ("Section 20 mm item 1 shape id: no such shape in
 * the part.", X2-7), or why a split part does not take it; none: the code's own message
 * (`undefined`).
 */
export function refusalText(summary: AppErrorData, part: PartDTO): string | undefined {
  const split = refusalWords(summary)
  if (split !== undefined) return split.message
  const why = summary.issues
    .filter((i) => ITEM_PATHS.has(i.path[0]))
    .map((i) => sentence(partIssueText(part, i)).replace(/([^.])$/, '$1.'))
  return why.length === 0 ? undefined : why.join(' ')
}

/**
 * The field a warning is shown at (a shape or center warning at its first field; a general
 * shape's warnings and the corner warnings at the shape picker, path `shape`; tab warnings at the
 * positions while they are entered).
 */
export function warningPath(w: DfmWarning, op: OperationDTO): string | undefined {
  // v0.4 U4: "no library tool fits the chamfer" shows at the tool field, with "New tool…"
  if (w.code === 'dfm.chamferNoTool') return 'tool'
  // U9 P1: a chamfer's reach is about the tools, not its width: at the tool field too
  if (w.code === 'dfm.reach' && op.kind === 'chamfer') return 'tool'
  const p = w.parameter
  if (p === undefined) return undefined
  if (p === 'center') return 'center.0'
  // what cuts into an onion skin shows at its thickness
  if (p === 'skin') return 'skin.thickness'
  if (p === 'tabs')
    return op.kind === 'profile' && op.tabs.positions !== undefined
      ? 'tabs.positions'
      : 'tabs.count'
  if (p === 'shape' && 'shape' in op) {
    if (op.shape === undefined) return 'on'
    if (op.shape.kind === 'named' || isRotated(op.shape) || w.params['at'] !== undefined)
      return 'shape'
    return op.shape.kind === 'circle' ? 'shape.diameter' : 'shape.length'
  }
  return p
}

const QUANTITY_KIND: Record<FieldKind, QuantityKind> = {
  length: 'length',
  angle: 'angle',
  scalar: 'scalar',
}

/**
 * The worst problem at these field paths (an error at the path or below it, a finding shown
 * there): a More row or accordion holding them opens while there is one (DF110 "never hides a
 * problem"); `undefined` = none.
 */
export function problemAt(
  ctx: OperationFieldsContext,
  paths: readonly string[],
): GroupSeverity | undefined {
  const at = (p: string | undefined) =>
    p !== undefined && paths.some((x) => p === x || p.startsWith(`${x}.`))
  if (ctx.errors.some((e) => at(e.path))) return 'error'
  if (ctx.warnings.some((w) => at(warningPath(w, ctx.op)))) return 'warning'
  return undefined
}

/** The errors and findings shown at `path` as a field's messages, without a fix. */
function messagesAt(ctx: OperationFieldsContext, path: string): FieldMessage[] {
  return [
    ...ctx.errors
      .filter((e) => e.path === path)
      .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text })),
    ...ctx.warnings
      .filter((w) => warningPath(w, ctx.op) === path)
      .map((w): FieldMessage => ({
        id: w.code,
        severity: dfmMessages.tier(w),
        title: dfmMessages.title(w),
        text: dfmMessages.text(w, ctx.part.units, dfmNames(ctx.part.dto)),
      })),
  ]
}

/** One edited parameter as an update command. */
const commit = (ctx: OperationFieldsContext, path: string, source: string, gesture?: string) =>
  ctx.send(updateArgs(ctx.op, path, source), path, gesture)

/** The operation's parameter groups (its name and warnings not included). */
export function OperationFields({
  ctx,
  level = 3,
  tool,
  roughing,
}: {
  ctx: OperationFieldsContext
  /** Heading level of the group titles (4 when nested in another group). */
  level?: 3 | 4
  /** The tool field (Design inspector only), placed as the first group after `on`'s. */
  tool?: React.ReactNode
  /** DF122: a pocket's or inside/outside profile's (R4) Roughing accordion (Design inspector only), right after Tool. */
  roughing?: React.ReactNode
}): React.JSX.Element | null {
  const op = ctx.op
  const g = (title: string, children: React.ReactNode) => (
    <InspectorGroup title={title} level={level}>
      {children}
    </InspectorGroup>
  )
  const toolGroup = tool === undefined ? null : g(t.groups.tool, tool)
  switch (op.kind) {
    case 'facing':
      return (
        <>
          <FacingRegionGroup ctx={ctx} level={level} />
          {g(
            t.groups.depth,
            <>
              <OnField ctx={ctx} />
              <ParamField
                ctx={ctx}
                path="depth"
                stepKind="depth"
                label={t.depth}
                kind="length"
                icon="depth"
              />
              <RunOutReadout ctx={ctx} />
              <SlopeField ctx={ctx} />
            </>,
          )}
          {toolGroup}
        </>
      )
    case 'pocket':
      return (
        <>
          <ShapeGroup ctx={ctx} level={level} />
          {g(
            t.groups.depth,
            <>
              <OnField ctx={ctx} />
              <ThroughField ctx={ctx} />
              {op.through === true ? null : (
                <ParamField
                  ctx={ctx}
                  path="depth"
                  stepKind="depth"
                  label={t.depth}
                  kind="length"
                  icon="depth"
                />
              )}
              <RunOutReadout ctx={ctx} />
              <SlopeField ctx={ctx} />
            </>,
          )}
          {toolGroup}
          {roughing}
          <CornersGroup ctx={ctx} level={level} />
        </>
      )
    case 'drilling':
      return (
        <>
          {g(
            t.groups.position,
            <>
              <ParamField
                ctx={ctx}
                path="center.0"
                stepKind="xy"
                label={t.position('Centre', axes(ctx).u)}
                kind="length"
                icon="positionX"
              />
              <ParamField
                ctx={ctx}
                path="center.1"
                stepKind="xy"
                label={t.position('Centre', axes(ctx).v)}
                kind="length"
                icon="positionY"
              />
              <OnField ctx={ctx} />
            </>,
          )}
          {g(
            t.groups.hole,
            <>
              <ParamField
                ctx={ctx}
                path="diameter"
                stepKind="small"
                label={t.diameter}
                kind="length"
                icon="diameter"
              />
              <Field label={t.bottom} info={tips.bottom} readOnly={ctx.readOnly}>
                <Select
                  options={DRILL_BOTTOMS.map((b) => ({
                    value: b,
                    label: t.bottoms[b],
                  }))}
                  value={op.bottom}
                  disabled={ctx.readOnly}
                  onValueChange={(bottom) =>
                    ctx.send(
                      {
                        bottom,
                        ...(bottom !== 'through' && bottom !== 'spot' && op.depth === undefined
                          ? { depth: op.diameter.source }
                          : {}),
                      },
                      'bottom',
                    )
                  }
                />
              </Field>
              {op.bottom === 'spot' ? <SpotDepthField ctx={ctx} /> : null}
              {op.bottom !== 'through' && op.bottom !== 'spot' ? (
                <ParamField
                  ctx={ctx}
                  path="depth"
                  stepKind="depth"
                  label={t.depth}
                  kind="length"
                  icon="depth"
                />
              ) : null}
              {op.bottom === 'drillPoint' || op.bottom === 'spot' ? (
                <ParamField
                  ctx={ctx}
                  path="pointAngle"
                  stepKind="angle"
                  label={op.bottom === 'spot' ? t.spotAngle : t.pointAngle}
                  {...(op.bottom === 'spot' ? { info: tips.spotAngle } : {})}
                  kind="angle"
                  icon="chamfer"
                />
              ) : null}
            </>,
          )}
          {toolGroup}
        </>
      )
    case 'profile': {
      const named = op.shape.kind === 'named' ? op.shape.shapeId : undefined
      const open = isOpenNamed(ctx.part.dto.shapes?.find((x) => x.id === named))
      const sideMessages: FieldMessage[] = [
        ...ctx.errors
          .filter((e) => e.path === 'side')
          .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text })),
        ...(open
          ? [
              op.side !== 'on'
                ? {
                    id: 'openNeedsOn',
                    severity: 'error' as const,
                    text: t.openNeedsOn,
                    ...(ctx.readOnly
                      ? {}
                      : {
                          fix: {
                            label: t.useSideOn,
                            onApply: () => ctx.send({ side: 'on' }, 'side'),
                          },
                        }),
                  }
                : undefined,
            ].filter((x) => x !== undefined)
          : []),
      ]
      // RL10: on the line already, the open path's rule is the field's (i), not a note
      return (
        <>
          <ShapeGroup ctx={ctx} level={level} />
          {g(
            t.groups.cut,
            <>
              <OnField ctx={ctx} />
              <Field
                label={t.side}
                kind="toggle"
                messages={sideMessages}
                readOnly={ctx.readOnly}
                info={
                  open && op.side === 'on' ? designTip('profileSide', t.openNeedsOn) : tips.side
                }
              >
                <SegmentedControl<'outside' | 'inside' | 'on'>
                  label={t.side}
                  options={(['outside', 'inside', 'on'] as const).map((s) => ({
                    value: s,
                    label: t.sides[s],
                    disabled: open && s !== 'on',
                  }))}
                  value={op.side}
                  disabled={ctx.readOnly}
                  onValueChange={(side) => ctx.send({ side }, 'side')}
                />
              </Field>
              <ThroughField ctx={ctx} />
              <GrooveDepthField ctx={ctx} />
            </>,
          )}
          {toolGroup}
          {/* DF122 R4: inside/outside only (the caller leaves it out for `on`) */}
          {roughing}
          {op.side === 'on' ? null : <CornersGroup ctx={ctx} level={level} />}
          <HoldGroup ctx={ctx} level={level} />
          <InspectorGroup
            title={t.groups.slot}
            level={level}
            collapsible
            rememberKey="profile.slot"
            summary={op.slotWidth.source}
            severity={problemAt(ctx, ['slotWidth'])}
            forceOpen={problemAt(ctx, ['slotWidth']) !== undefined}
          >
            <ParamField
              ctx={ctx}
              path="slotWidth"
              stepKind="small"
              label={t.slotWidth}
              kind="length"
              icon="slotWidth"
            />
          </InspectorGroup>
        </>
      )
    }
    case 'chamfer':
      return <ChamferInspector ctx={ctx} level={level} tool={toolGroup} />
    case 'line':
      return <LineInspector ctx={ctx} level={level} tool={toolGroup} />
    case 'mark': {
      // DF234 LZ7 (design-mark.md § UI): the shape, its face and Outline | Fill; no tool, no depth
      const ids = new Set(op.shape.kind === 'named' ? namedIds(op.shape) : [])
      const drawn = (ctx.part.dto.shapes ?? []).filter((x) => ids.has(x.id))
      const traced = drawn.filter(isOpenNamed).length
      const open = drawn.length > 0 && traced === drawn.length
      const mk = t.mark
      return (
        <>
          <ShapeGroup ctx={ctx} level={level} />
          {g(
            t.groups.mark,
            <>
              <OnField ctx={ctx} />
              <Field
                label={mk.fill}
                kind="toggle"
                messages={messagesAt(ctx, 'fill')}
                readOnly={ctx.readOnly}
                info={tips.markFill}
              >
                <SegmentedControl<'outline' | 'fill'>
                  label={mk.fill}
                  options={(['outline', 'fill'] as const).map((v) => ({
                    value: v,
                    label: mk.fills[v],
                    ...(v === 'fill' && open && op.fill !== true
                      ? { disabled: true, fullLabel: `${mk.fills.fill}: ${mk.fillOpen}` }
                      : {}),
                  }))}
                  value={op.fill === true ? 'fill' : 'outline'}
                  disabled={ctx.readOnly}
                  onValueChange={(v) => ctx.send({ fill: v === 'fill' }, 'fill')}
                />
              </Field>
              {op.fill === true && traced > 0 && !open ? (
                // DF1364: what a fill does with the open paths beside its areas
                <Field label={mk.openPaths} readOnly info={tips.markOpenPaths}>
                  <span data-mark-open-paths>{mk.traced(traced)}</span>
                </Field>
              ) : null}
            </>,
          )}
        </>
      )
    }
    case 'surfaceFinish':
      return <SurfaceFinishFields ctx={ctx} level={level} />
    default:
      return null
  }
}

function ShapeGroup({
  ctx,
  level,
}: {
  ctx: OperationFieldsContext
  level: 3 | 4
}): React.JSX.Element | null {
  const op = ctx.op
  if (!('shape' in op) || op.shape === undefined) return null
  const shape = op.shape
  const names = axes(ctx)
  const rotates = shape.kind !== 'circle'
  // Anchor and Rotation are set once, if ever (inspector-layout.md § Per-inspector target layout)
  const problem = problemAt(ctx, rotates ? ['anchor', 'shape.rotation'] : ['anchor'])
  return (
    <InspectorGroup title={t.groups.shape} level={level}>
      <ShapePicker ctx={ctx} actions={ctx.shapeActions} />
      {op.kind === 'mark' ? <MarkShapes ctx={ctx} /> : null}
      <ParamField
        ctx={ctx}
        path="shape.center.0"
        stepKind="xy"
        label={t.position('Position', names.u)}
        kind="length"
        icon="positionX"
      />
      <ParamField
        ctx={ctx}
        path="shape.center.1"
        stepKind="xy"
        label={t.position('Position', names.v)}
        kind="length"
        icon="positionY"
      />
      {shape.kind === 'rectangle' ? (
        <>
          <ParamField
            ctx={ctx}
            path="shape.length"
            stepKind="xy"
            label={t.lengthAlong(names.u)}
            kind="length"
            icon="length"
          />
          <ParamField
            ctx={ctx}
            path="shape.width"
            stepKind="xy"
            label={t.widthAlong(names.v)}
            kind="length"
            icon="width"
          />
        </>
      ) : shape.kind === 'circle' ? (
        <ParamField
          ctx={ctx}
          path="shape.diameter"
          stepKind="xy"
          label={t.diameter}
          kind="length"
          icon="diameter"
        />
      ) : null}
      {op.kind === 'profile' && shape.kind === 'rectangle' ? (
        <CornerRadiusFields ctx={ctx} />
      ) : null}
      {shape.kind === 'named' ? (
        // a toggle Field as every inspector switch: label and switch on one row (U9 Q130)
        <Field label={t.picker.mirror} kind="toggle" info={tips.mirror} readOnly={ctx.readOnly}>
          <Switch
            label={t.picker.mirror}
            hideLabel
            checked={shape.mirror === true}
            disabled={ctx.readOnly}
            onCheckedChange={(mirror) => {
              const { mirror: _was, ...rest } = shapeArgs(shape)
              ctx.send({ shape: mirror ? { ...rest, mirror: true } : rest }, 'shape.mirror')
            }}
          />
        </Field>
      ) : null}
      {shape.kind === 'named' ? <ScaleField ctx={ctx} /> : null}
      <InspectorGroup.More
        fields={rotates ? [t.anchor, t.picker.rotation] : [t.anchor]}
        rememberKey={`${op.kind}.shape.more`}
        forceOpen={problem !== undefined}
      >
        <AnchorField ctx={ctx} />
        {rotates ? <RotationField ctx={ctx} /> : null}
      </InspectorGroup.More>
    </InspectorGroup>
  )
}

type FacingDTO = Extract<OperationDTO, { kind: 'facing' }>
type RegionKind = 'whole' | 'band' | 'shape'
const BAND_EDGES = ['front', 'back', 'left', 'right'] as const

/**
 * DF145: a facing's shape region shown with the pocket's Shape group: the region's shape as the
 * op's `shape` (its fields, issues and actions at the pocket's paths `shape.*`, design.md
 * § Facing region), its `shape` and `anchor` commands sent as `region`.
 */
export function regionShapeContext(
  ctx: OperationFieldsContext,
  op: FacingDTO,
): OperationFieldsContext | undefined {
  if (op.region === undefined || !('shape' in op.region)) return undefined
  const shape = op.region.shape
  const view = { ...op, kind: 'pocket', shape } as unknown as OperationDTO
  const wrap = (args: Record<string, unknown>): Record<string, unknown> => {
    const { shape: s, anchor, ...rest } = args
    if (s === undefined && anchor === undefined) return args
    return {
      ...rest,
      region: { shape: s ?? shapeArgs(shape), ...(anchor !== undefined ? { anchor } : {}) },
    }
  }
  return {
    ...ctx,
    op: view,
    send: (args, path, gesture, draft) => ctx.send(wrap(args), path, gesture, draft),
  }
}

/**
 * DF145: a facing's Region group (design.md § Facing region): Whole face / Band / Shape; a band's
 * edge and width; a shape region as a pocket's Shape group (its own group after this one).
 */
function FacingRegionGroup({
  ctx,
  level,
}: {
  ctx: OperationFieldsContext
  level: 3 | 4
}): React.JSX.Element | null {
  const op = ctx.op
  if (op.kind !== 'facing') return null
  const region = op.region
  const kind: RegionKind = region === undefined ? 'whole' : 'band' in region ? 'band' : 'shape'
  const names = axes(ctx)
  // the defaults a choice starts from: a quarter of the face across the front edge, or a
  // rectangle half the face's size at its centre
  const size = faceSize(ctx)
  const len = (mm: number) => lengthSource(Math.max(1, mm), ctx.units, 'down')
  const choose = (next: RegionKind) => {
    if (next === kind) return
    if (next === 'whole') return ctx.send({ region: null }, 'region')
    if (next === 'band')
      return ctx.send(
        { region: { band: { edge: 'front', width: len(Math.round(size[1] / 4)) } } },
        'region',
      )
    ctx.send({ region: { shape: middleShape(ctx) } }, 'region')
  }
  const shapeCtx = regionShapeContext(ctx, op)
  const regionErrors = ctx.errors
    .filter((e) => e.path === 'region')
    .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text }))
  return (
    <>
      <InspectorGroup title={t.groups.region} level={level}>
        <Field
          label={t.region}
          kind="toggle"
          info={tips.region}
          messages={regionErrors}
          readOnly={ctx.readOnly}
        >
          <SegmentedControl<RegionKind>
            label={t.region}
            options={(['whole', 'band', 'shape'] as const).map((k) => ({
              value: k,
              label: t.regions[k],
            }))}
            value={kind}
            disabled={ctx.readOnly}
            onValueChange={choose}
          />
        </Field>
        {region !== undefined && 'band' in region ? (
          <>
            <Field label={t.bandEdge} info={tips.bandEdge} readOnly={ctx.readOnly}>
              <Select
                options={BAND_EDGES.map((e) => ({
                  value: e,
                  label: t.bandEdges(e, names.u, names.v),
                }))}
                value={region.band.edge}
                disabled={ctx.readOnly}
                onValueChange={(edge) =>
                  ctx.send(
                    { region: { band: { edge, width: region.band.width.source } } },
                    'region.band.edge',
                  )
                }
              />
            </Field>
            <ParamField
              ctx={ctx}
              path="region.band.width"
              stepKind="xy"
              label={t.bandWidth}
              kind="length"
              icon="width"
            />
          </>
        ) : null}
      </InspectorGroup>
      {shapeCtx !== undefined ? <ShapeGroup ctx={shapeCtx} level={level} /> : null}
    </>
  )
}

/** The rectangle a choice of Shape starts from: half the face's size, at its middle (DF145). */
function middleShape(ctx: OperationFieldsContext): Record<string, unknown> {
  const size = faceSize(ctx)
  const len = (mm: number) => lengthSource(Math.max(1, mm), ctx.units, 'down')
  return {
    kind: 'rectangle',
    center: [len(size[0] / 2), len(size[1] / 2)],
    length: len(Math.round(size[0] / 2)),
    width: len(Math.round(size[1] / 2)),
    cornerRadius: '0',
  }
}

/**
 * DF1359 (docs/modes/surface-finish.md#ui): a surface finish's face and area, the whole face or a
 * shape on it (the pocket's Shape group). Its tool, depth and pitch are Plan's.
 */
function SurfaceFinishFields({
  ctx,
  level,
}: {
  ctx: OperationFieldsContext
  level: 3 | 4
}): React.JSX.Element | null {
  const op = ctx.op
  if (op.kind !== 'surfaceFinish') return null
  const area = op.shape === undefined ? 'whole' : 'shape'
  const look = op.finish.kind
  return (
    <>
      <InspectorGroup title={t.groups.finish} level={level}>
        <OnField ctx={ctx} />
        <Field label={t.look} kind="toggle" info={tips.finishLook} readOnly={ctx.readOnly}>
          <SegmentedControl<'brushed' | 'perlage'>
            label={t.look}
            options={(['brushed', 'perlage'] as const).map((k) => ({
              value: k,
              label: t.looks[k],
              icon: <Icon name={k === 'brushed' ? 'pass-brush' : 'pass-perlee'} size="sm" />,
            }))}
            value={look}
            disabled={ctx.readOnly}
            onValueChange={(next) => {
              if (next !== look) ctx.send({ finish: { kind: next } }, 'finish')
            }}
          />
        </Field>
        {look === 'brushed' ? (
          <ParamField
            ctx={ctx}
            path="finish.angle"
            stepKind="angle"
            label={t.grainAngle}
            kind="angle"
            icon="rowAngle"
          />
        ) : null}
        <Field
          label={t.area}
          kind="toggle"
          info={tips.finishArea}
          readOnly={ctx.readOnly}
          {...(op.shape === undefined ? { messages: messagesAt(ctx, 'shape') } : {})}
        >
          <SegmentedControl<'whole' | 'shape'>
            label={t.area}
            options={(['whole', 'shape'] as const).map((k) => ({ value: k, label: t.regions[k] }))}
            value={area}
            disabled={ctx.readOnly}
            onValueChange={(next) => {
              if (next !== area)
                ctx.send({ shape: next === 'whole' ? null : middleShape(ctx) }, 'shape')
            }}
          />
        </Field>
      </InspectorGroup>
      {op.shape === undefined ? null : <ShapeGroup ctx={ctx} level={level} />}
    </>
  )
}

/** The `on` face's size in its frame (`[u, v]`, mm); 100 × 100 while the part does not load. */
function faceSize(ctx: OperationFieldsContext): readonly [number, number] {
  const { loaded, table } = ctx.part
  if (loaded === undefined || table === undefined) return [100, 100]
  const face = surfaceFace(ctx.op.on ?? 'stock.top', loaded.stock, table)
  // PF2: the part's face (its frame's sides), where positions are measured from
  return [face.part.length, face.part.width]
}

/**
 * A rectangle's Corner radius and its Round switch (DF120 R2): while Round is on the radius is
 * derived (half the narrowest side) and read-only; switching it off keeps the current radius.
 */
function CornerRadiusFields({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const op = ctx.op
  if (!('shape' in op) || op.shape?.kind !== 'rectangle') return null
  const shape = op.shape
  const round = shape.round === true
  return (
    <>
      <ParamField
        ctx={ctx}
        path="shape.cornerRadius"
        stepKind="small"
        label={t.cornerRadius}
        kind="length"
        icon="corner"
        derived={round}
      />
      <RoundField
        checked={round}
        readOnly={ctx.readOnly}
        onChange={(on) => ctx.send({ shape: { ...shapeArgs(shape), round: on } }, 'shape.round')}
      />
    </>
  )
}

/**
 * The Corners accordion of a pocket (open by default) and of an inside or outside profile: a
 * pocket rectangle's Corner radius, the corner reliefs (docs/modes/corner-reliefs.md#ui) and a
 * pocket's Floor fillet radius behind More (directly, when it would be the group's first field).
 */
function CornersGroup({
  ctx,
  level,
}: {
  ctx: OperationFieldsContext
  level: 3 | 4
}): React.JSX.Element | null {
  const op = ctx.op
  if (op.kind !== 'pocket' && op.kind !== 'profile') return null
  const pocket = op.kind === 'pocket' ? op : undefined
  const corner = pocket?.shape.kind === 'rectangle' ? pocket.shape.cornerRadius : undefined
  const problem = problemAt(ctx, ['shape.cornerRadius', 'floorRadius', 'reliefs'])
  const reliefs = <CornerReliefFields ctx={ctx} messagesAt={(path) => messagesAt(ctx, path)} />
  const floor =
    pocket === undefined ? null : (
      <ParamField
        ctx={ctx}
        path="floorRadius"
        stepKind="small"
        label={t.floorRadius}
        kind="length"
        icon="floorRadius"
      />
    )
  const relief =
    op.reliefs === undefined
      ? undefined
      : cornerReliefMessages.summary(op.reliefs.kind, op.reliefs.corners?.length)
  const summary =
    pocket === undefined
      ? (relief ?? cornerReliefMessages.kinds.none)
      : [
          relief,
          t.summaries.corners(
            corner?.source,
            pocket.floorRadius.source,
            pocket.shape.kind === 'rectangle' && pocket.shape.round === true,
          ),
        ]
          .filter((x) => x !== undefined)
          .join(' · ')
  return (
    <InspectorGroup
      title={t.groups.corners}
      level={level}
      collapsible
      defaultOpen={pocket !== undefined || relief !== undefined}
      rememberKey={
        pocket !== undefined
          ? 'pocket.corners'
          : relief === undefined
            ? 'profile.corners.off'
            : 'profile.corners.on'
      }
      summary={summary}
      severity={problem}
      forceOpen={problem !== undefined}
    >
      {corner !== undefined ? (
        <>
          <CornerRadiusFields ctx={ctx} />
          {reliefs}
          <InspectorGroup.More
            fields={[t.floorRadius]}
            rememberKey="pocket.corners.more"
            forceOpen={problemAt(ctx, ['floorRadius']) !== undefined}
          >
            {floor}
          </InspectorGroup.More>
        </>
      ) : (
        <>
          {floor}
          {reliefs}
        </>
      )}
    </InspectorGroup>
  )
}

/**
 * A profile's Hold accordion (open by default): what holds the part, Tabs or an Onion skin
 * (docs/modes/onion-skin.md#ui). Tabs: count, width, thickness; the entered positions ("Add tab"
 * while there are none) behind More. Entered positions replace the count, so once there are some
 * they show in the group itself.
 */
function HoldGroup({
  ctx,
  level,
}: {
  ctx: OperationFieldsContext
  level: 3 | 4
}): React.JSX.Element | null {
  const op = ctx.op
  if (op.kind !== 'profile') return null
  const entered = op.tabs.positions
  const problem = problemAt(ctx, ['tabs', 'skin'])
  return (
    <InspectorGroup
      title={t.groups.hold}
      level={level}
      collapsible
      defaultOpen
      rememberKey="profile.tabs"
      summary={
        op.skin === undefined
          ? t.summaries.tabs(op.tabs.count.source, entered?.length)
          : t.summaries.skin(op.skin.thickness.source)
      }
      severity={problem}
      forceOpen={problem !== undefined}
    >
      {/* a blind cut holds its part: nothing to choose */}
      {(op.depth === undefined && op.side !== 'on') || op.skin !== undefined ? (
        <Field
          label={t.hold}
          kind="toggle"
          info={tips.hold}
          readOnly={ctx.readOnly}
          messages={ctx.errors
            .filter((e) => e.path === 'skin')
            .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text }))}
        >
          <SegmentedControl<'tabs' | 'skin'>
            label={t.hold}
            options={(['tabs', 'skin'] as const).map((v) => ({ value: v, label: t.holds[v] }))}
            value={op.skin === undefined ? 'tabs' : 'skin'}
            disabled={ctx.readOnly}
            onValueChange={(v) => ctx.send({ skin: v === 'skin' ? {} : null }, 'skin')}
          />
        </Field>
      ) : null}
      {op.skin === undefined ? <TabFields ctx={ctx} /> : <SkinFields ctx={ctx} skin={op.skin} />}
    </InspectorGroup>
  )
}

/** The onion skin's thickness, its skin pass and the stop before it. */
function SkinFields({
  ctx,
  skin,
}: {
  ctx: OperationFieldsContext
  skin: ProfileSkinDTO
}): React.JSX.Element {
  const toggle = (key: 'pass' | 'pause', label: string) => (
    <Switch
      label={label}
      hideLabel
      checked={skin[key]}
      disabled={ctx.readOnly}
      onCheckedChange={(on) => ctx.send({ skin: { [key]: on } }, `skin.${key}`)}
    />
  )
  return (
    <>
      <ParamField
        ctx={ctx}
        path="skin.thickness"
        stepKind="small"
        label={t.skinThickness}
        kind="length"
        icon="skinThickness"
      />
      <Field label={t.skinPass} kind="toggle" info={tips.skinPass} readOnly={ctx.readOnly}>
        {toggle('pass', t.skinPass)}
      </Field>
      {skin.pass ? (
        <Field label={t.skinPause} kind="toggle" info={tips.skinPause} readOnly={ctx.readOnly}>
          {toggle('pause', t.skinPause)}
        </Field>
      ) : null}
    </>
  )
}

/** The tabs' count, width and thickness, their entered positions and the Place tabs dialog. */
function TabFields({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const port = useRegion2d()
  const op = ctx.op
  if (op.kind !== 'profile') return null
  const entered = op.tabs.positions
  // no More row that would open on nothing (a plan copy, a blind profile: no "Add tab")
  const tabs = profileTabs(ctx.part, op.id, port)
  const addable = !ctx.readOnly && tabs?.allowed === true
  return (
    <>
      {entered === undefined ? (
        <ParamField
          ctx={ctx}
          path="tabs.count"
          stepKind="count"
          label={t.tabsCount}
          kind="scalar"
          icon="tabs"
        />
      ) : null}
      <ParamField
        ctx={ctx}
        path="tabs.width"
        stepKind="small"
        label={t.tabsWidth}
        kind="length"
        icon="tabWidth"
      />
      <ParamField
        ctx={ctx}
        path="tabs.thickness"
        stepKind="depth"
        label={t.tabsThickness}
        kind="length"
        icon="tabThickness"
      />
      {entered !== undefined ? (
        <TabPositions ctx={ctx} />
      ) : addable ? (
        <InspectorGroup.More fields={[t.tabPositions]} rememberKey="profile.tabs.more">
          <TabPositions ctx={ctx} />
        </InspectorGroup.More>
      ) : null}
      {addable && tabs !== undefined ? <PlaceTabs ctx={ctx} tabs={tabs} /> : null}
    </>
  )
}

/** DF676: "Place tabs…" and its dialog (ui.md#place-tabs-dialog-df676). */
function PlaceTabs({
  ctx,
  tabs,
}: {
  ctx: OperationFieldsContext
  tabs: ProfileTabs
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <>
      <div className={styles['pickerActions']}>
        <Button size="sm" icon={<Icon name="tabs" />} onClick={() => setOpen(true)}>
          {t.tabs.place.open}
        </Button>
      </div>
      <PlaceTabsDialog ctx={ctx} tabs={tabs} open={open} onOpenChange={setOpen} />
    </>
  )
}

/**
 * Rotation in degrees (rectangles and named shapes); while it has focus the viewport draws the
 * placed, rotated bounding box the anchor uses (ui store `rotationGuide`).
 */
function RotationField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element {
  const { ui } = useShell()
  const id = ctx.op.id
  return (
    <div
      onFocus={() => ui.getState().setRotationGuide(id)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          ui.getState().setRotationGuide(null)
      }}
    >
      <ParamField
        ctx={ctx}
        path="shape.rotation"
        stepKind="rotation"
        label={t.picker.rotation}
        kind="angle"
        icon="rotation"
        placeholder={t.picker.rotationNone}
      />
    </div>
  )
}

/**
 * A named placement's uniform Scale about the anchor point (D2,
 * docs/modes/design-llm-first.md#placement-scale); empty or 1 = unscaled. U3 gave it its own
 * illustration and an (i) tip (docs/modes/design-llm-first.md#implementation-u3).
 */
function ScaleField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const op = ctx.op
  if (!placesShape(op) || op.shape.kind !== 'named') return null
  const shape = op.shape
  const k = shape.scale ?? 1
  const messages: FieldMessage[] = ctx.errors
    .filter((e) => e.path === 'shape.scale')
    .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text }))
  const value = Quantity.parse(String(k), {
    kind: 'scalar',
    defaultUnit: defaultUnit('scalar', ctx.units),
  })
  return (
    <QuantityInput
      label={t.picker.scale}
      kind="scalar"
      defaultUnit={defaultUnit('scalar', ctx.units)}
      unitLabel="×"
      value={value.isOk() ? value.unwrap() : undefined}
      stepKind="scale"
      stepKey="shape.scale"
      illustration={<FieldIcon name="scale" />}
      info={tips.scale}
      messages={messages}
      readOnly={ctx.readOnly}
      onCommit={(q, gesture) => {
        const { scale: _was, ...rest } = shapeArgs(shape)
        const next = q?.canonical ?? 1
        ctx.send({ shape: next === 1 ? rest : { ...rest, scale: next } }, 'shape.scale', gesture)
      }}
      onCancelGesture={ctx.cancelGesture}
    />
  )
}

/**
 * A profile's blind depth below `on`: a groove (side On) or a step (Outside/Inside, DF53,
 * docs/modes/design-v0.3.md#steps-blind-side-profiles-df53); empty = through (`depth: null`).
 */
function GrooveDepthField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const op = ctx.op
  // DF116: while through (no depth) the Through switch says so; the field shows when blind
  if (op.kind !== 'profile' || op.depth === undefined) return null
  const messages: FieldMessage[] = ctx.errors
    .filter((e) => e.path === 'depth')
    .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text }))
  return (
    <QuantityInput
      label={t.grooveDepth}
      kind="length"
      defaultUnit={defaultUnit('length', ctx.units)}
      value={op.depth === undefined ? undefined : quantityOf(op.depth)}
      placeholder={t.grooveThrough}
      optional
      stepKind="depth"
      stepKey="profile.depth"
      illustration={<FieldIcon name="depth" />}
      info={tips.grooveDepth}
      messages={messages}
      readOnly={ctx.readOnly}
      onCommit={(q, gesture) => ctx.send({ depth: q?.source ?? null }, 'depth', gesture)}
      onCancelGesture={ctx.cancelGesture}
    />
  )
}

/**
 * DF116: the Through switch of a pocket's Depth group (`through`) and a profile's Cut group (an
 * empty depth; off = a blind depth of a quarter of the material below `on`), design.md#pocket.
 */
function ThroughField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const op = ctx.op
  if (op.kind !== 'pocket' && op.kind !== 'profile') return null
  const through = op.kind === 'pocket' ? op.through === true : op.depth === undefined
  const messages: FieldMessage[] = ctx.errors
    .filter((e) => e.path === 'through')
    .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text }))
  const change = (on: boolean) => {
    if (op.kind === 'pocket') return ctx.send({ through: on }, 'through')
    if (on) return ctx.send({ depth: null }, 'through')
    const table = ctx.part.table
    if (table === undefined) return
    const material = table.extent(surfaceDirection(table, onOf(op)))
    const quarter = derivedLength(material.div(Rational.int(4n)).unwrapOr(material), ctx.units)
    if (quarter.isOk()) ctx.send({ depth: quarter.unwrap().source }, 'through')
  }
  return (
    <Field
      label={t.through}
      kind="toggle"
      info={op.kind === 'pocket' ? tips.through : tips.profileThrough}
      messages={messages}
      readOnly={ctx.readOnly}
    >
      <Switch
        label={t.through}
        hideLabel
        checked={through}
        disabled={ctx.readOnly}
        onCheckedChange={change}
      />
    </Field>
  )
}

/** The operation's index in its part (the surface table's resolver position). */
const indexOf = (ctx: OperationFieldsContext) =>
  ctx.part.dto.operations.findIndex((o) => o.id === ctx.op.id)

/** Direction of the operation's `on` face. */
const directionOf = (ctx: OperationFieldsContext) => surfaceDirection(ctx.part.table, onOf(ctx.op))

/** The operation's `on` (absent on a facing or profile = the stock top, design-v0.2.md). */
const onOf = (op: OperationDTO): string => op.on ?? STOCK_FACE['+z']

/** Axis names of the operation's face frame in labels (X/Y on the top, u/v elsewhere). */
const axes = (ctx: OperationFieldsContext) => axisNames(directionOf(ctx))

/**
 * The placement anchor (task F2): which of the nine points of the shape's bounding box the
 * position fields give, beside them. Choosing re-anchors without moving the feature (one
 * `anchor` update, one undo step). Disabled with its reason while a coordinate is a formula.
 */
function AnchorField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const { op } = ctx
  if (!('shape' in op) || op.shape === undefined) return null
  const shape = op.shape
  const direction = directionOf(ctx)
  const value = shape.anchor ?? { u: 'centre' as const, v: 'centre' as const }
  const formula = isFormula(shape.center[0]) || isFormula(shape.center[1])
  const name = designMessages.anchorPoint
  const messages: FieldMessage[] = [
    ...ctx.errors
      .filter((e) => e.path === 'anchor')
      .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text })),
  ]
  // RL10: why the anchor is fixed is the field's (i), not a note
  return (
    <Field
      label={t.anchor}
      kind="toggle"
      messages={messages}
      readOnly={ctx.readOnly}
      info={formula && !ctx.readOnly ? designTip('anchor', t.anchorFormula) : tips.anchor}
    >
      <AnchorPicker
        label={t.anchor}
        value={value}
        shape={shape.kind === 'circle' ? 'circle' : 'rectangle'}

        disabled={ctx.readOnly || formula}
        caption={name(direction, value)}
        pointLabel={(p) => name(direction, p)}
        onValueChange={(anchor) => ctx.send({ anchor }, 'anchor')}
      />
    </Field>
  )
}

/** One quantity parameter: stored value, commit = one update command, warnings and errors here. */
/**
 * A spot's depth, its other size (DF1294): shown from the diameter and its V-bit's cone; a commit
 * sends `depth` and the core stores the diameter it gives.
 */
function SpotDepthField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const { op, part } = ctx
  if (op.kind !== 'drilling') return null
  const depth = spotDepthOf(op, part)
  const parsed =
    depth === undefined
      ? undefined
      : Quantity.parse(lengthSource(depth, ctx.units), fieldContext('length', ctx.units))
  return (
    <QuantityInput
      label={t.depth}
      kind="length"
      defaultUnit={defaultUnit('length', ctx.units)}
      value={parsed?.isOk() === true ? parsed.unwrap() : undefined}
      onCommit={(q, gesture) => ctx.send({ depth: q.source }, 'depth', gesture)}
      onCancelGesture={ctx.cancelGesture}
      stepKind="small"
      stepKey="drilling.spotDepth"
      info={tips.spotDepth}
      illustration={<FieldIcon name="depth" />}
      messages={ctx.errors
        .filter((e) => e.path === 'depth')
        .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text }))}
      readOnly={ctx.readOnly}
    />
  )
}

/** The tip's depth below the surface (mm); undefined when the V-bit's flat tip is as wide. */
function spotDepthOf(
  op: Extract<OperationDTO, { kind: 'drilling' }>,
  part: DesignPart,
): number | undefined {
  const diameter = quantityOf(op.diameter)?.canonical
  const angle = op.pointAngle === undefined ? SPOT_ANGLE : quantityOf(op.pointAngle)?.canonical
  if (diameter === undefined || angle === undefined) return undefined
  const snap = op.tool?.kind === 'specific' ? part.doc.snapshots[op.tool.snapshotId] : undefined
  const tool = snap?.values as { type?: unknown; tipDiameter?: QuantityDTO } | undefined
  const tip =
    tool?.type === 'chamferMill' && tool.tipDiameter !== undefined
      ? (quantityOf(tool.tipDiameter)?.canonical ?? 0)
      : 0
  const depth = spotDepth(diameter, angle, tip)
  return depth > 0 ? depth : undefined
}

export function ParamField({
  ctx,
  path,
  label,
  kind,
  icon,
  placeholder,
  stepKind,
  info,
  derived = false,
}: {
  ctx: OperationFieldsContext
  path: string
  label: string
  kind: FieldKind
  icon: FieldIconName
  placeholder?: string
  /** What the field measures, for its adjust steps (inspector-layout.md § Step kinds). */
  stepKind: StepKind
  /**
   * Static explanation: the (i) tip (inspector-layout.md § Info tips); default the parameter's
   * help tip (`paramTip`, DF229 HL6).
   */
  info?: TipContent
  /** The value follows other fields (a Round corner radius, DF120): shown read-only. */
  derived?: boolean
}): React.JSX.Element {
  const pick = useUi((s) => s.pick)
  const setPick = useUi((s) => s.setPick)
  const { ui } = useShell()
  const { part, op } = ctx
  const readOnly = ctx.readOnly || derived
  const index = indexOf(ctx)
  const table = part.table
  const choices = table ? referenceChoices(part.dto, table, index) : []
  const references = choices.map((c) => ({ id: c.id, label: c.label }))
  const messages: FieldMessage[] = [
    ...ctx.errors
      .filter((e) => e.path === path)
      .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text })),
    ...ctx.warnings
      .filter((w) => warningPath(w, op) === path)
      .map((w): FieldMessage => {
        const source = dfmMessages.suggestionSource(w, part.units)
        return {
          id: `${w.code}:${w.parameter ?? ''}`,
          severity: dfmMessages.tier(w),
          title: dfmMessages.title(w),
          text: dfmMessages.text(w, part.units, dfmNames(part.dto)),
          ...(source !== undefined && w.suggestion && w.parameter === path && !readOnly
            ? {
                fix: {
                  label: dfmMessages.useValue(w.suggestion.relation, source),
                  onApply: () => commit(ctx, path, source),
                },
              }
            : w.suggestion && ctx.readOnly && ctx.fixElsewhere
              ? { fix: ctx.fixElsewhere(w) }
              : {}),
        }
      }),
  ]
  // DF118 V3: a formula referring to a construction surface shows a quiet note
  const cut = constructionAt(part.dto, ctx.construction, op.id, path)
  if (cut !== undefined && !messages.some((x) => x.id.startsWith('dfm.surfaceCutAway')))
    messages.push({ id: 'construction', severity: 'note', text: dc.noteOf(cut.label, cut.by) })
  const fieldId = `${op.id}:${path}`
  const recommended = ctx.recommended?.[path]
  // DF115: a Depth pick takes the surface the cut goes down to (ui.md#depth-pick-df115)
  const depthTargets =
    path === 'depth' &&
    table !== undefined &&
    (op.kind === 'facing' || op.kind === 'pocket' || op.kind === 'drilling')
      ? depthPickTargets(part.dto, table, index, onOf(op), op.kind)
      : undefined
  const pickDepth = (insert: PickInsert) =>
    setPick({
      owner: fieldId,
      field: t.depthPickField(label),
      eligible: new Set(depthTargets!.keys()),
      // R18: a pocket or a drilling can go through instead (facing cannot)
      ...(op.kind === 'facing' ? {} : { noneFacing: t.depthPickNoneFacing }),
      onPick: (surface) => {
        const target = depthTargets!.get(surface)
        if (target === undefined) return
        if (target.kind === 'level') return insert(target.source, 'replace')
        // the far side of the part: through, one command (pocket Through, drilling Bottom)
        if (op.kind === 'pocket') ctx.send({ through: true }, 'through')
        else ctx.send({ bottom: 'through' }, 'bottom')
        ui.getState().setRemovedToast(
          t.depthPickedThrough(op.name, surfaceLabel(part.dto, surface)),
        )
      },
    })
  const draft = ctx.drafts?.[path]
  const tip = info ?? paramTip(op.kind, path)
  return (
    <QuantityInput
      label={label}
      kind={QUANTITY_KIND[kind]}
      defaultUnit={defaultUnit(kind, ctx.units)}
      value={quantityAt(op, path)}
      onCommit={(q, gesture) =>
        ctx.send(updateArgs(ctx.op, path, q.source), path, gesture, q.source)
      }
      {...(draft !== undefined ? { pending: draft } : {})}
      {...(ctx.revertDraft !== undefined ? { onRevert: () => ctx.revertDraft?.(path) } : {})}
      stepKind={stepKind}
      stepKey={`${op.kind}.${path}`}
      {...(tip !== undefined ? { info: tip } : {})}
      onCancelGesture={ctx.cancelGesture}
      illustration={<FieldIcon name={icon} />}
      messages={messages}
      {...(placeholder !== undefined ? { placeholder } : {})}
      references={references}
      readOnly={readOnly}
      {...(recommended !== undefined && !readOnly ? { recommended } : {})}
      picking={ctx.pickable && pick?.owner === fieldId}
      {...(table ? { resolver: table.resolver(index, part.variables) } : {})}
      {...(table && kind === 'length' && ctx.pickable && !readOnly
        ? {
            onPick: (insert: PickInsert) => {
              if (depthTargets !== undefined) return pickDepth(insert)
              setPick({
                owner: fieldId,
                field: label,
                eligible: new Set(choices.map((c) => c.surface)),
                onPick: (surface) => {
                  const c = choices.find((x) => x.surface === surface)
                  if (c) insert(c.id)
                },
              })
            },
            onPickCancel: () => setPick(null),
          }
        : {})}
    />
  )
}

/**
 * `on`: the face the operation starts from – a list of its face targets grouped by direction, or
 * pick it in the viewport (every direction, with a normal glyph; task F1).
 */
export function OnField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const pick = useUi((s) => s.pick)
  const setPick = useUi((s) => s.setPick)
  const highlight = useUi((s) => s.setSurfaceHighlight)
  // the highlight lives while the list is open; a field that goes away takes it along
  useEffect(() => () => highlight(null), [highlight])
  const { part, op } = ctx
  if (part.table === undefined) return null
  const blind = op.kind === 'profile' && op.depth !== undefined && op.skin === undefined
  const choices = onChoices(part.dto, part.table, indexOf(ctx), op.kind, true, blind)
  const owner = `${op.id}:on`
  const picking = pick?.owner === owner
  const onWarnings = ctx.warnings.filter((w) => w.parameter === 'on')
  // DF118 V3: a construction surface shows a quiet note, unless a cut-away warning replaces it
  const cut = constructionAt(part.dto, ctx.construction, op.id, 'on')
  const consumed = new Set(ctx.construction?.map((c) => c.surface))
  const messages: FieldMessage[] = [
    ...ctx.errors
      .filter((e) => e.path === 'on')
      .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text })),
    ...onWarnings.map((w): FieldMessage => ({
      id: w.code,
      severity: dfmMessages.tier(w),
      title: dfmMessages.title(w),
      text: dfmMessages.text(w, part.units, dfmNames(part.dto)),
    })),
    ...(cut !== undefined && !onWarnings.some((w) => w.code === 'dfm.surfaceCutAway')
      ? [{ id: 'construction', severity: 'note' as const, text: dc.note(cut.by) }]
      : []),
  ]
  return (
    <div className={styles['onRow']}>
      <Field
        label={t.on}
        messages={messages}
        readOnly={ctx.readOnly}
        info={cut !== undefined ? designTip('construction', dc.info) : tips.on}
      >
        <Select
          options={choices.map((c) => ({
            value: c.id,
            label: consumed.has(c.id) ? `${c.label} ${dc.suffix}` : c.label,
            group: c.group,
          }))}
          value={onOf(op)}
          disabled={ctx.readOnly}
          onValueChange={(on) => commit(ctx, 'on', on)}
          // DF118 follow-up: the highlighted option's surface is highlighted in the viewport
          onHighlight={highlight}
        />
      </Field>
      {ctx.pickable && !ctx.readOnly ? (
        <IconButton
          label={t.pickOn}
          shortcut="Alt+P"
          icon={<Icon name="pick" />}
          pressed={picking}
          className={styles['pickButton']}
          onClick={() =>
            picking
              ? setPick(null)
              : setPick({
                  owner,
                  field: t.on,
                  eligible: new Set(choices.map((c) => c.id)),
                  onPick: (surface) => commit(ctx, 'on', surface),
                })
          }
        />
      ) : null}
    </div>
  )
}

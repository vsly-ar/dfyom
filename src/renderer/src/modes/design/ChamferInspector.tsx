// The chamfer inspector (v0.4 task U4, D45): the `chamfer` kind's groups inside OperationFields, so
// the Design inspector, a countersink's read-only owned chamfer and the plan copy share it. Edge (a
// Select of the earlier drillings, pockets and outside/inside profiles, "Drilling 2 · Ø 3.4 mm" or
// a general edge's name and role, "Profile 1 · outline" (edge-chamfers.md E1, E3; no Diameter for
// it), with pick mode drawing their edges as amber lines in the viewport (E3); `edgeOf`; the note "Pocket for M5
// floor is cut away by …" when the face it stands on is a construction surface, DF118), then the section
// illustration of the edge with its cone (a general edge: one wall with its bevel, E3) above Width (the stored size, "1.5 × 45°"), Depth (the
// alternative: a commit sends `depth` and the core turns it into the width through the angle),
// Angle (60°–120°) and the derived Diameter at the face (read-only, "from the edge and the
// width"), then the tool field (where `dfm.chamferNoTool` and a chamfer's `dfm.reach` show with
// "New tool…", ToolField) and, for a general edge with several loops, the Loops accordion (DF110).
// The section draws a part red only for an invalid value (U9 P1).
// The focused field's measured part is amber in the section; hovering a part of the section
// highlights its field's label and clicking it focuses the field. Each commit is one
// `design.chamfer.update` (one undo step); a new edge keeps the width.
// Doc: docs/conventions/ui.md#chamfer-inspector, #section-illustration;
// docs/modes/design-v0.4.md#chamfer-operation-v04-circular-edges
import { Fragment, useRef, useState } from 'react'
import type { OperationDTO } from '../../../../core/design/part.dto'
import { chamferMessages } from '../../messages/chamfer'
import { designMessages } from '../../messages/design'
import { designTip } from '../../messages/design-help'
import { dfmMessages, lengthSource } from '../../messages/dfm'
import { useRegion2d, useUi } from '../../shell/ShellContext'
import { fieldContext } from '../../../../core/design/operation'
import { Quantity } from '../../../../core/quantity/quantity'
import {
  Checkbox,
  Field,
  FieldIcon,
  FieldInput,
  Icon,
  IconButton,
  InspectorGroup,
  QuantityInput,
  SegmentedControl,
  Select,
  Switch,
  type FieldMessage,
} from '../../ui'
import {
  chamferSection,
  wallChamferSection,
  type ChamferPart,
} from '../../viewport/chamfer-section'
import { SketchView } from '../../viewport/SketchView'
import {
  bottomEdgeFaceDto,
  chamferedBy,
  chamferDepthValue,
  chamferDiameter,
  chamferSectionValues,
  edgeLoopLabels,
  edgeOptions,
  isLoopEdge,
  edgeSideNames,
  isWallEdge,
  wallSectionValues,
} from './chamfer-view'
import { constructionAt, defaultUnit, dfmNames, type DesignPart } from './model'
import styles from './Design.module.css'
import own from './ChamferInspector.module.css'
import { ParamField, warningPath, type OperationFieldsContext } from './OperationFields'
import { useDesignEvaluation, useDesignSelection } from './useDesign'

const t = chamferMessages

type ChamferDTO = Extract<OperationDTO, { kind: 'chamfer' }>

/**
 * The parts the section draws in `--danger`: only an invalid value (an error at its field's
 * path). A finding is not an invalid value: it shows at its field, the drawing stays neutral (U9 P1).
 */
function invalidParts(ctx: OperationFieldsContext): Set<string> {
  const parts = new Set<string>()
  for (const e of ctx.errors)
    if (['width', 'depth', 'angle', 'edgeOf'].includes(e.path)) parts.add(e.path)
  return parts
}

export function ChamferInspector({
  ctx,
  level,
  tool,
}: {
  ctx: OperationFieldsContext
  level: 3 | 4
  tool: React.ReactNode
}): React.JSX.Element | null {
  const op = ctx.op
  const [focused, setFocused] = useState<ChamferPart | undefined>(undefined)
  const [hovered, setHovered] = useState<string | null>(null)
  const fields = useRef(new Map<string, HTMLDivElement>())
  if (op.kind !== 'chamfer') return null
  const invalid = invalidParts(ctx)
  const values = chamferSectionValues(ctx.part, op, invalid)
  // a general edge (E3): the wall section, the same bevel at every point of its loops
  const wall = values === undefined ? wallSectionValues(ctx.part, op, invalid) : undefined
  const sketch =
    values !== undefined
      ? chamferSection(values, ctx.units)
      : wall !== undefined
        ? wallChamferSection(wall, ctx.units)
        : undefined

  /** One field of the section: reports focus (its part is amber) and takes hover and clicks. */
  const target = (part: ChamferPart, children: React.ReactNode) => (
    <div
      ref={(el) => {
        if (el === null) fields.current.delete(part)
        else fields.current.set(part, el)
      }}
      className={own['target']}
      data-hovered={hovered === part || undefined}
      onFocus={() => setFocused(part)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(undefined)
      }}
    >
      {children}
    </div>
  )
  const focusField = (part: string) =>
    fields.current.get(part)?.querySelector<HTMLElement>('input, button[role="combobox"]')?.focus()

  return (
    <>
      <InspectorGroup title={t.groups.edge} level={level}>
        {target('edgeOf', <EdgeField ctx={ctx} op={op} />)}
        <SideField ctx={ctx} />
        <EdgeSideField ctx={ctx} />
      </InspectorGroup>
      <InspectorGroup title={t.groups.chamfer} level={level}>
        {sketch !== undefined ? (
          <div className={own['section']} data-readonly={ctx.readOnly || undefined}>
            <SketchView
              sketch={sketch}
              highlighted={focused}
              onPartHover={setHovered}
              onPartClick={focusField}
            />
          </div>
        ) : null}
        {target(
          'width',
          <ParamField
            ctx={ctx}
            path="width"
            stepKind="small"
            label={t.width}
            kind="length"
            icon="length"
          />,
        )}
        {target('depth', <DepthField ctx={ctx} />)}
        {target(
          'angle',
          <ParamField
            ctx={ctx}
            path="angle"
            stepKind="angle"
            label={t.angle}
            kind="angle"
            icon="chamfer"
          />,
        )}
        {target('diameter', <DiameterField ctx={ctx} />)}
        <CornerLiftField ctx={ctx} />
      </InspectorGroup>
      {tool}
      <LoopsGroup ctx={ctx} level={level} />
    </>
  )
}

/**
 * Depth, the alternative size (D45): shows the depth the width and angle give; a commit sends
 * `depth` and the core stores the width it gives through the angle (one undo step).
 */
function DepthField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const op = ctx.op
  if (op.kind !== 'chamfer') return null
  const depth = chamferDepthValue(op)
  const parsed =
    depth === undefined || !Number.isFinite(depth)
      ? undefined
      : Quantity.parse(lengthSource(depth, ctx.units), fieldContext('length', ctx.units))
  const value = parsed?.isOk() === true ? parsed.unwrap() : undefined
  const messages: FieldMessage[] = [
    ...ctx.errors
      .filter((e) => e.path === 'depth')
      .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text })),
  ]
  return (
    <QuantityInput
      label={t.depth}
      kind="length"
      defaultUnit={defaultUnit('length', ctx.units)}
      value={value}
      onCommit={(q, gesture) => ctx.send({ depth: q.source }, 'depth', gesture)}
      onCancelGesture={ctx.cancelGesture}
      stepKind="depth"
      stepKey="chamfer.depth"
      info={t.tips.depth}
      illustration={<FieldIcon name="depth" />}
      messages={messages}
      readOnly={ctx.readOnly}
    />
  )
}

/** The diameter at the face: read-only, the edge's Ø + 2 × width; none on a general edge (E1). */
function DiameterField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const op = ctx.op
  if (op.kind !== 'chamfer') return null
  const edge = ctx.part.dto.operations.find((o) => o.id === op.edgeOf)
  if (edge !== undefined && (isLoopEdge(edge) || isWallEdge(edge))) return null
  const d = chamferDiameter(ctx.part.dto, op, ctx.units)
  return (
    <Field
      label={t.diameter}
      illustration={<FieldIcon name="diameter" />}
      readOnly
      info={t.tips.diameter}
    >
      <FieldInput
        readOnly
        value={d === undefined ? '' : `Ø ${lengthSource(d.canonical, ctx.units)}`}
      />
    </Field>
  )
}

/**
 * Edge chamfers E3: the edge operation's read-only line "Chamfered by Chamfer 1 · 0.5 mm × 45°",
 * each chamfer a link that selects it (edge-chamfers.md § UI); nothing when no chamfer breaks it.
 */
export function ChamferedByLine({
  part,
  op,
}: {
  part: DesignPart
  op: OperationDTO
}): React.JSX.Element | null {
  const [, select] = useDesignSelection()
  const by = chamferedBy(part.dto, op.id, part.units)
  if (by.length === 0) return null
  return (
    <p className={styles['muted']} data-chamfered-by="">
      {t.chamferedBy}{' '}
      {by.map((c, i) => (
        <Fragment key={c.id}>
          {i > 0 ? ', ' : null}
          <button type="button" className={styles['inlineLink']} onClick={() => select(c.id)}>
            {c.label}
          </button>
        </Fragment>
      ))}
    </p>
  )
}

/**
 * `edgeOf`: the earlier drillings, circle pockets and inside circle profiles, or pick one in the viewport (its surfaces
 * are eligible, drawn as their edges, `byEdge`; a picked surface's operation is the edge). Not re-pointed in a plan copy (the
 * plan's update has no `edgeOf`, design-v0.4.md § Implementation (C2)).
 */
function EdgeField({
  ctx,
  op,
}: {
  ctx: OperationFieldsContext
  op: ChamferDTO
}): React.JSX.Element {
  const pick = useUi((s) => s.pick)
  const setPick = useUi((s) => s.setPick)
  const evaluation = useDesignEvaluation(ctx.part)
  const options = edgeOptions(ctx.part.dto, op, ctx.units)
  const owner = `${op.id}:edgeOf`
  const picking = pick?.owner === owner
  const fixed = ctx.readOnly || !ctx.pickable
  const messages: FieldMessage[] = [
    ...ctx.errors
      .filter((e) => e.path === 'edgeOf')
      .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text })),
    ...ctx.warnings
      .filter((w) => warningPath(w, op) === 'edgeOf')
      .map((w): FieldMessage => ({
        id: w.code,
        severity: dfmMessages.tier(w),
        title: dfmMessages.title(w),
        text: dfmMessages.text(w, ctx.units, dfmNames(ctx.part.dto)),
      })),
  ]
  // DF118 follow-up: an edge chamfer has no On field; the face it stands on (its edge's) may be a
  // construction surface: the note, naming the face, sits at the Edge field. DF668: only a chamfer
  // that falls back to that face's Z refers to it, not one at its edge's real height
  const cut = constructionAt(ctx.part.dto, ctx.construction, op.id, 'on')
  if (
    cut !== undefined &&
    !ctx.warnings.some((w) => w.parameter === 'on' && w.code === 'dfm.surfaceCutAway')
  )
    messages.push({
      id: 'construction',
      severity: 'note',
      text: designMessages.construction.noteOf(cut.label, cut.by),
    })
  const choose = (edgeOf: string) => {
    if (edgeOf !== op.edgeOf) ctx.send({ edgeOf }, 'edgeOf')
  }
  const eligible = (): Set<string> => {
    const ids = new Set(options.map((o) => o.value))
    const surfaces = evaluation?.mesh?.surfaces ?? []
    return new Set(surfaces.filter((s) => ids.has(s.slice(0, s.indexOf('.')))))
  }
  return (
    <div className={styles['onRow']}>
      <Field
        label={t.edge}
        messages={messages}
        readOnly={fixed}
        info={
          cut !== undefined
            ? designTip('construction', designMessages.construction.info)
            : t.tips.edge
        }
      >
        <Select options={options} value={op.edgeOf} disabled={fixed} onValueChange={choose} />
      </Field>
      {ctx.pickable && !ctx.readOnly ? (
        <IconButton
          label={t.pickEdge}
          icon={<Icon name="pick" />}
          pressed={picking}
          className={styles['pickButton']}
          onClick={() =>
            picking
              ? setPick(null)
              : setPick({
                  owner,
                  field: t.pickEdgeField,
                  eligible: eligible(),
                  byEdge: true,
                  onPick: (surface) => choose(surface.slice(0, surface.indexOf('.'))),
                })
          }
        />
      ) : null}
    </div>
  )
}

/**
 * E4b: the side of a through profile's edge, the top (its own face) or the bottom (the opposite
 * stock face, a flipped setup); `on`. None for any other edge.
 */
function SideField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const op = ctx.op
  if (op.kind !== 'chamfer') return null
  const edge = ctx.part.dto.operations.find((o) => o.id === op.edgeOf)
  const bottom = bottomEdgeFaceDto(edge, ctx.part.dto.operations)
  if (edge === undefined || bottom === undefined) return null
  const top = edge.on ?? 'stock.top'
  const value = op.on === bottom ? 'bottom' : 'top'
  const messages: FieldMessage[] = [
    ...ctx.errors
      .filter((e) => e.path === 'on')
      .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text })),
  ]
  return (
    <Field
      label={t.side}
      kind="toggle"
      messages={messages}
      info={t.tips.side}
      readOnly={ctx.readOnly}
    >
      <SegmentedControl<'top' | 'bottom'>
        label={t.side}
        options={(['top', 'bottom'] as const).map((v) => ({ value: v, label: t.sides[v] }))}
        value={value}
        disabled={ctx.readOnly}
        onValueChange={(v) => v !== value && ctx.send({ on: v === 'bottom' ? bottom : top }, 'on')}
      />
    </Field>
  )
}

/**
 * DF147 SL4: a groove's chamfer (a Line's, a profile `on`'s): the side that stays (`edgeSide`),
 * Left / Right of the path from its start to its end, Inside / Outside a closed loop; none on any
 * other edge.
 */
function EdgeSideField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const op = ctx.op
  if (op.kind !== 'chamfer') return null
  const edge = ctx.part.dto.operations.find((o) => o.id === op.edgeOf)
  if (edge === undefined || !isWallEdge(edge)) return null
  const names = edgeSideNames(ctx.part.dto, edge) === 'loop' ? t.edgeSidesLoop : t.edgeSides
  const messages: FieldMessage[] = [
    ...ctx.errors
      .filter((e) => e.path === 'edgeSide')
      .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text })),
  ]
  return (
    <Field
      label={t.edgeSide}
      kind="toggle"
      messages={messages}
      info={t.tips.edgeSide}
      readOnly={ctx.readOnly}
    >
      <SegmentedControl<'left' | 'right'>
        label={t.edgeSide}
        options={(['left', 'right'] as const).map((v) => ({ value: v, label: names[v] }))}
        value={op.edgeSide ?? 'left'}
        disabled={ctx.readOnly}
        onValueChange={(v) => v !== op.edgeSide && ctx.send({ edgeSide: v }, 'edgeSide')}
      />
    </Field>
  )
}

/** E4a: a general edge's corner lift (`cornerLift`), a switch; none on a circular edge. */
function CornerLiftField({ ctx }: { ctx: OperationFieldsContext }): React.JSX.Element | null {
  const op = ctx.op
  if (op.kind !== 'chamfer') return null
  const edge = ctx.part.dto.operations.find((o) => o.id === op.edgeOf)
  if (edge === undefined || !isLoopEdge(edge)) return null
  const messages: FieldMessage[] = [
    ...ctx.errors
      .filter((e) => e.path === 'cornerLift')
      .map((e, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: e.text })),
  ]
  return (
    <Field
      label={t.cornerLift}
      kind="toggle"
      messages={messages}
      info={t.tips.cornerLift}
      readOnly={ctx.readOnly}
    >
      <Switch
        label={t.cornerLift}
        hideLabel
        checked={op.cornerLift === true}
        disabled={ctx.readOnly}
        onCheckedChange={(cornerLift) => ctx.send({ cornerLift }, 'cornerLift')}
      />
    </Field>
  )
}

/**
 * E4a: the loops of a general edge with more than one loop, one checkbox each (all checked = every
 * loop, sent as `loops: null`); the last checked one cannot be unchecked.
 */
function LoopsGroup({
  ctx,
  level,
}: {
  ctx: OperationFieldsContext
  level: 3 | 4
}): React.JSX.Element | null {
  const port = useRegion2d()
  const op = ctx.op
  if (op.kind !== 'chamfer') return null
  const labels = edgeLoopLabels(ctx.part, op, port)
  if (labels.length < 2) return null
  const chosen = new Set(op.loops ?? labels.map((_, i) => i))
  const errors = ctx.errors.filter((e) => e.path === 'loops')
  const toggle = (i: number, on: boolean) => {
    const next = new Set(chosen)
    if (on) next.add(i)
    else next.delete(i)
    if (next.size === 0) return
    ctx.send(
      { loops: next.size === labels.length ? null : [...next].sort((a, b) => a - b) },
      'loops',
    )
  }
  // an accordion, open by default (it shows only with more than one loop; DF110 target layout)
  return (
    <InspectorGroup
      title={t.loops}
      level={level}
      collapsible
      defaultOpen
      rememberKey="chamfer.loops"
      info={t.tips.loops}
      summary={t.loopsSummary(chosen.size, labels.length)}
      severity={errors.length > 0 ? 'error' : undefined}
      forceOpen={errors.length > 0}
    >
      <ul className={own['loops']} aria-label={t.loops}>
        {labels.map((label, i) => (
          <li key={i}>
            <Checkbox
              label={label}
              checked={chosen.has(i)}
              disabled={ctx.readOnly || (chosen.has(i) && chosen.size === 1)}
              onCheckedChange={(v) => toggle(i, v === true)}
            />
          </li>
        ))}
      </ul>
      {errors.map((e, i) => (
        <p key={i} className={styles['fieldError']} role="alert">
          {e.text}
        </p>
      ))}
    </InspectorGroup>
  )
}

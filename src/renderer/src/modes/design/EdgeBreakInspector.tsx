// The edge break inspector (proposal-edge-finishes.md EB2, § Inspector and navigator): name, Cut,
// then Chamfer (the section illustration of its first edge, Width, Depth, Angle, Corner lift when
// an edge is a general one) and Edges: one row per target named by its edge ("Pocket 2 · rim")
// with its findings and a remove (×) button, then the Add edge dropdown of the eligible
// operations on its face. Every edit is one `design.edgeBreak.update` (one undo step); the target
// list is sent whole (the core keeps each kept edge's number, so its chamfer keeps its id).
// Errors and findings at their field, the rest under Findings (inspector-layout.md). EB7: Form
// (Chamfer | Fillet) above the sizes; a fillet shows Radius and the round section instead.
// Doc: docs/conventions/ui.md#edge-break-inspector-eb2
import { useMemo, useState } from 'react'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import type { OperationDTO } from '../../../../core/design/part.dto'
import { fieldContext } from '../../../../core/design/operation'
import type { DfmWarning } from '../../../../core/geometry/model'
import { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { NewToolDialog } from '../../library/NewToolDialog'
import { roundingToolPrefill } from '../../library/form'
import { chamferMessages } from '../../messages/chamfer'
import { libraryMessages } from '../../messages/library'
import { designMessages } from '../../messages/design'
import { dfmMessages, lengthSource } from '../../messages/dfm'
import { useCancelGesture } from '../../shell/hooks'
import { useRegion2d, useUi } from '../../shell/ShellContext'
import { infoMessages } from '../../messages/info'
import {
  Button,
  ErrorMessage,
  Field,
  FieldIcon,
  Icon,
  IconButton,
  Info,
  InspectorGroup,
  PanelHeader,
  QuantityInput,
  SegmentedControl,
  Select,
  Switch,
  WarningList,
  type FieldControlProps,
  type FieldMessage,
} from '../../ui'
import {
  chamferSection,
  wallChamferSection,
  wallFilletSection,
} from '../../viewport/chamfer-section'
import { SketchView } from '../../viewport/SketchView'
import { ShowInPlan } from '../design-plan-link'
import {
  chamferDepthOf,
  chamferSectionValues,
  filletSectionValues,
  isLoopEdge,
  wallSectionValues,
} from './chamfer-view'
import { warningLabels, warningView } from './design-warnings'
import styles from './Design.module.css'
import own from './ChamferInspector.module.css'
import list from './EdgeBreakInspector.module.css'
import { DesignNote } from '../../notes/Note'
import { CutField } from './CutField'
import {
  ALL_TOP_EDGES,
  allTopEdgeTargets,
  edgeBreakCount,
  edgeCandidates,
  edgeRows,
  isStockEdge,
  targetArgs,
  targetLength,
  targetOn,
  targetsOf,
} from './edge-break-view'
import { moveAfterIndex, ownedBlock, warningFeatureField } from './feature-view'
import { NameField } from './NameField'
import { placeErrors, refusalText, type FieldError } from './OperationFields'
import { offeredEdge, pickCandidates } from './edge-pick'
import { useInspectorEdges, useLaterEdges } from './useDesignStep'
import { defaultUnit, dfmNames, onChoices, quantityOf, type DesignPart } from './model'
import { STOCK_TOP } from '../../../../core/design/surfaces'
import {
  useCommand,
  useDesignEvaluation,
  useDesignSelection,
  type DesignWarnings,
} from './useDesign'

/**
 * An edge row's remove (×): the Field's control, named by its own label ("Remove Pocket 2 ·
 * rim"), not by the row's (the Field's `aria-labelledby` is not passed on).
 */
function RemoveEdge({
  label,
  length,
  onRemove,
  id,
  'aria-describedby': describedBy,
}: FieldControlProps & {
  label: string
  length: string | undefined
  onRemove: () => void
}): React.JSX.Element {
  return (
    <>
      {length === undefined ? null : <span className={list['length']}>{length}</span>}
      <IconButton
        id={id}
        aria-describedby={describedBy}
        label={label}
        icon={<Icon name="close" size="sm" />}
        onClick={onRemove}
      />
    </>
  )
}

const t = chamferMessages
const e = chamferMessages.edgeBreak
const m = designMessages

type ChamferDTO = Extract<OperationDTO, { kind: 'chamfer' }>

/** The sizes' fields; every other finding goes to its edge's row or under Findings. */
const SIZE_FIELDS = new Set(['width', 'angle', 'cornerLift', 'radius', 'levelFrom'])

/** DF668: On's default, each edge's real height (no `levelFrom`). */
const EDGE_HEIGHT = 'edge'

/** EB7: the two forms, in the Form switch's order. */
const FORMS = ['chamfer', 'fillet'] as const
type Form = (typeof FORMS)[number]

export function EdgeBreakInspector({
  part,
  feature,
  warnings,
}: {
  part: DesignPart
  feature: FeatureDTO
  warnings: DesignWarnings
}): React.JSX.Element {
  const call = useCommand()
  const [, select] = useDesignSelection()
  const cancelGesture = useCancelGesture()
  const pick = useUi((x) => x.pick)
  const setPick = useUi((x) => x.setPick)
  const port = useRegion2d()
  const evaluation = useDesignEvaluation(part)
  const [summary, setSummary] = useState<AppErrorData | undefined>(undefined)
  const [errors, setErrors] = useState<FieldError[]>([])
  // DF642: New corner rounding end mill R… (the fix of `dfm.filletNoTool`)
  const [addingTool, setAddingTool] = useState(false)
  const units = part.units

  const q = (k: string) => quantityOf(feature[k] as QuantityDTO)
  const { owned, ownedIds, index } = ownedBlock(part, feature.id)
  const targets = targetsOf(feature)
  const rows = edgeRows(part.dto, feature, units)
  /** RE5: how much of the part's edge the row's chamfers break. */
  const lengthOf = (n: number): string | undefined => {
    const mm = targetLength(evaluation?.brokenLengths, feature, n)
    return mm === undefined ? undefined : e.edgeLength(mm, units)
  }
  // DF1272: Add edge offers what Pick edges does; undefined until the part's edges are read
  const edges = useInspectorEdges(part, evaluation, feature.id)?.edges
  const later = useLaterEdges(part, evaluation, feature.id, false, 'inspectorLater')
  const candidates = useMemo(() => {
    if (edges === undefined) return undefined
    const list = pickCandidates(part, feature, port, edges, later)
    return edgeCandidates(part.dto, feature, units, (edgeOf, face) =>
      offeredEdge(list, edgeOf, face),
    )
  }, [part, feature, port, units, edges, later])
  const edgeOps = targets.flatMap((x) => part.dto.operations.filter((o) => o.id === x.edgeOf))
  const general = edgeOps.some(isLoopEdge)
  // EB7: a round-over of one radius instead of the bevel
  const form: Form = feature['form'] === 'fillet' ? 'fillet' : 'chamfer'
  const fillet = form === 'fillet'
  const roundingRadius = fillet ? q('radius')?.canonical : undefined
  // DF668: the surfaces On offers: those before the edge break on its face's direction
  const direction = part.table
    ?.get(feature.on ?? STOCK_TOP)
    .mapOr<string | undefined>(undefined, (x) => x.direction)
  const levels = part.table
    ? onChoices(part.dto, part.table, index, 'pocket').filter((c) => c.direction === direction)
    : []

  // EB3 Pick edges on this edge break
  const picking = pick?.edgeBreak === feature.id
  // DF645: "No edges" waits while the user is picking them (the row's read-out says it)
  const findings = warnings.warnings.filter(
    (w) => ownedIds.has(w.operation) && !(picking && w.code === 'dfm.edgeBreakEmpty'),
  )
  /** The field a finding shows at: a size field, `targets.<i>` (its edge's row) or undefined. */
  const fieldOf = (w: DfmWarning): string | undefined => {
    // DF642: one radius for every edge: its missing rounding tool once, at Radius, with its fix
    if (w.code === 'dfm.filletNoTool') return 'radius'
    if (w.operation === feature.id) {
      const i = /^targets\.(\d+)/.exec(w.parameter ?? '')?.[1]
      return i === undefined ? w.parameter : `targets.${i}`
    }
    const op = owned.find((o) => o.id === w.operation)
    if (op === undefined) return undefined
    const mapped = w.parameter === undefined ? undefined : warningFeatureField(feature, op, w)
    if (mapped !== undefined && SIZE_FIELDS.has(mapped)) return mapped
    // an owned chamfer's other findings (its tool, its reach, corners) at its edge's row
    const i = targets.findIndex((x) => op.featureRole === `edge${x.n}`)
    return i < 0 ? undefined : `targets.${i}`
  }
  const placed = (w: DfmWarning) => {
    const f = fieldOf(w)
    return f !== undefined && (SIZE_FIELDS.has(f) || f.startsWith('targets'))
  }
  const unplaced = findings.filter((w) => !placed(w))

  const update = async (args: Record<string, unknown>, path: string, gesture?: string) => {
    const r = await call(
      'design.edgeBreak.update',
      { partId: part.dto.id, featureId: feature.id, ...args },
      gesture === undefined ? undefined : { gesture },
    )
    if (r.ok) {
      setErrors([])
      setSummary(undefined)
      return
    }
    const at = placeErrors(r.error, path)
    setErrors(at.errors)
    setSummary(at.summary)
  }

  /** RE3: the fix of an edge a later operation lowers: this edge break after that operation. */
  const moveAfterFix = (w: DfmWarning): Pick<FieldMessage, 'fix'> => {
    if (w.code !== 'dfm.edgeBreakCutAway' || w.params['lowered'] !== true) return {}
    const after = moveAfterIndex(part, feature.id, String(w.params['by']))
    if (after === undefined) return {}
    return {
      fix: {
        label: e.moveAfter(after.name),
        onApply: () =>
          void call('design.feature.move', {
            partId: part.dto.id,
            featureId: feature.id,
            toIndex: after.toIndex,
          }).then((r) => {
            if (!r.ok) setSummary(r.error)
          }),
      },
    }
  }

  const messagesAt = (path: string): FieldMessage[] => [
    ...errors
      .filter((x) => x.path === path || x.path.startsWith(`${path}.`))
      .map((x, i): FieldMessage => ({ id: `error-${i}`, severity: 'error', text: x.text })),
    ...findings
      .filter((w) => fieldOf(w) === path)
      .filter(
        (w, i, all) =>
          w.code !== 'dfm.filletNoTool' || all.findIndex((x) => x.code === w.code) === i,
      )
      .map((w): FieldMessage => ({
        id: `${w.code}:${w.operation}:${path}`,
        severity: dfmMessages.tier(w),
        title: dfmMessages.title(w),
        text: dfmMessages.text(w, units, dfmNames(part.dto)),
        ...(w.code === 'dfm.filletNoTool' && roundingRadius !== undefined
          ? {
              fix: {
                label: e.newRoundingTool(lengthSource(roundingRadius, units)),
                icon: <Icon name="add" />,
                onApply: () => setAddingTool(true),
              },
            }
          : {}),
        ...moveAfterFix(w),
      })),
  ]

  const width = q('width')?.canonical
  const angle = q('angle')?.canonical
  const depthValue = (() => {
    if (width === undefined || angle === undefined) return undefined
    const parsed = Quantity.parse(
      lengthSource(chamferDepthOf(width, angle), units),
      fieldContext('length', units),
    )
    return parsed.isOk() ? parsed.unwrap() : undefined
  })()

  // the section of its first chamfer: the same bevel on every edge (a round or a wall section)
  const first = owned.find((o): o is ChamferDTO => o.kind === 'chamfer')
  const round = fillet && first !== undefined ? filletSectionValues(part, first) : undefined
  const values = first === undefined || fillet ? undefined : chamferSectionValues(part, first)
  const wall =
    first !== undefined && values === undefined && !fillet
      ? wallSectionValues(part, first)
      : undefined
  // DF645: without an edge yet, the bevel or round on a plain outline wall, so the inspector does
  // not jump at the first pick
  const bare = {
    edgeDepth: Number.NaN,
    through: false,
    edgeName: e.noEdges,
    side: 'outside' as const,
  }
  const sketch =
    round !== undefined
      ? wallFilletSection(round, units)
      : values !== undefined
        ? chamferSection(values, units)
        : wall !== undefined
          ? wallChamferSection(wall, units)
          : first !== undefined
            ? undefined
            : fillet
              ? q('radius') === undefined
                ? undefined
                : wallFilletSection({ ...bare, radius: q('radius')!.canonical }, units)
              : width === undefined || angle === undefined
                ? undefined
                : wallChamferSection({ ...bare, width, angle }, units)

  const setTargets = (next: ReturnType<typeof targetArgs>, path: string) =>
    void update({ targets: next }, path)
  const removeTarget = (i: number) =>
    setTargets(
      targetArgs(targets).filter((_, k) => k !== i),
      'targets',
    )
  const addTarget = (edgeOf: string) => {
    // QoL Q6: every listed top edge as one change (one undo step)
    if (edgeOf === ALL_TOP_EDGES)
      return setTargets(allTopEdgeTargets(part.dto, feature, candidates ?? []), 'targets')
    // EB3b: a stock face's whole outline
    if (isStockEdge(edgeOf)) return setTargets([...targetArgs(targets), { edgeOf }], 'targets')
    const edge = part.dto.operations.find((o) => o.id === edgeOf)
    const option = candidates?.find((o) => o.value === edgeOf)
    if (edge !== undefined) setTargets([...targetArgs(targets), targetOn(edge, option)], 'targets')
  }

  // EB3 Pick edges: the 3D view toggles edges until Escape or this button again (Alt+P)
  const togglePick = () =>
    picking
      ? setPick(null)
      : setPick({
          owner: `${feature.id}:targets`,
          field: e.groups.edges,
          eligible: new Set(evaluation?.mesh?.surfaces ?? []),
          edgeBreak: feature.id,
          onPick: () => {},
        })

  return (
    <div
      className={styles['inspector']}
      onKeyDown={(k) => {
        if (k.altKey && k.code === 'KeyP' && !k.metaKey && !k.ctrlKey) {
          k.preventDefault()
          togglePick()
        }
      }}
    >
      <PanelHeader
        title={feature.name}
        itemId={feature.id}
        actions={<ShowInPlan part={part} id={feature.id} />}
      />
      <div className={styles['fields']}>
        {summary ? (
          <ErrorMessage
            error={summary}
            title={m.inspector.commandFailed}
            message={refusalText(summary, part.dto)}
          />
        ) : null}
        <NameField
          label={m.inspector.name}
          name={feature.name}
          onCommit={(name) => void update({ name }, 'name')}
        />
        <DesignNote part={part.dto} id={feature.id} name={feature.name} />
        <CutField part={part} id={feature.id} />

        <div data-feature-field="form">
          <Field label={e.form} kind="toggle" messages={messagesAt('form')} info={t.tips.form}>
            <SegmentedControl<Form>
              label={e.form}
              options={FORMS.map((v) => ({
                value: v,
                label: e.forms[v] ?? v,
                icon: <Icon name={v === 'fillet' ? 'edge-fillet' : 'chamfer'} size="sm" />,
              }))}
              value={form}
              onValueChange={(next) => next !== form && void update({ form: next }, 'form')}
            />
          </Field>
        </div>

        <InspectorGroup title={fillet ? t.groups.fillet : t.groups.chamfer}>
          {sketch !== undefined ? (
            <div className={own['section']}>
              <SketchView sketch={sketch} />
            </div>
          ) : null}
          {fillet ? (
            <div data-feature-field="radius">
              <QuantityInput
                label={e.radius}
                kind="length"
                defaultUnit={defaultUnit('length', units)}
                value={q('radius')}
                stepKind="small"
                stepKey="fillet.radius"
                info={t.tips.radius}
                illustration={<FieldIcon name="corner" />}
                onCommit={(v: Quantity, gesture?: string) =>
                  void update({ radius: v.source }, 'radius', gesture)
                }
                onCancelGesture={cancelGesture}
                messages={messagesAt('radius')}
              />
            </div>
          ) : null}
          {fillet ? null : (
            <>
              <div data-feature-field="width">
                <QuantityInput
                  label={t.width}
                  kind="length"
                  defaultUnit={defaultUnit('length', units)}
                  value={q('width')}
                  stepKind="small"
                  stepKey="chamfer.width"
                  info={t.tips.width}
                  illustration={<FieldIcon name="length" />}
                  onCommit={(v: Quantity, gesture?: string) =>
                    void update({ width: v.source }, 'width', gesture)
                  }
                  onCancelGesture={cancelGesture}
                  messages={messagesAt('width')}
                />
              </div>
              <div data-feature-field="depth">
                <QuantityInput
                  label={t.depth}
                  kind="length"
                  defaultUnit={defaultUnit('length', units)}
                  value={depthValue}
                  stepKind="depth"
                  stepKey="chamfer.depth"
                  info={t.tips.depth}
                  illustration={<FieldIcon name="depth" />}
                  onCommit={(v: Quantity, gesture?: string) =>
                    void update({ depth: v.source }, 'depth', gesture)
                  }
                  onCancelGesture={cancelGesture}
                  messages={messagesAt('depth')}
                />
              </div>
              <div data-feature-field="angle">
                <QuantityInput
                  label={t.angle}
                  kind="angle"
                  defaultUnit={defaultUnit('angle', units)}
                  value={q('angle')}
                  stepKind="angle"
                  stepKey="chamfer.angle"
                  info={t.tips.angle}
                  illustration={<FieldIcon name="chamfer" />}
                  onCommit={(v: Quantity, gesture?: string) =>
                    void update({ angle: v.source }, 'angle', gesture)
                  }
                  onCancelGesture={cancelGesture}
                  messages={messagesAt('angle')}
                />
              </div>
            </>
          )}
          {general && !fillet ? (
            <div data-feature-field="cornerLift">
              <Field
                label={t.cornerLift}
                kind="toggle"
                messages={messagesAt('cornerLift')}
                info={t.tips.cornerLift}
              >
                <Switch
                  label={t.cornerLift}
                  hideLabel
                  checked={feature['cornerLift'] === true}
                  onCheckedChange={(cornerLift) => void update({ cornerLift }, 'cornerLift')}
                />
              </Field>
            </div>
          ) : null}
          {/* DF668: On, where every bevel is measured from: each edge's real height by default */}
          <div data-feature-field="levelFrom">
            <Field label={e.levelFrom} messages={messagesAt('levelFrom')} info={t.tips.levelFrom}>
              <Select
                options={[
                  { value: EDGE_HEIGHT, label: e.edgeHeight },
                  ...levels.map((c) => ({ value: c.id, label: c.label, group: c.group })),
                ]}
                value={(feature['levelFrom'] as string | undefined) ?? EDGE_HEIGHT}
                onValueChange={(v) =>
                  void update({ levelFrom: v === EDGE_HEIGHT ? null : v }, 'levelFrom')
                }
              />
            </Field>
          </div>
        </InspectorGroup>

        <InspectorGroup
          title={e.groups.edges}
          info={t.tips.edges}
          meta={rows.length === 0 ? undefined : edgeBreakCount(feature, part.dto.operations)}
        >
          <ul className={list['edges']} aria-label={e.groups.edges} data-feature-field="targets">
            {rows.map((row, i) => (
              <li key={row.n} className={list['edge']} data-edge-of={row.edgeOf}>
                <Field
                  label={row.label}
                  kind="toggle"
                  messages={messagesAt(`targets.${i}`)}
                  className={[list['edgeField'], row.chamferId === undefined ? list['notCut'] : '']
                    .join(' ')
                    .trim()}
                >
                  <RemoveEdge
                    label={e.removeEdge(row.label)}
                    length={lengthOf(row.n)}
                    onRemove={() => removeTarget(i)}
                  />
                </Field>
              </li>
            ))}
          </ul>
          <div className={list['pickRow']}>
            <Button
              size="sm"
              icon={<Icon name="pick" />}
              aria-pressed={picking}
              aria-keyshortcuts="Alt+P"
              className={list['pick']}
              onClick={togglePick}
            >
              {picking ? e.pickFinish : e.pickEdges}
            </Button>
            <Info label={infoMessages.about(e.pickEdges)} align="end">
              {t.tips.pickEdges}
            </Info>
          </div>
          <Field label={e.addEdge} messages={messagesAt('targets')} info={t.tips.addEdge}>
            <Select
              key={targets.map((x) => x.n).join(',')}
              options={candidates ?? []}
              placeholder={candidates?.length === 0 ? e.addEdgeNone : e.addEdge}
              disabled={candidates === undefined || candidates.length === 0}
              onValueChange={addTarget}
            />
          </Field>
        </InspectorGroup>

        {roundingRadius !== undefined ? (
          <NewToolDialog
            units={units}
            prefill={roundingToolPrefill(roundingRadius, units)}
            description={libraryMessages.tool.designDescription}
            trigger={null}
            open={addingTool}
            onOpenChange={setAddingTool}
            // the library's new tool: the next Apply chooses it for every edge (DF54)
            onAdded={() => Promise.resolve(undefined)}
          />
        ) : null}
        {unplaced.length > 0 ? (
          <InspectorGroup title={m.features.findings}>
            <WarningList
              labels={warningLabels}
              items={unplaced.map((w) => warningView(w, part, undefined, select))}
            />
          </InspectorGroup>
        ) : null}
      </div>
    </div>
  )
}

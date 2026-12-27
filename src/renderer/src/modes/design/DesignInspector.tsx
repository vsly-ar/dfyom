// Design inspector (task 3.6): the selected operation's parameters (OperationFields.tsx, shared
// with the plan copy), grouped as in the parameter tables of design.md (Shape, Position, Depth,
// Corners, Hole, Slot, Tabs), each a QuantityInput whose commit is one design command (one undo
// step); `on` and formula references can be picked
// in the viewport (pick mode) or chosen from a list. Without a selection: the part (name, stock,
// general tolerance) and all its warnings. Command errors show at their field (or at the top);
// DFM warnings at the blamed parameter, with "Use …" for a suggestion. While the toolbar's
// Reference toggle is pressed the Reference panel shows instead (ReferencePanel.tsx, dogfood DF3;
// the R3 reference inspector until then); shapes are edited in the Shape Editor window (DF94,
// ShapeEditorWindow.tsx), never here; a Clones feature, its instances and the Make Clones… draft their
// own (ClonesInspector.tsx, v0.4 task U3); a selected Clones shows tabs, its own and one per
// source item with that item's inspector (DF240 CU4, `ClonesTabs`).
// Doc: docs/conventions/ui.md#panels-and-inspectors, #quantity-and-expression-input,
// #selection-and-picking, #errors, #warnings-and-dfm; docs/modes/design.md#operations-v01
import { useEffect, useRef, useState } from 'react'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import { namedIds } from '../../../../core/design/operation'
import { MARK_SHAPES_MAX, type OperationDTO } from '../../../../core/design/part.dto'
import type { DfmWarning } from '../../../../core/geometry/model'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { SPLIT_CODE } from '../../../../core/design/split/pieces'
import { cloneGroupOf, withSourceIds } from '../../../../core/plan/labels'
import { applyMessages } from '../../messages/apply'
import { designMessages } from '../../messages/design'
import { designTip } from '../../messages/design-help'
import { dfmMessages } from '../../messages/dfm'
import { useCancelGesture } from '../../shell/hooks'
import { useShell, useUi } from '../../shell/ShellContext'
import {
  Button,
  ErrorMessage,
  Icon,
  InspectorGroup,
  LabelInfo,
  Menu,
  newGestureId,
  PanelHeader,
  QuantityInput,
  StatusChip,
  StepScaleProvider,
  stockStepScale,
  Tabs,
  Tooltip,
  type TabItem,
  WarningList,
  type WarningView,
} from '../../ui'
import { infoMessages } from '../../messages/info'
import { ShowInPlan, useShowInPlan, withShow } from '../design-plan-link'
import styles from './Design.module.css'
import { featureOfWarning, operationUnits, ownerFeature } from './feature-view'
import { FeatureInspector, OwnedOperationInspector, useFixIn, type FixIn } from './FeatureInspector'
import {
  CloneInstanceInspector,
  ClonesDraft,
  ClonesInspector,
  useLeaveClonesDraft,
} from './ClonesInspector'
import { draftOpenFor, parseInstanceId } from './clones-view'
import { clonesItems } from './operation-icon'
import { HoleInspector } from './HoleInspector'
import { EdgeBreakInspector } from './EdgeBreakInspector'
import { PatternInspector } from './PatternInspector'
import { EngravingInspector } from './EngravingInspector'
import { JointInspector } from './JointInspector'
import { FaceInspector } from './FaceInspector'
import { EdgeSelectionInspector } from './EdgeSelectionInspector'
import { useFilterEdges } from './useDesignStep'
import { useEdgeSelection } from './useEdgeSelect'
import { selectedFace } from './face-selection'
import { NameField } from './NameField'
import { currentTolerancePreset, TOLERANCE_PRESETS } from './tolerance-presets'
import { MultiInspector, useDesignMulti } from './MultiSelection'
import { ReferencePanel } from './ReferencePanel'
import { useOpenShape } from './useOpenShape'
import { PieceInspector, PieceOperationNote, SplitSection } from './SplitSection'
import { TextInspector } from './TextInspector'
import { ToolField } from './ToolField'
import {
  defaultUnit,
  pendingApply,
  quantityOf,
  shapeArgs,
  quantityAt,
  updateArgs,
  type DesignPart,
  dfmNames,
  linePathArgs,
  newLineShapeItem,
} from './model'
import { newItemArgs } from './shape-model'
import type { LineShapeActions, ShapeActions } from './ShapePicker'
import { useSvgImport } from './ShapeList'
import { adjustedNote } from './RoundField'
import { isOpenNamed, placesShape, shapeChoiceArgs } from './operation-shape'
import type { ShapeDTO } from '../../../../core/design/shape.dto'
import { shapesArgs } from './MarkShapes'
import {
  OperationFields,
  placeErrors,
  refusalText,
  warningPath,
  type FieldError,
  type OperationFieldsContext,
} from './OperationFields'
import {
  useCommand,
  useDesignEvaluation,
  useDesignReferences,
  useDesignSelection,
  useDesignWarnings,
  type DesignWarnings,
} from './useDesign'
import { facingDepthSuggestion } from './facing-depth'
import { CutField } from './CutField'
import { ChamferedByLine } from './ChamferInspector'

const m = designMessages
const t = m.inspector

export const warningLabels = {
  list: dfmMessages.listTitle,
  dismiss: dfmMessages.dismiss,
  dismissed: dfmMessages.dismissed,
  show: dfmMessages.show,
  hide: dfmMessages.hide,
  tier: dfmMessages.severity,
  // DF228 RL10: a card's title (i) ("About Sharp inside corner")
  about: infoMessages.about,
  group: dfmMessages.group,
}

/** View of one DFM warning for the warning lists (soft with a clock while Apply may change it). */
export function warningView(
  w: DfmWarning,
  part: DesignPart,
  apply: ((w: DfmWarning, source: string) => void) | undefined,
  onSelect?: (operationId: string) => void,
  /** v0.4 (U1): the fix of a finding on a feature or an owned operation ("Fix in Hole 1"). */
  fixIn?: FixIn,
): WarningView {
  // a finding names an operation, or a feature (F5: Clones notes carry the feature id)
  const names = dfmNames(part.dto)
  const split = w.code === SPLIT_CODE
  const source = dfmMessages.suggestionSource(w, part.units)
  const elsewhere = fixIn?.(w)
  if (elsewhere !== undefined || featureOfWarning(part, w) !== undefined) apply = undefined // an owned operation is fixed in its feature, never directly
  // DF182: the same finding on every position of a clone group is one row; its text with the
  // instances' ids read as their source's tells whether two findings are the same
  const clone = cloneGroupOf(part.dto, w.operation)
  const group =
    clone === undefined || split
      ? undefined
      : {
          key: [
            clone.key,
            w.code,
            w.parameter ?? '',
            dfmMessages.text(w, part.units, {
              item: (id) => names.item(withSourceIds(part.dto, id)),
              surface: (id) => names.surface(withSourceIds(part.dto, id)),
            }),
          ].join('\u0000'),
          of: clone.of,
          ...(onSelect ? { onSelect: () => onSelect(clone.featureId) } : {}),
        }
  return {
    // DF1405: one operation may place several shapes
    id: `${w.code}:${w.operation}:${w.parameter ?? String(w.params['shapeId'] ?? '')}`,
    tier: pendingApply(w) ? 'soft' : dfmMessages.tier(w),
    ...(pendingApply(w) ? { pendingApply: applyMessages.warningPending } : {}),
    // DF228 RL10: the title on the card, the sentence behind its (i)
    title: dfmMessages.title(w),
    text: dfmMessages.text(w, part.units, names),
    // a split finding names the split, not an operation (design review U9: was "Unknown operation")
    subject: split ? designMessages.split.title : names.item(w.operation),
    // a shape that no operation uses is not in the operation list (DF1405)
    ...(onSelect && w.operation !== 'stock' && w.operation !== w.params['shapeId'] && !split
      ? { onSelect: () => onSelect(w.operation) }
      : {}),
    ...(apply && source !== undefined && w.suggestion
      ? {
          fix: {
            label: dfmMessages.useValue(w.suggestion.relation, source),
            onApply: () => apply(w, source),
          },
        }
      : elsewhere !== undefined
        ? { fix: elsewhere }
        : {}),
    ...(group === undefined ? {} : { group }),
  }
}

/**
 * The Design inspector; value fields scale their adjust steps to the shown part's stock
 * (docs/conventions/inspector-layout.md#field-step-model-df104 rule 5).
 */
export function DesignInspector({ part }: { part: DesignPart | undefined }): React.JSX.Element {
  return (
    <StepScaleProvider scale={stockStepScale(part?.loaded?.stock)}>
      <InspectorFor>
        <DesignInspectorBody part={part} />
      </InspectorFor>
    </StepScaleProvider>
  )
}

/**
 * Hardening DF594 (UX audit 3 L13): names the selection the inspector shows, so Add › item can
 * move focus to the new item's first field once its inspector is up (`focusNewItem`).
 */
function InspectorFor({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [selected] = useDesignSelection()
  return (
    <div className={styles['inspectorFor']} data-inspector-for={selected ?? ''}>
      {children}
    </div>
  )
}

function DesignInspectorBody({ part }: { part: DesignPart | undefined }): React.JSX.Element {
  const [selected] = useDesignSelection()
  const multi = useDesignMulti(part)
  // EB4: the Edges selection filter's selected edges (undefined while it is off)
  const edgeSelection = useEdgeSelection(part, useFilterEdges(part, useDesignEvaluation(part)))
  const warnings = useDesignWarnings(part)
  const draft = useUi((s) => s.clonesDraft)
  const referencePanel = useUi((s) => s.referencePanel)
  const leaveDraft = useLeaveClonesDraft()
  // the Make Clones… draft belongs to what was selected when it opened (ui.md § Clones), one row
  // or several (DF40); selecting something else leaves it, which makes it (DF240 CU3)
  const stale = draft !== null && !draftOpenFor(draft, part?.dto.id, selected, multi?.ids ?? null)
  useEffect(() => {
    if (stale) leaveDraft()
  }, [stale, leaveDraft])
  if (referencePanel) return <ReferencePanel part={part} />
  if (part === undefined)
    return (
      <>
        <PanelHeader title={t.part} />
        <LabelInfo
          className={styles['note']}
          label={infoMessages.about(t.noPart)}
          info={designTip('stock', t.noPartHint)}
        >
          {t.noPart}
        </LabelInfo>
      </>
    )
  if (draft !== null && !stale) return <ClonesDraft part={part} draft={draft} />
  // EB4: "N edges selected" while the Edges filter is on
  if (edgeSelection !== undefined)
    return <EdgeSelectionInspector part={part} view={edgeSelection} />
  // DF135: several top-level rows selected (ui.md § Multi-select in the Design navigator)
  if (multi !== null) return <MultiInspector part={part} multi={multi} />
  const feature = part.dto.features?.find((f) => f.id === selected)
  // DF240 CU4: a Clones gets tabs, its own and one per source item
  if (feature?.kind === 'clones')
    return <ClonesTabs key={feature.id} part={part} feature={feature} warnings={warnings} />
  if (feature !== undefined) return featureInspector(part, feature, warnings)
  const instance = parseInstanceId(part, selected)
  if (instance !== undefined)
    return (
      <CloneInstanceInspector
        key={selected}
        part={part}
        feature={instance.feature}
        n={instance.n}
      />
    )
  // a selected face (DF22): Add puts operations on it
  const face = selectedFace(part, selected)
  if (face !== undefined) return <FaceInspector key={face.id} part={part} face={face} />
  const op = part.dto.operations.find((o) => o.id === selected)
  // a split piece is read-only: its source is edited (split parts 4a)
  if (part.dto.derivedFrom !== undefined)
    return op === undefined ? (
      <PieceInspector
        part={part}
        warnings={warnings}
        warningItems={(w) => warningView(w, part, undefined)}
        labels={warningLabels}
      />
    ) : (
      <PieceOperationNote key={op.id} part={part} operationId={op.id} />
    )
  if (op === undefined) return <PartInspector part={part} warnings={warnings} />
  return operationInspector(part, op, warnings)
}

/** The inspector of a feature by its kind (a Clones without its tabs). */
function featureInspector(
  part: DesignPart,
  feature: FeatureDTO,
  warnings: DesignWarnings,
): React.JSX.Element {
  const props = { part, feature, warnings }
  if (feature.kind === 'hole') return <HoleInspector key={feature.id} {...props} />
  if (feature.kind === 'clones') return <ClonesInspector key={feature.id} {...props} />
  if (feature.kind === 'pattern') return <PatternInspector key={feature.id} {...props} />
  if (feature.kind === 'engraving') return <EngravingInspector key={feature.id} {...props} />
  if (feature.kind === 'text') return <TextInspector key={feature.id} {...props} />
  if (feature.kind === 'joint') return <JointInspector key={feature.id} {...props} />
  if (feature.kind === 'edgeBreak') return <EdgeBreakInspector key={feature.id} {...props} />
  return <FeatureInspector key={feature.id} {...props} />
}

/** The inspector of an operation: an owned one's (edited through its feature) or its own. */
function operationInspector(
  part: DesignPart,
  op: OperationDTO,
  warnings: DesignWarnings,
): React.JSX.Element {
  const owner = ownerFeature(part.dto, op)
  return owner !== undefined ? (
    <OwnedOperationInspector key={op.id} part={part} op={op} feature={owner} warnings={warnings} />
  ) : (
    <OperationInspector key={op.id} part={part} op={op} warnings={warnings} />
  )
}

/** The Clones tab's value (a source item's tab is its id). */
const CLONES_TAB = 'clones'

/**
 * DF240 CU4 (docs/modes/features.md#clones-ux-hardening-df240, ui.md § Clones): a selected
 * Clones fills the inspector with tabs: Clones (its own inspector), then one per top-level source
 * item, named after it, holding that item's inspector, so the cloned operation is edited without
 * opening the row. The chosen tab is remembered per Clones for the session (ui store).
 */
function ClonesTabs({
  part,
  feature,
  warnings,
}: {
  part: DesignPart
  feature: FeatureDTO
  warnings: DesignWarnings
}): React.JSX.Element {
  const remembered = useUi((s) => s.clonesTabs.get(feature.id))
  const setTab = useUi((s) => s.setClonesTab)
  const items = clonesItems(part.dto, feature).flatMap((item): TabItem<string>[] => {
    const f = item.feature ? part.dto.features?.find((x) => x.id === item.id) : undefined
    const op = item.feature ? undefined : part.dto.operations.find((o) => o.id === item.id)
    const content =
      f !== undefined
        ? featureInspector(part, f, warnings)
        : op !== undefined
          ? operationInspector(part, op, warnings)
          : undefined
    return content === undefined ? [] : [{ value: item.id, label: item.name, content }]
  })
  const tabs: TabItem<string>[] = [
    {
      value: CLONES_TAB,
      label: m.features.clones.tab,
      content: <ClonesInspector part={part} feature={feature} warnings={warnings} />,
    },
    ...items,
  ]
  const value = tabs.some((x) => x.value === remembered) ? remembered! : CLONES_TAB
  return (
    <Tabs
      className={styles['clonesTabs']}
      label={m.features.clones.tabs(feature.name)}
      items={tabs}
      value={value}
      onValueChange={(v) => setTab(feature.id, v)}
    />
  )
}

// ── part ──────────────────────────────────────────────────────────────────────────────────

function PartInspector({
  part,
  warnings,
}: {
  part: DesignPart
  warnings: DesignWarnings
}): React.JSX.Element {
  const call = useCommand()
  const [, select] = useDesignSelection()
  const evaluation = useDesignEvaluation(part)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const stock = part.loaded?.stock
  const tolerance = part.dto.generalTolerance?.length
  const cancelGesture = useCancelGesture()
  const updatePart = async (args: object, gesture?: string) => {
    const r = await call(
      'design.part.update',
      { partId: part.dto.id, ...args },
      gesture === undefined ? undefined : { gesture },
    )
    setError(r.ok ? undefined : r.error)
  }
  const apply = (w: DfmWarning, source: string) => void applyWarning(call, part, w, source)
  const fixIn = useFixIn(part)
  const inPlan = useShowInPlan(part)
  return (
    <div className={styles['inspector']}>
      <PanelHeader
        title={t.part}
        meta={
          <Tooltip
            content={m.navigator.countTip(operationUnits(part).length, part.dto.operations.length)}
          >
            <span>{t.partSummary(part.dto.operations.length)}</span>
          </Tooltip>
        }
      />
      <div className={styles['fields']}>
        <NameField
          label={t.name}
          name={part.dto.name}
          onCommit={(name) => void updatePart({ name })}
        />
        {stock ? (
          <p className={styles['muted']}>
            {m.stock.title}:{' '}
            {m.stock.summary(stock.length.source, stock.width.source, stock.thickness.source)} ·{' '}
            {m.stock.material_(stock.material.name)}
          </p>
        ) : null}
        <QuantityInput
          label={t.generalTolerance}
          stepKind="tolerance"
          kind="length"
          defaultUnit={defaultUnit('length', part.units)}
          value={tolerance === undefined ? undefined : quantityOf(tolerance)}
          placeholder={t.generalToleranceNone}
          optional
          info={t.tips.generalTolerance}
          onCommit={(q, gesture) =>
            void updatePart({ generalTolerance: { length: q?.source ?? null } }, gesture)
          }
          onCancelGesture={cancelGesture}
        />
        {/* DF97: common general tolerances, one command each (one undo step) */}
        <div className={styles['setupButtons']}>
          <Menu
            label={t.tolerancePresets}
            items={[
              ...TOLERANCE_PRESETS[part.units].map((p) => ({
                label: t.tolerancePreset(p.source, part.units),
                description: t.toleranceUse[p.use],
                checked: currentTolerancePreset(part.units, tolerance)?.source === p.source,
                onSelect: () => void updatePart({ generalTolerance: { length: p.source } }),
              })),
              'separator' as const,
              {
                label: t.generalToleranceNone,
                checked: tolerance === undefined,
                onSelect: () => void updatePart({ generalTolerance: { length: null } }),
              },
            ]}
          >
            <Button size="sm" icon={<Icon name="chevron-down" />}>
              {t.tolerancePresets}
            </Button>
          </Menu>
        </div>
        {error ? <ErrorMessage error={error} /> : null}
        <EvaluationLine status={evaluation?.status} />
        {/* how operations get onto a face (DF22) */}
        <LabelInfo
          className={styles['muted']}
          label={infoMessages.about(m.face.empty)}
          info={designTip('face', m.face.emptyHint)}
        >
          {m.face.empty}
        </LabelInfo>
        <SplitSection part={part} warnings={warnings.warnings} />
        <InspectorGroup title={dfmMessages.listTitle}>
          <WarningList
            labels={warningLabels}
            items={warnings.warnings.map((w) =>
              withShow(warningView(w, part, apply, select, fixIn), 'plan', inPlan(w.operation)),
            )}
            empty={dfmMessages.none}
            {...(warnings.evaluation === 'pending' ? { note: dfmMessages.checksPending } : {})}
          />
        </InspectorGroup>
      </div>
    </div>
  )
}

function EvaluationLine({ status }: { status: string | undefined }): React.JSX.Element | null {
  if (status === undefined) return null
  const s = status as 'done' | 'pending' | 'failed'
  return (
    <StatusChip tone={s === 'failed' ? 'danger' : s === 'pending' ? 'busy' : 'success'}>
      {m.evaluation.status(s)}
    </StatusChip>
  )
}

async function applyWarning(
  call: ReturnType<typeof useCommand>,
  part: DesignPart,
  w: DfmWarning,
  source: string,
): Promise<void> {
  const op = part.dto.operations.find((o) => o.id === w.operation)
  // owned operations are changed through their feature (design.featureOwned)
  if (op === undefined || op.featureId !== undefined || w.parameter === undefined) return
  await call(`design.${op.kind}.update`, {
    partId: part.dto.id,
    operationId: op.id,
    ...updateArgs(op, w.parameter, source),
  })
}

// ── operation ─────────────────────────────────────────────────────────────────────────────

function OperationInspector({
  part,
  op,
  warnings,
}: {
  part: DesignPart
  op: OperationDTO
  warnings: DesignWarnings
}): React.JSX.Element {
  const call = useCommand()
  const cancelGesture = useCancelGesture()
  const { ui, bridge } = useShell()
  const openShapeIn = useOpenShape()
  // DF117: refused field texts survive selecting another operation (ui.md "Not applied")
  const draftKey = `${part.dto.id}:${op.id}`
  const saved = useUi((s) => s.fieldDrafts[draftKey])
  const [errors, setErrors] = useState<readonly FieldError[]>(() => saved?.errors ?? [])
  const [summary, setSummary] = useState<AppErrorData | undefined>(undefined)
  /** Keeps (`text`) or drops (undefined) the refused text at `path`, with the errors now shown. */
  const keepDraft = (
    path: string | undefined,
    text: string | undefined,
    shown: readonly FieldError[],
  ) => {
    const now = ui.getState().fieldDrafts[draftKey]
    const values = { ...now?.values }
    if (path !== undefined && text === undefined) delete values[path]
    else if (path !== undefined && text !== undefined) values[path] = text
    ui.getState().setFieldDrafts(
      draftKey,
      Object.keys(values).length === 0 ? null : { values, errors: shown },
    )
  }
  // a kept text the stored value has caught up with (undo, an agent edit) is no longer a draft
  const drafts = Object.fromEntries(
    Object.entries(saved?.values ?? {}).filter(
      ([path, text]) => quantityAt(op, path)?.source !== text,
    ),
  )
  const opWarnings = warnings.warnings.filter((w) => w.operation === op.id)
  // a facing's depth down to the reference model (DF4), offered as the Depth field's recommended value
  const references = useDesignReferences(part)
  const facingDepth =
    op.kind === 'facing' ? facingDepthSuggestion(part, references, op.on) : undefined
  const facingReference =
    facingDepth === undefined ? undefined : part.doc.references[facingDepth.referenceId]?.name

  const send = async (
    args: Record<string, unknown>,
    path: string | undefined,
    gesture?: string,
    draft?: string,
  ) => {
    const r = await call(
      `design.${op.kind}.update`,
      { partId: part.dto.id, operationId: op.id, ...args },
      gesture === undefined ? undefined : { gesture },
    )
    const placed = r.ok ? undefined : placeErrors(r.error, path)
    setErrors(placed?.errors ?? [])
    setSummary(placed?.summary)
    // DF120: a radius too large for the rectangle applied as Round; say so, with Undo
    const note = adjustedNote(r)
    if (note !== undefined) ui.getState().setRemovedToast(note, { edit: true })
    // DF117: a typed value the command refused stays as "not applied"; an accepted one ends it
    if (path !== undefined && draft !== undefined && gesture === undefined)
      keepDraft(path, r.ok ? undefined : draft, placed?.errors ?? [])
    else if (saved !== undefined) keepDraft(undefined, undefined, placed?.errors ?? [])
  }
  // DF145: a facing's shape region takes the pocket's shape actions, its commands as `region`
  const regionShape =
    op.kind === 'facing' && op.region !== undefined && 'shape' in op.region
      ? op.region.shape
      : undefined
  const opShape = placesShape(op) ? op.shape : regionShape
  const shaped = (args: { shape?: Record<string, unknown>; anchor?: unknown }) =>
    regionShape === undefined
      ? args
      : {
          region: {
            shape: args.shape ?? shapeArgs(regionShape),
            ...(args.anchor !== undefined ? { anchor: args.anchor } : {}),
          },
        }
  // the Shape Editor window on the shape (DF94)
  const openShape = (shapeId: string) => openShapeIn(part.dto.id, shapeId)
  const failed = (r: { ok: boolean; error?: AppErrorData }) => {
    if (r.ok || r.error === undefined) return false
    const placed = placeErrors(r.error, 'shape')
    setErrors(placed.errors)
    setSummary(placed.summary)
    return true
  }
  // the picker's "Import drawing…" (DF49): the first imported shape is used here, in the import's
  // gesture (one undo step); a profile cutting Outside or Inside switches to On for an open path
  const importAdds = useRef(false)
  const svg = useSvgImport(part, {
    // a mark draws the whole drawing: its closed areas as one shape, its open paths beside it
    // (design-mark.md § Several shapes)
    ...(op.kind === 'mark' ? { split: 'file' as const } : {}),
    onImported: async (shapeIds, gesture) => {
      const shapeId = shapeIds[0]
      if (shapeId === undefined || opShape === undefined) return undefined
      const got = await bridge.call('design.shape.get', { partId: part.dto.id, shapeId })
      const shape = got.ok ? (got.value as { shape: ShapeDTO }).shape : undefined
      const name = shape?.name ?? shapeId
      const on = op.kind === 'profile' && op.side !== 'on' && isOpenNamed(shape)
      const before =
        importAdds.current && op.kind === 'mark' && op.shape.kind === 'named'
          ? namedIds(op.shape)
          : []
      const taken = shapeIds.slice(0, op.kind === 'mark' ? MARK_SHAPES_MAX - before.length : 1)
      const choice = shapeChoiceArgs(opShape, `named:${shapeId}`, undefined, part.units)
      const drawn =
        before.length > 0
          ? shapesArgs(opShape, [...before, ...taken])
          : { ...choice, ...(taken.length > 1 ? { moreShapeIds: taken.slice(1) } : {}) }
      const r = await call(
        `design.${op.kind}.update`,
        {
          partId: part.dto.id,
          operationId: op.id,
          ...shaped({ shape: drawn }),
          ...(on ? { side: 'on' } : {}),
        },
        { gesture },
      )
      if (failed(r)) return t.picker.importNotUsed(op.name, name)
      setErrors([])
      setSummary(undefined)
      const used =
        op.kind === 'mark'
          ? t.picker.importDrawn(
              op.name,
              name,
              before.length + taken.length,
              shapeIds.length - taken.length,
            )
          : t.picker.importUsed(op.name, name)
      return on ? `${used} ${t.picker.sideSetOn}` : used
    },
  })
  // the shape picker's actions (task U2, ui.md#shape-in-the-operation-inspector)
  const shapeActions: ShapeActions | undefined =
    opShape !== undefined
      ? {
          newShape: (add) =>
            void (async () => {
              // two commands, one compound gesture, one undo step (U4): the shape, then its use here
              const gesture = { gesture: newGestureId() }
              const added = await call(
                'design.shape.add',
                { partId: part.dto.id, items: [newItemArgs('rectangle', part.units)] },
                gesture,
              )
              if (failed(added) || !added.ok) return
              const shapeId = (added.value as { shapeId: string }).shapeId
              const center = shapeArgs(opShape)['center']
              const used = await call(
                `design.${op.kind}.update`,
                {
                  partId: part.dto.id,
                  operationId: op.id,
                  ...shaped({
                    shape:
                      add === true && opShape.kind === 'named'
                        ? shapesArgs(opShape, [...namedIds(opShape), shapeId])
                        : { kind: 'named', shapeId, center },
                  }),
                },
                gesture,
              )
              failed(used)
              openShape(shapeId)
            })(),
          importSvg: (add) => {
            importAdds.current = add === true
            svg.start()
          },
          editShape: openShape,
          convert: () =>
            void (async () => {
              const r = await call('design.shape.convert', {
                partId: part.dto.id,
                operationId: op.id,
              })
              if (failed(r) || !r.ok) return
              const id = (r.value as { shapeId: string }).shapeId
              const got = await bridge.call('design.shape.get', {
                partId: part.dto.id,
                shapeId: id,
              })
              ui.getState().setRemovedToast(
                got.ok
                  ? t.picker.converted((got.value as { shape: { name: string } }).shape.name)
                  : t.picker.convertedUnnamed,
              )
            })(),
          updateItems: (shapeId, fixes) =>
            void (async () => {
              for (const f of fixes) {
                const r = await call('design.shape.item.update', {
                  partId: part.dto.id,
                  shapeId,
                  index: f.index,
                  ...f.fields,
                })
                if (r.ok) continue
                // the item's issues name fields of the shape (`fillets.0.radius`), which this
                // inspector does not show: a fillet that does not fit says so at the picker (X2)
                const tooLarge = r.error.issues.some((i) => i.rule === 'filletTooLarge')
                setErrors(tooLarge ? [{ path: 'shape', text: t.picker.roundTooLarge }] : [])
                setSummary(tooLarge ? undefined : r.error)
                return
              }
              setErrors([])
              setSummary(undefined)
            })(),
          // X2-2: re-anchor to min/min (no move), then the position; one gesture, one undo step
          placeAsDrawn: (center) =>
            void (async () => {
              const gesture = { gesture: newGestureId() }
              const args = { partId: part.dto.id, operationId: op.id }
              const a = opShape.anchor
              if (a?.u !== 'min' || a.v !== 'min') {
                const r = await call(
                  `design.${op.kind}.update`,
                  { ...args, ...shaped({ anchor: { u: 'min', v: 'min' } }) },
                  gesture,
                )
                if (failed(r)) return
              }
              const at = center.map((c) => `${c} mm`)
              const r = await call(
                `design.${op.kind}.update`,
                { ...args, ...shaped({ shape: { ...shapeArgs(opShape), center: at } }) },
                gesture,
              )
              if (failed(r)) return
              setErrors([])
              setSummary(undefined)
            })(),
          pickOnLine: (shape) =>
            void (async () => {
              const r = await call(`design.${op.kind}.update`, {
                partId: part.dto.id,
                operationId: op.id,
                ...shaped({ shape }),
                side: 'on',
              })
              if (failed(r)) return
              setErrors([])
              setSummary(undefined)
              ui.getState().setRemovedToast(t.picker.sideSetOnShort)
            })(),
        }
      : undefined
  // a Line's Path picker (DF147 SL1): the new shape is path `index`'s, one undo step
  const lineShapeActions: LineShapeActions | undefined =
    op.kind === 'line'
      ? {
          newShape: (index) =>
            void (async () => {
              const gesture = { gesture: newGestureId() }
              const added = await call(
                'design.shape.add',
                { partId: part.dto.id, items: [newLineShapeItem(part.units)] },
                gesture,
              )
              if (failed(added) || !added.ok) return
              const shapeId = (added.value as { shapeId: string }).shapeId
              const paths = linePathArgs(op)
              paths[index] = { shapeId, center: paths[index]?.['center'] ?? ['0', '0'] }
              const used = await call(
                'design.line.update',
                { partId: part.dto.id, operationId: op.id, paths },
                gesture,
              )
              failed(used)
              openShape(shapeId)
            })(),
          editShape: openShape,
          // DF147 SL2: Straight / Arc → Shape keeps the line as a named shape
          convert: () =>
            void (async () => {
              const r = await call('design.shape.convert', {
                partId: part.dto.id,
                operationId: op.id,
              })
              if (failed(r) || !r.ok) return
              const id = (r.value as { shapeId: string }).shapeId
              const got = await bridge.call('design.shape.get', {
                partId: part.dto.id,
                shapeId: id,
              })
              ui.getState().setRemovedToast(
                got.ok
                  ? t.picker.converted((got.value as { shape: { name: string } }).shape.name)
                  : t.picker.convertedUnnamed,
              )
            })(),
        }
      : undefined
  const ctx: OperationFieldsContext = {
    part,
    op,
    units: part.units,
    warnings: opWarnings,
    construction: warnings.construction,
    errors,
    readOnly: false,
    pickable: true,
    send: (args, path, gesture, draft) => void send(args, path, gesture, draft),
    drafts,
    revertDraft: (path) => {
      keepDraft(path, undefined, [])
      setErrors([])
      setSummary(undefined)
    },
    cancelGesture,
    shapeActions,
    lineShapeActions,
    ...(facingDepth !== undefined
      ? {
          recommended: {
            depth: {
              source: facingDepth.source,
              text: t.facingToReference(facingDepth.source, facingReference ?? t.referenceModel),
            },
          },
        }
      : {}),
  }
  const fixIn = useFixIn(part)
  const unplaced = opWarnings.filter((w) => warningPath(w, op) === undefined)

  return (
    <div className={styles['inspector']}>
      <PanelHeader
        title={op.name}
        itemId={op.id}
        actions={<ShowInPlan part={part} id={op.id} />}
        // DF234 LZ7: the laser draws a mark (design-mark.md § UI)
        {...(op.kind === 'mark'
          ? { meta: <StatusChip tone="laser">{t.mark.laser}</StatusChip> }
          : {})}
      />
      <div className={styles['fields']}>
        {summary ? (
          <ErrorMessage
            error={summary}
            title={designMessages.inspector.commandFailed}
            message={refusalText(summary, part.dto)}
          />
        ) : null}
        <NameField label={t.name} name={op.name} onCommit={(name) => void send({ name }, 'name')} />
        {/* DF135 C3: the same mark as the row menu's (cut-state.md#implementation-c3) */}
        <CutField part={part} id={op.id} />
        {/* edge chamfers E3: the chamfers breaking this operation's edge, each selects it */}
        <ChamferedByLine part={part} op={op} />
        <OperationFields
          ctx={ctx}
          {...(op.kind === 'mark' || op.kind === 'surfaceFinish'
            ? {}
            : { tool: <ToolField part={part} op={op} warnings={opWarnings} /> })}
        />
        {unplaced.length > 0 ? (
          <WarningList
            labels={warningLabels}
            items={unplaced.map((w) => warningView(w, part, undefined, undefined, fixIn))}
          />
        ) : null}
      </div>
      {svg.dialog}
    </div>
  )
}

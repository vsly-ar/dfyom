// Setup inspector (v0.2 task F6): a setup selected in the setup panel – its name, the face up to
// the spindle (direction icon and word), the work zero G54 (its corner, offset or point), how far the tool
// reaches past the stock (DF59), the rotation about the spindle axis (0/90/180/270°), the safe
// heights (clearance with the clamp note, or the item it follows since workholding.md; retract;
// moved here from the navigator), the links between operations and, without workholding items,
// the clamp height (DF64), the Z headroom estimate (DF68), the setup's time with its time and
// length by move class (DF225 U2, `ClassBreakdown`), the tool changes (DF66, `ToolChanges`:
// the tool runs, reorderable), the workholding (`Workholding`, workholding.md) and the machine
// checks of this setup. Each change is one `plan.setup.update`. DF78: the work zero and the
// alignment points (`AlignmentFields`). DF198 SP4: On the machine (`Placement`) below the work zero,
// and a placement finding's `fixAt` as "Move the stock to X …" in Findings. DF198 BH3: with a bed
// hole pattern, Placement's steppers, match readout and pick panel, and a whole-pitch fix
// ("Move the stock one hole left: X 2.8 mm") next to the exact one.
// Read-only (with the plan's reason in the navigator) outside draft and settled design.
// Doc: docs/conventions/ui.md#design-and-plan-controls-v02, docs/modes/plan-v0.2.md#setups-from-face-directions,
// docs/modes/safe-links.md#agent-api-and-settings, docs/modes/alignment.md#plan-ui,
// docs/modes/stock-placement.md#ui-sketch
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fieldContext } from '../../../../core/design/operation'
import { DIRECTION_LABEL } from '../../../../core/geometry/face'
import type { PlanWarning } from '../../../../core/plan/checks'
import {
  SETUP_ROTATIONS,
  TILT_FIXTURES,
  type PlacementDTO,
  type PlanDTO,
  type SetupDTO,
  type SetupRotation,
} from '../../../../core/plan/plan.dto'
import { setupWorkholding } from '../../../../core/plan/workholding/setup'
import { laserOnly, zeroToolOf } from '../../../../core/plan/laser-marks'
import { setupXY } from '../../../../core/plan/aids'
import { machinePitch, setupReach } from '../../../../core/plan/placement'
import { None, type Option } from '../../../../shared/result'
import type { Machine } from '../../../../core/library/machine'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import { RETRACTIONS, type Retraction } from '../../../../core/toolpath/links'
import { Quantity } from '../../../../core/quantity/quantity'
import type { Overreach } from '../../../../core/toolpath/overreach'
import type { AppErrorData, Issue } from '../../../../shared/errors/app-error'
import {
  formatDuration,
  formatHeight,
  formatReach,
  planMessages,
  sentence,
  zHeadroomNote,
} from '../../messages/plan'
import { planTip, type PlanTopic } from '../../messages/plan-help'
import { useCancelGesture } from '../../shell/hooks'
import { useRegion2d } from '../../shell/ShellContext'
import {
  Button,
  ErrorMessage,
  Field,
  FieldIcon,
  Info,
  PanelHeader,
  QuantityInput,
  SegmentedControl,
  Select,
  WarningList,
  type FieldMessage,
  InspectorGroup,
  Tooltip,
} from '../../ui'
import { defaultUnit, quantityOf } from '../design/model'
import { DirectionIcon } from './DirectionIcon'
import {
  allows,
  directionOfSetup,
  loadedPlanOf,
  planStockSize,
  setupOverreach,
  setupZeroWords,
  type ToolpathEntry,
} from './model'
import { StickoutField } from './StickoutField'
import { AlignmentFields } from './AlignmentFields'
import { useStockCorner } from '../run/useStockCorner'
import { Placement } from './Placement'
import { TurnPicture } from './TurnPicture'
import { turnFromPrevious } from '../../../../core/plan/setup-header'
import { setupTurnMessages } from '../../messages/setup-turn'
import { placementBed } from './bed-pick'
import { usePlanCommand, usePlanState, usePlanStore, type BedPickMemory } from './plan-store'
import { revealPlanField } from './field-slot'
import styles from './Plan.module.css'
import { NameField } from '../design/NameField'
import { angleText, hingeLabel, planeAngle } from '../design/plane-view'
import { planWarningLabels, planWarningView } from './plan-warnings'
import { findingFix } from './finding-fixes'
import { useFindingFixes } from './useFindingFixes'
import { usePlanDismissal } from './usePlanDismissal'
import { Tiling } from './Tiling'
import { ClassBreakdown } from './ClassBreakdown'
import { setupTotals, ToolChanges } from './ToolChanges'
import { PassOrder } from './PassOrder'
import { usePlanSelection } from './usePlan'
import { Workholding } from './Workholding'
import { PlanNote } from '../../notes/Note'

const m = planMessages.setup
/** DF831: the Z0 choice "Laser leg", the default (no `zeroTool` stored). */
const ZERO_DEFAULT = '__leg'
const NO_SOURCES: readonly never[] = []
const wm = planMessages.workholding

/** A length in mm as a quantity in the document's units ("14 mm", "0.551 in"). */
function lengthQuantity(mm: number, units: UnitSystem): Quantity | undefined {
  const q = Quantity.parse(formatHeight(mm, units), fieldContext('length', units))
  return q.isOk() ? q.unwrap() : undefined
}

export function SetupInspector({
  doc,
  plan,
  setup,
  warnings,
  toolpaths = {},
}: {
  doc: ProjectDoc
  plan: PlanDTO
  setup: SetupDTO
  warnings: readonly PlanWarning[]
  toolpaths?: Readonly<Record<string, ToolpathEntry>>
}): React.JSX.Element {
  const call = usePlanCommand()
  const [, select] = usePlanSelection()
  const cancelGesture = useCancelGesture()
  const [errors, setErrors] = useState<readonly Issue[]>([])
  const [failed, setFailed] = useState<AppErrorData | undefined>(undefined)
  const units = doc.unitSystem
  const readOnly = !allows(plan, 'plan.setup.update')
  const index = plan.setups.findIndex((s) => s.id === setup.id)
  const direction = directionOfSetup(setup)
  const face = DIRECTION_LABEL[direction]
  const stock = planStockSize(doc, plan)
  const turned = stock === undefined ? undefined : turnFromPrevious(plan.setups, setup.id, stock)
  // SM-10e: a tilted setup's plane (the plan's design copy)
  const tiltPlane =
    setup.plane === undefined
      ? undefined
      : plan.design.part.planes?.find((p) => p.id === setup.plane)
  // per-setup machine checks carry the setup (plan-v0.2.md#implementation-task-e1)
  const mine = warnings.filter((w) => w.params['setupId'] === setup.id)
  // DF893 PR2: this setup's dismissed findings, behind the disclosure "n dismissed"
  const dismissal = usePlanDismissal(plan, (w) => w.params['setupId'] === setup.id, units)
  const headroom = zHeadroomText(plan, mine, warnings)
  const reach = reachText(setupOverreach(plan, setup, toolpaths), units)
  const info = usePlanState((s) => s.data?.alignment.find((a) => a.setupId === setup.id))
  const sources = usePlanState(
    (s) => s.data?.alignmentSources.find((a) => a.setupId === setup.id)?.sources,
  )
  // workholding.md#links-and-safe-heights: the clearance follows the items unless the user set it
  const planLoaded = loadedPlanOf(doc, plan)
  const holding = planLoaded === undefined ? undefined : setupWorkholding(setup, planLoaded)
  const from = holding?.items.find((i) => i.id === holding.clearanceFrom)
  const clearance =
    holding !== undefined && from !== undefined
      ? lengthQuantity(holding.clearance, units)
      : quantityOf(setup.clearanceHeight)
  // DF228: the clearance's note is its field's (i), not a box under it
  const clampNote: string | undefined =
    clearance === undefined
      ? undefined
      : from !== undefined
        ? wm.clearanceFromHint(from.name, formatHeight(holding!.margin, units))
        : (holding?.items.length ?? 0) > 0
          ? undefined
          : m.clampNoteHint(formatHeight(clearance.canonical, units))
  // a clearance the user set while items exist can go back to following them
  const canFollow =
    !readOnly && holding !== undefined && holding.clearanceSet && holding.items.length > 0
  const clampHeight = setup.clampHeight === undefined ? undefined : quantityOf(setup.clampHeight)
  const retraction: Retraction = setup.retraction ?? 'minimum'
  // DF90: items supersede the clamp height (workholding.md#links-and-safe-heights); DF228: the
  // field's (i)
  const clampHeightNote =
    (holding?.items.length ?? 0) > 0
      ? m.clampHeightNoteItemsHint
      : clampHeight === undefined
        ? m.clampHeightNoteUnknownHint
        : m.clampHeightNoteHint
  const port = useRegion2d()
  const links = usePlanState((s) => s.data?.links.find((l) => l.setupId === setup.id)?.links)
  // DF198 SP4: the stock on the machine (docs/modes/stock-placement.md#ui-sketch)
  const machine: Option<Machine> = loadedPlanOf(doc, plan)?.machine ?? None
  const reachOnStock = setupReach(machine, setup)
  const ranRun = useStockCorner()
  const runCorner =
    ranRun !== undefined && ranRun.plan.id === plan.id && ranRun.setup.id === setup.id
      ? ranRun.corner
      : undefined
  const tileCopy = (setup.tile?.index ?? 0) > 0
  const applyFix = useFindingFixes(plan)
  // DF198 BH3: the bed hole pattern for the pick (the stock's holes: an earlier setup's)
  const bed = useMemo(
    () =>
      placementBed(
        machine,
        (sources ?? NO_SOURCES)
          .filter((src) => src.kind === 'hole')
          .map((src) => ({ name: src.name, at: src.at })),
      ),
    [machine, sources],
  )
  // DF832: a machine with a laser beside its spindle (docs/modes/module-clearance.md)
  const hasLaser = machine.mapOr(false, (x) => x.laser.isSome())
  // DF831: a setup that mills nothing has no module to check; its Z0 is the laser leg's, or a
  // tool's put in only for it
  const drawnOnly = hasLaser && laserOnly(setup)
  const moduleState = setup.moduleOff === true ? 'off' : 'mounted'
  const zero =
    drawnOnly && planLoaded !== undefined ? zeroToolOf(planLoaded, setup, port) : undefined
  const bedMemory = usePlanState((s) => s.bedPicks[setup.id])
  const planStore = usePlanStore()
  const previewPlacement = useCallback(
    (placement: PlacementDTO | undefined, pick?: BedPickMemory) =>
      planStore
        .getState()
        .previewPlacement(
          placement === undefined ? undefined : { setupId: setup.id, placement, pick },
        ),
    [planStore, setup.id],
  )
  // DF225 U2: the setup's time and its classes, the sum of its tool runs' (plan_get's setup time)
  const totals = setupTotals(plan, setup, toolpaths, links)
  const linksText: Fact =
    links === undefined || links === null
      ? { value: m.notGenerated, hint: m.linksUnknownHint, topic: 'links' }
      : retraction === 'full'
        ? { value: m.linksFull, hint: m.linksFullHint, topic: 'links' }
        : {
            value: m.linksValue(
              links.low,
              links.count,
              links.savedSeconds === null || links.savedSeconds <= 0
                ? undefined
                : formatDuration(links.savedSeconds),
            ),
            hint: links.count === 0 ? m.linksNoneHint : m.retractionHint.minimum,
            topic: 'links',
          }

  // DF1638: a finding leads to a group of the setup (its tiles)
  const rootRef = useRef<HTMLDivElement>(null)
  const fieldRequest = usePlanState((s) => s.fieldRequest)
  useEffect(() => {
    if (fieldRequest?.planOperationId !== setup.id) return
    if (revealPlanField(rootRef.current, fieldRequest.field)) planStore.getState().fieldShown()
  }, [fieldRequest, setup.id, planStore, warnings])

  const update = async (args: object, gesture?: string) => {
    const r = await call(
      'plan.setup.update',
      { planId: plan.id, setupId: setup.id, ...args },
      gesture === undefined ? undefined : { gesture },
    )
    setErrors(r.ok ? [] : r.error.issues)
    setFailed(r.ok || r.error.issues.length > 0 ? undefined : r.error)
  }
  const messages = (key: string, sub?: string): FieldMessage[] =>
    errors
      .filter((i) => i.path[0] === key && (sub === undefined || i.path[1] === sub))
      .map((i, n) => ({ id: `${key}-${n}`, severity: 'error', text: sentence(i.message) }))

  return (
    <div className={styles['inspector']} ref={rootRef}>
      <PanelHeader title={m.inspector} meta={m.position(index + 1, plan.setups.length)} />
      <div className={styles['fields']}>
        {/* S5 (inspector-layout.md § Per-inspector target layout): Setup, Work zero, Links and
            heights (closed), Alignment points, Alignment aids (closed), Tools (DF893 PR5: was Tool changes) */}
        <InspectorGroup title={m.setupGroup}>
          <NameField
            label={m.name}
            name={setup.name}
            readOnly={readOnly}
            onCommit={(name) => void update({ name })}
          />
          <PlanNote plan={plan} id={setup.id} name={setup.name} />
          {failed ? (
            <ErrorMessage error={failed} title={planMessages.inspector.commandFailed} />
          ) : null}
          {/* DF228: label: value rows, the sentences behind their (i); DF898: in the property
              grid's columns (label | value), the up face's drawing as its label's illustration */}
          <dl className={styles['setupFacts']}>
            <FactRow
              label={m.direction}
              illustration={<DirectionIcon direction={direction} className={styles['dirIcon']} />}
              fact={{
                value: m.directionValue(face),
                hint: m.directionHint(face),
                topic: 'upFace',
              }}
            />
            {/* DF1604: how the stock is turned from the setup before */}
            {turned === undefined ? null : (
              <>
                <FactRow
                  label={setupTurnMessages.label}
                  fact={{
                    value: setupTurnMessages.words(turned.turn),
                    hint: setupTurnMessages.hint(turned.from),
                    topic: 'turnStock',
                  }}
                />
                {turned.steps.length === 0 ? null : (
                  <dd className={styles['factWide']}>
                    <TurnPicture steps={turned.steps} turn={turned.turn} />
                  </dd>
                )}
              </>
            )}
            {stock !== undefined ? (
              <FactRow
                label={m.workOffset}
                fact={(() => {
                  const zero = setupZeroWords(setup, stock, info, (mm) => formatHeight(mm, units))
                  return {
                    value: m.workOffsetValue(m.rowZero(zero)),
                    hint: m.workOffsetHint(zero, face),
                    topic: 'workZero',
                  }
                })()}
              />
            ) : null}
            {tiltPlane !== undefined ? (
              <FactRow
                label={m.tilt}
                fact={{
                  value: m.tiltValue(
                    DIRECTION_LABEL[tiltPlane.face],
                    angleText(planeAngle(tiltPlane)),
                    hingeLabel(tiltPlane.face, tiltPlane.hinge),
                    tiltPlane.name,
                  ),
                  hint: m.tiltHint(tiltPlane.name),
                  topic: 'tilted',
                }}
              />
            ) : null}
            <FactRow label={m.reach} fact={reach} />
            <FactRow label={m.links} fact={linksText} />
            {headroom !== undefined ? <FactRow label={m.zHeadroom} fact={headroom} /> : null}
            <dt>{m.time}</dt>
            <dd>
              {totals === undefined ? (
                <FactValue
                  fact={{ value: m.notGenerated, hint: m.timeUnknownHint, topic: 'setupTime' }}
                  label={m.time}
                />
              ) : (
                m.timeValue(formatDuration(totals.seconds))
              )}
            </dd>
            {/* U9: the time by class under the whole row (label column included), so its three
                columns never overflow the value column */}
            {totals === undefined ? null : (
              <dd className={styles['factWide']}>
                <ClassBreakdown classes={totals.classes} units={units} layout="grid" />
              </dd>
            )}
          </dl>
          {setup.plane !== undefined ? (
            <>
              <div data-setup-field="fixture">
                <Field
                  label={m.fixture}
                  messages={messages('fixture')}
                  info={planTip('tilted', m.fixtureHint)}
                >
                  <Select
                    options={TILT_FIXTURES.map((f) => ({ value: f, label: m.fixtures[f] }))}
                    value={setup.fixture ?? 'wedge'}
                    disabled={readOnly}
                    onValueChange={(v) => {
                      if (v !== (setup.fixture ?? 'wedge')) void update({ fixture: v })
                    }}
                  />
                </Field>
              </div>
              <div data-setup-field="fixtureHeight">
                <QuantityInput
                  label={m.fixtureHeight}
                  stepKind="depth"
                  stepUncapped
                  kind="length"
                  defaultUnit={defaultUnit('length', units)}
                  value={
                    setup.fixtureHeight === undefined ? undefined : quantityOf(setup.fixtureHeight)
                  }
                  optional
                  placeholder={m.fixtureHeightPlaceholder}
                  readOnly={readOnly}
                  messages={messages('fixtureHeight')}
                  info={planTip('tilted', m.fixtureHeightHint)}
                  onCommit={(q, gesture) =>
                    void update({ fixtureHeight: q?.source ?? null }, gesture)
                  }
                  onCancelGesture={cancelGesture}
                />
              </div>
            </>
          ) : null}
          <QuantityInput
            label={m.clearanceHeight}
            stepKind="depth"
            stepUncapped
            kind="length"
            defaultUnit={defaultUnit('length', units)}
            value={clearance}
            illustration={<FieldIcon name="clearance" />}
            readOnly={readOnly}
            messages={messages('clearanceHeight')}
            info={planTip('links', clampNote ?? m.clearanceHint)}
            onCommit={(q, gesture) => void update({ clearanceHeight: q.source }, gesture)}
            onCancelGesture={cancelGesture}
          />
          {canFollow ? (
            <Tooltip content={wm.clearanceAuto} line={wm.clearanceAutoHint}>
              <Button
                size="sm"
                variant="ghost"
                className={styles['followButton']}
                onClick={() => void update({ clearanceHeight: 'auto' })}
              >
                {wm.clearanceAuto}
              </Button>
            </Tooltip>
          ) : null}
        </InspectorGroup>
        <AlignmentFields
          plan={plan}
          setup={setup}
          units={units}
          readOnly={readOnly}
          info={info}
          sources={sources ?? NO_SOURCES}
          warnings={mine}
          afterZero={
            <>
              <Placement
                setup={setup}
                units={units}
                readOnly={readOnly}
                hasMachine={machine.isSome()}
                reach={reachOnStock}
                stock={stock === undefined ? undefined : setupXY(setup, stock)}
                run={runCorner}
                messages={{ x: messages('placement', 'x'), y: messages('placement', 'y') }}
                bed={bed}
                memory={bedMemory}
                onPreview={previewPlacement}
                onRemember={(pick) => planStore.getState().rememberBedPick(setup.id, pick)}
                rotation={
                  // DF893 PR5: how the stock sits on the table, first in On the machine
                  <Field
                    label={m.rotation}
                    kind="toggle"
                    illustration={<FieldIcon name="rotation" />}
                    readOnly={readOnly}
                    info={planTip('rotation', m.rotationHint)}
                  >
                    <SegmentedControl<string>
                      label={m.rotation}
                      options={SETUP_ROTATIONS.map((r) => ({ value: String(r), label: `${r}°` }))}
                      value={String(setup.rotation ?? 0)}
                      disabled={readOnly}
                      onValueChange={(v) => {
                        const rotation = Number(v) as SetupRotation
                        if (rotation !== (setup.rotation ?? 0)) void update({ rotation })
                      }}
                    />
                  </Field>
                }
                onUpdate={(args) => void update(args)}
              />
              <InspectorGroup
                title={m.linksGroup}
                collapsible
                rememberKey="setup.links"
                summary={m.linksSummary(
                  quantityOf(setup.retractHeight)?.source,
                  retraction === 'full',
                  hasLaser && !drawnOnly && setup.moduleOff === true,
                )}
                severity={
                  errors.some((i) => i.path[0] === 'retractHeight' || i.path[0] === 'clampHeight')
                    ? 'error'
                    : undefined
                }
              >
                <QuantityInput
                  label={m.retractHeight}
                  stepKind="depth"
                  stepUncapped
                  kind="length"
                  defaultUnit={defaultUnit('length', units)}
                  value={quantityOf(setup.retractHeight)}
                  illustration={<FieldIcon name="retract" />}
                  info={m.tips.retractHeight}
                  readOnly={readOnly}
                  messages={messages('retractHeight')}
                  onCommit={(q, gesture) => void update({ retractHeight: q.source }, gesture)}
                  onCancelGesture={cancelGesture}
                />
                <Field
                  label={m.retraction}
                  kind="toggle"
                  illustration={<FieldIcon name="retract" />}
                  readOnly={readOnly}
                  // RL10: what the choice does is the field's (i)
                  info={planTip('links', m.retractionHint[retraction])}
                >
                  <SegmentedControl<Retraction>
                    label={m.retraction}
                    options={RETRACTIONS.map((r) => ({
                      value: r,
                      label: r === 'minimum' ? m.retractionMinimum : m.retractionFull,
                    }))}
                    value={retraction}
                    disabled={readOnly}
                    onValueChange={(v) => {
                      if (v !== retraction) void update({ retraction: v })
                    }}
                  />
                </Field>
                {/* workholding.md#links-and-safe-heights: items supersede the clamp height */}
                {(holding?.items.length ?? 0) > 0 ? null : (
                  <QuantityInput
                    label={m.clampHeight}
                    stepKind="depth"
                    stepUncapped
                    kind="length"
                    optional
                    placeholder={m.clampHeightPlaceholder}
                    defaultUnit={defaultUnit('length', units)}
                    value={clampHeight}
                    illustration={<FieldIcon name="clearance" />}
                    readOnly={readOnly}
                    messages={messages('clampHeight')}
                    info={planTip('links', clampHeightNote)}
                    onCommit={(q, gesture) =>
                      void update({ clampHeight: q?.source ?? null }, gesture)
                    }
                    onCancelGesture={cancelGesture}
                  />
                )}
                {drawnOnly ? (
                  <>
                    <Field
                      label={m.zeroTool}
                      illustration={<FieldIcon name="laserModule" />}
                      readOnly={readOnly}
                      messages={messages('zeroTool')}
                      info={planTip('zeroTool', m.zeroToolHint)}
                    >
                      <Select<string>
                        aria-label={m.zeroTool}
                        options={[
                          { value: ZERO_DEFAULT, label: m.zeroLeg },
                          ...plan.snapshots.flatMap((x) =>
                            x.kind === 'tool' ? [{ value: x.id, label: x.values.name }] : [],
                          ),
                        ]}
                        value={setup.zeroTool?.tool ?? ZERO_DEFAULT}
                        disabled={readOnly}
                        onValueChange={(v) =>
                          void update({ zeroTool: v === ZERO_DEFAULT ? null : v })
                        }
                      />
                    </Field>
                    {zero?.set !== true ? null : (
                      <StickoutField
                        plan={plan}
                        toolId={setup.zeroTool?.tool}
                        units={units}
                        readOnly={readOnly}
                        label={m.zeroStickout}
                        messages={messages('zeroStickout')}
                        onSet={(source, gesture) => void update({ zeroStickout: source }, gesture)}
                        onCancelGesture={cancelGesture}
                      />
                    )}
                  </>
                ) : hasLaser ? (
                  <Field
                    label={m.module}
                    kind="toggle"
                    illustration={<FieldIcon name="laserModule" />}
                    readOnly={readOnly}
                    info={planTip('laserModule', m.moduleHint[moduleState])}
                  >
                    <SegmentedControl<'mounted' | 'off'>
                      label={m.module}
                      options={[
                        { value: 'mounted', label: m.moduleMounted },
                        { value: 'off', label: m.moduleOff },
                      ]}
                      value={moduleState}
                      disabled={readOnly}
                      onValueChange={(v) => {
                        if (v !== moduleState) void update({ moduleOff: v === 'off' })
                      }}
                    />
                  </Field>
                ) : null}
              </InspectorGroup>
            </>
          }
        />
        <ToolChanges plan={plan} setup={setup} units={units} toolpaths={toolpaths} />
        <PassOrder plan={plan} setup={setup} />
        <Tiling
          setup={setup}
          units={units}
          readOnly={readOnly}
          warnings={plan.setups.length === 1 ? warnings : mine}
          pitch={machine.mapOr(undefined, (x) => ({
            x: machinePitch(x, 'x'),
            y: machinePitch(x, 'y'),
          }))}
          onUpdate={(args) => void update(args)}
        />
        {/* SM-10e: a tilted setup's fixture is its workholding (no items) */}
        {setup.plane === undefined ? (
          <Workholding doc={doc} plan={plan} setup={setup} warnings={mine} />
        ) : null}
        {mine.length > 0 || (dismissal?.items.length ?? 0) > 0 ? (
          <InspectorGroup title={m.findings}>
            <WarningList
              labels={planWarningLabels}
              dismissal={dismissal}
              items={mine.map((w, i) => {
                const view = planWarningView(w, plan, select, i, units)
                // DF228 RL10: the setup is the one shown: no setup subject
                const { subject, ...rest } = view
                const item = w.planOperationId === undefined ? rest : { ...rest, subject }
                // DF198 SP4: a placement finding's fixAt moves the stock (sets the field)
                const fixAt = w.params['fixAt']
                const axis = w.params['axis']
                // BH3: the nearest whole-pitch placement, next to the exact one
                const pitchAt = w.params['fixPitchAt']
                const holes = w.params['fixHoles']
                if (
                  w.code === 'plan.machine' &&
                  w.field?.startsWith('placement.') === true &&
                  typeof fixAt === 'number' &&
                  (axis === 'x' || axis === 'y') &&
                  !readOnly &&
                  !tileCopy
                )
                  return {
                    ...item,
                    fix: {
                      label: planMessages.placement.fix(
                        axis.toUpperCase(),
                        formatHeight(fixAt, units),
                      ),
                      onApply: () => void update({ placement: { [axis]: `${fixAt} mm` } }),
                    },
                    ...(typeof pitchAt === 'number' &&
                    typeof holes === 'number' &&
                    Math.abs(pitchAt - fixAt) > 0.005
                      ? {
                          moreFixes: [
                            {
                              label: planMessages.bedPick.pitchFix(
                                holes,
                                axis,
                                formatHeight(pitchAt, units),
                              ),
                              onApply: () =>
                                void update({ placement: { [axis]: `${pitchAt} mm` } }),
                            },
                          ],
                        }
                      : {}),
                  }
                // DF984: the setup's default pass order, with fewer tool changes
                if (w.code === 'plan.toolOrder' && !readOnly)
                  return {
                    ...item,
                    fix: {
                      label: planMessages.warnings.fixes.order,
                      onApply: () => void update({ passOrder: 'byTool' }),
                    },
                  }
                // DF1236: the heights an uneven raw top asks for
                const raise = w.code === 'plan.rawTop' ? findingFix(w, undefined, units) : undefined
                if (raise !== undefined && !readOnly)
                  return {
                    ...item,
                    fix: {
                      label: raise.label,
                      ...(raise.tip === undefined ? {} : { tip: raise.tip }),
                      onApply: () => applyFix?.(raise.edits),
                    },
                  }
                // DF832: the operator states that the module is off while this setup is milled
                if (w.rule === 'moduleUnchecked' && w.severity === 'warning' && !readOnly)
                  return {
                    ...item,
                    fix: { label: m.moduleOffFix, onApply: () => void update({ moduleOff: true }) },
                  }
                // DF78 markLast: "Move to end" moves the setup's last witness mark to the end
                const mark = w.params['planOperationId']
                return w.rule === 'markLast' && typeof mark === 'string' && !readOnly
                  ? {
                      ...item,
                      fix: {
                        label: m.markLastFix,
                        onApply: () =>
                          void call('plan.operation.move', {
                            planId: plan.id,
                            planOperationId: mark,
                            toIndex: setup.operations.length - 1,
                          }),
                      },
                    }
                  : item
              })}
              empty=""
            />
          </InspectorGroup>
        ) : null}
      </div>
    </div>
  )
}

/** DF228: an Overview value (a label) and the sentence behind its (i). */
interface Fact {
  readonly value: string
  readonly hint: string
  /** HL5: the article section its (i)'s More › opens. */
  readonly topic?: PlanTopic
}

function FactValue({ fact, label }: { fact: Fact; label: string }): React.JSX.Element {
  return (
    <span className={styles['factInfo']}>
      <span>{fact.value}</span>
      <Info label={planMessages.about(label)} align="start">
        {planTip(fact.topic ?? 'setups', fact.hint)}
      </Info>
    </span>
  )
}

function FactRow({
  label,
  fact,
  illustration,
}: {
  label: string
  fact: Fact
  illustration?: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      <dt>
        {illustration}
        <span>{label}</span>
      </dt>
      <dd>
        <FactValue fact={fact} label={label} />
      </dd>
    </>
  )
}

/**
 * DF68: the setup's Z headroom from its findings and the plan's `zHeadroomUnknown` note;
 * undefined without a machine copy (nothing is estimated).
 */
function zHeadroomText(
  plan: PlanDTO,
  mine: readonly PlanWarning[],
  all: readonly PlanWarning[],
): Fact | undefined {
  if (plan.machine === undefined) return undefined
  const short = mine.some((w) => w.rule === 'zHeadroom' || w.rule === 'zReach')
  const note = zHeadroomNote(all)
  if (note === undefined)
    return short
      ? { value: m.zHeadroomShort, hint: m.zHeadroomShortHint, topic: 'zHeadroom' }
      : { value: m.zHeadroomOk, hint: m.zHeadroomOkHint, topic: 'zHeadroom' }
  return note.partly
    ? {
        value: m.zHeadroomPartly(short),
        hint: m.zHeadroomPartlyHint(note.missing, short),
        topic: 'zHeadroom',
      }
    : { value: m.zHeadroomUnknown, hint: m.zHeadroomUnknownHint(note.missing), topic: 'zHeadroom' }
}

/** The setup's reach past the stock (DF59), or why it is not known yet. */
function reachText(reach: Overreach | undefined, units: UnitSystem): Fact {
  if (reach === undefined)
    return { value: m.notGenerated, hint: m.reachUnknownHint, topic: 'pastStock' }
  const sides = (
    [
      ['left', reach.xMin],
      ['right', reach.xMax],
      ['front', reach.yMin],
      ['back', reach.yMax],
    ] as const
  )
    .filter(([, v]) => v > 0)
    .map(([side, v]) => m.reachSide(side, formatReach(v, units)))
  return sides.length === 0
    ? { value: m.reachNone, hint: m.reachNoneHint, topic: 'pastStock' }
    : { value: m.reachValue(sides), hint: m.reachValueHint, topic: 'pastStock' }
}

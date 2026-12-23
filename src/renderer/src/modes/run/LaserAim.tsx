// The Laser tab's aiming (DF1230 LS2): where the beam is in work coordinates, **Over the point:
// Spindle | Beam** with the workholding guard's finding asked first, **Zero at beam** with its
// chips and the undo, and the pre-flight's row on a zero that was set with the beam. The offset is
// the connection's (`status.laser`), as the runs use it.
// Doc: docs/modes/run-laser.md#over-the-point, #zero-at-beam
import { useId, useState } from 'react'
import type { ProjectDoc } from '../../../../core/project/document'
import { millsNothing } from '../../../../core/plan/laser-marks'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { beamAt, firedHere, type LaserSide, type XY } from '../../../../core/run/laser-aim'
import type { RunStatus } from '../../../../core/run/service'
import { lengthSource } from '../../messages/dfm'
import { runMessages, runTip } from '../../messages/run'
import {
  Button,
  ConfirmDialog,
  Icon,
  Info,
  LabelInfo,
  SegmentedControl,
  StatusChip,
  Tooltip,
} from '../../ui'
import { useJogControls, useMachineJog } from './JogPad'
import { formatLength, runGates, withMinus } from './machine-state'
import { findingText, mayGo, MoveGuardFinding, useGoAnyway, useMoveGuard } from './MoveGuardFinding'
import { setupClearance } from './plan-info'
import { guardActive, moveGuard, wcoOf } from './run-guard'
import {
  beamOverPoint,
  beamZeroNow,
  NO_PLAN,
  planLaserMove,
  useRun,
  useRunStore,
  useRunUnits,
  type LaserMoveHow,
} from './run-store'
import styles from './Run.module.css'

const m = runMessages.laserTab

/** The offset the machine works with: the connection's, else the chosen library machine's. */
export const beamOffset = (status: RunStatus, library: XY | undefined): XY | undefined =>
  status.laser === undefined ? library : status.laser.offset

/** Where the beam is: a row of the tab's values; only at a known position. */
export function BeamRow({
  offset,
  doc,
}: {
  offset: XY
  doc: ProjectDoc | undefined
}): React.JSX.Element {
  const units = useRunUnits(doc)
  const wpos = useRun((s) => s.status.wpos)
  const [x, y] = beamAt(wpos, offset).map((v) => withMinus(formatLength(v, units)))
  return (
    <>
      <dt>{m.beam}</dt>
      <dd data-laser-beam="">
        <span className={styles['mono']}>
          {runMessages.laserTest.offsetText(x!, y!, runMessages.dro.units[units])}
        </span>
      </dd>
    </>
  )
}

/** `gate`: why nothing moves now, with the id of its hidden sentence in the tab's chip. */
export function LaserAimRow({
  offset,
  doc,
  gate,
  gateId,
}: {
  offset: XY | undefined
  doc: ProjectDoc | undefined
  gate: string | null
  gateId: string
}): React.JSX.Element {
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const aim = useRun((s) => s.laserAim)
  const fired = useRun((s) => firedHere(s.laserFiredAt, s.status.mpos))
  const over = useRun(beamOverPoint)
  const zero = useRun(beamZeroNow)
  const moving = useRun((s) => s.pending.includes('run.laser.move'))
  const zeroing = useRun((s) => s.pending.includes('run.workZero.set'))
  const planId = useRun((s) => s.planId)
  const setupId = useRun((s) => s.setupId)
  const plan = planId === undefined || planId === NO_PLAN ? undefined : doc?.plans[planId]
  const feed = useJogControls(doc).feed
  const maxZ = useMachineJog(doc).maxZ
  const [asked, setAsked] = useState<LaserSide | undefined>(undefined)
  const whyId = useId()
  const blocked = gate !== null || moving || offset === undefined
  const how: LaserMoveHow | undefined =
    offset === undefined
      ? undefined
      : {
          offset,
          clearance: plan === undefined ? undefined : setupClearance(plan, setupId),
          feed: { xy: feed, z: maxZ === undefined ? feed : Math.min(feed, maxZ) },
        }
  const pick = (to: LaserSide) => {
    if (how === undefined) return
    const s = store.getState()
    const steps = planLaserMove(s, to, how).mapOr([], (x) => x?.steps ?? [])
    const { mpos } = s.status
    // the guard's finding first; a refusal of the travel is the store's to say
    const hit =
      s.pastOnceUntil === undefined &&
      steps.length > 0 &&
      guardActive(s.status, s.guardSetup, s.guardOff) &&
      moveGuard(
        s.status,
        s.guardSetup!,
        [mpos[0], mpos[1], mpos[2]],
        steps.map((x) => x.to),
      ) !== undefined
    if (hit) setAsked(to)
    else void s.moveLaser(to, how)
  }
  const why = offset === undefined ? m.why.notMeasuredHint : !over ? m.why.beamFirstHint : null
  const described = gate !== null ? gateId : why !== null ? whyId : undefined
  return (
    <div className={styles['laserAim']} data-laser-aim={aim.at}>
      <LabelInfo as="span" label={runMessages.about(m.over)} info={runTip('laserAim', m.overHint)}>
        {m.over}
      </LabelInfo>
      <SegmentedControl<LaserSide>
        label={m.over}
        size="sm"
        options={[
          { value: 'spindle', label: m.sides.spindle },
          { value: 'beam', label: m.sides.beam },
        ]}
        value={aim.at === 'between' ? undefined : aim.at}
        disabled={blocked}
        onValueChange={pick}
        {...(gate !== null
          ? { 'aria-describedby': gateId }
          : offset === undefined
            ? { 'aria-describedby': whyId }
            : {})}
      />
      {aim.at === 'between' && !moving ? (
        <LabelInfo
          as="span"
          label={runMessages.about(m.between)}
          info={runTip('laserAim', m.betweenHint)}
        >
          <StatusChip tone="warning">{m.between}</StatusChip>
        </LabelInfo>
      ) : null}
      {aim.at === 'beam' && !fired ? (
        <LabelInfo
          as="span"
          label={runMessages.about(runMessages.laser.notFired)}
          info={runTip('laserAim', m.notFiredHint)}
        >
          <StatusChip tone="warning">{runMessages.laser.notFired}</StatusChip>
        </LabelInfo>
      ) : null}
      <span className={styles['withChip']}>
        <Button
          disabled={blocked || !over || zeroing}
          {...(described === undefined ? {} : { 'aria-describedby': described })}
          onClick={() =>
            offset === undefined ? undefined : void store.getState().zeroAtBeam(offset)
          }
        >
          {m.zero}
        </Button>
        <Info label={runMessages.about(m.zero)} align="start" testId="laser-zero-info">
          {runTip('laserZero', m.zeroHint)}
        </Info>
      </span>
      {zero === undefined ? null : (
        <span className={styles['withChip']} data-beam-zero="">
          {offset !== undefined && sameOffset(zero.offset, offset) ? (
            <StatusChip tone="neutral">{m.zeroed}</StatusChip>
          ) : (
            <OffsetChanged />
          )}
          <UndoZeroButton
            doc={doc}
            disabled={runGates(status, { planChosen: true }).workZero !== null}
          />
        </span>
      )}
      <span id={whyId} hidden>
        {why}
      </span>
      {asked === undefined || how === undefined ? null : (
        <AimGuardDialog to={asked} how={how} doc={doc} onClose={() => setAsked(undefined)} />
      )}
    </div>
  )
}

/** The move comes too near an item: which step, with "Go anyway" (run-workholding.md). */
function AimGuardDialog({
  to,
  how,
  doc,
  onClose,
}: {
  to: LaserSide
  how: LaserMoveHow
  doc: ProjectDoc | undefined
  onClose: () => void
}): React.JSX.Element {
  const store = useRunStore()
  const units = useRunUnits(doc)
  const steps = planLaserMove(
    useRun((s) => s),
    to,
    how,
  ).mapOr([], (x) => x?.steps ?? [])
  const status = useRun((s) => s.status)
  const { mpos } = status
  const from = [mpos[0], mpos[1], mpos[2]] as const
  const points = steps.map((x) => x.to)
  const guard = useMoveGuard(from, points)
  const [anyway, setAnyway] = useGoAnyway(JSON.stringify([from, ...points]))
  const findingId = useId()
  const wco = wcoOf(status)
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={m.guardTitle[to]}
      description={m.guardDescription}
      confirmLabel={m.guardConfirm}
      confirmDisabled={!mayGo(guard, anyway)}
      extra={
        guard.finding === undefined ? undefined : (
          <MoveGuardFinding
            id={findingId}
            text={findingText(
              guard.finding,
              from,
              steps,
              (mm, axis) => formatLength(mm - wco[axis]!, units),
              (mm) => lengthSource(mm, units),
            )}
            guard={guard}
            anyway={anyway}
            onAnyway={setAnyway}
          />
        )
      }
      onConfirm={() => void store.getState().moveLaser(to, how, { anyway })}
    />
  )
}

const sameOffset = (a: XY, b: XY): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-3

function OffsetChanged(): React.JSX.Element {
  return (
    <LabelInfo
      as="span"
      label={runMessages.about(m.offsetChanged)}
      info={runTip('laserZero', m.offsetChangedHint)}
    >
      <StatusChip tone="warning">{m.offsetChanged}</StatusChip>
    </LabelInfo>
  )
}

/** "Undo zero change": G54 X/Y back to before the last X/Y zero of this window. */
export function UndoZeroButton({
  doc,
  disabled,
}: {
  doc: ProjectDoc | undefined
  disabled: boolean
}): React.JSX.Element | null {
  const store = useRunStore()
  const units = useRunUnits(doc)
  const undo = useRun((s) => s.zeroUndo)
  if (undo === undefined) return null
  return (
    <Tooltip
      content={runMessages.xyZero.undo}
      line={runMessages.controlTips.undoZero(
        formatLength(undo.before[0], units),
        formatLength(undo.before[1], units),
        runMessages.dro.units[units],
      )}
    >
      <Button
        variant="ghost"
        icon={<Icon name="undo" />}
        disabled={disabled}
        onClick={() => void store.getState().undoXyZero()}
      >
        {runMessages.xyZero.undo}
      </Button>
    </Tooltip>
  )
}

/**
 * A row of the pre-flight's and the setup change's facts while X0 Y0 is the beam's: **Zero at beam**
 * when the program may mill (a gCode file may), **Offset changed** when it may use the laser with
 * another offset than the zero was set with. A run is refused unless the plan's machine copy has the
 * connection's offset, so that one is compared.
 */
export function BeamZeroRow({
  plan,
  setupId,
  laser,
}: {
  /** Undefined: a gCode file. */
  plan: PlanDTO | undefined
  setupId: string | undefined
  /** The checked program has a laser part. */
  laser: boolean
}): React.JSX.Element | null {
  const zero = useRun(beamZeroNow)
  const offset = useRun((s) => s.status.laser?.offset)
  if (zero === undefined) return null
  const setup = plan?.setups.find((s) => s.id === setupId)
  const mills = setup === undefined || !millsNothing(setup)
  const changed = laser && (offset === undefined || !sameOffset(zero.offset, offset))
  if (!mills && !changed) return null
  return (
    <>
      <dt>
        <LabelInfo
          as="span"
          label={runMessages.about(m.zeroRow)}
          info={runTip(
            'laserZero',
            [mills ? m.zeroMillsHint : '', changed ? m.offsetChangedHint : ''].join(' ').trim(),
          )}
        >
          {m.zeroRow}
        </LabelInfo>
      </dt>
      <dd className={styles['preflightPlacement']} data-beam-zero-check="">
        {mills ? <StatusChip tone="warning">{m.zeroAtBeam}</StatusChip> : null}
        {changed ? <StatusChip tone="warning">{m.offsetChanged}</StatusChip> : null}
      </dd>
    </>
  )
}

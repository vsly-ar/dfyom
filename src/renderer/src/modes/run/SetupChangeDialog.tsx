// The setup-change prompt (v0.2 task E2): between two setups' runs, built like the tool-change
// dialog: the next setup's name and direction, a picture of the stock in its new orientation, the
// steps (turn and clamp the stock, set the work zero at the front-left corner of the new top or
// where the setup moved it, DF78 N7; start), the zero to set and the part corner it is (M7), jog
// and work-zero controls inside, "Start setup n" as the only primary action and the run dialogs'
// Stop. It never continues by itself; Minimize (DF989) puts it off to a small panel. A setup
// with alignment points aligns in the docked Run panel (AlignmentPanel, Q107 assumed): the prompt
// says so with "Align in the Run panel" and keeps "Start setup n" disabled until it is confirmed.
// DF1656: "Skip alignment" beside it confirms the step without a move, asked once; Start's reason
// leads to that section.
// DF206/DF207: laid out like the tool-change dialog (controls left, step cards right); the stock's
// state worded from the setup, not as a flip. DF208: the last card and the facts name the setup's
// first tool and the one in the spindle; when they differ (or either is unknown) Start runs the
// setup from tool change 1 (`toolChangeFirst`), else it says Start cuts at once.
// Doc: docs/modes/plan-v0.2.md#setup-change-in-run, docs/conventions/ui.md#run-mode-safety-ui,
// docs/modes/run.md#tool-and-setup-change-dialogs-df206,
// docs/modes/run-machine.md#run-status-and-the-zero-to-set-m7,
// docs/modes/run-workholding.md#implementation-rw6 (the guard's line until the new zero is set),
// docs/modes/run-simulation.md#implementation-sm6 (in a simulation: the stock turned, its zero),
// docs/modes/bed-hole-pattern.md#implementation-notes-bh5 (the bed bolts by hole)
// Hardening DF550 (UX audit 3 H5): the setup's own plan errors disable Start with their reason and
// are listed in the last card (its program can't be made: the run would fail at once).
// Doc: docs/modes/run.md#plan-checks-before-a-run-df292
// SO5: an optional "Check the zero" card before the start card: Scratch outline… (once X, Y and Z
// were zeroed since the prompt opened) closes the prompt and opens the scratch dialog, whose Back
// returns here; after a scratch the start card notes "Scratched 14:02". Never a gate of Start.
// Doc: docs/plans/proposal-scratch-outline.md#setup-change-dialog
// Hardening DF633 (UX audit 2026-12-12 H4): the card's chip names the cause ("Last setup's zero")
// and, in a simulation, Zero at stock corner stays enabled until X, Y and Z were zeroed here (the
// last setup's G54 may lie on the turned stock's corner already); DF635: the jog pad's hint is its
// description only (labels, not sentences).
import { startZeroGate, startZeroOf } from './StartZero'
import { OvercutCheck, useOvercutAnswer } from './OvercutCheck'
import { isOvercut } from '../../../../core/plan/checks'
import { useEffect, useId, useMemo } from 'react'
import { DIRECTION_LABEL } from '../../../../core/geometry/face'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import type { SetupOrientation } from '../../../../core/toolpath/wcs'
import { sortHoleLabels } from '../../../../core/run/run-bed-bolts'
import { formatHeight, planMessages } from '../../messages/plan'
import { quantityOf } from '../design/model'
import { angleText, hingeLabel, planeAngle } from '../design/plane-view'
import { planPartName, planStockSize } from '../plan/model'
import { iso, TurnPicture } from '../plan/TurnPicture'
import { turnFromPrevious } from '../../../../core/plan/setup-header'
import { runMessages, runTip, topPlaceText, type SetupZero } from '../../messages/run'
import { stickoutMessages, stickoutValue } from '../../messages/stickout'
import { scratchDepth } from '../../../../core/run/scratch-outline'
import { setupChangeWords } from './setup-change'
import { Icon, Button, Checkbox, Dialog, focusMinimized, Info, LabelInfo } from '../../ui'
import { MinimizedWait, minimizeTo } from './MinimizedWait'
import { BeamZeroRow } from './LaserAim'
import { LaserSafetyList, ModuleOffRow, useLaserSafety } from './LaserHead'
import { GoToButton } from './GoToButton'
import { JogPad, useJogControls } from './JogPad'
import {
  planOnBar,
  activeJob,
  formatLength,
  hhmm,
  runGates,
  shortReason,
  spotText,
  topPlace,
} from './machine-state'
import { useRunPlan } from './run-plan'
import {
  cutPassMarks,
  planRunInfo,
  setupChangeTools,
  setupInstructions,
  setupPlacement,
  type PartRectOnStock,
  type PosedStock,
} from './plan-info'
import { ChangeLayout, StepCards, type StepCardView } from './ChangeLayout'
import { ReasonChip, useReasons } from './ReasonChip'
import { pieceAskOf, useRun, useRunStore } from './run-store'
import { MarkedCutCheck, useMarkedCut } from './CutMarks'
import { PieceChoice, pieceAskOfCheck, pieceGate } from './PieceChoice'
import { LaterTools, SoftLimitRefusal, SoftLimitResult } from './RunDialogs'
import { WorkZeroButtons } from './RunNavigator'
import { TouchOffFact } from './TouchOffFact'
import { ProbeZButton, usePlateThickness } from './ProbeZButton'
import { RunDialogFooter } from './RunStop'
import { pointerAt, stepOf } from './AlignmentStep'
import { AlignmentWait, useAligned } from './AlignmentWait'
import { limitsGate } from './LimitsNotice'
import { startRefusal } from './PreflightBlocker'
import { firstQuestion, startStatus } from './start-status'
import { Asked, StartLabel, StartStatusLine, useStartStatus } from './StartStatus'
import { useFirstTool, useRunWorkholding } from './useRunWorkholding'
import { SimSetupNote } from './SimSetupNote'
import {
  CutPassCheck,
  PlanErrorsList,
  setupErrors,
  StockChangedCheck,
  usePlanCheck,
} from './PlanChecks'
import { withToolName } from './ToolName'
import { WorkOffsetNotice } from './WorkOffsetNotice'
import styles from './Run.module.css'
import { maxOf, minOf } from '../../../../shared/long-arrays'

const m = runMessages.setupChange

/** SM-10e: a tilted setup's fixture, tilt and fixture height in words; undefined: an axis setup. */
export function tiltedFixtureText(
  plan: PlanDTO,
  setupId: string,
  units: UnitSystem,
): string | undefined {
  const setup = plan.setups.find((s) => s.id === setupId)
  const plane = plan.design.part.planes?.find((p) => p.id === setup?.plane)
  if (setup === undefined || plane === undefined) return undefined
  const height =
    setup.fixtureHeight === undefined ? undefined : quantityOf(setup.fixtureHeight)?.canonical
  return m.fixtureValue(
    planMessages.setup.fixtures[setup.fixture ?? 'wedge'],
    angleText(planeAngle(plane)),
    hingeLabel(plane.face, plane.hinge),
    height === undefined ? undefined : formatHeight(height, units),
  )
}

export function SetupChangeDialog({ doc }: { doc: ProjectDoc }): React.JSX.Element | null {
  const store = useRunStore()
  const setupId = useRun((s) => s.setupChange)
  const open = useRun((s) => s.setupChangeOpen)
  const going = useRun((s) => s.goTo !== undefined)
  const planId = useRun((s) => s.planId)
  const status = useRun((s) => s.status)
  const jog = useJogControls(doc)
  const pending = useRun((s) => s.pending)
  const ids = { jog: useId(), zero: useId(), start: useId(), why: useId() }
  const plate = usePlateThickness(doc)
  // SO5: the axes zeroed since the prompt opened, and a scratch done meanwhile
  const zeroSince = useRun((s) => s.zeroSinceChange)
  const scratched = useRun((s) => s.scratched)
  const gates = runGates(status, { planChosen: true, roundBar: planOnBar(doc, planId) })
  const zeroed = (['x', 'y', 'z'] as const).every((x) => zeroSince.includes(x))
  const scratchGate = gates.start ?? (zeroed ? null : m.scratch.info.why)
  const { reasons: scratchReasons, reasonId: scratchReasonId } = useReasons([scratchGate])
  // DF133 RW6: the new setup's items are outlined and jogs unchecked until its zero is set
  const wh = useRunWorkholding()
  const plan = useRunPlan(planId === undefined ? undefined : doc.plans[planId])
  // DF550: the setup's open plan errors (read while the prompt is open)
  const planCheck = usePlanCheck(plan?.id, open && setupId !== undefined)
  const allFindings = planCheck?.warnings
  // DF291: the export's header for the setup (faces, corner, zero, tilt) and a tilted pose
  const instructions = useMemo(
    () =>
      plan === undefined || setupId === undefined
        ? undefined
        : setupInstructions(plan, setupId, doc.unitSystem),
    [plan, setupId, doc.unitSystem],
  )
  // DF550: errors refuse the setup's program; while they are read Start stays as it is
  const errors =
    allFindings === undefined || plan === undefined || setupId === undefined
      ? []
      : setupErrors(allFindings, plan, setupId).filter((w) => !isOvercut(w))
  // DF78: a setup with alignment points starts once its step is confirmed (the server's gate)
  const { points, aligned } = useAligned(plan, setupId)
  const step = setupId === undefined ? undefined : stepOf(status.alignment, planId, setupId)
  // DF694: the setup counts on the ones before it: run.job.check says whether the piece matters
  const piece = useRun((s) => s.piece)
  const check = useRun((s) => s.preflightCheck)
  // DF1680: the host refuses it too
  const machineGate = gates.start ?? limitsGate(status)
  const canCheck =
    open &&
    setupId !== undefined &&
    plan !== undefined &&
    machineGate === null &&
    errors.length === 0 &&
    aligned
  // DF639: the placement too: an X/Y zero moves it a moment later, and the program with it
  const placement = plan?.setups.find((s) => s.id === setupId)?.placement
  const checkKey = `setup|${planId ?? ''}|${setupId ?? ''}|${status.workZero.join(',')}|${placement?.x ?? ''},${placement?.y ?? ''}|${piece ?? ''}|${plan === undefined ? 0 : cutPassMarks(plan)}`
  useEffect(() => {
    if (canCheck) void store.getState().checkRun(setupId, checkKey, { program: false })
  }, [canCheck, setupId, checkKey, store])
  const checked = canCheck && check.state !== 'idle' && check.key === checkKey ? check : undefined
  const safety = useLaserSafety(checked, open)
  // UXR2: as the pre-flight's
  const marked = useMarkedCut(plan, setupId, true)
  const zeroKept = useRun((s) => s.zeroKept)
  const overcut = useOvercutAnswer(checked, open)
  const firstTool = useFirstTool(doc, plan, setupId)
  // DF978: where the setup's first tool run touches off Z, as the plan knows it
  const touchOff = planCheck?.zRefs.find((r) => r.setupId === setupId)
  // DF208: the first tool against the one in the spindle (DF712: as main knows it)
  const tools =
    plan === undefined || setupId === undefined
      ? undefined
      : setupChangeTools(plan, setupId, status.toolInSpindle)
  // DF712: also where the check says the run waits at its first tool (the same one, set to another
  // stickout)
  const waitsForTool = checked?.state === 'done' && checked.waitsForTool !== undefined
  const toolChange = tools?.change === true || waitsForTool
  // UXR3: the last setup's zero never starts this one by itself. Z is touched off at tool change 1
  // when the run waits there (docs/modes/run.md#the-work-zero-at-a-setup-change-uxr3)
  const unset = (['x', 'y', 'z'] as const).filter(
    (x) => !zeroSince.includes(x) && !(x === 'z' && toolChange),
  )
  const setups = plan === undefined ? [] : planRunInfo(plan, setupId).setups
  const n = setups.findIndex((s) => s.id === setupId) + 1
  // DF1572: "Already right" does not hold for a zero the host refuses; the zero buttons are here
  const otherZero = toolChange ? undefined : startZeroOf(checked, status)
  const zeroGate =
    startZeroGate(otherZero) === null
      ? null
      : otherZero?.other?.level === undefined
        ? runMessages.why.zeroLevelUnknown
        : runMessages.why.zeroLevelOther(
            otherZero.other.surface ?? '',
            otherZero.other.neededSurface,
          )
  // refused with a sentence of its own below the cards, before the check says anything
  const told =
    machineGate ?? (errors.length > 0 ? m.planErrors(n, errors.length) : null) ?? zeroGate
  const lastZero = unset.length > 0 && !zeroKept ? m.lastZero.gate : null
  // the check's own refusal: with the zero to set anew it means nothing yet, but for what a new piece
  // refuses; nor its travel while only this window knows that the run waits at its first tool and
  // touches off there
  const refusing =
    told !== null ||
    checked === undefined ||
    (checked.state === 'failed' && pieceAskOf(checked.error) !== undefined) ||
    (lastZero !== null && !(checked.state === 'failed' && piece === 'new'))
      ? undefined
      : checked.state === 'failed' ||
          (checked.state === 'done' && checked.findings.length > 0 && (waitsForTool || !toolChange))
        ? checked
        : undefined
  const starting = pending.includes('run.job.start')
  const shown = useStartStatus(
    startStatus({
      starting,
      refusal:
        told === null
          ? startRefusal(
              refusing?.state === 'done' ? runMessages.preflight.softLimitsFix : null,
              refusing,
              doc.unitSystem,
            )
          : told === machineGate
            ? shortReason(told)
            : told === zeroGate
              ? shortReason(runMessages.preflight.zeroOther)
              : { label: runMessages.preflight.reason.planErrors, tone: 'danger' },
      question: firstQuestion([
        ['align', aligned ? null : m.align.pending],
        ['zero', lastZero],
        [pieceAskOfCheck(checked), pieceGate(checked)],
        ['marked', marked.gate],
        ['overcut', overcut.gate],
        ['laser', safety.gate],
      ]),
      passed: checked !== undefined && checked.state !== 'checking',
      checking: runMessages.preflight.checksProgram,
    }),
    open,
  )
  const canStart = shown.status.kind === 'ready'
  if (setupId === undefined || plan === undefined || tools === undefined) return null
  const a = store.getState()
  const info = planRunInfo(plan, setupId)
  const header = instructions?.header
  const up = header?.up ?? DIRECTION_LABEL[info.setup.direction]
  const placed = setupPlacement(plan, setupId, doc.unitSystem)
  // SM-10e: a tilted setup's fixture and tilt ("Wedge · 15° · Front edge · 25 mm")
  const tilted = tiltedFixtureText(plan, info.setup.id, doc.unitSystem)
  const units = doc.unitSystem
  const top =
    touchOff?.place === undefined || info.legZero === true
      ? undefined
      : topPlace(touchOff.place, units)
  const topAt = touchOff?.place?.at
  const spot = topAt === undefined ? undefined : spotText(topAt, units)
  // DF78 (N7), DF291: the zero to set as the export's header says it (its numbers as written)
  const tilt = header?.tilt
  const words =
    header === undefined
      ? undefined
      : setupChangeWords(
          header,
          plan.setups.find((s) => s.id === info.setup.id),
          units,
          touchOff?.onPlane,
        )
  const zero: SetupZero = words?.zero ?? { up, corner: placed?.corner ?? 'front left' }
  const tiltStep = words?.tilt
  const zeroText = m.pictureZero(zero)
  // tiling (DF184): a pushed tile's step instead of the turn
  const tile = plan.setups.find((s) => s.id === info.setup.id)?.tile
  // DF198 BH5: the bolts to put in the bed's holes, by hole
  const bolts = sortHoleLabels(
    (plan.setups.find((s) => s.id === info.setup.id)?.workholding ?? []).flatMap((i) =>
      i.kind === 'screw' && i.hole !== undefined ? [i.hole] : [],
    ),
  )
  // DF1604: how the stock is turned from the setup before (none for a pushed tile)
  const stockSize = planStockSize(doc, plan)
  const turned =
    stockSize === undefined ? undefined : turnFromPrevious(plan.setups, info.setup.id, stockSize)
  const push =
    tile === undefined || tile.index === 0
      ? undefined
      : m.push(
          tile.index + 1,
          tile.count,
          formatHeight(tile.window - tile.overlap, units),
          tile.axis,
        )
  const startCard =
    info.legZero === true
      ? m.legStartCard(n)
      : m.startCard(
          n,
          tools.first?.name,
          tools.change || !waitsForTool ? tools.inSpindle?.name : undefined,
          toolChange,
        )
  // SO5: the optional scratch card (proposal-scratch-outline.md#setup-change-dialog)
  const depth = scratchDepth(units)
  const scratchCard: StepCardView = {
    bold: m.scratch.bold,
    rest: m.scratch.rest,
    optional: true,
    extra: (
      <div className={styles['stepActions']} data-scratch-card="">
        <Button
          size="sm"
          disabled={scratchGate !== null}
          {...(scratchGate === null ? {} : { 'aria-describedby': scratchReasonId(scratchGate) })}
          onClick={() => a.scratchFromSetupChange()}
        >
          {m.scratch.button}
        </Button>
        <Info label={runMessages.about(m.scratch.bold)} align="start">
          {runTip(
            'quickCuts',
            m.scratch.info.about(
              `${Number((units === 'inch' ? depth / 25.4 : depth).toFixed(4))} ${runMessages.dro.units[units]}`,
            ),
          )}
        </Info>
        {scratchGate === null ? null : <ReasonChip reasons={scratchReasons} live={false} />}
      </div>
    ),
  }
  const scratchedNote =
    scratched !== undefined && scratched.setupId === info.setup.id
      ? m.scratch.scratched(hhmm(scratched.at))
      : undefined
  const title = m.title(n, info.setup.name)
  const dialog = (
    <Dialog
      // DF1199: Go to takes its place, so the view with its path stays free
      open={open && !going}
      size="xl"
      minimize={minimizeTo(() => a.setSetupChangeOpen(false), runMessages.waitPanel.startLater)}
      onCloseAutoFocus={focusMinimized}
      // DF674: opens by itself between setups: Enter starts, armed a moment after it opened;
      // DF673: focused on itself (not the jog step), so Space jogs Z+
      primaryKey="armed"
      initialFocus="dialog"
      onOpenChange={(o) => a.setSetupChangeOpen(o)}
      title={title}
      description={m.description(
        n,
        up,
        tilt === undefined ? undefined : { plane: tilt.plane, fixture: tilt.fixture },
      )}
      about={{ label: m.info, more: { article: 'plan-setups' } }}
      footer={
        <RunDialogFooter>
          <StartStatusLine id={ids.start} shown={shown} refusalId={ids.why} />
          <Button
            variant="primary"
            icon={<Icon name="run" />}
            disabled={!canStart}
            {...(canStart
              ? {}
              : { 'aria-describedby': shown.status.kind === 'refusal' ? ids.why : ids.start })}
            onClick={() =>
              void a.startRun(
                info.setup.id,
                undefined,
                undefined,
                toolChange ? { toolChangeFirst: true } : {},
              )
            }
          >
            <StartLabel busy={shown.busyShown}>{m.start(n, toolChange)}</StartLabel>
          </Button>
        </RunDialogFooter>
      }
    >
      <ChangeLayout
        controlsLabel={runMessages.toolChange.controls}
        controls={
          <>
            <JogPad
              controls={jog}
              disabledReason={gates.jog}
              reasonId={ids.jog}
              hintShown={false}
            />
            <GoToButton reasonId={ids.jog} />
            {wh?.trust === 'zeroStale' ? (
              <p className={styles['hint']} data-setup-change-guard>
                {runMessages.guard.setupChange}
              </p>
            ) : null}
            <div className={styles['changeZero']}>
              <WorkZeroButtons
                gate={gates.workZero}
                reasonId={ids.zero}
                onZero={(axes) => void a.setWorkZero(axes)}
              />
              {/* DF204: the touch inline, no "Probe Z?" on top of this prompt */}
              <ProbeZButton
                doc={doc}
                thickness={plate}
                gate={gates.workZero}
                reasonId={ids.zero}
                units={units}
                busy={pending.includes('run.machine.probeZ')}
                hint={false}
                inline
                {...(top === undefined ? {} : { surface: topPlaceText(top, spot) })}
                onProbe={(t) => void a.probeZ(t)}
              />
            </div>
            {/* DF227 SM6: in a simulation, the stock turned for this setup and its zero */}
            <SimSetupNote
              open={open}
              planId={plan.id}
              setupId={info.setup.id}
              direction={info.setup.direction}
              tilted={tilted !== undefined}
              zeroedHere={zeroed}
            />
            <dl className={styles['facts']}>
              <dt>{m.workZero}</dt>
              <dd className={styles['mono']}>
                {status.workZero.map((v) => formatLength(v, units)).join(' · ')}{' '}
                {runMessages.dro.units[units]}
              </dd>
            </dl>
          </>
        }
      >
        <WorkOffsetNotice
          status={status}
          units={units}
          busy={pending.includes('run.workOffset.clear')}
          onClear={() => void a.clearWorkOffset()}
        />
        {/* DF702: a warning, never a gate: the block on the machine is the plan's */}
        <StockChangedCheck
          plan={plan}
          setupId={info.setup.id}
          findings={allFindings}
          units={units}
        />
        {/* DF1187 */}
        <CutPassCheck plan={plan} setupId={info.setup.id} units={units} />
        {placed ? (
          <SetupPicture
            orientation={placed.orientation}
            // DF291: a tilted setup's stock on its fixture, in the WCS (the zero at its origin)
            zero={instructions?.posed === undefined ? placed.zero : [0, 0]}
            zeroText={zeroText}
            {...(instructions?.posed === undefined
              ? {}
              : { posed: instructions.posed, tilt: tilt?.fixture })}
            points={placed.points}
            partRect={placed.partRect}
            partRects={placed.partRects}
            current={pointerAt(step, status.wpos)}
            caption={planPartName(doc, plan)}
          />
        ) : null}
        <dl className={styles['facts']}>
          <dt>{m.zeroToSet}</dt>
          <dd data-zero-to-set="">{m.zeroFact(zero)}</dd>
          {top !== undefined ? (
            <TouchOffFact top={top} spot={spot} />
          ) : touchOff?.zRef != null && !touchOff.zRef.top ? (
            <>
              <dt>{m.touchOff}</dt>
              <dd data-touch-off="">
                {m.touchOffLater(
                  touchOff.zRef.label,
                  touchOff.zRef.blocked === true || touchOff.noSpot === true
                    ? undefined
                    : spotText(touchOff.zRef.at, units),
                )}
              </dd>
            </>
          ) : null}
          {placed ? (
            <>
              <dt>{m.stockOnMachine}</dt>
              <dd className={styles['mono']}>
                {/* DF586: Z is the height left after the earlier setups' facings */}
                {(header?.stock ?? placed.orientation.size)
                  .map((v, i) => (i === 2 ? (instructions?.heightLeft ?? v) : v))
                  .map((v, i) => `${'XYZ'[i]} ${formatLength(v, units)}`)
                  .join(' × ')}{' '}
                {runMessages.dro.units[units]}
              </dd>
            </>
          ) : null}
          {tilted === undefined ? null : (
            <>
              <dt>{m.fixture}</dt>
              <dd data-tilted-fixture="">{tilted}</dd>
            </>
          )}
          {tilt === undefined ? null : (
            <>
              <dt>{m.hinge}</dt>
              <dd data-hinge="">{m.hingeValue(tilt.hinge, tilt.side)}</dd>
            </>
          )}
          {bolts.length === 0 ? null : (
            <>
              <dt>{m.bedBolts}</dt>
              <dd data-bed-bolts="">{bolts.join(', ')}</dd>
            </>
          )}
          <ModuleOffRow plan={plan} setupId={info.setup.id} />
          <BeamZeroRow
            plan={plan}
            setupId={info.setup.id}
            laser={checked?.state === 'done' && checked.laser !== undefined}
          />
          {/* DF208: the tools, named before Start */}
          <dt>{m.firstTool}</dt>
          {/* DF216: the tool names in bold */}
          <dd data-first-tool="">
            {info.legZero === true ? (
              m.legZero
            ) : tools.first === undefined ? (
              m.unknownTool
            ) : (
              <>
                <strong className={styles['toolNameLarge']}>{tools.first.name}</strong>
                {/* DF1204 */}
                {firstTool === undefined
                  ? null
                  : ` · ${runMessages.toolList.diameter(firstTool.diameter, units)}`}
                {firstTool?.stickout === undefined
                  ? null
                  : stickoutMessages.after(
                      stickoutValue(firstTool.stickout, units),
                      firstTool.exact,
                    )}
              </>
            )}
          </dd>
          <dt>{m.inSpindle}</dt>
          <dd data-spindle-tool="">
            {tools.inSpindle === undefined
              ? m.unknownTool
              : withToolName(m.spindleTool(tools.inSpindle.name, n - 1), tools.inSpindle.name)}
          </dd>
        </dl>
        <StepCards
          label={runMessages.toolChange.steps}
          cards={[
            ...m
              .cards(n, up, zero, push, tiltStep, turned)
              .map((c, i) =>
                i === 0 && turned !== undefined && turned.steps.length > 0
                  ? { ...c, extra: <TurnPicture steps={turned.steps} turn={turned.turn} /> }
                  : c,
              ),
            scratchCard,
            startCard,
          ]}
          note={status.connection.target === 'serial' ? runMessages.savedHere : undefined}
          last={
            <>
              {scratchedNote === undefined ? null : (
                <p className={styles['stepNote']} data-scratched="">
                  <Icon name="success" /> {scratchedNote}
                </p>
              )}
              {/* Q107 (assumed): the step is docked in the Run inspector, beside the DRO and the jog pad */}
              <Asked id={ids.start} ask="align">
                <AlignmentWait
                  planId={plan.id}
                  setupId={info.setup.id}
                  points={points}
                  zeroPoint={placed?.zeroPoint}
                  reasonId={machineGate === null ? ids.start : ids.why}
                  onAlign={() => a.showAlignPanel()}
                />
              </Asked>
              <Asked id={ids.start} ask="zero">
                {unset.length === 0 ? null : (
                  <div
                    className={styles['notice']}
                    data-tone="warning"
                    role="group"
                    aria-label={m.lastZero.title(unset)}
                    data-last-zero=""
                  >
                    <Icon name="warning" />
                    <div>
                      <LabelInfo
                        label={runMessages.about(m.lastZero.title(unset))}
                        info={runTip('workZero', m.lastZero.hint)}
                      >
                        <strong>{m.lastZero.title(unset)}</strong>
                      </LabelInfo>
                      <Checkbox
                        label={m.lastZero.tick}
                        checked={zeroKept}
                        onCheckedChange={(c) => a.setZeroKept(c === true)}
                      />
                    </div>
                  </div>
                )}
              </Asked>
              <Asked id={ids.start} ask="piece">
                <PieceChoice units={units} />
              </Asked>
              <Asked id={ids.start} ask="marked">
                <MarkedCutCheck marked={marked} doc={doc} plan={plan} />
              </Asked>
              <Asked id={ids.start} ask="overcut">
                <OvercutCheck answer={overcut} plan={plan} units={units} />
              </Asked>
              <Asked id={ids.start} ask="laser">
                <LaserSafetyList safety={safety} />
              </Asked>
              <LaterTools check={checked} units={units} />
              {/* DF1665: why it is refused; what is asked has its section and the status's words */}
              {told !== null ? (
                <p id={ids.why} className={styles['why']}>
                  {told}
                </p>
              ) : refusing?.state === 'done' ? (
                <SoftLimitRefusal id={ids.why} check={refusing} units={units} />
              ) : refusing === undefined ? null : (
                <div id={ids.why}>
                  <SoftLimitResult check={refusing} units={units} />
                </div>
              )}
              <PlanErrorsList
                plan={plan}
                findings={errors}
                units={units}
                label={m.planErrorsList(n)}
              />
            </>
          }
        />
      </ChangeLayout>
    </Dialog>
  )
  // minimized: not while another job runs (the scratch outline, SO5); it comes back after it
  return (
    <>
      {open || going || activeJob(status) !== undefined ? null : (
        <MinimizedWait title={title} onOpen={() => a.setSetupChangeOpen(true)} />
      )}
      {dialog}
    </>
  )
}

type P3 = readonly [number, number, number]

/** The view direction towards the viewer of `iso` (front-right-top). */
const VIEW: P3 = [1, -1, 1]

/**
 * DF291: a tilted setup's posed stock: the fixture glyph's faces and edges first (under the
 * stock), then the box's faces that face the viewer, the one facing most up marked as the top.
 */
function PosedBox({ posed, at }: { posed: PosedStock; at: (p: P3) => string }): React.JSX.Element {
  const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const seen = posed.faces.filter((f) => dot(f.n, VIEW) > 1e-9)
  const top = seen.reduce((a, f) => (f.n[2] > a.n[2] ? f : a), seen[0]!)
  const f = posed.fixture
  return (
    <>
      {f === undefined ? null : (
        <g data-fixture="">
          {f.triangles.map((t, i) => (
            <polygon key={i} className={styles['fixtureFace']} points={t.map(at).join(' ')} />
          ))}
          {f.edges.map(([a, b], i) => {
            const [x1, y1] = at(a).split(',')
            const [x2, y2] = at(b).split(',')
            return (
              <line
                key={i}
                className={styles['fixtureEdge']}
                data-nominal={f.known ? undefined : ''}
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
              />
            )
          })}
        </g>
      )}
      {seen.map((x, i) => (
        <polygon
          key={i}
          className={styles[x === top ? 'stockTop' : 'stockSide']}
          points={x.loop.map((c) => at(posed.box[c]!)).join(' ')}
        />
      ))}
    </>
  )
}

const W = 240
const H = 150
const PAD = 14

/**
 * The stock as it sits on the machine for the setup: its extents on X, Y, Z, the top face marked,
 * the work zero (the front-left corner of the top unless the setup moves it), and which part faces are up, in front and on
 * the right (legend). Pure SVG with design tokens.
 */
export function SetupPicture({
  orientation,
  zero = [0, 0],
  zeroText,
  points = [],
  current,
  compact = false,
  caption,
  posed,
  tilt,
  partRect,
  partRects = [],
}: {
  orientation: SetupOrientation
  /** DF78 (N7): the work zero from the front-left corner of the top (mm); the ring is drawn there. */
  zero?: readonly [number, number]
  zeroText?: string | undefined
  /** DF78: alignment points on the top (setup frame, mm), drawn as numbered diamonds. */
  points?: readonly {
    readonly id: string
    readonly name: string
    readonly n: number
    readonly at: readonly [number, number]
  }[]
  /** The alignment step's current entry (`'zero'` or a point id): highlighted. */
  current?: string | undefined
  /** In the alignment panel (Q107): narrower, without the faces legend. */
  compact?: boolean
  /** The part on the stock, named while the project has several (split parts S0). */
  caption?: string | undefined
  /**
   * Hardening DF291: a tilted setup's stock posed on its fixture (WCS, the work zero at the
   * origin): drawn instead of the upright box, the fixture under it.
   */
  posed?: PosedStock | undefined
  /** DF291: the fixture's word for the picture's label ("wedge"). */
  tilt?: string | undefined
  /**
   * Stock and part PF4: the part frame on the top (setup frame, mm, `[x0, y0, x1, y1]`), drawn as
   * a dashed outline; not on a posed (tilted) stock.
   */
  partRect?: readonly [number, number, number, number] | undefined
  /**
   * Hardening DF936: the other frames on the top (`SetupPlacement.partRects`): a plan of several
   * parts' planned parts, outlined and named, and the parts it leaves out, dashed; not on a posed
   * stock.
   */
  partRects?: readonly PartRectOnStock[] | undefined
}): React.JSX.Element {
  const [X, Y, Z] = orientation.size
  const fixture = posed?.fixture
  const corners: P3[] = [
    ...(posed === undefined
      ? ([
          [0, 0, 0],
          [X, 0, 0],
          [X, Y, 0],
          [0, Y, 0],
          [0, 0, -Z],
          [X, 0, -Z],
          [X, Y, -Z],
        ] as P3[])
      : [...posed.box, ...(fixture?.edges.flat() ?? [])]),
    // the zero may lie off the stock: keep it in the picture
    [zero[0], zero[1], 0],
    ...points.map((p): P3 => [p.at[0], p.at[1], 0]),
  ]
  const flat = corners.map(iso)
  const minX = minOf(flat.map((p) => p[0]))
  const maxX = maxOf(flat.map((p) => p[0]))
  const minY = minOf(flat.map((p) => p[1]))
  const maxY = maxOf(flat.map((p) => p[1]))
  const k = Math.min((W - 2 * PAD) / (maxX - minX || 1), (H - 2 * PAD) / (maxY - minY || 1))
  const at = (p: P3): string => {
    const [sx, sy] = iso(p)
    const ox = (W - (maxX - minX) * k) / 2
    const oy = (H - (maxY - minY) * k) / 2
    return `${((sx - minX) * k + ox).toFixed(1)},${((sy - minY) * k + oy).toFixed(1)}`
  }
  const face = (ps: readonly P3[]) => ps.map(at).join(' ')
  const label = (d: keyof typeof DIRECTION_LABEL) => DIRECTION_LABEL[d]
  const ring = at([zero[0], zero[1], 0]).split(',').map(Number) as [number, number]
  return (
    <figure className={styles['setupPicture']} data-compact={compact || undefined}>
      {caption !== undefined ? (
        <figcaption className={styles['pictureCaption']}>{caption}</figcaption>
      ) : null}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={m.picture(
          label(orientation.up),
          label(orientation.front),
          label(orientation.right),
          zeroText,
          tilt,
        )}
        data-posed={posed === undefined ? undefined : ''}
      >
        {posed === undefined ? null : <PosedBox posed={posed} at={at} />}
        {posed !== undefined ? null : (
          <>
            <polygon
              className={styles['stockSide']}
              points={face([
                [0, 0, 0],
                [X, 0, 0],
                [X, 0, -Z],
                [0, 0, -Z],
              ])}
            />
            <polygon
              className={styles['stockSide']}
              points={face([
                [X, 0, 0],
                [X, Y, 0],
                [X, Y, -Z],
                [X, 0, -Z],
              ])}
            />
            <polygon
              className={styles['stockTop']}
              points={face([
                [0, 0, 0],
                [X, 0, 0],
                [X, Y, 0],
                [0, Y, 0],
              ])}
            />
          </>
        )}
        {posed !== undefined || partRect === undefined ? null : (
          <polygon
            className={styles['partFrame']}
            data-part-frame=""
            points={face([
              [partRect[0], partRect[1], 0],
              [partRect[2], partRect[1], 0],
              [partRect[2], partRect[3], 0],
              [partRect[0], partRect[3], 0],
            ])}
          />
        )}
        {posed !== undefined
          ? null
          : partRects.map((r, i) => {
              const [x0, y0, x1, y1] = r.rect
              const [cx, cy] = at([(x0 + x1) / 2, (y0 + y1) / 2, 0])
                .split(',')
                .map(Number) as [number, number]
              return (
                <g
                  key={`${r.id}.${i}`}
                  data-part-frame={r.left ? undefined : r.id}
                  data-neighbour={r.left ? r.id : undefined}
                >
                  <title>{r.name}</title>
                  <polygon
                    className={styles[r.left ? 'neighbourFrame' : 'partFrame']}
                    points={face([
                      [x0, y0, 0],
                      [x1, y0, 0],
                      [x1, y1, 0],
                      [x0, y1, 0],
                    ])}
                  />
                  {r.left ? null : (
                    <text className={styles['partName']} x={cx} y={cy} textAnchor="middle">
                      {r.name}
                    </text>
                  )}
                </g>
              )
            })}
        {points.map((p) => {
          const [cx, cy] = at([p.at[0], p.at[1], 0]).split(',').map(Number) as [number, number]
          const r = p.id === current ? 5.5 : 4
          return (
            <g
              key={p.id}
              className={styles['alignMarker']}
              data-align-point={p.id}
              data-current={p.id === current ? '' : undefined}
            >
              <title>{p.name}</title>
              <polygon points={`${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy} ${cx},${cy - r}`} />
              <text x={cx + r + 2} y={cy - r - 1}>
                {p.n}
              </text>
            </g>
          )
        })}
        <circle
          className={styles['workZeroRing']}
          data-current={current === 'zero' ? '' : undefined}
          cx={ring[0]}
          cy={ring[1]}
          r={current === 'zero' ? 7.5 : 6}
        />
        <circle className={styles['workZeroDot']} cx={ring[0]} cy={ring[1]} r={2.2} />
        <text className={styles['workZeroLabel']} x={ring[0] - 8} y={ring[1] - 10}>
          {m.zeroLabel}
        </text>
      </svg>
      <figcaption hidden={compact}>
        <dl className={styles['facts']}>
          <dt>{m.faces.up}</dt>
          <dd>{label(orientation.up)}</dd>
          <dt>{m.faces.front}</dt>
          <dd>{label(orientation.front)}</dd>
          <dt>{m.faces.right}</dt>
          <dd>{label(orientation.right)}</dd>
        </dl>
      </figcaption>
    </figure>
  )
}

// The alignment step (hardening DF78, alignment phase 1), docked in the Run inspector's alignment
// panel (Q107, assumed; AlignmentPanel.tsx) so the DRO and the jog pad stay in view: "Start
// alignment" (confirmed once per step), the entries (the work zero, then the setup's points) with
// their WCS X/Y, the current one and a check each, Previous / Next (the pointer's jogs), "Set zero
// here" at the zero, and "Confirm alignment" (asking once when entries are unchecked); a side
// mark's entry says the one axis it checks (Q108). DF212: "pointer here" only while the spindle is
// at the current entry (work X/Y within 0.01 mm); a click on an entry's row moves the pointer there
// (`run.align.goto`, at the clearance height), its checkbox only ticks; no "Zero on this point". The state is main's (`RunStatus.alignment`), so every window shows the
// same step; a G54 X/Y change clears the checks there.
// Doc: docs/modes/alignment.md#run-the-alignment-step, docs/conventions/ui.md#run-mode-safety-ui
import { useId, useState } from 'react'
import type { AlignmentStep as Step } from '../../../../core/run/alignment'
import type { UnitSystem } from '../../../../core/project/document'
import { runMessages, runTip } from '../../messages/run'
import { Button, Checkbox, ConfirmDialog, Icon, Info, Tooltip } from '../../ui'
import { formatLength } from './machine-state'
import { useRun, useRunStore } from './run-store'
import styles from './Run.module.css'

const m = runMessages.setupChange.align
const AT_MM = 0.01

/**
 * DF212: the entry the pointer is at: the step's current one while the work X/Y is on its target
 * (within `AT_MM`); undefined while it moves or stands elsewhere.
 */
export function pointerAt(step: Step | undefined, wpos: readonly number[]): string | undefined {
  const current = step?.entries.find((e) => e.id === step.current)
  return current !== undefined &&
    Math.abs((wpos[0] ?? NaN) - current.target[0]) <= AT_MM &&
    Math.abs((wpos[1] ?? NaN) - current.target[1]) <= AT_MM
    ? current.id
    : undefined
}

/** The step of this plan and setup, if one runs. */
export function stepOf(
  step: Step | undefined,
  planId: string | undefined,
  setupId: string,
): Step | undefined {
  return step !== undefined && step.planId === planId && step.setupId === setupId ? step : undefined
}

export function AlignmentStep({
  setupId,
  points,
  gate,
  reasonId,
  units,
  zeroPoint,
}: {
  setupId: string
  /** DF207: the point the setup's work zero is on (a witness mark), named in the intro. */
  zeroPoint?: string | undefined
  /** The setup's alignment point count (0: no step). */
  points: number
  /** Why the pointer cannot move now (the jog gate), or null. */
  gate: string | null
  reasonId: string
  units: UnitSystem
}): React.JSX.Element | null {
  const store = useRunStore()
  const planId = useRun((s) => s.planId)
  const status = useRun((s) => s.status)
  const pending = useRun((s) => s.pending)
  const [confirmStart, setConfirmStart] = useState(false)
  const [confirmSkip, setConfirmSkip] = useState(false)
  const ids = { title: useId(), hint: useId() }
  if (points === 0) return null
  const a = store.getState()
  const step = stepOf(status.alignment, planId, setupId)
  const moving = pending.includes('run.align.goto') || status.state.startsWith('Jog')
  const blocked = gate !== null || moving
  const reason = gate === null ? {} : { 'aria-describedby': reasonId }
  const current = step?.entries.find((e) => e.id === step.current)
  const here = current !== undefined && pointerAt(step, status.wpos) === current.id
  const unticked = step?.entries.filter((e) => !e.ticked).length ?? 0
  const name = (id: string, n: string) => (id === 'zero' ? m.zeroName : n)
  return (
    <section className={styles['alignStep']} aria-labelledby={ids.title}>
      {/* DF228: the steps behind the title's (i) */}
      <div className={styles['labelInfo']}>
        <h3 id={ids.title} className={styles['alignTitle']}>
          <Icon name="pick" /> {m.title}
        </h3>
        <Info label={runMessages.about(m.title)} align="start" testId="align-info">
          {runTip('checkAlignment', m.introHint(points, zeroPoint))}
        </Info>
      </div>
      {/* DF1656: a skipped step never sent the pointer: its first move still asks */}
      {step?.current === undefined ? (
        <>
          {step?.confirmed === true ? (
            <p className={styles['alignDone']} role="status">
              <Icon name="success" /> {m.confirmed(step.skipped.length)}
            </p>
          ) : null}
          <div className={styles['buttons']}>
            <Button
              icon={<Icon name="jog" />}
              disabled={blocked}
              {...reason}
              onClick={() => setConfirmStart(true)}
            >
              {m.start}
            </Button>
          </div>
        </>
      ) : (
        <>
          <ol className={styles['alignEntries']} aria-label={m.listLabel}>
            {step.entries.map((e) => {
              const isCurrent = e.id === step.current
              const go = () => {
                if (!blocked) void a.alignGoto(setupId, e.id)
              }
              return (
                // DF212: a click on the row moves the pointer there; the checkbox only ticks
                <li
                  key={e.id}
                  className={styles['alignEntry']}
                  data-current={isCurrent || undefined}
                  data-align-entry={e.id}
                  data-blocked={blocked || undefined}
                  aria-current={isCurrent ? 'step' : undefined}
                  onClick={go}
                >
                  <span className={styles['alignTick']} onClick={(ev) => ev.stopPropagation()}>
                    <Checkbox
                      label={m.linesUp(name(e.id, e.name))}
                      checked={e.ticked}
                      // a check needs the pointer there (rule notAtPoint): only the current one
                      disabled={e.ticked ? false : !(isCurrent && here) || moving}
                      onCheckedChange={(c) => void a.alignTick({ entry: e.id, ticked: c === true })}
                    />
                  </span>
                  {/* the keyboard's way to the row's move (its click bubbles to the row) */}
                  <button
                    type="button"
                    className={styles['alignGo']}
                    disabled={blocked}
                    aria-label={m.goToEntry(
                      name(e.id, e.name),
                      formatLength(e.target[0], units),
                      formatLength(e.target[1], units),
                    )}
                    {...reason}
                  >
                    {m.at(formatLength(e.target[0], units), formatLength(e.target[1], units))}
                  </button>
                  {e.oneAxis === undefined ? null : (
                    // Q108 (assumed): a mark on a side wall checks one axis
                    <Tooltip content={m.oneAxisHint(e.oneAxis)} side="top">
                      <span className={styles['alignAxis']}>
                        {m.oneAxis(e.oneAxis)}
                        <span className={styles['srOnly']}>: {m.oneAxisHint(e.oneAxis)}</span>
                      </span>
                    </Tooltip>
                  )}
                  {isCurrent && here ? (
                    <span className={styles['alignHere']}>{m.current}</span>
                  ) : null}
                </li>
              )
            })}
          </ol>
          <div className={styles['buttons']}>
            <Button
              icon={<Icon name="arrow-up" />}
              disabled={blocked}
              {...reason}
              onClick={() => void a.alignGoto(setupId, 'previous')}
            >
              {m.previous}
            </Button>
            <Button
              icon={<Icon name="arrow-down" />}
              disabled={blocked}
              {...reason}
              onClick={() => void a.alignGoto(setupId, 'next')}
            >
              {m.next}
            </Button>
            {current?.id === 'zero' ? (
              <Button
                icon={<Icon name="work-zero" />}
                disabled={!here || blocked}
                aria-describedby={ids.hint}
                onClick={() => void a.setWorkZero(['x', 'y'])}
              >
                {m.setZeroHere}
              </Button>
            ) : null}
          </div>
          {current?.id === 'zero' ? (
            <span id={ids.hint} hidden>
              {m.setZeroHereHint}
            </span>
          ) : null}
          <div className={styles['buttons']}>
            {step.confirmed ? (
              <p className={styles['alignDone']} role="status">
                <Icon name="success" /> {m.confirmed(step.skipped.length)}
              </p>
            ) : (
              <Button
                icon={<Icon name="check" />}
                disabled={moving}
                onClick={() =>
                  unticked > 0 ? setConfirmSkip(true) : void a.alignTick({ confirm: true })
                }
              >
                {m.confirm}
              </Button>
            )}
          </div>
        </>
      )}
      <ConfirmDialog
        open={confirmStart}
        onOpenChange={setConfirmStart}
        title={m.confirmTitle}
        description={m.confirmDescription}
        confirmLabel={m.start}
        destructive={false}
        onConfirm={() => void a.alignGoto(setupId, 'zero')}
      />
      <ConfirmDialog
        open={confirmSkip}
        onOpenChange={setConfirmSkip}
        title={m.skipTitle(unticked, step?.entries.length ?? 0)}
        description={m.skipDescription}
        confirmLabel={m.skipConfirm}
        destructive={false}
        onConfirm={() => void a.alignTick({ confirm: true, skipUnticked: true })}
      />
    </section>
  )
}

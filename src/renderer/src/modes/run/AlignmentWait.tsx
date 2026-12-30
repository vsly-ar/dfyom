// The alignment a start waits for, in the windows that start a run (the setup change, Start run? and
// Resume run?): "Align in the Run panel", or DF1656's "Skip alignment", which confirms the step
// without a move, asked once. DF1669: going on with a run that stopped, it is only suggested.
// Doc: docs/modes/alignment.md#skip-the-step-df1656, #going-on-with-a-stopped-run-df1669
import { useState, type Ref } from 'react'
import { runMessages, runTip } from '../../messages/run'
import { Button, ConfirmDialog, Icon, LabelInfo } from '../../ui'
import { stepOf } from './AlignmentStep'
import { runGates } from './machine-state'
import { useRun, useRunStore } from './run-store'
import styles from './Run.module.css'

const m = runMessages.setupChange.align

/** The setup's alignment points and whether its step is confirmed (the server's gate, DF78). */
export function useAligned(
  plan:
    | {
        readonly id: string
        readonly setups: readonly { readonly id: string; readonly alignment?: unknown }[]
      }
    | undefined,
  setupId: string | undefined,
): { readonly points: number; readonly aligned: boolean } {
  const live = useRun((s) => s.status.alignment)
  const alignment = plan?.setups.find((s) => s.id === setupId)?.alignment
  const points = Array.isArray(alignment) ? alignment.length : 0
  const step = setupId === undefined ? undefined : stepOf(live, plan?.id, setupId)
  return { points, aligned: points === 0 || step?.confirmed === true }
}

export function AlignmentWait({
  planId,
  setupId,
  points,
  zeroPoint,
  suggested = false,
  reasonId,
  onAlign,
  ref,
}: {
  planId: string
  setupId: string
  points: number
  /** The point the setup's work zero is on, named in the text. */
  zeroPoint?: string | undefined
  /** The start does not wait for it (DF1669): nothing to skip. */
  suggested?: boolean
  /** The element that says why the machine cannot start now. */
  reasonId: string
  /** Leaves the window for the alignment panel. */
  onAlign: () => void
  ref?: Ref<HTMLElement>
}): React.JSX.Element | null {
  const store = useRunStore()
  const status = useRun((s) => s.status)
  const skipping = useRun((s) => s.pending.includes('run.align.skip'))
  const [asking, setAsking] = useState(false)
  if (points === 0) return null
  const step = stepOf(status.alignment, planId, setupId)
  // the work zero is an entry too
  const all = step?.entries.length ?? points + 1
  const unticked = step?.entries.filter((e) => !e.ticked).length ?? all
  const gate = runGates(status, { planChosen: true }).start
  return (
    <section ref={ref} tabIndex={-1} className={styles['alignHandover']} aria-label={m.title}>
      <h3 className={styles['alignTitle']}>
        <Icon name="pick" /> {m.title}
      </h3>
      {step?.confirmed === true ? (
        <p className={styles['alignDone']} role="status">
          <Icon name="success" /> {m.confirmed(step.skipped.length)}
        </p>
      ) : (
        <>
          {suggested ? (
            <LabelInfo
              label={runMessages.about(m.title)}
              info={runTip('checkAlignment', m.suggestedHint)}
            >
              {m.suggested}
            </LabelInfo>
          ) : (
            <p className={styles['hint']}>{m.handover(points, zeroPoint)}</p>
          )}
          <div className={styles['buttons']}>
            <Button icon={<Icon name="pick" />} onClick={onAlign}>
              {m.openPanel}
            </Button>
            {suggested ? null : (
              <Button
                disabled={gate !== null || skipping}
                {...(gate === null ? {} : { 'aria-describedby': reasonId })}
                onClick={() => setAsking(true)}
              >
                {m.skip}
              </Button>
            )}
          </div>
          <ConfirmDialog
            open={asking}
            onOpenChange={setAsking}
            title={m.skipTitle(unticked, all)}
            description={m.skipDescription}
            confirmLabel={m.skip}
            destructive={false}
            onConfirm={() => void store.getState().alignSkip(setupId)}
          />
        </>
      )}
    </section>
  )
}

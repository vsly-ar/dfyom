// The setup-change dialog's simulation note (hardening DF227 SM6): in a simulation the virtual
// operator takes the cut stock off and lays it for this setup as the plan says (turned, placed or
// pushed: `run.simulation.stock { lay }` when the dialog opens; a setup laid already changes
// nothing), and "Zero at stock corner" puts G54 on its work zero. A side setup has no pose the
// column map can cut (SMQ2), so the note asks "How did you turn the stock?" with Keep as it is,
// Turn over (left–right), Turn over (front–back) and Reset to raw. A tilted setup (STQ10) is laid
// on its fixture as the plan says, with the cuts so far (`lay` too). A dialog, so sentences.
// Hardening DF633 (UX audit 2026-12-12 H4): the laid note sits behind the title's (i) (DF635, labels
// not sentences); with `zeroedHere` (the setup change counts the axes zeroed since it opened) a G54
// still on the corner from the last setup is not "zeroed": the button stays enabled and puts it
// there again, which counts as this setup's zero (the "Check the zero" card).
// Doc: docs/modes/run-simulation.md#setup-changes-carry-the-stock, #implementation-sm6
import { useEffect, useId, useState } from 'react'
import type { Direction } from '../../../../core/geometry/face'
import type { SimTurn } from '../../../../core/run/sim/stock-simulation'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { runMessages, runTip } from '../../messages/run'
import { simulationMessages } from '../../messages/simulation'
import { useShell } from '../../shell/ShellContext'
import { Button, ErrorMessage, Icon, Info, StatusChip } from '../../ui'
import { useRun } from './run-store'
import { useZeroAtStockCorner } from './sim-zero'
import styles from './Run.module.css'

const m = simulationMessages.setupChange

type Choice = 'keep' | SimTurn | 'raw'

export function SimSetupNote({
  open,
  planId,
  setupId,
  direction,
  tilted = false,
  zeroedHere,
}: {
  open: boolean
  planId: string
  setupId: string
  direction: Direction
  /** SM-10e: the setup stands on a plane: laid on its fixture (STQ10). */
  tilted?: boolean
  /**
   * DF633: X, Y and Z were zeroed since the setup change opened; false: a G54 on the corner is the
   * last setup's (Zero at stock corner stays enabled). Absent: the corner alone counts.
   */
  zeroedHere?: boolean
}): React.JSX.Element | null {
  const { bridge } = useShell()
  const simulating = useRun(
    (s) => s.status.connection.target === 'virtual' && s.status.simulation !== undefined,
  )
  const zero = useZeroAtStockCorner()
  const zeroed = zero.done && zeroedHere !== false
  const side = !tilted && direction !== '+z' && direction !== '-z'
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  // the choice belongs to the setup it was made for
  const [picked, setPicked] = useState<{ setupId: string; choice: Choice } | undefined>(undefined)
  const chosen = picked?.setupId === setupId ? picked.choice : undefined
  const ids = { turn: useId(), zero: useId() }
  // the operator lays the stock for this setup (run.job.start would too, at its start)
  useEffect(() => {
    if (!open || !simulating || side) return
    let live = true
    void bridge.call('run.simulation.stock', { lay: { planId, setupId } }).then((r) => {
      if (live) setError(r.ok ? undefined : r.error)
    })
    return () => {
      live = false
    }
  }, [bridge, open, simulating, side, planId, setupId])
  if (!simulating) return null

  const choose = async (c: Choice): Promise<void> => {
    setError(undefined)
    if (c !== 'keep') {
      setBusy(true)
      const r = await bridge.call(
        'run.simulation.stock',
        c === 'raw' ? { reset: true } : { turn: c },
      )
      setBusy(false)
      if (!r.ok) {
        setError(r.error)
        return
      }
    }
    setPicked({ setupId, choice: c })
  }

  return (
    <section className={styles['alignHandover']} aria-label={m.title} data-sim-setup-note="">
      <h3 className={styles['alignTitle']}>
        <Icon name="simulate" /> {m.title}
        {side ? null : (
          <span data-sim-laid={tilted ? 'tilted' : 'flat'}>
            <Info label={runMessages.about(m.title)} align="start">
              {runTip('simStock', tilted ? m.tilted : m.turned)}
            </Info>
          </span>
        )}
      </h3>
      {side ? (
        <>
          <p className={styles['hint']} data-sim-refused="side">
            {m.side}
          </p>
          <p className={styles['why']} id={ids.turn}>
            {m.howTurned}
          </p>
          <div className={styles['buttons']} role="group" aria-labelledby={ids.turn}>
            {(['keep', 'leftRight', 'frontBack', 'raw'] as const).map((c) => (
              <Button
                key={c}
                disabled={busy}
                aria-pressed={chosen === c}
                onClick={() => void choose(c)}
                data-sim-turn={c}
              >
                {m.choices[c]}
              </Button>
            ))}
          </div>
          {chosen === undefined ? null : (
            <p className={styles['hint']} role="status">
              {m.done[chosen]}
            </p>
          )}
        </>
      ) : (
        <>
          {zero.offered ? (
            <div className={styles['buttons']}>
              <Button
                icon={<Icon name="work-zero" />}
                onClick={() => void zero.run()}
                disabled={zero.busy || zero.gate !== null || zeroed}
                {...(zero.gate === null ? {} : { 'aria-describedby': ids.zero })}
                data-sim-zero=""
              >
                {simulationMessages.zeroAtCorner}
              </Button>
              <span role="status" data-sim-zeroed={zeroed || undefined}>
                {zeroed ? <StatusChip tone="success">{m.zeroed}</StatusChip> : null}
              </span>
            </div>
          ) : null}
          {zero.offered && zero.gate !== null && !zeroed ? (
            <p id={ids.zero} className={styles['hint']}>
              {zero.gate}
            </p>
          ) : null}
        </>
      )}
      {error ? <ErrorMessage error={error} /> : null}
      {zero.error ? <ErrorMessage error={zero.error} /> : null}
    </section>
  )
}

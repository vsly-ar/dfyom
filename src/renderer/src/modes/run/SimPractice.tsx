// The Simulation tab's Practice section (hardening DF227 SM8): the start state (Raw / As cut so
// far, offered when the simulated plan has already-cut operations), the "Practice errors" switch
// (remembered as the app setting `simPractice`, laid by every new simulation) and "Lay stock at
// work zero". Each is `run.simulation.stock` (internal); refused during a run. Labels only; the
// explanation behind the section's (i), the button's hint as its description.
// Doc: docs/modes/run-simulation.md#implementation-sm8
import { useId, useState, type ReactNode } from 'react'
import { recutUnits } from '../../../../core/design/already-cut'
import { cutIds } from '../../../../core/plan/cut'
import { machiningDTO } from '../../../../core/plan/passes/roughing'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { runMessages } from '../../messages/run'
import { simulationMessages } from '../../messages/simulation'
import { useReplica, useSettings, useShell } from '../../shell/ShellContext'
import { Button, ErrorMessage, Icon, SegmentedControl, Switch, Tooltip } from '../../ui'
import { useRun } from './run-store'
import { useSimStock, useSimStockStore } from './sim-stock-store'
import styles from './SimulationPanel.module.css'

const m = simulationMessages.practice

type Start = 'raw' | 'asCut'

export function SimPractice({ head }: { head: ReactNode }): React.JSX.Element {
  const { bridge } = useShell()
  const replica = useReplica()
  const doc = replica.status === 'open' ? replica.doc : undefined
  const store = useSimStockStore()
  // re-read on every laid stock: the header says what is laid
  useSimStock((s) => s.id)
  const header = store.source.get()?.header
  const plan = header?.planId === undefined ? undefined : doc?.plans[header.planId]
  const hasCut =
    plan !== undefined &&
    (cutIds(machiningDTO(plan)).size > 0 || recutUnits(plan.design.part).size > 0)
  const running = useRun((s) => s.status.job !== undefined)
  const remember = useSettings((s) => s.update)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const hint = useId()

  const act = async (args: {
    start?: Start
    practice?: boolean
    layAtZero?: true
  }): Promise<void> => {
    setBusy(true)
    setError(undefined)
    const r = await bridge.call('run.simulation.stock', args)
    setBusy(false)
    if (!r.ok) setError(r.error)
    // the next simulation (Restart, another day) lays with the same choice
    else if (args.practice !== undefined) remember({ simPractice: args.practice })
  }
  const start: Start = header?.asCut === true ? 'asCut' : 'raw'

  return (
    <section className={styles['section']} aria-label={m.title} data-sim-practice="">
      {head}
      {hasCut || start === 'asCut' ? (
        <SegmentedControl<Start>
          label={m.start}
          size="sm"
          options={(['raw', 'asCut'] as const).map((v) => ({ value: v, label: m.starts[v] }))}
          value={start}
          onValueChange={(v) => void act({ start: v })}
          disabled={busy || running}
        />
      ) : null}
      <Switch
        label={m.errors}
        checked={header?.practice === true}
        onCheckedChange={(on) => void act({ practice: on })}
        disabled={busy || running || header === undefined}
      />
      {header?.workZero === undefined ? null : (
        <div className={styles['buttons']}>
          <Tooltip
            content={m.layAtZero}
            line={running ? m.running : runMessages.controlTips.layAtZero}
            side="top"
          >
            <Button
              icon={<Icon name="work-zero" />}
              onClick={() => void act({ layAtZero: true })}
              disabled={busy || running}
              aria-describedby={hint}
              data-sim-lay-at-zero=""
            >
              {m.layAtZero}
            </Button>
          </Tooltip>
          <span id={hint} hidden>
            {running ? m.running : m.layAtZeroHint}
          </span>
        </div>
      )}
      {error ? <ErrorMessage error={error} /> : null}
    </section>
  )
}

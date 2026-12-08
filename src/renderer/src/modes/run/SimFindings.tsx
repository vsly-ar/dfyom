// Hardening DF341 (UX audit 2 #3): the simulation's findings on screen, not only to a screen
// reader: the banner's count chip (a button: the dock shows the Simulation tab and its Findings
// list) and Start run?'s latest crash-class finding (through the bottom, a rapid or a stopped
// spindle in material, the holder in material) with Reset stock. Never a gate: the run goes on
// with findings, as run-simulation.md decides.
// Doc: docs/modes/run-simulation.md#findings-on-screen-df341
import { useState } from 'react'
import type {
  FindingKind,
  SimulationFinding,
  SimulationSummary,
} from '../../../../core/run/sim/stock-simulation'
import type { UnitSystem } from '../../../../core/project/document'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { runMessages, runTip } from '../../messages/run'
import { formatHeight as formatLength } from '../../messages/plan'
import { simulationMessages as m } from '../../messages/simulation'
import { useShell } from '../../shell/ShellContext'
import { Button, ErrorMessage, Icon, Info, Tooltip } from '../../ui'
import { useRun, useRunStore } from './run-store'
import { useSimStock } from './sim-stock-store'
import styles from './Run.module.css'

/** The kinds a real machine would have crashed on or broken a tool with (not a cut in the air). */
export const CRASH_KINDS: ReadonlySet<FindingKind> = new Set([
  'throughBottom',
  'rapidInMaterial',
  'spindleOff',
  'holder',
])

/** The findings so far: the listed ones and those past them. */
export function findingCount(sim: SimulationSummary | undefined): number {
  return (sim?.findings.length ?? 0) + (sim?.more ?? 0)
}

/** The latest listed crash-class finding and its index in the list; undefined: none. */
export function latestCrash(
  sim: SimulationSummary | undefined,
): { finding: SimulationFinding; index: number } | undefined {
  const list = sim?.findings ?? []
  for (let i = list.length - 1; i >= 0; i--)
    if (CRASH_KINDS.has(list[i]!.kind)) return { finding: list[i]!, index: i }
  return undefined
}

/** "Line 21" or the motion ("Jog") of a finding. */
export function findingWhere(f: SimulationFinding): string {
  return f.line !== undefined ? m.line(f.line) : m.motion[f.motion]
}

/** The banner's findings chip: the count; a click shows the Findings list. None without findings. */
export function SimFindingsChip(): React.JSX.Element | null {
  const store = useRunStore()
  const sim = useRun((s) => s.status.simulation)
  const count = findingCount(sim)
  if (count === 0) return null
  const crash = latestCrash(sim) !== undefined
  return (
    <Tooltip content={m.findings} line={m.chip.tip}>
      <button
        type="button"
        className={styles['simFindingsChip']}
        data-tone={crash ? 'danger' : 'warning'}
        data-sim-findings-chip=""
        aria-label={m.chip.label(count)}
        onClick={() => store.getState().showSimFindings()}
      >
        <Icon name="warning" />
        <span aria-hidden="true">{count}</span>
      </button>
    </Tooltip>
  )
}

/**
 * Start run?'s simulation row: the latest crash-class finding (kind · where · depth) with the
 * count, Reset stock and Show (the Findings list, the finding chosen in the 3D view). None without
 * a crash-class finding.
 */
export function SimCrashNotice({ units }: { units: UnitSystem }): React.JSX.Element | null {
  const { bridge } = useShell()
  const store = useRunStore()
  const sim = useRun((s) => s.status.simulation)
  const choose = useSimStock((s) => s.choose)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const crash = latestCrash(sim)
  if (crash === undefined) return null
  const f = crash.finding
  const reset = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    const r = await bridge.call('run.simulation.stock', { reset: true })
    setBusy(false)
    if (!r.ok) setError(r.error)
  }
  return (
    <div
      className={styles['notice']}
      data-tone="warning"
      role="group"
      aria-label={m.crash.title}
      data-preflight-sim-crash=""
    >
      <Icon name="warning" />
      <div>
        <div className={styles['simCrashHead']}>
          <strong>{m.crash.title}</strong>
          <span className={styles['hint']}>{m.crash.count(findingCount(sim))}</span>
          <Info label={runMessages.about(m.crash.title)} align="start">
            {runTip('simFindings', m.crash.info)}
          </Info>
        </div>
        <p className={styles['simCrashLine']}>
          {m.crash.line(m.kind[f.kind], findingWhere(f), formatLength(f.depth, units))}
        </p>
        <div className={styles['buttons']}>
          <Button
            size="sm"
            icon={<Icon name="refresh" />}
            disabled={busy}
            onClick={() => void reset()}
          >
            {m.reset}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name="arrow-right" />}
            onClick={() => {
              store.getState().setPreflightOpen(false)
              choose(crash.index)
              store.getState().showSimFindings()
            }}
          >
            {m.crash.show}
          </Button>
        </div>
        {error === undefined ? null : <ErrorMessage error={error} />}
      </div>
    </div>
  )
}

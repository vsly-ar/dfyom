// The Simulation tab's Colours section (hardening DF227 SM7): Material / Deviation / Tool for the
// simulated stock, the mode's legend (over-cut, on size, under-cut; or each plan-wide tool by its
// colour) and the deviation's statistics on demand ("Compare now": `design.reference.compare`
// with `source: simulation`), marked outdated once the stock has changed since.
// Doc: docs/modes/run-simulation.md#compare-with-the-design, #implementation-sm7
import type { ReactNode } from 'react'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { formatHeight as formatLength } from '../../messages/plan'
import { simulationMessages } from '../../messages/simulation'
import { useReplica } from '../../shell/ShellContext'
import { Button, ErrorMessage, SegmentedControl } from '../../ui'
import {
  SIM_COLOUR_MODES,
  SIM_DEVIATION_THRESHOLD,
  toolToken,
  type SimColourMode,
} from '../../viewport/sim-colours'
import { useSimStock, useSimStockStore } from './sim-stock-store'
import styles from './SimulationPanel.module.css'

const m = simulationMessages.colours

const areaText = (mm2: number, units: UnitSystem): string =>
  units === 'mm'
    ? `${Math.round(mm2).toLocaleString('en-US').replaceAll(',', ' ')} mm²`
    : `${(mm2 / 645.16).toFixed(2)} in²`

/** The legend's tool rows: each tool byte's plan tool, named from the plan's copies. */
export function simToolLegend(
  tools: readonly string[] | undefined,
  plan: PlanDTO | undefined,
): { readonly index: number; readonly name: string }[] {
  return (tools ?? []).map((id, i) => {
    const copy = plan?.snapshots.find((s) => s.id === id)
    const name = (copy?.values as { name?: unknown } | undefined)?.name
    return { index: i + 1, name: typeof name === 'string' ? name : m.unknownTool(i + 1) }
  })
}

function Swatch({ colour }: { colour: string }): React.JSX.Element {
  return <span className={styles['swatch']} style={{ background: colour }} aria-hidden="true" />
}

export function SimColours({ head }: { head: ReactNode }): React.JSX.Element {
  const replica = useReplica()
  const doc = replica.status === 'open' ? replica.doc : undefined
  const units: UnitSystem = doc?.unitSystem ?? 'mm'
  const store = useSimStockStore()
  const mode = useSimStock((s) => s.colours)
  const setMode = useSimStock((s) => s.setColours)
  const revision = useSimStock((s) => s.revision)
  // re-read on every revision: the header names the plan and its tools
  useSimStock((s) => s.id)
  const header = store.source.get()?.header
  const compare = useSimStock((s) => s.compare)
  const runCompare = useSimStock((s) => s.runCompare)
  const plan = header?.planId === undefined ? undefined : doc?.plans[header.planId]
  const threshold = formatLength(SIM_DEVIATION_THRESHOLD, units)
  const tools = simToolLegend(header?.tools, plan)
  const running = compare?.running !== undefined
  const result = compare?.result
  const outdated = result !== undefined && compare?.revision !== revision

  return (
    <section className={styles['section']} aria-label={m.title} data-sim-colours={mode}>
      {head}
      <SegmentedControl<SimColourMode>
        label={m.title}
        size="sm"
        options={SIM_COLOUR_MODES.map((v) => ({ value: v, label: m.modes[v] }))}
        value={mode}
        onValueChange={setMode}
      />
      {mode === 'deviation' ? (
        <ul className={styles['legend']} aria-label={m.legend}>
          <li>
            <Swatch colour="var(--danger)" />
            {m.overcut}
          </li>
          <li>
            <Swatch colour="var(--vp-dev-neutral)" />
            {m.onSize}
            <span className={styles['detail']}>{m.within(threshold)}</span>
          </li>
          <li>
            <Swatch colour="var(--info)" />
            {m.undercut}
          </li>
        </ul>
      ) : null}
      {mode === 'tool' ? (
        tools.length === 0 ? (
          <p className={styles['empty']}>{m.noTools}</p>
        ) : (
          <ul className={styles['legend']} aria-label={m.legend}>
            {tools.map((t) => (
              <li key={t.index}>
                <Swatch colour={`var(${toolToken(t.index)})`} />
                {t.name}
              </li>
            ))}
          </ul>
        )
      ) : null}
      <div className={styles['row']}>
        <div className={styles['buttons']}>
          <Button
            size="sm"
            disabled={running || plan === undefined}
            onClick={() => {
              if (plan !== undefined) void runCompare(plan.design.partId, revision)
            }}
          >
            {running ? m.comparing : m.compare}
          </Button>
        </div>
        {outdated ? <span className={styles['detail']}>{m.outdated}</span> : null}
      </div>
      {result === undefined ? null : (
        <dl
          className={styles['facts']}
          aria-label={m.statistics}
          data-outdated={outdated || undefined}
        >
          <dt>{m.stat.p95}</dt>
          <dd>{formatLength(result.stats.p95, units)}</dd>
          <dt>{m.stat.overcut}</dt>
          <dd>{formatLength(result.stats.overcutMax, units)}</dd>
          <dt>{m.stat.undercut}</dt>
          <dd>{formatLength(result.stats.undercutMax, units)}</dd>
          <dt>{m.stat.areaOver}</dt>
          <dd>{areaText(result.stats.areaOver, units)}</dd>
          <dt>{m.stat.regions}</dt>
          <dd>{result.regions.length + (result.more ?? 0) - (result.planned ?? 0)}</dd>
        </dl>
      )}
      {compare?.error ? <ErrorMessage error={compare.error} /> : null}
    </section>
  )
}

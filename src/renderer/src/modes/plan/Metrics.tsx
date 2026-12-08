// Stock model SM-11: the optimisation metrics in Plan. Per operation under the Passes tab's
// toolpath numbers (`OperationMetrics`: the operation's column and, with a roughing pass, its
// roughing operation's beside it), per plan in the summary's Metrics group (`PlanMetricsGroup`).
// Numbers only; what they mean is under the (i). The values come from main (`usePlanMetrics`),
// one source with `plan_get`'s `metrics`.
// Doc: docs/architecture/stock-model.md#optimisation-metrics-sm-11
import type { OperationMetrics as OpMetrics, PlanMetrics } from '../../../../core/plan/metrics'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import type { UnitSystem } from '../../../../core/project/document'
import { formatDuration, formatPathLength, planMessages } from '../../messages/plan'
import { planTip } from '../../messages/plan-help'
import { InspectorGroup, LabelInfo, StatusChip } from '../../ui'
import styles from './Metrics.module.css'
import { usePlanMetrics } from './usePlanMetrics'

const m = planMessages.metrics

/** A share 0–1 as a percentage: one decimal under 10 %. */
export function metricShare(x: number): string {
  const p = Math.max(0, x) * 100
  return `${p < 10 ? +p.toFixed(1) : Math.round(p)} %`
}

const group = (n: number) => Math.round(n).toLocaleString('en-US').replace(/,/g, ' ')

/** A volume (mm³): mm³ under 10 000, else cm³; in³ in inch projects. */
export function metricVolume(mm3: number, units: UnitSystem): string {
  const sign = mm3 < 0 ? '−' : ''
  const v = Math.abs(mm3)
  if (units === 'inch') return `${sign}${+(v / 16387.064).toFixed(2)} in³`
  return v < 10_000 ? `${sign}${group(v)} mm³` : `${sign}${+(v / 1000).toFixed(1)} cm³`
}

/** A removal rate (mm³/min): cm³/min from 1 000; in³/min in inch projects. */
export function metricRate(mm3: number, units: UnitSystem): string {
  if (units === 'inch') return `${+(mm3 / 16387.064).toFixed(2)} in³/min`
  return mm3 < 1000 ? `${group(mm3)} mm³/min` : `${+(mm3 / 1000).toFixed(1)} cm³/min`
}

type Shown = Omit<OpMetrics, 'planOperationId'> & {
  readonly leftover?: PlanMetrics['plan']['leftover']
}

interface Row {
  readonly key: string
  readonly label: string
  readonly value: (x: Shown) => React.ReactNode
  /** A share 0–1 drawn as a bar behind the value. */
  readonly bar?: (x: Shown) => number | undefined
}

const deg = (x: number) => `${+x.toFixed(0)}°`

function rows(units: UnitSystem, plan: boolean): Row[] {
  return [
    {
      key: 'air',
      label: m.air,
      value: (x) =>
        x.air === null
          ? undefined
          : `${metricShare(x.air.share)} · ${formatPathLength(x.air.air, units)} · ${formatDuration(x.air.seconds)}`,
      bar: (x) => x.air?.share,
    },
    {
      key: 'removed',
      label: m.removed,
      value: (x) => (x.removed === null ? undefined : metricVolume(x.removed, units)),
    },
    ...(plan
      ? [
          {
            key: 'leftover',
            label: m.leftover,
            value: (x: Shown) =>
              x.leftover == null
                ? undefined
                : `${metricVolume(x.leftover.volume, units)} · ${metricShare(Math.abs(x.leftover.share))}`,
          },
        ]
      : [
          {
            key: 'load',
            label: m.load,
            value: (x: Shown) =>
              x.load === null
                ? undefined
                : `${metricRate(x.load.mean, units)} · ${m.cv(x.load.cv.toFixed(2))}`,
          },
        ]),
    {
      key: 'engagement',
      label: m.engagement,
      value: (x) => {
        const e = x.engagement
        if (e === null) return undefined
        const text = plan
          ? `${deg(e.max)} / ${deg(e.limit)}`
          : `${deg(e.mean)} · ${deg(e.p95)} · ${deg(e.max)} / ${deg(e.limit)}`
        return e.over > 0 ? (
          <>
            {text} <StatusChip tone="warning">{m.over(metricShare(e.over))}</StatusChip>
          </>
        ) : (
          text
        )
      },
    },
    {
      key: 'turns',
      label: m.turns,
      value: (x) => `${x.turns} · ${m.perMetre(String(+x.turnsPerMetre.toFixed(1)))}`,
    },
    { key: 'arcs', label: m.arcs, value: (x) => metricShare(x.arcShare), bar: (x) => x.arcShare },
    ...(plan
      ? [{ key: 'retracts', label: m.retracts, value: (x: Shown) => String(x.retracts) }]
      : []),
    {
      key: 'stayDown',
      label: m.stayDown,
      value: (x) => (x.stayDown === null ? undefined : metricShare(x.stayDown)),
      bar: (x) => x.stayDown ?? undefined,
    },
  ]
}

function MetricsTable({
  columns,
  units,
  plan,
  label,
}: {
  columns: readonly { readonly name?: string; readonly values: Shown }[]
  units: UnitSystem
  plan: boolean
  label: string
}): React.JSX.Element {
  const named = columns.length > 1
  return (
    <table
      className={styles['table']}
      aria-label={label}
      data-metrics={plan ? 'plan' : 'operation'}
    >
      {named ? (
        <thead>
          <tr>
            <td />
            {columns.map((c, i) => (
              <th key={i} scope="col">
                {c.name}
              </th>
            ))}
          </tr>
        </thead>
      ) : null}
      <tbody>
        {rows(units, plan).map((r) => {
          const cells = columns.map((c) => r.value(c.values))
          if (cells.every((v) => v === undefined)) return null
          return (
            <tr key={r.key} data-metric={r.key}>
              <th scope="row">{r.label}</th>
              {columns.map((c, i) => {
                const share = r.bar?.(c.values)
                return (
                  <td key={i} className={i > 0 ? styles['muted'] : undefined}>
                    {share === undefined ? null : (
                      <span className={styles['bar']} aria-hidden="true">
                        <span style={{ width: `${Math.min(1, Math.max(0, share)) * 100}%` }} />
                      </span>
                    )}
                    {cells[i] ?? '–'}
                  </td>
                )
              })}
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/** The truth's state as a chip: measuring, not generated, not measured; outdated. */
function TruthChip({ metrics }: { metrics: PlanMetrics }): React.JSX.Element | null {
  if (metrics.truth === 'pending') return <StatusChip tone="busy">{m.measuring}</StatusChip>
  if (metrics.truth === 'waiting') return <StatusChip>{m.waiting}</StatusChip>
  if (metrics.truth === 'failed') return <StatusChip tone="warning">{m.failed}</StatusChip>
  return metrics.outdated ? <StatusChip>{m.outdated}</StatusChip> : null
}

const shownOf = ({ planOperationId: _, ...rest }: OpMetrics): Shown => rest

/** The operation's metrics under the Passes tab's toolpath numbers; nothing until it has them. */
export function OperationMetrics({
  plan,
  planOperationId,
  units,
}: {
  plan: PlanDTO
  planOperationId: string
  units: UnitSystem
}): React.JSX.Element | null {
  const metrics = usePlanMetrics(plan)
  const own = metrics?.operations.find((o) => o.planOperationId === planOperationId)
  const rough = metrics?.operations.find((o) => o.planOperationId === `${planOperationId}_rough`)
  if (metrics === undefined || (own === undefined && rough === undefined)) return null
  const columns = [
    ...(own === undefined
      ? []
      : [{ name: planMessages.workbench.stats.operation, values: shownOf(own) }]),
    ...(rough === undefined ? [] : [{ name: m.rough, values: shownOf(rough) }]),
  ]
  return (
    <div className={styles['block']} data-operation-metrics={metrics.truth}>
      <div className={styles['head']}>
        <LabelInfo
          as="span"
          className={styles['title']}
          label={planMessages.about(m.about)}
          info={planTip('metrics', m.hint)}
        >
          {m.title}
        </LabelInfo>
        <TruthChip metrics={metrics} />
      </div>
      <MetricsTable columns={columns} units={units} plan={false} label={m.title} />
    </div>
  )
}

/** The plan's metrics in the summary (nothing selected): the program's sums and the leftover. */
export function PlanMetricsGroup({
  plan,
  units,
}: {
  plan: PlanDTO
  units: UnitSystem
}): React.JSX.Element | null {
  const metrics = usePlanMetrics(plan)
  if (metrics === undefined || metrics.operations.length === 0) return null
  return (
    <InspectorGroup
      title={m.title}
      info={planTip('planMetrics', `${m.planHint} ${m.hint}`)}
      meta={<TruthChip metrics={metrics} />}
      data-plan-metrics={metrics.truth}
    >
      <MetricsTable
        columns={[{ values: { ...metrics.plan, load: null } }]}
        units={units}
        plan
        label={m.title}
      />
    </InspectorGroup>
  )
}

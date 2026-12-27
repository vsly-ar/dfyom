// Hardening DF257: the shown pass's toolpath numbers under its params in the Passes tab (and the
// operation's beside them when it has more than one pass): time, the serial wait (DF1043), cut and
// rapid length, levels, plunges and ramps, retracts, holes, and the tool-tip extent per axis in
// work coordinates.
// Doc: docs/plans/proposal-plan-workbench.md#pass-stats-df257
import { toolpathInfo, type ToolpathInfo } from '../../../../../core/toolpath/info'
import type { Toolpath } from '../../../../../core/toolpath/model'
import type { UnitSystem } from '../../../../../core/project/document'
import { formatDuration, planMessages } from '../../../messages/plan'
import { planTip } from '../../../messages/plan-help'
import { LabelInfo, StatusChip } from '../../../ui'
import styles from './Workbench.module.css'

const m = planMessages.workbench.stats

/** A length rounded to 0.01 mm (0.0001 in), its unit after. */
export function statLength(mm: number, units: UnitSystem, unit = true): string {
  const v = units === 'mm' ? mm : mm / 25.4
  const d = units === 'mm' ? 2 : 4
  const t = (Math.abs(v) < 0.5 * 10 ** -d ? 0 : v)
    .toFixed(d)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '')
    .replace(/^-/, '−')
  return unit ? `${t} ${units === 'mm' ? 'mm' : 'in'}` : t
}

type Row = { key: string; label: string; value: (i: ToolpathInfo) => string | undefined }

const rows = (units: UnitSystem): Row[] => [
  { key: 'time', label: m.time, value: (i) => formatDuration(i.seconds) },
  // DF1043: only when the serial link would hold the machine up (rounds to 1 s or more)
  {
    key: 'serialWait',
    label: m.serialWait,
    value: (i) =>
      i.starvedSeconds !== undefined && i.starvedSeconds >= 0.5
        ? `+${formatDuration(i.starvedSeconds)}`
        : undefined,
  },
  { key: 'cut', label: m.cut, value: (i) => statLength(i.cutLength, units) },
  { key: 'rapid', label: m.rapid, value: (i) => statLength(i.rapidLength, units) },
  { key: 'levels', label: m.levels, value: (i) => (i.levels > 0 ? String(i.levels) : undefined) },
  {
    key: 'entries',
    label: m.entries,
    value: (i) => (i.plunges + i.ramps > 0 ? `${i.plunges} · ${i.ramps}` : undefined),
  },
  { key: 'retracts', label: m.retracts, value: (i) => String(i.retracts) },
  { key: 'holes', label: m.holes, value: (i) => (i.holes > 0 ? String(i.holes) : undefined) },
  ...(['X', 'Y', 'Z'] as const).map((a, k) => ({
    key: a,
    label: a,
    value: (i: ToolpathInfo) =>
      `${statLength(i.lo[k]!, units, false)} … ${statLength(i.hi[k]!, units)}`,
  })),
]

interface Numbers {
  readonly whole: ToolpathInfo | undefined
  readonly pass: ToolpathInfo | undefined
  /** DF1402: the toolpath is there and the shown pass has no cut in it. */
  readonly empty: boolean
}

/**
 * The numbers of the shown pass and of the whole toolpath. `passType` undefined: the toolpath is
 * the pass's own. A toolpath that names no passes is the shown one's as a whole. Kept with the
 * toolpath, which never changes: each selection asks for them, twice (DF1501).
 */
export function numbersOf(toolpath: Toolpath, passType: string | undefined): Numbers {
  let kept = keptNumbers.get(toolpath)
  if (kept === undefined) keptNumbers.set(toolpath, (kept = new Map()))
  let numbers = kept.get(passType)
  if (numbers === undefined) kept.set(passType, (numbers = countNumbers(toolpath, passType)))
  return numbers
}
const keptNumbers = new WeakMap<Toolpath, Map<string | undefined, Numbers>>()

function countNumbers(toolpath: Toolpath, passType: string | undefined): Numbers {
  const whole = toolpathInfo(toolpath)
  const named = toolpath.passes.some((p) => p.passId !== undefined)
  const pass = passType === undefined || !named ? whole : toolpathInfo(toolpath, passType)
  const empty = pass === undefined || (pass.cutLength < 1e-6 && pass.holes === 0)
  return { whole, pass: empty ? undefined : pass, empty }
}

/**
 * DF893 PR3: the closed Stats accordion's summary: the shown pass's time ("Not generated" without
 * a toolpath, "Nothing to cut" where the pass has no cut in it, "Outdated" beside either).
 */
export function passStatsSummary(
  toolpath: Toolpath | null | undefined,
  passType: string | undefined,
  outdated: boolean,
): string {
  if (toolpath == null) return m.notGenerated
  const { pass } = numbersOf(toolpath, passType)
  const text = pass === undefined ? m.empty : formatDuration(pass.seconds)
  return outdated ? `${text} · ${m.outdated}` : text
}

export function PassStats({
  toolpath,
  passType,
  outdated,
  units,
}: {
  /** The operation's toolpath; none: not generated yet. */
  toolpath: Toolpath | null | undefined
  /** The shown pass's type (its passes of the toolpath); undefined: the toolpath is its own. */
  passType: string | undefined
  outdated: boolean
  units: UnitSystem
}): React.JSX.Element {
  const { whole, pass, empty } =
    toolpath == null
      ? { whole: undefined, pass: undefined, empty: false }
      : numbersOf(toolpath, passType)
  const title = (
    <LabelInfo
      as="span"
      className={styles['statsTitle']}
      label={planMessages.about(m.about)}
      info={planTip('passStats', empty ? `${m.emptyHint} ${m.hint}` : m.hint)}
    >
      {m.title}
    </LabelInfo>
  )
  // the operation's column only when the pass is not all of it
  const both = whole !== undefined && (pass?.cutLength ?? 0) < whole.cutLength - 1e-6
  const shown = pass !== undefined || both
  return (
    <div className={styles['stats']} data-pass-stats="">
      <div className={styles['statsHead']}>
        {title}
        {toolpath == null ? <StatusChip>{m.notGenerated}</StatusChip> : null}
        {empty ? <StatusChip>{m.empty}</StatusChip> : null}
        {toolpath != null && outdated ? <StatusChip>{m.outdated}</StatusChip> : null}
      </div>
      {!shown ? null : (
        <table className={styles['statsTable']} aria-label={m.about}>
          {both ? (
            <thead>
              <tr>
                <td />
                <th scope="col">{m.pass}</th>
                <th scope="col">{m.operation}</th>
              </tr>
            </thead>
          ) : null}
          <tbody>
            {rows(units).map((r) => {
              const a = pass === undefined ? undefined : r.value(pass)
              const b = both ? r.value(whole) : undefined
              if (a === undefined && b === undefined) return null
              return (
                <tr key={r.key} data-stat={r.key}>
                  <th scope="row">{r.label}</th>
                  <td>{a ?? '–'}</td>
                  {both ? <td className={styles['muted']}>{b ?? '–'}</td> : null}
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </div>
  )
}

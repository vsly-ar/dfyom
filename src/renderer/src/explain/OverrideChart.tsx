// Hardening DF228 RL5: the Overrides › Feed and Spindle (i)'s `chart`: what an override does to
// the running program's feed or speed over the controller's range (GRBL 10–200 %): the actual value
// as a line, the range the slider allows (`overrideCap`, the same function the slider uses, so the
// "Max 133 %" here is the slider's), the machine's maximum as a band above it and the override now.
// Without a running program the chart is the strip of the allowed range.
// Doc: docs/conventions/info-tips.md#adoption (Overrides)
import type { UnitSystem } from '../../../core/project/document'
import { overrideCap, type OverrideKind } from '../../../core/run/override'
import { explainMessages } from '../messages/explain'
import { Chart, niceDomain, type ChartMark } from '../ui/explain'
import { feed, feedUnit } from './format'

const m = explainMessages.overrides
const INCH = 25.4

export interface OverrideChartInput {
  readonly which: OverrideKind
  /** The controller's override range (%). */
  readonly range: { readonly min: number; readonly max: number }
  /** The running program's feed (mm/min) or speed (rpm); undefined: none. */
  readonly programmed: number | undefined
  readonly machineMax: number | undefined
  readonly machineMin?: number | undefined
  /** The override now (%), as the controller reports it. */
  readonly value: number | undefined
}

/** The chart's marks and y axis, in display units (pure: tested without React). */
export function overrideMarks(
  p: OverrideChartInput,
  units: UnitSystem,
): { marks: ChartMark[]; y?: { min: number; max: number; unit: string; title: string } } {
  const cap = overrideCap(p.range, p.programmed, p.machineMax, p.machineMin)
  const shown = (v: number) =>
    p.which === 'feed' && units === 'inch' ? Number((v / INCH).toFixed(1)) : Math.round(v)
  const marks: ChartMark[] = [
    { kind: 'band', from: cap.min, to: cap.max, label: m.allowed, tone: 'accent' },
  ]
  let y: { min: number; max: number; unit: string; title: string } | undefined
  if (p.programmed !== undefined && p.programmed > 0) {
    const programmed = p.programmed
    const at = (pct: number): readonly [number, number] => [pct, shown((programmed * pct) / 100)]
    const top = Math.max(at(p.range.max)[1], p.machineMax === undefined ? 0 : shown(p.machineMax))
    const [, max] = niceDomain([0, top], 4)
    y = {
      min: 0,
      max,
      unit: p.which === 'feed' ? feedUnit(units) : explainMessages.units.rpm,
      title: m.actual,
    }
    if (p.machineMax !== undefined && shown(p.machineMax) < max)
      marks.push({
        kind: 'band',
        axis: 'y',
        from: shown(p.machineMax),
        to: max,
        label: m.overMax,
        tone: 'danger',
      })
    marks.push({
      kind: 'line',
      points: [at(p.range.min), at(100), at(p.range.max)],
      label: p.which === 'feed' ? m.feedLine : m.spindleLine,
      tone: 'muted',
    })
  }
  if (cap.by === 'machine')
    marks.push({ kind: 'marker', at: cap.max, label: m.max, tone: 'danger' })
  if (cap.floorBy === 'machine')
    marks.push({ kind: 'marker', at: cap.min, label: m.min, tone: 'danger' })
  if (p.value !== undefined) marks.push({ kind: 'marker', at: p.value, label: m.now })
  return y === undefined ? { marks } : { marks, y }
}

export function OverrideChart({
  input,
  units,
}: {
  input: OverrideChartInput
  units: UnitSystem
}): React.JSX.Element {
  const { marks, y } = overrideMarks(input, units)
  const unit = input.which === 'feed' ? feedUnit(units) : explainMessages.units.rpm
  const show = (v: number) => (input.which === 'feed' ? feed(v, units) : String(Math.round(v)))
  const cap = overrideCap(input.range, input.programmed, input.machineMax, input.machineMin)
  const label = m.alt({
    which: input.which,
    programmed:
      input.programmed !== undefined && input.programmed > 0 ? show(input.programmed) : undefined,
    unit,
    min: cap.min,
    max: cap.max,
    now: input.value,
    machineMax: input.machineMax === undefined ? undefined : show(input.machineMax),
  })
  return (
    <Chart
      label={label}
      x={{ min: input.range.min, max: input.range.max, unit: '%', title: m.feedAxis }}
      {...(y === undefined ? {} : { y })}
      marks={marks}
    />
  )
}

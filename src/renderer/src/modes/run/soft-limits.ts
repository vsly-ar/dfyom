// What a soft-limit finding of `run.job.check` says, in the project's unit: for the pre-flight's row,
// its refusal (DF259) and the cut's findings beside an air pass.
// Doc: docs/modes/run-air-pass.md#checks
import type { UnitSystem } from '../../../../core/project/document'
import { runMessages } from '../../messages/run'
import { formatLength } from './machine-state'
import type { SoftLimitFinding } from './run-store'

const AXIS_KEYS = { x: 'x', y: 'y', z: 'z' } as const
const axisKey = (f: SoftLimitFinding): 'x' | 'y' | 'z' | undefined =>
  AXIS_KEYS[String(f.params['axis'] ?? '') as keyof typeof AXIS_KEYS]

/** A finding as a sentence: the program's and the travel's ends on an axis, or its own cause. */
export function softLimitText(f: SoftLimitFinding, units: UnitSystem): string {
  const m = runMessages.preflight
  const len = (v: number | string | undefined) => formatLength(Number(v), units)
  const unit = runMessages.dro.units[units]
  const p = f.params
  const axis = String(p['axis'] ?? '').toUpperCase()
  if (f.rule === 'toolChangeLow')
    return m.toolChangeLow(len(p['toolChangeZ']), len(p['clearanceZ']), unit)
  if (f.rule === 'workArea')
    return m.softLimitsArea(
      axis,
      len(p['min']),
      len(p['max']),
      len(p['areaMin']),
      len(p['areaMax']),
      unit,
    )
  return m.softLimitsAxis(
    axis,
    len(p['min']),
    len(p['max']),
    len(p['rangeMin'] ?? -Number(p['travel'])),
    len(p['rangeMax'] ?? 0),
    unit,
  )
}

/**
 * DF259: the axes `softLimit` findings refuse the run on, compact: the overrun past an end and
 * the zero's move, or how much longer than the travel the program is.
 */
export function refusalLines(findings: readonly SoftLimitFinding[], units: UnitSystem): string[] {
  const r = runMessages.preflight.refusal
  const unit = runMessages.dro.units[units]
  const len = (v: number) => formatLength(v, units)
  return findings.flatMap((f) => {
    const key = axisKey(f)
    if (f.rule !== 'softLimit' || key === undefined) return []
    const A = key.toUpperCase()
    const shift = f.params['shift']
    const span = Number(f.params['span'])
    const room = Number(f.params['rangeMax']) - Number(f.params['rangeMin'])
    if (typeof shift === 'number' && shift !== 0) {
      // past the high end: the zero moves towards −
      const high = shift < 0
      const by = len(Math.abs(shift))
      return [r.past(A, by, unit, r.ends[key][high ? 1 : 0], by, r.ways[key][high ? 0 : 1])]
    }
    if (Number.isFinite(span - room) && span > room) return [r.tooLong(A, len(span - room), unit)]
    return []
  })
}

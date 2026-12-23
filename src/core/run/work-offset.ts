/**
 * DF1205: offsets the controller adds to the work zero (G54): `G92` and the tool length (`G43.1`).
 * DFYOM never sets one, so an active one is left over from elsewhere and shifts the whole cut: a
 * run, a work zero and a probe refuse it until it is cleared.
 * Doc: docs/modes/run-machine.md#leftover-offsets-df1205
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import type { WorkSystem } from './console-effect'
import type { Vec3 } from './grbl/emulator/planner'

/** The active ones (mm); a missing one is zero. */
export interface WorkOffset {
  readonly g92?: Vec3
  readonly toolLength?: Vec3
}

/** Below the reports' last digit (0.001 mm, 0.0001 in). */
const ZERO_MM = 5e-4

/**
 * The active offsets of a `$#` reply (`parseParameters`), undefined when there are none. A
 * controller that does not print `G92` or `TLO` has none.
 */
export function activeOffset(params: ReadonlyMap<string, Vec3>): WorkOffset | undefined {
  const active = (tag: string): Vec3 | undefined => {
    const v = params.get(tag)
    return v?.some((x) => Math.abs(x) > ZERO_MM) === true ? v : undefined
  }
  const g92 = active('G92')
  const toolLength = active('TLO')
  if (g92 === undefined && toolLength === undefined) return undefined
  return {
    ...(g92 === undefined ? {} : { g92 }),
    ...(toolLength === undefined ? {} : { toolLength }),
  }
}

/** G55–G59 by name; the ones left out are zero. */
export type WorkSystems = Partial<Record<Exclude<WorkSystem, 'G54'>, Vec3>>

/** The work systems beside G54 of a `$#` reply that are not zero. */
export function otherSystems(params: ReadonlyMap<string, Vec3>): WorkSystems {
  const out: WorkSystems = {}
  for (const g of ['G55', 'G56', 'G57', 'G58', 'G59'] as const) {
    const v = params.get(g)
    if (v?.some((x) => x !== 0) === true) out[g] = v
  }
  return out
}

/** The lines that clear `o`. */
export const clearLines = (o: WorkOffset): readonly string[] => [
  ...(o.g92 === undefined ? [] : ['G92.1']),
  ...(o.toolLength === undefined ? [] : ['G49']),
]

const AXES = ['X', 'Y', 'Z'] as const
const axesText = (v: Vec3): string =>
  AXES.flatMap((a, i) => {
    const x = v[i] ?? 0
    return Math.abs(x) > ZERO_MM ? [`${a} ${x.toFixed(3)}`] : []
  }).join(' ')

/** `G92 (X 5.000 mm) and tool length (Z -3.200 mm)`. */
const offsetText = (o: WorkOffset): string =>
  [
    ...(o.g92 === undefined ? [] : [`G92 (${axesText(o.g92)} mm)`]),
    ...(o.toolLength === undefined ? [] : [`tool length (${axesText(o.toolLength)} mm)`]),
  ].join(' and ')

/** Refuses while an offset is active: `run.state`, rule `workOffsetActive`; its issue names the command. */
export function noWorkOffset(
  o: WorkOffset | undefined,
  state: string,
  where: string,
): AppResult<void> {
  if (o === undefined) return Ok(undefined)
  return fail(
    'run.state',
    `the controller has a leftover offset: ${offsetText(o)}; clear it first`,
    {
      where,
      data: { state, workOffset: o },
      issues: [{ path: [], rule: 'workOffsetActive', message: 'run.workOffset.clear clears it' }],
    },
  )
}

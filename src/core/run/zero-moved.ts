/**
 * Whether the work zero (G54, machine coordinates) moved since a run (hardening DF1234): the
 * recovery panel's comparison, also used by the pre-flight of a start that goes on with a stopped
 * run's piece. Z is left out there: every tool sets it anew. Pure, headless.
 * Doc: docs/modes/run-recovery.md#a-work-zero-moved-since-the-stop-hardening-df1234
 */
import { z } from 'zod'
import { Vec3Schema } from './host/protocol'
import type { Vec3 } from './grbl/emulator/planner'
import type { OperationRecord } from './operation-record'

/** Less is a rounding of the controller's reports or of a typed value, not another place (mm). */
export const ZERO_MOVED_MM = 0.01

export const ZeroMovedSchema = z.object({
  /** DF1692: it moved during the run, wherever it is now (then maybe on no axis). */
  inRun: z.literal(true).optional(),
  /** How far the axis moved (now − then, mm); absent: not moved. */
  x: z.number().optional(),
  y: z.number().optional(),
  z: z.number().optional(),
  /** The work zero that puts the program where the run cut. */
  run: Vec3Schema,
})
export type ZeroMoved = z.output<typeof ZeroMovedSchema>

/** The axes on which `now` is another work zero than `run`; undefined: the same. */
export function zeroMoved(
  now: readonly [number, number, number],
  run: readonly [number, number, number],
  axes: readonly ('x' | 'y' | 'z')[] = ['x', 'y', 'z'],
): ZeroMoved | undefined {
  const by = (['x', 'y', 'z'] as const).flatMap((a, i) => {
    const d = now[i]! - run[i]!
    return axes.includes(a) && Math.abs(d) > ZERO_MOVED_MM + 1e-9 ? [[a, d] as const] : []
  })
  return by.length === 0 ? undefined : { ...Object.fromEntries(by), run: [...run] as Vec3 }
}

/**
 * The X/Y zero moved since the last run cut, for a start that goes on with its piece. `zeroAt`:
 * where the plan has the zero on the setup's stock now: a plan whose zero was put elsewhere and
 * set there leaves the stock where it was. Nothing when the run cut nothing. Always when it moved
 * during the run (`OperationRecord.zeroMoved`): what was cut before that lies elsewhere.
 */
export function zeroMovedSince(
  record: OperationRecord | undefined,
  now: readonly [number, number, number],
  serial: boolean,
  zeroAt: readonly [number, number] = [0, 0],
): ZeroMoved | undefined {
  const run = cutZero(record, serial, zeroAt)
  if (run === undefined) return undefined
  const moved = zeroMoved(now, run, ['x', 'y'])
  return record?.zeroMoved === true ? { ...(moved ?? { run }), inRun: true } : moved
}

/** The work zero the last run cut at, for the plan as it is now; undefined when it cut nothing. */
export function cutZero(
  record: OperationRecord | undefined,
  serial: boolean,
  zeroAt: readonly [number, number] = [0, 0],
): Vec3 | undefined {
  if (record?.workZero === undefined || (record.real === true) !== serial) return undefined
  const cut = record.operations.some((e) =>
    ['done', 'stopped', 'completedStopped'].includes(e.status),
  )
  if (!cut) return undefined
  const [x, y, z] = record.workZero
  const [ax, ay] = record.zeroAt ?? zeroAt
  return [x + zeroAt[0] - ax, y + zeroAt[1] - ay, z]
}

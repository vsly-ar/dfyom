/**
 * Where a machine's Z zero lies after a run left it on a surface below the stock top (DF1558). The
 * controller keeps G54 Z over a new connection and a restart, but not which surface it is on: the
 * app keeps the level together with the G54 Z it belonged to and takes it again only while the
 * controller still has that G54 Z. Otherwise the level is not known, and nothing is reckoned from
 * the stock top until Z zero is set again.
 * Doc: docs/modes/z-reference.md#the-zero-level-over-connections-df1558
 */
import { z } from 'zod'
import { fail, Ok, type AppResult } from '../../shared/result'
import { toolChangeOnLine, zeroLevelAt, type SenderProgram } from './grbl/sender'
import { markerOf } from './recovery'
import { SpindleMachineSchema, type SpindleMachine } from './spindle-tool'

export const ZERO_LEVEL_FORMAT = 1
/** A G54 Z read again is the same: within the reports' last digit (mm). */
export const SAME_G54_MM = 1e-3
/** Machines remembered; the one written longest ago goes first. */
const MOST_MACHINES = 20

const KeptZeroLevelSchema = z.object({
  machine: SpindleMachineSchema,
  /** The controller's G54 Z (mm, machine) while Z0 was on that surface. */
  workZeroZ: z.number().finite(),
  /** The surface's level (mm, setup frame, < 0). */
  level: z.number().finite().negative(),
  /** Its name as the program gave it. */
  surface: z.string().max(500).exactOptional(),
  /** ISO time of the change. */
  at: z.string().max(40),
})
export type KeptZeroLevel = Readonly<z.output<typeof KeptZeroLevelSchema>>

/** `<appData>/zero-level.json`: only machines whose Z zero is on a lower surface. */
export const ZeroLevelFileSchema = z.object({
  format: z.literal(ZERO_LEVEL_FORMAT),
  machines: z.array(KeptZeroLevelSchema).max(MOST_MACHINES),
})

/** Main's store (src/main/persistence/zero-level.ts); `save` never blocks and never throws. */
export interface ZeroLevelPort {
  /** As the last session left them. */
  readonly kept: readonly KeptZeroLevel[]
  save(kept: readonly KeptZeroLevel[]): void
}

/**
 * Whether a record is this machine's: its library entry or its cable is the same. One of them may
 * change (another port, a machine added again) and a wrong match costs only a new Z zero.
 */
const same = (a: SpindleMachine, b: SpindleMachine): boolean => a.id === b.id || a.link === b.link

export const keptFor = (
  kept: readonly KeptZeroLevel[],
  machine: SpindleMachine,
): KeptZeroLevel | undefined => kept.find((k) => same(k.machine, machine))

/** What a status says of the Z zero. */
export interface ZeroNow {
  readonly workZero: readonly number[]
  readonly zeroLevel?: number | undefined
  readonly zeroSurface?: string | undefined
  readonly zeroLevelUnknown?: true | undefined
}

/**
 * The records after a status of `machine`; the same array when nothing changed. While the level is
 * not known the old record stays: a later connection must not take the stock top either.
 */
export function followZeroLevel(
  kept: readonly KeptZeroLevel[],
  machine: SpindleMachine,
  now: ZeroNow,
  at: string,
): readonly KeptZeroLevel[] {
  if (now.zeroLevelUnknown === true) return kept
  const level = now.zeroLevel ?? 0
  const workZeroZ = now.workZero[2]!
  const was = keptFor(kept, machine)
  if (level >= 0) return was === undefined ? kept : kept.filter((k) => !same(k.machine, machine))
  if (was !== undefined && was.level === level && was.workZeroZ === workZeroZ) return kept
  return [
    {
      ...{ machine, workZeroZ, level, at },
      ...(now.zeroSurface === undefined ? {} : { surface: now.zeroSurface }),
    },
    ...kept.filter((k) => !same(k.machine, machine)),
  ].slice(0, MOST_MACHINES)
}

/**
 * Refuses what reckons from the stock top while the level of the Z zero is not known
 * (`run.state`, rule `zeroLevelUnknown`).
 */
export function stockTopKnown(
  now: Pick<ZeroNow, 'zeroLevelUnknown'>,
  where: string,
): AppResult<void> {
  if (now.zeroLevelUnknown !== true) return Ok(undefined)
  const message = 'the surface the Z zero is on is not known: set Z zero again'
  return fail('run.state', message, {
    where,
    issues: [{ path: ['workZero', 'z'], rule: 'zeroLevelUnknown', message }],
  })
}

const below = (level: number): string =>
  level > -SAME_G54_MM ? 'the stock top' : `a surface ${(-level).toFixed(2)} mm below the stock top`

/** The surface the live Z zero is on, in words. */
export const zeroSurfaceText = (now: Pick<ZeroNow, 'zeroLevel' | 'zeroSurface'>): string =>
  now.zeroSurface ?? below(now.zeroLevel ?? 0)

/** A surface Z0 has to be on: its level (mm, ≤ 0) and its name. */
export interface NeededZero {
  readonly level: number
  readonly surface: string
}

/**
 * The surface the tool a program starts with is zeroed on, when it does not wait for that tool: it
 * cuts with the Z zero as it is. Undefined: it waits, or is no DFYOM program.
 */
export function startZero(
  program: Pick<SenderProgram, 'lines' | 'toolChanges'>,
): NeededZero | undefined {
  const { lines } = program
  const planned = program.toolChanges?.[0]
  // a file's are only in its text
  const i = planned?.line ?? lines.findIndex((l, k) => markerOf(l, lines[k + 1]) !== undefined) + 1
  const pauses = planned?.pauses ?? markerOf(lines[i - 1] ?? '', lines[i])?.pauses
  if (pauses !== false) return undefined
  const level = zeroLevelAt(program, i)
  const named = toolChangeOnLine(lines, i)?.surface
  const plane = lines.slice(0, i).some((l) => l.startsWith('(Tilt: '))
  return { level, surface: named ?? (level === 0 && plane ? 'the plane' : below(level)) }
}

/**
 * Refuses a start that would cut at once with the Z zero on a lower surface than the first tool
 * needs, or on one not known: every cut would go that much deeper (`run.state`, rule
 * `zeroLevelOther`, or `zeroLevelUnknown`).
 */
export function zeroRightFor(
  needed: NeededZero | undefined,
  now: Pick<ZeroNow, 'zeroLevel' | 'zeroSurface' | 'zeroLevelUnknown'>,
  where: string,
): AppResult<void> {
  if (needed === undefined) return Ok(undefined)
  const known = stockTopKnown(now, where)
  if (known.isErr()) return known
  const deeper = needed.level - (now.zeroLevel ?? 0)
  if (deeper < SAME_G54_MM) return Ok(undefined)
  const on = zeroSurfaceText(now)
  const message = `Z0 is on ${on}; the first tool needs it on ${needed.surface}: set Z zero again`
  return fail('run.state', message, {
    where,
    issues: [
      {
        path: ['workZero', 'z'],
        rule: 'zeroLevelOther',
        message,
        params: { deeper, on, needed: needed.surface },
      },
    ],
  })
}

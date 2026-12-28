/**
 * On which surface a machine's Z zero lies (DF1558). The controller keeps G54 Z over a new
 * connection and a restart, but not which surface it is on: the app keeps the level together with
 * the G54 Z it belonged to and takes it again only while the controller still has that G54 Z. Else
 * the level is not known, and nothing is reckoned from the stock top until Z zero is set again. The
 * other installed copies of the app keep theirs the same way, and the newest record counts (DF1571).
 * Doc: docs/modes/z-reference.md#the-zero-level-over-connections-df1558
 */
import { z } from 'zod'
import { fail, Ok, type AppResult } from '../../shared/result'
import type { ZeroAnyway, ZeroOther, ZeroTool } from './host/protocol'
import { isTiltLine, toolChangeOnLine, zeroLevelAt, type SenderProgram } from './grbl/sender'
import { markerOf } from './recovery'
import { SpindleMachineSchema, type SpindleMachine, type SpindleTool } from './spindle-tool'
import { otherZeroTool, type FirstTool } from './zero-tool'

export const ZERO_LEVEL_FORMAT = 1
/** A G54 Z read again is the same: within the reports' last digit (mm). */
export const SAME_G54_MM = 1e-3
/** Machines remembered; the one written longest ago goes first. */
const MOST_MACHINES = 20

const KeptZeroLevelSchema = z.object({
  machine: SpindleMachineSchema,
  /** The controller's G54 Z (mm, machine) while Z0 was on that surface. */
  workZeroZ: z.number().finite(),
  /** The surface's level (mm, setup frame, ≤ 0; 0: the stock top). */
  level: z.number().finite().nonpositive(),
  /** Its name as the program gave it. */
  surface: z.string().max(500).exactOptional(),
  /** ISO time of the change, always after the records of this machine seen then (`newestAt`). */
  at: z.iso.datetime(),
})
export type KeptZeroLevel = Readonly<z.output<typeof KeptZeroLevelSchema>>

/**
 * `<appData>/zero-level.json`. The first version with it (DF1558) has only `machines`, with levels
 * below 0, and would refuse the whole file for one at 0: those stand apart, where it skips them.
 */
export const ZeroLevelFileSchema = z.object({
  format: z.literal(ZERO_LEVEL_FORMAT),
  /** Zeros on a lower surface. */
  machines: z
    .array(KeptZeroLevelSchema.extend({ level: z.number().finite().negative() }))
    .max(MOST_MACHINES),
  /** Zeros on the stock top (DF1571). */
  onTop: z
    .array(KeptZeroLevelSchema.extend({ level: z.literal(0) }))
    .max(MOST_MACHINES)
    .exactOptional(),
  /** Records were lost (a damaged file): a machine without one here is not known. */
  lost: z.literal(true).exactOptional(),
})

/** The records of one copy of the app; `lost` also when its file cannot be read. */
export interface ZeroLevelSource {
  readonly machines: readonly KeptZeroLevel[]
  readonly lost?: true | undefined
}

/** Main's store (src/main/persistence/zero-level.ts); neither throws, `save` never blocks. */
export interface ZeroLevelPort {
  /** Read at every connection to a real machine: this copy's first, then the other copies'. */
  recall(): Promise<readonly ZeroLevelSource[]>
  /** This copy's; the other copies' files are never written. */
  save(kept: readonly KeptZeroLevel[]): void
}

/**
 * Whether a record is this machine's: its library entry or its cable is the same. One of them may
 * change (another port, a machine added again) and a wrong match costs only a new Z zero.
 */
const sameMachine = (a: SpindleMachine, b: SpindleMachine): boolean =>
  a.id === b.id || a.link === b.link

export const keptFor = (
  kept: readonly KeptZeroLevel[],
  machine: SpindleMachine,
): KeptZeroLevel | undefined => kept.find((k) => sameMachine(k.machine, machine))

/** What all copies of the app know of one machine's Z zero. */
export interface KnownZeros {
  /** The newest first. */
  readonly records: readonly KeptZeroLevel[]
  /** A copy may know more than can be read. */
  readonly lost: boolean
}

export function knownZeros(
  sources: readonly ZeroLevelSource[],
  machine: SpindleMachine,
): KnownZeros {
  const own = sources.map((s) => keptFor(s.machines, machine))
  return {
    records: own.filter((k) => k !== undefined).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    lost: sources.some((s, i) => s.lost === true && own[i] === undefined),
  }
}

/**
 * The level of the Z zero on a machine whose G54 Z is `workZeroZ`; undefined: not known. The newest
 * record says it while its G54 Z is still that one. Otherwise something else set G54 Z: after a zero
 * on a lower surface that is not known, after one on the stock top it stays the stock top (as with
 * no record at all), unless an older record fits after all or records were lost.
 */
export function zeroLevelFrom(
  records: readonly Pick<KeptZeroLevel, 'workZeroZ' | 'level' | 'surface'>[],
  lost: boolean,
  workZeroZ: number,
): Pick<KeptZeroLevel, 'level' | 'surface'> | undefined {
  const fits = records.map((k) => Math.abs(k.workZeroZ - workZeroZ) <= SAME_G54_MM)
  const newest = records[0]
  if (newest !== undefined && fits[0] === true) return newest
  if (lost || (newest?.level ?? 0) < 0) return undefined
  return records.some((k, i) => fits[i] === true && k.level < 0) ? undefined : { level: 0 }
}

/** What a status says of the Z zero. */
export interface ZeroNow {
  readonly workZero: readonly number[]
  readonly zeroLevel?: number | undefined
  readonly zeroSurface?: string | undefined
  readonly zeroLevelUnknown?: true | undefined
}

/**
 * The records after a status of `machine`; the same array when nothing changed. While the level is
 * not known the old record stays: a later connection must not take the stock top either. `at`: now
 * (epoch ms); `after`: the newest record of this machine seen in any copy, which the new one has to
 * follow whatever the clock says.
 */
export function followZeroLevel(
  kept: readonly KeptZeroLevel[],
  machine: SpindleMachine,
  now: ZeroNow,
  at: number,
  after?: string,
): readonly KeptZeroLevel[] {
  if (now.zeroLevelUnknown === true) return kept
  const level = now.zeroLevel ?? 0
  const workZeroZ = now.workZero[2]!
  const was = keptFor(kept, machine)
  if (was !== undefined && was.level === level && was.workZeroZ === workZeroZ) return kept
  const last = [was?.at, after].map((t) => (t === undefined ? 0 : Date.parse(t) + 1))
  return [
    {
      ...{ machine, workZeroZ, level, at: new Date(Math.max(at, ...last)).toISOString() },
      ...(now.zeroSurface === undefined ? {} : { surface: now.zeroSurface }),
    },
    ...kept.filter((k) => !sameMachine(k.machine, machine)),
  ].slice(0, MOST_MACHINES)
}

/** With which tool a machine's Z zero was set (DF1628). */
export interface ZeroSetWith {
  readonly machine: SpindleMachine
  /** The controller's G54 Z (mm, machine) this is about. */
  readonly workZeroZ: number
  /** Undefined: not known. */
  readonly tool?: SpindleTool | undefined
  /** DF1633: set while the app looked on, and no run has cut with it: the zero of the stock now. */
  readonly uncut?: true | undefined
}

/**
 * The same after a status with G54 Z `workZeroZ`, while it has not moved; else `now`, the tool in
 * at this moment. Kept in memory over runs and connections; after a restart the client takes the
 * tool on record while G54 Z is the one on record.
 */
export function followZeroTool(
  was: ZeroSetWith | undefined,
  machine: SpindleMachine,
  workZeroZ: number,
  now: SpindleTool | undefined,
): ZeroSetWith {
  const kept = was !== undefined && sameMachine(was.machine, machine)
  if (kept && Math.abs(was.workZeroZ - workZeroZ) <= SAME_G54_MM) return was
  return { machine, workZeroZ, tool: now, ...(now === undefined ? {} : { uncut: true as const }) }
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

/** What a start that cuts at once needs of the Z zero: the surface, and its first tool (DF1628). */
export interface StartZero extends NeededZero {
  readonly tool?: FirstTool | undefined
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
  return neededZero(lines, i, zeroLevelAt(program, i))
}

/** The surface at `level` the tool change on `line` asks for. */
export function neededZero(lines: readonly string[], line: number, level: number): NeededZero {
  const named = toolChangeOnLine(lines, line)?.surface
  const plane = lines.slice(0, line).some(isTiltLine)
  return { level, surface: named ?? (level === 0 && plane ? 'the plane' : below(level)) }
}

export function zeroOther(
  needed: NeededZero,
  now: Pick<ZeroNow, 'zeroLevel' | 'zeroSurface' | 'zeroLevelUnknown'>,
): ZeroOther | undefined {
  const asked = { needed: needed.level, neededSurface: needed.surface }
  if (now.zeroLevelUnknown === true) return asked
  const level = now.zeroLevel ?? 0
  if (Math.abs(level - needed.level) < SAME_G54_MM) return undefined
  return { level, surface: zeroSurfaceText(now), ...asked }
}

/**
 * What "Z is already right" takes with that zero: `refused` (every cut would be deeper by the
 * difference), `ask` (only with a `ZeroAnyway` that names it) or undefined: a zero on a higher
 * surface, which only cuts too shallow.
 */
export function zeroOtherGate(o: ZeroOther | undefined): 'refused' | 'ask' | undefined {
  if (o === undefined) return undefined
  if (o.level === undefined) return 'ask'
  if (o.level > o.needed) return undefined
  return o.sameTool === true ? 'refused' : 'ask'
}

/** The refusal of a zero that is not on the surface needed, both named. */
export function zeroOtherError(o: ZeroOther, where: string): AppResult<never> {
  const on = o.surface ?? 'a surface not known'
  const message = `Z0 is on ${on}; the next tool needs it on ${o.neededSurface}: set Z zero again`
  const known = o.level === undefined ? {} : { deeper: o.needed - o.level, on }
  return fail('run.state', message, {
    where,
    issues: [
      {
        path: ['workZero', 'z'],
        rule: o.level === undefined ? 'zeroLevelUnknown' : 'zeroLevelOther',
        message,
        params: { ...known, needed: o.neededSurface },
      },
    ],
  })
}

/** The word that takes a zero on another surface (DF1570) or of another tool (DF1628) all the same. */
export function anywayWord(o: ZeroOther | undefined, tool: ZeroTool | undefined): ZeroAnyway {
  const levels =
    o === undefined || zeroOtherGate(o) !== 'ask'
      ? {}
      : { ...(o.level === undefined ? {} : { level: o.level }), needed: o.needed }
  return { ...levels, ...(tool === undefined ? {} : { tool: tool.name }) }
}

/**
 * `run.job.continue` with the word that Z is right, at a wait whose zero is `o` (DF1570) and was
 * set with another tool, `tool` (DF1628; `waits`: the one waited for).
 */
export function zeroAnyway(
  o: ZeroOther | undefined,
  said: ZeroAnyway | undefined,
  where: string,
  tool?: ZeroTool,
  waits = 'this tool',
): AppResult<void> {
  const gate = zeroOtherGate(o)
  if (o !== undefined && gate === 'refused') return zeroOtherError(o, where)
  const near = (a: number | undefined, b: number | undefined) =>
    a === undefined || b === undefined ? a === b : Math.abs(a - b) < SAME_G54_MM
  const asked = anywayWord(o, tool)
  if (
    (gate === undefined ||
      (said !== undefined && near(said.needed, asked.needed) && near(said.level, asked.level))) &&
    (tool === undefined || said?.tool === tool.name)
  )
    return Ok(undefined)
  const wrong = [
    ...(o === undefined || gate === undefined
      ? []
      : [
          `Z0 is on ${o.surface ?? 'a surface not known'}, this tool needs it on ${o.neededSurface}`,
        ]),
    ...(tool === undefined ? [] : [`Z0 was set with ${tool.name}, not with ${waits}`]),
  ]
  const message = `${wrong.join('; ')}: set Z zero, or pass zAnyway ${JSON.stringify(asked)} if it is right all the same`
  return fail('run.state', message, {
    where,
    issues: [{ path: ['zAnyway'], rule: 'zAnyway', message }],
  })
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
  const other = zeroOther(needed, now)
  return other?.level === undefined || other.level > needed.level
    ? Ok(undefined)
    : zeroOtherError(other, where)
}

/**
 * What the pre-flight shows of a start that cuts with the Z zero as it is (DF1572): the surface Z0
 * is on when it is not the one `needed`, and whether the host refuses the start for it, by the
 * host's own rule (`zeroRightFor`); DF1628: both tools when the zero was set with another one,
 * which is only said (a tool changed by hand is not known). Undefined: nothing to show.
 */
export function startZeroOther(
  needed: StartZero | undefined,
  now: Pick<ZeroNow, 'zeroLevel' | 'zeroSurface' | 'zeroLevelUnknown'> & {
    readonly zeroSetWith?: SpindleTool | undefined
  },
):
  | {
      readonly other?: ZeroOther
      readonly refused: boolean
      readonly tool?: { readonly set: ZeroTool; readonly needed: ZeroTool }
    }
  | undefined {
  if (needed === undefined) return undefined
  const other = zeroOther(needed, now)
  const set = otherZeroTool(now.zeroSetWith, needed.tool)
  if (other === undefined && set === undefined) return undefined
  return {
    refused: zeroRightFor(needed, now, 'startZeroOther').isErr(),
    ...(other === undefined ? {} : { other }),
    ...(set === undefined ? {} : { tool: { set, needed: needed.tool! } }),
  }
}

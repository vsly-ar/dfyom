/**
 * What a console line does, named before it is sent and confirmed by sending it again (hardening
 * DF1205). The confirmation carries these values and the host compares them with the ones it works
 * out on the machine as it is then: any difference is `consoleChanged`, so every number a move
 * depends on (where it starts, where it ends in machine coordinates) is in here.
 * Doc: docs/modes/run-console.md#checked-twice
 */
import { z } from 'zod'
import type { ConsoleLine } from './console-line'

const Num = z.number()
const Vec3Schema = z.tuple([Num, Num, Num]).readonly()

/** The work coordinate systems of GRBL. */
export const WORK_SYSTEMS = ['G54', 'G55', 'G56', 'G57', 'G58', 'G59'] as const
export type WorkSystem = (typeof WORK_SYSTEMS)[number]

export const ConsoleEffectSchema = z.discriminatedUnion('kind', [
  /** A move, `from` and `to` in machine coordinates, `offset` what makes them work coordinates. */
  z.object({
    kind: z.literal('move'),
    code: z.enum(['G0', 'G1', 'G2', 'G3', 'jog']),
    from: Vec3Schema,
    to: Vec3Schema,
    offset: Vec3Schema,
    /** An arc: points along it, for the workholding check. */
    via: z.array(Vec3Schema).max(32).exactOptional(),
    /** mm/min; absent: rapid. */
    feed: Num.exactOptional(),
    /** A cutting move with the spindle off. */
    spindleOff: z.literal(true).exactOptional(),
  }),
  /** `G10 L2`/`L20`: a work zero, in machine coordinates. */
  z.object({
    kind: z.literal('zero'),
    system: z.enum(WORK_SYSTEMS),
    from: Vec3Schema,
    to: Vec3Schema,
  }),
  /** `G92`, `G92.1`, `G43.1`, `G49`: what is added to the work zero. */
  z.object({
    kind: z.literal('offset'),
    which: z.enum(['g92', 'toolLength']),
    from: Vec3Schema,
    to: Vec3Schema,
  }),
  z.object({ kind: z.literal('spindle'), turn: z.enum(['cw', 'ccw', 'off']), rpm: Num }),
  z.object({ kind: z.literal('coolant'), code: z.enum(['M7', 'M8', 'M9']) }),
  z.object({
    kind: z.literal('setting'),
    n: z.number().int(),
    from: Num.exactOptional(),
    to: Num,
  }),
  z.object({ kind: z.literal('home'), axis: z.enum(['X', 'Y', 'Z']).exactOptional() }),
  z.object({ kind: z.literal('unlock') }),
])
export type ConsoleEffect = z.output<typeof ConsoleEffectSchema>

/** One line has one motion, one offset, one spindle and one coolant word at most. */
export const ConsoleEffectsSchema = z.array(ConsoleEffectSchema).max(8)

/** Whether the confirmed effects are the ones of now, number for number. */
export const sameEffects = (a: readonly ConsoleEffect[], b: readonly ConsoleEffect[]): boolean =>
  canonical(a) === canonical(b)

/** Field order must not matter: a caller (the CLI, a script) builds the objects itself. */
const canonical = (effects: readonly ConsoleEffect[]): string =>
  JSON.stringify(
    effects.map((e) => Object.entries(e).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  )

/** The effects of the app's own actions a line stands for; none for any other line. */
export function ownEffects(
  line: ConsoleLine,
  settings?: Readonly<Record<string, number>>,
): readonly ConsoleEffect[] {
  switch (line.kind) {
    case 'home':
      return [{ kind: 'home', ...(line.axis === undefined ? {} : { axis: line.axis }) }]
    case 'unlock':
      return [{ kind: 'unlock' }]
    case 'setting': {
      const from = settings?.[line.n]
      return [
        { kind: 'setting', n: line.n, ...(from === undefined ? {} : { from }), to: line.value },
      ]
    }
    default:
      return []
  }
}

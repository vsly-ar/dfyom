/**
 * How an exported program names a tool's stickout in the plan, set or recommended (hardening DF945
 * TS4), and how Run reads it: one wording on the header's tool line, the tool-change marker, the
 * pause message and the laser's focus line.
 * Doc: docs/architecture/grbl.md#pause-messages-hardening-df63
 *
 * Pure and headless; mm.
 */
import { formatNumber } from './format'

export interface ProgramStickout {
  /** mm */
  readonly stickout: number
  /** A laser's focus counts from this tool's tip: no longer and no shorter. */
  readonly exact?: true
}

/** `stickout 27 mm`, `stickout 1.0625 in exact`. */
export const stickoutText = (s: ProgramStickout, units: 'mm' | 'in'): string =>
  `stickout ${units === 'in' ? formatNumber(s.stickout / 25.4, 4) : formatNumber(s.stickout, 2)} ${units}${s.exact === true ? ' exact' : ''}`

const TEXT = 'stickout (\\d+(?:\\.\\d+)?) (mm|in)( exact)?'
const TAIL = new RegExp(`^(.*?), (${TEXT})$`)
const LINE = new RegExp(`^\\(S${TEXT.slice(1)}\\)$`)

/** The stickout a text states, from the match's number, unit and `exact` at `k`. */
export const stickoutOfMatch = (m: RegExpExecArray, k: number): ProgramStickout => ({
  stickout: Math.round(Number(m[k]) * (m[k + 1] === 'in' ? 25.4 : 1) * 1e6) / 1e6,
  ...(m[k + 2] === undefined ? {} : { exact: true }),
})

/** A marker's description without its stickout (`Flat 6, 6 mm flat`), the stickout and its text. */
export function splitStickout(description: string): {
  readonly name: string
  readonly stickout?: ProgramStickout
  readonly text?: string
} {
  const m = TAIL.exec(description)
  if (m === null) return { name: description }
  return { name: m[1]!, stickout: stickoutOfMatch(m, 3), text: m[2]! }
}

/**
 * The line before a marker that names the stickout when the marker or the pause message has no
 * room for it beside the tool's whole name: `(Stickout 27 mm)`.
 */
export const stickoutLine = (text: string): string => `(S${text.slice(1)})`

export function parseStickoutLine(line: string): ProgramStickout | undefined {
  const m = LINE.exec(line)
  return m === null ? undefined : stickoutOfMatch(m, 1)
}

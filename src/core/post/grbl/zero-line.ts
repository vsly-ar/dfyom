/**
 * The line before a tool-change marker that names the surface the tool's Z0 lies on and how far it
 * is below the stock top (DF69): `(Z0 for tool 2: Facing 1 floor, 0.50 below the stock top)`. One
 * wording for the post, which cuts the surface's name and never the depth (DF1552), and for Run,
 * which reads the depth back: a wrong one is a wrong Z.
 * Doc: docs/modes/z-reference.md#a-long-surface-name-df1552
 *
 * Pure and headless; depths in program units.
 */
import { fitName, MAX_LINE_BYTES, sanitizeComment } from './format'

const ROOM = MAX_LINE_BYTES - 2
const BELOW = ' below the stock top'
const LINE = /^\(Z0 for tool (\d+): ([^()]*)\)$/
const WHOLE = /^(.*), (\d+(?:\.\d+)?) below the stock top$/
/** The ends a line of an earlier version was left with once the number itself had survived. */
const CUT = /^(.*), (\d+(?:\.\d+)?)( below(?: the(?: stock)?)?)?$/

/** `head + name + tail` as a comment line of whole length when it fits, else with the name cut. */
export function namedComment(head: string, name: string, tail: string): string {
  const whole = sanitizeComment(head + name + tail)
  return `(${whole.length <= ROOM ? whole : fitName(head, name, tail, ROOM)})`
}

/** `below`: how far the surface is below the stock top, as the program writes lengths. */
export const zeroLine = (tool: number, surface: string, below: string): string =>
  namedComment(`Z0 for tool ${tool}: `, surface, `, ${below}${BELOW}`)

export interface ZeroLine {
  readonly tool: number
  /** The line's text after the tool: the surface and its depth, whole when `below` is known. */
  readonly surface: string
  /** The depth below the stock top as written; absent: it cannot be read for certain. */
  readonly below?: string
  /** The line as it is written now, for one an earlier version cut short. */
  readonly line: string
}

/**
 * The `Z0 for tool` line `lines[i]` of the tool change whose marker is `lines[marker]`; undefined
 * for any other line. A line an earlier version cut short gives its depth only when another line of
 * the program names the same surface whole: then what follows the name is the depth, and not a part
 * of a longer name.
 */
export function readZeroLine(
  lines: readonly string[],
  i: number,
  marker: number,
): ZeroLine | undefined {
  const line = lines[i] ?? ''
  const m = LINE.exec(line)
  if (m === null) return undefined
  const tool = Number(m[1])
  const text = m[2]!
  const whole = WHOLE.exec(text)
  if (whole !== null) return { tool, surface: text, below: whole[2]!, line }
  const cut = CUT.exec(text)
  if (cut === null) return { tool, surface: text, line }
  const [, name = '', below = '', tail = ''] = cut
  // cut only where the next word had no room
  const next = BELOW.slice(tail.length).trim().split(' ')[0]!
  if (line.length - 2 + 1 + next.length <= ROOM || !named(lines, marker, tool, name))
    return { tool, surface: text, line }
  return { tool, surface: `${name}, ${below}${BELOW}`, below, line: zeroLine(tool, name, below) }
}

/** Whether the tool change's pause, or the header for the tool's first run, names `surface`. */
function named(lines: readonly string[], marker: number, tool: number, surface: string): boolean {
  const pause = lines[marker + 1] ?? ''
  if (pause.startsWith('M0 ;') && pause.endsWith(` zero Z on ${surface}`)) return true
  const own = `(DFYOM TOOL CHANGE ${tool}: `
  const text = ` Z0 on ${surface}`
  for (let k = 0; k < marker; k++) {
    const l = lines[k] ?? ''
    if (l.startsWith(own)) return false // the header names the first run's surface only
    if (!l.startsWith(`(Tool ${tool}`) || !/^[: ]/.test(l.slice(`(Tool ${tool}`.length))) continue
    const at = l.indexOf(text)
    if (
      at >= 0 &&
      /^(?:, stickout [\d.]+ (?:mm|in)(?: exact)?)?\)$/.test(l.slice(at + text.length))
    )
      return true
  }
  return false
}

// Program pauses (`M0`) in a streamed program: which line is one, its message, and where the
// program's motion ends before it. Doc: docs/modes/run.md#a-pause-that-meets-a-program-pause-df683

const PROGRAM_PAUSE = /M0*0(?![0-9.])/i

/** The text of a line that is only a `(comment)`. */
function commentText(line: string | undefined): string | undefined {
  const m = line === undefined ? null : /^\((.*)\)$/.exec(line.trim())
  return m ? (m[1] ?? '').trim() : undefined
}

/** The `;` message on a pause line (`M0 ;Set spindle to 18000 rpm`, DF63). */
function pauseText(line: string | undefined): string | undefined {
  const m = line === undefined ? null : /;(.*)$/.exec(line)
  const text = m?.[1]?.trim()
  return text === undefined || text === '' ? undefined : text
}

/** The line as GRBL parses it: without comments, spaces and block delete. */
const codeOf = (line: string): string =>
  line
    .replace(/\([^)]*\)/g, '')
    .replace(/;.*$/, '')
    .replace(/[\s/]/g, '')

export function isProgramPause(line: string | undefined): boolean {
  return line !== undefined && PROGRAM_PAUSE.test(codeOf(line))
}

/** What the prompt of the `M0` at `index` says: its own message, else the comment line above. */
export function pauseMessageAt(lines: readonly string[], index: number): string {
  return pauseText(lines[index]) ?? commentText(lines[index - 1]) ?? 'Program paused (M0)'
}

/** Work coordinates (mm); an axis is absent when the program alone does not say it. */
export type EndPoint = readonly [x?: number, y?: number, z?: number]

/** Codes that keep "the last absolute axis word is the end point" true (`G53`: see below). */
const PLAIN_G = new Set([0, 1, 2, 3, 4, 17, 18, 19, 20, 21, 40, 53, 54, 80, 90, 91.1, 94])
const WORDS = /^(?:[A-Z][-+]?(?:\d+\.?\d*|\.\d+))*$/
const WORD = /([A-Z])([-+]?[\d.]+)/g

/**
 * Where the motion up to and including line `index` ends. Only what is certain: an axis without an
 * absolute word in known units, or last moved by `G53`, is absent; any code that could shift the
 * frame (`G91`, `G92`, `G10`, `G28`, `G55`, …) or a line not understood leaves every axis absent.
 * `waited`: the first line sent after the last wait the operator could jog or zero in (a tool or head
 * change). The machine may stand anywhere then: only an axis moved from that line on is known.
 */
export function endPointAt(lines: readonly string[], index: number, waited = 0): EndPoint {
  let end: [number?, number?, number?] = []
  let unit: number | undefined
  let absolute = false
  for (let i = 0; i <= index; i++) {
    if (i === waited) end = []
    const code = codeOf(lines[i] ?? '').toUpperCase()
    if (code === '' || code === '%') continue
    if (!WORDS.test(code)) return []
    let machineFrame = false
    const moved: [axis: number, value: number][] = []
    for (const [, letter = '', text = ''] of code.matchAll(WORD)) {
      const value = Number(text)
      const axis = 'XYZ'.indexOf(letter)
      if (axis >= 0) moved.push([axis, value])
      if (letter !== 'G') continue
      if (!PLAIN_G.has(value)) return []
      if (value === 20) unit = 25.4
      else if (value === 21) unit = 1
      else if (value === 90) absolute = true
      else if (value === 53) machineFrame = true
    }
    for (const [axis, value] of moved)
      end[axis] = unit === undefined || !absolute || machineFrame ? undefined : value * unit
  }
  return end
}

/** Position rounding and whole steps stay well below this (mm). */
const AWAY = 0.1

/** True when a machine at `wpos` (mm) has certainly not finished the motion that ends at `end`. */
export const awayFrom = (end: EndPoint, wpos: readonly number[]): boolean =>
  wpos.some((w, axis) => {
    const e = end[axis]
    return e !== undefined && Math.abs(w - e) > AWAY
  })

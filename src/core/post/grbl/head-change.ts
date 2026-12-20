/**
 * The head-change marker of a DFYOM program (spindle ↔ laser, DF234 LZ3): one comment line, before
 * which the sender stops streaming, waits for Idle and lets the host switch GRBL's laser mode
 * (`$32`, `$30`, `$31`; a `$` line never stands in a program). The post writes the marker (LZ4),
 * the sender reads it: both use this file, so the text is in one place.
 * Doc: docs/modes/run-laser.md#the-marker
 */
import { fail, Ok, type AppResult } from '../../../shared/result'
import { stickoutOfMatch, stickoutText } from './stickout-text'

export type Head = 'spindle' | 'laser'

/** What the operator is asked when the tool must be out of the spindle for the laser. */
export const TOOL_OUT_TEXT = 'Take the tool out for the laser, do not touch Z0'

/** DF832, a module taken off for the milling: the header's line and the stop before the laser. */
export const MODULE_OFF_TEXT = 'Take the laser module off before milling'
export const MODULE_ON_TEXT = 'Supply off, mount laser, check focus, keep Z0'

/**
 * DF831: a setup that mills nothing, zeroed with the laser's leg: no tool in the spindle; the leg
 * down, Z touched off or probed there (Z0 is the focus on the surface), the leg up. The header's
 * lines, and the focus line instead of a stickout (Run then shows no planned stickout).
 */
export const LEG_NO_TOOL_TEXT = 'Laser only: no tool in the spindle, the spindle stays off'
export const LEG_ZERO_TEXT = 'Laser leg down: touch off or probe Z there, then leg up'
export const FOCUS_LEG_TEXT = 'Focus height: Z0, set with the laser leg'

export interface HeadChange {
  /** 1-based, counted through the program. */
  readonly n: number
  readonly to: Head
  /** The laser's name, with `to: 'laser'`. */
  readonly name?: string
}

/** A head change in a program: its 1-based line. */
export interface HeadChangeAt extends HeadChange {
  readonly line: number
}

/** Longest laser name in a marker: the line stays under GRBL's 80 bytes. */
const NAME_MAX = 40
const MARKER = /^\(DFYOM HEAD CHANGE (\d{1,4}): (?:(spindle)|laser(?: ([^()]*))?)\)$/
/** A line meant as a marker, also when it does not read: it must never stream as a comment. */
const MEANT = /^\s*\(\s*DFYOM\s+HEAD\s+CHANGE/i

/** The marker line: `(DFYOM HEAD CHANGE 1: laser IR 2 W)`, `(DFYOM HEAD CHANGE 2: spindle)`. */
export function headChangeLine(c: HeadChange): string {
  if (c.to === 'spindle') return `(DFYOM HEAD CHANGE ${c.n}: spindle)`
  // printable ASCII, no parentheses and none of GRBL's real-time characters (?, !, ~)
  const name = (c.name ?? '')
    .replace(/[^\x20-\x7e]|[()?!~]/g, ' ')
    .replace(/ +/g, ' ')
    .trim()
    .slice(0, NAME_MAX)
    .trim()
  return `(DFYOM HEAD CHANGE ${c.n}: laser${name === '' ? '' : ` ${name}`})`
}

export function parseHeadChange(line: string): HeadChange | undefined {
  const m = MARKER.exec(line)
  if (m === null) return undefined
  const n = Number(m[1])
  if (m[2] !== undefined) return { n, to: 'spindle' }
  return { n, to: 'laser', ...(m[3] === undefined ? {} : { name: m[3] }) }
}

/** How far the tool sticks out for the focus height to be right. */
export interface FocusStickout {
  /** mm */
  readonly stickout: number
  readonly tool: string
}

/** The comment a laser stretch says it with (docs/architecture/grbl.md#laser-marks), read by Run. */
export const focusComment = (f: FocusStickout, units: 'mm' | 'in' = 'mm'): string =>
  `Focus height: ${stickoutText({ stickout: f.stickout, exact: true }, units)}, ${f.tool}`

const FOCUS = /^\s*\(Focus height: stickout (\d+(?:\.\d+)?) (mm|in) exact, ([^()]+)\)\s*$/

export function parseFocusComment(line: string): FocusStickout | undefined {
  const m = FOCUS.exec(line)
  return m === null ? undefined : { stickout: stickoutOfMatch(m, 1).stickout, tool: m[3]!.trim() }
}

const TOOL_CHANGE = /^\(DFYOM TOOL CHANGE \d+:/
/** A line's words without its comments. */
const codeOf = (line: string): string =>
  line
    .replace(/\([^)]*\)?/g, '')
    .replace(/;.*$/, '')
    .toUpperCase()

/**
 * The head changes of a program, checked (docs/modes/run-laser.md#program-check): they read, they
 * alternate and start with the laser (a program cut off inside a laser stretch starts with
 * `spindle`), the output is off (`M5`) before each one, a laser stretch has no tool change and only
 * `M4` (`M3` would fire at a standstill), and the first spindle start after one says its `S` (the
 * modal one is the laser's power). A program may end in the laser head: the sender switches back at
 * its end.
 */
export function headChanges(
  lines: readonly string[],
  where = 'headChanges',
): AppResult<readonly HeadChangeAt[]> {
  const out: HeadChangeAt[] = []
  const issues: {
    path: (string | number)[]
    rule: string
    message: string
    params: { line: number }
  }[] = []
  let head: Head = 'spindle'
  /** After a laser stretch: no `S` yet. */
  let speedOwed = false
  /** The modal spindle state. */
  let on = false
  const bad = (i: number, rule: string, message: string) =>
    issues.push({
      path: ['lines', i],
      rule,
      message: `line ${i + 1}: ${message}`,
      params: { line: i + 1 },
    })
  for (let i = 0; i < lines.length && issues.length < 20; i++) {
    const line = lines[i] ?? ''
    if (MEANT.test(line)) {
      const c = parseHeadChange(line)
      if (c === undefined) bad(i, 'headMarker', 'the head change marker does not read')
      else if (c.to === head)
        bad(
          i,
          'headOrder',
          head === 'spindle'
            ? 'the program starts inside a laser stretch: start it before the laser'
            : 'two changes to the laser in a row',
        )
      else {
        if (on) bad(i, 'headOff', 'M5 is missing before the head change')
        out.push({ ...c, line: i + 1 })
        on = false
        head = c.to
        speedOwed = c.to === 'spindle'
      }
      continue
    }
    const c = codeOf(line)
    const m = /M0*([345])(?![0-9.])/.exec(c)?.[1]
    if (m !== undefined) on = m !== '5'
    if (head === 'laser') {
      if (TOOL_CHANGE.test(line)) bad(i, 'headTool', 'a tool change while the laser is the head')
      else if (m === '3')
        bad(i, 'headConstantPower', 'M3 in a laser stretch fires at a standstill: use M4')
    } else if (speedOwed) {
      if (/S\s*[0-9.]/.test(c)) speedOwed = false
      else if (on && m !== undefined)
        bad(i, 'headSpeed', 'the first spindle start after the laser needs its S')
    }
  }
  if (issues.length === 0) return Ok(out)
  return fail('run.program', `${issues.length} line(s) of the head changes cannot run`, {
    where,
    issues,
  })
}

/** The head the program is in at a line: the one its last marker before it changed to. */
export function headAt(changes: readonly HeadChangeAt[], line: number): Head {
  return changes.filter((c) => c.line < line).at(-1)?.to ?? 'spindle'
}

/** Power changes inside feed moves that make a file look like a laser's. */
const POWER_CHANGES = 3

/**
 * Whether an external file looks like a laser job (heuristic, docs/modes/run-laser.md#files):
 * `M4` without a tool change, or `S` changing inside runs of `G1`–`G3`.
 */
export function looksLikeLaserFile(lines: readonly string[]): boolean {
  let cutting = false
  let s: string | undefined
  let changes = 0
  let m4 = false
  for (const raw of lines) {
    const c = codeOf(raw)
    if (/M0*6(?![0-9.])/.test(c)) return false
    if (/M0*4(?![0-9.])/.test(c)) m4 = true
    const g = /G0*([0-3])(?![0-9.])/.exec(c)
    if (g !== null) cutting = g[1] !== '0'
    const power = /S\s*([0-9.]+)/.exec(c)?.[1]
    if (power !== undefined) {
      if (cutting && s !== undefined && power !== s && /[XYIJ]/.test(c)) changes++
      s = power
    }
    if (changes >= POWER_CHANGES) return true
  }
  return m4
}

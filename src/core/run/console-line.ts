/**
 * The Console's line classifier (hardening DF1205): what one typed line is, before anything is
 * sent. Pure and headless: the renderer runs it while the user types, the command and the machine
 * host run it again before the line goes out. It decides on the line exactly as GRBL will read it
 * (comments and spaces removed, upper case) and `line` is that text: what was classified is what is
 * sent. What it does not know is refused, never passed on.
 * Doc: docs/modes/run-console.md#classes
 */
import { fail, Ok, type AppResult } from '../../shared/result'
import { MAX_LINE_BYTES } from './grbl/sender'

const WHERE = 'console.classify'

/** What a line can do; a line with several words has several. */
export const CONSOLE_CLASSES = [
  'read',
  'modes',
  'motion',
  'zero',
  'spindle',
  'settings',
  'own',
  'realTime',
] as const
export type ConsoleClass = (typeof CONSOLE_CLASSES)[number]

/** Why a line is refused whatever the machine's state (docs/modes/run-console.md#classes). */
export const CONSOLE_REFUSALS = [
  'empty',
  'severalLines',
  'characters',
  'realTimeInLine',
  'comment',
  'blockDelete',
  'tooLong',
  'number',
  'restoreDefaults',
  'startupLine',
  'buildInfo',
  'checkMode',
  'sleep',
  'storedPosition',
  'probing',
  'programPause',
  'toolChange',
  'dwell',
  'zeroWithMotion',
  'unknown',
] as const
export type ConsoleRefusal = (typeof CONSOLE_REFUSALS)[number]

const REASONS: Readonly<Record<ConsoleRefusal, string>> = {
  empty: 'nothing to send',
  severalLines: 'one line at a time; a program is run as a file',
  characters: 'only plain ASCII characters',
  realTimeInLine: '?, ! and ~ act at once wherever they stand: send them alone',
  comment: 'the comment has no matching bracket',
  blockDelete: 'GRBL ignores / and would run the rest of the line',
  tooLong: `longer than GRBL's line buffer (${MAX_LINE_BYTES - 1} characters)`,
  number: 'a letter needs one number of at most 8 digits',
  restoreDefaults: '$RST erases settings or offsets',
  startupLine: 'a start-up line runs at every reset',
  buildInfo: '$I= writes the build info',
  checkMode: 'DFYOM does not follow check mode',
  sleep: 'DFYOM does not follow sleep',
  storedPosition: 'G28 and G30 go to stored positions: use Go to',
  probing: 'G38 probes: use the Probing tab',
  programPause: 'M0 and M1 wait for a resume',
  toolChange: 'tool changes belong to a run',
  dwell: 'a dwell takes at most 60 s',
  zeroWithMotion: 'an offset and a move in one line: send them one after the other',
  unknown: 'DFYOM does not know this command',
}

/** One gCode word as read: its letter and number (`G` 91, `X` −1.5). */
export interface ConsoleWord {
  readonly letter: string
  readonly value: number
  /** As typed, upper case: `G01`, `X-.5`. */
  readonly text: string
}

export type ConsoleLine =
  /** Answers only: `$` `$$` `$#` `$G` `$I` `$N`, and `?`. */
  | { readonly kind: 'read'; readonly line: string }
  /** `!` hold, `~` resume. */
  | { readonly kind: 'realTime'; readonly line: '!' | '~' }
  | { readonly kind: 'home'; readonly line: string; readonly axis?: 'X' | 'Y' | 'Z' }
  | { readonly kind: 'unlock'; readonly line: string }
  | {
      readonly kind: 'setting'
      readonly line: string
      readonly n: number
      readonly value: number
    }
  /** `$J=…`; `block` is the part after it. */
  | { readonly kind: 'jog'; readonly line: string; readonly block: string }
  | {
      readonly kind: 'gcode'
      readonly line: string
      readonly words: readonly ConsoleWord[]
      readonly classes: readonly ConsoleClass[]
    }

/** The longest text looked at; anything longer is refused as `tooLong`. */
export const CONSOLE_TEXT_MAX = 500
/** The longest dwell (`G4 P`), seconds. */
export const CONSOLE_DWELL_MAX = 60

const READS: ReadonlySet<string> = new Set(['$', '$$', '$#', '$G', '$I', '$N'])

/** G codes by number (`<int>.<hundredths>`, as GRBL splits them). */
const G_CLASS: ReadonlyMap<string, ConsoleClass> = new Map([
  ...['4', '17', '18', '19', '20', '21', '40', '54', '55', '56', '57', '58', '59'].map(
    (g) => [`${g}.0`, 'modes'] as const,
  ),
  ...['61', '80', '90', '91', '94'].map((g) => [`${g}.0`, 'modes'] as const),
  ...['0', '1', '2', '3', '53'].map((g) => [`${g}.0`, 'motion'] as const),
  ...['10.0', '92.0', '92.10', '92.20', '92.30', '43.10', '49.0'].map((g) => [g, 'zero'] as const),
])
const M_CLASS: ReadonlyMap<string, ConsoleClass> = new Map([
  ...['2', '30'].map((m) => [`${m}.0`, 'modes'] as const),
  ...['3', '4', '5', '7', '8', '9'].map((m) => [`${m}.0`, 'spindle'] as const),
])
/** Value letters that only mean something beside a G or M word, or set a mode (`F`, `S`). */
const VALUES: ReadonlySet<string> = new Set('FSPLXYZIJKR')
const AXES: ReadonlySet<string> = new Set('XYZ')
/** Words that make axis words an offset's, not a move's. */
const TAKES_AXES: ReadonlySet<string> = new Set(['10.0', '92.0', '43.10'])

const WORD = /([A-Z])([+-]?(?:\d+\.?\d*|\.\d+))/y

const refuse = (rule: ConsoleRefusal, text: string): AppResult<never> =>
  fail('input.malformed', REASONS[rule], {
    where: WHERE,
    data: { line: text.slice(0, 120) },
    issues: [{ path: ['line'], rule, message: REASONS[rule] }],
  })

/** `(…)` and `;…` out, as GRBL takes them out; undefined when the brackets do not match. */
function withoutComments(text: string): string | undefined {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (c === ';') return out
    if (c === ')') return undefined
    if (c === '(') {
      const end = text.indexOf(')', i)
      if (end < 0) return undefined
      i = end
    } else out += c
  }
  return out
}

/** GRBL's own split of a code: the integer and the hundredths (`92.1` → `92.10`). */
function codeOf(value: number): string {
  const int = Math.trunc(value)
  return `${int}.${Math.round(100 * (value - int))}`
}

/**
 * What `text` is, or why it is refused (`input.malformed`, one of `CONSOLE_REFUSALS`). The checks
 * run in the order in which GRBL would act: real-time characters anywhere (also inside a comment)
 * before the line is a line, then comments, then the words.
 */
export function classifyConsoleLine(text: string): AppResult<ConsoleLine> {
  if (text.length > CONSOLE_TEXT_MAX) return refuse('tooLong', text)
  if (/[\r\n\u0085\u2028\u2029]/.test(text)) return refuse('severalLines', text)
  // Ctrl-X, tabs, letters that look like ours, and the bytes ≥ 0x80 GRBL takes as overrides
  if (!/^[\x20-\x7e]*$/.test(text)) return refuse('characters', text)
  const trimmed = text.trim()
  if (trimmed === '?') return Ok({ kind: 'read', line: '?' })
  if (trimmed === '!' || trimmed === '~') return Ok({ kind: 'realTime', line: trimmed })
  if (/[?!~]/.test(text)) return refuse('realTimeInLine', text)
  const bare = withoutComments(text)
  if (bare === undefined) return refuse('comment', text)
  if (bare.includes('/')) return refuse('blockDelete', text)
  const line = bare.replaceAll(' ', '').toUpperCase()
  if (line === '') return refuse('empty', text)
  if (line.length + 1 > MAX_LINE_BYTES) return refuse('tooLong', text)
  return line.startsWith('$') ? system(line, text) : gcode(line, text)
}

function system(line: string, text: string): AppResult<ConsoleLine> {
  if (READS.has(line)) return Ok({ kind: 'read', line })
  if (line === '$X') return Ok({ kind: 'unlock', line })
  const home = /^\$H([XYZ])?$/.exec(line)
  if (home !== null) {
    const axis = home[1] as 'X' | 'Y' | 'Z' | undefined
    return Ok({ kind: 'home', line, ...(axis === undefined ? {} : { axis }) })
  }
  const setting = /^\$(\d{1,3})=(-?(?:\d+\.?\d*|\.\d+))$/.exec(line)
  if (setting !== null)
    return Ok({ kind: 'setting', line, n: Number(setting[1]), value: Number(setting[2]) })
  if (line.startsWith('$J=')) {
    const block = line.slice(3)
    // the same words as a block: a jog of codes DFYOM does not know is refused here
    const words = readWords(block)
    if (words === undefined || words.length === 0) return refuse('number', text)
    const known = words.every((w) =>
      w.letter === 'G'
        ? ['20.0', '21.0', '90.0', '91.0', '53.0'].includes(codeOf(w.value))
        : AXES.has(w.letter) || w.letter === 'F',
    )
    if (!known) return refuse('unknown', text)
    return Ok({ kind: 'jog', line, block })
  }
  if (line.startsWith('$RST')) return refuse('restoreDefaults', text)
  if (/^\$N\d*=/.test(line)) return refuse('startupLine', text)
  if (line.startsWith('$I=')) return refuse('buildInfo', text)
  if (line === '$C') return refuse('checkMode', text)
  if (line === '$SLP') return refuse('sleep', text)
  return refuse('unknown', text)
}

/** The words of a stripped line; undefined when it is not letter, number, letter, number. */
function readWords(line: string): ConsoleWord[] | undefined {
  const words: ConsoleWord[] = []
  let at = 0
  while (at < line.length) {
    WORD.lastIndex = at
    const m = WORD.exec(line)
    if (m === null) return undefined
    // GRBL drops the digits after the eighth: such a number would not be the one shown
    if (m[2]!.replace(/\D/g, '').length > 8) return undefined
    words.push({ letter: m[1]!, value: Number(m[2]), text: m[0] })
    at = WORD.lastIndex
  }
  return words
}

const refusedG = (int: number): ConsoleRefusal =>
  int === 28 || int === 30 ? 'storedPosition' : int === 38 ? 'probing' : 'unknown'
const refusedM = (int: number): ConsoleRefusal =>
  int === 0 || int === 1 ? 'programPause' : int === 6 ? 'toolChange' : 'unknown'

function gcode(line: string, text: string): AppResult<ConsoleLine> {
  const all = readWords(line)
  if (all === undefined) return refuse(/^[A-Z0-9.+-]+$/.test(line) ? 'number' : 'unknown', text)
  const classes = new Set<ConsoleClass>()
  const codes = new Set<string>()
  for (const w of all) {
    if (w.letter === 'G' || w.letter === 'M') {
      const code = codeOf(w.value)
      const cls = (w.letter === 'G' ? G_CLASS : M_CLASS).get(code)
      if (cls === undefined) {
        const int = Math.trunc(w.value)
        return refuse(w.letter === 'G' ? refusedG(int) : refusedM(int), text)
      }
      classes.add(cls)
      if (w.letter === 'G') codes.add(code)
    } else if (w.letter === 'T') return refuse('toolChange', text)
    else if (w.letter !== 'N' && !VALUES.has(w.letter)) return refuse('unknown', text)
    else if (w.letter === 'F' || w.letter === 'S') classes.add('modes')
  }
  // a line number does nothing: not sent
  const words = all.filter((w) => w.letter !== 'N')
  if (words.length === 0) return refuse('empty', text)
  // axis words alone move: the motion mode the controller is in decides how
  if (words.some((w) => AXES.has(w.letter)) && ![...codes].some((c) => TAKES_AXES.has(c)))
    classes.add('motion')
  // GRBL works out the end of a move with the offset from before the line
  if (classes.has('zero') && classes.has('motion')) return refuse('zeroWithMotion', text)
  if (
    codes.has('4.0') &&
    words.some((w) => w.letter === 'P' && (w.value > CONSOLE_DWELL_MAX || w.value < 0))
  )
    return refuse('dwell', text)
  if (classes.size === 0) return refuse('unknown', text)
  return Ok({
    kind: 'gcode',
    line: words.map((w) => w.text).join(''),
    words,
    classes: CONSOLE_CLASSES.filter((c) => classes.has(c)),
  })
}

/** The classes of a classified line. */
export function consoleClasses(l: ConsoleLine): readonly ConsoleClass[] {
  switch (l.kind) {
    case 'read':
      return ['read']
    case 'realTime':
      return ['realTime']
    case 'home':
    case 'unlock':
      return ['own']
    case 'setting':
      return ['settings']
    case 'jog':
      return ['motion']
    case 'gcode':
      return l.classes
  }
}

/** The refusal rule of a failed `classifyConsoleLine`. */
export const consoleRefusal = (rule: string | undefined): ConsoleRefusal | undefined =>
  CONSOLE_REFUSALS.find((r) => r === rule)

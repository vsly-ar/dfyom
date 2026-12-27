/**
 * Hardening DF233: writing GRBL `$` settings. The checks before anything is written (the
 * catalogue's ranges, `$10`, `$20` without homing), the warnings the confirmation lists, the
 * order, the runner (`$N=v` one by one to its `ok`/`error:N`, then `$$` read back) over a port,
 * and the settings file. Pure but for the runner's port; the machine host runs it on the open
 * connection, later features (laser mode, the DF232 calibration) reuse it.
 * Doc: docs/modes/run-grbl-settings.md
 */
import { z } from 'zod'
import type { Issue } from '../../../shared/errors/app-error'
import type { AppError } from '../../../shared/errors/app-error'
import { fail, Ok, type AppResult, type AsyncAppResult } from '../../../shared/result'
import type { MachineValuesDTO } from '../../library/machine.dto'
import { controllerSettingsTable, GRBL_SETTINGS } from './settings-catalog'
import { parseSettingsText } from './settings'

/** At most this many changes per batch. */
export const SETTINGS_WRITE_MAX = 40

export const SettingChangeSchema = z.object({
  n: z.number().int().min(0).max(255),
  value: z.number().finite(),
})
export type SettingChange = z.output<typeof SettingChangeSchema>

/** `$10` values DFYOM reads positions from on every report (MPos, with or without `Bf`). */
export const STATUS_REPORT_VALUES: readonly number[] = [1, 3]

/** Written while homed, these leave the position unverified (the frame or the step scale moved). */
export const HOME_AGAIN: ReadonlySet<number> = new Set([23, 27, 100, 101, 102])

export const SETTING_WARNINGS = [
  'homeAgain',
  'travel',
  'homingOff',
  'limitsOff',
  'signals',
  'stepIdle',
  'inches',
  'laserMode',
] as const
export type SettingWarningKind = (typeof SETTING_WARNINGS)[number]
export interface SettingWarning {
  readonly n: number
  readonly kind: SettingWarningKind
}

export const WRITE_STATUSES = ['written', 'differs', 'error', 'notSent'] as const
export type WriteStatus = (typeof WRITE_STATUSES)[number]

export const SettingWriteResultSchema = z.object({
  n: z.number().int(),
  /** The controller's value before (absent: it reported none). */
  from: z.number().optional(),
  to: z.number(),
  status: z.enum(WRITE_STATUSES),
  /** The value `$$` showed after the write. */
  readBack: z.number().optional(),
  /** `error:N` and GRBL's text. */
  error: z.object({ code: z.number().int(), text: z.string() }).optional(),
})
export type SettingWriteResult = z.output<typeof SettingWriteResultSchema>

export const SettingsWriteOutcomeSchema = z.object({
  results: z.array(SettingWriteResultSchema),
  /** The `$$` read back after the last line; absent when it could not be read. */
  settings: z.record(z.string(), z.number()).optional(),
  /** Why the batch stopped before its end (a lost connection, an alarm). */
  stopped: z.string().optional(),
})
export type SettingsWriteOutcome = z.output<typeof SettingsWriteOutcomeSchema>

/** The read-back equals the asked value (GRBL prints 3 decimals). */
export const sameSettingValue = (a: number, b: number): boolean => Math.abs(a - b) <= 0.0005

/** A GRBL number: at most 3 decimals, no trailing zeros. */
export function settingNumber(v: number): string {
  if (Number.isInteger(v)) return String(v)
  const s = v.toFixed(3).replace(/\.?0+$/, '')
  return s === '-0' ? '0' : s
}

/** `$110=4000`. */
export const settingLine = (c: SettingChange): string => `$${c.n}=${settingNumber(c.value)}`

const decimalsOk = (v: number): boolean => Math.abs(Math.round(v * 1000) - v * 1000) < 1e-6

/**
 * The problem with one value, or undefined: the catalogue's range, whole numbers, 3 decimals,
 * `$10` (docs/modes/run-grbl-settings.md#values). Shared by the UI's field check.
 */
export function settingValueIssue(
  n: number,
  value: number,
): { rule: string; message: string; params?: Record<string, unknown> } | undefined {
  const info = GRBL_SETTINGS.get(n)
  if (info === undefined)
    return { rule: 'unknownSetting', message: `$${n} is not a GRBL 1.1 setting DFYOM writes` }
  if (!Number.isFinite(value)) return { rule: 'range', message: 'not a number' }
  if (value < info.min || value > info.max)
    return {
      rule: 'range',
      message: `$${n} must be ${settingNumber(info.min)}–${settingNumber(info.max)} ${info.unit}`,
      params: { min: info.min, max: info.max, unit: info.unit },
    }
  if (info.integer && !Number.isInteger(value))
    return { rule: 'integer', message: `$${n} takes a whole number` }
  if (!decimalsOk(value))
    return { rule: 'precision', message: `$${n}: at most 3 decimals (GRBL prints 3)` }
  if (n === 10 && !STATUS_REPORT_VALUES.includes(value))
    return {
      rule: 'statusReport',
      message: '$10 must be 1 or 3: DFYOM reads machine positions (MPos) from every report',
    }
  return undefined
}

/** `$22=1` first (soft limits need homing), `$22=0` last, the rest ascending. */
export function orderChanges(changes: readonly SettingChange[]): SettingChange[] {
  const rank = (c: SettingChange) => (c.n === 22 ? (c.value === 0 ? 1000 : -1) : c.n)
  return [...changes].sort((a, b) => rank(a) - rank(b))
}

/**
 * The changes to write, in order, without those equal to the controller's value; or
 * `input.malformed` with an issue per bad change at `changes.<i>.value` (all at once).
 */
export function checkSettingChanges(
  changes: readonly SettingChange[],
  current: Readonly<Record<string, number>>,
  where = 'checkSettingChanges',
): AppResult<SettingChange[]> {
  const issues: Issue[] = []
  const seen = new Set<number>()
  changes.forEach((c, i) => {
    const path = ['changes', i, 'value']
    if (seen.has(c.n)) {
      issues.push({ path, rule: 'duplicate', message: `$${c.n} is given twice` })
      return
    }
    seen.add(c.n)
    const bad = settingValueIssue(c.n, c.value)
    if (bad !== undefined)
      issues.push({
        path,
        rule: bad.rule,
        message: bad.message,
        ...(bad.params ? { params: bad.params } : {}),
      })
  })
  const next = (n: number) => changes.find((c) => c.n === n)?.value ?? current[String(n)]
  const soft = changes.findIndex((c) => c.n === 20 && c.value === 1)
  if (soft >= 0 && (next(22) ?? 0) === 0)
    issues.push({
      path: ['changes', soft, 'value'],
      rule: 'softLimitsNeedHoming',
      message: 'soft limits ($20=1) need homing on ($22=1)',
    })
  if (issues.length > 0)
    return fail('input.malformed', `${issues.length} setting(s) cannot be written`, {
      where,
      issues,
    })
  const todo = changes.filter((c) => {
    const was = current[String(c.n)]
    return was === undefined || !sameSettingValue(was, c.value)
  })
  if (todo.length === 0)
    return fail('input.malformed', 'every value equals the controller’s', {
      where,
      issues: [{ path: ['changes'], rule: 'noChanges', message: 'nothing to write' }],
    })
  return Ok(orderChanges(todo))
}

/** What the confirmation warns about (docs/modes/run-grbl-settings.md#warnings). */
export function settingWarnings(changes: readonly SettingChange[]): SettingWarning[] {
  const out: SettingWarning[] = []
  for (const { n, value } of changes) {
    const kind: SettingWarningKind | undefined = HOME_AGAIN.has(n)
      ? 'homeAgain'
      : n >= 130 && n <= 132
        ? 'travel'
        : n === 22 && value === 0
          ? 'homingOff'
          : (n === 20 || n === 21) && value === 0
            ? 'limitsOff'
            : n >= 2 && n <= 6
              ? 'signals'
              : n === 1
                ? 'stepIdle'
                : n === 13 && value === 1
                  ? 'inches'
                  : n === 32
                    ? 'laserMode'
                    : undefined
    if (kind !== undefined) out.push({ n, kind })
  }
  return out
}

/** What the runner needs from a connection. */
export interface SettingsWritePort {
  /** One line to its `ok`; `error:N` is `machine.error` with `data.code`/`data.text`. */
  command(line: string): AsyncAppResult<readonly string[]>
  /** `$$` by setting number. */
  readSettings(): AsyncAppResult<Record<string, number>>
}

/** `error:N` of a command (the sender's `machine.error`, its frame data `code`/`text`). */
const errorOf = (e: AppError): { code: number; text: string } | undefined => {
  if (e.code !== 'machine.error') return undefined
  const data = e.frames.find((f) => typeof f.data?.['code'] === 'number')?.data
  if (data === undefined) return undefined
  const text = data['text']
  return { code: data['code'] as number, text: typeof text === 'string' ? text : '' }
}

/**
 * Writes `changes` (checked and ordered by `checkSettingChanges`) one line at a time: `error:N`
 * fails that row and the next is sent; any other failure stops the batch (the rest `notSent`).
 * Then `$$` once: each sent row is `written` or `differs` by its read-back. Never `Err`: the rows
 * say what happened (`stopped` why the batch ended early).
 */
export async function writeSettings(
  port: SettingsWritePort,
  changes: readonly SettingChange[],
  current: Readonly<Record<string, number>>,
): Promise<SettingsWriteOutcome> {
  const rows: SettingWriteResult[] = []
  let stopped: AppError | undefined
  for (const c of changes) {
    const from = current[String(c.n)]
    const base = { n: c.n, ...(from === undefined ? {} : { from }), to: c.value }
    if (stopped !== undefined) {
      rows.push({ ...base, status: 'notSent' })
      continue
    }
    const r = await port.command(settingLine(c))
    if (r.isOk()) {
      rows.push({ ...base, status: 'written' })
      continue
    }
    const grbl = errorOf(r.unwrapErr())
    if (grbl !== undefined) rows.push({ ...base, status: 'error', error: grbl })
    else {
      stopped = r.unwrapErr()
      rows.push({ ...base, status: 'notSent' })
    }
  }
  const sent = rows.some((r) => r.status !== 'notSent')
  const read =
    sent && stopped?.code !== 'machine.connection' ? await port.readSettings() : undefined
  const settings = read?.isOk() === true ? read.unwrap() : undefined
  const results = rows.map((r): SettingWriteResult => {
    if (settings === undefined || r.status === 'notSent') return r
    const v = settings[String(r.n)]
    if (v === undefined) return r
    if (r.status === 'written' && !sameSettingValue(v, r.to))
      return { ...r, status: 'differs', readBack: v }
    return { ...r, readBack: v }
  })
  return {
    results,
    ...(settings === undefined ? {} : { settings }),
    ...(stopped === undefined ? {} : { stopped: stopped.message }),
  }
}

/** The settings file: a comment line, then `$N=v` in ascending order (`$$`'s own format). */
export function settingsFileText(
  settings: Readonly<Record<string, number>>,
  header: string,
): string {
  const lines = Object.entries(settings)
    .map(([k, v]) => [Number(k), v] as const)
    .filter(([n]) => Number.isSafeInteger(n))
    .sort(([a], [b]) => a - b)
    .map(([n, v]) => `$${n}=${settingNumber(v)}`)
  return [`; ${header.replace(/[\r\n]+/g, ' ')}`, ...lines, ''].join('\n')
}

/** A settings file read against the controller: what would change, what is skipped. */
export interface SettingsFileRead {
  /** GRBL 1.1 settings whose value differs from the controller's. */
  readonly changes: SettingChange[]
  /** Settings DFYOM does not write (a fork's own): skipped. */
  readonly unknown: number[]
  /** Settings equal to the controller's. */
  readonly same: number
}

/** Reads a settings file (or pasted `$$`) with the import's tolerant parser. */
export function settingsFileChanges(
  text: string,
  current: Readonly<Record<string, number>>,
  where = 'settingsFileChanges',
): AppResult<SettingsFileRead> {
  const parsed = parseSettingsText(text)
  if (parsed.settings.size === 0)
    return fail('input.malformed', 'no $N=value line found', {
      where,
      issues: [{ path: ['text'], rule: 'noSettings', message: 'no settings in the file' }],
    })
  const changes: SettingChange[] = []
  const unknown: number[] = []
  let same = 0
  for (const [n, value] of [...parsed.settings].sort(([a], [b]) => a - b)) {
    if (!GRBL_SETTINGS.has(n)) unknown.push(n)
    else {
      const was = current[String(n)]
      if (was !== undefined && sameSettingValue(was, value)) same++
      else changes.push({ n, value })
    }
  }
  return Ok({ changes, unknown, same })
}

/**
 * DF1481: the library machine's values the controller has otherwise, as changes to write. Only
 * values the machine sets: `$20`/`$23` it leaves unset are DFYOM's assumption, and `$32` is no
 * library value. Doc: docs/modes/run-machine.md#library-machine-differs-df264
 */
export function libraryMachineChanges(
  settings: Readonly<Record<string, number>>,
  machine: MachineValuesDTO,
): SettingChange[] {
  return controllerSettingsTable(settings, machine).flatMap(({ n, setting, copy }) => {
    if (copy === undefined || n === 32) return []
    const value = Number(copy.slice(setting.length + 1))
    const now = settings[String(n)]
    return now !== undefined && sameSettingValue(now, value) ? [] : [{ n, value }]
  })
}

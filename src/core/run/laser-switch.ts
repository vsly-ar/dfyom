/**
 * Switching the controller between the spindle and the laser (DF234 LZ3): the three settings GRBL
 * 1.1 reads for it (`$32` laser mode, `$30`/`$31` the `S` range), their order, the read-back, and
 * main's record of the spindle's values while the laser's are in EEPROM. Headless; the machine host
 * writes, main keeps the record. Doc: docs/modes/run-laser.md
 */
import { z } from 'zod'
import { AppError } from '../../shared/errors/app-error'
import { Err, fail, Ok, type AppResult, type AsyncAppResult } from '../../shared/result'
import { laserFromDTO, laserNeedsPowerCheck } from '../library/laser'
import { Machine } from '../library/machine'
import type { MachineValuesDTO } from '../library/machine.dto'
import { machineSettings } from './grbl/emulator/settings'
import {
  sameSettingValue,
  settingLine,
  type SettingChange,
  type SettingsWritePort,
} from './grbl/settings-write'
import { isLaserMode } from './settings-check'

const Num = z.number().finite()

/** DF234 LZ5: the calibration tests (docs/modes/run-laser-calibration.md). */
export const LASER_TESTS = ['offset', 'focus', 'grid'] as const
export type LaserTestKind = (typeof LASER_TESTS)[number]

/** The jobs with the laser and no plan: the tests and the Laser tab's session (DF1230). */
export const LASER_JOBS = [...LASER_TESTS, 'fire'] as const
export type LaserJobKind = (typeof LASER_JOBS)[number]
/** Those whose program has no marks: the test fire takes its power from the window. */
export const firesByHand = (kind: LaserJobKind | undefined): boolean =>
  kind === 'offset' || kind === 'fire'

/** `$30`, `$31`, `$32` by number. */
export const HeadSettingsSchema = z.object({ '30': Num, '31': Num, '32': Num })
export type HeadSettings = z.output<typeof HeadSettingsSchema>

/** The laser a run may switch to, from the connection's machine. */
export const RunLaserSchema = z.object({
  name: z.string().max(200),
  settings: HeadSettingsSchema,
  /** The other device's supply must be confirmed off (`laserNeedsPowerCheck`). */
  powerCheck: z.boolean(),
  /** The beam from the spindle axis (mm); absent: not measured. */
  offset: z.tuple([Num, Num]).readonly().exactOptional(),
})
export type RunLaser = z.output<typeof RunLaserSchema>

/** The machine's laser head as a run needs it; undefined without one (or when it does not load). */
export function runLaser(machine: MachineValuesDTO | undefined): RunLaser | undefined {
  if (machine?.laser === undefined) return undefined
  const laser = laserFromDTO(machine.laser, 'laser')
  if (laser.isErr()) return undefined
  const l = laser.unwrap()
  return {
    name: l.name,
    settings: { '30': l.control.maxS.canonical, '31': l.control.minS.canonical, '32': 1 },
    powerCheck: laserNeedsPowerCheck(l),
    ...l.offset.mapOr<Pick<RunLaser, 'offset'>>({}, (o) => ({
      offset: [o.x.canonical, o.y.canonical],
    })),
  }
}

/**
 * What a program's laser part was computed from (power range, beam position, focus, air), as one
 * comparable text; undefined without a laser.
 */
export function laserGeometry(machine: MachineValuesDTO | undefined): string | undefined {
  if (machine?.laser === undefined) return undefined
  const laser = laserFromDTO(machine.laser, 'laser')
  if (laser.isErr()) return undefined
  const l = laser.unwrap()
  const mm = (q: { readonly canonical: number }) => q.canonical
  return JSON.stringify([
    mm(l.control.maxS),
    mm(l.control.minS),
    l.offset.mapOr(null, (o) => [mm(o.x), mm(o.y)] as const),
    l.focusBelowNose.mapOr(null, mm),
    l.airAssist.mapOr(null, String),
  ])
}

/** The three settings of a `$$`; undefined when the controller does not print all of them. */
export function headSettings(
  settings: Readonly<Record<string, number>> | undefined,
): HeadSettings | undefined {
  const [max, min, mode] = [settings?.['30'], settings?.['31'], settings?.['32']]
  if (max === undefined || min === undefined || mode === undefined) return undefined
  return { '30': max, '31': min, '32': mode }
}

/**
 * What differs, in writing order. `$32=1` first into the laser and `$32=0` last out of it, so a
 * controller left half way always says laser mode and no run starts on it.
 */
export function headChangesTo(
  to: HeadSettings,
  current: Readonly<Record<string, number>>,
): SettingChange[] {
  const order = isLaserMode(to) ? (['32', '30', '31'] as const) : (['30', '31', '32'] as const)
  return order
    .filter((k) => current[k] === undefined || !sameSettingValue(current[k], to[k]))
    .map((k) => ({ n: Number(k), value: to[k] }))
}

export const sameHeadSettings = (a: HeadSettings, b: Readonly<Record<string, number>>): boolean =>
  headChangesTo(a, b).length === 0

/** `$32=0`, `$30=24000`, `$31=2400`: how messages and the log name them. */
export const headSettingLines = (s: HeadSettings): string[] =>
  (['32', '30', '31'] as const).map((k) => settingLine({ n: Number(k), value: s[k] }))

export interface HeadWrite {
  /** The `$$` read back, when it could be read. */
  readonly settings?: Record<string, number>
  /** Why the controller does not have `to` for certain; absent: it has. */
  readonly failure?: AppError
}

/**
 * Writes `to` (only what differs from `current`) and reads `$$` back; confirmed only when the
 * read-back has all three values. A refused line ends the writing: nothing builds on it.
 */
export async function writeHeadSettings(
  port: SettingsWritePort,
  to: HeadSettings,
  current: Readonly<Record<string, number>>,
): Promise<HeadWrite> {
  const where = 'writeHeadSettings'
  const lines = headSettingLines(to)
  const failed = (message: string, cause?: AppError): AppError =>
    new AppError('run.settings', message, {
      where,
      data: { lines, ...(cause === undefined ? {} : { reason: cause.message }) },
      ...(cause === undefined ? {} : { cause }),
    })
  let refused: AppError | undefined
  for (const c of headChangesTo(to, current)) {
    const r = await port.command(settingLine(c))
    if (r.isOk()) continue
    refused = failed(`${settingLine(c)} was not written`, r.unwrapErr())
    break
  }
  const read = await port.readSettings()
  if (read.isErr())
    return { failure: refused ?? failed('the settings could not be read back', read.unwrapErr()) }
  const settings = read.unwrap()
  if (refused !== undefined) return { settings, failure: refused }
  if (!sameHeadSettings(to, settings)) {
    const has = headSettings(settings)
    return {
      settings,
      failure: failed(
        `the controller reads back ${has === undefined ? 'no laser settings' : headSettingLines(has).join(', ')}`,
      ),
    }
  }
  return { settings }
}

// ── The record main keeps while the laser's settings are in EEPROM ─────────────────────────

/** Which machine's EEPROM a record is about. */
export interface HeadMachine {
  readonly target: 'virtual' | 'serial'
  readonly machineKey: string
  readonly libraryMachineId?: string | undefined
}

export const HeadRecordSchema = z.object({
  target: z.enum(['virtual', 'serial']),
  machineKey: z.string().max(200),
  libraryMachineId: z.string().max(200).exactOptional(),
  /** The spindle's values. */
  settings: HeadSettingsSchema,
  /** ISO time of the switch. */
  at: z.string().max(40),
})
export type HeadRecord = z.output<typeof HeadRecordSchema>

/** `<appData>/head-restore.json`: one record per machine, so none overwrites another's. */
export const HeadRestoreFileSchema = z.object({
  format: z.literal(1),
  records: z.array(HeadRecordSchema).max(100),
})

/** Main's store of the records (src/main/persistence/head-restore.ts). */
export interface HeadRestorePort {
  load(): Promise<readonly HeadRecord[]>
  /** Replaces the machine's record; durable before it resolves Ok (else the switch is refused). */
  save(record: HeadRecord): Promise<AppResult<void>>
  clear(machine: HeadMachine): Promise<void>
}

/**
 * Whether `record` is about `machine`: the same kind of connection, then the library machine when
 * both have one (its key changes with every edit, DF237), else the key.
 */
export function headRecordFor(record: HeadRecord, machine: HeadMachine): boolean {
  if (record.target !== machine.target) return false
  if (record.libraryMachineId !== undefined && machine.libraryMachineId !== undefined)
    return record.libraryMachineId === machine.libraryMachineId
  return record.machineKey === machine.machineKey
}

// ── Laser mode found without a record ──────────────────────────────────────────────────────

/**
 * What "Switch to spindle mode" writes: the machine's spindle range and `$32=0`, only what differs;
 * a manual spindle's `$30`/`$31` are not the machine's to say. Empty outside laser mode.
 */
export function spindleModeChanges(
  machine: MachineValuesDTO,
  current: Readonly<Record<string, number>>,
): SettingChange[] {
  if (!isLaserMode(current)) return []
  const off: SettingChange = { n: 32, value: 0 }
  if (machine.spindle.control !== 'gcode') return [off]
  const loaded = Machine.fromDTO(machine)
  if (loaded.isErr()) return [off]
  const s = machineSettings(loaded.unwrap())
  const range = [30, 31].flatMap((n): SettingChange[] => {
    const value = s[n]
    const was = current[String(n)]
    return value === undefined || (was !== undefined && sameSettingValue(was, value))
      ? []
      : [{ n, value }]
  })
  return [...range, off]
}

/** The modal words (`$G`) say the output is off. */
export const modesOff = (modes: readonly string[]): boolean => modes.includes('M5')

/** `M5` sent and read back with `$G`; `S0` too, so no old spindle speed becomes laser power. */
export async function outputOff(port: {
  command(line: string): AsyncAppResult<readonly string[]>
  readModes(): AsyncAppResult<readonly string[]>
}): AsyncAppResult<void> {
  const sent = await port.command('M5 S0')
  if (sent.isErr()) return Err(sent.unwrapErr())
  return confirmOff(port)
}

/** `$G` says `M5` (asked where `M5` itself is refused: Alarm). */
export async function confirmOff(port: {
  readModes(): AsyncAppResult<readonly string[]>
}): AsyncAppResult<void> {
  const modes = await port.readModes()
  if (modes.isErr()) return Err(modes.unwrapErr())
  if (modesOff(modes.unwrap())) return Ok(undefined)
  return fail('run.state', 'the controller does not confirm the laser off (M5)', {
    where: 'confirmOff',
    data: { modes: modes.unwrap().join(' ') },
    issues: [{ path: [], rule: 'laserOn', message: 'reset the controller first' }],
  })
}

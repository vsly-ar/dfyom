/**
 * Main's hold on the soft and hard limits (`$20`, `$21`) a work area calibration turned off
 * (DF221, DF1680): the record is durable before the host may write, and goes only when the values
 * are back or the user keeps the controller as it is. While `pending` is set nothing moves.
 * Doc: docs/modes/run.md#limits-left-off-df1680
 */
import type { Logger } from '../../../shared/logging'
import { fail, Ok, type AppResult, type AsyncAppResult } from '../../../shared/result'
import {
  frameSettings,
  pendingRestoreFor,
  restoreNeeded,
  sameController,
  sameRecordedController,
  SEEK_SETTINGS,
  settingLines,
  type ControllerIdentity,
  type FoundRestore,
  type LimitsNote,
  type PendingRestore,
  type SeekSetting,
  type SettingsRestorePort,
} from '../work-area-seek'

type Settings = Readonly<Record<string, number>>
type Needed = Partial<Record<SeekSetting, number>>

/** The open connection's machine, as the records name it. */
export interface LimitsMachine extends ControllerIdentity {
  readonly machineKey: string
  readonly libraryMachineId?: string | undefined
}

/** DF1682: what says a limit was on before: the library machine, the connection before this one. */
export interface LimitsBefore {
  readonly librarySoftLimits?: boolean | undefined
  readonly lastSettings?: Settings | undefined
}

/** DF1682: the connected controller, its note and its `$$`. */
interface Seen {
  readonly note: LimitsNote
  readonly settings: Settings
}

interface Held {
  readonly record: FoundRestore
  /** The values to write. */
  readonly needed: Needed
  /** The connected machine's record, as far as is known; else maybe another machine's. */
  readonly ours: boolean
  /** The values were read from this very controller: written back without asking. */
  readonly mine: boolean
  /** In the store (a virtual machine's is not). */
  readonly stored: boolean
  /** The controller refused the values: asking again would not help. */
  refused?: boolean
  failed?: boolean
}

const idOf = (r: PendingRestore) => `${r.machineKey} ${r.at}`

export class LimitsKeeper {
  private held: Held | undefined
  private seen: Seen | undefined
  /** The connection before this one, as this app last knew its `$$`. */
  private previous: Seen | undefined
  /** Counts the drops: what waited across one is stale. */
  private connection = 0
  /** Records the user said are not about the connected machine, until the app ends. */
  private readonly dismissed = new Set<string>()

  constructor(
    private readonly opts: {
      readonly store?: SettingsRestorePort | undefined
      readonly log: Logger
      readonly now: () => number
    },
  ) {}

  get pending(): { settings: Needed; lines: string[]; at: string } | undefined {
    const h = this.held
    return h === undefined
      ? undefined
      : { settings: { ...h.needed }, lines: settingLines(h.needed), at: h.record.at }
  }

  /** DF1682: limits off that were on before, and not kept off by the user. */
  get foundOff(): Needed | undefined {
    if (this.seen === undefined) return undefined
    const { note, settings } = this.seen
    const off: Needed = {}
    for (const k of SEEK_SETTINGS) {
      const on = note.on[k]
      if (on === undefined || settings[k] !== 0 || note.keptOff.includes(k)) continue
      // an interrupted calibration's is asked for as `pending`
      if (this.held?.needed[k] === undefined) off[k] = on
    }
    return Object.keys(off).length === 0 ? undefined : off
  }

  /** Whether the values are written without asking. */
  get auto(): boolean {
    return this.held?.mine === true && this.held.refused !== true
  }

  /**
   * Before a calibration: the controller's own values as read from it, durable (`durable`: a real
   * controller; a virtual one starts from its library values at every connect, DF780).
   */
  async record(
    machine: LimitsMachine,
    settings: Settings,
    durable: boolean,
  ): AsyncAppResult<PendingRestore> {
    const where = 'LimitsKeeper.record'
    const soft = settings['20']
    const hard = settings['21']
    if (soft === undefined || hard === undefined) {
      const message = 'the controller did not say its $20 and $21: nothing was written'
      return fail('run.state', message, {
        where,
        issues: [{ path: [], rule: 'limitsUnknown', message }],
      })
    }
    const record: PendingRestore = {
      format: 1,
      machineKey: machine.machineKey,
      ...(machine.libraryMachineId === undefined
        ? {}
        : { libraryMachineId: machine.libraryMachineId }),
      ...(machine.serialNumber === undefined ? {} : { serialNumber: machine.serialNumber }),
      frame: frameSettings(settings),
      settings: { '20': soft, '21': hard },
      at: new Date(this.opts.now()).toISOString(),
    }
    if (!durable || this.opts.store === undefined) return Ok(record)
    const saved: AppResult<void> = await this.opts.store.save(record)
    return saved
      .map(() => record)
      .mapErr((e) => e.withContext(where, { message: 'the original settings could not be kept' }))
  }

  /** The calibration ended with the values not written back on a connection still open. */
  left(record: PendingRestore, stored: boolean): void {
    const needed = restoreNeeded(record, { '20': 0, '21': 0 })
    if (Object.keys(needed).length === 0) {
      if (stored) void this.forget(record)
      return
    }
    this.held = { record, needed, ours: true, mine: true, stored }
  }

  /** At a connect to a real controller: what is to write back, if anything. */
  async connected(
    machine: LimitsMachine,
    settings: Settings,
    before: LimitsBefore = {},
  ): Promise<void> {
    this.drop()
    const { connection } = this
    const found = (await this.opts.store?.load()) ?? []
    const notes = (await this.opts.store?.notes()) ?? []
    // the connection closed meanwhile, and another may be open: this one's result is dropped
    if (connection !== this.connection) return
    for (const record of found) {
      const needed = restoreNeeded(record, settings)
      const ours =
        pendingRestoreFor(record, machine.machineKey, machine.libraryMachineId) &&
        sameController(record, { ...machine, settings })
      // a record of before DF1680 does not say which controller it was read from
      const mine = ours && Object.keys(record.frame ?? {}).length > 0
      if (Object.keys(needed).length === 0) {
        if (ours) await this.forget(record)
        if (connection !== this.connection) return
      } else if (mine) {
        this.held = { record, needed, ours, mine, stored: true }
        break
      } else if (!this.dismissed.has(this.dismissal(record, machine.machineKey)))
        this.held ??= { record, needed, ours, mine, stored: true }
    }
    await this.look(machine, settings, before, notes)
    if (connection !== this.connection || this.held === undefined || this.held.mine) return
    this.opts.log.warn(
      { ...this.pending, copy: this.held.record.copy },
      'limits an interrupted calibration left off, maybe of another machine: offered',
    )
  }

  /**
   * DF1682: which limits this controller had on before. Its note keeps them until the user answers:
   * the library's kept `$$` have them off from this connection on.
   */
  private async look(
    machine: LimitsMachine,
    settings: Settings,
    before: LimitsBefore,
    notes: readonly LimitsNote[],
  ): Promise<void> {
    const controller = {
      machineKey: machine.machineKey,
      ...(machine.libraryMachineId === undefined
        ? {}
        : { libraryMachineId: machine.libraryMachineId }),
      ...(machine.serialNumber === undefined ? {} : { serialNumber: machine.serialNumber }),
      frame: frameSettings(settings),
    }
    const known = notes.find((n) => sameRecordedController(n, controller))
    // the newest that is of this controller: this app's own, else the library's
    const { previous } = this
    const last = before.lastSettings ?? {}
    const lastHere =
      previous !== undefined && sameRecordedController(previous.note, controller)
        ? previous.settings
        : // without steps and travel nothing says whose they are
          Object.keys(frameSettings(last)).length > 0 &&
            sameController({ frame: frameSettings(last) }, { settings })
          ? last
          : {}
    const on: Needed = {}
    for (const k of SEEK_SETTINGS) {
      if (settings[k] !== 0) continue
      const inLibrary = k === '20' && before.librarySoftLimits === true ? 1 : undefined
      const value = known?.on[k] ?? (lastHere[k] || inLibrary)
      if (value !== undefined) on[k] = value
    }
    const keptOff = (known?.keptOff ?? []).filter((k) => settings[k] === 0)
    this.seen = { note: { ...controller, on, keptOff }, settings }
    if (this.foundOff !== undefined)
      this.opts.log.warn({ lines: settingLines(this.foundOff) }, 'limits off that were on before')
    await this.saveNote(known)
  }

  /** The note as it is now, when it says something else than `known`. */
  private async saveNote(known: LimitsNote | undefined): Promise<void> {
    const note = this.seen?.note
    if (note === undefined) return
    const says = (n: LimitsNote) => Object.keys(n.on).length > 0 || n.keptOff.length > 0
    const text = (n: LimitsNote) => JSON.stringify([n.on, n.keptOff, n.frame])
    const same = known === undefined ? !says(note) : text(note) === text(known)
    if (!same) await this.opts.store?.note(note)
  }

  /** The user keeps `limits` off in this controller: not asked again until they were on. */
  private async keepOff(limits: Needed): Promise<void> {
    const seen = this.seen
    if (seen === undefined) return
    const { note } = seen
    const keptOff = SEEK_SETTINGS.filter((k) => note.keptOff.includes(k) || limits[k] !== undefined)
    this.seen = { ...seen, note: { ...note, keptOff } }
    await this.saveNote(note)
  }

  /** The values are written: the record goes. */
  async written(): Promise<void> {
    const h = this.held
    this.held = undefined
    if (h !== undefined && this.seen !== undefined)
      await this.nowHas({ ...this.seen.settings, ...h.needed })
    if (h?.stored === true) await this.forget(h.record)
  }

  /**
   * The values could not be written; `refused`: the controller said no. Whether it is the first
   * time (the log says it once).
   */
  failed(refused: boolean): boolean {
    if (this.held === undefined) return true
    const first = this.held.failed !== true || (refused && this.held.refused !== true)
    this.held.failed = true
    if (refused) this.held.refused = true
    return first
  }

  /** `$$` read after another write: limits on again need nothing more. */
  async readBack(settings: Settings): Promise<void> {
    const h = this.held
    await this.nowHas(settings)
    if (h === undefined || Object.keys(restoreNeeded(h.record, settings)).length > 0) return
    if (h.ours) await this.written()
    else this.held = undefined
  }

  /** DF1682: the controller's `$$` after a write: a limit on again leaves the note. */
  private async nowHas(settings: Settings): Promise<void> {
    const seen = this.seen
    if (seen === undefined) return
    const { note } = seen
    const on = { ...note.on }
    for (const k of SEEK_SETTINGS) if (settings[k] !== 0) delete on[k]
    // one the user has just turned off is meant to be off
    const keptOff = SEEK_SETTINGS.filter(
      (k) => settings[k] === 0 && (note.keptOff.includes(k) || (seen.settings[k] ?? 0) !== 0),
    )
    this.seen = { note: { ...note, on, keptOff, frame: frameSettings(settings) }, settings }
    await this.saveNote(note)
  }

  /** The user keeps the controller as it is: another machine's record stays for that machine. */
  async keep(machineKey: string): Promise<void> {
    const h = this.held
    const limits = h?.needed ?? this.foundOff
    if (limits === undefined) return
    this.opts.log.warn({ lines: settingLines(limits) }, 'limits stay off: kept by the user')
    this.held = undefined
    if (h !== undefined && !h.ours) this.dismissed.add(this.dismissal(h.record, machineKey))
    await this.keepOff(limits)
    if (h?.ours === true && h.stored) await this.forget(h.record)
  }

  async forget(record: PendingRestore): Promise<void> {
    await this.opts.store?.clear(record)
  }

  /** The connection is gone; the record stays. */
  drop(): void {
    this.held = undefined
    this.previous = this.seen ?? this.previous
    this.seen = undefined
    this.connection++
  }

  private dismissal(record: PendingRestore, machineKey: string): string {
    return `${idOf(record)} ${machineKey}`
  }
}

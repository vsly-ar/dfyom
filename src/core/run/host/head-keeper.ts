/**
 * Main's record of the spindle's `$32`/`$30`/`$31` while a run has the laser's in the controller
 * (DF234 LZ3): saved before the host may write, forgotten only when a read-back has the spindle's
 * values again. One record per machine, so none reaches another one.
 * Doc: docs/modes/run-laser.md#the-restore
 */
import type { Logger } from '../../../shared/logging'
import { fail, Ok, type AsyncAppResult } from '../../../shared/result'
import {
  headRecordFor,
  headSettingLines,
  headSettings,
  sameHeadSettings,
  type HeadMachine,
  type HeadRecord,
  type HeadRestorePort,
  type HeadSettings,
} from '../laser-switch'
import { isLaserMode } from '../settings-check'

type Settings = Readonly<Record<string, number>>

/** Records for this process only: a virtual machine without a store (headless, tests). */
function memoryRecords(): HeadRestorePort {
  let records: readonly HeadRecord[] = []
  return {
    load: () => Promise.resolve(records),
    save: (r) => {
      records = [...records.filter((x) => !headRecordFor(x, r)), r]
      return Promise.resolve(Ok(undefined))
    },
    clear: (m) => {
      records = records.filter((x) => !headRecordFor(x, m))
      return Promise.resolve()
    },
  }
}

export class HeadKeeper {
  /** The open connection's record: the spindle's values are not confirmed back yet. */
  private held: HeadRecord | undefined
  /** Not written back by itself: the user's (the status `pendingHeadRestore`). */
  private offered = false
  /** Writes of the store in order: a clear never overtakes the next run's save. */
  private chain: Promise<unknown> = Promise.resolve()
  private readonly memory = memoryRecords()

  constructor(
    private readonly opts: {
      readonly store?: HeadRestorePort | undefined
      readonly log: Logger
      readonly now: () => number
    },
  ) {}

  /** The record of the open connection, when the spindle's values are not confirmed back. */
  get pending(): HeadRecord | undefined {
    return this.held
  }

  /** What the status offers: a restore that did not happen by itself. */
  get offer(): { lines: string[]; at: string } | undefined {
    return this.held === undefined || !this.offered
      ? undefined
      : { lines: headSettingLines(this.held.settings), at: this.held.at }
  }

  /**
   * Before the switch to the laser: the controller's own values, durable before it resolves Ok. A
   * switch repeated in the same run keeps the record it made.
   */
  async record(machine: HeadMachine, current: Settings | undefined): AsyncAppResult<HeadSettings> {
    const where = 'HeadKeeper.record'
    if (this.held !== undefined) return Ok(this.held.settings)
    const refuse = (message: string) =>
      fail('run.state', message, {
        where,
        issues: [{ path: ['recorded'], rule: 'headNotRecorded', message }],
      })
    const settings = headSettings(current)
    if (settings === undefined || isLaserMode(settings))
      return refuse("the controller's spindle settings are not known: nothing was written")
    const store = this.storeOf(machine)
    if (store === undefined)
      return refuse("the spindle's settings cannot be recorded here: nothing was written")
    const { libraryMachineId: id, ...rest } = machine
    const record: HeadRecord = {
      ...rest,
      ...(id === undefined ? {} : { libraryMachineId: id }),
      settings,
      at: new Date(this.opts.now()).toISOString(),
    }
    const saved = await this.inOrder(() => store.save(record))
    if (saved.isErr())
      return saved
        .map(() => settings)
        .mapErr((e) =>
          e.withContext(where, { message: "the spindle's settings could not be recorded" }),
        )
    this.held = record
    return Ok(settings)
  }

  /** `$$` read back: with the spindle's values in it the record has done its job. */
  readBack(settings: Settings): void {
    if (this.held !== undefined && sameHeadSettings(this.held.settings, settings)) this.forget()
  }

  /**
   * At a connect: the machine's record, when its values must go back. `auto`: the controller is
   * still in laser mode, so they are written at once; `$32=0` with another range was written by
   * somebody since (the switch writes `$32=0` last), so it is offered instead.
   */
  async connected(machine: HeadMachine, settings: Settings): Promise<'auto' | 'offer' | undefined> {
    this.drop()
    const store = this.storeOf(machine)
    if (store === undefined) return undefined
    const records = await this.inOrder(() => store.load())
    const mine = records.find((r) => headRecordFor(r, machine))
    if (mine === undefined) return undefined
    this.held = mine
    this.readBack(settings)
    if (this.held === undefined) return undefined
    if (isLaserMode(settings)) return 'auto'
    this.offered = true
    return 'offer'
  }

  /** The values could not be written back: the user's to do (kept for the next connect too). */
  failed(): void {
    if (this.held !== undefined) this.offered = true
  }

  /** The record goes: confirmed back, or the user keeps the controller as it is. */
  forget(): void {
    const r = this.held
    this.drop()
    if (r === undefined) return
    const store = this.storeOf(r)
    if (store !== undefined) void this.inOrder(() => store.clear(r))
    this.opts.log.info({ lines: headSettingLines(r.settings) }, 'head settings record cleared')
  }

  /** The connection ended: the record stays in the store for the next connect. */
  drop(): void {
    this.held = undefined
    this.offered = false
  }

  private storeOf(machine: HeadMachine): HeadRestorePort | undefined {
    // a real controller's values must outlive this process
    return this.opts.store ?? (machine.target === 'virtual' ? this.memory : undefined)
  }

  private inOrder<T>(f: () => Promise<T>): Promise<T> {
    const next = this.chain.then(f)
    this.chain = next.catch(() => undefined)
    return next
  }
}

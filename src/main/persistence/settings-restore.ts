// The pending settings restores `<appData>/settings-restore.json` (hardening DF221): main's store
// behind the core's `SettingsRestorePort`. Work area calibration saves the original `$20`/`$21`
// here (atomic: temp, fsync, rename) before it turns them off and clears them once they are back; a
// connect to the same machine finds them after a lost connection or a crash and writes them back.
// DF1680: the records of the app's other copies are found too. Their folders are only read: what
// this copy has written back it notes as `done` in its own file, which the other copy reads.
// An unreadable file is moved aside and told: the machine may still have them off (alpha EX12).
// Doc: docs/modes/run.md#limits-left-off-df1680 · contract: src/core/run/work-area-seek.ts
import { join } from 'node:path'
import type { z } from 'zod'
import { readKnown } from '../../shared/known'
import type { Logger } from '../../shared/logging'
import { parseWith } from '../../shared/parse'
import type { DamageNotice } from '../../shared/preload-api'
import { Err, fail, Ok, tryCatch, type AppResult } from '../../shared/result'
import {
  PendingRestoreSchema,
  sameRecordedController,
  SettingsRestoreFileSchema,
  type PendingRestore,
  type SettingsRestorePort,
} from '../../core/run/work-area-seek'
import { moveDamagedAside } from './damaged'
import { errnoCode, nodeFs, writeFileAtomic, type PersistFs } from './fs'
import type { AppCopy } from './paths'

export const SETTINGS_RESTORE_FILE = 'settings-restore.json'

type Kept = Omit<z.output<typeof SettingsRestoreFileSchema>, 'format'>
type Id = Pick<PendingRestore, 'machineKey' | 'at'>

const NONE: Kept = { records: [], done: [] }
/** Controllers with a note (DF1682), newest last. */
const NOTES_KEPT = 100
/** Notes of `done` kept, newest last: far more than there are calibrations cut short. */
const DONE_KEPT = 50

const same = (a: Id, b: Id) => a.machineKey === b.machineKey && a.at === b.at
const listed = (ids: readonly Id[], r: Id) => ids.some((x) => same(x, r))

/** `own`: this copy's file, where content of a later version is refused; another copy may be newer. */
function parse(text: string, own: boolean): AppResult<Kept> {
  const read = own ? readKnown : parseWith
  return tryCatch(() => JSON.parse(text) as unknown, 'input.malformed', 'not JSON').andThen(
    (raw): AppResult<Kept> =>
      // a file of before DF1680: one record alone
      (raw as { format?: unknown } | null)?.format === 1
        ? read(PendingRestoreSchema, raw, 'loadSettingsRestore').map((r) => ({
            records: [r],
            done: [],
          }))
        : read(SettingsRestoreFileSchema, raw, 'loadSettingsRestore'),
  )
}

export function createSettingsRestoreStore(o: {
  readonly appData: string
  /** The other copies of the app (`otherCopies`); undefined: a data folder of its own, none. */
  readonly others?: readonly AppCopy[] | undefined
  readonly log: Logger
  readonly fs?: PersistFs
  readonly onDamage?: (notice: DamageNotice) => void
}): SettingsRestorePort {
  const fs = o.fs ?? nodeFs
  const file = join(o.appData, SETTINGS_RESTORE_FILE)

  const readOwn = async (): Promise<AppResult<Kept>> => {
    let bytes: Uint8Array
    try {
      bytes = await fs.readFile(file)
    } catch (e) {
      if (errnoCode(e) === 'ENOENT') return Ok(NONE)
      return fail('persist.io', 'settings restore records unreadable', {
        where: 'loadSettingsRestore',
        data: { file },
        cause: e,
      })
    }
    const parsed = parse(new TextDecoder().decode(bytes), true)
    if (parsed.isOk()) return parsed
    const e = parsed.unwrapErr()
    o.log.warn({ file, err: e.toJSON() }, 'settings restore records invalid; moved aside')
    const path = await moveDamagedAside(fs, file, bytes, o.log)
    o.onDamage?.({
      kind: 'softLimits',
      ...(path === undefined ? {} : { file: path }),
      ...(e.code === 'persist.newer' ? { newer: true } : {}),
    })
    return Ok(NONE)
  }

  const readOther = async ({ name, folder }: AppCopy): Promise<Kept> => {
    const other = join(folder, SETTINGS_RESTORE_FILE)
    try {
      const parsed = parse(new TextDecoder().decode(await fs.readFile(other)), false)
      if (parsed.isOk()) return parsed.unwrap()
      o.log.warn({ name, err: parsed.unwrapErr().toJSON() }, 'settings restore of a copy invalid')
    } catch (e) {
      if (errnoCode(e) !== 'ENOENT')
        o.log.warn({ name, err: String(e) }, 'settings restore of a copy unreadable')
    }
    return NONE
  }

  const write = (k: Kept) => writeFileAtomic(fs, file, `${JSON.stringify({ format: 2, ...k })}\n`)

  // one after the other: a clear reads and writes the same file as the next save
  let tail: Promise<unknown> = Promise.resolve()
  const inOrder = <T>(f: () => Promise<T>): Promise<T> => {
    const r = tail.then(f)
    tail = r.catch(() => undefined)
    return r
  }

  return {
    load: () =>
      inOrder(async () => {
        const read = await readOwn()
        if (read.isErr()) {
          // it stays: the limits may still be off, and a later connect may read it
          o.log.warn({ err: read.unwrapErr().toJSON() }, 'settings restore records unreadable')
          o.onDamage?.({ kind: 'softLimits' })
        }
        const own = read.unwrapOr(NONE)
        const others = await Promise.all(
          (o.others ?? []).map(async (c) => ({ name: c.name, kept: await readOther(c) })),
        )
        return [
          ...own.records.filter((r) => !others.some((c) => listed(c.kept.done, r))),
          ...others.flatMap(({ name, kept }) =>
            kept.records.filter((r) => !listed(own.done, r)).map((r) => ({ ...r, copy: name })),
          ),
        ]
      }),
    save: (record) =>
      inOrder(async () => {
        const read = await readOwn()
        if (read.isErr()) return Err(read.unwrapErr())
        const { records, ...rest } = read.unwrap()
        return write({
          ...rest,
          records: [...records.filter((r) => !sameRecordedController(r, record)), record],
        })
      }),
    clear: (record) =>
      inOrder(async () => {
        const read = await readOwn()
        if (read.isErr()) return
        const { records, done, ...rest } = read.unwrap()
        const { machineKey, at } = record
        if (record.copy === undefined && !listed(records, record)) return
        const left = {
          ...rest,
          records: records.filter((r) => !same(r, record)),
          done:
            record.copy === undefined || listed(done, record)
              ? done
              : [...done, { machineKey, at }].slice(-DONE_KEPT),
        }
        const cleared = await write(left)
        if (cleared.isErr())
          o.log.warn({ file, err: cleared.unwrapErr().toJSON() }, 'settings restore not removed')
      }),
    notes: () => inOrder(async () => (await readOwn()).unwrapOr(NONE).limits ?? []),
    note: (note) =>
      inOrder(async () => {
        const read = await readOwn()
        if (read.isErr()) return
        const kept = read.unwrap()
        const others = (kept.limits ?? []).filter((n) => !sameRecordedController(n, note))
        const says = Object.keys(note.on).length > 0 || note.keptOff.length > 0
        const limits = says ? [...others, note].slice(-NOTES_KEPT) : others
        const written = await write({ ...kept, limits })
        if (written.isErr())
          o.log.warn({ file, err: written.unwrapErr().toJSON() }, 'limits note not saved')
      }),
  }
}

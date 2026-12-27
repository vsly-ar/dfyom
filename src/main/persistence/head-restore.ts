// The spindle's `$32`/`$30`/`$31` of machines a laser run has switched, `<appData>/head-restore.json`
// (DF234 LZ3): main's store behind the core's `HeadRestorePort`, one record per machine, written
// atomically (temp, fsync, rename) before the controller is. An invalid file is moved aside, told and
// counts as empty (alpha EX12); one that cannot be read refuses the next save, and so the switch.
// Doc: docs/modes/run-laser.md#the-restore · contract: src/core/run/laser-switch.ts
import { join } from 'node:path'
import { readKnown } from '../../shared/known'
import type { Logger } from '../../shared/logging'
import type { DamageNotice } from '../../shared/preload-api'
import { Err, Ok, fail, tryCatch, type AppResult } from '../../shared/result'
import {
  HeadRestoreFileSchema,
  headRecordFor,
  type HeadRecord,
  type HeadRestorePort,
} from '../../core/run/laser-switch'
import { moveDamagedAside } from './damaged'
import { errnoCode, nodeFs, writeFileAtomic, type PersistFs } from './fs'

export const HEAD_RESTORE_FILE = 'head-restore.json'

export function createHeadRestoreStore(o: {
  readonly appData: string
  readonly log: Logger
  readonly fs?: PersistFs
  readonly onDamage?: (notice: DamageNotice) => void
}): HeadRestorePort {
  const fs = o.fs ?? nodeFs
  const file = join(o.appData, HEAD_RESTORE_FILE)
  const read = async (): Promise<AppResult<readonly HeadRecord[]>> => {
    let bytes: Uint8Array
    try {
      bytes = await fs.readFile(file)
    } catch (e) {
      if (errnoCode(e) === 'ENOENT') return Ok([])
      return fail('persist.io', 'head settings records unreadable', {
        where: 'loadHeadRestore',
        data: { file },
        cause: e,
      })
    }
    const text = new TextDecoder().decode(bytes)
    const parsed = tryCatch(
      () => JSON.parse(text) as unknown,
      'input.malformed',
      'not JSON',
    ).andThen((raw) => readKnown(HeadRestoreFileSchema, raw, 'loadHeadRestore'))
    if (parsed.isOk()) return Ok(parsed.unwrap().records)
    o.log.warn(
      { file, err: parsed.unwrapErr().toJSON() },
      'head settings records invalid; moved aside',
    )
    const path = await moveDamagedAside(fs, file, bytes, o.log)
    o.onDamage?.({
      kind: 'headSettings',
      ...(path === undefined ? {} : { file: path }),
      ...(parsed.unwrapErr().code === 'persist.newer' ? { newer: true } : {}),
    })
    return Ok([])
  }
  const write = (records: readonly HeadRecord[]) =>
    writeFileAtomic(fs, file, `${JSON.stringify({ format: 1, records })}\n`)
  return {
    async load() {
      const r = await read()
      if (r.isErr()) o.log.warn({ err: r.unwrapErr().toJSON() }, 'head settings records unreadable')
      return r.unwrapOr([])
    },
    async save(record) {
      const r = await read()
      if (r.isErr()) return Err(r.unwrapErr())
      return write([...r.unwrap().filter((x) => !headRecordFor(x, record)), record])
    },
    async clear(machine) {
      const r = await read()
      if (r.isErr()) return
      const left = r.unwrap().filter((x) => !headRecordFor(x, machine))
      if (left.length === r.unwrap().length) return
      const done = await write(left)
      if (done.isErr())
        o.log.warn({ file, err: done.unwrapErr().toJSON() }, 'head settings record not removed')
    },
  }
}

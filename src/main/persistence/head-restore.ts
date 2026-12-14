// The spindle's `$32`/`$30`/`$31` of machines a laser run has switched, `<appData>/head-restore.json`
// (DF234 LZ3): main's store behind the core's `HeadRestorePort`, one record per machine, written
// atomically (temp, fsync, rename) before the controller is. An invalid file is logged and counts as empty
// (pre-alpha, no migration); one that cannot be read refuses the next save, and so the switch.
// Doc: docs/modes/run-laser.md#the-restore · contract: src/core/run/laser-switch.ts
import { join } from 'node:path'
import type { Logger } from '../../shared/logging'
import { parseWith } from '../../shared/parse'
import { Err, Ok, fail, tryCatch, type AppResult } from '../../shared/result'
import {
  HeadRestoreFileSchema,
  headRecordFor,
  type HeadRecord,
  type HeadRestorePort,
} from '../../core/run/laser-switch'
import { errnoCode, nodeFs, writeFileAtomic, type PersistFs } from './fs'

export const HEAD_RESTORE_FILE = 'head-restore.json'

export function createHeadRestoreStore(o: {
  readonly appData: string
  readonly log: Logger
  readonly fs?: PersistFs
}): HeadRestorePort {
  const fs = o.fs ?? nodeFs
  const file = join(o.appData, HEAD_RESTORE_FILE)
  const read = async (): Promise<AppResult<readonly HeadRecord[]>> => {
    let text: string
    try {
      text = new TextDecoder().decode(await fs.readFile(file))
    } catch (e) {
      if (errnoCode(e) === 'ENOENT') return Ok([])
      return fail('persist.io', 'head settings records unreadable', {
        where: 'loadHeadRestore',
        data: { file },
        cause: e,
      })
    }
    const parsed = tryCatch(
      () => JSON.parse(text) as unknown,
      'input.malformed',
      'not JSON',
    ).andThen((raw) => parseWith(HeadRestoreFileSchema, raw, 'loadHeadRestore'))
    if (parsed.isOk()) return Ok(parsed.unwrap().records)
    o.log.warn({ file, err: parsed.unwrapErr().toJSON() }, 'head settings records invalid')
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

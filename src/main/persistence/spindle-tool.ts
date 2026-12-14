// The tool in the spindle `<appData>/spindle-tool.json` (hardening DF712): main's store behind the
// core's `SpindleToolPort`. Read once at launch; saves are atomic (temp, fsync, rename) and
// serialized, the latest record winning. A record that cannot be read counts as none, and one that
// cannot be written removes the old one: an old record could name a tool that was taken out, none
// only makes the next run wait at its first tool.
// Doc: docs/modes/run.md#the-tool-in-the-spindle-hardening-df712 · contract: src/core/run/spindle-tool.ts
import { join } from 'node:path'
import type { Logger } from '../../shared/logging'
import { parseWith } from '../../shared/parse'
import { tryCatch } from '../../shared/result'
import {
  SpindleRecordSchema,
  type SpindleRecord,
  type SpindleToolPort,
} from '../../core/run/spindle-tool'
import { errnoCode, nodeFs, writeFileAtomic, type PersistFs } from './fs'

export const SPINDLE_TOOL_FILE = 'spindle-tool.json'

export interface SpindleToolStore extends SpindleToolPort {
  /** Resolves when every queued save has finished (tests, quit). */
  flush(): Promise<void>
}

async function load(file: string, log: Logger, fs: PersistFs): Promise<SpindleRecord | undefined> {
  let text: string
  try {
    text = new TextDecoder().decode(await fs.readFile(file))
  } catch (e) {
    if (errnoCode(e) !== 'ENOENT') log.warn({ file, err: String(e) }, 'spindle tool unreadable')
    return undefined
  }
  const parsed = tryCatch(() => JSON.parse(text) as unknown, 'input.malformed', 'not JSON').andThen(
    (raw) => parseWith(SpindleRecordSchema, raw, 'loadSpindleTool'),
  )
  if (parsed.isOk()) return parsed.unwrap()
  log.warn({ file, err: parsed.unwrapErr().toJSON() }, 'spindle tool record invalid; not used')
  return undefined
}

export async function openSpindleToolStore(o: {
  readonly appData: string
  readonly log: Logger
  readonly fs?: PersistFs
}): Promise<SpindleToolStore> {
  const fs = o.fs ?? nodeFs
  const file = join(o.appData, SPINDLE_TOOL_FILE)
  let tail: Promise<void> = Promise.resolve()
  /** The record to write next; saves while a write runs replace it (latest wins). */
  let next: SpindleRecord | undefined
  return {
    initial: await load(file, o.log, fs),
    save(record) {
      const queued = next !== undefined
      next = record
      if (queued) return
      tail = tail.then(async () => {
        const r = next
        next = undefined
        if (r === undefined) return
        const saved = await writeFileAtomic(fs, file, `${JSON.stringify(r)}\n`)
        if (saved.isOk()) return
        o.log.warn({ file, err: saved.unwrapErr().toJSON() }, 'spindle tool not saved; removed')
        try {
          await fs.unlink(file)
        } catch (e) {
          if (errnoCode(e) !== 'ENOENT')
            o.log.error({ file, err: String(e) }, 'old spindle tool record not removed')
        }
      })
    },
    flush: () => tail,
  }
}

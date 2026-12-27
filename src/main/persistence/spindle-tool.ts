// The tool in the spindle `<appData>/spindle-tool.json` (hardening DF712): main's store behind the
// core's `SpindleToolPort`. Saves are atomic (temp, fsync, rename) and serialized, the latest record
// winning. A record that cannot be read counts as none, and one that cannot be written removes the
// old one: an old record could name a tool that was taken out, none only makes the next run wait at
// its first tool.
// DF1536: another copy of the app (DFYSM beside DFYOM) may change the tool unseen. So every write
// carries a new `use` id, a connection to a real machine writes, and a record names the ids the
// other copies' records had: it counts only while they are the same. Ids and not times, so a clock
// set back proves nothing wrong. Read only: the other copies' folders are never written.
// Doc: docs/modes/run.md#two-copies-of-the-app-df1536 · contract: src/core/run/spindle-tool.ts
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { readKnown } from '../../shared/known'
import type { Logger } from '../../shared/logging'
import { parseWith } from '../../shared/parse'
import { tryCatch } from '../../shared/result'
import {
  SPINDLE_RECORD_FORMAT,
  SpindleRecordSchema,
  type SpindleMachine,
  type SpindleRecord,
  type SpindleToolPort,
} from '../../core/run/spindle-tool'
import { errnoCode, nodeFs, writeFileAtomic, type PersistFs } from './fs'
import type { AppCopy } from './paths'

export const SPINDLE_TOOL_FILE = 'spindle-tool.json'

const UseId = z.string().min(1).max(100)
/** On disk; a version before DF1536 writes neither field, and drops them when it writes. */
const StoredSchema = SpindleRecordSchema.extend({
  /** New with every write of this file. */
  use: UseId.exactOptional(),
  /** The `use` of every other installed copy when this one connected; absent: not known. */
  others: z.record(z.string(), UseId).exactOptional(),
})
type Uses = Readonly<Record<string, string>>

/** The machine of a record that names none: written before this copy has used one. */
const NO_MACHINE = { id: 'none', link: 'none' } as const

export interface SpindleToolStore extends SpindleToolPort {
  /** Resolves when every queued save has finished (tests, quit). */
  flush(): Promise<void>
}

/** `other`: another copy's record, read for its `use` only; that copy may be newer. */
async function load(file: string, log: Logger, fs: PersistFs, other = false) {
  let text: string
  try {
    text = new TextDecoder().decode(await fs.readFile(file))
  } catch (e) {
    if (errnoCode(e) !== 'ENOENT') log.warn({ file, err: String(e) }, 'spindle tool unreadable')
    return undefined
  }
  const parsed = tryCatch(() => JSON.parse(text) as unknown, 'input.malformed', 'not JSON').andThen(
    (raw) => (other ? parseWith : readKnown)(StoredSchema, raw, 'loadSpindleTool'),
  )
  if (parsed.isOk()) return parsed.unwrap()
  log.warn({ file, err: parsed.unwrapErr().toJSON() }, 'spindle tool record invalid; not used')
  return undefined
}

const sameUses = (a: Uses, b: Uses): boolean =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([name, use]) => b[name] === use)

export async function openSpindleToolStore(o: {
  readonly appData: string
  /** The other copies of the app (`otherCopies`); undefined: they cannot be told, nothing counts. */
  readonly others: readonly AppCopy[] | undefined
  readonly log: Logger
  readonly fs?: PersistFs
}): Promise<SpindleToolStore> {
  const fs = o.fs ?? nodeFs
  const file = join(o.appData, SPINDLE_TOOL_FILE)
  let tail: Promise<void> = Promise.resolve()
  /** The record to write next; saves while a write runs replace it (latest wins). */
  let next: SpindleRecord | undefined
  /** What the other copies' records said at this copy's last connection. */
  let seen: Uses | undefined
  /** The last write failed: a file that is still there is an old one. */
  let stale = false

  /** The `use` of each other copy that is installed; undefined when one cannot be told. */
  const otherUses = async (): Promise<Uses | undefined> => {
    if (o.others === undefined) return undefined
    const uses: Record<string, string> = {}
    for (const { name, folder } of o.others) {
      try {
        if ((await fs.stat(folder)) === undefined) continue
      } catch (e) {
        o.log.warn({ folder, err: String(e) }, 'other copy of the app unreadable')
        return undefined
      }
      // none, or one without an id: a version that does not say when it uses a machine
      const use = (await load(join(folder, SPINDLE_TOOL_FILE), o.log, fs, true))?.use
      if (use === undefined) return undefined
      uses[name] = use
    }
    return uses
  }

  const write = async (r: SpindleRecord): Promise<boolean> => {
    const stored: z.output<typeof StoredSchema> = {
      ...bare(r),
      use: randomUUID(),
      ...(seen === undefined ? {} : { others: seen }),
    }
    const saved = await writeFileAtomic(fs, file, `${JSON.stringify(stored)}\n`)
    stale = saved.isErr()
    if (saved.isOk()) return true
    o.log.warn({ file, err: saved.unwrapErr().toJSON() }, 'spindle tool not saved; removed')
    try {
      await fs.unlink(file)
    } catch (e) {
      if (errnoCode(e) !== 'ENOENT')
        o.log.error({ file, err: String(e) }, 'old spindle tool record not removed')
    }
    return false
  }

  const recall = async (): Promise<SpindleRecord | undefined> => {
    // read again, not remembered: another window of this copy (npm run dev) has the same file
    const own = stale ? undefined : await load(file, o.log, fs)
    seen = await otherUses()
    const counts =
      own?.use !== undefined &&
      own.others !== undefined &&
      seen !== undefined &&
      sameUses(own.others, seen)
    const record = counts ? bare(own) : none(own?.machine)
    // this copy uses the machine from now on: no other copy's record counts any more
    const said = await write(record)
    return counts && said ? record : undefined
  }

  // says that this version tells its uses, so the other copies need not doubt it before its first
  if (o.others !== undefined && (await load(file, o.log, fs))?.use === undefined)
    await write(none())

  return {
    recall() {
      const r = tail.then(recall)
      tail = r.then(() => undefined)
      return r
    },
    save(record) {
      const queued = next !== undefined
      next = record
      if (queued) return
      tail = tail.then(async () => {
        const r = next
        next = undefined
        if (r !== undefined) await write(r)
      })
    },
    flush: () => tail,
  }
}

/** A record of a tool that is not known. */
const none = (machine: SpindleMachine = NO_MACHINE): SpindleRecord => ({
  format: SPINDLE_RECORD_FORMAT,
  machine,
  at: new Date().toISOString(),
})

/** The core's record, without what only the file has. */
const bare = ({ format, machine, tool, cutSince, at }: SpindleRecord): SpindleRecord => ({
  format,
  machine,
  ...(tool === undefined ? {} : { tool }),
  ...(cutSince === undefined ? {} : { cutSince }),
  at,
})

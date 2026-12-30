// What the real machine cut, `<appData>/cut-ledger.json` (hardening DF1692): main's store behind the
// core's `CutLedgerPort`. Saves are atomic (temp, fsync, rename) and serialized, the latest winning.
// A file that cannot be read, or not written, counts as none: then nothing is known of the piece and
// a start asks. Apart from the run journal, so an older version of the app reads its journal as ever.
// Doc: docs/modes/run-operations.md#what-else-ran-df1692 · contract: src/core/run/cut-ledger.ts
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { Logger } from '../../shared/logging'
import { parseWith } from '../../shared/parse'
import { tryCatch } from '../../shared/result'
import { CutLedgerSchema, type CutLedger, type CutLedgerPort } from '../../core/run/cut-ledger'
import { errnoCode, nodeFs, writeFileAtomic, type PersistFs } from './fs'

export const CUT_LEDGER_FILE = 'cut-ledger.json'

export interface CutLedgerStore extends CutLedgerPort {
  /** Resolves when every queued save has finished (tests, quit). */
  flush(): Promise<void>
}

async function load(file: string, log: Logger, fs: PersistFs): Promise<CutLedger | undefined> {
  let text: string
  try {
    text = new TextDecoder().decode(await fs.readFile(file))
  } catch (e) {
    if (errnoCode(e) !== 'ENOENT') log.warn({ file, err: String(e) }, 'cut ledger unreadable')
    return undefined
  }
  const parsed = tryCatch(() => JSON.parse(text) as unknown, 'input.malformed', 'not JSON').andThen(
    (raw) => parseWith(CutLedgerSchema, raw, 'loadCutLedger'),
  )
  if (parsed.isOk()) return parsed.unwrap()
  log.warn({ file, err: parsed.unwrapErr().toJSON() }, 'cut ledger invalid; not used')
  return undefined
}

export async function openCutLedgerStore(o: {
  readonly appData: string
  readonly log: Logger
  readonly fs?: PersistFs
}): Promise<CutLedgerStore> {
  const fs = o.fs ?? nodeFs
  const file = join(o.appData, CUT_LEDGER_FILE)
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
  let tail: Promise<void> = Promise.resolve()
  /** To write next; saves while a write runs replace it (latest wins). */
  let next: CutLedger | undefined

  let told = false

  /** Whether it is on disk. Through a file of its own: another app may write at the same time. */
  const write = async (ledger: CutLedger): Promise<boolean> => {
    const text = `${JSON.stringify(ledger)}\n`
    const saved = await writeFileAtomic(fs, file, text, tmp)
    if (saved.isOk()) return true
    if (!told) o.log.warn({ file, err: saved.unwrapErr().toJSON() }, 'cut ledger cannot be written')
    told = true
    try {
      await fs.unlink(file)
    } catch (e) {
      if (errnoCode(e) !== 'ENOENT') o.log.debug({ file, err: String(e) }, 'old one not removed')
    }
    return false
  }
  // one that cannot be written again is not of the last run
  const read = await load(file, o.log, fs)
  const found = read !== undefined && (await write(read)) ? read : undefined

  return {
    found,
    save({ format, records, last, ended }) {
      const queued = next !== undefined
      next = {
        format,
        records,
        ...(last === undefined ? {} : { last }),
        ...(ended === undefined ? {} : { ended }),
      }
      if (queued) return
      tail = tail.then(async () => {
        const l = next
        next = undefined
        if (l !== undefined) await write(l)
      })
    },
    flush: () => tail,
  }
}

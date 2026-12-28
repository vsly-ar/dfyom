// On which surface each machine's Z zero lies, `<appData>/zero-level.json` (DF1558): main's store
// behind the core's `ZeroLevelPort`. Saves are atomic (temp, fsync, rename) and serialized, the
// latest winning. A file that cannot be read says that records were lost, never that there are none;
// a write that fails empties the file, so an old record does not speak for a newer zero.
// DF1571: the other copies' files are read too, never written.
// Doc: docs/modes/z-reference.md#the-zero-level-over-connections-df1558
import { join } from 'node:path'
import type { Logger } from '../../shared/logging'
import { parseWith } from '../../shared/parse'
import { tryCatch } from '../../shared/result'
import {
  ZERO_LEVEL_FORMAT,
  ZeroLevelFileSchema,
  type KeptZeroLevel,
  type ZeroLevelPort,
  type ZeroLevelSource,
} from '../../core/run/zero-level'
import { errnoCode, nodeFs, writeFileAtomic, type PersistFs } from './fs'
import type { AppCopy } from './paths'

export const ZERO_LEVEL_FILE = 'zero-level.json'

export interface ZeroLevelStore extends ZeroLevelPort {
  /** Resolves when every queued save has finished (tests, quit). */
  flush(): Promise<void>
}

const LOST: ZeroLevelSource = { machines: [], lost: true }

async function load(file: string, log: Logger, fs: PersistFs): Promise<ZeroLevelSource> {
  let text: string
  try {
    text = new TextDecoder().decode(await fs.readFile(file))
  } catch (e) {
    // no file: this copy has not used a machine yet
    if (errnoCode(e) === 'ENOENT') return { machines: [] }
    log.warn({ file, err: String(e) }, 'zero levels unreadable')
    return LOST
  }
  const parsed = tryCatch(() => JSON.parse(text) as unknown, 'input.malformed', 'not JSON').andThen(
    (raw) => parseWith(ZeroLevelFileSchema, raw, 'loadZeroLevels'),
  )
  if (parsed.isOk()) {
    const { machines, onTop = [], lost } = parsed.unwrap()
    return { machines: [...machines, ...onTop], ...(lost === undefined ? {} : { lost }) }
  }
  log.warn({ file, err: parsed.unwrapErr().toJSON() }, 'zero levels invalid; not used')
  return LOST
}

export function openZeroLevelStore(o: {
  readonly appData: string
  /** The other copies of the app (`otherCopies`); undefined: a data folder of its own, none. */
  readonly others: readonly AppCopy[] | undefined
  readonly log: Logger
  readonly fs?: PersistFs
}): ZeroLevelStore {
  const fs = o.fs ?? nodeFs
  const file = join(o.appData, ZERO_LEVEL_FILE)
  let tail: Promise<void> = Promise.resolve()
  /** To write next; saves while a write runs replace it (latest wins). */
  let next: readonly KeptZeroLevel[] | undefined
  /** This copy's records were lost once: machines without one stay not known. */
  let lost = false

  const recall = async (): Promise<readonly ZeroLevelSource[]> => {
    const own = await load(file, o.log, fs)
    lost ||= own.lost === true
    const others = (o.others ?? []).map((c) => load(join(c.folder, ZERO_LEVEL_FILE), o.log, fs))
    return [lost ? { ...own, lost } : own, ...(await Promise.all(others))]
  }

  const write = async (machines: readonly KeptZeroLevel[]): Promise<void> => {
    const stored = {
      format: ZERO_LEVEL_FORMAT,
      machines: machines.filter((k) => k.level < 0),
      onTop: machines.filter((k) => k.level === 0),
      ...(lost ? { lost } : {}),
    }
    const saved = await writeFileAtomic(fs, file, `${JSON.stringify(stored)}\n`)
    if (saved.isOk()) return
    o.log.warn({ file, err: saved.unwrapErr().toJSON() }, 'zero levels not saved; emptied')
    lost = true
    try {
      // an empty file needs no room on a full disk, and reads as lost
      await fs.writeFile(file, '')
    } catch (e) {
      o.log.error({ file, err: String(e) }, 'old zero levels not emptied')
    }
  }

  return {
    recall() {
      const r = tail.then(recall)
      tail = r.then(() => undefined)
      return r
    },
    save(kept) {
      const queued = next !== undefined
      next = kept
      if (queued) return
      tail = tail.then(async () => {
        const machines = next
        next = undefined
        if (machines !== undefined) await write(machines)
      })
    },
    flush: () => tail,
  }
}

// The machines whose Z zero is on a surface below the stock top, `<appData>/zero-level.json`
// (DF1558): main's store behind the core's `ZeroLevelPort`. Saves are atomic (temp, fsync, rename)
// and serialized, the latest winning. A write that fails leaves the old file: its G54 Z no longer
// agrees with the controller's, so the level reads as not known, never as another one.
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
} from '../../core/run/zero-level'
import { errnoCode, nodeFs, writeFileAtomic, type PersistFs } from './fs'

export const ZERO_LEVEL_FILE = 'zero-level.json'

export interface ZeroLevelStore extends ZeroLevelPort {
  /** Resolves when every queued save has finished (tests, quit). */
  flush(): Promise<void>
}

export async function openZeroLevelStore(o: {
  readonly appData: string
  readonly log: Logger
  readonly fs?: PersistFs
}): Promise<ZeroLevelStore> {
  const fs = o.fs ?? nodeFs
  const file = join(o.appData, ZERO_LEVEL_FILE)
  let tail: Promise<void> = Promise.resolve()
  /** To write next; saves while a write runs replace it (latest wins). */
  let next: readonly KeptZeroLevel[] | undefined

  const load = async (): Promise<readonly KeptZeroLevel[]> => {
    let text: string
    try {
      text = new TextDecoder().decode(await fs.readFile(file))
    } catch (e) {
      if (errnoCode(e) !== 'ENOENT') o.log.warn({ file, err: String(e) }, 'zero levels unreadable')
      return []
    }
    const parsed = tryCatch(
      () => JSON.parse(text) as unknown,
      'input.malformed',
      'not JSON',
    ).andThen((raw) => parseWith(ZeroLevelFileSchema, raw, 'loadZeroLevels'))
    if (parsed.isOk()) return parsed.unwrap().machines
    o.log.warn({ file, err: parsed.unwrapErr().toJSON() }, 'zero levels invalid; not used')
    return []
  }

  return {
    kept: await load(),
    save(kept) {
      const queued = next !== undefined
      next = kept
      if (queued) return
      tail = tail.then(async () => {
        const machines = next
        next = undefined
        if (machines === undefined) return
        const text = `${JSON.stringify({ format: ZERO_LEVEL_FORMAT, machines })}\n`
        const saved = await writeFileAtomic(fs, file, text)
        if (saved.isErr())
          o.log.warn({ file, err: saved.unwrapErr().toJSON() }, 'zero levels not saved')
      })
    },
    flush: () => tail,
  }
}

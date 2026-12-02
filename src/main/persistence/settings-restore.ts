// The pending settings restore `<appData>/settings-restore.json` (hardening DF221): main's store
// behind the core's `SettingsRestorePort`. Work area calibration saves the original `$20`/`$21`
// here (atomic: temp, fsync, rename) before it turns them off and clears it once they are back; a
// connect to the same machine finds it after a lost connection or a crash and writes them back.
// An unreadable record is removed and logged (pre-alpha, no migration).
// Doc: docs/modes/run.md#work-area-calibration-df221 · contract: src/core/run/work-area-seek.ts
import { join } from 'node:path'
import type { Logger } from '../../shared/logging'
import { parseWith } from '../../shared/parse'
import { tryCatch } from '../../shared/result'
import { PendingRestoreSchema, type SettingsRestorePort } from '../../core/run/work-area-seek'
import { errnoCode, nodeFs, writeFileAtomic, type PersistFs } from './fs'

export const SETTINGS_RESTORE_FILE = 'settings-restore.json'

export function createSettingsRestoreStore(o: {
  readonly appData: string
  readonly log: Logger
  readonly fs?: PersistFs
}): SettingsRestorePort {
  const fs = o.fs ?? nodeFs
  const file = join(o.appData, SETTINGS_RESTORE_FILE)
  const clear = async () => {
    try {
      await fs.unlink(file)
    } catch (e) {
      if (errnoCode(e) !== 'ENOENT')
        o.log.warn({ file, err: String(e) }, 'settings restore record not removed')
    }
  }
  return {
    async load() {
      let text: string
      try {
        text = new TextDecoder().decode(await fs.readFile(file))
      } catch (e) {
        if (errnoCode(e) !== 'ENOENT')
          o.log.warn({ file, err: String(e) }, 'settings restore record unreadable')
        return undefined
      }
      const parsed = tryCatch(
        () => JSON.parse(text) as unknown,
        'input.malformed',
        'not JSON',
      ).andThen((raw) => parseWith(PendingRestoreSchema, raw, 'loadSettingsRestore'))
      if (parsed.isErr()) {
        o.log.warn({ file, err: parsed.unwrapErr().toJSON() }, 'settings restore record invalid')
        await clear()
        return undefined
      }
      return parsed.unwrap()
    },
    save: (record) => writeFileAtomic(fs, file, `${JSON.stringify(record)}\n`),
    clear,
  }
}

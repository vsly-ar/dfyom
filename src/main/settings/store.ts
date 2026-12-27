// App settings store of the main process: loaded once at start, updated through IPC, written to
// `<appData>/settings.json` (atomic, serialized) and pushed to every window.
// Doc: docs/conventions/ui.md#settings · contract: src/shared/settings.ts
import { join } from 'node:path'
import type { Logger } from '../../shared/logging'
import { parseWith } from '../../shared/parse'
import type { DamageNotice } from '../../shared/preload-api'
import { Ok, type AppResult } from '../../shared/result'
import {
  AppSettingsPatchSchema,
  DEFAULT_SETTINGS,
  mergeSettings,
  readSettings,
  type AppSettings,
} from '../../shared/settings'
import { keepDamagedCopy, moveDamagedAside } from '../persistence/damaged'
import { errnoCode, nodeFs, writeFileAtomic, type PersistFs } from '../persistence/fs'

export const SETTINGS_FILE = 'settings.json'

export interface SettingsStore {
  get(): AppSettings
  /** Validates and applies a patch, notifies listeners and schedules the write. */
  update(patch: unknown): AppResult<AppSettings>
  /** Returns the unsubscribe. */
  onChange(listener: (settings: AppSettings, previous: AppSettings) => void): () => void
  /** Resolves when every scheduled write has finished (tests, quit). */
  flush(): Promise<void>
}

/**
 * Reads the settings file. Missing: the defaults. A bad value costs only itself (`readSettings`,
 * alpha EX5): the machine's measurements live here too. The file as it was is kept beside it before
 * the next change replaces it, and `onDamage` says what to tell the user, once per damage.
 */
export async function loadSettings(
  appData: string,
  log: Logger,
  o: {
    readonly fs?: PersistFs
    readonly onDamage?: (notice: DamageNotice) => void
  } = {},
): Promise<AppSettings> {
  const fs = o.fs ?? nodeFs
  const file = join(appData, SETTINGS_FILE)
  let bytes: Uint8Array
  try {
    bytes = await fs.readFile(file)
  } catch (e) {
    if (errnoCode(e) === 'ENOENT') return DEFAULT_SETTINGS
    log.warn({ file, err: String(e) }, 'settings unreadable; using defaults')
    // out of the way, or the next change would replace it unread
    const path = await moveDamagedAside(fs, file, undefined, log)
    o.onDamage?.({
      kind: 'settings',
      dropped: 'all',
      ...(path === undefined ? {} : { file: path }),
    })
    return DEFAULT_SETTINGS
  }
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    raw = undefined
  }
  const { settings, dropped } = readSettings(raw)
  if (dropped !== 'all' && dropped.length === 0) return settings
  log.warn({ file, dropped }, 'settings damaged; what could not be read uses its default')
  const kept = await keepDamagedCopy(fs, file, bytes, log)
  if (kept.fresh)
    o.onDamage?.({
      kind: 'settings',
      dropped,
      ...(kept.path === undefined ? {} : { file: kept.path }),
    })
  return settings
}

export function createSettingsStore(o: {
  readonly appData: string
  readonly initial: AppSettings
  readonly log: Logger
  readonly fs?: PersistFs
}): SettingsStore {
  const fs = o.fs ?? nodeFs
  const file = join(o.appData, SETTINGS_FILE)
  const listeners = new Set<(s: AppSettings, prev: AppSettings) => void>()
  let current = o.initial
  // Writes run one after another, each writing the settings current when it starts.
  let tail: Promise<void> = Promise.resolve()
  let pending = false
  const scheduleWrite = () => {
    if (pending) return
    pending = true
    tail = tail.then(async () => {
      pending = false
      const r = await writeFileAtomic(fs, file, `${JSON.stringify(current, null, 2)}\n`)
      if (r.isErr()) o.log.warn({ file, err: r.unwrapErr().toJSON() }, 'settings not saved')
    })
  }
  return {
    get: () => current,
    update(patch) {
      const parsed = parseWith(AppSettingsPatchSchema, patch, 'settings.update')
      if (parsed.isErr()) return parsed
      const previous = current
      current = mergeSettings(current, parsed.unwrap())
      scheduleWrite()
      for (const l of [...listeners]) l(current, previous)
      return Ok(current)
    },
    onChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    flush: () => tail,
  }
}

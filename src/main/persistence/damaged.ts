// Files in the app data that cannot be read (alpha EX5, EX12): the original is kept beside itself
// as `<name>.damaged-<id>.<ext>` and the user is told in the window, once per damage. A copy is
// named by its content, so the same damage found again (nothing wrote the file since) makes no
// second copy and no second notice; at most `KEPT_DAMAGED` are kept per file, the oldest go.
// Doc: docs/architecture/persistence.md#files-that-cannot-be-read
import { createHash } from 'node:crypto'
import { basename, dirname, extname, join } from 'node:path'
import type { Logger } from '../../shared/logging'
import type { DamageNotice } from '../../shared/preload-api'
import { writeFileAtomicRaw, type PersistFs } from './fs'

/** Kept per file. */
export const KEPT_DAMAGED = 10

const keptPath = (file: string, id: string): string => {
  const ext = extname(file)
  return join(dirname(file), `${basename(file, ext)}.damaged-${id}${ext}`)
}

const contentId = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex').slice(0, 8)

/** Deletes the oldest kept versions of `file` beyond `KEPT_DAMAGED` (best effort). */
async function trim(fs: PersistFs, file: string, log: Logger): Promise<void> {
  const ext = extname(file)
  const prefix = `${basename(file, ext)}.damaged-`
  try {
    const kept: { path: string; at: number }[] = []
    for (const name of await fs.readdir(dirname(file))) {
      if (!name.startsWith(prefix) || !name.endsWith(ext)) continue
      const path = join(dirname(file), name)
      kept.push({ path, at: (await fs.stat(path))?.modifiedAt ?? 0 })
    }
    kept.sort((a, b) => b.at - a.at)
    for (const k of kept.slice(KEPT_DAMAGED)) await fs.unlink(k.path)
  } catch (e) {
    log.warn({ file, err: String(e) }, 'old damaged files not removed')
  }
}

/** Copies a damaged file's content beside it. `fresh`: false when this damage was kept before. */
export async function keepDamagedCopy(
  fs: PersistFs,
  file: string,
  bytes: Uint8Array,
  log: Logger,
): Promise<{ readonly path?: string; readonly fresh: boolean }> {
  const path = keptPath(file, contentId(bytes))
  try {
    if ((await fs.stat(path)) !== undefined) return { path, fresh: false }
    await writeFileAtomicRaw(fs, path, bytes)
  } catch (e) {
    log.error({ file, path, err: String(e) }, 'damaged file not kept')
    return { fresh: true }
  }
  await trim(fs, file, log)
  return { path, fresh: true }
}

/**
 * Moves a file that must not be read or overwritten again out of the way, with the files that
 * belong to it under the same id. Returns where `file` went; `undefined` when it could not be
 * moved (it then stays where it is).
 */
export async function moveDamagedAside(
  fs: PersistFs,
  file: string,
  /** Its content; without it (the read failed) the time names it. */
  bytes: Uint8Array | undefined,
  log: Logger,
  withFiles: readonly string[] = [],
): Promise<string | undefined> {
  const id = bytes === undefined ? Date.now().toString(36) : contentId(bytes)
  const path = keptPath(file, id)
  try {
    await fs.rename(file, path)
  } catch (e) {
    log.error({ file, path, err: String(e) }, 'damaged file not moved aside')
    return undefined
  }
  for (const other of withFiles) {
    try {
      if ((await fs.stat(other)) !== undefined) await fs.rename(other, keptPath(other, id))
    } catch (e) {
      log.error({ file: other, err: String(e) }, 'file of a damaged record not moved aside')
    }
    await trim(fs, other, log)
  }
  await trim(fs, file, log)
  return path
}

/** What the windows still have to tell the user; gone once one of them was answered. */
export interface DamageNotices {
  add(notice: DamageNotice): void
  list(): readonly DamageNotice[]
  dismiss(): void
  onChange(listener: (notices: readonly DamageNotice[]) => void): () => void
}

export function createDamageNotices(): DamageNotices {
  let notices: readonly DamageNotice[] = []
  const listeners = new Set<(n: readonly DamageNotice[]) => void>()
  const set = (next: readonly DamageNotice[]) => {
    notices = next
    for (const l of [...listeners]) l(next)
  }
  return {
    add: (n) => set([...notices, n]),
    list: () => notices,
    dismiss: () => set([]),
    onChange(l) {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
  }
}

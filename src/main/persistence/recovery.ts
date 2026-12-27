/**
 * Crash recovery: scan for project folders with unsaved changes, load a working folder.
 * Doc: docs/architecture/persistence.md#crash-recovery
 *
 * Restore/discard themselves need the lock and a session, so they live in storage.ts.
 */
import { join } from 'node:path'
import type { ProjectDoc } from '../../core/project/document'
import { loadProjectFiles, PROJECT_FILE, type FileMap } from '../../core/project/layout'
import type { RecoverableListing } from '../../core/project/storage'
import type { Logger } from '../../shared/logging'
import { Err, Ok, tryAsync, type AsyncAppResult } from '../../shared/result'
import type { PersistFs } from './fs'
import { inspectLock, type LockDeps } from './lock'
import { projectPaths, projectsRoot, type ProjectPaths } from './paths'
import { readState, readWork } from './working-folder'

export interface ScanOptions {
  readonly fs: PersistFs
  readonly appData: string
  readonly log: Logger
  /** Lock deps for a project folder (owner, clock, PID check). */
  readonly lockDeps: (paths: ProjectPaths) => LockDeps
}

/** What tells one entry from another; a part that cannot be read is `null`, never a failure. */
async function described(
  fs: PersistFs,
  paths: ProjectPaths,
): Promise<Pick<RecoverableListing, 'name' | 'parts' | 'changedAt'>> {
  const read = async <T>(f: () => Promise<T | null>): Promise<T | null> =>
    (await tryAsync(f, 'persist.io', 'reading a recoverable project failed')).unwrapOr(null)
  return {
    name: await read(async () => {
      const text = new TextDecoder().decode(await fs.readFile(join(paths.work, PROJECT_FILE)))
      const { name } = JSON.parse(text) as { name?: unknown }
      return typeof name === 'string' && name !== '' ? name : null
    }),
    parts: await read(async () => {
      if ((await fs.stat(paths.work)) === undefined) return null
      const dir = join(paths.work, 'parts')
      if ((await fs.stat(dir)) === undefined) return 0
      return (await fs.readdir(dir)).filter((n) => n.endsWith('.json')).length
    }),
    // written last by every flush
    changedAt: await read(async () => {
      const at = (await fs.stat(paths.state))?.modifiedAt
      return at === undefined ? null : new Date(at).toISOString()
    }),
  }
}

/**
 * Folders with `dirty: true` that no live instance holds, last changed first; one whose instance is
 * dead but whose lock is not stale yet is listed with `lockedForMs`. Unreadable folders and those
 * with content of a newer version are logged and skipped.
 */
export async function scanRecoverable(o: ScanOptions): AsyncAppResult<RecoverableListing[]> {
  const root = projectsRoot(o.appData)
  const keys = await tryAsync(
    async () => ((await o.fs.stat(root)) === undefined ? [] : (await o.fs.readdir(root)).sort()),
    'persist.io',
    'listing project folders failed',
  )
  if (keys.isErr()) return Err(keys.unwrapErr().withContext('recovery.scan'))
  const found: RecoverableListing[] = []
  for (const key of keys.unwrap()) {
    const paths = projectPaths(o.appData, key)
    const state = await readState(o.fs, paths)
    if (state.isErr()) {
      o.log.warn(
        { key, err: state.unwrapErr().toJSON() },
        'project folder skipped in recovery scan',
      )
      continue
    }
    if (state.unwrap().isNone()) continue
    const s = state.unwrap().unwrap()
    if (!s.dirty) continue
    const lock = await inspectLock(o.lockDeps(paths))
    if (lock.isErr()) continue
    const l = lock.unwrap()
    if (l.state === 'live' && l.freeInMs === undefined) continue
    const known = await refuseNewerWork(o.fs, paths)
    if (known.isErr()) {
      o.log.warn(
        { key, err: known.unwrapErr().toJSON() },
        'unsaved changes of a newer version kept',
      )
      continue
    }
    found.push({
      key,
      projectId: s.projectId,
      filePath: s.filePath,
      workingRevision: s.workingRevision,
      savedRevision: s.savedRevision,
      ...(await described(o.fs, paths)),
      lockedForMs: l.state === 'live' ? (l.freeInMs ?? 0) : 0,
    })
  }
  // newest first; ISO times sort as text, an unknown one goes last
  return Ok(found.sort((a, b) => (b.changedAt ?? '').localeCompare(a.changedAt ?? '')))
}

/**
 * `persist.newer` when `work/` holds content this app does not know: neither restored nor
 * discarded (docs/architecture/file-versions.md). Anything else wrong with it is no news here.
 */
export async function refuseNewerWork(fs: PersistFs, paths: ProjectPaths): AsyncAppResult<void> {
  const work = await loadWork(fs, paths)
  return work.isErr() && work.unwrapErr().code === 'persist.newer'
    ? Err(work.unwrapErr())
    : Ok(undefined)
}

/** `work/` through the load pipeline (the schema version was checked on `state.json`). */
export async function loadWork(
  fs: PersistFs,
  paths: ProjectPaths,
): AsyncAppResult<{ readonly doc: ProjectDoc; readonly files: FileMap }> {
  const files = await readWork(fs, paths)
  if (files.isErr()) return Err(files.unwrapErr())
  return loadProjectFiles(files.unwrap())
    .map((doc) => ({ doc, files: files.unwrap() }))
    .mapErr((e) => e.withContext('recovery.loadWork', { key: paths.key }))
}

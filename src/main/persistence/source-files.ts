/**
 * The `SourceFiles` port over the file system (IM5): a linked import's file fingerprinted by
 * `stat` and, only when its size or mtime is new, a streamed sha-256 (cached per path). No
 * watchers: moved and network folders make them unreliable; the renderer asks on open, on focus
 * and every 10 s while focused. Doc: docs/modes/import.md#change-detection-and-update
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { FileFingerprint, SourceFiles } from '../../core/design/import-source'
import { fail, Ok, tryAsync, type AsyncAppResult } from '../../shared/result'
import { isSafeAbsolutePath } from './export-file'

/** Paths whose hash is kept (the open projects' sources are a handful). */
const CACHE_SIZE = 256

export function createSourceFiles(): SourceFiles {
  const cache = new Map<string, FileFingerprint>()
  return {
    async fingerprint(path): AsyncAppResult<FileFingerprint> {
      const where = 'sourceFiles.fingerprint'
      const data = { file: path }
      if (!isSafeAbsolutePath(path))
        return fail('input.malformed', 'the file must be an absolute path', {
          where,
          data,
          issues: [{ path: ['path'], rule: 'absolutePath', message: 'use an absolute path' }],
        })
      const st = await tryAsync(
        () => stat(path).catch(() => undefined),
        'persist.io',
        'stat failed',
      )
      if (st.isErr()) return st
      const found = st.unwrap()
      if (found === undefined)
        return fail('persist.io', 'the file does not exist', {
          where,
          data: { ...data, missing: true },
        })
      if (!found.isFile())
        return fail('input.malformed', 'the path is not a file', {
          where,
          data,
          issues: [{ path: ['path'], rule: 'notAFile', message: 'choose a file' }],
        })
      const size = found.size
      const mtime = Math.round(found.mtimeMs)
      const hit = cache.get(path)
      if (hit !== undefined && hit.size === size && hit.mtime === mtime) return Ok(hit)
      const hashed = await tryAsync(() => sha256(path), 'persist.io', 'read failed')
      if (hashed.isErr()) return hashed
      const fp = { size, mtime, sha256: hashed.unwrap() }
      cache.delete(path)
      cache.set(path, fp)
      if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string)
      return Ok(fp)
    },
  }
}

function sha256(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(path)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')))
  })
}

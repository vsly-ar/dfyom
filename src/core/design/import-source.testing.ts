// Test double of the `SourceFiles` port (IM5): fingerprints files served from memory (the same
// map `memoryFiles` reads, so a test edits or removes a source file by changing the map).
import { fail, Ok } from '../../shared/result'
import type { SourceFiles } from './import-source'

export function memorySourceFiles(files: ReadonlyMap<string, Uint8Array>): SourceFiles {
  return {
    async fingerprint(path) {
      const bytes = files.get(path)
      if (bytes === undefined)
        return fail('persist.io', 'the file does not exist', {
          where: 'sourceFiles.fingerprint',
          data: { file: path, missing: true },
        })
      const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
      const sha256 = [...new Uint8Array(digest)]
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
      return Ok({ size: bytes.length, mtime: 0, sha256 })
    },
  }
}

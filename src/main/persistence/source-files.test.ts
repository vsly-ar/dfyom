// The SourceFiles port (IM5): stat + sha-256, the hash reused while size and mtime stay, a missing
// file and a relative path refused. Doc: docs/modes/import.md#change-detection-and-update
import { createHash } from 'node:crypto'
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { useTempDir } from './fs.testing'
import { createSourceFiles } from './source-files'

const tmp = useTempDir()
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

describe('createSourceFiles', () => {
  it('fingerprints a file and sees an edit; a missing file and a relative path are refused', async () => {
    const files = createSourceFiles()
    const path = join(tmp.dir, 'tray.dxf')
    await writeFile(path, 'first')
    await utimes(path, 1_000, 1_000)
    expect(expectOk(await files.fingerprint(path))).toEqual({
      size: 5,
      mtime: 1_000_000,
      sha256: sha('first'),
    })
    await writeFile(path, 'second')
    await utimes(path, 2_000, 2_000)
    expect(expectOk(await files.fingerprint(path)).sha256).toBe(sha('second'))
    await rm(path)
    expect(
      expectErrCode(await files.fingerprint(path), 'persist.io').frames[0]?.data,
    ).toMatchObject({
      missing: true,
    })
    await mkdir(path)
    expect(expectErrCode(await files.fingerprint(path), 'input.malformed').issues[0]?.rule).toBe(
      'notAFile',
    )
    expect(
      expectErrCode(await files.fingerprint('tray.dxf'), 'input.malformed').issues[0]?.rule,
    ).toBe('absolutePath')
  })
})

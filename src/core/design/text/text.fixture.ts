/**
 * Test setup for texts in outline fonts: font files in memory, a project session that stores them
 * and workers that read them. No font of the computer is used (CI has none): the fonts are built by
 * font.fixture.ts. Not app code. Doc: docs/modes/text.md#testing
 */
import { Ok } from '../../../shared/result'
import { createInProcessWorkers, memoryFiles } from '../../commands/jobs'
import type { FontCatalog } from '../../commands/context'
import type { Region2dPort } from '../../geometry/2d/port'
import { assetPathOf, type AssetFormat } from '../../project/assets'
import type { ProjectSession } from '../../project/storage'
import { fixtureFontBytes } from '../../text/font.fixture'

/** The fixture font's letters: H a block, O a block with a hole, X two crossing bars, I a bar. */
export const FONT = '/fonts/Test Sans.otf'

const hex = async (bytes: Uint8Array): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice().buffer))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')

export interface FontServices {
  /** Every file the workers can open, by absolute path: the sources and the stored assets. */
  readonly files: Map<string, Uint8Array>
  readonly services: object
}

export function fontServices(
  region2d: Region2dPort,
  extra: Record<string, Uint8Array> = {},
): FontServices {
  const files = new Map<string, Uint8Array>(
    Object.entries({ [FONT]: fixtureFontBytes('Test Sans'), ...extra }),
  )
  const project = {
    async storeAsset(bytes: Uint8Array, format: AssetFormat) {
      const sha256 = await hex(bytes)
      const path = assetPathOf(sha256, format)
      files.set(`/work/${path}`, bytes)
      return Ok({ path, sha256, size: bytes.length })
    },
    assetFile: (path: string) => Ok(`/work/${path}`),
  } as unknown as ProjectSession
  const fonts: FontCatalog = {
    list: () => Promise.resolve(Ok([{ id: 'installed:Test Sans/Bold', name: 'Test Sans Bold' }])),
    find: (id) =>
      Promise.resolve(Ok(id === 'installed:Test Sans/Bold' ? { path: FONT, face: 0 } : undefined)),
  }
  const workers = createInProcessWorkers({
    files: memoryFiles(files),
    region2d: () => Ok(region2d),
  })
  return { files, services: { project, fonts, workers, region2d } }
}

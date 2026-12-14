// The list of installed fonts (docs/modes/text.md#reading-font-files): which files it reads, what it
// leaves out, and that an id is only ever looked up. Fonts are written by the test.
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collection, fixtureFontBytes } from '../core/text/font.fixture'
import { expectOk } from '../shared/testing/result'
import { createFontCatalog, fontFolders } from './fonts'
import { tempDir } from './host/host.fixture'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const c of cleanups.splice(0)) c()
})

async function folder(files: Record<string, Uint8Array>) {
  const t = tempDir('dfyom-fonts-')
  cleanups.push(t.cleanup)
  for (const [name, bytes] of Object.entries(files)) {
    await mkdir(join(t.dir, name, '..'), { recursive: true })
    await writeFile(join(t.dir, name), bytes)
  }
  return t.dir
}

describe('the installed fonts', () => {
  it('lists every outline face of the folders once, by name, with its file and face', async () => {
    const system = await folder({
      'opentype/b/Beta.otf': fixtureFontBytes('Beta'),
      'Both.TTC': collection([fixtureFontBytes('Gamma'), fixtureFontBytes('Alpha')]),
    })
    const own = await folder({ 'Beta copy.otf': fixtureFontBytes('Beta') })
    const c = createFontCatalog({ folders: [system, join(system, 'missing'), own] })
    expect(expectOk(await c.list())).toEqual([
      { id: 'installed:Alpha/Bold', name: 'Alpha Bold' },
      { id: 'installed:Beta/Bold', name: 'Beta Bold' },
      { id: 'installed:Gamma/Bold', name: 'Gamma Bold' },
    ])
    expect(expectOk(await c.find('installed:Beta/Bold'))).toEqual({
      path: join(system, 'opentype/b/Beta.otf'),
      face: 0,
    })
    expect(expectOk(await c.find('installed:Alpha/Bold'))).toMatchObject({ face: 1 })
  })

  it('leaves out damaged files, hidden system families, other files and links', async () => {
    const outside = await folder({ 'Secret.otf': fixtureFontBytes('Secret') })
    const dir = await folder({
      'Good.otf': fixtureFontBytes('Good'),
      'Hidden.otf': fixtureFontBytes('.System UI'),
      'Junk.ttf': new Uint8Array(40),
      'Empty.ttf': new Uint8Array(0),
      'Short.otf': fixtureFontBytes('Short').slice(0, 90),
      'notes.txt': fixtureFontBytes('Text'),
    })
    await symlink(join(outside, 'Secret.otf'), join(dir, 'Link.otf'))
    await symlink(outside, join(dir, 'linked'))
    const c = createFontCatalog({ folders: [dir] })
    expect(expectOk(await c.list()).map((f) => f.name)).toEqual(['Good Bold'])
  })

  it('a path, or an id that is not listed, has no file', async () => {
    const dir = await folder({ 'Good.otf': fixtureFontBytes('Good') })
    const c = createFontCatalog({ folders: [dir] })
    for (const id of [
      join(dir, 'Good.otf'),
      'installed:../../etc/passwd',
      'installed:Good/Bold/..',
      'installed:__proto__/constructor',
      '',
    ])
      expect(expectOk(await c.find(id))).toBeUndefined()
  })

  it('scans again after a while, so a font installed meanwhile turns up', async () => {
    const dir = await folder({ 'Good.otf': fixtureFontBytes('Good') })
    let now = 0
    const c = createFontCatalog({ folders: [dir], now: () => now })
    expect(expectOk(await c.list())).toHaveLength(1)
    await writeFile(join(dir, 'New.otf'), fixtureFontBytes('New'))
    expect(expectOk(await c.list())).toHaveLength(1)
    now = 61_000
    expect(expectOk(await c.list())).toHaveLength(2)
  })

  it('looks only into font folders', () => {
    expect(fontFolders('darwin', '/Users/x')).toEqual([
      '/System/Library/Fonts',
      '/Library/Fonts',
      '/Users/x/Library/Fonts',
    ])
    expect(fontFolders('linux', '/home/x')).toContain('/home/x/.local/share/fonts')
  })
})

// @module-tag heavy
// A text's font in the project file (docs/modes/text.md#fonts-and-licences): stored with the project,
// opened on a computer that has neither the font nor its file, and a project whose font is gone.
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fixtureFontBytes } from '../../core/text/font.fixture'
import { nodeRegion2d } from '../../core/geometry/2d/testing/node-wasm'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createFontCatalog } from '../fonts'
import { readArchive } from '../persistence/archive'
import { testFs } from '../persistence/fs.testing'
import { nodeFiles } from '../workers/files'
import { buildSmallPlan, tempDir, testHost } from './host.fixture'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

async function computer(fontFolder?: string) {
  const t = tempDir()
  cleanups.push(t.cleanup)
  const host = await testHost(t.dir, {
    files: nodeFiles,
    fonts: createFontCatalog({ folders: fontFolder === undefined ? [] : [fontFolder] }),
    region2d: nodeRegion2d(),
  })
  cleanups.push(() => host.shutdown())
  const session = host.openSession({ kind: 'agent', id: 'stdio-1' })
  const result = async (name: string, args: object = {}) => (await session.call(name, args)).result
  const call = async (name: string, args: object = {}) => expectOk(await result(name, args)).value
  return { call, result, dir: t.dir }
}

const files = () => {
  const t = tempDir('dfyom-text-')
  cleanups.push(t.cleanup)
  return t.dir
}

describe('a text in an installed font', () => {
  it('is stored with the project and edited on a computer without the font', async () => {
    const dir = files()
    const fonts = files()
    const fontFile = join(fonts, 'Shop Sans.otf')
    await writeFile(fontFile, fixtureFontBytes('Shop Sans'))
    const a = await computer(fonts)
    const { partId } = await buildSmallPlan(a.call)
    expect(await a.call('design.text.fonts', { query: 'shop' })).toEqual({
      fonts: [{ id: 'installed:Shop Sans/Bold', name: 'Shop Sans Bold', source: 'installed' }],
    })
    await a.call('design.text.set', { partId, text: 'HO', font: 'installed:Shop Sans/Bold' })
    const file = join(dir, 'sign.dfyom')
    await a.call('project.save', { target: file })

    // the font and the first computer's working folder are gone
    await rm(fontFile)
    const b = await computer()
    await b.call('project.open', { file })
    const listed = (await b.call('design.text.fonts', { query: 'shop' })) as {
      fonts: { id: string; source: string }[]
    }
    expect(listed.fonts).toMatchObject([{ name: 'Shop Sans Bold', source: 'project' }])
    // a letter it did not use before comes from the stored font; another text can use it too
    await b.call('design.text.set', { partId, featureId: 'text1', text: 'HXO' })
    await b.call('design.text.set', { partId, text: 'OX', font: listed.fonts[0]!.id })
    const again = join(dir, 'again.dfyom')
    await b.call('project.save', { target: again })
    expect(
      (await b.result('design.text.set', { partId, featureId: 'text1', text: 'C' })).isOk(),
    ).toBe(true)
    // one font in the file, once, whatever number of texts uses it
    for (const f of [file, again]) {
      const { manifest } = expectOk(await readArchive(testFs, f))
      expect(JSON.stringify(manifest).match(/assets\/[0-9a-f]{64}\.otf/g)).toHaveLength(1)
    }
  })

  it('a font file of any other path is refused when it is no font', async () => {
    const dir = files()
    const a = await computer()
    const { partId } = await buildSmallPlan(a.call)
    const note = join(dir, 'note.txt')
    const junk = join(dir, 'junk.ttf')
    await writeFile(note, 'private')
    await writeFile(junk, 'private '.repeat(20))
    for (const [file, rule] of [
      [note, 'fontFile'],
      ['junk.ttf', 'absolutePath'],
      [junk, 'unreadableFont'],
    ] as const) {
      const e = expectErrCode(
        await a.result('design.text.set', { partId, text: 'A', font: { file } }),
        'input.malformed',
      )
      expect(e.issues[0]).toMatchObject({ path: ['font'], rule })
      expect(JSON.stringify(e.issues)).not.toContain('private')
    }
    expect(
      (
        await a.result('design.text.set', {
          partId,
          text: 'A',
          font: { file: join(dir, 'gone.ttf') },
        })
      ).isErr(),
    ).toBe(true)
  })
})

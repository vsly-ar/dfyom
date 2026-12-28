// On which surface each Z zero lies, on disk (DF1558, DF1571): what cannot be read counts as lost,
// never as none. Spec: docs/modes/z-reference.md#the-zero-level-over-connections-df1558
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { KeptZeroLevel } from '../../core/run/zero-level'
import { createTestLogger } from '../../shared/testing/logger'
import { faultFs, testFs, useTempDir } from './fs.testing'
import { openZeroLevelStore, ZERO_LEVEL_FILE } from './zero-level'

const tmp = useTempDir()
const folder = (name: string) => join(tmp.dir, name)
const file = (name = 'DFYOM') => join(folder(name), ZERO_LEVEL_FILE)
const open = async (o: { fs?: ReturnType<typeof faultFs>; name?: string; other?: string } = {}) => {
  const { name = 'DFYOM', other } = o
  await mkdir(folder(name), { recursive: true })
  return openZeroLevelStore({
    appData: folder(name),
    others: other === undefined ? undefined : [{ name: other, folder: folder(other) }],
    log: createTestLogger(),
    fs: o.fs ?? testFs,
  })
}
const kept = (level: number): KeptZeroLevel => ({
  machine: { id: 'library:m1', link: 'port:/dev/cu.usb1' },
  workZeroZ: -53,
  level,
  at: '2026-12-27T10:00:00.000Z',
})

describe('zero level store', () => {
  it('no file: nothing kept; the last of several saves is read back', async () => {
    const a = await open()
    expect(await a.recall()).toEqual([{ machines: [] }])
    for (const level of [-1, -2, 0]) a.save([kept(level)])
    // a recall waits for the saves before it
    expect(await a.recall()).toEqual([{ machines: [kept(0)] }])
    expect(await (await open()).recall()).toEqual([{ machines: [kept(0)] }])
  })

  it.each([
    ['empty', ''],
    ['not JSON', '{"format":1,'],
    ['another format', JSON.stringify({ format: 2, machines: [kept(-3)] })],
    ['a level above the stock top', JSON.stringify({ format: 1, machines: [kept(3)] })],
    ['no time', JSON.stringify({ format: 1, machines: [{ ...kept(-3), at: 'soon' }] })],
  ])('%s: lost, also for other machines after a new record', async (_, text) => {
    const a = await open()
    await writeFile(file(), text)
    expect(await a.recall()).toEqual([{ machines: [], lost: true }])
    a.save([kept(0)])
    await a.flush()
    expect(await (await open()).recall()).toEqual([{ machines: [kept(0)], lost: true }])
  })

  // a24beb3fd (installed 2026-12-27) wrote only machines with a level below 0
  it('a file of the first version is read, and that version reads a new one', async () => {
    const m2 = { id: 'library:m2', link: 'port:/dev/cu.usb2' }
    const floor = { ...kept(-3), surface: 'Pocket 1 floor, 3.00 below the stock top' }
    const a = await open()
    await writeFile(file(), `${JSON.stringify({ format: 1, machines: [] })}\n`)
    expect(await a.recall(), 'no record: a first use').toEqual([{ machines: [] }])
    await writeFile(file(), `${JSON.stringify({ format: 1, machines: [floor] })}\n`)
    expect(await a.recall()).toEqual([{ machines: [floor] }])

    a.save([floor, { ...kept(0), machine: m2 }])
    expect(await a.recall()).toEqual([{ machines: [floor, { ...kept(0), machine: m2 }] }])
    // its schema
    const first = z.object({
      format: z.literal(1),
      machines: z.array(z.object({ level: z.number().negative() })).max(20),
    })
    const read = first.parse(JSON.parse(await readFile(file(), 'utf8')))
    expect(read).toEqual({ format: 1, machines: [{ level: -3 }] })
  })

  it('a file that cannot be read is lost too', async () => {
    const fs = faultFs((op) => (op === 'readFile' ? 'fail' : undefined))
    expect(await (await open({ fs })).recall()).toEqual([{ machines: [], lost: true }])
  })

  it('a failed write leaves no old record that speaks', async () => {
    const a = await open()
    a.save([kept(0)])
    await a.flush()
    // a full disk: the new file cannot be written, the old one can be emptied
    const fs = faultFs((op, path) =>
      op === 'writeFile' && path.endsWith('.tmp') ? 'fail' : undefined,
    )
    const b = await open({ fs })
    b.save([kept(-3)])
    expect(await b.recall()).toEqual([{ machines: [], lost: true }])
    expect(await (await open()).recall()).toEqual([{ machines: [], lost: true }])
  })

  it('reads the other copies at every recall and never writes them (DF1571)', async () => {
    const mine = await open({ other: 'DFYSM' })
    // not installed, or it has not used a machine
    expect(await mine.recall()).toEqual([{ machines: [] }, { machines: [] }])
    const theirs = await open({ name: 'DFYSM', other: 'DFYOM' })
    theirs.save([kept(-3)])
    await theirs.flush()
    const before = await readFile(file('DFYSM'), 'utf8')
    expect(await mine.recall()).toEqual([{ machines: [] }, { machines: [kept(-3)] }])
    mine.save([kept(0)])
    await mine.flush()
    expect(await readFile(file('DFYSM'), 'utf8')).toBe(before)
    expect(await theirs.recall()).toEqual([{ machines: [kept(-3)] }, { machines: [kept(0)] }])
    await writeFile(file('DFYSM'), 'x')
    expect(await mine.recall()).toEqual([{ machines: [kept(0)] }, { machines: [], lost: true }])
  })
})

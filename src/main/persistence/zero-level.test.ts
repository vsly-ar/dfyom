// The kept zero levels on disk (DF1558): what cannot be read counts as not kept, and a failed write
// leaves the last record. Spec: docs/modes/z-reference.md#the-zero-level-over-connections-df1558
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { KeptZeroLevel } from '../../core/run/zero-level'
import { createTestLogger } from '../../shared/testing/logger'
import { faultFs, useTempDir } from './fs.testing'
import { openZeroLevelStore, ZERO_LEVEL_FILE } from './zero-level'

const tmp = useTempDir()
const file = () => join(tmp.dir, ZERO_LEVEL_FILE)
const open = (fs?: Parameters<typeof openZeroLevelStore>[0]['fs']) =>
  openZeroLevelStore({
    appData: tmp.dir,
    log: createTestLogger(),
    ...(fs === undefined ? {} : { fs }),
  })
const kept = (level: number): KeptZeroLevel => ({
  machine: { id: 'library:m1', link: 'port:/dev/cu.usb1' },
  workZeroZ: -53,
  level,
  at: '2026-12-27T10:00:00.000Z',
})

describe('zero level store', () => {
  it('no file: nothing kept; the last of several saves is read back', async () => {
    const a = await open()
    expect(a.kept).toEqual([])
    for (const level of [-1, -2, -3]) a.save([kept(level)])
    await a.flush()
    expect((await open()).kept).toEqual([kept(-3)])
    a.save([])
    await a.flush()
    expect((await open()).kept).toEqual([])
  })

  it.each([
    ['not JSON', '{"format":1,'],
    ['another format', JSON.stringify({ format: 2, machines: [kept(-3)] })],
    ['a level above the stock top', JSON.stringify({ format: 1, machines: [kept(3)] })],
  ])('%s: nothing kept', async (_, text) => {
    await writeFile(file(), text)
    expect((await open()).kept).toEqual([])
  })

  it('a failed write keeps the last record and does not throw', async () => {
    const a = await open()
    a.save([kept(-3)])
    await a.flush()
    const before = await readFile(file(), 'utf8')
    const b = await open(faultFs((op) => (op === 'writeFile' ? 'fail' : undefined)))
    b.save([])
    await b.flush()
    expect(await readFile(file(), 'utf8')).toBe(before)
  })
})

// The tool in the spindle on disk (hardening DF712): what cannot be read or written counts as not
// known, never as an older tool; nor does a record since which another copy of the app may have used
// a machine (DF1536). Spec: docs/modes/run.md#the-tool-in-the-spindle-hardening-df712
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createTestLogger } from '../../shared/testing/logger'
import type { SpindleRecord } from '../../core/run/spindle-tool'
import { faultFs, useTempDir } from './fs.testing'
import { openSpindleToolStore, SPINDLE_TOOL_FILE, type SpindleToolStore } from './spindle-tool'

type Fs = Parameters<typeof openSpindleToolStore>[0]['fs']

const tmp = useTempDir()
const NAMES = ['ONE', 'TWO'] as const
type Name = (typeof NAMES)[number]
const folder = (name: Name) => join(tmp.dir, name)
const file = (name: Name = 'ONE') => join(folder(name), SPINDLE_TOOL_FILE)

/** A launch of a copy of the app; `apart`: with a data folder of its own (`--data-dir`). */
async function launch(name: Name = 'ONE', o: { fs?: Fs; apart?: true } = {}) {
  await mkdir(folder(name), { recursive: true })
  return openSpindleToolStore({
    appData: folder(name),
    others:
      o.apart === true
        ? undefined
        : NAMES.filter((n) => n !== name).map((n) => ({ name: n, folder: folder(n) })),
    log: createTestLogger(),
    ...(o.fs === undefined ? {} : { fs: o.fs }),
  })
}
const record = (name?: string): SpindleRecord => ({
  format: 1,
  machine: { id: 'library:m1', link: 'port:/dev/cu.usb1' },
  ...(name === undefined ? {} : { tool: { key: `k-${name}`, name } }),
  at: '2026-12-14T10:00:00.000Z',
})
/** A connection in which the user changes to tool `name`. */
async function changeTo(a: SpindleToolStore, name: string) {
  await a.recall()
  a.save(record())
  a.save(record(name))
  await a.flush()
}
const toolOf = async (a: SpindleToolStore) => (await a.recall())?.tool?.name

/** A version from before DF1536: writes its record only at a tool change, without the new fields. */
const oldVersionWrites = async (name: Name, tool?: string) => {
  await mkdir(folder(name), { recursive: true })
  await writeFile(file(name), JSON.stringify(record(tool)))
}

describe('spindle tool store', () => {
  it('a missing record is none; the last of several saves is read back', async () => {
    const a = await launch()
    expect(await a.recall()).toBeUndefined()
    for (const r of [record('T1'), record(), record('T2')]) a.save(r)
    expect(await a.recall()).toEqual(record('T2'))
    expect(await (await launch()).recall()).toEqual(record('T2'))
    // a wait began: the tool is gone from the file, not the old one kept
    a.save(record())
    await a.flush()
    expect(await (await launch()).recall()).toEqual(record())
  })

  it.each([
    ['not JSON', '{"format":1,'],
    ['another format', JSON.stringify({ ...record('T1'), format: 2, use: 'u', others: {} })],
    ['no machine', JSON.stringify({ format: 1, tool: { key: 'k', name: 'T1' }, at: '' })],
    ['empty', ''],
    ['of a version before DF1536', JSON.stringify(record('T1'))],
  ])('an unreadable record is none: %s', async (_name, text) => {
    const a = await launch()
    await writeFile(file(), text)
    expect(await toolOf(a)).toBeUndefined()
    await writeFile(file(), text)
    expect(await toolOf(await launch())).toBeUndefined()
  })

  it('a record that cannot be written takes the old one with it', async () => {
    await changeTo(await launch(), 'T1')
    let broken = false
    const a = await launch('ONE', {
      fs: faultFs((op) => (broken && op === 'writeFile' ? 'fail' : undefined)),
    })
    expect(await toolOf(a)).toBe('T1')
    broken = true
    a.save(record('T2'))
    await a.flush()
    await expect(readFile(file())).rejects.toThrow()
    expect(await toolOf(await launch())).toBeUndefined()
  })

  it('an old record that can be neither replaced nor removed does not count', async () => {
    await changeTo(await launch(), 'T1')
    let broken = false
    const a = await launch('ONE', {
      fs: faultFs((op) => (broken && (op === 'writeFile' || op === 'unlink') ? 'fail' : undefined)),
    })
    expect(await toolOf(a)).toBe('T1')
    broken = true
    a.save(record('T2'))
    await a.flush()
    broken = false
    expect(await toolOf(a)).toBeUndefined()
  })
})

describe('two copies of the app (DF1536)', () => {
  it('a record counts until the other copy connects to a machine, whatever that one does', async () => {
    const [one, two] = [await launch('ONE'), await launch('TWO')]
    await changeTo(one, 'T1')
    expect(await toolOf(one)).toBe('T1')
    // launched, not connected: nothing happened
    await launch('TWO')
    expect(await toolOf(one)).toBe('T1')
    // connected only: a file or a hand may have changed the tool, and it need not say so
    await two.recall()
    expect(await toolOf(one)).toBeUndefined()
    // and it does not come back by itself
    expect(await toolOf(one)).toBeUndefined()
  })

  it('in turns: each asks after the other, running all the time or launched again', async () => {
    const one = await launch('ONE')
    await changeTo(one, 'T1')
    await changeTo(await launch('TWO'), 'T2')
    expect(await toolOf(one)).toBeUndefined()
    await changeTo(one, 'T3')
    expect(await toolOf(await launch('TWO'))).toBeUndefined()
    expect(await toolOf(await launch('ONE'))).toBeUndefined()
  })

  it('goes by ids, not by times: a clock set back hides nothing', async () => {
    const one = await launch('ONE')
    const two = await launch('TWO')
    await changeTo(one, 'T1')
    await two.recall()
    two.save({ ...record('T2'), at: '2020-01-01T00:00:00.000Z' })
    await two.flush()
    expect(await toolOf(one)).toBeUndefined()
  })

  it('a copy of a version that does not tell its uses is a doubt until it is updated', async () => {
    const one = await launch('ONE')
    // installed, no record: it may have used a machine without a word
    await mkdir(folder('TWO'))
    await changeTo(one, 'T1')
    expect(await toolOf(one)).toBeUndefined()
    await oldVersionWrites('TWO', 'T2')
    await changeTo(one, 'T1')
    expect(await toolOf(one)).toBeUndefined()
    // updated and launched once: from the next tool change on it counts
    await launch('TWO')
    expect(await toolOf(one)).toBeUndefined()
    await changeTo(one, 'T1')
    expect(await toolOf(one)).toBe('T1')
    // the old version put back
    await oldVersionWrites('TWO', 'T2')
    expect(await toolOf(one)).toBeUndefined()
  })

  it('content of a newer version: this copy’s own record does not count, the other’s says its use', async () => {
    const more = async (name: Name) =>
      writeFile(
        file(name),
        JSON.stringify({ ...JSON.parse(await readFile(file(name), 'utf8')), later: 1 }),
      )
    await launch('TWO')
    const one = await launch('ONE')
    await more('TWO')
    await changeTo(one, 'T1')
    expect(await toolOf(one)).toBe('T1')
    await more('ONE')
    expect(await toolOf(one)).toBeUndefined()
  })

  it.each([
    ['missing', () => rm(file('TWO'))],
    ['damaged', () => writeFile(file('TWO'), '{')],
    ['not a file', () => rm(file('TWO')).then(() => mkdir(file('TWO')))],
    ['gone with its folder', () => rm(folder('TWO'), { recursive: true })],
  ])('the other copy’s record is %s: not known', async (_name, spoil) => {
    await launch('TWO')
    const one = await launch('ONE')
    await changeTo(one, 'T1')
    await spoil()
    expect(await toolOf(one)).toBeUndefined()
  })

  it('a copy installed later: not known', async () => {
    const one = await launch('ONE')
    await changeTo(one, 'T1')
    expect(await toolOf(one)).toBe('T1')
    await launch('TWO')
    expect(await toolOf(one)).toBeUndefined()
  })

  it('a connection that cannot be written down counts for neither copy', async () => {
    const two = await launch('TWO')
    await changeTo(await launch('ONE'), 'T1')
    await changeTo(two, 'T2')
    let broken = false
    const one = await launch('ONE', {
      fs: faultFs((op) => (broken && op === 'writeFile' ? 'fail' : undefined)),
    })
    await changeTo(one, 'T1')
    broken = true
    expect(await toolOf(one)).toBeUndefined()
    expect(await toolOf(two)).toBeUndefined()
  })

  it('a data folder of its own never counts, and touches no other folder', async () => {
    await changeTo(await launch('TWO'), 'T2')
    const before = await readFile(file('TWO'), 'utf8')
    const apart = await launch('ONE', { apart: true })
    expect(await readdir(folder('ONE'))).toEqual([])
    await changeTo(apart, 'T1')
    expect(await toolOf(apart)).toBeUndefined()
    expect(await readFile(file('TWO'), 'utf8')).toBe(before)
  })
})

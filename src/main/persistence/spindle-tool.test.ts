// The tool in the spindle on disk (hardening DF712): what cannot be read or written counts as not
// known, never as an older tool. Spec: docs/modes/run.md#the-tool-in-the-spindle-hardening-df712
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createTestLogger } from '../../shared/testing/logger'
import type { SpindleRecord } from '../../core/run/spindle-tool'
import { faultFs, useTempDir } from './fs.testing'
import { openSpindleToolStore, SPINDLE_TOOL_FILE } from './spindle-tool'

const tmp = useTempDir()
const open = (fs?: Parameters<typeof openSpindleToolStore>[0]['fs']) =>
  openSpindleToolStore({
    appData: tmp.dir,
    log: createTestLogger(),
    ...(fs === undefined ? {} : { fs }),
  })
const record = (name?: string): SpindleRecord => ({
  format: 1,
  machine: { id: 'library:m1', link: 'port:/dev/cu.usb1' },
  ...(name === undefined ? {} : { tool: { key: `k-${name}`, name } }),
  at: '2026-12-14T10:00:00.000Z',
})
const file = () => join(tmp.dir, SPINDLE_TOOL_FILE)

describe('spindle tool store', () => {
  it('a missing record is none; the last of several saves is read back', async () => {
    const a = await open()
    expect(a.initial).toBeUndefined()
    for (const r of [record('T1'), record(), record('T2')]) a.save(r)
    await a.flush()
    expect((await open()).initial).toEqual(record('T2'))
    // a wait began: the tool is gone from the file, not the old one kept
    a.save(record())
    await a.flush()
    expect((await open()).initial).toEqual(record())
  })

  it.each([
    ['not JSON', '{"format":1,'],
    ['another format', JSON.stringify({ ...record('T1'), format: 2 })],
    ['no machine', JSON.stringify({ format: 1, tool: { key: 'k', name: 'T1' }, at: '' })],
    ['empty', ''],
  ])('an unreadable record is none: %s', async (_name, text) => {
    await writeFile(file(), text)
    expect((await open()).initial).toBeUndefined()
  })

  it('a record that cannot be written takes the old one with it', async () => {
    const a = await open()
    a.save(record('T1'))
    await a.flush()
    const broken = await open(faultFs((op) => (op === 'writeFile' ? 'fail' : undefined)))
    expect(broken.initial).toEqual(record('T1'))
    broken.save(record('T2'))
    await broken.flush()
    await expect(readFile(file())).rejects.toThrow()
    expect((await open()).initial).toBeUndefined()
  })
})

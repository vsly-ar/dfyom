// The pending settings restore: an unreadable record is kept and told (alpha EX12).
// Doc: docs/architecture/persistence.md#files-that-cannot-be-read
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { PendingRestore } from '../../core/run/work-area-seek'
import { expectOk } from '../../shared/testing/result'
import type { DamageNotice } from '../../shared/preload-api'
import { noopLogger } from '../../shared/logging'
import { testFs, useTempDir } from './fs.testing'
import { createSettingsRestoreStore, SETTINGS_RESTORE_FILE } from './settings-restore'

const tmp = useTempDir()

it('moves an unreadable record aside: the machine may still have its soft limits off (EX12)', async () => {
  const told: DamageNotice[] = []
  const store = createSettingsRestoreStore({
    appData: tmp.dir,
    log: noopLogger,
    fs: testFs,
    onDamage: (n) => told.push(n),
  })
  expect(await store.load()).toEqual([])
  expect(told).toEqual([])
  const file = join(tmp.dir, SETTINGS_RESTORE_FILE)
  await writeFile(file, '{ half')
  expect(await store.load()).toEqual([])
  expect(await store.load()).toEqual([])
  expect(await testFs.stat(file)).toBeUndefined()
  expect(told).toMatchObject([{ kind: 'softLimits' }])
  expect(await readFile(told[0]!.file!, 'utf8')).toBe('{ half')
  // content of a newer version: kept the same way, and said as such
  await writeFile(file, '{"later":1}')
  expect(await store.load()).toEqual([])
  expect(told[1]).toMatchObject({ kind: 'softLimits', newer: true })
  expect(await readFile(told[1]!.file!, 'utf8')).toBe('{"later":1}')
})

const record = (machineKey: string, at: string, frame = 400): PendingRestore => ({
  format: 1,
  machineKey,
  frame: { '130': frame },
  settings: { '20': 1, '21': 1 },
  at,
})
const storeIn = (folder: string, others: { name: string; folder: string }[] = []) =>
  createSettingsRestoreStore({ appData: folder, others, log: noopLogger, fs: testFs })

it('keeps one record per controller; another machine never replaces it (DF1680)', async () => {
  const store = storeIn(tmp.dir)
  const a = record('a', '1')
  const b = record('b', '2')
  expectOk(await store.save(a))
  expectOk(await store.save(b))
  // the same machine's next calibration replaces its own; another controller under its name does not
  expectOk(await store.save({ ...a, at: '3' }))
  const twin = record('a', '4', 300)
  expectOk(await store.save(twin))
  expect(await storeIn(tmp.dir).load()).toEqual([b, { ...a, at: '3' }, twin])
  await store.clear(b)
  expect(await store.load()).toEqual([{ ...a, at: '3' }, twin])
})

it('reads the one record of a version before DF1680', async () => {
  const { frame: _, ...old } = record('a', '1')
  await writeFile(join(tmp.dir, SETTINGS_RESTORE_FILE), JSON.stringify(old))
  expect(await storeIn(tmp.dir).load()).toEqual([old])
})

it('finds the other copy’s records, never writes its file, and tells it what is done (DF1680)', async () => {
  const mine = join(tmp.dir, 'one')
  const theirs = join(tmp.dir, 'two')
  await mkdir(mine)
  await mkdir(theirs)
  const one = storeIn(mine, [{ name: 'two', folder: theirs }])
  const two = storeIn(theirs, [{ name: 'one', folder: mine }])
  const r = record('a', '1')
  expectOk(await two.save(r))
  const before = await readFile(join(theirs, SETTINGS_RESTORE_FILE), 'utf8')
  const [found] = await one.load()
  expect(found).toEqual({ ...r, copy: 'two' })
  await one.clear(found!)
  expect(await one.load()).toEqual([])
  expect(await two.load()).toEqual([])
  expect(await readFile(join(theirs, SETTINGS_RESTORE_FILE), 'utf8')).toBe(before)
})

it('keeps a note per controller beside the records, until it says nothing (DF1682)', async () => {
  const store = storeIn(tmp.dir)
  expectOk(await store.save(record('a', '1')))
  const note = { machineKey: 'a', frame: { '130': 400 }, on: { '20': 1 }, keptOff: [] }
  const twin = { ...note, frame: { '130': 300 } }
  await store.note(note)
  await store.note(twin)
  await store.note({ ...note, keptOff: ['20'] })
  expect(await storeIn(tmp.dir).notes()).toEqual([twin, { ...note, keptOff: ['20'] }])
  await store.clear(record('a', '1'))
  await store.note({ ...note, on: {} })
  expect(await store.notes()).toEqual([twin])
  expect(await store.load()).toEqual([])
})

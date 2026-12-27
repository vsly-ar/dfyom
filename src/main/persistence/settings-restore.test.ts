// The pending settings restore: an unreadable record is kept and told (alpha EX12).
// Doc: docs/architecture/persistence.md#files-that-cannot-be-read
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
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
  expect(await store.load()).toBeUndefined()
  expect(told).toEqual([])
  const file = join(tmp.dir, SETTINGS_RESTORE_FILE)
  await writeFile(file, '{ half')
  expect(await store.load()).toBeUndefined()
  expect(await store.load()).toBeUndefined()
  expect(await testFs.stat(file)).toBeUndefined()
  expect(told).toMatchObject([{ kind: 'softLimits' }])
  expect(await readFile(told[0]!.file!, 'utf8')).toBe('{ half')
  // content of a newer version: kept the same way, and said as such
  await writeFile(file, '{"later":1}')
  expect(await store.load()).toBeUndefined()
  expect(told[1]).toMatchObject({ kind: 'softLimits', newer: true })
  expect(await readFile(told[1]!.file!, 'utf8')).toBe('{"later":1}')
})

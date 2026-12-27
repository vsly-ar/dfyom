// The head settings records (DF234 LZ3): one per machine, durable or refused, an invalid file
// counts as empty. Doc: docs/modes/run-laser.md#the-restore
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DamageNotice } from '../../shared/preload-api'
import type { HeadRecord } from '../../core/run/laser-switch'
import { noopLogger } from '../../shared/logging'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { nodeFs } from './fs'
import { createHeadRestoreStore, HEAD_RESTORE_FILE } from './head-restore'

let dir = ''
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'dfyom-head-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const store = (fs = nodeFs) => createHeadRestoreStore({ appData: dir, log: noopLogger, fs })
const record = (over: Partial<HeadRecord> = {}): HeadRecord => ({
  target: 'serial',
  machineKey: 'k',
  settings: { '30': 24000, '31': 2400, '32': 0 },
  at: '2026-12-14T10:00:00.000Z',
  ...over,
})

describe('head restore store', () => {
  it('survives a restart; one record per machine; clear removes only its own', async () => {
    const a = record({ libraryMachineId: 'a' })
    const b = record({ libraryMachineId: 'b' })
    expect(await store().load()).toEqual([])
    expectOk(await store().save(a))
    expectOk(await store().save(b))
    const again = { ...a, machineKey: 'edited', at: '2026-12-14T11:00:00.000Z' }
    expectOk(await store().save(again))
    expect(await store().load()).toEqual([b, again])
    await store().clear(b)
    expect(await store().load()).toEqual([again])
  })

  it('a write that fails is an error, and the records before it stay', async () => {
    expectOk(await store().save(record()))
    const full = { ...nodeFs, rename: () => Promise.reject(new Error('ENOSPC')) }
    expect((await store(full).save(record({ machineKey: 'x' }))).isErr()).toBe(true)
    expect(await store().load()).toEqual([record()])
  })

  it('a file that cannot be read refuses a save: the other machines’ records are in it', async () => {
    const locked = {
      ...nodeFs,
      readFile: () => Promise.reject(Object.assign(new Error('x'), { code: 'EACCES' })),
    }
    expectErrCode(await store(locked).save(record()), 'persist.io')
    expect(existsSync(join(dir, HEAD_RESTORE_FILE))).toBe(false)
  })

  it('an invalid file counts as empty; it is moved aside and told (EX12)', async () => {
    writeFileSync(join(dir, HEAD_RESTORE_FILE), '{"format":9}')
    const told: DamageNotice[] = []
    const onDamage = (n: DamageNotice) => told.push(n)
    const s = createHeadRestoreStore({ appData: dir, log: noopLogger, onDamage })
    expect(await s.load()).toEqual([])
    expect(await s.load()).toEqual([])
    expect(told).toMatchObject([{ kind: 'headSettings' }])
    expect(readFileSync(told[0]!.file!, 'utf8')).toBe('{"format":9}')
    expectOk(await store().save(record()))
    expect(JSON.parse(readFileSync(join(dir, HEAD_RESTORE_FILE), 'utf8'))).toEqual({
      format: 1,
      records: [record()],
    })
  })
})

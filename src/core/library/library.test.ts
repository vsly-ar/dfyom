import { describe, expect, it } from 'vitest'
import { AppError } from '../../shared/errors/app-error'
import { Err, Ok, Some } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { Library, type LibraryChange } from './library'
import { controllerBuild } from './controller-settings'
import { LibraryItem, parseValues } from './library-item'
import { flatEndMillValues, machineValues, stockValues } from './library.fixture'
import { createMemoryLibraryStorage, type SeedFile } from './memory-storage'
import { Snapshot, takeSnapshot } from './snapshot'
import type { LibraryStorage } from './storage'

const T0 = '2026-11-17T10:00:00.000Z'
const T1 = '2026-11-18T10:00:00.000Z'
const stored = (id: string, revision = 1, values: object = stockValues()) => ({
  id,
  revision,
  updatedAt: T0,
  ...values,
})
const values = (raw: object) => expectOk(parseValues(raw, 'test'))

async function open(seed: SeedFile[] = [], storage = createMemoryLibraryStorage(seed)) {
  return { lib: expectOk(await Library.open(storage)), storage }
}

describe('Library', () => {
  it('loads every item, listing files that do not load with their error', async () => {
    const { lib } = await open([
      { kind: 'stock', id: 'a', content: stored('a') },
      { kind: 'stock', id: 'bad', content: stored('bad', 1, { ...stockValues(), shape: 'tube' }) },
      { kind: 'stock', id: 'other', content: stored('mismatch') },
      { kind: 'stock', id: 'tool', content: stored('tool', 1, flatEndMillValues()) },
    ])
    const l = lib.list('stock')
    expect(l.items.map((i) => i.id)).toEqual(['a'])
    expect(l.errors.map((e) => [e.id, e.error.code])).toEqual([
      ['bad', 'persist.newer'],
      ['other', 'input.malformed'],
      ['tool', 'input.malformed'],
    ])
    expect(lib.lookup('stock', 'a').state).toBe('found')
    expect(lib.lookup('stock', 'bad').state).toBe('unreadable')
    expect(lib.lookup('stock', 'zzz').state).toBe('missing')
    expect(lib.list('tool')).toEqual({ items: [], errors: [] })
  })

  it('an item of a newer version is neither changed nor removed, also not on request (A1)', async () => {
    const later = stored('a', 1, { ...stockValues(), later: 1 })
    const { lib, storage } = await open([{ kind: 'stock', id: 'a', content: later }])
    expect(lib.list('stock').errors[0]?.name).toBe(stockValues().name) // the list names it
    expectErrCode(await lib.remove('stock', 'a'), 'persist.newer')
    expectErrCode(await lib.remove('stock', 'a', 1), 'persist.newer')
    expectErrCode(await lib.update('a', 1, values(stockValues()), T1), 'persist.newer')
    expect(expectOk((await storage.get('stock', 'a')).unwrap().unwrap().content)).toEqual(later)
  })

  it('a file that cannot be read is listed with its error; a failing folder fails open', async () => {
    const read = new AppError('persist.io', 'unreadable')
    const listed = expectOk(
      await Library.open({
        ...createMemoryLibraryStorage(),
        list: async (kind) => Ok(kind === 'tool' ? [{ id: 't', content: Err(read) }] : []),
      }),
    )
    expect(listed.list('tool').errors).toEqual([{ kind: 'tool', id: 't', error: read }])
    expect(listed.lookup('tool', 't').state).toBe('unreadable')

    const base = createMemoryLibraryStorage()
    const storage: LibraryStorage = {
      ...base,
      list: async (kind) =>
        kind === 'tool' ? Err(new AppError('persist.io', 'disk gone')) : base.list(kind),
    }
    expectErrCode(await Library.open(storage), 'persist.io')
  })

  it('add writes revision 1 and notifies', async () => {
    const { lib, storage } = await open()
    const changes: LibraryChange[] = []
    lib.subscribe((c) => changes.push(c))
    const item = expectOk(await lib.add(values(stockValues()), { id: 'stock-1', updatedAt: T1 }))
    expect([item.id, item.revision, item.updatedAt]).toEqual(['stock-1', 1, T1])
    expect(expectOk((await storage.get('stock', 'stock-1')).unwrap().unwrap().content)).toEqual(
      item.toDTO(),
    )
    expect(lib.list('stock').items).toEqual([item])
    expect(changes).toEqual([{ kind: 'stock', id: 'stock-1', change: 'added', revision: 1 }])
  })

  it('update bumps the revision; a stale revision is command.conflict and reloads the item', async () => {
    const { lib, storage } = await open([{ kind: 'stock', id: 'a', content: stored('a') }])
    const renamed = values({ ...stockValues(), name: 'Renamed' })
    const u = expectOk(await lib.update('a', 1, renamed, T1))
    expect([u.revision, u.values.name, u.updatedAt]).toEqual([2, 'Renamed', T1])
    expectErrCode(await lib.update('a', 1, renamed, T1), 'command.conflict')

    // Another app instance writes revision 3 behind our back.
    expectOk(await storage.put('stock', { ...stored('a', 3), name: 'Elsewhere' } as never, 2))
    expectErrCode(await lib.update('a', 2, renamed, T1), 'command.conflict')
    const now = lib.lookup('stock', 'a')
    expect(now.state === 'found' && [now.item.revision, now.item.values.name]).toEqual([
      3,
      'Elsewhere',
    ])
  })

  it('update of an unknown item fails without writing', async () => {
    const { lib, storage } = await open()
    expectErrCode(await lib.update('nope', 1, values(stockValues()), T1), 'input.malformed')
    expect(expectOk(await storage.list('stock'))).toEqual([])
  })

  it('remove deletes the file and notifies; a stale revision conflicts', async () => {
    const { lib } = await open([{ kind: 'stock', id: 'a', content: stored('a', 2) }])
    const changes: LibraryChange[] = []
    lib.subscribe((c) => changes.push(c))
    expectErrCode(await lib.remove('stock', 'a', 1), 'command.conflict')
    expectOk(await lib.remove('stock', 'a', 2))
    expect(lib.lookup('stock', 'a').state).toBe('missing')
    expect(changes).toEqual([{ kind: 'stock', id: 'a', change: 'removed' }])
  })

  it('an unreadable item can be removed without a revision, never overwritten', async () => {
    const { lib } = await open([{ kind: 'stock', id: 'bad', content: { nonsense: true } }])
    expectErrCode(await lib.update('bad', 1, values(stockValues()), T1), 'input.malformed')
    expectOk(await lib.remove('stock', 'bad'))
    expect(lib.list('stock').errors).toEqual([])
  })

  it('serializes writes: concurrent adds of the same id → exactly one wins', async () => {
    const { lib } = await open()
    const v = values(stockValues())
    const rs = await Promise.all([
      lib.add(v, { id: 'x', updatedAt: T1 }),
      lib.add(v, { id: 'x', updatedAt: T1 }),
    ])
    expect(rs.map((r) => r.isOk())).toEqual([true, false])
  })

  it('DF1259: the version rises with every change, also one found by re-reading', async () => {
    const { lib, storage } = await open([{ kind: 'stock', id: 'a', content: stored('a') }])
    let last = lib.version
    const rises = async (change: () => Promise<unknown>) => {
      await change()
      expect(lib.version).toBeGreaterThan(last)
      last = lib.version
    }
    await rises(() => lib.add(values(stockValues()), { id: 'b', updatedAt: T0 }))
    await rises(() => lib.update('b', 1, values(stockValues()), T1))
    await rises(() => lib.remove('stock', 'b'))
    // changed on disk by another app: no change is emitted
    expectOk(await storage.remove('stock', 'a', 1))
    await rises(() => lib.update('a', 1, values(stockValues()), T1))
    expect(lib.lookup('stock', 'a').state).toBe('missing')
    await rises(() => lib.reloadAll())
    lib.list('stock')
    lib.lookup('stock', 'a')
    expect(lib.version).toBe(last)
  })

  it('a throwing listener does not break the write', async () => {
    const { lib } = await open()
    lib.subscribe(() => {
      throw new Error('listener bug')
    })
    expectOk(await lib.add(values(stockValues()), { id: 'x', updatedAt: T1 }))
  })
})

describe('Library controller settings (DF231)', () => {
  const snap = (settings: Record<string, number>, over: object = {}) => ({
    settings,
    version: '1.1h.20190830',
    capturedAt: T1,
    source: 'connect' as const,
    port: '/dev/cu.usbmodem1101',
    ...over,
  })

  it('an old machine file without the field loads; capture writes once, then only on a change', async () => {
    const { lib, storage } = await open([
      { kind: 'machine', id: 'm', content: stored('m', 1, machineValues()) },
    ])
    const changes: LibraryChange[] = []
    lib.subscribe((c) => changes.push(c))
    const found = lib.lookup('machine', 'm')
    if (found.state !== 'found') throw new Error('not found')
    expect(found.item.controllerSettings.isNone()).toBe(true)

    const first = expectOk(await lib.captureControllerSettings('m', snap({ '110': 5000 })))
    expect(first.written).toBe(true)
    expect(first.item.revision).toBe(2)
    expect(first.item.updatedAt).toBe(T1)
    // the same settings read later on another port: nothing written
    const same = expectOk(
      await lib.captureControllerSettings(
        'm',
        snap({ '110': 5000 }, { capturedAt: T0, port: '/dev/x' }),
      ),
    )
    expect(same.written).toBe(false)
    // a changed setting or firmware writes again
    expect(expectOk(await lib.captureControllerSettings('m', snap({ '110': 6000 }))).written).toBe(
      true,
    )
    expect(
      expectOk(await lib.captureControllerSettings('m', snap({ '110': 6000 }, { version: '1.1f' })))
        .written,
    ).toBe(true)
    expect(changes.map((c) => c.change)).toEqual(['updated', 'updated', 'updated'])

    // persistence round trip: a fresh library over the same storage reads the snapshot back
    const reopened = expectOk(await Library.open(storage))
    const again = reopened.lookup('machine', 'm')
    if (again.state !== 'found') throw new Error('not found')
    expect(again.item.revision).toBe(4)
    expect(again.item.controllerSettings.unwrap()).toEqual(
      snap({ '110': 6000 }, { version: '1.1f' }),
    )
    expect(again.item.values.toDTO()).toEqual(found.item.values.toDTO())
  })

  it("DF1051: [OPT:]'s planner blocks and RX size stay in the snapshot; plan copies take them", async () => {
    const { lib } = await open([
      { kind: 'machine', id: 'm', content: stored('m', 1, machineValues()) },
    ])
    const found = lib.lookup('machine', 'm')
    if (found.state !== 'found') throw new Error('not found')
    const before = JSON.stringify(found.item.values.toDTO())
    const build = { letters: 'VMZHL', blocks: 35, rx: 254 }
    const first = expectOk(
      await lib.captureControllerSettings('m', snap({ '110': 5000 }, { build })),
    )
    expect(first.written).toBe(true)
    // the values (so the machine key and plan copies) are untouched; the snapshot holds the build
    expect(JSON.stringify(first.item.values.toDTO())).toBe(before)
    expect(first.item.controllerSettings.andThen(controllerBuild).unwrap()).toEqual({
      blocks: 35,
      rxBytes: 254,
    })
    // a copy taken now carries it as bookkeeping (in its record, not its values)
    const copy = expectOk(takeSnapshot(first.item, 's1', T1))
    const dto = copy.toDTO()
    expect(dto).toMatchObject({ kind: 'machine', controllerBuild: { blocks: 35, rxBytes: 254 } })
    expect(JSON.stringify(dto.values)).toBe(before)
    const loaded = expectOk(Snapshot.fromDTO(dto))
    expect(loaded.values.kind === 'machine' && loaded.values.controllerBuild.unwrap()).toEqual({
      blocks: 35,
      rxBytes: 254,
    })
    // an RX size past the sender's 1024 is taken as the sender fills it; no blocks reported
    expect(controllerBuild({ build: { letters: 'V', rx: 4096 } }).unwrap()).toEqual({
      rxBytes: 1024,
    })
    expect(controllerBuild({ build: { letters: 'V', blocks: 1 } }).isNone()).toBe(true)
    expect(controllerBuild({}).isNone()).toBe(true)
  })

  it('DF1051: a machine file saved with the build in its values still loads (without them)', async () => {
    const { lib } = await open([
      {
        kind: 'machine',
        id: 'm',
        content: stored('m', 1, { ...machineValues(), plannerBlocks: 35, rxBufferBytes: 254 }),
      },
    ])
    const found = lib.lookup('machine', 'm')
    if (found.state !== 'found') throw new Error('not found')
    expect(found.item.values.toDTO()).not.toHaveProperty('plannerBlocks')
  })

  it('refuses an unknown machine; only machines keep controller settings', async () => {
    const { lib } = await open([{ kind: 'stock', id: 's', content: stored('s') }])
    const unknown = expectErrCode(
      await lib.captureControllerSettings('nope', snap({})),
      'input.malformed',
    )
    expect(unknown.issues[0]?.rule).toBe('unknownItem')
    // a stock (not a machine) of that id is not a machine either
    expectErrCode(await lib.captureControllerSettings('s', snap({})), 'input.malformed')
    // the model refuses a snapshot on another kind (a stock file's extra key is not read)
    const stock = lib.lookup('stock', 's')
    if (stock.state !== 'found') throw new Error('not found')
    const bad = expectErrCode(
      LibraryItem.create({ ...stock.item, controllerSettings: Some(snap({ '1': 25 })) }),
      'model.invariant',
    )
    expect(bad.issues[0]).toMatchObject({ path: ['controllerSettings'], rule: 'notMachine' })
  })
})

describe('Library settings backups (DF233)', () => {
  const backup = (n: number, over: object = {}) => ({
    settings: { '110': n },
    savedAt: T1,
    reason: 'edit' as const,
    port: '/dev/cu.usbmodem1101',
    ...over,
  })

  it('newest first, at most 10, the same settings as the newest not added; kept by an update', async () => {
    const { lib, storage } = await open([
      { kind: 'machine', id: 'm', content: stored('m', 1, machineValues()) },
    ])
    const first = expectOk(await lib.backupControllerSettings('m', backup(1)))
    expect(first.written).toBe(true)
    expect(first.item.revision).toBe(2)
    const same = expectOk(await lib.backupControllerSettings('m', backup(1, { savedAt: T0 })))
    expect(same.written).toBe(false)
    for (let n = 2; n <= 12; n++) expectOk(await lib.backupControllerSettings('m', backup(n)))
    const reopened = expectOk(await Library.open(storage))
    const found = reopened.lookup('machine', 'm')
    if (found.state !== 'found') throw new Error('not found')
    const kept = found.item.controllerSettingsBackups.unwrap()
    expect(kept.map((b) => b.settings['110'])).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3])
    // a values update keeps them (bookkeeping, not a value)
    const next = expectOk(found.item.next(found.item.values, T1))
    expect(next.controllerSettingsBackups.unwrap()).toHaveLength(10)
    expectErrCode(await lib.backupControllerSettings('nope', backup(1)), 'input.malformed')
  })
})

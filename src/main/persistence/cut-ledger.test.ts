// What the real machine cut, on disk (hardening DF1692): kept beside the run journal, never in it.
// Doc: docs/modes/run-operations.md#what-else-ran-df1692
import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  cutBy,
  NO_CUTS,
  recordOfPlan,
  withJournal,
  withRecord,
  type CutLedger,
} from '../../core/run/cut-ledger'
import type { OperationRecord } from '../../core/run/operation-record'
import { createTestLogger } from '../../shared/testing/logger'
import { CUT_LEDGER_FILE, openCutLedgerStore } from './cut-ledger'
import { testFs, useTempDir } from './fs.testing'

const tmp = useTempDir()
const open = (fs = testFs) => openCutLedgerStore({ appData: tmp.dir, log: createTestLogger(), fs })
const record = (planId: string, jobId: string, hash = 'h'): OperationRecord => ({
  key: `plan:${planId}:s1:${hash}`,
  jobId,
  operations: [{ index: 0, id: 'o1', label: 'Facing 1', status: 'done', progress: 1 }],
  plan: { planId, setupId: 's1' },
  real: true,
})
const ledger: CutLedger = withRecord(
  cutBy(withRecord(NO_CUTS, record('a', 'j1')), { jobId: 'j2', name: 'Plan B' }),
  record('b', 'j2'),
)

it('comes back as saved, the latest of several; a record names what cut after it', async () => {
  const store = await open()
  expect(store.found).toBeUndefined()
  store.save(NO_CUTS)
  store.save(ledger)
  await store.flush()
  expect((await open()).found).toEqual(ledger)
  expect(ledger.records.map((r) => [r.plan?.planId, r.since])).toEqual([
    ['b', undefined],
    ['a', ['Plan B']],
  ])
})

it.each(['', '{', '{"format":2,"records":[]}'])(
  'a damaged file (%j) counts as none',
  async (text) => {
    await writeFile(join(tmp.dir, CUT_LEDGER_FILE), text)
    expect((await open()).found).toBeUndefined()
  },
)

it('one that cannot be written leaves no older one', async () => {
  const store = await open()
  store.save(ledger)
  await store.flush()
  const full = await open({ ...testFs, rename: () => Promise.reject(new Error('ENOSPC')) })
  full.save(NO_CUTS)
  await full.flush()
  expect(await readdir(tmp.dir)).not.toContain(CUT_LEDGER_FILE)
})

it('two apps that write at once: one is there, and no other file', async () => {
  const other = await open({
    ...testFs,
    // the other's comes in between
    async rename(from, to) {
      const mine = await open()
      mine.save(ledger)
      await mine.flush()
      await testFs.rename(from, to)
    },
  })
  other.save(ledger)
  await other.flush()
  expect(await readdir(tmp.dir)).toEqual([CUT_LEDGER_FILE])
  expect((await open()).found).toEqual(ledger)
})

it('a folder that cannot be written: said once, and nothing is known', async () => {
  const store = await open()
  store.save(ledger)
  await store.flush()
  const log = createTestLogger()
  const no = () => Promise.reject(Object.assign(new Error('EROFS'), { code: 'EROFS' }))
  const fs = { ...testFs, writeFile: no, unlink: no }
  const full = await openCutLedgerStore({ appData: tmp.dir, log, fs })
  expect(full.found).toBeUndefined()
  full.save(ledger)
  await full.flush()
  full.save(NO_CUTS)
  await full.flush()
  expect(log.at('warn')).toHaveLength(1)
})

it('a run only the journal knows (an older version of the app) cut after all others', () => {
  const run = { jobId: 'j3', name: 'Plan A' }
  const found = withJournal(ledger, run, record('a', 'j3', 'edited'))
  expect(recordOfPlan(found, 'b')?.since).toEqual(['Plan A'])
  expect(recordOfPlan(found, 'a')).toMatchObject({ jobId: 'j3', since: ['Plan B', 'Facing 1'] })
  // the ledger's own last run: nothing cut after it
  const same = withJournal(ledger, { jobId: 'j2', name: 'Plan B' }, record('b', 'j2'))
  expect(same.records).toEqual(ledger.records)
  // a file's
  expect(recordOfPlan(withJournal(ledger, run, undefined), 'b')?.since).toEqual(['Plan A'])
})

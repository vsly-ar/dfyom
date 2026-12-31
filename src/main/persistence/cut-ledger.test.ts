// What the real machine cut, on disk (hardening DF1692): kept beside the run journal, never in it.
// Doc: docs/modes/run-operations.md#what-else-ran-df1692
import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  cutBy,
  NO_CUTS,
  recordOfPlan,
  UNCUT,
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
const job = { jobId: 'j2', name: 'Plan B' }
const ran = { setupId: 's1', hash: 'h', zero: [-450, -430], homed: true } as const
const ledger: CutLedger = withRecord(
  cutBy(withRecord(UNCUT, record('a', 'j1')), job, ran),
  record('b', 'j2'),
)

it('comes back as saved, the latest of several, and what cut last', async () => {
  const store = await open()
  expect(store.found).toBeUndefined()
  store.save(NO_CUTS)
  store.save(ledger)
  await store.flush()
  expect((await open()).found).toEqual(ledger)
  expect(ledger.records.map((r) => r.plan?.planId)).toEqual(['b', 'a'])
  expect(ledger.last).toEqual({ jobId: 'j2', name: 'Plan B' })
})

it('keeps what cut the piece, and that its zero moved since', async () => {
  const store = await open()
  store.save({ ...ledger, moved: true })
  await store.flush()
  const { piece, moved } = (await open()).found!
  expect(piece).toEqual([{ jobId: 'j2', ...ran }])
  expect(moved).toBe(true)
})

it('something else than a plan cut the piece: not known, also after a plan’s next run', async () => {
  const other = cutBy(ledger, { jobId: 'j3', name: 'part.nc' }, undefined)
  expect(other.piece).toBeUndefined()
  expect(cutBy(other, job, ran).piece).toBeUndefined()
  // nor with a run in the journal that it has not seen
  expect(withJournal(ledger, { jobId: 'j4', name: 'Plan B' }, undefined).piece).toBeUndefined()
  expect(withJournal(ledger, job, undefined).piece).toHaveLength(1)
  // an older version wrote it: what ran before is not known
  const { piece: _piece, ...old } = ledger
  expect(cutBy(old, job, ran).piece).toBeUndefined()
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
  expect(found.last?.jobId).toBe('j3')
  expect(recordOfPlan(found, 'a')?.jobId).toBe('j3')
  // the ledger's own last run
  const same = withJournal(ledger, { jobId: 'j2', name: 'Plan B' }, record('b', 'j2'))
  expect(same.records).toEqual(ledger.records)
  // a file's
  const { piece: _piece, ...rest } = ledger
  expect(withJournal(ledger, run, undefined)).toEqual({ ...rest, last: run })
})

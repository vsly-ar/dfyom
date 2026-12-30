// The run journal file (hardening DF129, RC1): atomic, serialized saves where the latest wins, a
// crash mid-write leaving the previous journal, reading back (`running` → `appCrashed`, unreadable
// → discarded). RC6: the kept program copy, and the interrupted run found at launch (the copy
// checked against the journal's hash, the project and the file looked up).
// Spec: docs/modes/run-recovery.md#implementation-rc1, #implementation-rc6
import type { DamageNotice } from '../../shared/preload-api'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createTestLogger } from '../../shared/testing/logger'
import { JOURNAL_FORMAT, type RunJournal } from '../../core/run/journal'
import { faultFs, testFs, useTempDir } from './fs.testing'
import {
  createRunJournalStore,
  loadRunJournal,
  readLaunchRecord,
  RUN_JOURNAL_FILE,
  RUN_PROGRAM_FILE,
  sha256,
} from './run-journal'

const tmp = useTempDir()

const journal = (acknowledged: number, over: Partial<RunJournal> = {}): RunJournal => ({
  format: JOURNAL_FORMAT,
  state: 'running',
  startedAt: '2026-11-26T10:00:00.000Z',
  updatedAt: '2026-11-26T10:00:01.000Z',
  job: {
    jobId: 'job-1',
    kind: 'file',
    file: { name: 'lid.nc', path: '/tmp/lid.nc' },
    programHash: sha256('G21\nG1 X1 F100'),
    lines: 100,
    sections: [],
    toolChanges: [{ line: 3, n: 1, name: '6 mm flat end mill' }],
  },
  machine: {
    target: 'serial',
    port: { path: '/dev/cu.usbmodem1101', baud: 115_200 },
    machineKey: 'k',
  },
  workZero: { start: [-400, -200, -80], last: [-400, -200, -80] },
  progress: {
    sent: acknowledged + 10,
    acknowledged,
    executing: Math.max(0, acknowledged - 5),
    executingFrom: 'estimate',
    sentAt: '2026-11-26T10:00:01.000Z',
    acknowledgedAt: '2026-11-26T10:00:01.000Z',
    executingAt: '2026-11-26T10:00:01.000Z',
  },
  position: {
    modal: {
      motion: 1,
      units: 'mm',
      distance: 'absolute',
      feed: 600,
      spindle: 'cw',
      spindleSpeed: 18_000,
      toolWord: 1,
      plane: 17,
      coolant: { mist: false, flood: false },
    },
  },
  ...over,
})

describe('run journal', () => {
  it('saves atomically: temp file, fsync, rename, directory fsync', async () => {
    const fs = faultFs(() => undefined)
    const store = createRunJournalStore({ appData: tmp.dir, log: createTestLogger(), fs })
    store.save(journal(10))
    await store.flush()
    const file = join(tmp.dir, RUN_JOURNAL_FILE)
    expect(fs.calls).toEqual([
      `writeFile ${file}.tmp`,
      `fsync ${file}.tmp`,
      `rename ${file}.tmp`,
      `fsyncDir ${tmp.dir}`,
    ])
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(journal(10))
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  it('saves one after another, the latest winning when saves queue up', async () => {
    const fs = faultFs(() => undefined)
    const store = createRunJournalStore({ appData: tmp.dir, log: createTestLogger(), fs })
    for (let i = 1; i <= 5; i++) store.save(journal(i))
    await store.flush()
    const writes = fs.calls.filter((c) => c.startsWith('writeFile'))
    expect(writes.length).toBeLessThanOrEqual(2)
    expect((await loadRunJournal(tmp.dir, createTestLogger(), testFs))?.progress.acknowledged).toBe(
      5,
    )
  })

  it('a crash at any step of a save leaves the previous complete journal', async () => {
    for (const op of ['writeFile', 'fsync', 'rename'] as const) {
      const log = createTestLogger()
      const first = createRunJournalStore({ appData: tmp.dir, log, fs: testFs })
      first.save(journal(10))
      await first.flush()
      const fs = faultFs((o) => (o === op ? 'crash' : undefined))
      const store = createRunJournalStore({ appData: tmp.dir, log, fs })
      store.save(journal(20))
      await store.flush()
      expect(fs.crashed).toBe(true)
      // the run goes on: one warning, no throw
      expect(log.at('warn').map((e) => e.msg)).toEqual(['run journal not saved'])
      const read = await loadRunJournal(tmp.dir, createTestLogger(), testFs)
      expect(read?.progress.acknowledged).toBe(10)
    }
  })

  it('a failing disk is logged once per run, not at every save', async () => {
    const log = createTestLogger()
    const fs = faultFs((o) => (o === 'writeFile' ? 'fail' : undefined))
    const store = createRunJournalStore({ appData: tmp.dir, log, fs })
    store.save(journal(1))
    await store.flush()
    store.save(journal(2))
    await store.flush()
    expect(log.at('warn')).toHaveLength(1)
  })

  it('reads a running journal as interrupted by an app crash; an ended one as it is', async () => {
    const log = createTestLogger()
    const file = join(tmp.dir, RUN_JOURNAL_FILE)
    expect(await loadRunJournal(tmp.dir, log, testFs)).toBeUndefined()
    await writeFile(file, JSON.stringify(journal(40)))
    expect(await loadRunJournal(tmp.dir, log, testFs)).toMatchObject({
      state: 'interrupted',
      reason: 'appCrashed',
      progress: { acknowledged: 40 },
    })
    await writeFile(file, JSON.stringify(journal(100, { state: 'done' })))
    expect((await loadRunJournal(tmp.dir, log, testFs))?.state).toBe('done')
    expect(log.at('warn')).toEqual([])
  })

  it('moves an unreadable journal aside with its program, and says so once (EX12)', async () => {
    const file = join(tmp.dir, RUN_JOURNAL_FILE)
    for (const text of [JSON.stringify(journal(5)).slice(0, 40), '{"format":0}']) {
      const log = createTestLogger()
      const told: DamageNotice[] = []
      const load = () => loadRunJournal(tmp.dir, log, testFs, (n) => told.push(n))
      await writeFile(file, text)
      await writeFile(join(tmp.dir, RUN_PROGRAM_FILE), `G0 X${text.length}`)
      expect(await load()).toBeUndefined()
      expect(log.at('warn').map((e) => e.msg)).toEqual(['run journal invalid; moved aside'])
      expect(await testFs.stat(file)).toBeUndefined()
      expect(await testFs.stat(join(tmp.dir, RUN_PROGRAM_FILE))).toBeUndefined()
      expect(told).toMatchObject([{ kind: 'run' }])
      const kept = told[0]!.file!
      expect(await readFile(kept, 'utf8')).toBe(text)
      const program = kept.replace('run-journal', 'run-program').replace(/json$/, 'nc')
      expect(await readFile(program, 'utf8')).toBe(`G0 X${text.length}`)
      // the next start finds nothing to tell, the next run writes its own files
      expect(await load()).toBeUndefined()
      expect(told).toHaveLength(1)
      const store = createRunJournalStore({ appData: tmp.dir, log, fs: testFs })
      store.save(journal(1))
      await store.flush()
      expect(await readFile(kept, 'utf8')).toBe(text)
    }
  })

  it('proven cuts as DF691 first kept them are unreadable, not of a newer version (A1)', async () => {
    const log = createTestLogger()
    const told: DamageNotice[] = []
    const stands = [{ setupId: 's1', planHash: 'h', ids: ['op1'] }]
    const old = { ...journal(5), operations: { key: 'k', jobId: 'job-1', operations: [], stands } }
    await writeFile(join(tmp.dir, RUN_JOURNAL_FILE), JSON.stringify(old))
    expect(await loadRunJournal(tmp.dir, log, testFs, (n) => told.push(n))).toBeUndefined()
    expect(told).toHaveLength(1)
    expect(told[0]!.newer).toBeUndefined()
  })

  it('a journal the disk does not give is moved aside too (EX12)', async () => {
    await writeFile(join(tmp.dir, RUN_JOURNAL_FILE), JSON.stringify(journal(5)))
    const told: DamageNotice[] = []
    const fs = faultFs((op) => (op === 'readFile' ? 'fail' : undefined))
    const log = createTestLogger()
    expect(await loadRunJournal(tmp.dir, log, fs, (n) => told.push(n))).toBeUndefined()
    expect(JSON.parse(await readFile(told[0]!.file!, 'utf8'))).toMatchObject({ format: 1 })
  })
})

describe('the interrupted run at launch (RC6)', () => {
  // two passes of a file: each a rapid over, a plunge, then cuts
  const lines = [
    'G21 G90',
    'G0 Z5',
    'G0 X0 Y0',
    'G1 Z-1 F300',
    ...Array.from({ length: 20 }, (_, i) => `G1 X${i + 1} F600`),
    'G0 Z5',
    'G0 X0 Y5',
    'G1 Z-1 F300',
    ...Array.from({ length: 20 }, (_, i) => `G1 X${i + 1} F600`),
  ]
  const text = lines.join('\n')
  const fileRun = (path: string, over: Partial<RunJournal> = {}): RunJournal =>
    journal(35, {
      job: {
        jobId: 'job-9',
        kind: 'file',
        file: { name: 'lid.nc', path },
        programHash: sha256(text),
        lines: lines.length,
        sections: [],
        toolChanges: [],
      },
      ...over,
    })

  it('keeps the original program next to the journal; Dismiss removes both', async () => {
    const store = createRunJournalStore({ appData: tmp.dir, log: createTestLogger(), fs: testFs })
    store.saveProgram!(lines)
    store.save(fileRun('/nowhere/lid.nc'))
    await store.flush()
    expect(await readFile(join(tmp.dir, RUN_PROGRAM_FILE), 'utf8')).toBe(text)
    store.discard!()
    await store.flush()
    expect(await testFs.stat(join(tmp.dir, RUN_JOURNAL_FILE))).toBeUndefined()
    expect(await testFs.stat(join(tmp.dir, RUN_PROGRAM_FILE))).toBeUndefined()
  })

  it('a running journal: appCrashed, the suggestion from the kept program, the file unchanged', async () => {
    const log = createTestLogger()
    const file = join(tmp.dir, 'lid.nc')
    await writeFile(file, text)
    await writeFile(join(tmp.dir, RUN_PROGRAM_FILE), text)
    await writeFile(join(tmp.dir, RUN_JOURNAL_FILE), JSON.stringify(fileRun(file)))
    const r = await readLaunchRecord(tmp.dir, log, testFs)
    expect(r?.lastRun).toMatchObject({
      jobId: 'job-9',
      file: { path: file },
      outcome: 'failed',
      interruption: {
        reason: 'appCrashed',
        executing: 30,
        acknowledged: 35,
        sent: 45,
        lines: lines.length,
        programHash: sha256(text),
        // the second pass starts at line 27, before the executing line 30
        suggestion: { line: 27, kind: 'pass' },
        launch: {
          machine: { target: 'serial', port: { path: '/dev/cu.usbmodem1101', baud: 115_200 } },
          file: 'same',
          program: true,
        },
      },
    })
    expect(r?.program?.lines).toEqual(lines)
    expect(log.at('warn')).toEqual([])
  })

  it('a changed or missing file, and a kept program that does not match: no suggestion', async () => {
    const log = createTestLogger()
    const file = join(tmp.dir, 'lid.nc')
    await writeFile(file, `${text}\nM2`)
    await writeFile(join(tmp.dir, RUN_PROGRAM_FILE), 'G0 X1')
    await writeFile(join(tmp.dir, RUN_JOURNAL_FILE), JSON.stringify(fileRun(file)))
    const changed = await readLaunchRecord(tmp.dir, log, testFs)
    expect(changed?.lastRun!.interruption?.launch).toMatchObject({
      file: 'changed',
      program: false,
    })
    expect(changed?.lastRun!.interruption?.suggestion).toBeUndefined()
    // without the copy the line count is the journal's
    expect(changed?.lastRun!.interruption?.lines).toBe(lines.length)
    expect(changed?.program).toBeUndefined()
    expect(log.at('warn').map((e) => e.msg)).toEqual([
      'kept run program does not match the journal',
    ])
    await writeFile(
      join(tmp.dir, RUN_JOURNAL_FILE),
      JSON.stringify(fileRun(join(tmp.dir, 'gone.nc'))),
    )
    const missing = await readLaunchRecord(tmp.dir, log, testFs)
    expect(missing?.lastRun!.interruption?.launch?.file).toBe('missing')
  })

  it("a plan run: the project's file looked up; an ended run is nothing to recover", async () => {
    const log = createTestLogger()
    const project = join(tmp.dir, 'Lid.dfyom')
    const plan = (path: string): RunJournal =>
      journal(10, {
        job: {
          jobId: 'job-p',
          kind: 'plan',
          plan: {
            planId: 'p1',
            planName: 'Plan 1',
            setupId: 's1',
            setupName: 'Top',
            setup: 1,
            setups: 2,
            planHash: 'ph',
            operations: [{ planOperationId: 'op1', fromLine: 1 }],
          },
          project: { id: 'proj', path },
          programHash: sha256(text),
          lines: lines.length,
          sections: [{ fromLine: 1, label: 'Pocket 1' }],
          toolChanges: [],
        },
      })
    await writeFile(join(tmp.dir, RUN_PROGRAM_FILE), text)
    await writeFile(join(tmp.dir, RUN_JOURNAL_FILE), JSON.stringify(plan(project)))
    const gone = await readLaunchRecord(tmp.dir, log, testFs)
    expect(gone?.lastRun).toMatchObject({
      planId: 'p1',
      setupId: 's1',
      planHash: 'ph',
      operations: ['op1'],
      interruption: {
        launch: {
          project: { id: 'proj', path: project, missing: true },
          plan: { planName: 'Plan 1', setupName: 'Top', setup: 1, setups: 2 },
        },
      },
    })
    expect(gone?.program?.sections).toEqual([{ fromLine: 1, label: 'Pocket 1' }])
    await writeFile(project, '')
    const found = await readLaunchRecord(tmp.dir, log, testFs)
    expect(found?.lastRun!.interruption?.launch?.project?.missing).toBe(false)
    await writeFile(
      join(tmp.dir, RUN_JOURNAL_FILE),
      JSON.stringify({ ...plan(project), state: 'stopped' }),
    )
    // alpha UXR12: one that was stopped is the last run again, to resume from
    expect((await readLaunchRecord(tmp.dir, log, testFs))?.lastRun).toMatchObject({
      outcome: 'stopped',
      planId: expect.any(String),
    })
    // DF1186: and it says what it cut
    const operations = {
      key: 'plan:p1:s1:h',
      jobId: 'job-p',
      operations: [{ index: 0, id: 'a', label: 'Pocket 1', status: 'done', progress: 1 }],
    }
    await writeFile(
      join(tmp.dir, RUN_JOURNAL_FILE),
      JSON.stringify({ ...plan(project), state: 'stopped', operations }),
    )
    const stopped = await readLaunchRecord(tmp.dir, log, testFs)
    expect(stopped?.lastRun).toMatchObject({ outcome: 'stopped', finished: ['a'] })
    expect(stopped?.program?.sections).toEqual([{ fromLine: 1, label: 'Pocket 1' }])
    expect(stopped?.operations).toMatchObject(operations)
    // DF1644: the record of another job stands, but it is not what this run cut
    const other = { ...operations, jobId: 'job-r' }
    await writeFile(
      join(tmp.dir, RUN_JOURNAL_FILE),
      JSON.stringify({ ...plan(project), state: 'stopped', operations: other }),
    )
    const uncut = await readLaunchRecord(tmp.dir, log, testFs)
    expect(uncut?.lastRun?.finished).toBeUndefined()
    expect(uncut?.operations).toMatchObject(other)
    // DF209: a finished plan run reopens as completed
    await writeFile(
      join(tmp.dir, RUN_JOURNAL_FILE),
      JSON.stringify({ ...plan(project), state: 'done' }),
    )
    expect((await readLaunchRecord(tmp.dir, log, testFs))?.lastRun).toMatchObject({
      outcome: 'done',
      finished: ['op1'],
      completed: { plan: { setup: 1, setups: 2 } },
    })
  })
})

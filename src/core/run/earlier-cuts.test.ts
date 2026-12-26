// Hardening DF691: what a start may count on as cut, from the run's operation record
// (docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691).
import { describe, expect, it } from 'vitest'
import type { PlanDTO } from '../plan/plan.dto'
import { continuesAt, earlierCuts, recordedMoves } from './earlier-cuts'
import {
  recordKey,
  startRecord,
  type OperationRecord,
  type RecordEntry,
  type RecordStatus,
} from './operation-record'
import type { RunOperation } from './operations'
import { runPlanHash } from './plan-hash'

const plan = (retract = 2): PlanDTO =>
  ({
    id: 'p',
    design: {},
    snapshots: [],
    setups: [
      { id: 's1', operations: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], retract },
      { id: 's2', operations: [{ id: 'd' }, { id: 'e' }] },
      { id: 's3', operations: [{ id: 'f' }] },
    ],
  }) as unknown as PlanDTO

const key = (setupId: string, p = plan()) =>
  recordKey({ plan: { planId: 'p', setupId }, planHash: runPlanHash(p, setupId) })!

const keys = new Map(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => [id, `k-${id}`]))

const entry = (index: number, id: string, status: RecordStatus, more = {}): RecordEntry => ({
  index,
  id,
  label: id,
  status,
  progress: status === 'done' ? 1 : 0.5,
  jobId: 'j1',
  cutKey: `k-${id}`,
  ...more,
})

const record = (
  setupId: string,
  operations: RecordEntry[],
  more: Partial<OperationRecord> = {},
): OperationRecord => ({
  key: key(setupId),
  jobId: 'j1',
  plan: { planId: 'p', setupId },
  operations,
  ...more,
})

const proven = (
  setupId: string,
  r: OperationRecord | undefined,
  serial = false,
  now: ReadonlyMap<string, string> = keys,
  p = plan(),
) => [...earlierCuts(p, setupId, r, serial, now).proven].sort()

const op = (index: number, id: string): RunOperation =>
  ({ index, id, label: id, first: index * 10 + 1, last: index * 10 + 10, seconds: 1 }) as never

describe('earlierCuts (DF691)', () => {
  it('only done operations of the last job are proven; stopped and skipped are not', () => {
    const r = record('s1', [
      entry(0, 'a', 'done'),
      entry(1, 'b', 'stopped'),
      entry(2, 'c', 'pending'),
    ])
    const got = earlierCuts(plan(), 's1', r, false, keys)
    expect([...got.proven]).toEqual(['a'])
  })

  it('completed (stopped) above 90 % is not proven', () => {
    const r = record('s1', [
      entry(0, 'a', 'completedStopped', { progress: 0.95 }),
      entry(1, 'b', 'done'),
    ])
    const got = earlierCuts(plan(), 's1', r, false, keys)
    expect([...got.proven]).toEqual(['b'])
  })

  it('no record, a changed operation, another plan or another kind of connection prove nothing', () => {
    const r = record('s1', [entry(0, 'a', 'done'), entry(1, 'b', 'stopped')])
    expect(proven('s1', undefined)).toEqual([])
    expect(proven('s1', r, false, new Map([...keys, ['a', 'edited']]))).toEqual([])
    expect(proven('s1', r, false, new Map())).toEqual([])
    const { plan: _, ...file } = r
    expect(proven('s1', { ...file, key: 'file:x:y' })).toEqual([])
    const other = { ...plan(), id: 'q' }
    expect(proven('s1', r, false, keys, other)).toEqual([])
    expect(proven('s1', r, true)).toEqual([])
    expect(proven('s1', { ...r, real: true }, false)).toEqual([])
    expect(proven('s1', { ...r, real: true }, true)).toEqual(['a'])
  })

  // docs/modes/run-operations.md#a-chamfer-cut-by-an-earlier-version
  it('the key a chamfer had before 0.6.70 proves it when the bevel is the same (RE7)', () => {
    const now = new Map([...keys, ['a', 'new-a'], ['b', 'new-b']])
    const older = new Map([
      ['a', { key: 'k-a', same: true }],
      ['b', { key: 'k-b', same: false }],
    ])
    const r = record('s1', [entry(0, 'a', 'done'), entry(1, 'b', 'done'), entry(2, 'c', 'stopped')])
    const got = earlierCuts(plan(), 's1', r, false, now, older)
    expect([...got.proven]).toEqual(['a'])
    expect(got.elsewhere).toEqual(['b'])
    // carried on under the key it has now
    expect(got.stands).toEqual([{ operationId: 'a', cutKey: 'new-a', ids: ['a'] }])
    // without them neither is known; not finished or edited since, nothing is said
    expect(earlierCuts(plan(), 's1', r, false, now)).toEqual({ proven: new Set(), stands: [] })
    const open = record('s1', [entry(0, 'a', 'stopped'), entry(1, 'b', 'stopped')])
    const edited = new Map([['b', { key: 'other', same: false }]])
    expect(earlierCuts(plan(), 's1', open, false, now, older).elsewhere).toBeUndefined()
    expect(earlierCuts(plan(), 's1', r, false, now, edited).elsewhere).toBeUndefined()
  })

  // docs/modes/run-operations.md#the-toolpath-that-ran-hardening-df1121
  describe('the toolpath that ran (DF1121)', () => {
    const by = (path: string) => ({ moves: { path, served: path, from: 'i' } })
    /** The plan's toolpaths are `now` (path by operation). */
    const cuts = (r: OperationRecord, now: Record<string, string>) =>
      earlierCuts(
        plan(),
        's1',
        r,
        false,
        keys,
        undefined,
        (id, ran) => ran === undefined || ran.path === now[id],
      )
    const ids = (c: ReturnType<typeof cuts>) => [...c.proven].sort()

    it('finished by the same one is proven, and carried on with it; by another one it is not', () => {
      const r = record('s1', [
        entry(0, 'a', 'done', by('p')),
        entry(1, 'b', 'done', by('p')),
        entry(2, 'c', 'stopped', by('p')),
      ])
      const got = cuts(r, { a: 'p', b: 'other', c: 'other' })
      expect(ids(got)).toEqual(['a'])
      expect(got.stands).toEqual([{ operationId: 'a', cutKey: 'k-a', ...by('p'), ids: ['a'] }])
      // said of what was finished only
      expect([...got.changed!]).toEqual(['b'])
      expect(cuts(r, { a: 'p', b: 'p' }).changed).toBeUndefined()
      expect(recordedMoves(r, earlierCuts(plan(), 's1', r, false, keys))).toEqual(
        new Map([
          ['a', [by('p').moves]],
          ['b', [by('p').moves]],
        ]),
      )
    })

    it('a record of before has none: its inputs prove, and none is added when carried on', () => {
      const r = record('s1', [entry(0, 'a', 'done'), entry(1, 'b', 'stopped')])
      const got = cuts(r, { a: 'other' })
      expect(ids(got)).toEqual(['a'])
      expect(got.stands).toEqual([{ operationId: 'a', cutKey: 'k-a', ids: ['a'] }])
      expect(got.changed).toBeUndefined()
      expect(recordedMoves(r, got).size).toBe(0)
      const next = startRecord(r, r.key, 'j2', [op(1, 'b')], { kind: 'full' }, 'h', {
        stands: got.stands,
        keys: Object.fromEntries(keys),
        moves: { a: by('q').moves, b: by('q').moves },
        real: false,
      })
      expect(next.stands?.[0]).not.toHaveProperty('moves')
      expect(next.operations.map((e) => e.moves)).toEqual([undefined, by('q').moves])
    })

    it('passes cut by two versions: each by its own toolpath; the operator’s word needs none', () => {
      const passes = (stands: object) =>
        record(
          's1',
          [
            entry(0, 'a', 'done', { passId: 'a.rough', jobId: 'j0', ...by('old') }),
            entry(1, 'a', 'done', { passId: 'a.walls', ...by('new') }),
            entry(2, 'b', 'stopped'),
          ],
          { stands: [{ operationId: 'a', cutKey: 'k-a', ids: ['a.rough'], ...stands }] },
        )
      const now = { a: 'new' }
      const split = cuts(passes(by('old')), now)
      expect(ids(split)).toEqual(['a.walls'])
      expect([...split.changed!]).toEqual(['a'])
      // DF1186: said to be cut
      const said = cuts(passes({}), now)
      expect(ids(said)).toEqual(['a', 'a.rough', 'a.walls'])
      expect(said.changed).toBeUndefined()
      expect(ids(cuts(passes(by('new')), now))).toEqual(['a', 'a.rough', 'a.walls'])
    })
  })

  it('a setup cut in full proves itself for the next setup, not for another start of itself', () => {
    const r = record('s1', [entry(0, 'a', 'done'), entry(1, 'b', 'done'), entry(2, 'c', 'done')])
    expect(proven('s1', r)).toEqual([])
    expect(proven('s2', r)).toEqual(['a', 'b', 'c'])
    // a setup before the one that ran
    expect(proven('s1', record('s2', [entry(0, 'd', 'done')]))).toEqual([])
  })

  it('done in an older job counts only when the record carried it as proven', () => {
    const old = entry(0, 'a', 'done', { jobId: 'j0' })
    const r = record('s1', [old, entry(1, 'b', 'stopped')])
    expect(proven('s1', r)).toEqual([])
    const stands = (cutKey: string) => [{ operationId: 'a', cutKey, ids: ['a'] }]
    expect(proven('s1', { ...r, stands: stands('k-a') })).toEqual(['a'])
    expect(proven('s1', { ...r, stands: stands('old') })).toEqual([])
  })

  it('a duplicate with a later operation changed keeps what is still the same cut', () => {
    const copy = { ...plan(), id: 'q', duplicateOf: ['p'] }
    const edited = new Map([...keys, ['b', 'k-b2'], ['c', 'k-c2']])
    const r = record('s1', [entry(0, 'a', 'done'), entry(1, 'b', 'done'), entry(2, 'c', 'stopped')])
    expect(proven('s1', r, false, keys, copy)).toEqual(['a', 'b'])
    expect(proven('s1', r, false, edited, copy)).toEqual(['a'])
  })

  it('an operation started inside past its stop line is not proven by being done', () => {
    const r = record('s1', [entry(0, 'a', 'done'), entry(1, 'b', 'stopped')], { partial: 0 })
    expect(proven('s1', r)).toEqual([])
  })

  it('an operation is proven when all its passes are; a pass by itself', () => {
    const r = record('s1', [
      entry(0, 'a', 'done', { passId: 'a.clear' }),
      entry(1, 'b', 'done', { passId: 'b.clear' }),
      entry(2, 'a', 'stopped', { passId: 'a.walls' }),
    ])
    expect(proven('s1', r)).toEqual(['a.clear', 'b', 'b.clear'])
  })

  it('the record carries the earlier setups on, less what the job cuts itself', () => {
    const first = record('s1', [
      entry(0, 'a', 'done'),
      entry(1, 'b', 'done'),
      entry(2, 'c', 'done'),
    ])
    const cuts = earlierCuts(plan(), 's2', first, false, keys)
    const second = startRecord(
      first,
      key('s2'),
      'j2',
      [op(0, 'd'), op(1, 'e')],
      { kind: 'full' },
      'h',
      {
        stands: cuts.stands,
        keys: Object.fromEntries(keys),
        plan: { planId: 'p', setupId: 's2' },
        real: false,
      },
    )
    // setup 2 interrupted: its own start and the next setup still know setup 1
    const stopped = {
      ...second,
      operations: second.operations.map((e, i) =>
        i === 0 ? { ...e, status: 'done' as const } : { ...e, status: 'stopped' as const },
      ),
    }
    expect(proven('s2', stopped)).toEqual(['a', 'b', 'c', 'd'])
    expect(proven('s3', stopped)).toEqual(['a', 'b', 'c', 'd'])
    // a restart of d: while it runs (and if it stops) d is not proven by the run before
    const again = startRecord(
      stopped,
      key('s2'),
      'j3',
      [op(0, 'd'), op(1, 'e')],
      { kind: 'full' },
      'h',
      {
        stands: earlierCuts(plan(), 's2', stopped, false, keys).stands,
        keys: Object.fromEntries(keys),
        plan: { planId: 'p', setupId: 's2' },
        real: false,
      },
    )
    expect(proven('s2', again)).toEqual(['a', 'b', 'c'])
  })

  it('a start at a line continues an operation only up to where it stopped, in the same program', () => {
    const r = record(
      's1',
      [entry(0, 'a', 'stopped', { first: 1, last: 100, stopLine: 60 }), entry(1, 'b', 'pending')],
      { programHash: 'h' },
    )
    const k = key('s1')
    expect(continuesAt(r, k, 'h', 1, 50, false)).toBe(true)
    expect(continuesAt(r, k, 'h', 1, 60, false)).toBe(true)
    expect(continuesAt(r, k, 'h', 1, 61, false)).toBe(false)
    expect(continuesAt(r, k, 'other', 1, 50, false)).toBe(false)
    expect(continuesAt({ ...r, partial: 0 }, k, 'h', 1, 50, false)).toBe(false)
    expect(continuesAt(undefined, k, 'h', 1, 50, false)).toBe(false)
    // DF694: a stop line of the virtual machine is in no real piece, nor the other way round
    expect(continuesAt(r, k, 'h', 1, 50, true)).toBe(false)
    expect(continuesAt({ ...r, real: true }, k, 'h', 1, 50, false)).toBe(false)
    expect(continuesAt({ ...r, real: true }, k, 'h', 1, 50, true)).toBe(true)
    // from the operation's first line nothing of it is missing
    expect(continuesAt(undefined, k, 'h', 50, 50, false)).toBe(true)
  })
})

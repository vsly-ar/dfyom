// Hardening DF694: when a start must say which piece it runs on, from what it takes from the run's
// record (docs/modes/run-operations.md#the-same-piece-or-a-new-one-hardening-df694).
import { describe, expect, it } from 'vitest'
import { expectErrCode } from '../../shared/testing/result'
import type { PlanDTO } from '../plan/plan.dto'
import { earlierCuts, stoppedAt } from './earlier-cuts'
import type { OperationRecord, RecordEntry, RecordStatus } from './operation-record'
import { pieceFacts, pieceUnknown, streamedIds } from './piece'

/** Setup s1: a, b (two passes), c; setup s2: d. Each cuts the pocket of the same number. */
const plan = (more: object = {}, part: object = {}): PlanDTO =>
  ({
    id: 'p',
    design: {
      part: {
        operations: ['1', '2', '3', '4'].map((n) => ({
          id: `pocket${n}`,
          kind: 'pocket',
          name: `Pocket ${n}`,
        })),
        sketches: [],
        features: [],
        ...part,
      },
    },
    snapshots: [],
    setups: [
      {
        id: 's1',
        operations: [
          { id: 'a', designOperationIds: ['pocket1'] },
          { id: 'b', designOperationIds: ['pocket2'] },
          { id: 'c', designOperationIds: ['pocket3'] },
        ],
        passes: [],
      },
      { id: 's2', operations: [{ id: 'd', designOperationIds: ['pocket4'] }], passes: [] },
    ],
    ...more,
  }) as unknown as PlanDTO

const keys = new Map(['a', 'b', 'c', 'd'].map((id) => [id, `k-${id}`]))
const KEY = 'plan:p:s1:h'

const entry = (index: number, id: string, status: RecordStatus, more = {}): RecordEntry => ({
  index,
  id,
  label: `row ${id}`,
  status,
  progress: status === 'done' ? 1 : 0.5,
  jobId: 'j1',
  cutKey: `k-${id}`,
  first: index * 100 + 1,
  last: index * 100 + 100,
  ...(status === 'stopped' ? { stopLine: index * 100 + 60 } : {}),
  ...more,
})

const record = (
  operations: RecordEntry[],
  more: Partial<OperationRecord> = {},
): OperationRecord => ({
  key: KEY,
  jobId: 'j1',
  programHash: 'h',
  plan: { planId: 'p', setupId: 's1' },
  operations,
  endedAt: '2026-12-13T15:02:00.000Z',
  ...more,
})

/** The run of the gap: a finished, stopped in b. */
const halted = record([entry(0, 'a', 'done'), entry(1, 'b', 'stopped'), entry(2, 'c', 'pending')])

const facts = (
  r: OperationRecord | undefined,
  streamed: string[],
  o: {
    setupId?: string
    key?: string
    serial?: boolean
    line?: number
    plan?: PlanDTO
  } = {},
) => {
  const p = o.plan ?? plan()
  const key = o.key ?? KEY
  const serial = o.serial ?? false
  return pieceFacts({
    plan: p,
    record: r,
    key,
    serial,
    cuts: earlierCuts(p, o.setupId ?? 's1', r, serial, keys),
    streamed: new Set(streamed),
    resumes: o.line === undefined ? undefined : stoppedAt(r, key, 'h', o.line, serial),
  })
}

describe('pieceFacts (DF694)', () => {
  it('asks nothing without a record, or when the program cuts all of it itself', () => {
    expect(facts(undefined, ['b', 'c'])).toBeUndefined()
    expect(facts(halted, ['a', 'b', 'c'])).toBeUndefined()
  })

  it('a start past an operation the record proves', () => {
    expect(facts(halted, ['b', 'c'])).toEqual({
      finished: ['Pocket 1'],
      stopped: [],
      at: '2026-12-13T15:02:00.000Z',
    })
  })

  it('a stopped operation left out: its stop line would be carried on as this piece’s', () => {
    const r = record([entry(0, 'a', 'stopped'), entry(1, 'b', 'pending')])
    expect(facts(r, ['b', 'c'])).toMatchObject({
      finished: [],
      stopped: [{ label: 'row a', line: 60 }],
    })
    // another program, plan or kind of connection carries no stop line
    expect(facts(r, ['b', 'c'], { key: 'plan:p:s1:edited' })).toBeUndefined()
    expect(facts(r, ['b', 'c'], { serial: true })).toBeUndefined()
  })

  it('a later operation left out (Stop after) is proof for the start after this one', () => {
    const r = record([entry(0, 'a', 'stopped'), entry(1, 'b', 'done'), entry(2, 'c', 'pending')])
    expect(facts(r, ['a'])).toMatchObject({ finished: ['Pocket 2'], stopped: [] })
  })

  it('a resume at the stop line, with nothing before the operation', () => {
    const r = record([entry(0, 'a', 'stopped'), entry(1, 'b', 'pending')])
    expect(facts(r, ['a', 'b', 'c'], { line: 50 })).toMatchObject({
      stopped: [{ label: 'row a', line: 60 }],
    })
    // past where it stopped the record says nothing
    expect(facts(r, ['a', 'b', 'c'], { line: 61 })).toBeUndefined()
  })

  it('the next setup counts on the one before; every operation done says nothing of itself', () => {
    const done = record([entry(0, 'a', 'done'), entry(1, 'b', 'done'), entry(2, 'c', 'done')])
    expect(facts(done, ['d'], { setupId: 's2', key: 'plan:p:s2:h' })?.finished).toEqual([
      'Pocket 1',
      'Pocket 2',
      'Pocket 3',
    ])
    expect(facts(done, ['b', 'c'])).toBeUndefined()
  })

  it('an earlier setup carried on by the record of this one', () => {
    const r = record([entry(0, 'd', 'stopped')], {
      key: 'plan:p:s2:h',
      plan: { planId: 'p', setupId: 's2' },
      stands: [{ operationId: 'a', cutKey: 'k-a', ids: ['a'] }],
    })
    expect(facts(r, ['d'], { setupId: 's2', key: 'plan:p:s2:h' })?.finished).toEqual(['Pocket 1'])
  })

  it('a duplicate of the plan inherits the proof, and so the question', () => {
    const copy = plan({ id: 'q', duplicateOf: ['p'] })
    expect(facts(halted, ['b', 'c'], { plan: copy, key: 'plan:q:s1:h' })).toMatchObject({
      finished: ['Pocket 1'],
      stopped: [],
    })
  })

  it('serial and virtual: the record of the other kind of connection asks nothing', () => {
    expect(facts(halted, ['b', 'c'], { serial: true })).toBeUndefined()
    const real = { ...halted, real: true as const }
    expect(facts(real, ['b', 'c'], { serial: true })?.finished).toEqual(['Pocket 1'])
    expect(facts(real, ['b', 'c'])).toBeUndefined()
  })

  it('an operation marked as already cut is not the record’s word', () => {
    expect(
      facts(halted, ['b', 'c'], { plan: plan({}, { alreadyCut: ['pocket1'] }) }),
    ).toBeUndefined()
  })

  it('a finished pass of an operation cut in turns, by its own label', () => {
    const r = record([
      entry(0, 'b', 'done', { passId: 'b.clear', label: 'Pocket 2 · Clearing' }),
      entry(1, 'b', 'stopped', { passId: 'b.walls', label: 'Pocket 2 · Walls' }),
    ])
    expect(facts(r, ['b', 'b.walls'])?.finished).toEqual(['Pocket 2 · Clearing'])
  })
})

describe('streamedIds', () => {
  it('the operations, and the passes with lines in the program', () => {
    const passes = ['b.clear', 'b.walls'].map((id) => ({ id, planOperationId: 'b', label: id }))
    const ids = streamedIds({ passes, linePasses: Int32Array.of(-1, 1, 1, -1) }, [
      { planOperationId: 'b' },
    ])
    expect([...ids]).toEqual(['b', 'b.walls'])
  })
})

describe('pieceUnknown', () => {
  it('names the input and what the record holds', () => {
    const e = expectErrCode(pieceUnknown(facts(halted, ['b', 'c'])!, 'test'), 'run.state')
    expect(e.message).toContain('Pocket 1 finished')
    expect(e.message).toMatch(/pass piece "same" .* "new"/)
    expect(e.issues[0]).toMatchObject({
      path: ['piece'],
      rule: 'pieceUnknown',
      params: { finished: 'Pocket 1', stopped: '', at: '2026-12-13T15:02:00.000Z' },
    })
  })
})

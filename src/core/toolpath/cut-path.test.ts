// Hardening DF1121: the key of what a toolpath cuts.
// Doc: docs/modes/run-operations.md#the-toolpath-that-ran-hardening-df1121
import { describe, expect, it } from 'vitest'
import { cutPath } from './cut-path'
import type { FeedRole, Move, Toolpath, Vec3 } from './model'

const line = (to: Vec3, role: FeedRole = 'cut', feed = 500): Move => ({
  kind: 'line',
  to,
  role,
  feed,
})
const rapid = (to: Vec3): Move => ({ kind: 'rapid', to, role: 'traverse' })
const arc = (cw: boolean): Move => ({
  kind: 'arc',
  to: [10, 10, -1],
  center: [10, 5],
  cw,
  feed: 500,
  role: 'cut',
})
const drill = (bottom: number, more = {}): Move => ({
  kind: 'drill',
  at: [5, 5],
  top: 0,
  bottom,
  cycle: 'peck',
  peck: 2,
  retract: 2,
  feed: 100,
  ...more,
})
const path = (moves: Move[], more = {}): Toolpath =>
  ({
    planOperationId: 'a',
    tool: 't',
    spindleSpeed: 9000,
    passes: [{ kind: 'rough', moves }],
    stats: {},
    ...more,
  }) as unknown as Toolpath
const base = [rapid([0, 0, 5]), line([0, 0, -1], 'plunge'), line([10, 0, -1]), arc(false)]
const key = (moves: Move[], more = {}) => cutPath(path(moves, more))

describe('cutPath (DF1121)', () => {
  it('is the same for the same cuts, and stays so (records on disk hold it)', () => {
    expect(key(base)).toBe(key(structuredClone(base)))
    expect(key(base)).toBe('0dc2340c004a89')
  })

  it('ids, feeds, speeds, passes and pecks are not in it', () => {
    const slow = base.map((m) => ('feed' in m ? { ...m, feed: 111 } : m))
    expect(key(slow, { planOperationId: 'b', tool: 'u', spindleSpeed: 1 })).toBe(key(base))
    const parted = [
      { kind: 'rough', moves: base.slice(0, 3) },
      { kind: 'finish', moves: base.slice(3) },
    ]
    expect(key([], { passes: parted })).toBe(key(base))
    expect(key([drill(-8, { peck: 1, feed: 50 })])).toBe(key([drill(-8)]))
  })

  it('nor how the tool travels to a cut and leaves it', () => {
    const other = [
      rapid([50, 50, 20]),
      rapid([0, 0, 5]),
      ...base.slice(1),
      line([12, 10, -1], 'leadOut'),
      line([12, 12, 3], 'link'),
    ]
    expect(key(other)).toBe(key(base))
  })

  it('every change of the cut is: a point, a depth, a direction, a missing cut, where one starts', () => {
    const changed = [
      [...base.slice(0, 2), line([10, 0.001, -1]), base[3]!],
      [...base.slice(0, 2), line([10, 0, -1.001]), base[3]!],
      [...base.slice(0, 3), arc(true)],
      base.slice(0, 3),
      [rapid([0, 0, 4]), ...base.slice(1)],
      // the same ends, cut from another place
      [...base.slice(0, 2), line([3, 0, -1], 'link'), ...base.slice(2)],
    ].map((m) => key(m))
    expect(new Set([key(base), ...changed]).size).toBe(changed.length + 1)
    expect(key([drill(-8)])).not.toBe(key([drill(-8.5)]))
  })

  it('the last bit of a calculation decides nothing, at the middle of a step either', () => {
    const ends = (x: number, y: number) => key([rapid([0, 0, 0]), line([x, y, 0])])
    expect(ends(0.1 + 0.2, 0)).toBe(ends(0.3, 0))
    expect(ends(0.0625 - 1e-15, -0.0625 + 1e-15)).toBe(ends(0.0625 + 1e-15, -0.0625 - 1e-15))
    expect(ends(-1e-9, 0)).toBe(ends(0, -0))
  })
})

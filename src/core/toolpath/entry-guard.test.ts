// DF1397: the export's entry guard reads the moves alone.
// Doc: docs/modes/safe-links.md#entry-guard-df1397
import { describe, expect, it } from 'vitest'
import { entryHits } from './entry-guard'
import type { LineMove, Move, Toolpath, Vec3 } from './model'

const rapid = (x: number, y: number, z: number): Move => ({
  kind: 'rapid',
  to: [x, y, z],
  role: 'approach',
})
const line = (role: LineMove['role'], ...to: Vec3): Move => ({ kind: 'line', to, feed: 200, role })
const path = (...moves: Move[]): Toolpath =>
  ({ passes: [{ kind: 'rough', moves }] }) as unknown as Toolpath
/** In at `x`, down to `z` with `role` (to `x + across`), a cut, out. */
const op = (x: number, role: LineMove['role'] = 'plunge', across = 0, z = -1) =>
  path(
    rapid(x, 0, 10),
    rapid(x, 0, 2),
    line(role, x + across, 0, z),
    line('cut', x + 5, 0, z),
    rapid(x + 5, 0, 10),
  )
const same = (t: Toolpath) => ({ toolpath: t, generated: t })
/** `t` without its first `n` moves: entered from wherever the tool is. */
const without = (t: Toolpath, n: number) => path(...t.passes[0]!.moves.slice(n))

describe('the entry guard', () => {
  it('passes straight entries, ramps, lead-ins and drills', () => {
    expect(entryHits([same(op(0)), same(op(50, 'ramp', 8)), same(op(90, 'leadIn', 3))])).toEqual([])
  })

  it.each(['plunge', 'ramp', 'leadIn', 'cut'] as const)(
    'refuses an operation entered from the one before it (%s)',
    (role) => {
      const b = op(50, role, role === 'plunge' ? 0 : 6)
      const hits = entryHits([same(op(0)), { toolpath: without(b, 2), generated: b }])
      expect(hits).toMatchObject([{ index: 1, from: [5, 0, 10] }])
    },
  )

  it('refuses a rapid straight to an entry on a pocket floor, over what stands between', () => {
    const b = op(150, 'plunge', 0, -12)
    const slant = path(rapid(150, 0, -10), ...b.passes[0]!.moves.slice(2))
    expect(entryHits([same(op(0)), { toolpath: slant, generated: b }])).toMatchObject([
      { index: 1, from: [5, 0, 10], to: [150, 0, -10] },
    ])
  })

  it('refuses a rapid or a plunge that goes sideways on its way down, inside an operation too', () => {
    const slanted = path(rapid(0, 0, 10), rapid(9, 0, 2), line('plunge', 9, 0, -1))
    expect(entryHits([same(slanted)])).toMatchObject([{ index: 0, to: [9, 0, 2] }])
    const later = path(
      rapid(0, 0, 10),
      rapid(0, 0, 2),
      line('plunge', 0, 0, -1),
      rapid(0, 0, 2),
      line('plunge', 30, 0, -1),
    )
    expect(entryHits([same(later)])).toMatchObject([{ index: 0, from: [0, 0, 2], to: [30, 0, -1] }])
  })

  it('an empty toolpath (outside its tile) is passed over', () => {
    expect(entryHits([same(op(0)), same(path()), same(op(50))])).toEqual([])
  })
})

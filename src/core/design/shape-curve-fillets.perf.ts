/**
 * Fillets beside Curves, no slow path (docs/modes/shape-curves.md#4-fillets-beside-curves-and-smoothed-arcs):
 * a 200-curve zigzag with a fillet at every corner resolves within 3× its sharp time (50 ms
 * floor), and a refused fillet beside a long run finds its largest radius in under 200 ms.
 * Wall-clock budgets, so outside `npm run check` (hardening DF625: 57–109 ms under load 100–200):
 * `npm run perf`. What they resolve is checked in shape-curve-fillets.test.ts.
 */
import { expect, it } from 'vitest'
import { itemChain } from './shape-items'
import type { ShapeItem } from './shape.dto'

type Item = ShapeItem<number>
type PathItem = Extract<Item, { kind: 'path' }>
type Seg = PathItem['segments'][number]
type P = [number, number]
const L = (x: number, y: number): Seg => ({ kind: 'line', to: [x, y] })
const B = (c1: P, c2: P, to: P): Seg => ({ kind: 'bezier', c1, c2, to })
const path = (start: P, segments: Seg[], extra: Partial<PathItem> = {}): PathItem => ({
  kind: 'path',
  op: 'add',
  start,
  segments,
  closed: true,
  ...extra,
})

function issuesOf(item: Item): { rule: string }[] {
  const issues: { rule: string }[] = []
  itemChain(item, 0, issues as never)
  return issues
}

it('a 200-curve zigzag with a fillet at every corner resolves within 3× its sharp time', () => {
  const segs: Seg[] = []
  for (let k = 0; k < 200; k++) {
    const x = (k + 1) * 4
    const y = k % 2 === 0 ? 6 : 0
    segs.push(B([x - 3, y + 1], [x - 1, y - 1], [x, y]))
  }
  segs.push(L(800, -20), L(0, -20))
  const open = path([0, 0], segs)
  const fillets = Array.from({ length: 199 }, (_, k) => ({ vertex: k + 1, radius: 0.3 }))
  const time = (item: Item) => {
    const t0 = performance.now()
    for (let k = 0; k < 3; k++) issuesOf(item)
    return (performance.now() - t0) / 3
  }
  time(open) // warm the fit memo
  const sharp = time(open)
  const filleted = time({ ...open, fillets })
  expect(issuesOf({ ...open, fillets })).toEqual([])
  expect(filleted).toBeLessThan(Math.max(3 * sharp, 50))
})

it('a refused fillet beside a long run finds its max quickly', () => {
  const lid = path([-20, -10], [L(20, -10), L(20, 5), B([12, 20], [-12, 20], [-20, 5])], {
    fillets: [{ vertex: 2, radius: 500 }],
  })
  const t0 = performance.now()
  const issues = issuesOf(lid)
  expect(issues[0]?.rule).toBe('filletTooLarge')
  expect(performance.now() - t0).toBeLessThan(200)
})

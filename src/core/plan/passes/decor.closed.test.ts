// @module-tag heavy
// DF1450: a decorative pass on a region facing keeps the tool out of what stands past the region's
// edges, and still reaches the edges where the design is lower or not higher. Each plan is compared
// with its evaluated part (the overcut check).
// Spec: docs/plans/proposal-plan-workbench.md#implementation-pw14
import { beforeAll, describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { rect } from '../../design/edge-break.fixture'
import { loadManifold } from '../../geometry/manifold'
import type { Toolpath } from '../../toolpath/model'
import { overcutApp } from '../overcut.fixture'
import { ball, sloped } from './slope.fixture'

beforeAll(async () => {
  expectOk(await loadManifold())
}, 60_000)

type At = readonly [u: number, v: number, length: number, width: number]

/** Facings (centre, size, depth; the stock is 80 × 50 × 20), the first with a pass of `type`. */
async function faced(
  list: readonly { at: At; depth: string }[],
  type = 'texture',
  items: readonly object[] = [],
) {
  const p = await sloped([], [ball('6')], async (s) => {
    for (const { at, depth } of list)
      await s.run('design.facing.add', {
        partId: s.partId,
        depth,
        region: { shape: rect(...at, 0) },
      })
  })
  const op = p.ops().find((o) => o.designOperationIds.includes('facing1'))!.id
  await p.update(op, { passes: [{ type }] })
  if (items.length > 0)
    await p.s.run('plan.workholding.set', {
      planId: p.planId,
      setupId: p.s.plan(p.planId).setups[0]!.id,
      margin: '3',
      items,
    })
  const app = overcutApp(p.s.d.doc, p.s.library, p.planId)
  const { failed, overcuts } = await app.generate()
  expect(failed).toEqual([])
  const { toolpath } = expectOk(
    app.d.query('plan.toolpath.get', { planId: p.planId, planOperationId: `${op}_${type}` }, {
      kind: 'ui',
    } as never),
  ).value as { toolpath: Toolpath }
  const cuts = toolpath.passes.flatMap((x) =>
    x.moves.flatMap((m) => ('to' in m && m.to[2] < -0.001 ? [m.to] : [])),
  )
  const range = (k: 0 | 1) => [
    Math.min(...cuts.map((c) => c[k])),
    Math.max(...cuts.map((c) => c[k])),
  ]
  const { warnings } = p.s.query('plan.warning.list', { planId: p.planId }) as {
    warnings: { code: string; planOperationId?: string; message: string }[]
  }
  const collisions = warnings.filter(
    (w) => w.code === 'plan.workholding.collision' && w.planOperationId === op,
  )
  return { collisions, cuts, overcuts: overcuts.map((o) => o.message), u: range(0), v: range(1) }
}

describe('a decorative pass on a region facing (DF1450)', () => {
  for (const type of ['texture', 'raster', 'spiral'])
    it(`${type}: stays a radius off the walls of a closed region`, async () => {
      const r = await faced([{ at: [40, 25, 40, 30], depth: '5' }], type)
      expect(r.overcuts).toEqual([])
      expect(r.u[0]).toBeGreaterThanOrEqual(23 - 1e-6)
      expect(r.u[1]).toBeLessThanOrEqual(57 + 1e-6)
      expect(r.v[0]).toBeGreaterThanOrEqual(13 - 1e-6)
      expect(r.v[1]).toBeLessThanOrEqual(37 + 1e-6)
    })

  it('DF1465: keeps the whole tool, not only its contact, off a clamp on the faced top', async () => {
    const block = {
      kind: 'block',
      name: 'Stop',
      center: ['8', '25'],
      length: '16',
      width: '50',
      bottom: '0',
      top: '6',
    }
    const r = await faced([{ at: [40, 25, 80, 50], depth: '1' }], 'texture', [block])
    expect(r.collisions).toEqual([])
    // the block ends at 16; 3 mm of margin and the ball's radius of 3
    expect(r.u[0]).toBeGreaterThanOrEqual(22 - 0.02)
    expect(r.u[0]).toBeLessThan(24)
    // the free edges as before: only the contact stays inside
    expect(r.u[1]).toBeGreaterThan(77.5)
  })

  it('reaches the stock’s edge and a deeper floor as before', async () => {
    // walls right and behind; the stock's edge in front; a deeper floor at the left
    const r = await faced([
      { at: [35, 15, 30, 30], depth: '2' },
      { at: [10, 15, 20, 30], depth: '6' },
    ])
    expect(r.overcuts).toEqual([])
    expect(r.u[0]).toBeLessThan(23)
    // the wall is 2 mm high: the ball, 0.5 mm deeper, is 2.96 mm wide at its top
    expect(r.u[1]).toBeLessThanOrEqual(50 - 2.95)
    expect(r.v[0]).toBeLessThan(3)
    expect(r.v[1]).toBeLessThanOrEqual(30 - 2.95)
  })

  it('a step lower than the tool’s radius takes only as much room as the ball is wide there', async () => {
    const r = await faced([
      { at: [55, 25, 50, 50], depth: '1' },
      { at: [15, 25, 30, 50], depth: '0.5' },
    ])
    expect(r.overcuts).toEqual([])
    // 0.5 mm of texture under a 0.5 mm step: the ball is 2.24 mm wide 1 mm above its tip
    expect(r.u[0]).toBeGreaterThanOrEqual(30 + 2.23)
    expect(r.u[0]).toBeLessThan(30 + 2.7)
  })
})

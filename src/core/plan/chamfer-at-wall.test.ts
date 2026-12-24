// DF1344: where a V-bit has no room to cut a bevel up to a wall beside its edge, the stretch stays
// sharp and Plan says so, as before. The cuts themselves are read from the exported program in
// chamfer-ends.test.ts.
// Spec: docs/modes/edge-chamfers.md#up-to-the-wall
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { cut, rect, vbit, type Run } from './chamfer-walls.fixture'
import { planOperationInputs } from './inputs'
import { machinedDoc } from './left-out'
import { CHAMFER, type Features } from './left-out.fixture'

const region2d = nodeRegion2d()

/** A recess 3 mm deep, 1.5 mm wider than the pocket on its floor along two sides. */
const part = (width = 30, depth = '9', corner = '3', recess = '4.5'): Features => [
  [
    'pocket',
    { depth: '3', shape: rect([50, 30], '70', String(width + 3), { cornerRadius: recess }) },
  ],
  [
    'pocket',
    {
      depth,
      shape: rect([50, 30], '50', String(width), { cornerRadius: corner }),
      on: 'pocket1.floor',
    },
  ],
  ['edgeBreak', { width: '2.4', targets: [{ edgeOf: 'pocket2' }] }],
]
const build = (features: Features) => async (run: Run, partId: string) => {
  for (const [kind, args] of features) await run(`design.${kind}.add`, { partId, ...args })
}
const made = async (features: Features, extra: object = {}, stickout?: string, diameter = '6') => {
  const r = await cut(
    CHAMFER,
    vbit(diameter, extra),
    build(features),
    {},
    stickout === undefined
      ? undefined
      : async (s, planId) => {
          const op = s
            .plan(planId)
            .setups.flatMap((x) => x.operations)
            .find((o) => o.designOperationIds.includes(CHAMFER))!
          await s.run('plan.operation.update', { planId, planOperationId: op.id, stickout })
        },
  )
  expect(r.errors).toEqual([])
  const zs = r.toolpath!.passes.flatMap((p) => p.moves.flatMap((m) => ('to' in m ? [m.to[2]] : [])))
  const { warnings } = r.setup!.query('plan.warning.list', { planId: r.planId! }) as {
    warnings: { code: string; params: Record<string, number> }[]
  }
  const said = warnings.find((w) => /^plan\.chamfer(Partly|None)$/.test(w.code))?.params['sharp']
  expect(said).toBeCloseTo(r.sharp!, 1)
  return { sharp: r.sharp!, lowest: Math.min(...zs) }
}

describe('a bevel up to a wall needs room for the V-bit (DF1344)', () => {
  it('with room: both sides are cut, from 0.9 mm further in and deeper', async () => {
    const r = await made(part())
    expect(r.sharp).toBeLessThan(15)
    // the usual tip at 3 + 2.4 mm, moved by 3 − 1.5 + 0.02
    expect(r.lowest).toBeCloseTo(-6.92, 6)
  })

  it.each<[string, Features, object, string | undefined]>([
    ['the hole is too shallow', part(30, '3'), {}, undefined],
    ['the flutes end at the cone', part(), { fluteLength: '4.24' }, undefined],
    [
      'the shank is wider than the cone',
      part(),
      { shankDiameter: '8', fluteLength: '5.5' },
      undefined,
    ],
    ['the tool is not set out far enough', part(), {}, '7.8'],
  ])('%s: the sides stay sharp, and Plan says so', async (_name, features, extra, stickout) => {
    const r = await made(features, extra, stickout)
    expect(r.sharp).toBeGreaterThan(88)
    expect(r.lowest).toBeGreaterThan(-6)
  })
  // the tip of a Ø8 stands 2.52 mm off the edge and comes down 1 mm further in: 6.04 mm of hole
  it('the hole is too narrow for the V-bit: the sides stay sharp', async () => {
    const wide = await made(part(7, '9', '2.1', '3.5'), {}, undefined, '8')
    expect(wide.lowest).toBeCloseTo(-7.92, 6)
    const narrow = await made(part(4.4, '9', '2.1', '3.5'), {}, undefined, '8')
    expect(narrow.lowest).toBeGreaterThan(-6)
    expect(narrow.sharp).toBeGreaterThan(80)
  })

  it('in levels: down to the depth the width needs; the flutes, and the wall within the cone', async () => {
    const small = await made(part(), {}, undefined, '4')
    expect(small.sharp).toBeLessThan(15)
    // 3 + 2.4 mm, moved by 2 − 1.5 + 0.02
    expect(small.lowest).toBeCloseTo(-5.92, 6)
    const short = await made(part(), { fluteLength: '2.83' }, undefined, '4')
    expect(short.sharp).toBeGreaterThan(88)
    // the wall 1.5 mm from the edge is further off than a Ø2 reaches: the rest would need more places
    const tiny = await made(part(), {}, undefined, '2')
    expect(tiny.sharp).toBeGreaterThan(88)
    // a blunt tip: its radius is no flank: 0.3 mm still leaves 1.7 mm, 0.6 mm leaves 1.4 mm
    const blunt = await made(part(), { tipDiameter: '0.6' }, undefined, '4')
    expect(blunt.sharp).toBeLessThan(15)
    const wide = await made(part(), { tipDiameter: '1.2' }, undefined, '4')
    expect(wide.sharp).toBeGreaterThan(88)
  })

  // clamps are in no other part of the chamfer's hash: without this a stale toolpath would be served
  it('a clamp changes the hash; without such a wall nothing is asked', async () => {
    const input = async (features: Features, clamped: boolean) => {
      const r = await cut(CHAMFER, vbit('6'), build(features), {}, async (s, planId) => {
        if (!clamped) return
        await s.run('plan.workholding.set', {
          planId,
          setupId: s.plan(planId).setups[0]!.id,
          items: [
            {
              kind: 'toeClamp',
              edge: 'uMin',
              at: '30',
              grip: '5',
              width: '12',
              reach: '18',
              top: '12',
            },
          ],
          margin: '1',
        })
      })
      const doc = machinedDoc(r.setup!.d.doc, r.planId!, { evaluations: r.evaluations! })
      const all = expectOk(planOperationInputs(doc, r.planId!, [r.planOperationId!], region2d))
      return all.find((i) => i.planOperationId === r.planOperationId)!
    }
    const [free, held] = [await input(part(), false), await input(part(), true)]
    expect(free.atWall).toEqual({ drop: free.atWall!.drop })
    expect(held.atWall).toMatchObject({ keepOut: { margin: 1 } })
    expect(held.inputHash.slice(0, 32)).not.toBe(free.inputHash.slice(0, 32))
    const alone: Features = [
      ['pocket', { depth: '9', shape: rect([50, 30], '50', '30', { cornerRadius: '3' }) }],
      ['edgeBreak', { width: '2.4', targets: [{ edgeOf: 'pocket1' }] }],
    ]
    expect(await input(alone, false)).not.toHaveProperty('atWall')
  })
})

// DF1344: a bevel up to a wall among workholding, tabs and tiles, read from the exported programs.
// Spec: docs/modes/edge-chamfers.md#up-to-the-wall
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { toGeneratorInputs } from '../toolpath/inputs'
import type { Toolpath } from '../toolpath/model'
import { generateRequest, type GeneratorRequest } from '../toolpath/request'
import { chamferMill } from '../toolpath/testing/fixtures'
import { sweptStock } from '../toolpath/testing/stock-oracle'
import { len } from '../library/library.fixture'
import { around, CELL, checked, SIZE } from './bevel-program.fixture'
import { mill } from './chamfer-recut.fixture'
import { rect } from './chamfer-walls.fixture'
import { planOperationInputs } from './inputs'
import { machinedDoc } from './left-out'
import { planOf, type Features } from './left-out.fixture'

const region2d = nodeRegion2d()

/** A pocket 50 × 30 on the floor of a recess 3 mm deep, whose walls stand 1.5 mm from two sides. */
const hole: Features = [
  ['pocket', { depth: '3', shape: rect([50, 30], '70', '33', { cornerRadius: '4.5' }) }],
  [
    'pocket',
    { depth: '9', shape: rect([50, 30], '50', '30', { cornerRadius: '3' }), on: 'pocket1.floor' },
  ],
  ['edgeBreak', { width: '2.4', targets: [{ edgeOf: 'pocket2' }] }],
]
const places = around(50, 30, 3, 1)
type Plan = Awaited<ReturnType<typeof planOf>>
const planned = (extra: object = {}, travel?: string) =>
  planOf(hole, {
    mill: false,
    tools: [{ ...mill('6'), ...extra }],
    ...(travel === undefined ? {} : { travel }),
  })
/** Generated: what Plan says of the bevel, its errors, and the programs. */
const outcome = async (p: Plan) => {
  await p.generate()
  const found = p.findings()
  const said = found.find((w) => w.code === 'plan.chamferPartly')!.params['sharp'] as number
  const errors = found.filter((w) => w.severity === 'error').map((w) => w.message)
  return { said, errors, ...(await checked(p, places, 2.4)) }
}
const hold = (p: Plan, item: object) =>
  p.run('plan.workholding.set', {
    setupId: p.d.doc.plans[p.planId]!.setups[0]!.id,
    items: [item],
    margin: '2',
  })

describe('a bevel up to a wall with workholding in the hole (DF1344)', () => {
  it.each<[string, object, object, number]>([
    // the usual ring passes 2.5 mm from it, the shifted one would pass 1 mm from it
    ['a screw', { kind: 'screw', center: ['50', '24.5'], headDiameter: '8', top: '0' }, {}, 8],
    [
      'a clamp block',
      { kind: 'block', center: ['50', '30'], length: '12', width: '19', top: '2' },
      {},
      36,
    ],
    // the cone clears it, the nut (Ø19) beside it does not
    [
      'a tall clamp beside the nut',
      { kind: 'block', center: ['50', '30'], length: '12', width: '6', top: '10' },
      { holder: { nutDiameter: len('19'), nutLength: len('12'), bodyDiameter: len('30') } },
      10,
    ],
  ])(
    '%s: the stretch beside it stays sharp, the rest is cut',
    async (_name, item, extra, least) => {
      const [open, p] = [await planned(extra), await planned(extra)]
      // set out as far as for an empty hole: the recommended one would carry the nut over the clamp
      for (const x of [open, p])
        await x.run('plan.operation.update', { planOperationId: x.op().id, stickout: '11' })
      const free = await outcome(open)
      await hold(p, item)
      const r = await outcome(p)
      expect(r.errors).toEqual([])
      expect(r.rapidsInMaterial).toBe(0)
      expect(r.said).toBeGreaterThan(free.said + least)
      expect(r.sharp).toBeLessThan(r.said + 0.5)
      expect(r.sharp).toBeGreaterThan(r.said - 12)
    },
    60_000,
  )

  // the plan always runs a chamfer in climb direction: the generator takes both
  it('conventional: the same bevel, from the other end', async () => {
    const p = await planned()
    await p.generate()
    const doc = machinedDoc(p.d.doc, p.planId, { evaluations: p.evaluations })
    const input = expectOk(planOperationInputs(doc, p.planId, [p.op().id], region2d)).find(
      (i) => i.planOperationId === p.op().id,
    )!
    const request = expectOk(toGeneratorInputs(input, region2d))
    const run = (direction: 'climb' | 'conventional') => {
      const r = structuredClone(request) as unknown as {
        inputs: { strategy: { direction: string } }[]
      }
      for (const x of r.inputs) x.strategy.direction = direction
      return expectOk(
        generateRequest(r as unknown as GeneratorRequest, undefined, () => Ok(region2d)),
      )
    }
    const [climb, back] = [run('climb'), run('conventional')]
    // the passes at the wall, at their depth: the same way in the other direction
    const ways = (tp: Toolpath) => {
      const moves = tp.passes.flatMap((x) => x.moves).filter((m) => m.kind !== 'drill')
      return moves.flatMap((m, i) =>
        m.role === 'cut' && Math.abs(m.to[2] + 6.92) < 0.01 && moves[i - 1]!.role === 'leadIn'
          ? [[moves[i - 1]!.to, m.to]]
          : [],
      )
    }
    expect(ways(climb)).toHaveLength(2)
    const order = (all: ReturnType<typeof ways>) => all.toSorted((a, b) => a[0]![1] - b[0]![1])
    expect(order(ways(back).map((w) => w.toReversed()))).toEqual(order(ways(climb)))
    const o = { size: SIZE, cell: CELL, tolerance: 0.03 }
    const cutBy = (tp: Toolpath) => sweptStock([{ tool: chamferMill(6, 90, 0), tp }], o).z
    const [a, b] = [cutBy(climb), cutBy(back)]
    expect(a.reduce((n, z, i) => Math.max(n, Math.abs(z - b[i]!)), 0)).toBeLessThan(0.02)
    expect(back.sharp).toEqual(climb.sharp)
  })

  it('tiled across the stretch: every tile cuts its part of it', async () => {
    const p = await planned({}, '70')
    const setupId = p.d.doc.plans[p.planId]!.setups[0]!.id
    await p.run('plan.setup.update', { setupId, tiling: { overlap: '30' } })
    const r = await outcome(p)
    expect(p.d.doc.plans[p.planId]!.setups.length).toBeGreaterThan(1)
    expect(r.errors).toEqual([])
    // (the pocket's end mill touches a sliver at the seam: DF1346)
    expect(r.ofVBit).toBe(0)
    expect(r.deepest).toBeLessThan(0.05)
    expect(r.sharp).toBeLessThan(r.said + 0.5)
    expect(r.said).toBeLessThan(15)
  }, 60_000)

  it.each(['2', '17'])(
    'beside tabs %s mm high: the tabs stay whole',
    async (thickness) => {
      const p = await planOf(
        [
          ['pocket', { depth: '1', shape: rect([50, 0.75], '200', '21.5') }],
          [
            'profile',
            {
              side: 'outside',
              slotWidth: '6.3',
              shape: rect([50, 30], '80', '40', { cornerRadius: '4' }),
              tabs: { count: '4', width: '6', thickness },
            },
          ],
          ['edgeBreak', { width: '2.4', targets: [{ edgeOf: 'profile1' }] }],
        ],
        { mill: false, tools: [mill('6')] },
      )
      await p.generate()
      const r = await checked(p, around(80, 40, 4, -1), 2.4)
      const found = p.findings()
      const said = found.find((w) => w.code === 'plan.chamferPartly')!.params['sharp'] as number
      expect(found.filter((w) => w.severity === 'error')).toEqual([])
      expect(r.sharp).toBeLessThan(said + 0.5)
      // tabs that reach up to the tip leave no air for it: today's behaviour
      if (thickness === '2') expect(said).toBeLessThan(25)
      else expect(said).toBeGreaterThan(90)
      expect(r.rapidsInMaterial).toBe(0)
      expect(r.deepest).toBeLessThan(0.05)
    },
    60_000,
  )
})

// @module-tag heavy
// DF1343, DF1347, DF1396, DF1412: a wide bevel cut by the V-bit alone, in levels. Each level leaves room for the body
// of the next: the program is exported, makes the bevel of the evaluated part, whole at its ends, and
// no pass takes more than its feeds are made for.
// Spec: docs/modes/edge-chamfers.md#implementation-e4a, docs/modes/edge-chamfers.md#stretches
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { region2d } from '../design/edge-break.fixture'
import { deg } from '../library/library.fixture'
import { flankLayer, fluteAboveCone } from '../geometry/chamfer-recess'
import { toGeneratorInputs } from '../toolpath/inputs'
import { materialCheck, materialField } from '../toolpath/material-check'
import type { Toolpath } from '../toolpath/model'
import { generateRequest, type GeneratorRequest } from '../toolpath/request'
import { chamferMill, endMill } from '../toolpath/testing/fixtures'
import { samples, steps } from '../toolpath/testing/oracles'
import { replay, sweptStock } from '../toolpath/testing/stock-oracle'
import {
  around,
  bodyIn,
  CELL,
  checked,
  cuts,
  partTops,
  SIZE,
  type Place,
} from './bevel-program.fixture'
import { mill, vbitOnly, widened } from './chamfer-recut.fixture'
import { rect } from './chamfer-walls.fixture'
import { planOperationInputs } from './inputs'
import { machinedDoc } from './left-out'
import { planOf, step, type Features } from './left-out.fixture'

type Feature = Features[number]
const outline = (cornerRadius: string): Feature => [
  'profile',
  {
    side: 'outside',
    slotWidth: '6.3',
    shape: rect([50, 30], '80', '40', { cornerRadius }),
    on: 'stock.top',
  },
]
const rim: Feature = [
  'pocket',
  { depth: '12', shape: rect([50, 30], '50', '30', { cornerRadius: '3' }), on: 'stock.top' },
]
/** A pocket on the floor of a recess whose long walls stand `off` mm from its edge. */
const besideWalls = (off: number): Features => [
  [
    'pocket',
    {
      depth: '3',
      shape: rect([50, 30], '70', String(30 + 2 * off), { cornerRadius: '4.5' }),
      on: 'stock.top',
    },
  ],
  [
    'pocket',
    {
      depth: '9',
      shape: rect([50, 30], '50', '30', { cornerRadius: '3' }),
      on: 'pocket1.floor',
    },
  ],
]
const pocket = (depth: number, shape: ReturnType<typeof rect>, on: string): Feature => [
  'pocket',
  { depth: String(depth), shape, on },
]
const chamfer = (edgeOf: string, width: number, more: object = {}): Feature => [
  'edgeBreak',
  { width: String(width), targets: [{ edgeOf, ...more }] },
]
const ends = { sides: [0, 1] }

/** The exported program of the V-bit alone, and the part it is to make. */
async function made(features: Features, diameter: string) {
  const p = await planOf(features, { mill: false, tools: [mill(diameter)] })
  await vbitOnly(p)
  const { text } = await p.program()
  const o = { size: SIZE, cell: CELL, tolerance: 0.03 }
  const stock = sweptStock([], o)
  const { rapidsInMaterial } = replay(stock, cuts(text), o)
  const tops = partTops(p.evaluations.planState!(p.d.doc, p.planId).evaluation!)
  let [deepest, left] = [0, 0]
  for (let k = 0; k < tops.length; k++) {
    const top = tops[k]!
    const near = [k - 1, k + 1, k - stock.nx, k + stock.nx].map((n) => tops[n] ?? -Infinity)
    if (near.some((z) => !(Math.abs(z - top) < 0.3))) continue
    deepest = Math.max(deepest, top - stock.z[k]!)
    // on the part, not in the offcut around the outline
    const [x, y] = [((k % stock.nx) + 0.5) * CELL, (Math.floor(k / stock.nx) + 0.5) * CELL]
    if (x > 10 && x < 90 && y > 10 && y < 50) left = Math.max(left, stock.z[k]! - top)
  }
  await p.generate()
  const findings = p.findings()
  const errors = findings.filter((w) => w.severity === 'error')
  const partly = findings.some((w) => w.code === 'plan.chamferPartly')
  return { text, rapidsInMaterial, deepest, left, errors, partly }
}

/** The most metal (mm², across the edge) a V-bit's move takes at `x` between two places in Y. */
function mostTaken(text: string, x: number, [from, to]: readonly [number, number]): number {
  const stock = sweptStock([], { size: SIZE, cell: CELL })
  const [i, j0, j1] = [x, from, to].map((v) => Math.round(v / CELL)) as [number, number, number]
  const column = () => {
    let sum = 0
    for (let j = j0; j < j1; j++) sum += stock.z[j * stock.nx + i]!
    return sum * CELL
  }
  let most = 0
  for (const { tool, tp } of cuts(text))
    for (const step of steps(tp)) {
      if (step.move.kind === 'rapid') continue
      const before = column()
      for (const q of samples(step, CELL)) stock.stamp(tool, q)
      if (tool.type === 'chamferMill') most = Math.max(most, before - column())
    }
  return most
}

// Before, each of these was refused with `cutIntoMaterial`, but for those marked
describe('a wide bevel by the V-bit alone (DF1343)', () => {
  it.each<[string, Features, string, number, readonly [number, number]]>([
    ['a rounded corner', [outline('8'), chamfer('profile1', 3.4, ends)], '4', 3.4, [10, 16]],
    ['a rounded corner, wider', [outline('8'), chamfer('profile1', 5, ends)], '4', 5, [10, 16]],
    // exported before, but the bevel was not finished at its ends
    ['a sharp corner', [outline('0'), chamfer('profile1', 4, ends)], '4', 4, [10, 16]],
    ['a sharp corner, wider', [outline('0'), chamfer('profile1', 5, ends)], '4', 5, [10, 16]],
    [
      'a sharp corner, a wider tool',
      [outline('0'), chamfer('profile1', 5, ends)],
      '6',
      5,
      [10, 16],
    ],
    ['a whole rim', [rim, chamfer('pocket1', 3)], '4', 3, [10, 15]],
    ['a whole outline', [outline('8'), chamfer('profile1', 3)], '4', 3, [10, 15]],
  ])(
    '%s: exported, the bevel of the part, whole at its ends',
    async (_name, features, diameter, width, across) => {
      const r = await made(features, diameter)
      expect(r.errors).toEqual([])
      expect(r.rapidsInMaterial).toBe(0)
      expect(r.deepest).toBeLessThan(0.05)
      // beside an arc that stays sharp the bevel fades out, which a finding says
      if (r.partly) expect(features[0]).toEqual(outline('8'))
      else expect(r.left).toBeLessThan(0.05)
      const layer = flankLayer({ width, angle: 90 }, { diameter: Number(diameter) })
      // (the sum of 0.1 mm columns)
      expect(mostTaken(r.text, 50, across)).toBeLessThan(layer + 0.05)
    },
    60_000,
  )
})

describe('a bevel in levels beside a wall (DF1347)', () => {
  it.each([
    [3.5, 1.5, '4'],
    [4, 1.5, '4'],
    [3.8, 2.5, '4'],
    // exported before: no deeper level may go on further than the one above it
    [3.4, 2.5, '3'],
  ])(
    '%s mm wide, the wall %s mm off, a Ø%s: exported, and the walls stand',
    async (width, off, diameter) => {
      const r = await made([...besideWalls(off), chamfer('pocket2', width)], diameter)
      expect(r.errors).toEqual([])
      expect(r.rapidsInMaterial).toBe(0)
      expect(r.deepest).toBeLessThan(0.05)
      const layer = flankLayer({ width, angle: 90 }, { diameter: Number(diameter) })
      expect(mostTaken(r.text, 50, [40, 45 + off + 0.05])).toBeLessThan(layer + 0.05)
    },
    60_000,
  )
})

/** A V-bit alone on a pocket's edge with a wall `off` mm beside it. */
const planned = async (width: number, off: number, diameter: string, flutes?: string) => {
  const features = [...besideWalls(off), chamfer('pocket2', width)]
  const p = await planOf(features, { mill: false, tools: [mill(diameter, flutes)] })
  await vbitOnly(p)
  await p.generate()
  return p
}

// Before, each was refused with `cutIntoMaterial`: at the round corner before the wall all levels
// ended at one place, and the body of the deeper ones stood in what the ones above left there
// (its rim, up to 0.8 mm, when only the rings after the first without room ended sooner)
describe('a very wide bevel close beside a wall (DF1396)', () => {
  it.each([
    [4.8, 0.8, '4'],
    [5.6, 0.8, '4'],
    [5.6, 1.5, '4'],
    [4.8, 0.8, '6'],
    [5.7, 0.8, '6'],
    [5.7, 1.5, '6'],
  ])(
    '%s mm wide, the wall %s mm off, a Ø%s: exported, and what stays sharp is said',
    async (width, off, diameter) => {
      const p = await planned(width, off, diameter)
      const findings = p.findings()
      expect(findings.filter((w) => w.severity === 'error')).toEqual([])
      const said = findings.find((w) => w.code === 'plan.chamferPartly')!.params as {
        sharp: number
      }
      const r = await checked(p, around(50, 30, 3, 1), width)
      expect(r.rapidsInMaterial).toBe(0)
      expect(r.deepest).toBeLessThan(0.05)
      // out to its rim, not only where the material check reads it
      expect(r.rings.body).toBeLessThan(0.05)
      // beside the wall the flutes above the cone cut a strip, never higher than they are listed
      const tool = { diameter: Number(diameter), angle: 90, fluteLength: 8 }
      expect(r.atWall.body).toBeLessThan(fluteAboveCone(tool, 90))
      expect(r.atWall.passes > 0).toBe(diameter === '4')
      if (diameter === '4') expect(said.sharp).toBeLessThan(30)
      // never less than there is, and the four corners' ends are all it says too much
      expect(r.sharp).toBeLessThan(said.sharp + 0.1)
      expect(r.sharp).toBeGreaterThan(said.sharp - 5)
    },
    60_000,
  )

  it('flutes that end at the cone: no pass at the wall, which stays sharp', async () => {
    // the cone's slant is 2.828 mm
    const p = await planned(4.8, 0.8, '4', '2.83')
    const said = p.findings().find((w) => w.code === 'plan.chamferPartly')!.params as {
      sharp: number
    }
    const r = await checked(p, around(50, 30, 3, 1), 4.8)
    expect(r.atWall.passes).toBe(0)
    expect(r.rings.passes).toBeGreaterThan(0)
    expect(r.rings.body).toBeLessThan(0.05)
    expect(r.rapidsInMaterial).toBe(0)
    expect(r.sharp).toBeLessThan(said.sharp + 0.1)
    expect(said.sharp).toBeGreaterThan(100)
  }, 60_000)

  it('over a step: the levels end one after the other there too', async () => {
    const p = await planOf([...step, chamfer('profile1', 3.2)], { mill: false, tools: [mill('6')] })
    await vbitOnly(p)
    await p.generate()
    const said = p.findings().find((w) => w.code === 'plan.chamferPartly')!.params as {
      sharp: number
    }
    const r = await checked(p, around(80, 40, 4, -1), 3.2)
    expect(r).toMatchObject({ rapidsInMaterial: 0 })
    expect(r.deepest).toBeLessThan(0.05)
    expect(r.rings.body).toBeLessThan(0.05)
    expect(r.atWall.passes).toBe(0)
    expect(r.sharp).toBeLessThan(said.sharp + 0.1)
    expect(said.sharp).toBeLessThan(10)
  }, 60_000)

  // Both exported before with the shank in stock. The first by 1.07 mm: room was asked for the higher
  // side first, but the lower one, which starts nearer, runs first. The second by 0.47 mm, at the
  // step itself, which lay between the middles of two of the field's cells
  it.each<[string, Features, Place[], string, string, string]>([
    [
      'a round corner',
      [
        ['facing', { depth: '0.4' }],
        pocket(3, rect([15, 30], '30', '80', { cornerRadius: '3' }), 'facing1.floor'),
        [
          'profile',
          {
            side: 'outside',
            slotWidth: '6.3',
            shape: rect([50, 30], '75.96', '38.43', { cornerRadius: '14.21' }),
          },
        ],
        ['edgeBreak', { width: '2.99', angle: '60°', targets: [{ edgeOf: 'profile1' }] }],
      ],
      around(75.96, 38.43, 14.21, -1),
      '2.99',
      '4',
      // the cone's slant is 4 mm
      '4.302',
    ],
    [
      'a rim with round ends',
      [
        pocket(3, rect([50, 30], '45.58', '27.73', { cornerRadius: '3.84' }), 'stock.top'),
        pocket(3, rect([33.21, 30], '20', '50', { cornerRadius: '3.5' }), 'pocket1.floor'),
        pocket(10, rect([50, 30], '33.58', '21.75', { cornerRadius: '10.87' }), 'pocket1.floor'),
        ['edgeBreak', { width: '1.77', angle: '60°', targets: [{ edgeOf: 'pocket3' }] }],
      ],
      around(33.58, 21.75, 10.87, 1),
      '1.77',
      '3',
      '3.002',
    ],
  ])(
    'over a step, %s, a 60° V-bit: each ring has the room of those run before',
    async (_name, features, places, width, diameter, flutes) => {
      const vbit = { ...mill(diameter, flutes), name: `V-bit ${diameter}x60`, angle: deg('60') }
      const p = await planOf(features, { mill: false, tools: [vbit] })
      await vbitOnly(p)
      await p.run('plan.operation.update', {
        planOperationId: p.op().id,
        passes: [{ params: { tipOffset: '0.3 mm' } }],
      })
      await p.generate()
      const r = await checked(p, places, Number(width))
      expect(r.rapidsInMaterial).toBe(0)
      expect(r.deepest).toBeLessThan(0.05)
      // at a rim the V-bit's middle runs over the hole, which counts as beside a wall here
      expect(r.rings.passes + r.atWall.passes).toBeGreaterThan(0)
      expect(Math.max(r.rings.body, r.atWall.body)).toBeLessThan(0.05)
    },
    60_000,
  )

  // the plan always runs a chamfer in climb direction: the generator takes both
  it('conventional: each ring starts where the levels above made room', async () => {
    const p = await planned(5.6, 0.8, '4')
    const doc = machinedDoc(p.d.doc, p.planId, { evaluations: p.evaluations })
    const input = expectOk(planOperationInputs(doc, p.planId, [p.op().id], region2d)).find(
      (i) => i.planOperationId === p.op().id,
    )!
    const request = structuredClone(expectOk(toGeneratorInputs(input, region2d))) as unknown as {
      inputs: { strategy: { direction: string } }[]
    }
    for (const x of request.inputs) x.strategy.direction = 'conventional'
    const back = expectOk(
      generateRequest(request as unknown as GeneratorRequest, undefined, () => Ok(region2d)),
    )
    const pockets = p.d.doc.plans[p.planId]!.setups.flatMap((s) => s.operations)
      .filter((o) => o.id !== p.op().id)
      .map((o) => {
        const { toolpath } = p.query('plan.toolpath.get', { planOperationId: o.id }) as {
          toolpath: Toolpath
        }
        return { tool: endMill(6), toolpath, skip: true }
      })
    const ops = [...pockets, { tool: chamferMill(4, 90, 0), toolpath: back }]
    const field = materialField(
      [SIZE.length, SIZE.width],
      [0, 0],
      ops.map((o) => o.toolpath),
      6,
    )
    expect(expectOk(materialCheck(field, ops)).hits).toEqual([])
    const [bevel, ...rest] = ops.map((o) => ({ tool: o.tool, tp: o.toolpath })).reverse()
    const stock = sweptStock(rest.reverse(), { size: SIZE, cell: CELL })
    const { rings, atWall } = bodyIn(stock, bevel!, CELL, around(50, 30, 3, 1))
    expect(rings.body).toBeLessThan(0.05)
    expect(atWall.passes).toBeGreaterThan(0)
    expect(atWall.body).toBeLessThan(0.5)
  })
})

// Before, these were exported while the body's rim stood in stock at the round corners before the
// wall, 1 mm nearer the rim than the material check reads
describe("an exported bevel whose body meets stock at the V-bit's rim (DF1412)", () => {
  // the slant of the cone, to 0.005 mm: no flutes above it
  const ends = { '3': '2.125', '4': '2.83', '6': '4.245' }
  it.each([
    [4.4, 0.5, '4', 0.85],
    [4.4, 0.8, '4', 0.65],
    [4.4, 2, '4', 0.44],
    [5.2, 1.2, '4', 0.83],
    [4.5, 0.8, '3', 0.71],
    [4.8, 1.5, '6', 0.57],
    [5.2, 2, '6', 0.45],
  ] as const)(
    '%s mm wide, the wall %s mm off, a Ø%s: clear without flutes there, as it was with them',
    async (width, off, diameter, contact) => {
      for (const flutes of [ends[diameter], '8']) {
        const p = await planned(width, off, diameter, flutes)
        const said = p.findings().find((w) => w.code === 'plan.chamferPartly')!.params as {
          sharp: number
        }
        const r = await checked(p, around(50, 30, 3, 1), width)
        expect(r.rapidsInMaterial).toBe(0)
        expect(r.deepest).toBeLessThan(0.05)
        expect(r.sharp).toBeLessThan(said.sharp + 0.1)
        if (flutes === '8') {
          expect(r.rings.body).toBeCloseTo(contact, 1)
          expect(said.sharp).toBeLessThan(20)
        } else {
          expect(r.rings.body).toBeLessThan(0.05)
          expect(r.atWall.passes).toBe(0)
          expect(r.sharp).toBeGreaterThan(said.sharp - 8)
        }
      }
    },
    60_000,
  )

  // Five bevels of a random comparison with the generator before DF1396 and DF1412, a whole edge each.
  // Both export them with flutes above the cone. Both refuse them with flutes that end at it: the
  // last level's cone does not reach up to what the level above left (DF1417, not the body's room)
  it.each([
    [2.42, 2.74, [31.67, 19.55, 7], 6, 3, '2.123'],
    [1.91, 2.46, [39.03, 25, 5], 6, 10, '2.421'],
    [2.32, 2.9, [45.68, 21.35, 5], 4.5, 3, '2.123'],
    [2.22, 2.27, [33.79, 27.95, 3.5], 3.1, 10, '2.123'],
    [2.48, 2.66, [38.3, 26.44, 3], 4.5, 3, '2.921'],
  ] as const)(
    '%s mm wide, the wall %s mm off, a Ø3, a whole edge: exported with flutes, else refused',
    async (width, off, [length, across, r], cornerRadius, side, short) => {
      const features = [
        pocket(
          3,
          rect([50, 30], `${length + 2 * side}`, `${across + 2 * off}`, {
            cornerRadius: `${cornerRadius}`,
          }),
          'stock.top',
        ),
        pocket(
          9,
          rect([50, 30], `${length}`, `${across}`, { cornerRadius: `${r}` }),
          'pocket1.floor',
        ),
        chamfer('pocket2', width),
      ]
      const make = async (flutes: string) => {
        const p = await planOf(features, { mill: false, tools: [mill('3', flutes)] })
        await vbitOnly(p)
        await p.generate()
        return { p, errors: p.findings().filter((w) => w.severity === 'error') }
      }
      const long = await make('8')
      expect(long.errors).toEqual([])
      const c = await checked(long.p, around(length, across, r, 1), width)
      expect(c).toMatchObject({ rapidsInMaterial: 0, sharp: 0 })
      expect(c.deepest).toBeLessThan(0.05)
      expect((await make(short)).errors.map((w) => w.code)).toEqual(['plan.check'])
    },
    60_000,
  )

  it('after an end mill that does not reach the stretch: clear there too', async () => {
    const features = [...besideWalls(0.8), chamfer('pocket2', 5.7)]
    const p = await planOf(features, { mill: false, tools: [mill('6', ends['6'])] })
    const r = await checked(p, around(50, 30, 3, 1), 5.7)
    expect(r.rings.passes).toBeGreaterThan(0)
    // 0.27 mm before
    expect(r.rings.body).toBeLessThan(0.05)
    expect(r.rapidsInMaterial).toBe(0)
  }, 60_000)

  it('cut again wider: clear beside the bevel a run cut before', async () => {
    const { p, before } = await widened(besideWalls(0.8), ['pocket2', {}], ['2', '4.4'], '4', {
      flutes: ends['4'],
    })
    const stock = sweptStock(cuts(before), { size: SIZE, cell: CELL })
    const { text } = (await p.exported()).unwrap()
    const bevel = cuts(text).find((s) => s.tool.type === 'chamferMill')!
    const { rings } = bodyIn(stock, bevel, CELL, around(50, 30, 3, 1))
    expect(rings.passes).toBeGreaterThan(0)
    // 0.65 mm before
    expect(rings.body).toBeLessThan(0.05)
  }, 60_000)

  it('sides alone: a ramp that only grazes metal at its rim changes nothing', async () => {
    const outline: Feature = [
      'profile',
      {
        side: 'outside',
        slotWidth: '6.3',
        shape: rect([50, 30], '80', '40', { cornerRadius: '8' }),
        on: 'stock.top',
      },
    ]
    const p = await planOf([outline, chamfer('profile1', 3.4, { sides: [0, 1] })], {
      mill: false,
      tools: [mill('4', ends['4'])],
    })
    await vbitOnly(p)
    await p.generate()
    const said = p.findings().find((w) => w.code === 'plan.chamferPartly')!.params as {
      sharp: number
    }
    expect(said.sharp).toBeLessThan(8)
  })
})

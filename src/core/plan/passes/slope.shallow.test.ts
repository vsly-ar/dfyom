// @module-tag heavy
// Shallow slopes: a slope whose whole fall is less than a stepdown or two is cleared in levels all
// the same, so the slope finish does not do the roughing (SL7); a sloped pocket that starts at its
// surface is finished up to its top edge (SL6).
// One file of the slope*.test.ts family; the plan, the height field and the tools: slope.fixture.ts.
// Spec: docs/modes/sloped-floor.md#shallow-slopes-sl7, #a-top-edge-without-a-wall-sl6
import { describe, expect, it } from 'vitest'
import { ball, Field, sloped } from './slope.fixture'

const tan = (deg: number) => Math.tan((deg * Math.PI) / 180)

type Pocket = Parameters<typeof sloped>[0][number]

/** The clearing and the slope finish of one pocket, swept in turn. */
async function swept(pocket: Pocket, truth: boolean, cell = 0.2, tool = '6') {
  const p = await sloped([pocket], [ball(tool)])
  const [clear, finish] = p.chain(truth)
  expect(finish!.id).toMatch(/_slope$/)
  const f = new Field(cell, [80, 50])
  expect(f.sweep(clear!.tp, clear!.cutter)).toBeLessThanOrEqual(1e-6)
  const cleared = f.z.slice()
  expect(f.sweep(finish!.tp, finish!.cutter)).toBeLessThanOrEqual(1e-6)
  return { f, cleared }
}

describe('a slope that falls less than a stepdown (SL7)', () => {
  it.each([false, true])('is cleared in levels, not by the ball (truth %s)', async (truth) => {
    // 2° over 40 mm: 1.4 mm in all, less than the stepdown
    const { f, cleared } = await swept(
      { center: ['40', '25'], length: '60', width: '40', depth: '0.5', angle: '2°' },
      truth,
    )
    // what the clearing leaves over the slope, off the walls
    let left = 0
    for (let j = 45; j < 205; j++)
      for (let i = 75; i < 325; i++)
        left = Math.max(left, cleared[j * f.n[0] + i]! + 0.5 + tan(2) * ((j + 0.5) * 0.2 - 5))
    // a quarter of the fall, the leave and the strip the tool does not fit in
    expect(left).toBeLessThan(0.9)
    for (const v of [10, 20, 30, 40])
      expect(Math.abs(f.at(40.1, v + 0.1) - (-0.5 - tan(2) * (v + 0.1 - 5)))).toBeLessThan(0.05)
  })

  it('keeps the levels of a steeper slope, whose finer steps the tool would not fit in', async () => {
    const p = await sloped([
      { center: ['40', '25'], length: '60', width: '30', depth: '1', angle: '20°' },
    ])
    const inputs = (p.chain(true)[0]!.request as { inputs: readonly unknown[] }).inputs
    // 10.9 mm of fall at the stepdown of the tool
    expect(inputs.length).toBeGreaterThan(3)
  })
})

describe('a sloped pocket that starts at its surface (SL6)', () => {
  it.each([
    ['12°', false],
    ['25°', false],
    ['25°', true],
  ] as const)('is finished up to its top edge (%s, truth %s)', async (angle, truth) => {
    const a = parseFloat(angle)
    const { f } = await swept(
      { center: ['40', '20'], length: '50', width: '24', depth: '0', angle },
      truth,
      0.1,
    )
    let high = -Infinity
    let low = Infinity
    for (let v = 8.35; v < 26; v += 0.1)
      for (const u of [30.05, 40.05, 50.05]) {
        const over = f.at(u, v) + tan(a) * (v - 8)
        high = Math.max(high, over)
        low = Math.min(low, over)
      }
    expect(high).toBeLessThan(0.08)
    expect(low).toBeGreaterThan(-0.05)
    // nothing of the surface around it is cut
    let around = 0
    for (let u = 5.05; u < 75; u += 0.1)
      for (const v of [2.05, 5.05, 7.85, 32.15, 35.05]) around = Math.min(around, f.at(u, v))
    for (let v = 2.05; v < 48; v += 0.1)
      for (const u of [14.85, 65.15]) around = Math.min(around, f.at(u, v))
    expect(around).toBeGreaterThan(-1e-3)
  })

  it('on a steep slope too: no strip, nothing cut past the edge (65°)', async () => {
    const { f } = await swept(
      { center: ['40', '12'], length: '50', width: '8', depth: '0', angle: '65°' },
      true,
      0.1,
      '4',
    )
    // normal to the slope, which falls 2.1 mm per mm from v = 8
    let high = -Infinity
    let low = Infinity
    for (let v = 8.05; v < 11; v += 0.1)
      for (const u of [30.05, 40.05, 50.05]) {
        const over = (f.at(u, v) + tan(65) * (v - 8)) * Math.cos((65 * Math.PI) / 180)
        high = Math.max(high, over)
        low = Math.min(low, over)
      }
    expect(high).toBeLessThan(0.08)
    expect(low).toBeGreaterThan(-0.01)
    let around = 0
    for (let u = 5.05; u < 75; u += 0.1)
      for (const v of [5.05, 7.05, 7.95, 16.05]) around = Math.min(around, f.at(u, v))
    expect(around).toBeGreaterThan(-1e-3)
  })

  it('stays off a wall that stands at its top edge', async () => {
    // on the floor of a pocket 3 deep whose wall stands along the slope's top edge
    const p = await sloped(
      [{ center: ['40', '25'], length: '60', width: '40', depth: '3' }],
      [ball('6')],
      async (s) => {
        await s.run('design.plane.set', { partId: s.partId, hinge: 'vMin', angle: '15°' })
        await s.run('design.pocket.add', {
          partId: s.partId,
          on: 'pocket1.floor',
          shape: {
            kind: 'rectangle',
            center: ['40', '17'],
            length: '40',
            width: '24',
            cornerRadius: '4',
          },
          depth: '0',
          slope: 'plane1',
        })
      },
    )
    const f = new Field(0.2, [80, 50])
    for (const c of p.chain(true)) f.sweep(c.tp, c.cutter)
    for (let u = 22.1; u < 58; u += 0.2) expect(f.at(u, 4.7)).toBeGreaterThan(-1e-3)
  })
})

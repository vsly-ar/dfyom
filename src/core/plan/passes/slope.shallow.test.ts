// @module-tag heavy
// Shallow slopes: a slope whose whole fall is less than a stepdown or two is cleared in levels all
// the same, so the slope finish does not do the roughing (SL7).
// One file of the slope*.test.ts family; the plan, the height field and the tools: slope.fixture.ts.
// Spec: docs/modes/sloped-floor.md#shallow-slopes-sl7
import { describe, expect, it } from 'vitest'
import { ball, Field, sloped } from './slope.fixture'

const tan = (deg: number) => Math.tan((deg * Math.PI) / 180)

type Pocket = Parameters<typeof sloped>[0][number]

/** The clearing and the slope finish of one pocket, swept in turn. */
async function swept(pocket: Pocket, truth: boolean, cell = 0.2) {
  const p = await sloped([pocket], [ball('6')])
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

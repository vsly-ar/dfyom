// What cuts take out of a reference mesh, on a plain box with volumes known by hand.
// Doc: docs/modes/import.md#cuts-into-the-model
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { noSteps, signalSteps } from '../workers/steps'
import { testKernel } from './reference-compare.testing'
import { overcutsOf, type CutPrism } from './reference-overcut'
import { boxSoup } from './stl.testing'

/** 20 × 10 × 5 mm with its top at z = 0, as the face frame has it. */
const BOX = Float32Array.from(boxSoup(20, 10, 5))
const DOWN = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -5, 1]

const square = (x: number, y: number, size: number) =>
  [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
  ] as const
const prism = (x: number, y: number, size: number, a: number, b: number): CutPrism => ({
  rings: [square(x, y, size)],
  a,
  b,
})

const check = async (positions: Float32Array, cuts: readonly (readonly CutPrism[])[]) =>
  overcutsOf(await testKernel(), positions, DOWN, cuts, noSteps)

describe('overcutsOf', () => {
  it('the volume of the body in each cut, and where', async () => {
    const r = expectOk(
      await check(BOX, [
        [prism(18, 2, 4, 0, 1)], // half beside the body
        [prism(30, 0, 4, 0, 5)], // beside it
        [prism(0, 0, 2, 0, 1), prism(0, 0, 1, 1, 3)], // stepped
        [], // nothing to compare
      ]),
    )
    expect(r).toMatchObject({ kind: 'solid' })
    const cuts = r.kind === 'solid' ? r.cuts : []
    expect(cuts.map((c) => c && Math.round(c.volume * 1000) / 1000)).toEqual([8, null, 6, null])
    expect(cuts[0]!.bounds).toEqual([
      [18, 2],
      [20, 6],
    ])
  })

  it('a ring leaves what stands inside it', async () => {
    const inner = [...square(4, 4, 2)].reverse()
    const ring: CutPrism = { rings: [square(3, 3, 4), inner], a: 0, b: 1 }
    const r = expectOk(await check(BOX, [[ring]]))
    expect(r.kind === 'solid' && r.cuts[0]!.volume).toBeCloseTo(12, 3)
  })

  it('an inside-out mesh counts the same, an open one is said to be open', async () => {
    const out = BOX.slice()
    for (let t = 0; t < out.length; t += 9)
      for (let k = 0; k < 3; k++)
        [out[t + 3 + k], out[t + 6 + k]] = [out[t + 6 + k]!, out[t + 3 + k]!]
    const cut = [[prism(1, 1, 2, 0, 1)]]
    const r = expectOk(await check(out, cut))
    expect(r.kind === 'solid' && r.cuts[0]!.volume).toBeCloseTo(4, 3)
    expect(expectOk(await check(BOX.slice(9), cut))).toEqual({ kind: 'open' })
  })

  it('stops between two cuts', async () => {
    const stop = new AbortController()
    stop.abort()
    const cuts = [[prism(1, 1, 2, 0, 1)]]
    const r = overcutsOf(await testKernel(), BOX, DOWN, cuts, signalSteps(stop.signal))
    expectErrCode(r, 'op.aborted')
  })
})

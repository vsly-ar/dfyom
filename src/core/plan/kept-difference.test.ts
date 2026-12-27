// What a cut leaves of a face, kept between readings (DF1512): the port's own answer always, for
// regions apart, touching, nested and broken; computed once, by content.
import { describe, expect, it } from 'vitest'
import type { Loop, Region } from '../geometry/2d/model'
import { rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { differencesComputed, keptDifference } from './kept-difference'

const port = nodeRegion2d()
const less = keptDifference(port)
const region = (...outers: Loop[]): Region => ({
  pieces: outers.map((outer) => ({ outer, holes: [] })),
})
const copy = <T>(x: T): T => structuredClone(x)

describe('keptDifference', () => {
  it('answers as the port, chained over a face, now and again', () => {
    let seed = 7
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
    const cuts = Array.from({ length: 60 }, () =>
      region(rect(random() * 220 - 10, random() * 120 - 10, 5 + random() * 30, 5 + random() * 30)),
    )
    for (const again of [false, true]) {
      const before = differencesComputed()
      let [kept, fresh] = [region(rect(0, 0, 200, 100)), region(rect(0, 0, 200, 100))]
      for (const c of cuts) {
        kept = less(kept, copy(c)).unwrap()
        fresh = port.difference(fresh, c).unwrap()
        expect(kept).toEqual(fresh)
      }
      expect(differencesComputed() - before > 0).toBe(!again)
    }
  })

  it('two regions apart need no boolean, and give another object', () => {
    const [a, b] = [region(rect(0, 0, 10, 10)), region(rect(20, 0, 10, 10))]
    const before = differencesComputed()
    const left = less(a, b).unwrap()
    expect(left).toEqual(port.difference(a, b).unwrap())
    expect(left).not.toBe(a)
    expect(differencesComputed()).toBe(before)
    // touching: the port is asked
    const touching = region(rect(10, 0, 10, 10))
    expect(less(a, touching).unwrap()).toEqual(port.difference(a, touching).unwrap())
    expect(differencesComputed()).toBe(before + 1)
  })

  it('one apart and one across the face', () => {
    const a = region(rect(0, 0, 10, 10), rect(40, 0, 10, 10))
    const b = region(rect(20, 0, 5, 5), rect(45, 0, 20, 5))
    expect(less(a, b).unwrap()).toEqual(port.difference(a, b).unwrap())
  })

  it('a broken region is refused, however far away', () => {
    const open = rect(100, 0, 10, 10)
    const broken = region({ elements: open.elements.slice(0, 3) })
    const face = region(rect(0, 0, 10, 10))
    expect(port.difference(face, broken).isErr()).toBe(true)
    for (let k = 0; k < 2; k++) expect(less(face, copy(broken)).isErr()).toBe(true)
  })
})

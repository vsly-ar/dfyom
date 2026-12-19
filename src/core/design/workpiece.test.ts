// The workpiece view (part frame PF1): face shifts on all six faces, no frame → the same object.
// Spec: docs/plans/proposal-stock-and-part.md#implementation-pf1
import { beforeAll, describe, expect, it } from 'vitest'
import { DIRECTION, type Direction } from '../geometry/face'
import type { Stock } from '../library/stock'
import type { Rational } from '../quantity/rational'
import { designSetup } from './design.fixture'
import { loadPart } from './load'
import type { Part, PartFrame } from './operation'
import { faceShift, frameBox, isWholeStock, partBoxStock, workpiecePart } from './workpiece'

let stock: Stock
const frames = new Map<string, PartFrame>()

/** The 100 × 60 × 20 test block and the frames the tests read, loaded through the commands. */
beforeAll(async () => {
  const s = await designSetup()
  for (const [key, frame] of [
    ['60x40@10,5', { size: ['60', '40'], at: ['10', '5'] }],
    ['60x40', { size: ['60', '40'], at: null }],
    ['100x60@0,0', { size: ['100', '60'], at: ['0', '0'] }],
  ] as const) {
    await s.run('design.part.update', { partId: s.partId, frame })
    const l = loadPart(s.d.doc, s.partId, 'test').unwrap()
    stock = l.stock
    frames.set(key, l.part.frame!)
  }
})

const frame = (key: string) => frames.get(key)!

const n = (r: readonly Rational[]) => r.map((x) => x.toNumber())

describe('workpiece view', () => {
  it('the frame box: at, or centred; the whole stock without a frame', () => {
    expect(n(Object.values(frameBox(frame('60x40@10,5'), stock)))).toEqual([10, 5, 60, 40])
    expect(n(Object.values(frameBox(frame('60x40'), stock)))).toEqual([20, 10, 60, 40])
    const whole = frameBox(undefined, stock)
    expect(isWholeStock(whole, stock)).toBe(true)
    expect(isWholeStock(frameBox(frame('100x60@0,0'), stock), stock)).toBe(true)
  })

  it('face shifts: the frame face corner minus the stock face corner, per face', () => {
    const box = frameBox(frame('60x40@10,5'), stock)
    // L − x − length = 30, W − y − width = 15
    const expected: Record<Direction, [number, number]> = {
      '+z': [10, 5],
      '-z': [10, 15],
      '-y': [10, 0],
      '+x': [5, 0],
      '+y': [30, 0],
      '-x': [15, 0],
    }
    for (const d of Object.keys(DIRECTION) as Direction[])
      expect([d, ...n(faceShift(d, box, stock))]).toEqual([d, ...expected[d]])
  })

  it('no frame: the part itself; a frame: positions moved, the frame gone', () => {
    const part = { id: 'part1', name: 'P', stock: 's', operations: [] } as unknown as Part
    expect(workpiecePart(part, stock)).toBe(part)
    const framed = { ...part, frame: frame('60x40@10,5') } as Part
    const view = workpiecePart(framed, stock)
    expect(view.frame).toBeUndefined()
    expect(workpiecePart(framed, stock)).toBe(view)
  })

  it('the part box: the frame size, the stock thickness', () => {
    const b = partBoxStock(stock, frame('60x40@10,5'))
    expect([b.length.canonical, b.width.canonical, b.thickness.canonical]).toEqual([60, 40, 20])
    expect(partBoxStock(stock, undefined)).toBe(stock)
  })
})

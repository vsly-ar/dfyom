// Stock and part PF2: Design's overlays of a framed part line up with the workpiece (stored
// positions are in the part frame, the mesh in stock coordinates); what stays on the stock (stock
// edges, a whole-face or band facing) stays there; the navigator's sizes; the dialog's new-part
// size (PFQ4); the drag's `design.part.update { frame }`.
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf2
import { describe, expect, it } from 'vitest'
import { designSetup } from '../../../../core/design/design.fixture'
import { SurfaceTable } from '../../../../core/design/surfaces'
import { workpiecePart } from '../../../../core/design/workpiece'
import { nodeRegion2d } from '../../../../core/geometry/2d/testing/node-wasm'
import { designPart } from './model'
import {
  anchorPoint,
  frameAxes,
  markerPoint,
  operationOutline,
  stockCornerLines,
  stockSideLines,
  surfaceFace,
} from './outline'
import { bareLength, frameArg, frameRect, frameSizeText, newPartSize } from './part-frame'
import { stockReadout } from './PartSetupDialogs'

const region2d = nodeRegion2d()

/** A 100 × 60 × 20 part with a pocket, a front-face drilling, a whole facing and a band facing. */
async function framed(frame?: object) {
  const s = await designSetup({ services: { region2d } })
  const add = (name: string, args: object) => s.run(name, { partId: s.partId, ...args })
  await add('design.facing.add', { depth: '0.5' })
  await add('design.facing.add', { depth: '0.5', region: { band: { edge: 'front', width: '8' } } })
  await add('design.pocket.add', {
    shape: { kind: 'rectangle', center: ['30', '20'], length: '40', width: '20' },
    depth: '4',
  })
  await add('design.drilling.add', {
    on: 'stock.side[0]',
    center: ['25', '-10'],
    diameter: '5',
    bottom: 'flat',
    depth: '6',
  })
  if (frame !== undefined) await s.run('design.part.update', { partId: s.partId, frame })
  return s
}

const round = (loops: readonly (readonly (readonly number[])[])[]) =>
  loops.map((l) => l.map((p) => p.map((v) => Math.round(v * 1e6) / 1e6 + 0)))

describe('overlays of a framed part (PF2)', () => {
  it('draw every stored position where the workpiece cuts it, on every face', async () => {
    const s = await framed({ size: ['70', '40'], at: ['12', '9'] })
    const part = designPart(s.d.doc)!
    const loaded = part.loaded!
    // the reference: the workpiece (stock coordinates) drawn with a plain stock table
    const wp = workpiecePart(loaded.part, loaded.stock)
    const plain = SurfaceTable.build(wp.operations, loaded.stock, wp.shapes, wp.planes)
    for (const [i, op] of loaded.part.operations.entries()) {
      const ref = wp.operations[i]!
      // PF3: the whole facing faces the frame (the workpiece's is a region facing): below
      if (i === 0) continue
      const ctx = { port: region2d, shapes: loaded.part.shapes }
      expect(round(operationOutline(op, loaded.stock, part.table!, ctx))).toEqual(
        round(operationOutline(ref, loaded.stock, plain, ctx)),
      )
      expect(markerPoint(op, loaded.stock, part.table!)).toEqual(
        markerPoint(ref, loaded.stock, plain),
      )
      expect(anchorPoint(op, loaded.stock, part.table!)?.at).toEqual(
        anchorPoint(ref, loaded.stock, plain)?.at,
      )
    }
    // the pocket's top loop: its stored box [10, 50] × [10, 30] moved by the frame's corner
    const pocket = loaded.part.operations.find((o) => o.kind === 'pocket')!
    const top = operationOutline(pocket, loaded.stock, part.table!)[0]!
    expect(Math.min(...top.map((p) => p[0]))).toBeCloseTo(22)
    expect(Math.min(...top.map((p) => p[1]))).toBeCloseTo(19)
    // the front-face drilling moved along X only (the front face's u), still on the stock's face
    const drill = loaded.part.operations.find((o) => o.kind === 'drilling')!
    const mouth = operationOutline(drill, loaded.stock, part.table!)[0]!
    expect(mouth.every((p) => Math.abs(p[1]) < 1e-9)).toBe(true)
    const cx = (Math.min(...mouth.map((p) => p[0])) + Math.max(...mouth.map((p) => p[0]))) / 2
    expect(cx).toBeCloseTo(37)
  })

  it('keeps what is the stock on the stock: band facings, stock edges; faces the frame', async () => {
    const s = await framed({ size: ['70', '40'], at: ['12', '9'] })
    const part = designPart(s.d.doc)!
    const loaded = part.loaded!
    const [whole, band] = loaded.part.operations
    // PF3: the whole-face facing of the top faces the part frame, x 12…82, y 9…49
    const wholeLoop = operationOutline(whole!, loaded.stock, part.table!)[0]!
    expect(Math.min(...wholeLoop.map((p) => p[0]))).toBeCloseTo(12)
    expect(Math.max(...wholeLoop.map((p) => p[0]))).toBeCloseTo(82)
    expect(Math.min(...wholeLoop.map((p) => p[1]))).toBeCloseTo(9)
    expect(Math.max(...wholeLoop.map((p) => p[1]))).toBeCloseTo(49)
    // the band's inner side: 8 mm in from the stock's front edge, not the frame's
    const bandLoop = operationOutline(band!, loaded.stock, part.table!)[0]!
    expect(bandLoop.every((p) => Math.abs(p[1] - 8) < 1e-9)).toBe(true)
    // the stock's sides and corners for Pick edges: the block's own
    const sides = stockSideLines('stock.top', loaded.stock, part.table!)
    expect(sides[0]![0]![0]).toBeCloseTo(0, 1)
    expect(sides[1]![0]![0]).toBeCloseTo(100, 1)
    expect(stockCornerLines(loaded.stock, part.table!)[2]![0]![0]).toBeCloseTo(100, 1)
    // the face axes start at part zero, the frame's corner (the pocket is on the facing's floor);
    // the face knows the part's size
    expect(frameAxes(loaded.part.operations[2]!, loaded.stock, part.table!).origin).toEqual([
      12, 9, -0.5,
    ])
    const top = surfaceFace('stock.top', loaded.stock, part.table!)
    expect(top.part).toEqual({ length: 70, width: 40 })
    expect(top.stockAt).toEqual([-12, -9])
    const front = surfaceFace('stock.side[0]', loaded.stock, part.table!)
    expect(front.part).toEqual({ length: 70, width: 20 })
  })

  it('changes nothing without a frame (the same frames, no part size)', async () => {
    const s = await framed()
    const part = designPart(s.d.doc)!
    const top = surfaceFace('stock.top', part.loaded!.stock, part.table!)
    expect(top.frame).toBe(top.stockFrame)
    expect(top.stockAt).toEqual([0, 0])
    expect(top.part).toEqual({ length: 100, width: 60 })
    expect(frameRect(part.loaded!.part.frame, part.loaded!.stock)).toBeUndefined()
    expect(stockReadout(part)).toBe('Stock: 100 × 60 × 20 · 6061-T6')
  })

  it('names the part in the navigator line; a centred frame follows the stock', async () => {
    const s = await framed({ size: ['80', '50'] })
    const part = designPart(s.d.doc)!
    expect(stockReadout(part)).toBe('Stock: 100 × 60 × 20 · Part 80 × 50 · 6061-T6')
    expect(frameRect(part.loaded!.part.frame, part.loaded!.stock)).toEqual({
      x: 10,
      y: 5,
      length: 80,
      width: 50,
    })
  })
})

describe('the dialog and the drag (PF2)', () => {
  it('starts a new part 9 mm in from each side (UXD-10), the whole stock when too small', () => {
    expect(newPartSize(100, 60, 'mm')).toEqual([82, 42])
    expect(newPartSize(18, 60, 'mm')).toEqual([18, 60])
    const [l, w] = newPartSize(101.6, 50.8, 'inch')
    expect(bareLength(l, 'inch')).toBe('3.3')
    expect(bareLength(w, 'inch')).toBe('1.3')
  })

  it("sends a drag's frame in the project's units; centred without a corner; whole = none", () => {
    expect(
      frameArg({ x: 5, y: 7.25, length: 80, width: 40, centred: false }, 100, 60, 'mm'),
    ).toEqual({ size: ['80', '40'], at: ['5', '7.25'] })
    expect(frameArg({ x: 10, y: 10, length: 80, width: 40, centred: true }, 100, 60, 'mm')).toEqual(
      { size: ['80', '40'], at: null },
    )
    expect(frameArg({ x: 0, y: 0, length: 100, width: 60, centred: false }, 100, 60, 'mm')).toBe(
      null,
    )
    expect(frameSizeText({ x: 0, y: 0, length: 50.8, width: 25.4 }, 'inch')).toBe('2 × 1')
  })
})

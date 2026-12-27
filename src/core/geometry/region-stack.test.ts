// Stock model SM-7 (docs/architecture/stock-model.md#the-region-stack-sm-7): the region stack's
// layers and readers – the view (`stackRegion`) with stacked layers chaining, the claims with a
// truth's verdict, and the material bands read from it: equal to P1 without a truth, a band the
// truth adds, a band a refuted claim loses, the truth's layers only at the cut's band depths.
import { describe, expect, it } from 'vitest'
import { regionArea, type Region } from './2d/model'
import { rect } from './2d/testing/fixtures'
import { nodeRegion2d } from './2d/testing/node-wasm'
import type { OperationGeometry, StockGeometry } from './model'
import {
  stackClearedDepth,
  stackLayers,
  stackRegion,
  type RegionLayer,
  type RegionStackSource,
} from './region-stack'
import { materialBands, rectangle } from './through-depth'

const port = nodeRegion2d()
const STOCK: StockGeometry = { length: 100, width: 60, thickness: 20 }
const FACE = rectangle(100, 60)
const box = (x: number, y: number, l: number, w: number): Region => ({
  pieces: [{ outer: rect(x, y, l, w), holes: [] }],
})
const layer = (id: string, top: number, bottom: number, r: Region | 'face'): RegionLayer => ({
  id,
  top,
  bottom,
  region: r === 'face' ? 'face' : () => r,
})

const pocket = (
  id: string,
  center: [number, number],
  length: number,
  width: number,
  depth: number,
  onZ = 0,
): OperationGeometry => ({
  kind: 'pocket',
  id,
  onZ,
  shape: { center, contour: { kind: 'rectangle', length, width, cornerRadius: 0 } },
  depth,
  floorRadius: 0,
})
const inOrder = (ops: OperationGeometry[]) => (a: OperationGeometry, b: OperationGeometry) =>
  ops.indexOf(a) < ops.indexOf(b)

describe('region stack: the depth cleared over a target (DF1512)', () => {
  const target = box(40, 20, 20, 10)
  const asked = (layers: RegionLayer[]) => {
    let booleans = 0
    const counting = {
      ...port,
      difference: (a: Region, b: Region) => (booleans++, port.difference(a, b)),
    }
    return { depth: stackClearedDepth(layers, () => target, counting), booleans }
  }

  it('cuts that surely leave some of it need no boolean', () => {
    const apart = Array.from({ length: 40 }, (_, k) => layer(`c${k}`, 0, 5, box(k * 0.5, 0, 19, 9)))
    expect(asked(apart)).toEqual({ depth: 0, booleans: 0 })
    // half of it covered
    expect(asked([layer('half', 0, 5, box(30, 10, 20, 30))])).toEqual({ depth: 0, booleans: 0 })
  })

  it('a cover is still found, a sliver less counts as covered, more does not', () => {
    expect(asked([layer('whole', 0, 5, box(40, 20, 20, 10))])).toEqual({ depth: 5, booleans: 1 })
    expect(asked([layer('sliver', 0, 5, box(40, 20, 19.99995, 10))]).depth).toBe(5)
    expect(asked([layer('less', 0, 5, box(40, 20, 19.999, 10))]).depth).toBe(0)
    // its box covers the target, it does not
    const l: Region = {
      pieces: [
        { outer: rect(30, 10, 40, 11), holes: [] },
        { outer: rect(30, 21, 11, 20), holes: [] },
      ],
    }
    expect(asked([layer('corner', 0, 5, l)])).toEqual({ depth: 0, booleans: 1 })
  })
})

describe('region stack: the view', () => {
  it('a band’s region: layers reaching it, each where the material above its top is cleared', () => {
    const a = layer('a', 0, 3, box(10, 10, 40, 30))
    // stacked on a's floor, partly outside it: counts only over a
    const b = layer('b', 3, 6, box(30, 20, 40, 10))
    const at = (d: number) => regionArea(stackRegion(port, [a, b], d, FACE)!)
    expect(at(2)).toBeCloseTo(1200, 6)
    expect(at(3)).toBeCloseTo(1200, 6)
    expect(at(5)).toBeCloseTo(20 * 10, 6)
    expect(at(6.5)).toBe(0)
    // a facing first: b counts in full
    const f = layer('f', 0, 3, 'face')
    expect(regionArea(stackRegion(port, [f, b], 5, FACE)!)).toBeCloseTo(400, 6)
  })

  it('refuted claims leave, the truth’s layers join', () => {
    const a = layer('a', 0, 3, box(10, 10, 40, 30))
    const t = { ...layer('#truth@3', 0, 3, box(0, 0, 20, 20)), source: 'truth' as const }
    expect(stackLayers([a], undefined)).toEqual([a])
    const got = stackLayers([a], { layers: [t], refuted: new Set(['a']) })
    expect(got.map((l) => l.id)).toEqual(['#truth@3'])
    const target = () => box(2, 2, 10, 10)
    expect(stackClearedDepth(got, target, port)).toBe(3)
    expect(stackClearedDepth([a], target, port)).toBe(0)
  })
})

describe('material bands from the region stack', () => {
  const first = pocket('pocket1', [40, 30], 40, 30, 5)
  const second = pocket('pocket2', [40, 30], 20, 10, 8)
  const ops = [first, second]
  const bands = (stack?: RegionStackSource) =>
    materialBands(ops, STOCK, port, inOrder(ops), undefined, undefined, stack)

  it('without a truth the stack is the claims: P1 byte for byte', () => {
    const p1 = bands()
    expect(p1.get('pocket2')).toEqual({ top: -5 })
    expect(bands(() => undefined)).toEqual(p1)
    expect(bands(() => ({ layers: [], refuted: new Set() }))).toEqual(p1)
  })

  it('a refuted claim gives no band; the truth’s layer gives one back where it confirms', () => {
    const asked: number[][] = []
    const refute: RegionStackSource = (op, claims, depths) => {
      asked.push([...depths])
      return op.id === 'pocket2'
        ? { layers: [], refuted: new Set(claims.map((c) => c.id)) }
        : undefined
    }
    expect(bands(refute).get('pocket2')).toBeUndefined()
    // asked at the cut's start, floor and the claims' bottoms only (no band edge of its own)
    expect(asked).toContainEqual([5, 8])
    const truth: RegionStackSource = (op) =>
      op.id === 'pocket2'
        ? {
            layers: [{ ...layer('#truth@5', 0, 4, box(25, 20, 30, 20)), source: 'truth' }],
            refuted: new Set(['pocket1']),
          }
        : undefined
    expect(bands(truth).get('pocket2')).toEqual({ top: -4 })
  })

  it('a truth layer from a run counts as an as-cut removal (DF246’s air down)', () => {
    const ops2 = [second]
    const runTruth: RegionStackSource = () => ({
      layers: [{ ...layer('#truth#asCut@5', 0, 5, box(25, 20, 30, 20)), asCut: true }],
      refuted: new Set(),
    })
    const got = materialBands(ops2, STOCK, port, inOrder(ops2), undefined, undefined, runTruth)
    expect(got.get('pocket2')).toEqual({ top: -5, airDown: true })
  })
})

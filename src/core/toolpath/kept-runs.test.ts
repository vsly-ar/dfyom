// DF280 slice 3: a finishing ring's runs where its tool reaches material (`keptRuns`): cut short to
// the material (entry and exit one sample into the air), short gaps of air between runs bridged.
// Doc: docs/modes/sloped-floor.md#implementation-notes-df280-slice-3
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { rect } from '../geometry/2d/testing/fixtures'
import type { Vec2 } from '../geometry/model'
import { segLength, segPoint, type Seg } from './path'
import { keptRuns } from './region-pocket'

const port = nodeRegion2d()
const line = (from: Vec2, to: Vec2): { seg: Seg } => ({ seg: { kind: 'line', from, to } })
/** A 40 × 40 square ring, counter-clockwise from the origin. */
const ring = [
  line([0, 0], [40, 0]),
  line([40, 0], [40, 40]),
  line([40, 40], [0, 40]),
  line([0, 40], [0, 0]),
]
const keep = (x: number, y: number, w: number, h: number) =>
  port.normalise([rect(x, y, w, h)]).unwrap()
const length = (run: readonly { seg: Seg }[]) => run.reduce((t, p) => t + segLength(p.seg), 0)

describe('keptRuns (DF280 slice 3)', () => {
  it('a run cut short to the material, from a sample before it to one after it', () => {
    const runs = keptRuns(port, keep(9.75, -1, 5.5, 2), ring)
    expect(runs).toHaveLength(1)
    const [run] = runs
    expect(run!.whole).toBeUndefined()
    expect(run!.pieces).toHaveLength(1)
    const p = run!.pieces[0]!.seg
    // the material from u 10 to 15: the run from 9.5 to 15.5 (0.5 mm samples)
    expect(segPoint(p, 0)[0]).toBeCloseTo(9.5, 6)
    expect(segPoint(p, 1)[0]).toBeCloseTo(15.5, 6)
  })

  it('neighbouring pieces make one run; a gap joins up to the bridge, a longer one splits', () => {
    // material on the bottom side's end and on the right side's start: the corner between
    const k = port.union(keep(29.75, -1, 5.5, 2), keep(39, 5.75, 2, 4.5)).unwrap()
    const apart = keptRuns(port, k, ring)
    // the bottom piece and the right piece hold material: one run over the corner already
    expect(apart).toHaveLength(1)
    // from 29.5 on the bottom side to 10.5 up the right one
    expect(length(apart[0]!.pieces)).toBeCloseTo(21, 6)
    // material on the bottom and the top sides only: the right side is a 40 mm gap
    const two = port.union(keep(29.75, -1, 5.5, 2), keep(29.75, 39, 5.5, 2)).unwrap()
    expect(keptRuns(port, two, ring)).toHaveLength(2)
    // bridged when the gap is no longer than allowed: then each remaining gap (the left side,
    // 40 mm) is short too, the ring is cut whole
    const bridged = keptRuns(port, two, ring, 40)
    expect(bridged).toHaveLength(1)
    expect(bridged[0]!.whole).toBe(true)
  })

  it('no material: no run; all of it: the whole ring', () => {
    expect(keptRuns(port, keep(100, 100, 1, 1), ring)).toEqual([])
    const all = keptRuns(port, keep(-1, -1, 42, 42), ring)
    expect(all).toEqual([{ pieces: ring, whole: true }])
  })
})

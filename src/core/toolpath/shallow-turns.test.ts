/**
 * DF700: arcs at shallow turns keep the roughing feed (`unslowShallowTurns`, through
 * `MoveBuilder`): the cases of the rule, and on random outlines with small tangent breaks the
 * engagement measured by the independent oracle at every arc that is no longer slowed.
 * Doc: docs/architecture/feeds-speeds.md#shallow-turns-hardening-df700
 */
import { describe, expect, it } from 'vitest'
import type { Vec2 } from '../geometry/model'
import { chainBounds, type Loop } from '../geometry/2d/model'
import { bulgeLoop } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { CuttingParams, Move, PassKind } from './model'
import { MoveBuilder, segPoint, type Seg } from './path'
import { generateRegionPocket } from './region-pocket'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'
import { measureEngagement, rasterMaterial } from './testing/engagement'
import { steps } from './testing/oracles'
import { random } from './testing/region-fixtures'

type Arc = Extract<Move, { kind: 'arc' }>
const D = 6
const DEG = Math.PI / 180
const FULL = 3200
const slowFeed = (r: number) => (FULL * r) / (r + D / 2)

/** A path from the origin along +X: a number is a line of that length, a pair an arc `[r, deg]`. */
function path(...parts: readonly (number | readonly [number, number])[]): Seg[] {
  const out: Seg[] = []
  let at: Vec2 = [0, 0]
  let dir = 0
  for (const p of parts) {
    if (typeof p === 'number') {
      const to: Vec2 = [at[0] + p * Math.cos(dir), at[1] + p * Math.sin(dir)]
      out.push({ kind: 'line', from: at, to })
      at = to
      continue
    }
    const [radius, deg] = p
    const s: Seg = {
      kind: 'arc',
      center: [at[0] - radius * Math.sin(dir), at[1] + radius * Math.cos(dir)],
      radius,
      start: dir - Math.PI / 2,
      sweep: deg * DEG,
    }
    out.push(s)
    at = segPoint(s, 1)
    dir += deg * DEG
  }
  return out
}

/** The feeds of the arcs of radius < D, cut with the material outside them. */
function arcFeeds(segs: readonly Seg[], kind: PassKind = 'rough'): number[] {
  const b = new MoveBuilder({ diameter: D, floor: 100 })
  b.pass(kind)
  b.rapid([0, 0, 2], 'approach')
  b.line([0, 0, -1], 300, 'plunge')
  for (const seg of segs) b.seg({ seg, z0: -1, z1: -1 }, FULL, 'cut', false)
  return b
    .build()[0]!
    .moves.flatMap((m) =>
      m.kind === 'arc' && Math.hypot(m.to[0] - m.center[0], m.to[1] - m.center[1]) < D
        ? [m.feed]
        : [],
    )
}

describe('shallow turns (DF700)', () => {
  it('one joint of 0.8° keeps the feed, also between arcs of a large radius', () => {
    expect(arcFeeds(path(10, [1.5, 0.8], 10))).toEqual([FULL])
    expect(arcFeeds(path([600, 1], [1.5, 0.8], [600, 1]))).toEqual([FULL])
  })

  it('a 90° corner stays slow on every piece, whole or split into 100 arcs', () => {
    for (const n of [1, 100]) {
      const corner = Array.from({ length: n }, () => [1.5, 90 / n] as const)
      const feeds = arcFeeds(path(10, ...corner, 10))
      expect(feeds).toHaveLength(n)
      for (const f of feeds) expect(f).toBeCloseTo(slowFeed(1.5), 6)
    }
  })

  it('two joints of 1.5° add up within the tool diameter, not beyond it', () => {
    for (const f of arcFeeds(path(10, [1.5, 1.5], 5, [1.5, 1.5], 10)))
      expect(f).toBeCloseTo(slowFeed(1.5), 6)
    expect(arcFeeds(path(10, [1.5, 1.5], 7, [1.5, 1.5], 10))).toEqual([FULL, FULL])
  })

  it('a sharp joint beside the arc counts', () => {
    const [line, arc, after] = path(10, [1.5, 0.8], 2) as [Seg, Seg, Seg]
    const end = segPoint(after, 1)
    const turned: Seg = { kind: 'line', from: end, to: [end[0], end[1] + 10] }
    expect(arcFeeds([line, arc, after, turned])[0]).toBeCloseTo(slowFeed(1.5), 6)
  })

  it('stays slow where the path breaks off within the tool diameter, and on a finishing pass', () => {
    expect(arcFeeds(path(5, [1.5, 0.8], 10))[0]).toBeCloseTo(slowFeed(1.5), 6)
    expect(arcFeeds(path(10, [1.5, 0.8], 5))[0]).toBeCloseTo(slowFeed(1.5), 6)
    expect(arcFeeds(path(10, [1.5, 0.8], 10), 'finish')[0]).toBeCloseTo(slowFeed(1.5), 6)
  })
})

/** A rectangle whose sides are broken into pieces meeting at 0.1 to 1°, both ways. */
function brokenRect(seed: number): Loop {
  const rnd = random(seed * 7919 + 17)
  const w = 50 + 20 * rnd()
  const h = 40 + 15 * rnd()
  const corners: Vec2[] = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ]
  const verts: [number, number, number][] = []
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % 4]!
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    const t: Vec2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len]
    const n = 2 + Math.floor(2 * rnd())
    for (let k = 0; k < n; k++) {
      const s = (len * k) / n
      const off = k === 0 ? 0 : (rnd() - 0.5) * 0.25
      verts.push([a[0] + t[0] * s - t[1] * off, a[1] + t[1] * s + t[0] * off, 0])
    }
  })
  return bulgeLoop(verts)
}

describe('shallow turns on random outlines (DF700)', { tags: ['heavy'] }, () => {
  it('the engagement at an arc that is not slowed is at most 2° above that 1 mm before it', () => {
    const port = nodeRegion2d()
    const tool = endMill(D)
    const cut: CuttingParams = { ...cutting(tool), feedRate: FULL, plungeRate: 300 }
    const STEP = 1
    let kept = 0
    let slow = 0
    for (let seed = 0; seed < 8; seed++) {
      const region = port.normalise([brokenRect(seed)]).unwrap()
      const tp = generateRegionPocket(
        {
          planOperationId: 'op',
          tool,
          cutting: cut,
          heights: HEIGHTS,
          stock: { length: 100, width: 100, thickness: 20 },
          operation: { region, onZ: 0, depth: 2 },
          strategy: {
            entry: 'helix',
            helixDiameter: 4.8,
            rampAngle: 3,
            finishAllowance: 0.2,
            finishStepdown: 2,
            direction: 'climb',
          },
          maxFeedRate: RATES,
        },
        port,
      ).unwrap()
      const box = chainBounds(region.pieces[0]!.outer.elements)!
      const model = rasterMaterial({
        radius: D / 2,
        bounds: { min: box.min, max: box.max },
        cell: 0.02,
      })
      const { moves, samples } = measureEngagement(tp, model, { step: 0.1, angleStep: STEP })
      const list = steps(tp)
      moves.forEach((m, i) => {
        const move = list[m.step]!.move
        if (move.kind !== 'arc' || move.role !== 'cut' || tp.passes[m.pass]!.kind !== 'rough')
          return
        const r = Math.hypot(move.to[0] - move.center[0], move.to[1] - move.center[1])
        // the corner radius's arcs: the helix and larger arcs are not this rule's
        if (Math.abs(r - D / 4) > 0.01) return
        if ((move as Arc).feed < FULL) {
          slow++
          return
        }
        kept++
        // the engagement about 1 mm before the arc's first sample
        const first = samples.move.indexOf(i)
        let k = first
        let left = 1
        while (k > 0 && left > 0) {
          left -= Math.hypot(samples.x[k]! - samples.x[k - 1]!, samples.y[k]! - samples.y[k - 1]!)
          k--
        }
        expect(m.maxDeg, `seed ${seed}, arc ${i}`).toBeLessThanOrEqual(samples.deg[k]! + 2 + STEP)
      })
    }
    // both kinds occur: the breaks are cut at the feed, the corners are not
    expect(kept).toBeGreaterThan(50)
    expect(slow).toBeGreaterThan(50)
  })
})

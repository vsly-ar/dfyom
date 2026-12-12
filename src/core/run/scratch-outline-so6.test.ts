// Scratch outline SO6: Trace first and the surface map. The trace's jogs follow the scratch's own
// paths at the trace height (the start corner first, each corner in order, back to the start; a
// rounded part loop within the trace tolerance; Both linked at the trace height), refused without a
// path, below 2 mm and outside the travel. With the setup's stock map the outline's program follows
// it: every cut point at `top − depth + h(x, y) − h(X0 Y0)`, split into the map's segments, the
// safe height untouched; another quick cut kind and a map over the follow limit are refused, and
// `run.quickCut.check` takes the map (`surfaceMap`) and reports what it followed.
// Spec: docs/plans/proposal-scratch-outline.md#so6-implementation-notes
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { mapHeight, type HeightMap } from '../post/height-map'
import { OUTLINE_TRACE } from './outline-trace'
import { checkQuickCut } from './quick-cut-job'
import { quickCutProgram, type QuickCutTool } from './quick-cuts'
import {
  SCRATCH,
  scratchLoops,
  scratchOutlineSpec,
  scratchTraceMoves,
  simplifyPath,
  type PartProfile,
  type XY,
} from './scratch-outline'

const port = nodeRegion2d()
const flat6: QuickCutTool = { name: 'Flat 6', diameter: 6 }
const feeds = { spindleSpeed: 18000, feedRate: 800, plungeRate: 300 }
const stock = { length: 120, width: 80, zero: [0, 0] as const }

/** The stock loop of a 120 × 80 board with a 6 mm flat (centre 4 mm inside each edge). */
function stockOutline() {
  return expectOk(scratchLoops({ outline: 'stock', stock, tool: flat6, gap: 1, depth: 0.1 }, port))
}

// the machine: G54 at X−250 Y−180 Z−40 (MPos − WPos), the spindle above the zero corner
const wco = [-250, -180, -40] as const
const from = [-250, -180, -50] as const
const envelope = {
  travel: { x: [-300, 0], y: [-200, 0], z: [-80, 0] },
  pullOff: 1,
} as unknown as Parameters<typeof scratchTraceMoves>[1]['envelope']

/** Distance from `p` to the polyline `pts` (closed: back to its start). */
function toPath(p: XY, pts: readonly XY[], closed: boolean): number {
  const all = closed ? [...pts, pts[0]!] : pts
  let best = Infinity
  for (let i = 0; i + 1 < all.length; i++) {
    const [a, b] = [all[i]!, all[i + 1]!]
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const l2 = dx * dx + dy * dy
    const t =
      l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2))
    best = Math.min(best, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy))
  }
  return best
}

describe('Trace first: scratchTraceMoves', () => {
  it('goes to the start corner at the trace height, then around the stock loop and back', () => {
    const s = stockOutline()
    const loop = s.loops[0]!
    const steps = expectOk(
      scratchTraceMoves(s.loops, { from: [...from], wco: [...wco], height: 5, top: 0, envelope }),
    )
    const z = wco[2] + 5
    // up to the trace height first, then over the start corner (Go to's safe order)
    expect(steps[0]).toMatchObject({ axis: 'z', leg: 'approach', to: [from[0], from[1], z] })
    expect(steps[1]).toMatchObject({ axis: 'xy', leg: 'approach' })
    const work = (v: readonly number[]): XY => [v[0]! - wco[0], v[1]! - wco[1]]
    expect(work(steps[1]!.to)).toEqual(loop.points[0])
    const around = steps.filter((st) => st.leg === 'around')
    // each corner in the loop's order, back to the start
    expect(around.map((st) => work(st.to))).toEqual([...loop.points.slice(1), loop.points[0]])
    expect(loop.points).toEqual([
      [4, 4],
      [116, 4],
      [116, 76],
      [4, 76],
    ])
    expect(steps.every((st) => Math.abs(st.to[2] - z) < 1e-9)).toBe(true)
  })

  it('counts the height above the stock top of the zero and stops at the machine top', () => {
    const s = stockOutline()
    // Z0 on the spoilboard 12 mm under the top (zeroLevel −12): the trace 5 mm above the top
    const low = expectOk(
      scratchTraceMoves(s.loops, {
        from: [...from],
        wco: [...wco],
        zeroLevel: -12,
        height: 5,
        top: 0,
        envelope,
      }),
    )
    expect(low.at(-1)!.to[2]).toBeCloseTo(wco[2] + 12 + 5, 9)
    const capped = expectOk(
      scratchTraceMoves(s.loops, { from: [...from], wco: [...wco], height: 60, top: -10 }),
    )
    expect(capped.at(-1)!.to[2]).toBe(-10)
  })

  it('follows a rounded part loop within the tolerance with fewer jogs, linked after the stock', () => {
    // a 60 × 40 part 30/20 in: its loop offset outward with round corners
    const profiles: PartProfile[] = [
      {
        operationId: 'p',
        label: 'Profile 1',
        cut: false,
        points: [
          [30, 20],
          [90, 20],
          [90, 60],
          [30, 60],
        ],
      },
    ]
    const s = expectOk(
      scratchLoops({ outline: 'both', stock, profiles, tool: flat6, gap: 1, depth: 0.1 }, port),
    )
    expect(s.loops).toHaveLength(2)
    const part = s.loops[1]!
    const steps = expectOk(
      scratchTraceMoves(s.loops, { from: [...from], wco: [...wco], height: 5, top: 0, envelope }),
    )
    const links = steps.filter((st) => st.leg === 'link')
    expect(links).toHaveLength(1)
    const work = (v: readonly number[]): XY => [v[0]! - wco[0], v[1]! - wco[1]]
    expect(work(links[0]!.to)).toEqual(part.points[0])
    const i = steps.indexOf(links[0]!)
    const onPart = steps.slice(i + 1)
    expect(onPart.length).toBeLessThan(part.points.length + 1)
    for (const st of onPart) expect(toPath(work(st.to), part.points, true)).toBeLessThan(1e-9)
    // and the part loop's points all lie within the tolerance of the traced polyline
    const traced = [work(links[0]!.to), ...onPart.map((st) => work(st.to))]
    for (const p of part.points)
      expect(toPath(p, traced, false)).toBeLessThanOrEqual(SCRATCH.traceTolerance + 1e-9)
  })

  it('simplifyPath keeps the ends and the corners', () => {
    const pts: XY[] = [
      [0, 0],
      [5, 0.01],
      [10, 0],
      [10, 10],
    ]
    expect(simplifyPath(pts, 0.05)).toEqual([
      [0, 0],
      [10, 0],
      [10, 10],
    ])
  })

  it('refuses no path, a height under the minimum and a step outside the travel', () => {
    const s = stockOutline()
    const base = { from: [...from] as const, wco: [...wco] as const, top: 0, envelope }
    const none = expectErrCode(scratchTraceMoves([], { ...base, height: 5 }), 'input.malformed')
    expect(none.issues?.[0]?.rule).toBe('noCuts')
    const low = expectErrCode(
      scratchTraceMoves(s.loops, { ...base, height: OUTLINE_TRACE.minHeight - 0.5 }),
      'input.malformed',
    )
    expect(low.issues?.[0]?.rule).toBe('traceHeight')
    // the zero so far right that the loop's far side leaves the X travel
    expectErrCode(
      scratchTraceMoves(s.loops, { ...base, wco: [-60, -180, -40], height: 5 }),
      'run.travel',
    )
  })
})

// ── Follow the surface map ──────────────────────────────────────────────────────────────────

/** A warped top: tilted 0.4 mm over X, 0.2 mm over Y, bowed in the middle (work Z). */
const surf = (x: number, y: number) =>
  0.4 * (x / 120) + 0.2 * (y / 80) - 0.15 * Math.sin((Math.PI * x) / 120)
function stockMap(over: Partial<HeightMap> = {}): HeightMap {
  const cols = 5
  const rows = 4
  const origin: [number, number] = [5, 5]
  const spacing: [number, number] = [27.5, 70 / 3]
  const z: number[] = []
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      z.push(surf(origin[0] + c * spacing[0], origin[1] + r * spacing[1]))
  return { origin, spacing, cols, rows, z, workZero: [-250, -180], ...over }
}

/** The work Z of every `G1` end in the posted lines, with its X/Y (modal). */
function feedPoints(lines: readonly string[]): { x: number; y: number; z: number }[] {
  let x = 0
  let y = 0
  let z = 0
  let g = -1
  const out: { x: number; y: number; z: number }[] = []
  for (const line of lines) {
    const code = line.replace(/\(.*?\)|;.*$/g, '').toUpperCase()
    const gm = /G0*([0-3])(?!\d)/.exec(code)
    if (gm !== null) g = Number(gm[1])
    const word = (k: string) => {
      const m = new RegExp(`${k}(-?[\\d.]+)`).exec(code)
      return m === null ? undefined : Number(m[1])
    }
    const nx = word('X')
    const ny = word('Y')
    const nz = word('Z')
    if (nx === undefined && ny === undefined && nz === undefined) continue
    x = nx ?? x
    y = ny ?? y
    z = nz ?? z
    if (g === 1) out.push({ x, y, z })
  }
  return out
}

describe('Follow the surface map: the outline', () => {
  const spec = (top = 0) => scratchOutlineSpec(stockOutline(), flat6, feeds, 5, top)

  it('puts every cut point at the depth below the mapped surface, anchored at X0 Y0', () => {
    const map = stockMap()
    const built = expectOk(quickCutProgram(spec(), { generator: 't', heightMap: { map } }))
    const h = mapHeight(map, map.z as number[])
    const at0 = h(0, 0)!
    const cuts = feedPoints(built.lines).filter((p) => p.z < 0.5)
    expect(cuts.length).toBeGreaterThan(100)
    for (const p of cuts) expect(p.z).toBeCloseTo(-0.1 + h(p.x, p.y)! - at0, 3)
    // the depth stays 0.1 mm under the surface everywhere though the surface varies by 0.4 mm
    const zs = cuts.map((p) => p.z)
    expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(0.3)
    // split into the map's segments (half the smaller spacing, at most 2 mm)
    for (let i = 1; i < cuts.length; i++)
      expect(Math.hypot(cuts[i]!.x - cuts[i - 1]!.x, cuts[i]!.y - cuts[i - 1]!.y)).toBeLessThan(
        2 + 1e-3,
      )
    expect(built.summary.surface).toMatchObject({ split: expect.any(Number) as number })
    expect(built.summary.surface!.maxDz).toBeGreaterThan(0.3)
    // the safe height is untouched
    const safe = built.program.blocks.filter(
      (b) => (b.kind === 'rapid' || b.kind === 'feed') && b.to[2] >= 5 - 1e-9,
    )
    expect(safe.every((b) => (b.kind === 'rapid' || b.kind === 'feed') && b.to[2] === 5)).toBe(true)
    // without the map: flat at −0.1
    const flat = expectOk(quickCutProgram(spec(), { generator: 't' }))
    expect(feedPoints(flat.lines).every((p) => p.z === -0.1 || p.z >= 1)).toBe(true)
    expect(flat.summary.surface).toBeUndefined()
  })

  it('keeps Z0 under a lower zero (top 12): the cut at 12 − 0.1 + dz', () => {
    const map = stockMap()
    const built = expectOk(quickCutProgram(spec(12), { generator: 't', heightMap: { map } }))
    const h = mapHeight(map, map.z as number[])
    for (const p of feedPoints(built.lines).filter((q) => q.z < 12.5))
      expect(p.z).toBeCloseTo(11.9 + h(p.x, p.y)! - h(0, 0)!, 3)
  })

  it('refuses another kind and a map over the follow limit', () => {
    const map = stockMap()
    const line = quickCutProgram(
      {
        kind: 'line',
        tool: flat6,
        ...feeds,
        from: [0, 0],
        to: [10, 0],
        depth: 1,
        stepdown: 1,
      },
      { generator: 't', heightMap: { map } },
    )
    expect(expectErrCode(line, 'run.surfaceMap').issues?.[0]?.rule).toBe('outlineOnly')
    const steep = stockMap({ z: stockMap().z.map((v, i) => (i === 7 ? v! + 2 : v)) })
    const r = quickCutProgram(spec(), { generator: 't', heightMap: { map: steep } })

    expect(expectErrCode(r, 'run.surfaceMap').issues?.[0]?.rule).toBe('range')
  })

  it('run.quickCut.check takes the map and says what it followed', () => {
    const services = { workers: createInProcessWorkers() }
    const map = stockMap()
    const r = expectOk(
      checkQuickCut(
        { cut: spec(), surfaceMap: { ...map, setupId: 's1', maxRange: 1 } },
        services,
        'test',
      ),
    )
    expect(r.summary.surface?.maxDz).toBeGreaterThan(0.3)
    // not a map: refused as input
    expectErrCode(
      checkQuickCut({ cut: spec(), surfaceMap: { cols: 'x' } }, services, 'test'),
      'input.malformed',
    )
  })
})

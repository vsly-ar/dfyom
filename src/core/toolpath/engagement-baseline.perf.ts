/**
 * Adaptive clearing AC0 baseline: today's offset clearing and walls pass measured with the
 * engagement oracle (`testing/engagement.ts`) on the user's aluminium pockets and a larger and an
 * island case, and the raster and polygon models compared for agreement and time. Outside
 * `npm run check` (minutes of CPU, timings). Run:
 * `npx vitest run --config vitest.perf.config.mts src/core/toolpath/engagement-baseline.perf.ts`
 * Results: docs/research/2026-12-07-adaptive-ac0-baseline.md
 */
import { expect, it } from 'vitest'
import type { Loop } from '../geometry/2d/model'
import { circle, hole, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { Toolpath } from './model'
import { generateRegionPocket } from './region-pocket'
import {
  measureEngagement,
  polygonMaterial,
  rasterMaterial,
  summarise,
  type EngagementResult,
  type EngagementSummary,
  type MoveEngagement,
} from './testing/engagement'
import { cutting, endMill, HEIGHTS, RATES } from './testing/fixtures'

const port = nodeRegion2d()
/** The user's Ø6.33 mm (¼″) 3-flute carbide flat end mill. */
const D = 6.35
const R = D / 2
const tool = endMill(D, 22)
/** DF131 stepdown in 6061 on the 3020 (`fixedGantry`): 0.08 D. */
const STEPDOWN = 0.51
const ALLOWANCE = 0.2
const CELL = 0.02
const MARGIN = 5

interface Case {
  readonly name: string
  readonly loops: Loop[]
  readonly w: number
  readonly h: number
  readonly depth: number
  readonly stepover: number
  /** The rectangle's corners for the corner/straight split (none: islands). */
  readonly rectCorners?: boolean
}

const pocket = (w: number, h: number, r = 0): Loop => rect(MARGIN, MARGIN, w, h, r)
const CASES: Case[] = [
  {
    name: '40×30×6, sharp, so 0.75 D',
    loops: [pocket(40, 30)],
    w: 40,
    h: 30,
    depth: 6,
    stepover: 0.75 * D,
    rectCorners: true,
  },
  {
    name: '40×30×6, sharp, so 0.4 D',
    loops: [pocket(40, 30)],
    w: 40,
    h: 30,
    depth: 6,
    stepover: 0.4 * D,
    rectCorners: true,
  },
  {
    name: '40×30×6, r 4, so 0.4 D',
    loops: [pocket(40, 30, 4)],
    w: 40,
    h: 30,
    depth: 6,
    stepover: 0.4 * D,
    rectCorners: true,
  },
  {
    name: '40×30×8, sharp, so 0.4 D',
    loops: [pocket(40, 30)],
    w: 40,
    h: 30,
    depth: 8,
    stepover: 0.4 * D,
    rectCorners: true,
  },
  {
    name: '100×60×6, r 4, so 0.4 D',
    loops: [pocket(100, 60, 4)],
    w: 100,
    h: 60,
    depth: 6,
    stepover: 0.4 * D,
    rectCorners: true,
  },
  {
    name: '80×60×6 + Ø20 island, r 4, so 0.4 D',
    loops: [pocket(80, 60, 4), hole(circle(MARGIN + 40, MARGIN + 30, 10))],
    w: 80,
    h: 60,
    depth: 6,
    stepover: 0.4 * D,
  },
]

function generate(c: Case, depth = c.depth): Toolpath {
  const region = port.normalise(c.loops).unwrap()
  return generateRegionPocket(
    {
      planOperationId: c.name,
      tool,
      cutting: cutting(tool, { stepover: c.stepover, stepdown: STEPDOWN }),
      heights: HEIGHTS,
      stock: { length: c.w + 2 * MARGIN, width: c.h + 2 * MARGIN, thickness: 20 },
      operation: { region, onZ: 0, depth },
      strategy: {
        entry: 'helix',
        helixDiameter: 0.8 * D,
        rampAngle: 3,
        finishAllowance: ALLOWANCE,
        finishStepdown: depth,
        direction: 'climb',
      },
      maxFeedRate: RATES,
    },
    port,
  ).unwrap()
}

/**
 * Ring of every move in a roughing pass: 0 = the bore (helix and its bottom circle), then +1 after
 * every group of `link` moves (the generator links ring to ring); −1 outside roughing passes.
 */
function ringsOf(
  tp: Toolpath,
  r: EngagementResult,
): Map<MoveEngagement, { ring: number; last: number }> {
  const out = new Map<MoveEngagement, { ring: number; last: number }>()
  const byPass = new Map<number, MoveEngagement[]>()
  for (const m of r.moves) byPass.set(m.pass, [...(byPass.get(m.pass) ?? []), m])
  for (const [pass, ms] of byPass) {
    if (tp.passes[pass]!.kind !== 'rough') continue
    let ring = 0
    let prevLink = false
    const rings: number[] = []
    for (const m of ms) {
      const link = m.role === 'link'
      if (link && !prevLink) ring++
      prevLink = link
      rings.push(ring)
    }
    ms.forEach((m, i) => out.set(m, { ring: rings[i]!, last: ring }))
  }
  return out
}

const fmt = (s: EngagementSummary) =>
  s.samples === 0
    ? '– | – | – | –'
    : `${s.p50.toFixed(0)} | ${s.p95.toFixed(0)} | ${s.max.toFixed(0)} | ${(100 * s.slotShare).toFixed(0)} %`

it('measures the baseline', () => {
  const lines: string[] = []
  for (const c of CASES) {
    const tp = generate(c)
    const bounds = { min: [0, 0] as const, max: [c.w + 2 * MARGIN, c.h + 2 * MARGIN] as const }
    const t0 = performance.now()
    const r = measureEngagement(
      tp,
      rasterMaterial({
        radius: R,
        bounds: { min: [0, 0], max: [bounds.max[0], bounds.max[1]] },
        cell: CELL,
      }),
    )
    const ms = performance.now() - t0
    expect(r.rapidsInMaterial).toBe(0)
    const rings = ringsOf(tp, r)
    const { x, y } = r.samples
    const x0 = MARGIN
    const x1 = MARGIN + c.w
    const y0 = MARGIN
    const y1 = MARGIN + c.h
    /** Within one D of a corner bisector of the rectangle (inner rings too). */
    const corner = (i: number) => {
      if (c.rectCorners !== true) return false
      const dx = Math.min(x[i]! - x0, x1 - x[i]!)
      const dy = Math.min(y[i]! - y0, y1 - y[i]!)
      return Math.abs(dx - dy) < D
    }
    const rough = (m: MoveEngagement) => tp.passes[m.pass]!.kind === 'rough'
    const finish = (m: MoveEngagement) => tp.passes[m.pass]!.kind === 'finish'
    const ring = (m: MoveEngagement) => rings.get(m)?.ring ?? -1
    const last = (m: MoveEngagement) => rings.get(m)?.last ?? -1
    const rows: [string, EngagementSummary][] = [
      ['helix ramp (entry)', summarise(r, (m) => rough(m) && m.role === 'ramp')],
      ['bore bottom circle', summarise(r, (m) => rough(m) && m.role === 'cut' && ring(m) === 0)],
      ['ring-to-ring links', summarise(r, (m) => rough(m) && m.role === 'link')],
      [
        'first ring, straight',
        summarise(r, (m, i) => rough(m) && m.role === 'cut' && ring(m) === 1 && !corner(i)),
      ],
      [
        'first ring, corners',
        summarise(r, (m, i) => rough(m) && m.role === 'cut' && ring(m) === 1 && corner(i)),
      ],
      [
        'middle rings, straight',
        summarise(
          r,
          (m, i) => rough(m) && m.role === 'cut' && ring(m) > 1 && ring(m) < last(m) && !corner(i),
        ),
      ],
      [
        'middle rings, corners',
        summarise(
          r,
          (m, i) => rough(m) && m.role === 'cut' && ring(m) > 1 && ring(m) < last(m) && corner(i),
        ),
      ],
      [
        'outer ring, straight',
        summarise(
          r,
          (m, i) =>
            rough(m) && m.role === 'cut' && ring(m) > 1 && ring(m) === last(m) && !corner(i),
        ),
      ],
      [
        'outer ring, corners',
        summarise(
          r,
          (m, i) => rough(m) && m.role === 'cut' && ring(m) > 1 && ring(m) === last(m) && corner(i),
        ),
      ],
      ['all roughing cuts', summarise(r, (m) => rough(m) && m.role === 'cut')],
      [
        'walls pass, straight',
        summarise(r, (m, i) => finish(m) && m.roleClass === 'cutting' && !corner(i)),
      ],
      [
        'walls pass, corners',
        summarise(r, (m, i) => finish(m) && m.roleClass === 'cutting' && corner(i)),
      ],
      [
        'walls pass, lead-in/out',
        summarise(r, (m) => finish(m) && (m.role === 'leadIn' || m.role === 'leadOut')),
      ],
    ]
    lines.push(
      '',
      `### ${c.name}`,
      '',
      `levels ${Math.ceil(c.depth / STEPDOWN - 1e-9)}, samples ${r.samples.count}, raster ${(ms / 1000).toFixed(1)} s`,
      '',
    )
    lines.push('| Moves | p50 ° | p95 ° | max ° | ≥ 175° |', '| --- | --- | --- | --- | --- |')
    for (const [label, s] of rows) if (s.samples > 0) lines.push(`| ${label} | ${fmt(s)} |`)
    // the worst roughing and walls samples
    const worst = (keep: (m: MoveEngagement) => boolean) => {
      let best = -1
      for (let i = 0; i < r.samples.count; i++)
        if (
          keep(r.moves[r.samples.move[i]!]!) &&
          (best < 0 || r.samples.deg[i]! > r.samples.deg[best]!)
        )
          best = i
      return best < 0
        ? '–'
        : `${r.samples.deg[best]!.toFixed(0)}° at (${x[best]!.toFixed(2)}, ${y[best]!.toFixed(2)}, ${r.samples.z[best]!.toFixed(2)}) ${r.moves[r.samples.move[best]!]!.role}`
    }
    lines.push(
      '',
      `worst roughing cut: ${worst((m) => rough(m) && m.role === 'cut')}; worst walls: ${worst((m) => finish(m) && m.roleClass === 'cutting')}`,
    )
  }
  console.log(lines.join('\n'))
})

it('compares the raster and the polygon model (one level and the walls pass, helix bores left out)', () => {
  const lines: string[] = [
    '',
    '### Raster vs polygon',
    '',
    '| Case | samples | raster s | polygon s | unions | |Δ| p99 ° | |Δ| max ° | max raster ° | max polygon ° |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  for (const c of CASES) {
    const tp = generate(c, STEPDOWN)
    const bounds = {
      min: [0, 0] as [number, number],
      max: [c.w + 2 * MARGIN, c.h + 2 * MARGIN] as [number, number],
    }
    let t = performance.now()
    const a = measureEngagement(tp, rasterMaterial({ radius: R, bounds, cell: CELL }))
    const ta = performance.now() - t
    t = performance.now()
    const pm = polygonMaterial({ radius: R, bounds, port, inset: CELL / Math.SQRT2 })
    const b = measureEngagement(tp, pm)
    const tb = performance.now() - t
    expect(a.samples.count).toBe(b.samples.count)
    const diffs: number[] = []
    let ma = 0
    let mb = 0
    // left out: cuts after a ramp until the next link (the bore's bottom circle, a ramped leaf's
    // first lap): the polygon model unites a ramp at its upper Z (never more than it cut), so it
    // reads the material under a helix as uncut where the raster is exact
    const skip = new Set<MoveEngagement>()
    let afterRamp = false
    let pass = -1
    for (const m of a.moves) {
      if (m.pass !== pass || m.role === 'link') afterRamp = false
      pass = m.pass
      if (m.role === 'ramp') afterRamp = true
      if (afterRamp) skip.add(m)
    }
    for (let i = 0; i < a.samples.count; i++) {
      const m = a.moves[a.samples.move[i]!]!
      if (m.roleClass !== 'cutting' || skip.has(m)) continue
      diffs.push(Math.abs(a.samples.deg[i]! - b.samples.deg[i]!))
      ma = Math.max(ma, a.samples.deg[i]!)
      mb = Math.max(mb, b.samples.deg[i]!)
    }
    diffs.sort((p, q) => p - q)
    const p99 = diffs[Math.floor(0.99 * diffs.length)]!
    lines.push(
      `| ${c.name} | ${a.samples.count} | ${(ta / 1000).toFixed(2)} | ${(tb / 1000).toFixed(2)} | ${pm.unions()} | ${p99.toFixed(0)} | ${diffs.at(-1)!.toFixed(0)} | ${ma.toFixed(0)} | ${mb.toFixed(0)} |`,
    )
  }
  console.log(lines.join('\n'))
})

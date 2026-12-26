// @module-tag heavy
/**
 * AD3: a pocket cuts its middle once. Swept over widths from just above the tool to 4 D: nothing
 * reachable stays uncut, and past the first slot no straight pass is wider than the stepover.
 * Doc: docs/modes/plan-v0.1.md#the-middle-of-a-narrow-pocket-ad3
 */
import { describe, expect, it } from 'vitest'
import { line, type Loop } from '../geometry/2d/model'
import { hole, rect } from '../geometry/2d/testing/fixtures'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { depthAllowed, materialCheck, materialField } from './material-check'
import type { PocketInput, PocketStrategy, Toolpath } from './model'
import { generatePocket, ringOffsets, ringsBesideSlot } from './pocket'
import { generateRegionPocket } from './region-pocket'
import { measureEngagement, radialEngagement, rasterMaterial } from './testing/engagement'
import { endMill, pocketInput } from './testing/fixtures'
import { steps } from './testing/oracles'
import { pocketDeepCuts, pocketRapids, regionCoverage } from './testing/region-coverage'

const port = nodeRegion2d()
const D = 6
const tool = endMill(D)
const stock = { length: 80, width: 40, thickness: 20 }
const CENTER = [40, 20] as const
/** Just above D, the allowance's clamp (6.4), each change of the ring count, up to 4 D. */
const WIDTHS = [6.05, 6.3, 6.5, 7, 8, 8.8, 9, 10, 11, 11.2, 12, 13.6, 14, 16, 18.5, 21, 24]
const STEPOVERS = [0.25, 0.4, 0.5, 0.65, 0.9]

interface Cut {
  readonly stepover?: number
  readonly allowance?: number
  readonly entry?: PocketStrategy['entry']
  readonly depth?: number
}

function rectangle(length: number, width: number, cornerRadius: number, cut: Cut = {}) {
  const depth = cut.depth ?? 2
  const base = pocketInput(
    stock,
    {
      kind: 'pocket',
      id: 'pocket1',
      onZ: 0,
      depth,
      floorRadius: 0,
      shape: { center: CENTER, contour: { kind: 'rectangle', length, width, cornerRadius } },
    },
    tool,
  )
  const input: PocketInput = {
    ...base,
    cutting: { ...base.cutting, stepover: (cut.stepover ?? 0.4) * D, stepdown: 1 },
    strategy: {
      ...base.strategy,
      entry: cut.entry ?? 'helix',
      finishAllowance: cut.allowance ?? 0.2,
    },
  }
  const loop = rect(
    CENTER[0] - length / 2,
    CENTER[1] - width / 2,
    length,
    width,
    Math.min(cornerRadius, Math.min(length, width) / 2 - 1e-6),
  )
  return { input, loops: [loop], tp: generatePocket(input).unwrap() }
}

function region(loops: readonly Loop[], cut: Cut = {}) {
  const { input } = rectangle(20, 10, 0, cut)
  const operation = { region: port.normalise(loops).unwrap(), onZ: 0, depth: 2 }
  return { loops, tp: generateRegionPocket({ ...input, operation }, port).unwrap() }
}

/** What stays though the tool reaches it, and what is cut outside (mm²). */
function uncut({ loops, tp }: { readonly loops: readonly Loop[]; readonly tp: Toolpath }) {
  const r = port.normalise(loops).unwrap()
  const centres = port.offset(r, D / 2 - 1e-4).unwrap()
  const c = regionCoverage(r, centres, tp, tool, stock, -2, 0.1, 0.02)
  return { leftover: c.leftover, gouge: c.gouge, belowFloor: c.belowFloor }
}
const CLEAN = { leftover: 0, gouge: 0, belowFloor: 0 }

/** Half the stretch of the long sides that `widths` looks at (mm): clear of the pocket's ends. */
const HALF = 11
/** Lengths (mm) of the last roughing level along the sides: slotted, and wider than the stepover. */
function widths(tp: Toolpath, stepover: number) {
  const e = measureEngagement(
    tp,
    rasterMaterial({ radius: D / 2, cell: 0.05, bounds: { min: [0, 0], max: [80, 40] } }),
    { step: 0.2, angleStep: 2 },
  )
  const { x, z, deg, move, count } = e.samples
  let slotted = 0
  let wide = 0
  for (let i = 0; i < count; i++) {
    const m = e.moves[move[i]!]!
    if (tp.passes[m.pass]!.kind !== 'rough' || Math.abs(z[i]! + 2) > 1e-6) continue
    if (Math.abs(x[i]! - CENTER[0]) > HALF) continue
    const w = radialEngagement(deg[i]!, D)
    if (w > 0.97 * D) slotted += 0.2
    else if (w > stepover * D + 0.15) wide += 0.2
  }
  return { slotted, wide }
}

/** The fed length (mm) of a roughing level after the first. */
const levelLength = (tp: Toolpath): number =>
  steps(tp)
    .filter((s) => s.pass === 1 && s.move.kind !== 'rapid')
    .reduce((n, s) => {
      const chord = Math.hypot(s.move.to[0] - s.from[0], s.move.to[1] - s.from[1])
      return n + chord
    }, 0)

describe('the middle of a narrow pocket (AD3)', () => {
  it('is cut once: a slot and a lap, or the lap alone', () => {
    // each lap of the tool's centre: 2 × (length + width − 2 × (R + allowance)), less the corners
    const lap = (w: number) => 2 * (50 - 6.4 + (w - 6.4))
    // as wide as the tool and its allowance: one pass from end to end
    for (const w of [6.05, 6.3]) expect(levelLength(rectangle(50, w, 3).tp)).toBeLessThan(50 + 34)
    // one lap reaches across: nothing before it but the ramp along it
    for (const w of [7, 8]) expect(levelLength(rectangle(50, w, 3).tp)).toBeLessThan(lap(w) + 24)
    // the slot, then the lap
    for (const w of [9, 10, 11])
      expect(levelLength(rectangle(50, w, 3).tp)).toBeLessThan(50 - w + lap(w) + 38)
  })

  it('leaves nothing uncut, whatever the width, the stepover and the allowance', () => {
    const left: string[] = []
    for (const [i, width] of WIDTHS.entries())
      for (const stepover of STEPOVERS)
        for (const entry of ['helix', 'ramp'] as const) {
          const allowance = [0, 0.2, 0.5][i % 3]!
          const corner = [0, 2, 12][(i + STEPOVERS.indexOf(stepover)) % 3]!
          const cut = { stepover, allowance, entry }
          const r = Math.min(corner, width / 2)
          // along Y too
          const p = i % 2 === 0 ? rectangle(40, width, r, cut) : rectangle(width, 34, r, cut)
          const got = uncut(p)
          if (JSON.stringify(got) !== JSON.stringify(CLEAN))
            left.push(`${width} ${JSON.stringify(cut)} r ${r}: ${JSON.stringify(got)}`)
        }
    expect(left).toEqual([])
  })

  it('past the first slot no straight pass is wider than the stepover', () => {
    const wide: string[] = []
    for (const width of WIDTHS)
      for (const stepover of [0.25, 0.4, 0.5, 0.65])
        for (const entry of ['helix', 'ramp'] as const) {
          const { tp } = rectangle(width + 40, width, 2, { stepover, entry })
          const got = widths(tp, stepover)
          // the links from ring to ring (about 2 mm each) may be wider, a side (2 × HALF) never
          if (got.wide > 1.8 * HALF || got.slotted > 2 * HALF + 1)
            wide.push(`${width} ${stepover} ${entry}: ${JSON.stringify(got)}`)
        }
    expect(wide).toEqual([])
  })

  it('no rapid meets material and no pass goes deeper than the stepdown', () => {
    for (const width of [6.05, 6.3, 7, 8, 10, 14]) {
      const { input, loops, tp } = rectangle(40, width, 3, { entry: 'ramp' })
      const at = {
        ...input,
        operation: { region: port.normalise(loops).unwrap(), onZ: 0, depth: 2 },
      }
      expect(pocketRapids(tp, at)).toEqual([])
      expect(pocketDeepCuts(tp, at)).toEqual([])
    }
  })

  it('no roughing move is measured deeper than a level by the check of the export (DF691)', () => {
    const deep: string[] = []
    for (const width of WIDTHS)
      for (const stepover of [0.25, 0.4, 0.65])
        for (const length of [width + 8, width + 30]) {
          const { tp } = rectangle(length, width, 3, { stepover, entry: 'ramp', depth: 4 })
          const rough = { ...tp, passes: tp.passes.filter((p) => p.kind === 'rough') }
          const field = materialField([80, 40], [0, 0], [rough], 4)
          const op = { tool, toolpath: rough, measure: true }
          const max = materialCheck(field, [op]).unwrap().deepest!.get(0)!.max
          if (max > depthAllowed(1)) deep.push(`${width} ${stepover} ${length}: ${max}`)
        }
    expect(deep).toEqual([])
  })

  it('an L and a pocket with an island, cut by the region generator, leave nothing either', () => {
    const left: string[] = []
    for (const w of [6.5, 8, 9, 11, 14, 18])
      for (const stepover of [0.4, 0.5, 0.9])
        for (const allowance of [0, 0.3]) {
          const pts = [
            [5, 5],
            [45, 5],
            [45, 5 + w],
            [5 + w, 5 + w],
            [5 + w, 35],
            [5, 35],
          ] as const
          const L: Loop = { elements: pts.map((p, i) => line(p, pts[(i + 1) % pts.length]!)) }
          const island = [rect(3, 3, 14 + 2 * w, 2 * w + 1, 2), hole(rect(3 + w, 3 + w, 14, 1, 0))]
          const shapes = { L: [L], ...(2 * w + 1 < 34 && 14 + 2 * w < 54 ? { island } : {}) }
          for (const [name, loops] of Object.entries(shapes)) {
            const got = uncut(region(loops, { stepover, allowance }))
            if (JSON.stringify(got) !== JSON.stringify(CLEAN))
              left.push(`${name} ${w} ${stepover} ${allowance}: ${JSON.stringify(got)}`)
          }
        }
    expect(left).toEqual([])
  })

  it('ringsBesideSlot: a whole step from the slot, none where the slot reaches the walls', () => {
    expect(ringsBesideSlot(3.2, 3.2, 2.4)).toEqual([])
    expect(ringsBesideSlot(3.2, 5.5, 2.4)).toEqual([3.2])
    expect(ringOffsets(3.2, 5.5, 2.4)).toHaveLength(2)
    expect(ringsBesideSlot(3.2, 6, 2.4)).toHaveLength(2)
  })
})

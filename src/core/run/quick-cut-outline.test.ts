// Quick cut `outline` kind (scratch outline SO2): one pass at the depth along each path, plunge at
// the plunge rate, paths linked over the safe height, the summary and groove width, the tool
// types it alone admits, refusals; goldens (V-bit stock outline, flat stock and part); the swept
// stock: the groove only on the loop, at the depth.
// Spec: docs/modes/run-quick-cuts.md#scratch-an-outline, docs/plans/proposal-scratch-outline.md
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { gcodeSweeps, sweptStock } from '../toolpath/testing/stock-oracle'
import { prepareGcodeFile } from './gcode-file'
import {
  quickCutProgram,
  type QuickCutContext,
  type QuickCutProgram,
  type QuickCutSpecInput,
  type QuickCutTool,
} from './quick-cuts'
import { scratchLoops, scratchOutlineSpec, type PartProfile } from './scratch-outline'

const CTX: QuickCutContext = { generator: 'DFYOM test' }
const port = nodeRegion2d()
const feeds = { spindleSpeed: 18000, feedRate: 500, plungeRate: 200 }
const vbit90: QuickCutTool = { name: 'V-bit 90', diameter: 6, type: 'chamferMill', angle: 90 }
const flat3: QuickCutTool = { diameter: 3 }
const stock = { length: 60, width: 40, zero: [0, 0] as const }

const build = (spec: QuickCutSpecInput, ctx: Partial<QuickCutContext> = {}): QuickCutProgram =>
  expectOk(quickCutProgram(spec, { ...CTX, ...ctx }))
const ruleOf = (spec: QuickCutSpecInput) =>
  expectErrCode(quickCutProgram(spec, CTX), 'input.malformed').issues[0]?.rule

const part: PartProfile = {
  operationId: 'p',
  label: 'Profile 1',
  points: [
    [15, 10],
    [45, 10],
    [45, 30],
    [15, 30],
  ],
  cut: false,
}

function scratch(
  tool: QuickCutTool,
  outline: 'stock' | 'both' = 'stock',
  spindle?: [number, number],
) {
  const s = expectOk(
    scratchLoops(
      { outline, stock, profiles: [part], tool, ...(spindle === undefined ? {} : { spindle }) },
      port,
    ),
  )
  return scratchOutlineSpec(s, tool, feeds)
}

describe('outline', () => {
  it('one pass at the depth: over, plunge at the plunge rate, around, back to the start', () => {
    const p = build(scratch(vbit90))
    const feedsOnly = p.path.filter((s) => s.kind !== 'rapid')
    expect(feedsOnly[0]).toMatchObject({ from: [1.1, 1.1, 1], to: [1.1, 1.1, -0.1], feed: 200 })
    expect(feedsOnly.slice(1).map((s) => s.to)).toEqual([
      [58.9, 1.1, -0.1],
      [58.9, 38.9, -0.1],
      [1.1, 38.9, -0.1],
      [1.1, 1.1, -0.1],
    ])
    expect(feedsOnly.slice(1).every((s) => s.feed === 500)).toBe(true)
    expect(Math.min(...p.path.map((s) => s.to[2]))).toBe(-0.1)
    // the first rapid over the start at the safe height, then down to the retract level
    expect(p.path.filter((s) => s.kind === 'rapid').map((s) => s.to)).toContainEqual([1.1, 1.1, 5])
  })

  it('the summary: title, the tool edge reach, bottom, groove, one pass per path', () => {
    const p = build(scratch(vbit90))
    expect(p.summary).toMatchObject({
      kind: 'outline',
      title: 'outline 57.8 x 37.8 mm, 0.1 mm deep',
      bottom: -0.1,
      passes: 1,
      extent: { x: [-1.9, 61.9], y: [-1.9, 41.9] },
    })
    expect(p.summary.groove).toBeCloseTo(0.2, 9)
    expect(p.lines[0]).toBe('(Program: Quick cut: outline 57.8 x 37.8 mm, 0.1 mm deep)')
  })

  it('both: the stock loop, then the part loop over the safe height', () => {
    const p = build(scratch(flat3, 'both'))
    expect(p.summary.passes).toBe(2)
    // between the loops: up to the safe height, across, down to the retract level, plunge
    const plunges = p.path.filter((s) => s.kind === 'feed' && s.to[2] < s.from[2])
    expect(plunges).toHaveLength(2)
    const second = p.path.indexOf(plunges[1]!)
    expect(p.path[second - 3]).toMatchObject({ kind: 'rapid' })
    expect(p.path[second - 3]!.to[2]).toBe(5)
  })

  it('posts a program GRBL runs with every move role right', () => {
    for (const spec of [scratch(vbit90), scratch(flat3, 'both')]) {
      const p = build(spec)
      expect(prepareGcodeFile(p.lines.join('\n')).refusalCount).toBe(0)
      expect(p.lines).toContain('M3 S18000')
      expect(p.lines.slice(-3)).toEqual(['G0 Z5', 'M5', 'M30'])
      for (const b of p.program.blocks)
        if (b.kind === 'feed') expect(['plunge', 'cut']).toContain(b.role)
    }
  })

  it('V-bit and tapered ball for the outline only; drills refused', () => {
    expect(build(scratch(vbit90)).program.blocks[0]).toMatchObject({
      kind: 'toolChange',
      tool: { type: 'chamferMill', name: 'V-bit 90' },
    })
    const surface: QuickCutSpecInput = {
      kind: 'surface',
      tool: vbit90,
      ...feeds,
      corners: [
        [0, 0],
        [40, 20],
      ],
      depth: 1,
      stepdown: 0.5,
      stepover: 50,
      pattern: 'x',
      direction: 'climb',
    }
    expect(ruleOf(surface)).toBe('toolType')
    const outline = scratch(flat3)
    expect(ruleOf({ ...outline, tool: { diameter: 3, type: 'drill' } })).toBe('notEndMill')
    expect(ruleOf({ ...outline, tool: { diameter: 6, type: 'chamferMill' } })).toBe('toolShape')
    const tb = build({
      ...outline,
      tool: { diameter: 3, type: 'taperedBallEndMill', tipDiameter: 1, taperAngle: 5 },
    })
    expect(tb.program.blocks[0]).toMatchObject({ tool: { tipDiameter: 1, taperAngle: 5 } })
  })

  it('refuses a depth out of 0.02–1 mm and a path without length', () => {
    expect(ruleOf({ ...scratch(flat3), depth: 1.5 })).toBe('range')
    expect(ruleOf({ ...scratch(flat3), depth: 0.01 })).toBe('range')
    expect(
      ruleOf({
        ...scratch(flat3),
        paths: [
          {
            points: [
              [1, 1],
              [1, 1],
            ],
            closed: false,
          },
        ],
      }),
    ).toBe('zeroLength')
  })

  it('an open run plunges at its start and ends at its end', () => {
    const p = build({
      kind: 'outline',
      tool: flat3,
      ...feeds,
      depth: 0.1,
      paths: [
        {
          points: [
            [0, 0],
            [10, 0],
          ],
          closed: false,
        },
        {
          points: [
            [20, 0],
            [30, 0],
          ],
          closed: false,
        },
      ],
    })
    const cuts = p.path.filter((s) => s.kind === 'feed' && s.to[2] === s.from[2])
    expect(cuts.map((s) => [s.from[0], s.to[0]])).toEqual([
      [0, 10],
      [20, 30],
    ])
  })

  it('the swept stock: a groove 0.1 mm deep on the loop only', () => {
    const p = build(scratch(flat3))
    const hm = sweptStock(gcodeSweeps(p.lines.join('\n')), { size: stock, cell: 0.1 })
    // the centre path: the rectangle 2.5 mm inside, the groove ±1.5 mm about it
    const dist = (x: number, y: number) => {
      const [x0, y0, x1, y1] = [2.5, 2.5, 57.5, 37.5]
      const inside = x > x0 && x < x1 && y > y0 && y < y1
      if (inside) return Math.min(x - x0, x1 - x, y - y0, y1 - y)
      const dx = Math.max(x0 - x, 0, x - x1)
      const dy = Math.max(y0 - y, 0, y - y1)
      return Math.hypot(dx, dy)
    }
    let groove = 0
    // (240 000 cells: the failing ones are collected, one `expect` for all)
    const wrong: string[] = []
    for (let j = 0; j < hm.ny; j++)
      for (let i = 0; i < hm.nx; i++) {
        const [x, y] = hm.center(i, j)
        const z = hm.z[j * hm.nx + i]!
        const d = dist(x, y)
        const cut = Math.abs(z + 0.1) < 5e-10
        const ok = d < 1.5 - 0.1 ? cut : d > 1.5 + 0.1 ? z === 0 : z >= -0.1 - 1e-9
        if (!ok) wrong.push(`${x}, ${y}: ${z}`)
        if (d < 1.5 - 0.1) groove++
      }
    expect(wrong.slice(0, 10)).toEqual([])
    expect(groove).toBeGreaterThan(0)
    // the groove's outer edge 1 mm inside the stock's edges
    expect(hm.z[Math.round(20 / 0.1) * hm.nx + 9]).toBe(0)
    expect(hm.z[Math.round(20 / 0.1) * hm.nx + 11]).toBeCloseTo(-0.1, 9)
  })

  it('matches the golden programs', async () => {
    await expect(
      build(scratch(vbit90, 'stock', [50, 35])).lines.join('\n') + '\n',
    ).toMatchFileSnapshot('__golden__/quick-cut-outline-vbit.nc')
    await expect(build(scratch(flat3, 'both')).lines.join('\n') + '\n').toMatchFileSnapshot(
      '__golden__/quick-cut-outline-flat.nc',
    )
  })
})

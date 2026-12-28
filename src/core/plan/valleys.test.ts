// @module-tag heavy
// SL10: two slopes that meet in a valley are cleared one by one, and a fin stands at their line.
// The plan says how deep the finishing ball cuts into it, and what is left of it, and where. The
// programs are swept onto a height field of their own to check both numbers.
// Spec: docs/modes/sloped-floor.md#the-valley-of-two-slopes-sl10
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { rect } from '../design/edge-break.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { ensureToolpath, planUpstream } from '../toolpath/generate'
import type { Move, Vec3 } from '../toolpath/model'
import { planOperationInputs } from './inputs'
import { ball, Field, port, sloped } from './passes/slope.fixture'

const rapid = (to: Vec3): Move => ({ kind: 'rapid', role: 'traverse', to })

interface Slope {
  /** Centre and size on the 80 × 50 face. */
  readonly at: readonly [u: number, v: number, length: number, width: number]
  readonly hinge: 'uMin' | 'uMax'
  readonly angle?: string
  readonly depth?: string
}

async function plan(kind: 'facing' | 'pocket', slopes: readonly Slope[]) {
  const toolpaths = createToolpathCache()
  const workers = createInProcessWorkers({ region2d: () => Ok(port) })
  const t = await sloped(
    [],
    [ball('6')],
    async (s) => {
      for (const [n, { at, hinge, angle = '15', depth = '0' }] of slopes.entries()) {
        const { partId } = s
        await s.run('design.plane.set', { partId, hinge, angle })
        const slope = `plane${n + 1}`
        await (kind === 'facing'
          ? s.run('design.facing.add', { partId, depth, region: { shape: rect(...at, 0) }, slope })
          : s.run('design.pocket.add', { partId, depth, shape: rect(...at, 4), slope }))
      }
    },
    { region2d: port, toolpaths, workers } as never,
  )
  const up = planUpstream(t.s.d.doc, t.planId, port)
  const inputs = expectOk(planOperationInputs(t.s.d.doc, t.planId, undefined, port))
  for (const i of inputs)
    expectOk(
      await ensureToolpath(
        toolpaths,
        workers as never,
        i,
        { signal: new AbortController().signal, progress: () => undefined },
        port,
        up,
      ),
    )
  const found = (rule: string) => t.warnings().filter((w) => w.rule === rule)
  /**
   * The program swept: what it leaves, and the most one move of the ball takes off at half length
   * (v 20…30, clear of the ends of the line) and within 2 mm of an end (`ends`).
   */
  const swept = () => {
    const f = new Field(0.2, [80, 50])
    let bite = 0
    let ends = 0
    for (const i of inputs) {
      const { cutter } = t.toolpath(i.planOperationId)
      const tp = toolpaths.get(i.inputHash)!
      if (cutter.type !== 'ballEndMill') {
        f.sweep(tp, cutter)
        continue
      }
      let at: Move | undefined
      for (const pass of tp.passes)
        for (const m of pass.moves) {
          const before = f.z.slice()
          const start = at === undefined || at.kind === 'drill' ? [] : [rapid(at.to)]
          f.sweep({ ...tp, passes: [{ ...pass, moves: [...start, m] }] }, cutter)
          at = m
          if (m.kind === 'rapid') continue
          for (let k = 100 * f.n[0]; k < 150 * f.n[0]; k++)
            bite = Math.max(bite, before[k]! - f.z[k]!)
          for (let k = 0; k < 10 * f.n[0]; k++) {
            const far = before.length - 1 - k
            ends = Math.max(ends, before[k]! - f.z[k]!, before[far]! - f.z[far]!)
          }
        }
    }
    return { left: f, bite, ends }
  }
  return { ...t, inputs, found, swept }
}

describe('the valley of two slopes (SL10)', () => {
  it('two facings: how deep the ball cuts into the fin, and where', async () => {
    // 50° down to the line at u = 10, 9.66° from the other side: both 11.9 mm deep there
    const t = await plan('facing', [
      { at: [5, 25, 10, 50], hinge: 'uMin', angle: '50' },
      { at: [45, 25, 70, 50], hinge: 'uMax', angle: '9.66' },
    ])
    const { bite } = t.swept()
    // four stepdowns of 1.8 mm in one move of the Ø6 ball, and the final surface is right
    expect(bite).toBeGreaterThan(6)
    expect(t.found('floorStanding')).toEqual([])
    const found = t.found('valleyCut')
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({
      severity: 'warning',
      planOperationId: t.ops().at(-1)!.id,
      field: 'passes.slope.scallop',
    })
    const p = found[0]!.params as Record<string, number>
    // the check's field holds each cell at its highest: never less than the ball takes
    expect(p['height']).toBeGreaterThan(bite)
    expect(p['height']).toBeLessThan(bite + 1)
    expect(Math.abs(p['x']! - 10)).toBeLessThan(3)
    expect(p['sizeY']).toBeGreaterThan(45)
  }, 120_000)

  it('the post at the ends of the line is told with its depth and place (DF1485)', async () => {
    // at the line's ends only (15° and 20°), and deeper there than along the line (35°)
    for (const [angle, length, along] of [
      ['15', 40, 0],
      ['20', 30, 0],
      ['35', 24, 2],
    ] as const) {
      const t = await plan('facing', [
        { at: [40 - length / 2, 25, length, 50], hinge: 'uMin', angle },
        { at: [40 + length / 2, 25, length, 50], hinge: 'uMax', angle },
      ])
      const { ends } = t.swept()
      expect(ends).toBeGreaterThan(5)
      const found = t.found('valleyCut')
      expect(found).toHaveLength(1)
      const p = found[0]!.params as Record<string, number>
      expect(Math.abs(p['endHeight']! - ends)).toBeLessThan(1)
      expect(Math.abs(p['endX']! - 40)).toBeLessThan(3)
      expect(Math.min(p['endY']!, 50 - p['endY']!)).toBeLessThan(3)
      if (along === 0) expect(p['height']).toBe(p['endHeight'])
      else expect(p['height']).toBeLessThan(p['endHeight']! - 5)
      expect(found[0]!.message).toMatch(/at an end of the line/)
    }
  }, 120_000)

  it('two pockets: the fin that stays is told with its height and place (DF1115)', async () => {
    const t = await plan('pocket', [
      { at: [25, 25, 30, 30], hinge: 'uMin', depth: '1' },
      { at: [55, 25, 30, 30], hinge: 'uMax', depth: '1' },
    ])
    const { left } = t.swept()
    expect(left.at(40, 25) - left.at(37, 25)).toBeGreaterThan(1)
    const found = t.found('floorStanding')
    expect(found.map((w) => w.planOperationId)).toEqual(t.ops().map((o) => o.id))
    for (const w of found) {
      const p = w.params as Record<string, number>
      expect(Math.abs(p['x']! - 40)).toBeLessThan(3)
      // 1.2 mm; over 1.5 before DF1636, whose last level at the low ends takes more of the fin
      expect(p['height']).toBeGreaterThan(1)
    }
  }, 120_000)

  it('a ridge, a shallow valley cut by the step, and one slope alone say nothing', async () => {
    const half = { at: [20, 25, 40, 50], hinge: 'uMin', angle: '3' } as const
    const other = { at: [60, 25, 40, 50], hinge: 'uMax', angle: '3' } as const
    for (const slopes of [
      [
        { ...half, hinge: 'uMax' },
        { ...other, hinge: 'uMin' },
      ],
      [half, other],
      [{ at: [40, 25, 80, 50], hinge: 'uMin' }],
    ] as const)
      expect((await plan('facing', slopes)).found('valleyCut')).toEqual([])
  }, 120_000)
})

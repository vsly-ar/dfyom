// @module-tag heavy
// DF1636: the closed low end of a sloped pocket. The clearing goes down to where its tool just
// fits, not only to the last of its equal steps, and what no tool reaches beside the walls is told
// with its size.
// One file of the slope*.test.ts family; the plan, the height field and the tools: slope.fixture.ts.
// Spec: docs/modes/sloped-floor.md#roughing-stepped-levels, docs/modes/safe-links.md#standing-material-df1115
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectOk } from '../../../shared/testing/result'
import { createInProcessWorkers } from '../../commands/jobs'
import { createToolpathCache } from '../../toolpath/cache'
import { ensureToolpath, planUpstream } from '../../toolpath/generate'
import { planOperationInputs } from '../inputs'
import { decorPlanOperationId } from './roughing'
import { ball, Field, port, sloped, toolOf } from './slope.fixture'

const G = Math.tan((15 * Math.PI) / 180)
/** 50 × 36 at (40, 25), 2 mm deep at v = 7, falling to the closed wall at v = 43. */
const POCKET = {
  center: ['40', '25'] as [string, string],
  length: '50',
  width: '36',
  depth: '2',
  angle: '15°',
}
const plane = (v: number) => -2 - G * (v - 7)

describe('the foot of a slope at a wall (DF1636)', () => {
  it('the clearing leaves no more at the low wall than its tool must', async () => {
    const { ops, update, feeds, toolpath } = await sloped([POCKET], [ball('6')])
    const id = ops()[0]!.id
    await update(id, {
      passes: [
        { type: 'clear', feeds: { overrides: { ...feeds.overrides, stepdown: '1.8' } } },
        { type: 'slope', feeds },
      ],
    })
    const field = new Field(0.1, [80, 50])
    let lowest = Infinity
    for (const one of [id, decorPlanOperationId(id, 'slope')]) {
      const tp = toolpath(one)
      expect(field.sweep(tp, toolOf(tp))).toBeLessThanOrEqual(1e-6)
    }
    for (let u = 20; u < 60; u += 0.5)
      for (let v = 8; v < 42.9; v += 0.1) lowest = Math.min(lowest, field.at(u, v) - plane(v))
    expect(lowest).toBeGreaterThanOrEqual(-0.02)
    // Ø 6 (and the walls' allowance on both sides) up the slope, plus the leave; it was 2.94
    const atWall = field.at(40, 42.85) - plane(42.85)
    expect(atWall).toBeLessThan(2.15)
    expect(atWall).toBeGreaterThan(6 * G)
  }, 180_000)

  it('what stands beside the walls is a note with its size', async () => {
    const toolpaths = createToolpathCache()
    const workers = createInProcessWorkers({ region2d: () => Ok(port) })
    const t = await sloped([POCKET], [ball('6')], undefined, {
      region2d: port,
      toolpaths,
      workers,
    } as never)
    const up = planUpstream(t.s.d.doc, t.planId, port)
    for (const i of expectOk(planOperationInputs(t.s.d.doc, t.planId, undefined, port)))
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
    const notes = t.warnings().filter((w) => w.rule === 'wallFoot')
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ code: 'plan.check', severity: 'info' })
    const { height, width } = notes[0]!.params as { height: number; width: number }
    expect(height).toBeGreaterThan(1.4)
    expect(height).toBeLessThan(3)
    expect(width).toBeGreaterThanOrEqual(1)
    expect(width).toBeLessThanOrEqual(3)
  }, 180_000)
})

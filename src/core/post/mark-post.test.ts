// @module-tag heavy
// DF234 LZ7: Design marks in a program: an outline traced and a disc hatched by the laser, in a
// setup that mills nothing (the laser leg's Z0) and beside a milled pocket.
// Docs: docs/modes/design-mark.md#plan, docs/modes/laser-passes.md
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { markPlan, type MarkPlan } from '../plan/laser-marks.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { MAX_LINE_BYTES } from './grbl/format'
import { headChanges, LEG_ZERO_TEXT } from './grbl/head-change'
import { beamOf, type Stroke } from './laser-check.fixture'
import { exportPlan } from './plan-export'

const region2d = nodeRegion2d()
const services = () => ({
  region2d,
  workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  toolpaths: createToolpathCache(),
})
const exportOf = (p: MarkPlan, opts: object = {}) =>
  exportPlan(p.s.d.doc, p.planId, services() as never, { setupId: p.topId, ...opts })
const laserPart = (lines: readonly string[]) =>
  `${lines.slice(lines.findIndex((l) => l.startsWith('(DFYOM HEAD CHANGE 1'))).join('\n')}\n`
/** From the spindle back to the beam (the fixture's offset: X - 45, Y + 2). */
const beam = (s: Stroke) => [s.from, s.to].map((v) => [v[0] - 45, v[1] + 2] as const)

describe('Design marks in a program (DF234 LZ7)', () => {
  it('golden: an outline and a filled disc, marks alone (the laser leg’s Z0)', async () => {
    const e = expectOk(await exportOf(await markPlan(), { firstToolLoaded: false }))
    await expect(laserPart(e.lines)).toMatchFileSnapshot('__golden__/laser/design-marks.nc')
    expect(e.lines).toContain(`(${LEG_ZERO_TEXT})`)
    expect(e.text).not.toMatch(/TOOL CHANGE|\bM3\b/)
    expect(beamOf(e.lines, { overscan: 1 }).violations).toEqual([])
    expect(headChanges(e.lines).isOk()).toBe(true)
    expect(e.lines.every((l) => Buffer.byteLength(l) <= MAX_LINE_BYTES)).toBe(true)
  })

  it('the beam stays on the marks: the rectangle’s outline and inside the disc', async () => {
    const { strokes } = beamOf(expectOk(await exportOf(await markPlan())).lines, { overscan: 1 })
    let outline = 0
    let disc = 0
    for (const s of strokes)
      for (const [x, y] of beam(s)) {
        const onRect =
          (Math.abs(Math.abs(x - 50) - 10) < 1e-3 && Math.abs(y - 30) <= 5 + 1e-3) ||
          (Math.abs(Math.abs(y - 30) - 5) < 1e-3 && Math.abs(x - 50) <= 10 + 1e-3)
        const inDisc = Math.hypot(x - 20, y - 20) <= 5 - 0.05 + 2e-3
        expect(onRect || inDisc, `${x}, ${y}`).toBe(true)
        if (onRect) outline++
        else disc++
      }
    expect(outline).toBeGreaterThan(0)
    expect(disc).toBeGreaterThan(0)
  })

  it('beside a milled pocket: the pocket first, the marks after it with its tool’s Z0', async () => {
    const e = expectOk(await exportOf(await markPlan({ pocket: true })))
    const at = (text: string) => e.lines.findIndex((l) => l.includes(text))
    expect(at('M3')).toBeGreaterThan(-1)
    expect(at('(Mark 1 - laser line)')).toBeGreaterThan(at('M3'))
    expect(at('(Mark 2 - laser fill)')).toBeGreaterThan(at('(Mark 1 - laser line)'))
    expect(e.lines).not.toContain(`(${LEG_ZERO_TEXT})`)
    expect(beamOf(e.lines, { overscan: 1 }).violations).toEqual([])
  })
})

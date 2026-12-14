// @module-tag heavy
// DF234 LZ6: laser line and laser fill in Plan: the passes, what they replace, their lines and
// their refusals. Doc: docs/modes/laser-passes.md
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { deg, feed, len, num } from '../library/library.fixture'
import { runCutMarks } from '../run/cut-marks'
import { runPlanHash } from '../run/plan-hash'
import { laserWorkPlan, type LaserWorkPlan } from './laser-marks.fixture'
import { laserMarks, laserMarksOf } from './laser-marks'
import { machiningDTO } from './passes/roughing'
import { loadPlan } from './plan'
import type { PlanDTO, PlanOperationDTO } from './plan.dto'
import { toolRuns } from './tool-runs'

const region2d = nodeRegion2d()
const LINE = { type: 'laserLine', params: { laserPreset: 'Marks' } }
const FILL = { type: 'laserFill', params: { laserPreset: 'Marks', lineInterval: '2' } }

const loaded = (p: LaserWorkPlan) => expectOk(loadPlan(p.s.d.doc, p.planId, 'test'))
const top = (p: LaserWorkPlan) => p.plan().setups.find((s) => s.id === p.topId)!
const passesOf = (p: LaserWorkPlan, design: string) =>
  top(p)
    .passes.filter((x) => x.targets.some((t) => t.op === p.op[design]))
    .map((x) => `${x.type}${x.enabled ? '' : ' off'}`)
/** The laser's work of the top setup, in order. */
const works = (p: LaserWorkPlan) => {
  const plan = loaded(p)
  const all = laserMarks(plan, region2d)
  return laserMarksOf(plan.dto.setups.find((s) => s.id === p.topId)!).map((o) => ({
    id: o.id,
    ...all.get(o.id)!,
  }))
}
const errors = (p: LaserWorkPlan) =>
  p
    .findings()
    .filter((f) => f.severity === 'error')
    .map((f) => f.rule)
const fails = (p: LaserWorkPlan, design: string, passes: object[], code: string) =>
  p.s.fail(
    'plan.operation.update',
    { planId: p.planId, planOperationId: p.op[design]!, passes },
    code as never,
  )

describe('laser passes instead of the cut (DF234 LZ6)', () => {
  it('a laser line switches the cut off, and the cut switches it off', async () => {
    const p = await laserWorkPlan()
    const before = passesOf(p, 'line1')
    await p.passes('line1', LINE)
    expect(passesOf(p, 'line1')).toContain('laserLine')
    expect(passesOf(p, 'line1')).toContain('engrave off')
    expect(errors(p)).toEqual([])
    await p.passes('line1', { type: 'engrave', enabled: true })
    expect(passesOf(p, 'line1')).toContain('laserLine off')
    expect(passesOf(p, 'line1')).toContain('engrave')
    // and without a laser pass it always cuts
    await p.passes('line1', { type: 'laserLine', enabled: true })
    await p.passes('line1', { type: 'laserLine', remove: true })
    expect(passesOf(p, 'line1')).toEqual(before)
  })

  it('the cut cannot be switched off without the laser', async () => {
    const p = await laserWorkPlan()
    const e = await fails(p, 'line1', [{ type: 'engrave', enabled: false }], 'plan.pass')
    expect(e.issues[0]!.rule).toBe('lastCut')
  })

  it('a fill is drawn on the floor beside the cut, or above it instead of the cut', async () => {
    const p = await laserWorkPlan()
    await p.passes('pocket1', FILL)
    expect(passesOf(p, 'pocket1')).toContain('clear')
    expect(works(p).map((w) => [w.id, w.surfaceZ])).toEqual([
      [`${p.op['pocket1']}_laserFill`, -8.5],
    ])
    await p.passes('pocket1', { type: 'clear', enabled: false })
    expect(works(p).map((w) => [w.id, w.surfaceZ])).toEqual([[p.op['pocket1'], -0.5]])
    expect(errors(p)).toEqual([])
  })

  it('a drawn operation is not milled: no toolpath, no tool run, no material taken', async () => {
    const p = await laserWorkPlan()
    const id = p.op['profile1']!
    const milled = () =>
      toolRuns(loaded(p).dto.setups.find((x) => x.id === p.topId)!.operations).flatMap((r) =>
        r.operations.map((o) => o.id),
      )
    expect(milled()).toContain(id)
    await p.passes('profile1', LINE)
    expect(milled()).not.toContain(id)
    const view = loaded(p)
    expect(view.part.operations.some((o) => o.id === 'profile1')).toBe(false)
    // the stored plan and its design copy keep it
    expect(p.plan().design.part.operations.some((o) => o.id === 'profile1')).toBe(true)
  })

  it('an operation that others start from keeps its cut', async () => {
    const p = await laserWorkPlan()
    // the pocket, the holes and the line start on the facing's floor
    await p.passes('facing1', FILL)
    await p.passes('facing1', { type: 'clear', enabled: false })
    expect(errors(p)).toContain('keepsCut')
    expect(works(p).every((w) => w.mark.isNone())).toBe(true)
  })

  it('is the last work of the setup, after the skin and in its own order', async () => {
    const p = await laserWorkPlan()
    await p.passes('pocket1', FILL)
    await p.passes('line1', LINE)
    const types = top(p).passes.map((x) => x.type)
    expect(types.slice(-2).toSorted()).toEqual(['laserFill', 'laserLine'])
  })

  it('a view of the view is the same', async () => {
    const p = await laserWorkPlan()
    await p.passes('pocket1', FILL)
    await p.passes('line1', LINE)
    const view = machiningDTO(p.plan())
    expect(machiningDTO(view)).toEqual(view)
  })

  it('takes no feeds of a tool', async () => {
    const p = await laserWorkPlan()
    const e = await fails(
      p,
      'line1',
      [{ ...LINE, feeds: { overrides: { feedRate: '100' } } }],
      'plan.pass',
    )
    expect(e.issues[0]!.rule).toBe('noFeeds')
  })

  it('is not offered where there is nothing to draw on', async () => {
    const p = await laserWorkPlan()
    await fails(p, 'drill1', [LINE], 'plan.pass')
    await fails(p, 'pocket1', [LINE], 'plan.pass')
    await fails(p, 'line1', [FILL], 'plan.pass')
  })

  it('a run never marks drawn work as cut, and a fill does not hold its pocket back', async () => {
    const p = await laserWorkPlan()
    await p.passes('pocket1', FILL)
    await p.passes('line1', LINE)
    const marks = (finished: string[]) =>
      runCutMarks(
        {
          planId: p.planId,
          setupId: p.topId,
          planHash: runPlanHash(p.plan(), p.topId),
          real: true,
          outcome: 'done',
          finished,
        } as never,
        p.plan(),
        p.s.part(),
      )
    const all = [p.op['pocket1']!, `${p.op['pocket1']}_laserFill`, p.op['line1']!]
    expect(marks(all)).toMatchObject({ kind: 'mark', units: ['pocket1'] })
    // stopped before the fill: the pocket is cut
    expect(marks([p.op['pocket1']!])).toMatchObject({ kind: 'mark', units: ['pocket1'] })
  })
})

describe('what a laser pass draws (DF234 LZ6)', () => {
  it('a line along its paths, an outline along its shape', async () => {
    const p = await laserWorkPlan()
    await p.passes('line1', LINE)
    const [w] = works(p)
    const tidy = w!.strokes.map((s) => s.map((q) => q.map((c) => Math.round(c * 1e3) / 1e3)))
    expect(tidy).toEqual([
      [
        [35, 12],
        [65, 12],
      ],
    ])
    await p.passes('profile1', LINE)
    const outline = works(p).find((x) => x.id === p.op['profile1'])!
    // the 84 x 44 outline with its 5 mm corners, not the tool's way beside it
    for (const q of outline.strokes.flat()) {
      expect(q[0]).toBeGreaterThanOrEqual(8 - 1e-6)
      expect(q[0]).toBeLessThanOrEqual(92 + 1e-6)
      expect(q[1]).toBeGreaterThanOrEqual(8 - 1e-6)
      expect(q[1]).toBeLessThanOrEqual(52 + 1e-6)
    }
    const length = outline.strokes.reduce(
      (n, [a, b]) => n + Math.hypot(b[0] - a[0], b[1] - a[1]),
      0,
    )
    expect(length).toBeCloseTo(2 * (74 + 34) + 2 * Math.PI * 5, 0)
  })

  it('a fill stays half a spot inside its area; the interval comes from the spot', async () => {
    const p = await laserWorkPlan({ laser: { spotSize: len('0.4') } })
    await p.passes('pocket1', { type: 'laserFill', params: { laserPreset: 'Marks' } })
    const [w] = works(p)
    expect(w!.mark.unwrap().fill!.interval).toBe(0.4)
    const xs = w!.strokes.flat().map((q) => q[0])
    const ys = w!.strokes.flat().map((q) => q[1])
    // the pocket is 40 x 25 at 50, 30
    expect(Math.min(...xs)).toBeCloseTo(30.2, 2)
    expect(Math.max(...xs)).toBeCloseTo(69.8, 2)
    expect(Math.min(...ys)).toBeGreaterThan(17.7 - 1e-3)
    expect(Math.max(...ys)).toBeLessThan(42.3 + 1e-3)
  })

  it('a fill of an area over the stock’s edge stops at the edge', async () => {
    const p = await laserWorkPlan({
      design: (s) =>
        s.run('design.pocket.add', {
          partId: s.partId,
          on: 'facing1.floor',
          shape: {
            kind: 'rectangle',
            center: ['0', '30'],
            length: '10',
            width: '10',
            cornerRadius: '3.5',
          },
          depth: '1',
        }),
    })
    await p.passes('pocket2', FILL)
    const [w] = works(p)
    const xs = w!.strokes.flat().map((q) => q[0])
    expect(Math.min(...xs)).toBeCloseTo(0, 6)
    expect(Math.max(...xs)).toBeCloseTo(4.95, 2)
  })

  it('a preset gives interval and angle, an entered one wins', async () => {
    const p = await laserWorkPlan({
      laser: {
        presets: [
          {
            name: 'Marks',
            power: num('40%'),
            speed: feed('600'),
            passes: 1,
            lineInterval: len('1.5'),
            angle: deg('90'),
          },
        ],
      },
    })
    await p.passes('pocket1', { type: 'laserFill', params: { laserPreset: 'Marks' } })
    const fill = () => works(p)[0]!.mark.unwrap().fill!
    expect([fill().interval, fill().angle]).toEqual([1.5, 90])
    await p.passes('pocket1', { type: 'laserFill', params: { angle: '30', lineInterval: '2' } })
    expect([fill().interval, fill().angle]).toEqual([2, 30])
  })

  it('the estimate counts acceleration: short rows take longer than their length says', async () => {
    const p = await laserWorkPlan()
    await p.passes('pocket1', {
      type: 'laserFill',
      params: { power: '50', speed: '3000', passes: '1', lineInterval: '1' },
    })
    const { toolpath, strokes } = works(p)[0]!.mark.unwrap()
    const burned = strokes.reduce((n, [a, b]) => n + Math.hypot(b[0] - a[0], b[1] - a[1]), 0)
    expect(toolpath.stats.estimatedSeconds).toBeGreaterThan((burned / 3000) * 60 * 1.1)
  })
})

describe('what a laser pass refuses (DF234 LZ6)', () => {
  const refused = async (
    rule: string,
    opts: Parameters<typeof laserWorkPlan>[0],
    design: string,
    ...passes: object[]
  ) => {
    const p = await laserWorkPlan(opts)
    await p.passes(design, ...passes)
    expect(errors(p)).toContain(rule)
    expect(works(p).every((w) => w.mark.isNone())).toBe(true)
    return p
  }

  it('noHead, unmeasured, noParams', async () => {
    await refused('noHead', { laser: null }, 'line1', LINE)
    await refused('unmeasured', { laser: { offset: undefined } }, 'line1', LINE)
    await refused('unmeasured', { laser: { focusBelowNose: undefined } }, 'pocket1', FILL)
    await refused('noParams', {}, 'line1', { type: 'laserLine' })
    await refused('noParams', {}, 'pocket1', { type: 'laserFill', params: { lineInterval: '2' } })
  })

  it('noInterval: without a spot size it is never made up', async () => {
    await refused('noInterval', { laser: { spotSize: undefined } }, 'pocket1', {
      type: 'laserFill',
      params: { laserPreset: 'Marks' },
    })
  })

  it('tooDense: a hatch that would take forever is not made', async () => {
    const started = performance.now()
    await refused('tooDense', {}, 'pocket1', {
      type: 'laserFill',
      params: { laserPreset: 'Marks', lineInterval: '0.0005' },
    })
    // counted before the lines are made: these would not fit in memory
    await refused('tooDense', {}, 'pocket1', {
      type: 'laserFill',
      params: { laserPreset: 'Marks', lineInterval: '0.0000001' },
    })
    expect(performance.now() - started).toBeLessThan(10_000)
  })

  it('laserInterval, laserOverscan: an interval of 0, an overscan below 0', async () => {
    const fill = (params: object) => ({ ...FILL, params: { ...FILL.params, ...params } })
    await refused('laserInterval', {}, 'pocket1', fill({ lineInterval: '0' }))
    await refused('laserOverscan', {}, 'pocket1', fill({ overscan: '-1' }))
  })

  it('toolInTheWay, and taking the tool out clears it', async () => {
    const p = await laserWorkPlan()
    await p.passes('line1', LINE)
    const last = top(p)
      .operations.filter((o) => o.id !== p.op['line1'])
      .at(-1)!.id
    await p.s.run('plan.operation.update', {
      planId: p.planId,
      planOperationId: last,
      stickout: '44.5',
    })
    expect(errors(p)).toContain('toolInTheWay')
    await p.passes('line1', { type: 'laserLine', params: { toolOut: 'on' } })
    expect(errors(p)).toEqual([])
  })

  it('cutToo, throughFill: never drawn beside a cut that takes it away', async () => {
    const p = await laserWorkPlan()
    await p.passes('line1', LINE)
    await p.passes('pocket1', FILL)
    // the commands switch the cut off; a file or a changed design can still hold both
    const stored = p.plan()
    const both = {
      ...stored,
      setups: stored.setups.map((s) => ({
        ...s,
        passes: s.passes.map((q) => (q.type === 'engrave' ? { ...q, enabled: true } : q)),
      })),
      design: {
        ...stored.design,
        part: {
          ...stored.design.part,
          operations: stored.design.part.operations.map((o) =>
            o.id === 'pocket1' && o.kind === 'pocket' ? { ...o, through: true } : o,
          ),
        },
      },
    } as PlanDTO
    const refused = (plan: PlanDTO) =>
      machiningDTO(plan).setups.flatMap((s) =>
        (s.operations as readonly PlanOperationDTO[]).flatMap((o) => o.laser?.refused ?? []),
      )
    expect(refused(stored)).toEqual([])
    expect(refused(both).toSorted()).toEqual(['cutToo', 'throughFill'])
    const { doc } = p.s.d
    const edited = { ...doc, plans: { ...doc.plans, [p.planId]: both } }
    const marks = laserMarks(expectOk(loadPlan(edited, p.planId, 'test')), region2d)
    expect([...marks.values()].flatMap((m) => m.findings.map((f) => f.rule))).toContain('cutToo')
    expect(marks.get(`${p.op['line1']}_laserLine`)!.mark.isNone()).toBe(true)
  })

  it('clampInTheWay: the overscan runs into a clamp that the lines pass', async () => {
    const p = await laserWorkPlan({ laser: { focusDistance: len('5') } })
    const hits = async (overscan: string) => {
      await p.passes('pocket1', { ...FILL, params: { ...FILL.params, overscan } })
      return errors(p).includes('clampInTheWay')
    }
    await p.s.run('plan.workholding.set', {
      planId: p.planId,
      setupId: p.topId,
      items: [
        { kind: 'toeClamp', edge: 'uMin', at: '30', width: '20', grip: '3', reach: '18', top: '8' },
      ],
    })
    expect(await hits('0')).toBe(false)
    expect(await hits('20')).toBe(true)
  })

  it('outsideReach: the overscan counts too, on a placed stock', async () => {
    const p = await laserWorkPlan({
      machine: { travel: { x: len('125'), y: len('100'), z: len('100') } },
    })
    await p.s.run('plan.setup.update', {
      planId: p.planId,
      setupId: p.topId,
      placement: { x: '0' },
    })
    const beyond = () => p.findings().filter((f) => f.rule === 'outsideReach').length
    await p.passes('pocket1', { ...FILL, params: { ...FILL.params, overscan: '1' } })
    const before = beyond()
    await p.passes('pocket1', { ...FILL, params: { ...FILL.params, overscan: '40' } })
    expect(beyond()).toBe(before + 1)
  })

  it('a deep floor without the nozzle height warns: the module may reach into the pocket', async () => {
    const p = await laserWorkPlan()
    await p.passes('pocket1', FILL)
    expect(p.findings().map((f) => f.rule)).toContain('nozzleUnchecked')
  })
})

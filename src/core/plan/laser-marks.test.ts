// @module-tag heavy
// DF234 LZ4: laser witness marks in Plan: the pass, its place, its values, and one test per check
// of docs/modes/alignment.md#laser-witness-marks.
import { describe, expect, it } from 'vitest'
import { len, num } from '../library/library.fixture'
import { laserPlan, type LaserPlan } from './laser-marks.fixture'
import { isLaserMark, milledOperations } from './aids'
import { laserMarks, millingPlan } from './laser-marks'
import { loadPlan } from './plan'
import { planOperationInputs } from './inputs'
import { toolStickout } from './stickout'
import { toolRuns } from './tool-runs'
import { expectOk } from '../../shared/testing/result'

const loaded = (p: LaserPlan) => expectOk(loadPlan(p.s.d.doc, p.planId, 'test'))
const marksOf = (p: LaserPlan) => p.marks.map((id) => laserMarks(loaded(p)).get(id)!)
const setupOf = (p: LaserPlan) => p.plan().setups.find((x) => x.id === p.setupId)!
/** The error rules of the plan's laser findings. */
const errors = (p: LaserPlan) => [
  ...new Set(
    p
      .findings()
      .filter((f) => f.code === 'plan.laser' && f.severity === 'error')
      .map((f) => f.rule),
  ),
]
const setAid = (p: LaserPlan, id: string, aid: object) =>
  p.s.run('plan.aid.set', { planId: p.planId, planOperationId: id, aid })
/** No move of the mark, so nothing can be exported with a guess. */
const none = (p: LaserPlan) => marksOf(p).every((m) => m.mark.isNone())

describe('laser marks in the plan (DF234 LZ4)', () => {
  it('are drawn last by their own pass, without a tool, and the other setup aligns on them', async () => {
    const p = await laserPlan()
    const setup = setupOf(p)
    const own = setup.operations.filter(isLaserMark)
    expect(own.map((o) => o.id)).toEqual(p.marks)
    expect(setup.operations.slice(-2)).toEqual(own)
    for (const o of own) {
      expect(o.tool).toBeUndefined()
      const passes = setup.passes.filter((x) => x.targets.some((t) => t.op === o.id))
      expect(passes.map((x) => [x.type, x.feeds])).toEqual([['laserMark', undefined]])
    }
    expect(setup.passes.slice(-2).map((x) => x.type)).toEqual(['laserMark', 'laserMark'])
    expect(p.findings().filter((f) => f.severity === 'error')).toEqual([])
    expect(p.plan().setups[1]!.alignment).toHaveLength(2)
  })

  it('stay last when an operation is moved behind them', async () => {
    const p = await laserPlan()
    await p.s.run('plan.aid.set', {
      planId: p.planId,
      setupId: p.setupId,
      aid: { kind: 'registrationHole', center: ['8', '8'], diameter: '6' },
    })
    const ops = setupOf(p).operations
    expect(ops.slice(-2).map((o) => o.id)).toEqual(p.marks)
  })

  it('never reach the milling: no input, no tool run, the milled plan as without them', async () => {
    const p = await laserPlan()
    const plan = loaded(p)
    expect(plan.operations.some(isLaserMark)).toBe(false)
    const setup = plan.setups.find((x) => x.id === p.setupId)!
    expect(milledOperations(setup)).toHaveLength(setup.operations.length - 2)
    expect(toolRuns(setup.operations).flatMap((r) => r.operations.map((o) => o.id))).toEqual(
      milledOperations(setup).map((o) => o.id),
    )
    const milled = millingPlan(plan)
    expect(milled.setups.flatMap((x) => x.operations).some(isLaserMark)).toBe(false)
    expect(milled.setups.flatMap((x) => x.passes).some((x) => x.type === 'laserMark')).toBe(false)
    const without = await laserPlan({ marks: false })
    const bare = loaded(without)
    expect(millingPlan(bare) === bare).toBe(true)
  })

  it('a mark that cannot run never blocks a milled toolpath', async () => {
    const p = await laserPlan({ laser: null })
    expect(errors(p)).toEqual(['noHead'])
    const ids = setupOf(p).operations.map((o) => o.id)
    expect(
      expectOk(planOperationInputs(p.s.d.doc, p.planId, ids)).map((i) => i.planOperationId),
    ).toEqual(ids.filter((id) => !p.marks.includes(id)))
  })

  it('a spot is a cross of its size, a line ends at the stock', async () => {
    const p = await laserPlan()
    // the placed marks are lines across the stock edge at Y 0 and Y 60
    const [a, b] = marksOf(p)
    expect(a!.strokes).toEqual([
      [
        [10, 4],
        [10, 0],
      ],
    ])
    expect(b!.strokes).toEqual([
      [
        [90, 56],
        [90, 60],
      ],
    ])
    const r = (await p.s.run('plan.aid.set', {
      planId: p.planId,
      setupId: p.setupId,
      aid: { kind: 'witnessMark', at: ['20', '30'], head: 'laser', markDiameter: '4' },
    })) as { planOperationIds: string[] }
    const spot = laserMarks(loaded(p)).get(r.planOperationIds[0]!)!
    expect(spot.strokes).toEqual([
      [
        [18, 30],
        [22, 30],
      ],
      [
        [20, 28],
        [20, 32],
      ],
    ])
  })

  it('moves the spindle by the offset and the tip by focus minus stickout', async () => {
    const p = await laserPlan()
    const m = marksOf(p)[0]!.mark.unwrap()
    // the bottom facing took 0.5 mm off the whole face
    expect(m.surfaceZ).toBe(-0.5)
    expect(m.focusZ).toBe(14.5) // -0.5 + 45 - 30
    expect(m.travelZ).toBe(25) // clearance 10 + (45 - 30)
    const moves = m.toolpath.passes.flatMap((x) => x.moves)
    expect(moves.map((v) => [v.kind, 'to' in v ? v.to : []])).toEqual([
      ['rapid', [55, 2, 25]], // 10 + 45, 4 - 2
      ['rapid', [55, 2, 14.5]],
      ['line', [55, -2, 14.5]],
      ['rapid', [55, -2, 25]],
    ])
  })

  it('takes the preset, entered values win, every run lowers the focus', async () => {
    const p = await laserPlan({
      params: { laserPreset: 'Marks', power: '25', passes: '2', zStepPerPass: '0.1' },
    })
    const m = marksOf(p)[0]!.mark.unwrap()
    expect(m.params).toMatchObject({ power: 0.25, s: 250, speed: 300, passes: 2, zStep: 0.1 })
    const cuts = m.toolpath.passes.flatMap((x) => x.moves).filter((v) => v.kind === 'line')
    expect(cuts.map((v) => v.to)).toEqual([
      [55, -2, 14.5],
      [55, 2, 14.4],
    ])
    // no feed move ever changes Z
    expect(cuts.every((v) => v.feed === 300)).toBe(true)
  })

  it('a mark switches between the V-bit and the laser', async () => {
    const p = await laserPlan()
    const id = p.marks[0]!
    await setAid(p, id, { head: 'spindle' })
    const setup = setupOf(p)
    expect(setup.operations.find((o) => o.id === id)!.aid).not.toHaveProperty('head')
    expect(setup.passes.find((x) => x.targets[0]!.op === id)!.type).toBe('mark')
    // the V-bit's mark goes before the laser's
    expect(setup.operations.at(-1)!.id).toBe(p.marks[1])
    await setAid(p, id, { head: 'laser' })
    expect(setupOf(p).passes.find((x) => x.targets[0]!.op === id)!.type).toBe('laserMark')
  })

  it('keeps its one pass on: there is no mark without it', async () => {
    const p = await laserPlan()
    const e = await p.s.failWith(
      'plan.operation.update',
      { planId: p.planId, planOperationId: p.marks[0]!, passes: [{ enabled: false }] },
      'plan.pass',
    )
    expect(e.issues?.[0]?.rule).toBe('lastCut')
  })
})

describe('laser mark checks (DF234 LZ4)', () => {
  it('noHead: a machine without a laser', async () => {
    const p = await laserPlan({ laser: null })
    expect(errors(p)).toEqual(['noHead'])
    expect(none(p)).toBe(true)
  })

  it.each([
    ['offset', { offset: undefined }, 'offset'],
    ['focus height', { focusBelowNose: undefined }, 'focusBelowNose'],
    ['both', { offset: undefined, focusBelowNose: undefined }, 'offset,focusBelowNose'],
  ])('unmeasured: an unset %s is refused, never 0', async (_, laser, missing) => {
    const p = await laserPlan({ laser })
    expect(errors(p)).toEqual(['unmeasured'])
    expect(p.findings().find((f) => f.rule === 'unmeasured')!.params!['missing']).toBe(missing)
    expect(none(p)).toBe(true)
  })

  it('a measured 0 is a value', async () => {
    const p = await laserPlan({ laser: { offset: { x: len('0'), y: len('0') } } })
    expect(errors(p)).toEqual([])
  })

  it('noParams: power and speed are never made up', async () => {
    const p = await laserPlan({ params: { passes: '1' } })
    expect(errors(p)).toEqual(['noParams'])
    expect(none(p)).toBe(true)
  })

  it('unknownPreset: a name the laser does not have', async () => {
    const p = await laserPlan({ params: { laserPreset: 'Steel', power: '50', speed: '600' } })
    expect(errors(p)).toEqual(['unknownPreset'])
  })

  it('laserRange: S outside the laser’s range', async () => {
    const p = await laserPlan({
      laser: { control: { maxS: num('1000'), minS: num('100') } },
      params: { power: '5', speed: '300' },
    })
    expect(errors(p)).toEqual(['laserRange'])
  })

  it('laserStep: a focus rising per run is refused: the way checks go by the last run', async () => {
    const up = (stickout: string) =>
      laserPlan({
        stickout,
        params: { power: '60', speed: '300', passes: '3', zStepPerPass: '-5' },
      })
    // the tool in the way of the first run (stickout 44) does not pass by a step up
    expect(none(await up('44'))).toBe(true)
    const p = await up('40')
    expect(errors(p)).toEqual(['laserStep'])
    expect(marksOf(p)[0]!.findings).toMatchObject([
      { rule: 'laserStep', field: 'strategy.zStepPerPass' },
    ])
    expect(none(p)).toBe(true)
  })

  it('scales the power to the laser’s max S', async () => {
    const p = await laserPlan({ laser: { control: { maxS: num('255'), minS: num('0') } } })
    expect(marksOf(p)[0]!.mark.unwrap().params.s).toBe(153)
  })

  it('a tool without a set stickout counts with its recommended one (DF945)', async () => {
    const p = await laserPlan({ stickout: null })
    expect(errors(p)).toEqual([])
    const { tool } = marksOf(p)[0]!.mark.unwrap()
    const plan = expectOk(loadPlan(p.s.d.doc, p.planId, 'test'))
    expect(tool.stickout).toBe(toolStickout(plan, tool.snapshotId, undefined).unwrap().recommended)
  })

  it('noZero: no cut before the marks', async () => {
    const p = await laserPlan()
    const ids = milledOperations(setupOf(p)).flatMap((o) => o.designOperationIds)
    await p.s.run('design.part.update', { partId: p.s.partId, alreadyCut: ids })
    await p.s.run('project.apply', {})
    expect(errors(p)).toEqual(['noZero'])
  })

  it('toolInTheWay: names the longest stickout, and taking the tool out clears it', async () => {
    const p = await laserPlan({ stickout: '44' })
    expect(errors(p)).toEqual(['toolInTheWay'])
    const f = p.findings().find((x) => x.rule === 'toolInTheWay')!
    // nose 44.5 above the old face, the stock -0.5, 2 mm kept
    expect(f.params!['maxStickout']).toBe(43)
    expect(f.message).toContain('take the tool out')
    for (const id of p.marks) await setAid(p, id, { toolOut: true })
    expect(errors(p)).toEqual([])
    expect(marksOf(p)[0]!.mark.unwrap().toolOut).toBe(true)
  })

  it('headInTheWay: a focus that puts the nose on the stock', async () => {
    const p = await laserPlan({ laser: { focusBelowNose: len('1') }, aid: { toolOut: true } })
    expect(errors(p)).toContain('headInTheWay')
  })

  it('clampInTheWay: a clamp as high as the nozzle beside the mark', async () => {
    const p = await laserPlan({ laser: { focusDistance: len('5') } })
    expect(errors(p)).toEqual([])
    await p.s.run('plan.workholding.set', {
      planId: p.planId,
      setupId: p.setupId,
      items: [
        { kind: 'toeClamp', edge: 'vMin', at: '20', width: '20', grip: '5', reach: '18', top: '8' },
      ],
    })
    expect(errors(p)).toContain('clampInTheWay')
  })

  it('zHeadroom: the laser’s way over the stock against the Z travel', async () => {
    const machine = { noseToTable: len('80'), spoilboardThickness: len('12') }
    const of = async (laser: object) => {
      const p = await laserPlan({ machine, laser })
      return p
        .findings()
        .filter((f) => f.rule === 'zHeadroom' && p.marks.includes(f.planOperationId ?? ''))
    }
    // tip at home: 80 - 12 - 20 - 30 = 18 mm; the laser travels at 25 mm, the milling at 10
    const found = await of({})
    expect(found).toHaveLength(2)
    expect(found[0]!.message).toContain('IR 2 W over Flat 6')
    // the nozzle 25 mm above its focus: it passes the stock at the milling's clearance
    expect(await of({ focusDistance: len('25') })).toEqual([])
  })

  it('outsideReach: the spindle beside the marks leaves the travel of a placed stock', async () => {
    // the beam is 45 mm left of the spindle: marks at X 10 and 90 put the spindle at 55 and 135
    const p = await laserPlan({
      machine: { travel: { x: len('120'), y: len('100'), z: len('100') } },
    })
    await p.s.run('plan.setup.update', {
      planId: p.planId,
      setupId: p.setupId,
      placement: { x: '5' },
    })
    const f = p
      .findings()
      .filter((x) => x.rule === 'outsideReach' && p.marks.includes(x.planOperationId ?? ''))
    expect(f.map((x) => x.planOperationId)).toEqual([p.marks[1]])
  })

  it('an agent sets it: refusals of plan.aid.set and of tool values', async () => {
    const p = await laserPlan()
    const { s, planId, setupId } = p
    const hole = { kind: 'registrationHole', center: ['8', '8'] }
    for (const aid of [
      { ...hole, head: 'laser' },
      { kind: 'witnessMark', at: ['8', '8'], toolOut: true },
      { kind: 'witnessMark', at: ['8', '8'], head: 'laser', markDepth: '1' },
    ]) {
      const e = await s.failWith('plan.aid.set', { planId, setupId, aid }, 'plan.aid')
      expect(e.issues?.[0]?.rule).toBe('notForKind')
    }
    const planOperationId = p.marks[0]!
    const tool = await s.failWith(
      'plan.tool.assign',
      { planId, planOperationId, toolLibraryItemId: s.tools.flat6 },
      'plan.aid',
    )
    expect(tool.issues?.[0]?.rule).toBe('laserMark')
  })
})

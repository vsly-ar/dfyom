// @module-tag heavy
// DF234 LZ7: a Design mark in the plan: no tool, one laser pass (a line or a fill by its `fill`),
// in the laser's lane; a setup of marks alone takes Z0 with the laser leg (DF831).
// Doc: docs/modes/design-mark.md#plan
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { markPlan, type MarkPlan } from './laser-marks.fixture'
import { laserMarks, zeroToolOf } from './laser-marks'
import { loadPlan } from './plan'
import { planSetup } from './plan.fixture'

const loaded = (p: MarkPlan) => expectOk(loadPlan(p.s.d.doc, p.planId, 'test'))
const passesOf = (p: MarkPlan, design: string) =>
  p
    .plan()
    .setups.flatMap((s) => s.passes)
    .filter((x) => x.targets.some((t) => t.op === p.op[design]))
const errors = (p: MarkPlan) =>
  p
    .findings()
    .filter((f) => f.severity === 'error')
    .map((f) => `${f.rule}: ${f.message}`)

describe('a mark in the plan (DF234 LZ7)', () => {
  it('no tool; its one pass a laser line or a laser fill; no errors', async () => {
    const p = await markPlan()
    const setup = p.plan().setups[0]!
    expect(p.plan().setups).toHaveLength(1)
    expect(setup.operations.every((o) => o.tool === undefined)).toBe(true)
    expect(passesOf(p, 'mark1').map((x) => [x.type, x.enabled])).toEqual([['laserLine', true]])
    expect(passesOf(p, 'mark2').map((x) => [x.type, x.enabled])).toEqual([['laserFill', true]])
    expect(errors(p)).toEqual([])
    expect(p.findings().some((f) => /tool/i.test(f.rule))).toBe(false)
  })

  it('marks alone: the laser leg takes Z0, the focus on the surface', async () => {
    const p = await markPlan()
    const plan = loaded(p)
    expect(zeroToolOf(plan, plan.setups[0]!)).toMatchObject({ tool: { zeroing: 'leg' } })
    const marks = laserMarks(plan)
    const m1 = marks.get(p.op['mark1']!)!.mark.unwrap()
    expect(m1.focusZ).toBe(0)
    expect(marks.get(p.op['mark2']!)!.mark.isSome()).toBe(true)
  })

  it('beside a milled pocket: drawn after it, Z0 from its tool', async () => {
    const p = await markPlan({ pocket: true })
    const ops = p.plan().setups[0]!.operations
    expect(ops.map((o) => o.designOperationIds[0])).toEqual(['pocket1', 'mark1', 'mark2'])
    const plan = loaded(p)
    const m = laserMarks(plan).get(p.op['mark1']!)!.mark.unwrap()
    expect(m.tool.zeroing).toBeUndefined()
    // the pocket's tool (stickout 25) at the surface: the nose 25 above, the focus 45 below it
    expect(m.focusZ).toBe(45 - 25)
    expect(errors(p)).toEqual([])
  })

  it('a Design fill change switches the pass at Apply and keeps its values', async () => {
    const p = await markPlan()
    await p.passes('mark1', { params: { power: '40', speed: '500' } })
    await p.s.run('design.mark.update', { partId: p.s.partId, operationId: 'mark1', fill: true })
    await p.s.run('project.apply', {})
    expect(passesOf(p, 'mark1')).toMatchObject([
      {
        type: 'laserFill',
        enabled: true,
        params: { laserPreset: 'Marks', power: 40, speed: { source: '500' } },
      },
    ])
    await p.passes('mark1', { params: { lineInterval: '1' } })
    expect(errors(p)).toEqual([])
    // and back: a fill's own values are left behind
    await p.s.run('design.mark.update', { partId: p.s.partId, operationId: 'mark1', fill: false })
    await p.s.run('project.apply', {})
    const [line] = passesOf(p, 'mark1')
    expect(line!.type).toBe('laserLine')
    expect(line!.params).not.toHaveProperty('lineInterval')
  })

  it('its laser pass is kept: not removed, no other type, no milling pass', async () => {
    const p = await markPlan()
    const rule = async (pass: object) =>
      (
        await p.s.fail(
          'plan.operation.update',
          { planId: p.planId, planOperationId: p.op['mark1']!, passes: [pass] },
          'plan.pass',
        )
      ).issues.map((i) => i.rule)
    expect(await rule({ remove: true })).toEqual(['lastCut'])
    expect(await rule({ type: 'laserFill' })).toEqual(['notForOperation'])
    expect(await rule({ type: 'engrave' })).toEqual(['notForOperation'])
    // off: the operation is switched off in the plan instead
    expect(await rule({ enabled: false })).toEqual(['lastCut'])
  })

  it('without a laser head: a finding, not a tool', async () => {
    const s = await planSetup({ part: false })
    await s.run('design.mark.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '20', width: '10' },
    })
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId })
    expect(s.plan(planId).setups[0]!.operations.every((o) => o.tool === undefined)).toBe(true)
    const warnings = (
      s.query('plan.warning.list', { planId }) as {
        warnings: { code: string; rule: string; severity: string }[]
      }
    ).warnings
    expect(
      warnings.filter((w) => w.severity === 'error').map((w) => `${w.code}.${w.rule}`),
    ).toEqual(['plan.laser.noHead'])
  })
})

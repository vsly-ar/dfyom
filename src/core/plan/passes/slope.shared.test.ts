// @module-tag heavy
// DF1207: a slope beside a flat pocket cut before it, with a deeper pocket across it cut between
// its clearing and its finish: the finish takes the whole slope in that order too, "Share where
// safe" leaves no slope between the passes of the pocket it falls into, and the shared program
// exports as the separate one does.
// One file of the slope*.test.ts family; the plan, the height field and the tools: slope.fixture.ts.
// Spec: docs/modes/sloped-floor.md#beside-an-earlier-cut-df1110
import { describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { uiSource } from '../../commands/testing'
import { createInProcessWorkers } from '../../commands/jobs'
import { exportPlan } from '../../post/plan-export'
import { createToolpathCache } from '../../toolpath/cache'
import type { PassDTO } from '../plan.dto'
import { Field, port, sloped, vbit } from './slope.fixture'

const CELL = 0.1
// a channel 6 deep (u 25 … 55); a 45° slope 6 wide into it (u 55 … 61), narrower than the tool and
// its allowance; a pocket 9 deep across both (u 50 … 66, v 19 … 31)
const across = { from: 19, to: 31 }
const part = async () => {
  const services = {
    region2d: port,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(port) }),
  }
  const plan = await sloped(
    [
      { center: ['40', '25'], length: '30', width: '60', depth: '6' },
      {
        center: ['58', '25'],
        length: '6',
        width: '60',
        depth: '0',
        angle: '45°',
        hinge: 'uMax',
      },
      { center: ['58', '25'], length: '16', width: String(across.to - across.from), depth: '9' },
    ],
    [vbit('6.35', '90°')],
    undefined,
    services as never,
  )
  const setup = () => plan.s.plan(plan.planId).setups[0]!
  const passes = (types: readonly PassDTO['type'][]) =>
    setup()
      .passes.filter((p) => types.includes(p.type))
      .map((p) => [p.type, p.targets.map((t) => plan.ops().findIndex((o) => o.id === t.op))])
  const program = async () => {
    const e = expectOk(
      await exportPlan(plan.s.d.doc, plan.planId, services as never, { setupId: setup().id }),
    )
    return e.warnings.map((w) => w.rule)
  }
  return { ...plan, setup, passes, program }
}

describe('a slope beside a flat pocket, with a pocket across it cut before its finish (DF1207)', () => {
  it('the finish takes the whole slope, over the pocket across it or not', async () => {
    const { chain } = await part()
    const all = chain(true)
    expect(all).toHaveLength(4)
    const field = new Field(CELL, [80, 50])
    for (const o of all) expect(field.sweep(o.tp, o.cutter)).toBeLessThanOrEqual(0.02)
    let left = 0
    let below = 0
    for (let u = 55.05; u < 61; u += CELL)
      for (let v = 0.05; v < 50; v += CELL) {
        if (v > across.from - CELL && v < across.to + CELL) continue
        const plane = u - 61
        left = Math.max(left, field.at(u, v) - plane)
        below = Math.max(below, plane - field.at(u, v))
      }
    expect(left).toBeLessThanOrEqual(0.05)
    expect(below).toBeLessThanOrEqual(0.05)
  })

  it('Share where safe keeps the pocket it falls into whole before it, and exports as separate', async () => {
    const { s, planId, setup, passes, program } = await part()
    const separate = await program()
    expect(separate).not.toContain('floorStanding')
    await s.run('plan.setup.update', { planId, setupId: setup().id, passOrder: 'share' })
    expect(passes(['clear', 'walls'])).toEqual([
      ['clear', [0]],
      ['walls', [0]],
      ['clear', [1, 2]],
      ['walls', [1, 2]],
    ])
    expect(await program()).toEqual(separate)
    // the same by hand: a join that would leave the pocket's walls for later
    const own = setup().passes
    const clear = (op: string) =>
      own.find((p) => p.type === 'clear' && p.targets.some((t) => t.op === op))!.id
    const [flat, slope] = setup().operations.map((o) => o.id) as [string, string]
    const refused = expectErrCode(
      await s.d.dispatch(
        'plan.operation.update',
        { planId, planOperationId: slope, passes: [{ id: clear(slope), join: clear(flat) }] },
        uiSource(),
      ),
      'plan.pass',
    )
    expect(refused.issues[0]!.rule).toBe('dependency')
    // By operation takes the shared passes apart, and so does separating them
    const apart = [0, 1, 2].flatMap((k) => [
      ['clear', [k]],
      ['walls', [k]],
    ])
    await s.run('plan.setup.update', { planId, setupId: setup().id, passOrder: 'byOperation' })
    expect(passes(['clear', 'walls'])).toEqual(apart)
    await s.run('plan.setup.update', { planId, setupId: setup().id, passOrder: 'share' })
    const both = setup().passes.filter((p) => p.targets.length > 1)
    await s.run('plan.setup.update', {
      planId,
      setupId: setup().id,
      separate: both.map((p) => p.id),
    })
    expect(passes(['clear', 'walls'])).toEqual(apart)
  })
})

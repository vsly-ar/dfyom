// @module-tag heavy
// DF1160: a pass that cuts nothing (the walls of an open sloped pocket whose slope finish takes
// them), cut apart from its operation's clearing, has no section in the program; the simulation
// counts the same sections, and a start there or past it goes on with what is cut next.
// Spec: docs/modes/sloped-floor.md#walls-only-at-walls-df1152
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { sloped, vbit } from '../plan/passes/slope.fixture'
import { loadMachiningPlan } from '../plan/plan'
import { planSimInput } from '../plan/sim/job'
import { createToolpathCache } from '../toolpath/cache'
import { exportPlan, type PlanExportOptions } from './plan-export'

const region2d = nodeRegion2d()

/** An open sloped pocket (no wall) and a flat one: both cleared, then their walls, then the slope. */
async function apart() {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const x = await sloped(
    [
      {
        center: ['40', '6'],
        length: '90',
        width: '12.02',
        depth: '1',
        angle: '45°',
        hinge: 'vMax',
      },
      { center: ['40', '36'], length: '24', width: '16', depth: '3' },
    ],
    [vbit('6', '90°')],
    undefined,
    svc,
  )
  const [open, flat] = x.ops().map((o) => o.id) as [string, string]
  await x.update(open, {
    passes: [
      { type: 'clear', feeds: { overrides: { ...x.feeds.overrides, stepdown: '2' } } },
      { type: 'slope', enabled: true, feeds: x.feeds },
    ],
  })
  await x.update(flat, { passes: [{ type: 'clear', feeds: x.feeds }] })
  const setup = x.s.plan(x.planId).setups[0]!
  const ids = setup.passes.map((p) => p.id)
  const rest = ids.filter((id) => !/\.(clear|walls)$/.test(id))
  const order = [`${open}.clear`, `${flat}.clear`, `${open}.walls`, `${flat}.walls`, ...rest]
  expect([...order].sort()).toEqual([...ids].sort())
  await x.s.run('plan.setup.update', { planId: x.planId, setupId: setup.id, passOrder: order })
  const run = (opts: PlanExportOptions = {}) => exportPlan(x.s.d.doc, x.planId, svc as never, opts)
  const comments = (lines: readonly string[]) =>
    lines.filter((l) => /^\(Pocket \d( - [A-Za-z ]+)?\)$/.test(l))
  return { x, open, flat, order, setupId: setup.id, run, comments, svc }
}

describe('a section that cuts nothing (DF1160)', () => {
  it('is not linked: the way past it is the one before it, across, then down (DF1397)', async () => {
    const { x, run, setupId } = await apart()
    await x.s.run('plan.setup.update', { planId: x.planId, setupId, clampHeight: '0 mm' })
    const e = expectOk(await run())
    // two pockets, one tool run each way: every way between two sections is a link
    expect(e.lowLinks).toBeGreaterThan(0)
    const at = { X: 0, Y: 0, Z: 50 }
    for (const line of e.lines) {
      if (/^[(%]/.test(line) || line.includes('G53')) continue
      const to = { ...at }
      for (const [, k, v] of line.matchAll(/([XYZ])(-?[\d.]+)/g)) to[k as 'X'] = Number(v)
      if (to.Z < at.Z && at.Z > 0)
        expect(Math.hypot(to.X - at.X, to.Y - at.Y), line).toBeLessThan(5)
      Object.assign(at, to)
    }
  })

  it('has no header line, no operation and no pass row; the simulation counts the same', async () => {
    const { x, open, flat, run, comments, setupId } = await apart()
    const e = expectOk(await run())
    expect(comments(e.lines)).toEqual([
      '(Pocket 1 - Clearing)',
      '(Pocket 2 - Clearing)',
      '(Pocket 2 - Walls)',
      '(Pocket 1 - Slope finish)',
    ])
    expect(e.operationLines.map((o) => o.planOperationId).slice(0, 3)).toEqual([open, flat, flat])
    expect(e.passes.map((p) => p.id)).not.toContain(`${open}.walls`)
    // the simulation plays the same passes in the same order
    const toolpathOf = (planOperationId: string) =>
      x.s.query('plan.toolpath.get', { planId: x.planId, planOperationId }) as never
    const dto = x.s.plan(x.planId)
    const sim = planSimInput(
      expectOk(loadMachiningPlan(dto, 'mm', 'test')),
      dto,
      { kind: 'setup', setupId },
      toolpathOf,
    )
    if (sim.kind !== 'ready') throw new Error(JSON.stringify(sim))
    const inTurn = (ids: readonly (string | undefined)[]) =>
      ids.filter((id, i) => id !== undefined && id !== ids[i - 1])
    expect(inTurn(sim.job.units.map((u) => u.passId))).toEqual(
      inTurn([...e.linePasses].flatMap((k) => (k < 0 ? [] : [e.passes[k]!.id]))),
    )
  }, 120_000)

  it('a start past it does not ask for it; one at it starts at what is cut next', async () => {
    const { open, flat, order, run, comments } = await apart()
    const after = ['(Pocket 2 - Walls)', '(Pocket 1 - Slope finish)']
    // as the record proves it: every pass the program cut before
    const earlier = { proven: new Set([open, `${open}.clear`, `${flat}.clear`]) }
    const past = expectOk(await run({ resumeFrom: `${flat}.walls`, earlier }))
    expect(comments(past.lines)).toEqual(after)
    expect(past.warnings.filter((w) => w.rule === 'earlierUnfinished')).toEqual([])
    // the clearing of the open pocket is all of it: its walls stand nowhere
    const passes = { proven: new Set([`${open}.clear`, `${flat}.clear`]) }
    const only = expectOk(await run({ resumeFrom: `${flat}.walls`, earlier: passes }))
    expect(only.text).toBe(past.text)
    const at = expectOk(await run({ resumeFrom: `${open}.walls`, earlier }))
    expect(at.text).toBe(past.text)
    // DF1186: what the operator says is cut before the start holds the whole open pocket
    expect(past.cutBeforeStart().find((c) => c.operationId === open)?.ids).toEqual([
      `${open}.clear`,
      `${open}.walls`,
      open,
    ])
    expect(order[2]).toBe(`${open}.walls`)
  }, 120_000)

  it('a start at it with nothing cut after it is refused', async () => {
    const { x, open, flat, order, setupId, run } = await apart()
    // the open pocket last, its slope finish marked as cut
    await x.s.run('plan.setup.update', {
      planId: x.planId,
      setupId,
      passOrder: [
        `${flat}.clear`,
        `${open}.clear`,
        `${flat}.walls`,
        `${open}.walls`,
        ...order.slice(4),
      ],
    })
    await x.update(open, { passes: [{ type: 'slope', cut: true }] })
    const r = expectErrCode(await run({ resumeFrom: `${open}.walls` }), 'input.malformed')
    expect(r.issues[0]!.rule).toBe('notCut')
    expect(r.message).toMatch(/^Pocket 1 · Walls cuts nothing and nothing is cut after it/)
  }, 120_000)
})

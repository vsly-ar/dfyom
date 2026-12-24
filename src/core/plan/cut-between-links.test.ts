// @module-tag heavy
// DF1397: a program that leaves out an operation between two others (already cut, empty in a tile,
// cut before the start): the lowered link goes from the operation before it, across, then down;
// never a slanted move from there to the entry. And the guard that reads the moves alone.
// Doc: docs/modes/safe-links.md#entry-guard-df1397
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { exportPlan, type PlanExportOptions } from '../post/plan-export'
import { resumePoints, resumeProgram, scanProgram } from '../run/recovery'
import { laserWorkPlan } from './laser-marks.fixture'
import type { PlanDTO } from './plan.dto'
import { addRoughPass } from './plan.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { rect, skinSheet, type SkinSheet } from './skin.fixture'
import { addMachine, addVBit } from './tiling-oracle.testing'

const region2d = nodeRegion2d()
const laserServices = () => ({
  region2d,
  toolpaths: createToolpathCache(),
  workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
})
const XS = [25, 62, 99, 136, 173]

/** Five pockets of one tool, each with clearing and walls. */
async function pockets(o: { extra?: (s: SkinSheet) => Promise<unknown>; travel?: string } = {}) {
  const s = await skinSheet()
  await addVBit(s)
  for (const x of XS)
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { ...rect([x, 60], 27, 30), cornerRadius: '6.5 mm' },
      depth: '3 mm',
    })
  await o.extra?.(s)
  const machine = await addMachine(s, { x: o.travel ?? '400', y: '300' })
  await s.planIt({ machineLibraryItemId: machine })
  const { planId } = s
  const plan = (): PlanDTO => s.plan(planId)
  await s.run('plan.setup.update', { planId, setupId: plan().setups[0]!.id, clampHeight: '0 mm' })
  const op = (k: number) =>
    plan().setups[0]!.operations.find((x) => x.designOperationIds.includes(`pocket${k + 1}`))!.id
  const mark = async (k: number, types?: readonly string[]) => {
    const passes = plan()
      .setups[0]!.passes.filter((p) => p.targets.some((t) => t.op === op(k)))
      .filter((p) => types === undefined || types.includes(p.type))
      .map((p) => ({ id: p.id, cut: true }))
    expect(passes.length).toBeGreaterThan(0)
    await s.run('plan.operation.update', { planId, planOperationId: op(k), passes })
  }
  const run = async (opts: PlanExportOptions = {}) =>
    expectOk(await exportPlan(s.d.doc, planId, s.services as never, opts))
  return { s, planId, plan, op, mark, run }
}

/** The moves that come down from above the stock and go sideways farther than any ramp here. */
function slants(lines: readonly string[]): string[] {
  const at = { X: NaN, Y: NaN, Z: NaN }
  const out: string[] = []
  for (const line of lines) {
    if (/^[(%]/.test(line) || /G53/.test(line)) continue
    const to = { ...at }
    for (const [, k, v] of line.matchAll(/([XYZ])(-?[\d.]+)/g)) to[k as 'X'] = Number(v)
    const across = Math.hypot(to.X - at.X, to.Y - at.Y)
    if (at.Z > 0 && to.Z < at.Z && across > 10) out.push(line)
    Object.assign(at, to)
  }
  return out
}
const heads = (lines: readonly string[]) =>
  lines.filter((l) => /^\(Pocket \d( - [\w ]+)?\)$/.test(l)).map((l) => l.slice(8, -1))

describe('links of a program with operations left out (DF1397)', () => {
  it.each([
    ['none', [], '12345'],
    ['the middle', [2], '1245'],
    ['the first', [0], '2345'],
    ['the last', [4], '1234'],
    ['two in a row', [1, 2], '145'],
    ['every other', [1, 3], '135'],
  ] as const)('marked as cut: %s', async (_, cut, left) => {
    const p = await pockets()
    for (const k of cut) await p.mark(k)
    const e = await p.run()
    expect(heads(e.lines).join('')).toBe(left)
    expect(slants(e.lines)).toEqual([])
    expect(e.lowLinks).toBe(left.length - 1)
  })

  it('a pass marked as cut: the roughing of the middle one', async () => {
    const p = await pockets()
    const rough = await addRoughPass(p.s, p.planId, [0, 1, 2, 3, 4].map(p.op), { wall: '0.3' })
    const roughed = async () =>
      (await p.run()).lines.filter((l) => /^\(Pocket \d - roughing\)$/.test(l)).length
    expect(await roughed()).toBe(5)
    await p.s.run('plan.operation.update', {
      planId: p.planId,
      planOperationId: p.op(2),
      passes: [{ id: rough, cut: true }],
    })
    expect(await roughed()).toBe(4)
    expect(slants((await p.run()).lines)).toEqual([])
  })

  it('a start in the middle, with a cut one after it, and one at a line', async () => {
    const p = await pockets()
    await p.mark(2)
    const proven = new Set([p.op(0)])
    const e = await p.run({ resumeFrom: p.op(1), earlier: { proven } })
    expect(heads(e.lines).join('')).toBe('245')
    expect(slants(e.lines)).toEqual([])
    const whole = await p.run()
    const points = resumePoints(scanProgram(whole.lines))
    expect(points.length).toBeGreaterThan(4)
    for (const { line } of points) {
      const r = expectOk(
        resumeProgram({ lines: whole.lines, sections: [] }, line, {
          topZ: 0,
          spinUpSeconds: 3,
          spindleControl: 'gcode',
        }),
      )
      expect(slants(r.program.lines)).toEqual([])
    }
  })

  it('tiles, whose operations are empty where they do not reach', async () => {
    const p = await pockets({ travel: '120' })
    const setupId = p.plan().setups[0]!.id
    await p.s.run('plan.setup.update', { planId: p.planId, setupId, tiling: { overlap: '30 mm' } })
    const { setups } = p.plan()
    expect(setups.length).toBeGreaterThan(1)
    for (const { id } of setups) expect(slants((await p.run({ setupId: id })).lines)).toEqual([])
  })

  it('an onion skin among them, and a pocket switched off in the plan', async () => {
    const p = await pockets({ extra: (s) => s.outline([100, 60], 190, 110) })
    await p.s.run('plan.update', { planId: p.planId, disabled: ['pocket4'] })
    await p.mark(1)
    const e = await p.run()
    expect(heads(e.lines).filter((h) => /^\d$/.test(h))).toEqual(['1', '3', '5'])
    expect(slants(e.lines)).toEqual([])
  })

  it('a line the laser draws between two milled ones', async () => {
    const p = await laserWorkPlan({
      design: async (s) => {
        for (const y of ['16', '20'])
          await s.run('design.line.add', {
            partId: s.partId,
            on: 'facing1.floor',
            paths: [{ segment: { start: ['35', y], end: ['65', y] } }],
            depth: '0.5',
          })
      },
    })
    await p.passes('line2', { type: 'laserLine', params: { laserPreset: 'Marks' } })
    await p.s.run('plan.setup.update', { planId: p.planId, setupId: p.topId, clampHeight: '0 mm' })
    const e = expectOk(
      await exportPlan(p.s.d.doc, p.planId, laserServices() as never, { setupId: p.topId }),
    )
    const milled = e.lines.slice(
      0,
      e.lines.findIndex((l) => l.startsWith('(DFYOM HEAD CHANGE')),
    )
    expect(milled.length).toBeGreaterThan(50)
    expect(slants(milled)).toEqual([])
  })
})

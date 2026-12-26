// @module-tag heavy
// DF1388, DF1418: the travel pass raises rapids into stock at the tool's edge, and the export refuses
// one it finds. The clip here does not see what stands beside a seam, as before DF1346, so tiled
// programs have such rapids.
// Doc: docs/modes/safe-links.md#rapids-at-the-tools-edge-df1388
import { describe, expect, it, vi } from 'vitest'
import type { MaterialCheck } from '../toolpath/material-check'
import { materialMessage, materialParams, materialRule, rimGap } from './material-check'
import { exportPlan } from '../post/plan-export'
import { expectOk } from '../../shared/testing/result'
import type { Vec3 } from '../toolpath/model'
import { steps } from '../toolpath/testing/oracles'
import { programCuts } from '../toolpath/testing/stock-oracle'
import { rect as rect2, skinSheet } from './skin.fixture'
import { addMachine, addVBit } from './tiling-oracle.testing'
import { rapidsIn, tiledPrograms, type SeamCase } from './seam-rapids.fixture'

/** The rapids the check was asked about, in order. */
const asked = vi.hoisted(() => [] as { from: Vec3 | undefined; to: Vec3 }[])
/** Whether the travel pass is told of nothing at the edge, as before DF1418. */
const pass = vi.hoisted(() => ({ blind: false }))
vi.mock('../toolpath/rim-check', async (original) => {
  const real = await original<typeof import('../toolpath/rim-check')>()
  const rimContact: typeof real.rimContact = (f, h, tool, from, to) => {
    asked.push({ from, to })
    return real.rimContact(f, h, tool, from, to)
  }
  const rimDepth: typeof real.rimDepth = (...a) => (pass.blind ? 0 : real.rimDepth(...a))
  return { ...real, rimContact, rimDepth }
})
vi.mock('../toolpath/tile-clip', async (original) => {
  const real = await original<typeof import('../toolpath/tile-clip')>()
  const clipToolpath: typeof real.clipToolpath = (tp, clip, mode, rates, radius, planner, feed) =>
    real.clipToolpath(tp, clip, mode, rates, radius, planner, feed, () => 100)
  return { ...real, clipToolpath }
})

const rect = (length: string, width: string, cornerRadius: string) => ({
  kind: 'rectangle',
  center: ['50', '30'],
  length,
  width,
  cornerRadius,
})
const stacked: SeamCase = {
  features: [
    ['pocket', { depth: '3', shape: rect('70', '33', '4.5') }],
    ['pocket', { depth: '9', shape: rect('50', '30', '3'), on: 'pocket1.floor' }],
  ],
}

describe('rapids into stock at the tool’s edge (DF1388)', () => {
  it('the travel pass raises them, so that a replay finds none (DF1418)', async () => {
    const programs = await tiledPrograms(stacked)
    expect(programs.length).toBeGreaterThan(1)
    // read as far out as the check reads: 0.05 mm inside the radius
    expect(rapidsIn(programs, 0.1, 0.05)).toEqual([])
    expect(programs.map((p) => p.gap)).toEqual(programs.map(() => undefined))
  })

  it('the export refuses one that is not raised', async () => {
    pass.blind = true
    try {
      await expect(tiledPrograms(stacked)).rejects.toThrow(/runs the edge of the tool/)
    } finally {
      pass.blind = false
    }
  })

  it('is a refused travel on the operation, with place and depth', () => {
    const hit = {
      index: 0,
      kind: 'travel',
      role: 'approach',
      rapid: true,
      at: [45.5, 43.5, -7.5],
      material: 0,
      limit: -7.5,
      rim: { depth: 7.5, moves: 2 },
    } as const
    expect(materialRule(hit)).toBe('rapidIntoRim')
    expect(materialParams(hit)).toMatchObject({ x: 45.5, y: 43.5, z: -7.5, depth: 7.5, moves: 2 })
    expect(materialMessage(hit)).toBe(
      'a rapid at X 45.5 Y 43.5 Z -7.5 runs the edge of the tool 7.5 mm deep into stock that is still there (and 1 more rapid): regenerate, or cut that stock first',
    )
  })

  it('says why it did not look: tilted, another face, an unknown operation, an earlier run', () => {
    const setup = (id: string, direction: string) => ({ id, direction, operations: [{ id: 'o' }] })
    type Args = Parameters<typeof rimGap>
    const gap = (faces: string[], own: object, rims: MaterialCheck['rims'], missing = false) =>
      rimGap(
        { part: {}, setups: faces.map((d, i) => setup(`s${i}`, d)) } as unknown as Args[0],
        [{ setup: { id: `s${faces.length - 1}`, direction: faces.at(-1), ...own } }] as never,
        { hits: [], engagements: [], standing: [], ...(rims === undefined ? {} : { rims }) },
        missing,
      )
    const all = { unknown: [] }
    expect(gap(['+z'], {}, all)).toBeUndefined()
    expect(gap(['-z', '+z'], {}, all)).toBeUndefined()
    expect(gap(['+z'], { tilt: {} }, undefined)).toBe('tilted')
    expect(gap(['+x', '+z'], {}, undefined)).toBe('otherFace')
    expect(gap(['+z'], {}, undefined, true)).toBe('earlierUnknown')
    expect(gap(['+z'], {}, undefined)).toBe('recut')
    expect(gap(['+z'], {}, { unknown: [0] })).toBe('recut')
  })

  it('is asked about exactly the rapids of the program: links, a drill, one marked as cut', async () => {
    const s = await skinSheet()
    await addVBit(s)
    const pocket = (x: string, depth: string, on?: string) =>
      s.run('design.pocket.add', {
        partId: s.partId,
        ...(on === undefined ? {} : { on }),
        shape: { ...rect2([Number(x), 60], 27, 30), cornerRadius: '6.5 mm' },
        depth,
      })
    for (const x of ['25', '62', '99', '136']) await pocket(x, '3 mm')
    await s.run('design.drilling.add', { partId: s.partId, center: ['175', '60'], diameter: '6' })
    await s.planIt({ machineLibraryItemId: await addMachine(s, { x: '400', y: '300' }) })
    const { planId } = s
    const setup = () => s.plan(planId).setups[0]!
    const op = (id: string) => setup().operations.find((o) => o.designOperationIds.includes(id))!.id
    await s.run('plan.setup.update', { planId, setupId: setup().id, clampHeight: '0 mm' })
    const drill = { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' }
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op('drill1'),
      passes: [{ feeds: { overrides: drill } }],
    })
    await s.run('plan.operation.update', {
      planId,
      planOperationId: op('pocket2'),
      passes: setup()
        .passes.filter((p) => p.targets.some((t) => t.op === op('pocket2')))
        .map((p) => ({ id: p.id, cut: true })),
    })
    asked.length = 0
    const e = expectOk(await exportPlan(s.d.doc, planId, s.services as never, {}))
    expect(e.lowLinks).toBeGreaterThan(1)
    const near = (a: Vec3, b: Vec3) => a.every((v, i) => Math.abs(v - b[i]!) < 2e-3)
    const up = (a: Vec3, b: Vec3) => near([a[0], a[1], 0], [b[0], b[1], 0]) && b[2] >= a[2]
    // straight up is never asked in earnest: the post adds some at a tool change
    const written = programCuts(e.text)
      .flatMap(({ tp }) => steps(tp))
      .flatMap(({ from, move }) =>
        move.kind === 'rapid' && !up(from, move.to) && !near(from, move.to)
          ? [{ from, to: move.to }]
          : [],
      )
    const checked = asked.filter(
      (r) => r.from === undefined || !(up(r.from, r.to) || near(r.from, r.to)),
    )
    expect(written.length).toBeGreaterThan(8)
    // an operation's first rapid after a tool change is asked at its end alone
    const known = checked.filter((r) => r.from !== undefined)
    expect(known.length).toBeGreaterThan(8)
    let k = 0
    for (const r of known) {
      while (k < written.length && !(near(written[k]!.to, r.to) && near(written[k]!.from, r.from!)))
        k++
      expect(k, `no rapid of the program goes to ${r.to.join(' ')}`).toBeLessThan(written.length)
      k++
    }
    // the post's own at the clearance height, for a tool change, is over everything
    const missed = written.filter(
      (w) => Math.min(w.from[2], w.to[2]) < 10 && !checked.some((r) => near(r.to, w.to)),
    )
    expect(missed).toEqual([])
  })
})

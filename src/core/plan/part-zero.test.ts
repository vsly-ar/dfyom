// @module-tag heavy
// Stock and part PF4 (docs/plans/proposal-stock-and-part.md#implementation-pf4): the Part corner
// zero. The frame's corners in each setup frame, the command's refusals, and the oracle: a framed
// part's program with the zero on the part's corner equals the stock-corner program with every X
// and Y word moved by exactly the frame's offset, every other word and line unchanged.
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { exportPlan } from '../post/plan-export'
import { simulationLayoutOf } from '../run/sim/plan-setup'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import { partCornerAt, setupAlignment, setupPartRect } from './alignment'
import { loadPlan } from './plan'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

/** A part framed 60 × 40 at (10, 8) on the fixture's stock, a pocket, a hole and its outline. */
async function framed(frame = true) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc })
  const partId = s.partId
  if (frame)
    await s.run('design.part.update', { partId, frame: { size: ['60', '40'], at: ['10', '8'] } })
  await s.run('design.pocket.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['20', '20'],
      length: '16',
      width: '12',
      cornerRadius: '4',
    },
    depth: '4',
  })
  await s.run('design.drilling.add', {
    partId,
    center: ['45', '10'],
    diameter: '6',
    bottom: 'flat',
    depth: '6',
  })
  await s.run('design.profile.add', {
    partId,
    shape: {
      kind: 'rectangle',
      center: ['30', '20'],
      length: '60',
      width: '40',
      cornerRadius: '3',
    },
    side: 'outside',
    slotWidth: '8',
    depth: '5',
  })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const setupId = s.plan(planId).setups[0]!.id
  const program = async () => {
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    const gen = expectOk(await s.d.job(jobId).unwrap().result) as {
      operations: { status: string }[]
    }
    expect(gen.operations.every((o) => o.status === 'generated')).toBe(true)
    const ops = loadPlan(s.d.doc, planId, 'test').unwrap().operations
    const paths = ops.map(
      (o) =>
        (s.query('plan.toolpath.get', { planId, planOperationId: o.id }) as { toolpath: Toolpath })
          .toolpath,
    )
    const e = expectOk(await exportPlan(s.d.doc, planId, svc as never))
    return { paths, lines: e.lines }
  }
  return { s, partId, planId, setupId, program }
}

const word = (line: string, w: string) => {
  const m = new RegExp(`${w}(-?\\d+(?:\\.\\d+)?)`).exec(line.replace(/\(.*\)|;.*$/g, ''))
  return m === null ? undefined : Number(m[1])
}
/** The program's moves and commands: comment lines (the header's words) left out. */
const code = (lines: readonly string[]) =>
  lines.filter((l) => l.replace(/\(.*\)|;.*$/g, '').trim() !== '')

describe('PF4: the part frame in the setup frame', () => {
  it('top and bottom, turned; none on a side or a tilted setup; the whole face without a frame', async () => {
    const { s, planId } = await framed()
    const plan = loadPlan(s.d.doc, planId, 'test').unwrap()
    const L = plan.stock.length.canonical
    const W = plan.stock.width.canonical
    // top: the frame as stored
    expect(setupPartRect(plan, { direction: '+z', rotation: 0 })).toEqual([10, 8, 70, 48])
    // the bottom's v runs to the front: W − y − width .. W − y
    expect(setupPartRect(plan, { direction: '-z', rotation: 0 })).toEqual([10, W - 48, 70, W - 8])
    // a quarter turn: (u, v) → (W − v, u)
    expect(setupPartRect(plan, { direction: '+z', rotation: 90 })).toEqual([W - 48, 10, W - 8, 70])
    expect(setupPartRect(plan, { direction: '+z', rotation: 180 })).toEqual([
      L - 70,
      W - 48,
      L - 10,
      W - 8,
    ])
    expect(setupPartRect(plan, { direction: '+x', rotation: 0 })).toBeUndefined()
    expect(
      setupPartRect(plan, { direction: '+z', rotation: 0, plane: 'plane-1' as never }),
    ).toBeUndefined()
    const rect = setupPartRect(plan, { direction: '+z', rotation: 0 })!
    expect(partCornerAt(rect, 'frontLeft')).toEqual([10, 8])
    expect(partCornerAt(rect, 'frontRight')).toEqual([70, 8])
    expect(partCornerAt(rect, 'backLeft')).toEqual([10, 48])
    expect(partCornerAt(rect, 'backRight')).toEqual([70, 48])
  }, 60_000)

  it('without a frame the part is the stock: its corners are the stock corners', async () => {
    const { s, planId } = await framed(false)
    const plan = loadPlan(s.d.doc, planId, 'test').unwrap()
    const L = plan.stock.length.canonical
    const W = plan.stock.width.canonical
    expect(setupPartRect(plan, { direction: '+z', rotation: 0 })).toEqual([0, 0, L, W])
  }, 60_000)
})

describe('PF4: plan.setup.update { zero: { part, corner } }', () => {
  it('stores the corner (front left by default), resolves it, follows the frame, resets', async () => {
    const { s, partId, planId, setupId } = await framed()
    await s.run('plan.setup.update', { planId, setupId, zero: { part: partId } })
    expect(s.plan(planId).setups[0]!.zero).toEqual({ part: partId, corner: 'frontLeft' })
    const zeroOf = () => {
      const plan = loadPlan(s.d.doc, planId, 'test').unwrap()
      return setupAlignment(plan, plan.setups[0]!)
    }
    expect(zeroOf().zero).toEqual([10, 8])
    expect(zeroOf().zeroPart).toBe('frontLeft')
    await s.run('plan.setup.update', {
      planId,
      setupId,
      zero: { part: partId, corner: 'backRight' },
    })
    expect(zeroOf().zero).toEqual([70, 48])
    await s.run('plan.setup.update', { planId, setupId, zero: null })
    expect(s.plan(planId).setups[0]!.zero).toBeUndefined()
  }, 60_000)

  it("DF915: the simulation's laid work zero says what it is on, from the same resolution", async () => {
    // "Zero at …" in a simulation sets G54 on the layout's workZero and is labelled by zeroOn:
    // the two must name the same point (a part corner, the stock corner, or "as planned")
    const { s, partId, planId, setupId } = await framed()
    const layout = () => {
      const plan = loadPlan(s.d.doc, planId, 'test').unwrap()
      return simulationLayoutOf(plan, plan.machine.unwrap(), plan.setups[0]!, region2d)!
    }
    const corner = layout().corner
    const at = (l: ReturnType<typeof layout>) => [
      l.workZero![0] - corner[0],
      l.workZero![1] - corner[1],
    ]
    expect(layout().zeroOn).toBe('stockCorner')
    expect(at(layout())).toEqual([0, 0])
    await s.run('plan.setup.update', {
      planId,
      setupId,
      zero: { part: partId, corner: 'backRight' },
    })
    expect(layout().zeroOn).toBe('backRight')
    expect(at(layout())).toEqual([70, 48])
    await s.run('plan.setup.update', { planId, setupId, zero: { at: ['5', '6'] } })
    expect(layout().zeroOn).toBe('planned')
    expect(at(layout())).toEqual([5, 6])
    await s.run('plan.setup.update', { planId, setupId, zero: { at: ['0', '0'] } })
    expect(layout().zeroOn).toBe('stockCorner')
  }, 60_000)

  it('refuses another part (unknownPart)', async () => {
    const { s, planId, setupId } = await framed()
    const e = await s.failWith(
      'plan.setup.update',
      { planId, setupId, zero: { part: 'part-99' } },
      'plan.alignment',
    )
    expect(e.issues[0]?.rule).toBe('unknownPart')
  }, 60_000)
})

describe('PF4 oracle: the Part corner zero moves every X and Y by exactly the frame offset', () => {
  it('front left at (10, 8): program and toolpaths', async () => {
    const [dx, dy] = [-10, -8]
    const { s, partId, planId, setupId, program } = await framed()
    const a = await program()
    await s.run('plan.setup.update', { planId, setupId, zero: { part: partId } })
    const b = await program()
    // toolpaths (WCS): every move shifted, Z unchanged
    let moves = 0
    expect(b.paths.length).toBe(a.paths.length)
    a.paths.forEach((tp, i) => {
      const other = b.paths[i]!
      expect(other.passes.length).toBe(tp.passes.length)
      tp.passes.forEach((p, j) => {
        const q = other.passes[j]!
        expect(q.moves.length).toBe(p.moves.length)
        p.moves.forEach((m, k) => {
          const n = q.moves[k]!
          expect(n.kind).toBe(m.kind)
          const from = (m as unknown as { to: number[] }).to
          const to = (n as unknown as { to: number[] }).to
          expect(to[0]! - from[0]!, `${i}.${j}.${k}`).toBeCloseTo(dx, 9)
          expect(to[1]! - from[1]!, `${i}.${j}.${k}`).toBeCloseTo(dy, 9)
          expect(to[2], `${i}.${j}.${k}`).toBe(from[2])
          moves++
        })
      })
    })
    expect(moves).toBeGreaterThan(50)
    // the program: the same code lines; X and Y words moved by the offset, nothing else changed
    // (the Z touch-off spot moved with the zero, applySetupZero, so it is shifted too)
    const ca = code(a.lines)
    const cb = code(b.lines)
    expect(cb.length).toBe(ca.length)
    let coords = 0
    ca.forEach((line, i) => {
      const other = cb[i]!
      for (const [w, d] of [
        ['X', dx],
        ['Y', dy],
      ] as const) {
        const x = word(line, w)
        const y = word(other, w)
        expect(y === undefined, `${i}: ${line} / ${other}`).toBe(x === undefined)
        if (x !== undefined && y !== undefined) {
          // G53 lines are machine coordinates: they never move
          const shift = /G53/.test(line) ? 0 : d
          expect(Math.abs(y - x - shift), `${i}: ${line} / ${other}`).toBeLessThan(0.0006)
          coords++
        }
      }
      const rest = (l: string) => l.replace(/[XY]-?\d+(?:\.\d+)?/g, '').replace(/\(.*\)|;.*$/g, '')
      expect(rest(other), `${i}`).toBe(rest(line))
    })
    expect(coords).toBeGreaterThan(50)
    // the header says both: the offset from the stock corner and the part's corner
    expect(b.lines).toContain('(Work zero G54 X0 Y0: X 10 Y 8 mm from that corner)')
    expect(b.lines.some((l) => /^\(Work zero on the front-left corner of part /.test(l))).toBe(true)
    expect(a.lines.some((l) => /corner of part/.test(l))).toBe(false)
  }, 180_000)
})

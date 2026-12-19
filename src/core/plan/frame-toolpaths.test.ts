// @module-tag heavy
// Part frame PF1 guard (docs/plans/proposal-stock-and-part.md#implementation-pf1): a framed part
// planned, generated and exported at one frame position, then with the frame moved by (dx, dy):
// every toolpath move and every program coordinate moves by exactly (dx, dy); work zero stays on
// the stock corner (PFQ2).
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { exportPlan } from '../post/plan-export'
import { createToolpathCache } from '../toolpath/cache'
import type { Toolpath } from '../toolpath/model'
import { loadPlan } from './plan'
import { planSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

/** The framed part's toolpaths and program with its frame at `at`. */
async function cut(at: [number, number]) {
  const svc = {
    region2d,
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const s = await planSetup({ part: false, services: svc })
  const partId = s.partId
  await s.run('design.part.update', {
    partId,
    frame: { size: ['60', '40'], at: [String(at[0]), String(at[1])] },
  })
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

// the 2D kernel works on a 1e-7 mm integer grid: a translated outline lands within its quantum
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6

describe('part frame PF1: a moved frame moves every toolpath exactly', () => {
  it('(dx, dy) = (7.5, -3.25): moves and program coordinates', async () => {
    const [dx, dy] = [7.5, -3.25]
    const a = await cut([10, 10])
    const b = await cut([10 + dx, 10 + dy])
    expect(b.paths.length).toBe(a.paths.length)
    let moves = 0
    a.paths.forEach((tp, i) => {
      const other = b.paths[i]!
      expect(other.passes.length).toBe(tp.passes.length)
      tp.passes.forEach((p, j) => {
        const q = other.passes[j]!
        expect(q.moves.length).toBe(p.moves.length)
        p.moves.forEach((m, k) => {
          const n = q.moves[k]!
          expect(n.kind).toBe(m.kind)
          const from = m as unknown as { to: number[] }
          const to = n as unknown as { to: number[] }
          const ok =
            near(to.to[0]! - from.to[0]!, dx) &&
            near(to.to[1]! - from.to[1]!, dy) &&
            near(to.to[2]!, from.to[2]!)
          if (!ok) expect([i, j, k, from.to, to.to]).toBe('moved by (dx, dy)')
          moves++
        })
      })
    })
    expect(moves).toBeGreaterThan(50)
    // the program: same lines; every X and Y word moved by dx, dy (G90 absolute, work zero on the
    // stock corner); I/J (arc centres, incremental) and the rest unchanged. The Z touch-off spot
    // before a tool change (DF69, the move before `G53`) is a spot of the uncut stock top, the
    // stock's and not the part's: it may land elsewhere
    const touchOff = (lines: readonly string[], i: number) =>
      lines[i + 1]?.startsWith('G53') === true
    expect(b.lines.length).toBe(a.lines.length)
    const word = (line: string, w: string) => {
      const m = new RegExp(`${w}(-?\\d+(?:\\.\\d+)?)`).exec(line.replace(/\(.*\)|;.*$/g, ''))
      return m === null ? undefined : Number(m[1])
    }
    let coords = 0
    a.lines.forEach((line, i) => {
      const other = b.lines[i]!
      if (touchOff(a.lines, i)) return
      for (const [w, d] of [
        ['X', dx],
        ['Y', dy],
      ] as const) {
        const x = word(line, w)
        const y = word(other, w)
        expect(y === undefined, `${i}: ${line} / ${other}`).toBe(x === undefined)
        if (x !== undefined && y !== undefined) {
          expect(Math.abs(y - x - d), `${i}: ${line} / ${other}`).toBeLessThan(0.0006)
          coords++
        }
      }
      const rest = (l: string) => l.replace(/[XY]-?\d+(?:\.\d+)?/g, '').replace(/\(.*\)|;.*$/g, '')
      expect(rest(other), `${i}`).toBe(rest(line))
    })
    expect(coords).toBeGreaterThan(50)
  }, 120_000)
})

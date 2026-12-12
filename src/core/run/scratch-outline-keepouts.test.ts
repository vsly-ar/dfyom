// Scratch outline SO3: keep-outs. The stock loop split at a toe clamp and at a bed bolt placed at
// its hole (DF198 BH5's worked example: a 288 × 160 board on a 3020, the bolt in B2 and a toe
// clamp on the back edge); no feed move of the program comes within the margin of an item (the
// jog guard as the oracle), one `skipped` note per item names it, the loop keeps its start, the
// rapids over a clamp taller than the safe height are the guard's finding (SOQ10); slivers
// between two keep-outs are dropped; nothing left is refused. Also SO4's Z reference: the cut at
// `top − depth` when Z0 is not the stock top, and the start corner of a rounded part loop.
// Spec: docs/plans/proposal-scratch-outline.md#keep-outs-clamps-and-bed-bolts
import { describe, expect, it } from 'vitest'
import { Some } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { exampleBedValues, len, machineValues } from '../library/library.fixture'
import { Machine } from '../library/machine'
import type { SetupDTO } from '../plan/plan.dto'
import { toolEnvelope } from '../plan/workholding/envelope'
import type { Prism } from '../plan/workholding/obstacles'
import type { WorkholdingPlan } from '../plan/workholding/setup'
import { Quantity } from '../quantity/quantity'
import type { Vec3 } from '../toolpath/model'
import { jogGuard } from './jog-guard'
import { quickCutGuard, quickCutProgram, type QuickCutTool } from './quick-cuts'
import { runPlacement, runWorkholding } from './run-bed-bolts'
import {
  scratchLoops,
  scratchOutlineSpec,
  skipKeepOuts,
  type PartProfile,
  type ScratchKeepOuts,
  type ScratchOutline,
} from './scratch-outline'

const port = nodeRegion2d()
const flat6: QuickCutTool = { name: 'Flat 6', diameter: 6 }
const feeds = { spindleSpeed: 18000, feedRate: 800, plungeRate: 300 }
const CTX = { generator: 'DFYOM test' }

// DF198 BH5's example: 300 × 200 travel, the board 288 × 160 × 12 laid 6 mm right of the plan
const machine = expectOk(
  Machine.fromDTO({
    ...machineValues(),
    travel: { x: len('300'), y: len('200'), z: len('80') },
    bed: exampleBedValues(),
  }),
)
const q = (s: string) => expectOk(Quantity.fromDTO(len(s)))
const plan: WorkholdingPlan = {
  stock: { length: q('288'), width: q('160'), thickness: q('12') },
  machine: Some(machine),
}
const setup: SetupDTO = {
  id: 's1',
  passes: [],
  name: 'Top',
  workOffset: 'G54',
  clearanceHeight: len('30'),
  retractHeight: len('2'),
  operations: [],
  placement: { x: 22.8, y: 17 },
  workholding: [
    { id: 'wh1', name: 'Screw 1', kind: 'screw', hole: 'B2' },
    {
      id: 'wh2',
      name: 'Toe clamp 1',
      kind: 'toeClamp',
      edge: 'vMax',
      at: len('150'),
      width: len('30'),
      grip: len('10'),
      reach: len('50'),
      top: len('22'),
    },
  ],
}
const g54: Vec3 = [-300 + 28.8, -200 + 17, -40]
const at = runPlacement(
  {
    connection: { state: 'open' },
    homed: true,
    mpos: [-250, -120, -20],
    wpos: [-250 - g54[0], -120 - g54[1], -20 - g54[2]],
    envelope: { travel: [300, 200, 80], homingMask: 0 },
  },
  [0, 0],
)
const holding = runWorkholding(setup, plan, at)
const envelope = toolEnvelope({ diameter: 6 }, undefined, undefined)
const keepOuts = (prisms: readonly Prism[] = holding.prisms): ScratchKeepOuts => ({
  envelope,
  prisms,
  margin: holding.margin,
  names: Object.fromEntries(holding.items.map((i) => [i.id, i.name])),
  offset: [0, 0],
})

const stockOutline = (spindle?: [number, number]): ScratchOutline =>
  expectOk(
    scratchLoops(
      {
        outline: 'stock',
        stock: { length: 288, width: 160, zero: [0, 0] },
        tool: flat6,
        ...(spindle === undefined ? {} : { spindle }),
      },
      port,
    ),
  )

/** Every feed move of the program at the cut, through the jog guard (setup frame = work here). */
function feedContacts(o: ScratchOutline, prisms: readonly Prism[]): string[] {
  const p = expectOk(quickCutProgram(scratchOutlineSpec(o, flat6, feeds, 30), CTX))
  const out: string[] = []
  for (const s of p.path) {
    if (s.kind === 'rapid') continue
    const r = jogGuard({ from: s.from, to: s.to, envelope, prisms, margin: holding.margin })
    if (r.contact !== undefined) out.push(r.contact.itemId)
  }
  return out
}

describe('keep-outs (SO3): the stock loop at a toe clamp and a bed bolt', () => {
  it('the fixture: the bolt at its hole (8, 13), the clamp over the back edge, both on the line', () => {
    const before = stockOutline()
    expect(feedContacts(before, holding.prisms).sort()).toContain('wh1')
    expect(feedContacts(before, holding.prisms)).toContain('wh2')
  })

  it('splits the loop: no feed move within the margin of either; one note per item', () => {
    const o = expectOk(skipKeepOuts(stockOutline(), keepOuts()))
    expect(feedContacts(o, holding.prisms)).toEqual([])
    expect(o.loops.length).toBeGreaterThanOrEqual(2)
    expect(o.loops.every((l) => !l.closed)).toBe(true)
    const skipped = o.notes.filter((n) => n.rule === 'skipped')
    expect(skipped.map((n) => n.params['item']).sort()).toEqual(['Screw 1', 'Toe clamp 1'])
    const clamp = skipped.find((n) => n.params['item'] === 'Toe clamp 1')!
    // the clamp's 30 mm plus the tool radius and the margin each side
    expect(clamp.params['length']).toBeGreaterThan(30 + 2 * 3)
    expect(clamp.params['length']).toBeLessThan(30 + 2 * (3 + holding.margin) + 2)
    expect(clamp.message).toMatch(/^Skips \d+ mm at Toe clamp 1$/)
  })

  it('the rest of the line is still cut: the runs cover the loop less the skips', () => {
    const before = stockOutline()
    const o = expectOk(skipKeepOuts(before, keepOuts()))
    const length = (pts: readonly (readonly [number, number])[]) =>
      pts.reduce(
        (s, p, i) => (i === 0 ? 0 : s + Math.hypot(p[0] - pts[i - 1]![0], p[1] - pts[i - 1]![1])),
        0,
      )
    const loop = before.loops[0]!
    const total = length([...loop.points, loop.points[0]!])
    const cut = o.loops.reduce((s, l) => s + length(l.points), 0)
    const skipped = o.notes
      .filter((n) => n.rule === 'skipped')
      .reduce((s, n) => s + (n.params['length'] as number), 0)
    expect(cut + skipped).toBeCloseTo(total, 0)
  })

  it('a loop whose start is clear keeps it: the first run starts there, the last ends there', () => {
    // the spindle at the front-right corner: the loop starts at (284, 4), clear of both items
    const before = stockOutline([288, 0])
    expect(before.loops[0]!.points[0]).toEqual([284, 4])
    const o = expectOk(skipKeepOuts(before, keepOuts()))
    expect(o.loops[0]!.points[0]).toEqual([284, 4])
    expect(o.loops.at(-1)!.points.at(-1)).toEqual([284, 4])
  })

  it('rapids over a clamp taller than the safe height: the guard on the program finds it', () => {
    const o = expectOk(skipKeepOuts(stockOutline(), keepOuts()))
    const guard = (safeZ: number) =>
      quickCutGuard(
        expectOk(quickCutProgram(scratchOutlineSpec(o, flat6, feeds, safeZ), CTX)).path,
        { envelope, prisms: holding.prisms, margin: holding.margin },
        [0, 0, 0],
      )
    // the setup's clearance (30 mm, over the clamp's 22): clear; 5 mm: the clamp
    expect(guard(30)).toBeUndefined()
    expect(guard(5)?.itemId).toBe('wh2')
  })

  it('no items: the loop as is; a sliver between two keep-outs is dropped', () => {
    const s = stockOutline()
    expect(expectOk(skipKeepOuts(s, keepOuts([])))).toBe(s)
    // two bolts on the front edge 1 mm of line apart (r 5 + tool 3 + margin): the sliver goes
    const bolt = (id: string, x: number): Prism => ({
      itemId: id,
      footprint: { kind: 'circle', center: [x, 4], radius: 5 },
      zMin: -Infinity,
      zMax: 3,
    })
    const reach = 5 + 3 + holding.margin
    const o = expectOk(
      skipKeepOuts(s, keepOuts([bolt('b1', 100), bolt('b2', 100 + 2 * reach + 1)])),
    )
    const front = o.loops.filter((l) => l.points.every((p) => Math.abs(p[1] - 4) < 1e-9))
    expect(front.every((l) => Math.hypot(l.points.at(-1)![0] - l.points[0]![0], 0) >= 2)).toBe(true)
    expect(
      o.loops.some((l) => l.points.some((p) => p[1] === 4 && p[0] > 100 && p[0] < 100 + 2 * reach)),
    ).toBe(false)
    expect(o.notes.filter((n) => n.rule === 'skipped')).toHaveLength(2)
  })

  it('refuses when the whole line lies within the margin (keepOut)', () => {
    const plate: Prism = {
      itemId: 'p',
      footprint: {
        kind: 'polygon',
        points: [
          [-10, -10],
          [300, -10],
          [300, 170],
          [-10, 170],
        ],
      },
      zMin: -Infinity,
      zMax: 1,
    }
    expect(
      expectErrCode(skipKeepOuts(stockOutline(), keepOuts([plate])), 'input.malformed').issues[0]
        ?.rule,
    ).toBe('keepOut')
  })
})

describe('SO4: the Z reference and the start corner', () => {
  it('Z0 on the spoilboard (stock top at work Z 12): cut at 11.9, retract and safe Z from the top', () => {
    const o = stockOutline()
    const p = expectOk(quickCutProgram(scratchOutlineSpec(o, flat6, feeds, 5, 12), CTX))
    expect(Math.min(...p.path.map((s) => s.to[2]))).toBeCloseTo(11.9, 9)
    expect(p.summary.bottom).toBeCloseTo(11.9, 9)
    expect(p.summary.safeZ).toBe(17)
    const plunge = p.path.find((s) => s.kind === 'feed')!
    expect(plunge.from[2]).toBe(13)
    // the machine's top under the stock top + 1 mm: refused, as at Z0
    const low = quickCutProgram(scratchOutlineSpec(o, flat6, feeds, 5, 12), { ...CTX, topZ: 12.5 })
    expect(expectErrCode(low, 'input.malformed').issues[0]?.rule).toBe('noClearance')
    // Z0 on the stock top: as before
    const plain = expectOk(quickCutProgram(scratchOutlineSpec(o, flat6, feeds, 5, 0), CTX))
    expect(plain.spec).not.toHaveProperty('top')
    expect(plain.summary.bottom).toBeCloseTo(-0.1, 9)
  })

  it('a rounded part loop starts at a corner (a straight stretch begins), not mid-arc', () => {
    const part: PartProfile = {
      operationId: 'p',
      label: 'Profile 1',
      points: [
        [15, 10],
        [45, 10],
        [45, 30],
        [15, 30],
      ],
      cut: false,
    }
    const o = expectOk(
      scratchLoops(
        {
          outline: 'part',
          stock: { length: 60, width: 40, zero: [0, 0] },
          profiles: [part],
          tool: { diameter: 3 },
        },
        port,
      ),
    )
    const start = o.loops[0]!.points[0]!
    // the groove 1 mm out, the centre 2.5 mm: the bottom edge starts at (15, 7.5)
    expect(start[0]).toBeCloseTo(15, 6)
    expect(start[1]).toBeCloseTo(7.5, 6)
  })
})

// @module-tag heavy
// Hardening DF696 (docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691):
// holes drilled on a floor that was not cut. The exported gCode is walked over the stock as it
// really is: what one feed straight down takes, and whether a rapid enters material.
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { libraryInput } from '../library/library.fixture'
import { block, built, rectangle, type Built, type Run } from '../plan/feed-oracle.testing'
import { exportPlan, type PlanExportOptions } from './plan-export'
import { Stock } from './standing-stock.testing'

const cuts = (...proven: string[]) => ({ proven: new Set(proven) })
const ids = (b: Built) => b.inputs().map((i) => i.planOperationId)
const exported = (b: Built, opts: PlanExportOptions) =>
  exportPlan(b.s.d.doc, b.planId, b.services as never, opts)
const walk = (lines: readonly string[]) => {
  const stock = new Stock()
  const hits = stock.run(lines, 3)
  return { plunged: stock.plunged, hits }
}

const facing = (depth: string) => (run: Run, partId: string) =>
  run('design.facing.add', { partId, depth })
const pocket = (depth: string) => (run: Run, partId: string) =>
  run('design.pocket.add', { partId, shape: rectangle('30', '30', '30', '20'), depth })
const hole = (run: Run, partId: string, on: string | undefined, x = '30') =>
  run('design.drilling.add', {
    partId,
    ...(on === undefined ? {} : { on }),
    center: [x, '30'],
    diameter: '6',
    bottom: 'drillPoint',
    depth: '10',
  })

/** `first`, then a Ø6 hole 10 mm deep on `on`, drilled with `cycle` (pecks of 2 mm). */
const drilled = async (
  first: (run: Run, partId: string) => Promise<unknown>,
  on: string | undefined,
  cycle: string,
  { x = '30', retractHeight = '2' } = {},
) => {
  const b = await built(
    block(),
    async (run, partId) => {
      await first(run, partId)
      await hole(run, partId, on, x)
    },
    async (s, planId) => {
      const [setup] = s.plan(planId).setups
      const drill = setup!.operations.find((o) => o.designOperationIds[0]!.startsWith('drill'))!
      await s.run('plan.setup.update', { planId, setupId: setup!.id, retractHeight })
      await s.run('plan.operation.update', {
        planId,
        planOperationId: drill.id,
        passes: [
          {
            params: { cycle, ...(cycle === 'simple' ? {} : { peckDepth: '2' }) },
            feeds: { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } },
          },
        ],
      })
      if (setup!.operations.at(-1) !== drill)
        await s.run('plan.operation.move', { planId, planOperationId: drill.id, toIndex: 1 })
    },
  )
  await b.generate()
  return b
}

describe('a drilling cycle past an operation that was not cut (DF696)', () => {
  it.each([
    // what one feed would take in the standing stock, and as planned
    ['a thin facing', 'peck', '2', 3.5, 2, 'Facing 1', facing('1.5')],
    ['a thin facing', 'chipBreak', '2', 3.5, 2, 'Facing 1', facing('1.5')],
    ['a shallow pocket', 'peck', '2', 3, 2, 'Pocket 1', pocket('1')],
    ['a high retract plane', 'peck', '6', 6, 2, 'Pocket 1', pocket('4')],
    ['a high retract plane', 'simple', '6', 15.8, 11.8, 'Pocket 1', pocket('4')],
  ] as const)(
    '%s (%s, retract plane %s mm): one feed takes %s mm, planned %s: refused',
    async (_, cycle, retractHeight, deep, planned, name, first) => {
      const on = name === 'Facing 1' ? 'facing1.floor' : 'pocket1.floor'
      const b = await drilled(first, on, cycle, { retractHeight })
      const [before, drill] = ids(b)
      const proven = expectOk(await exported(b, { resumeFrom: drill!, earlier: cuts(before!) }))
      // the defect: the same program over the standing stock
      expect(walk(proven.lines).plunged).toBeCloseTo(deep, 0)
      const e = expectErrCode(
        await exported(b, { resumeFrom: drill!, earlier: cuts() }),
        'plan.check',
      )
      expect(e.message).toBe(
        `Drilling 1 would cut ${deep} mm deep (planned ${planned} mm) where ${name} is not known to be cut on this piece, at this X/Y zero: start at ${name}, or tick “Everything before this start is cut”`,
      )
      expect(e.issues[0]).toMatchObject({ rule: 'earlierUnfinished', params: { after: name } })
      // the same at a line inside the cycle
      const whole = expectOk(await exported(b, { earlier: cuts() }))
      const { fromLine } = whole.operationLines.at(-1)!
      const line = expectErrCode(
        whole.startAtLine(fromLine + 16, undefined, true, cuts()),
        'plan.check',
      )
      expect(line.message).toBe(e.message)
      expectOk(whole.startAtLine(fromLine + 16, undefined, true, cuts(before!)))
    },
  )

  it('a rapid to the retract plane inside the pocket: refused at the operation, and at a line', async () => {
    const b = await drilled(pocket('4'), 'pocket1.floor', 'peck')
    const [before, drill] = ids(b)
    const proven = expectOk(await exported(b, { resumeFrom: drill!, earlier: cuts(before!) }))
    expect(walk(proven.lines).hits.length).toBeGreaterThan(0)
    const advice =
      'where Pocket 1 is not known to be cut on this piece, at this X/Y zero: start at Pocket 1'
    // guard: the travel check refused it before DF696 too
    const e = expectErrCode(
      await exported(b, { resumeFrom: drill!, earlier: cuts() }),
      'plan.travel.collision',
    )
    expect(e.message).toContain(advice)
    // the line start did not look at travel
    const whole = expectOk(await exported(b, { earlier: cuts() }))
    const { fromLine } = whole.operationLines.at(-1)!
    const line = expectErrCode(
      whole.startAtLine(fromLine + 16, undefined, true, cuts()),
      'plan.travel.collision',
    )
    expect(line.message).toContain(advice)
  })

  it('a line in the tool change before the cycle is the cycle’s', async () => {
    const b = await drilled(pocket('1'), 'pocket1.floor', 'peck')
    const [before] = ids(b)
    const whole = expectOk(await exported(b, { earlier: cuts() }))
    const { fromLine } = whole.operationLines.at(-1)!
    const change = whole.lineOps.findIndex((k, i) => i >= fromLine && k < 0) + 1
    expect(whole.lines[change - 1]).toContain('Tool change')
    expectErrCode(whole.startAtLine(change, undefined, true, cuts()), 'plan.check')
    expectOk(whole.startAtLine(change, undefined, true, cuts(before!)))
    // guard: the header is the whole program
    expectOk(whole.startAtLine(1, undefined, true, cuts()))
  })

  it.each(['counterbore', 'countersink', 'recessedCountersink'])(
    'a %s: every later step is refused without the first (guard: measured before DF696)',
    async (type) => {
      const b = await built(
        block(),
        async (run, partId) => {
          await run('library.tool.add', {
            values: libraryInput({
              name: 'V 90',
              type: 'chamferMill',
              diameter: '1/2"',
              angle: '90',
              fluteLength: '12',
              overallLength: '50',
              fluteCount: '2',
              presets: [],
            }),
          })
          await run('design.hole.add', { partId, center: ['30', '30'], fastener: 'M6', type })
        },
        async (s, planId) => {
          for (const o of s.plan(planId).setups[0]!.operations)
            await s.run('plan.operation.update', {
              planId,
              planOperationId: o.id,
              passes: [
                {
                  feeds: {
                    overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' },
                  },
                },
              ],
            })
        },
      )
      await b.generate()
      const all = ids(b)
      expect(all.length).toBeGreaterThan(1)
      for (const [i, id] of all.entries()) {
        if (i === 0) continue
        expectOk(await exported(b, { resumeFrom: id, earlier: cuts(...all.slice(0, i)) }))
        const e = await exported(b, { resumeFrom: id, earlier: cuts() })
        expect(e.isErr() && e.unwrapErr().message).toContain('not known to be cut on this piece')
      }
    },
  )

  describe('what is safe is not refused', () => {
    // guard: passes before DF696 too
    it('a hole from the stock top through a pocket not cut is drilled from the top', async () => {
      const b = await drilled(pocket('4'), undefined, 'peck')
      const [, drill] = ids(b)
      const e = expectOk(await exported(b, { resumeFrom: drill!, earlier: cuts() }))
      expect(walk(e.lines)).toEqual({ plunged: expect.closeTo(2, 1), hits: [] })
    })

    it('a hole elsewhere: the same program, and no warning', async () => {
      const b = await drilled(pocket('4'), undefined, 'peck', { x: '80' })
      const [before, drill] = ids(b)
      const e = expectOk(await exported(b, { resumeFrom: drill!, earlier: cuts() }))
      const proven = expectOk(await exported(b, { resumeFrom: drill!, earlier: cuts(before!) }))
      expect(e.lines).toEqual(proven.lines)
      expect(e.apart).toEqual([])
      // before DF696 a drilling cycle was said to meet every earlier operation
      expect(e.warnings.filter((w) => w.rule === 'earlierUnfinished')).toEqual([])
    })

    // guard: passes before DF696 too
    it('the whole program, with nothing proven', async () => {
      const b = await drilled(facing('1.5'), 'facing1.floor', 'peck')
      const e = expectOk(await exported(b, { earlier: cuts() }))
      expect(walk(e.lines)).toEqual({ plunged: expect.closeTo(2, 1), hits: [] })
      expect(e.lines).toEqual(expectOk(await exported(b, {})).lines)
    })

    it('0.15 mm more than planned is within the check’s 10 % and 0.2 mm: a warning', async () => {
      const b = await drilled(facing('0.15'), 'facing1.floor', 'peck')
      const e = expectOk(await exported(b, { resumeFrom: ids(b)[1]!, earlier: cuts() }))
      expect(e.warnings.filter((w) => w.rule === 'earlierUnfinished')).toHaveLength(1)
    })
  })
})

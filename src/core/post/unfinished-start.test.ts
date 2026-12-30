// @module-tag heavy
// Hardening DF691 (docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691):
// a program that starts past an operation not proven finished. The exported gCode is walked over a
// height grid of the stock as it really is (the operation before never cut): no rapid and no link
// at the machine's X/Y maximum may enter material.
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import type { EarlierCuts } from '../plan/earlier-cuts'
import { len, libraryInput } from '../library/library.fixture'
import { flat6, opsOf } from '../plan/plan.fixture'
import { block, built, rectangle, type Built } from '../plan/feed-oracle.testing'
import { exportPlan, type PlanExportOptions } from './plan-export'
import { Stock } from './standing-stock.testing'

const cuts = (proven: readonly string[]): EarlierCuts => ({ proven: new Set(proven) })

const exported = (b: Built, opts: PlanExportOptions) =>
  exportPlan(b.s.d.doc, b.planId, b.services as never, opts)

/** Pocket 1, 40 × 30, 8 deep; Pocket 2, 56 × 40, 4 deep round it; Pocket 3 away from both. */
const nested = () =>
  built(block(), async (run, partId) => {
    const pocket = (cx: string, l: string, w: string, depth: string) =>
      run('design.pocket.add', { partId, shape: rectangle(cx, '30', l, w), depth })
    await pocket('58', '40', '30', '8')
    await pocket('58', '56', '40', '4')
    await pocket('14', '12', '30', '4')
  })

/** A 60 × 40 pocket with sharp corners, 8 deep: Ø 8 roughing, then the Ø 3 clears the rest. */
const lid = (adaptive: boolean) =>
  built(
    block(),
    async (run, partId) => {
      const tool = (values: object) => run('library.tool.add', { values: libraryInput(values) })
      await tool({
        ...flat6(),
        name: 'Flat 3',
        diameter: len('3'),
        fluteLength: len('12'),
        presets: [],
      })
      await tool({ ...flat6(), name: 'Flat 8', diameter: len('8') })
      await run('design.pocket.add', {
        partId,
        shape: rectangle('50', '30', '60', '40', '1.5'),
        depth: '8',
      })
    },
    async (s, planId) => {
      const planOperationId = opsOf(s.plan(planId))[0]!.id
      await s.run('plan.operation.update', { planId, planOperationId, passes: [{ type: 'rough' }] })
      if (adaptive)
        await s.run('plan.operation.update', {
          planId,
          planOperationId,
          passes: [{ id: `${planOperationId}.clear`, params: { clearing: 'adaptive' } }],
        })
    },
  )

/**
 * DF956: planning the seeded adaptive rest takes about 30 s alone (the `heavy` tag's 60 s failed in
 * every full check on a busy machine), so the cases with it get their own limit.
 */
const LID_TIMEOUT = 120_000

const ids = (b: Built) => b.inputs().map((i) => i.planOperationId)

describe('a start past an unfinished operation (DF691)', () => {
  it('no trimmed link enters the pocket that was not cut', async () => {
    const b = await nested()
    await b.generate()
    const [first, second, third] = ids(b)
    expect(b.toolpath(b.inputs()[1]!)?.trimmed?.spans).toBeGreaterThan(0)
    // the defect: the program made for the plan's order, over a pocket 1 that still stands
    const ordered = expectOk(await exported(b, { resumeFrom: second!, earlier: cuts([first!]) }))
    const hits = new Stock().run(ordered.lines, 3)
    expect(hits.length).toBeGreaterThan(0)
    // not proven (skipped, stopped, or no record): the generation before the trim
    for (const earlier of [cuts([]), undefined]) {
      const e = expectOk(
        await exported(b, { resumeFrom: second!, ...(earlier === undefined ? {} : { earlier }) }),
      )
      expect(new Stock().run(e.lines, 3)).toEqual([])
      expect(e.apart).toContain(second)
      expect(e.warnings).toContainEqual(
        expect.objectContaining({
          rule: 'earlierUnfinished',
          severity: 'warning',
          planOperationId: second,
        }),
      )
      // its lines and its estimate are the streamed program's
      expect(e.operationLines.map((o) => o.planOperationId)).toEqual([second, third])
      for (const o of e.operationLines) expect(e.lines[o.fromLine - 1]).toMatch(/Pocket/)
      expect(e.stats.estimatedSeconds).not.toBe(ordered.stats.estimatedSeconds)
    }
    // proven: over the pocket really cut, the trimmed program is clean
    const stock = new Stock()
    const whole = expectOk(await exported(b, { earlier: cuts([]) }))
    expect(whole.apart).toEqual([])
    expect(stock.run(whole.lines, 3)).toEqual([])
    expect(expectOk(await exported(b, {})).lines).toEqual(whole.lines)
  })

  it('a pocket elsewhere is exported as it was, without a warning', async () => {
    const b = await nested()
    await b.generate()
    const [first, second, third] = ids(b)
    const proven = expectOk(
      await exported(b, { resumeFrom: third!, earlier: cuts([first!, second!]) }),
    )
    const not = expectOk(await exported(b, { resumeFrom: third!, earlier: cuts([]) }))
    // its moves are the full program's: a stop in it keeps its line
    expect(not.apart).toEqual([])
    expect(not.lines).toEqual(proven.lines)
    expect(not.warnings.filter((w) => w.rule === 'earlierUnfinished')).toEqual([])
  })

  it('a start at a line is refused when what follows counts on an unproven operation', async () => {
    const b = await nested()
    await b.generate()
    const [first, second, third] = ids(b)
    const e = expectOk(await exported(b, { earlier: cuts([]) }))
    const lineIn = (id: string) =>
      e.operationLines.find((o) => o.planOperationId === id)!.fromLine + 40
    const at = (id: string, whole: boolean, c: EarlierCuts, until?: number) =>
      e.startAtLine(lineIn(id), until, whole, c)
    // inside pocket 1 from where it stopped: the program cuts the rest of it
    expectOk(at(first!, true, cuts([])))
    // inside pocket 1 at a line nobody proves: pocket 2 counts on all of it; pocket 1 alone is fine
    const refused = at(first!, false, cuts([]))
    expect(refused.isErr() && refused.unwrapErr().issues?.[0]?.rule).toBe('earlierUnfinished')
    expectOk(at(first!, false, cuts([]), lineIn(first!)))
    // inside pocket 2 with pocket 1 unproven, then proven
    expect(at(second!, true, cuts([])).isErr()).toBe(true)
    expectOk(at(second!, true, cuts([first!])))
    // pocket 3 counts on neither
    expectOk(at(third!, true, cuts([])))
  })

  it('an earlier setup never run: the next setup starts untrimmed', async () => {
    const b = await built(
      block(),
      async (run, partId) => {
        const pocket = (l: string, w: string, depth: string) =>
          run('design.pocket.add', { partId, shape: rectangle('50', '30', l, w), depth })
        await pocket('40', '30', '8')
        await pocket('56', '40', '4')
      },
      async (s, planId) => {
        const [setup] = s.plan(planId).setups
        const wide = setup!.operations.at(-1)!
        await s.run('plan.setup.split', {
          planId,
          setupId: setup!.id,
          planOperationIds: [wide.id],
        })
      },
    )
    await b.generate()
    const [one, two] = b.s.plan(b.planId).setups
    const setupId = two!.id
    const first = one!.operations[0]!.id
    const proven = expectOk(await exported(b, { setupId, earlier: cuts([first]) }))
    const not = expectOk(await exported(b, { setupId, earlier: cuts([]) }))
    expect(new Stock().run(proven.lines, 3).length).toBeGreaterThan(0)
    expect(new Stock().run(not.lines, 3)).toEqual([])
    // a saved file is the plan in its order
    expect(expectOk(await exported(b, { setupId })).lines).toEqual(proven.lines)
  })

  it.each([
    ['offset rest (SM-13 links)', false],
    ['seeded adaptive rest (SM-8)', true],
  ])(
    'the Ø 3 after an unfinished Ø 8 roughing: %s',
    async (_, adaptive) => {
      const b = await lid(adaptive)
      await b.generate()
      const [rough, rest] = ids(b)
      const ordered = expectOk(await exported(b, { resumeFrom: rest!, earlier: cuts([rough!]) }))
      expect(new Stock().run(ordered.lines, 1.5).length).toBeGreaterThan(0)
      const e = expectOk(await exported(b, { resumeFrom: rest!, earlier: cuts([]) }))
      expect(new Stock().run(e.lines, 1.5)).toEqual([])
      expect(e.warnings.map((w) => w.rule)).toContain('earlierUnfinished')
      // the plan's own toolpath is untouched by it
      expect(
        expectOk(await exported(b, { resumeFrom: rest!, earlier: cuts([rough!]) })).lines,
      ).toEqual(ordered.lines)
    },
    LID_TIMEOUT,
  )

  it('a rapid down to a faced floor that was never faced is refused', async () => {
    const b = await built(block(), async (run, partId) => {
      await run('design.facing.add', { partId, depth: '5' })
      await run('design.pocket.add', {
        partId,
        shape: rectangle('35', '30', '16', '16'),
        depth: '12',
      })
    })
    await b.generate()
    const [facing, pocket] = ids(b)
    // made for the faced stock, its approach rapids into the unfaced one
    const ordered = expectOk(await exported(b, { resumeFrom: pocket!, earlier: cuts([facing!]) }))
    expect(new Stock().run(ordered.lines, 3).length).toBeGreaterThan(0)
    const e = expectErrCode(
      await exported(b, { resumeFrom: pocket!, earlier: cuts([]) }),
      'plan.travel.collision',
    )
    expect(e.message).toContain(
      'where Facing 1 is not known to be finished: start at Facing 1, or tick “Everything before this start is cut”',
    )
    // DF1692: why, when it was finished: changed since, or another piece
    const said = async (earlier: EarlierCuts) =>
      expectErrCode(await exported(b, { resumeFrom: pocket!, earlier }), 'plan.travel.collision')
        .message
    const here = { same: new Map<string, string>(), other: ['Facing 1'] }
    expect(await said({ ...cuts([]), here })).toContain(
      'where Facing 1 is not cut as the plan has it now: start at Facing 1, or tick “Everything before this start is cut”',
    )
    expect(await said({ ...cuts([]), newPiece: true })).toContain(
      'where Facing 1 is not cut on the new piece: start at Facing 1, or mark it as already cut',
    )
  })

  it('rapids between operations rise over a pocket that was not cut', async () => {
    const b = await built(block(), async (run, partId) => {
      const pocket = (cx: string, l: string, w: string, depth: string) =>
        run('design.pocket.add', { partId, shape: rectangle(cx, '30', l, w), depth })
      await pocket('50', '70', '40', '6')
      await pocket('35', '16', '16', '10')
      await pocket('65', '16', '16', '10')
    })
    await b.generate()
    const [wide, next, last] = ids(b)
    const ordered = expectOk(await exported(b, { resumeFrom: next!, earlier: cuts([wide!]) }))
    const e = expectOk(await exported(b, { resumeFrom: next!, earlier: cuts([]) }))
    expect([ordered.lowLinks, e.lowLinks]).toEqual([1, 0])
    expect([ordered.apart, e.apart]).toEqual([[], [next, last]])
    expect(new Stock().run(e.lines, 3)).toEqual([])
  })

  describe('no cut goes deeper than planned (start heights, levels, rests)', () => {
    const stepdown = (b: Built, i: number) =>
      b.inputs()[i]!.feeds.fields.stepdown.mapOr(0, (f) => f.value)
    const deepest = (lines: readonly string[], radius: number, stock = new Stock()) => {
      stock.run(lines, radius)
      return stock.deepest
    }

    it('a pocket inside one that was not cut starts at the stock top (DF61 bands)', async () => {
      const b = await built(block(), async (run, partId) => {
        const pocket = (l: string, w: string, depth: string) =>
          run('design.pocket.add', { partId, shape: rectangle('50', '30', l, w), depth })
        await pocket('70', '40', '6')
        await pocket('40', '20', '10')
      })
      await b.generate()
      const [wide, inner] = ids(b)
      const planned = expectOk(await exported(b, { resumeFrom: inner!, earlier: cuts([wide!]) }))
      // its first level is the wide pocket's floor: 6 mm too deep in the uncut stock
      expect(deepest(planned.lines, 3)).toBeGreaterThan(6)
      const e = expectOk(await exported(b, { resumeFrom: inner!, earlier: cuts([]) }))
      expect(deepest(e.lines, 3)).toBeLessThan(stepdown(b, 1) + 0.05)
      const whole = expectOk(await exported(b, { earlier: cuts([]) }))
      const line = whole.operationLines.find((o) => o.planOperationId === inner)!.fromLine + 20
      expectErrCode(whole.startAtLine(line, undefined, true, cuts([])), 'plan.check')
    })

    it.each([false, true])(
      'a rest after its roughing clears all (adaptive: %s)',
      async (adaptive) => {
        const b = await lid(adaptive)
        await b.generate()
        const [rough, rest] = ids(b)
        const planned = expectOk(await exported(b, { resumeFrom: rest!, earlier: cuts([rough!]) }))
        const e = expectOk(await exported(b, { resumeFrom: rest!, earlier: cuts([]) }))
        const limit = stepdown(b, 1) + 0.05
        if (!adaptive) expect(deepest(planned.lines, 1.5)).toBeGreaterThan(limit)
        expect(deepest(e.lines, 1.5)).toBeLessThan(limit)
      },
      LID_TIMEOUT,
    )

    it('a pocket on a thin facing that was not cut is refused', async () => {
      const b = await built(block(), async (run, partId) => {
        await run('design.facing.add', { partId, depth: '1' })
        await run('design.pocket.add', {
          partId,
          on: 'facing1.floor',
          shape: rectangle('50', '30', '30', '20'),
          depth: '5',
        })
      })
      await b.generate()
      const [facing, pocket] = ids(b)
      expectOk(await exported(b, { resumeFrom: pocket!, earlier: cuts([facing!]) }))
      const e = await exported(b, { resumeFrom: pocket!, earlier: cuts([]) })
      expect(e.isErr() && e.unwrapErr().message).toContain('Facing 1')
    })
  })
})

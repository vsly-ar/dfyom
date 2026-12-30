// @module-tag heavy
// Hardening DF696 (docs/modes/run-operations.md#starting-past-an-unfinished-operation-hardening-df691):
// a setup started while an operation of an earlier setup is not proven finished. The exported
// gCode is walked over the stock as it really is (the earlier setup never cut).
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { block, built, rectangle, type Built, type Run } from '../plan/feed-oracle.testing'
import { planOperationInputs } from '../plan/inputs'
import { tiltedPlan } from '../plan/tilted.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { exportPlan, type PlanExportOptions } from './plan-export'
import { Stock } from './standing-stock.testing'

const cuts = (...proven: string[]) => ({ proven: new Set(proven) })
const DRILL_FEEDS = { overrides: { spindleSpeed: '3000', feedRate: '150', plungeRate: '150' } }

const pocket = (
  run: Run,
  partId: string,
  [cx, length, width, depth]: readonly [string, string, string, string],
  on?: string,
) =>
  run('design.pocket.add', {
    partId,
    ...(on === undefined ? {} : { on }),
    shape: rectangle(cx, '30', length, width),
    depth,
  })

/**
 * The design in two setups: those its faces give, or (`split`) its first operation in the first
 * and the rest in a second one of the same face. Drills peck 2 mm.
 */
async function twoSetups(
  design: (run: Run, partId: string) => Promise<unknown>,
  split = true,
): Promise<{
  b: Built
  first: string
  rest: string[]
  second: (opts: PlanExportOptions) => ReturnType<typeof exportPlan>
}> {
  const b = await built(
    block(),
    async (run, partId) => void (await design(run, partId)),
    async (s, planId) => {
      const { setups } = s.plan(planId)
      for (const o of setups.flatMap((x) => x.operations))
        if (o.designOperationIds[0]!.startsWith('drill'))
          await s.run('plan.operation.update', {
            planId,
            planOperationId: o.id,
            passes: [{ params: { cycle: 'peck', peckDepth: '2' }, feeds: DRILL_FEEDS }],
          })
      if (split)
        await s.run('plan.setup.split', {
          planId,
          setupId: setups[0]!.id,
          planOperationIds: setups[0]!.operations.slice(1).map((o) => o.id),
        })
    },
  )
  await b.generate()
  const { setups } = b.s.plan(b.planId)
  expect(setups).toHaveLength(2)
  const setupId = setups[1]!.id
  return {
    b,
    first: setups[0]!.operations[0]!.id,
    rest: setups[1]!.operations.map((o) => o.id),
    second: (opts) => exportPlan(b.s.d.doc, b.planId, b.services as never, { setupId, ...opts }),
  }
}

const walk = (lines: readonly string[], size: readonly [number, number] = [100, 60]) => {
  const stock = new Stock(size)
  const hits = stock.run(lines, 3)
  return { plunged: stock.plunged, hits }
}
const unfinished = (w: readonly { rule: string; message: string }[]) =>
  w.filter((x) => x.rule === 'earlierUnfinished').map((x) => x.message)

describe('the next setup of a face, its earlier setup not proven (DF696)', () => {
  it('a pocket on the floor of a pocket that was not cut: its rapid would go 6 mm into stock', async () => {
    const t = await twoSetups(async (run, partId) => {
      await pocket(run, partId, ['40', '50', '40', '8'])
      await pocket(run, partId, ['40', '20', '16', '4'], 'pocket1.floor')
    })
    const proven = expectOk(await t.second({ earlier: cuts(t.first) }))
    // the defect: the first rapid goes down to Z -6 in solid stock
    expect(walk(proven.lines).hits[0]).toMatch(/^line \d+ Z-6: /)
    const e = expectErrCode(await t.second({ earlier: cuts() }), 'plan.travel.collision')
    expect(e.message).toContain(
      'where Pocket 1 in Top is not known to be cut on this piece, at this X/Y zero: start at Pocket 1 in Top, or tick “Everything before this start is cut”',
    )
    // the pre-flight names the cause by it
    expect(e.issues[0]!.params).toMatchObject({ after: 'Pocket 1 in Top' })
    // a file is the plan in its order
    expect(expectOk(await t.second({})).lines).toEqual(proven.lines)
    // a line of the second setup's program
    const [pocket2] = proven.operationLines
    const at = (...ids: string[]) =>
      proven.startAtLine(pocket2!.fromLine + 20, undefined, true, cuts(...ids))
    expect(expectErrCode(at(), 'plan.travel.collision').message).toContain('Pocket 1 in Top')
    expectOk(at(t.first))
  })

  it.each([
    [
      'a pocket',
      (run: Run, partId: string) => pocket(run, partId, ['30', '30', '20', '4'], 'facing1.floor'),
      /^Pocket 1 would cut 2\.8 mm deep \(planned 1\.\d mm\)/,
    ],
    [
      'a hole',
      (run: Run, partId: string) =>
        run('design.drilling.add', {
          partId,
          on: 'facing1.floor',
          center: ['30', '30'],
          diameter: '6',
          bottom: 'drillPoint',
          depth: '10',
        }),
      /^Drilling 1 would cut 3\.5 mm deep \(planned 2 mm\)/,
    ],
  ])('%s on a thin facing that was not cut: too deep, refused', async (_, design, message) => {
    const t = await twoSetups(async (run, partId) => {
      await run('design.facing.add', { partId, depth: '1.5' })
      await design(run, partId)
    })
    expectOk(await t.second({ earlier: cuts(t.first) }))
    const e = expectErrCode(await t.second({ earlier: cuts() }), 'plan.check')
    expect(e.message).toMatch(message)
    expect(e.message).toContain(
      'start at Facing 1 in Top, or tick “Everything before this start is cut”',
    )
    expect(e.issues[0]!.rule).toBe('earlierUnfinished')
  })

  it('marked as already cut, it is there', async () => {
    const t = await twoSetups(async (run, partId) => {
      await run('design.facing.add', { partId, depth: '1.5' })
      await pocket(run, partId, ['30', '30', '20', '4'], 'facing1.floor')
    })
    expectErrCode(await t.second({ earlier: cuts() }), 'plan.check')
    const { s } = t.b
    await s.run('design.part.update', { partId: s.partId, alreadyCut: ['facing1'] })
    await s.run('project.apply', {})
    const e = expectOk(await t.second({ earlier: cuts() }))
    expect(unfinished(e.warnings)).toEqual([])
  })

  it('pockets inside one that was not cut start at the stock top, with a warning', async () => {
    const t = await twoSetups(async (run, partId) => {
      await pocket(run, partId, ['50', '70', '40', '6'])
      await pocket(run, partId, ['35', '16', '16', '10'])
      await pocket(run, partId, ['65', '16', '16', '10'])
    })
    const proven = expectOk(await t.second({ earlier: cuts(t.first) }))
    const e = expectOk(await t.second({ earlier: cuts() }))
    // the defect: fed straight down to the wide pocket's floor, 6 mm in solid stock
    expect(walk(proven.lines).plunged).toBeCloseTo(6, 1)
    expect(walk(e.lines)).toEqual({ plunged: expect.closeTo(0, 1), hits: [] })
    expect([proven.apart, e.apart]).toEqual([[], t.rest])
    expect(unfinished(e.warnings)).toEqual(
      ['Pocket 2', 'Pocket 3'].map(
        (x) =>
          `${x} starts where Pocket 1 in Top is not known to be cut on this piece, at this X/Y zero: it may cut more material than planned`,
      ),
    )
  })

  // guard: passes before DF696 too
  it('operations that do not touch what is missing: the same program, no warning', async () => {
    const t = await twoSetups(async (run, partId) => {
      await pocket(run, partId, ['20', '20', '20', '6'])
      await pocket(run, partId, ['70', '20', '20', '10'])
    })
    const proven = expectOk(await t.second({ earlier: cuts(t.first) }))
    const e = expectOk(await t.second({ earlier: cuts() }))
    expect(e.lines).toEqual(proven.lines)
    expect(e.apart).toEqual([])
    expect(unfinished(e.warnings)).toEqual([])
    expectOk(proven.startAtLine(proven.operationLines[0]!.fromLine + 20, undefined, true, cuts()))
  })
})

describe('a setup of another face, its earlier setup not proven (DF696)', () => {
  it('a top pocket that meets the bottom one: from the stock top, with a warning; at a line refused', async () => {
    const t = await twoSetups(async (run, partId) => {
      await pocket(run, partId, ['50', '30', '20', '11'])
      await pocket(run, partId, ['50', '30', '20', '11'], 'stock.bottom')
    }, false)
    const proven = expectOk(await t.second({ earlier: cuts(t.first) }))
    expect(walk(proven.lines).hits.length).toBeGreaterThan(0)
    const e = expectOk(await t.second({ earlier: cuts() }))
    expect(walk(e.lines).hits).toEqual([])
    expect(unfinished(e.warnings)).toEqual([expect.stringContaining('Pocket 2 in Bottom')])
    const line = proven.operationLines[0]!.fromLine + 20
    const refused = expectErrCode(
      proven.startAtLine(line, undefined, true, cuts()),
      'plan.travel.collision',
    )
    expect(refused.message).toContain('start at Pocket 2 in Bottom')
  })

  // guard: passes before DF696 too
  it('a bottom faced, the top cut short of it: the same program, no warning', async () => {
    const t = await twoSetups(async (run, partId) => {
      await run('design.facing.add', { partId, on: 'stock.bottom', depth: '1' })
      await pocket(run, partId, ['50', '30', '20', '10'])
    }, false)
    const proven = expectOk(await t.second({ earlier: cuts(t.first) }))
    const e = expectOk(await t.second({ earlier: cuts() }))
    expect(e.lines).toEqual(proven.lines)
    expect(unfinished(e.warnings)).toEqual([])
  })

  it('a side hole into a bottom pocket counts on nothing of it; it says so', async () => {
    const t = await twoSetups(async (run, partId) => {
      await pocket(run, partId, ['80', '39', '40', '11'], 'stock.bottom')
      await run('design.drilling.add', {
        partId,
        on: 'stock.side[1]',
        center: ['30', '5'],
        diameter: '6',
        bottom: 'drillPoint',
        depth: '12',
      })
    }, false)
    const proven = expectOk(await t.second({ earlier: cuts(t.first) }))
    const e = expectOk(await t.second({ earlier: cuts() }))
    expect(e.lines).toEqual(proven.lines)
    expect(walk(e.lines, [60, 20])).toEqual({ plunged: expect.closeTo(2, 1), hits: [] })
    expect(unfinished(e.warnings)).toEqual([expect.stringContaining('Pocket 1 in Bottom')])
  })

  it('a tilted hole under a top pocket that was not cut pecks from the stock', async () => {
    const t = await tiltedPlan({
      cover: true,
      extra: async (run, partId) =>
        void (await run('design.drilling.add', {
          partId,
          on: 'plane1',
          center: ['33', '12'],
          diameter: '6',
          bottom: 'drillPoint',
          depth: '12',
        })),
    })
    const region2d = nodeRegion2d()
    const inputs = () => expectOk(planOperationInputs(t.d.doc, t.planId, undefined, region2d))
    const plan = t.d.doc.plans[t.planId]!
    const tilted = plan.setups.at(-1)!
    const drill = tilted.operations.find((o) => o.designOperationIds[0]!.startsWith('drill'))!
    await t.run('plan.operation.update', {
      planId: t.planId,
      planOperationId: drill.id,
      passes: [{ params: { cycle: 'peck', peckDepth: '2' }, feeds: DRILL_FEEDS }],
    })
    expect(inputs().find((i) => i.planOperationId === drill.id)!.setup.tilt).toBeDefined()
    const services = {
      region2d,
      toolpaths: createToolpathCache(),
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    }
    const exported = (opts: PlanExportOptions) =>
      exportPlan(t.d.doc, t.planId, services as never, { setupId: tilted.id, ...opts })
    const before = inputs()
      .filter((i) => i.setup.id !== tilted.id)
      .map((i) => i.planOperationId)
    const proven = expectOk(await exported({ earlier: cuts(...before) }))
    const e = expectOk(await exported({ earlier: cuts() }))
    expect(e.lines).not.toEqual(proven.lines)
    expect(unfinished(e.warnings).length).toBeGreaterThan(0)
    const line = proven.operationLines.find((o) => o.planOperationId === drill.id)!.fromLine + 20
    const own = tilted.operations.map((o) => o.id).filter((id) => id !== drill.id)
    const refused = expectErrCode(
      proven.startAtLine(line, undefined, true, cuts(...own)),
      'plan.check',
    )
    expect(refused.message).toContain('is not known to be cut on this piece')
    expectOk(proven.startAtLine(line, undefined, true, cuts(...before, ...own)))
  })
})

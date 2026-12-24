// @module-tag heavy
// DF1218 (docs/modes/cleared-moves.md#descents-through-an-earlier-cut-df1218): a facing, a pocket
// and a profile over what an earlier operation cut run their rows there as links, but go straight
// down at the plunge feed. The exported program is walked over a height grid of the real stock.
import { afterEach, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { exportPlan } from '../post/plan-export'
import { Stock } from '../post/standing-stock.testing'
import type { Toolpath, Vec3 } from '../toolpath/model'
import { moveEnd } from '../toolpath/stats'
import { block, built, rectangle, type Built, type Run } from './feed-oracle.testing'
import { airTrimFlag } from './flags'

afterEach(() => {
  airTrimFlag.on = true
})

const ALU = { ...block(), material: { name: '6061', class: 'aluminum' as const } }
/** The fixture machine's X/Y maximum: the links' feed. */
const LINK_FEED = 5000

/** An opening cut first, then `second` (the part's other operation), in its own setup or not. */
const after = (
  opening: { size: readonly [string, string]; depth: string },
  second: (run: Run, partId: string) => Promise<void>,
  opts: { apart?: boolean; plunge?: boolean } = {},
) =>
  built(
    ALU,
    async (run, partId) => {
      await run('design.pocket.add', {
        partId,
        shape: rectangle('50', '30', ...opening.size),
        depth: opening.depth,
      })
      await second(run, partId)
    },
    async (s, planId) => {
      const design = s.part().operations[1]!.id
      const [setup] = s.plan(planId).setups
      const op = setup!.operations.find((o) => o.designOperationIds.includes(design))!
      if (opts.plunge === true)
        await s.run('plan.operation.update', {
          planId,
          planOperationId: op.id,
          passes: [{ params: { entry: 'plunge' } }],
        })
      if (opts.apart === true)
        await s.run('plan.setup.split', {
          planId,
          setupId: setup!.id,
          planOperationIds: [op.id],
        })
    },
  )

/** A toolpath's straight descents (steeper than 45°). */
function descents(tp: Toolpath): { to: Vec3; feed: number }[] {
  const found: { to: Vec3; feed: number }[] = []
  let pos: Vec3 | undefined
  for (const p of tp.passes)
    for (const m of p.moves) {
      const to = moveEnd(m)
      if (
        pos !== undefined &&
        m.kind === 'line' &&
        pos[2] - to[2] > Math.hypot(to[0] - pos[0], to[1] - pos[1])
      )
        found.push({ to, feed: m.feed })
      pos = to
    }
  return found
}

/** Trimmed, every straight descent as generated, at most at the plunge feed, and no fast move in the metal that stands. */
async function expectSlowDescents(b: Built, radius: number): Promise<Toolpath> {
  await b.generate()
  const input = b.inputs().at(-1)!
  const tp = b.toolpath(input)!
  expect(tp.trimmed?.spans).toBeGreaterThan(0)
  const plunge = input.feeds.fields.plungeRate.unwrap().value
  expect(plunge).toBeLessThan(LINK_FEED / 4)
  const down = descents(tp)
  expect(down.length).toBeGreaterThan(0)
  for (const { feed } of down) expect(feed).toBeLessThanOrEqual(plunge + 1e-6)
  // each one as generated: none sped up, none lost in a link
  const stock = new Stock()
  for (const setup of b.s.plan(b.planId).setups) {
    const e = expectOk(
      await exportPlan(b.s.d.doc, b.planId, b.services as never, { setupId: setup.id }),
    )
    expect(e.lines.some((l) => /F5000\b/.test(l))).toBe(setup.id === input.setup.id)
    expect(stock.run(e.lines, radius)).toEqual([])
  }
  // each one as without the trim: none sped up, none lost in a link
  airTrimFlag.on = false
  await b.generate()
  expect(down).toEqual(descents(b.toolpath(b.inputs().at(-1)!)!))
  return tp
}

describe('a straight descent over an earlier cut keeps its plunge feed (DF1218)', () => {
  it('pocket: level after level straight down in the opening', async () => {
    const wide = (run: Run, partId: string) =>
      run('design.pocket.add', {
        partId,
        shape: rectangle('50', '30', '80', '50'),
        depth: '12',
      }).then(() => undefined)
    const b = await after({ size: ['60', '40'], depth: '15' }, wide, { apart: true, plunge: true })
    expect(descents(await expectSlowDescents(b, 3)).length).toBeGreaterThan(5)
  })

  it('facing: its levels over a pocket', async () => {
    const facing = (run: Run, partId: string) =>
      run('design.facing.add', { partId, depth: '5' }).then(() => undefined)
    await expectSlowDescents(
      await after({ size: ['90', '50'], depth: '15' }, facing, { apart: true }),
      3,
    )
  })

  it('profile: a slot that crosses the opening', async () => {
    const slot = (run: Run, partId: string) =>
      run('design.profile.add', {
        partId,
        shape: rectangle('50', '30', '50', '20'),
        side: 'outside',
        depth: '14',
      }).then(() => undefined)
    await expectSlowDescents(
      await after({ size: ['60', '40'], depth: '15' }, slot, { plunge: true }),
      3,
    )
  })
})

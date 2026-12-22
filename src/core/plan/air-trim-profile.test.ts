// @module-tag heavy
// DF1179 (docs/architecture/stock-model.md#profiles-and-cuts-of-another-setup-df1179): a profile
// across a pocket cut before it runs over the pocket at the link feed. The exported program is
// walked over a height grid of the real stock (`Stock`): no fast move may enter material.
import { afterEach, describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { exportPlan, type PlanExportOptions } from '../post/plan-export'
import { Stock } from '../post/standing-stock.testing'
import { resumePoints, resumeProgram, scanProgram, stopResumePoint } from '../run/recovery'
import type { EarlierCuts } from './earlier-cuts'
import { block, built, rectangle, type Built } from './feed-oracle.testing'
import { airTrimFlag } from './flags'

afterEach(() => {
  airTrimFlag.on = true
})

const cuts = (proven: readonly string[]): EarlierCuts => ({ proven: new Set(proven) })
const exported = async (b: Built, opts: PlanExportOptions = {}) =>
  expectOk(await exportPlan(b.s.d.doc, b.planId, b.services as never, opts))

/** A pocket 44 × 30, 8 deep; a profile 7 deep whose long sides cross it. */
const crossing = (second = false, depth: { depth?: string } = { depth: '7' }) =>
  built(
    block(),
    async (run, partId) => {
      await run('design.pocket.add', {
        partId,
        shape: rectangle('50', '30', '44', '30'),
        depth: '8',
      })
      await run('design.profile.add', {
        partId,
        shape: rectangle('50', '30', '80', '12'),
        side: 'outside',
        ...depth,
      })
    },
    async (s, planId) => {
      if (!second) return
      const [setup] = s.plan(planId).setups
      const last = setup!.operations.at(-1)!
      await s.run('plan.setup.split', {
        planId,
        setupId: setup!.id,
        planOperationIds: [last.id],
      })
    },
  )

const profile = (b: Built) => b.toolpath(b.inputs()[1]!)!

describe('a profile over a pocket cut before (DF1179)', () => {
  it('links over the pocket, clean over the real stock, and no slower', async () => {
    const b = await crossing()
    await b.generate()
    const tp = profile(b)
    expect(tp.trimmed?.spans).toBeGreaterThan(0)
    const e = await exported(b)
    expect(new Stock().run(e.lines, 3)).toEqual([])
    airTrimFlag.on = false
    await b.generate()
    expect(tp.stats.estimatedSeconds).toBeLessThan(profile(b).stats.estimatedSeconds)
  })

  it('a through profile is trimmed above the depth where its part comes free', async () => {
    const b = await crossing(false, {})
    await b.generate()
    expect(profile(b).trimmed?.spans).toBeGreaterThan(0)
    expect(new Stock().run((await exported(b)).lines, 3)).toEqual([])
  })

  it('a stop inside the pocket: the profile starts untrimmed, and not at a line', async () => {
    const b = await crossing()
    await b.generate()
    const [pocket, prof] = b.inputs().map((i) => i.planOperationId)
    // the program that counts on the pocket would hit it
    const counted = await exported(b, { resumeFrom: prof!, earlier: cuts([pocket!]) })
    expect(new Stock().run(counted.lines, 3).length).toBeGreaterThan(0)
    const e = await exported(b, { resumeFrom: prof!, earlier: cuts([]) })
    expect(new Stock().run(e.lines, 3)).toEqual([])
    // a stop inside the profile: its own line again only with the pocket proven
    const whole = await exported(b, { earlier: cuts([]) })
    const line = whole.operationLines.find((o) => o.planOperationId === prof)!.fromLine + 40
    expect(whole.startAtLine(line, undefined, true, cuts([])).isErr()).toBe(true)
    expectOk(whole.startAtLine(line, undefined, true, cuts([pocket!])))
  })

  it('a stop inside the profile, resumed there: no fast move in what the stopped run left', async () => {
    const b = await crossing()
    await b.generate()
    const prof = b.inputs()[1]!.planOperationId
    // as Run exports it: nothing proven before the start, the pocket cut by this program
    const whole = await exported(b, { earlier: cuts([]) })
    const lines = whole.lines
    const scan = scanProgram(lines, whole)
    const op = whole.operationLines.find((o) => o.planOperationId === prof)!
    const last = lines.length
    const points = resumePoints(scan, {
      operationStarts: whole.operationLines.map((o) => o.fromLine),
    })
    const resumed = (line: number) =>
      expectOk(
        resumeProgram(
          { lines, sections: [] },
          line,
          { topZ: -5, spinUpSeconds: 0, spindleControl: 'gcode' },
          scan,
        ),
      ).program.lines
    // stops spread over the profile, and in the middle of links: at each new link feed
    const links = lines.flatMap((l, i) => (i >= op.fromLine && /F5000\b/.test(l) ? [i + 1] : []))
    expect(links.length).toBeGreaterThan(3)
    const spread = Array.from({ length: 4 }, (_, k) =>
      Math.round(op.fromLine + 10 + ((last - op.fromLine - 20) * k) / 3),
    )
    const some = links.filter((_, i) => i % Math.ceil(links.length / 4) === 0)
    let inside = 0
    for (const stop of [...spread, ...some]) {
      const at = stopResumePoint(points, { stopLine: stop, first: op.fromLine, last })!
      expect(at.line).toBeLessThanOrEqual(stop)
      if (at.line > op.fromLine + 10) inside++
      // from the point Run offers, and from the very line it stopped at
      // everything before the stop line was cut, the stop line and what follows was not
      const left = new Stock()
      expect(left.run(lines.slice(0, stop - 1), 3)).toEqual([])
      for (const line of [at.line, stop]) {
        const stock = new Stock([100, 60], (x, y) => left.top[(y * left.nx + x) / 0.25]!)
        expectOk(whole.startAtLine(line, undefined, true, cuts([b.inputs()[0]!.planOperationId])))
        expect(stock.run(resumed(line), 3), `stop ${stop}, from ${line}`).toEqual([])
      }
    }
    // some of the offered points lie inside the profile, not at its start
    expect(inside).toBeGreaterThan(2)
    // the walk does see a link through metal: the same resume on a stock without the pocket
    expect(new Stock().run(resumed(some[0]!), 3).length).toBeGreaterThan(0)
  })

  it('in another setup the links keep the larger margin', async () => {
    const [here, there] = [await crossing(), await crossing(true)]
    await here.generate()
    await there.generate()
    const [a, c] = [profile(here).trimmed!, profile(there).trimmed!]
    expect(c.spans).toBeGreaterThan(0)
    expect(c.length).toBeLessThan(a.length)
    // the part put back 1.4 mm off, the tool 0.4 mm larger: still no fast move in metal
    const [one, two] = there.s.plan(there.planId).setups
    const first = await exported(there, { setupId: one!.id })
    const last = await exported(there, { setupId: two!.id })
    for (const [dx, dy] of [
      [1.4, 0],
      [-1.4, 0],
      [0, 1.4],
      [0, -1.4],
    ]) {
      const stock = new Stock()
      stock.run(first.lines, 3)
      const moved = new Stock([100, 60], (x, y) => {
        const i = Math.round((x - dx!) / 0.25)
        const j = Math.round((y - dy!) / 0.25)
        return i < 0 || j < 0 || i >= stock.nx || j >= stock.ny ? 0 : stock.top[j * stock.nx + i]!
      })
      expect(moved.run(last.lines, 3.2)).toEqual([])
    }
  })
})

// @module-tag heavy
// Safe links in the plan (hardening DF64, L2): plan.setup.update { retraction, clampHeight }, the
// links summary and findings of plan.warning.list, DF59's clamp warning and the export with
// minimum retraction. Doc: docs/modes/safe-links.md#agent-api-and-settings
import { cutKeys } from './cut-keys'
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers } from '../commands/jobs'
import { uiSource } from '../commands/testing'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { exportPlan, withoutAppVersion } from '../post/plan-export'
import { createToolpathCache, type ToolpathCache } from '../toolpath/cache'
import { namedProgram } from '../toolpath/links'
import type { Toolpath } from '../toolpath/model'
import { nameToken } from './finding-key'
import { planOperationInputs } from './inputs'
import { loadPlan } from './plan'
import { currentSetupLinks, type LoweredLinkDTO } from './setup-links'
import { runLinkSavings } from './tool-runs'
import type { PlanWarning } from './checks'
import { expectUndoRedo, planSetup, type PlanSetup } from './plan.fixture'

const region2d = nodeRegion2d()
const ui = uiSource()

const circle = (x: string, y: string) => ({ kind: 'circle', center: [x, y], diameter: '16' })

/** A faced 100 × 60 × 20 block with two pockets on its floor, all with the 6 mm flat: one tool run. */
async function onePlan(trust: () => boolean = () => false): Promise<{
  s: PlanSetup
  planId: string
  setupId: string
  toolpaths: ToolpathCache
}> {
  const toolpaths = createToolpathCache(undefined, trust)
  const s = await planSetup({
    part: false,
    services: {
      region2d,
      toolpaths,
      workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
    },
  })
  const partId = s.partId
  await s.run('design.facing.add', { partId, depth: '0.5' })
  for (const x of ['25', '75'])
    await s.run('design.pocket.add', {
      partId,
      on: 'facing1.floor',
      shape: circle(x, '30'),
      depth: '3',
      floorRadius: '0',
    })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  for (const o of s.plan(planId).setups[0]!.operations)
    await s.run('plan.tool.assign', {
      planId,
      planOperationId: o.id,
      toolLibraryItemId: s.tools.flat6,
    })
  const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
    .value as { jobId: string }
  expectOk(await s.d.job(jobId).unwrap().result)
  return { s, planId, setupId: s.plan(planId).setups[0]!.id, toolpaths }
}

interface LinksRow {
  setupId: string
  links: {
    count: number
    low: number
    atClearance: number
    seconds: number | null
    savedSeconds: number | null
    lowered: LoweredLinkDTO[]
  } | null
}
const list = (s: PlanSetup, planId: string) =>
  s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[]; links: LinksRow[] }

async function exported(
  s: PlanSetup,
  planId: string,
  resumeFrom?: string,
  proven: readonly string[] = [],
) {
  return expectOk(
    await exportPlan(
      s.d.doc,
      planId,
      {
        workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
        toolpaths: createToolpathCache(),
        region2d,
      },
      resumeFrom === undefined ? {} : { resumeFrom, earlier: { proven: new Set(proven) } },
    ),
  )
}

describe('plan.setup.update retraction / clampHeight', () => {
  it('stores minimum as absent, the clamp height as a length, null clears it', async () => {
    const { s, planId, setupId } = await onePlan()
    const setup = () => s.plan(planId).setups[0]!
    expect(setup()).not.toHaveProperty('retraction')
    await expectUndoRedo(s, 'plan.setup.update', { planId, setupId, retraction: 'full' })
    expect(setup().retraction).toBe('full')
    await s.run('plan.setup.update', { planId, setupId, retraction: 'minimum' })
    expect(setup()).not.toHaveProperty('retraction')
    await expectUndoRedo(s, 'plan.setup.update', { planId, setupId, clampHeight: '12' })
    expect(setup().clampHeight).toMatchObject({ kind: 'length', source: '12' })
    await s.run('plan.setup.update', { planId, setupId, clampHeight: null })
    expect(setup()).not.toHaveProperty('clampHeight')
    await s.failWith('plan.setup.update', { planId, setupId, clampHeight: '-1' }, 'model.invariant')
    await s.failWith(
      'plan.setup.update',
      { planId, setupId, retraction: 'some' },
      'input.malformed',
    )
  })
})

describe('plan.warning.list links', () => {
  it('summarises the links per setup and asks for the clamp height when it would help', async () => {
    const { s, planId, setupId } = await onePlan()
    const before = list(s, planId)
    expect(before.links).toHaveLength(1)
    const row = before.links[0]!
    expect(row.setupId).toBe(setupId)
    expect(row.links).toMatchObject({ count: 2 })
    expect(row.links!.low).toBeGreaterThanOrEqual(1)
    expect(row.links!.savedSeconds).toBeGreaterThan(0)
    // the facing ends past the stock edge: that link needs the clamp height
    const info = before.warnings.filter((w) => w.code === 'plan.links.clampHeightUnknown')
    expect(info).toHaveLength(1)
    expect(info[0]).toMatchObject({ severity: 'info', field: 'setup.clampHeight' })
    expect(info[0]!.params).toMatchObject({ setupId, links: 1 })
    // DF1407: the pair of operations it links, the same when read again
    expect(info[0]!.params!['scope']).toMatch(/^[0-9A-Z]+$/)
    const pair = s.plan(planId).setups[0]!.operations.map((o) => o.id)
    expect([nameToken(pair[0]!, pair[1]!), nameToken(pair[1]!, pair[2]!)]).toContain(
      info[0]!.params!['scope'],
    )

    await s.run('plan.setup.update', { planId, setupId, clampHeight: '0' })
    const known = list(s, planId)
    expect(known.links[0]!.links!.low).toBe(2)
    expect(known.warnings.some((w) => w.code === 'plan.links.clampHeightUnknown')).toBe(false)

    await s.run('plan.setup.update', { planId, setupId, retraction: 'full' })
    const full = list(s, planId)
    expect(full.links[0]!.links).toMatchObject({
      count: 2,
      low: 0,
      atClearance: 2,
      savedSeconds: 0,
    })
  })

  it('DF1157: Advanced user outdates the toolpaths; then no link waits for a clamp height', async () => {
    let on = false
    const { s, planId, setupId, toolpaths } = await onePlan(() => on)
    const generate = async () => {
      const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
        .value as { jobId: string }
      return expectOk(await s.d.job(jobId).unwrap().result) as {
        operations: { status: string }[]
      }
    }
    const text = async () =>
      expectOk(
        await exportPlan(s.d.doc, planId, {
          workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
          toolpaths,
          region2d,
        }),
      ).text
    const off = await text()
    const keys = cutKeys(s.d.doc, planId, region2d)
    on = true
    expect(list(s, planId).links[0]!.links).toBeNull()
    expect((await generate()).operations.every((o) => o.status === 'generated')).toBe(true)
    const row = list(s, planId)
    expect(row.links[0]!.links!.low).toBe(2)
    expect(row.warnings.some((w) => w.code === 'plan.links.clampHeightUnknown')).toBe(false)
    const trusted = await text()
    expect(trusted).toContain('(Nothing may stand beside the stock:)')
    expect(trusted).not.toContain('Keep clamps')
    // what a run has cut does not depend on it
    expect(cutKeys(s.d.doc, planId, region2d)).toEqual(keys)
    // a stated clamp stands somewhere: as with the setting off
    await s.run('plan.setup.update', { planId, setupId, clampHeight: '5' })
    expect(cutKeys(s.d.doc, planId, region2d)).toEqual(keys)
    expect((await generate()).operations.every((o) => o.status === 'cached')).toBe(true)
    expect(await text()).toContain('Keep clamps')
    await s.run('plan.setup.update', { planId, setupId, clampHeight: null })
    on = false
    expect(await text()).toBe(off)
  })

  it("DF59: warns when the clearance height doesn't clear the clamps by the retract height", async () => {
    const { s, planId, setupId } = await onePlan()
    const clamp = () => list(s, planId).warnings.filter((w) => w.rule === 'clampsAboveClearance')
    expect(clamp()).toEqual([])
    await s.run('plan.setup.update', { planId, setupId, clampHeight: '8.5' })
    expect(clamp()).toHaveLength(1)
    expect(clamp()[0]).toMatchObject({ severity: 'warning', field: 'setup.clearanceHeight' })
    expect(clamp()[0]!.params).toMatchObject({ clampHeight: 8.5, needed: 10.5 })
    await s.run('plan.setup.update', { planId, setupId, clampHeight: '8' })
    expect(clamp()).toEqual([])
  })

  // workholding.md#links-and-safe-heights: modelled items supersede the clamp height
  it('with workholding items the links follow them and the clamp height is ignored', async () => {
    const { s, planId, setupId } = await onePlan()
    const low = () => list(s, planId).links.find((l) => l.setupId === setupId)!.links?.low
    await s.run('plan.setup.update', { planId, setupId, clampHeight: '12' })
    const rules = () => list(s, planId).warnings.map((w) => w.rule)
    expect(rules()).toContain('clampsAboveClearance')
    // the link over the uncut stock waits for clamps below the clearance height
    const before = low()!
    await s.run('plan.workholding.set', {
      planId,
      setupId,
      items: [{ kind: 'screw', center: ['95', '55'] }],
    })
    const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
      .value as { jobId: string }
    expectOk(await s.d.job(jobId).unwrap().result)
    expect(rules()).not.toContain('clampsAboveClearance')
    expect(rules()).not.toContain('clampHeightUnknown')
    expect(low()).toBeGreaterThan(before)
    const out = await exported(s, planId)
    expect(out.lowLinks).toBeGreaterThan(0)
    expect(out.text).toContain('Every move checked')
    expect(out.text).not.toContain('Keep clamps below')
  })

  // alignment.md S12: the toolpaths are in the WCS, the stock field and the items in the setup frame
  it('a moved work zero keeps the field and the workholding items in the toolpaths frame', async () => {
    const { s, planId, setupId } = await onePlan()
    // a tall block off the stock's left side: clear of the pockets' link in the setup frame, but
    // under it if the link (shifted −40, −25 into the WCS) were read without the zero added back
    await s.run('plan.workholding.set', {
      planId,
      setupId,
      items: [{ kind: 'block', center: ['-18', '5'], length: '4', width: '4', top: '8' }],
    })
    const generate = async () => {
      const { jobId } = expectOk(await s.d.dispatch('plan.toolpath.generate', { planId }, ui))
        .value as { jobId: string }
      expectOk(await s.d.job(jobId).unwrap().result)
    }
    await generate()
    const levels = (t: string) =>
      t
        .split('\n')
        .filter((l) => /^G0 Z-?[\d.]+$/.test(l))
        .map((l) => Number(l.slice(4)))
    const corner = await exported(s, planId)
    expect(corner.lowLinks).toBeGreaterThan(0)
    await s.run('plan.setup.update', { planId, setupId, zero: { at: ['40', '25'] } })
    await generate()
    const moved = await exported(s, planId)
    // the same links: the same levels and number of low links, the moves 40, 25 mm over
    expect(moved.lowLinks).toBe(corner.lowLinks)
    expect(levels(moved.text)).toEqual(levels(corner.text))
    // the moves are in the WCS: left of the moved zero
    expect(moved.text).toMatch(/ X-\d/)
  })
})

// DF64 L3: the scenes draw the exported moves; the tool runs' times subtract the links' savings
describe('lowered links for the scenes', () => {
  it('rebuild the linked toolpaths from the generated ones and time the tool runs', async () => {
    const { s, planId, setupId, toolpaths } = await onePlan()
    await s.run('plan.setup.update', { planId, setupId, clampHeight: '0' })
    const row = list(s, planId).links[0]!.links!
    const ids = s.plan(planId).setups[0]!.operations.map((o) => o.id)
    expect(row.lowered.map((l) => [l.from, l.into])).toEqual([
      [ids[0], ids[1]],
      [ids[1], ids[2]],
    ])
    const generated = s.plan(planId).setups[0]!.operations.map((o) => ({
      id: o.id,
      toolpath: (
        s.query('plan.toolpath.get', { planId, planOperationId: o.id }) as {
          toolpath: Toolpath
        }
      ).toolpath,
    }))
    const plan = expectOk(loadPlan(s.d.doc, planId, 'test'))
    const inputs = expectOk(planOperationInputs(s.d.doc, planId, undefined, region2d))
    const links = currentSetupLinks(inputs, toolpaths, plan.setups[0]!, plan.stock, plan.machine)!
    // the same moves the export writes, from the generated toolpaths and the lowered links
    expect(namedProgram(generated, row.lowered, [])).toEqual(links.toolpaths)
    expect(namedProgram(generated, [], [])).toEqual(generated.map((g) => g.toolpath))
    // DF1397: without one of the two a link joins, neither is rewritten
    const [first, , last] = generated
    expect(namedProgram([first!, last!], row.lowered, [])).toEqual([
      first!.toolpath,
      last!.toolpath,
    ])
    const saved = row.lowered.reduce((t, l) => t + l.savedSeconds, 0)
    expect(saved).toBeCloseTo(row.savedSeconds!, 1)
    // one tool run: it saves what the setup saves; a run of one operation saves nothing
    expect(runLinkSavings(row.lowered, ids)).toBeCloseTo(saved, 9)
    expect(runLinkSavings(row.lowered, [ids[2]!])).toBe(0)
    expect(runLinkSavings(row.lowered, ids.slice(1))).toBeCloseTo(row.lowered[1]!.savedSeconds, 9)
    // DF225 U2: each lowered link's length saved, and the travel pass's rows (none raised here)
    for (const l of row.lowered) expect(l.savedLength).toBeGreaterThan(0)
    expect(row).toMatchObject({ raised: 0, raisedSeconds: 0, raisedRuns: [] })
  })
})

describe('export with minimum retraction', () => {
  it('lowers the links, writes the clamp line and adds the air-pass note; full is unchanged', async () => {
    const { s, planId, setupId } = await onePlan()
    await s.run('plan.setup.update', { planId, setupId, retraction: 'full' })
    const full = await exported(s, planId)
    expect(full.lowLinks).toBe(0)
    expect(full.text).not.toMatch(/Keep clamps below/)
    await s.run('plan.setup.update', { planId, setupId, retraction: 'minimum', clampHeight: '0' })
    const min = await exported(s, planId)
    expect(min.lowLinks).toBe(2)
    expect(min.text).toMatch(/Keep clamps below Z 0 mm: links pass 2 mm above them/)
    expect(min.text.split('\n').length).toBeLessThan(full.text.split('\n').length)
    // the cut lines are the same
    const cuts = (t: string) => t.split('\n').filter((l) => /^G1|^G2|^G3/.test(l))
    expect(cuts(withoutAppVersion(min.text))).toEqual(cuts(withoutAppVersion(full.text)))
  })

  it('a section resume starts its operation as generated, from the clearance height (M5)', async () => {
    const { s, planId, setupId } = await onePlan()
    await s.run('plan.setup.update', { planId, setupId, clampHeight: '0' })
    const [first, next, second] = s.plan(planId).setups[0]!.operations.map((o) => o.id)
    const done = [first!, next!]
    const resumed = await exported(s, planId, second, done)
    // one link left (none: the resumed operation is the last), nothing lowered
    expect(resumed.lowLinks).toBe(0)
    await s.run('plan.setup.update', { planId, setupId, retraction: 'full' })
    const full = await exported(s, planId, second, done)
    // the same program but for the header's clamp line
    const body = (t: string) => t.slice(t.indexOf('G90'))
    expect(body(resumed.text)).toBe(body(full.text))
  })
})

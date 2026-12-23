// DF1133: `plan.tool.assign` and `plan.tool.suggest` on a pass with its own tool, by the operation
// it is machined as (`<op>_slope`, `<op>_rough`).
// Spec: docs/modes/plan-v0.4.md#replace-tool-in-a-run
import { describe, expect, it } from 'vitest'
import { libraryInput } from '../../library/library.fixture'
import { flat6 } from '../plan.fixture'
import { setupProgram } from '../program-tools'
import { ball, sloped, vbit } from './slope.fixture'

const SLOPE = { center: ['40', '15'], length: '50', width: '12', depth: '0.5', angle: '30°' } as {
  center: [string, string]
  length: string
  width: string
  depth: string
  angle: string
}
const FLAT = { center: ['40', '38'] as [string, string], length: '50', width: '14', depth: '3' }

/** A sloped pocket finished with a ball, a flat one; the library: Flat 6, Ball 6, V 90, Ball 3. */
async function plan() {
  const x = await sloped([SLOPE, FLAT], [ball('6'), vbit('6', '90°'), ball('3')])
  const [flat, ball6, v, ball3] = x.ids as [string, string, string, string]
  const [slope, pocket] = x.ops().map((o) => o.id) as [string, string]
  await x.update(slope, { passes: [{ type: 'slope', tool: ball6 }] })
  const setup = () => x.s.plan(x.planId).setups[0]!
  const itemOf = (copy: string | undefined) =>
    x.s.plan(x.planId).snapshots.find((c) => c.id === copy)?.libraryItemId
  const pass = (type: string) => setup().passes.find((p) => p.type === type)
  const suggest = (planOperationId: string) =>
    (
      x.s.query('plan.tool.suggest', { planId: x.planId, planOperationId }) as {
        tools: { toolLibraryItemId: string; designTool: boolean; matchesDesign: boolean }[]
      }
    ).tools
  const assign = (ids: readonly string[], toolLibraryItemId: string) => ({
    planId: x.planId,
    planOperationId: ids[0]!,
    toolLibraryItemId,
    ...(ids.length > 1 ? { also: ids.slice(1) } : {}),
  })
  return { ...x, slope, pocket, flat, ball6, v, ball3, setup, itemOf, pass, suggest, assign }
}

describe('a pass’s own tool by its machining id (DF1133)', () => {
  it('suggests the pass’s tool types, none as the design’s', async () => {
    const x = await plan()
    const tools = x.suggest(`${x.slope}_slope`)
    // the fixture's own library has a bull nose besides
    expect(tools.map((t) => t.toolLibraryItemId).sort()).toEqual(
      [x.ball6, x.v, x.ball3, x.s.tools.bull6].sort(),
    )
    expect(tools.some((t) => t.designTool || t.matchesDesign)).toBe(false)
    expect(x.suggest(x.slope).map((t) => t.toolLibraryItemId)).toContain(x.flat)
  })

  it('assigns the pass’s tool only; the preset of the old one goes', async () => {
    const x = await plan()
    const op = x.setup().operations.find((o) => o.id === x.slope)!
    await x.s.run('plan.tool.assign', x.assign([`${x.slope}_slope`], x.ball3))
    expect(x.itemOf(x.pass('slope')!.tool)).toBe(x.ball3)
    expect(x.setup().operations.find((o) => o.id === x.slope)).toEqual(op)
    // the old copy is used by nothing
    expect(x.s.plan(x.planId).snapshots.some((c) => c.libraryItemId === x.ball6)).toBe(false)
    const runs = setupProgram(x.s.plan(x.planId), x.setup().id)!.runs
    const run = runs.find((r) => r.operations.some((o) => o.id === `${x.slope}_slope`))!
    expect(x.itemOf(run.tool)).toBe(x.ball3)
  })

  it('a tool of the wrong type is refused, and nothing changes', async () => {
    const x = await plan()
    const before = x.s.plan(x.planId)
    const e = await x.s.failWith(
      'plan.tool.assign',
      x.assign([x.pocket, `${x.slope}_slope`], x.flat),
      'plan.pass',
    )
    expect(e.issues[0]).toMatchObject({ rule: 'decorTool', path: ['toolLibraryItemId'] })
    expect(x.s.plan(x.planId)).toEqual(before)
  })

  it('a roughing with whole operations: one run stays one, one undo step', async () => {
    const x = await plan()
    const big = (await x.s.run('library.tool.add', {
      values: { ...libraryInput(flat6()), name: 'Flat 6 other', diameter: '5.9' },
    })) as { id: string }
    const huge = (await x.s.run('library.tool.add', {
      values: { ...libraryInput(flat6()), name: 'Flat 12', diameter: '12' },
    })) as { id: string }
    await x.update(x.pocket, { passes: [{ type: 'rough', tool: x.flat }] })
    const rough = `${x.pocket}_rough`
    // 12 mm in a pocket 14 mm wide: over the roughing's share of the width
    const offered = x.suggest(rough).map((t) => t.toolLibraryItemId)
    expect(offered).toContain(big.id)
    expect(offered).not.toContain(huge.id)
    const before = x.s.plan(x.planId)
    await x.s.run('plan.tool.assign', x.assign([x.pocket, rough, rough], big.id))
    expect(x.itemOf(x.pass('rough')!.tool)).toBe(big.id)
    expect(x.itemOf(x.setup().operations.find((o) => o.id === x.pocket)!.tool)).toBe(big.id)
    await x.s.undo()
    expect(x.s.plan(x.planId)).toEqual(before)
  })

  it('an unknown pass and one marked as cut are refused', async () => {
    const x = await plan()
    const id = `${x.slope}_slope`
    const e = await x.s.failWith(
      'plan.tool.assign',
      x.assign([`${x.pocket}_slope`], x.ball3),
      'input.malformed',
    )
    expect(e.issues[0]).toMatchObject({ rule: 'unknownPlanOperation' })
    await x.update(x.slope, { passes: [{ type: 'slope', cut: true }] })
    await x.s.failWith('plan.tool.assign', x.assign([id], x.ball3), 'plan.status')
    expect(x.itemOf(x.pass('slope')!.tool)).toBe(x.ball6)
  })
})

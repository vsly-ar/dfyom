// @module-tag heavy
// DF891 PM1: a slope finish's pass margin (`margin`, `marginSides`): the tool centre stops that
// far short of the chosen sides of its region's box. Across passes (along the hinge, u here) a
// side across them (uMin, uMax) shortens every row, one along them (vMin, vMax) drops rows; along
// passes the other way round. Margin 0 or no side: the toolpath of no margin, byte for byte. A
// margin that leaves nothing is refused (`slopeMarginEmpty`); one that applies is noted
// (`slopeMargin`, info). The params persist and read back.
// Spec: docs/plans/proposal-pass-margins.md#the-toolpath, docs/modes/sloped-floor.md#pass-margin-df891
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import { toGeneratorInputs } from '../../toolpath/inputs'
import type { Toolpath, Vec3 } from '../../toolpath/model'
import { planOperationInputs } from '../inputs'
import { PlanDtoSchema } from '../plan.dto'
import { decorPlanOperationId } from './roughing'
import { port, sloped } from './slope.fixture'

// the pocket: u 15…65, v 10…40, 15°, falling towards +v; a Ø6 ball (R 3): its centre area
// u 18…62, v 13…37
const POCKET = {
  center: ['40', '25'] as [string, string],
  length: '50',
  width: '30',
  depth: '2',
  angle: '15°',
}
const R = 3

/** Every fed move's end (cuts and links: the tool centre down on the slope). */
const fed = (tp: Toolpath): Vec3[] =>
  tp.passes
    .flatMap((p) => p.moves)
    .flatMap((m) => (m.kind === 'line' && (m.role === 'cut' || m.role === 'link') ? [m.to] : []))
const rows = (tp: Toolpath) =>
  tp.passes.flatMap((p) => p.moves).filter((m) => m.kind === 'line' && m.role === 'cut').length

describe('the slope finish’s pass margin (DF891 PM1)', () => {
  it('across: Left/Right shorten every row, Front/Back drop rows; 0 or no side changes nothing', async () => {
    const { ops, update, feeds, toolpath } = await sloped([POCKET])
    const pocket = ops()[0]!
    await update(pocket.id, { passes: [{ type: 'slope', feeds }] })
    const id = decorPlanOperationId(pocket.id, 'slope')
    const plain = toolpath(id)
    const json = (tp: Toolpath) => JSON.stringify({ ...tp, cutter: undefined })
    // margin 0 or no side: the same toolpath
    await update(pocket.id, { passes: [{ type: 'slope', params: { margin: '4' } }] })
    expect(json(toolpath(id))).toBe(json(plain))
    await update(pocket.id, {
      passes: [{ type: 'slope', params: { margin: '0', marginSides: 'uMin,vMax' } }],
    })
    expect(json(toolpath(id))).toBe(json(plain))

    // Left and Right: every row shorter by 4 at both ends, as many rows
    await update(pocket.id, {
      passes: [{ type: 'slope', params: { margin: '4', marginSides: 'uMin,uMax' } }],
    })
    const sides = toolpath(id)
    expect(rows(sides)).toBe(rows(plain))
    const u = fed(sides).map((p) => p[0])
    expect(Math.min(...u)).toBeGreaterThanOrEqual(15 + R + 4 - 1e-6)
    expect(Math.max(...u)).toBeLessThanOrEqual(65 - R - 4 + 1e-6)
    expect(Math.min(...u)).toBeLessThan(15 + R + 4 + 0.01)

    // Back (vMax, the deep end here): rows dropped, none within 4 + R of it
    await update(pocket.id, {
      passes: [{ type: 'slope', params: { margin: '4', marginSides: 'vMax' } }],
    })
    const back = toolpath(id)
    expect(rows(back)).toBeLessThan(rows(plain))
    const v = fed(back).map((p) => p[1])
    expect(Math.max(...v)).toBeLessThanOrEqual(40 - R - 4 + 1e-6)
    expect(Math.min(...v)).toBeLessThan(10 + R + 0.01)
  }, 180_000)

  it('along: Front/Back shorten every row, Left/Right drop rows', async () => {
    const { ops, update, feeds, toolpath } = await sloped([POCKET])
    const pocket = ops()[0]!
    await update(pocket.id, { passes: [{ type: 'slope', feeds, params: { angle: '90°' } }] })
    const id = decorPlanOperationId(pocket.id, 'slope')
    const plain = toolpath(id)
    await update(pocket.id, {
      passes: [{ type: 'slope', params: { margin: '2.5', marginSides: 'vMin' } }],
    })
    const front = toolpath(id)
    expect(rows(front)).toBe(rows(plain))
    expect(Math.min(...fed(front).map((p) => p[1]))).toBeGreaterThanOrEqual(10 + R + 2.5 - 1e-6)
    await update(pocket.id, {
      passes: [{ type: 'slope', params: { margin: '5', marginSides: 'uMin,uMax' } }],
    })
    const both = toolpath(id)
    expect(rows(both)).toBeLessThan(rows(plain))
    const u = fed(both).map((p) => p[0])
    expect(Math.min(...u)).toBeGreaterThanOrEqual(15 + R + 5 - 1e-6)
    expect(Math.max(...u)).toBeLessThanOrEqual(65 - R - 5 + 1e-6)
  }, 180_000)

  it('noted while it applies, refused when it leaves nothing; persisted and read back', async () => {
    const { s, planId, ops, update, feeds, warnings } = await sloped([POCKET])
    const pocket = ops()[0]!
    await update(pocket.id, {
      passes: [{ type: 'slope', feeds, params: { margin: '4', marginSides: 'uMax,uMin' } }],
    })
    const note = warnings().filter((w) => w.rule === 'slopeMargin')
    expect(note.map((w) => [w.severity, w.params['margin'], w.params['sides']])).toEqual([
      ['info', 4, 'uMin,uMax'],
    ])
    expect(note[0]!.message).toMatch(/slope left short: 4 mm at left, right/)
    // stored as entered, in side order; the DTO parses back the same
    const plan = s.plan(planId)
    const pass = plan.setups.flatMap((x) => x.passes).find((p) => p.type === 'slope')!
    expect(pass.params.marginSides).toEqual(['uMin', 'uMax'])
    expect(pass.params.margin?.source).toBe('4')
    expect(PlanDtoSchema.parse(JSON.parse(JSON.stringify(plan)))).toEqual(plan)
    // a side that doesn't exist is refused
    await expect(
      update(pocket.id, { passes: [{ type: 'slope', params: { marginSides: 'top' } }] }),
    ).rejects.toThrow()
    // 23 on Front and Back of a 24 mm wide centre area: nothing left
    await update(pocket.id, {
      passes: [{ type: 'slope', params: { margin: '12.5', marginSides: 'vMin,vMax' } }],
    })
    const input = expectOk(planOperationInputs(s.d.doc, planId, undefined, port)).find(
      (i) => i.planOperationId === decorPlanOperationId(pocket.id, 'slope'),
    )!
    const refused = toGeneratorInputs(input, port)
    expect(refused.isErr()).toBe(true)
    expect(refused.unwrapErr().issues[0]?.rule).toBe('slopeMarginEmpty')
    // cleared: no margin, no note
    await update(pocket.id, {
      passes: [{ type: 'slope', params: { margin: null, marginSides: null } }],
    })
    expect(warnings().filter((w) => w.rule === 'slopeMargin')).toEqual([])
  }, 180_000)
})

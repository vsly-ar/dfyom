// @module-tag heavy
// DF965: every tab of a profile counts its thickness from the bottom at that tab, so over a bottom
// cut up unevenly by another setup each tab is as thick as set, none thicker or thinner
// (docs/modes/plan-v0.2.md#material-removed-by-earlier-setups). Both setups' exported programs are
// swept (`cut`); what stays at each tab is what holds the part.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { planOperationInputs } from './inputs'
import { cut, rect, skinSheet, type Sheet, type SkinSheet } from './skin.fixture'

const TAB = 1.2
const tabs = { count: '4', width: '8 mm', thickness: '1.2 mm' }
/** The part: 80 × 60 at (100, 60); its 4 tabs at the middles of its walls. */
const PART = { x0: 60, x1: 140, y0: 30, y1: 90 }

type Wall = 'front' | 'right' | 'back' | 'left'

/**
 * Each wall's tab: the least and most material at its columns (the top neither raw nor cut to full
 * depth), in the slot and against the part's own bottom beside it.
 */
function tabsOf(c: Sheet): Record<Wall, { least: number; most: number }> {
  const at: Record<Wall, number[]> = { front: [], right: [], back: [], left: [] }
  for (let x = 55.25; x < 145; x += 0.5)
    for (let y = 25.25; y < 95; y += 0.5) {
      if (x > PART.x0 && x < PART.x1 && y > PART.y0 && y < PART.y1) continue
      const z = c.top(x, y)
      if (z > -1e-6 || z <= -6) continue
      const [px, py] = [
        Math.min(PART.x1 - 0.75, Math.max(PART.x0 + 0.75, x)),
        Math.min(PART.y1 - 0.75, Math.max(PART.y0 + 0.75, y)),
      ]
      const wall: Wall =
        y < PART.y0 ? 'front' : y > PART.y1 ? 'back' : x < PART.x0 ? 'left' : 'right'
      at[wall].push(Math.min(z - c.bottom(x, y), z - c.bottom(px, py)))
    }
  const of = (v: number[]) => {
    expect(v.length).toBeGreaterThan(60)
    return { least: +Math.min(...v).toFixed(6), most: +Math.max(...v).toFixed(6) }
  }
  return { front: of(at.front), right: of(at.right), back: of(at.back), left: of(at.left) }
}

const all = (t: number) => ({ least: t, most: t })
const asSet = { front: all(TAB), right: all(TAB), back: all(TAB), left: all(TAB) }

/**
 * A sheet whose bottom is cut up under some tabs: a bottom pocket across the slot and into the part
 * at the left tab (`left` mm deep) and at the right one (`right`), none under the front and back.
 */
async function stepped(o: {
  left?: number
  right?: number
  topFirst?: boolean
  general?: boolean
}): Promise<SkinSheet> {
  const s = await skinSheet()
  const partId = s.partId
  const on = 'stock.bottom'
  // the bottom face's frame mirrors y: at y = 60 its x is the top's
  const pocket = async (x: number, depth: number) =>
    s.run('design.pocket.add', {
      partId,
      on,
      shape: { ...rect([x, 60], 16, 24), cornerRadius: '2 mm' },
      depth: `${depth} mm`,
    })
  if (o.left !== undefined) await pocket(57, o.left)
  if (o.right !== undefined) await pocket(143, o.right)
  if (o.general === true) {
    const shape = { ...rect([0, 0], 80, 60), cornerRadius: '0 mm', rotation: '0' }
    await s.run('design.shape.add', { partId, items: [shape] })
    await s.run('design.profile.add', {
      partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['100 mm', '60 mm'] },
      slotWidth: '6 mm',
      tabs,
    })
  } else await s.outline([100, 60], 80, 60, { skin: null, tabs })
  await s.planIt()
  if (o.topFirst === true) {
    const top = s.plan(s.planId).setups.find((x) => x.name === 'Top')!
    await s.run('plan.setup.move', { planId: s.planId, setupId: top.id, toIndex: 0 })
  }
  return s
}

describe('each tab from the bottom at it (DF965)', () => {
  it('a stepped bottom: every tab as thick as set (it was 4.7 beside a 3.5 step)', async () => {
    const s = await stepped({ left: 2, right: 3.5 })
    const op = s
      .plan(s.planId)
      .setups.flatMap((x) => x.operations)
      .find((o) => o.designOperationIds.includes('profile1'))!
    const [input] = expectOk(planOperationInputs(s.d.doc, s.planId, [op.id], nodeRegion2d()))
    const lift = input!.tabLifts?.get('profile1')
    expect(lift?.lift).toBeCloseTo(3.5, 9)
    expect([...(lift?.tabs ?? [])].sort()).toEqual([0, 0, 2, 3.5])
    const c = await cut(s)
    expect(tabsOf(c)).toEqual(asSet)
    expect(c.pieces).toBe(1)
  })

  it('the general generator too', async () => {
    expect(tabsOf(await cut(await stepped({ left: 2, right: 3.5, general: true })))).toEqual(asSet)
  })

  it('cut up after the tabs: each thicker by its own step until then, as set at the end', async () => {
    const s = await stepped({ left: 2, right: 3.5, topFirst: true })
    const top = tabsOf(await cut(s, false, 'Top'))
    expect(top).toMatchObject({ front: all(TAB), back: all(TAB) })
    // the tabs over the pockets end 2 and 3.5 higher than the raw bottom's
    expect(top.left.least).toBeCloseTo(TAB + 2, 6)
    expect(top.right.least).toBeCloseTo(TAB + 3.5, 6)
    expect(tabsOf(await cut(s))).toEqual(asSet)
  })
})

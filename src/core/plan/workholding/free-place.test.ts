// DF1593: a new screw or block without a centre goes on (or against) the stock, clear of the other
// items, the cuts and the part where there is such a place.
// Spec: docs/modes/workholding.md#the-place-of-a-new-item-df1593
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import type { PlanWarning } from '../checks'
import { planSetup } from '../plan.fixture'
import { rect } from '../skin.fixture'

const STOCK = { length: 200, width: 110 }

interface Placed {
  readonly kind: string
  readonly bounds: readonly [readonly [number, number], readonly [number, number]] | null
}

/** A sheet of 200 × 110 with a pocket over its left half, cut out along `outline` if given. */
async function sheet(outline?: { x: number; y: number }) {
  const s = await planSetup({
    part: false,
    services: { region2d: nodeRegion2d() },
    stock: {
      name: 'Sheet',
      shape: 'block',
      length: `${STOCK.length}`,
      width: `${STOCK.width}`,
      thickness: '12',
      material: { name: '6061-T6', class: 'aluminum' },
    },
  })
  const { partId } = s
  await s.run('design.pocket.add', {
    partId,
    shape: { ...rect([60, 55], 60, 60), cornerRadius: '5 mm' },
    depth: '3',
  })
  if (outline !== undefined)
    await s.run('design.profile.add', { partId, shape: rect([100, 55], outline.x, outline.y) })
  await s.run('project.apply', {})
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  const setupId = s.plan(planId).setups[0]!.id
  const set = async (items: object[]) =>
    ((await s.run('plan.workholding.set', { planId, setupId, items })) as { items: Placed[] }).items
  const findings = () =>
    (s.query('plan.warning.list', { planId }) as { warnings: PlanWarning[] }).warnings
      .filter((w) => w.code.startsWith('plan.workholding'))
      .map((w) => w.rule)
  return { set, findings }
}

const inside = ({ bounds }: Placed) =>
  bounds !== null &&
  bounds[0][0] >= 0 &&
  bounds[0][1] >= 0 &&
  bounds[1][0] <= STOCK.length &&
  bounds[1][1] <= STOCK.width

describe('the place of a new screw or block (DF1593)', () => {
  it('a screw goes into the waste, clear of the cuts', async () => {
    const { set, findings } = await sheet({ x: 140, y: 100 })
    const [screw] = await set([{ kind: 'screw' }])
    // the outline's left edge is at X 30, its slot reaches further out
    expect(inside(screw!)).toBe(true)
    expect(screw!.bounds![1][0]).toBeLessThan(24)
    expect(findings()).not.toContain('inPart')
    expect(findings()).not.toContain('none')
  })

  it('screws added one by one keep off each other', async () => {
    const { set } = await sheet({ x: 140, y: 100 })
    const items = await set([{ kind: 'screw' }, { kind: 'screw' }, { kind: 'screw' }])
    expect(items.every(inside)).toBe(true)
    const at = items.map((i) => [
      (i.bounds![0][0] + i.bounds![1][0]) / 2,
      (i.bounds![0][1] + i.bounds![1][1]) / 2,
    ])
    for (const [a, b] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const)
      expect(Math.hypot(at[a]![0]! - at[b]![0]!, at[a]![1]! - at[b]![1]!)).toBeGreaterThanOrEqual(
        10,
      )
  })

  it('without waste it stands on the part clear of the cuts, and says so', async () => {
    const { set, findings } = await sheet()
    const [screw] = await set([{ kind: 'screw' }])
    expect(inside(screw!)).toBe(true)
    expect(screw!.bounds![1][0]).toBeLessThan(30)
    expect(findings()).toContain('inPart')
  })

  it('a block stands flush against the stock, the next one beside it', async () => {
    const { set } = await sheet()
    const block = { kind: 'block', length: '20', width: '20', top: '10' }
    const [a, b] = await set([block, block])
    expect(a!.bounds).toEqual([
      [-20, 45],
      [0, 65],
    ])
    expect(b!.bounds![1][0]).toBe(0)
    expect(Math.abs(b!.bounds![0][1] - 45)).toBeGreaterThanOrEqual(22)
  })

  it('a given centre stays, also beside the stock', async () => {
    const { set } = await sheet()
    const [screw] = await set([{ kind: 'screw', center: ['-10', '55'] }])
    expect(screw!.bounds).toEqual([
      [-14, 51],
      [-6, 59],
    ])
  })
})

// DF1178: a One way facing with an entered stepover under half the tool cuts as deep as adaptive
// clearing may at it; its first row, a slot, in steps of the slot's depth. The height field
// measures every row of the generated toolpaths.
// Spec: docs/plans/proposal-optimal-paths.md#narrow-facing-rows-df1178
import { describe, expect, it } from 'vitest'
import type { Pass } from '../toolpath/model'
import { sloped } from './passes/slope.fixture'

const D = 6
interface Field {
  readonly value: number
  readonly source: string
}

/** A facing of the 80 × 50 stock in aluminium, One way, rows `stepover` apart. */
async function facing(depth: string, region?: object) {
  const x = await sloped(
    [],
    [],
    async (s) => {
      await s.run('design.facing.add', {
        partId: s.partId,
        depth,
        ...(region === undefined ? {} : { region }),
      })
    },
    undefined,
    { name: 'Test', class: 'aluminum' },
  )
  const id = x.ops()[0]!.id
  const set = (feeds: object, params: object = {}) =>
    x.update(id, {
      passes: [
        { type: 'clear', params: { pattern: 'oneWay', direction: 'climb', ...params }, feeds },
        { type: 'floor', enabled: false },
      ],
    })
  await set({ auto: true, overrides: { stepover: '1.1' } })
  const feeds = () =>
    (
      x.s.query('plan.operation.list', { planId: x.planId }) as {
        operations: { id: string; feeds: Record<'stepdown' | 'stepover' | 'feedRate', Field> }[]
      }
    ).operations.find((o) => o.id === id)!.feeds
  return { ...x, id, set, feeds }
}

/** The material (width × depth at most, mm) each straight cut along X takes, on a 0.1 mm grid. */
function rowsOf(passes: readonly Pass[]) {
  const step = 0.1
  const top = new Float64Array(Math.round(50 / step))
  const rows: { y: number; z: number; width: number; depth: number; feed: number }[] = []
  let at: readonly number[] = [0, 0, 0]
  for (const m of passes.flatMap((p) => p.moves)) {
    if (!('to' in m)) continue
    const to = m.to
    if (m.kind !== 'rapid' && Math.abs(to[0]! - at[0]!) > 20) {
      let width = 0
      let depth = 0
      top.forEach((h, i) => {
        const y = (i + 0.5) * step
        if (Math.abs(y - to[1]!) > D / 2 || h <= to[2]! + 1e-6) return
        width += step
        depth = Math.max(depth, h - to[2]!)
        top[i] = to[2]!
      })
      rows.push({ y: to[1]!, z: to[2]!, width, depth, feed: (m as { feed?: number }).feed ?? 0 })
    }
    at = to
  }
  return { rows, top }
}

describe('narrow facing rows (DF1178)', () => {
  it('no row is over the slot’s or the narrow row’s depth, the face is down, and it is quicker', async () => {
    const x = await facing('1 mm')
    const deep = x.feeds().stepdown.value
    const now = x.toolpath(x.id)
    await x.set({ auto: true, overrides: { stepover: null } })
    const slot = x.feeds().stepdown.value
    expect(deep).toBeGreaterThan(1.5 * slot)
    const { rows, top } = rowsOf(now.passes)
    const wide = rows.filter((row) => row.width > 1.1 + 0.15)
    expect(wide.length).toBeGreaterThan(1)
    for (const row of rows) {
      const most = wide.includes(row) ? slot : deep
      expect(row.depth, JSON.stringify(row)).toBeLessThanOrEqual(most + 1e-6)
    }
    expect(Math.max(...top)).toBeCloseTo(-1, 6)
    // as before: the slot's depth entered
    await x.set({ auto: true, overrides: { stepover: '1.1', stepdown: String(slot) } })
    const before = x.toolpath(x.id).stats.estimatedSeconds
    expect(now.stats.estimatedSeconds).toBeLessThan(0.8 * before)
  })

  it('a band with an inner side keeps the slot’s depth in its toolpath', async () => {
    const x = await facing('0.6 mm', { band: { edge: 'front', width: '30' } })
    const now = rowsOf(x.toolpath(x.id).passes).rows
    await x.set({ auto: true, overrides: { stepover: null } })
    const slot = x.feeds().stepdown.value
    expect(Math.max(...now.map((row) => row.depth))).toBeLessThanOrEqual(slot + 1e-6)
  })

  it('stays at the slot’s depth both ways, conventional, at a wide stepover and with entered values', async () => {
    const x = await facing('1 mm')
    const deep = x.feeds().stepdown.value
    const now = { auto: true, overrides: { stepover: '1.1', feedRate: null } }
    for (const [feeds, params] of [
      [now, { pattern: 'zigzag' }],
      [now, { direction: 'conventional' }],
      [{ auto: true, overrides: { stepover: '3.2' } }, {}],
      [{ auto: true, overrides: { stepover: '1.1', feedRate: '500' } }, {}],
    ] as const) {
      await x.set(feeds, params)
      expect(x.feeds().stepdown.value).toBeLessThan(deep)
    }
    await x.set({ auto: true, overrides: { stepover: '1.1', stepdown: '0.25' } })
    expect(x.feeds().stepdown).toMatchObject({ value: 0.25, source: 'override' })
  })
})

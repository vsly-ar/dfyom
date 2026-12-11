// DF517 (C19): design.shape.item.update's undo title names the edit, read from the item before
// and after. Doc: docs/modes/design-v0.3.md#shape-definition
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { designSetup, type DesignSetup } from './design.fixture'

const region2d = nodeRegion2d()

const PATH = {
  kind: 'path',
  start: ['0', '0'],
  segments: [
    { kind: 'line', to: ['40', '0'] },
    { kind: 'arc', to: ['40', '30'], radius: '20', cw: false },
    { kind: 'bezier', c1: ['30', '40'], c2: ['10', '40'], to: ['0', '30'] },
  ],
  closed: true,
}

async function withPath(): Promise<DesignSetup> {
  const s = await designSetup({ services: { region2d } })
  await s.run('design.shape.add', {
    partId: s.partId,
    items: [PATH, { kind: 'rectangle', center: ['80', '20'], length: '20', width: '10' }],
  })
  return s
}

const titleOf = async (s: DesignSetup, index: number, fields: object): Promise<string> => {
  await s.run('design.shape.item.update', { partId: s.partId, shapeId: 'shape1', index, ...fields })
  return s.d.history.undoable.at(-1)!.title
}

/** The path's segments as edited so far, with `changed` applied (kept for the next edit). */
let current: Record<string, unknown>[] = []
const segs = (...changed: [number, object][]) => {
  for (const [k, v] of changed) current[k] = { ...current[k], ...v }
  return structuredClone(current)
}

describe('design.shape.item.update undo titles (DF517)', () => {
  it('names a segment edit', async () => {
    const s = await withPath()
    current = structuredClone(PATH.segments)
    expect(await titleOf(s, 0, { segments: segs([1, { radius: '25' }]) })).toBe(
      'Change Segment 2 radius',
    )
    expect(await titleOf(s, 0, { segments: segs([1, { smooth: '0.5' }]) })).toBe('Smooth Segment 2')
    expect(await titleOf(s, 0, { segments: segs([1, { smooth: '0.7' }]) })).toBe(
      'Change Segment 2 smoothing',
    )
    expect(await titleOf(s, 0, { segments: segs([0, { to: ['45', '0'] }]) })).toBe(
      'Move Segment 1 end',
    )
    expect(await titleOf(s, 0, { segments: segs([2, { c1: ['32', '42'] }]) })).toBe(
      'Move Segment 3 control',
    )
    expect(
      await titleOf(s, 0, {
        segments: segs([
          0,
          { kind: 'bezier', c1: ['10', '-5'], c2: ['30', '-5'], to: ['40', '0'] },
        ]),
      }),
    ).toBe('Change Segment 1 to Curve')
  })

  it('names added and removed segments, start, close', async () => {
    const s = await withPath()
    expect(
      await titleOf(s, 0, {
        segments: [...PATH.segments, { kind: 'line', to: ['-5', '10'] }],
      }),
    ).toBe('Add Line')
    expect(await titleOf(s, 0, { segments: PATH.segments })).toBe('Remove Segment 4')
    expect(await titleOf(s, 0, { start: ['0', '2'] })).toBe('Move Start')
  })

  it('names fillet edits', async () => {
    const s = await withPath()
    expect(await titleOf(s, 0, { fillets: [{ vertex: 1, radius: '3' }] })).toBe(
      'Add fillet at Segment 1',
    )
    expect(await titleOf(s, 0, { fillets: [{ vertex: 1, radius: '4' }] })).toBe(
      'Change fillet radius at Segment 1',
    )
    expect(await titleOf(s, 0, { fillets: [] })).toBe('Remove fillet at Segment 1')
  })

  it('names a Curve join turned smooth', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [
        {
          kind: 'path',
          start: ['0', '0'],
          segments: [
            { kind: 'bezier', c1: ['10', '10'], c2: ['20', '10'], to: ['30', '0'] },
            { kind: 'bezier', c1: ['40', '10'], c2: ['50', '10'], to: ['60', '0'] },
          ],
          closed: false,
        },
      ],
    })
    expect(
      await titleOf(s, 0, {
        segments: [
          { kind: 'bezier', c1: ['10', '10'], c2: ['20', '0'], to: ['30', '0'] },
          { kind: 'bezier', c1: ['40', '0'], c2: ['50', '10'], to: ['60', '0'] },
        ],
      }),
    ).toBe('Make smooth at Segment 1')
    expect(await titleOf(s, 0, { closed: true })).toBe('Close Path')
  })

  it('names other items by field', async () => {
    const s = await withPath()
    expect(await titleOf(s, 1, { length: '25' })).toBe('Change Rectangle length')
    expect(await titleOf(s, 1, { center: ['81', '20'] })).toBe('Move Rectangle')
    expect(await titleOf(s, 1, { op: 'subtract' })).toBe('Set Rectangle to Subtract')
    expect(await titleOf(s, 1, { length: '26', width: '11' })).toBe('Edit Rectangle')
  })
})

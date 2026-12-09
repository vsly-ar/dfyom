// QoL DF367: Add starts from the last values of the same kind, beside the last one; the defaults
// without one. Doc: docs/modes/design.md#add-from-the-last-values-df367
import { describe, expect, it } from 'vitest'
import { designSetup } from '../../../../core/design/design.fixture'
import { seededAddArgs } from './add-seed'
import { designPart } from './model'

const mm = (q: { exact: { num: string; den: string } }) => Number(q.exact.num) / Number(q.exact.den)

describe('seededAddArgs', () => {
  it('copies the last pocket’s size and depth, beside it; nothing without one', async () => {
    const s = await designSetup()
    const { partId } = s
    const part = () => designPart(s.d.doc, partId)!
    expect(seededAddArgs(part(), 'pocket', undefined)).toBeUndefined()
    await s.run('design.pocket.add', {
      partId,
      shape: {
        kind: 'rectangle',
        center: ['20', '30'],
        length: '40',
        width: '30',
        cornerRadius: '2',
      },
      depth: '5',
    })
    const args = seededAddArgs(part(), 'pocket', undefined)
    expect(args).toMatchObject({
      shape: { kind: 'rectangle', length: '40', width: '30', cornerRadius: '2' },
      depth: '5',
    })
    // the seeded args are a valid add, placed clear of the first pocket
    await s.run('design.pocket.add', { partId, ...args })
    const second = s.op('pocket2')
    if (second.kind !== 'pocket') throw new Error('pocket')
    expect(second.depth.source).toBe('5')
    expect(mm(second.shape.center[0])).toBe(20 + 40 + 5)
    // a drilling has no previous one: defaults
    expect(seededAddArgs(part(), 'drilling', undefined)).toBeUndefined()
  })
})

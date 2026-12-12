// DF614: the Simulation view's tool is the playhead operation's.
// Doc: docs/conventions/ui.md#tool-shape-df614-df615
import { describe, expect, it } from 'vitest'
import { playheadOperation } from './plan-scene-sim-tool'

describe('playheadOperation (DF614)', () => {
  const units = [
    { planOperationId: 'facing', inScope: false, start: 0 },
    { planOperationId: 'pocket', inScope: true, start: 0 },
    { planOperationId: 'pocket', inScope: true, start: 40 },
    { planOperationId: 'chamfer', inScope: true, start: 90 },
  ]
  it('the last scope unit started by the playhead; the first at 0; none without a scope', () => {
    expect(playheadOperation(units, 0)).toBe('pocket')
    expect(playheadOperation(units, 89.9)).toBe('pocket')
    expect(playheadOperation(units, 90)).toBe('chamfer')
    expect(playheadOperation(units, 500)).toBe('chamfer')
    expect(playheadOperation([units[0]!], 3)).toBeUndefined()
  })
})

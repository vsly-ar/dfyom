// The window's UI store: EB4's Edges selection filter (proposal-edge-finishes.md § Entry points,
// "Select edges first") against the item selection, a pick and another part.
// Doc: docs/conventions/ui.md#select-edges-eb4
import { describe, expect, it } from 'vitest'
import { createUiStore } from './ui-store'

describe('Edges selection filter (EB4)', () => {
  it('turning it on clears the item selection and any pick; edges are kept until it ends', () => {
    const s = createUiStore()
    s.getState().selectDesignMany(['pocket1', 'pocket2'], 'pocket1')
    s.getState().setPick({ owner: 'f', field: 'On', eligible: new Set(), onPick: () => {} })
    s.getState().selectEdges(['a'])
    expect(s.getState().edgeSelection).toBeNull()
    s.getState().setEdgeFilter(true)
    expect(s.getState()).toMatchObject({
      edgeSelection: { keys: [] },
      designMulti: null,
      pick: null,
      selection: { design: null },
    })
    s.getState().selectEdges(['a', 'b'])
    s.getState().setEdgeFilter(true)
    expect(s.getState().edgeSelection).toEqual({ keys: ['a', 'b'] })
    s.getState().setEdgeFilter(false)
    expect(s.getState().edgeSelection).toBeNull()
  })

  it('selecting an item, rows or another part ends it; clearing the selection does not', () => {
    const s = createUiStore()
    const on = () => {
      s.getState().setEdgeFilter(true)
      s.getState().selectEdges(['a'])
    }
    on()
    s.getState().select('design', null)
    expect(s.getState().edgeSelection).toEqual({ keys: ['a'] })
    s.getState().select('plan', 'op1')
    expect(s.getState().edgeSelection).toEqual({ keys: ['a'] })
    s.getState().select('design', 'edgeBreak1')
    expect(s.getState().edgeSelection).toBeNull()
    on()
    s.getState().selectDesignMany(['pocket1', 'pocket2'], 'pocket1')
    expect(s.getState().edgeSelection).toBeNull()
    on()
    s.getState().setDesignPart('part2')
    expect(s.getState().edgeSelection).toBeNull()
  })
})

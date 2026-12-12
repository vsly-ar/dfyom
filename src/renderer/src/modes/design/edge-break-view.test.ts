// The Add edge dropdown's options (QoL 2026-12-12 Q6, hardening DF662): a Clones source's edge is
// one entry with its copies ("… × 4", as the 3D pick makes one target of it), the single copies
// under it; "All top edges" first, adding every listed top edge as one change.
// Doc: docs/conventions/ui.md#edge-break-inspector-eb2
import { describe, expect, it } from 'vitest'
import { designSetup } from '../../../../core/design/design.fixture'
import { ALL_TOP_EDGES, allTopEdgeTargets, edgeCandidates } from './edge-break-view'

/** A 100 × 60 lid: a counterbored M4 hole cloned to the four corners, a pocket, an edge break. */
async function lid() {
  const s = await designSetup()
  const { partId } = s
  await s.run('design.hole.add', {
    partId,
    center: ['10', '10'],
    type: 'counterbore',
    fastener: 'M4',
  })
  await s.run('design.clones.add', {
    partId,
    source: { featureId: 'hole1' },
    rows: [{ kind: 'grid', cols: 2, rows: 2, du: '80', dv: '40' }],
  })
  await s.run('design.pocket.add', {
    partId,
    shape: { kind: 'rectangle', center: ['50', '30'], length: '30', width: '20' },
    depth: '4',
  })
  await s.run('design.edgeBreak.add', { partId, targets: [] })
  const feature = () => s.part().features!.find((f) => f.kind === 'edgeBreak')!
  return { s, feature }
}

describe('edgeCandidates (Q6)', () => {
  it('lists a Clones source’s edge once with its copies, the single copies grouped under it', async () => {
    const { s, feature } = await lid()
    const options = edgeCandidates(s.part(), feature(), 'mm')
    const top = options.filter((o) => o.group === undefined).map((o) => o.label)
    expect(top[0]).toBe('All top edges')
    expect(top).toContain('Bolt hole 1 · counterbore · Ø 8 mm × 4')
    expect(top).toContain('Pocket 1 · rim')
    // one entry per source edge, not one per copy
    expect(top.filter((l) => l.startsWith('Bolt hole 1'))).toHaveLength(2)
    // the single copies are still offered, grouped
    const copies = options.filter((o) => o.group !== undefined)
    expect(copies).toHaveLength(6)
    expect(copies.every((o) => o.value.startsWith('clones1_'))).toBe(true)
  })

  it('All top edges: every listed top-face edge as one target list (not the counterbore floor’s drill), copies by their source', async () => {
    const { s, feature } = await lid()
    const options = edgeCandidates(s.part(), feature(), 'mm')
    expect(options[0]!.value).toBe(ALL_TOP_EDGES)
    const targets = allTopEdgeTargets(s.part(), feature(), options)
    expect(targets.map((t) => t.edgeOf)).toEqual(['stock.top', 'hole1_counterbore', 'pocket1'])
    // one command: every edge broken, the copies with their source (EB5)
    await s.run('design.edgeBreak.update', {
      partId: s.partId,
      featureId: feature().id,
      targets,
    })
    const chamfers = s.part().operations.filter((o) => o.featureId === feature().id)
    expect(chamfers.length).toBe(1 + 4 + 1)
    expect(edgeCandidates(s.part(), feature(), 'mm').some((o) => o.value === ALL_TOP_EDGES)).toBe(
      false,
    )
  })
})

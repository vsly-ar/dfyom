// Pick edges (EB3), pure: the loops a selected edge break offers in the 3D view with their chips
// and states (free, picked, dimmed on another face, taken by another chamfer), a groove's two walls
// and a through edge's bottom loop, what a click does to the targets, "Chamfer all edges" of a
// face and the banner. Doc: docs/conventions/ui.md#pick-edges-eb3
import { describe, expect, it } from 'vitest'
import { designSetup, type DesignSetup } from '../../../../core/design/design.fixture'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import { nodeRegion2d } from '../../../../core/geometry/2d/testing/node-wasm'
import { faceTargets, pickBanner, pickCandidates, toggleArgs, toggledTargets } from './edge-pick'
import { designPart } from './model'

const region2d = nodeRegion2d()

/** A drilling, a pocket with an island, a through outside profile and a Line groove. */
async function part(): Promise<DesignSetup> {
  const s = await designSetup({ services: { region2d } })
  await s.run('design.drilling.add', { partId: s.partId, center: ['20', '20'], diameter: '6' })
  await s.run('design.line.add', {
    partId: s.partId,
    paths: [{ segment: { start: ['10', '45'], end: ['50', '45'] } }],
    depth: '2',
  })
  return s
}

const breakOf = (s: DesignSetup): FeatureDTO =>
  designPart(s.d.doc)!.dto.features!.find((f) => f.kind === 'edgeBreak')!

const view = (s: DesignSetup) => {
  const p = designPart(s.d.doc)!
  return pickCandidates(p, breakOf(s), region2d)
}

describe('pickCandidates (EB3)', () => {
  it('an empty edge break: every edge free, a groove as two walls, chips naming them', async () => {
    const s = await part()
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [] })
    const c = view(s)
    expect(c.map((x) => [x.edgeOf, x.side, x.state])).toEqual([
      ['drill1', undefined, 'free'],
      ['line1', 'left', 'free'],
      ['line1', 'right', 'free'],
    ])
    expect(c.map((x) => x.label)).toEqual([
      expect.stringMatching(/^Drilling 1/),
      expect.stringMatching(/^Line 1.* · Left$/),
      expect.stringMatching(/^Line 1.* · Right$/),
    ])
    // the walls are open lines either side of the groove's centre (y 45)
    const ys = (k: number) => c[k]!.points.map((p) => p[1])
    expect(c[1]!.open).toBe(true)
    expect(Math.min(...ys(1))).toBeGreaterThan(45)
    expect(Math.max(...ys(2))).toBeLessThan(45)
    expect(new Set(c.map((x) => x.key)).size).toBe(3)
  })

  it('a through profile: its outline on the top and its bottom loop on the bottom face', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['40', '30'], length: '30', width: '20' },
      side: 'outside',
      tabs: { count: '0' },
    })
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [] })
    const c = view(s)
    expect(c.map((x) => x.face)).toEqual(['stock.top', 'stock.bottom'])
    expect(c[1]!.label).toMatch(/bottom$/)
    expect(c[0]!.points[0]![2]).toBeGreaterThan(c[1]!.points[0]![2])
  })

  it('with edges: its face only (other faces dimmed), its own picked, another chamfer’s taken', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.drilling.add', { partId: s.partId, center: ['20', '20'], diameter: '6' })
    await s.run('design.drilling.add', { partId: s.partId, center: ['50', '20'], diameter: '6' })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['40', '30'], length: '70', width: '50' },
      side: 'outside',
      tabs: { count: '0' },
    })
    await s.run('design.chamfer.add', { partId: s.partId, edgeOf: 'drill2' })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      name: 'Top chamfers',
      targets: [{ edgeOf: 'drill1' }],
    })
    const c = view(s)
    const state = (edgeOf: string, face = 'stock.top') =>
      c.find((x) => x.edgeOf === edgeOf && x.face === face)?.state
    expect(state('drill1')).toBe('picked')
    expect(state('drill2')).toBe('taken')
    expect(c.find((x) => x.edgeOf === 'drill2')!.label).toMatch(/Chamfer 1$/)
    expect(state('profile1')).toBe('free')
    expect(state('profile1', 'stock.bottom')).toBe('dimmed')
    expect(pickBanner(breakOf(s), (f) => (f === 'stock.top' ? 'Stock top' : f))).toBe(
      'Pick edges for Top chamfers · Only edges on Stock top · Esc to finish',
    )
  })

  it('leaves out its own chamfers and an item that is off', async () => {
    const s = await part()
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [{ edgeOf: 'drill1' }] })
    expect(view(s).filter((x) => x.edgeOf.startsWith('edgeBreak'))).toEqual([])
    expect(view(s).some((x) => x.edgeOf === 'drill1')).toBe(true)
  })
})

describe('toggledTargets (EB3)', () => {
  const loop = (l: number | undefined, count = 3) => ({
    key: 'k',
    edgeOf: 'pocket1',
    face: 'stock.top',
    loop: l,
    loopCount: count,
  })

  it('a whole edge in, then out', () => {
    const c = { key: 'k', edgeOf: 'drill1', face: 'stock.top', loopCount: 1 }
    expect(toggledTargets([], c)).toEqual([{ edgeOf: 'drill1' }])
    expect(toggledTargets([{ n: 1, edgeOf: 'drill1' }], c)).toEqual([])
  })

  it('a loop of an edge with several: in and out of `loops`, all of them none stored', () => {
    expect(toggledTargets([], loop(1))).toEqual([{ edgeOf: 'pocket1', loops: [1] }])
    expect(toggledTargets([{ n: 1, edgeOf: 'pocket1', loops: [1] }], loop(0))).toEqual([
      { edgeOf: 'pocket1', loops: [0, 1] },
    ])
    expect(toggledTargets([{ n: 1, edgeOf: 'pocket1', loops: [0, 2] }], loop(1))).toEqual([
      { edgeOf: 'pocket1' },
    ])
    // a whole edge (no loops): the click takes that loop out
    expect(toggledTargets([{ n: 1, edgeOf: 'pocket1' }], loop(2))).toEqual([
      { edgeOf: 'pocket1', loops: [0, 1] },
    ])
    expect(toggledTargets([{ n: 1, edgeOf: 'pocket1', loops: [1] }], loop(1))).toEqual([])
  })

  it('a groove’s walls are targets of their own; the first pick sets the face, not a groove’s', () => {
    const wall = (side: 'left' | 'right') => ({
      key: side,
      edgeOf: 'line1',
      face: 'stock.top',
      loopCount: 1,
      side,
    })
    const both = toggledTargets([{ n: 1, edgeOf: 'line1', edgeSide: 'left' }], wall('right'))
    expect(both).toEqual([
      { edgeOf: 'line1', edgeSide: 'left' },
      { edgeOf: 'line1', edgeSide: 'right' },
    ])
    const empty = { id: 'edgeBreak1', kind: 'edgeBreak', name: 'Chamfer 1' } as FeatureDTO
    expect(toggleArgs(empty, wall('left'))).toEqual({
      targets: [{ edgeOf: 'line1', edgeSide: 'left' }],
    })
    expect(toggleArgs(empty, { ...loop(undefined, 1), face: 'stock.bottom' })).toEqual({
      on: 'stock.bottom',
      targets: [{ edgeOf: 'pocket1' }],
    })
  })
})

describe('faceTargets: Chamfer all edges (EB3, EBQ5 a)', () => {
  it('every whole edge on the face no chamfer breaks yet, grooves left out', async () => {
    const s = await part()
    await s.run('design.drilling.add', { partId: s.partId, center: ['70', '20'], diameter: '6' })
    await s.run('design.chamfer.add', { partId: s.partId, edgeOf: 'drill2' })
    const p = designPart(s.d.doc)!
    expect(faceTargets(p, 'stock.top')).toEqual([{ edgeOf: 'drill1' }])
    expect(faceTargets(p, 'stock.bottom')).toEqual([])
  })
})

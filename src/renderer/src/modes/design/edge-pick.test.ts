// Pick edges (EB3), pure: the loops a selected edge break offers in the 3D view with their chips
// and states (free, picked, dimmed on another face, taken by another chamfer), a groove's two walls
// and a through edge's bottom loop, what a click does to the targets, "Chamfer all edges" of a
// face and the banner; EB3b: each side of a stock face's outline (hidden in the offcut), toggled in
// and out of `sides`. EB3d: each side of a cut loop (`narrow`, the 3D view's Alt), in and out of
// its loop's target's `sides`. EB3c: the four vertical stock corners, in and out of the corners
// target. Doc: docs/conventions/ui.md#pick-edges-eb3
import { describe, expect, it } from 'vitest'
import { designSetup, type DesignSetup } from '../../../../core/design/design.fixture'
import type { FeatureDTO } from '../../../../core/design/feature.dto'
import { nodeRegion2d } from '../../../../core/geometry/2d/testing/node-wasm'
import {
  addToArgs,
  addToBreaks,
  addedTargets,
  chamferArgs,
  clickedSelection,
  faceTargets,
  pickBanner,
  pickCandidates,
  selectCandidates,
  selectedEdges,
  sharedFace,
  toggleArgs,
  toggledTargets,
} from './edge-pick'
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

/** The loops offered (EB3d: a cut loop's single sides, `narrow`, in `sideView`). */
const view = (s: DesignSetup) => {
  const p = designPart(s.d.doc)!
  return pickCandidates(p, breakOf(s), region2d).filter((c) => c.narrow !== true)
}

describe('pickCandidates (EB3)', () => {
  it('an empty edge break: every edge free, a groove as two walls, chips naming them', async () => {
    const s = await part()
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [] })
    const all = view(s)
    // EB3b: then the stock outline's sides, top and bottom
    expect(all.slice(3).map((x) => x.label)).toEqual([
      'Stock top · front',
      'Stock top · right',
      'Stock top · back',
      'Stock top · left',
      // EB3c: the vertical corners, cut from the top
      'Stock · front-left corner',
      'Stock · front-right corner',
      'Stock · back-right corner',
      'Stock · back-left corner',
      'Stock bottom · front',
      'Stock bottom · right',
      'Stock bottom · back',
      'Stock bottom · left',
    ])
    const c = all.slice(0, 3)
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

  it('with edges: every face pickable (DF669), its own picked, another chamfer’s taken', async () => {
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
    // DF669: a bottom edge is free, cut from below
    expect(state('profile1', 'stock.bottom')).toBe('free')
    expect(pickBanner(breakOf(s))).toBe('Pick edges for Top chamfers · Esc to finish')
  })

  it('DF669: a bottom edge picked after a top edge is a target on its face; its top loop stays free', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.drilling.add', { partId: s.partId, center: ['20', '20'], diameter: '6' })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['40', '30'], length: '70', width: '50' },
      side: 'outside',
      tabs: { count: '0' },
    })
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [{ edgeOf: 'drill1' }] })
    const bottom = view(s).find((x) => x.edgeOf === 'profile1' && x.face === 'stock.bottom')!
    const args = toggleArgs(breakOf(s), bottom)
    expect(args).toEqual({
      targets: [{ edgeOf: 'drill1' }, { edgeOf: 'profile1', on: 'stock.bottom' }],
    })
    await s.run('design.edgeBreak.update', { partId: s.partId, featureId: 'edgeBreak1', ...args })
    const c = view(s)
    const state = (face: string) => c.find((x) => x.edgeOf === 'profile1' && x.face === face)?.state
    expect(state('stock.bottom')).toBe('picked')
    expect(state('stock.top')).toBe('free')
    // a second click takes it out again
    const again = c.find((x) => x.edgeOf === 'profile1' && x.face === 'stock.bottom')!
    expect(toggleArgs(breakOf(s), again)).toEqual({ targets: [{ edgeOf: 'drill1' }] })
  })

  it('EB7: a fillet’s drilling mouth is dimmed with the reason on its chip', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.drilling.add', { partId: s.partId, center: ['20', '20'], diameter: '6' })
    await s.run('design.edgeBreak.add', { partId: s.partId, form: 'fillet', targets: [] })
    const d = view(s).find((x) => x.edgeOf === 'drill1')!
    expect(d.state).toBe('dimmed')
    expect(d.label).toMatch(/chamfer only$/)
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
    // EB3b: the stock outline first
    expect(faceTargets(p, 'stock.top', region2d)).toEqual([
      { edgeOf: 'stock.top' },
      { edgeOf: 'drill1' },
    ])
    expect(faceTargets(p, 'stock.bottom', region2d)).toEqual([{ edgeOf: 'stock.bottom' }])
    // broken already, or all in the offcut: left out
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'stock.bottom', sides: [0] }],
    })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '30'], length: '90', width: '50' },
      tabs: { count: '0' },
    })
    const q = designPart(s.d.doc)!
    expect(faceTargets(q, 'stock.top', region2d)).not.toContainEqual({ edgeOf: 'stock.top' })
    expect(faceTargets(q, 'stock.bottom', region2d)).not.toContainEqual({ edgeOf: 'stock.bottom' })
  })
})

describe('stock outline sides (EB3b)', () => {
  it('four open lines per stock face along its edges; picked, free (DF669: the bottom’s too) and taken per side', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      name: 'Front',
      targets: [{ edgeOf: 'stock.top', sides: [0] }],
    })
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [] })
    const p = designPart(s.d.doc)!
    const front = p.dto.features!.find((f) => f.name === 'Front')!
    const c = pickCandidates(p, front, region2d).filter((x) => x.edgeOf.startsWith('stock.'))
    expect(c.map((x) => [x.label, x.state])).toEqual([
      ['Stock top · front', 'picked'],
      ['Stock top · right', 'free'],
      ['Stock top · back', 'free'],
      ['Stock top · left', 'free'],
      ['Stock · front-left corner', 'free'],
      ['Stock · front-right corner', 'free'],
      ['Stock · back-right corner', 'free'],
      ['Stock · back-left corner', 'free'],
      ['Stock bottom · front', 'free'],
      ['Stock bottom · right', 'free'],
      ['Stock bottom · back', 'free'],
      ['Stock bottom · left', 'free'],
    ])
    // the top front edge: y = 0 at the stock top, the full length; the bottom's below it
    expect(c[0]!.open).toBe(true)
    // (lifted 0.05 mm into the air so it draws over the faces meeting there)
    for (const q of c[0]!.points) expect(q[1]).toBeCloseTo(-0.05, 6)
    expect(Math.abs(c[0]!.points[1]![0] - c[0]!.points[0]![0])).toBeCloseTo(
      p.loaded!.stock.length.canonical,
      6,
    )
    expect(c[8]!.points[0]![2]).toBeLessThan(c[0]!.points[0]![2])
    // the other edge break: the front is Front's (taken), the rest free
    const other = p.dto.features!.find((f) => f.name !== 'Front')!
    const d = pickCandidates(p, other, region2d).filter((x) => x.edgeOf === 'stock.top')
    expect(d.map((x) => x.state)).toEqual(['taken', ...Array(7).fill('free')])
    expect(d[0]!.label).toBe('Stock top · front · Front')
  })

  it('a rabbet across the front: that side is not offered', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['50', '2'], length: '200', width: '8' },
      depth: '3',
    })
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [] })
    const top = view(s).filter((x) => x.edgeOf === 'stock.top')
    expect(top.map((x) => x.label)).toEqual([
      'Stock top · right',
      'Stock top · back',
      'Stock top · left',
      'Stock · front-left corner',
      'Stock · front-right corner',
      'Stock · back-right corner',
      'Stock · back-left corner',
    ])
  })

  it('a click toggles a side in and out of `sides`; all four store none, the first sets the face', () => {
    const side = (k: number, face = 'stock.top') => ({
      key: `${face}${k}`,
      edgeOf: face,
      face,
      loopCount: 1,
      stockSide: k,
    })
    const empty = { id: 'edgeBreak1', kind: 'edgeBreak', name: 'Chamfer 1' } as FeatureDTO
    expect(toggleArgs(empty, side(1, 'stock.bottom'))).toEqual({
      on: 'stock.bottom',
      targets: [{ edgeOf: 'stock.bottom', sides: [1] }],
    })
    expect(toggledTargets([{ n: 1, edgeOf: 'stock.top', sides: [2] }], side(0))).toEqual([
      { edgeOf: 'stock.top', sides: [0, 2] },
    ])
    expect(toggledTargets([{ n: 1, edgeOf: 'stock.top', sides: [0, 1, 2] }], side(3))).toEqual([
      { edgeOf: 'stock.top' },
    ])
    expect(toggledTargets([{ n: 1, edgeOf: 'stock.top' }], side(1))).toEqual([
      { edgeOf: 'stock.top', sides: [0, 2, 3] },
    ])
    expect(toggledTargets([{ n: 1, edgeOf: 'stock.top', sides: [1] }], side(1))).toEqual([])
  })
})

describe('Clones copies (EB5)', () => {
  /** A counterbored hole cloned twice along u. */
  async function cloned(): Promise<DesignSetup> {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.hole.add', {
      partId: s.partId,
      center: ['20', '20'],
      fastener: 'M4',
      type: 'counterbore',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'hole1' },
      rows: [{ kind: 'offset', count: 2, du: '25', dv: '0' }],
    })
    return s
  }
  const counterbores = (s: DesignSetup) =>
    view(s).filter((x) => x.edgeOf.endsWith('hole1_counterbore'))

  it("a copy's loop picks its source: every copy picked with it, the click toggles the source", async () => {
    const s = await cloned()
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [] })
    const copy = counterbores(s).find((x) => x.edgeOf === 'clones1_3_hole1_counterbore')!
    expect(copy.source).toMatchObject({ edgeOf: 'hole1_counterbore', face: 'stock.top' })
    const args = toggleArgs(breakOf(s), copy)
    expect(args).toEqual({ on: 'stock.top', targets: [{ edgeOf: 'hole1_counterbore' }] })
    await s.run('design.edgeBreak.update', { partId: s.partId, featureId: breakOf(s).id, ...args })
    expect(counterbores(s).map((x) => [x.edgeOf, x.state])).toEqual([
      ['hole1_counterbore', 'picked'],
      ['clones1_2_hole1_counterbore', 'picked'],
      ['clones1_3_hole1_counterbore', 'picked'],
    ])
    // a second click on any copy takes the source (every copy) out again
    const again = counterbores(s).find((x) => x.edgeOf === 'clones1_2_hole1_counterbore')!
    expect(toggledTargets([{ n: 1, edgeOf: 'hole1_counterbore' }], again)).toEqual([])
  })

  it("a copy that is a target of its own toggles that copy only; another break's copies are taken", async () => {
    const s = await cloned()
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      targets: [{ edgeOf: 'clones1_2_hole1_counterbore' }],
    })
    expect(counterbores(s).map((x) => x.state)).toEqual(['free', 'picked', 'free'])
    const own = counterbores(s).find((x) => x.edgeOf === 'clones1_2_hole1_counterbore')!
    expect(toggledTargets([{ n: 1, edgeOf: 'clones1_2_hole1_counterbore' }], own)).toEqual([])
    // a second edge break: the first one's copy is taken (its chip names it)
    await s.run('design.edgeBreak.add', { partId: s.partId, name: 'Fine', targets: [] })
    const second = designPart(s.d.doc)!.dto.features!.find((f) => f.name === 'Fine')!
    const c = pickCandidates(designPart(s.d.doc)!, second, region2d).filter((x) =>
      x.edgeOf.endsWith('hole1_counterbore'),
    )
    expect(c.map((x) => x.state)).toEqual(['free', 'taken', 'free'])
  })

  it('a mirrored copy of a groove maps its wall to the other wall of the source', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.line.add', {
      partId: s.partId,
      paths: [{ segment: { start: ['10', '15'], end: ['60', '15'] } }],
      depth: '3',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['line1'] },
      rows: [{ kind: 'mirror', flip: 'v', at: '30' }],
    })
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [] })
    const walls = view(s).filter((x) => x.edgeOf === 'clones1_2_line1')
    expect(walls.map((x) => [x.side, x.source?.side])).toEqual([
      ['left', 'right'],
      ['right', 'left'],
    ])
  })

  it('DF1134: an island of a mirrored copy picks the island it is the image of', async () => {
    const s = await designSetup({ services: { region2d } })
    const circle = (x: string, y: string, diameter: string) => ({
      kind: 'circle',
      op: 'subtract',
      center: [x, y],
      diameter,
    })
    await s.run('design.shape.add', {
      partId: s.partId,
      name: 'Plate',
      items: [
        { kind: 'rectangle', op: 'add', center: ['15', '10'], length: '30', width: '20' },
        circle('8', '6', '3'),
        circle('20', '14', '6'),
      ],
    })
    const shapeId = s.part().shapes![0]!.id
    await s.run('design.pocket.add', {
      partId: s.partId,
      depth: '4',
      shape: { kind: 'named', shapeId, center: ['25', '15'] },
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1'] },
      rows: [
        { kind: 'mirror', flip: 'u', at: '50' },
        { kind: 'mirror', flip: 'v', at: '30' },
      ],
    })
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [] })
    const width = (x: { points: readonly (readonly number[])[] }) => {
      const u = x.points.map((p) => p[0]!)
      return Math.max(...u) - Math.min(...u)
    }
    const all = view(s)
    const own = all.filter((x) => x.edgeOf === 'pocket1')
    const copy = all.filter((x) => /^clones1_[234]_pocket1$/.test(x.edgeOf))
    expect(copy).toHaveLength(9)
    // the mirror image numbers the two islands the other way round
    expect(copy.some((c) => c.loop !== c.source!.loop)).toBe(true)
    for (const c of copy)
      expect(width(c)).toBeCloseTo(width(own.find((x) => x.loop === c.source!.loop)!), 1)
  })
})

describe('chips of copies (EB5 review)', () => {
  it('a Clones source and its copies say a click picks all of them; a copy-only target not', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.hole.add', {
      partId: s.partId,
      center: ['20', '20'],
      fastener: 'M4',
      type: 'counterbore',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'hole1' },
      rows: [{ kind: 'offset', count: 3, du: '18', dv: '0' }],
    })
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [] })
    const cb = () => view(s).filter((x) => x.edgeOf.endsWith('hole1_counterbore'))
    expect(cb()).toHaveLength(4)
    for (const x of cb()) expect(x.label).toMatch(/ · all 4$/)
    await s.run('design.edgeBreak.update', {
      partId: s.partId,
      featureId: breakOf(s).id,
      targets: [{ edgeOf: 'clones1_2_hole1_counterbore' }],
    })
    const own = cb().find((x) => x.edgeOf === 'clones1_2_hole1_counterbore')!
    expect(own.label).not.toMatch(/all/)
  })
})

describe('Edges selection filter (EB4)', () => {
  const sel = (s: DesignSetup, keys: readonly string[] = []) =>
    selectCandidates(designPart(s.d.doc)!, keys, region2d)

  it('offers every loop free, a chamfered one taken; the selection by canonical key', async () => {
    const s = await part()
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      name: 'Top chamfers',
      targets: [{ edgeOf: 'drill1' }],
    })
    const all = sel(s)
    expect(all.find((x) => x.edgeOf === 'drill1')).toMatchObject({
      state: 'taken',
      label: expect.stringMatching(/ · Top chamfers$/),
    })
    expect(all.filter((x) => x.state === 'free').length).toBe(all.length - 1)
    const right = all.find((x) => x.side === 'right')!
    const front = all.find((x) => x.edgeOf === 'stock.bottom' && x.stockSide === 0)!
    const chosen = sel(s, [right.canon, front.canon])
    expect(chosen.filter((x) => x.state === 'picked').map((x) => x.key)).toEqual([
      right.key,
      front.key,
    ])
    // in selection order; one on the top, one on the bottom: no shared face
    const edges = selectedEdges(chosen, [front.canon, right.canon])
    expect(edges.map((e) => [e.edge.edgeOf, e.loops])).toEqual([
      ['stock.bottom', 1],
      ['line1', 1],
    ])
    expect(sharedFace(edges.map((e) => e.edge))).toBeUndefined()
    // a key no loop has any more is left out
    expect(selectedEdges(chosen, ['gone|stock.top|-|-|-'])).toEqual([])
  })

  it('a click selects alone, Shift toggles, a click on nothing clears', () => {
    expect(clickedSelection(['a', 'b'], 'c', false)).toEqual(['c'])
    expect(clickedSelection(['a'], 'b', true)).toEqual(['a', 'b'])
    expect(clickedSelection(['a', 'b'], 'a', true)).toEqual(['b'])
    expect(clickedSelection(['a', 'b'], undefined, false)).toEqual([])
    expect(clickedSelection(['a', 'b'], undefined, true)).toEqual(['a', 'b'])
  })

  it('a copy selects its source with every copy; Chamfer makes one target of it', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.hole.add', {
      partId: s.partId,
      center: ['20', '20'],
      fastener: 'M4',
      type: 'counterbore',
    })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'hole1' },
      rows: [{ kind: 'offset', count: 3, du: '25', dv: '0' }],
    })
    const copy = sel(s).find((x) => x.edgeOf === 'clones1_3_hole1_counterbore')!
    expect(copy.label).toMatch(/ · all 4$/)
    const chosen = sel(s, [copy.canon])
    expect(
      chosen.filter((x) => x.edgeOf.endsWith('hole1_counterbore')).map((x) => x.state),
    ).toEqual(['picked', 'picked', 'picked', 'picked'])
    const edges = selectedEdges(chosen, [copy.canon])
    expect(edges).toHaveLength(1)
    expect(edges[0]!).toMatchObject({ edge: { edgeOf: 'hole1_counterbore' }, loops: 4 })
    expect(edges[0]!.label).not.toMatch(/all/)
    expect(chamferArgs(edges.map((e) => e.edge))).toEqual({
      on: 'stock.top',
      targets: [{ edgeOf: 'hole1_counterbore' }],
    })
  })

  it('Chamfer: loops of one edge into one target, stock sides into `sides`, grooves without a face', () => {
    const loop = (n: number) => ({
      key: `pocket1|stock.top|${n}`,
      edgeOf: 'pocket1',
      face: 'stock.top',
      loop: n,
      loopCount: 3,
    })
    const side = (k: number) => ({
      key: `stock.top|${k}`,
      edgeOf: 'stock.top',
      face: 'stock.top',
      stockSide: k,
      loopCount: 1,
    })
    expect(chamferArgs([loop(0), loop(2), side(0), side(1)])).toEqual({
      on: 'stock.top',
      targets: [
        { edgeOf: 'pocket1', loops: [0, 2] },
        { edgeOf: 'stock.top', sides: [0, 1] },
      ],
    })
    const wall = {
      key: 'w',
      edgeOf: 'line1',
      face: 'stock.top',
      side: 'left' as const,
      loopCount: 1,
    }
    expect(chamferArgs([wall])).toEqual({ targets: [{ edgeOf: 'line1', edgeSide: 'left' }] })
    // adding keeps what is there and skips what it covers
    expect(addedTargets([{ edgeOf: 'pocket1' }], [loop(1), side(3)])).toEqual([
      { edgeOf: 'pocket1' },
      { edgeOf: 'stock.top', sides: [3] },
    ])
  })

  it('Add to ▸: edge breaks on the shared face (or empty) that do not hold every edge yet', async () => {
    const s = await part()
    await s.run('design.edgeBreak.add', { partId: s.partId, name: 'Top', targets: [] })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      name: 'Bottom',
      on: 'stock.bottom',
      targets: [{ edgeOf: 'stock.bottom', sides: [0] }],
    })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      name: 'Drill',
      targets: [{ edgeOf: 'drill1' }],
    })
    const p = designPart(s.d.doc)!
    const all = sel(s)
    const top = all.find((x) => x.edgeOf === 'stock.top' && x.stockSide === 1)!
    const names = (keys: string[]) =>
      addToBreaks(
        p,
        selectedEdges(sel(s, keys), keys).map((e) => e.edge),
      ).map((f) => f.name)
    expect(names([top.canon])).toEqual(['Top', 'Drill'])
    const bottom = all.find((x) => x.edgeOf === 'stock.bottom' && x.stockSide === 2)!
    expect(names([bottom.canon])).toEqual(['Top', 'Bottom'])
    expect(names([top.canon, bottom.canon])).toEqual([])
    const drill = p.dto.features!.find((f) => f.name === 'Drill')!
    const edges = selectedEdges(sel(s, [top.canon]), [top.canon]).map((e) => e.edge)
    expect(addToArgs(drill, edges)).toEqual({
      targets: [{ edgeOf: 'drill1' }, { edgeOf: 'stock.top', sides: [1] }],
    })
    const empty = p.dto.features!.find((f) => f.name === 'Top')!
    expect(addToArgs(empty, edges)).toEqual({
      on: 'stock.top',
      targets: [{ edgeOf: 'stock.top', sides: [1] }],
    })
  })
})

describe('single sides of cut loops (EB3d)', () => {
  /** A 30 × 20 outside profile (sharp corners: 4 sides) and a 12 × 8 pocket. */
  async function cut(): Promise<DesignSetup> {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.profile.add', {
      partId: s.partId,
      shape: {
        kind: 'rectangle',
        center: ['40', '30'],
        length: '30',
        width: '20',
        cornerRadius: '0',
      },
      side: 'outside',
      tabs: { count: '0' },
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['40', '30'], length: '12', width: '8' },
      depth: '3',
    })
    return s
  }
  const sideView = (s: DesignSetup) =>
    pickCandidates(designPart(s.d.doc)!, breakOf(s), region2d).filter((c) => c.narrow === true)

  it("each side of a loop on its own face: an open line, 'side n', its loop and count", async () => {
    const s = await cut()
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [] })
    const sides = sideView(s)
    const outline = sides.filter((c) => c.edgeOf === 'profile1')
    expect(outline.map((c) => c.label)).toEqual(
      [1, 2, 3, 4].map((k) => `Profile 1 · outline · side ${k}`),
    )
    expect(outline.every((c) => c.open && c.points.length === 2 && c.face === 'stock.top')).toBe(
      true,
    )
    expect(outline.map((c) => c.cutSide)).toEqual(
      [0, 1, 2, 3].map((side) => ({ loop: 0, side, count: 4 })),
    )
    // the pocket's rounded rim: 8 sides (4 lines, 4 corner arcs)
    expect(sides.filter((c) => c.edgeOf === 'pocket1')).toHaveLength(8)
    // the line lies on the loop's own edge: side 1 of the outline along the front (y = 20)
    const front = outline[0]!.points
    expect(front.every((p) => Math.abs(p[1] - 20) < 1e-9 && p[2] === 0)).toBe(true)
  })

  it('a click toggles a side in and out of its loop’s `sides`; all of them: the whole loop', async () => {
    const s = await cut()
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [] })
    const side = (k: number) =>
      sideView(s).find((c) => c.edgeOf === 'profile1' && c.cutSide!.side === k)!
    expect(toggledTargets([], side(1))).toEqual([
      { edgeOf: 'profile1', loops: [0], sides: [1], sideCount: 4 },
    ])
    expect(toggleArgs(breakOf(s), side(1))).toEqual({
      on: 'stock.top',
      targets: [{ edgeOf: 'profile1', loops: [0], sides: [1], sideCount: 4 }],
    })
    const one = [{ n: 1, edgeOf: 'profile1', loops: [0], sides: [1], sideCount: 4 }]
    expect(toggledTargets(one, side(3))).toEqual([
      { edgeOf: 'profile1', loops: [0], sides: [1, 3], sideCount: 4 },
    ])
    expect(toggledTargets(one, side(1))).toEqual([])
    // the last side in: the whole loop; a side of a whole loop out: the other three
    const three = [{ n: 1, edgeOf: 'profile1', loops: [0], sides: [0, 1, 2], sideCount: 4 }]
    expect(toggledTargets(three, side(3))).toEqual([{ edgeOf: 'profile1' }])
    expect(toggledTargets([{ n: 1, edgeOf: 'profile1' }], side(2))).toEqual([
      { edgeOf: 'profile1', loops: [0], sides: [0, 1, 3], sideCount: 4 },
    ])
    // a click on the whole loop replaces its sides
    const whole = view(s).find((c) => c.edgeOf === 'profile1' && c.face === 'stock.top')!
    expect(toggledTargets(one, whole)).toEqual([{ edgeOf: 'profile1' }])
  })

  it("picked sides draw picked, the whole loop free; another break's sides take the whole loop", async () => {
    const s = await cut()
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      name: 'Front',
      targets: [{ edgeOf: 'profile1', sides: [0] }],
    })
    await s.run('design.edgeBreak.add', { partId: s.partId, name: 'Other', targets: [] })
    const p = designPart(s.d.doc)!
    const front = p.dto.features!.find((f) => f.name === 'Front')!
    const own = pickCandidates(p, front, region2d).filter((c) => c.edgeOf === 'profile1')
    expect(own.filter((c) => c.state === 'picked').map((c) => c.label)).toEqual([
      'Profile 1 · outline · side 1',
    ])
    expect(own.find((c) => c.narrow !== true && c.face === 'stock.top')!.state).toBe('free')
    const other = p.dto.features!.find((f) => f.name === 'Other')!
    const theirs = pickCandidates(p, other, region2d).filter((c) => c.edgeOf === 'profile1')
    expect(theirs.find((c) => c.narrow !== true && c.face === 'stock.top')).toMatchObject({
      state: 'taken',
      label: 'Profile 1 · outline · Front',
    })
    expect(theirs.filter((c) => c.narrow === true).map((c) => c.state)).toEqual([
      'taken',
      'free',
      'free',
      'free',
    ])
    expect(pickBanner(other, true)).toBe('Pick edges for Other · Alt for one side · Esc to finish')
  })

  it('Select edges: a side selected alone makes a target of that side', async () => {
    const s = await cut()
    const all = selectCandidates(designPart(s.d.doc)!, [], region2d)
    const side = all.find((c) => c.edgeOf === 'pocket1' && c.cutSide?.side === 2)!
    expect(side.label).toBe('Pocket 1 · rim · side 3')
    const edges = selectedEdges(selectCandidates(designPart(s.d.doc)!, [side.canon], region2d), [
      side.canon,
    ])
    expect(chamferArgs(edges.map((e) => e.edge))).toEqual({
      on: 'stock.top',
      targets: [{ edgeOf: 'pocket1', loops: [0], sides: [2], sideCount: 8 }],
    })
  })
})

describe('vertical stock corners (EB3c)', () => {
  const corner = (k: number) => ({
    key: `corner${k}`,
    edgeOf: 'stock.top',
    face: 'stock.top',
    loopCount: 1,
    stockCorner: k,
  })

  it('four vertical lines down the stock corners; picked, taken by another break, not the sides', async () => {
    const s = await designSetup({ services: { region2d } })
    await s.run('design.edgeBreak.add', {
      partId: s.partId,
      name: 'Corners',
      width: '2',
      targets: [{ edgeOf: 'stock.top', corners: [0, 2] }],
    })
    await s.run('design.edgeBreak.add', { partId: s.partId, targets: [] })
    const p = designPart(s.d.doc)!
    const mine = p.dto.features!.find((f) => f.name === 'Corners')!
    const top = pickCandidates(p, mine, region2d).filter((x) => x.edgeOf === 'stock.top')
    expect(top.map((x) => [x.label, x.state])).toEqual([
      ['Stock top · front', 'free'],
      ['Stock top · right', 'free'],
      ['Stock top · back', 'free'],
      ['Stock top · left', 'free'],
      ['Stock · front-left corner', 'picked'],
      ['Stock · front-right corner', 'free'],
      ['Stock · back-right corner', 'picked'],
      ['Stock · back-left corner', 'free'],
    ])
    // the front-left corner: x = y = 0 (lifted 0.05 into the air), from the top down the thickness
    const fl = top[4]!
    expect(fl.open).toBe(true)
    for (const q of fl.points) {
      expect(q[0]).toBeCloseTo(-0.05, 6)
      expect(q[1]).toBeCloseTo(-0.05, 6)
    }
    expect(fl.points[0]![2] - fl.points[1]![2]).toBeCloseTo(
      p.loaded!.stock.thickness.canonical + 0.1,
      6,
    )
    // the corner pockets offer no rim of their own
    expect(pickCandidates(p, mine, region2d).some((x) => x.edgeOf.includes('_edge'))).toBe(false)
    // the other edge break: Corners' corners are taken
    const other = p.dto.features!.find((f) => f.name !== 'Corners')!
    const d = pickCandidates(p, other, region2d).filter((x) => x.stockCorner !== undefined)
    expect(d.map((x) => x.state)).toEqual(['taken', 'free', 'taken', 'free'])
    expect(d[0]!.label).toBe('Stock · front-left corner · Corners')
  })

  it('a click toggles a corner in and out of the corners target; the sides stay apart', () => {
    const empty = { id: 'edgeBreak1', kind: 'edgeBreak', name: 'Chamfer 1' } as FeatureDTO
    expect(toggleArgs(empty, corner(2))).toEqual({
      on: 'stock.top',
      targets: [{ edgeOf: 'stock.top', corners: [2] }],
    })
    expect(toggledTargets([{ n: 1, edgeOf: 'stock.top', corners: [2] }], corner(0))).toEqual([
      { edgeOf: 'stock.top', corners: [0, 2] },
    ])
    expect(toggledTargets([{ n: 1, edgeOf: 'stock.top', corners: [2] }], corner(2))).toEqual([])
    // the outline and the corners are two targets of Stock top
    const both = toggledTargets([{ n: 1, edgeOf: 'stock.top', corners: [1] }], {
      key: 'side0',
      edgeOf: 'stock.top',
      face: 'stock.top',
      loopCount: 1,
      stockSide: 0,
    })
    expect(both).toEqual([
      { edgeOf: 'stock.top', corners: [1] },
      { edgeOf: 'stock.top', sides: [0] },
    ])
    expect(
      toggledTargets(
        [
          { n: 1, edgeOf: 'stock.top' },
          { n: 2, edgeOf: 'stock.top', corners: [1] },
        ],
        corner(3),
      ),
    ).toEqual([{ edgeOf: 'stock.top' }, { edgeOf: 'stock.top', corners: [1, 3] }])
    // Chamfer of selected corners: one add on Stock top
    expect(chamferArgs([corner(3), corner(0)])).toEqual({
      on: 'stock.top',
      targets: [{ edgeOf: 'stock.top', corners: [0, 3] }],
    })
  })
})

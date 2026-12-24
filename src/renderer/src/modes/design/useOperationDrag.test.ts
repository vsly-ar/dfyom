// The selected pocket as the 3D view's handles take it (DF1190), on parts built through the real
// commands: its outline is the core's own, what it snaps to, values a formula holds, the edit a
// drag ends in, and the items without handles.
// Doc: docs/conventions/ui.md#move-and-resize-in-the-view-df1190
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../../../../core/geometry/2d/testing/node-wasm'
import type { OperationDragView } from '../../viewport/OperationDragLayer'
import { dragOperation, outlineOf, type DragShape } from '../../viewport/op-drag'
import { designPart } from './model'
import { operationFace, shapeLoops } from './outline'
import { designSetup } from '../../../../core/design/design.fixture'
import { draggedShape, operationDragTarget } from './useOperationDrag'

const port = nodeRegion2d()
type Args = Record<string, unknown>
const RECT = { kind: 'rectangle', center: ['30', '20'], length: '40', width: '20' }

async function setup(shape: Args = RECT, extra: Args = {}) {
  const s = await designSetup({ services: { region2d: port } })
  const run = (name: string, args: Args) => s.run(name, { partId: s.partId, ...args })
  const target = (id = 'pocket1') => operationDragTarget(designPart(s.d.doc), id, port)
  await s.run('project.variable.set', { name: 'gap', value: '12' })
  await run('design.pocket.add', { shape, depth: '4', ...extra })
  const view = (id?: string) => {
    const t = target(id)
    if (t === null || 'refused' in t) throw new Error(`no handles: ${JSON.stringify(t)}`)
    return t
  }
  const op = () => designPart(s.d.doc)!.loaded!.part.operations[0]!
  return { ...s, run, target, view, op }
}

const box = (points: readonly (readonly number[])[]) =>
  [0, 1].flatMap((i) => [
    Math.min(...points.map((p) => p[i]!)),
    Math.max(...points.map((p) => p[i]!)),
  ])

describe('the outline is the one that is cut', () => {
  it.each([
    ['plain', {}, undefined],
    ['rounded, low corner', { cornerRadius: '3' }, { u: 'min', v: 'min' }],
    ['turned', { rotation: '30' }, undefined],
    ['turned, anchored', { rotation: '30', cornerRadius: '3' }, { u: 'min', v: 'max' }],
    ['quarter turn, anchored', { rotation: '90' }, { u: 'max', v: 'min' }],
  ])('rectangle: %s', async (_, more, anchor) => {
    const s = await setup(
      { ...RECT, center: ['50', '30'], ...more },
      anchor === undefined ? {} : { anchor },
    )
    const part = designPart(s.d.doc)!
    const op = s.op()
    if (op.kind !== 'pocket') throw new Error('a pocket')
    const w = operationFace(op, part.loaded!.stock, part.table!).w
    const cut = box(shapeLoops(op.shape, w, { port, shapes: part.loaded!.part.shapes })[0]!)
    // the core's arcs are sampled
    box(outlineOf(s.view().shape)).forEach((x, i) => expect(x).toBeCloseTo(cut[i]!, 1))
  })

  it('stays so after a resize, the opposite side kept', async () => {
    const s = await setup({ ...RECT, rotation: '30' }, { anchor: { u: 'min', v: 'max' } })
    const v = s.view()
    const next = dragOperation('ne', v.shape, [8, 3], {
      held: v.held,
      lines: [],
      snap: 0,
      step: 0.01,
      min: v.min,
    }).shape
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      shape: draggedShape(v.dto, v.shape, next),
    })
    const after = s.view().shape
    outlineOf(after).forEach((p, i) =>
      p.forEach((x, k) => expect(x).toBeCloseTo(outlineOf(next)[i]![k]!, 3)),
    )
  })
})

describe('the edit of a drag', () => {
  const moved = (v: OperationDragView | { shape: DragShape }, more: Partial<DragShape>) => ({
    ...v.shape,
    ...more,
  })

  it('writes what changed, in the unit it was typed in', async () => {
    const s = await setup({ ...RECT, length: '1 in' })
    const v = s.view()
    expect(draggedShape(v.dto, v.shape, moved(v, { at: [33, 20] }))).toMatchObject({
      center: ['33', '20'],
      length: '1 in',
      width: '20',
    })
    const wider = draggedShape(v.dto, v.shape, moved(v, { length: 50.8 }))
    expect(wider['length']).toMatch(/^2(\.0+)? ?in$/)
  })

  it('never writes over a formula, and marks it', async () => {
    const s = await setup({ ...RECT, center: ['gap * 2', '20'], length: 'gap + 20' })
    const v = s.view()
    expect(v.held).toEqual({ x: true, y: false, length: true, width: false })
    const next = moved(v, { at: [99, 25], length: 70 })
    expect(draggedShape(v.dto, v.shape, next)).toMatchObject({
      center: ['gap * 2', '25'],
      length: 'gap + 20',
    })
    expect(v.labels.chip(v.shape)).toBe('ƒ 32 × 20 · X ƒ 24 Y 20')
  })

  it('leaves a Round rectangle Round', async () => {
    const s = await setup({ ...RECT, round: true })
    const v = s.view()
    expect(v.shape.round).toBe(true)
    const args = draggedShape(v.dto, v.shape, moved(v, { width: 30 }))
    expect(args).not.toHaveProperty('cornerRadius')
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'pocket1',
      shape: args,
    })
    const { shape } = s.view()
    expect([shape.round, shape.width, shape.cornerRadius]).toEqual([true, 30, 15])
  })
})

describe('what it snaps to', () => {
  it('the stock, the centre lines and the other shapes of its face', async () => {
    const s = await setup()
    await s.run('design.drilling.add', { partId: s.partId, center: ['77', '11'], diameter: '5' })
    await s.run('design.pocket.add', {
      partId: s.partId,
      on: 'stock.bottom',
      shape: { ...RECT, center: ['41', '20'] },
      depth: '4',
    })
    const us = s
      .view()
      .lines.filter((l) => l.axis === 'u')
      .map((l) => l.at)
    const { stock } = designPart(s.d.doc)!.loaded!
    const face = operationFace(s.op(), stock, designPart(s.d.doc)!.table!)
    expect(us).toEqual([0, face.local.length / 2, face.local.length, 77])
  })
})

describe('items without handles', () => {
  it('a clone instance names its original', async () => {
    const s = await setup()
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['pocket1'] },
      rows: [{ kind: 'offset', count: 1, du: '45', dv: '0' }],
    })
    const copy = designPart(s.d.doc)!.loaded!.part.operations.find((o) => o.id !== 'pocket1')!
    const instance = copy.id.replace(/_pocket1$/, '')
    for (const id of [copy.id, instance])
      expect(s.target(id)).toEqual({ refused: 'Copy of Pocket 1' })
    // the original still moves, its copy no line of its own
    expect(s.view().shape.at).toEqual([30, 20])
  })

  it('a pocket of another item and a piece of a split part name what they follow', async () => {
    const s = await setup()
    const part = designPart(s.d.doc)!
    const as = (dto: Partial<typeof part.dto>) =>
      operationDragTarget({ ...part, dto: { ...part.dto, ...dto } }, 'pocket1', port)
    const [pocket] = part.dto.operations
    if (pocket?.kind !== 'pocket') throw new Error('a pocket')
    expect(as({ operations: [{ ...pocket, roughingOf: 'pocket1' }] })).toEqual({
      refused: 'Part of Pocket 1',
    })
    const derivedFrom = { partId: s.partId } as NonNullable<typeof part.dto.derivedFrom>
    expect(as({ derivedFrom })).toEqual({ refused: `Follows ${part.dto.name}` })
  })

  it('a switched-off pocket, another kind and nothing selected: none', async () => {
    const s = await setup()
    await s.run('design.part.update', { partId: s.partId, disabled: ['pocket1'] })
    await s.run('design.drilling.add', { partId: s.partId, center: ['77', '11'], diameter: '5' })
    expect(s.target()).toBeNull()
    expect(s.target('drilling1')).toBeNull()
    expect(operationDragTarget(undefined, 'pocket1', port)).toBeNull()
  })

  it('a named shape has an outline to move', async () => {
    const s = await setup()
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [{ kind: 'rectangle', center: ['0', '0'], length: '20', width: '10' }],
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape1', center: ['70', '30'] },
      depth: '2',
    })
    const v = s.view('pocket2')
    expect([v.shape.kind, v.loops?.length, v.shape.at]).toEqual(['named', 1, [70, 30]])
    const args = draggedShape(v.dto, v.shape, { ...v.shape, at: [71, 30] })
    expect(args).toMatchObject({ kind: 'named', shapeId: 'shape1', center: ['71', '30'] })
  })

  it("a mark's stroke stays open in the outline that is dragged (DF1364)", async () => {
    const s = await setup()
    const item = { kind: 'path', closed: false, start: ['0', '0'] }
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [
        { ...item, segments: ['10,0', '10,8'].map((p) => ({ kind: 'line', to: p.split(',') })) },
      ],
    })
    await s.run('design.mark.add', {
      shape: { kind: 'named', shapeId: 'shape1', center: ['70', '30'] },
    })
    expect(s.view('mark1').loops?.map((l) => [l.length, l.open])).toEqual([[3, true]])
  })
})

describe('a laser mark has the same handles (DF1362)', () => {
  it('its rectangle and its named shape; a profile has none', async () => {
    const s = await setup()
    await s.run('design.mark.add', { shape: { ...RECT, center: ['60', '30'] } })
    const v = s.view('mark1')
    expect(v.kind).toBe('mark')
    await s.run('design.mark.update', {
      operationId: 'mark1',
      shape: draggedShape(v.dto, v.shape, { ...v.shape, at: [64, 31] }),
    })
    expect(s.view('mark1').shape.at).toEqual([64, 31])
    const { shapeId } = (await s.run('design.shape.add', {
      items: [
        {
          kind: 'path',
          start: ['0', '0'],
          segments: [{ kind: 'line', to: ['20', '0'] }],
          closed: false,
        },
      ],
    })) as { shapeId: string }
    await s.run('design.mark.update', {
      operationId: 'mark1',
      shape: { kind: 'named', shapeId, center: ['50', '20'] },
    })
    expect(s.view('mark1').shape.at).toEqual([50, 20])
    await s.run('design.profile.add', { shape: RECT, side: 'outside' })
    expect(s.target('profile1')).toBeNull()
  })
})

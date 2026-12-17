// FR8 in the Shape Editor's pure model: the repeat a Repeat kind starts with, an emptied polar
// angle removed, the repeat line of an item row, the repeat handle (second copy, mirror point),
// its drag and read-out, and a dragged angle written as an angle.
// Doc: docs/modes/design-v0.3.md#repeat-and-mirror-fr8, docs/conventions/ui.md#shape-editor
import { describe, expect, it } from 'vitest'
import type { ShapeItem, ShapeItemDTO } from '../../../../core/design/shape.dto'
import { qty } from '../../../../core/library/library.fixture'
import { dragHandle, handleReadout, itemHandles, repeatHandle } from '../../viewport/shape-handles'
import { repeatText } from './ShapeInspector'
import { dragUpdate, fieldRemove, itemNumbers, newRepeatArgs } from './shape-model'

type Item = ShapeItem<number>
const len = (s: string) => qty('length', s)
const board: Item = {
  kind: 'rectangle',
  op: 'add',
  center: [60, 10],
  length: 120,
  width: 20,
  cornerRadius: 0,
}
const notch: Item = {
  kind: 'rectangle',
  op: 'subtract',
  center: [9, 15],
  length: 6,
  width: 10,
  cornerRadius: 0,
}

describe('newRepeatArgs', () => {
  it('linear: two copies a width apart; polar about the items above; mirror through their centre', () => {
    expect(newRepeatArgs('linear', [board, notch], 1, 'mm')).toEqual({
      kind: 'linear',
      count: '2',
      step: ['12', '0'],
    })
    expect(newRepeatArgs('polar', [board, notch], 1, 'mm')).toEqual({
      kind: 'polar',
      count: '6',
      center: ['60', '10'],
    })
    expect(newRepeatArgs('mirror', [board, notch], 1, 'mm')).toEqual({
      kind: 'mirror',
      center: ['60', '10'],
      angle: '90',
    })
    // the first item: polar about the origin, mirror at its right edge
    expect(newRepeatArgs('polar', [board], 0, 'mm')).toMatchObject({ center: ['0', '0'] })
    expect(newRepeatArgs('mirror', [board], 0, 'mm')).toMatchObject({ center: ['120', '10'] })
    // inches: on a 1/16″ grid
    expect(newRepeatArgs('linear', [notch], 0, 'inch')).toMatchObject({ step: ['0.5', '0'] })
  })
})

const polarDto: ShapeItemDTO = {
  kind: 'circle',
  op: 'add',
  center: [len('0'), len('12')],
  diameter: len('4'),
  repeat: {
    kind: 'polar',
    count: qty('scalar', '24'),
    center: [len('0'), len('0')],
    angle: qty('angle', '15'),
  },
}

describe('repeat fields and rows', () => {
  it('an emptied polar angle is removed (360° ÷ count), not 0', () => {
    expect(fieldRemove(polarDto, ['repeat', 'angle'])).toEqual({
      repeat: { kind: 'polar', count: '24', center: ['0', '0'] },
    })
  })

  it('the row line names the kind, count and step or angle', () => {
    expect(repeatText(polarDto, 'mm')).toBe('⋯ Polar ×24  15°')
    const { repeat: _, ...plain } = polarDto
    expect(repeatText(plain as ShapeItemDTO, 'mm')).toBeUndefined()
    const linear = {
      ...plain,
      repeat: { kind: 'linear', count: qty('scalar', '10'), step: [len('12'), len('0')] },
    } as ShapeItemDTO
    expect(repeatText(linear, 'mm')).toBe('⋯ Linear ×10  12, 0')
  })

  it('a dragged angle is written as an angle (0.1° steps), added when it was absent', () => {
    const { angle: _, ...noAngle } = (polarDto as Extract<ShapeItemDTO, { kind: 'circle' }>)
      .repeat as Record<string, unknown>
    const dto = { ...polarDto, repeat: noAngle } as ShapeItemDTO
    const before = itemNumbers(dto)!
    const after = dragHandle(before, 'repeat', [-12 * Math.sin(0.3), 12 * Math.cos(0.3)])
    const fields = dragUpdate(dto, before, after, 0.5)
    expect(fields).toEqual({
      repeat: { kind: 'polar', count: '24', center: ['0', '0'], angle: '17.2' },
    })
  })
})

describe('repeat handle', () => {
  it('linear: on the second copy, its drag sets the step and reads it', () => {
    const item: Item = { ...notch, repeat: { kind: 'linear', count: 10, step: [12, 0] } }
    const h = repeatHandle(item)!
    expect(h).toMatchObject({
      id: 'repeat',
      at: [21, 15],
      role: { kind: 'repeat', repeat: 'linear' },
    })
    expect(itemHandles(item).at(-1)).toEqual(h)
    const moved = dragHandle(item, 'repeat', [24, 16])
    expect(moved.repeat).toEqual({ kind: 'linear', count: 10, step: [15, 1] })
    expect(handleReadout(moved, h)).toEqual({ kind: 'point', x: 15, y: 1 })
    // Shift: 15° steps from the item's centre
    expect(dragHandle(item, 'repeat', [24, 15.5], { shift: true }).repeat).toMatchObject({
      step: [expect.closeTo(15, 1), 0],
    })
  })

  it('polar: on the second copy turned about the centre, its drag sets the angle', () => {
    const tooth: Item = {
      ...notch,
      center: [12, 0],
      repeat: { kind: 'polar', count: 24, center: [0, 0] },
    }
    const h = repeatHandle(tooth)!
    expect(h.at[0]).toBeCloseTo(12 * Math.cos(Math.PI / 12), 9)
    expect(h.at[1]).toBeCloseTo(12 * Math.sin(Math.PI / 12), 9)
    expect(handleReadout(tooth, h)).toEqual({ kind: 'angle', deg: 15 })
    const r = dragHandle(tooth, 'repeat', [0, 12]).repeat
    expect(r?.kind === 'polar' && r.angle).toBeCloseTo(90, 9)
    // Shift: whole 15°
    const s = dragHandle(tooth, 'repeat', [12, 4], { shift: true }).repeat
    expect(s?.kind === 'polar' && s.angle).toBe(15)
  })

  it('mirror: on the line point, its drag moves the line; none on an offset item', () => {
    const item: Item = { ...notch, repeat: { kind: 'mirror', center: [60, 10], angle: 90 } }
    expect(repeatHandle(item)?.at).toEqual([60, 10])
    expect(dragHandle(item, 'repeat', [50, 10]).repeat).toEqual({
      kind: 'mirror',
      center: [50, 10],
      angle: 90,
    })
    const offset: Item = {
      kind: 'offset',
      op: 'add',
      shapeId: 'shape2',
      distance: 0,
      direction: 'outward',
      repeat: { kind: 'linear', count: 2, step: [5, 0] },
    }
    expect(repeatHandle(offset)).toBeUndefined()
  })
})

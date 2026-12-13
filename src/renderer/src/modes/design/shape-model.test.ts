// The Shape Editor's pure model (task U1): field and drag updates as `design.shape.item.update`
// fields, drag values in the written unit, issue placement, new items.
// Doc: docs/conventions/ui.md#shape-editor
import { describe, expect, it } from 'vitest'
import type { ShapeItemDTO } from '../../../../core/design/shape.dto'
import { qty } from '../../../../core/library/library.fixture'
import { dragControl } from '../../viewport/bezier-handles'
import {
  anyFormula,
  definitionNumbers,
  dragSource,
  dragUpdate,
  endVertex,
  fieldUpdate,
  issueField,
  issueItem,
  itemNumbers,
  itemSources,
  liveSource,
  newItemArgs,
  newItemPlace,
  newSegment,
  niceStep,
  numberAtPath,
  lengthSourceUp,
  penNewArgs,
  penUpdate,
  withoutItem,
  withoutSegment,
} from './shape-model'

const len = (s: string) => qty('length', s)
const rect: ShapeItemDTO = {
  kind: 'rectangle',
  op: 'add',
  center: [len('0'), len('0')],
  length: len('40'),
  width: len('20 mm'),
  cornerRadius: len('3'),
}
const path: ShapeItemDTO = {
  kind: 'path',
  op: 'add',
  start: [len('0'), len('0')],
  closed: true,
  segments: [
    { kind: 'line', to: [len('40'), len('0')] },
    { kind: 'arc', to: [len('40'), len('20')], radius: len('10'), cw: false },
    { kind: 'line', to: [len('0'), len('20')] },
  ],
  fillets: [{ vertex: 1, radius: len('2') }],
}

describe('shape model', () => {
  it('reads numbers (mm) from the stored item', () => {
    expect(itemNumbers(rect)).toMatchObject({ kind: 'rectangle', length: 40, width: 20 })
  })

  it('sends a point as its pair and a segment as the whole list', () => {
    expect(fieldUpdate(rect, ['length'], '60')).toEqual({ length: '60' })
    expect(fieldUpdate(rect, ['center', 1], '5')).toEqual({ center: ['0', '5'] })
    const u = fieldUpdate(path, ['segments', 1, 'radius'], '12')
    expect(u['segments']).toEqual([
      { kind: 'line', to: ['40', '0'] },
      { kind: 'arc', to: ['40', '20'], radius: '12', cw: false },
      { kind: 'line', to: ['0', '20'] },
    ])
  })

  it('writes a dragged value in the unit it was typed in, rounded to the step', () => {
    expect(dragSource(len('40'), 52.3456, 0.1)).toBe('52.3')
    expect(dragSource(len('20 mm'), 25.04, 0.5)).toBe('25 mm')
    expect(dragSource(len('1 in'), 50.8, 0.1)).toBe('2 in')
    expect(niceStep(0.13)).toBe(0.2)
    expect(niceStep(3)).toBe(5)
    // DF667: an ulp over a power of ten is still that step (Node 22's 10 ** -4 is an ulp under 1e-4)
    expect(niceStep(1e-4 + 1e-19)).toBe(1e-4)
    for (let k = -6; k <= 3; k++)
      for (const m of [1, 2, 5]) expect(niceStep(Number(`${m}e${k}`))).toBe(Number(`${m}e${k}`))
  })

  it('sends only the quantities a drag changed', () => {
    const before = itemNumbers(rect)!
    const after = { ...before, length: 51.27 } as typeof before
    expect(dragUpdate(rect, before, after, 0.1)).toEqual({ length: '51.3' })
    const p = itemNumbers(path)!
    if (p.kind !== 'path') throw new Error('path expected')
    const moved = {
      ...p,
      segments: p.segments.map((s, k) => (k === 0 ? { ...s, to: [45, 0] as [number, number] } : s)),
    }
    expect(Object.keys(dragUpdate(path, p, moved, 0.1))).toEqual(['segments'])
    // SCQ11: a radius drag across the chord writes the arc's new direction
    const turned = {
      ...p,
      segments: p.segments.map((s, k) =>
        k === 1 && s.kind === 'arc' ? { ...s, radius: 12.5, cw: true } : s,
      ),
    }
    const segs = dragUpdate(path, p, turned, 0.1)['segments'] as Record<string, unknown>[]
    expect(segs[1]).toMatchObject({ radius: '12.5', cw: true })
  })

  it('DF526: a drag that drops a fillet sends the list without it', () => {
    const p = itemNumbers(path)!
    if (p.kind !== 'path') throw new Error('path expected')
    const moved = {
      ...p,
      segments: p.segments.map((s, k) => (k === 0 ? { ...s, to: [41, 0] as [number, number] } : s)),
      fillets: [],
    }
    const u = dragUpdate(path, p, moved, 0.1)
    expect(u['fillets']).toEqual([])
    expect((u['segments'] as { to: string[] }[])[0]!.to).toEqual(['41', '0'])
  })

  it('DF518: a smooth control drag along its line leaves the opposite control as written', () => {
    const curves: ShapeItemDTO = {
      kind: 'path',
      op: 'add',
      start: [len('0'), len('0')],
      closed: false,
      segments: [
        {
          kind: 'bezier',
          c1: [len('5'), len('5')],
          c2: [len('12.30'), len('1.70')],
          to: [len('20'), len('5')],
        },
        {
          kind: 'bezier',
          c1: [len('27.7'), len('8.3')],
          c2: [len('35'), len('0')],
          to: [len('40'), len('0')],
        },
      ],
    }
    const p = itemNumbers(curves)!
    if (p.kind !== 'path') throw new Error('path expected')
    // the join at (20, 5) is smooth (both controls on one line); pull C1 of segment 2 along it
    // by several lengths: the opposite control turns by float noise only, so its sources stay
    const d = [20 - 12.3, 5 - 1.7] as const
    for (const k of [1.1, 1.23, 1.37, 1.5, 1.61, 1.77, 1.9]) {
      const after = dragControl(p, 1, 'c1', [20 + d[0] * k, 5 + d[1] * k])
      const segs = dragUpdate(curves, p, after, 0.1)['segments'] as { c2?: string[] }[]
      expect(segs[0]!.c2).toEqual(['12.30', '1.70'])
    }
  })

  it('never rounds a dragged half circle below half its rounded chord (SCQ12)', () => {
    const p = itemNumbers(path)!
    if (p.kind !== 'path') throw new Error('path expected')
    // seg 1's start moved to [40.06, 0.04]: a half circle has R 9.98 mm on the exact chord, which
    // rounds to 10.0, but the end rounds to [40.1, 0] (step 0.1) and half that chord is 10.000125
    const half = Math.hypot(0.06, 19.96) / 2
    const moved = {
      ...p,
      segments: p.segments.map((s, k) =>
        k === 0
          ? { ...s, to: [40.06, 0.04] as [number, number] }
          : k === 1 && s.kind === 'arc'
            ? { ...s, radius: half }
            : s,
      ),
    }
    const segs = dragUpdate(path, p, moved, 0.1)['segments'] as { to: string[]; radius?: string }[]
    expect(segs[0]!.to).toEqual(['40.1', '0'])
    expect(Number(segs[1]!.radius)).toBeGreaterThanOrEqual(Math.hypot(0.1, 20) / 2)
    expect(Number(segs[1]!.radius)).toBeLessThan(10.001)
  })

  it('places an issue at its field of the item', () => {
    const issue = { path: ['items', 2, 'segments', 1, 'radius'] }
    expect(issueItem(issue)).toBe(2)
    expect(issueField(issue, 2)).toBe('segments.1.radius')
    expect(issueField(issue, 0)).toBeUndefined()
  })

  it('knows a formula and the vertex a segment ends at', () => {
    const f: ShapeItemDTO = { ...rect, length: { ...len('40'), source: '30 + 10' } } as ShapeItemDTO
    expect(anyFormula(f, [['length']])).toBe(true)
    expect(anyFormula(rect, [['length']])).toBe(false)
    const p = itemNumbers(path)!
    if (p.kind !== 'path') throw new Error('path expected')
    expect(endVertex(p, 0)).toBe(1)
    expect(endVertex(p, 2)).toBe(3) // closed: the closing line starts there
  })

  it('starts new items with sensible defaults in the project units', () => {
    expect(newItemArgs('rectangle', 'mm')).toMatchObject({ kind: 'rectangle', length: '40' })
    expect(newItemArgs('circle', 'mm')).toMatchObject({ kind: 'circle', diameter: '20' })
    // DF320: a new path is its start point only
    expect(newItemArgs('path', 'mm')).toEqual({
      kind: 'path',
      start: ['0', '0'],
      segments: [],
      closed: true,
    })
  })

  it('places a new item beside the items there, not on the path start (DF477)', () => {
    // nothing yet: the origin
    expect(newItemPlace([], 'circle', 'mm')).toEqual([0, 0])
    // a 40 × 20 path from the origin whose arc reaches x 50: a circle (Ø 20) right of it, a
    // grid step's gap, at mid-height
    const p = itemNumbers(path)!
    expect(newItemPlace([p], 'circle', 'mm')).toEqual([70, 10])
    // a new path starts at the bottom right
    expect(newItemPlace([p], 'path', 'mm')).toEqual([60, 0])
    // the args carry it, in the project unit
    expect(newItemArgs('circle', 'inch', [25.4, 12.7])).toMatchObject({ center: ['1', '0.5'] })
  })

  it('gives a dragged field the number under the pointer (DF321)', () => {
    const n = itemNumbers(path)
    expect(numberAtPath(n, ['segments', 1, 'to', 0])).toBe(40)
    expect(numberAtPath(n, ['segments', 0, 'radius'])).toBeUndefined()
    // the stored source with the dragged number, to 0.01 mm
    expect(liveSource(len('40'), 55.123)).toBe('55.12')
    expect(liveSource(len('20 mm'), 7.5)).toBe('7.5 mm')
  })
})

describe('drag rounding of a refitted radius (DF503)', () => {
  it('a snapped point is exact; the radius refitted to it keeps about a pixel', () => {
    const before = itemNumbers(path)!
    if (before.kind !== 'path') throw new Error('path')
    const segments = before.segments.map((x, k) =>
      k === 0
        ? { ...x, to: [41, 0] as [number, number] }
        : k === 1 && x.kind === 'arc'
          ? { ...x, radius: 10.4033 }
          : x,
    )
    const u = dragUpdate(path, before, { ...before, segments }, 1e-4, 0.1)
    const segs = u['segments'] as { to: string[]; radius?: string }[]
    expect(segs[0]!.to).toEqual(['41', '0'])
    expect(segs[1]!.radius).toBe('10.4')
    // without the radius step it is written as the point is
    const exact = dragUpdate(path, before, { ...before, segments }, 1e-4)
    expect((exact['segments'] as { radius?: string }[])[1]!.radius).toBe('10.4033')
  })
})

describe('a drag that adds a fillet (DF506)', () => {
  it('appends the fillet, written like the start', () => {
    const before = itemNumbers(path)!
    if (before.kind !== 'path') throw new Error('path')
    const after = { ...before, fillets: [...(before.fillets ?? []), { vertex: 3, radius: 2.4 }] }
    const u = dragUpdate(path, before, after, 0.1)
    expect(Object.keys(u)).toEqual(['fillets'])
    expect(u['fillets']).toEqual([
      { vertex: 1, radius: '2' },
      { vertex: 3, radius: '2.4' },
    ])
  })
})

describe('typed points carry Curve controls (DF502)', () => {
  const curves: ShapeItemDTO = {
    kind: 'path',
    op: 'add',
    start: [len('0'), len('0')],
    closed: false,
    segments: [
      {
        kind: 'bezier',
        c1: [len('5'), len('5')],
        c2: [len('15'), len('5')],
        to: [len('20'), len('0')],
      },
      {
        kind: 'bezier',
        c1: [len('25'), len('-5')],
        c2: [len('35'), len('-5')],
        to: [len('40'), len('0')],
      },
    ],
  }
  it('an end point moves the control points attached to it, as a drag does', () => {
    const u = fieldUpdate(curves, ['segments', 0, 'to', 0], '22')
    const segs = u['segments'] as { c1: string[]; c2: string[]; to: string[] }[]
    expect(segs[0]!.to).toEqual(['22', '0'])
    expect(segs[0]!.c2).toEqual(['17', '5'])
    expect(segs[1]!.c1).toEqual(['27', '-5'])
    // the controls not attached stay
    expect(segs[0]!.c1).toEqual(['5', '5'])
    expect(segs[1]!.c2).toEqual(['35', '-5'])
  })
  it('the start carries the first Curve’s first control; a unit as typed', () => {
    const u = fieldUpdate(curves, ['start', 1], '3 mm')
    expect(u['start']).toEqual(['0', '3 mm'])
    expect((u['segments'] as { c1: string[] }[])[0]!.c1).toEqual(['5', '8'])
  })
  it('a formula point or control carries nothing', () => {
    const typed = fieldUpdate(curves, ['segments', 0, 'to', 0], '=a + 1')['segments'] as {
      c2: string[]
    }[]
    expect(typed[0]!.c2).toEqual(['15', '5'])
    const formula: ShapeItemDTO = structuredClone(curves)
    if (formula.kind === 'path' && formula.segments[1]?.kind === 'bezier')
      formula.segments[1].c1[0] = { ...len('25'), source: '=25' }
    const segs = fieldUpdate(formula, ['segments', 0, 'to', 0], '22')['segments'] as {
      c1: string[]
      c2: string[]
    }[]
    expect(segs[1]!.c1[0]).toBe('=25')
    expect(segs[0]!.c2[0]).toBe('17')
  })
  it('a line end next to no Curve sends its point only', () => {
    expect(Object.keys(fieldUpdate(path, ['segments', 0, 'to', 0], '41'))).toEqual(['segments'])
    expect(Object.keys(fieldUpdate(path, ['start', 0], '1'))).toEqual(['start'])
  })
})

describe('offset items (design-llm-first.md § Offset item)', () => {
  const offset: ShapeItemDTO = {
    kind: 'offset',
    op: 'add',
    shapeId: 'shape1',
    distance: len('2'),
    direction: 'inward',
  }
  const shapes = [
    { id: 'shape1', name: 'Outline', items: [rect] },
    { id: 'shape2', name: 'Inset', items: [offset] },
  ]
  it('definitionNumbers inlines the source from the part, a self-reference is a cycle', () => {
    const def = definitionNumbers([offset], shapes, 'shape2')!
    expect(def[0]).toMatchObject({ kind: 'offset', distance: 2, source: [{ kind: 'rectangle' }] })
    expect(definitionNumbers([offset], shapes, 'shape1')![0]).toMatchObject({
      source: 'shapeCycle',
    })
    expect(definitionNumbers([offset])![0]).not.toHaveProperty('source')
  })
})

describe('newSegment (DF353)', () => {
  it('a closed square gets a fourth point clear of the start, then more, never on a point', () => {
    type PathDTO = Extract<ShapeItemDTO, { kind: 'path' }>
    let dto: PathDTO = {
      kind: 'path',
      op: 'add',
      start: [len('0'), len('0')],
      segments: [],
      closed: true,
    }
    for (let k = 0; k < 8; k++) {
      const nums = itemNumbers(dto) as Extract<ReturnType<typeof itemNumbers>, { kind: 'path' }>
      const seg = newSegment(nums, dto, k - 1, 'mm')
      const to = seg.to.map(Number)
      const pts = [nums.start, ...nums.segments.map((x) => x.to)]
      for (const q of pts) expect(Math.hypot(to[0]! - q[0], to[1]! - q[1])).toBeGreaterThan(1)
      dto = {
        ...dto,
        segments: [...dto.segments, { kind: 'line', to: [len(seg.to[0]), len(seg.to[1])] }],
      }
    }
  })
})

describe('removal from the view (DF468)', () => {
  it('drops a segment with its fillet, the later fillets one vertex down', () => {
    const withFillets = {
      ...path,
      fillets: [
        { vertex: 1, radius: len('2') },
        { vertex: 3, radius: len('1') },
      ],
    } as ShapeItemDTO
    const r = withoutSegment(withFillets, 0)!
    expect(r.segments).toHaveLength(2)
    expect(r.fillets).toEqual([{ vertex: 2, radius: '1' }])
    expect(withoutSegment(rect, 0)).toBeUndefined()
  })

  it('drops an item, the first always adding; the last item stays', () => {
    const sub = { ...rect, op: 'subtract' } as ShapeItemDTO
    const list = withoutItem([rect, sub], 0)!
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ kind: 'rectangle', op: 'add' })
    expect(withoutItem([rect], 0)).toBeUndefined()
  })
})

describe('lengthSourceUp (SCQ13, DF487)', () => {
  it('rounds a minimum up to the display precision of the project unit', () => {
    expect(lengthSourceUp(5, 'mm')).toBe('5')
    expect(lengthSourceUp(5.0000000001, 'mm')).toBe('5')
    expect(lengthSourceUp(7.0711, 'mm')).toBe('7.072')
    expect(lengthSourceUp(25.4, 'inch')).toBe('1')
    expect(lengthSourceUp(10, 'inch')).toBe('0.3938')
  })
})

describe('pen updates (DF498)', () => {
  type P = Extract<NonNullable<ReturnType<typeof itemNumbers>>, { kind: 'path' }>
  it('a new path’s values in the project unit', () => {
    const p: P = {
      kind: 'path',
      op: 'add',
      start: [25.4, 12.7],
      segments: [{ kind: 'line', to: [50.8, 12.7] }],
      closed: false,
    }
    expect(penNewArgs(p, 'inch', 0.254)).toEqual({
      kind: 'path',
      start: ['1', '0.5'],
      segments: [{ kind: 'line', to: ['2', '0.5'] }],
      closed: false,
    })
  })

  it('appends segments and keeps the ones there; a moved start; closing', () => {
    const dto = path as Extract<ShapeItemDTO, { kind: 'path' }>
    const before = itemNumbers(dto) as P
    const after: P = {
      ...before,
      segments: [...before.segments, { kind: 'bezier', c1: [-1, 22], c2: [-3.333, 8], to: [0, 5] }],
    }
    const u = penUpdate(dto, before, after, 0.1)
    expect(u['start']).toBeUndefined()
    expect(u['closed']).toBeUndefined()
    const segs = u['segments'] as unknown[]
    expect(segs.slice(0, 3)).toEqual((itemSources(dto) as { segments: unknown[] }).segments)
    expect(segs[3]).toEqual({ kind: 'bezier', c1: ['-1', '22'], c2: ['-3.3', '8'], to: ['0', '5'] })
    // a snapped point is exact, its derived controls keep about a pixel's precision
    const snapped = penUpdate(dto, before, after, 1e-4, 0.1)
    expect((snapped['segments'] as unknown[])[3]).toEqual({
      kind: 'bezier',
      c1: ['-1', '22'],
      c2: ['-3.3', '8'],
      to: ['0', '5'],
    })
    expect(penUpdate(dto, before, { ...before, start: [5, 5], closed: false }, 1)).toEqual({
      start: ['5', '5'],
      closed: false,
    })
  })
  it('writes the op the pen gave a new path inside the material (DF501)', () => {
    const dto = path as Extract<ShapeItemDTO, { kind: 'path' }>
    const before = itemNumbers(dto) as P
    expect(penUpdate(dto, before, { ...before, op: 'subtract' }, 1)).toEqual({ op: 'subtract' })
    const hole: P = { kind: 'path', op: 'subtract', start: [1, 2], segments: [], closed: true }
    expect(penNewArgs(hole, 'mm', 1)).toMatchObject({ op: 'subtract', start: ['1', '2'] })
  })
})

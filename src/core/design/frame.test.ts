// Part frame PF1: commands, references, the follow on move and resize, `frameCut`, the findings.
// Spec: docs/plans/proposal-stock-and-part.md#implementation-pf1
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import type { DfmWarning } from '../geometry/model'
import { designSetup, type DesignSetup } from './design.fixture'
import { toGeometryInput } from './geometry-input'
import { keptSideFloor } from './commands'
import { loadPart } from './load'

const region2d = nodeRegion2d()

/** The 100 × 60 × 20 test block with a 60 × 40 frame at [10, 5]. */
async function framed(at: [string, string] | null = ['10', '5']): Promise<DesignSetup> {
  const s = await designSetup({ services: { region2d } })
  await s.run('design.part.update', {
    partId: s.partId,
    frame: { size: ['60', '40'], ...(at === null ? {} : { at }) },
  })
  return s
}

const pocket = (s: DesignSetup, center: [string, string], extra: object = {}) =>
  s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center, length: '10', width: '8', cornerRadius: '1' },
    depth: '3',
    ...extra,
  })

const centre = (s: DesignSetup, id: string) =>
  (s.op(id) as { shape: { center: { source: string; value?: unknown }[] } }).shape.center.map(
    (c) => c.source,
  )

/** The pocket's outline in stock coordinates (geometry input), its centre [x, y]. */
function geometryCentre(s: DesignSetup, id: string): [number, number] {
  const l = loadPart(s.d.doc, s.partId, 'test').unwrap()
  const g = toGeometryInput(l.part, l.stock, region2d)
    .unwrap()
    .operations.find((o) => o.id === id) as { shape: { center: [number, number] } } | undefined
  return g!.shape.center
}

const warnings = async (s: DesignSetup, name: string, args: object) =>
  ((await s.run(name, args)) as { warnings: DfmWarning[] }).warnings

describe('part frame PF1', () => {
  it('stores the frame; get returns it; null removes it; at null centres it; one undo step', async () => {
    const s = await framed()
    expect(s.part().frame?.size.map((q) => q.source)).toEqual(['60', '40'])
    expect(s.part().frame?.at?.map((q) => q.source)).toEqual(['10', '5'])
    const got = s.d.query('design.part.get', { partId: s.partId }, { kind: 'ui' } as never)
    expect(got.isOk()).toBe(true)
    await s.run('design.part.update', { partId: s.partId, frame: { at: null } })
    expect(s.part().frame?.at).toBeUndefined()
    expect(s.part().frame?.size.map((q) => q.source)).toEqual(['60', '40'])
    await s.undo()
    expect(s.part().frame?.at?.map((q) => q.source)).toEqual(['10', '5'])
    await s.run('design.part.update', { partId: s.partId, frame: null })
    expect(s.part().frame).toBeUndefined()
  })

  it('refuses a new frame without size and a size of zero', async () => {
    const s = await designSetup()
    await s.fail(
      'design.part.update',
      { partId: s.partId, frame: { at: ['1', '1'] } },
      'input.malformed',
    )
    await s.fail(
      'design.part.update',
      { partId: s.partId, frame: { size: ['0', '40'] } },
      'model.invariant',
    )
  })

  it('positions are from part zero: geometry sees them moved by the frame corner', async () => {
    const s = await framed()
    await pocket(s, ['20', '15'])
    expect(centre(s, 'pocket1')).toEqual(['20', '15'])
    expect(geometryCentre(s, 'pocket1')).toEqual([30, 20])
    // centred: (100 − 60) / 2, (60 − 40) / 2
    await s.run('design.part.update', { partId: s.partId, frame: { at: null } })
    expect(geometryCentre(s, 'pocket1')).toEqual([40, 25])
  })

  it('part.side and part.center read the frame; .x/.y references are from part zero', async () => {
    const s = await framed()
    await pocket(s, ['part.side[1].x - 5', 'part.center.y'])
    expect((s.op('pocket1') as { shape: unknown }).shape).toMatchObject({
      center: [{ exact: { num: '55' } }, { exact: { num: '20' } }],
    })
    // the stock's right face as seen from part zero: 100 − 10
    await pocket(s, ['stock.side[1].x - 20', '10'])
    expect((s.op('pocket2') as { shape: unknown }).shape).toMatchObject({
      center: [{ exact: { num: '70' } }, {}],
    })
    // a side reference on the wrong axis is unknown
    await s.fail(
      'design.pocket.add',
      {
        partId: s.partId,
        shape: { kind: 'rectangle', center: ['part.side[0].x', '10'], length: '10', width: '8' },
        depth: '3',
      },
      'expression.reference',
    )
  })

  it('a move carries every operation; a resize moves only what is anchored to the far side or centre', async () => {
    const s = await framed()
    await pocket(s, ['10', '10'])
    await pocket(s, ['part.side[1].x - 10', 'part.center.y'])
    await s.run('design.part.update', { partId: s.partId, frame: { at: ['20', '10'] } })
    expect(geometryCentre(s, 'pocket1')).toEqual([30, 20])
    expect(geometryCentre(s, 'pocket2')).toEqual([70, 30])
    // resize: the part-zero pocket stays, the anchored one follows the right side and the centre
    await s.run('design.part.update', { partId: s.partId, frame: { size: ['70', '30'] } })
    expect(centre(s, 'pocket1')).toEqual(['10', '10'])
    expect((s.op('pocket2') as { shape: unknown }).shape).toMatchObject({
      center: [{ exact: { num: '60' } }, { exact: { num: '15' } }],
    })
    expect(geometryCentre(s, 'pocket1')).toEqual([30, 20])
    expect(geometryCentre(s, 'pocket2')).toEqual([80, 25])
  })

  it('a frame without .x/.y references changes no operation record', async () => {
    const s = await framed()
    await pocket(s, ['20', '15'])
    const before = JSON.stringify(s.part().operations)
    await s.run('design.part.update', { partId: s.partId, frame: { at: ['0', '0'] } })
    expect(JSON.stringify(s.part().operations)).toBe(before)
  })

  it('frameCut: a part with already-cut operations keeps its frame', async () => {
    const s = await framed()
    await pocket(s, ['20', '15'])
    await s.run('design.part.update', { partId: s.partId, alreadyCut: ['pocket1'] })
    const e = await s.fail(
      'design.part.update',
      { partId: s.partId, frame: { at: ['0', '0'] } },
      'model.invariant',
    )
    expect(JSON.stringify(e)).toContain('frameCut')
  })

  // Doc: docs/plans/proposal-stock-and-part.md#an-outline-off-the-border-uxd-05
  it('an outline that does not match the part: a rectangle only, and only the one that frees it', async () => {
    const s = await framed()
    const outline = (extra: object, name = 'design.profile.update') =>
      warnings(s, name, {
        partId: s.partId,
        ...(name.endsWith('add') ? {} : { operationId: 'profile1' }),
        ...extra,
      })
    const rect = (length: string, width: string, center = ['30', '20']) => ({
      shape: { kind: 'rectangle', center, length, width },
    })
    const off = (w: DfmWarning[]) => w.filter((x) => x.code === 'dfm.outlineMismatch')
    const add = { ...rect('60', '40'), side: 'outside' }
    expect(off(await outline(add, 'design.profile.add'))).toEqual([])
    // smaller, within a tenth, and beside: also where it leaves the frame, said once
    expect(off(await outline(rect('50', '40')))).toMatchObject([
      {
        severity: 'warning',
        operation: 'profile1',
        params: { length: 60, width: 40, outlineLength: 50, outlineWidth: 40, off: 5 },
      },
    ])
    expect(off(await outline(rect('60.1', '40')))).toEqual([])
    const beside = await outline(rect('60', '40', ['32', '20']))
    expect(off(beside)).toMatchObject([{ params: { off: 2 } }])
    expect(beside.map((w) => w.code)).not.toContain('dfm.outsidePart')
    // the part is resized under it
    await outline(rect('60', '40'))
    const args = { partId: s.partId, frame: { size: ['70', '40'] } }
    expect(off(await warnings(s, 'design.part.update', args))).toHaveLength(1)
    // a round part, or a second outline: no one border
    const round = { shape: { kind: 'circle', center: ['30', '20'], diameter: '30' } }
    expect(off(await outline(round))).toEqual([])
    await outline(rect('20', '20', ['15', '20']))
    const second = { ...rect('20', '20', ['45', '20']), side: 'outside' }
    expect(off(await outline(second, 'design.profile.add'))).toEqual([])
  })

  it('findings: outside the stock, a cut partly outside the part, not cut free', async () => {
    const s = await framed()
    const w0 = await warnings(s, 'design.part.update', { partId: s.partId, name: 'Bracket' })
    expect(w0.map((w) => w.code)).toEqual(['dfm.notCutFree'])
    expect(w0[0]).toMatchObject({
      severity: 'info',
      operation: s.partId,
      params: { fix: 'addOutline' },
    })
    // straddles the frame's right side (x 55..65 against 60)
    const w1 = await warnings(s, 'design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['60', '20'], length: '10', width: '8' },
      depth: '3',
    })
    expect(w1.filter((w) => w.code === 'dfm.outsidePart').map((w) => w.operation)).toEqual([
      'pocket1',
    ])
    // wholly in the waste: no finding
    const w2 = await warnings(s, 'design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['80', '20'], length: '10', width: '8' },
      depth: '3',
    })
    expect(w2.filter((w) => w.code === 'dfm.outsidePart').map((w) => w.operation)).toEqual([
      'pocket1',
    ])
    // the outline on the frame cuts it free
    const w3 = await warnings(s, 'design.profile.add', {
      partId: s.partId,
      shape: { kind: 'rectangle', center: ['30', '20'], length: '60', width: '40' },
      side: 'outside',
      slotWidth: '7',
    })
    expect(w3.some((w) => w.code === 'dfm.notCutFree')).toBe(false)
    const w4 = await warnings(s, 'design.part.update', {
      partId: s.partId,
      frame: { at: ['50', '5'] },
    })
    expect(w4.some((w) => w.code === 'dfm.partOutsideStock')).toBe(true)
  })

  it('a feature fills the part: a pattern on the face is the frame size', async () => {
    const s = await framed()
    await s.run('design.pattern.add', {
      partId: s.partId,
      cell: { kind: 'circle', diameter: '4' },
    })
    const l = loadPart(s.d.doc, s.partId, 'test').unwrap()
    const g = toGeometryInput(l.part, l.stock, region2d).unwrap()
    const xs = g.operations.flatMap((o) =>
      'shape' in o &&
      (o as unknown as { shape?: { center?: number[] } }).shape?.center !== undefined
        ? [(o as unknown as { shape: { center: number[] } }).shape.center[0]!]
        : [],
    )
    expect(xs.length).toBeGreaterThan(0)
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(10)
    expect(Math.max(...xs)).toBeLessThanOrEqual(70)
  })

  it('design.part.add takes a frame', async () => {
    const s = await designSetup()
    const stock = s.d.doc.snapshots[s.part().stock]!
    expect(stock).toBeDefined()
    const { partId } = (await s.run('design.part.add', {
      name: 'Framed',
      stock: {
        name: 'B',
        shape: 'block',
        length: '100',
        width: '60',
        thickness: '20',
        material: { name: 'Oak', class: 'hardwood' },
      },
      frame: { size: ['50', '30'] },
    })) as { partId: string }
    expect(s.d.doc.parts[partId]!.frame?.size.map((q) => q.source)).toEqual(['50', '30'])
  })
})

describe('a default position on a framed part (DF1584)', () => {
  const textCentre = (s: DesignSetup) =>
    (
      s.part().features!.find((f) => f.id === 'text1') as unknown as {
        center: { source: string }[]
      }
    ).center.map((q) => q.source)

  it("a text without a center lies in the middle of the part's face, not of the stock's", async () => {
    const s = await framed()
    await s.run('design.text.set', { partId: s.partId, text: 'A' })
    expect(textCentre(s)).toEqual(['30 mm', '20 mm'])
  })

  it('and on a pocket floor', async () => {
    const s = await framed()
    await pocket(s, ['30', '20'])
    await s.run('design.text.set', { partId: s.partId, on: 'pocket1.floor', text: 'A' })
    expect(textCentre(s)).toEqual(['30 mm', '20 mm'])
  })

  // DF1594: a band lies along the stock's edge, a centre is measured in the part
  it('a hole is on a band facing where the band is, not where the part coordinate says', async () => {
    const s = await framed()
    await s.run('design.facing.add', {
      partId: s.partId,
      depth: '1',
      region: { band: { edge: 'front', width: '8' } },
    })
    const hole = async (center: [string, string]) => {
      const { operationId } = (await s.run('design.drilling.add', {
        partId: s.partId,
        center,
        diameter: '1',
        bottom: 'flat',
        depth: '2',
      })) as { operationId: string }
      return s.op(operationId).on
    }
    expect(await hole(['30', '5'])).toBe('stock.top')
    expect(await hole(['30', '2'])).toBe('facing1.floor')
    const line = async (v: string) => {
      const { operationId } = (await s.run('design.line.add', {
        partId: s.partId,
        paths: [{ segment: { start: ['5', v], end: ['50', v] } }],
      })) as { operationId: string }
      const l = loadPart(s.d.doc, s.partId, 'test').unwrap()
      const edge = l.part.operations.find((o) => o.id === operationId)!
      return keptSideFloor(edge, 'left', l.part.operations, {
        stock: l.stock,
        frame: l.part.frame!,
      })
    }
    expect(await line('4')).toBeUndefined()
    expect(await line('-3')).toBe('facing1.floor')
  })
})

// DF1364: one mark of several shapes: placed as one by their common box, each where it was drawn;
// used-by, removing and the already-cut references see every one; shapes added and taken out
// without moving the others.
// Doc: docs/modes/design-mark.md#several-shapes-df1364
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers, memoryFiles } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { shapeBounds } from './placed'
import type { OperationGeometry } from '../geometry/model'
import { designSetup, type DesignSetup } from './design.fixture'
import { partGeometryInput } from './load'
import { memorySourceFiles } from './import-source.testing'
import { PANEL_LINE, PANEL_STOCK, panelCommands } from './split/split.fixture'
import { operationsUsingShape, shapeUseCounts } from './shape-users'

const region2d = nodeRegion2d()
/** A 10 × 10 square at 0..10 and an open stroke from [20, 5] to [40, 5]: together 40 × 10. */
const square = {
  kind: 'rectangle',
  center: ['5', '5'],
  length: '10',
  width: '10',
  cornerRadius: '0',
}
const stroke = {
  kind: 'path',
  closed: false,
  start: ['20', '5'],
  segments: [{ kind: 'line', to: ['40', '5'] }],
}

async function setup() {
  const s = await designSetup({ services: { region2d } })
  await s.run('design.shape.add', { partId: s.partId, items: [square] })
  await s.run('design.shape.add', { partId: s.partId, items: [stroke] })
  return s
}
const both = { kind: 'named', shapeId: 'shape1', moreShapeIds: ['shape2'], center: ['50', '30'] }
const add = (s: DesignSetup, args: object = {}) =>
  s.run('design.mark.add', { partId: s.partId, shape: both, ...args })
const update = (s: DesignSetup, args: object) =>
  s.run('design.mark.update', { partId: s.partId, operationId: 'mark1', ...args })
const drawn = (s: DesignSetup, id = 'mark1') =>
  expectOk(partGeometryInput(s.d.doc, s.partId, region2d)).operations.find(
    (o) => o.id === id,
  ) as Extract<OperationGeometry, { kind: 'mark' }>
/** Each shape's box on the face, `[u0, v0, u1, v1]`. */
const boxes = (s: DesignSetup, id?: string) => {
  const g = drawn(s, id)
  return g.shapes.map((x) => {
    const { min, max } = shapeBounds(x)
    return [...min, ...max].map((v) => Math.round(v * 1e3) / 1e3 + 0)
  })
}

describe('a mark of several shapes (DF1364)', () => {
  it('places them by their common box, each where it was drawn', async () => {
    const s = await setup()
    await add(s)
    expect(boxes(s)).toEqual([
      [30, 25, 40, 35],
      [50, 30, 70, 30],
    ])
    await update(s, { shape: { ...both, center: ['10', '20'] }, anchor: { u: 'min', v: 'min' } })
    expect(boxes(s)[1]![0]! - boxes(s)[0]![0]!).toBe(20)
  })

  it('turns, mirrors and scales them together', async () => {
    const s = await setup()
    await add(s, { shape: { ...both, rotation: '90°' } })
    expect(boxes(s)).toEqual([
      [45, 10, 55, 20],
      [50, 30, 50, 50],
    ])
    await update(s, { shape: { ...both, mirror: true } })
    expect(boxes(s)).toEqual([
      [60, 25, 70, 35],
      [30, 30, 50, 30],
    ])
    await update(s, { shape: { ...both, scale: 0.5 } })
    expect(boxes(s)).toEqual([
      [40, 27.5, 45, 32.5],
      [50, 30, 60, 30],
    ])
  })

  it('fills what has an area; open paths alone cannot be filled', async () => {
    const s = await setup()
    await add(s, { fill: true })
    expect(drawn(s)).toMatchObject({ fill: true })
    expect(drawn(s)).not.toHaveProperty('fillOpen')
    const r = (await update(s, {
      shape: { kind: 'named', shapeId: 'shape2', center: ['50', '30'] },
    })) as { warnings: { code: string }[] }
    expect(r.warnings.map((w) => w.code)).toEqual(['dfm.markFillOpen'])
  })

  it('keeps the shapes that stay in place when others come and go without a center', async () => {
    const s = await setup()
    await add(s, { shape: { kind: 'named', shapeId: 'shape1', center: ['20', '20'] } })
    const only = boxes(s)
    expect(s.op('mark1')).not.toHaveProperty('shape.moreShapeIds')
    await update(s, { shape: { kind: 'named', shapeId: 'shape1', moreShapeIds: ['shape2'] } })
    expect(boxes(s)).toEqual([only[0], [35, 20, 55, 20]])
    await update(s, { shape: { kind: 'named', shapeId: 'shape2' } })
    expect(boxes(s)).toEqual([[35, 20, 55, 20]])
    expect(s.op('mark1')).not.toHaveProperty('shape.moreShapeIds')
    // an inline shape has no shapes to keep, and a new mark no place yet
    await s.fail(
      'design.mark.add',
      { partId: s.partId, shape: { kind: 'named', shapeId: 'shape1' } },
      'input.malformed',
    )
  })

  it('draws a shape named twice once, and refuses one the part does not have', async () => {
    const s = await setup()
    await add(s, { shape: { ...both, moreShapeIds: ['shape1', 'shape2', 'shape2'] } })
    expect(s.op('mark1')).toMatchObject({ shape: { moreShapeIds: ['shape2'] } })
    const e = await s.fail(
      'design.mark.update',
      { partId: s.partId, operationId: 'mark1', shape: { ...both, moreShapeIds: ['shape9'] } },
      'input.malformed',
    )
    expect(e.issues.map((i) => i.rule)).toEqual(['unknownShape'])
  })

  it('only a mark takes several', async () => {
    const s = await setup()
    await s.fail(
      'design.pocket.add',
      { partId: s.partId, shape: both, depth: '2' },
      'input.malformed',
    )
  })

  it('every shape counts as used and cannot be removed', async () => {
    const s = await setup()
    await add(s)
    for (const id of ['shape1', 'shape2']) {
      expect(operationsUsingShape(s.part(), id)).toEqual(['mark1'])
      expect(shapeUseCounts(s.part()).get(id)).toBe(1)
      await s.fail('design.shape.remove', { partId: s.partId, shapeId: id }, 'design.referenced')
    }
  })

  it('warns once of a pocket under one of them', async () => {
    const s = await setup()
    const pocket = (center: string[]) =>
      s.run('design.pocket.add', {
        partId: s.partId,
        shape: { kind: 'rectangle', center, length: '6', width: '6' },
        depth: '2',
      }) as Promise<{ warnings: { code: string }[] }>
    await add(s)
    const cutAway = (r: { warnings: { code: string }[] }) =>
      r.warnings.filter((w) => w.code === 'dfm.markCutAway')
    // between the two, then under the stroke
    expect(cutAway(await pocket(['45', '30']))).toHaveLength(0)
    expect(cutAway(await pocket(['60', '30']))).toHaveLength(1)
  })
})

describe('where a mark of several goes with its part (DF1364)', () => {
  it('Clones: an offset copy and a mirrored one keep the arrangement', async () => {
    const s = await setup()
    await add(s, { shape: { ...both, center: ['30', '20'] } })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['mark1'] },
      rows: [{ kind: 'offset', count: 1, du: '0', dv: '25' }],
    })
    expect(boxes(s, 'clones1_2_mark1')).toEqual(
      boxes(s).map(([u0, v0, u1, v1]) => [u0, v0! + 25, u1, v1! + 25]),
    )
    await s.undo()
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { operationIds: ['mark1'] },
      rows: [{ kind: 'mirror', flip: 'u' }],
    })
    // the stock is 100 long: left and right change places
    expect(boxes(s, 'clones1_2_mark1')).toEqual(
      boxes(s).map(([u0, v0, u1, v1]) => [100 - u1!, v0, 100 - u0!, v1]),
    )
  })

  it('a split part: the piece that holds it takes every shape', async () => {
    const s = await designSetup({ stock: PANEL_STOCK, services: { region2d } })
    for (const [name, args] of panelCommands(s.partId)) await s.run(name, args)
    const ids = []
    for (const item of [square, stroke])
      ids.push(
        (
          (await s.run('design.shape.add', { partId: s.partId, items: [item] })) as {
            shapeId: string
          }
        ).shapeId,
      )
    await add(s, {
      shape: { kind: 'named', shapeId: ids[0], moreShapeIds: [ids[1]], center: ['450', '100'] },
    })
    await s.run('design.split.set', { partId: s.partId, split: { lines: [PANEL_LINE] } })
    const right = Object.values(s.d.doc.parts).find((p) => p.derivedFrom?.index === 2)!
    expect(right.operations.find((o) => o.kind === 'mark')).toMatchObject({
      shape: { shapeId: ids[0], moreShapeIds: [ids[1]], center: [{ source: '150 mm' }, {}] },
    })
    expect(right.shapes!.map((x) => x.id)).toEqual(expect.arrayContaining(ids))
  })

  it('Update from file: a stroke drawn longer moves no other line on the face', async () => {
    const svg = (end: number) =>
      new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="20mm" viewBox="0 0 60 20">' +
          '<rect id="square" x="5" y="5" width="10" height="10"/>' +
          `<path id="stroke" d="M 25 10 L ${end} 10" fill="none" stroke="#000"/></svg>`,
      )
    const files = new Map([['/logo.svg', svg(45)]])
    const s = await designSetup({
      services: {
        region2d,
        workers: createInProcessWorkers({
          region2d: () => Ok(region2d),
          files: memoryFiles(files),
        }),
        sourceFiles: memorySourceFiles(files),
      },
    })
    const { shapeIds } = (await s.run('design.shape.import', {
      partId: s.partId,
      path: '/logo.svg',
    })) as { shapeIds: string[] }
    await add(s)
    const was = boxes(s)
    files.set('/logo.svg', svg(55))
    await s.run('design.shape.import', { partId: s.partId, update: { shapeIds } })
    const [box, line] = was as [number[], number[]]
    expect(boxes(s)).toEqual([box, [line[0], line[1], line[2]! + 10, line[3]]])
  })
})

describe('shapeUseCounts', () => {
  it('counts as operationsUsingShape does, through offsets, patterns and Lines', async () => {
    const s = await setup()
    await add(s)
    await s.run('design.shape.add', {
      partId: s.partId,
      items: [{ kind: 'offset', shapeId: 'shape1', distance: '2', direction: 'outward' }],
    })
    await s.run('design.pocket.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: 'shape3', center: ['50', '30'] },
      depth: '1',
    })
    await s.run('design.engraving.add', {
      partId: s.partId,
      motif: { shapeIds: ['shape1', 'shape2'] },
      center: ['50', '30'],
      depth: '0.5',
    })
    const part = s.part()
    for (const { id } of part.shapes!)
      expect(shapeUseCounts(part).get(id) ?? 0, id).toBe(operationsUsingShape(part, id).length)
  })
})

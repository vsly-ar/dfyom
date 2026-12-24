// @module-tag heavy
// DF1362: the shapes of one SVG, a closed and an open one, through both features that draw a
// shape: a laser mark on each (traced; the closed one filled too) and an engraved pattern whose
// motif is both, from the import to the exported program.
// Docs: docs/modes/design-mark.md#ui, docs/modes/engraved-patterns.md#motif-from-the-parts-shapes
import { describe, expect, it } from 'vitest'
import { Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers, memoryFiles } from '../commands/jobs'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { deg, len, libraryInput, machineValues, num } from '../library/library.fixture'
import { laserHead } from '../plan/laser-marks.fixture'
import { planSetup } from '../plan/plan.fixture'
import { createToolpathCache } from '../toolpath/cache'
import { beamOf } from './laser-check.fixture'
import { exportPlan } from './plan-export'

const region2d = nodeRegion2d()
const LOGO = '/drawings/logo.svg'
// a 10 × 10 square at the left, an open 20 mm stroke at half its height 10 mm beside it
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="60mm" height="20mm" viewBox="0 0 60 20">' +
  '<rect id="square" x="5" y="5" width="10" height="10"/>' +
  '<path id="stroke" d="M 25 10 L 45 10" fill="none" stroke="#000"/></svg>'

const V_BIT = {
  name: 'V-bit 60',
  type: 'chamferMill' as const,
  diameter: len('6'),
  angle: deg('60'),
  fluteLength: len('6'),
  overallLength: len('50'),
  fluteCount: num('2'),
  toolMaterial: 'carbide' as const,
  presets: [],
}

async function setup() {
  const files = memoryFiles(new Map([[LOGO, new TextEncoder().encode(SVG)]]))
  const services = {
    region2d,
    workers: createInProcessWorkers({ region2d: () => Ok(region2d), files }),
    toolpaths: createToolpathCache(),
  }
  const s = await planSetup({ part: false, services })
  await s.run('library.tool.add', { values: libraryInput(V_BIT) })
  const { shapeIds } = (await s.run('design.shape.import', {
    partId: s.partId,
    path: LOGO,
  })) as { shapeIds: string[] }
  expect(s.part().shapes?.map((x) => x.name)).toEqual(['square', 'stroke'])
  const plan = async () => {
    await s.run('project.apply', {})
    const { kind: _, ...values } = machineValues()
    const machine = (await s.run('library.machine.add', {
      values: libraryInput({
        ...values,
        name: 'Laser router',
        laser: { ...laserHead(), spotSize: len('0.1') },
      }),
    })) as { id: string }
    const planId = await s.create({ machineLibraryItemId: machine.id })
    const operations = s.plan(planId).setups.flatMap((x) => x.operations)
    const opOf = (id: string) => operations.find((o) => o.designOperationIds.includes(id))!.id
    const update = (id: string, args: object) =>
      s.run('plan.operation.update', { planId, planOperationId: opOf(id), ...args })
    const exported = async () =>
      expectOk(await exportPlan(s.d.doc, planId, services as never, {})).lines
    return { update, exported }
  }
  return { s, shapeIds, plan }
}

/** The box of XY points. */
const boxOf = (points: readonly (readonly [number, number])[]) => {
  const at = (i: 0 | 1) => points.map((p) => p[i])
  return [Math.min(...at(0)), Math.max(...at(0)), Math.min(...at(1)), Math.max(...at(1))]
}

describe('one SVG’s closed and open shape (DF1362)', () => {
  it('a mark follows each: the square traced or filled, the stroke traced', async () => {
    const { s, shapeIds, plan } = await setup()
    const mark = (shapeId: string, center: string[], extra: object = {}) =>
      s.run('design.mark.add', {
        partId: s.partId,
        shape: { kind: 'named', shapeId, center },
        ...extra,
      })
    await mark(shapeIds[0]!, ['20', '20'])
    await mark(shapeIds[1]!, ['60', '20'])
    await mark(shapeIds[0]!, ['20', '45'], { fill: true })
    const { update, exported } = await plan()
    for (const id of ['mark1', 'mark2', 'mark3'])
      await update(id, { passes: [{ params: { laserPreset: 'Marks' } }] })
    const { strokes, violations } = beamOf(await exported(), { overscan: 1 })
    expect(violations).toEqual([])
    // back from the spindle to the beam (the fixture's offset)
    const points = strokes.flatMap((k) => [k.from, k.to].map((v) => [v[0] - 45, v[1] + 2] as const))
    const near = (test: (p: readonly [number, number]) => boolean) => boxOf(points.filter(test))
    const expectBox = (box: number[], want: number[], tol: number) =>
      box.forEach((v, i) => expect(Math.abs(v - want[i]!), `${box}`).toBeLessThanOrEqual(tol))
    expectBox(
      near(([x, y]) => x < 40 && y < 30),
      [15, 25, 15, 25],
      1e-3,
    )
    expectBox(
      near(([x]) => x > 40),
      [50, 70, 20, 20],
      1e-3,
    )
    // a fill stays half a spot inside its outline
    expectBox(
      near(([x, y]) => x < 40 && y > 30),
      [15, 25, 40, 50],
      0.2,
    )
  })

  it('one mark draws both at their places: all traced, or the square filled and the stroke traced (DF1364)', async () => {
    const { s, shapeIds, plan } = await setup()
    const [shapeId, ...moreShapeIds] = shapeIds
    await s.run('design.mark.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId, moreShapeIds, center: ['50', '30'] },
    })
    const { update, exported } = await plan()
    await update('mark1', { passes: [{ params: { laserPreset: 'Marks' } }] })
    /** Lines the beam draws, its offset taken off, the square's apart from the stroke's. */
    const drawn = async () => {
      const { strokes, violations } = beamOf(await exported(), { overscan: 1 })
      expect(violations).toEqual([])
      const lines = strokes.map((k) => [k.from, k.to].map((v) => [v[0] - 45, v[1] + 2] as const))
      return {
        square: lines.filter((l) => l.every(([x]) => x < 45)),
        stroke: lines.filter((l) => l.every(([x]) => x > 45)),
        all: lines.length,
      }
    }
    // the drawing's own box is 40 × 10 (square 10, gap 10, stroke 20), centred on 50, 30
    const near = (got: number[], want: number[], digits = 3) =>
      got.forEach((v, i) => expect(v, `${got}`).toBeCloseTo(want[i]!, digits))
    const outline = await drawn()
    expect([outline.square.length, outline.stroke.length, outline.all]).toEqual([4, 1, 5])
    near(boxOf(outline.square.flat()), [30, 40, 25, 35])
    near(boxOf(outline.stroke.flat()), [50, 70, 30, 30])

    await s.run('design.mark.update', { partId: s.partId, operationId: 'mark1', fill: true })
    await s.run('project.apply', {})
    const fill = await drawn()
    expect(fill.square.length).toBeGreaterThan(50)
    near(boxOf(fill.square.flat()), [30, 40, 25, 35], 0)
    expect(fill.stroke).toHaveLength(1)
    near(boxOf(fill.stroke.flat()), [50, 70, 30, 30])
    expect(fill.all).toBe(fill.square.length + 1)
  })

  it('areas of one mark that lie over each other are filled where they meet too (DF1364)', async () => {
    const { s, plan } = await setup()
    const circle = (x: string) =>
      s.run('design.shape.add', {
        partId: s.partId,
        items: [{ kind: 'circle', center: [x, '0'], diameter: '10' }],
      }) as Promise<{ shapeId: string }>
    const [a, b] = [await circle('0'), await circle('6')]
    await s.run('design.mark.add', {
      partId: s.partId,
      shape: { kind: 'named', shapeId: a.shapeId, moreShapeIds: [b.shapeId], center: ['50', '30'] },
      fill: true,
    })
    const { update, exported } = await plan()
    await update('mark1', { passes: [{ params: { laserPreset: 'Marks' } }] })
    const { strokes } = beamOf(await exported(), { overscan: 1 })
    // the middle row runs through both, over the lens they share, in one line
    const longest = Math.max(...strokes.map((k) => Math.abs(k.to[0] - k.from[0])))
    expect(longest).toBeGreaterThan(15.5)
  })

  it('an engraved pattern of both keeps their places to each other', async () => {
    const { s, shapeIds, plan } = await setup()
    await s.run('design.engraving.add', {
      partId: s.partId,
      motif: { shapeIds },
      center: ['50', '30'],
      depth: '0.5',
    })
    const { exported } = await plan()
    // the cutting moves: XY while Z is under the face
    let [x, y, z] = [0, 0, 1]
    const cut: [number, number][] = []
    for (const l of await exported()) {
      const move = l.replace(/\(.*?\)/g, '')
      const word = (k: string) => new RegExp(`${k}(-?[\\d.]+)`).exec(move)?.[1]
      if (/G53|G28|G4\b/.test(move)) continue
      x = Number(word('X') ?? x)
      y = Number(word('Y') ?? y)
      z = Number(word('Z') ?? z)
      if (z < -0.4) cut.push([x, y])
    }
    // the drawing's own box is 40 × 10 (square 10, gap 10, stroke 20), centred on 50, 30
    const near = (got: number[], want: number[]) =>
      got.forEach((v, i) => expect(v, `${got}`).toBeCloseTo(want[i]!, 2))
    near(boxOf(cut.filter(([u]) => u < 45)), [30, 40, 25, 35])
    near(boxOf(cut.filter(([u]) => u > 45)), [50, 70, 30, 30])
  })
})

describe('a boundary shape in use (DF1363)', () => {
  it('counts as used and is not removed', async () => {
    const { s, shapeIds } = await setup()
    await s.run('design.engraving.add', {
      partId: s.partId,
      boundary: { shapeId: shapeIds[0]!, center: ['50', '30'] },
      margin: '0',
    })
    const r = await s.d.dispatch(
      'design.shape.remove',
      { partId: s.partId, shapeId: shapeIds[0]! },
      { kind: 'ui', id: 't' },
    )
    expect(r.isErr() && r.unwrapErr().code).toBe('design.referenced')
  })
})

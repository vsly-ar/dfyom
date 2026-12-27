// @module-tag heavy
// Splits of a framed part made when lines counted from the stock (projects saved by an earlier
// build, `__fixtures__/old-framed-*.json`; the part is 610 × 410 centred in 700 × 500, so its
// corner is at 45, 45): kept as stored, said, warned about at export, and remade on request.
// Spec: docs/modes/split-parts.md#old-splits-of-a-framed-part
import { beforeAll, describe, expect, it } from 'vitest'
import { Ok } from '../../../shared/result'
import { expectErrCode, expectOk } from '../../../shared/testing/result'
import { createDispatcher } from '../../commands/dispatcher'
import { createInProcessWorkers } from '../../commands/jobs'
import { createAppRegistry } from '../../commands/registry'
import { fakeClock, fakeIds, uiSource } from '../../commands/testing'
import { regionContains } from '../../geometry/2d/measure'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { evaluatePart } from '../../geometry/evaluate'
import { loadManifold } from '../../geometry/manifold'
import type { SolidKernel } from '../../geometry/solid-port'
import { nodeManifoldSource } from '../../geometry/testing/node-wasm'
import { Library } from '../../library/library'
import { createMemoryLibraryStorage } from '../../library/memory-storage'
import type { PlanWarning } from '../../plan/checks'
import { exportPlan } from '../../post/plan-export'
import type { ProjectDoc } from '../../project/document'
import { docToFiles, loadProjectFiles } from '../../project/layout'
import { createToolpathCache } from '../../toolpath/cache'
import { loadPart, partGeometryInput } from '../load'
import type { PartDTO } from '../part.dto'
import { inside, lcg } from './mesh.fixture'
import { planPieces } from './pieces'

// node:fs without an import: core stays free of Node imports, tests included
interface NodeProcess {
  getBuiltinModule(id: 'node:fs'): { readFileSync(path: URL, encoding: 'utf8'): string }
}
const fs = (globalThis as unknown as { process: NodeProcess }).process.getBuiltinModule('node:fs')

const region2d = nodeRegion2d()
const ui = uiSource()
let kernel: SolidKernel

beforeAll(async () => {
  kernel = expectOk(await loadManifold(nodeManifoldSource()))
})

type OldName = 'butt' | 'cross' | 'curve' | 'nooutline'

async function open(name: OldName) {
  const files = JSON.parse(
    fs.readFileSync(new URL(`./__fixtures__/old-framed-${name}.json`, import.meta.url), 'utf8'),
  ) as Record<string, unknown>
  const doc = expectOk(
    loadProjectFiles(new Map(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]))),
  )
  const services = {
    region2d,
    library: expectOk(await Library.open(createMemoryLibraryStorage())),
    toolpaths: createToolpathCache(),
    workers: createInProcessWorkers({ region2d: () => Ok(region2d) }),
  }
  const ids = fakeIds()
  // new records do not take the file's ids
  for (let i = 0; i < 500; i++) ids.next('part')
  const d = createDispatcher({
    registry: expectOk(createAppRegistry()),
    doc,
    ids,
    clock: fakeClock(Date.UTC(2026, 11, 27, 10)),
    services,
  })
  const partId = Object.values(doc.parts).find((p) => p.split !== undefined)!.id
  const planId = Object.keys(doc.plans)[0]!
  return {
    d,
    doc,
    services,
    partId,
    planId,
    call: (command: string, args: object) => d.dispatch(command, args, ui),
    run: async (command: string, args: object) =>
      expectOk(await d.dispatch(command, args, ui)).value,
    rules: () =>
      (
        expectOk(d.query('design.warning.list', { partId }, ui)).value as {
          warnings: { code: string; params: Record<string, unknown> }[]
        }
      ).warnings
        .filter((w) => w.code === 'design.split')
        .map((w) => w.params['rule']),
    generate: async () => {
      const { jobId } = expectOk(await d.dispatch('plan.toolpath.generate', { planId }, ui))
        .value as { jobId: string }
      expectOk(await d.job(jobId).unwrap().result)
    },
    overcuts: () =>
      (
        expectOk(d.query('plan.warning.list', { planId }, ui)).value as { warnings: PlanWarning[] }
      ).warnings.filter((w) => w.code === 'plan.overcut'),
    export: (acceptOvercut = false) =>
      exportPlan(d.doc, planId, services as never, {
        setupId: d.doc.plans[planId]!.setups[0]!.id,
        ...(acceptOvercut ? { acceptOvercut } : {}),
      }),
  }
}

const pieces = (doc: ProjectDoc): PartDTO[] =>
  Object.values(doc.parts)
    .filter((p) => p.derivedFrom !== undefined)
    .sort((a, b) => a.derivedFrom!.index - b.derivedFrom!.index)
const stored = (doc: ProjectDoc) => pieces(doc).map((p) => [p, doc.snapshots[p.stock]])
const mm = (q: { exact: { num: string; den: string } }) =>
  Number(BigInt(q.exact.num)) / Number(BigInt(q.exact.den))

/** Every remade piece is the design inside its cell, on the evaluated meshes. */
function expectPiecesAreThePart(doc: ProjectDoc, partId: string, joints: string[] = []) {
  const evaluate = (id: string) => {
    const input = expectOk(partGeometryInput(doc, id, region2d))
    return expectOk(kernel.withSolids((solids) => evaluatePart(input, solids, undefined, region2d)))
  }
  const source = evaluate(partId)
  const l = expectOk(loadPart(doc, partId, 'test'))
  const planned = expectOk(planPieces(l, l.dto.split!, region2d))
  const random = lcg(31)
  let checked = 0
  for (const plan of planned.pieces) {
    const piece = pieces(doc).find((p) => p.derivedFrom!.index === plan.n)!
    // the joint's own holes are no part of the design
    const dowels = piece.operations.flatMap((o) =>
      o.kind === 'drilling' && o.id.startsWith('split1_dowel') ? [o] : [],
    )
    expect(dowels.length > 0).toBe(joints.includes('dowels'))
    const off = piece.offset!.map(mm)
    const e = evaluate(piece.id)
    const { bounds, band } = plan.cell
    const wide = mm(doc.snapshots[piece.stock]!.values['width' as never])
    for (let k = 0; k < 600; k++) {
      const x = bounds.min[0] + random() * (bounds.max[0] - bounds.min[0])
      const y = bounds.min[1] + random() * (bounds.max[1] - bounds.min[1])
      const z = band.zb + (0.02 + 0.96 * random()) * (band.zt - band.zb)
      if (!regionContains(plan.cell.region, [x, y])) continue
      const q = [x + off[0]!, y + off[1]!] as const
      const inDowel = dowels.some((o) => {
        const [u, v] = o.center.map(mm) as [number, number]
        return [v, wide - v].some((w) => Math.hypot(q[0] - u, q[1] - w) < 9)
      })
      if (inDowel) continue
      const want = inside(source, [x + 45, y + 45, z])
      expect([plan.n, x, y, z, inside(e, [q[0], q[1], z + off[2]!])]).toEqual([
        plan.n,
        x,
        y,
        z,
        want,
      ])
      checked++
    }
  }
  expect(checked).toBeGreaterThan(300 * planned.pieces.length)
}

describe('an old split of a framed part is kept as stored', () => {
  it.each(['butt', 'cross', 'curve', 'nooutline'] as const)('%s', async (name) => {
    const p = await open(name)
    const before = stored(p.doc)
    expect(before.length).toBeGreaterThan(1)
    expect(p.rules()).toEqual(['splitFramed'])
    // Apply, an edit of the design, a move in the stock: no piece is remade
    await p.run('project.apply', {})
    await p.run('design.drilling.add', {
      partId: p.partId,
      center: ['200', '60'],
      diameter: '8',
      bottom: 'through',
    })
    await p.run('design.part.update', { partId: p.partId, frame: { at: ['50', '50'] } })
    await p.run('project.apply', {})
    expect(stored(p.d.doc)).toEqual(before)
    expect(p.rules()).toEqual(['splitFramed'])
    // saved and opened again
    expect(stored(expectOk(loadProjectFiles(expectOk(docToFiles(p.d.doc)))))).toEqual(before)
  })

  it('takes a name, and no blank, Detach or other lines', async () => {
    const p = await open('butt')
    const piece = pieces(p.doc)[0]!
    await p.run('design.part.update', { partId: piece.id, name: 'Left half' })
    for (const args of [{ detach: true }, { blank: 'own' }]) {
      const e = expectErrCode(
        await p.call('design.part.update', { partId: piece.id, ...args }),
        'model.invariant',
      )
      expect(e.issues).toMatchObject([{ rule: 'splitFramed' }])
    }
    const e = expectErrCode(
      await p.call('design.split.set', {
        partId: p.partId,
        split: { lines: [{ axis: 'x', at: '300' }] },
      }),
      'model.invariant',
    )
    expect(e.issues).toMatchObject([{ rule: 'splitFramed' }])
    expect(e.message).toContain('design.split.remake')
  })

  it('split: null removes it', async () => {
    const p = await open('butt')
    await p.run('design.split.set', { partId: p.partId, split: null, confirm: true })
    expect(pieces(p.d.doc)).toEqual([])
  })

  it('without its frame the part has one corner to measure from: remade', async () => {
    const p = await open('butt')
    const ids = pieces(p.doc).map((x) => x.id)
    await p.run('design.part.update', { partId: p.partId, frame: null })
    expect(p.d.doc.parts[p.partId]!.split).toMatchObject({
      lines: [{ id: 'cut1' }],
      levelIds: [],
      remade: true,
    })
    expect(pieces(p.d.doc).map((x) => x.id)).toEqual(ids)
    expect(pieces(p.d.doc).every((x) => x.derivedFrom!.remade === true)).toBe(true)
    expect(p.rules()).not.toContain('splitFramed')
  })
})

describe('Remake pieces at the same cuts', () => {
  it('lines, levels and dowel holes keep their place in the stock; one undo step', async () => {
    const p = await open('cross')
    const was = p.doc.parts[p.partId]!.split!
    const names = pieces(p.doc).map((x) => [x.id, x.name, x.derivedFrom!.index])
    await p.run('design.split.remake', { partId: p.partId })
    const now = p.d.doc.parts[p.partId]!.split!
    expect(now).toMatchObject({
      lines: [
        { id: 'cut1', axis: 'x' },
        { id: 'cut2', axis: 'y' },
      ],
      levelIds: ['level1'],
      remade: true,
    })
    expect(now.lines.map((l) => ('at' in l ? mm(l.at) : undefined))).toEqual([305, 205])
    expect(now.levels).toEqual(was.levels)
    const holes = (s: typeof was) => s.joint.dowels!.holes.map((h) => h.at.map(mm))
    expect(holes(was).length).toBeGreaterThan(0)
    expect(holes(now).map((h) => h.map((v) => v + 45))).toEqual(holes(was))
    // the same pieces
    expect(pieces(p.d.doc).map((x) => [x.id, x.name, x.derivedFrom!.index])).toEqual(names)
    expect(p.rules()).not.toContain('splitFramed')
    expectPiecesAreThePart(p.d.doc, p.partId, ['dowels'])
    await p.run('history.undo', {})
    expect(stored(p.d.doc)).toEqual(stored(p.doc))
    expect(p.d.doc.parts[p.partId]!.split).toEqual(was)
    expect(p.rules()).toEqual(['splitFramed'])
  })

  it('a shape line gets a moved copy of its shape', async () => {
    const p = await open('curve')
    const ids = pieces(p.doc).map((x) => x.id)
    const shapes = p.doc.parts[p.partId]!.shapes!
    await p.run('design.split.remake', { partId: p.partId })
    const part = p.d.doc.parts[p.partId]!
    expect(part.shapes!.slice(0, shapes.length)).toEqual(shapes)
    const copy = part.shapes!.at(-1)!
    expect(copy.id).toBe('shape5')
    expect(part.split!.lines).toMatchObject([
      { id: 'cut1', shape: 'shape5' },
      { id: 'cut2', axis: 'y' },
    ])
    const item = copy.items[0] as Extract<(typeof copy.items)[0], { kind: 'path' }>
    expect(item).toMatchObject({ op: 'add', closed: false })
    expect(item.start.map(mm)).toEqual([330, -45])
    expect(pieces(p.d.doc).map((x) => x.id)).toEqual(ids)
    expectPiecesAreThePart(p.d.doc, p.partId)
  })

  it('a line beside the part goes, and its waste piece with it', async () => {
    const p = await open('nooutline')
    const [waste, middle, right] = pieces(p.doc)
    expect(pieces(p.doc)).toHaveLength(3)
    await p.run('design.split.remake', { partId: p.partId })
    expect(p.d.doc.parts[p.partId]!.split!.lines).toMatchObject([{ id: 'cut1' }])
    expect(pieces(p.d.doc).map((x) => x.id)).toEqual([middle!.id, right!.id])
    expect(p.d.doc.parts[waste!.id]).toBeUndefined()
    // the right piece has a plan: they keep their numbers
    expect(pieces(p.d.doc).map((x) => x.derivedFrom!.index)).toEqual([2, 3])
    expect(p.d.doc.plans[p.planId]).toBeDefined()
    expectPiecesAreThePart(p.d.doc, p.partId)
  })

  it('is refused for pieces that are measured from the part', async () => {
    const p = await open('butt')
    await p.run('design.split.remake', { partId: p.partId })
    const e = expectErrCode(
      await p.call('design.split.remake', { partId: p.partId }),
      'model.invariant',
    )
    expect(e.issues).toMatchObject([{ rule: 'notOldSplit' }])
    // then it is a split as any other
    await p.run('design.split.set', {
      partId: p.partId,
      split: { lines: [{ axis: 'x', at: '300' }] },
    })
    expect(p.d.doc.parts[p.partId]!.split).toMatchObject({ remade: true, lines: [{ id: 'cut1' }] })
  })
})

describe('a plan of such a piece says it before cutting', () => {
  const bothSetups = (remade: number) =>
    [0, 1].map(() => ({ rule: 'oldSplit', params: { remade } }))

  it('the export stops, Continue anyway writes it; remade and updated it is right', async () => {
    const p = await open('butt')
    await p.generate()
    expect(p.overcuts()).toMatchObject(bothSetups(0))
    const e = expectErrCode(await p.export(), 'plan.overcut')
    expect(e.issues).toMatchObject([{ rule: 'oldSplit' }])
    expect(expectOk(await p.export(true)).lines.length).toBeGreaterThan(10)
    // remade, the plan still holds the old piece
    await p.run('design.split.remake', { partId: p.partId })
    expect(p.overcuts()).toMatchObject(bothSetups(1))
    expectErrCode(await p.export(), 'plan.overcut')
    await p.run('project.apply', {})
    await p.generate()
    expect(p.overcuts()).toEqual([])
    expect(expectOk(await p.export()).lines.length).toBeGreaterThan(10)
  })
})

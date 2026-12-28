// design.reference.* through the dispatcher: import (prepare: asset copy + worker parse),
// update / turn / fit, remove, list, undo/redo and errors.
// Spec: docs/modes/reference-model.md#commands-and-queries
import { describe, expect, it } from 'vitest'
import { fail, Ok } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { createInProcessWorkers, memoryFiles } from '../commands/jobs'
import { assetPathOf, type AssetRef } from '../project/assets'
import type { ProjectSession } from '../project/storage'
import { designSetup, testStock, type DesignSetup } from './design.fixture'
import type { ReferenceDTO } from './reference.dto'
import { asciiStl, binaryStl, boxSoup, ENCLOSURE_TRIANGLES, enclosureStl } from './stl.testing'

const hex = async (bytes: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')

/** Source files the "user" has, and a session that copies them into an in-memory work/. */
function fakeProject(sources: Record<string, Uint8Array>) {
  const files = new Map<string, Uint8Array>()
  const imports: string[] = []
  const session = {
    async importAsset(source: string, opts: { maxBytes?: number } = {}) {
      const bytes = sources[source]
      if (bytes === undefined)
        return fail('input.malformed', 'no such file', {
          issues: [{ path: ['path'], rule: 'unreadableFile', message: 'no such file' }],
        })
      if (bytes.length > (opts.maxBytes ?? Infinity))
        return fail('input.malformed', 'too large', {
          issues: [{ path: ['path'], rule: 'tooLarge', message: 'too large' }],
        })
      const sha256 = await hex(bytes)
      const path = assetPathOf(sha256, 'stl')
      files.set(`/work/${path}`, bytes)
      imports.push(source)
      return Ok({ path, sha256, size: bytes.length } satisfies AssetRef)
    },
    assetFile: (path: string) => Ok(`/work/${path}`),
  } as unknown as ProjectSession
  return { session, workers: createInProcessWorkers({ files: memoryFiles(files) }), imports }
}

const BOX = '/models/box.stl'
const SMALL = '/models/small.stl'
const OPEN = '/models/open.stl'
const BAD = '/models/bad.stl'
const STANDING = '/models/standing.stl'
type Vec = Record<'x' | 'y' | 'z', number>
const ENCLOSURE = '/models/enclosure-wood-base.stl'

const SOURCES = {
  [BOX]: binaryStl(boxSoup(20, 10, 5)),
  [SMALL]: asciiStl(boxSoup(2, 1.5, 0.5)),
  [STANDING]: binaryStl(boxSoup(5, 20, 40)),
  [OPEN]: binaryStl(boxSoup(20, 10, 5).slice(9)),
  [BAD]: new TextEncoder().encode('solid x\n  facet nromal 0 0 1\n'),
}

async function setup(opts: { units?: 'mm' | 'inch'; stock?: object } = {}) {
  const p = fakeProject({ ...SOURCES, [ENCLOSURE]: enclosureStl() })
  const s = await designSetup({
    ...opts,
    services: { project: p.session, workers: p.workers },
  })
  return { ...p, s }
}

interface Imported {
  referenceId: string
  sourceUnit: string
  guess: { unit: string; reason: string }
  warnings: { code: string; params: Record<string, unknown> }[]
}
const importRef = async (s: DesignSetup, args: object) =>
  (await s.run('design.reference.import', { partId: s.partId, ...args })) as Imported
const ref = (s: DesignSetup, id: string) => s.d.doc.references[id] as ReferenceDTO
const src = (q: { source: string }) => q.source
const sources = (r: ReferenceDTO) => ({
  scale: src(r.scale),
  rotation: [src(r.rotation.x), src(r.rotation.y), src(r.rotation.z)],
  position: [src(r.position.x), src(r.position.y), src(r.position.z)],
})
const list = async (s: DesignSetup) => {
  const r = expectOk(
    s.d.query('design.reference.list', { partId: s.partId }, { kind: 'ui', id: 'w' }),
  )
  return (r.value as { references: (ReferenceDTO & { placed: unknown; warnings: unknown[] })[] })
    .references
}

describe('design.reference.import', () => {
  it('copies and parses the file, guesses mm and fits centre + top; undo/redo', async () => {
    const { s } = await setup()
    const before = s.d.doc
    const r = await importRef(s, { path: BOX })
    expect(r).toMatchObject({ referenceId: 'reference-4', sourceUnit: 'mm', guess: { unit: 'mm' } })
    expect(r.warnings.map((w) => w.code)).toEqual(['reference.unitGuessed'])
    const rec = ref(s, r.referenceId)
    expect(rec).toMatchObject({
      partId: s.partId,
      name: 'box',
      sourceUnit: 'mm',
      asset: {
        format: 'stl',
        triangles: 12,
        bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 10, z: 5 } },
      },
    })
    expect(rec.asset.path).toBe(`assets/${rec.asset.sha256}.stl`)
    // stock 100 × 60 × 20: centred in XY, top at the stock top
    expect(sources(rec)).toEqual({
      scale: '1',
      rotation: ['0°', '0°', '0°'],
      position: ['40 mm', '25 mm', '-5 mm'],
    })
    expect(s.d.doc.parts).toEqual(before.parts) // never changes the part
    const after = s.d.doc
    await s.undo()
    expect(s.d.doc).toEqual(before)
    await s.redo()
    expect(s.d.doc).toEqual(after)
  })

  it('guesses inch for a model 1/10 of the stock that fits as inch (ASCII file)', async () => {
    const { s } = await setup()
    const r = await importRef(s, { path: SMALL, name: 'Small' })
    expect(r.sourceUnit).toBe('inch')
    expect(r.guess.reason).toBe(
      'Read as inch: 2 × 1.5 × 0.5 in mm would be 50× smaller than the stock',
    )
    // 2 × 1.5 × 0.5 in = 50.8 × 38.1 × 12.7 mm, centred
    expect(sources(ref(s, r.referenceId)).position).toEqual(['24.6 mm', '10.95 mm', '-12.7 mm'])
    expect(ref(s, r.referenceId).name).toBe('Small')
  })

  it('DF1615: an STL is laid flat or turned as a STEP is, and its preview says both sizes', async () => {
    const { s } = await setup()
    const preview = (await s.run('design.reference.import', {
      partId: s.partId,
      path: STANDING,
      preview: true,
    })) as { bodies: object[] }
    expect(preview.bodies[0]).toMatchObject({
      size: [5, 20, 40],
      flatSize: [40, 20, 5],
      flatBase: [40, 20, 5],
    })
    const placed = async (args: object) => {
      const r = await importRef(s, { path: STANDING, ...args })
      const { min, max } = (r as unknown as { placed: Record<'min' | 'max', Vec> }).placed
      return [max.x - min.x, max.y - min.y, max.z - min.z].map((v) => Math.round(v * 1e3) / 1e3)
    }
    expect(await placed({})).toEqual([5, 20, 40])
    expect(await placed({ orientation: 'layFlat' })).toEqual([40, 20, 5])
    expect(await placed({ orientation: 'layFlat', turnZ: 90 })).toEqual([20, 40, 5])
    expect(await placed({ orientation: '+y' })).toEqual([5, 40, 20])
  })

  it('DF1616: the same file twice at one place is said, until one is moved or removed', async () => {
    const { s } = await setup()
    const codes = async () =>
      (await list(s)).map((r) => (r.warnings as { code: string }[]).map((w) => w.code))
    const first = await importRef(s, { path: BOX, sourceUnit: 'mm' })
    expect(first.warnings).toEqual([])
    const second = await importRef(s, { path: BOX, sourceUnit: 'mm' })
    expect(second.warnings).toMatchObject([
      { code: 'reference.duplicate', params: { other: first.referenceId } },
    ])
    expect(await codes()).toEqual([['reference.duplicate'], ['reference.duplicate']])
    await s.run('design.reference.update', {
      partId: s.partId,
      referenceId: second.referenceId,
      position: { x: '0', y: '0', z: '-5' },
    })
    expect(await codes()).toEqual([[], []])
    // another model at the same place is no duplicate
    const other = await importRef(s, { path: OPEN, sourceUnit: 'mm' })
    expect(other.warnings.map((w) => w.code)).not.toContain('reference.duplicate')
  })

  it('an explicit source unit and fit win; no unitGuessed warning then', async () => {
    const { s } = await setup()
    const r = await importRef(s, {
      path: SMALL,
      sourceUnit: 'mm',
      fit: { anchor: { u: 'min', v: 'max' }, z: 'bottom' },
    })
    expect(r).toMatchObject({ sourceUnit: 'mm', guess: { unit: 'inch' }, warnings: [] })
    expect(sources(ref(s, r.referenceId)).position).toEqual(['0 mm', '58.5 mm', '-20 mm'])
  })

  it('writes positions in the project units (inch project)', async () => {
    const { s } = await setup({ units: 'inch' })
    const r = await importRef(s, { path: BOX, sourceUnit: 'mm' })
    expect(sources(ref(s, r.referenceId)).position).toEqual(['1.5748"', '0.98425"', '-0.19685"'])
  })

  it('warns about open meshes and models sticking out of the stock', async () => {
    const { s } = await setup({ stock: { ...testStock(), length: '15' } })
    const r = await importRef(s, { path: OPEN, sourceUnit: 'mm' })
    expect(r.warnings.map((w) => w.code)).toEqual(['reference.openMesh', 'reference.exceedsStock'])
    expect(r.warnings[1]!.params).toEqual({ x: 5, y: 0, z: 0 })
  })

  it('imports the real enclosure STL end to end: parse, unit guess, fit', async () => {
    const stock = { ...testStock(), length: '300', width: '200', thickness: '50' }
    const { s } = await setup({ stock })
    const r = await importRef(s, { path: ENCLOSURE })
    expect(r.sourceUnit).toBe('mm')
    const rec = ref(s, r.referenceId)
    expect(rec.name).toBe('enclosure-wood-base')
    expect(rec.asset.triangles).toBe(ENCLOSURE_TRIANGLES)
    expect(r.warnings.map((w) => w.code)).toEqual(['reference.unitGuessed'])
    const [placed] = await list(s)
    const box = placed!.placed as { min: Record<string, number>; max: Record<string, number> }
    // centred on the 300 × 200 stock, its top at the stock top
    expect((box.min['x']! + box.max['x']!) / 2).toBeCloseTo(150, 3)
    expect((box.min['y']! + box.max['y']!) / 2).toBeCloseTo(100, 3)
    expect(box.max['z']).toBeCloseTo(0, 3)
    expect(box.max['x']! - box.min['x']!).toBeCloseTo(249.496, 2)
  })

  it('refuses bad input without a record or an undo step', async () => {
    const { s, imports } = await setup()
    const rev = s.d.revision
    const relative = await s.fail(
      'design.reference.import',
      { partId: s.partId, path: 'box.stl' },
      'input.malformed',
    )
    expect(relative.issues[0]?.rule).toBe('absolutePath')
    const missing = await s.fail(
      'design.reference.import',
      { partId: s.partId, path: '/nope.stl' },
      'input.malformed',
    )
    expect(missing.issues[0]?.rule).toBe('unreadableFile')
    const bad = await s.fail(
      'design.reference.import',
      { partId: s.partId, path: BAD },
      'input.malformed',
    )
    expect(bad.issues[0]).toMatchObject({ path: ['path'], rule: 'stlSyntax', params: { line: 2 } })
    await s.fail('design.reference.import', { partId: 'nope', path: BOX }, 'input.malformed')
    expect(imports).toEqual([BAD]) // the part and the path are checked before copying
    expect(s.d.revision).toBe(rev)
    expect(s.d.doc.references).toEqual({})
  })

  it('without a project session the import fails cleanly', async () => {
    const s = await designSetup()
    await s.fail('design.reference.import', { partId: s.partId, path: BOX }, 'internal.unexpected')
  })

  it('links the file (IM5); "Update from file" swaps the mesh and keeps the placement', async () => {
    const onDisk: Record<string, Uint8Array> = { [BOX]: SOURCES[BOX] }
    const p = fakeProject(onDisk)
    const s = await designSetup({ services: { project: p.session, workers: p.workers } })
    const { referenceId } = await importRef(s, { path: BOX, sourceUnit: 'mm' })
    expect(ref(s, referenceId).source).toEqual({
      path: BOX,
      format: 'stl',
      sha256: await hex(SOURCES[BOX]),
      importedAt: Date.UTC(2026, 10, 17, 10),
      options: { sourceUnit: 'mm' },
    })
    const rows = expectOk(
      await s.d.queryAsync('design.source.list', {}, { kind: 'ui', id: 'w' }),
    ).value
    expect(rows).toEqual({
      sources: [
        {
          path: BOX,
          name: 'box.stl',
          format: 'stl',
          state: 'unknown',
          shapes: [],
          references: [{ partId: s.partId, referenceId, name: 'box' }],
        },
      ],
    })
    const before = ref(s, referenceId)
    onDisk[BOX] = binaryStl(boxSoup(30, 10, 5))
    const r = (await s.run('design.reference.import', {
      partId: s.partId,
      path: BOX,
      update: { referenceId },
    })) as { changed: boolean }
    expect(r.changed).toBe(true)
    const after = ref(s, referenceId)
    expect(after.asset.bounds.max.x - after.asset.bounds.min.x).toBe(30)
    expect(sources(after)).toEqual(sources(before))
    expect(after.name).toBe(before.name)
    expect(after.source?.sha256).toBe(await hex(onDisk[BOX]!))
    expect(Object.keys(s.d.doc.references)).toEqual([referenceId])
    await s.undo()
    expect(ref(s, referenceId).asset).toEqual(before.asset)
  })
})

// UX audit 3 H1: the reference-first start sizes the stock to the model (reference-model.md § Stock to model)
describe('design.reference.import { sizeStock } and the STL preview', () => {
  const stockOf = (s: DesignSetup) => {
    const doc = s.d.doc
    const v = doc.snapshots[doc.parts[s.partId]!.stock]!.values as unknown as Record<
      string,
      { source: string }
    >
    return ['length', 'width', 'thickness'].map((k) => v[k]!.source)
  }

  it('previews an STL: one body in its own numbers, the unit guess and the margin; nothing written', async () => {
    const { s } = await setup()
    const before = s.d.doc
    const r = (await s.run('design.reference.import', {
      partId: s.partId,
      path: BOX,
      preview: true,
    })) as { bodies: unknown[]; margin: number; sourceUnit: string }
    expect(r.bodies).toEqual([
      {
        name: 'box',
        triangles: 12,
        size: [20, 10, 5],
        flatSize: [20, 10, 5],
        flatBase: [20, 10, 5],
      },
    ])
    expect(r.margin).toBe(9)
    expect(r.sourceUnit).toBe('mm')
    expect(s.d.doc).toEqual(before)
  })

  it('sizes the stock to the model + 9 mm per side, the model on the stock bottom; one undo step', async () => {
    const { s } = await setup()
    const before = s.d.doc
    const r = (await s.run('design.reference.import', {
      partId: s.partId,
      path: BOX,
      sizeStock: true,
    })) as Imported & { stock: unknown }
    expect(stockOf(s)).toEqual(['38 mm', '28 mm', '5 mm'])
    expect(r.stock).toEqual({ length: 38, width: 28, thickness: 5 })
    expect(sources(ref(s, r.referenceId)).position).toEqual(['9 mm', '9 mm', '-5 mm'])
    expect(r.warnings.map((w) => w.code)).toEqual(['reference.unitGuessed'])
    expect(s.d.doc.parts[s.partId]!.name).toBe(before.parts[s.partId]!.name)
    await s.undo()
    expect(s.d.doc).toEqual(before)
  })

  it('DF697: a draft plan takes the stock of an import and of a re-import on Apply', async () => {
    const { s } = await setup()
    await s.run('design.facing.add', { partId: s.partId, depth: '0.5' })
    const { planId } = (await s.run('plan.create', { partId: s.partId })) as { planId: string }
    const planStock = () => {
      const plan = s.d.doc.plans[planId]!
      return plan.snapshots.find((x) => x.id === plan.design.part.stock)!.values
    }
    for (const thickness of ['8', '12']) {
      await s.run('design.reference.import', {
        partId: s.partId,
        path: BOX,
        sizeStock: true,
        thickness,
      })
      await s.run('project.apply', {})
      expect(planStock()).toEqual(s.d.doc.snapshots[s.part().stock]!.values)
      expect(stockOf(s)[2]).toBe(`${thickness} mm`)
    }
  })

  it('takes a wider margin for a wider smallest flat end mill, a given margin and thickness', async () => {
    const { s } = await setup()
    for (const d of ['10', '8'])
      await s.run('library.tool.add', {
        values: {
          name: `Flat ${d}`,
          type: 'flatEndMill',
          diameter: d,
          fluteLength: '20',
          overallLength: '50',
          fluteCount: '2',
        },
      })
    const preview = (await s.run('design.reference.import', {
      partId: s.partId,
      path: BOX,
      preview: true,
    })) as { margin: number }
    expect(preview.margin).toBe(10)
    await s.run('design.reference.import', { partId: s.partId, path: BOX, sizeStock: true })
    expect(stockOf(s)).toEqual(['40 mm', '30 mm', '5 mm'])
    const r = (await s.run('design.reference.import', {
      partId: s.partId,
      path: BOX,
      sizeStock: true,
      thickness: '8',
      fit: { margin: '2.5' },
    })) as Imported
    expect(stockOf(s)).toEqual(['25 mm', '15 mm', '8 mm'])
    // thicker than the model: its top at the stock top
    expect(sources(ref(s, r.referenceId)).position).toEqual(['2.5 mm', '2.5 mm', '-5 mm'])
  })

  it('refuses thickness without sizeStock or asParts, and a negative margin', async () => {
    const { s } = await setup()
    const t = await s.fail(
      'design.reference.import',
      { partId: s.partId, path: BOX, thickness: '6' },
      'input.malformed',
    )
    expect(t.issues[0]).toMatchObject({ path: ['thickness'], rule: 'asPartsOnly' })
    const m = await s.fail(
      'design.reference.import',
      { partId: s.partId, path: BOX, sizeStock: true, fit: { margin: '-1' } },
      'input.malformed',
    )
    expect(m.issues[0]?.rule).toBe('nonNegative')
  })
})

describe('design.reference.update / remove / list', () => {
  async function imported() {
    const t = await setup()
    const r = await importRef(t.s, { path: BOX, sourceUnit: 'mm' })
    const upd = (args: object) =>
      t.s.run('design.reference.update', {
        partId: t.s.partId,
        referenceId: r.referenceId,
        ...args,
      }) as Promise<{ warnings: { code: string; params: object }[] }>
    return { ...t, id: r.referenceId, upd }
  }

  it('changes fields as entered (formulas on stock faces), one undo step each', async () => {
    const { s, id, upd } = await imported()
    const before = s.d.doc
    await upd({
      name: 'Box',
      scale: '2',
      rotation: { z: '90' },
      position: { x: '1 in', z: 'stock.top.z - 10' },
    })
    expect(ref(s, id).name).toBe('Box')
    expect(sources(ref(s, id))).toEqual({
      scale: '2',
      rotation: ['0°', '0°', '90'],
      position: ['1 in', '25 mm', 'stock.top.z - 10'],
    })
    // rotated 90° about Z and doubled: 20 × 40 × 10 from the min corner
    const [l] = await list(s)
    expect(l!.placed).toEqual({
      min: { x: 25.4, y: 25, z: -10 },
      max: { x: 45.4, y: 65, z: 0 },
    })
    expect(l!.warnings).toHaveLength(1) // y 65 > 60
    await s.undo()
    expect(s.d.doc).toEqual(before)
  })

  it('lists the facing depth down to the reference per stock face (DF4)', async () => {
    const { s, upd } = await imported()
    // fitted to the top: nothing to face on the top
    const [fitted] = await list(s)
    expect((fitted as unknown as { facingDepth: object }).facingDepth).not.toHaveProperty(
      'stock.top',
    )
    // 20 × 10 × 5 at x 40..60, y 25..35, its top 0.48 below the stock top (stock 100 × 60 × 20)
    await upd({ position: { z: '-5.48' } })
    const [l] = await list(s)
    expect((l as unknown as { facingDepth: object }).facingDepth).toEqual({
      'stock.top': '0.48 mm',
      'stock.bottom': '14.52 mm',
      'stock.side[0]': '25 mm',
      'stock.side[1]': '40 mm',
      'stock.side[2]': '25 mm',
      'stock.side[3]': '40 mm',
    })
  })

  it('turn adds exact 90° steps; fit moves onto the stock after the other changes', async () => {
    const { s, id, upd } = await imported()
    await upd({ turn: { axis: 'x', turns: 1 } })
    await upd({ turn: { axis: 'x', turns: 2 } })
    expect(sources(ref(s, id)).rotation).toEqual(['270°', '0°', '0°'])
    await upd({ turn: { axis: 'x', turns: 1 } })
    expect(sources(ref(s, id)).rotation).toEqual(['0°', '0°', '0°'])
    const w = await upd({ scale: '3', fit: { anchor: { u: 'max', v: 'min' }, z: 'centre' } })
    // 60 × 30 × 15 at the max-X, min-Y corner, centred in Z (stock 100 × 60 × 20)
    expect(sources(ref(s, id)).position).toEqual(['40 mm', '0 mm', '-17.5 mm'])
    expect(w.warnings).toEqual([])
    expect(s.d.history.undoable.at(-1)?.title).toBe('Fit reference to stock')
  })

  it('fit with margin and scaleTo scales to fit, then places (one step)', async () => {
    const { s, id, upd } = await imported()
    // BOX 20 × 10 × 5 on stock 100 × 60 × 20; margin 5 → room 90 × 50 (Z not shrunk)
    const w = await upd({ fit: { margin: '5', scaleTo: ['x', 'y', 'z'] } })
    // min(90/20, 50/10, 20/5) = 4 → 80 × 40 × 20, centred in the room, top at the stock top
    expect(sources(ref(s, id))).toMatchObject({
      scale: '4',
      position: ['10 mm', '10 mm', '-20 mm'],
    })
    expect(w.warnings).toEqual([])
    expect(s.d.history.undoable.at(-1)?.title).toBe('Fit reference to stock')
    // only X and Y govern: 4.5 → Z sticks out; the margin also applies to min / max anchors
    const w2 = await upd({
      fit: { margin: '5 mm', scaleTo: ['x', 'y'], anchor: { u: 'min', v: 'max' } },
    })
    expect(sources(ref(s, id))).toMatchObject({
      scale: '4.5',
      position: ['5 mm', '10 mm', '-22.5 mm'],
    })
    expect(w2.warnings[0]).toMatchObject({ code: 'reference.exceedsStock' })
    // a margin alone keeps the scale
    await upd({ fit: { margin: '10', anchor: { u: 'min', v: 'min' } } })
    expect(sources(ref(s, id))).toMatchObject({
      scale: '4.5',
      position: ['10 mm', '10 mm', '-22.5 mm'],
    })
  })

  it('fit scaleTo writes the scale rounded down, so the box never sticks out', async () => {
    const { s, id, upd } = await imported()
    // room Y = 60 - 2 × 0.35 = 59.3 → 59.3 / 10 = 5.93 (X 118.6 sticks out: not governed)
    await upd({ fit: { margin: '0.35', scaleTo: ['y'] } })
    expect(sources(ref(s, id)).scale).toBe('5.93')
    // a free angle gives an irrational factor: written with at most 6 significant digits
    await upd({ rotation: { z: '30' } })
    await upd({ fit: { scaleTo: ['x'] } })
    const scale = Number(sources(ref(s, id)).scale)
    expect(
      String(scale)
        .replace(/^0\.|\./, '')
        .replace(/^0+/, '').length,
    ).toBeLessThanOrEqual(6)
    const [l] = await list(s)
    const box = l!.placed as { min: { x: number }; max: { x: number } }
    expect(box.max.x - box.min.x).toBeLessThanOrEqual(100)
    expect(box.max.x - box.min.x).toBeGreaterThan(99.99)
  })

  it('refuses invalid fits', async () => {
    const { s, id } = await imported()
    const args = (a: object) => ({ partId: s.partId, referenceId: id, ...a })
    const both = await s.fail(
      'design.reference.update',
      args({ scale: '2', fit: { scaleTo: ['x'] } }),
      'input.malformed',
    )
    expect(both.issues[0]?.rule).toBe('fitWithScale')
    const negative = await s.fail(
      'design.reference.update',
      args({ fit: { margin: '-1' } }),
      'model.invariant',
    )
    expect(negative.issues[0]).toMatchObject({ path: ['fit', 'margin'], rule: 'nonNegative' })
    const wide = await s.fail(
      'design.reference.update',
      args({ fit: { margin: '30', scaleTo: ['x'] } }),
      'model.invariant',
    )
    expect(wide.issues[0]).toMatchObject({ path: ['fit', 'margin'], rule: 'marginTooLarge' })
    const unit = await s.fail(
      'design.reference.update',
      args({ fit: { margin: '5°' } }),
      'quantity.unit',
    )
    expect(unit.issues[0]?.path.slice(0, 2)).toEqual(['fit', 'margin'])
  })

  it('warns when the placed reference exceeds the stock', async () => {
    const { upd } = await imported()
    const w = await upd({ scale: '10' })
    expect(w.warnings[0]).toMatchObject({ code: 'reference.exceedsStock' })
  })

  it('refuses invalid edits', async () => {
    const { s, id } = await imported()
    const args = (a: object) => ({ partId: s.partId, referenceId: id, ...a })
    const zero = await s.fail('design.reference.update', args({ scale: '0' }), 'model.invariant')
    expect(zero.issues[0]).toMatchObject({ path: ['scale'], rule: 'positive' })
    await s.fail(
      'design.reference.update',
      args({ turn: { axis: 'z', turns: 0 } }),
      'input.malformed',
    )
    await s.fail(
      'design.reference.update',
      args({ position: { x: '0' }, fit: {} }),
      'input.malformed',
    )
    await s.fail('design.reference.update', args({ rotation: { x: '5 mm' } }), 'quantity.unit')
    const unknown = await s.fail(
      'design.reference.update',
      { partId: s.partId, referenceId: 'nope' },
      'input.malformed',
    )
    expect(unknown.issues[0]?.rule).toBe('unknownReference')
  })

  it('remove deletes the record; undo brings it back', async () => {
    const { s, id } = await imported()
    const before = s.d.doc
    await s.run('design.reference.remove', { partId: s.partId, referenceId: id })
    expect(s.d.doc.references).toEqual({})
    expect(await list(s)).toEqual([])
    await s.undo()
    expect(s.d.doc).toEqual(before)
  })

  it("design.part.remove removes the part's references with it (split parts S0)", async () => {
    const { s, id } = await imported()
    const before = s.d.doc
    await s.run('design.part.remove', { partId: s.partId })
    expect(s.d.doc.references[id]).toBeUndefined()
    await s.undo()
    expect(s.d.doc).toEqual(before)
  })
})

describe('DF914: the reference follows the part frame', () => {
  it("moves by the frame corner's move, one undo step; a resize at the corner keeps it", async () => {
    const { s } = await setup()
    const { referenceId } = await importRef(s, { path: BOX, sourceUnit: 'mm' })
    const pos = () => {
      const p = ref(s, referenceId).position
      return [src(p.x), src(p.y), src(p.z)]
    }
    const [x0, y0, z0] = pos().map((v) => parseFloat(v))
    const frame = (f: object | null) => s.run('design.part.update', { partId: s.partId, frame: f })
    // a frame where there was none: the corner moves from the stock's (0, 0) to (10, 8)
    await frame({ size: ['60', '40'], at: ['10', '8'] })
    expect(pos()).toEqual([`${x0! + 10} mm`, `${y0! + 8} mm`, `${z0} mm`])
    const before = pos()
    await frame({ at: ['15', '8'] })
    expect(pos()).toEqual([`${x0! + 15} mm`, before[1], before[2]])
    // a resize that keeps the corner moves nothing
    const moved = s.d.doc.references[referenceId]
    await frame({ size: ['70', '50'] })
    expect(s.d.doc.references[referenceId]).toBe(moved)
    // undo the resize, then the move: the reference back with the frame, in one step
    await s.undo()
    await s.undo()
    expect(pos()).toEqual(before)
    // the frame removed: back on the stock's corner
    await frame(null)
    expect(pos().map((v) => parseFloat(v))).toEqual([x0, y0, z0])
  })

  it('follows a frame moved by a variable, and a centred one when the stock changes', async () => {
    const { s } = await setup()
    const { referenceId } = await importRef(s, { path: BOX, sourceUnit: 'mm' })
    const pos = () => {
      const p = ref(s, referenceId).position
      return [src(p.x), src(p.y)].map((v) => parseFloat(v))
    }
    await s.run('project.variable.set', { name: 'margin', value: '10' })
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['60', '40'], at: ['margin', '8'] },
    })
    const [x, y] = pos()
    await s.run('project.variable.set', { name: 'margin', value: '14' })
    expect(pos()).toEqual([x! + 4, y])
    await s.undo()
    expect(pos()).toEqual([x, y])
    // centred: 20 mm more stock length moves the frame's corner by 10
    await s.run('design.part.update', { partId: s.partId, frame: { at: null } })
    const [cx, cy] = pos()
    await s.run('design.part.update', { partId: s.partId, stock: { length: '120' } })
    expect(pos()).toEqual([cx! + 10, cy])
  })
})

// The text feature through its commands (docs/modes/text.md): single-line texts engraved, outline
// fonts pocketed or traced, the owned shape and its record, placement, defaults, undo, errors at
// the feature's fields, the findings, and fonts that cannot be read.
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../../shared/testing/result'
import type { OperationGeometry } from '../../geometry/model'
import { chainBounds, regionArea, type Region } from '../../geometry/2d/model'
import { fixtureFontBytes } from '../../text/font.fixture'
import { designSetup, type DesignSetup } from '../design.fixture'
import { partGeometryInput } from '../load'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { FONT, fontServices, type FontServices } from './text.fixture'

interface Result {
  featureId: string
  operationIds: string[]
  maxWidth?: number
  warnings: { code: string; severity: string; operation: string; parameter?: string }[]
}
const region2d = nodeRegion2d()
type Setup = DesignSetup & { fonts: FontServices }

const setup = async (
  opts: Parameters<typeof designSetup>[0] & { files?: Record<string, Uint8Array> } = {},
): Promise<Setup> => {
  const { files, ...rest } = opts
  const fonts = fontServices(region2d, files)
  return Object.assign(await designSetup({ ...rest, services: fonts.services }), { fonts })
}
const add = async (s: DesignSetup, args: object) =>
  (await s.run('design.text.set', { partId: s.partId, ...args })) as Result
const update = async (s: DesignSetup, args: object, featureId = 'text1') =>
  (await s.run('design.text.set', { partId: s.partId, featureId, ...args })) as Result
const codes = (r: Result) =>
  r.warnings.filter((w) => w.code.startsWith('dfm.text')).map((w) => w.code)
const feature = (s: DesignSetup, id = 'text1') =>
  s.part().features!.find((f) => f.id === id)! as unknown as Record<string, never>
const record = (s: DesignSetup, id = 'text1') =>
  s.part().shapes!.find((x) => x.id === `${id}_glyphs`)!.text!
const geometry = (s: DesignSetup, id: string) =>
  expectOk(partGeometryInput(s.d.doc, s.partId, region2d)).operations.find((o) => o.id === id)!

/** The box of every stroke of an engraved text, face frame. */
function strokes(s: DesignSetup, id = 'text1_line') {
  const g = geometry(s, id) as Extract<OperationGeometry, { kind: 'line' }>
  const els = g.paths.flatMap((p) => {
    if (p.contour.kind !== 'path') throw new Error('not a path')
    const [cx, cy] = p.center
    const b = chainBounds(p.contour.path.elements)!
    return [[b.min[0] + cx, b.min[1] + cy, b.max[0] + cx, b.max[1] + cy]]
  })
  return {
    count: els.length,
    min: [Math.min(...els.map((e) => e[0]!)), Math.min(...els.map((e) => e[1]!))],
    max: [Math.max(...els.map((e) => e[2]!)), Math.max(...els.map((e) => e[3]!))],
  }
}
function region(s: DesignSetup, id = 'text1_pocket'): { region: Region; box: number[] } {
  const g = geometry(s, id) as Extract<OperationGeometry, { kind: 'pocket' }>
  if (g.shape.contour.kind !== 'region') throw new Error('not a region')
  const { region } = g.shape.contour
  const b = chainBounds(region.pieces.flatMap((p) => p.outer.elements))!
  const [cx, cy] = g.shape.center
  return { region, box: [b.min[0] + cx, b.min[1] + cy, b.max[0] + cx, b.max[1] + cy] }
}

describe('a single-line text', () => {
  it('DF1194 FL2: a mirror row with `keep` places it across the line, still readable', async () => {
    const s = await setup()
    await add(s, { text: 'FL', center: ['20', '30'] })
    const rows = (keep: object) => ({
      partId: s.partId,
      source: { featureId: 'text1' },
      rows: [{ kind: 'mirror', flip: 'u', at: '50', ...keep }],
    })
    await s.run('design.clones.add', rows({ keep: true }))
    const [a, b] = [strokes(s), strokes(s, 'clones1_2_text1_line')]
    expect(a.min[0]! + b.max[0]!).toBeCloseTo(100, 2)
    // the first stroke (the F's stem) stays on the left of its box
    const first = (id: string) => {
      const g = geometry(s, id) as Extract<OperationGeometry, { kind: 'line' }>
      const p = g.paths[0]!
      if (p.contour.kind !== 'path') throw new Error('not a path')
      return p.center[0] + p.contour.path.elements[0]!.a[0]
    }
    expect(first('clones1_2_text1_line') - b.min[0]!).toBeCloseTo(
      first('text1_line') - a.min[0]!,
      3,
    )
  })

  it('is engraved by one owned Line on every stroke, centred on the face', async () => {
    const s = await setup()
    const r = await add(s, { text: 'HI' })
    expect(r).toMatchObject({ featureId: 'text1', operationIds: ['text1_line'], maxWidth: 0.58 })
    expect(codes(r)).toEqual([])
    expect(s.op('text1_line')).toMatchObject({
      kind: 'line',
      name: 'Text 1 · engrave',
      on: 'stock.top',
      paths: [{ kind: 'named', shapeId: 'text1_glyphs' }],
    })
    expect(feature(s)).toMatchObject({
      kind: 'text',
      name: 'Text 1',
      font: { kind: 'builtin', id: 'hershey-sans' },
      cut: 'engrave',
      align: 'center',
    })
    // H: three strokes, I: one; the cap height exactly, the middle of the 100 × 60 face
    const b = strokes(s)
    expect(b.count).toBe(4)
    expect(b.min[1]).toBeCloseTo(25, 6)
    expect(b.max[1]).toBeCloseTo(35, 6)
    expect((b.min[0]! + b.max[0]!) / 2).toBeCloseTo(50, 6)
  })

  it('a descender typed later does not move the letters', async () => {
    const s = await setup()
    await add(s, { text: 'HI' })
    const before = strokes(s)
    await update(s, { text: 'HIg' })
    const after = strokes(s)
    expect(after.max[1]).toBeCloseTo(before.max[1]!, 6)
    expect(after.min[1]).toBeLessThan(before.min[1]! - 1)
  })

  it('places like a pocket: anchor, rotation and mirror', async () => {
    const s = await setup()
    await add(s, {
      text: 'HL',
      align: 'left',
      center: ['10', '10'],
      anchor: { u: 'min', v: 'min' },
    })
    const b = strokes(s)
    expect(b.min[0]).toBeCloseTo(10, 6)
    expect(b.min[1]).toBeCloseTo(10, 6)
    await update(s, { rotation: '90' })
    const t = strokes(s)
    // turned counter-clockwise: the height now runs along x, the anchor is still the min corner
    expect(t.min[0]).toBeCloseTo(10, 6)
    expect(t.max[0]).toBeCloseTo(20, 6)
    expect(t.max[1]! - t.min[1]!).toBeCloseTo(b.max[0]! - b.min[0]!, 6)
    await update(s, { rotation: '0', mirror: true, text: 'L' })
    // a mirrored L: its foot points left, so its stem is the rightmost stroke
    const g = geometry(s, 'text1_line') as Extract<OperationGeometry, { kind: 'line' }>
    const stem = g.paths
      .flatMap((p) => (p.contour.kind === 'path' ? p.contour.path.elements : []))
      .find((e) => Math.abs(e.a[0] - e.b[0]) < 1e-9)!
    expect(stem.a[0]).toBeGreaterThan(1)
    expect(feature(s)).not.toHaveProperty('rotation')
  })

  it('another anchor alone keeps the letters where they are; with a centre it is their place', async () => {
    const s = await setup()
    await add(s, { text: 'HL', rotation: '30' })
    const before = strokes(s)
    await update(s, { anchor: { u: 'min', v: 'max' } })
    const same = strokes(s)
    for (const k of [0, 1]) expect(same.min[k]).toBeCloseTo(before.min[k]!, 4)
    expect(feature(s)).toMatchObject({ anchor: { u: 'min', v: 'max' } })
    await update(s, { anchor: { u: 'min', v: 'min' }, center: ['10', '12'], rotation: '0' })
    expect(strokes(s).min[0]).toBeCloseTo(10, 6)
    expect(strokes(s).min[1]).toBeCloseTo(12, 6)
  })

  it('engraves a side face and follows its frame', async () => {
    const s = await setup()
    await add(s, { text: 'HI', on: 'stock.side[0]', height: '8' })
    const b = strokes(s)
    // the front face is 100 × 20
    expect((b.min[0]! + b.max[0]!) / 2).toBeCloseTo(50, 6)
    expect((b.min[1]! + b.max[1]!) / 2).toBeCloseTo(10, 6)
    expect(geometry(s, 'text1_line')).toMatchObject({ direction: '-y' })
  })

  it('several lines, spacing and letter spacing, negative too', async () => {
    const s = await setup()
    await add(s, { text: 'HI\r\nHI', height: '10', lineSpacing: '2' })
    expect(record(s).text).toBe('HI\nHI')
    const b = strokes(s)
    expect(b.max[1]! - b.min[1]!).toBeCloseTo(30, 6)
    const width = b.max[0]! - b.min[0]!
    await update(s, { letterSpacing: '-1.5' })
    const t = strokes(s)
    expect(t.max[0]! - t.min[0]!).toBeCloseTo(width - 1.5, 6)
  })

  it('an inch project takes inch defaults', async () => {
    const s = await setup({ units: 'inch' })
    await add(s, { text: 'H' })
    const b = strokes(s)
    expect(b.max[1]! - b.min[1]!).toBeCloseTo(9.525, 6)
    expect(s.op('text1_line')).toMatchObject({ depth: { source: '0.02"' } })
  })

  it('an edit is one undo step, back to the same records', async () => {
    const s = await setup()
    await add(s, { text: 'ONE' })
    const before = JSON.stringify(s.part())
    await update(s, { text: 'TWO LONGER', height: '6' })
    const after = JSON.stringify(s.part())
    await s.undo()
    expect(JSON.stringify(s.part())).toBe(before)
    await s.redo()
    expect(JSON.stringify(s.part())).toBe(after)
    await s.run('design.feature.remove', { partId: s.partId, featureId: 'text1' })
    expect(s.part().shapes ?? []).toEqual([])
    expect(s.part().operations).toEqual([])
  })

  it('refuses what cannot be cut at its field', async () => {
    const s = await setup()
    const rule = async (args: object) =>
      (
        await s.fail(
          'design.text.set',
          { partId: s.partId, text: 'A', ...args },
          ...(('code' in args ? [args.code] : ['model.invariant']) as ['model.invariant']),
        )
      ).issues.map((i) => `${i.path.join('.')} ${i.rule}`)
    expect(await rule({ text: ' \n ' })).toContain('text textEmpty')
    expect(await rule({ height: '0' })).toContain('height positive')
    expect(await rule({ lineSpacing: '0' })).toContain('lineSpacing lineSpacingRange')
    expect(await rule({ cut: 'pocket' })).toContain('cut textPocketFont')
    const missing = await s.fail(
      'design.text.set',
      { partId: s.partId, text: '漢字' },
      'input.malformed',
    )
    expect(missing.issues[0]).toMatchObject({
      path: ['text'],
      rule: 'textNoGlyphs',
      params: { characters: '漢 字' },
    })
    await s.fail('design.text.set', { partId: s.partId, text: 'A'.repeat(501) }, 'input.malformed')
    const long = await s.fail(
      'design.text.set',
      { partId: s.partId, text: 'A', font: 'comic' },
      'input.malformed',
    )
    expect(long.issues[0]).toMatchObject({ path: ['font'], rule: 'unknownFont' })
  })

  it('says which characters the font lacks and leaves them out', async () => {
    const s = await setup()
    const r = await add(s, { text: 'A→B 漢' })
    expect(r.warnings.find((w) => w.code === 'dfm.textMissingGlyphs')).toMatchObject({
      operation: 'text1',
      parameter: 'text',
      params: { characters: '→ 漢', count: 2 },
    })
    const b = strokes(s)
    await update(s, { text: 'AB ' })
    expect(strokes(s).count).toBe(b.count)
  })

  it('warns when the groove fills the letters in, and not at the defaults', async () => {
    const s = await setup()
    const all = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ\nabcdefghijklmnopqrstuvwxyz\n0123456789 .,!?'
    for (const font of ['hershey-sans', 'hershey-sans-bold', 'hershey-serif', 'hershey-script'])
      expect(codes(await add(s, { text: all, font, height: '5' })), font).toEqual([])
    const r = await add(s, { text: 'NAME', height: '1' })
    expect(codes(r)).toEqual(['dfm.textNarrow'])
    expect(codes(await update(s, { height: '5' }, r.featureId))).toEqual([])
  })

  it('is cloned and duplicated', async () => {
    const s = await setup()
    await add(s, { text: 'HI', center: ['20', '20'], height: '5' })
    await s.run('design.duplicate', { partId: s.partId, id: 'text1', offset: [0, 20] })
    expect(strokes(s, 'text2_line').min[1]).toBeCloseTo(strokes(s).min[1]! + 20, 6)
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'text1' },
      rows: [{ kind: 'grid', cols: 2, rows: 1, du: '40', dv: '0' }],
    })
    expect(strokes(s, 'clones1_2_text1_line').min[0]).toBeCloseTo(strokes(s).min[0]! + 40, 6)
  })
})

describe('a text in an outline font', () => {
  it('is pocketed: letters recessed, counters standing, overlaps solid', async () => {
    const s = await setup()
    const r = await add(s, { text: 'HOX', font: { file: FONT }, height: '14' })
    expect(r.operationIds).toEqual(['text1_pocket'])
    expect(s.op('text1_pocket')).toMatchObject({ kind: 'pocket', depth: { source: '1.5 mm' } })
    expect(feature(s)['font']).toMatchObject({ kind: 'asset', name: 'Test Sans Bold' })
    const { region: g, box } = region(s)
    // three letters: the crossing bars of the X are one piece, the O keeps its hole
    expect(g.pieces.map((p) => p.holes.length).sort()).toEqual([0, 0, 1])
    expect(box[3]! - box[1]!).toBeCloseTo(14, 6)
    expect((box[0]! + box[2]!) / 2).toBeCloseTo(50, 6)
    const x = g.pieces.at(-1)!
    expect(regionArea({ pieces: [x] })).toBeGreaterThan(0)
  })

  it('overlapping letters are one region (negative letter spacing)', async () => {
    const s = await setup()
    await add(s, { text: 'HH', font: { file: FONT }, height: '14' })
    const apart = region(s)
    expect(apart.region.pieces).toHaveLength(2)
    await update(s, { letterSpacing: '-6' })
    const joined = region(s)
    expect(joined.region.pieces).toHaveLength(1)
    expect(regionArea(joined.region)).toBeLessThan(regionArea(apart.region))
  })

  it('is traced when engraved, and follows a change of font with its defaults', async () => {
    const s = await setup()
    await add(s, { text: 'O', font: { file: FONT } })
    await update(s, { cut: 'engrave' })
    expect(s.op('text1_line')).toMatchObject({ depth: { source: '0.5 mm' } })
    const g = geometry(s, 'text1_line') as Extract<OperationGeometry, { kind: 'line' }>
    expect(g.paths).toHaveLength(1)
    await update(s, { font: 'hershey-sans' })
    expect(feature(s)).toMatchObject({ cut: 'engrave', font: { id: 'hershey-sans' } })
    // back to the project's own copy, by the id the font list gives
    await s.undo()
    const list = (await s.run('design.text.fonts', {})) as {
      fonts: { id: string; name: string; source: string }[]
    }
    const own = list.fonts.find((f) => f.source === 'project')!
    expect(own).toMatchObject({ name: 'Test Sans Bold' })
    await add(s, { text: 'H', font: own.id })
    expect(feature(s, 'text2')).toMatchObject({ cut: 'pocket', font: { path: own.id } })
    // an installed font is found by its id and copied in: the same file, one asset
    await add(s, { text: 'H', font: 'installed:Test Sans/Bold' })
    expect(feature(s, 'text3')).toMatchObject({ font: { path: own.id } })
    expect([...s.fonts.files.keys()].filter((f) => f.startsWith('/work/'))).toHaveLength(1)
  })

  it('the font list filters by name and is bounded', async () => {
    const s = await setup()
    expect(await s.run('design.text.fonts', { query: 'script' })).toEqual({
      fonts: [{ id: 'hershey-script', name: expect.any(String) as string, source: 'builtin' }],
    })
    expect(await s.run('design.text.fonts', { limit: 2 })).toMatchObject({ more: 3 })
  })

  it('duplicates and recomputes without reading the font again', async () => {
    const s = await setup()
    await add(s, { text: 'HO', font: { file: FONT }, center: ['30', '30'] })
    s.fonts.files.clear()
    await s.run('design.duplicate', { partId: s.partId, id: 'text1', offset: [40, 0] })
    expect(record(s, 'text2').font).toEqual(record(s).font)
    const r = await update(s, { height: '12' })
    expect(codes(r)).toEqual([])
    const { box } = region(s)
    expect(box[3]! - box[1]!).toBeCloseTo(12, 6)
  })

  it('keeps its last letters when its font cannot be read, and says so', async () => {
    const s = await setup()
    await add(s, { text: 'HO', font: { file: FONT } })
    const area = regionArea(region(s).region)
    // the worker keeps the last font it read: another one takes its place
    s.fonts.files.set('/f/other.otf', fixtureFontBytes('Other'))
    const other = await add(s, { text: 'H', font: { file: '/f/other.otf' } })
    await update(s, { text: 'HO' }, other.featureId)
    await s.run('design.feature.remove', { partId: s.partId, featureId: other.featureId })
    s.fonts.files.clear()
    const r = await update(s, { text: 'HOX' })
    expect(codes(r)).toEqual(['dfm.textFont'])
    expect(feature(s)['text']).toBe('HOX')
    expect(record(s).text).toBe('HO')
    expect(regionArea(region(s).region)).toBeCloseTo(area, 6)
    // the text it still has is no finding; another font ends it
    expect(codes(await update(s, { text: 'HO' }))).toEqual([])
    expect(codes(await update(s, { text: 'HOX' }))).toEqual(['dfm.textFont'])
    expect(codes(await update(s, { font: 'hershey-sans' }))).toEqual([])
    expect(record(s).text).toBe('HOX')
  })

  it('a new text needs its text', async () => {
    const s = await setup()
    const e = await s.fail('design.text.set', { partId: s.partId, height: '8' }, 'input.malformed')
    expect(e.issues).toMatchObject([{ path: ['text'], rule: 'required' }])
  })

  it('a file that cannot be opened is said at the font', async () => {
    const s = await setup()
    const e = await s.fail(
      'design.text.set',
      { partId: s.partId, text: 'A', font: { file: '/fonts/gone.ttf' } },
      'input.malformed',
    )
    expect(e.issues).toMatchObject([{ path: ['font'], rule: 'unreadableFile' }])
  })

  it('refuses a font file that is none, by path and by content', async () => {
    const good = fixtureFontBytes()
    const s = await setup({
      files: {
        '/f/zero.ttf': new Uint8Array(0),
        '/f/text.ttf': new TextEncoder().encode('not a font at all, only words'),
        '/f/cut.otf': good.slice(0, good.length >> 1),
        '/f/woff.otf': new TextEncoder().encode('wOFF' + 'x'.repeat(100)),
        '/etc/passwd': good,
      },
    })
    const rule = async (font: unknown) =>
      (
        await s.fail('design.text.set', { partId: s.partId, text: 'H', font }, 'input.malformed')
      ).issues.map((i) => i.rule)
    for (const f of ['zero.ttf', 'text.ttf', 'cut.otf', 'woff.otf'])
      expect(await rule({ file: `/f/${f}` }), f).toEqual(['unreadableFont'])
    expect(await rule({ file: 'fonts/x.ttf' })).toEqual(['absolutePath'])
    expect(await rule({ file: '/etc/passwd' })).toEqual(['fontFile'])
    expect(await rule({ file: FONT, face: 3 })).toEqual(['unreadableFont'])
    expect(await rule({ file: '/f/none.ttf' })).toEqual(['unreadableFile'])
    expect(await rule('installed:/etc/passwd')).toEqual(['unknownFont'])
    expect(await rule(`assets/${'0'.repeat(64)}.ttf`)).toEqual(['unknownFont'])
    expect(s.part().features ?? []).toEqual([])
  })
})

describe('Detach', () => {
  const detach = async (s: DesignSetup) =>
    (await s.run('design.text.detach', { partId: s.partId, featureId: 'text1' })) as {
      operationIds: string[]
      shapeIds: string[]
    }

  it('an outline text becomes one named shape under the same operation, cut the same', async () => {
    const s = await setup()
    await add(s, { text: 'HOX', font: { file: FONT }, rotation: '30', height: '14' })
    const before = region(s)
    const done = await detach(s)
    expect(done).toMatchObject({ operationIds: ['text1_pocket'], shapeIds: ['shape1'] })
    expect(s.part().features).toBeUndefined()
    expect(s.op('text1_pocket')).not.toHaveProperty('featureId')
    expect(s.part().shapes).toMatchObject([{ id: 'shape1', items: { length: 4 } }])
    const after = region(s)
    expect(regionArea(after.region)).toBeCloseTo(regionArea(before.region), 3)
    after.box.forEach((v, i) => expect(v).toBeCloseTo(before.box[i]!, 4))
    // an ordinary pocket and shape from here on; its id is not given to the next text
    await s.run('design.pocket.update', {
      partId: s.partId,
      operationId: 'text1_pocket',
      depth: '2',
    })
    expect(await add(s, { text: 'H' })).toMatchObject({ featureId: 'text2' })
    await s.undo()
    await s.undo()
    await s.undo()
    expect(feature(s)).toMatchObject({ text: 'HOX' })
    expect(region(s)).toEqual(before)
  })

  it('a single-line text becomes a shape per stroke, in as many Lines as they need', async () => {
    const s = await setup()
    await add(s, { text: 'HELLO WORLD\nEEEEEEEEEE', height: '6' })
    const before = strokes(s)
    const done = await detach(s)
    expect(done.operationIds[0]).toBe('text1_line')
    expect(done.operationIds).toHaveLength(2)
    expect(done.shapeIds).toHaveLength(before.count)
    const parts = done.operationIds.map((id) => strokes(s, id))
    expect(parts.reduce((n, p) => n + p.count, 0)).toBe(before.count)
    for (const k of [0, 1]) {
      expect(Math.min(...parts.map((p) => p.min[k]!))).toBeCloseTo(before.min[k]!, 4)
      expect(Math.max(...parts.map((p) => p.max[k]!))).toBeCloseTo(before.max[k]!, 4)
    }
  })

  it('refuses a text that Clones repeats', async () => {
    const s = await setup()
    await add(s, { text: 'HI', center: ['20', '20'], height: '5' })
    await s.run('design.clones.add', {
      partId: s.partId,
      source: { featureId: 'text1' },
      rows: [{ kind: 'grid', cols: 2, rows: 1, du: '40', dv: '0' }],
    })
    await s.fail(
      'design.text.detach',
      { partId: s.partId, featureId: 'text1' },
      'design.featureOwned',
    )
  })
})

describe('split pieces', () => {
  it('a text across the line is cut by both pieces', async () => {
    const s = await setup()
    await add(s, { text: 'HOH', font: { file: FONT }, height: '14' })
    await add(s, { text: 'ABCDEFG', height: '5', center: ['50', '10'] })
    const total = regionArea(region(s).region)
    const r = (await s.run('design.split.set', {
      partId: s.partId,
      split: { lines: [{ axis: 'x', at: '50' }] },
    })) as { pieces: { partId: string }[] }
    const areas = r.pieces.map(({ partId }) => {
      const g = expectOk(partGeometryInput(s.d.doc, partId, region2d)).operations
      expect(g.filter((o) => o.kind === 'line')).toHaveLength(1)
      const p = g.find((o) => o.kind === 'pocket')!
      if (p.kind !== 'pocket' || p.shape.contour.kind !== 'region') throw new Error('no region')
      return regionArea(p.shape.contour.region)
    })
    expect(areas).toHaveLength(2)
    // each piece cuts its half, grown past the line by its tool
    expect(areas[0]! + areas[1]!).toBeGreaterThan(total - 1)
    for (const a of areas) expect(a).toBeLessThan(total * 0.8)
  })
})

describe('500 characters', () => {
  it('an edit of one letter resolves from the letters already built', async () => {
    const s = await setup()
    const text = 'The quick brown fox jumps over the lazy dog 0123456789\n'.repeat(10).slice(0, 499)
    await add(s, { text, height: '2' })
    const started = performance.now()
    await update(s, { text: `${text}x` })
    const ms = performance.now() - started
    // far above what it takes here: CI is slower, and quadratic work would pass it
    expect(ms).toBeLessThan(5_000)
  })
})

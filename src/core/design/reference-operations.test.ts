// @module-tag heavy
// Recognition (v0.6 IM8): design.reference.find { kind: 'operations' } on the STEP fixtures,
// and the tray rebuilt from its suggestions to the model's volume.
// Spec: docs/modes/import.md#recognition-from-a-model-to-operations
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { evaluatePart } from '../geometry/evaluate'
import type { DesignSetup } from './design.fixture'
import { partGeometryInput } from './load'
import { region2d, testKernel } from './reference-compare.testing'
import type { Finding, RecognisedOperation } from './reference-operations'
import { importStep, stepSetup } from './reference-step.testing'
import { recreateOperations } from './reference-suggest'

interface Found {
  operations: RecognisedOperation[]
  findings: Finding[]
  coverage: { removedVolume: number; recognisedVolume: number }
  outside?: { by: object; leftOut: object[] }
}

const find = async (s: DesignSetup, partId: string, referenceId: string) =>
  expectOk(
    await s.d.queryAsync(
      'design.reference.find',
      { partId, referenceId, kind: 'operations' },
      { kind: 'ui', id: 'w' },
    ),
  ).value as Found

const rows = (f: Found) =>
  f.operations.map((o) => [o.kind, o.role, o.face, o.depth ?? 'through'].join(' '))

/** Sends every suggestion the way an agent would (the dialog's helper); each `from` one shape. */
async function apply(s: DesignSetup, partId: string, f: Found) {
  const added = await recreateOperations(
    f.operations,
    new Set(f.operations.keys()),
    partId,
    async (command, args) => {
      const r = (await s.d.dispatch(command, args, { kind: 'ui', id: 'w' })).map((o) => o.value)
      if (command === 'design.shape.import')
        expect((expectOk(r) as { shapeIds: string[] }).shapeIds).toHaveLength(1)
      return r
    },
  )
  expect(expectOk(added)).toBe(f.operations.length)
}

describe('design.reference.find { kind: operations }', () => {
  it('tray: outline, the counterbored holes, the pocket 8 from the top, the recess 3 from the bottom; rebuilt to its volume', async () => {
    const s = await stepSetup()
    const r = await importStep(s, 'tray')
    const f = await find(s, s.partId, r.referenceId)
    expect(rows(f)).toEqual([
      'profile outline stock.top through',
      'hole holes stock.top through',
      'pocket pocket stock.top 8',
      'pocket pocket stock.bottom 3',
    ])
    expect(f.operations[0]!.shape).toMatchObject({
      bounds: [
        [0, 0],
        [100, 60],
      ],
      sharpCount: 0,
    })
    // DF1616: the row says the mouth too
    expect(f.operations[1]!.note).toBe('2 × Ø 6, counterbore Ø 10 × 3 mm')
    expect(f.operations[2]!.shape).toMatchObject({
      bounds: [
        [25, 15],
        [75, 45],
      ],
      sharpCount: 0,
    })
    // R5 and R3 corners, read as their true radii (IM8-1: no longer R/2)
    expect(f.operations[2]!.shape!.minInsideRadius).toBeCloseTo(5, 2)
    expect(f.operations[3]!.shape!.minInsideRadius).toBeCloseTo(3, 2)
    expect(f.findings).toEqual([])
    expect(f.coverage.recognisedVolume).toBe(f.coverage.removedVolume)

    await apply(s, s.partId, f)
    const kernel = await testKernel()
    const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
    const ev = expectOk(kernel.withSolids((x) => evaluatePart(input, x, undefined, region2d)))
    // the model's volume within the chord band of the fitted arcs (and the tabs)
    expect(ev.volume).toBeGreaterThan(103_863.5 - 60)
    expect(ev.volume).toBeLessThan(103_863.5 + 400)
  })

  it('tray inside a thicker stock: facings on both faces, the pockets from their floors (DF188); rebuilt to its volume', async () => {
    // 24 mm stock, the 20 mm tray 2 mm below its top: 2 mm facings on top and bottom, the pocket
    // 8 and the recess 3 deep from the faced surfaces (as a drawing of the part gives them)
    const s = await stepSetup({
      stock: {
        name: 'Thick block',
        shape: 'block',
        length: '100',
        width: '60',
        thickness: '24',
        material: { name: 'Oak', class: 'hardwood' },
      },
    })
    const r = await importStep(s, 'tray')
    await s.run('design.reference.update', {
      partId: s.partId,
      referenceId: r.referenceId,
      position: { z: '-22 mm' },
    })
    const f = await find(s, s.partId, r.referenceId)
    expect(rows(f)).toEqual([
      'facing facing stock.top 2',
      'facing facing stock.bottom 2',
      'profile outline stock.top through',
      'hole holes stock.top through',
      'pocket pocket stock.top 8',
      'pocket pocket stock.bottom 3',
    ])
    expect(f.operations[4]).toMatchObject({
      onRow: 0,
      suggest: { args: { on: '$op:0.floor', depth: '8' } },
      note: "From the facing's floor (row 1); 10 mm below the stock face",
    })
    expect(f.operations[5]).toMatchObject({
      onRow: 1,
      suggest: { args: { on: '$op:1.floor', depth: '3' } },
      note: "From the facing's floor (row 2); 5 mm below the stock face",
    })

    await apply(s, s.partId, f)
    const ops = s.d.doc.parts[s.partId]!.operations
    // the pockets and the counterbored holes on the facing floors
    expect(Object.fromEntries(ops.map((o) => [o.id, o.on]))).toMatchObject({
      facing2: 'stock.bottom',
      hole1_counterbore: 'facing1.floor',
      clones1_2_hole1_counterbore: 'facing1.floor',
      pocket1: 'facing1.floor',
      pocket2: 'facing2.floor',
    })
    const kernel = await testKernel()
    const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
    const ev = expectOk(kernel.withSolids((x) => evaluatePart(input, x, undefined, region2d)))
    // the same tray as above (its volume), the faced material gone
    expect(ev.volume).toBeGreaterThan(103_863.5 - 60)
    expect(ev.volume).toBeLessThan(103_863.5 + 400)
    expect(f.operations[3]!.suggest.args['on']).toBe('$op:0.floor')
  })

  it('DF1610: a stock the model does not fit is said, with the operations it loses', async () => {
    const stock = (length: string, thickness: string) => ({
      stock: {
        name: 'Board',
        shape: 'block' as const,
        length,
        width: '60',
        thickness,
        material: { name: 'Oak', class: 'hardwood' as const },
      },
    })
    const thin = await stepSetup(stock('100', '12'))
    const r = await importStep(thin, 'tray')
    const f = await find(thin, thin.partId, r.referenceId)
    expect(f.outside).toMatchObject({
      by: { x: 0, y: 0, z: 8 },
      leftOut: [{ role: 'pocket', face: 'stock.bottom', depth: 3 }],
    })
    // the model's own waste, not what is left of it in this stock
    expect(f.coverage.removedVolume).toBeGreaterThan(f.coverage.recognisedVolume * 1.05)

    const short = await stepSetup(stock('90', '20'))
    const q = await importStep(short, 'tray')
    expect((await find(short, short.partId, q.referenceId)).outside).toEqual({
      by: { x: 10, y: 0, z: 0 },
      leftOut: [],
    })

    const whole = await stepSetup()
    const w = await importStep(whole, 'tray')
    expect((await find(whole, whole.partId, w.referenceId)).outside).toBeUndefined()
  })

  it('tray in an inch project: every length is written in mm (DF1382); rebuilt to its volume', async () => {
    const mm = { length: '100 mm', width: '60 mm', thickness: '20 mm' }
    const material = { name: 'Oak', class: 'hardwood' }
    const s = await stepSetup({
      units: 'inch',
      stock: { name: 'Block', shape: 'block', ...mm, material },
    })
    const r = await importStep(s, 'tray')
    const f = await find(s, s.partId, r.referenceId)
    expect(f.operations[2]!.suggest).toMatchObject({
      args: { depth: '8 mm' },
      from: { depth: expect.stringMatching(/ mm$/) as string },
    })
    await apply(s, s.partId, f)
    const kernel = await testKernel()
    const input = expectOk(partGeometryInput(s.d.doc, s.partId, region2d))
    const ev = expectOk(kernel.withSolids((x) => evaluatePart(input, x, undefined, region2d)))
    expect(ev.volume).toBeGreaterThan(103_863.5 - 60)
    expect(ev.volume).toBeLessThan(103_863.5 + 400)
  })

  it('ring: outline and opening, the round-over a finding', async () => {
    const s = await stepSetup({
      stock: {
        name: 'Ring block',
        shape: 'block',
        length: '100',
        width: '70',
        thickness: '15',
        material: { name: 'Oak', class: 'hardwood' },
      },
    })
    const r = await importStep(s, 'ring')
    const f = await find(s, s.partId, r.referenceId)
    expect(rows(f)).toEqual([
      'profile outline stock.top through',
      'profile opening stock.top through',
    ])
    expect(f.findings).toHaveLength(1)
    expect(f.findings[0]).toMatchObject({ kind: 'roundOver', depth: 0 })
    expect(f.findings[0]!.note).toMatch(/R ≈ 1\.[45]\d* mm/)
  })

  it('ring with a finger notch: the round-over and the notch, located and sized (IM8-2)', async () => {
    // the ring with a tapered ball (60°, tip R1) groove along its front wall, 3 deep, x −10..10:
    // the example's layer 3, whose notch the round-over on the same side used to hide
    const s = await stepSetup({
      stock: {
        name: 'Ring block',
        shape: 'block',
        length: '100',
        width: '70',
        thickness: '15',
        material: { name: 'Oak', class: 'hardwood' },
      },
    })
    const r = await importStep(s, 'notch')
    const f = await find(s, s.partId, r.referenceId)
    expect(rows(f)).toEqual([
      'profile outline stock.top through',
      'profile opening stock.top through',
    ])
    expect(f.findings.map((x) => x.kind)).toEqual(['notch', 'roundOver'])
    expect(f.findings[1]!.note).toMatch(/R ≈ 1\.[45]\d* mm/)
    const n = f.findings[0]!
    expect(n).toMatchObject({ face: 'stock.top', depth: 0 })
    // the stock is the ring's 80 × 60 centred in 100 × 70: the front wall at v = 5, x −10..10 at
    // u 40..60, widened at the top by the cone (r 2.31 at the face)
    const [[u0, v0], [u1, v1]] = n.bounds
    expect(u0).toBeGreaterThan(36)
    expect(u0).toBeLessThan(39)
    expect(u1).toBeGreaterThan(61)
    expect(u1).toBeLessThan(64)
    expect(v0).toBeGreaterThanOrEqual(5)
    expect(v0).toBeLessThan(6)
    expect(v1).toBeGreaterThan(7)
    expect(v1).toBeLessThan(8)
    expect(Number(/([\d.]+) mm deep/.exec(n.note)![1])).toBeCloseTo(3, 0)
    expect(n.note).toMatch(/as a Line along its centre line/)
  })

  it('bevelled plate laid flat: outline and the bevel as a slope (DIR8)', async () => {
    const s = await stepSetup()
    const r = await importStep(s, 'bevel', { asParts: true, orientation: 'layFlat' })
    const partId = r.partIds![0]!
    const f = await find(s, partId, r.referenceId)
    expect(rows(f)).toEqual(['profile outline stock.top through', 'pocket slope stock.top 0'])
    // 20° off the vertical wall
    expect(f.operations[1]!.suggest.plane!.angle).toBe('70°')
    expect(f.findings).toEqual([])
  })

  it('two bodies as parts: each its outline only, with a facing for a thinner body', async () => {
    const s = await stepSetup()
    const r = await importStep(s, 'two-bodies', { asParts: true })
    for (const [k, partId] of r.partIds!.entries()) {
      const f = await find(s, partId, r.referenceIds![k]!)
      expect(rows(f)).toEqual(['profile outline stock.top through'])
      expect(f.findings).toEqual([])
      if (k === 1) expect(f.operations[0]!.shape!.circle?.diameter).toBeCloseTo(20, 1)
    }
    // into the 20 mm test block the 10 mm box leaves a bottom facing (a fresh one: the empty
    // block became Body 1's part above, DF223)
    const t = await stepSetup()
    const into = await importStep(t, 'two-bodies', { bodies: ['Body 1'] })
    const f = await find(t, t.partId, into.referenceId)
    expect(rows(f)).toEqual(['facing facing stock.bottom 10', 'profile outline stock.top through'])
  })
})

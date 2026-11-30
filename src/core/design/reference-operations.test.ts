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

interface Found {
  operations: RecognisedOperation[]
  findings: Finding[]
  coverage: { removedVolume: number; recognisedVolume: number }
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

/** Sends each suggestion the way an agent would, the placeholders filled in. */
async function apply(s: DesignSetup, partId: string, f: Found) {
  const ids: string[] = []
  for (const o of f.operations) {
    let shapeId: string | undefined
    let center: number[] | undefined
    if (o.suggest.from !== undefined) {
      const made = (await s.run('design.shape.import', { partId, from: o.suggest.from })) as {
        shapeIds: string[]
        section: { shapes: { placeAt: { center: number[] } }[] }
      }
      expect(made.shapeIds).toHaveLength(1)
      shapeId = made.shapeIds[0]
      center = made.section.shapes[0]!.placeAt.center
    }
    const fill = (v: unknown): unknown =>
      v === '$from'
        ? shapeId
        : v === '$placeAt'
          ? center!.map(String)
          : typeof v === 'string' && v.startsWith('$op:')
            ? ids[Number(v.slice(4))]
            : Array.isArray(v)
              ? v.map(fill)
              : typeof v === 'object' && v !== null
                ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))
                : v
    const r = (await s.run(o.suggest.command, { partId, ...(fill(o.suggest.args) as object) })) as {
      operationId?: string
      featureId?: string
    }
    ids.push(r.operationId ?? r.featureId ?? '')
    for (const a of o.suggest.also ?? []) await s.run(o.suggest.command, { partId, ...a })
    if (o.suggest.clones !== undefined)
      await s.run('design.clones.add', {
        partId,
        source:
          r.featureId === undefined
            ? { operationIds: [r.operationId] }
            : { featureId: r.featureId },
        ...o.suggest.clones,
      })
  }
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

  it('bevelled plate laid flat: outline, the bevel a non-vertical wall', async () => {
    const s = await stepSetup()
    const r = await importStep(s, 'bevel', { asParts: true, orientation: 'layFlat' })
    const partId = r.partIds![0]!
    const f = await find(s, partId, r.referenceId)
    expect(rows(f)).toEqual(['profile outline stock.top through'])
    expect(f.findings.map((x) => x.kind)).toEqual(['nonVerticalWall'])
    expect(f.findings[0]!.note).toMatch(/sloped 20°/)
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
    // into the 20 mm test block the 10 mm box leaves a bottom facing
    const into = await importStep(s, 'two-bodies', { bodies: ['Body 1'] })
    const f = await find(s, s.partId, into.referenceId)
    expect(rows(f)).toEqual(['facing facing stock.bottom 10', 'profile outline stock.top through'])
  })
})

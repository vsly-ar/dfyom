// design.reference.import of STEP files (v0.6 IM6): the converter in-process, a reference per
// body with its STL asset and the STEP kept, the reference tools reading it, undo, errors.
// Spec: docs/modes/import.md#conversion
import { describe, expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { stepPath } from '../import/step/step.testing'
import type { ReferenceDTO } from './reference.dto'
import { importStep, stepSetup } from './reference-step.testing'

const ref = (s: { d: { doc: { references: Record<string, unknown> } } }, id: string) =>
  s.d.doc.references[id] as ReferenceDTO

describe('design.reference.import of a STEP', () => {
  it('imports the tray: one reference in mm with its STL and the STEP kept, fitted, no guess', async () => {
    const s = await stepSetup()
    const r = await importStep(s, 'tray')
    expect(r.sourceUnit).toBe('mm')
    expect(r.fileUnit).toBe('mm')
    expect(r.bodies).toEqual([
      {
        name: expect.any(String),
        triangles: expect.any(Number),
        size: [100, 60, 20],
        min: [-50, -30, 0],
        flatSize: [100, 60, 20],
        flatBase: [100, 60, 20],
        referenceId: r.referenceId,
      },
    ])
    expect(r.warnings.map((w) => w.code)).toEqual([])
    const x = ref(s, r.referenceId)
    expect(x.name).toBe('tray')
    expect(x.asset.path).toMatch(/^assets\/[0-9a-f]{64}\.stl$/)
    expect(x.step).toMatchObject({ path: expect.stringMatching(/\.step$/), index: 0 })
    expect(s.work.has(`/work/${x.asset.path}`)).toBe(true)
    expect(s.work.has(`/work/${x.step!.path}`)).toBe(true)
    // the reference tools read the body's STL: the tray's levels from the top
    const levels = expectOk(
      await s.d.queryAsync(
        'design.reference.find',
        { partId: s.partId, kind: 'levels' },
        { kind: 'ui', id: 'w' },
      ),
    ).value as { levels: { depth: number; facing: string }[] }
    expect(levels.levels.map((l) => [l.depth, l.facing])).toEqual([
      [0, 'face'],
      [3, 'face'],
      [8, 'face'],
      [17, 'opposite'],
      [20, 'opposite'],
    ])
  })

  it('imports every body of a two-body file, or the ones named; one undo step', async () => {
    const s = await stepSetup()
    const before = s.d.doc
    const r = await importStep(s, 'two-bodies')
    expect(r.referenceIds).toHaveLength(2)
    expect(r.referenceIds!.map((id) => ref(s, id).name)).toEqual([
      'two-bodies – Body 1',
      'two-bodies – Body 2',
    ])
    expect(r.referenceIds!.map((id) => ref(s, id).step?.body)).toEqual(['Body 1', 'Body 2'])
    await s.undo()
    expect(s.d.doc.references).toEqual(before.references)
    const one = await importStep(s, 'two-bodies', { bodies: ['Body 2'] })
    expect(one.referenceIds).toHaveLength(1)
    expect(one.bodies!.map((b) => b.referenceId !== undefined)).toEqual([false, true])
    expect(
      ref(s, one.referenceId).asset.bounds.max.x - ref(s, one.referenceId).asset.bounds.min.x,
    ).toBeCloseTo(20, 3)
  })

  it('preview lists the bodies and writes nothing (IM9: the model dialog)', async () => {
    const s = await stepSetup()
    const before = s.d.doc
    const r = await importStep(s, 'two-bodies', { preview: true })
    expect(r.referenceId).toBeUndefined()
    expect(r.bodies!.map((b) => [b.name, b.referenceId])).toEqual([
      ['Body 1', undefined],
      ['Body 2', undefined],
    ])
    expect(r.bodies![1]!.size[0]).toBeCloseTo(20, 3)
    expect(s.d.doc).toBe(before)
    // UX audit 3 H1: the default margin of a stock sized to the model (no flat end mill: 10 mm)
    expect((r as { margin?: number }).margin).toBe(10)
  })

  it("sizeStock: the part's stock holds the bodies + margin, each on the bottom (UX audit 3 H1)", async () => {
    const s = await stepSetup()
    const r = await importStep(s, 'tray', { sizeStock: true, fit: { margin: '5' } })
    const doc = s.d.doc
    const v = doc.snapshots[doc.parts[s.partId]!.stock]!.values as unknown as Record<
      string,
      { source: string }
    >
    expect(['length', 'width', 'thickness'].map((k) => v[k]!.source)).toEqual([
      '110 mm',
      '70 mm',
      '20 mm',
    ])
    expect(r.partIds).toBeUndefined()
    expect((r as { stock?: unknown }).stock).toEqual({ length: 110, width: 70, thickness: 20 })
    const p = (r as unknown as { placed: { min: { x: number; z: number } } }).placed
    expect([p.min.x, p.min.z]).toEqual([5, -20])
    expect(r.warnings).toEqual([])
    const both = await s.fail(
      'design.reference.import',
      { partId: s.partId, path: stepPath('tray'), sizeStock: true, asParts: true },
      'input.malformed',
    )
    expect(both.issues[0]?.rule).toBe('notWithAsParts')
  })

  it('refuses an unknown body, bodies for an STL, and a non-STEP file named .step', async () => {
    const s = await stepSetup({
      extra: { '/models/fake.step': new TextEncoder().encode('solid x') },
    })
    const e = await s.fail(
      'design.reference.import',
      { partId: s.partId, path: stepPath('two-bodies'), bodies: ['Lid'] },
      'input.malformed',
    )
    expect(e.issues[0]).toMatchObject({ path: ['bodies', 0], rule: 'unknownBody' })
    const stl = await s.fail(
      'design.reference.import',
      { partId: s.partId, path: '/models/x.stl', bodies: ['A'] },
      'input.malformed',
    )
    expect(stl.issues[0]?.rule).toBe('stepOnly')
    const bad = await s.fail(
      'design.reference.import',
      { partId: s.partId, path: '/models/fake.step' },
      'input.malformed',
    )
    expect(bad.issues[0]?.rule).toBe('stepFormat')
    expect(s.d.doc.references).toEqual({})
  })
})

import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { openRecord, readKnown, strictly, unknownIn } from './known'
import { laterDocuments, sampleOf } from './known.testing'
import { expectErrCode, expectOk } from './testing/result'

const Length = z.object({ v: z.number(), unit: z.enum(['mm', 'inch']) })
const Cut = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hole'), d: Length, note: z.string().optional() }),
  z.object({
    kind: z.literal('slot'),
    depth: z.union([Length, z.object({ from: Length, to: Length }), z.literal('through')]),
  }),
])
const Doc = z.object({
  name: z.string().max(5),
  cuts: z.array(Cut),
  byId: z.record(z.string().regex(/^[a-z]+$/), Length).optional(),
  at: z.tuple([Length, Length]).readonly().optional(),
  extra: openRecord(z.looseObject({ id: z.string() })).optional(),
})
const mm = { v: 1, unit: 'mm' }
const doc = {
  name: 'a',
  cuts: [
    { kind: 'hole', d: mm },
    { kind: 'slot', depth: { from: mm, to: mm } },
  ],
  byId: { a: mm },
  at: [mm, mm],
  extra: { id: 'x', anything: 1 },
}
const issuesOf = (raw: unknown) =>
  expectErrCode(readKnown(Doc, raw, 't'), 'persist.newer').issues.map(
    (i) => `${i.path.join('.')} ${i.rule}`,
  )
const withCut = (cut: object) => ({ ...doc, cuts: [cut] })

describe('readKnown', () => {
  it('reads what it knows as the schema does, open records with all they hold', () => {
    expect(expectOk(readKnown(Doc, doc, 't'))).toEqual(doc)
    expect(expectOk(readKnown(Doc, doc, 't'))).toEqual(Doc.parse(doc))
    expect(unknownIn(Doc, doc)).toEqual([])
  })

  it('refuses unknown content anywhere, naming the place', () => {
    const later = laterDocuments(Doc)
    expect(later.length).toBeGreaterThan(8)
    for (const { at, raw } of later) {
      const r = readKnown(Doc, raw, 't')
      expect(r.isErr() ? r.unwrapErr().code : 'read', at).toBe('persist.newer')
    }
    expect(issuesOf({ ...doc, later: 1 })).toEqual(['later unknownField'])
    expect(issuesOf(withCut({ kind: 'vcarve' }))).toEqual(['cuts.0.kind unknownValue'])
    expect(issuesOf(withCut({ kind: 'hole', d: { v: 1, unit: 'cm' } }))).toEqual([
      'cuts.0.d.unit unknownValue',
    ])
  })

  it('a union without a kind: unknown inside one form, or a form of its own', () => {
    expect(issuesOf(withCut({ kind: 'slot', depth: { from: mm, to: { ...mm, tol: 1 } } }))).toEqual(
      ['cuts.0.depth.to.tol unknownField'],
    )
    expect(issuesOf(withCut({ kind: 'slot', depth: { until: 'stock.bottom' } }))).toEqual([
      'cuts.0.depth.until unknownField',
    ])
    expect(issuesOf(withCut({ kind: 'slot', depth: 'half' }))).toEqual([
      'cuts.0.depth unknownValue',
    ])
    // the form meant is plain, though something else in it is damaged
    expect(
      issuesOf(
        withCut({ kind: 'slot', depth: { from: { v: 'x', unit: 'mm' }, to: { ...mm, tol: 1 } } }),
      ),
    ).toEqual(['cuts.0.depth.to.tol unknownField'])
    // half a form is damage, not news
    expectErrCode(
      readKnown(Doc, withCut({ kind: 'slot', depth: { from: mm } }), 't'),
      'input.malformed',
    )
  })

  it('malformed data stays malformed; with unknown content beside it the file is newer', () => {
    for (const bad of [
      { ...doc, name: 1 },
      { ...doc, name: 'too long' },
      { ...doc, byId: { A: mm } },
      withCut({ kind: 'hole' }),
      withCut({ d: mm }),
      withCut({ kind: 'hole', d: { v: 1, unit: 5 } }),
      withCut({ kind: 'hole', d: { v: 1 } }),
      [],
      null,
    ])
      expectErrCode(readKnown(Doc, bad, 't'), 'input.malformed')
    expect(issuesOf({ ...doc, name: 1, later: 1 })).toEqual(['later unknownField'])
  })

  it('a schema it cannot follow is a bug, not a gap', () => {
    expect(() => strictly(z.object({ a: z.unknown() }))).toThrow('z.unknown')
    expect(() => strictly(z.object({ a: z.number().catch(1) }))).toThrow('z.catch')
    expect(sampleOf(Doc)).toEqual({ name: 'a', cuts: [{ kind: 'hole', d: mm }] })
  })
})

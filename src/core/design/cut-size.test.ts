// Spec: docs/modes/fits.md#cut-size: which tolerance is written in the field (FRQ1), the middle of
// its limits, and the cut shape of inline and named shapes.
import { describe, expect, it } from 'vitest'
import { None, Some } from '../../shared/result'
import { expectOk } from '../../shared/testing/result'
import { quantityFromSource } from '../expression/quantity'
import { Quantity } from '../quantity/quantity'
import { Rational } from '../quantity/rational'
import { cutShapeOf, cutValue, limitsMiddle, writtenLimits, writtenTolerance } from './cut-size'
import type { Shape } from './operation'

const ctx = { kind: 'length', defaultUnit: 'mm' } as const
const q = (source: string) => expectOk(Quantity.parse(source, ctx))
const mm = (n: number) => expectOk(Rational.create(BigInt(Math.round(n * 1000)), 1000n))
const resolver = { resolve: (name: string) => (name === 'D' ? Some(q('10 +0.2/+0.1')) : None) }
const expr = (source: string) => expectOk(quantityFromSource(source, ctx, resolver))

describe('the written tolerance (FRQ1)', () => {
  it('reads a literal’s and an expression’s trailing tolerance, not a propagated one', () => {
    expect(writtenTolerance(q('22 +0.02/+0.01'))).toBeDefined()
    expect(writtenTolerance(q('22'))).toBeUndefined()
    const propagated = expr('D + 1')
    expect(propagated.tolerance.isSome()).toBe(true)
    expect(writtenTolerance(propagated)).toBeUndefined()
    expect(limitsMiddle(propagated).toNumber()).toBe(0)
    expect(writtenTolerance(expr('(D + 1) +0.05/0'))).toBeDefined()
  })

  it('cuts at the middle of the limits plus the adjustment, exactly', () => {
    const d = q('22 +0.02/+0.01')
    expect(cutValue(d, Rational.ZERO).toString()).toBe(mm(22.015).toString())
    expect(cutValue(d, mm(-0.03)).toString()).toBe(mm(21.985).toString())
    expect(writtenLimits(d)!.map((r) => r.toNumber())).toEqual([22.01, 22.02])
    expect(limitsMiddle(q('22 ±0.05')).toNumber()).toBe(0)
    expect(cutValue(q('1" +0.002"/0'), Rational.ZERO).toNumber()).toBeCloseTo(25.4254, 9)
  })
})

describe('cutShapeOf', () => {
  const circle = (d: string): Shape => ({
    kind: 'circle',
    center: [q('0'), q('0')],
    anchor: { u: 'centre', v: 'centre' },
    diameter: q(d),
  })
  it('is undefined when nothing moves', () => {
    expect(expectOk(cutShapeOf(circle('22 ±0.1'), undefined, Rational.ZERO))).toBeUndefined()
  })
  it('refuses a cut size at or below zero', () => {
    expect(cutShapeOf(circle('0.4'), undefined, mm(-0.5)).isErr()).toBe(true)
  })
  it('keeps a round rectangle round and clamps a corner to its cut sides', () => {
    const rect: Shape = {
      kind: 'rectangle',
      center: [q('0'), q('0')],
      anchor: { u: 'min', v: 'min' },
      length: q('20'),
      width: q('10'),
      cornerRadius: q('5'),
      round: true,
      rotation: None,
    }
    const cut = expectOk(cutShapeOf(rect, undefined, mm(-0.2)))!.shape
    if (cut.kind !== 'rectangle') throw new Error('rectangle expected')
    expect(cut.width.canonical).toBeCloseTo(9.8, 9)
    expect(cut.cornerRadius.canonical).toBeCloseTo(4.9, 9)
  })
})

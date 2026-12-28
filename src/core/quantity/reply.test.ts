// Values a read returned, as args. Spec: docs/architecture/llm-api.md#values-sent-back
import { describe, expect, it } from 'vitest'
import { expectErrCode, expectOk } from '../../shared/testing/result'
import { z } from 'zod'
import { parseArgs } from '../commands/args'
import type { ParseContext } from './parse'
import { Quantity } from './quantity'
import {
  decimalText,
  encodeReply,
  isQuantityArg,
  isReply,
  plainArgs,
  QuantityArg,
  replyText,
} from './reply'

const mm: ParseContext = { kind: 'length', defaultUnit: 'mm' }
const inch: ParseContext = { kind: 'length', defaultUnit: 'in' }
/** An arg through its schema, as the command line gives it to a handler. */
const arg = (v: unknown): string => QuantityArg.parse(v)
const read = (v: unknown, c: ParseContext) => expectOk(Quantity.parse(arg(v), c))

describe('a returned quantity as an arg', () => {
  it('a number is the text of its digits, where bare numbers are in the unit of the replies', () => {
    expect(read(5, mm).toDTO()).toEqual(read('5', mm).toDTO())
    expect(read(-0.25, mm).canonical).toBe(-0.25)
    expect(read(1e-7, mm).source).toBe('0.0000001')
    expect(read(90, { kind: 'angle', defaultUnit: 'deg' }).canonical).toBe(90)
    for (const c of [inch, { kind: 'feedRate', defaultUnit: 'in/min' } as const])
      expect(expectErrCode(Quantity.parse(arg(5), c), 'quantity.unit').issues[0]?.rule).toBe(
        'numberUnit',
      )
  })

  it('a source with its value: bare numbers in the unit that gives the value', () => {
    expect(read({ source: '1/4"', value: 6.35 }, inch).source).toBe('1/4"')
    expect(read({ source: '0.25', value: 6.35 }, mm).defaultUnit).toBe('in')
    expect(read({ source: '6', value: 6 }, inch).defaultUnit).toBe('mm')
    const t = read({ source: '6 ±0.1', value: 6, tolerance: { upper: 0.1, lower: -0.1 } }, mm)
    expect(t.toDTO()).toEqual(read('6 ±0.1', mm).toDTO())
  })

  it('a source with another value or tolerance is refused, never one of the two chosen', () => {
    for (const v of [
      { source: '6 mm', value: 7 },
      { source: '6 mm', value: 6, tolerance: { upper: 0.1, lower: -0.1 } },
      { source: '6 ±0.1', value: 6 },
      { ...read('6 mm', mm).toDTO(), exact: { num: '7', den: '1' } },
    ])
      expect(expectErrCode(Quantity.parse(arg(v), mm), 'quantity.syntax').issues[0]?.rule).toBe(
        'sourceValue',
      )
  })

  it('a text the app rounded counts as its value, and the value is kept', () => {
    const q = expectOk(
      Quantity.fromDTO({
        kind: 'length',
        source: '0.16548"',
        defaultUnit: 'in',
        exact: { num: '2627', den: '625' },
      }),
    )
    expect(read(q.toDTO(), inch).toDTO()).toEqual(q.toDTO())
    expect(read({ source: q.source, value: 4.2032 }, inch).toDTO()).toEqual(q.toDTO())
    expectErrCode(Quantity.parse(arg({ source: q.source, value: 4.21 }), inch), 'quantity.syntax')
  })

  it('a stored quantity of another kind is refused', () => {
    const angle = read('30', { kind: 'angle', defaultUnit: 'deg' }).toDTO()
    expectErrCode(Quantity.parse(arg(angle), mm), 'quantity.unit')
  })

  it('no mark is left in the log, in a text field or in a stored quantity', () => {
    const args = { a: [arg(5), 'x'], b: { c: arg({ source: '1/4"', value: 6.35 }) }, d: 3 }
    expect(plainArgs(args)).toEqual({ a: ['5', 'x'], b: { c: '1/4"' }, d: 3 })
    expect(replyText(arg(40))).toBe('40')
    expect(read(5, mm).source).toBe('5')
  })

  it('a text from outside that starts with the mark is no returned value', () => {
    const forged = [
      encodeReply(5),
      encodeReply({ source: '6 mm', value: 6 }),
      '\u0002{"source":1}',
      '\u0002{bad',
      '\u0002',
    ]
    for (const text of forged) {
      // well-formed only the schema's own, parsed a second time; `parseArgs` lets none in
      expect(QuantityArg.safeParse(text).success, text).toBe(isReply(text))
      expectErrCode(parseArgs(z.object({ d: QuantityArg }), { d: text }, 'x'), 'input.malformed')
      expectErrCode(
        parseArgs(z.object({ name: z.string() }), { name: text }, 'x'),
        'input.malformed',
      )
      expect(QuantityArg.safeParse({ source: text, value: 5 }).success, text).toBe(false)
      const dto = { ...read('5', mm).toDTO(), source: text }
      expect(QuantityArg.safeParse(dto).success, text).toBe(false)
    }
    // past the schema too: malformed text is an ordinary text, never an exception
    for (const text of forged.slice(2)) {
      expect(isReply(text)).toBe(false)
      expect(plainArgs({ name: text })).toEqual({ name: text })
      expect(replyText(text)).toBe(text)
      expectErrCode(Quantity.parse(text, mm), 'quantity.syntax')
    }
  })

  it('knows its schema, also described; a number without an exponent', () => {
    expect(isQuantityArg(QuantityArg.describe('Depth'))).toBe(true)
    expect([1e21, -1.5e-9, 1.25e22, 12.5].map(decimalText)).toEqual([
      '1000000000000000000000',
      '-0.0000000015',
      '12500000000000000000000',
      '12.5',
    ])
  })
})

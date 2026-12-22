import { describe, expect, expectTypeOf, it } from 'vitest'
import { z } from 'zod'
import { exactSchema, type MissingKeys } from './exact-schema'
import { parseWith } from './parse'
import { expectErrCode, expectOk } from './testing/result'

interface Op {
  readonly id: string
  readonly side?: { readonly alone?: true; readonly at: readonly [number, number] }
  readonly levels?: readonly (
    { readonly kind: 'a'; readonly u?: number } | { readonly kind: 'b' }
  )[]
  readonly edge?: never
}

describe('exactSchema (DF1083)', () => {
  it('names every key of the type the schema has none for, at any depth', () => {
    const lacking = z.strictObject({
      id: z.string(),
      side: z.strictObject({ at: z.tuple([z.number(), z.number()]).readonly() }).exactOptional(),
      levels: z
        .array(
          z.discriminatedUnion('kind', [
            z.strictObject({ kind: z.literal('a') }),
            z.strictObject({ kind: z.literal('b') }),
          ]),
        )
        .readonly()
        .exactOptional(),
    })
    expectTypeOf<MissingKeys<Op, z.output<typeof lacking>>>().toEqualTypeOf<
      '.side.alone' | '.levels[].u'
    >()
    // @ts-expect-error: SE-d's `alone` would be dropped at the worker boundary (DF1080)
    exactSchema<Op>()(lacking)
    // named as never crossing, the path is allowed
    exactSchema<Op, '.side.alone' | '.levels[].u'>()(lacking)
  })

  it('a strict schema refuses a key its type does not know: input.malformed', () => {
    const OpSchema = exactSchema<Op>()(
      z.strictObject({
        id: z.string(),
        side: z
          .strictObject({
            alone: z.literal(true).exactOptional(),
            at: z.tuple([z.number(), z.number()]).readonly(),
          })
          .exactOptional(),
        levels: z
          .array(
            z.discriminatedUnion('kind', [
              z.strictObject({ kind: z.literal('a'), u: z.number().exactOptional() }),
              z.strictObject({ kind: z.literal('b') }),
            ]),
          )
          .readonly()
          .exactOptional(),
      }),
    )
    const op = { id: 'p', side: { alone: true, at: [1, 2] }, levels: [{ kind: 'a', u: 0.5 }] }
    expect(expectOk(parseWith(OpSchema, op, 't'))).toEqual(op)
    const e = expectErrCode(
      parseWith(OpSchema, { ...op, side: { ...op.side, fromEdge: true } }, 't'),
      'input.malformed',
    )
    expect(e.issues.map((i) => [i.path.join('.'), i.rule])).toEqual([['side', 'unrecognized_keys']])
    expect(e.message).toContain('fromEdge')
  })
})

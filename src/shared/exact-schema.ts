// A Zod schema checked at compile time to parse every key of its type (hardening DF1083).
// Doc: docs/conventions/error-handling/helpers.md#parsing-untrusted-data-zod
import type { z } from 'zod'

type Leaf = string | number | boolean | bigint | symbol | null | undefined

/** The keys of any member of the union `S`. */
type KeysOf<S> = S extends unknown ? keyof S : never
/** `S[K]` over the members of the union `S` that have `K`. */
type At<S, K> = S extends unknown ? (K extends keyof S ? S[K] : never) : never
/** The members of the union `S` that `T` (one member of the type) is assignable to; all if none. */
type Match<T, S> = [S extends unknown ? (T extends S ? S : never) : never] extends [infer M]
  ? [M] extends [never]
    ? S
    : M
  : S
type ElementOf<S> = S extends readonly (infer E)[] ? E : never

/**
 * The paths (`.operation.plane.above`, `.levels[].u`) of the keys of `T` that the schema output
 * `S` has no key for: a value that crosses a worker boundary loses them at the parse. Keys typed
 * `never` (`edge?: never`) are not data and do not count.
 */
export type MissingKeys<T, S, P extends string = ''> = T extends Leaf
  ? never
  : T extends readonly (infer E)[]
    ? [ElementOf<NonNullable<S>>] extends [never]
      ? P
      : MissingKeys<E, ElementOf<NonNullable<S>>, `${P}[]`>
    : T extends object
      ? {
          [K in keyof T & string]-?: [NonNullable<T[K]>] extends [never]
            ? never
            : K extends KeysOf<Match<T, NonNullable<S>>>
              ? MissingKeys<
                  NonNullable<T[K]>,
                  NonNullable<At<Match<T, NonNullable<S>>, K>>,
                  `${P}.${K}`
                >
              : `${P}.${K}`
        }[keyof T & string]
      : never

type Checked<T, S extends z.ZodType, Absent extends string> = [
  Exclude<MissingKeys<T, z.output<S>>, Absent>,
] extends [never]
  ? S
  : { readonly 'the schema has no key for': Exclude<MissingKeys<T, z.output<S>>, Absent> }

/**
 * `schema` typed as `z.ZodType<T>`, refused at compile time unless it has a key for every key of
 * `T` at any depth (`MissingKeys`): a field added to the type but not to its schema fails the
 * typecheck instead of being dropped at the worker boundary (DF710, DF971, DF1080). `Absent`
 * names the paths that never cross (set inside the worker only, e.g. `.operation.centres`); their
 * type documents why. Use strict objects (`z.strictObject`) inside, so a key the type does not know
 * fails the parse (`input.malformed`, rule `unrecognized_keys`) rather than vanish.
 *
 * Nested schemas typed `z.ZodType<X>` are taken as covering `X`: check them with this as well.
 */
export const exactSchema =
  <T, Absent extends string = never>() =>
  <S extends z.ZodType<T>>(schema: Checked<T, S, Absent> & S): z.ZodType<T> =>
    schema

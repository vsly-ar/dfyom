// Test-only: what each cell of the concept table must be, and the test that asks it. The same table
// stands in the doc; concepts.test.ts compares the two.
// Doc: docs/architecture/concept-table.md#the-table
import { expect, it } from 'vitest'
import { cell, CONCEPTS } from './concepts.fixture'
import { FEATURES } from './features.fixture'

/** Why a cell is refused: its letter in the doc, and what the app's message or rule holds. */
export const REASONS = {
  a: 'clonesSourceKind',
  b: 'planeOperation',
  c: 'planeChamferEdge',
  d: 'tilted',
  e: 'tiled',
  f: 'lies across a split',
  g: 'faces a region',
} as const
export type Reason = keyof typeof REASONS

/** Every cell that is not `correct`, by feature and concept. */
export const REFUSED: Readonly<Record<string, Readonly<Record<string, Reason>>>> = {
  facing: { clone: 'a', mirror: 'a' },
  'facing of an area': { clone: 'a', mirror: 'a', plane: 'b', split: 'g' },
  'outside profile': { plane: 'b' },
  chamfer: { plane: 'c' },
  mark: { tile: 'e', plane: 'd', split: 'f' },
  'surface finish': { split: 'f' },
  joint: { plane: 'b' },
  'edge break': { plane: 'c' },
}

export const cellIt = (feature: string, concept: string) =>
  it(`${feature} × ${concept}`, async () => {
    const got = await cell(feature, concept)
    const reason = REFUSED[feature]?.[concept]
    const said = `${got.why ?? ''}${got.details ?? ''}`
    expect(got.state, said).toBe(reason === undefined ? 'correct' : 'refused')
    if (reason !== undefined) expect(said).toContain(REASONS[reason])
  })

/** The tests of whole columns. */
export function columns(...concepts: string[]) {
  for (const concept of concepts) {
    if (CONCEPTS[concept] === undefined) throw new Error(`no concept ${concept}`)
    for (const feature of Object.keys(FEATURES)) cellIt(feature, concept)
  }
}

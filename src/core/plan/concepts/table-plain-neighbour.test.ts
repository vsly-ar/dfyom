// @module-tag heavy
// The concept table, whole columns: every feature is exported and its program replayed (0.2 to 1 s a
// cell). The plain column carries the others, so its heights are tied to numbers read by hand.
// Doc: docs/architecture/concept-table.md
import { describe, expect, it } from 'vitest'
import { DEPTH_OF_CUT, reference } from './concepts.fixture'
import { CELL, FEATURES } from './features.fixture'
import { columns } from './table.fixture'

describe('the plain example has the heights of its numbers', () => {
  for (const [name, f] of Object.entries(FEATURES))
    if (f.probes.length > 0)
      it(name, async () => {
        const ref = await reference(name)
        for (const [x, y, z] of f.probes)
          expect(
            Math.abs(Math.max(-CELL.thickness, ref.at(x, y)) - z),
            `at ${x}, ${y}`,
          ).toBeLessThan(DEPTH_OF_CUT)
      })
})

columns('plain', 'neighbour')

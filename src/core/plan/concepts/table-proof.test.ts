// @module-tag heavy
// The concept table's check itself: a program that is wrong on purpose must fail it, in each way a
// cell can be wrong. Doc: docs/architecture/concept-table.md#proof
import { expect, it } from 'vitest'
import { shifted, smallerTool, type Wrong } from '../overcut.fixture'
import { cell, type Spoilt } from './concepts.fixture'

const lastPassLeftOut: Wrong = {
  toolpath: (t) => ({ ...t, passes: t.passes.slice(0, -1) }),
}
/** Only what cuts, or the clearance above the stock would change too. */
const shallower = (by: number): Wrong => ({
  toolpath: (t) => ({
    ...t,
    passes: t.passes.map((p) => ({
      ...p,
      moves: p.moves.map((m) =>
        m.kind === 'drill' || m.to[2] >= 0
          ? m
          : { ...m, to: [m.to[0], m.to[1], m.to[2] + by] as const },
      ),
    })),
  }),
})
const drawnAside = (line: string) =>
  line.replace(
    /^(G[01] .*?X)(-?[\d.]+)/,
    (_, head: string, x: string) => `${head}${Number(x) + 0.5}`,
  )

const PROOFS: readonly (readonly [string, string, string, Spoilt])[] = [
  ['walls 0.25 mm too far out', 'pocket', 'clone', { generators: smallerTool(0.5) }],
  ['0.3 mm to the side', 'drilling', 'mirror', { generators: shifted([0.3, 0, 0]) }],
  ['0.3 mm to the side', 'engraving', 'split', { generators: shifted([0, 0.3, 0]) }],
  ['0.1 mm too deep', 'facing', 'frame', { generators: shifted([0, 0, -0.1]) }],
  ['0.1 mm too shallow', 'inside profile', 'neighbour', { generators: shallower(0.1) }],
  ['0.1 mm too deep', 'pocket', 'plane', { generators: shifted([0, 0, -0.1]) }],
  ['0.3 mm to the side', 'pocket', 'second side', { generators: shifted([0.3, 0, 0]) }],
  ['0.3 mm to the side', 'line', 'tile', { generators: shifted([0.3, 0, 0]) }],
  ['the last pass left out', 'text', 'frame', { generators: lastPassLeftOut }],
  ['lines drawn 0.5 mm aside', 'mark', 'clone', { laserLine: drawnAside }],
]

for (const [how, feature, concept, spoilt] of PROOFS)
  it(`${feature} × ${concept}, ${how}, is off`, async () => {
    const got = await cell(feature, concept, spoilt)
    expect(got.state, `${got.why ?? ''}${got.details ?? ''}`).toBe('off')
  })

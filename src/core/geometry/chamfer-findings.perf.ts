/**
 * The chamfer findings' DFM budget (E3, docs/modes/engraved-patterns.md): the enclosure's outline
 * and cavity rim at 1.5 mm with a 0.2 mm tip in under 400 ms (S7: the edge's offsets take a few
 * ms each; the pass must stay well inside a design change). A wall-clock budget, so outside
 * `npm run check` (hardening DF625; the findings themselves: chamfer-findings.test.ts):
 * `npm run perf`.
 */
import { expect, it } from 'vitest'
import { expectOk } from '../../shared/testing/result'
import { ENCLOSURE_SECTIONS_SVG } from '../design/enclosure-sections.testing'
import { importSvg } from '../import/svg/import'
import { placeLoops } from '../toolpath/testing/region-coverage'
import { chamferIncomplete, chamferMeets } from './chamfer-findings'
import type { LoopChamferGeometry } from './model'
import type { Loop, Region } from './2d/model'
import { numberRegion } from './2d/place'
import { nodeRegion2d } from './2d/testing/node-wasm'
import { regionPocket } from './testing/shape-regions'

const port = nodeRegion2d()
const regionOf = (outer: Loop): Region => numberRegion({ pieces: [{ outer, holes: [] }] })

const chamfer = (
  edgeOf: string,
  shape: LoopChamferGeometry['edge']['shape'],
  side: 'inside' | 'outside',
): LoopChamferGeometry => ({
  kind: 'chamfer',
  id: 'chamfer1',
  onZ: 0,
  edgeOf,
  edge: { shape, side, ...(side === 'inside' ? { depth: 8 } : {}) },
  width: 1.5,
  angle: 90,
})

it('cavity rim and outline at 1.5 mm with a 0.2 mm tip: within the DFM budget', () => {
  const proc = (
    globalThis as unknown as {
      process: { getBuiltinModule(id: 'node:fs'): { readFileSync(p: URL, e: 'utf8'): string } }
    }
  ).process
  const svg = proc.getBuiltinModule('node:fs').readFileSync(ENCLOSURE_SECTIONS_SVG, 'utf8')
  const shapes = expectOk(importSvg(svg)).shapes
  const loopOf = (name: string): Loop => {
    const item = shapes.find((x) => x.name === name)!.items[0]!
    if (item.kind !== 'loop') throw new Error('perf: a loop')
    return item.loop
  }
  const placed = placeLoops([loopOf('outline'), loopOf('cavity')], 12).loops
  const pocket = regionPocket('pocket1', regionOf(placed[1]!), 8)
  if (pocket.kind !== 'pocket') throw new Error('perf: a pocket')
  const outline = chamfer(
    'profile1',
    { center: [0, 0], contour: { kind: 'region', region: regionOf(placed[0]!) } },
    'outside',
  )
  const cavity = chamfer('pocket1', pocket.shape, 'inside')
  const t0 = performance.now()
  for (const c of [outline, cavity]) {
    expect(chamferMeets(c, port)).toBeUndefined()
    expect(chamferIncomplete(c, port, 0.2)).toBeUndefined()
  }
  expect(performance.now() - t0).toBeLessThan(400)
})

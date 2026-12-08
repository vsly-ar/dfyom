// Hardening DF350 (UX audit 2026-12-08 2 #2): a pattern's cells and an engraved pattern's grooves
// that cut into another feature on the face are a finding; Add's modest defaults keep clear of a
// pocket in a corner. Doc: docs/modes/patterns.md#dfm, docs/modes/engraved-patterns.md#dfm
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../geometry/2d/testing/node-wasm'
import { designSetup } from './design.fixture'
import { engravingAddArgs, patternAddArgs } from './pattern/add-defaults'

const region2d = nodeRegion2d()

type Out = { warnings: { code: string; params: Record<string, unknown>; operation: string }[] }

async function withPocket(center: [string, string], size: [string, string] = ['30', '20']) {
  const s = await designSetup({ services: { region2d } })
  await s.run('design.pocket.add', {
    partId: s.partId,
    shape: { kind: 'rectangle', center, length: size[0], width: size[1] },
    depth: '5',
  })
  return s
}

describe('cells and grooves cutting into another feature (DF350)', () => {
  it('flags a whole-face pattern over a pocket, naming it', async () => {
    const s = await withPocket(['50', '30'])
    const out = (await s.run('design.pattern.add', { partId: s.partId })) as Out
    const w = out.warnings.find((x) => x.code === 'dfm.patternCutsInto')
    expect(w).toBeDefined()
    expect(w!.params['into']).toEqual(['pocket1'])
    expect(w!.params['count']).toBeGreaterThan(0)
  })

  it('does not flag a pattern clear of the pocket', async () => {
    // the pocket in a corner, the pattern on the face's middle half (Add's defaults)
    const s = await withPocket(['8', '7'], ['10', '8'])
    const out = (await s.run('design.pattern.add', {
      partId: s.partId,
      ...patternAddArgs([100, 60], 'mm'),
    })) as Out
    expect(out.warnings.map((x) => x.code)).not.toContain('dfm.patternCutsInto')
  })

  it('flags an engraved pattern whose grooves cross a pocket, not one kept clear', async () => {
    const s = await withPocket(['50', '30'])
    const out = (await s.run('design.engraving.add', { partId: s.partId })) as Out
    const w = out.warnings.find((x) => x.code === 'dfm.engravingCutsInto')
    expect(w?.params['into']).toEqual(['pocket1'])

    const clear = await withPocket(['8', '7'], ['10', '8'])
    const kept = (await clear.run('design.engraving.add', {
      partId: clear.partId,
      ...engravingAddArgs([100, 60], 'mm'),
    })) as Out
    expect(kept.warnings.map((x) => x.code)).not.toContain('dfm.engravingCutsInto')
  })

  it('gives Add → Engraved pattern a quarter of the shorter side as its margin', () => {
    expect(engravingAddArgs([100, 60], 'mm')).toEqual({ margin: '15 mm' })
    expect(engravingAddArgs([12, 8], 'mm')).toEqual({ margin: '3 mm' })
    expect(engravingAddArgs([101.6, 63.5], 'inch')).toEqual({ margin: '5/8"' })
  })
})

// Hardening DF309: Add → Pattern's margin and gap keep a new pattern to the face's middle half
// and at most PATTERN_ADD_CELLS cells, checked against the real layout (design.pattern.add).
// Doc: docs/modes/patterns.md#add-defaults-df309
import { describe, expect, it } from 'vitest'
import { nodeRegion2d } from '../../geometry/2d/testing/node-wasm'
import { designSetup, testStock } from '../design.fixture'
import { PATTERN_ADD_CELLS, patternAddArgs } from './add-defaults'

const region2d = nodeRegion2d()

const stock = (length: string, width: string) => ({ ...testStock(), length, width })

describe('patternAddArgs (DF309)', () => {
  it('keeps the default gap on a small face and the middle half of it, four cells across', () => {
    // 100 long: the middle 50; 60 wide: half is 30, so 38 (four Ø 8 cells, gap 2)
    expect(patternAddArgs([100, 60], 'mm')).toEqual({
      margin: ['25 mm', '11 mm'],
      spacing: { gap: '2 mm' },
    })
    // a 40 × 40 face: the face less the default margin (four cells do not fit)
    expect(patternAddArgs([40, 40], 'mm').margin).toEqual(['5 mm', '5 mm'])
    // never less than the default margin
    expect(patternAddArgs([16, 12], 'mm').margin).toEqual(['5 mm', '5 mm'])
  })

  it('writes inches in sixteenths', () => {
    expect(patternAddArgs([101.6, 63.5], 'inch')).toEqual({
      margin: ['1"', '1/2"'],
      spacing: { gap: '1/16"' },
    })
  })

  it('leaves a small face more than one cell (real layout)', async () => {
    const s = await designSetup({ services: { region2d }, stock: stock('40', '40') })
    const out = (await s.run('design.pattern.add', {
      partId: s.partId,
      ...patternAddArgs([40, 40], 'mm'),
    })) as { cells: number }
    expect(out.cells).toBeGreaterThanOrEqual(4)
  })

  it('caps the cells on a large face by a larger gap (real layout)', async () => {
    const s = await designSetup({ services: { region2d }, stock: stock('400', '300') })
    const args = patternAddArgs([400, 300], 'mm')
    expect(args.spacing.gap).not.toBe('2 mm')
    const out = (await s.run('design.pattern.add', { partId: s.partId, ...args })) as {
      cells: number
      warnings: { code: string }[]
    }
    expect(out.cells).toBeGreaterThan(20)
    expect(out.cells).toBeLessThanOrEqual(PATTERN_ADD_CELLS)
    expect(out.warnings.map((w) => w.code)).not.toContain('dfm.patternHeavy')
  })

  it('gives the test block a modest pattern (real layout)', async () => {
    const s = await designSetup({ services: { region2d } })
    const out = (await s.run('design.pattern.add', {
      partId: s.partId,
      ...patternAddArgs([100, 60], 'mm'),
    })) as { cells: number; warnings: unknown[] }
    expect(out.cells).toBeGreaterThan(5)
    expect(out.cells).toBeLessThanOrEqual(15)
    expect(out.warnings).toEqual([])
  })
})

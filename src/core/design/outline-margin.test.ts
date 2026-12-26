// One default margin (alpha UXD-10): docs/plans/proposal-stock-and-part.md#default-margin
import { describe, expect, it } from 'vitest'
import { designSetup } from './design.fixture'
import {
  OUTLINE_FRAME_MM,
  OUTLINE_SLOT_MAX_MM,
  outlineMargin,
  outlineMarginSource,
} from './outline-margin'

describe('the default margin', () => {
  it('leaves the outline slot and a frame of 2 mm or more, in whole steps', () => {
    expect([outlineMargin('mm'), outlineMarginSource('mm')]).toEqual([9, '9 mm'])
    expect([outlineMargin('inch'), outlineMarginSource('inch')]).toEqual([8.89, '0.35"'])
    for (const units of ['mm', 'inch'] as const) {
      expect(outlineMargin(units)).toBeGreaterThanOrEqual(OUTLINE_SLOT_MAX_MM + OUTLINE_FRAME_MM)
      for (const d of [8, 10, 12.7])
        expect(outlineMargin(units, d)).toBeGreaterThanOrEqual(d + OUTLINE_FRAME_MM)
    }
  })

  it('an outline on a new part leaves a frame that its tabs hold on to', async () => {
    for (const [margin, held] of [
      [outlineMargin('mm'), true],
      [5, false],
    ] as const) {
      const s = await designSetup()
      const size = [100 - 2 * margin, 60 - 2 * margin]
      await s.run('design.part.update', {
        partId: s.partId,
        frame: { size: size.map(String) },
      })
      const r = (await s.run('design.profile.add', {
        partId: s.partId,
        shape: {
          kind: 'rectangle',
          center: size.map((v) => String(v / 2)),
          length: String(size[0]),
          width: String(size[1]),
          cornerRadius: '0',
        },
        side: 'outside',
      })) as { warnings: { code: string }[] }
      const loose = r.warnings.some((w) => w.code === 'dfm.slotLeavesStock')
      expect(loose, `${margin} mm`).toBe(!held)
    }
  })
})

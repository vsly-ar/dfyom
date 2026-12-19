// @module-tag heavy
// Stock and part PF4: Run's setup change with the zero on the part frame's corner says both the
// part corner and its offset from the stock corner (the header's words), and the setup picture
// draws the frame on the stock's top. Without a frame neither shows. axe.
// Doc: docs/plans/proposal-stock-and-part.md#implementation-pf4
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { planSetup } from '../../../../core/plan/plan.fixture'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { runMessages } from '../../messages/run'
import { setupInstructions, setupPlacement } from './plan-info'
import { SetupPicture } from './SetupChangeDialog'
import { setupChangeWords } from './setup-change'

const m = runMessages.setupChange

async function plan(frame: boolean) {
  const s = await planSetup()
  if (frame)
    await s.run('design.part.update', {
      partId: s.partId,
      frame: { size: ['60', '40'], at: ['10', '8'] },
    })
  const planId = await s.create({ machineLibraryItemId: s.machineId })
  return { s, planId, setupId: s.plan(planId).setups[0]!.id }
}

describe('Run: the Part corner zero (PF4)', () => {
  it('the zero to set names the part corner and the stock corner; the picture draws the frame', async () => {
    const { s, planId, setupId } = await plan(true)
    await s.run('plan.setup.update', {
      planId,
      setupId,
      zero: { part: s.partId, corner: 'backRight' },
    })
    const dto = s.plan(planId)
    const placed = setupPlacement(dto, setupId, 'mm')!
    expect(placed.partRect).toEqual([10, 8, 70, 48])
    expect(placed.zero).toEqual([70, 48])
    const header = setupInstructions(dto, setupId, 'mm')!.header
    expect(header.zeroPart).toEqual({ part: dto.design.part.name, corner: 'back right' })
    const words = setupChangeWords(header, dto.setups[0], 'mm')
    expect(m.zeroFact(words.zero)).toBe(
      `X0 Y0 on the back-right corner of ${dto.design.part.name}: X 70.000 mm, Y 48.000 mm from the front-left corner of the top face (front left on the machine) · Z0 on the top face`,
    )
    const card = m.cards(1, 'top', words.zero)[1]!
    expect(card.bold).toBe(`Set the work zero on the back-right corner of ${dto.design.part.name}`)
    expect(card.rest).toContain('touch off the front-left corner of the top face')
    renderUi(
      <SetupPicture
        orientation={placed.orientation}
        zero={placed.zero}
        zeroText={m.pictureZero(words.zero)}
        partRect={placed.partRect}
      />,
    )
    const svg = screen.getByRole('img')
    expect(svg.querySelector('[data-part-frame]')).not.toBeNull()
    expect(svg.getAttribute('aria-label')).toContain(
      `the back-right corner of ${dto.design.part.name}`,
    )
    await expectNoAxeViolations()
  }, 60_000)

  it('without a frame: no frame drawn, the zero words as before', async () => {
    const { planId, setupId, s } = await plan(false)
    const dto = s.plan(planId)
    const placed = setupPlacement(dto, setupId, 'mm')!
    expect(placed.partRect).toBeUndefined()
    const header = setupInstructions(dto, setupId, 'mm')!.header
    expect(header.zeroPart).toBeUndefined()
    expect(m.zeroFact(setupChangeWords(header, dto.setups[0], 'mm').zero)).toBe(
      'X0 Y0 at the front-left corner of the top face (front left on the machine) · Z0 on the top face',
    )
    renderUi(<SetupPicture orientation={placed.orientation} zero={placed.zero} />)
    expect(screen.getByRole('img').querySelector('[data-part-frame]')).toBeNull()
  }, 60_000)
})

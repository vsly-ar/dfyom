// @module-tag heavy
// Stock and part PF4: Run's setup change with the zero on the part frame's corner says both the
// part corner and its offset from the stock corner (the header's words), and the setup picture
// draws the frame on the stock's top. Without a frame neither shows. DF936: a plan of several parts
// draws each planned part's frame, named, and the parts it leaves out, dashed. axe.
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
      `X0 Y0 on the back-right corner of ${dto.design.part.name}: X 70.000 mm, Y 48.000 mm from the corner front left on the machine (the front-left corner of the top face) · Z0 on the top face`,
    )
    const card = m.cards(1, 'top', words.zero)[1]!
    expect(card.bold).toBe(`Set the work zero on the back-right corner of ${dto.design.part.name}`)
    expect(card.rest).toContain(
      'touch off the corner front left on the machine (the front-left corner of the top face)',
    )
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
      'X0 Y0 front left on the machine (the front-left corner of the top face) · Z0 on the top face',
    )
    renderUi(<SetupPicture orientation={placed.orientation} zero={placed.zero} />)
    expect(screen.getByRole('img').querySelector('[data-part-frame]')).toBeNull()
  }, 60_000)

  it('DF936: a plan of several parts draws each planned frame, named, and the part left out, dashed', async () => {
    const s = await planSetup()
    await s.run('design.part.update', {
      partId: s.partId,
      name: 'Bracket',
      frame: { size: ['40', '40'], at: ['5', '10'] },
    })
    const added = async (name: string, at: string) => {
      const { partId } = (await s.run('design.part.add', {
        name,
        onStockOf: s.partId,
        frame: { size: ['20', '20'], at: [at, '10'] },
      })) as { partId: string }
      await s.run('design.facing.add', { partId, depth: '0.5' })
      return partId
    }
    const lid = await added('Lid', '50')
    const tag = await added('Tag', '75')
    await s.run('project.apply', {})
    const planId = await s.create({ machineLibraryItemId: s.machineId, parts: [s.partId, lid] })
    const dto = s.plan(planId)
    const placed = setupPlacement(dto, dto.setups[0]!.id, 'mm')!
    // the merged part has no frame of its own: each part's instead
    expect(placed.partRect).toBeUndefined()
    expect(placed.partRects).toEqual([
      { id: s.partId, name: 'Bracket', rect: [5, 10, 45, 50] },
      { id: lid, name: 'Lid', rect: [50, 10, 70, 30] },
      { id: tag, name: 'Tag', rect: [75, 10, 95, 30], left: true },
    ])
    renderUi(
      <SetupPicture
        orientation={placed.orientation}
        zero={placed.zero}
        partRects={placed.partRects}
      />,
    )
    const svg = screen.getByRole('img')
    const planned = [...svg.querySelectorAll('[data-part-frame]')]
    expect(planned.map((g) => g.getAttribute('data-part-frame'))).toEqual([s.partId, lid])
    expect(planned.map((g) => g.querySelector('text')?.textContent)).toEqual(['Bracket', 'Lid'])
    const left = svg.querySelector(`[data-neighbour="${tag}"]`)!
    expect(left.querySelector('title')?.textContent).toBe('Tag')
    expect(left.querySelector('text')).toBeNull()
    await expectNoAxeViolations()
  }, 60_000)
})

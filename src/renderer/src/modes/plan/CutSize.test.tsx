// FR1: the walls pass's Cut size line (docs/modes/fits.md#ui): the cut size and limits of an
// inline circle, a rectangle's two sizes, a named shape's per-wall move, and Measured… adding
// wanted − measured to the adjustment already there; axe on the line.
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { OperationDTO } from '../../../../core/design/part.dto'
import { Quantity } from '../../../../core/quantity/quantity'
import type { QuantityDTO } from '../../../../core/quantity/quantity.dto'
import { expectOk } from '../../../../shared/testing/result'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { CutSizeLine, measuredAdjustment } from './CutSize'

const q = (source: string): QuantityDTO =>
  expectOk(Quantity.parse(source, { kind: 'length', defaultUnit: 'mm' })).toDTO()

const pocket = (shape: object): OperationDTO =>
  ({ id: 'p1', kind: 'pocket', name: 'Seat', shape }) as unknown as OperationDTO

function renderLine(design: OperationDTO, adjustment?: string) {
  const onSet = vi.fn()
  const t = renderUi(
    <CutSizeLine
      design={design}
      adjustment={adjustment === undefined ? undefined : q(adjustment)}
      units="mm"
      readOnly={false}
      onSet={onSet}
      onCancelGesture={() => Promise.resolve(true)}
    />,
  )
  return { ...t, onSet }
}

describe('CutSizeLine (FR1)', () => {
  it('shows the cut size of a toleranced circle with its limits, adjusted', async () => {
    const { container } = renderLine(
      pocket({ kind: 'circle', center: [q('0'), q('0')], diameter: q('22 +0.02/+0.01') }),
      '+0.055',
    )
    expect(screen.getByTestId('cut-size').textContent).toContain('Ø 22.07')
    expect(screen.getByTestId('cut-size').textContent).toContain('limits 22.01 – 22.02')
    await expectNoAxeViolations(container)
  })

  it('shows a rectangle’s length and width, each by itself', () => {
    renderLine(
      pocket({
        kind: 'rectangle',
        center: [q('0'), q('0')],
        length: q('40 +0.1/+0.06'),
        width: q('20'),
        cornerRadius: q('3'),
      }),
    )
    const text = screen.getByTestId('cut-size').textContent
    expect(text).toContain('L 40.08')
    expect(text).toContain('W 20')
  })

  it('shows a helical bore’s diameter (FR2)', () => {
    renderLine(
      {
        id: 'd1',
        kind: 'drilling',
        name: 'Bore',
        center: [q('0'), q('0')],
        diameter: q('10 +0.02/+0.01'),
      } as unknown as OperationDTO,
      '-0.03',
    )
    const text = screen.getByTestId('cut-size').textContent
    expect(text).toContain('Ø 9.985')
    expect(text).toContain('limits 10.01 – 10.02')
  })

  it('shows a named shape’s move per wall', () => {
    renderLine(pocket({ kind: 'named', shapeId: 's1', center: [q('0'), q('0')] }), '0.1')
    expect(screen.getByTestId('cut-size').textContent).toContain('Each wall +0.05')
  })

  it('Measured… adds wanted − measured to the adjustment there', async () => {
    const { user, onSet } = renderLine(
      pocket({ kind: 'circle', center: [q('0'), q('0')], diameter: q('22 +0.02/+0.01') }),
      '0.01',
    )
    await user.click(screen.getByRole('button', { name: 'Measured…' }))
    const measured = screen.getByRole('combobox', { name: 'Measured' })
    await user.type(measured, '21.96{Enter}')
    // wanted defaults to the middle of the limits, 22.015
    expect((screen.getByRole('combobox', { name: 'Wanted' }) as HTMLInputElement).value).toContain(
      '22.015',
    )
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    expect(onSet).toHaveBeenCalledWith('0.065 mm')
  })

  it('measuredAdjustment: the sign follows the caliper', () => {
    expect(measuredAdjustment(0, 22.015, 21.96)).toBeCloseTo(0.055, 9)
    expect(measuredAdjustment(0.055, 22.015, 22.03)).toBeCloseTo(0.04, 9)
  })
})

// The active (i)'s drawing parts render with their text alternatives (hardening DF228 RL5,
// docs/conventions/info-tips.md#accessibility).
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { Anim } from './Anim'
import { Chart } from './Chart'
import { Compare } from './Compare'
import { Diagram, DimArrow, DimChain, Label } from './Diagram'

describe('ui/explain parts', () => {
  it('Diagram is one image named by its label, with dimensions and labels inside', async () => {
    renderUi(
      <Diagram box={{ x: 0, y: 0, width: 100, height: 60 }} label="Plate 10 mm on the stock">
        <DimArrow from={[10, 50]} to={[10, 10]} label="10 mm" />
        <DimChain
          at={80}
          stops={[50, 30, 10]}
          spans={[{ label: '20 mm' }, { label: '20 mm' }]}
          side="right"
        />
        <Label at={[50, 30]}>Stock</Label>
      </Diagram>,
    )
    expect(screen.getByRole('img', { name: 'Plate 10 mm on the stock' })).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('Chart says its marks in its name', async () => {
    renderUi(
      <Chart
        label="Feed override"
        x={{ min: 10, max: 200, unit: '%' }}
        marks={[
          { kind: 'band', from: 10, to: 150, label: 'Allowed' },
          { kind: 'marker', at: 100, label: 'Now' },
        ]}
      />,
    )
    expect(
      screen.getByRole('img', { name: 'Feed override. Allowed 10–150 %; Now: 100 %' }),
    ).toBeInTheDocument()
    await expectNoAxeViolations()
  })

  it('Compare is a radio group', async () => {
    const onPick = vi.fn()
    const { user } = renderUi(
      <Compare
        label="Direction"
        value="climb"
        options={[
          { value: 'climb', label: 'Climb', picture: null },
          { value: 'conventional', label: 'Conventional', picture: null },
        ]}
        onPick={onPick}
      />,
    )
    expect(screen.getByRole('radio', { name: 'Climb' })).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('radio', { name: 'Conventional' }))
    expect(onPick).toHaveBeenCalledWith('conventional')
    await expectNoAxeViolations()
  })

  it('Anim is an image with a play/pause button', async () => {
    const { user } = renderUi(
      <Anim label="Homing cycle" seconds={1}>
        {(t) => <svg data-t={t} />}
      </Anim>,
    )
    expect(screen.getByRole('img', { name: 'Homing cycle' })).toBeInTheDocument()
    const pause = screen.getByRole('button', { name: 'Pause animation' })
    await user.click(pause)
    expect(screen.getByRole('button', { name: 'Play animation' })).toBeInTheDocument()
    await expectNoAxeViolations()
  })
})

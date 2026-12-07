// Picking the placement from the bed's holes in the setup inspector (hardening DF198 BH3), on the
// bed-hole-pattern doc's worked example (BQ1 open: a fixture, not the user's bed): the pick panel
// in its three modes with the live preview, Apply (one update, the pick remembered) and Cancel;
// the one-hole steppers; the match readout; `placementBed` and `matchText`; axe on each.
// Spec: docs/modes/bed-hole-pattern.md#3-pick-the-placement-from-the-holes, #tests
import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { exampleBedValues, len, machineValues } from '../../../../core/library/library.fixture'
import { Machine } from '../../../../core/library/machine'
import type { SetupDTO } from '../../../../core/plan/plan.dto'
import { None, Some } from '../../../../shared/result'
import { expectOk } from '../../../../shared/testing/result'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { untipped } from '../../test/help-coverage'
import { bedMarks, placementBed, placementMatch } from './bed-pick'
import { matchText, Placement } from './Placement'

const travel = { x: len('300'), y: len('200'), z: len('80') }
const machine = Some(
  expectOk(Machine.fromDTO({ ...machineValues(), travel, bed: exampleBedValues() })),
)
const bed = placementBed(machine)!
// the DF198 board turned 90°: 288 × 200 on the setup frame
const board = [288, 200] as const

const setup = (extra: object = {}): SetupDTO =>
  ({
    id: 'setup-1',
    name: 'Top',
    workOffset: 'G54',
    operations: [],
    ...extra,
  }) as unknown as SetupDTO

function renderPlacement(extra: object = {}, props: object = {}) {
  const onUpdate = vi.fn()
  const onPreview = vi.fn()
  const onRemember = vi.fn()
  const t = renderUi(
    <Placement
      setup={setup(extra)}
      units="mm"
      readOnly={false}
      hasMachine
      reach={{}}
      stock={board}
      run={undefined}
      bed={bed}
      onPreview={onPreview}
      onRemember={onRemember}
      onUpdate={onUpdate}
      {...props}
    />,
  )
  return { ...t, onUpdate, onPreview, onRemember }
}

const panel = () => screen.getByRole('group', { name: 'Pick from bed holes' })

async function choose(user: ReturnType<typeof renderUi>['user'], name: string, option: string) {
  await user.click(within(panel()).getByRole('combobox', { name }))
  await user.click(screen.getByRole('option', { name: option }))
}

describe('placementBed', () => {
  it('the worked example: 150 holes, 15 columns, 10 rows, 20 mm pitch, stand-off 5', () => {
    expect(bed.holes).toHaveLength(150)
    expect([bed.columns.length, bed.rows.length]).toEqual([15, 10])
    expect(bed.pitch).toEqual({ x: 20, y: 20 })
    expect(bed.standOff).toBe(5)
    expect([bed.holeDiameter, bed.thread]).toEqual([6.5, 'M6'])
    expect(placementBed(None)).toBeUndefined()
    const plain = Some(expectOk(Machine.fromDTO({ ...machineValues(), travel })))
    expect(placementBed(plain)).toBeUndefined()
  })

  it('matchText: the remembered stock point, an edge, off the holes', () => {
    const hole = placementMatch(bed, { x: 22.8, y: 17 }, board, { point: [14, 13] })
    expect(matchText(hole, 5, 'mm')).toBe('stock hole (14, 13) over B2')
    const edges = placementMatch(bed, { x: 21.8, y: 13 }, board, { standOff: 3 })
    expect(matchText(edges, 5, 'mm')).toBe(
      'left edge against column A · front edge 3 mm from row 1',
    )
    expect(matchText(placementMatch(bed, { x: 22.8 }, board, undefined), 5, 'mm')).toBe(
      'Off the holes',
    )
  })
})

describe('bedMarks (the matched holes in the Plan view)', () => {
  it('the bed hole under the remembered stock point, and under the stock its holes', () => {
    expect(
      bedMarks(bed, { x: 22.8, y: 17 }, board, { point: [14, 13] }).map((h) => h.label),
    ).toEqual(['B2'])
    const both = placementBed(machine, [
      { name: 'Bolt hole 1', at: [14, 13] },
      { name: 'Bolt hole 2', at: [274, 13] },
    ])!
    expect(bedMarks(both, { x: 22.8, y: 17 }, board, undefined).map((h) => h.label)).toEqual([
      'B2',
      'O2',
    ])
  })

  it('an edge match: the column and row holes along the stock; none off the holes or on one axis', () => {
    const marks = bedMarks(bed, { x: 21.8, y: 15 }, board, undefined).map((h) => h.label)
    // column A within Y 15…215 (rows 2–10), row 1 within X 21.8…309.8 (columns B–O)
    expect(marks).toContain('A2')
    expect(marks).toContain('O1')
    expect(marks).not.toContain('A1')
    expect(marks).toHaveLength(9 + 14)
    expect(bedMarks(bed, { x: 22.8, y: 17 }, board, undefined)).toEqual([])
    expect(bedMarks(bed, { x: 21.8 }, board, undefined)).toEqual([])
  })
})

describe('Pick from bed holes', () => {
  it('HL5: every pick control has its help tip with its article', async () => {
    const { user } = renderPlacement()
    await user.click(screen.getByRole('button', { name: 'Pick from bed holes…' }))
    // the pick's own group of fields is named after the panel, not a control
    const r = untipped(panel(), (el) => el === panel(), true)
    expect(r.missing).toEqual([])
    expect(r.checked).toBeGreaterThanOrEqual(3)
    await expectNoAxeViolations()
  })

  it('stock hole over a bed hole: (14, 13) over B2 previews and applies X 22.8, Y 17', async () => {
    const { user, onUpdate, onPreview, onRemember } = renderPlacement()
    await user.click(screen.getByRole('button', { name: 'Pick from bed holes…' }))
    expect(within(panel()).getByRole('radio', { name: 'Stock hole over a bed hole' })).toBeTruthy()
    expect(within(panel()).getByText('Incomplete')).toBeTruthy()
    expect(within(panel()).getByRole('button', { name: 'Apply' })).toHaveProperty('disabled', true)
    await user.click(within(panel()).getByRole('combobox', { name: 'Stock hole X' }))
    await user.keyboard('14{Enter}')
    await user.click(within(panel()).getByRole('combobox', { name: 'Stock hole Y' }))
    await user.keyboard('13{Enter}')
    await choose(user, 'Bed hole', 'B2 · X 36.8 · Y 30 mm')
    expect(within(panel()).getByText('X 22.8 mm · Y 17 mm')).toBeTruthy()
    expect(
      within(panel()).getByText(
        'X −22.8 – 277.2 mm (right 10.8 mm out) · Y −17 – 183 mm (back 17 mm out)',
      ),
    ).toBeTruthy()
    expect(within(panel()).getByText('Ø 6.5 mm · M6')).toBeTruthy()
    expect(onPreview).toHaveBeenLastCalledWith({ x: 22.8, y: 17 }, { point: [14, 13] })
    await expectNoAxeViolations()
    await user.click(within(panel()).getByRole('button', { name: 'Apply' }))
    expect(onUpdate).toHaveBeenLastCalledWith({ placement: { x: '22.8 mm', y: '17 mm' } })
    expect(onRemember).toHaveBeenLastCalledWith({ point: [14, 13] })
    expect(screen.queryByRole('group', { name: 'Pick from bed holes' })).toBeNull()
    expect(onPreview).toHaveBeenLastCalledWith(undefined)
  })

  it('edge against a bolt line: one axis, the stand-off editable; Cancel ends the preview', async () => {
    const { user, onUpdate, onPreview, onRemember } = renderPlacement({ placement: { y: 40 } })
    await user.click(screen.getByRole('button', { name: 'Pick from bed holes…' }))
    await user.click(within(panel()).getByRole('radio', { name: 'Edge against a bolt line' }))
    // left against column A at the bolt's radius: 16.8 + 5; Y keeps its value
    expect(within(panel()).getByText('X 21.8 mm · Y 40 mm')).toBeTruthy()
    await choose(user, 'Edge', 'Right')
    expect(within(panel()).getByRole('combobox', { name: 'Column' }).textContent).toContain('O')
    // right against column O: 296.8 − 5 − 288
    expect(within(panel()).getByText('X 3.8 mm · Y 40 mm')).toBeTruthy()
    await choose(user, 'Edge', 'Front')
    const standOff = within(panel()).getByRole('combobox', { name: 'Stand-off' })
    await user.clear(standOff)
    await user.keyboard('3{Enter}')
    expect(within(panel()).getByText('Y 13 mm')).toBeTruthy()
    expect(onPreview).toHaveBeenLastCalledWith({ y: 13 }, { standOff: 3 })
    await expectNoAxeViolations()
    await user.click(within(panel()).getByRole('button', { name: 'Apply' }))
    expect(onUpdate).toHaveBeenLastCalledWith({ placement: { y: '13 mm' } })
    expect(onRemember).toHaveBeenLastCalledWith({ standOff: 3 })
    await user.click(screen.getByRole('button', { name: 'Pick from bed holes…' }))
    await user.click(within(panel()).getByRole('button', { name: 'Cancel' }))
    expect(onPreview).toHaveBeenLastCalledWith(undefined)
    expect(onUpdate).toHaveBeenCalledTimes(1)
  })

  it('corner into two bolts: the corner sets both edges', async () => {
    const { user, onUpdate } = renderPlacement()
    await user.click(screen.getByRole('button', { name: 'Pick from bed holes…' }))
    await user.click(within(panel()).getByRole('radio', { name: 'Corner into two bolts' }))
    expect(within(panel()).getByText('X 21.8 mm · Y 15 mm')).toBeTruthy()
    await choose(user, 'Corner', 'Back right')
    // column O, row 10: 296.8 − 5 − 288, 190 − 5 − 200
    expect(within(panel()).getByText('X 3.8 mm · Y −15 mm')).toBeTruthy()
    await expectNoAxeViolations()
    await user.click(within(panel()).getByRole('button', { name: 'Apply' }))
    expect(onUpdate).toHaveBeenLastCalledWith({ placement: { x: '3.8 mm', y: '-15 mm' } })
  })

  it('a hole of an earlier setup fills the stock hole', async () => {
    const withHoles = placementBed(machine, [{ name: 'Bolt hole 1', at: [14, 13] }])!
    const { user } = renderPlacement({ placement: { x: 22.8, y: 17 } }, { bed: withHoles })
    // the readout names the stock's own hole without a remembered pick
    expect(screen.getByText('stock hole (14, 13) over B2')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Pick from bed holes…' }))
    expect(
      within(panel()).getByRole('combobox', { name: 'Hole of the stock' }).textContent,
    ).toContain('Bolt hole 1')
    expect(within(panel()).getByRole('combobox', { name: 'Stock hole X' })).toHaveProperty(
      'value',
      '14 mm',
    )
    // the bed hole under it is chosen
    expect(within(panel()).getByText('X 22.8 mm · Y 17 mm')).toBeTruthy()
  })
})

describe('steppers and the match readout', () => {
  it('◀ ▶ move a placed axis by one pitch; the readout names the remembered pick', async () => {
    const { user, onUpdate } = renderPlacement(
      { placement: { x: 22.8, y: 17 } },
      { memory: { point: [14, 13] } },
    )
    expect(screen.getByText('On the bed')).toBeTruthy()
    expect(screen.getByText('stock hole (14, 13) over B2')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'One hole left' }))
    expect(onUpdate).toHaveBeenLastCalledWith({ placement: { x: '2.8 mm' } })
    await user.click(screen.getByRole('button', { name: 'One hole to the back' }))
    expect(onUpdate).toHaveBeenLastCalledWith({ placement: { y: '37 mm' } })
    await expectNoAxeViolations()
  })

  it('no steppers on an unplaced axis, read-only, or without a pattern; off the holes says so', () => {
    renderPlacement({ placement: { x: 22.8 } })
    expect(screen.getByRole('button', { name: 'One hole right' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'One hole to the back' })).toBeNull()
    expect(screen.getByText('Off the holes')).toBeTruthy()
  })

  it('a read-only plan and a machine without a pattern show neither steppers nor the pick', () => {
    const { unmount } = renderPlacement({ placement: { x: 22.8, y: 17 } }, { readOnly: true })
    expect(screen.queryByRole('button', { name: 'One hole left' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Pick from bed holes…' })).toBeNull()
    unmount()
    renderPlacement({ placement: { x: 22.8, y: 17 } }, { bed: undefined })
    expect(screen.queryByRole('button', { name: 'One hole left' })).toBeNull()
    expect(screen.queryByText('On the bed')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Pick from bed holes…' })).toBeNull()
  })
})

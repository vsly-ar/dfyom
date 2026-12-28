// UXD-15: Design's warning lists group, order and count as Plan's do: hard ones first, one card per
// cause over several operations with one fix for all, and the count is the number of cards.
// Doc: docs/conventions/ui.md#warnings-and-dfm
import { screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { DfmWarning } from '../../../../core/geometry/model'
import { dfmMessages } from '../../messages/dfm'
import { WarningList } from '../../ui'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { designWarningCount, designWarningViews, warningLabels } from './design-warnings'
import type { DesignPart } from './model'

const N = 12
const part = {
  units: 'mm',
  dto: {
    id: 'part1',
    name: 'Part',
    operations: Array.from({ length: N }, (_, i) => ({
      id: `pocket${i + 1}`,
      kind: 'pocket',
      name: `Pocket ${i + 1}`,
    })),
    features: [],
    shapes: [],
    planes: [],
  },
} as unknown as DesignPart

const corner = (i: number, atLeast = 3.175): DfmWarning =>
  ({
    code: 'dfm.cornerRadius',
    severity: 'warning',
    message: 'corner radius below the smallest tool',
    operation: `pocket${i}`,
    parameter: 'cornerRadius',
    params: { cornerRadius: i / 100, minimum: atLeast },
    suggestion: { value: atLeast, relation: 'atLeast' },
  }) as unknown as DfmWarning
const note = (i: number): DfmWarning =>
  ({
    code: 'dfm.toolNotInLibrary',
    severity: 'info',
    message: 'not in the library',
    operation: `pocket${i}`,
    params: {},
  }) as unknown as DfmWarning

const twelve = Array.from({ length: N }, (_, i) => corner(i + 1))

describe('Design warnings (UXD-15)', () => {
  it('twelve pockets with one cause: one card, one fix for all, counted once', async () => {
    const apply = vi.fn()
    const { user } = renderUi(
      <WarningList labels={warningLabels} items={designWarningViews(twelve, part, { apply })} />,
    )
    const list = screen.getByRole('list', { name: 'Warnings' })
    expect(list.querySelectorAll(':scope > li')).toHaveLength(1)
    const count = within(list).getByRole('button', { name: '12 operations' })
    await user.click(count)
    expect(within(list).getByText('Pocket 7')).toBeVisible()
    await user.click(within(list).getByRole('button', { name: /^Use ≥/ }))
    expect(apply).toHaveBeenCalledTimes(1)
    expect((apply.mock.calls[0]![0] as { w: DfmWarning }[]).map((f) => f.w.operation)).toEqual(
      twelve.map((w) => w.operation),
    )
    expect(designWarningCount(twelve, part)).toEqual({ warnings: 1, notes: 0 })
    await expectNoAxeViolations()
  })

  it('no common fix when the values differ', () => {
    const apply = vi.fn()
    renderUi(
      <WarningList
        labels={warningLabels}
        items={designWarningViews([corner(1), corner(2, 1.5)], part, { apply })}
      />,
    )
    expect(screen.queryByRole('button', { name: /^Use ≥/ })).toBeNull()
  })

  it('warnings before notes; the notes are named when there is nothing else', () => {
    const views = designWarningViews([note(1), corner(1), note(2)], part)
    expect(views.map((v) => v.tier)).toEqual(['hard', 'soft', 'soft'])
    expect(designWarningCount([note(1), corner(1), note(2)], part)).toEqual({
      warnings: 1,
      notes: 1,
    })
    expect(dfmMessages.count(1, 1)).toBe('1 warning')
    expect(dfmMessages.count(0, 2)).toBe('2 notes')
    expect(dfmMessages.count(0)).toBe('0 warnings')
  })

  it('two warnings of one operation and parameter have their own row keys (UXD-08)', () => {
    const ids = designWarningViews([corner(1), corner(1, 2)], part).map((v) => v.id)
    expect(new Set(ids).size).toBe(2)
  })

  it('DF1610: a difference from the model names the model; a plan of the part keeps a dismissal', () => {
    const differs = {
      code: 'dfm.modelDiffers',
      severity: 'warning',
      message: 'differs from the model',
      operation: 'stock',
      params: { reference: 'tray', referenceId: 'ref-1', missing: 1, extra: 0, by: 8, scope: 'a' },
    } as unknown as DfmWarning
    const with_ = (plans: object) => ({ ...part, doc: { plans } }) as unknown as DesignPart
    const [alone] = designWarningViews([differs], with_({}))
    expect(alone).toMatchObject({ title: 'Differs from the model', subject: 'tray' })
    // nowhere to keep it before the part has a plan
    expect(alone!.dismissKey).toBeUndefined()
    const plan = { id: 'plan1', status: 'draft', design: { partId: 'part1' } }
    const [planned] = designWarningViews([differs], with_({ plan1: plan }))
    expect(planned!.dismissKey).toMatch(/modelDiffers/)
  })
})

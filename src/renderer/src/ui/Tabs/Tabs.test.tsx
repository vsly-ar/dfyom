import { act, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { revealInInspector } from '../InspectorGroup/memory'
import { UiProvider } from '../UiProvider/UiProvider'
import { overflowTabs, stripEndWidths, Tabs } from './Tabs'

const ITEMS = [
  { value: 'shape', label: 'Shape', content: <p>Shape fields</p> },
  { value: 'depth', label: 'Depth', content: <p>Depth fields</p> },
  { value: 'tabs', label: 'Tabs', content: <p>Tab fields</p>, disabled: true },
] as const

describe('Tabs', () => {
  it('shows the first section in a named tab list', () => {
    renderUi(<Tabs label="Pocket sections" items={ITEMS} />)
    expect(screen.getByRole('tablist', { name: 'Pocket sections' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Shape' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel', { name: 'Shape' })).toHaveTextContent('Shape fields')
  })

  it('switches by click and arrow keys, skipping disabled tabs', async () => {
    const onChange = vi.fn()
    const { user } = renderUi(<Tabs label="Sections" items={ITEMS} onValueChange={onChange} />)
    await user.click(screen.getByRole('tab', { name: 'Depth' }))
    expect(onChange).toHaveBeenLastCalledWith('depth')
    expect(screen.getByRole('tabpanel', { name: 'Depth' })).toHaveTextContent('Depth fields')
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: 'Shape' })).toHaveAttribute('aria-selected', 'true')
    await user.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: 'Depth' })).toHaveAttribute('aria-selected', 'true')
  })

  it('DF215: a live state shows an accent dot and its text for screen readers', () => {
    renderUi(
      <Tabs
        label="Tool panels"
        items={[
          { value: 'a', label: 'Probing', content: <p>A</p> },
          { value: 'b', label: 'Spindle', content: <p>B</p>, active: 'on' },
        ]}
      />,
    )
    const tab = screen.getByRole('tab', { name: 'Spindle, on' })
    expect(tab.querySelector('[data-active]')).not.toBeNull()
    expect(screen.getByRole('tab', { name: 'Probing' }).querySelector('[data-active]')).toBeNull()
  })

  it('follows a controlled value', () => {
    renderUi(<Tabs label="Sections" items={ITEMS} value="depth" />)
    expect(screen.getByRole('tab', { name: 'Depth' })).toHaveAttribute('aria-selected', 'true')
  })

  it('has no axe violations', async () => {
    renderUi(<Tabs label="Sections" items={ITEMS} />)
    await expectNoAxeViolations()
  })
})

// Hardening DF172: the Run navigator's four tool tabs overflowed its width
describe('Tabs overflow', () => {
  it('overflowTabs: none when all fit; else the tail, the selected one kept, room for the menu', () => {
    expect(overflowTabs([60, 80, 60, 70], 300, 0)).toEqual([])
    // 188 px: Probing + Calibration fit beside the 28 px menu
    expect(overflowTabs([60, 80, 60, 70], 188, 0)).toEqual([2, 3])
    // the selected last tab stays; the first that fits beside it too, the rest overflow
    expect(overflowTabs([60, 80, 60, 70], 188, 3)).toEqual([1, 2])
    // order is kept: once one overflows, the later ones do too
    expect(overflowTabs([60, 120, 20, 70], 160, 0)).toEqual([1, 2, 3])
  })

  const FOUR = [
    { value: 'probing', label: 'Probing', content: <p>P</p> },
    { value: 'calibration', label: 'Calibration', content: <p>C</p> },
    { value: 'spindle', label: 'Spindle', content: <p>S</p>, active: 'on' },
    { value: 'quick', label: 'Quick cuts', content: <p>Q</p> },
  ] as const

  it('moves the tabs that do not fit into "More tabs"; choosing one selects it', async () => {
    // jsdom has no layout: 70 px per tab in a 188 px strip
    const width = vi
      .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        return this.getAttribute('role') === 'tab' ? 70 : 0
      })
    const client = vi
      .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockImplementation(() => 188)
    try {
      const onChange = vi.fn()
      const { user } = renderUi(<Tabs label="Tool panels" items={FOUR} onValueChange={onChange} />)
      // (overflowed tabs stay rendered, hidden by CSS and disabled; jsdom has no CSS)
      const shown = () =>
        screen
          .getAllByRole('tab')
          .filter((t) => !t.hasAttribute('data-overflow'))
          .map((t) => t.textContent)
      expect(shown()).toEqual(['Probing', 'Calibration'])
      const more = screen.getByRole('button', { name: 'More tabs' })
      // the live state behind a hidden tab shows on the button
      expect(more.querySelector('[data-active]')).not.toBeNull()
      await user.click(more)
      expect(screen.getByRole('menuitem', { name: 'Spindle, on' })).toBeInTheDocument()
      await user.click(screen.getByRole('menuitem', { name: 'Quick cuts' }))
      expect(onChange).toHaveBeenLastCalledWith('quick')
      expect(screen.getByRole('tab', { name: 'Quick cuts' })).toHaveAttribute(
        'aria-selected',
        'true',
      )
      expect(screen.getByRole('tabpanel', { name: 'Quick cuts' })).toHaveTextContent('Q')
      // the selected tab is kept in the strip
      expect(shown()).toEqual(['Probing', 'Quick cuts'])
      await expectNoAxeViolations()
    } finally {
      width.mockRestore()
      client.mockRestore()
    }
  })

  it("keeps room for the strip end's controls when the tabs squeeze the end to nothing (DF441)", () => {
    // four 70 px tabs fill a 280 px strip exactly; the end (flex 1 1 0) has no width left, its
    // 40 px button would lie over the tabs
    const width = vi
      .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute('role') === 'tab') return 70
        return this.dataset['testid'] === 'end-button' ? 40 : 0
      })
    const client = vi
      .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockImplementation(() => 280)
    try {
      renderUi(
        <Tabs
          label="Tool panels"
          items={FOUR}
          variant="dock"
          stripEnd={
            <button type="button" data-testid="end-button">
              Show beside
            </button>
          }
        />,
      )
      expect(screen.getByRole('button', { name: 'More tabs' })).toBeInTheDocument()
    } finally {
      width.mockRestore()
      client.mockRestore()
    }
  })

  // the gCode line in the Run dock's strip: "Line 115 / 399" whole, the phrase after it cut
  describe('a part that fills the strip’s end (DF717)', () => {
    const layout = (strip: number, count: string, keep = true) => {
      const spies = [
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
          this: HTMLElement,
        ) {
          if (this.getAttribute('role') === 'tab') return 70
          if (this.dataset['testid'] === 'end-button') return 40
          // the width the squeeze left it, whatever it needs
          if (this.dataset['stripFill'] !== undefined) return 10
          return this.dataset['stripKeep'] === undefined ? 0 : (this.textContent ?? '').length * 10
        }),
        vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => strip),
      ]
      const ui = (text: string) => (
        <Tabs
          label="Tool panels"
          items={FOUR}
          variant="dock"
          stripEnd={
            <>
              {/* nested: the part inside is not a second one */}
              <span data-strip-fill="" data-testid="fill">
                <span data-strip-fill={keep ? '' : undefined}>
                  {keep ? <span data-strip-keep="">{text}</span> : text}
                  {text === '' ? '' : ' · Cutting Pocket 1'}
                </span>
              </span>
              <button type="button" data-testid="end-button">
                Show beside
              </button>
            </>
          }
        />
      )
      const r = renderUi(ui(count))
      return {
        shown: () => screen.getAllByRole('tab').filter((t) => !t.hasAttribute('data-overflow')),
        out: () => screen.getByTestId('fill').parentElement!.hasAttribute('data-fill-out'),
        text: async (t: string) => {
          r.rerender(<UiProvider>{ui(t)}</UiProvider>)
          await act(async () => {
            await Promise.resolve()
          })
        },
        restore: () => {
          r.unmount()
          spies.forEach((x) => x.mockRestore())
        },
      }
    }

    it('keeps its count whole: a tab goes into "More tabs" for it', () => {
      // 4 tabs 280 + button 40 + count 50 = 370
      let t = layout(370, '1 / 9')
      expect([t.shown().length, t.out()]).toEqual([4, false])
      t.restore()
      t = layout(369, '1 / 9')
      // 369 − 40 − 50 − 28 (More tabs) = 251: three tabs
      expect([t.shown().length, t.out()]).toEqual([3, false])
      t.restore()
    })

    it('follows the count as it grows', async () => {
      const t = layout(370, '1 / 9')
      try {
        expect(t.shown()).toHaveLength(4)
        await t.text('100 / 999')
        expect([t.shown().length, t.out()]).toEqual([3, false])
      } finally {
        t.restore()
      }
    })

    it('is left out where it has no room beside the selected tab and "More tabs"', () => {
      // 70 + 28 + 40 = 138: 49 px left of the 50 it needs
      const t = layout(187, '1 / 9')
      try {
        // its room goes back to the tabs: 187 − 40 − 28 = 119, one tab
        expect([t.shown().length, t.out()]).toEqual([1, true])
      } finally {
        t.restore()
      }
    })

    it('takes no room for an empty fill or a hidden description', () => {
      const t = layout(320, '')
      expect([t.shown().length, t.out()]).toEqual([4, true])
      t.restore()
      const end = document.createElement('div')
      end.style.columnGap = '4px'
      end.innerHTML =
        '<span data-strip-fill=""></span><button></button><span hidden>Why</span><button></button>'
      const width = vi
        .spyOn(HTMLElement.prototype, 'offsetWidth', 'get')
        .mockImplementation(function (this: HTMLElement) {
          return this.tagName === 'BUTTON' ? 28 : 0
        })
      document.body.append(end)
      try {
        expect(stripEndWidths(end, 16)).toEqual({ controls: 60, keep: 0, least: 0 })
      } finally {
        width.mockRestore()
        end.remove()
      }
    })

    it('without a part to keep takes only what the tabs leave, or is left out', () => {
      // 280 + 40 = 320: 63 px left of the 4 rem it is shown at, then 64
      let t = layout(383, '9 lines', false)
      expect([t.shown().length, t.out()]).toEqual([4, true])
      t.restore()
      t = layout(384, '9 lines', false)
      expect([t.shown().length, t.out()]).toEqual([4, false])
      t.restore()
    })
  })
})

// Inspector tabs (DF110, docs/conventions/inspector-layout.md#tabs)
const PLAN_ITEMS = [
  {
    value: 'cut',
    label: 'Cut',
    content: (
      <label>
        Stickout
        <input />
      </label>
    ),
  },
  {
    value: 'feeds',
    label: 'Feeds',
    severity: 'error' as const,
    content: (
      <label>
        Feed rate
        <input />
      </label>
    ),
  },
]

describe('Tabs in an inspector', () => {
  it('keeps inactive panels mounted but hidden (field state survives)', async () => {
    const { user } = renderUi(<Tabs label="Operation" items={PLAN_ITEMS} />)
    const feed = screen.getByLabelText('Feed rate')
    expect(feed).not.toBeVisible()
    await user.click(screen.getByRole('tab', { name: /^Feeds/ }))
    await user.type(feed, '1200')
    await user.click(screen.getByRole('tab', { name: 'Cut' }))
    expect(screen.getByLabelText('Feed rate')).toHaveValue('1200')
    expect(screen.getByLabelText('Feed rate')).not.toBeVisible()
    expect(screen.getByLabelText('Stickout')).toBeVisible()
  })

  it('a tab with a problem shows a dot and says so to screen readers', () => {
    renderUi(<Tabs label="Operation" items={PLAN_ITEMS} />)
    expect(screen.getByRole('tab', { name: 'Feeds, has errors' })).toBeInTheDocument()
  })

  it('remembers the selected tab by key, across mounts', async () => {
    const { user, unmount } = renderUi(
      <Tabs label="Operation" items={PLAN_ITEMS} rememberKey="plan.op" />,
    )
    await user.click(screen.getByRole('tab', { name: /^Feeds/ }))
    unmount()
    renderUi(<Tabs label="Operation" items={PLAN_ITEMS} rememberKey="plan.op" sticky />)
    expect(screen.getByRole('tab', { name: /^Feeds/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tablist').parentElement).toHaveAttribute('data-sticky')
  })

  it('a field revealed in a hidden panel selects its tab first', () => {
    renderUi(<Tabs label="Operation" items={PLAN_ITEMS} />)
    act(() => revealInInspector(screen.getByLabelText('Feed rate')))
    expect(screen.getByRole('tab', { name: /^Feeds/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByLabelText('Feed rate')).toBeVisible()
  })

  it('a selected tab that leaves the strip falls back to the first (DF227 SM4)', async () => {
    const { user, rerender } = renderUi(
      <Tabs label="Operation" items={PLAN_ITEMS} rememberKey="plan.gone" />,
    )
    await user.click(screen.getByRole('tab', { name: /^Feeds/ }))
    rerender(
      <Tabs
        label="Operation"
        items={PLAN_ITEMS.filter((i) => !i.label.startsWith('Feeds'))}
        rememberKey="plan.gone"
      />,
    )
    expect(screen.getAllByRole('tab')[0]).toHaveAttribute('aria-selected', 'true')
  })
})

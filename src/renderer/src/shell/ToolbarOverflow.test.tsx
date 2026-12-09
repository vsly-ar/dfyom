import { screen } from '@testing-library/react'
import { useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderUi } from '../test/render'
import { Icon, Toolbar, ToolbarButton } from '../ui'
import { clippedButtons, overflowEntries, ToolbarOverflow } from './ToolbarOverflow'

/** Gives `el` a box from `left` to `right` (jsdom has no layout). */
function box(el: Element, left: number, right: number): void {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    left,
    right,
    width: right - left,
    x: left,
    top: 0,
    bottom: 28,
    height: 28,
    y: 0,
    toJSON: () => ({}),
  })
}

function Column({ onOpen }: { onOpen: () => void }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  return (
    <div>
      <div ref={ref} data-testid="column">
        <Toolbar label="File">
          <ToolbarButton label="New project…" icon={<Icon name="file-new" />} shortcut="Ctrl+N" />
          <ToolbarButton
            label="Open project…"
            icon={<Icon name="open" />}
            shortcut="Ctrl+O"
            onClick={onOpen}
          />
        </Toolbar>
        <Toolbar label="Edit">
          <ToolbarButton label="Undo" icon={<Icon name="undo" />} disabled />
        </Toolbar>
        <Toolbar label="Tools">
          <ToolbarButton label="Measure" icon={<Icon name="measure" />} pressed />
        </Toolbar>
      </div>
      <ToolbarOverflow column={ref} />
    </div>
  )
}

/** Lays the column out 60 px wide with four 28 px buttons: New fits, the rest are cut off. */
function layOut(): HTMLElement {
  const column = screen.getByTestId('column')
  box(column, 0, 60)
  Object.defineProperty(column, 'clientWidth', { value: 60, configurable: true })
  Object.defineProperty(column, 'scrollWidth', { value: 150, configurable: true })
  const buttons = column.querySelectorAll('button')
  buttons.forEach((b, i) => box(b, i * 36, i * 36 + 28))
  return column
}

describe('ToolbarOverflow (DF361)', () => {
  it('lists the cut-off buttons with icons, shortcuts and states, a separator between toolbars', () => {
    renderUi(<Column onOpen={() => {}} />)
    const clipped = clippedButtons(layOut())
    expect(clipped.map((c) => c.label)).toEqual(['Open project…', 'Undo', 'Measure'])
    expect(clipped[0]).toMatchObject({ icon: 'open', shortcut: 'Ctrl+O', disabled: false })
    expect(clipped[1]).toMatchObject({ disabled: true, pressed: undefined })
    expect(clipped[2]).toMatchObject({ pressed: true })
    const entries = overflowEntries(clipped)
    expect(entries.map((e) => (typeof e === 'string' ? e : 'label' in e ? e.label : ''))).toEqual([
      'Open project…',
      'separator',
      'Undo',
      'separator',
      'Measure',
    ])
  })

  it('shows "More tools" only while something is cut off; an item clicks its button', async () => {
    const onOpen = vi.fn()
    const { user } = renderUi(<Column onOpen={onOpen} />)
    expect(screen.queryByRole('button', { name: 'More tools' })).toBeNull()
    layOut()
    // a content change re-measures (the observers)
    screen.getByTestId('column').append(document.createElement('span'))
    const more = await screen.findByRole('button', { name: 'More tools' })
    await user.click(more)
    const menu = await screen.findByRole('menu', { name: 'More tools' })
    expect(menu).toHaveTextContent('Open project…')
    await user.click(screen.getByRole('menuitem', { name: /Open project…/ }))
    expect(onOpen).toHaveBeenCalledTimes(1)
  })
})

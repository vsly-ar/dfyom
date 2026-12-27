import { act, fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { Panel, PanelGroup, PanelHeader, PanelResizeHandle, usePanelRef } from './Panel'

function Shell({
  onCollapsedChange,
  handleRef,
}: {
  onCollapsedChange?: (c: boolean) => void
  handleRef?: (h: ReturnType<typeof usePanelRef>) => void
}): React.JSX.Element {
  const ref = usePanelRef()
  handleRef?.(ref)
  return (
    <PanelGroup id="test">
      <Panel
        id="left"
        defaultSize="25"
        minSize="10"
        collapsible
        panelRef={ref}
        {...(onCollapsedChange ? { onCollapsedChange } : {})}
      >
        <nav aria-label="Navigator">
          <PanelHeader title="Operations" meta="5" />
        </nav>
      </Panel>
      <PanelResizeHandle label="Resize navigator" />
      <Panel id="centre">
        <main aria-label="Viewport">scene</main>
      </Panel>
    </PanelGroup>
  )
}

describe('Panel', () => {
  it('lays out regions with a named, focusable resize handle', () => {
    renderUi(<Shell />)
    expect(screen.getByRole('navigation', { name: 'Navigator' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Operations', level: 2 })).toBeInTheDocument()
    const handle = screen.getByRole('separator', { name: 'Resize navigator' })
    expect(handle).toHaveAttribute('tabindex', '0')
  })

  it('collapses and expands through its handle and reports it', () => {
    const onCollapsedChange = vi.fn()
    let ref: ReturnType<typeof usePanelRef> | undefined
    renderUi(<Shell onCollapsedChange={onCollapsedChange} handleRef={(r) => (ref = r)} />)
    act(() => ref?.current?.collapse())
    expect(ref?.current?.isCollapsed()).toBe(true)
    act(() => ref?.current?.expand())
    expect(ref?.current?.isCollapsed()).toBe(false)
  })

  it('shows an item header by name only; the id is its tooltip and data attribute (D45)', () => {
    renderUi(<PanelHeader title="Chamfer 1" itemId="chamfer1" />)
    const heading = screen.getByRole('heading', { name: 'Chamfer 1' })
    expect(heading.parentElement).not.toHaveTextContent('chamfer1')
    expect(heading).toHaveAttribute('title', 'Id: chamfer1')
    expect(heading).toHaveAttribute('data-item-id', 'chamfer1')
  })

  it('a double-click resets where a drag takes the handle, not only on its hairline (DF1525)', () => {
    const onReset = vi.fn()
    renderUi(
      <PanelGroup id="test">
        <Panel id="left">
          <p>beside</p>
        </Panel>
        <PanelResizeHandle label="Resize navigator" onReset={onReset} />
        <Panel id="centre">scene</Panel>
      </PanelGroup>,
    )
    const handle = screen.getByRole('separator', { name: 'Resize navigator' })
    const beside = screen.getByText('beside')
    handle.getBoundingClientRect = () => new DOMRect(300, 0, 1, 500)
    fireEvent.dblClick(beside, { clientX: 290 })
    fireEvent.dblClick(document.body, { clientX: 300 })
    expect(onReset).not.toHaveBeenCalled()
    fireEvent.dblClick(beside, { clientX: 297 })
    expect(onReset).toHaveBeenCalledTimes(1)
    fireEvent.dblClick(handle)
    expect(onReset).toHaveBeenCalledTimes(2)
  })

  it('has no axe violations', async () => {
    renderUi(<Shell />)
    await expectNoAxeViolations()
  })
})

import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { cssRule } from '../../test/css'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { Button } from '../Button/Button'
import { ContextMenu, isContextMenuKey, Menu, openContextMenu } from './Menu'

describe('Menu', () => {
  // DF659 (QoL 2026-12-12 Q9): "p" then Enter at once, before the typeahead's focus move
  it('chooses the item a typeahead letter found when Enter follows at once', async () => {
    const facing = vi.fn()
    const pocket = vi.fn()
    const { user } = renderUi(
      <Menu
        items={[
          { label: 'Facing', onSelect: facing },
          { label: 'Pocket', onSelect: pocket },
        ]}
      >
        <Button>Add</Button>
      </Menu>,
    )
    await user.tab()
    await user.keyboard('{Enter}')
    const first = screen.getByRole('menuitem', { name: 'Facing' })
    await waitFor(() => expect(first).toHaveFocus())
    fireEvent.keyDown(first, { key: 'p' })
    fireEvent.keyDown(first, { key: 'Enter' })
    await waitFor(() => expect(pocket).toHaveBeenCalledOnce())
    expect(facing).not.toHaveBeenCalled()
  })

  it('opens from its trigger by keyboard, moves with arrows and runs the chosen item', async () => {
    const duplicate = vi.fn()
    const rename = vi.fn()
    const { user } = renderUi(
      <Menu
        items={[
          { label: 'Duplicate', shortcut: '⌘D', onSelect: duplicate },
          { label: 'Rename', shortcut: 'F2', onSelect: rename },
          'separator',
          { label: 'Remove', shortcut: '⌫', danger: true, onSelect: () => {} },
        ]}
      >
        <Button>Actions</Button>
      </Menu>,
    )
    await user.tab()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Duplicate⌘D',
      'RenameF2',
      'Remove⌫',
    ])
    await user.keyboard('{ArrowDown}{Enter}')
    expect(rename).toHaveBeenCalledOnce()
    expect(duplicate).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('button', { name: 'Actions' })).toHaveFocus()
    // DF496: a keyboard choice keeps the keyboard ring on the trigger
    expect(screen.getByRole('button', { name: 'Actions' })).not.toHaveAttribute('data-quiet-focus')
  })

  it('gives focus back without the keyboard ring after a pointer choice, until a key (DF496)', async () => {
    const add = vi.fn()
    const { user } = renderUi(
      <Menu items={[{ label: 'Circle', onSelect: add }]}>
        <Button>Add item</Button>
      </Menu>,
    )
    const trigger = screen.getByRole('button', { name: 'Add item' })
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitem', { name: 'Circle' }))
    expect(add).toHaveBeenCalledOnce()
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute('data-quiet-focus')
    // the ring comes back with the keyboard
    await user.keyboard('{Shift}')
    expect(trigger).not.toHaveAttribute('data-quiet-focus')
    expect(cssRule('src/renderer/src/ui/base.css', '[data-quiet-focus]:focus-visible')).toEqual({
      outline: 'none',
    })
  })

  it('groups items under labels; a disabled item with a reason stays focusable and does nothing', async () => {
    const hole = vi.fn()
    const clones = vi.fn()
    const { user } = renderUi(
      <Menu
        items={[
          { group: 'Operations', items: [{ label: 'Add facing', onSelect: () => {} }] },
          {
            group: 'Features',
            items: [
              { label: 'Add hole', onSelect: hole },
              {
                label: 'Make Clones…',
                onSelect: clones,
                disabledReason: 'Select a hole to clone.',
              },
            ],
          },
        ]}
      >
        <Button>Add</Button>
      </Menu>,
    )
    await user.tab()
    await user.keyboard('{Enter}')
    const features = screen.getByRole('group', { name: 'Features' })
    expect(screen.getByRole('group', { name: 'Operations' })).toBeInTheDocument()
    const make = screen.getByRole('menuitem', { name: 'Make Clones…' })
    expect(features).toContainElement(make)
    expect(make).toHaveAttribute('aria-disabled', 'true')
    expect(make).toHaveAccessibleDescription('Select a hole to clone.')
    // reachable by arrows (aria-disabled, not skipped), choosing it keeps the menu open
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(make).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(clones).not.toHaveBeenCalled()
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await expectNoAxeViolations()
    await user.keyboard('{ArrowUp}{Enter}')
    expect(hole).toHaveBeenCalledOnce()
  })

  it('describes an item in a tooltip beside it while highlighted (DF18)', async () => {
    const { user } = renderUi(
      <Menu
        items={[
          { label: 'Facing', description: 'Flattens the stock top.', onSelect: () => {} },
          { label: 'Pocket', description: 'Clears an area.', onSelect: () => {} },
        ]}
      >
        <Button>Add</Button>
      </Menu>,
    )
    await user.tab()
    await user.keyboard('{Enter}')
    const facing = screen.getByRole('menuitem', { name: 'Facing' })
    expect(facing).toHaveFocus()
    expect(facing).toHaveAttribute('data-highlighted')
    expect(facing).toHaveAccessibleDescription('Flattens the stock top.')
    expect(screen.getByRole('menuitem', { name: 'Pocket' })).toHaveAccessibleDescription(
      'Clears an area.',
    )
    await expectNoAxeViolations()
    // one Escape closes the menu (the tooltip is the menu's own, not a layer of its own)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a context menu opens by right-click and by Shift+F10 through openContextMenu (DF16)', async () => {
    const chamfer = vi.fn()
    const { user } = renderUi(
      <ContextMenu label="Actions for Drilling 1" items={[{ label: 'Chamfer', onSelect: chamfer }]}>
        <button
          type="button"
          onKeyDown={(e) => {
            if (isContextMenuKey(e)) openContextMenu(e.currentTarget)
          }}
        >
          Drilling 1
        </button>
      </ContextMenu>,
    )
    const row = screen.getByRole('button', { name: 'Drilling 1' })
    await user.pointer({ keys: '[MouseRight]', target: row })
    expect(await screen.findByRole('menu', { name: 'Actions for Drilling 1' })).toBeInTheDocument()
    await expectNoAxeViolations()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    row.focus()
    await user.keyboard('{Shift>}{F10}{/Shift}')
    const menu = await screen.findByRole('menu', { name: 'Actions for Drilling 1' })
    expect(menu).toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(chamfer).toHaveBeenCalledOnce()
    expect(isContextMenuKey({ key: 'ContextMenu', shiftKey: false })).toBe(true)
    expect(isContextMenuKey({ key: 'F10', shiftKey: false })).toBe(false)
  })

  it('has no axe violations while open', async () => {
    renderUi(
      <Menu defaultOpen items={[{ label: 'Rename', onSelect: () => {} }]}>
        <Button>Actions</Button>
      </Menu>,
    )
    await screen.findByRole('menu')
    await expectNoAxeViolations()
  })
  it('opens a submenu with ArrowRight, runs its item and closes both (DF121 WL4)', async () => {
    const strap = vi.fn()
    const { user } = renderUi(
      <Menu
        label="Add workholding"
        items={[
          {
            label: 'Toe clamp',
            sub: [
              { label: 'Strap clamp M8 (default)', onSelect: strap },
              { label: 'Own item', onSelect: () => {} },
            ],
          },
          { label: 'Vise', onSelect: () => {} },
        ]}
      >
        <Button>Add</Button>
      </Menu>,
    )
    await user.tab()
    await user.keyboard('{Enter}')
    const trigger = screen.getByRole('menuitem', { name: 'Toe clamp' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    await user.keyboard('{ArrowRight}')
    const sub = await screen.findByRole('menu', { name: 'Toe clamp' })
    expect(sub).toBeInTheDocument()
    await expectNoAxeViolations()
    await user.keyboard('{Enter}')
    expect(strap).toHaveBeenCalledOnce()
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

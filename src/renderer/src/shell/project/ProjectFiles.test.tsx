// @module-tag heavy
// Project files in the window: New / Open / Save through the app-scope commands, the native
// dialogs (faked), the recovery prompt, a foreign lock, New / Open with a project open (main picks
// the window: src/main/window-open.ts), the menu and the shortcut list.
// Doc: docs/conventions/ui.md#project-files
import { act, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { APP_NAME } from '../../../../shared/identity'
import { App } from '../../App'
import {
  createFakeBridge,
  designDispatcher,
  errorReply,
  fixtureDispatcher,
  type FakeBridge,
} from '../../test/bridge'
import { expectNoAxeViolations, renderUi } from '../../test/render'
import { createShell, ShellProvider } from '../ShellContext'
import { IS_MAC, shortcutLabel } from '../shortcuts'

vi.mock('@react-three/fiber', () => ({
  Canvas: ({ children: _c, ...rest }: { children: ReactNode; 'data-testid'?: string }) => (
    <div data-testid={rest['data-testid']} />
  ),
}))
vi.mock('../../viewport/Scene', () => ({
  Scene: () => null,
  CameraControlsImpl: { ACTION: { NONE: 0, ROTATE: 1, TRUCK: 2, DOLLY: 16 } },
}))

function renderApp(bridge: FakeBridge) {
  const shell = createShell(bridge)
  return {
    shell,
    ...renderUi(
      <ShellProvider shell={shell}>
        <App />
      </ShellProvider>,
    ),
  }
}

const ok = (value: unknown) => ({ ok: true as const, value, revision: 0 })

/** An entry of `project.recovery.list`: an untitled project with one part, free to restore. */
const unsaved = (over: object = {}) => ({
  key: 'old-1',
  projectId: 'old-1',
  filePath: null,
  workingRevision: 2,
  savedRevision: null,
  name: 'Old',
  parts: 1,
  changedAt: new Date().toISOString(),
  lockedForMs: 0,
  ...over,
})

describe('project files', () => {
  it('creates a project from the start panel (name, unit system)', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    bridge.handle('project.create', async (args) => {
      bridge.bind(await designDispatcher((args as { name: string }).name, 'inch'), 'p2')
      return ok({ key: 'p2', revision: 0 })
    })
    const { user } = renderApp(bridge)
    await user.click(await screen.findByRole('button', { name: 'New project' }))
    const dialog = await screen.findByRole('dialog', { name: 'New project' })
    const name = within(dialog).getByRole('textbox', { name: 'Project name' })
    // UX audit 3 M12: the prefilled name is selected, typing replaces it
    await waitFor(() => expect(name).toHaveFocus())
    expect([
      (name as HTMLInputElement).selectionStart,
      (name as HTMLInputElement).selectionEnd,
    ]).toEqual([0, 'Untitled'.length])
    await user.type(name, 'Bracket', { skipClick: true })
    await user.click(within(dialog).getByRole('radio', { name: 'Inches' }))
    await expectNoAxeViolations()
    await user.click(within(dialog).getByRole('button', { name: 'Create project' }))
    expect(bridge.calls.find((c) => c.name === 'project.create')?.args).toEqual({
      name: 'Bracket',
      unitSystem: 'inch',
    })
    // the new project starts in the Stock dialog (D45), which replaced the New project dialog
    const stock = await screen.findByRole('dialog', { name: 'Stock' })
    expect(within(stock).getByRole('region', { name: 'Set up the part' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'New project' })).not.toBeInTheDocument()
  })

  // UX audit 3 H1: the reference-first start (docs/modes/import.md#ui)
  it('Import model… and File › Import… without a project start one named after the model', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    bridge.handle('project.create', async (args) => {
      bridge.bind(await designDispatcher((args as { name: string }).name, 'mm'), 'p2')
      return ok({ key: 'p2', revision: 0 })
    })
    bridge.handle('design.reference.import', () =>
      ok({ sourceUnit: 'mm', bodies: [{ name: 'tray', triangles: 12, size: [100, 60, 20] }] }),
    )
    const { user, shell } = renderApp(bridge)
    // DF593: the Stock dialog never offers itself while the import makes the part
    const dialogs: unknown[] = []
    shell.ui.subscribe((st) => dialogs.push(st.designDialog))
    // cancelled: nothing
    await user.click(await screen.findByRole('button', { name: 'Import model…' }))
    expect(bridge.calls.map((c) => c.name)).not.toContain('project.create')
    bridge.setFileChoice({ import: '/jobs/tray.step' })
    await user.click(screen.getByRole('button', { name: 'Import model…' }))
    expect(await screen.findByRole('dialog', { name: 'Import tray.step' })).toBeVisible()
    expect(bridge.calls.find((c) => c.name === 'project.create')?.args).toEqual({
      name: 'tray',
      unitSystem: 'mm',
    })
    // its part is named after the file, the model dialog sizes the stock to it (no Stock dialog)
    expect(bridge.calls.find((c) => c.name === 'design.part.add')?.args).toMatchObject({
      name: 'tray',
    })
    expect(await screen.findByText('Stock 118 × 78 × 20 mm')).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'Stock' })).not.toBeInTheDocument()
    expect(dialogs).not.toContain('stock')
    // DF593: Cancel leaves no trace: the part is undone and cannot be redone
    const made = bridge.calls.find((c) => c.name === 'design.part.add')!
    expect(made.gesture).toEqual(expect.any(String))
    const dialog = screen.getByRole('dialog', { name: 'Import tray.step' })
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(bridge.calls.find((c) => c.name === 'history.undo')?.args).toEqual({
        gesture: made.gesture,
      }),
    )
    const parts = await bridge.call('design.part.list', {})
    expect(parts.ok && (parts.value as { parts: unknown[] }).parts).toEqual([])
    const history = await bridge.call('history.list', {})
    expect(history.ok && (history.value as { redo: unknown[] }).redo).toEqual([])
  })

  it('File › Import… without a project asks for the file and starts its project (H1)', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    bridge.handle('project.create', async (args) => {
      bridge.bind(await designDispatcher((args as { name: string }).name, 'mm'), 'p2')
      return ok({ key: 'p2', revision: 0 })
    })
    renderApp(bridge)
    await screen.findByRole('button', { name: 'Import model…' })
    bridge.setFileChoice({ import: '/jobs/lid.step' })
    act(() => bridge.emitMenu('file.import'))
    await waitFor(() =>
      expect(bridge.calls.find((c) => c.name === 'project.create')?.args).toEqual({
        name: 'lid',
        unitSystem: 'mm',
      }),
    )
  })

  it('names each unsaved project, with its parts, file and last change (QL9)', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () =>
      ok({
        projects: [
          unsaved({
            key: 'a',
            name: 'Bracket',
            parts: 3,
            changedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
          }),
          unsaved({ key: 'b', name: 'Lid', parts: 1, filePath: '/p/lid-v2.dfyom' }),
          unsaved({ key: 'c', name: null, parts: null, changedAt: null }),
        ],
      }),
    )
    const { user } = renderApp(bridge)
    const region = await screen.findByRole('region', {
      name: 'Unsaved changes from an earlier session',
    })
    const rows = within(region)
      .getAllByRole('listitem')
      .map((r) => r.textContent)
    expect(rows).toEqual([
      'Bracket5 min ago3 parts · Never savedRestoreDiscard',
      'LidJust now1 part · lid-v2.dfyomRestoreDiscard',
      'Untitled projectNever savedRestoreDiscard',
    ])
    await expectNoAxeViolations()
    // the question names the project, and says what goes for one without a file
    await user.click(within(region).getByRole('button', { name: 'Discard Bracket' }))
    const ask = await screen.findByRole('alertdialog', { name: /unsaved changes of “Bracket”/ })
    expect(ask).toHaveTextContent('never saved to a file')
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }))
    await user.click(within(region).getByRole('button', { name: 'Discard Lid' }))
    expect(
      await screen.findByRole('alertdialog', { name: /unsaved changes of “Lid”/ }),
    ).toHaveTextContent('the project file stays as it was saved')
    // DF1526: discarding clears the list; the project stays closed
    bridge.handle('project.recovery.resolve', () => ok({ key: null, revision: null }))
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    await waitFor(() =>
      expect(bridge.calls.find((c) => c.name === 'project.recovery.resolve')?.args).toEqual({
        key: 'b',
        action: 'discard',
        confirm: true,
        open: false,
      }),
    )
  })

  it('File › Close project goes back to the start panel, from Run too (DF1527)', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    renderApp(bridge)
    await screen.findByRole('button', { name: 'New project' })
    // nothing to close
    act(() => bridge.emitMenu('project.close'))
    expect(bridge.closeProjectCalls.count).toBe(0)
    act(() => bridge.bind(fixtureDispatcher('Bracket'), 'p1'))
    await waitFor(() => expect(document.title).toBe('Bracket'))
    act(() => bridge.emitMenu('mode.run'))
    act(() => bridge.emitMenu('project.close'))
    expect(await screen.findByRole('button', { name: 'New project' })).toBeVisible()
    expect(bridge.closeProjectCalls.count).toBe(1)
    expect(screen.getByRole('radio', { name: 'Design' })).toBeChecked()
  })

  it('shows a project whose DFYOM just crashed at once, and frees it when its lock lets go (QL1)', async () => {
    const bridge = createFakeBridge()
    const freeAt = Date.now() + 1500
    bridge.handle('project.recovery.list', () =>
      ok({
        projects: [unsaved({ name: 'Bracket', lockedForMs: Math.max(0, freeAt - Date.now()) })],
      }),
    )
    renderApp(bridge)
    const restore = await screen.findByRole('button', { name: 'Restore Bracket' })
    expect(restore).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Discard Bracket' })).toBeDisabled()
    expect(screen.getByText(/^Ready in \d s$/)).toBeVisible()
    await waitFor(() => expect(restore).toBeEnabled(), { timeout: 4000 })
    expect(screen.queryByText(/^Ready in/)).not.toBeInTheDocument()
  })

  it('asks for unsaved projects again when the window gets the focus (QL1)', async () => {
    const bridge = createFakeBridge()
    let projects: object[] = []
    bridge.handle('project.recovery.list', () => ok({ projects }))
    renderApp(bridge)
    await screen.findByRole('button', { name: 'New project' })
    await waitFor(() =>
      expect(bridge.calls.some((c) => c.name === 'project.recovery.list')).toBe(true),
    )
    projects = [unsaved({ name: 'Bracket' })]
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(await screen.findByRole('button', { name: 'Restore Bracket' })).toBeEnabled()
  })

  it('lists recent projects above the unsaved changes: open, missing greyed and removable (DF114)', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () =>
      ok({ projects: [unsaved({ filePath: '/p/old.dfyom' })] }),
    )
    const now = Date.now()
    bridge.setRecentProjects([
      {
        path: '/u/parts/Lid.dfyom',
        name: 'Lid',
        folder: '~/parts',
        openedAt: now - 5 * 60_000,
        missing: false,
      },
      {
        path: '/u/gone/Box.dfyom',
        name: 'Box',
        folder: '~/gone',
        openedAt: now - 3 * 86_400_000,
        missing: true,
      },
    ])
    bridge.handle('project.open', () => {
      bridge.bind(fixtureDispatcher('Lid'), 'lid-1', { file: '/u/parts/Lid.dfyom' })
      return ok({ key: 'lid-1', revision: 0 })
    })
    const { user } = renderApp(bridge)
    const recent = await screen.findByRole('region', { name: 'Recent projects' })
    const recover = screen.getByRole('region', { name: 'Unsaved changes from an earlier session' })
    // above the unsaved changes
    expect(recent.compareDocumentPosition(recover) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const lid = within(recent).getByRole('button', { name: 'Open Lid from ~/parts' })
    expect(lid).toHaveTextContent('5 min ago')
    expect(within(recent).queryByRole('button', { name: /Open Box/ })).not.toBeInTheDocument()
    expect(recent).toHaveTextContent('BoxRemove from listFile not found ·~/gone')
    await expectNoAxeViolations()
    // HL7: the full path and the exact time in the shared tooltip, never a native title
    expect(lid).not.toHaveAttribute('title')
    await user.hover(lid)
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent('/u/parts/Lid.dfyom')
    expect(tip).toHaveTextContent(/Last opened or saved/)
    await user.unhover(lid)
    // each section explains itself behind its (i), with More › for F1; no sentences in the panel
    for (const [name, article] of [
      ['About Recent projects', 'projects#recent-projects'],
      ['About Unsaved changes from an earlier session', 'projects#unsaved-changes'],
    ] as const)
      expect(screen.getByRole('button', { name }).closest('[data-help-article]')).toHaveAttribute(
        'data-help-article',
        article,
      )
    expect(
      screen.getByRole('button', { name: 'About Recent projects' }),
    ).toHaveAccessibleDescription(/Projects opened or saved lately/)
    // ↓ moves to the next control (the missing file's Remove)
    lid.focus()
    await user.keyboard('{ArrowDown}')
    const remove = within(recent).getByRole('button', {
      name: 'Remove Box from the recent projects',
    })
    expect(remove).toHaveFocus()
    await user.click(remove)
    expect(bridge.forgottenRecent).toEqual(['/u/gone/Box.dfyom'])
    await waitFor(() => expect(recent).not.toHaveTextContent('Box'))
    await user.click(lid)
    expect(bridge.calls.find((c) => c.name === 'project.open')?.args).toEqual({
      file: '/u/parts/Lid.dfyom',
    })
    await waitFor(() => expect(document.title).toBe('Lid'))
  })

  it('shows no recent projects section while the list is empty (DF114)', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    renderApp(bridge)
    await screen.findByRole('button', { name: 'Open project' })
    expect(screen.queryByRole('region', { name: 'Recent projects' })).not.toBeInTheDocument()
  })

  it('opens a file: the recovery prompt restores unsaved changes', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    bridge.setFileChoice({ open: '/p/bracket.dfyom' })
    bridge.handle('project.open', () =>
      errorReply({
        code: 'persist.recovery',
        message: 'unsaved changes',
        issues: [],
        frames: [{ where: 'host.open', data: { key: 'proj-1', file: '/p/bracket.dfyom' } }],
      }),
    )
    bridge.handle('project.recovery.resolve', () => {
      bridge.bind(fixtureDispatcher('Bracket'), 'proj-1', { dirty: true })
      return ok({ key: 'proj-1', revision: 3 })
    })
    const { user } = renderApp(bridge)
    await user.click(await screen.findByRole('button', { name: 'Open project' }))
    const dialog = await screen.findByRole('dialog', { name: 'Restore unsaved changes?' })
    expect(dialog).toHaveTextContent('“/p/bracket.dfyom” has changes from an earlier session')
    await user.click(within(dialog).getByRole('button', { name: 'Restore changes' }))
    expect(bridge.calls.find((c) => c.name === 'project.recovery.resolve')?.args).toEqual({
      key: 'proj-1',
      action: 'restore',
    })
    await waitFor(() => expect(document.title).toBe('Bracket — Edited'))
  })

  it('a project of an earlier pre-alpha version offers "Discard and start fresh", confirmed (B6)', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    bridge.setFileChoice({ open: '/p/old.dfyom' })
    bridge.handle('project.open', (args) => {
      if ((args as { reset?: boolean }).reset !== true)
        return errorReply({
          code: 'input.malformed',
          message: 'document does not match the schema',
          issues: [
            {
              path: ['parts', 'p1', 'operations', 2, 'width'],
              rule: 'invalid_type',
              message: 'Required',
            },
          ],
          frames: [
            { where: 'layout.load' },
            { where: 'project.incompatible', data: { name: 'Old', unitSystem: 'mm' } },
          ],
        })
      bridge.bind(fixtureDispatcher('Old'), 'proj-2')
      return ok({ key: 'proj-2', revision: 0, alreadyOpen: false })
    })
    const { user } = renderApp(bridge)
    await user.click(await screen.findByRole('button', { name: 'Open project' }))
    const dialog = await screen.findByRole('dialog', { name: 'This project can’t be opened' })
    expect(dialog).toHaveTextContent('“old.dfyom” was saved by an earlier pre-alpha version')
    await expectNoAxeViolations()
    await user.click(within(dialog).getByRole('button', { name: 'Discard and start fresh' }))
    // asks again before anything is deleted
    expect(bridge.calls.filter((c) => c.name === 'project.open')).toHaveLength(1)
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Discard the content of “old.dfyom”?',
    })
    await user.click(within(confirm).getByRole('button', { name: 'Discard and start fresh' }))
    await waitFor(() =>
      expect(bridge.calls.filter((c) => c.name === 'project.open').at(-1)?.args).toEqual({
        file: '/p/old.dfyom',
        reset: true,
      }),
    )
    await waitFor(() => expect(document.title).toBe('Old'))
  })

  it('a project whose DFYOM just crashed opens by itself when its lock lets go, with the restore question (QL1)', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    bridge.setFileChoice({ open: '/p/bracket.dfyom' })
    const locked = (freeInMs: number) =>
      errorReply(
        {
          code: 'persist.locked',
          message: 'the project is open in another instance',
          issues: [],
          frames: [{ where: 'lock.acquire', data: { holder: 'i-2', host: 'here', freeInMs } }],
        },
        true,
      )
    let reply = () => locked(1200)
    bridge.handle('project.open', () => reply())
    const { user } = renderApp(bridge)
    await user.click(await screen.findByRole('button', { name: 'Open project' }))
    const wait = await screen.findByRole('dialog', { name: 'The project is not free yet' })
    expect(within(wait).getByRole('button', { name: /^Ready in \d s$/ })).toBeDisabled()
    await expectNoAxeViolations()
    reply = () =>
      errorReply({
        code: 'persist.recovery',
        message: 'unsaved changes',
        issues: [],
        frames: [{ where: 'project.open', data: { key: 'old-1' } }],
      })
    await screen.findByRole('dialog', { name: 'Restore unsaved changes?' })
    await user.keyboard('{Escape}')
    // opened again: it waits again; its lock renewed meanwhile, so that instance is alive
    reply = () => locked(300)
    await user.click(await screen.findByRole('button', { name: 'Open project' }))
    await screen.findByRole('dialog', { name: 'The project is not free yet' })
    await screen.findByRole('dialog', { name: 'The project is open elsewhere' })
  })

  it('a file of a newer DFYOM says so and offers nothing that changes it (EX2)', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    bridge.setFileChoice({ open: '/p/bracket.dfyom' })
    bridge.handle('project.open', () =>
      errorReply({
        code: 'persist.newer',
        message: 'project schema 2 is newer than this app (1)',
        issues: [],
        frames: [{ where: 'layout.manifest', data: { savedBy: '0.9.1' } }],
      }),
    )
    const { user } = renderApp(bridge)
    await user.click(await screen.findByRole('button', { name: 'Open project' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'bracket.dfyom could not be opened',
    })
    expect(dialog).toHaveTextContent('saved by DFYOM 0.9.1, which is newer than this one')
    expect(within(dialog).queryByRole('button', { name: /Discard|Reset/ })).toBeNull()
  })

  it('Save asks before it replaces a file that changed on disk (EX4)', async () => {
    const bridge = createFakeBridge()
    bridge.bind(fixtureDispatcher('Bracket'))
    bridge.setFileChoice({ save: '/p/Bracket.dfyom' })
    let changed = false
    let keepable = true
    bridge.handle('project.save', (args) => {
      if (changed && (args as { replaceChanged?: boolean }).replaceChanged !== true)
        return errorReply({
          code: 'persist.changed',
          message: 'the project file changed on disk',
          issues: [],
          frames: [
            {
              where: 'save.unchangedFile',
              data: { file: '/p/Bracket.dfyom', modifiedAt: '2026-12-26T10:00:00.000Z', keepable },
            },
          ],
        })
      return ok({
        filePath: '/p/Bracket.dfyom',
        revision: 1,
        savedAt: '',
        sha256: '',
        warnings: [],
      })
    })
    const saveCalls = () => bridge.calls.filter((c) => c.name === 'project.save').map((c) => c.args)
    const { user } = renderApp(bridge)
    await screen.findByRole('button', { name: /^Save/ })
    await user.keyboard('{Control>}s{/Control}')
    await waitFor(() => expect(saveCalls()).toHaveLength(1))
    changed = true
    await user.keyboard('{Control>}{Shift>}s{/Shift}{/Control}')
    const name = '“Bracket.dfyom” changed on disk'
    let dialog = await screen.findByRole('dialog', { name })
    expect(dialog).toHaveTextContent(`keeps a copy of that version in ${APP_NAME}’s save history`)
    await expectNoAxeViolations()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    keepable = false
    await waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull())
    expect(saveCalls()).toHaveLength(2)
    await user.keyboard('{Control>}{Shift>}s{/Shift}{/Control}')
    dialog = await screen.findByRole('dialog', { name })
    expect(dialog).toHaveTextContent('without keeping a copy')
    await user.click(within(dialog).getByRole('button', { name: 'Replace' }))
    await waitFor(() =>
      expect(saveCalls().at(-1)).toEqual({
        target: '/p/Bracket.dfyom',
        confirm: true,
        replaceChanged: true,
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull())
  })

  it('a foreign lock offers to try again now or in 2 minutes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const bridge = createFakeBridge()
      bridge.handle('project.recovery.list', () => ok({ projects: [] }))
      bridge.setFileChoice({ open: '/p/bracket.dfyom' })
      let opens = 0
      bridge.handle('project.open', () => {
        opens++
        return errorReply(
          {
            code: 'persist.locked',
            message: 'the project is open in another instance',
            issues: [],
            frames: [{ where: 'lock.acquire', data: { holder: 'i-2', host: 'other' } }],
          },
          true,
        )
      })
      const { user } = renderApp(bridge)
      await user.click(await screen.findByRole('button', { name: 'Open project' }))
      const dialog = await screen.findByRole('dialog', { name: 'The project is open elsewhere' })
      await user.click(within(dialog).getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(opens).toBe(2))
      await user.click(within(dialog).getByRole('button', { name: 'Retry in 2 min' }))
      expect(within(dialog).getByRole('button', { name: /Retrying in [12]:\d\d/ })).toBeDisabled()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
      })
      await waitFor(() => expect(opens).toBe(3))
    } finally {
      vi.useRealTimers()
    }
  })

  it('saves an untitled project through the save dialog (Ctrl/Cmd+S)', async () => {
    const bridge = createFakeBridge()
    bridge.bind(fixtureDispatcher('Bracket'))
    bridge.setFileChoice({ save: '/p/Bracket.dfyom' })
    bridge.handle('project.save', () => ok({}))
    const { user } = renderApp(bridge)
    await screen.findByText('Not saved yet')
    await user.keyboard('{Control>}s{/Control}')
    await waitFor(() =>
      expect(bridge.calls.find((c) => c.name === 'project.save')?.args).toEqual({
        target: '/p/Bracket.dfyom',
        confirm: true,
      }),
    )
    expect(bridge.saveDialogNames).toEqual(['Bracket'])
  })

  it('New with a project open asks nothing and creates through the window choice (menu too)', async () => {
    const bridge = createFakeBridge()
    bridge.bind(fixtureDispatcher('Bracket'), 'p1', { dirty: true, file: '/p/b.dfyom' })
    // main runs it in a new window: this one keeps its project
    bridge.handle('project.create', () => ok({ key: 'p2', revision: 0, window: 'new' }))
    const openProject = vi.spyOn(bridge.window, 'openProject')
    const { user } = renderApp(bridge)
    await screen.findByText('Unsaved changes')
    // the partless fixture opened the Stock dialog by itself (D45): close it first
    await screen.findByRole('dialog', { name: 'Stock' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    act(() => bridge.emitMenu('project.new'))
    const dialog = await screen.findByRole('dialog', { name: 'New project' })
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(openProject).toHaveBeenCalledWith('project.create', {
      name: 'Untitled',
      unitSystem: 'mm',
    })
    expect(bridge.calls.map((c) => c.name)).not.toContain('project.close')
    expect(document.title).toBe('Bracket — Edited')
  })

  it('Open with a project open goes through the window choice without closing it', async () => {
    const bridge = createFakeBridge()
    bridge.bind(fixtureDispatcher('Bracket'), 'p1', { dirty: true, file: '/p/b.dfyom' })
    bridge.setFileChoice({ open: '/p/other.dfyom' })
    bridge.handle('project.open', () =>
      ok({ key: 'p2', revision: 0, alreadyOpen: false, window: 'new' }),
    )
    const openProject = vi.spyOn(bridge.window, 'openProject')
    renderApp(bridge)
    await screen.findByText('Unsaved changes')
    act(() => bridge.emitMenu('project.open'))
    await waitFor(() =>
      expect(openProject).toHaveBeenCalledWith('project.open', { file: '/p/other.dfyom' }),
    )
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(bridge.calls.map((c) => c.name)).not.toContain('project.close')
    expect(document.title).toBe('Bracket — Edited')
  })

  // UX audit 3 M10 (docs/conventions/ui.md#project-files)
  it('Open project on a model offers to import it: with no project it starts one from the file', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    bridge.handle('project.create', async (args) => {
      bridge.bind(await designDispatcher((args as { name: string }).name, 'mm'), 'p2')
      return ok({ key: 'p2', revision: 0 })
    })
    bridge.handle('design.reference.import', () =>
      ok({ sourceUnit: 'mm', bodies: [{ name: 'tray', triangles: 12, size: [100, 60, 20] }] }),
    )
    const openProject = vi.spyOn(bridge.window, 'openProject')
    const { user } = renderApp(bridge)
    await screen.findByRole('button', { name: 'Import model…' })
    bridge.setFileChoice({ open: '/jobs/tray.stl' })
    act(() => bridge.emitMenu('project.open'))
    const dialog = await screen.findByRole('dialog', { name: 'tray.stl is not a project' })
    expect(openProject).not.toHaveBeenCalledWith('project.open', expect.anything())
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeVisible()
    await user.click(within(dialog).getByRole('button', { name: 'Import as reference…' }))
    expect(await screen.findByRole('dialog', { name: 'Import tray.stl' })).toBeVisible()
    expect(bridge.calls.find((c) => c.name === 'project.create')?.args).toEqual({
      name: 'tray',
      unitSystem: 'mm',
    })
  })

  it('Open project on a drawing with a project open imports it there; a failed open names the file (M10)', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    bridge.handle('project.open', () =>
      errorReply({
        code: 'input.malformed',
        message: 'not a project file',
        issues: [],
        frames: [],
      }),
    )
    const { user, shell } = renderApp(bridge)
    await screen.findByRole('button', { name: 'Import model…' })
    // no project: the error names the file, and there is no project to go back to
    bridge.setFileChoice({ open: '/p/lid.dfyom' })
    act(() => bridge.emitMenu('project.open'))
    const failed = await screen.findByRole('dialog', { name: 'lid.dfyom could not be opened' })
    await user.click(within(failed).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(failed).not.toBeInTheDocument())
    // a project open: a drawing goes to its import
    bridge.bind(fixtureDispatcher('Bracket'), 'p1', { file: '/p/b.dfyom' })
    await screen.findByRole('dialog', { name: 'Stock' })
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    bridge.setFileChoice({ open: '/p/plate.dxf' })
    act(() => bridge.emitMenu('project.open'))
    const offer = await screen.findByRole('dialog', { name: 'plate.dxf is not a project' })
    await user.click(within(offer).getByRole('button', { name: 'Import drawing…' }))
    // the partless project: the drawing waits for the Stock dialog (H1)
    expect(await screen.findByRole('dialog', { name: 'Stock' })).toBeVisible()
    expect(shell.ui.getState().mode).toBe('design')
  })

  it('lists the keyboard shortcuts (Help menu and ?)', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    const { user } = renderApp(bridge)
    await screen.findByRole('heading', { name: 'No project open' })
    act(() => bridge.emitMenu('help.shortcuts'))
    const dialog = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
    expect(within(dialog).getByRole('region', { name: 'Project' })).toHaveTextContent('Save as')
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.keyboard('?')
    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument()
  })

  it('opens Settings from the menu and Ctrl/Cmd+, ; the tooltip and the list show the shortcut', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    const { user } = renderApp(bridge)
    await screen.findByRole('heading', { name: 'No project open' })
    const key = shortcutLabel(',')
    await user.hover(screen.getByRole('button', { name: 'Settings' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent(`Settings${key}`)
    act(() => bridge.emitMenu('app.settings'))
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.keyboard(IS_MAC ? '{Meta>},{/Meta}' : '{Control>},{/Control}')
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    act(() => bridge.emitMenu('help.shortcuts'))
    const list = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
    expect(within(list).getByRole('region', { name: 'Project' })).toHaveTextContent(
      `${key}Settings`,
    )
  })

  it('a file from Finder takes the path of File → Open: the window choice and the lock prompt (U5)', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    const opened: unknown[] = []
    bridge.handle('project.open', (args) => {
      opened.push(args)
      return errorReply(
        {
          code: 'persist.locked',
          message: 'the project is open in another instance',
          issues: [],
          frames: [{ where: 'lock.acquire', data: { holder: 'i-2', host: 'other' } }],
        },
        true,
      )
    })
    const { user } = renderApp(bridge)
    await screen.findByRole('heading', { name: 'No project open' })
    act(() => bridge.emitOpenFile('/p/bracket.dfyom'))
    const dialog = await screen.findByRole('dialog', { name: 'The project is open elsewhere' })
    // no native dialog: the path came from main
    expect(opened).toEqual([{ file: '/p/bracket.dfyom' }])
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(opened).toHaveLength(2))
    expect(opened[1]).toEqual({ file: '/p/bracket.dfyom' })
  })

  it('files handed over together open one after the other (U5)', async () => {
    const bridge = createFakeBridge()
    bridge.handle('project.recovery.list', () => ok({ projects: [] }))
    const order: string[] = []
    let release: (() => void) | undefined
    bridge.handle('project.open', async (args) => {
      const file = (args as { file: string }).file
      order.push(`start ${file}`)
      if (release === undefined) await new Promise<void>((r) => (release = r))
      order.push(`end ${file}`)
      return ok({ key: file, revision: 0, window: 'new' })
    })
    renderApp(bridge)
    await screen.findByRole('heading', { name: 'No project open' })
    act(() => {
      bridge.emitOpenFile('/p/a.dfyom')
      bridge.emitOpenFile('/p/b.dfyom')
    })
    await waitFor(() => expect(order).toEqual(['start /p/a.dfyom']))
    act(() => release?.())
    await waitFor(() =>
      expect(order).toEqual([
        'start /p/a.dfyom',
        'end /p/a.dfyom',
        'start /p/b.dfyom',
        'end /p/b.dfyom',
      ]),
    )
  })
})

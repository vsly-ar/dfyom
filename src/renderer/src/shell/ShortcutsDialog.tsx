// The keyboard shortcut list (`?`, Help → Keyboard shortcuts; ui.md#accessibility).
// Doc: docs/conventions/ui.md#keyboard-shortcuts
import type { JogKeyStyle } from '../../../shared/settings'
import { projectMessages } from '../messages/project'
import { JOG_KEY_LABELS } from '../modes/run/jog-keys'
import { Button, Dialog, DialogClose } from '../ui'
import styles from './AppShell.module.css'
import { useSettings, useUi } from './ShellContext'
import { APPLY_SHORTCUT, IS_MAC, shortcutLabel } from './shortcuts'

const m = projectMessages.shortcuts
const alt = IS_MAC ? '⌥' : 'Alt+'
const shift = IS_MAC ? '⇧' : 'Shift+'

/** The list, grouped as the menu is (whole sentences live in messages; keys are symbols). */
export const SHORTCUTS: readonly { group: keyof typeof m.groups; items: [string, string][] }[] = [
  {
    group: 'file',
    items: [
      [shortcutLabel('N'), m.what.newProject],
      [shortcutLabel('O'), m.what.openProject],
      [shortcutLabel('S'), m.what.save],
      [shortcutLabel('S', { shift: true }), m.what.saveAs],
      [shortcutLabel('I'), m.what.importFile],
      [APPLY_SHORTCUT, m.what.apply],
      [shortcutLabel(','), m.what.settings],
    ],
  },
  {
    group: 'edit',
    items: [
      [shortcutLabel('Z'), m.what.undo],
      [shortcutLabel('Z', { shift: true }), m.what.redo],
      // QoL DF368: the shown mode's Add menu; DF365: a copy of the selected design item
      [shortcutLabel('A', { shift: true }), m.what.add],
      [shortcutLabel('D'), m.what.duplicate],
      ['Esc', m.what.escape],
    ],
  },
  {
    group: 'modes',
    items: [
      [`${shortcutLabel('1')} ${shortcutLabel('2')} ${shortcutLabel('3')}`, m.what.modes],
      // DF228 RL1 (docs/modes/run-layout.md#34-splitter-keys-double-click)
      [shortcutLabel('J'), m.what.dock],
      [shortcutLabel('J', { shift: true }), m.what.dockMaximise],
      ['F6', m.what.regions],
      ['?', m.what.list],
    ],
  },
  {
    group: 'viewport',
    items: [
      ['1 2 3 4', m.what.views],
      [`${shift}1 ${shift}2 ${shift}3`, m.what.oppositeViews],
      ['F', m.what.fit],
      ['D', m.what.measure],
      // hardening DF616: every mode, the Shape Editor too
      ['C', m.what.coordinates],
      // EB4: Design's Edges selection filter
      ['E', m.what.edgeFilter],
      ['← → ↑ ↓', m.what.orbit],
      ['+ −', m.what.zoom],
      // DF335: over any canvas (3D view, Shape Editor, Plan drawing), not the interface
      [`${shortcutLabel('+')} ${shortcutLabel('−')}`, m.what.canvasZoom],
      [shortcutLabel('0'), m.what.canvasFit],
    ],
  },
  {
    group: 'design',
    items: [
      [shortcutLabel('E', { shift: true }), m.what.openShapeEditor],
      [`${alt}↑ ${alt}↓`, m.what.move],
      [`${shift}F10`, m.what.rowMenu],
      [`${alt}drag`, m.what.noSnap],
      [`${shift}drag`, m.what.angleStep],
    ],
  },
  {
    // v0.7 PW5 (docs/plans/proposal-plan-workbench.md#keyboard)
    group: 'plan',
    items: [
      ['W', m.what.canvasView],
      ['[ ]', m.what.stepPass],
      // QoL DF368: the plan → export loop
      [shortcutLabel('G'), m.what.generate],
      [shortcutLabel('E'), m.what.exportGcode],
    ],
  },
  {
    group: 'library',
    items: [
      [shortcutLabel('L', { shift: true }), m.what.openLibrary],
      [`${shortcutLabel('S')} ${APPLY_SHORTCUT}`, m.what.librarySave],
      ['↑ ↓', m.what.libraryList],
    ],
  },
  {
    group: 'fields',
    items: [
      ['Enter', m.what.commit],
      ['Tab', m.what.commitOnly],
      ['Esc', m.what.revert],
      // DF656: in a dialog, Cmd/Ctrl+Enter presses its primary (Apply outside dialogs)
      [APPLY_SHORTCUT, m.what.confirmDialog],
      // DF674: and Enter, with the focus not in a field or on a button
      ['Enter', m.what.confirmDialogEnter],
      ['↑ ↓', m.what.step],
      [shortcutLabel('↓'), m.what.adjust],
      [`${alt}P`, m.what.pick],
      [IS_MAC ? '⌃Space' : 'Ctrl+Space', m.what.references],
    ],
  },
]

/** DF88: the chosen jog hotkey style's keys and Escape (docs/conventions/ui.md#jog-hotkeys). */
export function jogShortcuts(style: JogKeyStyle): [string, string][] {
  const keys: [string, string][] =
    style === 'off'
      ? [['–', m.what.jogOff]]
      : JOG_KEY_LABELS[style].map(([dir, key]) => [key, m.what.jog(dir)])
  return [...keys, ['Esc', m.what.stopJog], ['G', m.what.goTo]]
}

export function ShortcutsDialog(): React.JSX.Element {
  const open = useUi((s) => s.shortcutsOpen)
  const setOpen = useUi((s) => s.setShortcutsOpen)
  const jogKeys = useSettings((s) => s.settings.jogKeys)
  const groups = [...SHORTCUTS, { group: 'runJog' as const, items: jogShortcuts(jogKeys) }]
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={m.title}
      description={m.description}
      footer={
        <DialogClose>
          <Button>{m.close}</Button>
        </DialogClose>
      }
    >
      <div className={styles['shortcuts']}>
        {groups.map((g) => (
          <section key={g.group} aria-label={m.groups[g.group]}>
            <h3 className={styles['shortcutGroup']}>{m.groups[g.group]}</h3>
            <dl className={styles['shortcutList']}>
              {g.items.map(([keys, what]) => (
                <div key={what} className={styles['shortcutRow']}>
                  <dt>
                    <kbd>{keys}</kbd>
                  </dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  )
}

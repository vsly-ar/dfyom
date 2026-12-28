// The keyboard shortcut list (`?`, Help → Keyboard shortcuts; ui.md#accessibility). Hardening
// DF677: the Dock and Machine keys are the ones chosen in Settings › Hotkeys.
// Doc: docs/conventions/ui.md#keyboard-shortcuts
import { chordLabel, JOG_STEP_IDS, type Chord, type HotkeyId } from '../../../shared/hotkeys'
import { projectMessages } from '../messages/project'
import { runMessages } from '../messages/run'
import { jogKeyLabels, type JogKeySet } from '../modes/run/jog-keys'
import { useJogKeySet } from '../modes/run/useJogKeySet'
import { useHotkeyChords } from './app-hotkeys'
import { Button, Dialog, DialogClose } from '../ui'
import styles from './AppShell.module.css'
import { useUi } from './ShellContext'
import { APPLY_SHORTCUT, IS_MAC, shortcutLabel } from './shortcuts'

const m = projectMessages.shortcuts
const alt = IS_MAC ? '⌥' : 'Alt+'
const ctrl = IS_MAC ? '⌘' : 'Ctrl+'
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
      // DF1518: in Run Ctrl/Cmd+Shift+Z goes to work Z zero
      IS_MAC
        ? [shortcutLabel('Z', { shift: true }), m.what.redoNotRun]
        : [`${shortcutLabel('Y')}  ${shortcutLabel('Z', { shift: true })}`, m.what.redo],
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
      ['F6', m.what.regions],
      // DF990: the focus in a dialog, the Jog window or a minimized panel
      [`${alt}← ${alt}→ ${alt}↑ ${alt}↓`, m.what.moveDialog],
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
      [`${ctrl}drag`, m.what.moveOperation],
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
      // SV2: on the Simulation view's focused time scrubber
      ['PgDn PgUp', m.what.simMark],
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
export function jogShortcuts(style: JogKeySet): [string, string][] {
  const keys: [string, string][] =
    style === 'off'
      ? [['–', m.what.jogOff]]
      : jogKeyLabels(style).map(([dir, key]) => [key, m.what.jog(dir)])
  return [...keys, ['Esc', m.what.stopJog], [`G  ${shortcutLabel('G')}`, m.what.goTo]]
}

/**
 * Hardening DF677: the app hotkeys with their chosen keys (Settings › Hotkeys): the dock among the
 * panels, the machine keys in their own group with Pause (`Esc`, fixed).
 */
export function hotkeyShortcuts(chords: Readonly<Record<HotkeyId, Chord>>): {
  readonly dock: [string, string]
  readonly machine: [string, string][]
} {
  const label = (id: HotkeyId) => chordLabel(chords[id], IS_MAC)
  const key = (...ids: HotkeyId[]) => ids.map(label).join('  ')
  // the seven steps as a range while they have their default keys in a row
  const steps = JOG_STEP_IDS.every((id, i) => label(id) === `${IS_MAC ? '⌥' : 'Alt+'}${i + 1}`)
    ? `${label('jogStep1')} … ${label('jogStep7')}`
    : key(...JOG_STEP_IDS)
  return {
    // DF228 RL1 (docs/modes/run-layout.md#34-splitter-keys-double-click)
    dock: [key('dock'), m.what.dock],
    machine: [
      [key('jog'), m.what.jogOverlay],
      [key('start'), m.what.startRun],
      [runMessages.controls.feedHoldShortcut, m.what.pause],
      [key('stop'), m.what.stopMachine],
      [key('goToZero'), m.what.goToZero],
      [key('probeZ'), m.what.probeZ],
      [key('probeStart'), m.what.probeStart],
      [key('home'), m.what.home],
      [key('workPosition'), m.what.workPosition],
      [key('xyZero'), m.what.xyZero],
      [key('checkAlign'), m.what.checkAlign],
      [key('feedDown'), m.what.feedDown],
      [steps, m.what.jogStep],
      [key('jogStepTool'), m.what.jogStepTool],
      [key('jogStepCustom'), m.what.jogStepCustom],
      [key('jogFeedDown', 'jogFeedUp'), m.what.jogFeed],
      [key('zeroX', 'zeroY', 'zeroZ'), m.what.zeroAxis],
      [key('goZeroX', 'goZeroY', 'goZeroZ'), m.what.goZeroAxis],
    ],
  }
}

export function ShortcutsDialog(): React.JSX.Element {
  const open = useUi((s) => s.shortcutsOpen)
  const setOpen = useUi((s) => s.setShortcutsOpen)
  const jogKeys = useJogKeySet()
  const hotkeys = hotkeyShortcuts(useHotkeyChords())
  const groups = [
    ...SHORTCUTS.map((g) =>
      g.group === 'modes'
        ? { ...g, items: [...g.items.slice(0, 1), hotkeys.dock, ...g.items.slice(1)] }
        : g,
    ),
    { group: 'machine' as const, items: hotkeys.machine },
    { group: 'runJog' as const, items: jogShortcuts(jogKeys) },
  ]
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

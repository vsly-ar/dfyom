// The jog overlay (hardening DF677, HK2): `Ctrl/Cmd+J` (View › Jog) in every mode opens a small
// floating panel with the position, the jog pad, Stop, Go to work zero and Probe Z, over any mode
// and over a dialog without a jog pad (which stays open: a click here never closes it,
// `inJogOverlay`). It is a non-modal Radix dialog: opening gives it the focus, so the jog keys jog
// at once; `Ctrl/Cmd+J` again, Escape or its close button close it and give the focus back. Escape
// while the machine jogs stops the jog first and keeps it open. The jog gate is the navigator
// pad's (`runGates().jog`): not while a program streams, is held or waits at a program pause, nor
// during an automated move; and not while Go to is open (DF128); the pad says why. Outside Run its
// jog keys jog only with the focus inside it (Design's and Plan's letters stay theirs).
// Doc: docs/conventions/ui.md#jog-overlay-df677, docs/plans/proposal-hotkeys.md#jog-overlay
import { useId, useRef } from 'react'
import type { ProjectDoc } from '../../../../core/project/document'
import { runMessages } from '../../messages/run'
import { useUi } from '../../shell/ShellContext'
import { useHotkey } from '../../shell/app-hotkeys'
import { FloatingPanel, FloatingPanelTitle, Icon, IconButton, MOVE_HANDLE } from '../../ui'
import { Dro } from './Dro'
import { JogPad, useJogControls } from './JogPad'
import { isConnected, runGates } from './machine-state'
import { ProbeZButton, usePlateThickness } from './ProbeZButton'
import { useRun, useRunStore, useRunUnits } from './run-store'
import { RunInfoScope } from './RunInfoScope'
import { GoToWorkZero } from './RunNavigator'
import { RunStop } from './RunStop'
import { useManualControl } from './RunToolPanels'
import {
  jobAllowsJog,
  jogHotkeysActive,
  useGoToOptions,
  useJogHotkeyListener,
} from './useJogHotkeys'
import { useJogGuardSync } from './useJogGuardSync'
import { useJogKeySet } from './useJogKeySet'
import styles from './Run.module.css'

const m = runMessages.jogOverlay

export function JogOverlay({ doc }: { doc: ProjectDoc | undefined }): React.JSX.Element {
  const open = useUi((s) => s.jogOverlayOpen)
  const setOpen = useUi((s) => s.setJogOverlayOpen)
  const jogging = useRun((s) => s.status.state.startsWith('Jog'))
  return (
    <FloatingPanel
      open={open}
      onOpenChange={setOpen}
      className={styles['jogOverlay']}
      remember="jog"
      onEscapeKeyDown={(e) => {
        // Escape stops the jog (the jog keys' listener); a second one closes
        if (jogging) e.preventDefault()
      }}
    >
      <RunInfoScope>
        <OverlayBody doc={doc} onClose={() => setOpen(false)} />
      </RunInfoScope>
    </FloatingPanel>
  )
}

function OverlayBody({
  doc,
  onClose,
}: {
  doc: ProjectDoc | undefined
  onClose: () => void
}): React.JSX.Element {
  const store = useRunStore()
  const a = store.getState()
  const mode = useUi((s) => s.mode)
  const status = useRun((s) => s.status)
  const pending = useRun((s) => s.pending)
  const goToOpen = useRun((s) => s.goTo !== undefined)
  const units = useRunUnits(doc)
  const controls = useJogControls(doc)
  const keys = useJogKeySet()
  const plate = usePlateThickness(doc)
  const manual = useManualControl(doc)
  const options = useGoToOptions()
  const jogKey = useHotkey('jog')
  const gates = runGates(status, { planChosen: !manual })
  const jogWhy = gates.jog ?? (goToOpen ? m.goToOpen : null)
  const reasonId = useId()
  const zeroWhyId = useId()
  const body = useRef<HTMLDivElement>(null)
  // outside Run the Run mode's hotkey hook is not mounted: the overlay's own, inside it only
  const outsideRun = mode !== 'run'
  useJogHotkeyListener({
    style: outsideRun ? keys : 'off',
    active: outsideRun && !goToOpen && jogHotkeysActive(status, keys),
    canStop: outsideRun && isConnected(status) && jobAllowsJog(status),
    jogging: status.state.startsWith('Jog'),
    controls,
    // the panel itself (it has the focus on opening) and all inside it
    within: () => body.current?.closest('[data-jog-overlay]') ?? null,
  })
  return (
    <div ref={body} className={styles['jogOverlayBody']}>
      {outsideRun ? <GuardSync /> : null}
      <div className={styles['jogOverlayHead']} {...MOVE_HANDLE}>
        <FloatingPanelTitle className={styles['jogOverlayTitle']}>{m.title}</FloatingPanelTitle>
        <IconButton
          label={m.close}
          shortcut={jogKey.shortcut}
          icon={<Icon name="close" />}
          onClick={onClose}
        />
      </div>
      <Dro status={status} units={units} />
      <JogPad controls={controls} disabledReason={jogWhy} reasonId={reasonId} hintShown={false} />
      <div className={styles['jogOverlayActions']}>
        <RunStop />
        <GoToWorkZero
          status={status}
          units={units}
          options={options}
          onGoTo={() => a.openGoTo({ frame: 'work', axis: 'x', zero: 'xy' })}
        />
        <ProbeZButton
          doc={doc}
          thickness={plate}
          gate={gates.workZero}
          reasonId={zeroWhyId}
          units={units}
          busy={pending.includes('run.machine.probeZ')}
          hint={false}
          onProbe={(t, over) => void a.probeZ(t, over)}
        />
        {gates.workZero === null ? null : (
          <span id={zeroWhyId} hidden>
            {gates.workZero}
          </span>
        )}
      </div>
    </div>
  )
}

/** DF133 RW3: the jog guard's setup, kept current outside Run (Run mode keeps it itself). */
function GuardSync(): null {
  useJogGuardSync()
  return null
}

// DF1572: Start run? shows, before Start is pressed, that Z0 is on another surface than the first
// tool needs, or on one not known, for a run that does not wait at that tool: both surfaces and the
// way to a new Z zero. What the host would refuse blocks Start, by the host's own rule
// (`startZeroOther`); a zero on a higher surface is only said.
// Doc: docs/modes/z-reference.md#before-start-is-pressed-df1572
import { useRef } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import type { RunStatus } from '../../../../core/run/service'
import { startZeroOther } from '../../../../core/run/zero-level'
import { runMessages, runTip } from '../../messages/run'
import { findHotkeyButton } from '../../shell/app-hotkeys'
import { useUi } from '../../shell/ShellContext'
import { Button, Icon, LabelInfo } from '../../ui'
import { formatLength, zeroToolNames } from './machine-state'
import { useRunStore, type PreflightCheck } from './run-store'
import styles from './Run.module.css'

const m = runMessages.preflight

type StartZero = NonNullable<ReturnType<typeof startZeroOther>>

/** Against the live status: a zero set meanwhile counts at once. */
export const startZeroOf = (
  check: PreflightCheck | undefined,
  status: RunStatus,
): StartZero | undefined =>
  check?.state === 'done' ? startZeroOther(check.zeroNeeded, status) : undefined

/** Why Start waits for it; null: the host takes it. */
export const startZeroGate = (zero: StartZero | undefined): string | null =>
  zero?.refused !== true ? null : zero.other?.level === undefined ? m.zeroUnknown : m.zeroOther

/** Closes the dialog and goes to "Set Z to zero" in the Position panel. */
export function useSetZZero(): {
  readonly onSetZ: () => void
  readonly onCloseAutoFocus: (e: Event) => void
} {
  const store = useRunStore()
  const showInspector = useUi((s) => s.showInspector)
  const asked = useRef(false)
  return {
    onSetZ: () => {
      asked.current = true
      showInspector()
      store.getState().setPreflightOpen(false)
    },
    onCloseAutoFocus: (e) => {
      if (!asked.current) return
      asked.current = false
      const button = findHotkeyButton('zeroZ')
      if (button === undefined) return
      e.preventDefault()
      button.focus()
    },
  }
}

export function StartZeroNotice({
  id,
  zero,
  units,
  onSetZ,
}: {
  id?: string
  zero: StartZero
  units: UnitSystem
  onSetZ: () => void
}): React.JSX.Element {
  const { other, refused, tool } = zero
  const unit = runMessages.dro.units[units]
  const surfaceTitle = other?.level === undefined ? m.zeroUnknown : m.zeroOther
  const title = other === undefined ? m.zeroTool : surfaceTitle
  const by = formatLength(Math.abs((other?.level ?? 0) - (other?.needed ?? 0)), units)
  const surfaceHint =
    other?.level === undefined
      ? m.zeroUnknownHint
      : refused
        ? m.zeroTooDeep(by, unit)
        : m.zeroTooHigh(by, unit)
  const hint = [
    ...(other === undefined ? [] : [surfaceHint]),
    ...(tool === undefined ? [] : [m.zeroToolHint]),
  ].join(' ')
  const names = tool === undefined ? undefined : zeroToolNames(tool.set, tool.needed, units)
  return (
    <div
      {...(id === undefined ? {} : { id })}
      role={refused ? 'alert' : 'note'}
      className={styles['notice']}
      data-tone={refused ? 'danger' : 'warning'}
      data-start-zero={refused ? 'refused' : other === undefined ? 'tool' : 'higher'}
    >
      <Icon name={refused ? 'error' : 'warning'} />
      <div>
        <LabelInfo label={runMessages.about(title)} info={runTip('workZero', hint)}>
          <strong>{title}</strong>
        </LabelInfo>
        <dl className={styles['facts']}>
          {other === undefined ? null : (
            <>
              <dt>{m.zeroOn}</dt>
              <dd>{other.surface ?? m.zeroNotKnown}</dd>
              <dt>{m.zeroNeeds}</dt>
              <dd>{other.neededSurface}</dd>
            </>
          )}
          {names === undefined ? null : (
            <>
              <dt>{m.zeroSetWith}</dt>
              <dd>{names[0]}</dd>
              <dt>{m.zeroFirstTool}</dt>
              <dd>{names[1]}</dd>
            </>
          )}
        </dl>
        <div className={styles['buttons']}>
          <Button size="sm" icon={<Icon name="work-zero" />} onClick={onSetZ}>
            {m.setZZero}
          </Button>
        </div>
      </div>
    </div>
  )
}

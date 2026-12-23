// Run's Console tab (hardening DF1205): one line to the controller, its answer in the log above.
// What a line does is named in a row over the input and sent by a second Enter; the app's own lines
// show with "Show all". The host decides what may go out; this only shows it.
// Doc: docs/modes/run-console.md#ui
import { useEffect, useMemo, useRef, useState } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import type { ConsoleEffect } from '../../../../core/run/console-effect'
import { classifyConsoleLine } from '../../../../core/run/console-line'
import { consoleMessages as m } from '../../messages/console'
import { runMessages, runTip } from '../../messages/run'
import { useSettings } from '../../shell/ShellContext'
import { Button, FieldInput, Icon, Info, Switch } from '../../ui'
import { ownEffects } from '../../../../core/run/console-effect'
import { useConsole, useConsoleStore, type ConsoleRow } from './console-store'
import { consoleGate, formatLength, isConnected, withMinus } from './machine-state'
import { mayGo, MoveGuardFinding, useGoAnyway, useMoveGuard } from './MoveGuardFinding'
import { ReasonChip, useReasons } from './ReasonChip'
import { useRun, useRunStore } from './run-store'
import { offsetText } from './WorkOffsetNotice'
import styles from './ConsolePanel.module.css'

const AXES = ['X', 'Y', 'Z'] as const
type Vec3 = readonly [number, number, number]

/** `X 10.000 → 60.000`: the axes that differ. */
function change(from: Vec3, to: Vec3, units: UnitSystem): string {
  const shown = (v: number) => withMinus(formatLength(v, units))
  const parts = AXES.flatMap((a, i) =>
    Math.abs(to[i]! - from[i]!) < 5e-4 ? [] : [`${a} ${shown(from[i]!)} → ${shown(to[i]!)}`],
  )
  return parts.length === 0 ? m.effects.same : parts.join(' ')
}

export function effectText(e: ConsoleEffect, units: UnitSystem): string {
  switch (e.kind) {
    case 'move': {
      const work = (v: Vec3): Vec3 => [v[0] - e.offset[0], v[1] - e.offset[1], v[2] - e.offset[2]]
      return m.effects.move(
        change(work(e.from), work(e.to), units),
        e.code === 'jog' ? '$J' : e.code,
        e.feed === undefined ? undefined : `F ${formatLength(e.feed, units).replace(/\.?0+$/, '')}`,
        e.spindleOff === true,
      )
    }
    case 'zero':
      return m.effects.zero(e.system, change(e.from, e.to, units))
    case 'offset':
      return m.effects[e.which](change(e.from, e.to, units))
    case 'spindle':
      return e.turn === 'off'
        ? m.effects.spindleOff
        : m.effects.spindleOn(e.turn === 'cw' ? 'M3' : 'M4', String(e.rpm))
    case 'coolant':
      return e.code === 'M9' ? m.effects.coolantOff : m.effects.coolantOn(e.code)
    case 'setting':
      return m.effects.setting(e.n, e.from === undefined ? '?' : String(e.from), String(e.to))
    case 'home':
      return m.effects.home(e.axis)
    case 'unlock':
      return m.effects.unlock
  }
}

function Row({ row }: { row: ConsoleRow }): React.JSX.Element {
  return (
    <div className={styles['row']} data-from={row.from}>
      <div className={styles['sent']}>{row.line}</div>
      {row.refused !== undefined ? (
        <div className={styles['refused']}>
          {m.notSent}
          <Info label={m.refusedAbout} testId="console-refused">
            {runTip('console', row.refused)}
          </Info>
        </div>
      ) : (
        row.replies?.map((r, i) =>
          row.error !== undefined && i === row.replies!.length - 1 ? (
            <div key={i} className={styles['failed']}>
              {r}
              <Info label={m.errorAbout(row.error.code)} testId="console-error">
                {runTip('console', row.error.text)}
              </Info>
            </div>
          ) : (
            <div key={i} className={styles['reply']}>
              {r}
            </div>
          ),
        )
      )}
    </div>
  )
}

export function ConsolePanel(props: { units: UnitSystem }): React.JSX.Element {
  const store = useConsoleStore()
  const a = store.getState()
  const status = useRun((s) => s.status)
  const { units } = props
  const run = useRunStore()
  const restoring = useRun((s) => s.pending.includes('run.workOffset.clear'))
  const advanced = useSettings((s) => s.settings.advancedUser)
  const all = useConsole((s) => s.rows)
  const showAll = useConsole((s) => s.showAll)
  const pending = useConsole((s) => s.pending)
  const busy = useConsole((s) => s.busy)
  const [text, setText] = useState('')
  // where ↑ and ↓ are in the history; undefined: at the line being typed
  const [at, setAt] = useState<number | undefined>(undefined)
  const log = useRef<HTMLDivElement>(null)
  const gate = consoleGate(status)
  const { reasons, reasonId } = useReasons([gate])
  const rows = useMemo(() => (showAll ? all : all.filter((r) => r.from === 'user')), [all, showAll])
  const preview = useMemo(() => {
    if (pending !== undefined || text.trim() === '') return []
    const line = classifyConsoleLine(text)
    return line.isErr() ? [] : ownEffects(line.unwrap())
  }, [pending, text])
  const shown = pending?.effects ?? preview
  // the workholding guard, as for Go to: a contact needs its own tick
  const move = pending?.effects.find((e) => e.kind === 'move')
  const points = move?.kind === 'move' ? [...(move.via ?? []), move.to] : []
  const { finding } = useMoveGuard(status.mpos, points)
  const [anyway, setAnyway] = useGoAnyway(JSON.stringify([pending?.line, points]))
  const guard = { finding, pastOnce: false }
  const moving = isConnected(status) && status.console === true
  const holding = /^(Hold|Door)/.test(status.state)
  const o = isConnected(status) ? status.workOffset : undefined
  const left = [
    ...(isConnected(status) ? (status.leftModes ?? []) : []),
    ...(o?.g92 === undefined ? [] : [`G92 ${offsetText(o.g92, units)}`]),
    ...(o?.toolLength === undefined ? [] : [`G43.1 ${offsetText(o.toolLength, units)}`]),
  ]

  // the newest row stays in sight unless the operator scrolled up
  const last = rows.at(-1)
  useEffect(() => {
    const el = log.current
    if (el === null) return
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTop = el.scrollHeight
  }, [last])

  const type = (value: string): void => {
    setText(value)
    setAt(undefined)
    if (pending !== undefined) a.cancel()
  }
  const submit = async (): Promise<void> => {
    if (text.trim() === '' || !mayGo(guard, anyway)) return
    const waits = pending !== undefined && pending.line === text ? pending.effects : undefined
    if ((await a.send(text, waits, advanced)) === 'sent') {
      // only the line that went out: the operator may have typed on
      setText((now) => (now === text ? '' : now))
      setAt(undefined)
    }
  }
  const recall = (step: -1 | 1): void => {
    const lines = store.getState().history
    if (lines.length === 0) return
    const next = Math.max(0, Math.min(lines.length, (at ?? lines.length) + step))
    if (pending !== undefined) a.cancel()
    setAt(next === lines.length ? undefined : next)
    setText(lines[next] ?? '')
  }

  return (
    <div className={styles['console']} data-run-tab="console">
      <div className={styles['header']}>
        <ReasonChip reasons={reasons} live={false} />
        <Info label={m.about} testId="console-info">
          {runTip('console', m.tip)}
        </Info>
        <Switch label={m.showAll} checked={showAll} onCheckedChange={a.setShowAll} />
      </div>
      {/* a scroll region is focusable, so the keyboard can scroll it */}
      <div
        ref={log}
        className={styles['log']}
        role="log"
        aria-label={m.log}
        aria-live="polite"
        tabIndex={0}
      >
        {rows.map((r) => (
          <Row key={r.id} row={r} />
        ))}
      </div>
      {left.length === 0 ? null : (
        <div className={styles['left']} role="group" aria-label={m.left} data-console-left="">
          {left.map((x) => (
            <span key={x} className={styles['chip']}>
              {x}
            </span>
          ))}
          <Button
            size="sm"
            disabled={gate !== null || status.state !== 'Idle' || busy || restoring}
            onClick={() => void run.getState().clearWorkOffset()}
          >
            {m.restore}
          </Button>
          <Info label={m.restoreAbout} testId="console-restore">
            {runTip('console', m.restoreTip)}
          </Info>
        </div>
      )}
      {shown.length === 0 ? null : (
        <div
          className={styles['pending']}
          data-console-effects=""
          {...(pending === undefined ? { 'data-preview': '' } : { role: 'status' })}
        >
          <span className={styles['effects']}>
            {pending?.changed === true ? <Icon name="warning" label={m.changed} /> : null}
            {shown.map((e, i) => (
              <span key={i}>{effectText(e, units)}</span>
            ))}
          </span>
          {pending === undefined ? null : (
            <>
              <Button
                size="sm"
                disabled={gate !== null || busy || !mayGo(guard, anyway)}
                onClick={() => void submit()}
              >
                {m.send}
              </Button>
              <Button size="sm" variant="ghost" onClick={a.cancel}>
                {m.cancel}
              </Button>
            </>
          )}
        </div>
      )}
      <MoveGuardFinding
        id="console-guard"
        text={
          finding === undefined
            ? undefined
            : runMessages.guard.blocked(
                finding.item,
                runMessages.guard.part[finding.hit.contact.part],
              )
        }
        guard={guard}
        anyway={anyway}
        onAnyway={setAnyway}
      />
      {moving ? (
        <div className={styles['pending']} role="group" aria-label={m.waiting}>
          <span className={styles['effects']}>{m.waiting}</span>
          <Button size="sm" onClick={() => void a.send(holding ? '~' : '!')}>
            {holding ? m.resume : m.hold}
          </Button>
          <Button size="sm" variant="danger" onClick={() => void run.getState().stop()}>
            {m.stop}
          </Button>
        </div>
      ) : null}
      <form
        className={styles['entry']}
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <FieldInput
          aria-label={m.input}
          aria-describedby={reasonId(gate)}
          autoComplete="off"
          disabled={gate !== null}
          value={text}
          onChange={(e) => type(e.currentTarget.value)}
          onPaste={(e) => {
            // the box would join the lines into one: refused as they are, nothing changed
            const pasted = e.clipboardData.getData('text').trim()
            if (!/[\r\n\u0085\u2028\u2029]/.test(pasted)) return
            e.preventDefault()
            a.refuse(pasted)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              recall(e.key === 'ArrowUp' ? -1 : 1)
            } else if (e.key === 'Escape' && pending !== undefined) {
              // only the waiting line: never the shell's Esc as well
              e.preventDefault()
              e.stopPropagation()
              a.cancel()
            }
          }}
        />
      </form>
    </div>
  )
}

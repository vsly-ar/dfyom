// Run an external gCode file (hardening DF93): the inspector's file section ("Run gCode file…",
// the recent files, the loaded file's card with its tool changes, extent, warnings and refusals)
// and the file's pre-flight dialog. The run is `run.job.start { file }` (run-store `startRun`).
// Doc: docs/modes/run.md#run-an-external-g-code-file-df93, docs/conventions/ui.md#run-mode-safety-ui
import { useEffect, useId, useRef } from 'react'
import type { UnitSystem } from '../../../../core/project/document'
import type { FileIssue, PreparedGcodeFile } from '../../../../core/run/gcode-file'
import { runMessages, runTip } from '../../messages/run'
import {
  Button,
  Dialog,
  DialogClose,
  ErrorMessage,
  Icon,
  Info,
  LabelInfo,
  Tooltip,
  TruncatedText,
} from '../../ui'
import {
  LaserFileNotice,
  LaserPowerRow,
  LaserSafetyList,
  laserGate,
  useLaserSafety,
} from './LaserHead'
import { BeamZeroRow } from './LaserAim'
import { limitsGate } from './LimitsNotice'
import { formatLength, runGates } from './machine-state'
import { useRun, useRunStore, useRunUnits, type RunFileView, useStarting } from './run-store'
import { findingsGate, PreflightBlocker, startRefusal } from './PreflightBlocker'
import { firstQuestion, startStatus } from './start-status'
import { Asked, StartLabel, StartStatusLine, useStartStatus } from './StartStatus'
import { useSetZZero } from './StartZero'
import { SoftLimitsRow } from './RunDialogs'
import { OutlineRow } from './OutlineTraceDialog'
import { RunDialogFooter } from './RunStop'
import { PieceChoice } from './PieceChoice'
import { StartAtSection, usePreflightStart } from './StartAt'
import { PreflightZeroMoved } from './ZeroDiffers'
import { AirPassSettings, CutFindings, RunKindChoice } from './AirPass'
import { useMachineOverrideLimits } from './OverridesSection'
import styles from './Run.module.css'

const m = runMessages.file
/** Issues listed per kind before "and n more". */
const SHOWN_ISSUES = 5

/** The inspector's file section: the open button and recent files, or the loaded file's card. */
export function RunFileSection({ idle }: { idle: boolean }): React.JSX.Element {
  const store = useRunStore()
  const file = useRun((s) => s.file)
  const recent = useRun((s) => s.recentFiles)
  const a = store.getState()
  useEffect(() => {
    void store.getState().refreshRecentFiles()
  }, [store])
  return (
    <div className={styles['fileSection']}>
      {file === undefined ? null : <FileCard file={file} idle={idle} />}
      {file === undefined && idle ? (
        <>
          {/* DF228: what it opens is behind the (i) */}
          <div className={styles['buttons']}>
            <Button icon={<Icon name="open" />} onClick={() => void a.openFile()}>
              {m.open}
            </Button>
            <Info label={runMessages.about(m.facts)} align="start" testId="run-file-info">
              {runTip('file', m.openHint)}
            </Info>
          </div>
          {recent.length === 0 ? null : (
            <nav aria-label={m.recent}>
              <h4 className={styles['sectionTitle']}>{m.recent}</h4>
              <ul className={styles['recentFiles']}>
                {recent.map((path) => (
                  <li key={path}>
                    <Tooltip content={path}>
                      <Button size="sm" variant="ghost" onClick={() => void a.openFile(path)}>
                        {path.split(/[\\/]/).pop()}
                      </Button>
                    </Tooltip>
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </>
      ) : null}
    </div>
  )
}

function FileCard({ file, idle }: { file: RunFileView; idle: boolean }): React.JSX.Element {
  const store = useRunStore()
  const units = useRunUnits(undefined)
  const a = store.getState()
  return (
    <div className={styles['fileCard']} data-state={file.state}>
      {/* DF228: a file that cannot be read is one banner, its title naming the file (no
          "File …" line above it and no frame around it); the reason is behind its (i) */}
      {file.state === 'failed' ? (
        <ErrorMessage error={file.error} title={m.failed(file.name)} />
      ) : (
        <TruncatedText as="p" className={styles['runOf']} full={file.path}>
          {m.runOf(file.name)}
        </TruncatedText>
      )}
      {file.state === 'loading' ? <p className={styles['hint']}>{m.loading(file.name)}</p> : null}
      {file.state === 'ready' ? <FileFacts prepared={file.prepared} units={units} /> : null}
      {idle ? (
        <Button
          size="sm"
          variant="ghost"
          icon={<Icon name="close" />}
          onClick={() => a.closeFile()}
        >
          {m.close}
        </Button>
      ) : null}
    </div>
  )
}

/** What puts the refused lines right: a surface depth that cannot be read is no work of a CAM post. */
const fixHint = (refusals: readonly FileIssue[]): string => {
  const depth = refusals.filter((r) => r.rule === 'zeroLevel').length
  if (depth === 0) return m.refusalsFixHint
  return depth === refusals.length ? m.exportAgainHint : `${m.exportAgainHint} ${m.refusalsFixHint}`
}

/** Lines, units, tool changes, extent, warnings and refusals of a prepared file. */
export function FileFacts({
  prepared,
  units,
}: {
  prepared: PreparedGcodeFile
  units: UnitSystem
}): React.JSX.Element {
  const unit = runMessages.dro.units[units]
  return (
    <>
      <dl className={styles['facts']}>
        <dt>{m.lines}</dt>
        <dd className={styles['mono']}>{prepared.lines.length.toLocaleString('en-GB')}</dd>
        <dt>{m.units}</dt>
        <dd>{m.unitNames[prepared.units ?? 'unknown']}</dd>
        <dt>{m.toolChanges}</dt>
        <dd>
          {prepared.toolChanges.length === 0 ? (
            m.noToolChanges
          ) : (
            <ol className={styles['tools']}>
              {prepared.toolChanges.map((t) => (
                <li key={t.line}>{m.toolChange(t.n, t.name)}</li>
              ))}
            </ol>
          )}
        </dd>
        <dt>{m.extent}</dt>
        <dd className={styles['mono']}>
          {prepared.extent.map((e, i) =>
            e === undefined ? null : (
              <div key={i}>
                {m.extentAxis(
                  'XYZ'[i] ?? '',
                  formatLength(e.min, units),
                  formatLength(e.max, units),
                  unit,
                )}
              </div>
            ),
          )}
        </dd>
      </dl>
      {prepared.refusalCount > 0 ? (
        <div className={styles['notice']} data-tone="danger" role="alert">
          <Icon name="warning" />
          <div>
            <LabelInfo
              label={runMessages.about(m.refusals(prepared.refusalCount))}
              info={runTip('file', fixHint(prepared.refusals))}
              className={styles['why']}
            >
              {m.refusals(prepared.refusalCount)}
            </LabelInfo>
            <IssueList issues={prepared.refusals} total={prepared.refusalCount} />
          </div>
        </div>
      ) : null}
      {prepared.warnings.length > 0 ? (
        <div className={styles['notice']} data-tone="warning" role="note">
          <Icon name="info" />
          <div>
            <p className={styles['why']}>{m.warnings}</p>
            <IssueList issues={prepared.warnings} total={prepared.warnings.length} />
          </div>
        </div>
      ) : null}
    </>
  )
}

function IssueList({
  issues,
  total,
}: {
  issues: readonly FileIssue[]
  total: number
}): React.JSX.Element {
  const shown = issues.slice(0, SHOWN_ISSUES)
  return (
    <ul className={styles['findings']}>
      {shown.map((i) => (
        <li key={`${i.line}-${i.rule}`}>{m.issue(i.line, i.message)}</li>
      ))}
      {total > shown.length ? <li>{m.more(total - shown.length)}</li> : null}
    </ul>
  )
}

/** The pre-flight of a file run: the file, target, work zero and the soft-limit check. */
export function FilePreflightDialog({
  file,
}: {
  file: Extract<RunFileView, { state: 'ready' }>
}): React.JSX.Element {
  const store = useRunStore()
  const open = useRun((s) => s.preflightOpen)
  const status = useRun((s) => s.status)
  const settingsCheck = useRun((s) => s.settingsCheck)
  const units = useRunUnits(undefined)
  const whyId = useId()
  const startId = useId()
  const p = runMessages.preflight
  const serial = status.connection.target === 'serial'
  const realGate =
    serial && settingsCheck !== undefined && !settingsCheck.matches ? p.fileSettingsMismatch : null
  const refused = file.prepared.refusalCount > 0 ? m.refusals(file.prepared.refusalCount) : null
  const underWay = useStarting()
  const machineGate =
    runGates(status, { planChosen: true, starting: underWay }).start ??
    limitsGate(status) ??
    laserGate(status) ??
    realGate ??
    refused
  const checkKey = `file|${file.path}|${status.workZero.join(',')}`
  const canCheck = open && machineGate === null
  // DF129 RC3 (Q170): a file may start at a line too
  // docs/modes/run-air-pass.md#files-ap2
  const runKind = useRun((s) => s.runKind)
  const airLift = useRun((s) => s.airLift)
  const airStockTop = useRun((s) => s.airStockTop)
  const airLowLift = useRun((s) => s.airLowLift)
  const air = runKind === 'airPass'
  const byHand = useMachineOverrideLimits(undefined).spindleControl === 'manual'
  const start = usePreflightStart(
    checkKey,
    undefined,
    canCheck,
    undefined,
    air ? { lift: airLift, stockTop: airStockTop } : undefined,
  )
  const { current } = start
  const setZ = useSetZZero()
  const safety = useLaserSafety(current, open)
  const passed = current?.state === 'done' && current.findings.length === 0
  const blocker = machineGate ?? findingsGate(current, status)
  const question = firstQuestion([
    [start.asks?.ask ?? 'line', start.asks?.text ?? null],
    [
      'lift',
      air && current?.state === 'done' && current.airPass?.low === true && !airLowLift
        ? runMessages.airPass.lowGate
        : null,
    ],
    [
      'uncut',
      current?.state === 'done' && current.uncut !== undefined ? runMessages.piece.uncutGate : null,
    ],
    ['laser', safety.gate],
  ])
  const gate = blocker ?? question
  const startable =
    gate === null &&
    passed &&
    start.ready &&
    // the check is the one of what starts
    (current.airPass !== undefined) === air
  const shown = useStartStatus(
    startStatus({
      starting: false,
      refusal:
        refused !== null && blocker === refused
          ? { label: p.reason.file, tone: 'danger' }
          : startRefusal(blocker, current, units),
      question,
      passed: startable,
      checking: air ? p.checksAir : start.line === undefined ? p.checksProgram : p.checksLine,
    }),
    open,
  )
  const canStart = shown.status.kind === 'ready'
  const startRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const active = document.activeElement
    if (canStart && (active === cancelRef.current || active === document.body))
      startRef.current?.focus()
  }, [canStart])
  const a = store.getState()
  const timeScale = status.connection.timeScale
  return (
    <Dialog
      open={open}
      onOpenChange={a.setPreflightOpen}
      title={p.title}
      description={p.description}
      onCloseAutoFocus={setZ.onCloseAutoFocus}
      footer={
        <RunDialogFooter>
          <StartStatusLine id={startId} shown={shown} refusalId={whyId} />
          <DialogClose>
            <Button ref={cancelRef} {...(canStart ? {} : { autoFocus: true })}>
              {p.cancel}
            </Button>
          </DialogClose>
          <Button
            ref={startRef}
            variant="primary"
            icon={<Icon name="run" />}
            disabled={!canStart}
            {...(canStart
              ? { autoFocus: true }
              : { 'aria-describedby': shown.status.kind === 'refusal' ? whyId : startId })}
            onClick={() =>
              void a.startRun(
                undefined,
                undefined,
                start.at,
                air
                  ? { airPass: { lift: airLift, stockTop: airStockTop, lowLift: airLowLift } }
                  : undefined,
              )
            }
          >
            <StartLabel busy={shown.busyShown}>
              {air
                ? start.at === undefined
                  ? runMessages.airPass.start
                  : runMessages.airPass.startAtLine(start.at.fromLine)
                : start.at !== undefined
                  ? serial
                    ? runMessages.startAt.startMachineAtLine(start.at.fromLine)
                    : runMessages.startAt.startAtLine(start.at.fromLine)
                  : serial
                    ? p.startMachine
                    : p.startSimulation}
            </StartLabel>
          </Button>
        </RunDialogFooter>
      }
    >
      <PreflightBlocker
        id={whyId}
        blocker={blocker}
        check={current}
        status={status}
        units={units}
        onSetZ={setZ.onSetZ}
      />
      {runKind === undefined ? null : <RunKindChoice />}
      {air ? (
        <Asked id={startId} ask="lift">
          <AirPassSettings check={current} units={units} manualSpindle={byHand} ofFile />
        </Asked>
      ) : null}
      <Asked id={startId} ask="line">
        <StartAtSection current={current} units={units} />
      </Asked>
      <Asked id={startId} ask="piece">
        <PieceChoice units={units} />
      </Asked>
      <PreflightZeroMoved check={current} now={status.workZero} units={units} />
      {serial && !air ? (
        <div className={styles['notice']} role="note">
          <Icon name="info" />
          <div>
            <p className={styles['why']}>{p.airCut}</p>
          </div>
        </div>
      ) : null}
      {current?.state === 'done' && current.laserFile === true && !air ? <LaserFileNotice /> : null}
      <Asked id={startId} ask="laser">
        <LaserSafetyList safety={safety} />
      </Asked>
      <dl className={styles['facts']}>
        <dt>{p.file}</dt>
        <TruncatedText as="dd" full={file.path}>
          {file.name}
        </TruncatedText>
        <dt>{p.target}</dt>
        <dd>
          {serial && status.connection.port !== undefined
            ? p.serialTarget(status.connection.port.path, status.connection.port.baud)
            : p.virtualTarget(runMessages.timeScale(timeScale))}
        </dd>
        <dt>{p.workZero}</dt>
        <dd className={styles['mono']}>
          {status.workZero.map((v) => formatLength(v, units)).join(' · ')}{' '}
          {runMessages.dro.units[units]}
        </dd>
        <LaserPowerRow status={status} />
        <BeamZeroRow
          plan={undefined}
          setupId={undefined}
          laser={current?.state === 'done' && current.laser !== undefined}
        />
        <dt>{p.softLimits}</dt>
        <dd aria-live="polite">
          <SoftLimitsRow
            check={current}
            units={units}
            waits={!canCheck || blocker === p.noWorkZero}
          />
          {air ? <CutFindings check={current} units={units} /> : null}
        </dd>
        <OutlineRow check={current} gate={machineGate} clearance={undefined} units={units} />
      </dl>
      <FileFacts prepared={file.prepared} units={units} />
    </Dialog>
  )
}

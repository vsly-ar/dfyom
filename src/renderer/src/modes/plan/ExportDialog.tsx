// The gCode export's outcome (task 3.7): after the native "Export gCode" dialog and `plan.export`,
// a dialog with the setup (v0.2 F6, plans with several setups), the file, lines, estimated time,
// tool changes, whether soft limits and the Z headroom (DF68) were checked and the export's
// machine warnings – or the error. Doc: docs/conventions/ui.md#plan-mode-task-37,
// docs/architecture/grbl.md#plan-export-command
import type { PlanWarning } from '../../../../core/plan/checks'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import type { PlanDTO } from '../../../../core/plan/plan.dto'
import { openInSetup } from '../../../../core/post/open-in-setup'
import { isUncut, uncutPlaces } from '../../../../core/plan/uncut-places'
import { unfoldVBitPairs } from '../../../../core/plan/vbit-angle'
import type { UnitSystem } from '../../../../core/project/document'
import {
  findingTitle,
  pastTravel,
  planMessages,
  sentence,
  zHeadroomNote,
} from '../../messages/plan'
import { useReplica, useShell } from '../../shell/ShellContext'
import { IS_MAC } from '../../shell/shortcuts'
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogClose,
  ErrorMessage,
  Icon,
  LabelInfo,
  TruncatedText,
  WarningList,
  type HelpTip,
  type WarningView,
} from '../../ui'
import { planTip } from '../../messages/plan-help'
import { planWarningCount, planWarningLabels, planWarningViews } from './plan-warnings'
import { usePlanData, usePlanState, usePlanStore, type PlanExportResult } from './plan-store'
import styles from './Plan.module.css'

const m = planMessages.export

export function ExportDialog(): React.JSX.Element {
  return (
    <>
      <ExportOutcome />
      <ReplaceExports />
    </>
  )
}

/**
 * DF303: "Export all setups" found setups' files already there (the OS dialog asked only about
 * the chosen name): asked once, naming them; Replace writes every setup, Cancel writes nothing.
 */
function ReplaceExports(): React.JSX.Element | null {
  const store = usePlanStore()
  const pending = usePlanState((s) => s.exportReplace)
  if (pending === undefined) return null
  return (
    <ConfirmDialog
      // DF674: it loses work: Cancel is focused first, no key confirms
      enterKey={false}
      open
      onOpenChange={(open) => {
        if (!open) store.getState().cancelExportReplace()
      }}
      title={m.replaceTitle(pending.existing.length)}
      description={m.replaceDescription(pending.existing.length)}
      extra={
        <ul className={styles['exportFiles']} aria-label={m.replaceFiles}>
          {pending.existing.map((p) => (
            <li key={p}>
              <TruncatedText as="p" className={styles['exportFile']} full={p}>
                {fileName(p)}
              </TruncatedText>
            </li>
          ))}
        </ul>
      }
      confirmLabel={m.replace}
      onConfirm={() => void store.getState().confirmExportReplace()}
    />
  )
}

/**
 * Why an export was refused, where the code's own sentence does not say it: a pass missing in a
 * tile (DF1374), and a plan check (DF1638: the check's own words, not "the tool or the cutting
 * values"), with the ways out of a program longer than the travel.
 */
function refusalText(error: AppErrorData, units: UnitSystem): string | undefined {
  const issue = error.issues[0]
  if (issue?.rule === 'tileGap') return sentence(error.message)
  if (error.code !== 'plan.check') return undefined
  const axis = issue?.params?.['axis']
  return issue?.rule === 'travel' && (axis === 'x' || axis === 'y')
    ? pastTravel(issue, units)
    : sentence(error.message)
}

function ExportOutcome(): React.JSX.Element | null {
  const store = usePlanStore()
  const { bridge } = useShell()
  const exported = usePlanState((s) => s.exported)
  // DF654: the exported plan, to group its findings by cause and name their operations
  const replica = useReplica()
  const chosen = usePlanState((s) => s.planId)
  const planId = (exported?.ok === true ? exported.planId : undefined) ?? chosen
  const doc = replica.status === 'open' ? replica.doc : undefined
  const plan = planId === undefined ? undefined : doc?.plans[planId]
  const units = doc?.unitSystem ?? 'mm'
  const list = usePlanData(plan?.id)?.warnings
  const openCount = (r: PlanExportResult) => openWarningCount(r, plan, list, units)
  if (exported === undefined) return null
  const close = (
    <DialogClose>
      <Button>{m.close}</Button>
    </DialogClose>
  )
  const onOpenChange = (open: boolean) => {
    if (!open) store.getState().closeExport()
  }
  if (!exported.ok)
    return (
      <Dialog
        open
        initialFocus="dialog"
        onOpenChange={onOpenChange}
        title={m.failedTitle}
        footer={
          exported.overcut === undefined ? (
            close
          ) : (
            <>
              <Button onClick={() => void store.getState().continueExport()}>
                {m.continueAnyway}
              </Button>
              {close}
            </>
          )
        }
      >
        {exported.overcut !== undefined ? (
          <Overcuts
            error={exported.error}
            plan={doc?.plans[exported.overcut.planId]}
            units={units}
          />
        ) : (
          <ErrorMessage error={exported.error} message={refusalText(exported.error, units)} />
        )}
      </Dialog>
    )
  const r = exported.result
  const files = exported.files
  // DF303: every setup's file, each with its own figures; "Show in Finder" reveals the first
  if (files !== undefined)
    return (
      <Dialog
        open
        initialFocus="dialog"
        onOpenChange={onOpenChange}
        title={m.allDoneTitle}
        description={m.allDoneDescription(files.length)}
        footer={
          <>
            <Button
              icon={<Icon name="open" />}
              onClick={() => void bridge.files.showInFolder(r.filePath)}
            >
              {m.showInFolder(IS_MAC)}
            </Button>
            {close}
          </>
        }
      >
        <UncutPlaces warnings={files.flatMap((f) => f.result.warnings)} plan={plan} units={units} />
        <ul className={styles['exportFiles']} aria-label={m.allFiles}>
          {files.map((f) => (
            <li key={f.result.filePath}>
              <TruncatedText as="p" className={styles['exportFile']} full={f.result.filePath}>
                {f.setup} · {fileName(f.result.filePath)}
              </TruncatedText>
              <ul className={styles['stats']}>
                <li>{m.lines(f.result.lines)}</li>
                <li>{m.time(f.result.stats.estimatedSeconds)}</li>
                <li>{m.toolChanges(f.result.stats.toolChanges)}</li>
                {f.result.homingNote !== undefined ? (
                  <li>
                    <Fact
                      label={m.facts.homeFirst}
                      about={m.facts.homing}
                      tip={planTip('export', m.homingNote)}
                    />
                  </li>
                ) : null}
                {openCount(f.result) > 0 ? <li>{m.openInPlan(openCount(f.result))}</li> : null}
              </ul>
              {f.result.laserFile === undefined ? null : (
                <LaserFile
                  file={f.result.laserFile}
                  only={f.result.laserFile.filePath === f.result.filePath}
                />
              )}
            </li>
          ))}
        </ul>
        <section aria-label={m.warnings}>
          <WarningList
            labels={{ ...planWarningLabels, list: m.warnings }}
            sentence="visible"
            items={exportWarningViews(
              files.flatMap((f) => f.result.warnings).filter((w) => !isUncut(w)),
              plan,
              units,
            )}
            empty={m.noWarnings}
          />
        </section>
      </Dialog>
    )
  const all = exported.all
  // the file name in the description, its folder on one line (DF48: the full path wrapped)
  const cut = Math.max(r.filePath.lastIndexOf('/'), r.filePath.lastIndexOf('\\'))
  const name = cut < 0 ? r.filePath : r.filePath.slice(cut + 1)
  const folder = cut < 0 ? undefined : r.filePath.slice(0, cut)
  return (
    <Dialog
      open
      initialFocus="dialog"
      onOpenChange={onOpenChange}
      title={m.doneTitle}
      description={m.doneDescription(name)}
      footer={
        <>
          <Button
            icon={<Icon name="open" />}
            onClick={() => void bridge.files.showInFolder(r.filePath)}
          >
            {m.showInFolder(IS_MAC)}
          </Button>
          {/* DF303: one setup of several exported: the others with it, one file each */}
          {all !== undefined ? (
            <Button
              icon={<Icon name="export-gcode" />}
              onClick={() => void store.getState().exportAll(all.planId, all.name, all.setups)}
            >
              {m.all(all.setups.length)}
            </Button>
          ) : null}
          {close}
        </>
      }
    >
      <UncutPlaces warnings={r.warnings} plan={plan} units={units} />
      {folder !== undefined ? (
        <TruncatedText as="p" className={styles['exportFolder']} full={r.filePath}>
          {m.folder(folder)}
        </TruncatedText>
      ) : null}
      <ul className={styles['stats']}>
        {exported.setup !== undefined ? <li>{exported.setup}</li> : null}
        <li>{m.lines(r.lines)}</li>
        <li>{m.time(r.stats.estimatedSeconds)}</li>
        <li>{m.toolChanges(r.stats.toolChanges)}</li>
        {r.regenerated.length > 0 ? <li>{m.regenerated(r.regenerated.length)}</li> : null}
        {/* DF585 (UX audit 3 L17): the checks as short labels, each sentence behind its (i) */}
        <li>
          <Fact
            label={r.softLimitChecked ? m.facts.softLimitsChecked : m.facts.softLimitsAtRun}
            about={m.facts.softLimits}
            tip={planTip('export', r.softLimitChecked ? m.softLimitChecked : m.softLimitNotChecked)}
          />
        </li>
        <li>
          <Fact {...zHeadroomFact(r.warnings)} about={m.facts.zHeadroom} />
        </li>
        {r.linksNote !== undefined ? (
          <li>
            <Fact
              label={m.facts.airCutFirst}
              about={m.facts.lowLinks}
              tip={planTip('links', m.linksNote)}
            />
          </li>
        ) : null}
        {r.homingNote !== undefined ? (
          <li>
            <Fact
              label={m.facts.homeFirst}
              about={m.facts.homing}
              tip={planTip('export', m.homingNote)}
            />
          </li>
        ) : null}
      </ul>
      {r.laserFile === undefined ? null : (
        <LaserFile file={r.laserFile} only={r.laserFile.filePath === r.filePath} />
      )}
      <section aria-label={m.warnings}>
        <WarningList
          labels={{ ...planWarningLabels, list: m.warnings }}
          // DF228 RL10: a dialog keeps its sentences: each title with its sentence under it
          sentence="visible"
          items={exportWarningViews(
            r.warnings.filter((w) => !isUncut(w)),
            plan,
            units,
          )}
          empty={m.noWarnings}
        />
        {openCount(r) > 0 ? (
          <p className={styles['exportOpen']}>
            <Icon name="warning" />
            {m.openInPlan(openCount(r))}
          </p>
        ) : null}
      </section>
    </Dialog>
  )
}

/** The places where the program cuts into the part, an operation each (`plan.overcut`). */
function Overcuts({
  error,
  plan,
  units,
}: {
  error: AppErrorData
  plan: PlanDTO | undefined
  units: UnitSystem
}): React.JSX.Element {
  const found = error.issues.map((i): PlanWarning => ({
    code: 'plan.overcut',
    severity: 'error',
    message: i.message,
    // a check that could not be made is the setup's (DF1482), and so is what the plan's design
    // holds in the wrong place
    ...(['failed', 'oldSplit', 'misplacedCopies'].includes(i.rule)
      ? {}
      : { planOperationId: String(i.path[0]) }),
    rule: i.rule,
    params: (i.params ?? {}) as PlanWarning['params'],
  }))
  const only = (rule: string) => found.every((w) => w.rule === rule)
  const title = only('failed')
    ? m.notCompared
    : only('oldSplit')
      ? m.oldSplit
      : only('misplacedCopies')
        ? m.misplacedCopies
        : m.overcut
  return (
    <section className={styles['exportUncut']} role="alert" aria-label={title}>
      <WarningList
        labels={{ ...planWarningLabels, list: title }}
        sentence="visible"
        items={exportWarningViews(found, plan, units)}
        empty=""
      />
    </section>
  )
}

/**
 * DF1399: what of the design stays uncut, first in the dialog: the count, then each operation with
 * its places. Doc: docs/architecture/grbl.md#what-stays-uncut-df1399
 */
function UncutPlaces({
  warnings,
  plan,
  units,
}: {
  warnings: readonly PlanWarning[]
  plan: PlanDTO | undefined
  units: UnitSystem
}): React.JSX.Element | null {
  const uncut = warnings.filter(isUncut)
  if (uncut.length === 0) return null
  const title = m.uncut(uncutPlaces(uncut))
  return (
    <section className={styles['exportUncut']} aria-label={title}>
      <p role="alert">
        <Icon name="warning" />
        {title}
      </p>
      <WarningList
        labels={{ ...planWarningLabels, list: title }}
        sentence="visible"
        items={exportWarningViews(uncut, plan, units)}
        empty=""
      />
    </section>
  )
}

/**
 * DF234 LZ6: the laser's own file beside the program, and the controller settings a person sends
 * before and after it. Doc: docs/architecture/grbl.md#split-files
 */
function LaserFile({
  file,
  only,
}: {
  file: NonNullable<PlanExportResult['laserFile']>
  /** DF831: the setup mills nothing: this file is the program, there is no other. */
  only: boolean
}): React.JSX.Element {
  const label = only ? m.laserOnly : m.laserFile
  const send = (label: string, lines: readonly string[]) => (
    <div className={styles['laserSend']}>
      <dt>{label}</dt>
      <dd>
        {lines.map((l) => (
          <code key={l}>{l}</code>
        ))}
      </dd>
    </div>
  )
  return (
    <section className={styles['laserFile']} aria-label={label}>
      <LabelInfo
        as="span"
        label={planMessages.about(label)}
        info={planTip('laserExport', only ? m.laserOnlyHint : m.laserFileHint)}
      >
        {label}
      </LabelInfo>
      <TruncatedText as="p" className={styles['exportFile']} full={file.filePath}>
        {fileName(file.filePath)}
      </TruncatedText>
      <ul className={styles['stats']}>
        <li>{m.lines(file.lines)}</li>
        <li>{m.laserTime(file.stats.estimatedSeconds)}</li>
      </ul>
      <dl className={styles['laserSends']}>
        {send(m.sendBefore, file.sendBefore)}
        {send(m.sendAfter, file.sendAfter)}
      </dl>
    </section>
  )
}

/**
 * SF5, UXP17: the plan's open warnings beside the program's own, counted as the status bar and the plan's
 * list do: one cause on several operations is one card (DF803, DF1596). The export's own count is
 * of findings; it stands while the plan's list is not read yet.
 */
export function openWarningCount(
  r: Pick<PlanExportResult, 'planWarnings' | 'setupId' | 'warnings'>,
  plan: PlanDTO | undefined,
  list: readonly PlanWarning[] | undefined,
  units: UnitSystem,
): number {
  const found = r.planWarnings?.count ?? 0
  if (found === 0 || plan === undefined || list === undefined || r.setupId === undefined)
    return found
  const open = openInSetup(list, plan.setups, r.setupId, r.warnings)
  const cards = planWarningCount(open, plan, units)
  return cards.errors + cards.warnings || found
}

/** The file's name without its folder. */
function fileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}

/**
 * Hardening DF654 (QoL 2026-12-12 Q1): the export's warnings as the plan's lists show them: one
 * card per cause over its operations (`planWarningViews`, as Start run?'s plan checks), so one
 * machine limit on six operations is one "Spindle speed out of range · 6 operations" card, not six
 * rows; no fixes in the dialog (Plan has them). Without the plan (closed meanwhile), a row each.
 */
export function exportWarningViews(
  warnings: readonly PlanWarning[],
  plan: PlanDTO | undefined,
  units: UnitSystem,
): WarningView[] {
  // DF702: the changed stock is the plan's, not a setup's: said once for "Export all setups"
  const stock = warnings.find(stockChanged)
  const shown = warnings.filter((w) => notZNote(w) && (!stockChanged(w) || w === stock))
  // DF1411: the card names each operation
  if (plan !== undefined) return planWarningViews(unfoldVBitPairs(shown), plan, { units })
  return shown.map((w, i) => ({
    id: `${w.code}:${w.rule}:${i}`,
    tier: w.severity === 'info' ? 'soft' : 'hard',
    title: findingTitle(w),
    text: sentence(w.message),
  }))
}

/** DF68: the `zHeadroomUnknown` note is the Z headroom line, not a warning of the list. */
const notZNote = (w: PlanWarning) => !(w.code === 'plan.machine' && w.rule === 'zHeadroomUnknown')

const stockChanged = (w: PlanWarning) => w.code === 'plan.stockChanged'

/** DF585: a check's outcome as a label, its sentence behind the (i) named "About {about}". */
function Fact({
  label,
  about,
  tip,
}: {
  label: string
  about: string
  tip: HelpTip
}): React.JSX.Element {
  return (
    <LabelInfo as="span" label={planMessages.about(about)} info={tip}>
      {label}
    </LabelInfo>
  )
}

/**
 * DF68: whether the export checked the Z headroom, and what to enter when it did not (DF585: the
 * outcome as a label, the sentence its (i)).
 */
function zHeadroomFact(warnings: readonly PlanWarning[]): { label: string; tip: HelpTip } {
  const note = zHeadroomNote(warnings)
  const fact = (label: string, what: string) => ({ label, tip: planTip('zHeadroom', what) })
  if (note === undefined) return fact(m.facts.zHeadroomChecked, m.zHeadroomChecked)
  return note.partly
    ? fact(m.facts.zHeadroomNoSpoilboard, m.zHeadroomPartly(note.missing))
    : fact(m.facts.zHeadroomNotChecked, m.zHeadroomNotChecked(note.missing))
}

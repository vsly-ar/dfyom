// Settings dialog: theme (Light / Dark / System), reduced motion, "Allow local agents to connect",
// the default placement anchor of new pockets and profiles (task F2), the snap grid per unit
// system (task U3), the jog hotkey style and "Ask again" for the skipped homing confirmations
// (DF88). Hardening DF248: with a project open, a first group Project holds its own settings
// (`project.settings.update`, one undo step, saved with the project): "Mark as cut after a run".
// The rows are grouped (Appearance, Editing, Run, Agents) with the inspectors' group
// header style (DF110 S6, docs/conventions/inspector-layout.md#group-header-style).
// Changes apply at once to every window and persist (main's settings store). Each setting explains
// itself in a help tip behind its (i), More › to the App settings article (DF229 HL7).
// Doc: docs/conventions/ui.md#settings
import { useEffect, useId, useState } from 'react'
import type { LocalHttpState } from '../../../shared/preload-api'
import {
  JOG_KEY_STYLES,
  SURFACE_MAX_RANGE,
  THEMES,
  type ThemeSetting,
} from '../../../shared/settings'
import { Quantity } from '../../../core/quantity/quantity'
import { BACK_OFF_MAX_MM, BACK_OFF_MIN_MM } from '../../../core/run/back-off'
import type { UnitId } from '../../../core/quantity/units'
import { fail, Ok, type AppResult } from '../../../shared/result'
import { designMessages } from '../messages/design'
import { infoMessages } from '../messages/info'
import { shellMessages } from '../messages/shell'
import {
  AnchorPicker,
  Button,
  Dialog,
  DialogClose,
  Info,
  InspectorGroup,
  QuantityInput,
  SegmentedControl,
  Select,
  Switch,
  tipArticle,
} from '../ui'
import type { HelpTip } from '../ui/info/help-tip'
import styles from './AppShell.module.css'
import { marksCutAfterRun } from '../../../core/project/document'
import { useCall } from './hooks'
import { useReplica, useSettings, useShell, useUi } from './ShellContext'

const m = shellMessages.settingsDialog
const tips = m.tips

/** A setting's (i): its help tip, whose hidden text describes the control (`id`). */
function SettingInfo({ id, label, tip }: { id: string; label: string; tip: HelpTip }) {
  return (
    <Info id={id} label={infoMessages.about(label)} align="start" testId={`${id}-info`}>
      {tip}
    </Info>
  )
}

/** Auto-apply delays offered (s; 0 = off, DF28); a stored value outside the list is kept as an option. */
const AUTO_APPLY_DELAYS = [0, 3, 5, 10, 30, 60] as const

/** The stored grid step (a number in `unit`) as a field value. */
const gridValue = (n: number, unit: UnitId): Quantity | undefined => {
  const q = Quantity.parse(String(+n.toPrecision(10)), { kind: 'length', defaultUnit: unit })
  return q.isOk() ? q.unwrap() : undefined
}
const positive = (q: Quantity): AppResult<Quantity> =>
  q.canonical > 0
    ? Ok(q)
    : fail('model.invariant', 'must be positive', {
        issues: [{ path: ['exact'], rule: 'positive', message: m.snapGridPositive }],
      })

/** DF143: the back-off distance's range (mm). */
const backOffRange = (q: Quantity): AppResult<Quantity> =>
  q.canonical >= BACK_OFF_MIN_MM && q.canonical <= BACK_OFF_MAX_MM
    ? Ok(q)
    : fail('model.invariant', 'out of range', {
        issues: [
          {
            path: ['exact'],
            rule: 'range',
            message: `${BACK_OFF_MIN_MM}–${BACK_OFF_MAX_MM} mm`,
          },
        ],
      })

/** v0.5 RV11: the bed map age choices (days). */
const BED_MAP_AGES: readonly number[] = [7, 14, 30, 60, 90, 180, 365]

/** v0.5 RV10: "Follow the surface map"'s largest map range (mm). */
const surfaceRange = (q: Quantity): AppResult<Quantity> =>
  q.canonical >= SURFACE_MAX_RANGE.min && q.canonical <= SURFACE_MAX_RANGE.max
    ? Ok(q)
    : fail('model.invariant', 'out of range', {
        issues: [
          {
            path: ['exact'],
            rule: 'range',
            message: `${SURFACE_MAX_RANGE.min}–${SURFACE_MAX_RANGE.max} mm`,
          },
        ],
      })

export function SettingsDialog(): React.JSX.Element {
  const { bridge } = useShell()
  const open = useUi((s) => s.settingsOpen)
  const setOpen = useUi((s) => s.setSettingsOpen)
  const settings = useSettings((s) => s.settings)
  const update = useSettings((s) => s.update)
  const [http, setHttp] = useState<LocalHttpState | undefined>(undefined)
  const base = useId()
  const hint = (key: string) => `${base}-${key}`
  // DF248: the open project's settings
  const replica = useReplica()
  const call = useCall()
  const project = replica.status === 'open' ? replica.doc : undefined
  const homeTip = m.homeConfirmTip(settings.skipHomeConfirm.length)
  const agentsTip = m.allowAgentsTip(http?.enabled === true ? http.port : undefined)
  const delays: readonly number[] = AUTO_APPLY_DELAYS.includes(
    settings.autoApplyDelay as (typeof AUTO_APPLY_DELAYS)[number],
  )
    ? AUTO_APPLY_DELAYS
    : [...AUTO_APPLY_DELAYS, settings.autoApplyDelay].toSorted((a, b) => a - b)

  const ages = BED_MAP_AGES.includes(settings.bedMapMaxAge)
    ? BED_MAP_AGES
    : [...BED_MAP_AGES, settings.bedMapMaxAge].toSorted((a, b) => a - b)

  // the server's state follows the setting asynchronously: re-read it when either changes
  useEffect(() => {
    if (!open) return
    let live = true
    const read = () =>
      void bridge.agents.localHttp().then((s) => {
        if (live) setHttp(s)
      })
    read()
    const id = setTimeout(read, 300)
    return () => {
      live = false
      clearTimeout(id)
    }
  }, [bridge, open, settings.allowLocalAgents])

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={m.title}
      description={m.description}
      footer={
        <DialogClose>
          <Button>{m.done}</Button>
        </DialogClose>
      }
    >
      <div className={styles['settings']}>
        {project === undefined ? null : (
          <InspectorGroup title={m.groups.project} className={styles['settingsGroup']}>
            <div
              className={styles['settingRow']}
              data-help-article={tipArticle(tips.markCutAfterRun)}
            >
              <div className={styles['settingHead']}>
                <Switch
                  label={m.markCutAfterRun}
                  checked={marksCutAfterRun(project)}
                  onCheckedChange={(on) =>
                    // off is the default: cleared, not stored
                    void call('project.settings.update', { markCutAfterRun: on ? true : null })
                  }
                  aria-describedby={hint('markCut')}
                />
                <SettingInfo
                  id={hint('markCut')}
                  label={m.markCutAfterRun}
                  tip={tips.markCutAfterRun}
                />
              </div>
            </div>
          </InspectorGroup>
        )}
        <InspectorGroup title={m.groups.appearance} className={styles['settingsGroup']}>
          <div className={styles['settingRow']} data-help-article={tipArticle(tips.theme)}>
            <div className={styles['settingHead']}>
              {/* the group is named by its own aria-label; this is the visible caption */}
              <span className={styles['settingLabel']} aria-hidden="true">
                {m.theme}
              </span>
              <SettingInfo id={hint('theme')} label={m.theme} tip={tips.theme} />
            </div>
            <SegmentedControl<ThemeSetting>
              label={m.theme}
              aria-describedby={hint('theme')}
              options={THEMES.map((t) => ({ value: t, label: m.themes[t] }))}
              value={settings.theme}
              onValueChange={(theme) => update({ theme })}
            />
          </div>
          <div className={styles['settingRow']} data-help-article={tipArticle(tips.reduceMotion)}>
            <div className={styles['settingHead']}>
              <Switch
                label={m.reduceMotion}
                checked={settings.reduceMotion}
                onCheckedChange={(reduceMotion) => update({ reduceMotion })}
                aria-describedby={hint('motion')}
              />
              <SettingInfo id={hint('motion')} label={m.reduceMotion} tip={tips.reduceMotion} />
            </div>
          </div>
          <div className={styles['settingRow']} data-help-article={tipArticle(tips.showWhy)}>
            <div className={styles['settingHead']}>
              <Switch
                label={m.showWhy}
                checked={settings.showWhy}
                onCheckedChange={(showWhy) => update({ showWhy })}
                aria-describedby={hint('showWhy')}
              />
              <SettingInfo id={hint('showWhy')} label={m.showWhy} tip={tips.showWhy} />
            </div>
          </div>
        </InspectorGroup>
        <InspectorGroup title={m.groups.editing} className={styles['settingsGroup']}>
          <div className={styles['settingRow']} data-help-article={tipArticle(tips.autoApply)}>
            <div className={styles['settingHead']}>
              <span className={styles['settingLabel']} aria-hidden="true">
                {m.autoApply}
              </span>
              <SettingInfo id={hint('autoApply')} label={m.autoApply} tip={tips.autoApply} />
            </div>
            <div className={styles['settingSelect']}>
              <Select<string>
                aria-label={m.autoApply}
                aria-describedby={hint('autoApply')}
                options={delays.map((s) => ({
                  value: String(s),
                  label: s === 0 ? m.autoApplyOff : m.autoApplySeconds(s),
                }))}
                value={String(settings.autoApplyDelay)}
                onValueChange={(v) => update({ autoApplyDelay: Number(v) })}
              />
            </div>
          </div>
          <div className={styles['settingRow']} data-help-article={tipArticle(tips.defaultAnchor)}>
            <div className={styles['settingHead']}>
              <span className={styles['settingLabel']} aria-hidden="true">
                {m.defaultAnchor}
              </span>
              <SettingInfo id={hint('anchor')} label={m.defaultAnchor} tip={tips.defaultAnchor} />
            </div>
            {/* named in the top face's frame: new operations start on the stock top */}
            <AnchorPicker
              label={m.defaultAnchor}
              value={settings.defaultAnchor}
              caption={designMessages.anchorPoint('+z', settings.defaultAnchor)}
              pointLabel={(p) => designMessages.anchorPoint('+z', p)}
              onValueChange={(defaultAnchor) => update({ defaultAnchor })}
              aria-describedby={hint('anchor')}
            />
          </div>
          <div
            className={styles['settingRow']}
            role="group"
            aria-label={m.snapGrid}
            aria-describedby={hint('grid')}
            data-help-article={tipArticle(tips.snapGrid)}
          >
            <div className={styles['settingHead']}>
              <span className={styles['settingLabel']} aria-hidden="true">
                {m.snapGrid}
              </span>
              <SettingInfo id={hint('grid')} label={m.snapGrid} tip={tips.snapGrid} />
            </div>
            <div className={styles['settingPair']}>
              <QuantityInput
                label={m.snapGridMm}
                stepKind="small"
                kind="length"
                defaultUnit="mm"
                value={gridValue(settings.snapGrid.mm, 'mm')}
                validate={positive}
                info={tips.snapGrid}
                onCommit={(q) => update({ snapGrid: { ...settings.snapGrid, mm: q.canonical } })}
              />
              <QuantityInput
                label={m.snapGridInch}
                stepKind="small"
                kind="length"
                defaultUnit="in"
                value={gridValue(settings.snapGrid.inch, 'in')}
                validate={positive}
                info={tips.snapGrid}
                onCommit={(q) =>
                  update({ snapGrid: { ...settings.snapGrid, inch: q.canonical / 25.4 } })
                }
              />
            </div>
          </div>
        </InspectorGroup>
        <InspectorGroup title={m.groups.run} className={styles['settingsGroup']}>
          <div className={styles['settingRow']} data-help-article={tipArticle(tips.jogKeys)}>
            <div className={styles['settingHead']}>
              <span className={styles['settingLabel']} aria-hidden="true">
                {m.jogKeys}
              </span>
              <SettingInfo id={hint('jogKeys')} label={m.jogKeys} tip={tips.jogKeys} />
            </div>
            <div className={styles['settingSelect']}>
              <Select<string>
                aria-label={m.jogKeys}
                aria-describedby={hint('jogKeys')}
                options={[
                  ...JOG_KEY_STYLES.map((s) => ({ value: s, label: m.jogKeyStyles[s] })),
                  { value: 'custom', label: m.jogKeysCustom, disabled: true },
                ]}
                value={settings.jogKeys}
                onValueChange={(v) => {
                  const style = JOG_KEY_STYLES.find((s) => s === v)
                  if (style !== undefined) update({ jogKeys: style })
                }}
              />
            </div>
          </div>
          <div className={styles['settingRow']} data-help-article={tipArticle(homeTip)}>
            <div className={styles['settingHead']}>
              <span className={styles['settingLabel']} aria-hidden="true">
                {m.homeConfirm}
              </span>
              <SettingInfo id={hint('home')} label={m.homeConfirm} tip={homeTip} />
            </div>
            <div>
              <Button
                disabled={settings.skipHomeConfirm.length === 0}
                aria-describedby={hint('home')}
                onClick={() => update({ skipHomeConfirm: [] })}
              >
                {m.homeConfirmReset}
              </Button>
            </div>
          </div>
          <div className={styles['settingRow']} data-help-article={tipArticle(tips.autoReconnect)}>
            <div className={styles['settingHead']}>
              <Switch
                label={m.autoReconnect}
                checked={settings.autoReconnect}
                onCheckedChange={(autoReconnect) => update({ autoReconnect })}
                aria-describedby={hint('reconnect')}
              />
              <SettingInfo
                id={hint('reconnect')}
                label={m.autoReconnect}
                tip={tips.autoReconnect}
              />
            </div>
          </div>
          {/* DF243: stop the spindle on a feed hold (docs/modes/run.md#spindle-stop-during-a-feed-hold-df243) */}
          <div
            className={styles['settingRow']}
            data-help-article={tipArticle(tips.holdSpindleStop)}
          >
            <div className={styles['settingHead']}>
              <Switch
                label={m.holdSpindleStop}
                checked={settings.holdSpindleStop}
                onCheckedChange={(holdSpindleStop) => update({ holdSpindleStop })}
                aria-describedby={hint('holdSpindle')}
              />
              <SettingInfo
                id={hint('holdSpindle')}
                label={m.holdSpindleStop}
                tip={tips.holdSpindleStop}
              />
            </div>
          </div>
          {/* DF143: advanced user (docs/modes/run.md#advanced-user-df143) */}
          <div className={styles['settingRow']} data-help-article={tipArticle(tips.advancedUser)}>
            <div className={styles['settingHead']}>
              <Switch
                label={m.advancedUser}
                checked={settings.advancedUser}
                onCheckedChange={(advancedUser) => update({ advancedUser })}
                aria-describedby={hint('advanced')}
              />
              <SettingInfo id={hint('advanced')} label={m.advancedUser} tip={tips.advancedUser} />
            </div>
          </div>
          {/* DF177: the controller's work zero before homing (docs/modes/run.md#work-zero-across-sessions-df167) */}
          <div
            className={styles['settingRow']}
            data-help-article={tipArticle(tips.storedWorkZeroUnhomed)}
          >
            <div className={styles['settingHead']}>
              <Switch
                label={m.storedWorkZeroUnhomed}
                checked={settings.storedWorkZeroUnhomed}
                onCheckedChange={(storedWorkZeroUnhomed) => update({ storedWorkZeroUnhomed })}
                aria-describedby={hint('storedZero')}
              />
              <SettingInfo
                id={hint('storedZero')}
                label={m.storedWorkZeroUnhomed}
                tip={tips.storedWorkZeroUnhomed}
              />
            </div>
          </div>
          {/* DF173 G2: "Unlock and back off" is for every user, so its distance always shows */}
          <div className={styles['settingRow']}>
            <span className={styles['settingLabel']} aria-hidden="true">
              {m.limitBackOff}
            </span>
            <div className={styles['settingSelect']}>
              <QuantityInput
                label={m.limitBackOff}
                stepKind="small"
                kind="length"
                defaultUnit="mm"
                value={gridValue(settings.limitBackOff, 'mm')}
                validate={backOffRange}
                info={tips.limitBackOff}
                onCommit={(q) => update({ limitBackOff: q.canonical })}
              />
            </div>
          </div>
          {/* v0.5 RV10: the surface map's follow limit (docs/modes/run-surface.md#refusals) */}
          <div className={styles['settingRow']}>
            <span className={styles['settingLabel']} aria-hidden="true">
              {m.surfaceMapMaxRange}
            </span>
            <div className={styles['settingSelect']}>
              <QuantityInput
                label={m.surfaceMapMaxRange}
                stepKind="small"
                kind="length"
                defaultUnit="mm"
                value={gridValue(settings.surfaceMapMaxRange, 'mm')}
                validate={surfaceRange}
                info={tips.surfaceMapMaxRange}
                onCommit={(q) => update({ surfaceMapMaxRange: q.canonical })}
              />
            </div>
          </div>
          {/* v0.5 RV11: a bed map older than this warns (docs/modes/run-surface.md#stale-and-old) */}
          <div className={styles['settingRow']} data-help-article={tipArticle(tips.bedMapMaxAge)}>
            <div className={styles['settingHead']}>
              <span className={styles['settingLabel']} aria-hidden="true">
                {m.bedMapMaxAge}
              </span>
              <SettingInfo id={hint('bedAge')} label={m.bedMapMaxAge} tip={tips.bedMapMaxAge} />
            </div>
            <div className={styles['settingSelect']}>
              <Select<string>
                aria-label={m.bedMapMaxAge}
                aria-describedby={hint('bedAge')}
                options={ages.map((d) => ({ value: String(d), label: m.bedMapAgeDays(d) }))}
                value={String(settings.bedMapMaxAge)}
                onValueChange={(v) => update({ bedMapMaxAge: Number(v) })}
              />
            </div>
          </div>
        </InspectorGroup>
        <InspectorGroup title={m.groups.agents} className={styles['settingsGroup']}>
          <div className={styles['settingRow']} data-help-article={tipArticle(agentsTip)}>
            <div className={styles['settingHead']}>
              <Switch
                label={m.allowAgents}
                checked={settings.allowLocalAgents}
                onCheckedChange={(allowLocalAgents) => update({ allowLocalAgents })}
                aria-describedby={hint('agents')}
              />
              <SettingInfo id={hint('agents')} label={m.allowAgents} tip={agentsTip} />
            </div>
          </div>
        </InspectorGroup>
      </div>
    </Dialog>
  )
}

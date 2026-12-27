// Settings dialog: theme (Light / Dark / System), reduced motion, "Allow local agents to connect",
// the default placement anchor of new pockets and profiles (task F2), the snap grid per unit
// system (task U3), "Ask again" for the skipped homing confirmations (DF88); hardening DF677:
// Hotkeys, the jog hotkey style (with Custom) and the app hotkeys (`HotkeysSettings.tsx`). Hardening DF248: with a project open, the tab Project holds its own settings
// (`project.settings.update`, one undo step, saved with the project): "Mark as cut after a run".
// Tabs General, Design, Run, Hotkeys and Project (DF1528; Project only with one open), each with
// groups in the inspectors' header style (docs/conventions/inspector-layout.md#group-header-style)
// and one row layout: label and (i), the control at the row's end.
// Changes apply at once to every window and persist (main's settings store). Each setting explains
// itself in a help tip behind its (i), More › to the App settings article (DF229 HL7).
// The footer names the app and its version (DF962).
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
  Tabs,
  tipArticle,
} from '../ui'
import type { HelpTip } from '../ui/info/help-tip'
import styles from './AppShell.module.css'
import { marksCutAfterRun } from '../../../core/project/document'
import { useCall } from './hooks'
import { HotkeyRows } from './HotkeysSettings'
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

type SettingsTab = keyof typeof m.tabs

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
      // lg: at the designed 16 px root (DF393) the label column and "Ask again for every machine"
      // no longer fit the 420 px dialog
      size="lg"
      tall
      footer={
        <>
          {/* DF962: in view without scrolling, where a window manager hides the title */}
          <span className={styles['appVersion']} data-app-version>
            {m.appVersion(bridge.versions.app)}
          </span>
          <DialogClose>
            <Button>{m.done}</Button>
          </DialogClose>
        </>
      }
    >
      <Tabs<SettingsTab>
        label={m.tabsLabel}
        sticky
        className={styles['settingsTabs']}
        items={[
          {
            value: 'general',
            label: m.tabs.general,
            content: (
              <div className={styles['settings']}>
                <InspectorGroup title={m.groups.appearance} className={styles['settingsGroup']}>
                  <ValueRow label={m.theme} infoId={hint('theme')} tip={tips.theme}>
                    <SegmentedControl<ThemeSetting>
                      label={m.theme}
                      aria-describedby={hint('theme')}
                      options={THEMES.map((t) => ({ value: t, label: m.themes[t] }))}
                      value={settings.theme}
                      onValueChange={(theme) => update({ theme })}
                    />
                  </ValueRow>
                  <SwitchRow
                    label={m.reduceMotion}
                    infoId={hint('motion')}
                    tip={tips.reduceMotion}
                    checked={settings.reduceMotion}
                    onCheckedChange={(reduceMotion) => update({ reduceMotion })}
                  />
                  <SwitchRow
                    label={m.showWhy}
                    infoId={hint('showWhy')}
                    tip={tips.showWhy}
                    checked={settings.showWhy}
                    onCheckedChange={(showWhy) => update({ showWhy })}
                  />
                </InspectorGroup>
                <InspectorGroup title={m.groups.agents} className={styles['settingsGroup']}>
                  <SwitchRow
                    label={m.allowAgents}
                    infoId={hint('agents')}
                    tip={agentsTip}
                    checked={settings.allowLocalAgents}
                    onCheckedChange={(allowLocalAgents) => update({ allowLocalAgents })}
                  />
                </InspectorGroup>
                {/* DF1532 (docs/conventions/ui.md#experimental) */}
                <InspectorGroup title={m.groups.functions} className={styles['settingsGroup']}>
                  <SwitchRow
                    label={m.experimental}
                    infoId={hint('experimental')}
                    tip={tips.experimental}
                    checked={settings.experimental}
                    onCheckedChange={(experimental) => update({ experimental })}
                  />
                </InspectorGroup>
              </div>
            ),
          },
          {
            value: 'design',
            label: m.tabs.design,
            content: (
              <div className={styles['settings']}>
                <InspectorGroup title={m.groups.editing} className={styles['settingsGroup']}>
                  <ValueRow
                    label={m.autoApply}
                    infoId={hint('autoApply')}
                    tip={tips.autoApply}
                    fill
                  >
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
                  </ValueRow>
                  <ValueRow
                    label={m.defaultAnchor}
                    infoId={hint('anchor')}
                    tip={tips.defaultAnchor}
                  >
                    {/* named in the top face's frame: new operations start on the stock top */}
                    <AnchorPicker
                      label={m.defaultAnchor}
                      value={settings.defaultAnchor}
                      caption={designMessages.anchorPoint('+z', settings.defaultAnchor)}
                      pointLabel={(p) => designMessages.anchorPoint('+z', p)}
                      onValueChange={(defaultAnchor) => update({ defaultAnchor })}
                      aria-describedby={hint('anchor')}
                    />
                  </ValueRow>
                  <SwitchRow
                    label={m.turnToSide}
                    infoId={hint('turnToSide')}
                    tip={tips.turnToSide}
                    checked={settings.turnToSide}
                    onCheckedChange={(turnToSide) => update({ turnToSide })}
                  />
                </InspectorGroup>
                <InspectorGroup title={m.groups.snapping} className={styles['settingsGroup']}>
                  <div className={styles['settingRow']} data-kind="field">
                    <QuantityInput
                      label={m.snapGridMm}
                      stepKind="small"
                      kind="length"
                      defaultUnit="mm"
                      value={gridValue(settings.snapGrid.mm, 'mm')}
                      validate={positive}
                      info={tips.snapGrid}
                      onCommit={(q) =>
                        update({ snapGrid: { ...settings.snapGrid, mm: q.canonical } })
                      }
                    />
                  </div>
                  <div className={styles['settingRow']} data-kind="field">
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
                </InspectorGroup>
              </div>
            ),
          },
          {
            value: 'run',
            label: m.tabs.run,
            content: (
              <div className={styles['settings']}>
                <InspectorGroup title={m.groups.safety} className={styles['settingsGroup']}>
                  {/* DF143: advanced user (docs/modes/run.md#advanced-user-df143) */}
                  <SwitchRow
                    label={m.advancedUser}
                    infoId={hint('advanced')}
                    tip={tips.advancedUser}
                    checked={settings.advancedUser}
                    onCheckedChange={(advancedUser) => update({ advancedUser })}
                  />
                  <ValueRow label={m.homeConfirm} infoId={hint('home')} tip={homeTip}>
                    <Button
                      disabled={settings.skipHomeConfirm.length === 0}
                      aria-describedby={hint('home')}
                      onClick={() => update({ skipHomeConfirm: [] })}
                    >
                      {m.homeConfirmReset}
                    </Button>
                  </ValueRow>
                  {/* DF177: the controller's work zero before homing (docs/modes/run.md#work-zero-across-sessions-df167) */}
                  <SwitchRow
                    label={m.storedWorkZeroUnhomed}
                    infoId={hint('storedZero')}
                    tip={tips.storedWorkZeroUnhomed}
                    checked={settings.storedWorkZeroUnhomed}
                    onCheckedChange={(storedWorkZeroUnhomed) => update({ storedWorkZeroUnhomed })}
                  />
                  {/* DF173 G2: "Unlock and back off" is for every user, so its distance always shows; the field's
                      own label and (i) are the row's (UI audit #3, DF380: no second caption) */}
                  <div className={styles['settingRow']} data-kind="field">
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
                </InspectorGroup>
                <InspectorGroup title={m.groups.jobs} className={styles['settingsGroup']}>
                  <SwitchRow
                    label={m.autoReconnect}
                    infoId={hint('reconnect')}
                    tip={tips.autoReconnect}
                    checked={settings.autoReconnect}
                    onCheckedChange={(autoReconnect) => update({ autoReconnect })}
                  />
                  {/* DF243 (docs/modes/run.md#spindle-stop-during-a-feed-hold-df243) */}
                  <SwitchRow
                    label={m.holdSpindleStop}
                    infoId={hint('holdSpindle')}
                    tip={tips.holdSpindleStop}
                    checked={settings.holdSpindleStop}
                    onCheckedChange={(holdSpindleStop) => update({ holdSpindleStop })}
                  />
                </InspectorGroup>
                <InspectorGroup title={m.groups.maps} className={styles['settingsGroup']}>
                  {/* v0.5 RV10: the surface map's follow limit (docs/modes/run-surface.md#refusals) */}
                  <div className={styles['settingRow']} data-kind="field">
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
                  {/* v0.5 RV11: a bed map older than this warns (docs/modes/run-surface.md#stale-and-old) */}
                  <ValueRow
                    label={m.bedMapMaxAge}
                    infoId={hint('bedAge')}
                    tip={tips.bedMapMaxAge}
                    fill
                  >
                    <Select<string>
                      aria-label={m.bedMapMaxAge}
                      aria-describedby={hint('bedAge')}
                      options={ages.map((d) => ({ value: String(d), label: m.bedMapAgeDays(d) }))}
                      value={String(settings.bedMapMaxAge)}
                      onValueChange={(v) => update({ bedMapMaxAge: Number(v) })}
                    />
                  </ValueRow>
                </InspectorGroup>
              </div>
            ),
          },
          {
            value: 'hotkeys',
            label: m.tabs.hotkeys,
            content: (
              <div className={styles['settings']}>
                <InspectorGroup
                  title={m.groups.hotkeys}
                  className={styles['settingsGroup']}
                  info={tips.hotkeys}
                  data-help-article={tipArticle(tips.hotkeys)}
                >
                  <ValueRow label={m.jogKeys} infoId={hint('jogKeys')} tip={tips.jogKeys} fill>
                    <Select<string>
                      aria-label={m.jogKeys}
                      aria-describedby={hint('jogKeys')}
                      options={JOG_KEY_STYLES.map((s) => ({ value: s, label: m.jogKeyStyles[s] }))}
                      value={settings.jogKeys}
                      onValueChange={(v) => {
                        const style = JOG_KEY_STYLES.find((s) => s === v)
                        if (style !== undefined) update({ jogKeys: style })
                      }}
                    />
                  </ValueRow>
                  <HotkeyRows custom={settings.jogKeys === 'custom'} />
                </InspectorGroup>
              </div>
            ),
          },
          ...(project === undefined
            ? []
            : [
                {
                  value: 'project' as const,
                  label: m.tabs.project,
                  content: (
                    <div className={styles['settings']}>
                      <InspectorGroup title={m.groups.project} className={styles['settingsGroup']}>
                        <SwitchRow
                          label={m.markCutAfterRun}
                          infoId={hint('markCut')}
                          tip={tips.markCutAfterRun}
                          checked={marksCutAfterRun(project)}
                          onCheckedChange={(on) =>
                            // off is the default: cleared, not stored
                            void call('project.settings.update', {
                              markCutAfterRun: on ? true : null,
                            })
                          }
                        />
                      </InspectorGroup>
                    </div>
                  ),
                },
              ]),
        ]}
      />
    </Dialog>
  )
}

/**
 * A setting whose control is a value (UI audit #8, DF386): caption and (i), then the control, in
 * the Field's columns (`--setting-label-width` and its 20 px lock column, then the control), so the
 * captions, (i)s and controls of the value rows and the QuantityInput rows line up. Without children: a
 * caption row over the fields that follow (the snap grid).
 */
function ValueRow({
  label,
  infoId,
  tip,
  fill = false,
  children,
}: {
  label: string
  infoId: string
  tip: HelpTip
  /** The control takes the whole control column (selects, as the fields' inputs). */
  fill?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className={styles['settingRow']} data-kind="value" data-help-article={tipArticle(tip)}>
      <span className={styles['settingHead']}>
        {/* the control is named by its own aria-label; this is the visible caption */}
        <span className={styles['settingLabel']} aria-hidden="true">
          {label}
        </span>
        <SettingInfo id={infoId} label={label} tip={tip} />
      </span>
      {children === undefined ? null : (
        <div className={styles['settingControl']} data-fill={fill ? '' : undefined}>
          {children}
        </div>
      )}
    </div>
  )
}

/**
 * An on/off setting (UI audit #8, DF386): caption and (i) on the left, the switch at the row's end,
 * so every switch of the dialog sits in one column (the inspector's Already cut / Through rows).
 */
function SwitchRow({
  label,
  infoId,
  tip,
  checked,
  onCheckedChange,
}: {
  label: string
  infoId: string
  tip: HelpTip
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}): React.JSX.Element {
  const id = useId()
  return (
    <div className={styles['settingRow']} data-kind="switch" data-help-article={tipArticle(tip)}>
      <span className={styles['settingHead']}>
        <label htmlFor={id} className={styles['settingSwitchLabel']}>
          {label}
        </label>
        <SettingInfo id={infoId} label={label} tip={tip} />
      </span>
      <Switch
        id={id}
        label={label}
        hideLabel
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-describedby={infoId}
      />
    </div>
  )
}

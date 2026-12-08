// The Simulation tab (hardening DF227 SM4): the simulated stock's read-outs (removed volume, the
// cell, the tool in the spindle), Reset stock, the quality preset (Fast / Balanced / Fine with
// the cell and memory each needs for this stock; a change lays the stock raw, confirmed once
// material was removed) and the findings (a row chooses its marker in the 3D view, frames it and
// scrolls the gCode panel to its line). Labels and values only; explanations behind the (i).
// A self-contained panel: the navigator's tab strip mounts it while simulating (DF215), the Run
// dock takes it over in DF228 RL2/RL9 (docs/modes/run-layout.md). The findings are announced
// politely, at most once a second (`SimFindingsAnnouncer`, mounted with the banner). SM4b: the
// preset chosen is remembered (app setting `simQuality`, laid by every new simulation), and
// "Zero at stock corner" sets G54 on the simulated stock (`useZeroAtStockCorner`). SM8: the
// Practice section (`SimPractice`).
// Doc: docs/modes/run-simulation.md#implementation-sm4, #implementation-sm4b, #implementation-sm8
import { useEffect, useId, useRef, useState } from 'react'
import { SIM_PRESETS, simulationCell, type SimPreset } from '../../../../core/run/sim/column-map'
import { SIM_PRESET_NAMES } from '../../../../core/run/sim/tiles'
import { cutGridSize } from '../../../../core/toolpath/simulate'
import type { UnitSystem } from '../../../../core/project/document'
import { simulationMessages as m } from '../../messages/simulation'
import { Button, ConfirmDialog, ErrorMessage, Icon, Info, Select, Tooltip } from '../../ui'
import { runMessages, runTip } from '../../messages/run'
import type { HelpTip } from '../../ui/info/help-tip'
import type { AppErrorData } from '../../../../shared/errors/app-error'
import { useReplica, useSettings, useShell } from '../../shell/ShellContext'
import { formatHeight as formatLength } from '../../messages/plan'
import { useRun } from './run-store'
import { useSimStock } from './sim-stock-store'
import { SimColours } from './SimColours'
import { SimPractice } from './SimPractice'
import { findingWhere } from './SimFindings'
import { useZeroAtStockCorner } from './sim-zero'
import styles from './SimulationPanel.module.css'

/** Bytes per cell the simulated stock needs: 10 in the machine host, about as much in the window. */
export const SIM_BYTES_PER_CELL = 20

/** A preset's cell (mm) and memory (MB) for a stock footprint. */
export function presetCost(
  stock: { length: number; width: number; thickness: number },
  preset: SimPreset,
): { cell: number; mb: number } {
  const cell = simulationCell(stock, preset)
  const [nu, nv] = cutGridSize(stock.length, stock.width, cell)
  return { cell, mb: (nu * nv * SIM_BYTES_PER_CELL) / 1e6 }
}

/** mm³ as the panel shows it: cm³ (metric) or in³ (inch). */
export function formatVolume(mm3: number, units: UnitSystem): string {
  return units === 'inch'
    ? `${(mm3 / 16_387.064).toFixed(2)} in³`
    : `${(mm3 / 1000).toFixed(1)} cm³`
}

const formatMb = (mb: number): string => (mb < 10 ? mb.toFixed(1) : Math.round(mb).toString())

/** A section's title with its (i) (DF229 HL4: the shared plain (i), a help tip with More ›). */
function Head({ title, info, infoLabel }: { title: string; info: HelpTip; infoLabel?: string }) {
  return (
    <div className={styles['head']}>
      <h3 className={styles['title']}>{title}</h3>
      <Info label={infoLabel ?? `About ${title.toLowerCase()}`} align="start">
        {info}
      </Info>
    </div>
  )
}

export function SimulationPanel(): React.JSX.Element | null {
  const { bridge } = useShell()
  const replica = useReplica()
  const units: UnitSystem = replica.status === 'open' ? replica.doc.unitSystem : 'mm'
  const sim = useRun((s) => s.status.simulation)
  const revealLine = useRun((s) => s.revealLine)
  const preset = useSimStock((s) => s.preset)
  const stock = useSimStock((s) => s.stock)
  const chosen = useSimStock((s) => s.chosen?.index)
  const choose = useSimStock((s) => s.choose)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AppErrorData | undefined>(undefined)
  const [asked, setAsked] = useState<SimPreset | undefined>(undefined)
  const resetHint = useId()
  const zeroHint = useId()
  const remember = useSettings((s) => s.update)
  const zero = useZeroAtStockCorner()
  // DF341: the banner's findings chip: the list scrolled into view and focused
  const findingsReveal = useRun((s) => s.simFindingsReveal)
  const findingsRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (findingsReveal === 0) return
    // after the dock has shown the tab
    const t = setTimeout(() => {
      const el = findingsRef.current
      el?.scrollIntoView({ block: 'nearest' })
      el?.focus({ preventScroll: true })
    }, 0)
    return () => clearTimeout(t)
  }, [findingsReveal])
  if (sim === undefined) return null

  const act = async (args: { reset?: true; preset?: SimPreset }): Promise<void> => {
    setBusy(true)
    setError(undefined)
    const r = await bridge.call('run.simulation.stock', args)
    setBusy(false)
    if (!r.ok) setError(r.error)
    // SM4b: the next simulation (Restart, another day) lays the same quality
    else if (args.preset !== undefined) remember({ simQuality: args.preset })
  }
  const pick = (p: SimPreset): void => {
    if (p === preset) return
    if (sim.removedVolume > 0) setAsked(p)
    else void act({ preset: p })
  }
  const options = SIM_PRESET_NAMES.map((p) => {
    const cost = stock === undefined ? undefined : presetCost(stock, p)
    return {
      value: p,
      label: m.presets[p],
      description:
        cost === undefined
          ? formatLength(SIM_PRESETS[p].cell, units)
          : m.presetDetail(formatLength(cost.cell, units), formatMb(cost.mb)),
    }
  })
  const current =
    stock === undefined || preset === undefined ? undefined : presetCost(stock, preset)

  return (
    <div className={styles['panel']} data-run-tab="simulation">
      <section className={styles['section']} aria-label={m.stock}>
        <Head title={m.stock} info={runTip('simStock', m.stockInfo)} infoLabel={m.stockInfoLabel} />
        <dl className={styles['facts']}>
          <dt>{m.removed}</dt>
          <dd data-sim-removed="">{formatVolume(sim.removedVolume, units)}</dd>
          <dt>{m.cell}</dt>
          <dd>{formatLength(sim.cell, units)}</dd>
          <dt>{m.tool}</dt>
          <dd>{sim.tool === undefined ? m.noTool : m.toolNumber(sim.tool)}</dd>
        </dl>
        <div className={styles['buttons']}>
          <Button
            icon={<Icon name="refresh" />}
            onClick={() => void act({ reset: true })}
            disabled={busy}
            aria-describedby={resetHint}
          >
            {m.reset}
          </Button>
          <span id={resetHint} hidden>
            {m.resetHint}
          </span>
          {zero.offered ? (
            <Tooltip
              content={m.zeroAtCorner}
              line={zero.gate ?? runMessages.controlTips.zeroAtCorner}
              side="top"
            >
              <Button
                icon={<Icon name="work-zero" />}
                onClick={() => void zero.run()}
                disabled={zero.busy || zero.gate !== null}
                aria-describedby={zeroHint}
                data-sim-zero=""
              >
                {m.zeroAtCorner}
              </Button>
            </Tooltip>
          ) : null}
          <span id={zeroHint} hidden>
            {zero.gate ?? m.zeroAtCornerHint}
          </span>
        </div>
        {zero.error ? <ErrorMessage error={zero.error} /> : null}
      </section>

      {/* SM8: start state, practice errors, Lay stock at work zero */}
      <SimPractice
        head={<Head title={m.practice.title} info={runTip('simPractice', m.practice.info)} />}
      />

      <section className={styles['section']} aria-label={m.quality}>
        <Head title={m.quality} info={runTip('simFindings', m.qualityInfo)} />
        <div className={styles['row']}>
          <Select
            aria-label={m.quality}
            options={options}
            {...(preset === undefined ? {} : { value: preset })}
            onValueChange={pick}
            disabled={busy}
          />
          {current === undefined ? null : (
            <span className={styles['detail']}>
              {m.presetDetail(formatLength(current.cell, units), formatMb(current.mb))}
            </span>
          )}
        </div>
      </section>

      <SimColours
        head={<Head title={m.colours.title} info={runTip('simPractice', m.colours.info)} />}
      />

      <section
        ref={findingsRef}
        className={styles['section']}
        aria-label={m.findings}
        tabIndex={-1}
        data-sim-findings=""
      >
        <Head title={m.findings} info={runTip('simFindings', m.findingsInfo)} />
        {sim.findings.length === 0 ? (
          <p className={styles['empty']}>{m.noFindings}</p>
        ) : (
          <ul className={styles['findings']} aria-label={m.findings}>
            {sim.findings.map((f, i) => {
              const where = findingWhere(f)
              const depth = formatLength(f.depth, units)
              return (
                <li key={i}>
                  <button
                    type="button"
                    className={styles['finding']}
                    aria-pressed={chosen === i}
                    aria-label={m.findingName(m.kind[f.kind], where, depth)}
                    onClick={() => {
                      choose(i)
                      if (f.line !== undefined) revealLine(f.line)
                    }}
                  >
                    <Icon name="warning" />
                    <span className={styles['findingKind']}>{m.kind[f.kind]}</span>
                    <span className={styles['findingWhere']}>{where}</span>
                    <span className={styles['findingDepth']}>{depth}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {sim.more !== undefined ? <p className={styles['empty']}>{m.more(sim.more)}</p> : null}
      </section>

      {error ? <ErrorMessage error={error} /> : null}
      <ConfirmDialog
        open={asked !== undefined}
        onOpenChange={(o) => {
          if (!o) setAsked(undefined)
        }}
        title={m.qualityTitle}
        description={m.qualityDescription}
        confirmLabel={m.qualityConfirm}
        destructive={false}
        onConfirm={() => {
          const p = asked
          setAsked(undefined)
          if (p !== undefined) void act({ preset: p })
        }}
      />
    </div>
  )
}

/**
 * DF227 SM4: findings added are announced politely, at most once a second (the latest count);
 * mounted with the simulation banner, so it is heard whatever tab is open.
 */
export function SimFindingsAnnouncer(): React.JSX.Element {
  const sim = useRun((s) => s.status.simulation)
  const count = (sim?.findings.length ?? 0) + (sim?.more ?? 0)
  const [said, setSaid] = useState('')
  const last = useRef({ count: 0, at: Number.NEGATIVE_INFINITY })
  useEffect(() => {
    if (count <= last.current.count) {
      last.current.count = count
      return
    }
    const wait = Math.max(0, last.current.at + 1000 - performance.now())
    const t = setTimeout(() => {
      last.current = { count, at: performance.now() }
      setSaid(m.announce(count))
    }, wait)
    return () => clearTimeout(t)
  }, [count])
  return (
    <span className={styles['srOnly']} aria-live="polite">
      {said}
    </span>
  )
}

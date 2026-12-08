// DF227 SM1: simulation mode's presence (docs/modes/run-simulation.md#ui-sketch, #safety): the
// banner over the Run viewport with its 2 px `--sim` frame, and the "Simulated" tag every run
// dialog and confirmation carries while simulating. A simulation is the virtual machine
// (connection target 'virtual'), so nobody mistakes it for the real machine or the other way round.
// DF228 RL4: the banner reads "Simulation · 10×" with an (i) (docs/modes/run-layout.md#42-run-inventory).
// DF341: then the findings' count chip (docs/modes/run-simulation.md#findings-on-screen-df341).
// Doc: docs/conventions/ui.md#run-mode-safety-ui
import { useLayoutEffect, useRef } from 'react'
import type { RunStatus } from '../../../../core/run/service'
import { runMessages, runTip } from '../../messages/run'
import { DialogTagProvider, Icon, Info } from '../../ui'
import { useRun } from './run-store'
import { SimFindingsChip } from './SimFindings'
import { SimFindingsAnnouncer } from './SimulationPanel'
import styles from './Run.module.css'

const m = runMessages.navigator.sim

/** The banner's height (`.simBanner`); the 3D view starts below it. */
export const SIM_BANNER_HEIGHT = '2rem'

/**
 * A simulation runs (or connects, or reconnects by itself after a simulated lost cable): the
 * connection's target is the virtual machine. Never true for a serial connection.
 */
export function isSimulating(s: RunStatus): boolean {
  const c = s.connection
  return c.target === 'virtual' || (c.state === 'connecting' && c.lost?.target === 'virtual')
}

export function useSimulating(): boolean {
  return useRun((s) => isSimulating(s.status))
}

/** The "Simulated" tag beside a run dialog's title (not part of its accessible name). */
export function SimTag(): React.JSX.Element {
  return <span className={styles['simTag']}>{m.tag}</span>
}

/** Every `Dialog` and `ConfirmDialog` below carries the "Simulated" tag while simulating. */
export function SimDialogTag({ children }: { children?: React.ReactNode }): React.JSX.Element {
  const simulating = useSimulating()
  return <DialogTagProvider tag={simulating ? <SimTag /> : undefined}>{children}</DialogTagProvider>
}

/**
 * The banner at the top of the Run viewport (above the 3D view, never over it: the canvas starts
 * below it through `--viewport-inset-top`) and the frame around the viewport. The status region
 * stays mounted in Run mode, so entering a simulation is announced once; the time scale is visual
 * only (the toolbar chip says it too), so changing it is not announced again.
 */
export function SimulationBanner({ insetRight = 0 }: { insetRight?: number }): React.JSX.Element {
  const simulating = useSimulating()
  const scale = useRun((s) => s.status.connection.timeScale)
  const rootRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const parent = rootRef.current?.parentElement
    if (!simulating || parent === null || parent === undefined) return
    parent.style.setProperty('--viewport-inset-top', SIM_BANNER_HEIGHT)
    return () => {
      parent.style.removeProperty('--viewport-inset-top')
    }
  }, [simulating])
  return (
    <div ref={rootRef} role="status" aria-label={m.bannerRegion} className={styles['simRegion']}>
      {simulating ? (
        <>
          <div className={styles['simBanner']} style={{ right: insetRight }} data-sim-banner="">
            <Icon name="simulate" />
            <span aria-hidden="true" className={styles['simBannerTitle']}>
              {m.banner}
            </span>
            {/* announced on entering a simulation: the safety sentence, not only the word */}
            <span className={styles['srOnly']}>{m.bannerRegion}</span>
            <span aria-hidden="true">·</span>
            <span aria-hidden="true" className={styles['simBannerScale']}>
              {runMessages.timeScale(scale)}
            </span>
            {/* DF341: the findings' count on screen; a click shows the list */}
            <SimFindingsChip />
            {/* DF228 RL4: "Simulation · 10×" with the sentence behind the (i); the region's name
                keeps "nothing is sent to a machine" (safety) */}
            <Info label={runMessages.about(m.banner)} side="bottom" testId="sim-banner-info">
              {runTip('simulation', m.bannerHint)}
            </Info>
          </div>
          <div className={styles['simFrame']} aria-hidden="true" data-sim-frame="" />
          {/* DF227 SM4: findings announced politely, whatever tab is open */}
          <SimFindingsAnnouncer />
        </>
      ) : null}
    </div>
  )
}

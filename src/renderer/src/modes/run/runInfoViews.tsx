// Hardening DF228 RL5: the first active (i) of Run (docs/conventions/info-tips.md#adoption): the
// views of Homing, Go to work zero, Probe Z, the tool setter and the overrides, each built from the
// run's real data and handed to the (i) as `ActiveView`s. The drawings are `explain/`'s; the `show`
// highlights go through the run store's `infoShow` to `RunScene` (useRunScene). An (i) whose data
// is missing leaves that view out (a plain (i) when none is left).
// Doc: docs/modes/run-layout.md#implementation-rl5
import type { ProjectDoc, UnitSystem } from '../../../../core/project/document'
import {
  HomingAnim,
  OverrideChart,
  PlateSketch,
  ProbeCycleAnim,
  SetterSketch,
  type OverrideChartInput,
} from '../../explain'
import { explainMessages } from '../../messages/explain'
import type { ActiveView } from '../../ui'
import { useLibraryItems } from '../plan/usePlan'
import { useControllerSettings } from './MachineSettingsGroup'
import { isConnected } from './machine-state'
import { machineHoming, setupPlacement } from './plan-info'
import { NO_PLAN, useRun, useRunStore, useRunUnits } from './run-store'
import { useSettledStatus, type SettledStatus } from './settled-status'

const v = explainMessages.views

/** The (i) ids: the remembered view per (i) in the settings' `infoChoices`. */
export const RUN_INFO = {
  homing: 'run.homing',
  workZero: 'run.goToWorkZero',
  probeZ: 'run.probeZ',
  setter: 'run.toolSetter',
  feed: 'run.override.feed',
  spindle: 'run.override.spindle',
} as const

/** The homing cycle with the controller's `$24`/`$25` (read once the view opens). */
function HomingCycle({
  status,
  profile,
  units,
}: {
  status: SettledStatus
  profile: ReturnType<typeof machineHoming>
  units: UnitSystem
}): React.JSX.Element | null {
  const settings = useControllerSettings()
  const env = isConnected(status) ? status.envelope : undefined
  const input =
    env !== undefined
      ? {
          travel: env.travel,
          homingMask: env.homingMask,
          pullOff: env.pullOff,
          seek: settings?.['25'],
          feed: settings?.['24'],
        }
      : profile
  if (input === undefined) return null
  return <HomingAnim input={input} units={units} />
}

/** Homing: the cycle (`anim`), the corner and the travel in the 3D view (`show`, connected). */
export function useHomingViews(doc: ProjectDoc | undefined): ActiveView[] {
  const store = useRunStore()
  const status = useSettledStatus()
  const on = useRun((s) => s.infoShow === 'homing')
  const units = useRunUnits(doc)
  const profile = useMachineProfile(doc)
  const env = isConnected(status) ? status.envelope : undefined
  const views: ActiveView[] = []
  if (env !== undefined || profile !== undefined)
    views.push({
      kind: 'anim',
      label: v.homingCycle,
      render: () => <HomingCycle status={status} profile={profile} units={units} />,
    })
  if (env !== undefined)
    views.push({
      kind: 'show',
      label: v.homingCorner,
      open: () => store.getState().toggleInfoShow('homing'),
      on,
    })
  return views
}

function useMachineProfile(doc: ProjectDoc | undefined): ReturnType<typeof machineHoming> {
  const planId = useRun((s) => s.planId)
  const machineId = useRun((s) => s.machineId)
  const machines = useLibraryItems('machine')
  const plan = planId === undefined || planId === NO_PLAN ? undefined : doc?.plans[planId]
  return machineHoming(plan, machines, machineId)
}

/** Go to work zero: the path in the 3D view (`show`), while the move is possible. */
export function useWorkZeroViews(possible: boolean): ActiveView[] {
  const store = useRunStore()
  const on = useRun((s) => s.infoShow === 'workZero')
  if (!possible) return []
  return [
    {
      kind: 'show',
      label: v.workZeroPath,
      open: () => store.getState().toggleInfoShow('workZero'),
      on,
    },
  ]
}

/** Probe Z: the plate and Z0 (`sketch`) and the probe cycle (`anim`), with a plate set. */
export function probeViews(thickness: number | undefined, units: UnitSystem): ActiveView[] {
  if (thickness === undefined) return []
  return [
    {
      kind: 'sketch',
      label: v.plate,
      render: () => <PlateSketch thickness={thickness} units={units} />,
    },
    {
      kind: 'anim',
      label: v.probeCycle,
      render: () => <ProbeCycleAnim thickness={thickness} units={units} />,
    },
  ]
}

/** The tool setter: its height against Z0 (`sketch`) and its spot in the 3D view (`show`). */
export function useSetterViews(doc: ProjectDoc | undefined, spot: boolean): ActiveView[] {
  const store = useRunStore()
  const status = useSettledStatus()
  const on = useRun((s) => s.infoShow === 'setter')
  const planId = useRun((s) => s.planId)
  const setupId = useRun((s) => s.setupId)
  const units = useRunUnits(doc)
  const plan = planId === undefined || planId === NO_PLAN ? undefined : doc?.plans[planId]
  const thickness =
    plan === undefined ? undefined : setupPlacement(plan, setupId, units)?.orientation.size[2]
  const height = status.toolSetter?.height
  const views: ActiveView[] = [
    {
      kind: 'sketch',
      label: v.setterHeight,
      render: () => <SetterSketch height={height} stockThickness={thickness} units={units} />,
    },
  ]
  // drawn in the 3D view only where the run scene draws the setter: homed, with its spot
  if (spot && isConnected(status) && status.homed)
    views.push({
      kind: 'show',
      label: v.setterSpot,
      open: () => store.getState().toggleInfoShow('setter'),
      on,
    })
  return views
}

/** An override's programmed vs actual (`chart`). */
export function overrideViews(input: OverrideChartInput, units: UnitSystem): ActiveView[] {
  return [
    {
      kind: 'chart',
      label: v.overrideChart,
      render: () => <OverrideChart input={input} units={units} />,
    },
  ]
}

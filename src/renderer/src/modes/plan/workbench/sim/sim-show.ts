// The Simulation view's Show switches (SV4, proposal § Show and hide): what the 3D view draws
// while the Simulation view shows, remembered for the window as one `inspectorTabs` value
// (`plan.sim.show`: the switches that are on, comma-separated), like the scope. View state only:
// no plan data, no command.
// Doc: docs/plans/proposal-plan-simulation.md#show-and-hide
import { useMemo } from 'react'
import { useInspectorMemory, useRememberedTab } from '../../../../ui'

export const SIM_SHOW = [
  'tool',
  'holder',
  'projection',
  'ahead',
  'behind',
  'rapids',
  'others',
  'stock',
  'part',
  'workholding',
] as const
export type SimShow = (typeof SIM_SHOW)[number]

/** On by default (the proposal's bold defaults). */
export const SIM_SHOW_DEFAULT: ReadonlySet<SimShow> = new Set<SimShow>([
  'tool',
  'projection',
  'ahead',
  'rapids',
  'stock',
  'workholding',
])

export const SIM_SHOW_KEY = 'plan.sim.show'

const isShow = (x: string): x is SimShow => (SIM_SHOW as readonly string[]).includes(x)

/** The remembered value as the switches that are on; never remembered: the defaults. */
export function readSimShow(value: string | undefined): ReadonlySet<SimShow> {
  if (value === undefined) return SIM_SHOW_DEFAULT
  return new Set(value.split(',').filter(isShow))
}

/** The value remembered for `on` (in `SIM_SHOW` order). */
export function writeSimShow(on: ReadonlySet<SimShow>): string {
  return SIM_SHOW.filter((k) => on.has(k)).join(',')
}

/** The window's switches and a setter of one. */
export function useSimShow(): [ReadonlySet<SimShow>, (key: SimShow, on: boolean) => void] {
  const memory = useInspectorMemory()
  const value = useRememberedTab(SIM_SHOW_KEY)
  const show = useMemo(() => readSimShow(value), [value])
  return [
    show,
    (key, on) => {
      const next = new Set(readSimShow(memory.tab(SIM_SHOW_KEY)))
      if (on) next.add(key)
      else next.delete(key)
      memory.setTab(SIM_SHOW_KEY, writeSimShow(next))
    },
  ]
}
